// Workbench state. Pure: no DOM, no network, no clock (times are passed in). One owner for what the page knows of the live session: what
// the broker last said (status), the private transcript it served, the one prompt in flight, and the grant, which lives here in memory
// only. Nothing is inferred: a state is what the broker reported; a lost broker is "unreachable", never "ended".

import type { ActivityDescriptor } from "../../../protocol/private-activity.ts";
import { endoWorkbenchRunPinV0 } from "../../../protocol/workbench-http.ts";
import type {
	InterventionOperation,
	InterventionState,
	OpenMessage,
	ReasoningRelay,
	TranscriptItem,
	WorkbenchAuthority,
	WorkbenchCommand,
	WorkbenchInterrupt,
	WorkbenchIntervention,
	WorkbenchReply,
	WorkbenchRequest,
	WorkbenchStatus,
	WorkspaceHostStatus,
} from "./workbench-wire.ts";

export const MAX_ITEMS = 400;
/** The page's own bound on the text it holds (UTF-16 units), the broker's 2 MiB mirrored: older items go first, and are counted. */
export const MAX_TEXT = 2 * 1024 * 1024;

export interface WorkbenchState {
	/**
	 * unknown until the first status answer; `available` on a live Pi workbench; `workspace` on a workspace host (tasks and evidence, no
	 * harness: `endo workspace open`); absent on a server that has neither (the read-only Studio).
	 */
	availability: "unknown" | "available" | "workspace" | "absent";
	status: WorkbenchStatus | null;
	/** What a workspace host last said (only when `availability` is `workspace`). It has no session, run or offer to report. */
	host: WorkspaceHostStatus | null;
	statusAt: Date | null;
	information: "unrequested" | "acquiring" | "unsupported" | "received";
	launchId: string | null;
	/** The operator grant: held in memory only, dropped when the broker says the page is no longer paired. */
	grant: string | null;
	items: TranscriptItem[];
	/**
	 * Latest incorporated evidence sequence per retained folded row (`row.seq -> lastUpdatedSeq`), strictly bounded to
	 * retained rows (`<= MAX_ITEMS`). Separates chronological display position (`row.seq`) from evidence recency so
	 * local trimming retains newly refreshed folded rows over unrelated older items while still evicting stale rows.
	 */
	itemEvidenceSeq: Readonly<Record<number, number>>;
	/** What the source said its activity reports can show. Presentation only: no offer, grant or request reads it. */
	activityDescriptor: ActivityDescriptor | null;
	watermark: number;
	evicted: number;
	/** Items this page let go of to stay within its own bound (the broker may still hold them). */
	trimmed: number;
	/** The assistant message being written, as of the last read. Never a message: replaced by the completed one. */
	open: OpenMessage | null;
	/** What the source said it relays of model-provided reasoning, or null before the first transcript read. */
	reasoning: ReasoningRelay | null;
	command: WorkbenchCommand | null;
	/** Every intervention the broker holds for this launch, as it last reported them (a reply to a request is merged in by id). */
	interventions: WorkbenchIntervention[];
	/**
	 * What this page holds: the mode in effect, what bounds the agent, and the standing session authority with its basis and any
	 * configured budget. Its own route, because `status` is gated by exact shape (docs/designs/develop-control-plane-everyday.md §0).
	 */
	authority: WorkbenchAuthority | null;
	interruptTarget: string | null;
	promptGeneration: string | null;
	runPin: string | null;
	notice: {
		operation: WorkbenchRequest["kind"];
		failure: Extract<WorkbenchReply, { kind: "failure" }>;
		id: number;
	} | null;
	/** The last interruption this page requested, and whether one is in flight. `accepted` is not `confirmed-interrupted`. */
	interrupt: { view: WorkbenchInterrupt | null; at: Date | null; pending: boolean };
	busy: boolean;
	problem: string | null;
	/** The last attempt did not reach the broker at all. It says nothing about whether the session ended. */
	unreachable: boolean;
	/**
	 * This registration ended, for good: a new launch gets a new one. Set together with `unreachable`, so that nothing is offered or read
	 * as current, and said in its own words. It does not say the agent ended: `unjoin` at its terminal closes a registration too.
	 */
	closed: boolean;
	/**
	 * Bounded following of the live session: a read every few seconds while on. On when the page opens (the operator's decision of
	 * 2026-11-14: a conversation that does not move reads as broken); the operator can switch it off, and a hidden page reads nothing.
	 */
	follow: boolean;
	/** Which surface DEVELOP shows: the live conversation, or a recorded session. */
	view: "live" | "recorded";
}

export const initialWorkbench = (): WorkbenchState => ({
	availability: "unknown",
	status: null,
	host: null,
	statusAt: null,
	information: "unrequested",
	launchId: null,
	grant: null,
	items: [],
	itemEvidenceSeq: {},
	activityDescriptor: null,
	watermark: 0,
	evicted: 0,
	trimmed: 0,
	open: null,
	reasoning: null,
	command: null,
	interventions: [],
	authority: null,
	interruptTarget: null,
	promptGeneration: null,
	runPin: null,
	notice: null,
	interrupt: { view: null, at: null, pending: false },
	busy: false,
	problem: null,
	unreachable: false,
	closed: false,
	follow: true,
	view: "live",
});

/** Statuses that say an activity has not reported its end yet. */
const OPEN: ReadonlySet<string> = new Set(["requested", "running", "in-progress"]);

export class WorkbenchReadGeneration {
	current = 0;
	#pair: symbol | null = null;
	beginPair() {
		this.#pair = Symbol();
		return { kind: "pair", id: this.#pair } as const;
	}
	beginRead() {
		return { kind: "read", epoch: this.current, pair: this.#pair } as const;
	}
	acceptResume(epoch: number, held: WorkbenchState): boolean {
		if (epoch !== this.current || this.#pair !== null || held.grant !== null || held.status?.paired !== true)
			return false;
		this.current += 1;
		return true;
	}
	invalidate(): void {
		this.#pair = null;
		this.current += 1;
	}
	accept(
		ticket: ReturnType<WorkbenchReadGeneration["beginPair" | "beginRead"]>,
		held: WorkbenchState,
		reply: WorkbenchReply,
	): boolean {
		if (ticket.kind === "pair") {
			if (ticket.id !== this.#pair) return false;
			this.#pair = null;
			if (reply.kind === "grant") this.current += 1;
			return true;
		}
		if (reply.kind === "grant") return false;
		const pending = this.#pair !== null && ticket.pair === this.#pair;
		const grantLost =
			(reply.kind === "failure" && reply.status === 401 && reply.code === "grant-required") ||
			((reply.kind === "status" || reply.kind === "host") &&
				!reply.record.paired &&
				(held.grant !== null || pending));
		if (grantLost && pending) this.#pair = null;
		if (ticket.epoch !== this.current) return false;
		if (
			reply.kind === "absent" ||
			((reply.kind === "status" || reply.kind === "host") &&
				held.launchId !== null &&
				held.launchId !== reply.record.launchId) ||
			(reply.kind === "status" &&
				(reply.record.connection === "disconnected" ||
					(held.status !== null &&
						(held.status.session !== reply.record.session || held.status.target !== reply.record.target))))
		)
			this.invalidate();
		else if (grantLost) this.current += 1;
		return true;
	}
}

export type WorkbenchAction =
	| { type: "started" }
	| { type: "finished" }
	| { type: "information-started" }
	| { type: "notice"; notice: WorkbenchState["notice"] }
	| { type: "reply"; reply: WorkbenchReply; at: Date; statusRead?: boolean; informationRead?: boolean }
	| { type: "interrupt-started" }
	| { type: "interrupt-failed"; targetTurnId: string; unknown: boolean }
	| { type: "interrupt-dismissed" }
	| { type: "follow"; on: boolean }
	| { type: "view"; view: "live" | "recorded" }
	| { type: "unpair" }
	| { type: "closed" };

/**
 * The workbench terminal's own command, when the composer's whole text is one (a mirror of protocol/workbench.ts,
 * `endoWorkbenchTerminalCommandInV0`; a test keeps them equal). Sent from here it would reach the agent as chat, so the page does not ask.
 */
export type TerminalCommand = "attempt" | "pair" | "control" | "revoke" | "unjoin";
const BARE_COMMANDS: readonly TerminalCommand[] = ["pair", "control", "revoke", "unjoin"];
export function terminalCommandIn(text: string): { command: TerminalCommand; argument: string | null } | null {
	const words = text.trim().split(/\s+/);
	const bare = BARE_COMMANDS.find((command) => command === words[0]);
	if (words.length === 1 && bare !== undefined) return { command: bare, argument: null };
	if (words[0] !== "attempt") return null;
	if (words.length === 1) return { command: "attempt", argument: null };
	return words.length === 2 && /^endo\.attempt\./.test(words[1] as string)
		? { command: "attempt", argument: words[1] as string }
		: null;
}

/** Why the composer will not ask for a message that is a terminal command: where that command goes instead. */
export function terminalCommandWords(found: { command: TerminalCommand }): string {
	if (found.command === "unjoin")
		return "This is the attached terminal's `unjoin` command. A browser prompt does not detach a session.";
	if (found.command === "revoke")
		return 'This is the workbench terminal\'s `revoke` command, not a message. Sent from here it would go to the agent as chat and revoke nothing. To end session authority from this page, use "Give up session authority" above; or type `revoke` at the attached terminal.';
	if (found.command === "control")
		return "This is the workbench terminal's `control` command, not a message. Sent from here it would go to the agent as chat and grant nothing. Session authority is granted only at the attached terminal: type it there.";
	return found.command === "pair"
		? "This is the workbench terminal's `pair` command, not a message. Sent from here it would go to the agent as chat. Type it at the attached terminal."
		: "This is the workbench terminal's `attempt` command, not a message. Sent from here it would go to the agent as chat: it would not send the attempt's brief, and nothing would record it as the attempt. Type it at the attached terminal, or use \"Request sending … to Pi\" under the attempt in Task.";
}

export const commandOpen = (c: WorkbenchCommand | null): boolean =>
	c !== null && (c.state === "awaiting-approval" || c.state === "dispatching");

/** An intervention still moving: waiting for the terminal, being sent, or sent and waiting for Pi. */
export const interventionOpen = (i: WorkbenchIntervention): boolean =>
	i.state === "awaiting-approval" || i.state === "dispatching" || i.state === "sent";
/** An evidence check still running: the page reads again until it ends. */
export const checkRunning = (i: WorkbenchIntervention): boolean => i.consumption?.status === "checking";
export const anyOpen = (s: WorkbenchState): boolean =>
	commandOpen(s.command) ||
	s.interventions.some((i) => interventionOpen(i) || checkRunning(i)) ||
	(interruptReceiptToRead(s) !== null && (s.status?.run === "active" || s.interrupt.view?.state === "pending")) ||
	(s.status?.codex?.pendingNativeApprovals.length ?? 0) > 0 ||
	(s.status?.acp?.pendingNativePermissions.length ?? 0) > 0;
export function interruptReceiptToRead(s: WorkbenchState): string | null {
	const v = s.interrupt.view;
	return v !== null &&
		v.runEnded === null &&
		(v.state === "pending" || v.state === "accepted" || v.state === "unknown")
		? v.requestId
		: null;
}
/** The STOP in flight, if any. */
export const stopInFlight = (s: WorkbenchState): WorkbenchIntervention | null =>
	s.interventions.find((i) => i.operation === "stop" && interventionOpen(i)) ?? null;

const emptyTranscript = {
	items: [],
	itemEvidenceSeq: {},
	activityDescriptor: null,
	watermark: 0,
	evicted: 0,
	trimmed: 0,
	open: null,
	reasoning: null,
};

function withoutSessionInformation(status: WorkbenchStatus | null): WorkbenchStatus | null {
	if (status?.sessionInformation === undefined) return status;
	const { sessionInformation: _, ...ordinary } = status;
	return ordinary;
}

/** The last status of a closed attachment: it offers nothing, and what only a paired page was given is gone. */
function closedStatus(status: WorkbenchStatus | null): WorkbenchStatus | null {
	const kept = withoutSessionInformation(status);
	if (kept === null) return null;
	const { codex, acp } = kept;
	const none = { offered: false, reason: "This attachment closed." };
	return {
		...kept,
		paired: false,
		offers: { prompt: none, attempt: none, steer: none, queue: none, stop: none },
		command: null,
		interventions: [],
		...(codex === undefined
			? {}
			: {
					codex: {
						...codex,
						threadId: null,
						activeTurnId: null,
						usage: null,
						pendingNativeApprovals: [],
						recentNativeApprovals: [],
					},
				}),
		...(acp === undefined
			? {}
			: {
					acp: {
						...acp,
						sessionId: null,
						lastTurnFailure: null,
						contextUsage: null,
						plan: null,
						pendingNativePermissions: [],
						recentNativePermissions: [],
					},
				}),
	};
}

export function reduceWorkbench(state: WorkbenchState, action: WorkbenchAction): WorkbenchState {
	// Final: a reply that was still on its way when the attachment closed must not bring anything back.
	if (state.closed && action.type !== "finished" && action.type !== "view") return state;
	switch (action.type) {
		case "started":
			return { ...state, busy: true };
		case "finished":
			return { ...state, busy: false };
		case "information-started":
			return state.information === "unrequested" ? { ...state, information: "acquiring" } : state;
		case "notice":
			return { ...state, notice: action.notice };
		case "interrupt-started":
			return { ...state, interrupt: { view: null, at: null, pending: true } };
		case "interrupt-failed":
			return {
				...state,
				interrupt: {
					...state.interrupt,
					pending: false,
					view: action.unknown
						? {
								schemaVersion: "endo.workbench-authority.v0",
								requestId: null,
								targetTurnId: action.targetTurnId,
								state: "unknown",
								reason: null,
								authorizedBy: null,
								runEnded: null,
							}
						: null,
				},
			};
		case "interrupt-dismissed":
			return { ...state, interrupt: { view: null, at: null, pending: false } };
		case "follow":
			return { ...state, follow: action.on };
		case "view":
			return { ...state, view: action.view };
		case "unpair":
			return {
				...state,
				grant: null,
				status: withoutSessionInformation(state.status),
				information: "unrequested",
				authority: null,
				interruptTarget: null,
				promptGeneration: null,
				runPin: null,
				...emptyTranscript,
			};
		case "closed":
			return {
				...initialWorkbench(),
				availability: state.availability,
				status: closedStatus(state.status),
				statusAt: state.statusAt,
				launchId: state.launchId,
				follow: state.follow,
				view: state.view,
				unreachable: true,
				closed: true,
			};
		case "reply":
			return apply(state, action.reply, action.at, action.statusRead, action.informationRead);
	}
}

export function shouldReadSessionInformation(state: WorkbenchState): boolean {
	return (
		state.information !== "unsupported" &&
		!state.unreachable &&
		state.status?.connection === "connected" &&
		state.status.paired &&
		state.grant !== null
	);
}

function apply(
	state: WorkbenchState,
	reply: WorkbenchReply,
	at: Date,
	statusRead = false,
	informationRead = false,
): WorkbenchState {
	switch (reply.kind) {
		case "absent":
			return { ...initialWorkbench(), availability: "absent", view: "recorded" };
		case "status": {
			const { sessionInformation, ...ordinary } = reply.record;
			const status = ordinary;
			// A different launch is a different process: nothing held from the old one (grant, text, a prompt) belongs to it.
			const fresh =
				(state.launchId !== null && state.launchId !== status.launchId) ||
				(state.status !== null &&
					(state.status.session !== status.session || state.status.target !== status.target));
			const base = fresh ? { ...initialWorkbench(), view: state.view, follow: state.follow } : state;
			// The broker says the session is DISCONNECTED (its answer, not a failure to reach it): the private text it held is gone, so the
			// page forgets its copy too. An unreachable broker is a different thing and clears nothing.
			const gone = status.connection === "disconnected" || !status.paired;
			const eligible = status.connection === "connected" && status.paired && base.grant !== null;
			const information = !eligible
				? "unrequested"
				: sessionInformation !== undefined
					? "received"
					: informationRead || base.information === "unsupported"
						? "unsupported"
						: "unrequested";
			return {
				...base,
				...(gone ? emptyTranscript : {}),
				availability: "available",
				status: eligible && sessionInformation !== undefined ? { ...status, sessionInformation } : status,
				host: null,
				statusAt: at,
				information,
				launchId: status.launchId,
				// The broker holds one grant: if it says this page is not paired, the grant we hold is no longer one.
				grant: gone ? null : base.grant,
				command: status.command,
				interventions: status.interventions,
				// A different launch has a different authority; the next read of its own route replaces it.
				authority: fresh ? null : base.authority,
				interruptTarget:
					gone || status.run !== "active" || base.status?.run !== "active" ? null : base.interruptTarget,
				promptGeneration: gone || status.run !== "idle" ? null : base.promptGeneration,
				runPin:
					gone || status.run !== "active" || status.codex?.activeTurnId !== base.status?.codex?.activeTurnId
						? null
						: base.runPin,
				// A run that started after this page's interruption is a different run: the interruption's outcome is history and the strip
				// goes back to naming the control for the run that is open now.
				interrupt:
					fresh || (base.status !== null && base.status.run !== "active" && status.run === "active")
						? { view: null, at: null, pending: false }
						: base.interrupt,
				problem: null,
				unreachable: false,
			};
		}
		case "authority": {
			// The authority names its launch: one read from a previous launch is not this launch's authority.
			if (state.launchId !== null && reply.record.launchId !== state.launchId) return state;
			// A page that no longer holds the authority cannot be what an interruption under it was for; the next request says so itself.
			return { ...state, authority: reply.record };
		}
		case "interrupt-target": {
			if (state.status?.target !== reply.record.target) return state;
			const target = reply.record.targetTurnId;
			const previous = state.interrupt.view;
			return {
				...state,
				interruptTarget: target,
				interrupt:
					target !== null && previous !== null && previous.targetTurnId !== target
						? { view: null, at: null, pending: false }
						: state.interrupt,
			};
		}
		case "prompt-target":
			return state.grant === null || state.status?.target !== reply.record.target || state.status.run !== "idle"
				? state
				: { ...state, promptGeneration: reply.record.idleGeneration };
		case "run-target":
			return state.grant === null || state.status?.target !== reply.record.target || state.status.run !== "active"
				? state
				: { ...state, runPin: endoWorkbenchRunPinV0(reply.record) };
		case "interrupt":
			return { ...state, interrupt: { view: reply.record, at, pending: false } };
		case "host": {
			const host = reply.record;
			// A different launch is a different process: nothing held from the old one belongs to it.
			const fresh = state.launchId !== null && state.launchId !== host.launchId;
			const base = fresh ? { ...initialWorkbench(), view: state.view } : state;
			return {
				...base,
				...emptyTranscript,
				availability: "workspace",
				status: null,
				host,
				statusAt: at,
				information: "unrequested",
				launchId: host.launchId,
				// The host holds one grant: if it says this page is not paired, the grant we hold is no longer one.
				grant: host.paired ? base.grant : null,
				problem: null,
				unreachable: false,
			};
		}
		case "transcript": {
			const t = reply.record;
			if (state.launchId !== t.launchId || state.grant === null || state.status?.connection !== "connected")
				return state;
			if (t.watermark < state.watermark) return state;
			const items = [...state.items];
			const itemEvidenceSeq: Record<number, number> = { ...state.itemEvidenceSeq };
			for (const item of t.items) {
				if (item.seq <= state.watermark) continue;
				// A later report folds into its occurrence's first row when that row is the same kind of activity, from the same
				// source and turn, under the same identity, and follows a valid non-regressive lifecycle transition.
				// For `acp-live`, projected `callId` is disjoint and independent of mutable presentation (`name`, `category`,
				// `fields`), so partial metadata updates while requested, running, or settled (same terminal status or degraded
				// to `unknown`) fold cleanly without reopening settled tools or changing Pi/Codex semantics.
				const isAcpToolUpdate = item.kind === "tool" && item.source === "acp-live" && item.callId !== null;
				const at =
					item.kind !== "message" && item.kind !== "run" && item.occurrence < item.seq
						? items.findIndex((x) => {
								if (x.kind !== item.kind || x.source !== item.source || x.turn !== item.turn) return false;
								if (isAcpToolUpdate && x.kind === "tool") {
									// Correlate by stable disjoint `(occurrence, callId, turn)` even if the original first seq
									// was evicted from the broker's 400-item ring buffer before Studio read this turn.
									if (x.occurrence !== item.occurrence || x.callId !== item.callId) return false;
									if (x.status === "requested") return true;
									if (x.status === "running") return item.status !== "requested";
									// Settled: allow same-status metadata update or degradation to `unknown`; never reopen or flip completed <-> failed.
									return x.status === item.status || item.status === "unknown";
								}
								return (
									x.seq === item.occurrence &&
									x.category === item.category &&
									(x.kind === "tool" && item.kind === "tool"
										? x.name === item.name && x.callId === item.callId
										: x.kind !== "tool" &&
											item.kind !== "tool" &&
											x.nativeRef === item.nativeRef &&
											(x.kind !== "activity" || item.kind !== "activity" || x.name === item.name)) &&
									(x.status === "requested" || (OPEN.has(x.status) && !OPEN.has(item.status)))
								);
							})
						: -1;
				const existing = items[at];
				if (
					existing !== undefined &&
					existing.kind === item.kind &&
					item.kind !== "message" &&
					item.kind !== "run"
				) {
					items[at] = isAcpToolUpdate
						? ({
								...existing,
								name: item.name,
								category: item.category,
								status: item.status,
								fields: item.fields,
							} as typeof item)
						: ({
								...existing,
								status: item.status,
								fields: [
									...(existing as typeof item).fields.filter(
										(f) => !item.fields.some((next) => next.label === f.label),
									),
									...item.fields,
								],
							} as typeof item);
					itemEvidenceSeq[existing.seq] = Math.max(itemEvidenceSeq[existing.seq] ?? existing.seq, item.seq);
				} else items.push(item);
			}
			// The cursor is what was RECEIVED: when more pages follow, it is the last item of this one, not the broker's highest number,
			// so a later page that fails is read again and nothing is skipped.
			const cursor = t.more ? (t.items.at(-1)?.seq ?? state.watermark) : t.watermark;
			const kept = bounded(items, itemEvidenceSeq);
			return {
				...state,
				items: kept.items,
				itemEvidenceSeq: kept.itemEvidenceSeq,
				activityDescriptor: t.descriptor,
				watermark: Math.max(state.watermark, cursor),
				evicted: t.evicted,
				trimmed: state.trimmed + (items.length - kept.items.length),
				// Every page carries the snapshot as of its own read: the last one read is the newest.
				open: t.open,
				reasoning: t.reasoning,
				problem: null,
			};
		}
		case "grant":
			return {
				...state,
				...emptyTranscript,
				grant: reply.record.grant,
				status: withoutSessionInformation(state.status),
				information: "unrequested",
				promptGeneration: null,
				runPin: null,
				problem: null,
			};
		case "command":
			return { ...state, command: reply.record, problem: null };
		case "intervention": {
			// A reply to a request or a check: merged by id, so it shows now and the next status confirms it.
			const known = state.interventions.some((i) => i.proposalId === reply.record.proposalId);
			const merged = known
				? state.interventions.map((i) => (i.proposalId === reply.record.proposalId ? reply.record : i))
				: [...state.interventions, reply.record];
			return { ...state, interventions: merged, problem: null };
		}
		case "failure": {
			// 401 on a grant-gated route: the page is not (or no longer) paired. Say so; do not keep a grant the broker refused.
			const unpaired = reply.status === 401 && reply.code === "grant-required";
			const unreachable =
				statusRead ||
				(reply.status === 0 && reply.code === "") ||
				reply.code === "attachment-unavailable" ||
				reply.code === "attachment-gone" ||
				reply.code === "attachment-not-found";
			return {
				...state,
				...(unpaired ? emptyTranscript : {}),
				grant: unpaired ? null : state.grant,
				status: unpaired || unreachable ? withoutSessionInformation(state.status) : state.status,
				information: unpaired || unreachable ? "unrequested" : state.information,
				promptGeneration: unpaired ? null : state.promptGeneration,
				runPin: unpaired || reply.code === "stale-run-target" ? null : state.runPin,
				problem: reply.message,
				unreachable,
			};
		}
	}
}

const textOf = (item: TranscriptItem): number =>
	item.kind === "message"
		? item.parts.reduce((sum, part) => sum + part.text.length, 0)
		: item.kind === "run"
			? (item.stopReason?.length ?? 0)
			: JSON.stringify(item).length;
const evidenceSeqOf = (item: TranscriptItem, itemEvidenceSeq: Readonly<Record<number, number>>): number =>
	itemEvidenceSeq[item.seq] ?? item.seq;

/**
 * At most MAX_ITEMS items and MAX_TEXT of text, ranked by latest incorporated evidence sequence (always keeping the
 * single newest-evidence item) while preserving chronological first-seen display order.
 */
function bounded(
	items: TranscriptItem[],
	itemEvidenceSeq: Readonly<Record<number, number>>,
): { items: TranscriptItem[]; itemEvidenceSeq: Readonly<Record<number, number>> } {
	const sizes = items.map(textOf);
	let totalText = 0;
	for (const size of sizes) totalText += size;
	if (items.length <= MAX_ITEMS && totalText <= MAX_TEXT) {
		return { items, itemEvidenceSeq };
	}
	const order = Array.from({ length: items.length }, (_, i) => i).sort((a, b) => {
		const recDiff = evidenceSeqOf(items[b]!, itemEvidenceSeq) - evidenceSeqOf(items[a]!, itemEvidenceSeq);
		return recDiff !== 0 ? recDiff : b - a;
	});
	const keep = new Set<number>();
	let keptText = 0;
	const limit = Math.min(order.length, MAX_ITEMS);
	for (let rank = 0; rank < limit; rank += 1) {
		const idx = order[rank]!;
		const size = sizes[idx]!;
		if (rank > 0 && keptText + size > MAX_TEXT) break;
		keptText += size;
		keep.add(idx);
	}
	const kept: TranscriptItem[] = [];
	const nextEvidenceSeq: Record<number, number> = {};
	for (let i = 0; i < items.length; i += 1) {
		if (!keep.has(i)) continue;
		const item = items[i]!;
		kept.push(item);
		const last = itemEvidenceSeq[item.seq];
		if (last !== undefined && last > item.seq) nextEvidenceSeq[item.seq] = last;
	}
	return { items: kept, itemEvidenceSeq: nextEvidenceSeq };
}

/** One line for the run strip, from what the broker reported and nothing more. */
export function runStripWords(status: WorkbenchStatus | null, unreachable: boolean, closed = false): string {
	if (closed) return "closed: no longer joined to this Studio";
	if (status === null) return unreachable ? "connection unknown: the broker did not answer" : "not read yet";
	if (unreachable) return `connection unknown: the broker did not answer (last reported: ${describe(status)})`;
	return describe(status);
}
/** Said wherever a closed attachment is still shown. That the session itself ended is not known, so it is not said. */
export const CLOSED_WORDS = "This attachment closed: it is no longer joined to this Studio.";
function describe(status: WorkbenchStatus): string {
	if (status.connection === "disconnected") return "disconnected: no admitted connection now";
	return status.run === "active" ? "connected · run active" : status.run === "idle" ? "connected · idle" : "connected";
}

/**
 * Whether this page's standing session authority covers an operation, as the broker last said on its own route. It only decides WORDS
 * (a button says "Send", a hint says nobody will be asked): the broker decides, per request, whether a request is authorised, and a
 * request it does not cover simply waits for the terminal. `stop` is the historical name of `interrupt`.
 */
export function controlCovers(
	authority: WorkbenchAuthority | null,
	operation: "prompt" | InterventionOperation,
): boolean {
	const a = authority?.authority;
	if (a === undefined || a.state !== "active" || !a.holder) return false;
	return a.operations.includes(operation === "stop" ? "interrupt" : operation);
}

/** What bounds the agent, in the page's words, from the authority's own record: the profile asked for, never the observed level. */
export const PROFILE_WORDS: Readonly<Record<"none" | "workspace" | "restricted", string>> = {
	none: "no configured boundary",
	workspace: "workspace boundary",
	restricted: "restricted profile",
};

/**
 * The protection's observed state, in one clause beside the profile the operator asked for. A boundary is only ever called enforced when
 * it was observed as enforced, and an unenforced launch is not called a failure when it asked for no profile: nothing was promised.
 */
export function protectionWords(authority: WorkbenchAuthority | null): string {
	const p = authority?.protection;
	if (p === undefined) return "protection not reported";
	if (p.state === "enforced") return `enforced at ${p.level}${p.mechanism === null ? "" : ` (${p.mechanism})`}`;
	if (p.state === "not-enforced") return "not enforced";
	return "unknown";
}

/** Which step of a request's chain authorised it, in words that never call a grant-authorised send a typed approval. */
export function authorisedStepWords(by: "terminal" | "session-grant" | null): string {
	return by === "session-grant" ? "authorised by the session authority" : "approved in the terminal";
}

export const CONTROL_END_WORDS: Readonly<Record<string, string>> = {
	expired: "its time ran out",
	"budget-spent": "its count of sends was used up",
	"revoked-on-terminal": "it was revoked in the terminal",
	"revoked-by-page": "this page gave it up",
	"re-paired": "a page was paired again",
	"session-changed": "the connected session is not the one it was granted for",
	"runner-changed": "the identified runner is not the one it was granted for",
	"workspace-changed": "the workspace is not the one it was granted for",
	"protection-lost": "the agent's execution boundary is no longer observed as enforced",
	"policy-changed": "the launch's policy changed",
	closing: "the session is closing",
};

export const MODE_WORDS: Readonly<Record<"everyday" | "protected" | "strict", string>> = {
	everyday: "Everyday",
	protected: "Protected",
	strict: "Strict",
};

/** The prompt's state line. A send a session authority authorised is never worded as approved by the operator. */
export function commandWords(c: {
	state: string;
	authorizedBy: "terminal" | "session-grant" | null;
	reason?: string | null;
}): string {
	if (c.state === "refused" && c.reason === "agent-refused") return "Sent, and the agent refused it";
	if (c.state === "dispatching" && c.authorizedBy === "session-grant")
		return "Authorised by the session authority. Sending to the runtime";
	return COMMAND_WORDS[c.state] ?? c.state;
}

export const COMMAND_WORDS: Readonly<Record<string, string>> = {
	"awaiting-approval": "Waiting for you to approve it in the attached terminal",
	dispatching: "Approved. Sending to the runtime",
	sent: "Sent to the agent",
	accepted: "Accepted by the runtime",
	answered: "Sent, and the agent ended its turn",
	unknown:
		"Sent, but the runtime's reply was not seen. It may have started: check the conversation before sending another",
	refused: "Not sent",
};
/** ACP's code for authentication required. Agents also use it when a plan does not cover the request. */
const ACP_AUTH_REQUIRED_CODE = -32000;
/** What an agent's refusal says: its JSON-RPC error code, and what ACP means by it. The agent's own message is not relayed. */
export function agentRefusalWords(errorCode: number): string {
	return errorCode === ACP_AUTH_REQUIRED_CODE
		? `JSON-RPC error ${errorCode}, ACP's code for authentication required. Check the sign-in and the plan in the agent's own tool`
		: `JSON-RPC error ${errorCode}. The agent's own message is not shown here`;
}

export const REFUSAL_WORDS: Readonly<Record<string, string>> = {
	"stale-prompt-target": "the original idle target changed before dispatch",
	withdrawn: "it was withdrawn before it was approved",
	"superseded-by-stop":
		"a stop was requested while it was still waiting for approval, so it was cancelled and never sent",
	"authorization-for-another-proposal": "the approval was for another request",
	"authorization-for-another-session": "the approval was for another session",
	"authorization-for-another-attachment": "the approval was for another attachment",
	"proposal-tampered": "the request no longer matched what was approved",
	"proposal-for-another-session": "the request was for another session",
	"no-active-run": "no run was open any more",
	"run-changed": "a different run was open by the time it could be sent",
	"runner-changed": "the identified runner changed before it could be sent",
	"runtime-failed": "the runtime did not answer",
	"not-authorized": "it was withdrawn or the page was no longer paired",
	"authorization-denied": "it was declined in the terminal",
	"approval-timed-out": "no approval was typed in time",
	"authorization-expired": "the approval window had passed",
	"session-ended": "the session had ended",
	"run-active": "a run had opened meanwhile",
	"capability-unavailable": "the runtime does not offer it",
	duplicate: "it duplicated another prompt",
	"runtime-refused": "the runtime did not accept it",
	"attempt-changed": "the work attempt it carried no longer allowed it (see the attached terminal)",
	"attempt-not-recorded": "the work attempt's authorisation could not be recorded, so it was not sent",
};

export const OPERATION_WORDS: Readonly<Record<InterventionOperation, { name: string; delivery: string }>> = {
	steer: {
		name: "Steer",
		delivery:
			"Delivered to the run that is open, after the current turn's tool calls and before the next model request. It changes a run; it does not start one.",
	},
	queue: {
		name: "Queue",
		delivery:
			"Delivered to the run that is open when the agent has no more tool calls or steering. It changes a run; it does not start one.",
	},
	stop: {
		name: "Stop",
		delivery:
			"Asks Pi to abort the run that is open. Pi answers only once it is idle: a request, not an immediate stop.",
	},
};

export const harnessDisplayName = (harness: "pi" | "codex" | "acp" | undefined): string =>
	harness === "codex" ? "Codex" : harness === "acp" ? "ACP" : "Pi";

export function operationWordsFor(
	op: InterventionOperation,
	harness: "pi" | "codex" | "acp" | undefined = "pi",
): { name: string; delivery: string } {
	if (harness === "acp") {
		if (op === "stop")
			return {
				name: "Stop",
				delivery:
					"Unavailable in Studio for ACP v1: session/cancel has no turn target or acknowledgement. Use `cancel` in the attached terminal instead.",
			};
		if (op === "steer")
			return {
				name: "Steer",
				delivery: "Unsupported for ACP v1: ACP v1 exposes no active-run steering method.",
			};
		return {
			name: "Queue",
			delivery: "Unsupported for ACP v1: ACP v1 exposes no follow-up queue method.",
		};
	}
	if (harness !== "codex") return OPERATION_WORDS[op];
	if (op === "stop")
		return {
			name: "Stop",
			delivery:
				"Sends a targeted turn/interrupt for the active Codex turn. Acknowledgement means Codex accepted the interrupt; turn interruption is reported separately when the turn completes.",
		};
	if (op === "steer")
		return {
			name: "Steer",
			delivery:
				"Sends a targeted turn/steer bound to the active Codex turn (only when admitted). It does not start a new turn.",
		};
	return {
		name: "Queue",
		delivery: "Unsupported for Codex: Codex App Server exposes no Pi-equivalent follow-up queue.",
	};
}

/** One line for an intervention's state, saying no more than is known. */
export function interventionWords(
	i: WorkbenchIntervention,
	harness: "pi" | "codex" | "acp" | undefined = "pi",
): string {
	const name = harnessDisplayName(harness);
	const state: InterventionState = i.state;
	switch (state) {
		case "awaiting-approval":
			return "Requested. Waiting for you to approve it in the attached terminal";
		case "dispatching":
			return i.authorizedBy === "session-grant"
				? `Authorised by the session authority. Being sent to ${name}`
				: `Approved in the terminal. Being sent to ${name}`;
		case "sent":
			return i.operation === "stop"
				? harness === "codex"
					? "Sent targeted turn/interrupt to Codex. Waiting for acknowledgement"
					: "Sent to Pi. Waiting for its reply (Pi answers a stop once the run is idle)"
				: `Sent to ${name}. Waiting for its reply`;
		case "accepted":
			return i.operation === "stop"
				? harness === "codex"
					? "Codex acknowledged the targeted turn/interrupt request"
					: "Pi acknowledged the stop request"
				: `${name} accepted it. That is a reply, not proof the message was used`;
		case "refused":
			return i.reason === "runtime-refused" ? `${name} refused it` : "Not sent";
		case "unknown":
			return `Outcome unknown: it was sent, and ${name}'s reply was not seen. It may have taken effect`;
	}
}
export function runEndWordsFor(
	end: "completed" | "aborted" | "failed" | "unclassified",
	harness: "pi" | "codex" | "acp" | undefined = "pi",
): string {
	if (harness === "acp") {
		switch (end) {
			case "completed":
				return "has ended: completed, as the ACP agent reported";
			case "aborted":
				return "has ended: cancelled, as the ACP agent reported";
			case "failed":
				return "has ended: failed, as the ACP agent reported";
			case "unclassified":
				return "has ended with no classified outcome: the ACP agent reported no terminal stop reason";
		}
	}
	if (harness !== "codex") return RUN_END_WORDS[end];
	switch (end) {
		case "completed":
			return "has ended: completed, as Codex reported";
		case "aborted":
			return "has ended: interrupted, as Codex reported";
		case "failed":
			return "has ended: failed, as Codex reported";
		case "unclassified":
			return "has ended with no classified outcome: Codex reported no terminal status";
	}
}
export const RUN_END_WORDS: Readonly<Record<"completed" | "aborted" | "failed" | "unclassified", string>> = {
	completed: "has ended: completed, as Pi reported",
	aborted: "has ended: aborted, as Pi reported",
	failed: "has ended: failed, as Pi reported",
	unclassified: "has ended with no classified outcome: Pi reported no stop reason",
};
