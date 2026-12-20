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
type AuthV = "local" | "ambiguous" | "none";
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
	if (auth === "none") return null;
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

	// I4: the order decisions were recorded in changes nothing.
	if (s.decisions.length >= 2) {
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
		const signature = (k: DecisionKindV0) => k;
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
					// The writer-derived table: notices aside, one decision, or the same one twice, is that decision; records that
					// are not all one valid decision are disputed, or unreadable when none of them is valid.
					const nonNotice = [first, second].filter((k) => k !== "notice");
					const valid = nonNotice.filter((k) => !malformedKind(k));
					const distinct = new Set(nonNotice.map(signature));
					const expected =
						nonNotice.length === 0
							? "server-resolved-only"
							: valid.length === 0
								? distinct.size > 1
									? "disputed"
									: "decision-unreadable"
								: distinct.size > 1
									? "disputed"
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
			const records = specs.map((d, i) => ({
				...decisionRecord(s, d),
				payload: { ...decisionRecord(s, d).payload, requestId: `d${i}` },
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
				const excludable = d.at < FROM || provenUnrelatedLate({ ...s, dispatch }, d);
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
const usable = (v: unknown): v is string =>
	typeof v === "string" && v.length > 0 && v.length <= 256 && v.trim() === v && !UNSAFE_IDENTITY.test(v);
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
	if (p.resolution === "accepted")
		return !("code" in p) && (p.scope === "once" || p.scope === "session" || p.scope === "policy-amendment");
	return (p.resolution === "declined" || p.resolution === "cancelled") && typeof p.code === "string";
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
	return !written.some(
		(o) =>
			o !== w && sameRequest(o, w) && (o.kind === "requested" ? requestDisagrees(o, w) : mutuallyContradict(o, w)),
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
const verdictOf = (w: WrittenV0) =>
	JSON.stringify([writerValid(w), w.payload.resolution, w.payload.code, w.payload.reply, w.payload.scope]);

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
	stats?: WitnessStatsV0,
	ids?: readonly string[],
): void {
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
		if (x.disposition === "excluded") {
			// I8: the stated reason holds for this claim, on its own records.
			expect(x.exclusion, label).not.toBeNull();
			expect(justified(x.exclusion as ExclusionV0, d, written, dispatch), `I8 unjustified exclusion: ${label}`).toBe(
				true,
			);
			if (stats !== undefined && x.exclusion !== null)
				stats.byExclusion[x.exclusion] = (stats.byExclusion[x.exclusion] ?? 0) + 1;
			continue;
		}
		expect(x.exclusion, label).toBeNull();
		// A retained claim is said, and only an established one can leave the history complete.
		expect(gaps, `I3 retained claim not said: ${label}`).toContain("native-escalation-accepted");
		if (x.disposition === "uncertain") {
			const kept = interp.unmatchedDecisions.filter(
				(u) =>
					u.record === x.record &&
					u.occurrence.stream === x.occurrence.stream &&
					u.occurrence.position === x.occurrence.position,
			);
			expect(kept, `I3 uncertain claim not kept, once: ${label}`).toHaveLength(1);
			expect(kept[0], label).toMatchObject({ resolution: "accepted", requestId: x.requestId, at: x.at });
			expect(interp.state, label).toBe("incomplete");
			continue;
		}
		const row = x.row === null ? undefined : r.requests[x.row];
		expect(row, `I3 retained claim without its row: ${label}`).toBeDefined();
		if (row === undefined) continue;
		// 001B-R6: the row is this claim's request: its instance and id, and the attribution the witness states is the row's.
		expect(row.requestId, label).toBe(d.payload.requestId);
		expect(row.instanceId, label).toBe(stringOrNull(d.payload.instanceId));
		expect(x.attribution, label).toBe(row.attribution);
		expect(row.acceptanceClaimed, label).toBe(true);
		const others = resolutions.filter(
			(w, i) =>
				i !== x.ordinal &&
				w.payload.requestId === d.payload.requestId &&
				w.payload.instanceId === d.payload.instanceId,
		);
		if (x.disposition === "established") {
			// The operator's acceptance: a record its writer wrote, consistent in itself, on a row that says so.
			expect(row.resolution, label).toBe("operator-accepted");
			expect(writerValid(d) && writtenConsistent(d), `R4-4 established from an invalid record: ${label}`).toBe(true);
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
		} else if (x.disposition === "disputed") {
			expect(row.resolution, label).toBe("disputed");
			expect(interp.state, label).toBe("incomplete");
			// A dispute needs another record about the same request that differs in verdict or identity.
			expect(
				others.some((o) => !isNotice(o) && (verdictOf(o) !== verdictOf(d) || mutuallyContradict(o, d))) ||
					others.some((o) => mutuallyContradict(o, d)),
				`I4 dispute without a differing record: ${label}`,
			).toBe(true);
		} else {
			expect(x.disposition, label).toBe("unreadable");
			expect(row.resolution, label).toBe("decision-unreadable");
			expect(writerValid(d), `R4-4 unreadable from a valid record: ${label}`).toBe(false);
			expect(interp.state, label).toBe("incomplete");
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
	// 001B-R6: an acceptance kept on its own is an uncertain claim, and nothing else is.
	expect(count("uncertain"), `I3 uncertain claims are the acceptances kept: ${what}`).toBe(
		interp.unmatchedDecisions.filter((u) => u.resolution === "accepted").length,
	);
	const a = interp.decisionAccount;
	expect(count("established") + count("disputed") + count("unreadable"), what).toBeLessThanOrEqual(a.onListedRows);
	expect(count("uncertain"), what).toBeLessThanOrEqual(a.standalone);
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
				const written = [
					...s.requests.map((q) => r5RequestRecord(s, q)),
					...s.decisions.map((d) => r5DecisionRecord(s, d)),
				];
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
				checkWitnesses(written, s.dispatch, r, gaps, what, stats.witness, ids);
				// I4: the order the decisions were written in changes no claim's disposition.
				if (s.decisions.length >= 2) {
					const reversed = readWritten(
						[
							...s.requests.map((q) => r5RequestRecord(s, q)),
							...[...s.decisions].reverse().map((d) => r5DecisionRecord(s, d)),
						],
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
			checkWitnesses(written, dispatch, r, gaps, `exclusion grid ${dispatch}`, undefined, ids);
			const resolutions = written.filter((w) => w.kind === "resolved");
			for (const x of r.interpretation.acceptanceWitnesses) {
				const d = resolutions[x.ordinal] as WrittenV0;
				const excludable = EXCLUSIONS.some((reason) => justified(reason, d, written, dispatch));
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
						expected.push(conflict ? "disputed" : "operator-accepted");
					}
		const { r, gaps, ids } = readWritten(written, "local", "t");
		checkWitnesses(written, "t", r, gaps, "identity pair grid", undefined, ids);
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
				const valid =
					(scope === "once" || scope === "session" || scope === "policy-amendment") &&
					(reply === "absent" || reply === "sent" || reply === "not-sent");
				expected.push(valid ? "operator-accepted" : "decision-unreadable");
			}
		const { r, gaps, ids } = readWritten(written, "local", "t");
		checkWitnesses(written, "t", r, gaps, "metadata grid", undefined, ids);
		expect(r.requests.map((x) => x.resolution)).toEqual(expected);
		expect(r.requests.every((x) => x.acceptanceClaimed)).toBe(true);
		stats.metadataGrid += expected.length;
		expect(stats.metadataGrid).toBe(30);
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
				checkWitnesses(c.written, c.dispatch, r, gaps, what, stats.witness, ids);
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
				if (c.requestsFirst && decisions.length >= 2) {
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
						checkWitnesses(written, "t", r, gaps, what, undefined, ids);
						const expected =
							variant === "valid" &&
							first === "request" &&
							!interposed &&
							(twin === "none" || twin === "other-instance");
						expect(r.interpretation.acceptanceWitnesses, what).toMatchObject([
							expected
								? { disposition: "excluded", exclusion: "earlier-exchange" }
								: { disposition: "uncertain", exclusion: null },
						]);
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
					expected.push(unrelated);
				}
				const { r, gaps, ids } = readWritten(written, "local", dispatch);
				checkWitnesses(written, dispatch, r, gaps, `conflict grid ${acceptanceFirst}`, undefined, ids);
				for (const [i, [companion]] of companions.entries()) {
					const w = r.interpretation.acceptanceWitnesses.find((x) => x.requestId === `c${i}`);
					const what = `${companion}, acceptance first ${acceptanceFirst}`;
					expect(w, what).toMatchObject(
						expected[i]
							? { disposition: "excluded", exclusion: "proven-unrelated" }
							: { disposition: "uncertain" },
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
		const written: WrittenV0[] = [];
		const all = [...admitted, ...refused];
		for (const id of all) written.push(r6Record({ kind: "requested", at: 2_500, instance: "a", id, turn: "t" }));
		for (const id of all) written.push(r6Record({ kind: "accept", at: 3_000, instance: "a", id, turn: "t" }));
		const { r, gaps, ids } = readWritten(written, "local", "t");
		checkWitnesses(written, "t", r, gaps, "request id grid", undefined, ids);
		for (const [i, id] of all.entries()) {
			const joins = i < admitted.length;
			expect(requestIdUsable(id), JSON.stringify(id)).toBe(joins);
			const w = r.interpretation.acceptanceWitnesses[i];
			expect(w?.disposition, JSON.stringify(id)).toBe(joins ? "established" : "uncertain");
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
