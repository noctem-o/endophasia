// What one Studio window holds: the live attachment behind this server, the recordings its store offers, and — for each — what
// this page can honestly say about it. Pure: no DOM, no network, no clock. Every word here is derived from a field the broker or
// the store reported, and nothing is inferred: a broker that cannot be reached is uncertain, never ended; a closed recording is
// closed, never stale.
//
// The distinction this file exists to keep: the attachment the operator is READING and the attachment their CONTROLS act on are
// two different things, and both are always named. Selecting a recording changes what is read; it never moves a control.
import type { LiveRegistration } from "./attachment-routing.ts";
import {
	commandWords,
	controlCovers,
	harnessDisplayName,
	interventionWords,
	REFUSAL_WORDS,
	runEndWordsFor,
	type WorkbenchState,
} from "./workbench.ts";
import type { ExecutionProtection, WorkbenchInterrupt, WorkbenchMode, WorkbenchStatus } from "./workbench-wire.ts";

/**
 * What a recording's standing has to say, named here so this model reads the fields it needs and nothing else. It is the shape
 * `CockpitStream` already has; the page keeps its one type-only import of the stream contract in the four files that fetch it.
 */
export interface RecordingStream {
	key: string;
	standing: string;
	localStanding: string;
	verification: "global" | "local";
	count: { kind: "exact" | "atLeast"; count: number } | null;
	newestEventAtMs: number | null;
}

/** What an attachment is doing, as far as this page can tell. */
export type AttachmentState =
	| "running"
	| "waiting"
	| "interrupting"
	| "interrupted"
	| "idle"
	| "disconnected"
	| "uncertain"
	| "terminal-approval"
	| "operator-action"
	| "closed"
	| "unavailable"
	| "unknown"
	| "recorded";

export interface AttachmentPending {
	prompt: boolean;
	attempt: boolean;
	interventions: number;
	native: number;
	/** Everything waiting on a human, counted once. */
	total: number;
}

export interface Attachment {
	/** Stable within the page: legacy `live`, a routed selector, or `recording:<stream key>`. */
	id: string;
	/** What the operator calls it: the attachment name the broker records. */
	name: string;
	kind: "live" | "recording";
	harness: "pi" | "codex" | "acp" | null;
	model: string | null;
	project: string | null;
	/** The interaction mode IN EFFECT, never the one asked for. */
	mode: WorkbenchMode | null;
	/** What bounds the agent, as the attached process observed it. Null when nothing was reported. */
	protection: ExecutionProtection | null;
	state: AttachmentState;
	selectableControl?: boolean;
	/** The state in the page's words, with the fact it rests on. */
	words: string;
	/** The exact run identity projected for the rail, when the broker names one. */
	turn: string | null;
	session: string | null;
	pending: AttachmentPending;
	/** A recording's own standing: how much it holds and when its newest event was written. */
	recorded: { events: number | null; atMs: number | null; standing: string } | null;
}

const NO_PENDING: AttachmentPending = { prompt: false, attempt: false, interventions: 0, native: 0, total: 0 };

const shortName = (name: string): string => name.replace(/^attachment:/, "");

/** A recording's newest event as a time of day, in the browser's own clock: recency, said as recency. */
export const clockWords = (ms: number | null): string =>
	ms === null ? "no recorded event" : new Date(ms).toLocaleTimeString([], { hour12: false });

/**
 * The live attachment, or null when this server hosts no agent (the read-only Studio, or a workspace host).
 * `unreachable` is not a state of the agent: it is a state of this page's knowledge of it.
 */
export function liveAttachment(state: WorkbenchState): Attachment | null {
	const status = state.status;
	if (state.availability !== "available" || status === null) return null;
	const pending = pendingOf(status);
	const receipt = state.interrupt.view;
	const stop =
		receipt?.state === "confirmed-interrupted" || (receipt?.runEnded === null && receipt.reason !== "no-run")
			? receipt.state
			: unsettledStop(state);
	const stateWords = liveStateWords(status, state.unreachable, pending, stop, receipt?.reason ?? null);
	// The authority's own route is where the mode in effect, what bounds the agent and the standing authority are readable; a broker that
	// does not serve it leaves these from `status`, which says the same things in its older shape.
	const view = state.authority;
	const path = view === null ? status.sessionControl.workspaceRoot : view.authority.workspaceRoot;
	return {
		id: "live",
		name: status.attachment,
		kind: "live",
		harness: status.harness,
		model: status.codex?.model ?? status.acp?.model ?? null,
		project: path === null ? null : basename(path),
		mode: view === null ? status.mode.effective : view.mode.effective,
		protection: view === null ? status.protection : view.protection,
		state: stateWords.state,
		words: stateWords.words,
		turn: shortRun(state.interruptTarget ?? status.codex?.activeTurnId ?? null),
		session: status.session,
		pending,
		recorded: null,
	};
}

export function registeredAttachment(registration: LiveRegistration, state: WorkbenchState | undefined): Attachment {
	const live = state === undefined ? null : liveAttachment(state);
	const sampledAt = registration.sampledAt === null ? null : Date.parse(registration.sampledAt);
	const statusAt = state?.statusAt?.getTime() ?? null;
	const observedModel = registration.harness === "acp" ? state?.status?.acp?.model : state?.status?.codex?.model;
	const basis =
		sampledAt === null
			? registration.evidence
			: `${registration.evidence} · discovery sampled ${clockWords(sampledAt)}`;
	const projected = (() => {
		if (registration.broker === "closed") return { state: "closed", words: "this registration closed" } as const;
		if (
			registration.broker === "unavailable" ||
			registration.evidence === "unavailable" ||
			state?.unreachable ||
			live?.state === "disconnected"
		)
			return { state: "unavailable", words: "the broker is unavailable; retained evidence is not current" } as const;
		if (live !== null) {
			const readBasis = ` · status read ${clockWords(statusAt)} (browser clock)`;
			if (live.pending.total > 0) return { state: "terminal-approval", words: live.words + readBasis } as const;
			if (state?.notice?.failure.code === "attachment-outcome-unknown")
				return {
					state: "operator-action",
					words: "a routed request has an unknown outcome; check this attachment",
				} as const;
			if (live.state === "interrupting" || live.state === "interrupted")
				return { state: live.state, words: live.words + readBasis };
			if (statusAt !== null && (sampledAt === null || statusAt >= sampledAt))
				return {
					state: live.state === "uncertain" ? "unknown" : live.state,
					words: live.words + readBasis,
				} as const;
		}
		switch (registration.lifecycle) {
			case "working":
				return { state: "running", words: "the broker reported an active run" } as const;
			case "idle":
				return { state: "idle", words: "the broker reported no open run" } as const;
			case "awaiting-terminal-approval":
				return { state: "terminal-approval", words: "the broker reported a pending terminal request" } as const;
			default:
				return { state: "unknown", words: "no current run evidence" } as const;
		}
	})();
	return {
		project: live?.project ?? null,
		mode: live?.mode ?? null,
		protection: live?.protection ?? null,
		turn: live?.turn ?? null,
		session: live?.session ?? null,
		pending:
			projected.state === "closed" || projected.state === "unavailable" || projected.state === "unknown"
				? NO_PENDING
				: (live?.pending ?? NO_PENDING),
		recorded: null,
		id: registration.selector,
		name: registration.displayLabel,
		harness: registration.harness,
		model:
			registration.harness !== "pi" && (projected.state === "closed" || projected.state === "unavailable")
				? null
				: observedModel !== undefined && statusAt !== null && (sampledAt === null || statusAt >= sampledAt)
					? observedModel
					: registration.model,
		kind: "live",
		state: projected.state,
		selectableControl:
			registration.broker === "available" &&
			registration.evidence === "broker-observed" &&
			state?.unreachable === false &&
			state.status?.connection === "connected" &&
			state.status.target != null,
		words: `${projected.words} · ${basis} · recording ${registration.recording}`,
	};
}

const shortRun = (id: string | null): string | null => (id === null || id.length <= 12 ? id : `…${id.slice(-8)}`);

/** The session's own name, without the namespace every alias carries: an approval names the session it belongs to. */
const sessionName = (alias: string | null): string =>
	alias === null ? "session not identified" : alias.replace(/^endo\.session\./, "");

const basename = (path: string): string =>
	path
		.replace(/[\\/]+$/, "")
		.split(/[\\/]/)
		.at(-1) ?? path;

function pendingOf(status: WorkbenchStatus): AttachmentPending {
	const prompt = status.command !== null && status.command.state === "awaiting-approval";
	const attempt = prompt && status.command?.attempt !== null;
	const interventions = status.interventions.filter((i) => i.state === "awaiting-approval").length;
	const native =
		(status.codex?.pendingNativeApprovals.length ?? 0) + (status.acp?.pendingNativePermissions.length ?? 0);
	return {
		prompt: prompt && !attempt,
		attempt,
		interventions,
		native,
		total: (prompt ? 1 : 0) + interventions + native,
	};
}

/**
 * The stop this page asked for and the runtime has not been seen to settle: accepted, or dispatched with an unknown
 * outcome. A stop still waiting for approval is not one — it is a decision, and it is counted as one.
 */
function unsettledStop(state: WorkbenchState): "accepted" | "unknown" | null {
	const stop = state.interventions
		.filter((i) => i.operation === "stop" && i.runEnded === null && (i.state === "accepted" || i.state === "unknown"))
		.at(-1);
	return stop === undefined ? null : (stop.state as "accepted" | "unknown");
}

/**
 * The order is the order of what the operator can act on: a request waiting on them first, then what the agent is doing, then
 * what is merely true.
 */
function liveStateWords(
	status: WorkbenchStatus,
	unreachable: boolean,
	pending: AttachmentPending,
	stopState: WorkbenchInterrupt["state"] | null,
	stopReason: WorkbenchInterrupt["reason"],
): { state: AttachmentState; words: string } {
	if (unreachable)
		return { state: "uncertain", words: "the broker is not answering; this is the last state it reported" };
	if (status.connection === "disconnected")
		return { state: "disconnected", words: "the harness is not connected; nothing can be sent or stopped" };
	if (pending.total > 0) return { state: "waiting", words: `${pending.total} waiting on you` };
	if (stopState === "confirmed-interrupted")
		return { state: "interrupted", words: "the targeted run was observed to end interrupted" };
	if (stopState === "unknown")
		return {
			state: "uncertain",
			words:
				stopReason === "target-unavailable"
					? "no exact target was established; no stop was sent"
					: "the stop had no conclusive reply",
		};
	if (stopState === "accepted" || stopState === "pending")
		return {
			state: "interrupting",
			words:
				stopState === "accepted"
					? "a stop was accepted; the end of the run has not been reported"
					: "a stop was requested; no acknowledgement has been reported",
		};
	if (status.run === "active") return { state: "running", words: "a run is active" };
	if (status.run === "idle") return { state: "idle", words: "no run is open" };
	return { state: "uncertain", words: "the harness has not said whether a run is open" };
}

/** The recordings this window's store offers, read once when DEVELOP was opened. */
export function recordingAttachments(streams: readonly RecordingStream[]): Attachment[] {
	return streams.map((stream) => ({
		id: `recording:${stream.key}`,
		name: shortName(stream.key),
		kind: "recording",
		harness: null,
		model: null,
		project: null,
		mode: null,
		protection: null,
		state: "recorded",
		words: recordingWords(stream),
		turn: null,
		session: null,
		pending: NO_PENDING,
		recorded: {
			events: stream.count === null ? null : stream.count.count,
			atMs: stream.newestEventAtMs,
			standing: stream.verification === "global" ? stream.standing : stream.localStanding,
		},
	}));
}

/**
 * What a recording is, in its own terms. A complete, closed history is described as complete: recency is said, and the word
 * "stale" is not used, because a finished recording does not become less true with age (the operator read it as exactly that).
 */
function recordingWords(stream: RecordingStream): string {
	const events =
		stream.count === null
			? "an unreadable number of events"
			: `${stream.count.kind === "atLeast" ? "at least " : ""}${stream.count.count} verified ${
					stream.count.count === 1 ? "event" : "events"
				}`;
	const when = stream.newestEventAtMs === null ? "no event time" : `newest ${clockWords(stream.newestEventAtMs)}`;
	return `${events} · ${when} · ${stream.verification === "global" ? stream.standing : `local only: ${stream.localStanding}`}`;
}

/** Every attachment this window holds: the live one first, then the recordings, in the store's order. */
export function attachmentsOf(
	state: WorkbenchState,
	streams: readonly RecordingStream[],
): { attachments: Attachment[]; live: Attachment | null } {
	const live = liveAttachment(state);
	return {
		attachments: live === null ? recordingAttachments(streams) : [live, ...recordingAttachments(streams)],
		live,
	};
}

// -------------------------------------------------------------------------------------------------------------------------------
// The review surface: every decision that is waiting on a human, in one list, scoped to the attachment it belongs to.

/** One thing waiting on a person. Not history: an item is here only while it can still be decided. */
export interface ReviewItem {
	id: string;
	kind: "prompt" | "attempt" | "steer" | "queue" | "stop" | "native" | "staged" | "receipt" | "outcome";
	/** What would happen. */
	action: string;
	/** Where it would happen. */
	target: string;
	/** How far it reaches, and until when. */
	scope: string;
	/** What follows from it. */
	consequence: string;
	/** For a native request: the harness whose own protocol settles it, where the page has a name for it. */
	decidedBy?: "Codex";
	/** Who can authorise it. A policy that requires the attached terminal says so here. */
	approval: "terminal" | "session-grant" | "stage" | "evidence";
	expiresAtMs: number | null;
	digest: string | null;
	/** The exact text this page holds for it, when it holds one. Nothing is reconstructed. */
	text: string | null;
	/** The one thing this page may do about it, or null when the page can only show it. */
	control: { kind: "withdraw" | "discard" | "release" | "unstage"; id: string } | null;
	/** Facts worth reading before deciding, shown on demand. */
	detail: { label: string; value: string }[];
}

export interface Staged {
	id: string;
	text: string;
	/** The attachment it was held for, by id: a held prompt is never released to a different attachment. */
	attachment: string;
}

const bytesOf = (text: string): number => new TextEncoder().encode(text).length;

/**
 * The review list, in the order a person should read it: the attachment's name first, because an approval belongs to exactly one
 * attachment and leaking it to another is the failure this surface exists to prevent.
 */
export function reviewItems(
	state: WorkbenchState,
	staged: readonly Staged[],
	/** The attachment the controls act on, by the name the broker reports. */
	liveName: string | null,
	/** The text this page sent for an intervention, by proposal id (memory only; the broker's view never carries text). */
	held: Readonly<Record<string, string>> = {},
	includeOutcomes = false,
): ReviewItem[] {
	const status = state.status;
	const out: ReviewItem[] = [];
	if (status !== null) {
		// Coverage is the authority's own word; only a broker that serves no authority route falls back to the older field.
		const covered = (operation: "prompt" | "steer" | "queue" | "stop"): boolean =>
			state.grant !== null &&
			(state.authority === null
				? status.sessionControl.state === "active" &&
					status.sessionControl.holder &&
					status.sessionControl.operations.includes(operation)
				: controlCovers(state.authority, operation));
		const where = `${status.attachment} · ${sessionName(status.session)}`;
		const c = status.command;
		if (
			c !== null &&
			(c.state === "awaiting-approval" || (includeOutcomes && (c.state === "refused" || c.state === "unknown")))
		) {
			const attempt = c.attempt;
			const pending = c.state === "awaiting-approval";
			out.push({
				id: `prompt:${c.proposalId}`,
				kind: pending ? (attempt === null ? "prompt" : "attempt") : "outcome",
				action: !pending
					? commandWords(c)
					: attempt === null
						? `send a prompt to ${harnessDisplayName(status.harness)}`
						: `send a prepared attempt's brief to ${harnessDisplayName(status.harness)}`,
				target: where,
				scope: pending
					? `${c.bytes} bytes · single use · expires ${clockWords(c.expiresAtMs)}`
					: c.reason === null
						? "Prompt request"
						: (REFUSAL_WORDS[c.reason] ?? c.reason),
				consequence:
					attempt === null
						? `the agent reads it as a new turn under ${harnessDisplayName(status.harness)}'s own permission policy`
						: "one authorisation, recorded; the attempt cannot be sent this way again",
				approval: !pending
					? "evidence"
					: !includeOutcomes && covered("prompt") && attempt === null
						? "session-grant"
						: "terminal",
				expiresAtMs: pending ? c.expiresAtMs : null,
				digest: c.digestPrefix,
				text: null,
				control: pending ? { kind: "discard", id: c.proposalId } : null,
				detail: [
					{ label: "digest", value: c.digestPrefix },
					...(attempt === null
						? []
						: [
								{ label: "attempt", value: attempt.attemptId },
								{ label: "task", value: attempt.taskId },
							]),
				],
			});
		}
		for (const i of status.interventions) {
			const pending = i.state === "awaiting-approval";
			if (!pending && !(includeOutcomes && (i.state === "refused" || i.state === "unknown"))) continue;
			out.push({
				id: `intervention:${i.proposalId}`,
				kind: pending ? i.operation : "outcome",
				action: pending ? interventionAction(i.operation, status.harness) : interventionWords(i, status.harness),
				target: where,
				scope: !pending
					? i.reason === null
						? i.operation
						: (REFUSAL_WORDS[i.reason] ?? i.reason)
					: i.bytes === null
						? `no message · single use · expires ${clockWords(i.expiresAtMs)}`
						: `${i.bytes} bytes · single use · expires ${clockWords(i.expiresAtMs)}`,
				consequence: interventionConsequence(i.operation, status.harness),
				approval: !pending ? "evidence" : !includeOutcomes && covered(i.operation) ? "session-grant" : "terminal",
				expiresAtMs: pending ? i.expiresAtMs : null,
				digest: i.digestPrefix,
				text: held[i.proposalId] ?? null,
				control: pending ? { kind: "withdraw", id: i.proposalId } : null,
				detail: [{ label: "digest", value: i.digestPrefix }],
			});
		}
		const receipt = state.interrupt.view;
		if (includeOutcomes && receipt !== null) {
			out.push({
				id: `stop:${receipt.requestId ?? receipt.targetTurnId}`,
				kind: "receipt",
				action:
					receipt.state === "confirmed-interrupted"
						? "Targeted interruption observed"
						: receipt.state === "accepted"
							? "Stop acknowledged; interruption not confirmed"
							: receipt.state === "unknown"
								? "Stop outcome unknown"
								: receipt.state === "refused"
									? "Stop refused"
									: "Stop requested",
				target: where,
				scope: receipt.reason ?? "Targeted Stop",
				consequence:
					receipt.runEnded === "completed" ||
					receipt.runEnded === "aborted" ||
					receipt.runEnded === "failed" ||
					receipt.runEnded === "unclassified"
						? runEndWordsFor(receipt.runEnded, status.harness)
						: "No classified run end was observed.",
				approval: "evidence",
				expiresAtMs: null,
				digest: null,
				text: null,
				control: null,
				detail: [{ label: "turn", value: receipt.targetTurnId ?? "not identified" }],
			});
		}
		const notice = state.notice;
		if (includeOutcomes && notice !== null && !(notice.operation === "interrupt" && receipt?.state === "unknown")) {
			const failure = notice.failure;
			const unknown = failure.code === "attachment-outcome-unknown" || (failure.status === 0 && failure.code === "");
			out.push({
				id: `notice:${notice.id}`,
				kind: "outcome",
				action: unknown
					? "Request outcome unknown"
					: failure.code === "stale-run-target"
						? "Observed run changed"
						: "Request refused",
				target: where,
				scope: failure.message,
				consequence: unknown
					? "No automatic retry. Check the source before asking again."
					: "This report authorises nothing.",
				approval: "evidence",
				expiresAtMs: null,
				digest: null,
				text: null,
				control: null,
				detail: [{ label: "operation", value: notice.operation }],
			});
		}
		for (const n of status.codex?.pendingNativeApprovals ?? []) {
			out.push({
				id: `native:${n.requestId}`,
				kind: "native",
				decidedBy: "Codex",
				action: `${n.approvalKind} requested by Codex`,
				target: `${status.attachment} · ${n.nativeMethod}`,
				scope: `scope: ${n.requestedScope === "once" ? "one-time only" : n.requestedScope} · one request, one decision`,
				consequence:
					"Codex acts with the authority you give it here, for this request only; refusing leaves the turn as it is",
				approval: "terminal",
				expiresAtMs: null,
				digest: null,
				text: n.summary,
				control: null,
				detail: [
					{ label: "request", value: n.requestId },
					...(n.turnId === null ? [] : [{ label: "turn", value: n.turnId }]),
					...(n.itemId === null ? [] : [{ label: "item", value: n.itemId }]),
				],
			});
		}
		for (const p of status.acp?.pendingNativePermissions ?? []) {
			out.push({
				id: `native-acp:${p.requestId}`,
				kind: "native",
				action: `${p.toolTitle ?? p.toolKind ?? "Permission"} requested by ACP agent`,
				target: `${status.attachment} · session/request_permission`,
				scope: p.offersPersistentPolicy
					? "one-shot only in Endophasia tranche 1 (persistent options withheld) · resolve in attached terminal"
					: "one-shot decision · resolve in attached terminal",
				consequence:
					"Native ACP permission requests are decided ONLY in the attached terminal; this page shows a read-only summary.",
				approval: "terminal",
				expiresAtMs: null,
				digest: null,
				text: p.summary,
				control: null,
				detail: [
					{ label: "request", value: p.requestId },
					...(p.toolCallId === null ? [] : [{ label: "tool call", value: p.toolCallId }]),
					...(p.toolKind === null ? [] : [{ label: "tool kind", value: p.toolKind }]),
					...p.options.map((o) => ({
						label: o.oneShot ? "option" : "withheld option",
						value: `${o.name} (${o.kind})`,
					})),
				],
			});
		}
	}
	for (const s of staged) {
		if (liveName !== null && s.attachment !== liveName) continue;
		out.push({
			id: `staged:${s.id}`,
			kind: "staged",
			action: "send a held prompt",
			target: state.status === null ? "this window" : state.status.attachment,
			scope: `${bytesOf(s.text)} bytes · held here, not sent · nothing has been asked of the agent`,
			consequence:
				"releasing asks for the prompt to be sent exactly as it is written; it still waits for whatever the mode requires",
			approval: "stage",
			expiresAtMs: null,
			digest: null,
			text: s.text,
			control: { kind: "release", id: s.id },
			detail: [],
		});
	}
	return out;
}

const interventionAction = (operation: "steer" | "queue" | "stop", harness: "pi" | "codex" | "acp"): string =>
	operation === "stop"
		? `stop the run that is open in ${harnessDisplayName(harness)}`
		: operation === "steer"
			? `steer the run that is open in ${harnessDisplayName(harness)}`
			: `queue a follow-up for ${harnessDisplayName(harness)}`;

const interventionConsequence = (operation: "steer" | "queue" | "stop", harness: "pi" | "codex" | "acp"): string =>
	operation === "stop"
		? harness === "codex"
			? "Codex interrupts the turn named above; a later turn is untouched"
			: harness === "acp"
				? "Exact Studio Stop is unavailable for ACP v1; use terminal cancel instead"
				: "Pi aborts the run that is open and answers when it is idle; a later run is untouched"
		: operation === "steer"
			? "it changes the run that is open, so it becomes part of what that run's evidence reflects"
			: "it waits for the run that is open to end, then becomes a turn of its own";

/** How many items are waiting, in one line, for the bar that is shown when the surface is folded. */
export function reviewSummary(items: readonly ReviewItem[]): string | null {
	if (items.length === 0) return null;
	const waiting = items.filter((i) => i.kind !== "staged" && i.approval !== "evidence");
	const held = items.filter((i) => i.kind === "staged");
	const parts: string[] = [];
	if (waiting.length > 0) parts.push(`${waiting.length} waiting on you: ${kinds(waiting)}`);
	if (held.length > 0) parts.push(`${held.length} held`);
	const outcomes = items.length - waiting.length - held.length;
	if (outcomes > 0) parts.push(`${outcomes} outcome${outcomes === 1 ? "" : "s"}`);
	return parts.join(" · ");
}

const KIND_WORD: Readonly<Record<ReviewItem["kind"], string>> = {
	prompt: "a prompt",
	attempt: "an attempt brief",
	steer: "a steer",
	queue: "a queued follow-up",
	stop: "a stop",
	native: "a native approval",
	staged: "a held prompt",
	receipt: "a Stop receipt",
	outcome: "an outcome",
};

function kinds(items: readonly ReviewItem[]): string {
	const counts = new Map<ReviewItem["kind"], number>();
	for (const item of items) counts.set(item.kind, (counts.get(item.kind) ?? 0) + 1);
	return [...counts].map(([kind, n]) => (n === 1 ? KIND_WORD[kind] : `${n} × ${KIND_WORD[kind]}`)).join(", ");
}
