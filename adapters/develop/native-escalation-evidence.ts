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
import { CODEX_RECORDING_PRODUCER_PREFIX_V0, codexEndoSessionIdV0 } from "../codex/events.ts";

export interface EndoNativeEscalationRequestViewV0 {
	requestId: string;
	nativeMethod: string | null;
	approvalKind: string | null;
	/** The session's own thread when the request arrived, as the adapter recorded it. */
	threadId: string | null;
	/** 001B-R (F02): the thread the request itself named (the same as `threadId` for a request on the session's own thread). */
	requestThreadId: string | null;
	/**
	 * `owned`: the thread the request named, the session thread the record carries, and the event's own session coordinate all name the
	 * authorised persistent session (001B-R3 R2-1: the authorisation, not the record, is the reference). `other`: the record is the
	 * authorised session's and the request named another thread. `missing`: the request named none, or the session had none yet.
	 * 001B-R2 (A1) `unestablished`: the record does not say which thread the request named exactly: written before the adapter kept it,
	 * or (001B-R3) the request's identifier was not exact (`requestThreadIdLossy`). 001B-R3 `unbound`: no authorised persistent session
	 * to compare with. 001B-R3 `contradicted`: the fields disagree with the authorisation or each other: the request claims the authorised
	 * thread while the record or the event names another session, or the record carries the authorised instance with another session.
	 * Only `owned` can be this turn's.
	 */
	thread: "owned" | "other" | "missing" | "unestablished" | "unbound" | "contradicted";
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
		| "none-recorded"
		/** 001B-R3 (R2-3): the adapter's decision record has no resolution it could have written: missing is not a cancellation. */
		| "decision-unreadable";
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
	/**
	 * 001B-R (F03): requests recorded after the window: listed (they name the authorised instance and dispatched turn), and not listed.
	 * 001B-R2 (A3): the listed ones split by attribution: on this turn (the session's own thread too), or session-level.
	 */
	beyondWindow: EndoNativeEscalationBeyondWindowV0;
	/**
	 * 001B-R2 (A4): whether the records read could all be interpreted. `stream` says the bytes were verified; this says the native
	 * history they hold is whole as a history: no relevant record without the fields that place it, and no decision without its request.
	 */
	interpretation: EndoNativeEscalationInterpretationV0;
	consequence: "not-observed-by-native-records";
}

export interface EndoNativeEscalationBeyondWindowV0 {
	listed: number;
	listedThisTurn: number;
	listedSession: number;
	notListed: number;
}

/**
 * 001B-R2 (A4): a recorded decision that could not be joined to exactly one request of the stream read. Kept as found; it is
 * attributed to no turn and no request is invented for it.
 */
export interface EndoNativeEscalationUnmatchedDecisionV0 {
	requestId: string;
	instanceId: string | null;
	turnId: string | null;
	at: string;
	resolution: string | null;
	code: string | null;
	reply: "sent" | "not-sent" | "not-recorded";
	attribution: "none";
	/**
	 * 001B-R3 (R2-3): `no-request`: no request of its instance and id anywhere in the stream; `identity-unusable`: it names no instance,
	 * so it can join nothing; `identity-conflict`: the requests of its instance and id contradict it (turn, thread, request thread or
	 * method); `ambiguous`: more than one request is consistent with it.
	 */
	cause: "no-request" | "identity-unusable" | "identity-conflict" | "ambiguous";
	/**
	 * 001B-R3 (R2-4): why it is relevant. `window`: recorded in the window; `matching-late`: later, naming the authorised instance and
	 * the dispatched turn; `uncertain-late`: later, not proven unrelated (its instance or turn, or the dispatched turn, is unknown);
	 * `time-unreadable`: its time could not be read. A later record of another known instance, or of this instance and another known
	 * turn, is proven unrelated and not kept here.
	 */
	relevance: "window" | "matching-late" | "uncertain-late" | "time-unreadable";
}

export interface EndoNativeEscalationInterpretationV0 {
	/** `complete`: every relevant record was interpreted; `incomplete`: some could not be; `not-read`: nothing was read to interpret. */
	state: "complete" | "incomplete" | "not-read";
	/** Relevant request records without a request id or a readable time. */
	malformedRequests: number;
	/**
	 * Relevant resolution records without a request id or a readable time, and (001B-R3 R2-3) decisions without a resolution the
	 * adapter writes (`accepted`, `declined`, `cancelled`).
	 */
	malformedResolutions: number;
	/** 001B-R3 (R2-1): relevant requests whose thread fields contradict the authorisation or each other. */
	contradictedRequests: number;
	/** Relevant decisions (never Codex's own `server-resolved` notice) not joined to exactly one request of the stream read. */
	unmatchedDecisions: EndoNativeEscalationUnmatchedDecisionV0[];
}

export const ENDO_NATIVE_INTERPRETATION_NOT_READ_V0: EndoNativeEscalationInterpretationV0 = {
	state: "not-read",
	malformedRequests: 0,
	malformedResolutions: 0,
	contradictedRequests: 0,
	unmatchedDecisions: [],
};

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
 * authorised instance and the dispatched turn, resolved against the one request of their own instance each decision is consistent
 * with. `stream` says whether the stream was read whole; `interpretation` whether the history it holds could all be read.
 */
export function readEndoNativeEscalationRequestsV0(args: {
	readonly root: string;
	readonly attachmentId: string;
	readonly instanceId: string;
	/** The dispatched turn, only as a recorded transport outcome gave it; null otherwise. */
	readonly turnId: string | null;
	/**
	 * 001B-R3 (R2-1): the authorised session as the authorisation recorded it (source and source-qualified key), null when there is
	 * none. It is the reference a request's thread is compared with: only a persistent session key names a thread, so without one
	 * every request is `unbound`, never owned.
	 */
	readonly session: { readonly source: string; readonly sessionKey: string } | null;
	readonly fromMs: number;
	readonly toMs: number;
	readonly now?: () => number;
}): {
	stream: EndoNativeEscalationEvidenceV0["stream"];
	reasons: string[];
	requests: EndoNativeEscalationRequestViewV0[];
	beyondWindow: EndoNativeEscalationEvidenceV0["beyondWindow"];
	interpretation: EndoNativeEscalationInterpretationV0;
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
	const keyOf = (instanceId: string, requestId: string) => `${instanceId}\u0000${requestId}`;
	// 001B-R2 (A4) / 001B-R3 (R2-4): why a record matters to this dispatch, or null when it is proven not to. In the window it matters.
	// Later, it is proven unrelated only by a known other instance, or by this instance with a known turn other than a known dispatched
	// turn; a missing coordinate on either side proves nothing, so the record stays, as uncertain. Before the window it is not read here.
	const relevanceOf = (
		at: number,
		p: Record<string, unknown>,
	): EndoNativeEscalationUnmatchedDecisionV0["relevance"] | null => {
		if (!Number.isFinite(at)) return "time-unreadable";
		if (at < args.fromMs) return null;
		if (at <= args.toMs) return "window";
		const instanceId = str(p.instanceId);
		const turnId = str(p.turnId);
		if (instanceId !== null && instanceId !== args.instanceId) return null;
		if (instanceId !== null && turnId !== null && args.turnId !== null && turnId !== args.turnId) return null;
		return instanceId !== null && turnId !== null && turnId === args.turnId ? "matching-late" : "uncertain-late";
	};
	// 001B-R3 (R2-1): the authorised session's own coordinate, from the authorisation, independent of any record.
	const persistentPrefix = args.session === null ? null : `${args.session.source}:persistent:`;
	const authorisedSessionId =
		args.session !== null && persistentPrefix !== null && args.session.sessionKey.startsWith(persistentPrefix)
			? args.session.sessionKey.slice(persistentPrefix.length)
			: null;
	const isAuthorisedThread = (thread: string | null): boolean =>
		thread !== null && authorisedSessionId !== null && codexEndoSessionIdV0(thread) === authorisedSessionId;
	const requestThreadOf = (p: Record<string, unknown>): string | null =>
		"requestThreadId" in p && p.requestThreadIdLossy !== true ? str(p.requestThreadId) : null;
	const threadOf = (e: EndoEventV0, p: Record<string, unknown>): EndoNativeEscalationRequestViewV0["thread"] => {
		if (!("requestThreadId" in p) || p.requestThreadIdLossy === true) return "unestablished";
		const requestThreadId = str(p.requestThreadId);
		const threadId = str(p.threadId);
		if (requestThreadId === null || threadId === null) return "missing";
		if (authorisedSessionId === null) return "unbound";
		const claimsOurs = isAuthorisedThread(requestThreadId);
		const recordOurs = isAuthorisedThread(threadId);
		const eventOurs = (e.coordinates?.sessionId ?? null) === authorisedSessionId;
		if (claimsOurs && recordOurs && eventOurs) return "owned";
		// No field is chosen because it agrees: a claim of the authorised thread that the record or the event denies, or a record of
		// the authorised instance that carries another session, is a contradiction.
		if (claimsOurs || (str(p.instanceId) === args.instanceId && (!recordOurs || !eventOurs))) return "contradicted";
		return "other";
	};
	// 001B-R3 (R2-3): a decision joins a request only if every coordinate both of them know agrees. A field one of them lacks (an older
	// record) is not a disagreement.
	const agrees = (a: unknown, b: unknown) => str(a) === null || str(b) === null || str(a) === str(b);
	const consistent = (q: Record<string, unknown>, r: Record<string, unknown>): boolean =>
		agrees(q.turnId, r.turnId) &&
		agrees(q.threadId, r.threadId) &&
		agrees(q.nativeMethod, r.nativeMethod) &&
		(!("requestThreadId" in q) ||
			!("requestThreadId" in r) ||
			(str(q.requestThreadId) === str(r.requestThreadId) &&
				(q.requestThreadIdLossy === true) === (r.requestThreadIdLossy === true)));
	const DECISIONS = new Set(["accepted", "declined", "cancelled"]);
	const interpretation = {
		malformedRequests: 0,
		malformedResolutions: 0,
		contradictedRequests: 0,
		unmatchedDecisions: [] as EndoNativeEscalationUnmatchedDecisionV0[],
	};
	// Every request in the stream read, at any time: a decision whose request came before the window is not an orphan.
	interface SeenRequestV0 {
		event: EndoEventV0;
		payload: Record<string, unknown>;
		at: number;
		verified: boolean;
		requestId: string | null;
	}
	const seen: SeenRequestV0[] = [];
	const byKey = new Map<string, SeenRequestV0[]>();
	for (const { event: e, verified } of found.events) {
		if (e.kind !== "codex.native-approval-requested") continue;
		const p = payloadOf(e);
		const q: SeenRequestV0 = { event: e, payload: p, at: Date.parse(e.at), verified, requestId: str(p.requestId) };
		seen.push(q);
		const instanceId = str(p.instanceId);
		if (q.requestId !== null && instanceId !== null) {
			const key = keyOf(instanceId, q.requestId);
			byKey.set(key, [...(byKey.get(key) ?? []), q]);
		}
	}
	const joined = new Map<SeenRequestV0, Record<string, unknown>[]>();
	for (const { event: e } of found.events) {
		if (e.kind !== "codex.native-approval-resolved") continue;
		const p = payloadOf(e);
		const id = str(p.requestId);
		const at = Date.parse(e.at);
		const relevance = relevanceOf(at, p);
		// Codex's own notice is never a decision, matched or not; the adapter's decision carries one of the resolutions it writes.
		const notice = p.code === "server-resolved";
		const unreadableDecision = !notice && !(typeof p.resolution === "string" && DECISIONS.has(p.resolution));
		if ((id === null || !Number.isFinite(at) || unreadableDecision) && relevance !== null)
			interpretation.malformedResolutions += 1;
		if (id === null) continue;
		const instanceId = str(p.instanceId);
		const candidates = instanceId === null ? [] : (byKey.get(keyOf(instanceId, id)) ?? []);
		const matches = candidates.filter((q) => consistent(q.payload, p));
		const [match] = matches;
		if (matches.length === 1 && match !== undefined) {
			joined.set(match, [...(joined.get(match) ?? []), p]);
			continue;
		}
		if (notice || relevance === null) continue;
		interpretation.unmatchedDecisions.push({
			requestId: id,
			instanceId,
			turnId: str(p.turnId),
			at: e.at,
			resolution: str(p.resolution),
			code: str(p.code),
			reply: p.reply === "sent" ? "sent" : p.reply === "not-sent" ? "not-sent" : "not-recorded",
			attribution: "none",
			cause:
				instanceId === null
					? "identity-unusable"
					: candidates.length === 0
						? "no-request"
						: matches.length === 0
							? "identity-conflict"
							: "ambiguous",
			relevance,
		});
	}
	const requests: EndoNativeEscalationRequestViewV0[] = [];
	const beyondWindow = { listed: 0, listedThisTurn: 0, listedSession: 0, notListed: 0 };
	for (const q of seen) {
		const { event: e, payload: p, at, verified, requestId } = q;
		const relevance = relevanceOf(at, p);
		// 001B-R2 (A4): a relevant request that cannot be placed or named is counted, never dropped silently.
		if (!Number.isFinite(at) || requestId === null) {
			if (relevance !== null) interpretation.malformedRequests += 1;
			continue;
		}
		if (at < args.fromMs) continue;
		const turnId = str(p.turnId);
		const instanceId = str(p.instanceId);
		const threadId = str(p.threadId);
		const thread = threadOf(e, p);
		if (thread === "contradicted" && relevance !== null) interpretation.contradictedRequests += 1;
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
		const all = joined.get(q) ?? [];
		// The adapter's own resolution (source authority-decision) is the decision; `server-resolved` is Codex's notice only.
		const own = all.find((r) => r.code !== "server-resolved");
		const code = own === undefined ? null : str(own.code);
		let resolution: EndoNativeEscalationRequestViewV0["resolution"];
		if (own === undefined)
			resolution = all.some((r) => r.code === "server-resolved") ? "server-resolved-only" : "none-recorded";
		else if (own.resolution === "accepted") resolution = "operator-accepted";
		// 001B-R3 (R2-3): a decision without a resolution the adapter writes is unreadable, not a cancellation.
		else if (typeof own.resolution !== "string" || !DECISIONS.has(own.resolution)) resolution = "decision-unreadable";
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
		const attribution: EndoNativeEscalationRequestViewV0["attribution"] =
			bound && thread === "owned" ? "this-turn" : "session";
		if (timing === "after-window") {
			if (attribution === "this-turn") beyondWindow.listedThisTurn += 1;
			else beyondWindow.listedSession += 1;
		}
		requests.push({
			requestId,
			nativeMethod: str(p.nativeMethod),
			approvalKind: str(p.approvalKind),
			threadId,
			requestThreadId: requestThreadOf(p),
			thread,
			turnId,
			instanceId,
			at: e.at,
			attribution,
			instance: instanceId === args.instanceId ? "authorised" : "other",
			timing,
			record: verified ? "verified" : "unverified",
			resolution,
			code,
			reply,
		});
	}
	const interpreted: EndoNativeEscalationInterpretationV0 =
		found.stream === "unreadable"
			? ENDO_NATIVE_INTERPRETATION_NOT_READ_V0
			: {
					state:
						interpretation.malformedRequests +
							interpretation.malformedResolutions +
							interpretation.contradictedRequests +
							interpretation.unmatchedDecisions.length ===
						0
							? "complete"
							: "incomplete",
					...interpretation,
				};
	return { stream: found.stream, reasons: found.reasons, requests, beyondWindow, interpretation: interpreted };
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
	if (
		e.requests.some(
			(r) =>
				r.resolution === "none-recorded" ||
				r.resolution === "server-resolved-only" ||
				r.resolution === "decision-unreadable",
		)
	)
		gaps.push("native-escalation-resolution-not-recorded");
	// 001B-R (F06): a decision whose reply was not handed to the connection is not a refusal Codex was told of.
	if (e.requests.some((r) => r.reply === "not-sent")) gaps.push("native-escalation-reply-not-sent");
	if (e.requests.some((r) => r.timing === "after-window")) gaps.push("native-escalation-after-window");
	if (e.requests.some((r) => r.thread === "unestablished")) gaps.push("native-request-thread-unestablished");
	// 001B-R3 (R2-1): no authorised session to compare a thread with, or fields that contradict it.
	if (e.requests.some((r) => r.thread === "unbound")) gaps.push("native-request-thread-unbound");
	if (e.requests.some((r) => r.thread === "contradicted")) gaps.push("native-request-thread-contradicted");
	// 001B-R2 (A4): a verified stream whose native history could not all be interpreted shows nothing about what was not asked.
	const interpretation = e.interpretation ?? ENDO_NATIVE_INTERPRETATION_NOT_READ_V0;
	if (interpretation.state === "incomplete") gaps.push("native-evidence-semantically-incomplete");
	// 001B-R3 (R2-3, R2-4): why a decision stands alone, and whether it is only possibly this attempt's.
	const unmatched = interpretation.unmatchedDecisions;
	if (unmatched.some((d) => d.cause === undefined || d.cause === "no-request" || d.cause === "identity-unusable"))
		gaps.push("native-decision-without-request");
	if (unmatched.some((d) => d.cause === "identity-conflict" || d.cause === "ambiguous"))
		gaps.push("native-decision-contradicts-request");
	if (unmatched.some((d) => d.relevance === "uncertain-late")) gaps.push("native-decision-relevance-uncertain");
	if (
		interpretation.unmatchedDecisions.some((d) => d.resolution === "accepted") &&
		!gaps.includes("native-escalation-accepted")
	)
		gaps.push("native-escalation-accepted");
	if ((e.beyondWindow?.notListed ?? 0) > 0) gaps.push("native-records-beyond-window-not-listed");
	return gaps;
}
