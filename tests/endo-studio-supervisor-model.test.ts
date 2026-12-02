// The supervisor's model, without a browser: what a window holds, what state each attachment is in, and which decisions the review
// surface shows. Every assertion is about a fact the broker or the store reported — never about an inference from one.
import { describe, expect, it } from "vitest";
import type { CockpitStream } from "../cockpit/stream-contract.ts";
import {
	attachmentsOf,
	liveAttachment,
	recordingAttachments,
	reviewItems,
	reviewSummary,
	type Staged,
} from "../studio-ui/src/model/supervisor.ts";
import { initialWorkbench, type WorkbenchState } from "../studio-ui/src/model/workbench.ts";
import type {
	ExecutionProtection,
	SessionControl,
	WorkbenchCommand,
	WorkbenchIntervention,
	WorkbenchStatus,
} from "../studio-ui/src/model/workbench-wire.ts";
import { readWorkbenchInterrupt } from "../studio-ui/src/model/workbench-wire.ts";

const protection: ExecutionProtection = { state: "unknown", level: "none", mechanism: null, limitations: [] };

it("accepts a missing native guard target only as an unknown undelivered act", () => {
	const outcome = {
		schemaVersion: "endo.workbench-authority.v0",
		requestId: null,
		targetTurnId: null,
		state: "unknown",
		reason: "target-unavailable",
	};
	expect(readWorkbenchInterrupt(outcome)).toMatchObject(outcome);
	expect(readWorkbenchInterrupt({ ...outcome, state: "accepted" })).toBeNull();
});
const noControl: SessionControl = {
	state: "none",
	holder: false,
	armed: false,
	grantId: null,
	operations: [],
	expiresAtMs: null,
	sendsLeft: null,
	workspaceRoot: null,
	ended: null,
};

const command = (over: Partial<WorkbenchCommand> = {}): WorkbenchCommand => ({
	proposalId: `endo.evidence.workbench-prompt-${"a".repeat(32)}`,
	state: "awaiting-approval",
	approved: false,
	authorizedBy: null,
	reason: null,
	disposition: null,
	bytes: 21,
	digestPrefix: "0123456789abcdef",
	expiresAtMs: 1_800_000_000_000,
	attempt: null,
	...over,
});

const intervention = (over: Partial<WorkbenchIntervention> = {}): WorkbenchIntervention => ({
	proposalId: `endo.evidence.intervention.proposal.${"b".repeat(64)}`,
	operation: "stop",
	state: "awaiting-approval",
	approved: false,
	authorizedBy: null,
	reason: null,
	disposition: null,
	bytes: null,
	digestPrefix: "fedcba9876543210",
	expiresAtMs: 1_800_000_000_000,
	afterSeq: 4,
	runEnded: null,
	consumption: null,
	...over,
});

const status = (over: Partial<WorkbenchStatus> = {}): WorkbenchStatus => ({
	schemaVersion: "endo.workbench-status.v0",
	launchId: "0123456789abcdef",
	harness: "pi",
	connection: "connected",
	run: "idle",
	session: "endo.session.pi.fake-session-1",
	attachment: "pi.default",
	offers: {
		prompt: { offered: true, reason: null },
		attempt: { offered: true, reason: null },
		steer: { offered: false, reason: "no run is open" },
		queue: { offered: false, reason: "no run is open" },
		stop: { offered: false, reason: "no run is open" },
	},
	paired: true,
	mode: { requested: "everyday", effective: "strict", reason: "no boundary observed" },
	protection,
	sessionControl: noControl,
	command: null,
	interventions: [],
	transcript: { watermark: 4, firstSeq: 1 },
	...over,
});

// The page holds two copies of the broker's view — the last status, and the per-item state the reducer merges — and they agree
// after a read. The fixture keeps them in step, as the reducer does.
const live = (over: Partial<WorkbenchStatus> = {}, state: Partial<WorkbenchState> = {}): WorkbenchState => {
	const record = status(over);
	return {
		...initialWorkbench(),
		availability: "available",
		status: record,
		grant: "g",
		interventions: record.interventions,
		command: record.command,
		...state,
	};
};

const stream = (key: CockpitStream["key"], over: Partial<CockpitStream> = {}): CockpitStream => ({
	key,
	standing: "complete",
	localStanding: "complete",
	verification: "global",
	count: { kind: "exact", count: 39 },
	newestEventAtMs: 1_795_827_600_000,
	eventsDatedAfterRead: 0,
	findings: [],
	...over,
});

describe("what the window holds", () => {
	it("names the live attachment first, with what it runs under and the mode in effect", () => {
		const { attachments } = attachmentsOf(live(), [stream("attachment:pi.concurrent")]);
		expect(attachments.map((a) => a.name)).toEqual(["pi.default", "pi.concurrent"]);
		expect(attachments[0]).toMatchObject({
			kind: "live",
			harness: "pi",
			// The mode asked for is everyday and Strict is what is in effect: the rail says the second, never the first.
			mode: "strict",
			state: "idle",
		});
	});

	it("describes a closed recording as complete and recent, and never as stale", () => {
		const [recording] = recordingAttachments([
			stream("attachment:codex.c3", { standing: "complete", newestEventAtMs: 1_795_827_600_000 }),
		]);
		expect(recording.state).toBe("recorded");
		expect(recording.words).toContain("39 verified events");
		expect(recording.words).toContain("complete");
		expect(recording.words.toLowerCase()).not.toContain("stale");
	});

	it("says a recording verified only locally is local, without calling it complete", () => {
		const [recording] = recordingAttachments([
			stream("attachment:pi.concurrent", { verification: "local", localStanding: "torn-tail" }),
		]);
		expect(recording.words).toContain("local only: torn-tail");
	});

	it("reads a broker that did not answer as uncertain, never as ended", () => {
		const a = liveAttachment(live({}, { unreachable: true }));
		expect(a?.state).toBe("uncertain");
		expect(a?.words).toContain("not answering");
	});

	it("reports the harness as disconnected when it says so", () => {
		expect(liveAttachment(live({ connection: "disconnected" }))?.state).toBe("disconnected");
	});

	it("puts waiting on a person above running, because that is what the line is for", () => {
		const a = liveAttachment(live({ run: "active", command: command() }));
		expect(a?.state).toBe("waiting");
		expect(a?.pending).toMatchObject({ prompt: true, attempt: false, interventions: 0, native: 0, total: 1 });
	});

	it("distinguishes an accepted stop whose end has not been reported from an idle agent", () => {
		const a = liveAttachment(
			live({ run: "active", interventions: [intervention({ state: "accepted" })] }, { status: null }),
		);
		expect(a).toBeNull(); // no status, no attachment: the page knows nothing
		const b = liveAttachment(live({ run: "active", interventions: [intervention({ state: "accepted" })] }));
		expect(b?.state).toBe("interrupting");
		expect(b?.words).toContain("the end of the run has not been reported");
	});

	it.each([
		["pending", null, "interrupting"],
		["unknown", null, "uncertain"],
		["accepted", "completed", "idle"],
		["confirmed-interrupted", "aborted", "interrupted"],
	] as const)("projects the %s receipt without overstating its outcome", (state, runEnded, expected) => {
		const a = liveAttachment(
			live(
				{},
				{
					interrupt: {
						at: new Date(0),
						pending: false,
						view: {
							schemaVersion: "endo.workbench-authority.v0",
							requestId: "receipt",
							targetTurnId: "turn",
							state,
							reason: null,
							authorizedBy: "session-grant",
							runEnded,
						},
					},
				},
			),
		);
		expect(a?.state).toBe(expected);
	});

	it("says no stop was sent when the native target was unavailable", () => {
		const a = liveAttachment(
			live(
				{ run: "active" },
				{
					interrupt: {
						at: new Date(0),
						pending: false,
						view: {
							schemaVersion: "endo.workbench-authority.v0",
							requestId: null,
							targetTurnId: null,
							state: "unknown",
							reason: "target-unavailable",
							authorizedBy: null,
							runEnded: null,
						},
					},
				},
			),
		);
		expect(a).toMatchObject({ state: "uncertain", words: "no exact target was established; no stop was sent" });
	});

	it("counts a native Codex approval as waiting on a person", () => {
		const a = liveAttachment(
			live({
				harness: "codex",
				codex: {
					version: "0.171.0",
					fingerprintConfidence: "strong",
					model: "gpt-6.2-sol",
					reasoningEffort: "low",
					sandbox: "read-only",
					approvalPolicy: "on-request",
					approvalsReviewer: "user",
					threadId: "thread-1",
					activeTurnId: "turn-7f3a2c",
					connectionReason: null,
					usage: null,
					pendingNativeApprovals: [
						{
							requestId: "req-1",
							approvalKind: "command",
							nativeMethod: "item/commandExecution/requestApproval",
							requestedScope: "one-time",
							turnId: "turn-7f3a2c",
							itemId: "item-9",
							summary: "npm test",
						},
					],
					recentNativeApprovals: [],
				},
			}),
		);
		expect(a?.pending.native).toBe(1);
		expect(a?.state).toBe("waiting");
		// The turn the runtime names is part of the identity a stop is bound to.
		expect(a?.turn).toBe("turn-7f3a2c");
	});

	it("holds no attachment at all for a server with no agent", () => {
		const { attachments, live: none } = attachmentsOf(initialWorkbench(), [stream("legacy")]);
		expect(none).toBeNull();
		expect(attachments.map((a) => a.kind)).toEqual(["recording"]);
	});
});

describe("what is waiting on a person", () => {
	it("shows a waiting prompt with its action, target, scope and consequence, and who can authorise it", () => {
		const [item] = reviewItems(live({ command: command() }), [], "pi.default");
		expect(item).toMatchObject({
			kind: "prompt",
			approval: "terminal",
			target: "pi.default · pi.fake-session-1",
		});
		expect(item?.action).toBe("send a prompt to Pi");
		expect(item?.scope).toContain("21 bytes · single use");
		expect(item?.consequence).toContain("own permission policy");
		expect(item?.control).toEqual({ kind: "discard", id: item?.id.slice("prompt:".length) });
	});

	it("says a session grant authorises an item the page may send, and names no terminal", () => {
		const [item] = reviewItems(
			live(
				{
					command: command(),
					sessionControl: {
						...noControl,
						state: "active",
						holder: true,
						grantId: `endo.evidence.workbench-session-grant-${"c".repeat(32)}`,
						operations: ["prompt", "stop"],
						expiresAtMs: 1_800_000_000_000,
						sendsLeft: 200,
						workspaceRoot: "/work/project",
					},
				},
				{ grant: "g" },
			),
			[],
			"pi.default",
		);
		expect(item?.approval).toBe("session-grant");
	});

	it("does not let a session grant cover an attempt brief, which the terminal still approves", () => {
		const [item] = reviewItems(
			live({
				command: command({
					attempt: { attemptId: `endo.attempt.${"d".repeat(32)}`, taskId: "t1", bound: false, refusal: null },
				}),
			}),
			[],
			"pi.default",
		);
		expect(item?.kind).toBe("attempt");
		expect(item?.approval).toBe("terminal");
	});

	it("carries a native approval with no control the page could use to answer it", () => {
		const [item] = reviewItems(
			live({
				harness: "codex",
				codex: {
					version: null,
					fingerprintConfidence: "reduced",
					model: "gpt-6.2-sol",
					reasoningEffort: null,
					sandbox: "read-only",
					approvalPolicy: "on-request",
					approvalsReviewer: "user",
					threadId: null,
					activeTurnId: "turn-1",
					connectionReason: null,
					usage: null,
					pendingNativeApprovals: [
						{
							requestId: "req-1",
							approvalKind: "command",
							nativeMethod: "item/commandExecution/requestApproval",
							requestedScope: "one-time",
							turnId: "turn-1",
							itemId: null,
							summary: "rm -rf build",
						},
					],
					recentNativeApprovals: [],
				},
			}),
			[],
			"pi.default",
		);
		expect(item).toMatchObject({ kind: "native", approval: "terminal", control: null, text: "rm -rf build" });
		expect(item?.detail.map((d) => d.label)).toEqual(["request", "turn"]);
	});

	it("keeps a held prompt out of the way of the decisions, and bound to its attachment", () => {
		const staged: Staged[] = [
			{ id: "held-1", text: "Run the suite and report.", attachment: "pi.default" },
			{ id: "held-2", text: "Do not leak me.", attachment: "codex.other" },
		];
		const items = reviewItems(live(), staged, "pi.default");
		expect(items.map((i) => i.kind)).toEqual(["staged"]);
		expect(items[0]?.text).toBe("Run the suite and report.");
		expect(items[0]?.consequence).toContain("it still waits for whatever the mode requires");
		expect(reviewSummary(items)).toBe("1 held");
	});

	it("counts each kind in the folded line", () => {
		const items = reviewItems(
			live({
				command: command(),
				interventions: [intervention({ operation: "steer", bytes: 5, state: "awaiting-approval" })],
			}),
			[{ id: "h", text: "x", attachment: "pi.default" }],
			"pi.default",
		);
		expect(reviewSummary(items)).toBe("2 waiting on you: a prompt, a steer · 1 held");
	});
});
