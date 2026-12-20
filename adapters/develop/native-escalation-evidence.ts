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
import { CODEX_RECORDING_PRODUCER_PREFIX_V0, codexEndoRunIdV0, codexEndoSessionIdV0 } from "../codex/events.ts";
import { codexExactIdentityV0, codexRequestIdIdentityV0 } from "../codex/native-approvals.ts";

const CODEX_SESSION_COORDINATE_PREFIX = "endo.session.codex.";
/** The coordinate `codexEndoSessionIdV0` gives a thread outside its alphabet, which the literal thread of that name also has. */
const CODEX_HASHED_SESSION_COORDINATE = /^endo\.session\.codex\.sha256-[0-9a-f]{48}$/;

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
	 * Only `owned` can be this turn's. 001B-R4 (R3-F01): raw threads are compared exactly, never their coordinates; an authorisation
	 * whose coordinate more than one raw thread maps to names none exactly (`unbound`); and an event whose session coordinate is not
	 * the one its record's thread gives is `contradicted`, whoever it concerns.
	 */
	thread: "owned" | "other" | "missing" | "unestablished" | "unbound" | "contradicted";
	turnId: string | null;
	/**
	 * 001B-R4 (R3-F01): the turn as an identity. `agrees`: the record names a turn exactly and the event's run coordinate is that
	 * turn's. `missing`: it names none. `inexact`: the request named one the adapter could not keep exactly (`turnIdLossy`).
	 * `contradicted`: the run coordinate is another turn's, is absent beside a turn, or is present without one. Only `agrees` can be
	 * this turn's. 001B-R5 (R4-1, I8): a turn the record names that is no usable identifier (empty, padded: no writer writes one) is
	 * `inexact` too, and the request is counted malformed.
	 */
	turn: "agrees" | "missing" | "inexact" | "contradicted";
	instanceId: string | null;
	at: string;
	/**
	 * `this-turn`: the request came from the authorised instance, on its own thread, and names the dispatched turn as a recorded transport
	 * outcome gave it, with every coordinate agreeing (`thread` owned, `turn` agrees). `session`: anything less (before the turn id, none,
	 * another instance, another thread, a contradicted or inexact coordinate, or no recorded outcome).
	 */
	attribution: "this-turn" | "session";
	/**
	 * Whether the request came from the instance the dispatch was authorised against (a reconnect starts another). 001B-R5 (R4-1, I8):
	 * `unknown` when the record names no usable instance (none, empty or padded): an unknown instance is never another one, and the
	 * request is counted malformed, since every writer records its instance.
	 */
	instance: "authorised" | "other" | "unknown";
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
		| "decision-unreadable"
		/** 001B-R4 (R3-F02): the decision records about it differ; none is chosen, whatever their order. */
		| "disputed";
	/** 001B-R4 (R3-F02): whether any decision record about it says accepted, whatever `resolution` says. */
	acceptanceClaimed: boolean;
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
	/** 001B-R5 (I3): the record's event id: its own identity, which its acceptance witness, if it has one, names too. */
	record: string;
	/** 001B-R6 (F04): where it was read; an event id alone may name a record in each stream. */
	occurrence: EndoNativeRecordOccurrenceV0;
	/** 001B-R4 (R3-F03): null when the record names no request (it is kept all the same). */
	requestId: string | null;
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
	 * method); `ambiguous`: more than one request is consistent with it. 001B-R4 (R3-F03): `request-not-listed`: it answers one
	 * request, recorded later and not listed (it does not name the dispatched turn), and neither record proves it unrelated: kept, so
	 * no join can hide it. 001B-R4: a record that names no request id is `identity-unusable` too. 001B-R5 (R4-1, I8): so is one whose
	 * instance or request id is not a usable identifier. 001B-R5 (R4-2, I8): `exchange-unestablished`: it answers a request recorded
	 * before the window (or a later one proven unrelated), but the two do not establish one exchange (both written as their writers
	 * write them, consistent in themselves, with usable identity, and equal on every field the writer copies to both), so that request
	 * cannot exclude it. A decision answering a later request proven unrelated, which does not prove itself unrelated, is kept so too.
	 * 001B-R6 (F01): nor does a request that is not the one request of its id, or that was not appended before the decision in an
	 * order its own time does not contradict. 001B-R6 (F02): a later decision whose own identity would prove it unrelated, but which a
	 * request or decision of its own request contradicts, is `identity-conflict`.
	 */
	cause:
		| "no-request"
		| "identity-unusable"
		| "identity-conflict"
		| "ambiguous"
		| "request-not-listed"
		| "exchange-unestablished";
	/**
	 * 001B-R3 (R2-4): why it is relevant. `window`: recorded in the window; `matching-late`: later, naming the authorised instance and
	 * the dispatched turn; `uncertain-late`: later, not proven unrelated (its instance or turn, or the dispatched turn, is unknown, or
	 * 001B-R4 its turn is contradicted by its run coordinate);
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
	/**
	 * 001B-R3 (R2-1): relevant requests whose thread fields contradict the authorisation or each other, and (001B-R4 R3-F01) whose
	 * event coordinates contradict their own record (`thread` or `turn` contradicted).
	 */
	contradictedRequests: number;
	/** 001B-R4 (R3-F02): listed requests whose decision records differ (`disputed`). */
	disputedRequests: number;
	/**
	 * Relevant decisions (never Codex's own `server-resolved` notice) not shown on a listed request: not joined to exactly one request
	 * of the stream read, or (001B-R4 R3-F03) joined to one that is not listed.
	 */
	unmatchedDecisions: EndoNativeEscalationUnmatchedDecisionV0[];
	/**
	 * 001B-R4 (I3): where every resolution record read went, each exactly once: on a listed request, kept on its own
	 * (`unmatchedDecisions`), Codex's notice off a listed request, before the window (recorded before it, or answering a request recorded
	 * before it: that exchange began before the authorisation, as 001B-R2 A4 decided), or proven to concern another instance or another
	 * known turn. `records` is their sum.
	 */
	decisionAccount: EndoNativeEscalationDecisionAccountV0;
	/**
	 * 001B-R5 (I3): one witness per acceptance claim (each resolution record that says `accepted`), in the order the records were
	 * read: where that claim went, and why. A warning raised for one claim says nothing of another; this says each.
	 */
	acceptanceWitnesses: EndoNativeAcceptanceWitnessV0[];
	/** 001B-R5 (I3): the witnesses counted by disposition; `claims` is their sum. */
	acceptanceAccount: EndoNativeAcceptanceAccountV0;
}

/** 001B-R5 (I3, I8): the final disposition of one acceptance claim. */
export interface EndoNativeAcceptanceWitnessV0 {
	/** The record's event id; request ids are not unique across records and never identify one. */
	record: string;
	/** Its position among the resolution records read, counted from zero. */
	ordinal: number;
	/**
	 * 001B-R6 (F04): where it was read: its stream and its position there. An event id is unique within a stream; the sealed legacy
	 * log and an attachment stream can each hold one, so the id names a record only with this. Positions hold for the read only.
	 */
	occurrence: EndoNativeRecordOccurrenceV0;
	requestId: string | null;
	at: string;
	/**
	 * `established`: on a listed request whose resolution is `operator-accepted`; `disputed`: on a disputed listed request;
	 * `unreadable`: on a listed request whose decision no writer wrote (`decision-unreadable`); `uncertain`: kept on its own in
	 * `unmatchedDecisions` (the entry with the same `record`); `excluded`: for `exclusion`'s reason, and nothing else.
	 */
	disposition: "established" | "disputed" | "unreadable" | "uncertain" | "excluded";
	/**
	 * Why an excluded claim is excluded (null otherwise). `recorded-before-window`: recorded before the authorisation.
	 * `proven-unrelated`: later, and its own usable, consistent identity names another instance, or this one and another known turn;
	 * 001B-R6 (F02): every field of it is one its writer writes, and no request or decision of its own request contradicts it.
	 * `earlier-exchange`: it answers a request recorded before the window, the two establishing one exchange (001B-R2 A4); 001B-R6
	 * (F01): the request is the only one of its id that could be the decision's, every field of both is one their writers write, and it
	 * was appended before the decision with nothing in or after the window appended before it.
	 * (A later request proven unrelated excludes nothing on its own any more: an established exchange copies the request's instance
	 * and turn into the decision, which is then proven unrelated by its own identity.)
	 */
	exclusion: "recorded-before-window" | "proven-unrelated" | "earlier-exchange" | null;
	/** The index in `requests` of the listed request it is on, for the three dispositions on a request; null otherwise. */
	row: number | null;
	/** That request's attribution; `none` off a listed request. */
	attribution: "this-turn" | "session" | "none";
}

/** 001B-R6 (F04): a record's place in the read: its stream (the sealed legacy log, or the attachment's own) and its position there. */
export interface EndoNativeRecordOccurrenceV0 {
	stream: "legacy" | "attachment";
	position: number;
}

export interface EndoNativeAcceptanceAccountV0 {
	claims: number;
	established: number;
	disputed: number;
	unreadable: number;
	uncertain: number;
	excluded: number;
}

export interface EndoNativeEscalationDecisionAccountV0 {
	records: number;
	onListedRows: number;
	standalone: number;
	notices: number;
	beforeWindow: number;
	provenUnrelated: number;
}

export const ENDO_NATIVE_INTERPRETATION_NOT_READ_V0: EndoNativeEscalationInterpretationV0 = {
	state: "not-read",
	malformedRequests: 0,
	malformedResolutions: 0,
	contradictedRequests: 0,
	disputedRequests: 0,
	unmatchedDecisions: [],
	decisionAccount: { records: 0, onListedRows: 0, standalone: 0, notices: 0, beforeWindow: 0, provenUnrelated: 0 },
	acceptanceWitnesses: [],
	acceptanceAccount: { claims: 0, established: 0, disputed: 0, unreadable: 0, uncertain: 0, excluded: 0 },
};

/** 001B-R5 (R4-4): every scope the adapter's acceptance carries (`EndoDevelopNativeApprovalOutcomeV0`, since `b28292b6f3`). */
const ACCEPTED_SCOPES: ReadonlySet<unknown> = new Set(["once", "session", "policy-amendment"]);
/**
 * 001B-R5 (R4-2, I8): every field the adapter copies from one parsed request into both its request and its resolution records (since
 * `b28292b6f3`; the request thread and the turn's marker since 001B-R2 and 001B-R4, on both alike).
 */
const COPIED_FIELDS = [
	"instanceId",
	"threadId",
	"requestThreadId",
	"requestThreadIdLossy",
	"turnId",
	"turnIdLossy",
	"itemId",
	"requestId",
	"nativeMethod",
	"approvalKind",
] as const;
/** 001B-R5 (R4-3): the identity fields two records about one request must not disagree on, where both know them. */
const SHARED_IDENTITY_FIELDS = COPIED_FIELDS.filter((k) => k !== "instanceId" && k !== "requestId");
/** 001B-R5 (R4-1, I8): an identifier only when its writer could have kept it exactly; empty, padded or over-long is none. */
const usableId = (v: unknown): string | null => {
	const x = codexExactIdentityV0(v);
	return x.lossy ? null : x.value;
};

const str = (v: unknown): string | null => (typeof v === "string" ? v : null);

export interface EndoNativeEscalationStreamV0 {
	stream: Exclude<EndoNativeEscalationEvidenceV0["stream"], "not-read">;
	reasons: string[];
	/**
	 * This attachment's adapter's records, each marked with whether it lies inside its stream's verified prefix, and (001B-R6) with
	 * its stream and position there. They are in append order: the legacy log's, then the attachment stream's (a migration seals the
	 * legacy log before the attachment stream is written).
	 */
	events: { event: EndoEventV0; verified: boolean; stream: "legacy" | "attachment"; position: number }[];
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
			if (event.producer === producer)
				events.push({ event, verified: index < s.evidenceLength, stream: kind, position: index });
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
	// answers only the request of its own instance. 001B-R6 (F03): the key is the pair itself, so that no request id (which may hold
	// any character the RPC client admits) can make two pairs one.
	const keyOf = (instanceId: string, requestId: string) => JSON.stringify([instanceId, requestId]);
	const REQUESTED = "codex.native-approval-requested";
	const RESOLVED = "codex.native-approval-resolved";
	// 001B-R4 (R3-F01, I1): the event's own coordinates against its payload. The adapter derives the session coordinate from the
	// session thread the record carries, and the run coordinate from the turn it carries (since `b28292b6f3`, before native records
	// existed): a record whose coordinates say otherwise, or carry one its payload does not, is one no writer wrote.
	const sessionCoordinateAgrees = (e: EndoEventV0, p: Record<string, unknown>): boolean => {
		const threadId = str(p.threadId);
		return (e.coordinates?.sessionId ?? null) === (threadId === null ? null : codexEndoSessionIdV0(threadId));
	};
	const runCoordinateAgrees = (e: EndoEventV0, p: Record<string, unknown>): boolean => {
		const turnId = str(p.turnId);
		return (e.coordinates?.runId ?? null) === (turnId === null ? null : codexEndoRunIdV0(turnId));
	};
	const turnOf = (e: EndoEventV0, p: Record<string, unknown>): EndoNativeEscalationRequestViewV0["turn"] => {
		if (!runCoordinateAgrees(e, p)) return "contradicted";
		if (p.turnIdLossy === true) return "inexact";
		if (p.turnId === null || p.turnId === undefined) return "missing";
		// 001B-R5 (R4-1, I8): a turn no writer could have kept exactly (empty, padded) is no turn.
		return usableId(p.turnId) === null ? "inexact" : "agrees";
	};
	/** The turn a record names, only when it is a usable identifier and its run coordinate agrees: a contradicted turn proves nothing. */
	const knownTurnOf = (e: EndoEventV0, p: Record<string, unknown>): string | null =>
		turnOf(e, p) === "agrees" ? str(p.turnId) : null;
	// 001B-R6 (F01, F02, I8): whether every field of a record is one its writer writes (develop-adapter.ts since `b28292b6f3`): its
	// event coordinates are the ones its payload gives; it names a usable instance and a request id the parser encodes; a session
	// thread and a turn, each usable or null (a lossy marker only beside a null); a request thread, when it has one (records before
	// 001B-R2 have none), usable or null, or null beside a lossy marker; an item, usable or null; a method and a kind; and a request
	// whether it proposes broadening. Only such a record proves anything irrelevant; nothing here makes a record relevant.
	const nullOrUsable = (v: unknown) => v === null || usableId(v) !== null;
	const fieldsWritten = (e: EndoEventV0, p: Record<string, unknown>, kind: "request" | "decision"): boolean => {
		if (!sessionCoordinateAgrees(e, p) || !runCoordinateAgrees(e, p)) return false;
		if (usableId(p.instanceId) === null || codexRequestIdIdentityV0(p.requestId) === null) return false;
		if (!("threadId" in p) || !nullOrUsable(p.threadId)) return false;
		if (
			"requestThreadIdLossy" in p
				? p.requestThreadIdLossy !== true || p.requestThreadId !== null
				: "requestThreadId" in p && !nullOrUsable(p.requestThreadId)
		)
			return false;
		if (
			!("turnId" in p) ||
			("turnIdLossy" in p ? p.turnIdLossy !== true || p.turnId !== null : !nullOrUsable(p.turnId))
		)
			return false;
		if (!("itemId" in p) || !nullOrUsable(p.itemId)) return false;
		if (typeof p.nativeMethod !== "string" || typeof p.approvalKind !== "string") return false;
		return kind === "decision" || typeof p.proposesBroadening === "boolean";
	};
	/** 001B-R6 (F01): a request as its writer records it: a runtime fact, every field written. */
	const requestWritten = (e: EndoEventV0, p: Record<string, unknown>) =>
		e.source === "runtime-fact" && fieldsWritten(e, p, "request");
	// 001B-R2 (A4) / 001B-R3 (R2-4) / 001B-R4 (R3-F03): why a record matters to this dispatch, or why it does not. In the window it
	// matters. Later, it is proven unrelated only by a known other instance, or by this instance with a known turn other than a known
	// dispatched turn; a missing or contradicted coordinate on either side proves nothing, so the record stays, as uncertain.
	// 001B-R5 (R4-1, I8): a negative claim needs what a positive one needs. Only a record its writer could have written
	// (`writerValid`), whose event coordinates are the ones its payload gives, and whose instance (and turn, where it is the proof) is
	// a usable identifier proves anything. An unknown instance is never another one. 001B-R6 (F02): `writerValid` now covers every
	// field (`fieldsWritten`); a decision so proven is still checked against the records of its own request, below.
	type PlacementV0 = EndoNativeEscalationUnmatchedDecisionV0["relevance"] | "before-window" | "proven-unrelated";
	const placementOf = (at: number, e: EndoEventV0, p: Record<string, unknown>, writerValid: boolean): PlacementV0 => {
		if (!Number.isFinite(at)) return "time-unreadable";
		if (at < args.fromMs) return "before-window";
		if (at <= args.toMs) return "window";
		const instanceId = usableId(p.instanceId);
		const turnId = knownTurnOf(e, p);
		const known = writerValid && instanceId !== null && sessionCoordinateAgrees(e, p) && runCoordinateAgrees(e, p);
		if (!known) return "uncertain-late";
		if (instanceId !== args.instanceId) return "proven-unrelated";
		if (turnId !== null && args.turnId !== null && turnId !== args.turnId) return "proven-unrelated";
		return turnId !== null && turnId === args.turnId ? "matching-late" : "uncertain-late";
	};
	const relevant = (placement: PlacementV0): placement is EndoNativeEscalationUnmatchedDecisionV0["relevance"] =>
		placement !== "before-window" && placement !== "proven-unrelated";
	// 001B-R3 (R2-1) / 001B-R4 (R3-F01, I2): the raw thread the authorisation names, from its key alone. A coordinate is the thread
	// itself when the thread is in the coordinate alphabet, and a hash otherwise; a hash-form coordinate is also the coordinate of the
	// literal thread of that name, so it names no thread exactly, and nothing is owned under it.
	const persistentPrefix = args.session === null ? null : `${args.session.source}:persistent:`;
	const authorisedSessionId =
		args.session !== null && persistentPrefix !== null && args.session.sessionKey.startsWith(persistentPrefix)
			? args.session.sessionKey.slice(persistentPrefix.length)
			: null;
	const authorisedCandidate =
		authorisedSessionId?.startsWith(CODEX_SESSION_COORDINATE_PREFIX) === true &&
		!CODEX_HASHED_SESSION_COORDINATE.test(authorisedSessionId)
			? authorisedSessionId.slice(CODEX_SESSION_COORDINATE_PREFIX.length)
			: null;
	const authorisedThread =
		authorisedCandidate !== null && codexEndoSessionIdV0(authorisedCandidate) === authorisedSessionId
			? authorisedCandidate
			: null;
	const requestThreadOf = (p: Record<string, unknown>): string | null =>
		"requestThreadId" in p && p.requestThreadIdLossy !== true ? str(p.requestThreadId) : null;
	const threadOf = (e: EndoEventV0, p: Record<string, unknown>): EndoNativeEscalationRequestViewV0["thread"] => {
		if (!sessionCoordinateAgrees(e, p)) return "contradicted";
		if (!("requestThreadId" in p) || p.requestThreadIdLossy === true) return "unestablished";
		const requestThreadId = str(p.requestThreadId);
		const threadId = str(p.threadId);
		if (requestThreadId === null || threadId === null) return "missing";
		if (authorisedThread === null) return "unbound";
		// Raw identifiers, compared exactly: a canonical coordinate is never the comparison.
		const claimsOurs = requestThreadId === authorisedThread;
		const recordOurs = threadId === authorisedThread;
		if (claimsOurs && recordOurs) return "owned";
		// No field is chosen because it agrees: a claim of the authorised thread that the record denies, or a record of the authorised
		// instance that carries another session, is a contradiction.
		if (claimsOurs || (str(p.instanceId) === args.instanceId && !recordOurs)) return "contradicted";
		return "other";
	};
	// 001B-R3 (R2-3) / 001B-R4 (R3-F02): a decision joins a request only if every coordinate both of them know agrees, in their
	// payloads and in their events, and its own event agrees with its payload. A field one of them lacks (an older record) is not a
	// disagreement.
	const agrees = (a: unknown, b: unknown) => str(a) === null || str(b) === null || str(a) === str(b);
	const consistent = (q: SeenRequestV0, e: EndoEventV0, r: Record<string, unknown>): boolean =>
		sessionCoordinateAgrees(e, r) &&
		runCoordinateAgrees(e, r) &&
		agrees(q.event.coordinates?.sessionId, e.coordinates?.sessionId) &&
		agrees(q.event.coordinates?.runId, e.coordinates?.runId) &&
		agrees(q.payload.turnId, r.turnId) &&
		(q.payload.turnIdLossy === true) === (r.turnIdLossy === true) &&
		agrees(q.payload.threadId, r.threadId) &&
		agrees(q.payload.nativeMethod, r.nativeMethod) &&
		// 001B-R5 (R4-3): the item and kind, which the adapter copies from the same parsed request into both records.
		agrees(q.payload.itemId, r.itemId) &&
		agrees(q.payload.approvalKind, r.approvalKind) &&
		(!("requestThreadId" in q.payload) ||
			!("requestThreadId" in r) ||
			(str(q.payload.requestThreadId) === str(r.requestThreadId) &&
				(q.payload.requestThreadIdLossy === true) === (r.requestThreadIdLossy === true)));
	// 001B-R4 (R3-F02): what a resolution record is, by its writers. Codex's own notice is a runtime fact: a cancellation with the
	// `server-resolved` code and no reply (since `7d01719597`). Every adapter decision is an authority decision: an acceptance (no
	// code) or a decline or cancellation with its code. Anything else, including a notice's code on any other record, is malformed.
	const shapeOf = (e: EndoEventV0, p: Record<string, unknown>): "notice" | "decision" | "malformed" => {
		if (p.code === "server-resolved")
			return e.source === "runtime-fact" &&
				p.resolution === "cancelled" &&
				!("reply" in p) &&
				sessionCoordinateAgrees(e, p) &&
				runCoordinateAgrees(e, p)
				? "notice"
				: "malformed";
		if (e.source !== "authority-decision") return "malformed";
		// 001B-R5 (R4-4): a reply, when there is one, is one the adapter writes; it may be absent (records before replies were kept).
		if ("reply" in p && p.reply !== "sent" && p.reply !== "not-sent") return "malformed";
		// 001B-R5 (R4-4): an acceptance carries a scope its writer writes, and no code.
		if (p.resolution === "accepted") return !("code" in p) && ACCEPTED_SCOPES.has(p.scope) ? "decision" : "malformed";
		if (p.resolution === "declined" || p.resolution === "cancelled")
			return typeof p.code === "string" ? "decision" : "malformed";
		return "malformed";
	};
	/** A join key only of usable identifiers: an empty or padded instance, or a request id the parser does not encode, joins nothing. */
	const keyOfRecord = (p: Record<string, unknown>): string | null => {
		const instanceId = usableId(p.instanceId);
		const requestId = codexRequestIdIdentityV0(p.requestId);
		return instanceId === null || requestId === null ? null : keyOf(instanceId, requestId);
	};
	// 001B-R4 (R3-F02) / 001B-R5 (R4-3, I4): two records about one request that cannot both describe it: an identity field both know
	// differs, or an event coordinate. A field one of them lacks is no conflict on its own.
	interface RecordReadV0 {
		event: EndoEventV0;
		payload: Record<string, unknown>;
	}
	const known = (v: unknown) => v !== null && v !== undefined;
	const differ = (a: unknown, b: unknown) => known(a) && known(b) && a !== b;
	const contradict = (a: RecordReadV0, b: RecordReadV0) =>
		SHARED_IDENTITY_FIELDS.some((k) => differ(a.payload[k], b.payload[k])) ||
		differ(a.event.coordinates?.sessionId, b.event.coordinates?.sessionId) ||
		differ(a.event.coordinates?.runId, b.event.coordinates?.runId);
	const interpretation = {
		malformedRequests: 0,
		malformedResolutions: 0,
		contradictedRequests: 0,
		disputedRequests: 0,
		unmatchedDecisions: [] as EndoNativeEscalationUnmatchedDecisionV0[],
		decisionAccount: { records: 0, onListedRows: 0, standalone: 0, notices: 0, beforeWindow: 0, provenUnrelated: 0 },
	};
	const witnesses: EndoNativeAcceptanceWitnessV0[] = [];
	// 001B-R6 (F01): append order. Within a stream it is the order the records were written in; across a migration the sealed legacy
	// log precedes the attachment stream. Nothing in the native stream records the authorisation, so no order places a record before
	// the window: a record's time does. Order can only contradict a time: a record appended after one whose time is in or after the
	// window is not shown, by order, to have come before it. `firstInWindow` is the first such record.
	let firstInWindow = Number.POSITIVE_INFINITY;
	for (const [index, { event: e }] of found.events.entries()) {
		if (e.kind !== REQUESTED && e.kind !== RESOLVED) continue;
		const at = Date.parse(e.at);
		if (Number.isFinite(at) && at >= args.fromMs) {
			firstInWindow = index;
			break;
		}
	}
	// Every request in the stream read, at any time: a decision whose request came before the window is not an orphan.
	interface SeenRequestV0 extends RecordReadV0 {
		at: number;
		verified: boolean;
		requestId: string | null;
		/** Whether it is listed: in the window, or later and naming the authorised instance and the dispatched turn. */
		listed: boolean;
		/** 001B-R6 (F01): its place in append order, and whether it is a request as its writer records it. */
		index: number;
		written: boolean;
	}
	const seen: SeenRequestV0[] = [];
	const byKey = new Map<string, SeenRequestV0[]>();
	// 001B-R6 (F02): every decision record of each usable request key, to check a decision against before it is proven unrelated.
	const decisionsByKey = new Map<string, (RecordReadV0 & { index: number })[]>();
	for (const [index, { event: e, verified }] of found.events.entries()) {
		if (e.kind === RESOLVED) {
			const key = keyOfRecord(payloadOf(e));
			if (key !== null)
				decisionsByKey.set(key, [...(decisionsByKey.get(key) ?? []), { event: e, payload: payloadOf(e), index }]);
			continue;
		}
		if (e.kind !== REQUESTED) continue;
		const p = payloadOf(e);
		const at = Date.parse(e.at);
		const requestId = str(p.requestId);
		const instanceId = str(p.instanceId);
		const bound = args.turnId !== null && str(p.turnId) === args.turnId && instanceId === args.instanceId;
		const listed = Number.isFinite(at) && requestId !== null && at >= args.fromMs && (at <= args.toMs || bound);
		const q: SeenRequestV0 = {
			event: e,
			payload: p,
			at,
			verified,
			requestId,
			listed,
			index,
			written: requestWritten(e, p),
		};
		seen.push(q);
		const key = keyOfRecord(p);
		if (key !== null) byKey.set(key, [...(byKey.get(key) ?? []), q]);
	}
	// 001B-R5 (R4-2, I8) / 001B-R6 (F01): whether an earlier request and a decision establish one exchange, so that the request's time
	// may exclude the decision. Every field of both is one their writers write (the request a runtime fact, the decision an authority
	// decision), its turn is not marked lossy, and every field the writer copies into both is the same, presence included. It is the
	// only request of its id that could be the decision's (checked by the caller); both are verified; the request was appended before
	// the decision, at a time not after it, and before anything whose time is in or after the window.
	const establishes = (
		q: SeenRequestV0,
		d: RecordReadV0 & { valid: boolean; verified: boolean; index: number; at: number },
	): boolean =>
		d.valid &&
		q.written &&
		q.payload.turnIdLossy !== true &&
		COPIED_FIELDS.every((k) => k in q.payload === k in d.payload && q.payload[k] === d.payload[k]) &&
		q.verified &&
		d.verified &&
		q.index < d.index &&
		q.at <= d.at &&
		q.index < firstInWindow;
	const reply = (p: Record<string, unknown>): EndoNativeEscalationRequestViewV0["reply"] =>
		p.reply === "sent" ? "sent" : p.reply === "not-sent" ? "not-sent" : "not-recorded";
	interface JoinedV0 extends RecordReadV0 {
		shape: ReturnType<typeof shapeOf>;
		ordinal: number;
		occurrence: EndoNativeRecordOccurrenceV0;
	}
	const joined = new Map<SeenRequestV0, JoinedV0[]>();
	const account = interpretation.decisionAccount;
	let ordinal = -1;
	for (const [index, { event: e, verified, stream, position }] of found.events.entries()) {
		if (e.kind !== RESOLVED) continue;
		ordinal += 1;
		account.records += 1;
		const p = payloadOf(e);
		const id = str(p.requestId);
		const at = Date.parse(e.at);
		const shape = shapeOf(e, p);
		// 001B-R6 (F02): a decision its writer could have written, every field included; an acceptance only on the owned-thread path
		// (its session thread known, and the thread its request named, when kept, that thread).
		const valid =
			shape === "decision" &&
			fieldsWritten(e, p, "decision") &&
			(p.resolution !== "accepted" ||
				(usableId(p.threadId) !== null &&
					!("requestThreadIdLossy" in p) &&
					(!("requestThreadId" in p) || p.requestThreadId === p.threadId)));
		const placement = placementOf(at, e, p, valid);
		const instanceId = str(p.instanceId);
		const key = keyOfRecord(p);
		const candidates = key === null ? [] : (byKey.get(key) ?? []);
		const matches = candidates.filter((q) => consistent(q, e, p));
		const occurrence = { stream, position };
		// 001B-R5 (I3): each acceptance claim gets its own witness, wherever the record goes.
		const witness = (
			disposition: "uncertain" | "excluded",
			exclusion: EndoNativeAcceptanceWitnessV0["exclusion"] = null,
		) => {
			if (p.resolution === "accepted")
				witnesses.push({
					record: e.id,
					ordinal,
					occurrence,
					requestId: id,
					at: e.at,
					disposition,
					exclusion,
					row: null,
					attribution: "none",
				});
		};
		const [match] = matches;
		const unique = matches.length === 1 ? match : undefined;
		// 001B-R4 (I6): a malformed record that may concern the dispatch, or that sits on a listed request, is counted.
		if (
			(id === null || !Number.isFinite(at) || shape === "malformed") &&
			(relevant(placement) || unique?.listed === true)
		)
			interpretation.malformedResolutions += 1;
		if (unique?.listed === true) {
			// Its witness, if it claims acceptance, is written with the request's row, below.
			joined.set(unique, [...(joined.get(unique) ?? []), { event: e, payload: p, shape, ordinal, occurrence }]);
			account.onListedRows += 1;
			continue;
		}
		// Codex's own notice is never a decision: off a listed request it is counted as a notice and nothing more.
		if (shape === "notice") {
			account.notices += 1;
			continue;
		}
		// 001B-R6 (F02): its own identity proves a decision unrelated only if nothing recorded of its own request (the same usable
		// instance and request id) contradicts it: a request it could not answer, or a decision naming another turn, item, thread or
		// session. Two records of one request that disagree cannot both be right, and either may be this dispatch's.
		const conflicted =
			placement === "proven-unrelated" &&
			key !== null &&
			(candidates.some((q) => !consistent(q, e, p)) ||
				(decisionsByKey.get(key) ?? []).some((o) => o.index !== index && contradict(o, { event: e, payload: p })));
		// 001B-R4 (R3-F03, I3): a decision that answers a request not listed stays as relevant as either record makes it: excluded
		// only when the decision is, or when the request is proven unrelated and the decision is not in the window.
		let relevance: EndoNativeEscalationUnmatchedDecisionV0["relevance"];
		let cause: EndoNativeEscalationUnmatchedDecisionV0["cause"];
		if (placement === "before-window") {
			account.beforeWindow += 1;
			witness("excluded", "recorded-before-window");
			continue;
		}
		if (placement === "proven-unrelated" && !conflicted) {
			account.provenUnrelated += 1;
			witness("excluded", "proven-unrelated");
			continue;
		}
		if (placement === "proven-unrelated") {
			relevance = "uncertain-late";
			cause = "identity-conflict";
		} else if (unique !== undefined) {
			const requestPlacement = placementOf(unique.at, unique.event, unique.payload, unique.written);
			// It answers a request from before the window: the exchange began before the authorisation (001B-R2 A4). 001B-R5 (R4-2,
			// I8): only when the two establish one exchange. A later request proven unrelated excludes nothing on its own: had the two
			// established one exchange, the decision would carry the same instance and turn and have proven itself unrelated above.
			// 001B-R6 (F01): and only when that request is the only one of its id that could be the decision's: no other of its
			// instance (then `unique` would not be), and none whose instance is unknown, which may be this one.
			const excluding =
				requestPlacement === "before-window" || (requestPlacement === "proven-unrelated" && placement !== "window");
			const sole =
				candidates.length === 1 &&
				!seen.some(
					(o) => o !== unique && str(o.payload.requestId) === id && usableId(o.payload.instanceId) === null,
				);
			if (
				requestPlacement === "before-window" &&
				sole &&
				establishes(unique, { event: e, payload: p, valid, verified, index, at })
			) {
				account.beforeWindow += 1;
				witness("excluded", "earlier-exchange");
				continue;
			}
			relevance = placement;
			cause = excluding ? "exchange-unestablished" : "request-not-listed";
		} else {
			relevance = placement;
			cause =
				key === null
					? "identity-unusable"
					: candidates.length === 0
						? "no-request"
						: matches.length === 0
							? "identity-conflict"
							: "ambiguous";
		}
		account.standalone += 1;
		witness("uncertain");
		interpretation.unmatchedDecisions.push({
			record: e.id,
			occurrence,
			requestId: id,
			instanceId,
			turnId: str(p.turnId),
			at: e.at,
			resolution: str(p.resolution),
			code: str(p.code),
			reply: reply(p),
			attribution: "none",
			cause,
			relevance,
		});
	}
	const requests: EndoNativeEscalationRequestViewV0[] = [];
	const beyondWindow = { listed: 0, listedThisTurn: 0, listedSession: 0, notListed: 0 };
	for (const q of seen) {
		const { event: e, payload: p, at, verified, requestId } = q;
		const placement = placementOf(at, e, p, q.written);
		// 001B-R2 (A4): a relevant request that cannot be placed or named is counted, never dropped silently.
		if (!Number.isFinite(at) || requestId === null) {
			if (relevant(placement)) interpretation.malformedRequests += 1;
			continue;
		}
		if (at < args.fromMs) continue;
		const turnId = str(p.turnId);
		const instanceId = str(p.instanceId);
		const threadId = str(p.threadId);
		const thread = threadOf(e, p);
		const turn = turnOf(e, p);
		if ((thread === "contradicted" || turn === "contradicted") && relevant(placement))
			interpretation.contradictedRequests += 1;
		// 001B-R5 (R4-1, I6): every writer records a usable instance, and a turn that is usable, absent or marked lossy; a relevant
		// request without them is malformed. It is still listed.
		const instanceKnown = usableId(p.instanceId);
		const turnUnusable = p.turnId !== null && p.turnId !== undefined && usableId(p.turnId) === null;
		if ((instanceKnown === null || turnUnusable) && relevant(placement)) interpretation.malformedRequests += 1;
		const timing: EndoNativeEscalationRequestViewV0["timing"] = at <= args.toMs ? "within-window" : "after-window";
		if (timing === "after-window") {
			// 001B-R (F03): a later request naming this instance and turn is still this attempt's; any other later one is counted, not
			// listed (and 001B-R4 R3-F03: its decisions are kept above, apart, unless proven unrelated).
			if (!q.listed) {
				beyondWindow.notListed += 1;
				continue;
			}
			beyondWindow.listed += 1;
		}
		const all = joined.get(q) ?? [];
		// 001B-R4 (R3-F02, I4): every record about this request is read. Codex's notices aside, the records must all be one valid
		// decision; records that differ are disputed, whatever their order, and no rule picks one of them.
		const decisions = all.filter((r) => r.shape !== "notice");
		// 001B-R5 (R4-3, I4): the records must also agree with each other, not only each with the request: two that each fit a request
		// silent on a field can still name different turns or items (`contradict`, above).
		const mutuallyInconsistent = all.some((a, i) => all.some((b, j) => j > i && contradict(a, b)));
		const signature = (r: (typeof all)[number]) =>
			JSON.stringify([
				r.shape,
				str(r.payload.resolution),
				str(r.payload.code),
				str(r.payload.reply),
				str(r.payload.scope),
			]);
		const signatures = new Set(decisions.map(signature));
		const [own] = decisions;
		let resolution: EndoNativeEscalationRequestViewV0["resolution"];
		let code: string | null = null;
		if (own === undefined) resolution = all.length > 0 ? "server-resolved-only" : "none-recorded";
		else if (signatures.size > 1 || mutuallyInconsistent) {
			resolution = "disputed";
			interpretation.disputedRequests += 1;
		} else {
			code = str(own.payload.code);
			// 001B-R3 (R2-3): a record without a resolution the adapter writes is unreadable, not a cancellation.
			if (own.shape === "malformed") resolution = "decision-unreadable";
			else if (own.payload.resolution === "accepted") resolution = "operator-accepted";
			else if (code === "reviewer-session-refused") resolution = "policy-refused";
			else if (own.payload.resolution === "declined" && code === "operator-declined")
				resolution = "operator-declined";
			else if (own.payload.resolution === "declined") resolution = "declined-other";
			else resolution = "cancelled";
		}
		const replies = new Set(decisions.map((r) => reply(r.payload)));
		const [onlyReply] = replies;
		const bound = args.turnId !== null && turnId === args.turnId && instanceId === args.instanceId;
		const attribution: EndoNativeEscalationRequestViewV0["attribution"] =
			bound && thread === "owned" && turn === "agrees" ? "this-turn" : "session";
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
			turn,
			instanceId,
			at: e.at,
			attribution,
			instance: instanceKnown === null ? "unknown" : instanceKnown === args.instanceId ? "authorised" : "other",
			timing,
			record: verified ? "verified" : "unverified",
			resolution,
			acceptanceClaimed: decisions.some((r) => r.payload.resolution === "accepted"),
			code,
			reply: replies.size === 1 && onlyReply !== undefined ? onlyReply : "not-recorded",
		});
		// 001B-R5 (I3): each acceptance claim on this request, with what the request's reading made of it. A claim on a request is
		// never a notice, so the request has a decision: accepted (one valid acceptance, or the same one again), disputed, or
		// unreadable (an acceptance no writer wrote).
		for (const r of all)
			if (r.payload.resolution === "accepted")
				witnesses.push({
					record: r.event.id,
					ordinal: r.ordinal,
					occurrence: r.occurrence,
					requestId,
					at: r.event.at,
					disposition:
						resolution === "operator-accepted"
							? "established"
							: resolution === "disputed"
								? "disputed"
								: "unreadable",
					exclusion: null,
					row: requests.length - 1,
					attribution,
				});
	}
	witnesses.sort((a, b) => a.ordinal - b.ordinal);
	const acceptanceAccount = { claims: 0, established: 0, disputed: 0, unreadable: 0, uncertain: 0, excluded: 0 };
	for (const w of witnesses) {
		acceptanceAccount.claims += 1;
		acceptanceAccount[w.disposition] += 1;
	}
	const interpreted: EndoNativeEscalationInterpretationV0 =
		found.stream === "unreadable"
			? ENDO_NATIVE_INTERPRETATION_NOT_READ_V0
			: {
					state:
						interpretation.malformedRequests +
							interpretation.malformedResolutions +
							interpretation.contradictedRequests +
							interpretation.disputedRequests +
							interpretation.unmatchedDecisions.length ===
						0
							? "complete"
							: "incomplete",
					...interpretation,
					acceptanceWitnesses: witnesses,
					acceptanceAccount,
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
	// 001B-R4 (R3-F02): an acceptance claimed by any record about a request is said, disputed or not.
	if (e.requests.some((r) => r.resolution === "operator-accepted" || r.acceptanceClaimed === true))
		gaps.push("native-escalation-accepted");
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
	// 001B-R4 (R3-F01, R3-F02): a turn that contradicts its run coordinate or could not be kept, and decisions that disagree.
	if (e.requests.some((r) => r.turn === "contradicted")) gaps.push("native-request-turn-contradicted");
	if (e.requests.some((r) => r.turn === "inexact")) gaps.push("native-request-turn-inexact");
	if (e.requests.some((r) => r.resolution === "disputed")) gaps.push("native-decision-disputed");
	// 001B-R2 (A4): a verified stream whose native history could not all be interpreted shows nothing about what was not asked.
	const interpretation = e.interpretation ?? ENDO_NATIVE_INTERPRETATION_NOT_READ_V0;
	if (interpretation.state === "incomplete") gaps.push("native-evidence-semantically-incomplete");
	// 001B-R3 (R2-3, R2-4): why a decision stands alone, and whether it is only possibly this attempt's.
	const unmatched = interpretation.unmatchedDecisions;
	if (unmatched.some((d) => d.cause === undefined || d.cause === "no-request" || d.cause === "identity-unusable"))
		gaps.push("native-decision-without-request");
	if (unmatched.some((d) => d.cause === "identity-conflict" || d.cause === "ambiguous"))
		gaps.push("native-decision-contradicts-request");
	// 001B-R4 (R3-F03): a decision kept because the request it answers is not listed.
	if (unmatched.some((d) => d.cause === "request-not-listed")) gaps.push("native-decision-of-unlisted-request");
	// 001B-R5 (R4-2): a decision kept because the earlier or unrelated request it answers does not establish the exchange.
	if (unmatched.some((d) => d.cause === "exchange-unestablished")) gaps.push("native-decision-exchange-unestablished");
	if (unmatched.some((d) => d.relevance === "uncertain-late")) gaps.push("native-decision-relevance-uncertain");
	if (
		interpretation.unmatchedDecisions.some((d) => d.resolution === "accepted") &&
		!gaps.includes("native-escalation-accepted")
	)
		gaps.push("native-escalation-accepted");
	if ((e.beyondWindow?.notListed ?? 0) > 0) gaps.push("native-records-beyond-window-not-listed");
	return gaps;
}
