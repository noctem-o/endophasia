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
import { readEndoEventStoreV0 } from "../../storage/event-store-read.ts";
import { CODEX_RECORDING_PRODUCER_PREFIX_V0 } from "../codex/events.ts";

export interface EndoNativeEscalationRequestViewV0 {
	requestId: string;
	nativeMethod: string | null;
	approvalKind: string | null;
	threadId: string | null;
	turnId: string | null;
	instanceId: string | null;
	at: string;
	/** `this-turn`: the request names the dispatched turn; `session`: it does not (before the turn id, none, or another operation). */
	attribution: "this-turn" | "session";
	/** Whether the request came from the instance the dispatch was authorised against (a reconnect starts another). */
	instance: "authorised" | "other";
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
	stream: "read" | "incomplete" | "unreadable" | "not-read";
	window: { fromMs: number; toMs: number } | null;
	requests: EndoNativeEscalationRequestViewV0[];
	consequence: "not-observed-by-native-records";
}

const str = (v: unknown): string | null => (typeof v === "string" ? v : null);

/**
 * The native requests of `attachmentId`'s stream recorded from `fromMs` to `toMs` (inclusive), resolved against their resolutions.
 * `stream` says whether the stream was read whole; anything else means the list may be missing requests.
 */
export function readEndoNativeEscalationRequestsV0(args: {
	readonly root: string;
	readonly attachmentId: string;
	readonly instanceId: string;
	readonly turnId: string | null;
	readonly fromMs: number;
	readonly toMs: number;
	readonly now?: () => number;
}): { stream: EndoNativeEscalationEvidenceV0["stream"]; requests: EndoNativeEscalationRequestViewV0[] } {
	let events: readonly EndoEventV0[];
	let whole: boolean;
	try {
		// The whole store is read: a read of one attachment (`only`) cannot verify that attachment's commitment receipt.
		const read = readEndoEventStoreV0(args.root, args.now === undefined ? {} : { now: args.now });
		if (!read.evidence) return { stream: "unreadable", requests: [] };
		// The adapter writes to its attachment's stream in an E4 store, and to the legacy log in a legacy store. Both are read, and only
		// events this attachment's adapter produced are kept. Neither stream present: nothing can be said, so it is unreadable.
		const used = read.streams.filter(
			(s) =>
				s.standing.stream.kind === "legacy" ||
				(s.standing.stream.kind === "attachment" && s.standing.stream.attachmentId === args.attachmentId),
		);
		if (used.length === 0) return { stream: "unreadable", requests: [] };
		const producer = `${CODEX_RECORDING_PRODUCER_PREFIX_V0}${args.attachmentId}`;
		events = used.flatMap((s) => s.events.filter((e) => e.producer === producer));
		// Each stream's own standing: an unrelated attachment that cannot be read does not make this list incomplete.
		whole = used.every((s) => s.standing.completeness === "complete" && s.standing.watermark !== null);
	} catch {
		return { stream: "unreadable", requests: [] };
	}
	const inWindow = (e: EndoEventV0): boolean => {
		const at = Date.parse(e.at);
		return Number.isFinite(at) && at >= args.fromMs && at <= args.toMs;
	};
	const payloadOf = (e: EndoEventV0): Record<string, unknown> =>
		typeof e.payload === "object" && e.payload !== null && !Array.isArray(e.payload)
			? (e.payload as Record<string, unknown>)
			: {};
	const resolutions = new Map<string, Record<string, unknown>[]>();
	for (const e of events) {
		if (e.kind !== "codex.native-approval-resolved") continue;
		const p = payloadOf(e);
		const id = str(p.requestId);
		if (id === null) continue;
		const list = resolutions.get(id) ?? [];
		list.push(p);
		resolutions.set(id, list);
	}
	const requests: EndoNativeEscalationRequestViewV0[] = [];
	for (const e of events) {
		if (e.kind !== "codex.native-approval-requested" || !inWindow(e)) continue;
		const p = payloadOf(e);
		const requestId = str(p.requestId);
		if (requestId === null) continue;
		const turnId = str(p.turnId);
		const instanceId = str(p.instanceId);
		const all = resolutions.get(requestId) ?? [];
		// The adapter's own resolution (source authority-decision) is the decision; `server-resolved` is Codex's notice only.
		const own = all.find((r) => r.code !== "server-resolved" && r.instanceId === instanceId);
		const code = own === undefined ? null : str(own.code);
		let resolution: EndoNativeEscalationRequestViewV0["resolution"];
		if (own === undefined) resolution = all.length > 0 ? "server-resolved-only" : "none-recorded";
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
			threadId: str(p.threadId),
			turnId,
			instanceId,
			at: e.at,
			attribution: args.turnId !== null && turnId === args.turnId ? "this-turn" : "session",
			instance: instanceId === args.instanceId ? "authorised" : "other",
			resolution,
			code,
			reply,
		});
	}
	return { stream: whole ? "read" : "incomplete", requests };
}

/** The gaps native escalation evidence adds to a read-only Codex dispatch. */
export function endoNativeEscalationGapsV0(e: EndoNativeEscalationEvidenceV0): string[] {
	const gaps: string[] = [];
	if (e.session !== "refused-for-session-at-every-sample") gaps.push("native-escalation-open");
	if (e.stream === "unreadable" || e.stream === "incomplete") gaps.push("native-evidence-unreadable");
	if (e.stream === "not-read") gaps.push("native-evidence-not-read");
	if (e.requests.some((r) => r.resolution === "operator-accepted")) gaps.push("native-escalation-accepted");
	if (e.requests.length > 0) gaps.push("native-escalation-requested");
	if (e.requests.some((r) => r.resolution === "none-recorded" || r.resolution === "server-resolved-only"))
		gaps.push("native-escalation-resolution-not-recorded");
	return gaps;
}
