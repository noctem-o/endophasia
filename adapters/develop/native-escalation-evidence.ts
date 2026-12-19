// REVIEW-PILOT-001B: what the authorised Codex session recorded of native escalation requests around a governed dispatch.
//
// Five things are kept apart:
//   request            `codex.native-approval-requested`: Codex asked (a runtime fact the adapter recorded as it arrived)
//   policy refusal     a resolution with code `reviewer-session-refused`: the session's fixed mode refused it, nobody was asked
//   operator decision  any other resolution: an operator's accept/decline/cancel, or a binding/lifecycle cancel
//   transport          `reply`: whether the encoded answer was handed to the connection; `server-resolved`: Codex said it was settled
//   consequence        never here: what a request led to is seen, if at all, only in the controller's Git observations
//
// A refused request does not show that nothing was written. Nothing here shows that Codex obeyed a refusal.

import type { EndoEventV0 } from "../../protocol/event.ts";
import { type EndoEventStoreReadV0, readEndoEventStoreV0 } from "../../storage/event-store-read.ts";
import { CODEX_RECORDING_PRODUCER_PREFIX_V0 } from "../codex/events.ts";

export interface EndoNativeEscalationRequestViewV0 {
	requestId: string;
	nativeMethod: string | null;
	approvalKind: string | null;
	/** The session's own thread when the request arrived, as the adapter recorded it. */
	threadId: string | null;
	/** 001B-R (F02): the thread the request itself named (the same as `threadId` for a request on the session's own thread). */
	requestThreadId: string | null;
	/** `owned`: the request named the session's own thread; `other`: another thread; `missing`: none (or the session had none yet). */
	thread: "owned" | "other" | "missing";
	turnId: string | null;
	instanceId: string | null;
	at: string;
	/**
	 * `this-turn`: the request came from the authorised instance, on its own thread, and names the dispatched turn as a recorded transport
	 * outcome gave it. `session`: anything less (before the turn id, none, another instance, another thread, or no recorded outcome).
	 */
	attribution: "this-turn" | "session";
	/** Whether the request came from the instance the dispatch was authorised against (a reconnect starts another). */
	instance: "authorised" | "other";
	/**
	 * 001B-R (F03): `within-window`: recorded between the authorisation and the window's end; `after-window`: recorded after it, listed
	 * because it names the authorised instance and the dispatched turn. A manual after-run observation is not the end of the turn.
	 */
	timing: "within-window" | "after-window";
	/** 001B-R (F01): `verified`: inside its stream's verified prefix; `unverified`: read, but past what the store could verify. */
	record: "verified" | "unverified";
	resolution:
		| "policy-refused"
		| "operator-accepted"
		| "operator-declined"
		| "cancelled"
		| "declined-other"
		| "server-resolved-only"
		| "none-recorded";
	code: string | null;
	reply: "sent" | "not-sent" | "not-recorded";
}

export interface EndoNativeEscalationEvidenceV0 {
	/** What the session reported of its own mode at each observation point (`refused-for-session` at every sample, or not). */
	session: "refused-for-session-at-every-sample" | "operator-decided" | "not-reported" | "not-sampled";
	/**
	 * `read`: the stream the session writes is present and was read whole and verified, so an empty list is an empty record. `incomplete`:
	 * it is present but not all of it could be verified, or it could not be found because discovery was incomplete. `absent`: discovery
	 * was complete and it is not there. `unreadable`: the store could not be read. `not-read`: not a Codex dispatch, or not attempted.
	 */
	stream: "read" | "incomplete" | "absent" | "unreadable" | "not-read";
	/** 001B-R (F01): why the stream is not `read` (empty when it is). */
	streamReasons: string[];
	/** The window read: from the authorisation to the after-run observation when there is one, else to the read itself. */
	window: { fromMs: number; toMs: number; end: "after-run-observation" | "read-time" } | null;
	requests: EndoNativeEscalationRequestViewV0[];
	/** 001B-R (F03): requests recorded after the window: listed (they name the authorised instance and dispatched turn), and not listed. */
	beyondWindow: { listed: number; notListed: number };
	consequence: "not-observed-by-native-records";
}

const str = (v: unknown): string | null => (typeof v === "string" ? v : null);

export interface EndoNativeEscalationStreamV0 {
	stream: Exclude<EndoNativeEscalationEvidenceV0["stream"], "not-read">;
	reasons: string[];
	/** This attachment's adapter's records, each marked with whether it lies inside its stream's verified prefix. */
	events: { event: EndoEventV0; verified: boolean }[];
}

/**
 * 001B-R (F01): which of a store read's streams carry `attachmentId`'s native records, and whether they were read whole. The adapter writes
 * to the legacy log in a legacy store and to its own attachment stream in an E4 store, where a migrated store's sealed legacy log keeps
 * what it wrote before the migration. In an E4 store the attachment's own stream is required: a sealed legacy stream never stands in for
 * it. Each stream is `whole` only when the read verified every stream globally (discovery, commitment inventory, watermarks) and this one
 * is complete; records past a stream's verified length are kept, marked unverified, and the stream is then incomplete.
 */
export function endoNativeEscalationStreamOfV0(
	read: EndoEventStoreReadV0,
	attachmentId: string,
): EndoNativeEscalationStreamV0 {
	if (!read.evidence) return { stream: "unreadable", reasons: [`store-${read.reason}`], events: [] };
	const legacyOnly = read.format === "legacy-only";
	const legacy = read.streams.find((s) => s.standing.stream.kind === "legacy");
	const own = read.streams.find(
		(s) => s.standing.stream.kind === "attachment" && s.standing.stream.attachmentId === attachmentId,
	);
	const expected = legacyOnly ? legacy : own;
	const used = legacyOnly ? [legacy] : [legacy, own];
	const reasons: string[] = [];
	if (!read.discoveryComplete) reasons.push("discovery-incomplete");
	if (read.attachmentsTruncated) reasons.push("attachments-truncated");
	if (!legacyOnly && read.coverage.commitmentInventory !== "verified")
		reasons.push("commitment-inventory-not-verified");
	const producer = `${CODEX_RECORDING_PRODUCER_PREFIX_V0}${attachmentId}`;
	const events: EndoNativeEscalationStreamV0["events"] = [];
	for (const s of used) {
		if (s === undefined) continue;
		const kind = s.standing.stream.kind === "legacy" ? "legacy" : "attachment";
		if (!s.whole) reasons.push(`${kind}-stream-${s.standing.completeness}`);
		for (const [index, event] of s.events.entries())
			if (event.producer === producer) events.push({ event, verified: index < s.evidenceLength });
	}
	if (events.some((e) => !e.verified)) reasons.push("unverified-records-included");
	if (expected === undefined) {
		// Not found: absent only when discovery was complete; otherwise it may exist and was not reached.
		const notReached = !read.discoveryComplete || read.attachmentsTruncated;
		return {
			stream: notReached ? "incomplete" : "absent",
			reasons: [...reasons, legacyOnly ? "legacy-stream-absent" : "attachment-stream-absent"],
			events,
		};
	}
	return { stream: reasons.length === 0 ? "read" : "incomplete", reasons, events };
}

/**
 * The native requests of `attachmentId`'s stream recorded from `fromMs` to `toMs` (inclusive), and any recorded later that name the
 * authorised instance and the dispatched turn, resolved against their own instance's resolutions. `stream` says whether the stream was
 * read whole; anything else means the list may be missing requests.
 */
export function readEndoNativeEscalationRequestsV0(args: {
	readonly root: string;
	readonly attachmentId: string;
	readonly instanceId: string;
	/** The dispatched turn, only as a recorded transport outcome gave it; null otherwise. */
	readonly turnId: string | null;
	readonly fromMs: number;
	readonly toMs: number;
	readonly now?: () => number;
}): {
	stream: EndoNativeEscalationEvidenceV0["stream"];
	reasons: string[];
	requests: EndoNativeEscalationRequestViewV0[];
	beyondWindow: EndoNativeEscalationEvidenceV0["beyondWindow"];
} {
	let found: EndoNativeEscalationStreamV0;
	try {
		// The whole store is read: a read of one attachment (`only`) cannot verify that attachment's commitment receipt.
		found = endoNativeEscalationStreamOfV0(
			readEndoEventStoreV0(args.root, args.now === undefined ? {} : { now: args.now }),
			args.attachmentId,
		);
	} catch {
		found = { stream: "unreadable", reasons: ["store-read-failed"], events: [] };
	}
	const payloadOf = (e: EndoEventV0): Record<string, unknown> =>
		typeof e.payload === "object" && e.payload !== null && !Array.isArray(e.payload)
			? (e.payload as Record<string, unknown>)
			: {};
	// 001B-R (F02): a request id is unique only within one adapter instance (its sequence restarts in every process), so a resolution
	// answers only the request of its own instance.
	const keyOf = (instanceId: string | null, requestId: string) => `${instanceId ?? ""}\u0000${requestId}`;
	const resolutions = new Map<string, Record<string, unknown>[]>();
	for (const { event: e } of found.events) {
		if (e.kind !== "codex.native-approval-resolved") continue;
		const p = payloadOf(e);
		const id = str(p.requestId);
		if (id === null) continue;
		const key = keyOf(str(p.instanceId), id);
		resolutions.set(key, [...(resolutions.get(key) ?? []), p]);
	}
	const requests: EndoNativeEscalationRequestViewV0[] = [];
	const beyondWindow = { listed: 0, notListed: 0 };
	for (const { event: e, verified } of found.events) {
		if (e.kind !== "codex.native-approval-requested") continue;
		const at = Date.parse(e.at);
		if (!Number.isFinite(at) || at < args.fromMs) continue;
		const p = payloadOf(e);
		const requestId = str(p.requestId);
		if (requestId === null) continue;
		const turnId = str(p.turnId);
		const instanceId = str(p.instanceId);
		const threadId = str(p.threadId);
		// The wrong-thread path records the session's thread and, apart, the thread the request named (or null for none).
		const namedThread = "requestThreadId" in p;
		const requestThreadId = namedThread ? str(p.requestThreadId) : threadId;
		const thread: EndoNativeEscalationRequestViewV0["thread"] =
			requestThreadId === null ? "missing" : threadId !== null && requestThreadId === threadId ? "owned" : "other";
		const bound = args.turnId !== null && turnId === args.turnId && instanceId === args.instanceId;
		const timing: EndoNativeEscalationRequestViewV0["timing"] = at <= args.toMs ? "within-window" : "after-window";
		if (timing === "after-window") {
			// 001B-R (F03): a later request naming this instance and turn is still this attempt's; any other later one is counted, not listed.
			if (!bound) {
				beyondWindow.notListed += 1;
				continue;
			}
			beyondWindow.listed += 1;
		}
		const all = resolutions.get(keyOf(instanceId, requestId)) ?? [];
		// The adapter's own resolution (source authority-decision) is the decision; `server-resolved` is Codex's notice only.
		const own = all.find((r) => r.code !== "server-resolved");
		const code = own === undefined ? null : str(own.code);
		let resolution: EndoNativeEscalationRequestViewV0["resolution"];
		if (own === undefined)
			resolution = all.some((r) => r.code === "server-resolved") ? "server-resolved-only" : "none-recorded";
		else if (own.resolution === "accepted") resolution = "operator-accepted";
		else if (code === "reviewer-session-refused") resolution = "policy-refused";
		else if (own.resolution === "declined" && code === "operator-declined") resolution = "operator-declined";
		else if (own.resolution === "declined") resolution = "declined-other";
		else resolution = "cancelled";
		const reply =
			own === undefined
				? "not-recorded"
				: own.reply === "sent"
					? "sent"
					: own.reply === "not-sent"
						? "not-sent"
						: "not-recorded";
		requests.push({
			requestId,
			nativeMethod: str(p.nativeMethod),
			approvalKind: str(p.approvalKind),
			threadId,
			requestThreadId,
			thread,
			turnId,
			instanceId,
			at: e.at,
			attribution: bound && thread === "owned" ? "this-turn" : "session",
			instance: instanceId === args.instanceId ? "authorised" : "other",
			timing,
			record: verified ? "verified" : "unverified",
			resolution,
			code,
			reply,
		});
	}
	return { stream: found.stream, reasons: found.reasons, requests, beyondWindow };
}

/** The gaps native escalation evidence adds to a read-only Codex dispatch. */
export function endoNativeEscalationGapsV0(e: EndoNativeEscalationEvidenceV0): string[] {
	const gaps: string[] = [];
	if (e.session !== "refused-for-session-at-every-sample") gaps.push("native-escalation-open");
	if (e.stream === "unreadable" || e.stream === "incomplete" || e.stream === "absent")
		gaps.push("native-evidence-unreadable");
	if (e.stream === "absent") gaps.push("native-evidence-stream-absent");
	if (e.stream === "not-read") gaps.push("native-evidence-not-read");
	if (e.requests.some((r) => r.resolution === "operator-accepted")) gaps.push("native-escalation-accepted");
	if (e.requests.length > 0) gaps.push("native-escalation-requested");
	if (e.requests.some((r) => r.resolution === "none-recorded" || r.resolution === "server-resolved-only"))
		gaps.push("native-escalation-resolution-not-recorded");
	// 001B-R (F06): a decision whose reply was not handed to the connection is not a refusal Codex was told of.
	if (e.requests.some((r) => r.reply === "not-sent")) gaps.push("native-escalation-reply-not-sent");
	if (e.requests.some((r) => r.timing === "after-window")) gaps.push("native-escalation-after-window");
	if ((e.beyondWindow?.notListed ?? 0) > 0) gaps.push("native-records-beyond-window-not-listed");
	return gaps;
}
