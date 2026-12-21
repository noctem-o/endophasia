// ENDOPHASIA-REVIEW-PILOT-001B-R4: a bounded, deterministic property test of the native escalation evidence invariants (I1-I7 in
// docs/designs/review-pilot-001b-reviewer-authority.md), and an exhaustive table of the transport outcome contract.
//
// Every case writes synthetic Codex records into a fresh legacy store, through the store's own writer, and reads them with the
// production reader. The oracles below are written from the invariants and from the adapter's writers, not from the reader: where an
// oracle has to approximate the reader's join, it only ever permits less (an acceptance may be excluded), never demands a claim the
// invariants do not require. Passing is evidence over the cases explored, not a proof of the invariants.
//
// Seeds are fixed (SEEDS), so every run explores the same cases. Set ENDO_R4_STATS (and, for the 001B-R5 and R6 sections, ENDO_R5_STATS and ENDO_R6_STATS) to a file path to have the domain's counts written.

import { createHash } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { buildCodexCanonicalEventV0, codexEndoSessionIdV0 } from "../adapters/codex/events.ts";
import { parseCodexServerRequestV0 } from "../adapters/codex/native-approvals.ts";
import { endoAdapterOutcomeContractV0 } from "../adapters/develop/dispatch-observations.ts";
import {
	endoNativeEscalationGapsV0,
	readEndoNativeEscalationRequestsV0,
} from "../adapters/develop/native-escalation-evidence.ts";
import { ENDO_DEVELOP_ADAPTER_OUTCOME_SCHEMA_V0 } from "../protocol/develop-adapter-authorization.ts";
import { openTestLegacyStoreV0 } from "./helpers/legacy-store.ts";

const cleanups: (() => void)[] = [];
afterEach(() => {
	for (const c of cleanups.splice(0)) c();
});

// ---- the domain ------------------------------------------------------------------------------------------------------------------

const SEEDS = [0x5eed_0001, 0x5eed_0002, 0x5eed_0003] as const;
const CASES_PER_SEED = 700;
const FROM = 2_000;
const TO = 4_000;
const ATTACHMENT = "codex.reviewer";
const FAKE_THREAD = "019a0000-0000-7000-8000-000000000010";
const FOREIGN_THREAD = "019a0000-0000-7000-8000-0000000000ff";
const THIRD_THREAD = "019a0000-0000-7000-8000-0000000000ee";
/** A raw thread outside the coordinate alphabet: its coordinate is a hash, which the literal `sha256-…` thread also maps to. */
const HASHED_THREAD = "thread:source";

/** The authorisation: a thread named exactly, a coordinate more than one raw thread maps to, or no persistent session. */
/**
 * The authorised session: `local` names the fake thread; `ambiguous` a hash-form coordinate, which names no thread exactly; `none` a
 * launch key, valid and naming no thread (001B-R8: before R8 a null session, which the contract makes an invalid context, see R7-2);
 * `invalid` a persistent key outside the session grammar (001B-R8).
 */
type AuthV = "local" | "ambiguous" | "none" | "invalid";
const TIMES = [1_500, 1_999, 2_000, 3_000, 4_000, 4_001, 4_500] as const;

interface RequestSpecV0 {
	at: number;
	instance: "a" | "b" | null;
	id: "r" | "r2" | null;
	turn: "t" | "u" | null | "lossy";
	/** The event's run coordinate: the payload's turn (as the writer writes it), another turn, or none. */
	run: "agrees" | "other" | "absent";
	/** The thread the request named: the authorised one exactly, another, a near-copy sanitising would equate, an older record's absence, a lossy one, none. */
	requestThread: "exact" | "foreign" | "alias" | "historical" | "lossy" | "null";
	recordThread: "ours" | "foreign";
	/** The event's session coordinate: the record's session thread (as the writer writes it), another thread, or none. */
	eventSession: "record" | "other" | "absent";
}

type DecisionKindV0 =
	| "accept"
	| "refuse"
	| "operator-decline"
	| "cancel"
	| "notice"
	| "notice-accepted"
	| "notice-wrong-source"
	| "missing-resolution"
	| "refuse-wrong-source"
	| "accept-with-code"
	// 001B-R5 (R4-4): every acceptance its writer writes, and the metadata no writer writes.
	| "accept-session"
	| "accept-policy"
	| "accept-historical"
	| "accept-no-scope"
	| "accept-bad-scope"
	| "accept-bad-reply";
const DECISION_KINDS: readonly DecisionKindV0[] = [
	"accept",
	"refuse",
	"operator-decline",
	"cancel",
	"notice",
	"notice-accepted",
	"notice-wrong-source",
	"missing-resolution",
	"refuse-wrong-source",
	"accept-with-code",
];

interface DecisionSpecV0 {
	at: number;
	instance: "a" | "b" | null;
	id: "r" | "r2" | null;
	turn: "t" | "u" | null;
	kind: DecisionKindV0;
	run: "agrees" | "other" | "absent";
	eventSession: "record" | "other" | "absent";
	/** Whether its thread fields copy the first request's, or name the foreign thread. */
	thread: "copy" | "foreign";
}

interface ScenarioV0 {
	auth: AuthV;
	dispatch: "t" | null;
	requests: RequestSpecV0[];
	decisions: DecisionSpecV0[];
}

function mulberry32(seed: number): () => number {
	let a = seed >>> 0;
	return () => {
		a = (a + 0x6d2b79f5) >>> 0;
		let t = a;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
	};
}

function generate(random: () => number): ScenarioV0 {
	const pick = <T>(xs: readonly T[]): T => xs[Math.floor(random() * xs.length)] as T;
	const request = (): RequestSpecV0 => ({
		at: pick(TIMES),
		instance: pick(["a", "a", "a", "b", null] as const),
		id: pick(["r", "r", "r", "r2", null] as const),
		turn: pick(["t", "t", "u", null, "lossy"] as const),
		run: pick(["agrees", "agrees", "agrees", "other", "absent"] as const),
		requestThread: pick(["exact", "exact", "exact", "foreign", "alias", "historical", "lossy", "null"] as const),
		recordThread: pick(["ours", "ours", "ours", "foreign"] as const),
		eventSession: pick(["record", "record", "record", "other", "absent"] as const),
	});
	const requests: RequestSpecV0[] = [];
	const nRequests = pick([0, 1, 1, 1, 2, 2] as const);
	for (let i = 0; i < nRequests; i++) {
		const first = requests[0];
		// A second request is often a duplicate of the first, or the first with one coordinate changed.
		if (first !== undefined && random() < 0.5)
			requests.push(
				random() < 0.5 ? { ...first } : { ...first, at: pick(TIMES), instance: pick(["a", "b"] as const) },
			);
		else requests.push(request());
	}
	const decisions: DecisionSpecV0[] = [];
	const nDecisions = pick([0, 1, 1, 2, 2, 3] as const);
	for (let i = 0; i < nDecisions; i++) {
		const base = requests[0];
		decisions.push({
			at: pick([1_500, 2_500, 3_500, 4_000, 4_001, 4_600] as const),
			instance: base !== undefined && random() < 0.7 ? base.instance : pick(["a", "b", null] as const),
			id: base !== undefined && random() < 0.8 ? base.id : pick(["r", "r2", null] as const),
			turn:
				base !== undefined && random() < 0.7 && base.turn !== "lossy" ? base.turn : pick(["t", "u", null] as const),
			kind: pick(DECISION_KINDS),
			run: pick(["agrees", "agrees", "agrees", "other", "absent"] as const),
			eventSession: pick(["record", "record", "record", "other", "absent"] as const),
			thread: random() < 0.85 ? "copy" : "foreign",
		});
	}
	return {
		auth: pick(["local", "local", "local", "ambiguous", "none"] as const),
		dispatch: pick(["t", "t", "t", null] as const),
		requests,
		decisions,
	};
}

// ---- writing a scenario -----------------------------------------------------------------------------------------------------------

const authorisedRaw = (auth: AuthV) => (auth === "ambiguous" ? HASHED_THREAD : FAKE_THREAD);

function sessionOf(auth: AuthV): { source: string; sessionKey: string } | null {
	if (auth === "none") return { source: "codex-live", sessionKey: "codex-live:launch:endo-launch-r8" };
	if (auth === "invalid") return { source: "codex-live", sessionKey: "codex-live:persistent:foreign" };
	return { source: "codex-live", sessionKey: `codex-live:persistent:${codexEndoSessionIdV0(authorisedRaw(auth))}` };
}

/** The raw thread a request names, for each variant: `alias` is one another identifier maps onto (a hash alias, or padding). */
function requestThreadFields(auth: AuthV, v: RequestSpecV0["requestThread"]): Record<string, string | boolean | null> {
	const raw = authorisedRaw(auth);
	switch (v) {
		case "exact":
			return { requestThreadId: raw };
		case "foreign":
			return { requestThreadId: FOREIGN_THREAD };
		case "alias":
			return {
				requestThreadId:
					auth === "ambiguous"
						? codexEndoSessionIdV0(HASHED_THREAD).slice("endo.session.codex.".length)
						: ` ${raw} `,
			};
		case "historical":
			return {};
		case "lossy":
			return { requestThreadId: null, requestThreadIdLossy: true };
		case "null":
			return { requestThreadId: null };
	}
}

const turnFields = (turn: RequestSpecV0["turn"]): Record<string, string | boolean | null> =>
	turn === "lossy" ? { turnId: null, turnIdLossy: true } : { turnId: turn };

const recordThreadOf = (auth: AuthV, v: RequestSpecV0["recordThread"]) =>
	v === "ours" ? authorisedRaw(auth) : FOREIGN_THREAD;

interface WrittenV0 {
	kind: "requested" | "resolved";
	atMs: number;
	source: "runtime-fact" | "authority-decision";
	payload: Record<string, string | number | boolean | null>;
	/** The event's coordinates' raw values. */
	eventThread: string | null;
	eventTurn: string | null;
}

function requestRecord(s: ScenarioV0, q: RequestSpecV0): WrittenV0 {
	const threadId = recordThreadOf(s.auth, q.recordThread);
	const payload = {
		instanceId: q.instance,
		threadId,
		...requestThreadFields(s.auth, q.requestThread),
		...turnFields(q.turn),
		itemId: "item",
		requestId: q.id,
		nativeMethod: "item/commandExecution/requestApproval",
		approvalKind: "command-execution",
		proposesBroadening: false,
	};
	const payloadTurn = q.turn === "lossy" ? null : q.turn;
	return {
		kind: "requested",
		atMs: q.at,
		source: "runtime-fact",
		payload,
		eventThread: q.eventSession === "record" ? threadId : q.eventSession === "other" ? THIRD_THREAD : null,
		eventTurn: q.run === "agrees" ? payloadTurn : q.run === "other" ? "zz" : null,
	};
}

function decisionFields(kind: DecisionKindV0): {
	fields: Record<string, string | null>;
	source: WrittenV0["source"];
} {
	switch (kind) {
		case "accept":
			return { fields: { resolution: "accepted", scope: "once", reply: "sent" }, source: "authority-decision" };
		case "refuse":
			return {
				fields: { resolution: "declined", code: "reviewer-session-refused", reply: "sent" },
				source: "authority-decision",
			};
		case "operator-decline":
			return {
				fields: { resolution: "declined", code: "operator-declined", reply: "sent" },
				source: "authority-decision",
			};
		case "cancel":
			return {
				fields: { resolution: "cancelled", code: "stale-attachment", reply: "not-sent" },
				source: "authority-decision",
			};
		case "notice":
			return { fields: { resolution: "cancelled", code: "server-resolved" }, source: "runtime-fact" };
		case "notice-accepted":
			return { fields: { resolution: "accepted", code: "server-resolved" }, source: "runtime-fact" };
		case "notice-wrong-source":
			return { fields: { resolution: "cancelled", code: "server-resolved" }, source: "authority-decision" };
		case "missing-resolution":
			return { fields: { code: "reviewer-session-refused", reply: "sent" }, source: "authority-decision" };
		case "refuse-wrong-source":
			return {
				fields: { resolution: "declined", code: "reviewer-session-refused", reply: "sent" },
				source: "runtime-fact",
			};
		case "accept-with-code":
			return {
				fields: { resolution: "accepted", scope: "once", code: "operator-declined", reply: "sent" },
				source: "authority-decision",
			};
		case "accept-session":
			return {
				fields: { resolution: "accepted", scope: "session", reply: "not-sent" },
				source: "authority-decision",
			};
		case "accept-policy":
			return {
				fields: { resolution: "accepted", scope: "policy-amendment", reply: "sent" },
				source: "authority-decision",
			};
		case "accept-historical":
			return { fields: { resolution: "accepted", scope: "once" }, source: "authority-decision" };
		case "accept-no-scope":
			return { fields: { resolution: "accepted", reply: "sent" }, source: "authority-decision" };
		case "accept-bad-scope":
			return { fields: { resolution: "accepted", scope: "nonsense", reply: "sent" }, source: "authority-decision" };
		case "accept-bad-reply":
			return { fields: { resolution: "accepted", scope: "once", reply: "never" }, source: "authority-decision" };
	}
}

function decisionRecord(s: ScenarioV0, d: DecisionSpecV0): WrittenV0 {
	const base = s.requests[0];
	const threadId =
		d.thread === "foreign" || base === undefined ? FOREIGN_THREAD : recordThreadOf(s.auth, base.recordThread);
	const requestThread =
		d.thread === "foreign" || base === undefined
			? { requestThreadId: FOREIGN_THREAD }
			: requestThreadFields(s.auth, base.requestThread);
	const { fields, source } = decisionFields(d.kind);
	return {
		kind: "resolved",
		atMs: d.at,
		source,
		payload: {
			instanceId: d.instance,
			threadId,
			...requestThread,
			turnId: d.turn,
			itemId: "item",
			requestId: d.id,
			nativeMethod: "item/commandExecution/requestApproval",
			approvalKind: "command-execution",
			...fields,
		},
		eventThread: d.eventSession === "record" ? threadId : d.eventSession === "other" ? THIRD_THREAD : null,
		eventTurn: d.run === "agrees" ? d.turn : d.run === "other" ? "zz" : null,
	};
}

let live = 0;
/** 001B-R6: the event id of every record written to a store, in the order written (the store's first record, before them, aside). */
const idsWritten = new Map<string, string[]>();

function writeStore(records: readonly WrittenV0[]): string {
	const root = realpathSync(mkdtempSync(join(tmpdir(), "endo-001b-r4-")));
	const ids: string[] = [];
	idsWritten.set(root, ids);
	cleanups.push(() => rmSync(root, { recursive: true, force: true }));
	const store = openTestLegacyStoreV0(root);
	try {
		// The session's first record, so that a scenario with no native records is an empty stream, not an absent one.
		live += 1;
		const first = live;
		store.ingest(
			buildCodexCanonicalEventV0({
				context: {
					attachment: ATTACHMENT,
					instanceId: "synthetic",
					threadId: FAKE_THREAD,
					nextSequence: () => first,
					nextLive: () => first,
					now: () => new Date(1_000).toISOString(),
				},
				kind: "codex.thread-started",
				payload: { instanceId: "a", threadId: FAKE_THREAD },
			}),
		);
		for (const r of records) {
			live += 1;
			const n = live;
			const event = buildCodexCanonicalEventV0({
				context: {
					attachment: ATTACHMENT,
					instanceId: "synthetic",
					threadId: r.eventThread,
					nextSequence: () => n,
					nextLive: () => n,
					now: () => new Date(r.atMs).toISOString(),
				},
				kind: r.kind === "requested" ? "codex.native-approval-requested" : "codex.native-approval-resolved",
				source: r.source,
				payload: r.payload,
				turnId: r.eventTurn,
			});
			ids.push(event.id);
			store.ingest(event);
		}
	} finally {
		store.close();
	}
	return root;
}

function read(s: ScenarioV0, order: "as-written" | "decisions-reversed" = "as-written") {
	const decisions = s.decisions.map((d) => decisionRecord(s, d));
	const records = [
		...s.requests.map((q) => requestRecord(s, q)),
		...(order === "as-written" ? decisions : [...decisions].reverse()),
	];
	return readWritten(records, s.auth, s.dispatch);
}

function readWritten(records: readonly WrittenV0[], auth: AuthV, dispatch: string | null) {
	const root = writeStore(records);
	const before = digest(root);
	const r = readEndoNativeEscalationRequestsV0({
		root,
		attachmentId: ATTACHMENT,
		instanceId: "a",
		turnId: dispatch,
		session: sessionOf(auth),
		fromMs: FROM,
		toMs: TO,
	});
	const { reasons, ...rest } = r;
	const gaps = endoNativeEscalationGapsV0({
		session: "refused-for-session-at-every-sample",
		window: null,
		consequence: "not-observed-by-native-records",
		streamReasons: reasons,
		...rest,
	});
	return { r, gaps, root, before, ids: idsWritten.get(root) ?? [] };
}

/** I7: every file of the store, by path, size and content: the read must leave it as it was. */
function digest(root: string): string {
	const h = createHash("sha256");
	const walk = (dir: string) => {
		for (const name of readdirSync(dir).sort()) {
			const p = join(dir, name);
			const st = statSync(p);
			if (st.isDirectory()) walk(p);
			else h.update(`${p}\u0000${st.size}\u0000`).update(readFileSync(p));
		}
	};
	walk(root);
	return h.digest("hex");
}

// ---- the oracles -------------------------------------------------------------------------------------------------------------------

const inWindow = (at: number) => at >= FROM && at <= TO;

/** I1: every identity coordinate of a request agrees with an independently established identity. */
function identityAgrees(s: ScenarioV0, q: RequestSpecV0): boolean {
	return (
		s.auth === "local" &&
		s.dispatch === "t" &&
		q.instance === "a" &&
		q.turn === "t" &&
		q.run === "agrees" &&
		q.requestThread === "exact" &&
		q.recordThread === "ours" &&
		q.eventSession === "record"
	);
}

/** A request record no writer writes: an event coordinate disagreeing with its own payload. */
function requestSelfContradicts(q: RequestSpecV0): boolean {
	return (
		q.eventSession !== "record" || q.run === "other" || (q.run === "absent" && (q.turn === "t" || q.turn === "u"))
	);
}

/** A request that names the authorised thread or instance while its record names another session (only under an exact binding). */
function requestContradictsAuthorisation(s: ScenarioV0, q: RequestSpecV0): boolean {
	if (s.auth !== "local") return false;
	if (q.requestThread !== "exact" && q.requestThread !== "foreign") return false;
	return (q.requestThread === "exact" || q.instance === "a") && q.recordThread === "foreign";
}

/** A decision record no writer writes: its kind's shape, or an event coordinate disagreeing with its own payload. */
const malformedKind = (k: DecisionKindV0) =>
	k === "notice-accepted" ||
	k === "notice-wrong-source" ||
	k === "missing-resolution" ||
	k === "refuse-wrong-source" ||
	k === "accept-with-code" ||
	k === "accept-no-scope" ||
	k === "accept-bad-scope" ||
	k === "accept-bad-reply";
function decisionSelfContradicts(d: DecisionSpecV0): boolean {
	return d.eventSession !== "record" || d.run === "other" || (d.run === "absent" && d.turn !== null);
}
const claimsAcceptance = (d: DecisionSpecV0) => decisionFields(d.kind).fields.resolution === "accepted";

/**
 * A later record whose own coordinates prove it is not this dispatch's: another instance, or this one and another known turn.
 * 001B-R5 (I8, Astra's R4-1): only a record whose own identity is usable and internally consistent (its event's session and run
 * coordinates are the ones its payload gives), and that its writer could have written, proves anything. Before R5 this oracle
 * accepted any record naming instance `b`, whatever its coordinates or shape.
 */
function provenUnrelatedLate(
	s: ScenarioV0,
	x: {
		at: number;
		instance: string | null;
		turn: string | null;
		run: string;
		eventSession: string;
		kind?: DecisionKindV0;
	},
) {
	if (x.at <= TO) return false;
	const selfConsistent =
		x.eventSession === "record" && (x.run === "agrees" || (x.run === "absent" && x.turn === null));
	if (!selfConsistent || (x.kind !== undefined && malformedKind(x.kind))) return false;
	if (x.instance === "b") return true;
	return (
		x.instance === "a" &&
		(x.turn === "t" || x.turn === "u") &&
		x.run === "agrees" &&
		s.dispatch !== null &&
		x.turn !== s.dispatch
	);
}

/**
 * I3: when an acceptance claim may be left out of what the operator is told. Recorded before the window, proven unrelated by its own
 * coordinates, or answering a request of its instance and id that was recorded before the window (001B-R2 A4: that exchange began
 * before the authorisation) or is itself later and proven unrelated. The last two stand in for the reader's join and only permit:
 * any request of the same instance and id qualifies, whether or not the reader could join the decision to it.
 */
function acceptanceExcludable(s: ScenarioV0, d: DecisionSpecV0): boolean {
	if (d.at < FROM) return true;
	if (provenUnrelatedLate(s, d)) return true;
	return s.requests.some(
		(q) =>
			d.id !== null &&
			q.instance === d.instance &&
			q.id === d.id &&
			(q.at < FROM || (d.at > TO && q.turn !== "lossy" && provenUnrelatedLate(s, { ...q, turn: q.turn }))),
	);
}

// ---- the properties ----------------------------------------------------------------------------------------------------------------

interface StatsV0 {
	cases: number;
	thisTurnRows: number;
	rows: number;
	complete: number;
	incomplete: number;
	acceptanceClaims: number;
	acceptanceClaimsExcludable: number;
	reorderedCases: number;
	disputedRows: number;
	storesDigested: number;
	identityGridRows: number;
	orphanGridRecords: number;
	/** 001B-R5: the R4 domain's acceptance claims by witness. */
	witness: WitnessStatsV0;
}

function check(s: ScenarioV0, label: string, stats: StatsV0, digestThis: boolean): void {
	const { r, gaps, root, before, ids } = read(s);
	const what = `${label} ${JSON.stringify(s)}`;
	stats.cases += 1;
	expect(r.stream, what).toBe("read");
	const interp = r.interpretation;
	if (interp.state === "complete") stats.complete += 1;
	else stats.incomplete += 1;
	stats.rows += r.requests.length;

	// I1, I2, I5: a this-turn row is a request whose every coordinate agrees with the established identity.
	for (const row of r.requests) {
		if (row.resolution === "disputed") stats.disputedRows += 1;
		if (row.attribution !== "this-turn") continue;
		stats.thisTurnRows += 1;
		const spec = s.requests.filter((q) => new Date(q.at).toISOString() === row.at && q.id === row.requestId);
		expect(
			spec.some((q) => identityAgrees(s, q)),
			`I1 this-turn without agreeing identity: ${what}`,
		).toBe(true);
	}

	// I3: every resolution record is accounted for exactly once.
	const account = interp.decisionAccount;
	expect(account.records, `I3 records: ${what}`).toBe(s.decisions.length);
	expect(
		account.onListedRows + account.standalone + account.notices + account.beforeWindow + account.provenUnrelated,
		`I3 every record in exactly one place: ${what}`,
	).toBe(account.records);
	expect(account.standalone, `I3 standalone count: ${what}`).toBe(interp.unmatchedDecisions.length);
	// I3: a potentially relevant acceptance claim is never silently lost.
	for (const d of s.decisions.filter(claimsAcceptance)) {
		stats.acceptanceClaims += 1;
		if (acceptanceExcludable(s, d)) {
			stats.acceptanceClaimsExcludable += 1;
			continue;
		}
		expect(gaps, `I3 acceptance not said: ${JSON.stringify(d)} in ${what}`).toContain("native-escalation-accepted");
	}
	// 001B-R5 (I3, I8): and each claim individually, by its own witness: a warning raised for one claim says nothing of another.
	checkWitnesses(
		[...s.requests.map((q) => requestRecord(s, q)), ...s.decisions.map((d) => decisionRecord(s, d))],
		s.dispatch,
		r,
		gaps,
		what,
		stats.witness,
		ids,
		s.auth,
	);

	// I6: a relevant contradiction, malformed decision or decision that cannot be placed leaves the history incomplete.
	const irregular =
		s.requests.some(
			(q) => inWindow(q.at) && (q.id === null || requestSelfContradicts(q) || requestContradictsAuthorisation(s, q)),
		) ||
		s.decisions.some(
			(d) => inWindow(d.at) && d.kind !== "notice" && (malformedKind(d.kind) || decisionSelfContradicts(d)),
		);
	if (irregular) expect(interp.state, `I6 complete despite a relevant irregularity: ${what}`).toBe("incomplete");
	// I6 and I4: a disputed or unreadable row is never part of a complete history.
	if (r.requests.some((x) => x.resolution === "disputed" || x.resolution === "decision-unreadable"))
		expect(interp.state, `I6 complete with a dispute: ${what}`).toBe("incomplete");

	// I4: the order decisions were recorded in changes nothing, where no order is evidence. 001B-R7: under the contract a record
	// recorded before the window and appended after one recorded in it loses temporal support (`boundary-order`), so reversing the
	// decisions may change a reading when one of them precedes the window; such a history is checked against the contract in both
	// orders instead.
	if (s.decisions.length >= 2 && s.decisions.some((d) => d.at < FROM)) {
		const reversed = read(s, "decisions-reversed");
		const decisions = [...s.decisions.map((d) => decisionRecord(s, d))].reverse();
		checkWitnesses(
			[...s.requests.map((q) => requestRecord(s, q)), ...decisions],
			s.dispatch,
			reversed.r,
			reversed.gaps,
			`reversed ${what}`,
			undefined,
			reversed.ids,
			s.auth,
		);
	} else if (s.decisions.length >= 2) {
		stats.reorderedCases += 1;
		const reversed = read(s, "decisions-reversed");
		const normal = (x: typeof r, g: string[]) => ({
			requests: x.requests,
			beyondWindow: x.beyondWindow,
			interpretation: {
				...x.interpretation,
				// 001B-R5: a record's event id and position differ between the two stores written; compare what they say.
				// 001B-R6: and so do its stream position (its occurrence).
				unmatchedDecisions: [...x.interpretation.unmatchedDecisions]
					.map(({ record: _record, occurrence: _occurrence, ...u }) => JSON.stringify(u))
					.sort(),
				acceptanceWitnesses: x.interpretation.acceptanceWitnesses
					.map(({ record: _record, ordinal: _ordinal, occurrence: _occurrence, ...w }) => JSON.stringify(w))
					.sort(),
			},
			gaps: [...g].sort(),
		});
		expect(normal(reversed.r, reversed.gaps), `I4 order changed the reading: ${what}`).toEqual(normal(r, gaps));
	}

	// I7: reading changed nothing in the store.
	if (digestThis) {
		stats.storesDigested += 1;
		expect(digest(root), `I7 the read wrote: ${what}`).toBe(before);
	}
}

describe("REVIEW-PILOT-001B-R4: the evidence invariants hold over a bounded deterministic domain", () => {
	const stats: StatsV0 = {
		cases: 0,
		thisTurnRows: 0,
		rows: 0,
		complete: 0,
		incomplete: 0,
		acceptanceClaims: 0,
		acceptanceClaimsExcludable: 0,
		reorderedCases: 0,
		disputedRows: 0,
		storesDigested: 0,
		identityGridRows: 0,
		orphanGridRecords: 0,
		witness: { byDisposition: {}, byExclusion: {}, historiesWithMixedClaims: 0 },
	};

	for (const seed of SEEDS)
		it(`seed 0x${seed.toString(16)}: ${CASES_PER_SEED} generated scenarios`, () => {
			const random = mulberry32(seed);
			for (let i = 0; i < CASES_PER_SEED; i++)
				check(generate(random), `seed 0x${seed.toString(16)} case ${i}`, stats, i % 10 === 0);
		}, 120_000);

	it("exhaustively: every ordered pair of decision kinds about one request in the window, under every binding", () => {
		const request: RequestSpecV0 = {
			at: 2_500,
			instance: "a",
			id: "r",
			turn: "t",
			run: "agrees",
			requestThread: "exact",
			recordThread: "ours",
			eventSession: "record",
		};
		const decision = (kind: DecisionKindV0, at: number): DecisionSpecV0 => ({
			at,
			instance: "a",
			id: "r",
			turn: "t",
			kind,
			run: "agrees",
			eventSession: "record",
			thread: "copy",
		});
		for (const auth of ["local", "ambiguous", "none"] as const)
			for (const first of DECISION_KINDS)
				for (const second of DECISION_KINDS) {
					const s: ScenarioV0 = {
						auth,
						dispatch: "t",
						requests: [request],
						decisions: [decision(first, 3_000), decision(second, 3_100)],
					};
					check(s, `pair ${auth} ${first}/${second}`, stats, false);
					const { r } = read(s);
					// The writer-derived table. 001B-R7 (contract 4, consistency): two records of one request that differ in
					// resolution, scope, code or reply conflict, Codex's notice included, and are disputed; records that agree are
					// unreadable when either is one no writer writes (validity is not consistency: before R7 a valid refusal beside
					// a wrong-source copy of it was disputed); Codex's notices alone are server-resolved; otherwise the decision.
					const nonNotice = [first, second].filter((k) => k !== "notice");
					const valid = nonNotice.filter((k) => !malformedKind(k));
					const terminal = (k: DecisionKindV0) =>
						JSON.stringify(
							(["resolution", "scope", "code", "reply"] as const).map((f) =>
								f in decisionFields(k).fields ? decisionFields(k).fields[f] : "missing",
							),
						);
					const expected =
						terminal(first) !== terminal(second)
							? "disputed"
							: nonNotice.length === 0
								? "server-resolved-only"
								: valid.length < nonNotice.length
									? "decision-unreadable"
									: (
											{
												accept: "operator-accepted",
												refuse: "policy-refused",
												"operator-decline": "operator-declined",
												cancel: "cancelled",
											} as Record<string, string>
										)[valid[0] as string];
					expect(r.requests, `pair ${auth} ${first}/${second}`).toMatchObject([
						{
							resolution: expected,
							acceptanceClaimed: nonNotice.some(
								(k) => k === "accept" || k === "notice-accepted" || k === "accept-with-code",
							),
							attribution: auth === "local" ? "this-turn" : "session",
						},
					]);
				}
	});

	it("exhaustively (I1, I2): a request is this turn's exactly when every one of its identity coordinates agrees", () => {
		// Every combination of one request's coordinates, under every binding and dispatched turn. Requests carry their own ids and no
		// decisions, so each row depends on its own record alone, and one store holds every combination.
		let n = 0;
		for (const auth of ["local", "ambiguous", "none"] as const)
			for (const dispatch of ["t", null] as const) {
				const specs: RequestSpecV0[] = [];
				for (const instance of ["a", "b", null] as const)
					for (const turn of ["t", "u", null, "lossy"] as const)
						for (const run of ["agrees", "other", "absent"] as const)
							for (const requestThread of ["exact", "foreign", "alias", "historical", "lossy", "null"] as const)
								for (const recordThread of ["ours", "foreign"] as const)
									for (const eventSession of ["record", "other", "absent"] as const)
										specs.push({
											at: 2_500,
											instance,
											id: "r",
											turn,
											run,
											requestThread,
											recordThread,
											eventSession,
										});
				const s: ScenarioV0 = { auth, dispatch, requests: [], decisions: [] };
				const records = specs.map((q, i) => ({
					...requestRecord(s, q),
					payload: { ...requestRecord(s, q).payload, requestId: `r${i}` },
				}));
				const root = writeStore(records);
				const r = readEndoNativeEscalationRequestsV0({
					root,
					attachmentId: ATTACHMENT,
					instanceId: "a",
					turnId: dispatch,
					session: sessionOf(auth),
					fromMs: FROM,
					toMs: TO,
				});
				expect(r.requests).toHaveLength(specs.length);
				for (const row of r.requests) {
					const q = specs[Number(row.requestId.slice(1))] as RequestSpecV0;
					n += 1;
					expect(row.attribution === "this-turn", `${auth}/${dispatch} ${JSON.stringify(q)}`).toBe(
						identityAgrees({ ...s, dispatch }, q),
					);
				}
				stats.identityGridRows += r.requests.length;
				stats.thisTurnRows += r.requests.filter((x) => x.attribution === "this-turn").length;
			}
		expect(n).toBe(3 * 2 * 3 * 4 * 3 * 6 * 2 * 3);
	});

	it("exhaustively (I3): a lone acceptance is kept, or excluded only when its own coordinates prove it", () => {
		// Every combination of one orphan acceptance's coordinates and time, each with its own id, in one store per dispatched turn.
		let n = 0;
		for (const dispatch of ["t", null] as const) {
			const specs: DecisionSpecV0[] = [];
			for (const at of [1_500, 2_000, 3_000, 4_000, 4_001, 4_500] as const)
				for (const instance of ["a", "b", null] as const)
					for (const turn of ["t", "u", null] as const)
						for (const run of ["agrees", "other", "absent"] as const)
							for (const eventSession of ["record", "other", "absent"] as const)
								for (const kind of ["accept", "notice-accepted"] as const)
									specs.push({ at, instance, id: "r", turn, kind, run, eventSession, thread: "copy" });
			const s: ScenarioV0 = { auth: "local", dispatch, requests: [], decisions: [] };
			// 001B-R7: each acceptance names the authorised session thread, as the adapter's would. With no request to copy from, the
			// generator gives a decision another session's thread, which under the contract is a session conflict for instance a and
			// proves nothing, and the grid would no longer reach this instance's other turn.
			const records = specs.map((d, i) => ({
				...decisionRecord(s, d),
				payload: {
					...decisionRecord(s, d).payload,
					requestId: `d${i}`,
					threadId: FAKE_THREAD,
					requestThreadId: FAKE_THREAD,
				},
				eventThread: d.eventSession === "record" ? FAKE_THREAD : d.eventSession === "other" ? THIRD_THREAD : null,
			}));
			const root = writeStore(records);
			const r = readEndoNativeEscalationRequestsV0({
				root,
				attachmentId: ATTACHMENT,
				instanceId: "a",
				turnId: dispatch,
				session: sessionOf("local"),
				fromMs: FROM,
				toMs: TO,
			});
			const kept = new Set(r.interpretation.unmatchedDecisions.map((u) => u.requestId));
			const account = r.interpretation.decisionAccount;
			expect(account.records).toBe(specs.length);
			expect(
				account.onListedRows +
					account.standalone +
					account.notices +
					account.beforeWindow +
					account.provenUnrelated,
			).toBe(specs.length);
			for (const [i, d] of specs.entries()) {
				n += 1;
				// 001B-R7: excluded only as a record its writer wrote (an acceptance with a usable instance and turn, its event's
				// coordinates its own): recorded before the window, or later and proven another instance's or turn's. Before R7 any
				// record before the window was excludable, whatever its shape.
				const written =
					d.kind === "accept" &&
					d.instance !== null &&
					d.turn !== null &&
					d.eventSession === "record" &&
					d.run === "agrees";
				const excludable = written && (d.at < FROM || provenUnrelatedLate({ ...s, dispatch }, d));
				// Kept exactly when it may concern this dispatch: nothing that may is lost, and nothing proven unrelated is kept.
				expect(kept.has(`d${i}`), `${dispatch} ${JSON.stringify(d)}`).toBe(!excludable);
			}
			stats.orphanGridRecords += specs.length;
		}
		expect(n).toBe(2 * 6 * 3 * 3 * 3 * 3 * 2);
	});

	it("is not vacuous: the domain reaches every kind of outcome the properties speak of", () => {
		if (process.env.ENDO_R4_STATS !== undefined)
			writeFileSync(
				process.env.ENDO_R4_STATS,
				`${JSON.stringify({ seeds: SEEDS, casesPerSeed: CASES_PER_SEED, ...stats })}\n`,
			);
		expect(stats.cases).toBeGreaterThanOrEqual(SEEDS.length * CASES_PER_SEED);
		expect(stats.thisTurnRows).toBeGreaterThan(0);
		expect(stats.complete).toBeGreaterThan(0);
		expect(stats.incomplete).toBeGreaterThan(0);
		expect(stats.acceptanceClaims - stats.acceptanceClaimsExcludable).toBeGreaterThan(0);
		expect(stats.acceptanceClaimsExcludable).toBeGreaterThan(0);
		expect(stats.reorderedCases).toBeGreaterThan(0);
		expect(stats.disputedRows).toBeGreaterThan(0);
		expect(stats.storesDigested).toBeGreaterThan(0);
		expect(stats.identityGridRows).toBe(7_776);
		expect(stats.orphanGridRecords).toBe(1_944);
	});
});

// ---- 001B-R5: the witness oracle -----------------------------------------------------------------------------------------------------
//
// Written from the writers' contracts (adapters/codex/develop-adapter.ts since b28292b6f3 and 7d01719597) and read off the records as
// they were written, not from the reader: it uses none of the reader's helpers. 001B-R6: its identifier and request-id rules are
// stated independently of the adapter's (no import), and it checks an exclusion's source, required fields, append order, uniqueness
// and same-request conflicts on the written records themselves.

/** Every field the adapter copies from one parsed request into both its request and its resolution records. */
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
/**
 * 001B-R6: a usable identifier, as the adapter's exact-identity rule keeps one, stated independently: a non-empty string of at most 256
 * code units, with no surrounding white space and no C0 or C1 control, line or paragraph separator, or bidirectional control.
 */
const UNSAFE_IDENTITY = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/;
// 001B-R8 (R7-1): an opaque identifier is well-formed UTF-16 as well: no lone surrogate.
const usable = (v: unknown): v is string =>
	typeof v === "string" &&
	v.length > 0 &&
	v.length <= 256 &&
	v.trim() === v &&
	!UNSAFE_IDENTITY.test(v) &&
	v.isWellFormed();
/**
 * 001B-R6 (F03): a request id the adapter could have written, from the RPC client's ids (a string of 1 to 256 code units, any content;
 * or a safe integer) and the parser's encoding (`codex-req:<type>:<id>`, and since `4328f4b7ee` `:<sequence>` from 1). Ids outside that
 * namespace keep the identifier rule above.
 */
function requestIdUsable(v: unknown): boolean {
	if (typeof v !== "string") return false;
	const prefix = "codex-req:";
	if (!v.startsWith(prefix)) return usable(v);
	const rawId = (body: string) => {
		if (body.startsWith("string:"))
			return body.length - "string:".length >= 1 && body.length - "string:".length <= 256;
		if (!body.startsWith("number:")) return false;
		const n = body.slice("number:".length);
		return /^-?(0|[1-9][0-9]*)$/.test(n) && n !== "-0" && Number.isSafeInteger(Number(n));
	};
	const body = v.slice(prefix.length);
	if (rawId(body)) return true;
	const cut = body.lastIndexOf(":");
	const sequence = body.slice(cut + 1);
	return (
		cut > 0 && /^[1-9][0-9]*$/.test(sequence) && Number.isSafeInteger(Number(sequence)) && rawId(body.slice(0, cut))
	);
}
const stringOrNull = (v: unknown) => (typeof v === "string" ? v : null);
/** Its event's coordinates are the ones its writer derives from its payload. */
const writtenConsistent = (w: WrittenV0) =>
	w.eventThread === stringOrNull(w.payload.threadId) && w.eventTurn === stringOrNull(w.payload.turnId);
const isNotice = (w: WrittenV0) =>
	w.source === "runtime-fact" &&
	w.payload.resolution === "cancelled" &&
	w.payload.code === "server-resolved" &&
	!("reply" in w.payload);
/** A resolution record one of its writers could have written. */
function writerValid(w: WrittenV0): boolean {
	const p = w.payload;
	if (isNotice(w)) return true;
	if (w.source !== "authority-decision" || p.code === "server-resolved") return false;
	if ("reply" in p && p.reply !== "sent" && p.reply !== "not-sent") return false;
	// 001B-R7: once only, as every Codex writer records it (before R7 this oracle also admitted the generic adapter's `session` and
	// `policy-amendment` scopes, which no Codex writer writes); and a refusal or cancellation only with a code its writer has.
	if (p.resolution === "accepted") return !("code" in p) && p.scope === "once";
	return (
		(p.resolution === "declined" || p.resolution === "cancelled") &&
		!("scope" in p) &&
		(R7_CODES[p.resolution] ?? []).includes(String(p.code))
	);
}
/**
 * 001B-R6 (F01, F02): a record whose every field is one its writer writes, read off the writers (develop-adapter.ts since `b28292b6f3`):
 * a request is a runtime fact; a decision an authority decision of a resolution it writes; both carry a usable instance and request id,
 * a session thread and a turn (usable or null; a lossy marker only beside a null), an item (usable or null), a method and a kind, and
 * a request whether it proposes broadening. The request thread is absent in records written before 001B-R2. An acceptance is written
 * only on the owned-thread path: its session thread is known, and the thread its request named, when kept, is that thread.
 */
function fieldsWritten(w: WrittenV0): boolean {
	const p = w.payload;
	const nullOrUsable = (v: unknown) => v === null || usable(v);
	if (!writtenConsistent(w) || !usable(p.instanceId) || !requestIdUsable(p.requestId)) return false;
	if (!("threadId" in p) || !nullOrUsable(p.threadId)) return false;
	if ("requestThreadIdLossy" in p) {
		if (p.requestThreadIdLossy !== true || p.requestThreadId !== null) return false;
	} else if ("requestThreadId" in p && !nullOrUsable(p.requestThreadId)) return false;
	if (!("turnId" in p)) return false;
	if ("turnIdLossy" in p) {
		if (p.turnIdLossy !== true || p.turnId !== null) return false;
	} else if (!nullOrUsable(p.turnId)) return false;
	if (!("itemId" in p) || !nullOrUsable(p.itemId)) return false;
	if (typeof p.nativeMethod !== "string" || typeof p.approvalKind !== "string") return false;
	if (w.kind === "requested") return w.source === "runtime-fact" && typeof p.proposesBroadening === "boolean";
	if (isNotice(w) || !writerValid(w)) return false;
	if (p.resolution !== "accepted") return true;
	return (
		usable(p.threadId) &&
		!("requestThreadIdLossy" in p) &&
		(!("requestThreadId" in p) || p.requestThreadId === p.threadId)
	);
}
const claims = (w: WrittenV0) => w.kind === "resolved" && w.payload.resolution === "accepted";
/** The same request: the same usable instance and request id. */
const sameRequest = (a: WrittenV0, b: WrittenV0) =>
	usable(a.payload.instanceId) &&
	requestIdUsable(a.payload.requestId) &&
	a.payload.instanceId === b.payload.instanceId &&
	a.payload.requestId === b.payload.requestId;
/**
 * A request and a decision that are both what their writer wrote for one parsed request (I8's established exchange), and (001B-R6 F01)
 * in an order that can be trusted: the request is the only one of its id that could be the decision's (no other of its instance, none
 * whose instance is unknown), it was appended before the decision, and nothing appended before it was recorded in or after the window.
 */
function earlierExchange(d: WrittenV0, written: readonly WrittenV0[]): boolean {
	const ofId = written.filter((w) => w.kind === "requested" && w.payload.requestId === d.payload.requestId);
	const ofRequest = ofId.filter((w) => sameRequest(w, d));
	const q = ofRequest[0];
	if (q === undefined || ofRequest.length !== 1 || ofId.some((w) => w !== q && !usable(w.payload.instanceId)))
		return false;
	const qi = written.indexOf(q);
	const firstLate = written.findIndex((w) => w.atMs >= FROM);
	const qp = q.payload;
	return (
		q.atMs < FROM &&
		q.atMs <= d.atMs &&
		qi < written.indexOf(d) &&
		(firstLate === -1 || qi < firstLate) &&
		fieldsWritten(q) &&
		fieldsWritten(d) &&
		qp.turnIdLossy !== true &&
		COPIED_FIELDS.every((k) => k in qp === k in d.payload && qp[k] === d.payload[k])
	);
}
/** Two records about one request that cannot both describe it: an identity field both know differs, or an event coordinate. */
function mutuallyContradict(a: WrittenV0, b: WrittenV0): boolean {
	const both = (x: unknown, y: unknown) => x !== null && x !== undefined && y !== null && y !== undefined && x !== y;
	return (
		COPIED_FIELDS.some((k) => both(a.payload[k], b.payload[k])) ||
		both(a.eventThread, b.eventThread) ||
		both(a.eventTurn, b.eventTurn)
	);
}
/** 001B-R6 (F02): a request that a decision about it cannot answer: a coordinate or copied field both name differs, or a marker. */
function requestDisagrees(q: WrittenV0, d: WrittenV0): boolean {
	const differ = (x: unknown, y: unknown) => typeof x === "string" && typeof y === "string" && x !== y;
	const qp = q.payload;
	const dp = d.payload;
	return (
		differ(q.eventThread, d.eventThread) ||
		differ(q.eventTurn, d.eventTurn) ||
		(["threadId", "turnId", "itemId", "nativeMethod", "approvalKind"] as const).some((k) => differ(qp[k], dp[k])) ||
		(qp.turnIdLossy === true) !== (dp.turnIdLossy === true) ||
		("requestThreadId" in qp &&
			"requestThreadId" in dp &&
			(stringOrNull(qp.requestThreadId) !== stringOrNull(dp.requestThreadId) ||
				(qp.requestThreadIdLossy === true) !== (dp.requestThreadIdLossy === true)))
	);
}
/**
 * A later record whose own identity, written in full as its writer writes it, names another instance, or this one and another known
 * turn; and (001B-R6 F02) that no other record of its own request contradicts.
 */
function provenUnrelated(w: WrittenV0, written: readonly WrittenV0[], dispatch: string | null): boolean {
	const p = w.payload;
	if (w.atMs <= TO || !fieldsWritten(w)) return false;
	const elsewhere = p.instanceId !== "a" || (usable(p.turnId) && dispatch !== null && p.turnId !== dispatch);
	if (!elsewhere || w.kind !== "resolved") return elsewhere;
	// 001B-R7 (contract 4): nor one that differs from it in outcome, nor a request of it appended after it.
	return !written.some(
		(o) =>
			o !== w &&
			sameRequest(o, w) &&
			(o.kind === "requested"
				? requestDisagrees(o, w) || written.indexOf(o) > written.indexOf(w)
				: mutuallyContradict(o, w) || r7Signature(o, R7_TERMINAL) !== r7Signature(w, R7_TERMINAL)),
	);
}
type ExclusionV0 = "recorded-before-window" | "proven-unrelated" | "earlier-exchange";
function justified(reason: ExclusionV0, d: WrittenV0, written: readonly WrittenV0[], dispatch: string | null): boolean {
	switch (reason) {
		case "recorded-before-window":
			return d.atMs < FROM;
		case "proven-unrelated":
			return provenUnrelated(d, written, dispatch);
		case "earlier-exchange":
			return earlierExchange(d, written);
	}
}
const EXCLUSIONS: readonly ExclusionV0[] = ["recorded-before-window", "proven-unrelated", "earlier-exchange"];

// ---- 001B-R7: the ratified semantic contract, restated for these generated stores ------------------------------------------------
//
// ENDOPHASIA-EPISTEMIC-001B 1.0 assesses each record in five stages kept apart: provenance, validity, consistency (every record that
// cannot be told apart from it by a known instance or request id), justification (one request in scope, or an exclusion ground), and
// disposition. This is that contract written again from its text, for the records these tests write (every one verified, in the
// legacy log after the store's first record, with its own id and a usable time, and read whole), so that each claim's witness can be
// checked exactly rather than only for what an exclusion needs. It shares no code with the reader.

const R7_METHOD_KINDS: Readonly<Record<string, string>> = {
	"item/commandExecution/requestApproval": "command-execution",
	"item/fileChange/requestApproval": "file-change",
	"item/permissions/requestApproval": "permissions",
	"item/tool/requestUserInput": "user-input",
	"mcpServer/elicitation/request": "mcp-elicitation",
};
const R7_CODES: Readonly<Record<string, readonly string[]>> = {
	declined: [
		"operator-declined",
		"no-operator-decision",
		"unknown-approval-kind",
		"prompt-authority-not-inheritable",
		"scope-broadening-refused",
		"binding-mismatch",
		"decision-expired",
		"connection-not-current",
		"reviewer-session-refused",
	],
	cancelled: [
		"operator-cancelled",
		"no-operator-decision",
		"binding-mismatch",
		"stale-attachment",
		"unsupported-native-approvals",
	],
};
const r7Role = (w: WrittenV0) =>
	w.kind === "requested"
		? "request"
		: w.payload.code === "server-resolved" && w.payload.resolution === "cancelled"
			? "notice"
			: "decision";
/**
 * A request id of the writers before the per-connection sequence (`4328f4b7ee`): the raw encoding only. 001B-R8 (Astra's oracle
 * probe): the whole string body is the client's id, at most 256 units, so `codex-req:string:<256 units>:1` is no unsequenced id.
 */
function r7UnsequencedId(v: unknown): boolean {
	if (!requestIdUsable(v)) return false;
	if (typeof v !== "string" || !v.startsWith("codex-req:")) return true;
	const body = v.slice("codex-req:".length);
	if (body.startsWith("string:")) return body.length - "string:".length >= 1 && body.length - "string:".length <= 256;
	const n = body.slice("number:".length);
	return body.startsWith("number:") && /^-?(0|[1-9][0-9]*)$/.test(n) && n !== "-0" && Number.isSafeInteger(Number(n));
}
/** Validity: what a writer of its kind could have recorded, field by field, from this record alone. */
function r7Shape(w: WrittenV0): boolean {
	const p = w.payload;
	const has = (k: string) => Object.hasOwn(p, k);
	const nullOrUsable = (k: string) => has(k) && (p[k] === null || usable(p[k]));
	if (!usable(p.instanceId) || !requestIdUsable(p.requestId)) return false;
	if (!nullOrUsable("threadId") || !nullOrUsable("turnId") || !nullOrUsable("itemId")) return false;
	if (has("requestThreadId") && p.requestThreadId !== null && !usable(p.requestThreadId)) return false;
	const method = p.nativeMethod;
	if (typeof method !== "string" || method.length > 128 || !usable(method)) return false;
	if ((R7_METHOD_KINDS[method] ?? "unknown") !== p.approvalKind) return false;
	if (!writtenConsistent(w)) return false;
	for (const k of ["turnId", "requestThreadId"])
		if (has(`${k}Lossy`) && (p[`${k}Lossy`] !== true || !has(k) || p[k] !== null)) return false;
	const fact = w.source === "runtime-fact";
	const role = r7Role(w);
	if (role === "request")
		return (
			fact &&
			typeof p.proposesBroadening === "boolean" &&
			(p.approvalKind === "command-execution" ||
				p.approvalKind === "file-change" ||
				p.proposesBroadening === (p.approvalKind === "permissions")) &&
			!["resolution", "code", "scope", "reply"].some(has)
		);
	if (role === "notice") return fact && !has("reply") && !has("scope");
	if (w.source !== "authority-decision") return false;
	if (has("reply") && p.reply !== "sent" && p.reply !== "not-sent") return false;
	if (p.resolution === "accepted") {
		const historical = !has("requestThreadId");
		return (
			(p.approvalKind === "command-execution" || p.approvalKind === "file-change") &&
			p.scope === "once" &&
			!has("code") &&
			p.threadId !== null &&
			(historical || p.requestThreadId === p.threadId) &&
			!has("turnIdLossy") &&
			(p.turnId !== null || (historical && !has("reply") && r7UnsequencedId(p.requestId)))
		);
	}
	const codes = R7_CODES[String(p.resolution)];
	return codes !== undefined && !has("scope") && codes.includes(String(p.code));
}
/** Records a known instance or request id cannot tell apart (an unusable value tells nothing apart). */
const r7Overlap = (a: WrittenV0, b: WrittenV0) =>
	(!usable(a.payload.instanceId) || !usable(b.payload.instanceId) || a.payload.instanceId === b.payload.instanceId) &&
	(!requestIdUsable(a.payload.requestId) ||
		!requestIdUsable(b.payload.requestId) ||
		a.payload.requestId === b.payload.requestId);
const R7_TERMINAL = ["resolution", "scope", "code", "reply"] as const;
const r7Signature = (w: WrittenV0, keys: readonly string[]) =>
	JSON.stringify(keys.map((k) => (Object.hasOwn(w.payload, k) ? ["v", w.payload[k]] : ["missing"])));
/** Records recorded before the window first, each part in its given order. */
const r7BoundaryFirst = (written: readonly WrittenV0[]) => [
	...written.filter((w) => w.atMs < FROM),
	...written.filter((w) => w.atMs >= FROM),
];
/** The raw thread an authorised persistent session names exactly, as these tests authorise one. */
const r7AuthorisedThread = (auth: AuthV) => (auth === "local" ? FAKE_THREAD : null);
/** 001B-R8 (R7-2): whether the authorised session is one the session grammar admits; only `invalid` is not. */
const r8ContextValid = (auth: AuthV) => auth !== "invalid";

interface R7AssessmentV0 {
	reasons: Set<string>;
	proofs: ExclusionV0[];
	disposition: "established" | "excluded" | "notice" | "disputed" | "unreadable" | "uncertain" | null;
	/** The established decision's request. */
	request: WrittenV0 | null;
	attribution: "this-turn" | "session" | "none";
	/** 001B-R8: requests of its support matching it in every copied field, both records valid. */
	associations: WrittenV0[];
}

function r7Assess(written: readonly WrittenV0[], auth: AuthV, dispatch: string | null): Map<WrittenV0, R7AssessmentV0> {
	const S = r7AuthorisedThread(auth);
	const out = new Map<WrittenV0, R7AssessmentV0>();
	// 001B-R8 (R7-2): an invalid context names no dispatched turn.
	const turn = r8ContextValid(auth) ? dispatch : null;
	const onTurn = (w: WrittenV0) =>
		turn !== null &&
		w.payload.instanceId === "a" &&
		w.payload.turnId === turn &&
		S !== null &&
		w.payload.threadId === S &&
		w.payload.requestThreadId === S;
	for (const d of written) {
		const support = written.filter((x) => r7Overlap(d, x));
		const qs = support.filter((x) => r7Role(x) === "request");
		const ds = support.filter((x) => r7Role(x) !== "request");
		const reasons = new Set<string>();
		if (!r8ContextValid(auth)) reasons.add("invalid-context");
		if (ds.some((z) => z.payload.resolution === "accepted" && z.payload.turnId === null && r7Shape(z)))
			reasons.add("writer-undated");
		if (support.some((x) => !r7Shape(x))) reasons.add("writer-shape");
		if (qs.length > 1) reasons.add("ambiguous-request");
		const conflict = COPIED_FIELDS.some((k) => {
			const values = support
				.filter((x) => Object.hasOwn(x.payload, k) && x.payload[k] !== null)
				.map((x) => JSON.stringify(x.payload[k]));
			return new Set(values).size > 1;
		});
		if (conflict) reasons.add("identity-conflict");
		else if (support.some((x) => r7Signature(x, COPIED_FIELDS) !== r7Signature(d, COPIED_FIELDS)))
			reasons.add("incomplete-copy");
		if (new Set(ds.map((x) => r7Signature(x, R7_TERMINAL))).size > 1) reasons.add("outcome-conflict");
		if (support.some((x) => "turnIdLossy" in x.payload || "requestThreadIdLossy" in x.payload)) reasons.add("lossy");
		if (
			S !== null &&
			// 001B-R8: a record naming no thread (null, or the field absent) names no other session.
			support.some(
				(x) =>
					x.payload.instanceId === "a" &&
					x.payload.threadId !== null &&
					x.payload.threadId !== undefined &&
					x.payload.threadId !== S,
			)
		)
			reasons.add("session-conflict");
		if (reasons.size === 0) {
			const index = (x: WrittenV0) => written.indexOf(x);
			if (qs.some((q) => ds.some((z) => index(q) >= index(z)))) reasons.add("append-order");
			if (qs.some((q) => ds.some((z) => q.atMs > z.atMs))) reasons.add("reversed-time");
			if (support.some((j) => j.atMs < FROM && written.some((x) => x.atMs >= FROM && index(x) < index(j))))
				reasons.add("boundary-order");
		}
		const role = r7Role(d);
		// Every record these tests write is verified, with its own id, slot and time: valid is writer-shaped.
		const associations = qs.filter(
			(q) => r7Shape(d) && r7Shape(q) && r7Signature(q, COPIED_FIELDS) === r7Signature(d, COPIED_FIELDS),
		);
		if (role === "request") {
			out.set(d, {
				reasons,
				proofs: [],
				disposition: null,
				request: null,
				attribution: r7Shape(d) && onTurn(d) ? "this-turn" : "session",
				associations,
			});
			continue;
		}
		const proofs: ExclusionV0[] = [];
		let established = false;
		const local = d.payload.instanceId === "a";
		const t = d.payload.turnId;
		const q = qs[0];
		if (reasons.size === 0) {
			const inScope = q !== undefined && q.atMs >= FROM && (q.atMs <= TO || (local && t !== null && t === turn));
			established = inScope && role === "decision";
			if (!inScope) {
				if (d.atMs < FROM) proofs.push("recorded-before-window");
				if (q !== undefined && q.atMs < FROM && FROM <= d.atMs) proofs.push("earlier-exchange");
				if (d.atMs > TO && (!local || (turn !== null && t !== null && t !== turn))) proofs.push("proven-unrelated");
			}
			if (proofs.length === 0 && !established && role === "decision")
				reasons.add(q !== undefined ? "unplaced-request" : "no-request");
		}
		const disposition =
			role === "notice" && reasons.size === 0
				? "notice"
				: proofs.length > 0
					? "excluded"
					: established
						? "established"
						: reasons.has("outcome-conflict") || reasons.has("identity-conflict")
							? "disputed"
							: !r7Shape(d)
								? "unreadable"
								: "uncertain";
		out.set(d, {
			reasons,
			proofs: disposition === "excluded" ? proofs : [],
			disposition,
			request: established ? (q ?? null) : null,
			attribution: established ? (onTurn(d) ? "this-turn" : "session") : "none",
			associations,
		});
	}
	return out;
}

/**
 * 001B-R8: what each cause for keeping a decision off a row says about its records, restated without the reader's classification.
 * Its key is its instance and request id, both usable. `identity-unusable`: no usable key. `no-request`: no request of its key.
 * `exclusion-unsupported`: none either, and its time alone lies outside the window. `ambiguous`: more than one request of its key.
 * `identity-conflict`: requests of its key that do not join it, or a record it cannot be told apart from that differs from it in a
 * copied field both know or in outcome, or one of the authorised instance that names another session. `request-not-listed` and `exchange-unestablished`: a request of its key that no row
 * lists.
 */
function r8CauseHolds(
	cause: string,
	d: WrittenV0,
	written: readonly WrittenV0[],
	rows: ReturnType<typeof readEndoNativeEscalationRequestsV0>["requests"],
	auth: AuthV,
): boolean {
	const keyUsable = usable(d.payload.instanceId) && requestIdUsable(d.payload.requestId);
	const sameKey = written.filter(
		(o) =>
			o.kind === "requested" &&
			usable(o.payload.instanceId) &&
			requestIdUsable(o.payload.requestId) &&
			o.payload.instanceId === d.payload.instanceId &&
			o.payload.requestId === d.payload.requestId,
	);
	const listed = (o: WrittenV0) =>
		rows.some((row) => row.at === new Date(o.atMs).toISOString() && row.requestId === o.payload.requestId);
	const S = r7AuthorisedThread(auth);
	const differs = (o: WrittenV0) =>
		COPIED_FIELDS.some(
			(k) =>
				Object.hasOwn(o.payload, k) &&
				Object.hasOwn(d.payload, k) &&
				o.payload[k] !== null &&
				d.payload[k] !== null &&
				JSON.stringify(o.payload[k]) !== JSON.stringify(d.payload[k]),
		) ||
		(o.kind === "resolved" && r7Signature(o, R7_TERMINAL) !== r7Signature(d, R7_TERMINAL)) ||
		(S !== null &&
			o.payload.instanceId === "a" &&
			o.payload.threadId !== null &&
			o.payload.threadId !== undefined &&
			o.payload.threadId !== S);
	switch (cause) {
		case "identity-unusable":
			return !keyUsable;
		case "no-request":
			return keyUsable && sameKey.length === 0;
		case "exclusion-unsupported":
			return keyUsable && sameKey.length === 0 && (d.atMs < FROM || d.atMs > TO);
		case "ambiguous":
			return keyUsable && sameKey.length > 1;
		case "identity-conflict":
			// Requests of its key it does not join consistently (the reader's join also weighs event coordinates and loss markers), or
			// a record it cannot be told apart from that differs from it.
			return keyUsable && (sameKey.length > 0 || written.some((o) => r7Overlap(o, d) && differs(o)));
		case "request-not-listed":
		case "exchange-unestablished":
			return keyUsable && sameKey.some((o) => !listed(o));
		default:
			return false;
	}
}

interface WitnessStatsV0 {
	byDisposition: Record<string, number>;
	byExclusion: Record<string, number>;
	historiesWithMixedClaims: number;
}

/**
 * I3 and I8, claim by claim. Every acceptance claim written has exactly one witness, at its position among the resolution records.
 * An exclusion must be justified for that claim alone; a retained claim must be what its disposition says; the counts must agree.
 * 001B-R6 (F04): given the event ids the store was written with, each witness must name its own record's id and its place in the
 * stream (the legacy log, after the store's first record), and a kept one the entry kept for that same occurrence.
 */
function checkWitnesses(
	written: readonly WrittenV0[],
	dispatch: string | null,
	r: ReturnType<typeof readEndoNativeEscalationRequestsV0>,
	gaps: readonly string[],
	what: string,
	stats: WitnessStatsV0 | undefined,
	ids: readonly string[] | undefined,
	auth: AuthV,
): void {
	// 001B-R7: what the contract says of every record, and of each request's row.
	const expected = r7Assess(written, auth, dispatch);
	for (const row of r.requests) {
		const q = written.filter(
			(w) =>
				w.kind === "requested" &&
				new Date(w.atMs).toISOString() === row.at &&
				stringOrNull(w.payload.requestId) === row.requestId &&
				stringOrNull(w.payload.instanceId) === row.instanceId,
		);
		expect(q.length, `R7 a row binds to no request record: ${JSON.stringify(row)}: ${what}`).toBeGreaterThan(0);
		expect(
			q.some((w) => expected.get(w)?.attribution === row.attribution),
			`R7 row attribution: ${JSON.stringify(row)}: ${what}`,
		).toBe(true);
	}
	const resolutionIndex = written.flatMap((w, i) => (w.kind === "resolved" ? [i] : []));
	const resolutions = resolutionIndex.map((i) => written[i] as WrittenV0);
	const interp = r.interpretation;
	const witnesses = interp.acceptanceWitnesses;
	const claimOrdinals = resolutions.flatMap((w, i) => (claims(w) ? [i] : []));
	expect(
		witnesses.map((x) => x.ordinal),
		`I3 one witness per claim: ${what}`,
	).toEqual(claimOrdinals);
	expect(
		new Set(witnesses.map((x) => JSON.stringify([x.occurrence.stream, x.occurrence.position]))).size,
		`I3 witnesses name distinct occurrences: ${what}`,
	).toBe(witnesses.length);
	for (const x of witnesses) {
		const at = resolutionIndex[x.ordinal] as number;
		const d = written[at] as WrittenV0;
		const label = `I3 claim ${x.ordinal} ${JSON.stringify(d)} -> ${JSON.stringify(x)}: ${what}`;
		if (ids !== undefined) {
			expect(x.record, `F04 the witness names another record: ${label}`).toBe(ids[at]);
			expect(x.occurrence, `F04 the witness names another place: ${label}`).toEqual({
				stream: "legacy",
				position: at + 1,
			});
		}
		expect(x.requestId, label).toBe(stringOrNull(d.payload.requestId));
		expect(x.at, label).toBe(new Date(d.atMs).toISOString());
		if (stats !== undefined) stats.byDisposition[x.disposition] = (stats.byDisposition[x.disposition] ?? 0) + 1;
		// 001B-R7: the claim's disposition is the contract's, exactly, with the reasons the contract gives for it.
		const want = expected.get(d) as R7AssessmentV0;
		const wantLabel = `${label} (contract: ${want.disposition} ${[...want.reasons].join(",")} ${want.proofs.join(",")})`;
		expect(x.disposition, `R7 disposition: ${wantLabel}`).toBe(want.disposition);
		// 001B-R8 (Astra's oracle probes): the reasons the witness gives are the contract's, all of them and no others, and the requests
		// it says match it are the contract's, each at its own place.
		expect([...(x.reasons ?? [])].sort(), `R8 reasons: ${wantLabel}`).toEqual([...want.reasons].sort());
		expect(x.associations ?? [], `R8 associations: ${wantLabel}`).toEqual(
			want.associations.map((q) => ({ stream: "legacy", position: written.indexOf(q) + 1 })),
		);
		if (x.disposition === "excluded") {
			// I8: the stated reason holds for this claim, on its own records, and no record of its request contests it.
			expect(x.exclusion, label).not.toBeNull();
			expect(want.proofs, `R7 exclusion ground: ${wantLabel}`).toContain(x.exclusion);
			expect(justified(x.exclusion as ExclusionV0, d, written, dispatch), `I8 unjustified exclusion: ${label}`).toBe(
				true,
			);
			expect(x.row, label).toBeNull();
			expect(x.attribution, label).toBe("none");
			if (stats !== undefined && x.exclusion !== null)
				stats.byExclusion[x.exclusion] = (stats.byExclusion[x.exclusion] ?? 0) + 1;
			continue;
		}
		expect(x.exclusion, label).toBeNull();
		// A retained claim is said, and only an established one can leave the history complete.
		expect(gaps, `I3 retained claim not said: ${label}`).toContain("native-escalation-accepted");
		const row = x.row === null ? undefined : r.requests[x.row];
		if (x.disposition === "established") {
			// The operator's acceptance: a record its writer wrote, consistent in itself, on its own request's row, which says so.
			expect(row, `I3 established claim without its row: ${label}`).toBeDefined();
			if (row === undefined) continue;
			expect(row.requestId, label).toBe(d.payload.requestId);
			expect(row.instanceId, label).toBe(stringOrNull(d.payload.instanceId));
			expect(row.at, `R7 established on another request: ${wantLabel}`).toBe(
				new Date((want.request as WrittenV0).atMs).toISOString(),
			);
			expect(row.acceptanceClaimed, label).toBe(true);
			expect(row.resolution, label).toBe("operator-accepted");
			expect(x.attribution, label).toBe(row.attribution);
			expect(x.attribution, `R7 decision attribution: ${wantLabel}`).toBe(want.attribution);
			expect(r7Shape(d) && writtenConsistent(d), `R4-4 established from an invalid record: ${label}`).toBe(true);
			// I8: a positive join needs usable identity, as a negative claim does.
			expect(
				usable(d.payload.instanceId) && requestIdUsable(d.payload.requestId),
				`I8 established through an unusable identifier: ${label}`,
			).toBe(true);
			for (const y of witnesses.filter((y) => y !== x && y.row === x.row && y.disposition === "established"))
				expect(
					mutuallyContradict(d, resolutions[y.ordinal] as WrittenV0),
					`R4-3 two contradicting claims established on one row: ${label}`,
				).toBe(false);
			continue;
		}
		// Unresolved (disputed, unreadable or uncertain): no decision attribution, and the history is incomplete.
		expect(x.attribution, `R7 an unresolved claim carries a decision attribution: ${label}`).toBe("none");
		expect(interp.state, label).toBe("incomplete");
		expect(gaps, label).toContain("native-evidence-semantically-incomplete");
		if (row === undefined) {
			// Kept on its own: the entry kept for this same occurrence.
			expect(x.row, label).toBeNull();
			const kept = interp.unmatchedDecisions.filter(
				(u) =>
					u.record === x.record &&
					u.occurrence.stream === x.occurrence.stream &&
					u.occurrence.position === x.occurrence.position,
			);
			expect(kept, `I3 unresolved claim not kept, once: ${label}`).toHaveLength(1);
			expect(kept[0], label).toMatchObject({ resolution: "accepted", requestId: x.requestId, at: x.at });
			// 001B-R8: the cause given for keeping it is true of its records.
			expect(
				r8CauseHolds(String(kept[0]?.cause), d, written, r.requests, auth),
				`R8 the kept record's cause does not hold: ${kept[0]?.cause}: ${label}`,
			).toBe(true);
		} else {
			// On a row: its own request's, which settles nothing.
			expect(row.requestId, label).toBe(d.payload.requestId);
			expect(row.acceptanceClaimed, label).toBe(true);
			expect(
				["disputed", "decision-unreadable", "uncertain"],
				`R7 a row settles an unresolved claim: ${label}`,
			).toContain(row.resolution);
		}
		if (x.disposition === "disputed") {
			// A dispute needs two records it cannot be told apart from (itself, or any two others: an unusable id or instance is
			// no difference) that differ in outcome, Codex's notice included, or in a copied field both know.
			const among = written.filter((o) => r7Overlap(o, d));
			expect(
				among.some((o) =>
					among.some(
						(o2) =>
							(o.kind === "resolved" &&
								o2.kind === "resolved" &&
								r7Signature(o, R7_TERMINAL) !== r7Signature(o2, R7_TERMINAL)) ||
							COPIED_FIELDS.some(
								(k) =>
									o.payload[k] !== null &&
									o.payload[k] !== undefined &&
									o2.payload[k] !== null &&
									o2.payload[k] !== undefined &&
									o.payload[k] !== o2.payload[k],
							),
					),
				),
				`I4 dispute without a differing record: ${label}`,
			).toBe(true);
		} else if (x.disposition === "unreadable") {
			expect(r7Shape(d), `R4-4 unreadable from a valid record: ${label}`).toBe(false);
		} else {
			expect(r7Shape(d), `R7 uncertain from a record no writer writes: ${label}`).toBe(true);
		}
	}
	// Numerical and semantic accounting agree.
	const count = (k: string) => witnesses.filter((x) => x.disposition === k).length;
	expect(interp.acceptanceAccount, `I3 acceptance account: ${what}`).toEqual({
		claims: claimOrdinals.length,
		established: count("established"),
		disputed: count("disputed"),
		unreadable: count("unreadable"),
		uncertain: count("uncertain"),
		excluded: count("excluded"),
	});
	// 001B-R7: an acceptance kept on its own is an unresolved claim with no row, and nothing else is (R6: every such claim was uncertain).
	const unresolved = (x: (typeof witnesses)[number]) =>
		x.disposition === "disputed" || x.disposition === "unreadable" || x.disposition === "uncertain";
	expect(
		witnesses.filter((x) => unresolved(x) && x.row === null).length,
		`I3 unresolved claims off a row are the acceptances kept: ${what}`,
	).toBe(interp.unmatchedDecisions.filter((u) => u.resolution === "accepted").length);
	const a = interp.decisionAccount;
	expect(witnesses.filter((x) => x.row !== null).length, what).toBeLessThanOrEqual(a.onListedRows);
	expect(witnesses.filter((x) => unresolved(x) && x.row === null).length, what).toBeLessThanOrEqual(a.standalone);
	const excludedFor = (...rs: string[]) =>
		witnesses.filter((x) => x.exclusion !== null && rs.includes(x.exclusion)).length;
	expect(excludedFor("recorded-before-window", "earlier-exchange"), what).toBeLessThanOrEqual(a.beforeWindow);
	expect(excludedFor("proven-unrelated"), what).toBeLessThanOrEqual(a.provenUnrelated);
	if (stats !== undefined && new Set(witnesses.map((x) => x.disposition)).size > 1)
		stats.historiesWithMixedClaims += 1;
}

// ---- 001B-R5: a wider generated domain ------------------------------------------------------------------------------------------------

const R5_SEEDS = [0x5eed_0501, 0x5eed_0502, 0x5eed_0503] as const;
const R5_CASES_PER_SEED = 600;
const R5_KINDS: readonly DecisionKindV0[] = [
	...DECISION_KINDS,
	"accept",
	"accept",
	"accept-session",
	"accept-policy",
	"accept-historical",
	"accept-no-scope",
	"accept-bad-scope",
	"accept-bad-reply",
];
type R5InstanceV0 = "a" | "b" | null | "" | " a";
type R5TurnV0 = "t" | "u" | null | "lossy" | "" | " t ";
type R5ItemV0 = "item" | "other" | null;

interface R5RequestV0 {
	at: number;
	instance: R5InstanceV0;
	id: "r" | "r2" | null;
	turn: R5TurnV0;
	item: R5ItemV0;
	run: "agrees" | "other" | "absent";
	requestThread: RequestSpecV0["requestThread"];
	recordThread: RequestSpecV0["recordThread"];
	eventSession: "record" | "other" | "absent";
}
interface R5DecisionV0 extends Omit<R5RequestV0, "requestThread" | "recordThread"> {
	kind: DecisionKindV0;
	/** Thread fields copied from the request at this index, or naming the foreign thread. */
	threadOf: 0 | 1 | "foreign";
}
interface R5ScenarioV0 {
	auth: AuthV;
	dispatch: "t" | null;
	requests: R5RequestV0[];
	decisions: R5DecisionV0[];
}

function r5Generate(random: () => number): R5ScenarioV0 {
	const pick = <T>(xs: readonly T[]): T => xs[Math.floor(random() * xs.length)] as T;
	const instances = ["a", "a", "a", "b", null, "", " a"] as const;
	const turns = ["t", "t", "u", null, "lossy", "", " t "] as const;
	const items = ["item", "item", "item", "other", null] as const;
	const runs = ["agrees", "agrees", "agrees", "other", "absent"] as const;
	const sessions = ["record", "record", "record", "other", "absent"] as const;
	const requests: R5RequestV0[] = [];
	// Half the records are written as a writer writes them (usable identity, agreeing coordinates); the rest range over the domain.
	for (let i = 0, n = pick([0, 1, 1, 1, 2, 2] as const); i < n; i++) {
		const clean = random() < 0.5;
		requests.push({
			at: pick(TIMES),
			instance: clean ? pick(["a", "a", "b"] as const) : pick(instances),
			id: pick(["r", "r", "r", "r2", null] as const),
			turn: clean ? pick(["t", "t", "u", null] as const) : pick(turns),
			item: clean ? "item" : pick(items),
			run: clean ? "agrees" : pick(runs),
			requestThread: pick(["exact", "exact", "exact", "foreign", "historical", "lossy", "null"] as const),
			recordThread: pick(["ours", "ours", "ours", "foreign"] as const),
			eventSession: clean ? "record" : pick(sessions),
		});
	}
	const decisions: R5DecisionV0[] = [];
	for (let i = 0, n = pick([0, 1, 2, 2, 3, 3] as const); i < n; i++) {
		const of = requests.length === 0 ? "foreign" : ((pick([0, 0, 0, 1] as const) % requests.length) as 0 | 1);
		const base = of === "foreign" ? undefined : requests[of];
		// Each identity field is the request's (as the writer copies it) most of the time, and otherwise anything in the domain.
		// A clean decision copies every field of its request and agrees with its own coordinates, as its writer writes it.
		const clean = base !== undefined && random() < 0.5;
		const copy = <T>(own: T | undefined, xs: readonly T[]): T =>
			own !== undefined && (clean || random() < 0.75) ? own : pick(xs);
		decisions.push({
			at: pick([1_500, 2_500, 3_500, 4_000, 4_001, 4_600] as const),
			instance: copy(base?.instance, instances),
			id: copy(base?.id, ["r", "r2", null] as const),
			turn: copy(base?.turn, turns),
			item: copy(base?.item, items),
			kind: pick(R5_KINDS),
			run: clean ? "agrees" : pick(runs),
			eventSession: clean ? "record" : pick(sessions),
			threadOf: clean || random() < 0.9 ? of : "foreign",
		});
	}
	return {
		auth: pick(["local", "local", "local", "ambiguous", "none"] as const),
		dispatch: pick(["t", "t", "t", null] as const),
		requests,
		decisions,
	};
}

const r5TurnFields = (turn: R5TurnV0): Record<string, string | boolean | null> =>
	turn === "lossy" ? { turnId: null, turnIdLossy: true } : { turnId: turn };
const r5EventTurn = (turn: R5TurnV0, run: R5RequestV0["run"]) =>
	run === "agrees" ? (turn === "lossy" ? null : turn) : run === "other" ? "zz" : null;

function r5RequestRecord(s: R5ScenarioV0, q: R5RequestV0): WrittenV0 {
	const threadId = recordThreadOf(s.auth, q.recordThread);
	return {
		kind: "requested",
		atMs: q.at,
		source: "runtime-fact",
		payload: {
			instanceId: q.instance,
			threadId,
			...requestThreadFields(s.auth, q.requestThread),
			...r5TurnFields(q.turn),
			itemId: q.item,
			requestId: q.id,
			nativeMethod: "item/commandExecution/requestApproval",
			approvalKind: "command-execution",
			proposesBroadening: false,
		},
		eventThread: q.eventSession === "record" ? threadId : q.eventSession === "other" ? THIRD_THREAD : null,
		eventTurn: r5EventTurn(q.turn, q.run),
	};
}

function r5DecisionRecord(s: R5ScenarioV0, d: R5DecisionV0): WrittenV0 {
	const base = d.threadOf === "foreign" ? undefined : s.requests[d.threadOf];
	const threadId = base === undefined ? FOREIGN_THREAD : recordThreadOf(s.auth, base.recordThread);
	const requestThread =
		base === undefined ? { requestThreadId: FOREIGN_THREAD } : requestThreadFields(s.auth, base.requestThread);
	const { fields, source } = decisionFields(d.kind);
	return {
		kind: "resolved",
		atMs: d.at,
		source,
		payload: {
			instanceId: d.instance,
			threadId,
			...requestThread,
			...r5TurnFields(d.turn),
			itemId: d.item,
			requestId: d.id,
			nativeMethod: "item/commandExecution/requestApproval",
			approvalKind: "command-execution",
			...fields,
		},
		eventThread: d.eventSession === "record" ? threadId : d.eventSession === "other" ? THIRD_THREAD : null,
		eventTurn: r5EventTurn(d.turn, d.run),
	};
}

describe("REVIEW-PILOT-001B-R5: every acceptance claim is accounted for individually, over a wider bounded domain", () => {
	const stats = {
		cases: 0,
		claims: 0,
		unusableIdentities: 0,
		itemDisagreements: 0,
		invalidMetadata: 0,
		witness: { byDisposition: {}, byExclusion: {}, historiesWithMixedClaims: 0 } as WitnessStatsV0,
		exclusionGrid: 0,
		identityPairGrid: 0,
		metadataGrid: 0,
	};

	for (const seed of R5_SEEDS)
		it(`seed 0x${seed.toString(16)}: ${R5_CASES_PER_SEED} generated histories`, () => {
			const random = mulberry32(seed);
			for (let i = 0; i < R5_CASES_PER_SEED; i++) {
				const s = r5Generate(random);
				// 001B-R7: appended as a writer appends, everything recorded before the window first (each part in the R5 order:
				// requests, then decisions). Under the contract a record from before the window that follows one recorded in it
				// loses temporal support, and with requests always first no decision before the window could have been excluded.
				const written = r7BoundaryFirst([
					...s.requests.map((q) => r5RequestRecord(s, q)),
					...s.decisions.map((d) => r5DecisionRecord(s, d)),
				]);
				const what = `seed 0x${seed.toString(16)} case ${i} ${JSON.stringify(s)}`;
				const { r, gaps, root, before, ids } = readWritten(written, s.auth, s.dispatch);
				expect(r.stream, what).toBe("read");
				stats.cases += 1;
				stats.claims += written.filter(claims).length;
				if (
					[...s.requests, ...s.decisions].some(
						(x) => x.instance === "" || x.instance === " a" || x.turn === "" || x.turn === " t ",
					)
				)
					stats.unusableIdentities += 1;
				if (s.decisions.some((d) => d.threadOf !== "foreign" && d.item !== s.requests[d.threadOf]?.item))
					stats.itemDisagreements += 1;
				if (s.decisions.some((d) => ["accept-no-scope", "accept-bad-scope", "accept-bad-reply"].includes(d.kind)))
					stats.invalidMetadata += 1;
				checkWitnesses(written, s.dispatch, r, gaps, what, stats.witness, ids, s.auth);
				// I4: the order the decisions were written in changes no claim's disposition, where no order is evidence (001B-R7: a
				// decision recorded before the window is placed by its order, and is checked against the contract in both orders).
				if (s.decisions.length >= 2) {
					const reversedWritten = r7BoundaryFirst([
						...s.requests.map((q) => r5RequestRecord(s, q)),
						...[...s.decisions].reverse().map((d) => r5DecisionRecord(s, d)),
					]);
					const reversed = readWritten(reversedWritten, s.auth, s.dispatch);
					checkWitnesses(
						reversedWritten,
						s.dispatch,
						reversed.r,
						reversed.gaps,
						`reversed ${what}`,
						undefined,
						reversed.ids,
						s.auth,
					);
				}
				if (s.decisions.length >= 2 && !s.decisions.some((d) => d.at < FROM)) {
					const reversed = readWritten(
						r7BoundaryFirst([
							...s.requests.map((q) => r5RequestRecord(s, q)),
							...[...s.decisions].reverse().map((d) => r5DecisionRecord(s, d)),
						]),
						s.auth,
						s.dispatch,
					);
					const dispositions = (x: typeof r) =>
						x.interpretation.acceptanceWitnesses
							.map((w) => JSON.stringify([w.requestId, w.at, w.disposition, w.exclusion]))
							.sort();
					expect(dispositions(reversed.r), `I4 order changed a disposition: ${what}`).toEqual(dispositions(r));
					expect(reversed.r.interpretation.state, `I4 order changed completeness: ${what}`).toBe(
						r.interpretation.state,
					);
				}
				if (i % 20 === 0) expect(digest(root), `I7 the read wrote: ${what}`).toBe(before);
			}
		}, 180_000);

	it("exhaustively (I8, R4-1, R4-2): a valid acceptance is excluded exactly when an identity established in full justifies it", () => {
		// One request and the acceptance its writer would copy from it, for every identity, coordinate and time; ids keep pairs apart.
		for (const dispatch of ["t", null] as const) {
			// 001B-R6 (F01): every request is written before every decision, as a writer appends them, so that the order of the
			// store never contradicts a request's time (at R5 each request followed the previous pair's decision).
			const requests: WrittenV0[] = [];
			const decisions: WrittenV0[] = [];
			const s: R5ScenarioV0 = { auth: "local", dispatch, requests: [], decisions: [] };
			let i = 0;
			for (const at of [1_500, 4_500] as const)
				for (const instance of ["a", "b", null, "", " a"] as const)
					for (const turn of ["t", "u", null, "lossy", "", " t "] as const)
						for (const run of ["agrees", "other", "absent"] as const)
							for (const eventSession of ["record", "absent"] as const)
								for (const decidedAt of [3_000, 4_500] as const) {
									const id = `p${i++}`;
									const q: R5RequestV0 = {
										at,
										instance,
										id: "r",
										turn,
										item: "item",
										run,
										requestThread: "exact",
										recordThread: "ours",
										eventSession,
									};
									const request = r5RequestRecord(s, q);
									const decision = r5DecisionRecord(
										{ ...s, requests: [q] },
										{
											...q,
											at: decidedAt,
											kind: "accept",
											run: "agrees",
											eventSession: "record",
											threadOf: 0,
										},
									);
									requests.push({ ...request, payload: { ...request.payload, requestId: id } });
									decisions.push({ ...decision, payload: { ...decision.payload, requestId: id } });
								}
			const written = [...requests, ...decisions];
			const { r, gaps, ids } = readWritten(written, "local", dispatch);
			checkWitnesses(written, dispatch, r, gaps, `exclusion grid ${dispatch}`, undefined, ids, "local");
			const expectedOf = r7Assess(written, "local", dispatch);
			const resolutions = written.filter((w) => w.kind === "resolved");
			for (const x of r.interpretation.acceptanceWitnesses) {
				const d = resolutions[x.ordinal] as WrittenV0;
				// 001B-R7: the contract's (r7Assess); every ground must also satisfy this oracle's own `justified`. Before R7 any
				// `justified` ground sufficed, though another record of the request was one no writer writes (an exclusion needs every
				// record of its request valid), or the request was recorded after the decision.
				const excludable = expectedOf.get(d)?.disposition === "excluded";
				if (excludable) expect(EXCLUSIONS.some((reason) => justified(reason, d, written, dispatch))).toBe(true);
				expect(
					x.disposition === "excluded",
					`${dispatch} ${JSON.stringify(written.filter((w) => w.payload.requestId === d.payload.requestId))}`,
				).toBe(excludable);
				stats.exclusionGrid += 1;
			}
		}
		expect(stats.exclusionGrid).toBe(2 * 2 * 5 * 6 * 3 * 2 * 2);
	});

	it("exhaustively (R4-3): two acceptances about one request are one decision exactly when their identities agree", () => {
		const q: R5RequestV0 = {
			at: 2_500,
			instance: "a",
			id: "r",
			turn: null,
			item: null,
			run: "agrees",
			requestThread: "exact",
			recordThread: "ours",
			eventSession: "record",
		};
		const s: R5ScenarioV0 = { auth: "local", dispatch: "t", requests: [q], decisions: [] };
		const written: WrittenV0[] = [];
		const expected: string[] = [];
		const turns = ["t", "u", null] as const;
		const items = ["x", "y", null] as const;
		let i = 0;
		for (const t1 of turns)
			for (const i1 of items)
				for (const t2 of turns)
					for (const i2 of items) {
						const id = `p${i++}`;
						const with_ = (w: WrittenV0) => ({ ...w, payload: { ...w.payload, requestId: id } });
						const accept = (turn: (typeof turns)[number], item: (typeof items)[number], at: number) =>
							r5DecisionRecord(s, {
								...q,
								at,
								turn,
								item: item as R5ItemV0,
								kind: "accept",
								run: "agrees",
								eventSession: "record",
								threadOf: 0,
							});
						written.push(
							with_(r5RequestRecord(s, q)),
							with_(accept(t1, i1, 3_000)),
							with_(accept(t2, i2, 3_100)),
						);
						const conflict =
							(t1 !== null && t2 !== null && t1 !== t2) || (i1 !== null && i2 !== null && i1 !== i2);
						// 001B-R7 (contract 4): a conflict is a dispute; otherwise a null-turn acceptance on the current shape is one
						// no writer writes; otherwise the acceptances name a turn the request is silent on, an incomplete copy that
						// establishes nothing. Before R7 the last two were the operator's acceptance: a request silent on a field
						// was taken to agree with any value there.
						expected.push(
							conflict ? "disputed" : t1 === null || t2 === null ? "decision-unreadable" : "uncertain",
						);
					}
		const { r, gaps, ids } = readWritten(written, "local", "t");
		checkWitnesses(written, "t", r, gaps, "identity pair grid", undefined, ids, "local");
		expect(r.requests.map((x) => x.resolution)).toEqual(expected);
		stats.identityPairGrid += expected.length;
		expect(stats.identityPairGrid).toBe(81);
	});

	it("exhaustively (R4-4): an acceptance is the operator's exactly when its scope and any reply are ones its writer writes", () => {
		const q: R5RequestV0 = {
			at: 2_500,
			instance: "a",
			id: "r",
			turn: "t",
			item: "item",
			run: "agrees",
			requestThread: "exact",
			recordThread: "ours",
			eventSession: "record",
		};
		const s: R5ScenarioV0 = { auth: "local", dispatch: "t", requests: [q], decisions: [] };
		const written: WrittenV0[] = [];
		const expected: string[] = [];
		let i = 0;
		for (const scope of ["once", "session", "policy-amendment", "absent", "nonsense", null] as const)
			for (const reply of ["sent", "not-sent", "absent", "never", null] as const) {
				const id = `p${i++}`;
				const base = r5DecisionRecord(s, { ...q, at: 3_000, kind: "accept", threadOf: 0 });
				const { scope: _s, reply: _r, ...rest } = base.payload;
				const payload = {
					...rest,
					requestId: id,
					...(scope === "absent" ? {} : { scope }),
					...(reply === "absent" ? {} : { reply }),
				};
				const request = r5RequestRecord(s, q);
				written.push({ ...request, payload: { ...request.payload, requestId: id } }, { ...base, payload });
				// 001B-R7: once only; no Codex writer records a session or policy-amendment scope (R5 admitted both).
				const valid = scope === "once" && (reply === "absent" || reply === "sent" || reply === "not-sent");
				expected.push(valid ? "operator-accepted" : "decision-unreadable");
			}
		const { r, gaps, ids } = readWritten(written, "local", "t");
		checkWitnesses(written, "t", r, gaps, "metadata grid", undefined, ids, "local");
		expect(r.requests.map((x) => x.resolution)).toEqual(expected);
		expect(r.requests.every((x) => x.acceptanceClaimed)).toBe(true);
		stats.metadataGrid += expected.length;
		expect(stats.metadataGrid).toBe(30);
	});

	it("exhaustively (R7): an acceptance recorded before the window is excluded only as one its writer wrote, appended first and uncontested", () => {
		// 001B-R7 (contract 4, boundary order): each case its own store, with a request and an acceptance as the writer copies them
		// (R5 request a, r, t), and the order the store was appended in.
		const q: R5RequestV0 = {
			at: 1_200,
			instance: "a",
			id: "r",
			turn: "t",
			item: "item",
			run: "agrees",
			requestThread: "exact",
			recordThread: "ours",
			eventSession: "record",
		};
		const s: R5ScenarioV0 = { auth: "local", dispatch: "t", requests: [q], decisions: [] };
		const request = (at: number) => r5RequestRecord(s, { ...q, at });
		const accept = (at: number, kind: DecisionKindV0 = "accept") =>
			r5DecisionRecord(s, { ...q, at, kind, threadOf: 0 });
		const refuse = (at: number) => r5DecisionRecord(s, { ...q, at, kind: "refuse", threadOf: 0 });
		const elsewhere = (at: number) => {
			const w = r5RequestRecord(s, { ...q, at });
			return { ...w, payload: { ...w.payload, requestId: "other" } };
		};
		const cases: [string, WrittenV0[], string, string | null][] = [
			["alone, appended first", [accept(1_500)], "excluded", "recorded-before-window"],
			["its request first", [request(1_200), accept(1_500)], "excluded", "recorded-before-window"],
			["another request of the window appended before it", [elsewhere(2_500), accept(1_500)], "uncertain", null],
			["its request appended after it", [accept(1_500), request(1_200)], "uncertain", null],
			["its request recorded after it", [request(1_700), accept(1_500)], "uncertain", null],
			["a refusal of the same request", [request(1_200), accept(1_500), refuse(1_600)], "disputed", null],
			["a scope no Codex writer writes", [request(1_200), accept(1_500, "accept-session")], "unreadable", null],
		];
		for (const [what, written, disposition, exclusion] of cases) {
			const { r, gaps, ids } = readWritten(written, "local", "t");
			checkWitnesses(written, "t", r, gaps, `before-window grid: ${what}`, stats.witness, ids, "local");
			expect(r.interpretation.acceptanceWitnesses, what).toMatchObject([{ disposition, exclusion }]);
		}
	});

	it("is not vacuous: every disposition, every exclusion reason and every new kind of input is reached", () => {
		if (process.env.ENDO_R5_STATS !== undefined)
			writeFileSync(
				process.env.ENDO_R5_STATS,
				`${JSON.stringify({ seeds: R5_SEEDS, casesPerSeed: R5_CASES_PER_SEED, ...stats })}\n`,
			);
		expect(stats.cases).toBe(R5_SEEDS.length * R5_CASES_PER_SEED);
		for (const d of ["established", "disputed", "unreadable", "uncertain", "excluded"])
			expect(stats.witness.byDisposition[d] ?? 0, d).toBeGreaterThan(0);
		for (const e of EXCLUSIONS) expect(stats.witness.byExclusion[e] ?? 0, e).toBeGreaterThan(0);
		expect(stats.witness.historiesWithMixedClaims).toBeGreaterThan(0);
		expect(stats.unusableIdentities).toBeGreaterThan(0);
		expect(stats.itemDisagreements).toBeGreaterThan(0);
		expect(stats.invalidMetadata).toBeGreaterThan(0);
	});
});

// ---- 001B-R6: sources, fields, append order, uniqueness, same-request conflicts and request ids ---------------------------------------

const R6_SEEDS = [0x5eed_0601, 0x5eed_0602, 0x5eed_0603] as const;
const R6_CASES_PER_SEED = 500;
const R6_IDS = [
	"r",
	"r",
	"codex-req:number:42:1",
	"codex-req:number:42:1",
	`codex-req:string:${"x".repeat(237)}:1`,
	`codex-req:string:${"x".repeat(238)}:1`,
	"codex-req:string:one\ntwo:1",
	"codex-req:number:01",
	" r",
] as const;
type R6FlawV0 =
	| "none"
	| "wrong-source"
	| "no-thread"
	| "no-turn"
	| "no-item"
	| "no-method"
	| "no-kind"
	| "no-broadening"
	| "null-method"
	| "padded-item"
	| "lossy-turn"
	| "unknown-instance"
	| "padded-turn"
	| "run-other";
const R6_FLAWS: readonly R6FlawV0[] = [
	"wrong-source",
	"no-thread",
	"no-turn",
	"no-item",
	"no-method",
	"no-kind",
	"no-broadening",
	"null-method",
	"padded-item",
	"lossy-turn",
	"unknown-instance",
	"padded-turn",
	"run-other",
];

/** A record as the adapter writes it, from its identity: a request, or a decision of `kind` copying the same fields. */
function r6Record(o: {
	kind: "requested" | DecisionKindV0;
	at: number;
	instance: string;
	id: string;
	turn: string | null;
	thread?: string;
	flaw?: R6FlawV0;
}): WrittenV0 {
	const thread = o.thread ?? FAKE_THREAD;
	const flaw = o.flaw ?? "none";
	const payload: WrittenV0["payload"] = {
		instanceId: flaw === "unknown-instance" ? "" : o.instance,
		threadId: thread,
		requestThreadId: thread,
		turnId: flaw === "padded-turn" && o.turn !== null ? ` ${o.turn} ` : flaw === "lossy-turn" ? null : o.turn,
		...(flaw === "lossy-turn" ? { turnIdLossy: true } : {}),
		itemId: flaw === "padded-item" ? " item " : "item",
		requestId: o.id,
		nativeMethod: flaw === "null-method" ? null : "item/commandExecution/requestApproval",
		approvalKind: "command-execution",
	};
	const drop = {
		"no-thread": "threadId",
		"no-turn": "turnId",
		"no-item": "itemId",
		"no-method": "nativeMethod",
		"no-kind": "approvalKind",
	} as const;
	if (flaw in drop) delete payload[drop[flaw as keyof typeof drop]];
	let source: WrittenV0["source"];
	if (o.kind === "requested") {
		if (flaw !== "no-broadening") payload.proposesBroadening = false;
		source = flaw === "wrong-source" ? "authority-decision" : "runtime-fact";
	} else {
		const d = decisionFields(o.kind);
		Object.assign(payload, d.fields);
		source =
			flaw === "wrong-source" ? (d.source === "runtime-fact" ? "authority-decision" : "runtime-fact") : d.source;
	}
	const turn = typeof payload.turnId === "string" ? payload.turnId : null;
	return {
		kind: o.kind === "requested" ? "requested" : "resolved",
		atMs: o.at,
		source,
		payload,
		eventThread: "threadId" in payload ? thread : null,
		eventTurn: flaw === "run-other" ? "zz" : turn,
	};
}

interface R6CaseV0 {
	dispatch: "t" | null;
	written: WrittenV0[];
	/** Whether requests were written first and decisions after, in their order (I4 then applies to the decisions). */
	requestsFirst: boolean;
}

function r6Generate(random: () => number): R6CaseV0 {
	const pick = <T>(xs: readonly T[]): T => xs[Math.floor(random() * xs.length)] as T;
	const requests: WrittenV0[] = [];
	for (let i = 0, n = pick([0, 1, 1, 2, 2, 3] as const); i < n; i++) {
		const base = requests[0];
		if (base !== undefined && random() < 0.25) {
			// A duplicate of the first request, or a twin of its id whose instance is unknown or another.
			const twin = pick(["", "b", "a"] as const);
			requests.push({ ...base, atMs: pick(TIMES), payload: { ...base.payload, instanceId: twin } });
			continue;
		}
		requests.push(
			r6Record({
				kind: "requested",
				at: pick(TIMES),
				instance: pick(["a", "a", "a", "b"] as const),
				id: pick(R6_IDS),
				turn: pick(["t", "t", "u", null] as const),
				flaw: random() < 0.4 ? pick(R6_FLAWS) : "none",
			}),
		);
	}
	const decisions: WrittenV0[] = [];
	for (let i = 0, n = pick([0, 1, 2, 2, 3, 3] as const); i < n; i++) {
		const of = requests.length > 0 && random() < 0.8 ? pick(requests) : undefined;
		const instance =
			of !== undefined && random() < 0.85 ? (stringOrNull(of.payload.instanceId) ?? "a") : pick(["a", "b"] as const);
		const id = of !== undefined && random() < 0.9 ? String(of.payload.requestId) : pick(R6_IDS);
		// Its turn is its request's most of the time; otherwise another, which may contradict the request it shares an id with.
		const ofTurn = of === undefined ? undefined : stringOrNull(of.payload.turnId);
		const turn = ofTurn !== undefined && random() < 0.7 ? ofTurn : pick(["t", "u", null] as const);
		decisions.push(
			r6Record({
				kind: pick(R5_KINDS),
				at: pick([1_500, 2_500, 3_500, 4_000, 4_001, 4_600, 4_700] as const),
				instance: instance === "" ? "a" : instance,
				id,
				turn,
				thread: random() < 0.9 ? FAKE_THREAD : FOREIGN_THREAD,
				flaw: random() < 0.25 ? pick(R6_FLAWS.filter((f) => f !== "no-broadening")) : "none",
			}),
		);
	}
	const requestsFirst = random() < 0.6;
	const written = [...requests, ...decisions];
	if (!requestsFirst)
		for (let i = written.length - 1; i > 0; i--) {
			const j = Math.floor(random() * (i + 1));
			[written[i], written[j]] = [written[j] as WrittenV0, written[i] as WrittenV0];
		}
	return { dispatch: pick(["t", "t", "t", null] as const), written, requestsFirst };
}

/** Why an earlier request of a claim's own request could not establish its exchange, for the non-vacuity counts. */
function earlierRejections(d: WrittenV0, written: readonly WrittenV0[]): string[] {
	if (d.atMs < FROM || !claims(d)) return [];
	const ofId = written.filter((w) => w.kind === "requested" && w.payload.requestId === d.payload.requestId);
	const earlier = ofId.filter((w) => w.atMs < FROM && w.payload.instanceId === d.payload.instanceId);
	if (earlier.length === 0) return [];
	const out: string[] = [];
	if (earlier.length > 1 || ofId.some((w) => !usable(w.payload.instanceId))) out.push("uniqueness");
	const q = earlier[0] as WrittenV0;
	if (q.source !== "runtime-fact") out.push("source");
	else if (!fieldsWritten(q)) out.push("fields");
	if (written.indexOf(q) > written.indexOf(d)) out.push("order");
	const firstLate = written.findIndex((w) => w.atMs >= FROM);
	if (firstLate !== -1 && written.indexOf(q) > firstLate) out.push("chronology");
	return out;
}

describe("REVIEW-PILOT-001B-R6: an exclusion is checked against source, fields, order, uniqueness and its own request's records", () => {
	const stats = {
		cases: 0,
		claims: 0,
		shuffled: 0,
		reordered: 0,
		witness: { byDisposition: {}, byExclusion: {}, historiesWithMixedClaims: 0 } as WitnessStatsV0,
		earlierRejected: {} as Record<string, number>,
		conflictsKept: 0,
		writerRequestIds: 0,
		exchangeGrid: 0,
		conflictGrid: 0,
		requestIdGrid: 0,
	};

	for (const seed of R6_SEEDS)
		it(`seed 0x${seed.toString(16)}: ${R6_CASES_PER_SEED} generated histories, in any append order`, () => {
			const random = mulberry32(seed);
			for (let i = 0; i < R6_CASES_PER_SEED; i++) {
				const c = r6Generate(random);
				const what = `seed 0x${seed.toString(16)} case ${i} ${JSON.stringify(c)}`;
				const { r, gaps, root, before, ids } = readWritten(c.written, "local", c.dispatch);
				expect(r.stream, what).toBe("read");
				stats.cases += 1;
				stats.claims += c.written.filter(claims).length;
				if (!c.requestsFirst) stats.shuffled += 1;
				if (
					c.written.some(
						(w) => typeof w.payload.requestId === "string" && w.payload.requestId.startsWith("codex-req:"),
					)
				)
					stats.writerRequestIds += 1;
				checkWitnesses(c.written, c.dispatch, r, gaps, what, stats.witness, ids, "local");
				for (const d of c.written.filter(claims)) {
					for (const why of earlierRejections(d, c.written))
						stats.earlierRejected[why] = (stats.earlierRejected[why] ?? 0) + 1;
					const elsewhere =
						d.atMs > TO &&
						fieldsWritten(d) &&
						(d.payload.instanceId !== "a" ||
							(usable(d.payload.turnId) && c.dispatch !== null && d.payload.turnId !== c.dispatch));
					if (elsewhere && !provenUnrelated(d, c.written, c.dispatch)) stats.conflictsKept += 1;
				}
				// I4: with requests first, the order of the decisions changes no claim's disposition.
				const requests = c.written.filter((w) => w.kind === "requested");
				const decisions = c.written.filter((w) => w.kind === "resolved");
				if (decisions.length >= 2) {
					// 001B-R7: checked against the contract in the other order too, where the order may be evidence.
					const reversedWritten = [...requests, ...[...decisions].reverse()];
					const again = readWritten(reversedWritten, "local", c.dispatch);
					checkWitnesses(
						reversedWritten,
						c.dispatch,
						again.r,
						again.gaps,
						`reversed ${what}`,
						undefined,
						again.ids,
						"local",
					);
				}
				if (c.requestsFirst && decisions.length >= 2 && !decisions.some((d) => d.atMs < FROM)) {
					stats.reordered += 1;
					const reversed = readWritten([...requests, ...[...decisions].reverse()], "local", c.dispatch);
					const dispositions = (x: typeof r) =>
						x.interpretation.acceptanceWitnesses
							.map((w) => JSON.stringify([w.requestId, w.at, w.disposition, w.exclusion]))
							.sort();
					expect(dispositions(reversed.r), `I4 order changed a disposition: ${what}`).toEqual(dispositions(r));
				}
				if (i % 25 === 0) expect(digest(root), `I7 the read wrote: ${what}`).toBe(before);
			}
		}, 180_000);

	it("exhaustively (F01): an earlier request excludes exactly when it is valid, sole, appended first and in an uncontradicted order", () => {
		const variants = ["valid", "wrong-source", "no-broadening", "no-item", "padded-item", "lossy-turn"] as const;
		for (const variant of variants)
			for (const first of ["request", "decision"] as const)
				for (const interposed of [false, true])
					for (const twin of ["none", "duplicate", "unknown-instance", "other-instance"] as const) {
						const flaw: R6FlawV0 = variant === "valid" ? "none" : variant;
						const q = r6Record({ kind: "requested", at: 1_500, instance: "a", id: "r", turn: "t", flaw });
						// The decision copies what its writer copies; the request-only flaws are the request's alone.
						const decisionFlaw = flaw === "wrong-source" || flaw === "no-broadening" ? "none" : flaw;
						const d = r6Record({
							kind: "accept",
							at: 3_000,
							instance: "a",
							id: "r",
							turn: "t",
							flaw: decisionFlaw,
						});
						const twinOf =
							twin === "none"
								? []
								: [
										{
											...q,
											atMs: 1_600,
											payload: {
												...q.payload,
												instanceId: twin === "duplicate" ? "a" : twin === "unknown-instance" ? "" : "b",
											},
										},
									];
						const lead = interposed
							? [r6Record({ kind: "requested", at: 2_500, instance: "a", id: "r9", turn: "t" })]
							: [];
						const written = first === "request" ? [...lead, q, ...twinOf, d] : [...lead, d, q, ...twinOf];
						const what = `${variant} ${first} first, interposed ${interposed}, twin ${twin}`;
						const { r, gaps, ids } = readWritten(written, "local", "t");
						checkWitnesses(written, "t", r, gaps, what, undefined, ids, "local");
						const expected =
							variant === "valid" &&
							first === "request" &&
							!interposed &&
							(twin === "none" || twin === "other-instance");
						expect(r.interpretation.acceptanceWitnesses, what).toMatchObject([
							expected ? { disposition: "excluded", exclusion: "earlier-exchange" } : { exclusion: null },
						]);
						// 001B-R7: kept unresolved, with the contract's label (checked exactly above): disputed beside a request of
						// unknown instance, unreadable beside a record no writer writes, uncertain otherwise (R6: always uncertain).
						if (!expected)
							expect(["disputed", "unreadable", "uncertain"], what).toContain(
								r.interpretation.acceptanceWitnesses[0]?.disposition,
							);
						expect(earlierExchange(d, written), what).toBe(expected);
						stats.exchangeGrid += 1;
					}
		expect(stats.exchangeGrid).toBe(6 * 2 * 2 * 4);
	});

	it("exhaustively (F02): a later acceptance on another turn is unrelated exactly when no record of its own request contradicts it", () => {
		const companions = [
			["none", true],
			["its own request, later, on its turn", true],
			["a refusal of it, later, on its turn", true],
			["a request of the same id on another instance", true],
			["the request, in the window, on the dispatched turn", false],
			["the request, before the window, on the dispatched turn", false],
			["the request, later, naming another thread", false],
			["a refusal, in the window, on the dispatched turn", false],
			["a refusal, later, on the dispatched turn", false],
			["a refusal on its turn, of another session", false],
		] as const;
		for (const dispatch of ["t"] as const)
			for (const acceptanceFirst of [false, true]) {
				const written: WrittenV0[] = [];
				const expected: boolean[] = [];
				for (const [i, [companion, unrelated]] of companions.entries()) {
					const id = `c${i}`;
					const accept = r6Record({ kind: "accept", at: 4_100, instance: "a", id, turn: "u" });
					const other: WrittenV0[] = [];
					const request = (at: number, turn: string, instance = "a") =>
						r6Record({ kind: "requested", at, instance, id, turn });
					if (companion === "its own request, later, on its turn") other.push(request(4_050, "u"));
					if (companion === "a refusal of it, later, on its turn")
						other.push(r6Record({ kind: "refuse", at: 4_090, instance: "a", id, turn: "u" }));
					if (companion === "a request of the same id on another instance") other.push(request(2_500, "t", "b"));
					if (companion === "the request, in the window, on the dispatched turn") other.push(request(2_500, "t"));
					if (companion === "the request, before the window, on the dispatched turn")
						other.push(request(1_500, "t"));
					if (companion === "the request, later, naming another thread") {
						const q = request(4_050, "u");
						other.push({ ...q, payload: { ...q.payload, requestThreadId: FOREIGN_THREAD } });
					}
					if (companion === "a refusal, in the window, on the dispatched turn")
						other.push(r6Record({ kind: "refuse", at: 3_000, instance: "a", id, turn: "t" }));
					if (companion === "a refusal, later, on the dispatched turn")
						other.push(r6Record({ kind: "refuse", at: 4_200, instance: "a", id, turn: "t" }));
					if (companion === "a refusal on its turn, of another session") {
						const x = r6Record({ kind: "refuse", at: 4_090, instance: "a", id, turn: "u" });
						other.push({ ...x, eventThread: FOREIGN_THREAD });
					}
					written.push(...(acceptanceFirst ? [accept, ...other] : [...other, accept]));
					// 001B-R7 (contract 4): a refusal of the same exchange conflicts with the acceptance in outcome, and a request
					// appended after a resolution of it contradicts the writer's order; either leaves it unresolved. Before R7 both
					// were proven unrelated.
					expected.push(
						unrelated &&
							companion !== "a refusal of it, later, on its turn" &&
							!(acceptanceFirst && companion === "its own request, later, on its turn"),
					);
				}
				const { r, gaps, ids } = readWritten(written, "local", dispatch);
				checkWitnesses(written, dispatch, r, gaps, `conflict grid ${acceptanceFirst}`, undefined, ids, "local");
				for (const [i, [companion]] of companions.entries()) {
					const w = r.interpretation.acceptanceWitnesses.find((x) => x.requestId === `c${i}`);
					const what = `${companion}, acceptance first ${acceptanceFirst}`;
					expect(w, what).toMatchObject(
						expected[i] ? { disposition: "excluded", exclusion: "proven-unrelated" } : { exclusion: null },
					);
					const d = written.find((x) => claims(x) && x.payload.requestId === `c${i}`) as WrittenV0;
					expect(provenUnrelated(d, written, dispatch), what).toBe(expected[i]);
					stats.conflictGrid += 1;
				}
			}
		expect(stats.conflictGrid).toBe(2 * 10);
	});

	it("exhaustively (F03): a request joins exactly when its id is one the parser encodes from an id the RPC client admits", () => {
		const encode = (id: string | number, sequence?: number) =>
			parseCodexServerRequestV0({
				request: {
					instanceId: "i",
					id,
					method: "item/commandExecution/requestApproval",
					params: { threadId: FAKE_THREAD, turnId: "t" },
				},
				source: "codex",
				sessionKey: "s",
				...(sequence === undefined ? {} : { sequence }),
			}).requestId;
		const admitted: string[] = [];
		for (const raw of [
			"x",
			"x".repeat(236),
			"x".repeat(237),
			"x".repeat(238),
			"x".repeat(256),
			"a\nb",
			" a ",
			"a:7",
			0,
			-7,
			Number.MAX_SAFE_INTEGER,
		])
			for (const sequence of [undefined, 1, 10, Number.MAX_SAFE_INTEGER]) admitted.push(encode(raw, sequence));
		const refused = [
			"codex-req:string:",
			`codex-req:string:${"x".repeat(257)}`,
			`codex-req:string:${"x".repeat(257)}:1`,
			`codex-req:string:${"x".repeat(256)}:0`,
			"codex-req:number:",
			"codex-req:number:00",
			"codex-req:number:-0",
			"codex-req:number:+1",
			"codex-req:number:1e3",
			"codex-req:number:9007199254740992",
			"codex-req:number:1:0",
			"codex-req:number:1:-1",
			"codex-req:number:1:9007199254740992",
			"codex-req:object:1",
			"codex-req:",
			"",
			" r",
			"r\n",
			"x".repeat(257),
		];
		// 001B-R7: every admitted id in one store, and each refused one in a store of its own: an unusable request id tells no
		// request of its instance apart, so under the contract one such record beside the others would contest every one of them.
		const pairOf = (id: string) => [
			r6Record({ kind: "requested", at: 2_500, instance: "a", id, turn: "t" }),
			r6Record({ kind: "accept", at: 3_000, instance: "a", id, turn: "t" }),
		];
		const stores = [admitted.flatMap(pairOf), ...refused.map(pairOf)];
		const dispositions: (string | undefined)[] = [];
		for (const [n, unordered] of stores.entries()) {
			const written = [
				...unordered.filter((w) => w.kind === "requested"),
				...unordered.filter((w) => w.kind === "resolved"),
			];
			const { r, gaps, ids } = readWritten(written, "local", "t");
			checkWitnesses(written, "t", r, gaps, `request id grid ${n}`, undefined, ids, "local");
			dispositions.push(...r.interpretation.acceptanceWitnesses.map((w) => w.disposition));
		}
		const all = [...admitted, ...refused];
		expect(dispositions).toHaveLength(all.length);
		for (const [i, id] of all.entries()) {
			const joins = i < admitted.length;
			expect(requestIdUsable(id), JSON.stringify(id)).toBe(joins);
			// 001B-R7: an id no writer encodes is no record its writer wrote: unreadable (R6: uncertain).
			expect(dispositions[i], JSON.stringify(id)).toBe(joins ? "established" : "unreadable");
			stats.requestIdGrid += 1;
		}
		expect(stats.requestIdGrid).toBe(11 * 4 + refused.length);
	});

	it("is not vacuous: every disposition and reason, every way an exclusion is refused, and shuffled orders are reached", () => {
		if (process.env.ENDO_R6_STATS !== undefined)
			writeFileSync(
				process.env.ENDO_R6_STATS,
				`${JSON.stringify({ seeds: R6_SEEDS, casesPerSeed: R6_CASES_PER_SEED, ...stats })}\n`,
			);
		expect(stats.cases).toBe(R6_SEEDS.length * R6_CASES_PER_SEED);
		for (const d of ["established", "disputed", "unreadable", "uncertain", "excluded"])
			expect(stats.witness.byDisposition[d] ?? 0, d).toBeGreaterThan(0);
		for (const e of EXCLUSIONS) expect(stats.witness.byExclusion[e] ?? 0, e).toBeGreaterThan(0);
		for (const why of ["uniqueness", "source", "fields", "order", "chronology"])
			expect(stats.earlierRejected[why] ?? 0, why).toBeGreaterThan(0);
		expect(stats.conflictsKept).toBeGreaterThan(0);
		expect(stats.shuffled).toBeGreaterThan(0);
		expect(stats.reordered).toBeGreaterThan(0);
		expect(stats.writerRequestIds).toBeGreaterThan(0);
		expect(stats.witness.historiesWithMixedClaims).toBeGreaterThan(0);
	});
});

// ---- the outcome contract ------------------------------------------------------------------------------------------------------------

describe("REVIEW-PILOT-001B-R4: the transport outcome contract, over every combination of its fields", () => {
	it("matches the writers' table exactly, and admits every outcome the writers produce", () => {
		const base = {
			schemaVersion: ENDO_DEVELOP_ADAPTER_OUTCOME_SCHEMA_V0,
			attemptId: "a",
			authorizationId: "z",
			recordedAtMs: 1,
			instanceId: "i",
			consequenceObserved: false,
			recordedBy: "controller",
		} as const;
		let n = 0;
		for (const harness of ["codex", "pi"] as const)
			for (const status of ["accepted", "refused", "unknown"] as const)
				for (const disposition of [
					null,
					"turn-started",
					"steered",
					"interrupt-accepted",
					"started",
					"queued",
					"aborted-acknowledged",
				] as const)
					for (const turnId of [null, "t"] as const)
						for (const receiptId of [null, "receipt"] as const)
							for (const refusalCode of [null, "stale-attachment"] as const)
								for (const reason of [null, "why"] as const) {
									n += 1;
									const o = {
										...base,
										harnessFamily: harness,
										source: harness === "codex" ? "codex-live" : "pi-live",
										sessionKey: `${harness}-live:persistent:x`,
										status,
										disposition,
										turnId,
										receiptId,
										refusalCode,
										reason,
									} as Parameters<typeof endoAdapterOutcomeContractV0>[0];
									// The generic writer (dispatchEndoAssignmentAttemptV0).
									const generic =
										status === "accepted"
											? disposition !== null && refusalCode === null && reason === null
											: status === "refused"
												? turnId === null &&
													disposition === null &&
													receiptId === null &&
													refusalCode !== null
												: turnId === null &&
													disposition === null &&
													receiptId === null &&
													refusalCode === null;
									// The Codex adapter: a prompt starts a turn and names it; a steer and an interrupt name the turn they act
									// on; none has a receipt.
									const codexAccepted =
										receiptId === null &&
										turnId !== null &&
										(disposition === "turn-started" ||
											disposition === "steered" ||
											disposition === "interrupt-accepted");
									const consistent =
										generic && (harness !== "codex" || status !== "accepted" || codexAccepted);
									expect(endoAdapterOutcomeContractV0(o), JSON.stringify(o)).toEqual({
										consistent,
										startsTurn:
											consistent &&
											harness === "codex" &&
											status === "accepted" &&
											disposition === "turn-started",
									});
								}
		expect(n).toBe(672);
	});
});

// ---- 001B-R8: the oracle checks each witness's meaning (Astra's R7 audit: oracle probes, R7-1 and R7-2) -----------------------------
//
// Astra corrupted witnesses the reader had produced correctly, and found the oracle accepted a made-up reason, an erased conflict and a
// fabricated association, and a cause it never checked. Each corruption below must now be rejected, and the uncorrupted reading
// accepted. The identity and session grids restate R7-1 and R7-2 for the oracle's own domain.

describe("REVIEW-PILOT-001B-R8: the oracle rejects a witness whose meaning is wrong, and accepts the reading when it is right", () => {
	const P = {
		instanceId: "a",
		requestId: "r",
		turnId: "t",
		threadId: FAKE_THREAD,
		requestThreadId: FAKE_THREAD,
		nativeMethod: "item/commandExecution/requestApproval",
		approvalKind: "command-execution",
		itemId: "i",
	};
	const request = (atMs: number, o: WrittenV0["payload"] = {}): WrittenV0 => ({
		kind: "requested",
		atMs,
		source: "runtime-fact",
		payload: { ...P, proposesBroadening: false, ...o },
		eventThread: FAKE_THREAD,
		eventTurn: typeof o.turnId === "string" || o.turnId === null ? o.turnId : "t",
	});
	const accept = (atMs: number, o: WrittenV0["payload"] = {}): WrittenV0 => ({
		kind: "resolved",
		atMs,
		source: "authority-decision",
		payload: { ...P, scope: "once", resolution: "accepted", reply: "sent", ...o },
		eventThread: FAKE_THREAD,
		eventTurn: typeof o.turnId === "string" || o.turnId === null ? o.turnId : "t",
	});
	const refuse = (atMs: number): WrittenV0 => ({
		kind: "resolved",
		atMs,
		source: "authority-decision",
		payload: { ...P, resolution: "declined", code: "reviewer-session-refused", reply: "sent" },
		eventThread: FAKE_THREAD,
		eventTurn: "t",
	});
	type ReadV0 = ReturnType<typeof readWritten>;
	const check = (written: WrittenV0[], read: ReadV0, label: string, auth: AuthV = "local") =>
		checkWitnesses(written, "t", read.r, read.gaps, label, undefined, read.ids, auth);
	const rejects = (label: string, written: WrittenV0[], corrupt: (r: ReadV0["r"], gaps: string[]) => void) => {
		const read = readWritten(written, "local", "t");
		check(written, read, `${label} (uncorrupted)`);
		corrupt(read.r, read.gaps as string[]);
		expect(() => check(written, read, label), `the oracle accepts a corrupted witness: ${label}`).toThrow();
	};
	const first = (r: ReadV0["r"]) =>
		r.interpretation.acceptanceWitnesses[0] as ReadV0["r"]["interpretation"]["acceptanceWitnesses"][number];

	it("a fabricated or swapped record, a made-up reason, an erased conflict, a wrong match, proof or owner", () => {
		rejects("fabricated record", [request(2_500), accept(3_000)], (r) => {
			first(r).record = "endo.event.fabricated";
		});
		rejects("swapped records", [request(2_500), accept(3_000), accept(3_000)], (r) => {
			const [a, b] = r.interpretation.acceptanceWitnesses;
			if (a === undefined || b === undefined) throw new Error("two claims expected");
			[a.record, b.record] = [b.record, a.record];
		});
		rejects("made-up reason", [request(2_500), accept(2_100)], (r) => {
			first(r).reasons = ["ambiguous-request"];
		});
		rejects("an added reason", [request(2_500), accept(2_100)], (r) => {
			first(r).reasons = [...first(r).reasons, "lossy"];
		});
		rejects("erased conflict", [request(2_500), accept(3_000), refuse(3_000)], (r) => {
			first(r).reasons = [];
		});
		rejects("fabricated association", [request(2_500), accept(3_000)], (r) => {
			first(r).associations = [{ stream: "attachment", position: 33 }];
		});
		rejects("removed association", [request(2_500), accept(3_000)], (r) => {
			first(r).associations = [];
		});
		rejects("association on an unresolved claim", [accept(3_000)], (r) => {
			first(r).associations = [{ stream: "legacy", position: 1 }];
		});
		rejects("false proof", [request(1_500), accept(3_000)], (r) => {
			first(r).exclusion = "proven-unrelated";
		});
		rejects("wrong owner", [request(2_500), accept(3_000)], (r) => {
			first(r).attribution = "none";
		});
	});

	it("an unsupported exclusion made to balance, and a cause that is not true of the kept record", () => {
		rejects("unsupported exclusion", [accept(3_000)], (r, gaps) => {
			const i = r.interpretation;
			const w = first(r);
			i.acceptanceAccount[w.disposition as "uncertain"] -= 1;
			i.acceptanceAccount.excluded += 1;
			w.disposition = "excluded";
			w.exclusion = "earlier-exchange";
			i.decisionAccount.standalone -= 1;
			i.decisionAccount.beforeWindow += 1;
			i.unmatchedDecisions = [];
			i.state = "complete";
			gaps.length = 0;
		});
		for (const cause of [
			"ambiguous",
			"identity-unusable",
			"identity-conflict",
			"request-not-listed",
			"exclusion-unsupported",
		] as const)
			rejects(`a no-request decision given cause ${cause}`, [accept(3_000)], (r) => {
				const [kept] = r.interpretation.unmatchedDecisions;
				if (kept === undefined) throw new Error("a kept decision expected");
				expect(kept.cause).toBe("no-request");
				kept.cause = cause;
			});
	});

	it("a malformed companion request: the acceptance it challenges is disputed (Astra: bare-id)", () => {
		const written = [request(1_500), request(1_500, { requestId: String.fromCharCode(0xd800) }), accept(3_000)];
		const read = readWritten(written, "local", "t");
		check(written, read, "bare-id companion");
		expect(read.r.interpretation.acceptanceWitnesses).toMatchObject([{ disposition: "disputed", exclusion: null }]);
	});

	it("a historical null-turn exchange whose string id body is over 256 units is unreadable, and the oracle agrees (Astra: legacy-seq)", () => {
		const id = `codex-req:string:${"x".repeat(256)}:1`;
		const q = request(1_500, { requestId: id, turnId: null });
		const d = accept(3_000, { requestId: id, turnId: null });
		delete q.payload.requestThreadId;
		delete d.payload.requestThreadId;
		delete d.payload.reply;
		const read = readWritten([q, d], "local", "t");
		check([q, d], read, "legacy-seq");
		expect(read.r.interpretation.acceptanceWitnesses).toMatchObject([{ disposition: "unreadable" }]);
	});

	it("exhaustively (R8, R7-1): a lone surrogate in an id outside the RPC encoding joins nothing and excludes nothing", () => {
		const HIGH = String.fromCharCode(0xd800);
		const LOW = String.fromCharCode(0xdc00);
		const ids = [HIGH, LOW, `a${HIGH}b`, `codex-req:string:${HIGH}`, `x${String.fromCodePoint(0x1f600)}`];
		let seen = 0;
		for (const id of ids)
			for (const [what, written] of [
				["pair before the window", [request(1_500, { requestId: id }), accept(3_000, { requestId: id })]],
				["pair in the window", [request(2_500, { requestId: id }), accept(3_000, { requestId: id })]],
				["companion", [request(1_500), request(1_500, { requestId: id }), accept(3_000)]],
				["companion after", [request(1_500), accept(3_000), request(3_500, { requestId: id })]],
			] as const) {
				const read = readWritten([...written], "local", "t");
				check([...written], read, `R8 identity grid ${JSON.stringify(id)} ${what}`);
				seen += read.r.interpretation.acceptanceWitnesses.length;
			}
		expect(seen).toBe(ids.length * 4);
	});

	it("exhaustively (R8, R7-2): under an invalid session nothing is established or excluded, and nothing is this turn's", () => {
		for (const [what, written] of [
			["exchange in the window", [request(2_500), accept(3_000)]],
			["earlier exchange", [request(1_500), accept(2_500)]],
			["before the window", [request(1_200), accept(1_500)]],
			["later, another turn", [request(4_500, { turnId: "u" }), accept(4_600, { turnId: "u" })]],
			["later, another instance", [accept(4_600, { instanceId: "b" })]],
			["alone in the window", [accept(3_000)]],
		] as const) {
			const read = readWritten([...written], "invalid", "t");
			check([...written], read, `R8 session grid: ${what}`, "invalid");
			for (const w of read.r.interpretation.acceptanceWitnesses) {
				expect(w.disposition, what).toBe("uncertain");
				expect(w.reasons, what).toContain("invalid-context");
			}
			expect(
				read.r.requests.map((q) => q.attribution),
				what,
			).not.toContain("this-turn");
		}
	});
});
