// REVIEW-PILOT-001B-R7: what each native approval record of one Codex attachment supports, in five stages kept apart
// (ENDOPHASIA-EPISTEMIC-001B semantic contract 1.0, ratified with the null-turn adjudication):
//
//   provenance     which records lie in a verified prefix, and whether the read covered every stream it needed
//   validity       whether a writer of that kind could have recorded each record, field by field, on its own
//   consistency    every other record that cannot be told apart from it by a known instance or request id, and what they say
//   justification  the positive evidence for a conclusion: one request in scope (an established decision), or an exclusion ground
//   disposition    what may be said of it: established, excluded (with every ground that holds), Codex's notice, or unresolved
//
// No stage stands in for another: agreement between records is no evidence that either was written, a valid record says nothing
// of its neighbours, and the absence of proof for one conclusion is never proof of another. A definitive conclusion (established
// or excluded) needs all five. Nothing here reads a store, selects a row or confers authority; the reader projects it.

import type { EndoEventV0 } from "../../protocol/event.ts";
import { codexEndoRunIdV0, codexEndoSessionIdV0 } from "../codex/events.ts";
import {
	CODEX_NATIVE_APPROVAL_METHOD_KINDS_V0,
	codexExactIdentityV0,
	codexRequestIdIdentityV0,
} from "../codex/native-approvals.ts";

/** One native approval record as read: its event, whether it lies in its stream's verified prefix, and its place there. */
export interface EndoNativeApprovalRecordV0 {
	readonly event: EndoEventV0;
	readonly verified: boolean;
	readonly stream: "legacy" | "attachment";
	readonly position: number;
}

export interface EndoNativeAssessmentContextV0 {
	/** The authorised instance. */
	readonly instanceId: string;
	/** The dispatched turn, only as a recorded transport outcome gave it. */
	readonly turnId: string | null;
	/**
	 * 001B-R8 (R7-2): the authorised session as the authorisation recorded it (source and source-qualified key), null when there is
	 * none. The assessment validates it (`endoCodexAuthorisedSessionV0`): an invalid one is no usable reference, so it supports no
	 * definitive conclusion and names no dispatched turn.
	 */
	readonly session: { readonly source: string; readonly sessionKey: string } | null;
	readonly fromMs: number;
	readonly toMs: number;
	/**
	 * Whether the read covered every native stream it needed and verified every record in it. Without it, a suffix not read may hold
	 * another record of any request, and no conclusion that needs the whole of a request's records is available.
	 */
	readonly complete: boolean;
}

/** Why a record supports no definitive conclusion. The contract's vocabulary; several may hold at once. */
export type EndoNativeAssessmentReasonV0 =
	/** The authorised instance, session or window is no usable reference. */
	| "invalid-context"
	/** Some record may not have been read or verified (`complete` false). */
	| "incomplete-coverage"
	/** A null-turn acceptance of the old shape: possible only under writers this read cannot date (the null-turn adjudication, R7). */
	| "writer-undated"
	/** A record of this request is one no writer of its kind could have written. */
	| "writer-shape"
	/** A record of this request could have been written, but is unverified, or its event id or time is unusable or not unique. */
	| "metadata-or-provenance"
	/** More than one request may be this one. */
	| "ambiguous-request"
	/** Two records of this request name different values for a field the writer copies into both. */
	| "identity-conflict"
	/** The records agree where both know a field, but one lacks a field the other has. */
	| "incomplete-copy"
	/** Two resolution records of this request differ in resolution, scope, code or reply. */
	| "outcome-conflict"
	/** A record of this request marks a thread or turn as not kept exactly. */
	| "lossy"
	/** A record of the authorised instance names a session thread other than the authorised one. */
	| "session-conflict"
	/** A request is not appended before a resolution of it. */
	| "append-order"
	/** A request's recorded time is after a resolution of it. */
	| "reversed-time"
	/** A record recorded before the window is appended after a record recorded in or after it, or beside one with no usable time. */
	| "boundary-order"
	/** An adapter decision with no request of its own. */
	| "no-request"
	/** An adapter decision whose one request is neither in scope nor a ground for exclusion. */
	| "unplaced-request"
	/** A request with no resolution record. */
	| "no-resolution-record";

export type EndoNativeExclusionGroundV0 = "recorded-before-window" | "earlier-exchange" | "proven-unrelated";

export interface EndoNativeRecordAssessmentV0 {
	readonly role: "request" | "notice" | "decision";
	/** Provenance: inside its stream's verified prefix. */
	readonly verifiedPrefix: boolean;
	/** Validity: a record its writer could have written, field by field. */
	readonly writerShape: boolean;
	/** Validity with provenance: verified, writer-shaped, and its event id and time usable and its own. */
	readonly valid: boolean;
	/** Consistency: the indices of every record that cannot be told apart from it, itself included. */
	readonly support: readonly number[];
	/** The indices of requests that match it on every copied field, both valid: a local association, never a pointer. */
	readonly associations: readonly number[];
	readonly reasons: readonly EndoNativeAssessmentReasonV0[];
	/** Every exclusion ground that holds (resolution records only; empty unless `disposition` is `excluded`). */
	readonly proofs: readonly EndoNativeExclusionGroundV0[];
	/** Resolution records: what may be said of it. Requests: null. */
	readonly disposition: "established" | "excluded" | "notice" | "disputed" | "unreadable" | "uncertain" | null;
	/** The established decision's request (an index), and nothing otherwise. */
	readonly request: number | null;
	/**
	 * Requests: `this-turn` when valid, of the authorised instance, both raw threads the authorised one, and naming the dispatched
	 * turn; `session` otherwise. An established decision: the same of its own fields. Anything else: `none`.
	 */
	readonly attribution: "this-turn" | "session" | "none";
}

export const ENDO_NATIVE_UNRESOLVED_DISPOSITIONS_V0: ReadonlySet<string> = new Set([
	"disputed",
	"unreadable",
	"uncertain",
]);

const REQUESTED = "codex.native-approval-requested";
const RESOLVED = "codex.native-approval-resolved";
/**
 * The codes each adapter decline or cancellation carries (`EndoDevelopNativeApprovalOutcomeV0` and the Codex adapter's own
 * `connection-not-current`, `binding-mismatch` and `stale-attachment` ends): the finite table the contract makes normative.
 */
const DECISION_CODES: Readonly<Record<"declined" | "cancelled", ReadonlySet<unknown>>> = {
	declined: new Set([
		"operator-declined",
		"no-operator-decision",
		"unknown-approval-kind",
		"prompt-authority-not-inheritable",
		"scope-broadening-refused",
		"binding-mismatch",
		"decision-expired",
		"connection-not-current",
		"reviewer-session-refused",
	]),
	cancelled: new Set([
		"operator-cancelled",
		"no-operator-decision",
		"binding-mismatch",
		"stale-attachment",
		"unsupported-native-approvals",
	]),
};
/** Every field the adapter copies from one parsed request into both its request record and its resolution records. */
const COPIED = [
	"instanceId",
	"requestId",
	"threadId",
	"requestThreadId",
	"turnId",
	"itemId",
	"nativeMethod",
	"approvalKind",
	"requestThreadIdLossy",
	"turnIdLossy",
] as const;
const TERMINAL = ["resolution", "scope", "code", "reply"] as const;
const MAX_INSTANT = 8_640_000_000_000_000;

/**
 * An opaque identity kept exactly: 1 to `max` UTF-16 units, nothing a sanitiser would change, no lone surrogate. 001B-R8 (R7-1): the
 * Codex adapter's own rule, which request ids outside the RPC encoding and join keys use too.
 */
const exact = (v: unknown, max = 256): v is string => typeof v === "string" && codexExactIdentityV0(v, max).value === v;
const requestIdOf = (v: unknown, o: { sequenced?: boolean } = {}): v is string =>
	codexRequestIdIdentityV0(v, o) !== null;
const instant = (n: number): boolean => Number.isInteger(n) && n >= 0 && n <= MAX_INSTANT;

const CODEX_LIVE_SOURCE = "codex-live";
const PERSISTENT_PREFIX = `${CODEX_LIVE_SOURCE}:persistent:`;
const LAUNCH_PREFIX = `${CODEX_LIVE_SOURCE}:launch:`;
const SESSION_COORDINATE_PREFIX = "endo.session.codex.";
/** The coordinate `codexEndoSessionIdV0` gives a thread outside its alphabet, which the literal thread of that name also has. */
const HASHED_SESSION_COORDINATE = /^endo\.session\.codex\.sha256-[0-9a-f]{48}$/;

/**
 * 001B-R8 (R7-2): what an authorised Codex session supports. `valid`: a live Codex session whose key the session grammar admits, a
 * persistent coordinate (`codex-live:persistent:endo.session.codex.<1-200 of [A-Za-z0-9._-]>`) or a launch key
 * (`codex-live:launch:<any>`), kept exactly (512 units). Only a valid session is a reference for a definitive conclusion. `thread`:
 * the raw thread its persistent coordinate names exactly, from the key alone; null for a launch key and for a hash-form coordinate,
 * which is also the coordinate of the literal thread of that name. Whether a record names another session is read from `thread`
 * whatever `valid` says; nothing is owned, and no turn is this one's, under an invalid session.
 */
export function endoCodexAuthorisedSessionV0(
	session: { readonly source: string; readonly sessionKey: string } | null,
): { valid: boolean; thread: string | null } {
	if (session === null) return { valid: false, thread: null };
	const key = session.sessionKey;
	const coordinate =
		typeof key === "string" && key.startsWith(PERSISTENT_PREFIX) ? key.slice(PERSISTENT_PREFIX.length) : null;
	const raw =
		coordinate?.startsWith(SESSION_COORDINATE_PREFIX) === true
			? coordinate.slice(SESSION_COORDINATE_PREFIX.length)
			: null;
	const thread =
		raw !== null && !HASHED_SESSION_COORDINATE.test(coordinate as string) && codexEndoSessionIdV0(raw) === coordinate
			? raw
			: null;
	const grammar =
		(raw !== null && /^[A-Za-z0-9._-]{1,200}$/.test(raw)) ||
		(typeof key === "string" && key.startsWith(LAUNCH_PREFIX) && key.length > LAUNCH_PREFIX.length);
	return { valid: session.source === CODEX_LIVE_SOURCE && exact(key, 512) && grammar, thread };
}
const has = (p: Record<string, unknown>, k: string) => Object.hasOwn(p, k);
/** Field value with absence kept apart from null. */
const MISSING = Symbol("missing");
const field = (p: Record<string, unknown>, k: string): unknown => (has(p, k) ? p[k] : MISSING);
const known = (v: unknown) => v !== null && v !== undefined && v !== MISSING;
/** Equality of two decoded JSON values. */
const same = (a: unknown, b: unknown): boolean => {
	if (a === b) return true;
	if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
	if (Array.isArray(a) !== Array.isArray(b)) return false;
	const ka = Object.keys(a);
	const kb = Object.keys(b);
	return (
		ka.length === kb.length &&
		ka.every((k) => has(b as Record<string, unknown>, k) && same((a as never)[k], (b as never)[k]))
	);
};
const signatureEqual = (p: Record<string, unknown>, q: Record<string, unknown>, keys: readonly string[]) =>
	keys.every((k) => same(field(p, k), field(q, k)));

interface ReadRecordV0 {
	readonly event: EndoEventV0;
	readonly payload: Record<string, unknown>;
	readonly role: "request" | "notice" | "decision";
	readonly at: number;
	readonly verified: boolean;
	readonly stream: "legacy" | "attachment";
	readonly position: number;
}

/** Validity: what a writer of this kind could have recorded, from this record alone. */
function writerShape(r: ReadRecordV0): boolean {
	const { event: e, payload: p, role } = r;
	if (!exact(p.instanceId) || !requestIdOf(p.requestId)) return false;
	for (const k of ["threadId", "turnId", "itemId"]) if (!has(p, k) || !(p[k] === null || exact(p[k]))) return false;
	if (!(p.requestThreadId === undefined || p.requestThreadId === null || exact(p.requestThreadId))) return false;
	if (!exact(p.nativeMethod, 128)) return false;
	if ((CODEX_NATIVE_APPROVAL_METHOD_KINDS_V0.get(p.nativeMethod) ?? "unknown") !== p.approvalKind) return false;
	// The event's coordinates are the ones the adapter derives from the session thread and the turn the record carries.
	const thread = p.threadId as string | null;
	const turn = p.turnId as string | null;
	if ((e.coordinates?.sessionId ?? null) !== (thread === null ? null : codexEndoSessionIdV0(thread))) return false;
	if ((e.coordinates?.runId ?? null) !== (turn === null ? null : codexEndoRunIdV0(turn))) return false;
	// A loss marker is written only as `true`, and only beside the field it marks, present and null.
	for (const k of ["turnId", "requestThreadId"])
		if (has(p, `${k}Lossy`) && (p[`${k}Lossy`] !== true || !has(p, k) || p[k] !== null)) return false;
	const fact = e.source === "runtime-fact";
	if (role === "request") {
		const kind = p.approvalKind;
		return (
			fact &&
			typeof p.proposesBroadening === "boolean" &&
			// Command and file requests may propose broadening; a permissions request always does; nothing else does.
			(kind === "command-execution" ||
				kind === "file-change" ||
				p.proposesBroadening === (kind === "permissions")) &&
			!["resolution", "code", "scope", "reply"].some((k) => has(p, k))
		);
	}
	// Codex's own notice: a runtime fact the adapter records, with no reply and no scope (since `7d01719597`).
	if (role === "notice") return fact && !has(p, "reply") && !has(p, "scope");
	if (e.source !== "authority-decision") return false;
	// A reply, when kept (since `e57af3c265`), says only whether it was handed to the connection.
	if (has(p, "reply") && p.reply !== "sent" && p.reply !== "not-sent") return false;
	if (p.resolution === "accepted") {
		// A Codex acceptance: a command or file change, once, on the session's own thread (the one the request named, when kept).
		// Every inspected Codex writer disables broadening, so a generic session or policy-amendment scope is never Codex's.
		const historical = !has(p, "requestThreadId");
		return (
			(p.approvalKind === "command-execution" || p.approvalKind === "file-change") &&
			p.scope === "once" &&
			!has(p, "code") &&
			thread !== null &&
			(historical || p.requestThreadId === thread) &&
			!has(p, "turnIdLossy") &&
			// A null turn only in the old shape: no request thread, no reply, and no sequence (writers before `4328f4b7ee`).
			(turn !== null || (historical && !has(p, "reply") && requestIdOf(p.requestId, { sequenced: false })))
		);
	}
	if (p.resolution !== "declined" && p.resolution !== "cancelled") return false;
	return !has(p, "scope") && DECISION_CODES[p.resolution]?.has(p.code) === true;
}

/**
 * Whether two records can be told apart by a known instance or a known request id. An unusable value is no proof of difference: such
 * a record overlaps every record of the other component. The relation challenges only; it is never closed transitively or joined on.
 */
const overlaps = (p: Record<string, unknown>, q: Record<string, unknown>): boolean =>
	(!exact(p.instanceId) || !exact(q.instanceId) || p.instanceId === q.instanceId) &&
	(!requestIdOf(p.requestId) || !requestIdOf(q.requestId) || p.requestId === q.requestId);

/** Append order: within a stream as written; the sealed legacy log before the attachment stream; no other order. */
const before = (a: ReadRecordV0, b: ReadRecordV0): boolean =>
	a.stream === b.stream ? a.position < b.position : a.stream === "legacy" && b.stream === "attachment";

export function assessEndoNativeApprovalRecordsV0(
	records: readonly EndoNativeApprovalRecordV0[],
	ctx: EndoNativeAssessmentContextV0,
): EndoNativeRecordAssessmentV0[] {
	const read: ReadRecordV0[] = records.map(({ event: e, verified, stream, position }) => {
		const p =
			typeof e.payload === "object" && e.payload !== null && !Array.isArray(e.payload)
				? (e.payload as Record<string, unknown>)
				: {};
		const role =
			e.kind === REQUESTED
				? "request"
				: p.code === "server-resolved" && p.resolution === "cancelled"
					? "notice"
					: "decision";
		return { event: e, payload: p, role, at: Date.parse(e.at), verified, stream, position };
	});
	// Provenance and validity, record by record.
	const shapes = read.map((r) => (r.event.kind === REQUESTED || r.event.kind === RESOLVED) && writerShape(r));
	const valid = read.map(
		(r, i) =>
			r.verified &&
			shapes[i] === true &&
			exact(r.event.id) &&
			instant(r.at) &&
			!read.some(
				(o, j) =>
					j !== i &&
					o.verified &&
					((o.stream === r.stream && o.position === r.position) || o.event.id === r.event.id),
			),
	);
	// 001B-R8 (R7-2): the session is part of the context. An invalid one is no reference: it supports no definitive conclusion, and
	// the turn a transport outcome under it gave is no turn of this dispatch's.
	const authorised = endoCodexAuthorisedSessionV0(ctx.session);
	const contextValid =
		authorised.valid && exact(ctx.instanceId) && instant(ctx.fromMs) && instant(ctx.toMs) && ctx.fromMs <= ctx.toMs;
	const T = authorised.valid && exact(ctx.turnId) ? ctx.turnId : null;
	const S = authorised.thread;
	const onTurn = (p: Record<string, unknown>) =>
		T !== null &&
		p.instanceId === ctx.instanceId &&
		p.turnId === T &&
		S !== null &&
		p.threadId === S &&
		p.requestThreadId === S;

	return read.map((d, i): EndoNativeRecordAssessmentV0 => {
		const p = d.payload;
		const support = read.flatMap((x, j) => (overlaps(p, x.payload) ? [j] : []));
		const qs = support.filter((j) => read[j]?.role === "request");
		const ds = support.filter((j) => read[j]?.role !== "request");
		const at = (j: number) => read[j] as ReadRecordV0;
		const reasons: EndoNativeAssessmentReasonV0[] = [];
		// Consistency: everything that may be the same request is weighed before any row is chosen.
		if (!contextValid) reasons.push("invalid-context");
		if (!ctx.complete) reasons.push("incomplete-coverage");
		if (
			ds.some((z) => at(z).payload.resolution === "accepted" && at(z).payload.turnId === null && shapes[z] === true)
		)
			reasons.push("writer-undated");
		if (support.some((j) => shapes[j] !== true)) reasons.push("writer-shape");
		if (support.some((j) => shapes[j] === true && valid[j] !== true)) reasons.push("metadata-or-provenance");
		if (qs.length > 1) reasons.push("ambiguous-request");
		const conflict = COPIED.some((k) => {
			const values = support.map((j) => field(at(j).payload, k)).filter(known);
			return values.some((v) => !same(v, values[0]));
		});
		if (conflict) reasons.push("identity-conflict");
		else if (support.some((j) => !signatureEqual(at(j).payload, p, COPIED))) reasons.push("incomplete-copy");
		const first = ds[0];
		if (first !== undefined && ds.some((j) => !signatureEqual(at(j).payload, at(first).payload, TERMINAL)))
			reasons.push("outcome-conflict");
		if (support.some((j) => has(at(j).payload, "turnIdLossy") || has(at(j).payload, "requestThreadIdLossy")))
			reasons.push("lossy");
		if (
			S !== null &&
			support.some((j) => {
				const x = at(j).payload;
				return (
					x.instanceId === ctx.instanceId && x.threadId !== null && x.threadId !== undefined && x.threadId !== S
				);
			})
		)
			reasons.push("session-conflict");
		if (reasons.length === 0) {
			// The writer records a request before answering it: storage and recorded time must both allow that edge.
			if (qs.some((q) => ds.some((z) => !before(at(q), at(z))))) reasons.push("append-order");
			if (qs.some((q) => ds.some((z) => at(q).at > at(z).at))) reasons.push("reversed-time");
			// A record dated before the window must also have been appended before everything dated in or after it.
			if (
				support.some(
					(j) =>
						at(j).at < ctx.fromMs &&
						read.some((x) => !instant(x.at) || (x.at >= ctx.fromMs && !before(at(j), x))),
				)
			)
				reasons.push("boundary-order");
		}
		const associations = qs.filter(
			(j) => valid[i] === true && valid[j] === true && signatureEqual(at(j).payload, p, COPIED),
		);
		const base = { verifiedPrefix: d.verified, writerShape: shapes[i] === true, valid: valid[i] === true, support };
		if (d.role === "request") {
			if (ds.length === 0) reasons.push("no-resolution-record");
			return {
				...base,
				role: "request",
				associations,
				reasons,
				proofs: [],
				disposition: null,
				request: null,
				attribution: valid[i] === true && onTurn(p) ? "this-turn" : "session",
			};
		}
		// Justification: one request in scope establishes a decision; otherwise only a named ground excludes it.
		const proofs: EndoNativeExclusionGroundV0[] = [];
		let established = false;
		const local = p.instanceId === ctx.instanceId;
		const turn = p.turnId;
		const [qi] = qs;
		if (reasons.length === 0) {
			const q = qi === undefined ? undefined : at(qi);
			const inScope =
				q !== undefined && q.at >= ctx.fromMs && (q.at <= ctx.toMs || (local && known(turn) && turn === T));
			established = inScope && d.role === "decision";
			if (!inScope) {
				if (d.at < ctx.fromMs) proofs.push("recorded-before-window");
				if (q !== undefined && q.at < ctx.fromMs && ctx.fromMs <= d.at) proofs.push("earlier-exchange");
				if (d.at > ctx.toMs && (!local || (T !== null && known(turn) && turn !== T)))
					proofs.push("proven-unrelated");
			}
			if (proofs.length === 0 && !established && d.role === "decision")
				reasons.push(qi === undefined ? "no-request" : "unplaced-request");
		}
		const disposition =
			d.role === "notice" && reasons.length === 0
				? "notice"
				: proofs.length > 0
					? "excluded"
					: established
						? "established"
						: reasons.includes("outcome-conflict") || reasons.includes("identity-conflict")
							? "disputed"
							: valid[i] !== true
								? "unreadable"
								: "uncertain";
		return {
			...base,
			role: d.role,
			associations,
			reasons,
			proofs: disposition === "excluded" ? proofs : [],
			disposition,
			request: established && qi !== undefined ? qi : null,
			attribution: established ? (onTurn(p) ? "this-turn" : "session") : "none",
		};
	});
}
