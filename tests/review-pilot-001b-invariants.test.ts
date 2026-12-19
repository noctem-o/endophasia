// ENDOPHASIA-REVIEW-PILOT-001B-R4: a bounded, deterministic property test of the native escalation evidence invariants (I1-I7 in
// docs/designs/review-pilot-001b-reviewer-authority.md), and an exhaustive table of the transport outcome contract.
//
// Every case writes synthetic Codex records into a fresh legacy store, through the store's own writer, and reads them with the
// production reader. The oracles below are written from the invariants and from the adapter's writers, not from the reader: where an
// oracle has to approximate the reader's join, it only ever permits less (an acceptance may be excluded), never demands a claim the
// invariants do not require. Passing is evidence over the cases explored, not a proof of the invariants.
//
// Seeds are fixed (SEEDS), so every run explores the same cases. Set ENDO_R4_STATS to a file path to have the domain's counts written.

import { createHash } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { buildCodexCanonicalEventV0, codexEndoSessionIdV0 } from "../adapters/codex/events.ts";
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
	| "accept-with-code";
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
function writeStore(records: readonly WrittenV0[]): string {
	const root = realpathSync(mkdtempSync(join(tmpdir(), "endo-001b-r4-")));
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
			store.ingest(
				buildCodexCanonicalEventV0({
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
				}),
			);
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
	const root = writeStore(records);
	const before = digest(root);
	const r = readEndoNativeEscalationRequestsV0({
		root,
		attachmentId: ATTACHMENT,
		instanceId: "a",
		turnId: s.dispatch,
		session: sessionOf(s.auth),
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
	return { r, gaps, root, before };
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
	k === "accept-with-code";
function decisionSelfContradicts(d: DecisionSpecV0): boolean {
	return d.eventSession !== "record" || d.run === "other" || (d.run === "absent" && d.turn !== null);
}
const claimsAcceptance = (d: DecisionSpecV0) =>
	d.kind === "accept" || d.kind === "notice-accepted" || d.kind === "accept-with-code";

/** A later record whose own coordinates prove it is not this dispatch's: another instance, or this one and another known turn. */
function provenUnrelatedLate(
	s: ScenarioV0,
	x: { at: number; instance: string | null; turn: string | null; run: string },
) {
	if (x.at <= TO) return false;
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
}

function check(s: ScenarioV0, label: string, stats: StatsV0, digestThis: boolean): void {
	const { r, gaps, root, before } = read(s);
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
				unmatchedDecisions: [...x.interpretation.unmatchedDecisions].map((u) => JSON.stringify(u)).sort(),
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
