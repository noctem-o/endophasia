// The workbench reducer, as a pure function: the incremental transcript (a tool call folds into one row by its call id), the cursor that
// is what was RECEIVED (a failed page is read again, nothing is skipped), a new launch forgetting everything, an unpaired page
// dropping its grant, and an absent workbench.

import { describe, expect, it } from "vitest";
import {
	presentLiveWorkbenchSession,
	presentPairedSessionInformation,
} from "../studio-ui/src/model/develop-session.ts";
import {
	anyOpen,
	initialWorkbench,
	interventionWords,
	MAX_ITEMS,
	reduceWorkbench,
	runStripWords,
	shouldReadSessionInformation,
	stopInFlight,
	WorkbenchReadGeneration,
	type WorkbenchState,
} from "../studio-ui/src/model/workbench.ts";
import type {
	TranscriptItem,
	WorkbenchIntervention,
	WorkbenchReply,
	WorkbenchStatus,
	WorkbenchTranscript,
} from "../studio-ui/src/model/workbench-wire.ts";
import { readWorkbenchStatus } from "../studio-ui/src/model/workbench-wire.ts";
import { syntheticActivities, unknownDescriptor } from "./fixtures/private-activity.ts";

const LAUNCH = "0123456789abcdef";
const status = (over: Partial<WorkbenchStatus> = {}): WorkbenchStatus => ({
	schemaVersion: "endo.workbench-status.v0",
	launchId: LAUNCH,
	harness: "pi",
	connection: "connected",
	run: "idle",
	session: "endo.session.pi.x",
	attachment: "pi.default",
	offers: {
		prompt: { offered: true, reason: null },
		attempt: { offered: true, reason: null },
		steer: { offered: false, reason: "No run is open." },
		queue: { offered: false, reason: "No run is open." },
		stop: { offered: false, reason: "No run is open." },
	},
	paired: true,
	mode: { requested: "strict", effective: "strict", reason: null },
	protection: { state: "not-enforced", level: "none", mechanism: null, limitations: [] },
	sessionControl: {
		state: "none",
		holder: false,
		armed: false,
		grantId: null,
		operations: [],
		expiresAtMs: null,
		sendsLeft: null,
		workspaceRoot: null,
		ended: null,
	},
	command: null,
	interventions: [],
	transcript: { watermark: 0, firstSeq: 1 },
	...over,
});
const page = (items: TranscriptItem[], watermark: number, more = false): WorkbenchTranscript => ({
	schemaVersion: "endo.workbench-transcript.v3",
	descriptor: unknownDescriptor,
	launchId: LAUNCH,
	items,
	watermark,
	firstSeq: 1,
	evicted: 0,
	more,
	open: null,
	reasoning: { relay: "relayed", reason: null },
});
const at = new Date(0);
const msg = (seq: number, text = `m${seq}`): TranscriptItem => ({
	seq,
	kind: "message",
	role: "user",
	parts: [{ kind: "text", text, truncated: false }],
	truncated: false,
	partsDropped: 0,
	stopReason: null,
	from: null,
});
const tool = (
	seq: number,
	callId: string | null,
	s: "running" | "completed" | "failed",
	occurrence = seq,
): TranscriptItem => ({
	seq,
	kind: "tool",
	source: "pi-live",
	turn: null,
	category: "file-read",
	occurrence,
	callId,
	name: "read",
	status: s,
	fields: [],
});
const run = (n: number, from: number): TranscriptItem[] => Array.from({ length: n }, (_, i) => msg(from + i));

const withStatus = (): WorkbenchState => ({
	...reduceWorkbench(initialWorkbench(), { type: "reply", reply: { kind: "status", record: status() }, at }),
	grant: "g".repeat(43),
});
const give = (s: WorkbenchState, t: WorkbenchTranscript) =>
	reduceWorkbench(s, { type: "reply", reply: { kind: "transcript", record: t }, at });

describe("paired session information", () => {
	const information: NonNullable<WorkbenchStatus["sessionInformation"]> = {
		configuration: {
			runtimeVersion: "1.9.0",
			piState: {
				reportedAtMs: 10,
				modelId: "fixture-id",
				displayName: "Fixture name",
				effort: "low",
				effortReportedAtMs: 11,
			},
		},
		resources: {
			lastMessage: {
				reportedAtMs: 12,
				usage: {
					inputTokens: 0,
					outputTokens: 5,
					cachedInputTokens: null,
					cacheWriteTokens: 0,
					reasoningTokens: null,
					totalTokens: 5,
					costUsd: 0,
				},
			},
		},
		authority: { promptAdmitted: true },
	};

	it("keeps Pi per-message usage and reported zero separate from missing turn, cumulative, and context meters", () => {
		const record = readWorkbenchStatus(status({ sessionInformation: information }));
		expect(record).not.toBeNull();
		const state = reduceWorkbench(withStatus(), { type: "reply", at, reply: { kind: "status", record: record! } });
		expect(presentPairedSessionInformation(state, true)).toMatchObject({
			standing: "live",
			configuration: { model: "fixture-id", displayName: "Fixture name", effort: "low", effortAtMs: 11 },
			resources: {
				context: { used: null, capacity: null, utilization: null },
				lastMessage: { reportedAtMs: 12, usage: { inputTokens: 0, cachedInputTokens: null, costUsd: 0 } },
				lastTurn: null,
				cumulative: null,
				run: "idle",
			},
			authority: { mode: "strict", grant: null, promptAdmitted: true, nativeAdvertised: null },
		});
		expect(presentPairedSessionInformation(state, false).standing).toBe("unavailable");
		expect(presentPairedSessionInformation({ ...state, grant: null }, true).standing).toBe("unavailable");
	});

	it("separates initial acquisition, unsupported detail, and loss of pairing with Follow off", () => {
		const paired = { ...withStatus(), follow: false };
		expect(shouldReadSessionInformation(paired)).toBe(true);
		expect(presentPairedSessionInformation(paired, true)).toMatchObject({ standing: "unrequested" });
		const acquiring = reduceWorkbench(paired, { type: "information-started" });
		expect(presentPairedSessionInformation(acquiring, true)).toMatchObject({ standing: "acquiring" });
		const unsupported = reduceWorkbench(acquiring, {
			type: "reply",
			at,
			statusRead: true,
			informationRead: true,
			reply: { kind: "status", record: status() },
		});
		expect(presentPairedSessionInformation(unsupported, true)).toMatchObject({ standing: "unsupported" });
		const ordinary = reduceWorkbench(unsupported, { type: "reply", at, reply: { kind: "status", record: status() } });
		expect(shouldReadSessionInformation(ordinary)).toBe(false);
		const disconnected = reduceWorkbench(ordinary, {
			type: "reply",
			at,
			reply: { kind: "status", record: status({ connection: "disconnected", paired: false }) },
		});
		expect(presentPairedSessionInformation(disconnected, true)).toMatchObject({ standing: "unavailable" });
		expect(disconnected.information).toBe("unrequested");
		expect(disconnected.follow).toBe(false);
	});

	it("fails closed on malformed, disconnected, or unpaired information and does not label history live", () => {
		const bad = structuredClone(information);
		const message = bad.resources.lastMessage!;
		message.usage.totalTokens = -1;
		expect(readWorkbenchStatus(status({ sessionInformation: bad }))).toBeNull();
		expect(readWorkbenchStatus(status({ paired: false, sessionInformation: information }))).toBeNull();
		expect(readWorkbenchStatus(status({ connection: "disconnected", sessionInformation: information }))).toBeNull();
		const previous = { ...withStatus(), status: status({ sessionInformation: information }) };
		const failed = reduceWorkbench(previous, {
			type: "reply",
			at,
			statusRead: true,
			reply: { kind: "failure", status: 200, code: "", message: "Malformed status", retrySeconds: null },
		});
		expect(presentPairedSessionInformation(failed, true)).toMatchObject({ standing: "unavailable" });
	});

	it("rejects a delayed status from before a same-session target replacement", () => {
		const original = status({ target: "a".repeat(64), sessionInformation: information });
		const state = { ...withStatus(), status: original };
		const generation = new WorkbenchReadGeneration();
		const delayed = generation.beginRead();
		const replacement = { kind: "status", record: status({ target: "b".repeat(64), paired: false }) } as const;
		expect(generation.accept(generation.beginRead(), state, replacement)).toBe(true);
		const next = reduceWorkbench(state, { type: "reply", at, reply: replacement });
		expect(generation.accept(delayed, next, { kind: "status", record: original })).toBe(false);
		expect(next.grant).toBeNull();
		expect(presentPairedSessionInformation(next, true).standing).toBe("unavailable");
	});
});

describe("the transcript is incremental", () => {
	it("folds a provider's file-change report into its own occurrence and never into a tool call that shares the numbers", () => {
		const [started, completed] = syntheticActivities as [TranscriptItem, TranscriptItem];
		let s = give(withStatus(), page([started], 1));
		s = give(s, page([completed], 2));
		expect(s.items).toEqual([
			{
				...started,
				status: "completed",
				fields: [
					{ label: "Path", state: "reported", text: "README.md" },
					{ label: "Edits", state: "counted", text: "2" },
				],
			},
		]);
		// A tool end that names occurrence 1 is a different observation type: it does not complete the file change.
		const stray = {
			...tool(3, "fc_fixture", "completed", 1),
			source: "synthetic-codex",
			turn: 1,
			category: "file-change",
		} as TranscriptItem;
		const after = give(give(withStatus(), page([started], 1)), page([stray], 3));
		expect(after.items.map((i) => [i.kind, i.seq])).toEqual([
			["file-change", 1],
			["tool", 3],
		]);
		// A lone report with no native reference is its own row, and its status is the provider's, never a lifecycle we made up.
		const lone = syntheticActivities[6]!;
		expect(give(withStatus(), page([lone], 7)).items).toEqual([lone]);
	});
	it("keeps both invocations when a completed native ID is reused on a later page", () => {
		let s = give(withStatus(), page([tool(1, "c1", "running"), tool(2, "c1", "completed", 1)], 4, true));
		s = give(s, page([tool(3, "c1", "running"), tool(4, "c1", "failed", 3)], 4));
		expect(s.items.map((i) => [i.seq, i.kind === "tool" && i.status])).toEqual([
			[1, "completed"],
			[3, "failed"],
		]);
	});
	it("updates a running tool call in place when its outcome arrives as a new item, by the same cursor", () => {
		let s = give(withStatus(), page([msg(1), tool(2, "c1", "running")], 2));
		expect(s.items.map((i) => i.kind === "tool" && i.status)).toEqual([false, "running"]);
		s = give(s, page([tool(3, "c1", "failed", 2)], 3));
		expect(s.items).toHaveLength(2);
		expect(s.items[1]).toMatchObject({ kind: "tool", callId: "c1", status: "failed" });
		expect(s.watermark).toBe(3);
		s = give(s, page([tool(4, "orphan", "completed")], 4));
		expect(s.items).toHaveLength(3);
		expect(give(s, page([msg(1)], 4)).items).toHaveLength(3);
	});

	it("does not regress a finished call on duplicates, late starts or missing IDs", () => {
		const s = give(
			withStatus(),
			page(
				[
					tool(1, "a", "running"),
					tool(2, "b", "completed"),
					tool(3, "a", "failed", 1),
					tool(4, "b", "running"),
					tool(5, "a", "completed"),
					tool(6, null, "running"),
					tool(7, null, "completed"),
				],
				7,
			),
		);
		expect(s.items.map((i) => [i.seq, i.kind === "tool" && i.status])).toEqual([
			[1, "failed"],
			[2, "completed"],
			[4, "running"],
			[5, "completed"],
			[6, "running"],
			[7, "completed"],
		]);
		const unpaired = reduceWorkbench(s, { type: "unpair" });
		expect(unpaired.items).toEqual([]);
		expect(give(unpaired, page([tool(8, "late", "completed")], 8))).toBe(unpaired);
	});

	it("keeps the cursor at what was received while pages remain, so a failed later page is read again", () => {
		let s = give(withStatus(), page(run(200, 1), 300, true));
		expect(s.watermark).toBe(200); // 300 exist, 200 arrived: the cursor is 200, not 300
		s = give(s, page(run(100, 201), 300, false));
		expect(s.watermark).toBe(300);
		expect(s.items.map((i) => i.seq)).toEqual(Array.from({ length: 300 }, (_, i) => i + 1));
	});

	it("holds at most the display bound, newest kept", () => {
		let s = give(withStatus(), page(run(200, 1), 600, true));
		s = give(s, page(run(200, 201), 600, true));
		s = give(s, page(run(200, 401), 600, false));
		expect(s.items).toHaveLength(MAX_ITEMS);
		expect(s.items.at(-1)!.seq).toBe(600);
	});

	it("retains folded rows refreshed by newer evidence while still evicting genuinely old unrefreshed rows", () => {
		let s = give(withStatus(), page([tool(1, "stale", "completed"), tool(2, "live", "running")], 2));
		// 399 messages fill up to 401 items, then seq 402 refreshes `live` (occurrence 2 -> completed).
		s = give(s, page(run(200, 3), 402, true));
		s = give(s, page([...run(199, 203), tool(402, "live", "completed", 2)], 402, false));
		expect(s.items).toHaveLength(MAX_ITEMS);
		expect(s.trimmed).toBe(1);
		// `stale` (evidence seq 1) was evicted; `live` (displayed at seq 2, refreshed at seq 402) is kept!
		expect(s.items[0]).toMatchObject({ kind: "tool", seq: 2, callId: "live", status: "completed" });
		expect(s.items.some((i) => i.kind === "tool" && i.callId === "stale")).toBe(false);
		expect(s.itemEvidenceSeq).toEqual({ 2: 402 });
	});
});

describe("launch, pairing and availability", () => {
	const freshGrant = { kind: "grant", record: { grant: "n".repeat(43), expiresAtMs: 1000 } } as const;
	function deferredPage(initial = withStatus()) {
		let state = initial;
		const gate = new WorkbenchReadGeneration();
		return {
			get state() {
				return state;
			},
			issue(pair = false) {
				const ticket = pair ? gate.beginPair() : gate.beginRead();
				let resolve!: (reply: WorkbenchReply) => void;
				const done = new Promise<WorkbenchReply>((r) => {
					resolve = r;
				}).then((reply) => {
					if (gate.accept(ticket, state, reply)) state = reduceWorkbench(state, { type: "reply", reply, at });
				});
				return async (reply: WorkbenchReply) => {
					resolve(reply);
					await done;
				};
			},
		};
	}
	it.each([true, false])("preserves the new pairing when the older status settles first: %s", async (statusFirst) => {
		const app = deferredPage();
		const read = app.issue(),
			pair = app.issue(true);
		const denied: WorkbenchReply = { kind: "status", record: status({ paired: false }) };
		if (statusFirst) {
			await read(denied);
			await pair(freshGrant);
		} else {
			await pair(freshGrant);
			await read(denied);
		}
		expect(app.state.grant).toBe(freshGrant.record.grant);
	});
	it.each([
		["unpaired", { kind: "status", record: status({ paired: false }) }],
		["disconnected", { kind: "status", record: status({ connection: "disconnected" }) }],
		["launch replaced", { kind: "status", record: status({ launchId: "fedcba9876543210" }) }],
		["session replaced", { kind: "status", record: status({ session: "endo.session.pi.other" }) }],
		["absent", { kind: "absent" }],
		[
			"grant refused",
			{ kind: "failure", status: 401, code: "grant-required", message: "refused", retrySeconds: null },
		],
	] satisfies [string, WorkbenchReply][])(
		"rejects the pending pair after a newer read reports %s",
		async (_, loss) => {
			const app = deferredPage({ ...withStatus(), grant: null });
			const pair = app.issue(true),
				read = app.issue();
			await read(loss);
			await pair(freshGrant);
			expect(app.state.grant).toBeNull();
		},
	);
	it("does not let a superseded pairing reply replace the latest grant", async () => {
		const app = deferredPage();
		const first = app.issue(true),
			second = app.issue(true);
		await second(freshGrant);
		await first({ kind: "grant", record: { grant: "stale", expiresAtMs: 1000 } });
		expect(app.state.grant).toBe(freshGrant.record.grant);
	});
	it("ignores an earlier page and invalidates outstanding reads before re-pair or reconnect", () => {
		const held = give(withStatus(), page([msg(2)], 2));
		expect(give(held, page([msg(1)], 1))).toBe(held);
		for (const next of [
			status({ paired: false }),
			status({ connection: "disconnected" }),
			status({ session: "endo.session.pi.other" }),
			status({ launchId: "fedcba9876543210" }),
		]) {
			const gate = new WorkbenchReadGeneration();
			const pending = gate.beginRead();
			const reply = { kind: "status", record: next } as const;
			expect(gate.accept(pending, held, reply)).toBe(true);
			const cleared = reduceWorkbench(held, { type: "reply", reply, at });
			expect(cleared).toMatchObject({ grant: null, items: [], open: null });
			const grant = { kind: "grant", record: { grant: "r".repeat(43), expiresAtMs: 1000 } } as const;
			expect(gate.accept(gate.beginPair(), cleared, grant)).toBe(true);
			const repaired = reduceWorkbench(cleared, { type: "reply", reply: grant, at });
			expect(gate.accept(pending, repaired, { kind: "transcript", record: page([msg(2)], 2) })).toBe(false);
			expect(gate.accept(pending, repaired, grant)).toBe(false);
		}
	});
	it("forgets the grant, the text and the prompt when a different launch answers", () => {
		let s = give(withStatus(), page([msg(1, "private")], 1));
		expect(s.items).toHaveLength(1);
		s = reduceWorkbench(s, {
			type: "reply",
			reply: { kind: "status", record: status({ launchId: "fedcba9876543210" }) },
			at,
		});
		expect(s).toMatchObject({ launchId: "fedcba9876543210", grant: null, items: [], watermark: 0, command: null });
	});

	it("forgets the private text when the broker reports the session disconnected, but not when it merely cannot be reached", () => {
		const s = give(withStatus(), page([msg(1, "private")], 1));
		const down = reduceWorkbench(s, {
			type: "reply",
			reply: { kind: "failure", status: 0, code: "", message: "x", retrySeconds: null },
			at,
		});
		expect(down.items).toHaveLength(1); // unreachable is not ended: nothing is concluded, nothing cleared
		const gone = reduceWorkbench(s, {
			type: "reply",
			reply: { kind: "status", record: status({ connection: "disconnected", run: "unknown", paired: false }) },
			at,
		});
		expect(gone).toMatchObject({ items: [], watermark: 0, grant: null });
	});

	it("forgets everything private when the attachment closes, and takes no later reply", () => {
		const native = { requestId: "n1", summary: "PRIVATE native summary" };
		const acp = { pendingNativePermissions: [native], recentNativePermissions: [native] };
		const open = reduceWorkbench(give(withStatus(), page([msg(1, "PRIVATE message")], 1)), {
			type: "reply",
			reply: {
				kind: "status",
				record: status({
					harness: "acp",
					run: "active",
					acp: acp as unknown as NonNullable<WorkbenchStatus["acp"]>,
					command: { proposalId: "PRIVATE command" } as unknown as WorkbenchStatus["command"],
					interventions: [{ proposalId: "PRIVATE steer" } as unknown as WorkbenchIntervention],
				}),
			},
			at,
		});
		expect(JSON.stringify(open).match(/PRIVATE \w+/g)).not.toBeNull();
		const closed = reduceWorkbench(open, { type: "closed" });
		expect(JSON.stringify(closed).match(/PRIVATE \w+/g)).toBeNull();
		expect(closed).toMatchObject({ closed: true, grant: null, items: [], interventions: [], command: null });
		expect(anyOpen(closed)).toBe(false);
		// Its last status offered a prompt; a closed attachment offers nothing.
		expect(open.status?.offers.prompt.offered).toBe(true);
		for (const offer of Object.values(closed.status?.offers ?? {}))
			expect(offer).toEqual({ offered: false, reason: "This attachment closed." });
		// The registration is final: what was still on its way when it closed brings nothing back.
		for (const reply of [
			{ kind: "status", record: status() },
			{ kind: "failure", status: 503, code: "attachment-unavailable", message: "x", retrySeconds: null },
		] as const)
			expect(reduceWorkbench(closed, { type: "reply", reply, at })).toBe(closed);
	});

	it("keeps nothing of a closed attachment that an unpaired page would not be given", () => {
		const acp = {
			model: "claude-sonnet-4-6[1m]",
			sessionId: "PRIVATE session",
			lastStopReason: "end_turn",
			lastTurnFailure: { kind: "agent-refused", errorCode: -32603 },
			contextUsage: { used: 1, size: 2, cost: null },
			plan: { total: 1, pending: 1, inProgress: 0, completed: 0 },
			pendingNativePermissions: [],
			recentNativePermissions: [],
		} as unknown as NonNullable<WorkbenchStatus["acp"]>;
		const codex = {
			model: "gpt-6",
			threadId: "PRIVATE thread",
			activeTurnId: "PRIVATE turn",
			usage: { last: null, total: null, modelContextWindow: 1 },
			pendingNativeApprovals: [],
			recentNativeApprovals: [],
		} as unknown as NonNullable<WorkbenchStatus["codex"]>;
		const closed = reduceWorkbench(
			reduceWorkbench(withStatus(), {
				type: "reply",
				reply: { kind: "status", record: status({ acp, codex }) },
				at,
			}),
			{ type: "closed" },
		);
		expect(closed.status?.acp).toEqual({
			...acp,
			sessionId: null,
			lastTurnFailure: null,
			contextUsage: null,
			plan: null,
		});
		expect(closed.status?.codex).toEqual({ ...codex, threadId: null, activeTurnId: null, usage: null });
	});

	it("says closed for an attachment that ended, and unknown only for a broker that did not answer", () => {
		const reported = status({ run: "active" });
		expect(runStripWords(reported, true)).toBe(
			"connection unknown: the broker did not answer (last reported: connected · run active)",
		);
		for (const last of [reported, null])
			expect(runStripWords(last, true, true)).toBe("closed: no longer joined to this Studio");
		expect(presentLiveWorkbenchSession(reported, true).connection.state).toBe("unknown");
		const surface = presentLiveWorkbenchSession(reported, true, true);
		expect(surface.connection).toEqual({
			state: "disconnected",
			reason: "This attachment closed: it is no longer joined to this Studio.",
		});
		expect(surface.observation).toEqual({ mode: "unavailable", reason: surface.connection.reason });
		expect(surface.status).toEqual([]);
	});

	it("drops a grant the broker says is no longer the paired one, and ignores a transcript of another launch", () => {
		const s = withStatus();
		expect(s.grant).not.toBeNull();
		expect(
			reduceWorkbench(s, { type: "reply", reply: { kind: "status", record: status({ paired: false }) }, at }).grant,
		).toBeNull();
		expect(give(s, { ...page([msg(1)], 1), launchId: "ffffffffffffffff" }).items).toEqual([]);
	});

	it("takes a 401 on a grant-gated route as unpaired, a network failure as unreachable (not ended), and an absent server as absent", () => {
		const s = withStatus();
		const failure = (code: number, name: string) =>
			reduceWorkbench(s, {
				type: "reply",
				reply: { kind: "failure", status: code, code: name, message: "x", retrySeconds: null },
				at,
			});
		expect(failure(401, "grant-required").grant).toBeNull();
		const down = failure(0, "");
		expect(down.unreachable).toBe(true);
		expect(down.grant).not.toBeNull();
		expect(
			reduceWorkbench(down, { type: "reply", reply: { kind: "status", record: status() }, at }).unreachable,
		).toBe(false);
		expect(reduceWorkbench(s, { type: "reply", reply: { kind: "absent" }, at })).toMatchObject({
			availability: "absent",
			view: "recorded",
			grant: null,
		});
	});
});

const intervention = (over: Partial<WorkbenchIntervention> = {}): WorkbenchIntervention => ({
	proposalId: `endo.evidence.intervention.proposal.${"a".repeat(64)}`,
	operation: "stop",
	state: "awaiting-approval",
	approved: false,
	authorizedBy: null,
	reason: null,
	disposition: null,
	bytes: null,
	digestPrefix: "0123456789abcdef",
	expiresAtMs: 1,
	afterSeq: 0,
	runEnded: null,
	consumption: null,
	...over,
});

describe("interventions", () => {
	it("takes the broker's list from each status and merges a reply to a request by id, without duplicating it", () => {
		const first = intervention();
		let s = reduceWorkbench(withStatus(), { type: "reply", reply: { kind: "intervention", record: first }, at });
		expect(s.interventions).toEqual([first]);
		expect(anyOpen(s)).toBe(true);
		expect(stopInFlight(s)).toEqual(first);
		const sent = intervention({ state: "sent", approved: true });
		s = reduceWorkbench(s, { type: "reply", reply: { kind: "intervention", record: sent }, at });
		expect(s.interventions).toEqual([sent]);
		// A status is the broker's whole list: it replaces what the page held.
		s = reduceWorkbench(s, {
			type: "reply",
			reply: {
				kind: "status",
				record: status({ interventions: [intervention({ state: "accepted", approved: true })] }),
			},
			at,
		});
		expect(s.interventions.map((i) => i.state)).toEqual(["accepted"]);
		expect(anyOpen(s)).toBe(false);
		expect(stopInFlight(s)).toBeNull();
	});

	it("forgets interventions with a different launch, as it forgets the grant and the text", () => {
		let s = reduceWorkbench(withStatus(), {
			type: "reply",
			reply: { kind: "intervention", record: intervention() },
			at,
		});
		s = reduceWorkbench(s, {
			type: "reply",
			reply: { kind: "status", record: status({ launchId: "fedcba9876543210" }) },
			at,
		});
		expect(s.interventions).toEqual([]);
		expect(s.grant).toBeNull();
	});

	it("words each state for what is known: a reply is not use, a stop is not an immediate stop, a lost reply is unknown", () => {
		const say = (over: Partial<WorkbenchIntervention>) => interventionWords(intervention(over));
		expect(say({ state: "awaiting-approval" })).toContain("Waiting for you to approve it in the attached terminal");
		expect(say({ state: "sent" })).toContain("Pi answers a stop once the run is idle");
		expect(say({ operation: "steer", state: "accepted" })).toContain("not proof the message was used");
		expect(say({ state: "accepted" })).toBe("Pi acknowledged the stop request");
		expect(say({ state: "unknown" })).toContain("Outcome unknown");
		expect(say({ state: "unknown" })).not.toMatch(/not sent|refused/i);
		expect(say({ state: "refused", reason: "runtime-refused" })).toBe("Pi refused it");
		expect(say({ state: "refused", reason: "authorization-denied" })).toBe("Not sent");
		for (const word of ["stopped", "completed", "done", "delivered", "consumed"])
			for (const state of ["awaiting-approval", "dispatching", "sent", "accepted", "refused", "unknown"] as const)
				expect(say({ state }).toLowerCase(), `${state}:${word}`).not.toContain(word);
	});
});

describe("an evidence check, and a request a STOP cancelled", () => {
	const progress = { requests: 64, bytes: 64_000 };
	const accepted = (consumption: WorkbenchIntervention["consumption"]) =>
		intervention({ operation: "steer", state: "accepted", approved: true, bytes: 5, consumption });

	it("keeps the page reading while a check runs, and stops when it ends, whatever it found", () => {
		const running = reduceWorkbench(withStatus(), {
			type: "reply",
			reply: {
				kind: "status",
				record: status({ interventions: [accepted({ status: "checking", scanned: progress, total: 500 })] }),
			},
			at,
		});
		expect(anyOpen(running)).toBe(true);
		for (const done of [
			{ status: "incomplete", reason: "work limit", scanned: progress, total: 500, retryAtMs: 1 },
			{ status: "not-observed", reason: "no captured request carries the message" },
			{ status: "observed", exchange: 3, captureEvent: "endo.event.c3" },
		] as const) {
			const ended = reduceWorkbench(running, {
				type: "reply",
				reply: { kind: "status", record: status({ interventions: [accepted(done)] }) },
				at,
			});
			expect(anyOpen(ended)).toBe(false);
		}
	});

	it("accepts the new consumption shapes and the new reason, and refuses a malformed one whole", () => {
		const wire = (consumption: unknown, reason: unknown = null, state = "accepted") => ({
			...status({}),
			interventions: [{ ...accepted(null), state, reason, consumption }],
		});
		expect(readWorkbenchStatus(wire({ status: "checking", scanned: progress, total: 0 }))).not.toBeNull();
		expect(
			readWorkbenchStatus(
				wire({ status: "incomplete", reason: "limit", scanned: progress, total: 9, retryAtMs: 5 }),
			),
		).not.toBeNull();
		expect(readWorkbenchStatus(wire(null, "superseded-by-stop", "refused"))).not.toBeNull();
		for (const bad of [
			{ status: "incomplete", reason: "limit", scanned: progress, total: 9 }, // no retry time
			{ status: "incomplete", reason: "limit", scanned: { requests: -1, bytes: 0 }, total: 9, retryAtMs: 5 },
			{ status: "checking", scanned: progress },
			{ status: "checking", scanned: progress, total: 1, extra: true },
			{ status: "unknown" },
		])
			expect(readWorkbenchStatus(wire(bad)), JSON.stringify(bad)).toBeNull();
		expect(readWorkbenchStatus(wire(null, "invented-reason", "refused"))).toBeNull();
	});
});
