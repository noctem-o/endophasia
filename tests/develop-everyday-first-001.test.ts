// DEVELOP-EVERYDAY-FIRST-001 (docs/designs/develop-everyday-first-001.md), at the brokers' own boundary.
//
// What these tests prove: an Everyday authority has NO time limit and NO send limit unless the operator configured one, and nothing about
// the passage of time or the count of sends weakens or ends it; and interruption is its own request class — one operator act, a run as its
// target, `accepted` never dressed up as `confirmed-interrupted`, and the honest `unknown`/`stale-turn`/`needs-terminal` answers around it.
//
// What they do NOT prove: containment. The boundary below is a stand-in told what to report (as in the session-authority suite); no agent
// is confined by it. The clock is injected: these are deterministic facts about the broker's own arithmetic, not observations of a model.
import { describe, expect, it, vi } from "vitest";
import { PiRunGuardV0 } from "../adapters/pi/run-guard.ts";
import installPiRunGuard, { PI_RUN_GUARD_ENV_V0, piRunGuardPrefixV0 } from "../adapters/pi/run-guard-extension.ts";
import { WorkbenchBrokerV0 } from "../adapters/pi/workbench.ts";
import type { RpcConnectionV0, RpcEventV0 } from "../adapters/rpc-jsonl/rpc-connection.ts";
import type {
	EndoExecutionProtectionStatusV0,
	EndoExecutionProtectionV0,
} from "../runtime/contracts/execution-protection.ts";
import type { EndoInteractionModeV0, EndoSessionAuthorityOperationV0 } from "../runtime/contracts/session-authority.ts";
import { OTHER_KEY } from "./cockpit-keyed.ts";
import { FakeDesk, FakeSession, settle } from "./workbench-fixtures.ts";

const WORKSPACE = "/work/everyday-first-001";
const HOUR = 60 * 60_000;

/** A STAND-IN for an execution boundary: it reports what the test tells it to. It confines nothing. */
class Boundary implements EndoExecutionProtectionV0 {
	status: EndoExecutionProtectionStatusV0 = {
		state: "enforced",
		level: "workspace",
		mechanism: "test-stand-in.v0",
		workspaceRoot: WORKSPACE,
		session: "endo.session.pi.fake-session-1",
		limitations: [],
	};
	observe(): EndoExecutionProtectionStatusV0 {
		return this.status;
	}
}

type Reply = { status: number; body: any; retention?: string };

function setup(
	options: { mode?: EndoInteractionModeV0; operations?: readonly EndoSessionAuthorityOperationV0[] } = {},
) {
	const session = new FakeSession();
	const desk = new FakeDesk(session);
	const clock = { now: 1_700_000_000_000 };
	const asked: { phrase: string }[] = [];
	const broker = new WorkbenchBrokerV0({
		session,
		key: OTHER_KEY,
		attachment: "pi.default",
		// The terminal is never consulted in Everyday; a question here is the failure these tests look for.
		approver: (request) => {
			asked.push({ phrase: request.phrase });
			return Promise.resolve(null);
		},
		interventions: desk,
		now: () => clock.now,
		control: {
			mode: options.mode ?? "everyday",
			workspaceRoot: WORKSPACE,
			protection: new Boundary(),
			...(options.operations === undefined ? {} : { operations: options.operations }),
		},
	});
	const call = (
		method: "GET" | "POST",
		route: string,
		body: unknown = null,
		grant: string | null = null,
		retention: string | null = null,
	): Promise<Reply> =>
		broker.handle({ method, route: route.split("/"), query: "", grant, body, retention }) as Promise<Reply>;
	const pair = async (control: boolean): Promise<string> => {
		const issued = broker.issuePairingCode({ control });
		return (await call("POST", "pair", { code: issued.code })).body.grant as string;
	};
	/** Pair, and keep both handles the browser is given: the token it sends, and the retention cookie a reload sends instead. */
	const pairWithCookie = async (control: boolean): Promise<{ grant: string; retention: string }> => {
		const issued = broker.issuePairingCode({ control });
		const paired = await call("POST", "pair", { code: issued.code });
		return { grant: paired.body.grant as string, retention: paired.retention as string };
	};
	const authority = async (grant: string | null = null, retention: string | null = null) =>
		(await call("GET", "authority", null, grant, retention)).body;
	const interrupt = (grant: string | null, extra: Record<string, unknown> = {}) =>
		call("POST", "interrupt/request", { targetTurnId: session.runId, nonce: "a".repeat(24), ...extra }, grant);
	return { session, desk, clock, asked, broker, call, pair, pairWithCookie, authority, interrupt };
}

describe("1. No artificial ceiling on ordinary interaction", () => {
	it("an unbudgeted authority survives six hours and two hundred and twenty sends: nothing about time or count ends it", async () => {
		const w = setup();
		const { grant, retention } = await w.pairWithCookie(true);
		const held = (await w.authority(grant)).authority;
		// What the terminal granted is what the page is told: no deadline, no count, and the basis is the operator's own act.
		expect(held).toMatchObject({
			state: "active",
			holder: true,
			basis: "trusted-local-operator",
			endsAtMs: null,
			sendsLeft: null,
			operations: ["prompt", "steer", "queue", "interrupt"],
		});
		// Six hours of a session that never asked for a budget: the old thirty-minute ceiling would have ended it eleven times over. The
		// page's own token is not the authority — it lapses after an hour — and the browser's retention cookie carries the same page past
		// that without a new code on the terminal, which is what a reloaded page sends.
		w.clock.now += 6 * HOUR;
		const afterSixHours = (await w.authority(grant)).authority;
		expect(afterSixHours).toMatchObject({ state: "active", basis: "trusted-local-operator", endsAtMs: null });
		expect(afterSixHours.holder).toBe(false);
		const reloaded = (await w.call("GET", "authority", null, null, retention)).body.authority;
		expect(reloaded).toMatchObject({ state: "active", holder: true, sendsLeft: null });
		for (let i = 0; i < 220; i++) {
			const reply = await w.call("POST", "prompt/propose", { message: `step ${i}` }, grant, retention);
			expect(reply.status, `send ${i}`).toBe(202);
			expect(reply.body, `send ${i}`).toMatchObject({ approved: true, authorizedBy: "session-grant" });
			// Each send settles as accepted before the next is proposed: the broker offers one prompt at a time, as it always has.
			await settle(1);
		}
		// The old two-hundred-send ceiling would have refused the last twenty; nothing here counted them.
		expect(w.session.promptCalls).toHaveLength(220);
		expect(w.asked).toEqual([]);
		const still = (await w.authority(grant, retention)).authority;
		expect(still).toMatchObject({ state: "active", holder: true, sendsLeft: null, endsAtMs: null });
		// Every send was recorded as what it was: authorised by the authority, never by a phrase a terminal did not type.
		const granted = w.session.records.filter((r) => r.kind === "workbench.session-control-granted");
		expect(granted).toHaveLength(1);
		expect(granted[0]!.payload).toMatchObject({ basis: "trusted-local-operator", expiresAt: null, maxSends: null });
		expect(w.session.records.filter((r) => r.kind === "workbench.session-control-ended")).toEqual([]);
	}, 120_000);

	it("a budget the operator did configure is honoured, and the record says it was", async () => {
		// The opposite direction of the same fact: when a ceiling exists it is the operator's, recorded, and it ends exactly once.
		const session = new FakeSession();
		const desk = new FakeDesk(session);
		const now = 1_700_000_000_000;
		const broker = new WorkbenchBrokerV0({
			session,
			key: OTHER_KEY,
			attachment: "pi.default",
			approver: () => Promise.resolve(null),
			interventions: desk,
			now: () => now,
			control: {
				mode: "everyday",
				workspaceRoot: WORKSPACE,
				protection: new Boundary(),
				maxSends: 2,
				lifetimeMs: HOUR,
			},
		});
		const call = (method: "GET" | "POST", route: string, body: unknown = null, grant: string | null = null) =>
			broker.handle({ method, route: route.split("/"), query: "", grant, body }) as Promise<Reply>;
		const issued = broker.issuePairingCode({ control: true });
		expect(issued.authority).toMatchObject({ maxSends: 2, lifetimeMs: HOUR });
		const grant = (await call("POST", "pair", { code: issued.code })).body.grant as string;
		for (let i = 0; i < 2; i++) {
			const reply = await call("POST", "prompt/propose", { message: `m${i}` }, grant);
			expect(reply.status, `send ${i}`).toBe(202);
			await settle(1);
		}
		expect((await call("GET", "authority", null, grant)).body.authority).toMatchObject({
			state: "none",
			ended: "budget-spent",
		});
		expect(
			session.records.filter((r) => r.kind === "workbench.session-control-ended").map((r) => r.payload.reason),
		).toEqual(["budget-spent"]);
	});
});

describe("2. Interruption is its own request class", () => {
	it("checks the native run epoch again when an old abort answer arrives after a successor started", async () => {
		type Hook = Parameters<Parameters<typeof installPiRunGuard>[0]["on"]>[1];
		const handlers = new Map<string, Hook>();
		const nonce = "13".repeat(16);
		vi.stubEnv(PI_RUN_GUARD_ENV_V0, nonce);
		try {
			installPiRunGuard({ on: (event, handler) => handlers.set(event, handler) });
			expect(process.env[PI_RUN_GUARD_ENV_V0]).toBeUndefined();
			const dialogs: Array<{ epoch: string; resolve: (answer: string) => void }> = [];
			const abort = vi.fn();
			const setStatus = vi.fn();
			const ctx = {
				mode: "rpc",
				isIdle: () => false,
				abort,
				ui: {
					setStatus,
					input: (title: string) =>
						new Promise<string>((resolve) => {
							dialogs.push({ epoch: title.slice(`${piRunGuardPrefixV0(nonce)}run:`.length), resolve });
						}),
				},
			};
			const fire = (event: string) => handlers.get(event)!(null, ctx);
			fire("session_start");
			fire("agent_start");
			fire("agent_settled");
			fire("before_agent_start");
			fire("agent_start");
			expect(dialogs).toHaveLength(2);
			dialogs[0]!.resolve(dialogs[0]!.epoch);
			await Promise.resolve();
			expect(abort).not.toHaveBeenCalled();
			dialogs[1]!.resolve(dialogs[1]!.epoch);
			await Promise.resolve();
			expect(abort).toHaveBeenCalledOnce();
			expect(setStatus).toHaveBeenLastCalledWith(`${piRunGuardPrefixV0(nonce)}ack:${dialogs[1]!.epoch}`, "accepted");
		} finally {
			vi.unstubAllEnvs();
		}
	});

	it("says unknown with no run, refuses another run's target, accepts one act, and confirms only when the run itself ends aborted", async () => {
		const w = setup();
		const grant = await w.pair(true);
		// Nothing is running: an interruption finds nothing and says so rather than pretending to act.
		const idle = await w.interrupt(grant);
		expect(idle.body).toMatchObject({ state: "unknown", reason: "no-run", requestId: null, targetTurnId: null });

		w.session.runActive = true;
		w.desk.hold = false;
		const target = w.session.runStartId;
		expect(target).not.toBeNull();
		// A target that is not the run open now is refused: a request meant for a finished run can never stop its successor.
		expect((await w.interrupt(grant, { targetTurnId: "endo.event.some-other-run" })).status).toBe(409);

		const accepted = await w.interrupt(grant, { targetTurnId: target, nonce: "a".repeat(24) });
		expect(accepted.status).toBe(202);
		expect(accepted.body).toMatchObject({
			state: "pending",
			targetTurnId: target,
			authorizedBy: "session-grant",
			runEnded: null,
		});
		// An interruption is not a send and asks the terminal nothing.
		expect(w.asked).toEqual([]);
		expect(w.desk.applyCalls).toEqual([accepted.body.requestId]);
		// Replayed under the same nonce, it is the same interruption, not a second one.
		const replay = await w.interrupt(grant, { targetTurnId: target, nonce: "a".repeat(24) });
		expect(replay.body.requestId).toBe(accepted.body.requestId);
		expect(w.desk.applyCalls).toHaveLength(1);
		// Acceptance is not confirmation: the run has not ended yet.
		expect((await w.call("GET", `interrupt/${accepted.body.requestId}`, null, grant)).body.state).toBe("accepted");

		// The run ends as aborted, as the runtime reports it: now, and only now, is it confirmed for THAT request.
		// The runtime reports the run's end the way Pi does: the last assistant message's stop reason, then the settle.
		w.session.live_({
			type: "message_end",
			record: { message: { role: "assistant", stopReason: "aborted" } },
		} as never);
		w.session.live_({ type: "agent_settled", record: {} } as never);
		await settle(20);
		const confirmed = (await w.call("GET", `interrupt/${accepted.body.requestId}`, null, grant)).body;
		expect(confirmed).toMatchObject({ state: "confirmed-interrupted", runEnded: "aborted", targetTurnId: target });
	});

	it("is refused as needs-terminal where no authority covers it, and dispatches nothing", async () => {
		// Strict, paired with a plain code: the page holds nothing, so interruption is the terminal's to make, and this route says so.
		const w = setup({ mode: "strict" });
		const grant = await w.pair(false);
		w.session.runActive = true;
		w.desk.hold = false;
		const refused = await w.interrupt(grant);
		expect(refused.status).toBe(409);
		expect(refused.body).toEqual({ error: "needs-terminal" });
		expect(w.desk.applyCalls).toEqual([]);
	});

	it("a Strict authority covers interruption and nothing else: the run stops, and a prompt still needs its phrase", async () => {
		const w = setup({ mode: "strict" });
		const grant = await w.pair(true);
		expect((await w.authority(grant)).authority).toMatchObject({ operations: ["interrupt"] });
		w.session.runActive = true;
		w.desk.hold = false;
		const stopped = await w.interrupt(grant);
		expect((await w.call("GET", `interrupt/${stopped.body.requestId}`, null, grant)).body).toMatchObject({
			state: "accepted",
			authorizedBy: "session-grant",
		});
		// The same authority cannot send: the send path asks the terminal, which is Strict's whole point.
		w.session.runActive = false;
		const prompt = await w.call("POST", "prompt/propose", { message: "hello" }, grant);
		expect(prompt.body).toMatchObject({ state: "awaiting-approval", approved: false, authorizedBy: null });
		expect(w.asked).toHaveLength(1);
	});

	it.each([
		["runtime-refused", "refused"],
		["runtime-failed", "unknown"],
	] as const)(
		"coalesces concurrent Pi stops and preserves %s instead of guessing acknowledgement",
		async (reason, state) => {
			const w = setup();
			const sibling = setup();
			const grant = await w.pair(true);
			const siblingGrant = await sibling.pair(true);
			w.session.runActive = true;
			sibling.session.runActive = true;
			expect((await w.interrupt(null)).status).toBe(401);
			expect((await sibling.interrupt(grant)).status).toBe(401);
			const [first, duplicate, concurrent] = await Promise.all([
				w.interrupt(grant),
				w.interrupt(grant),
				w.interrupt(grant, { nonce: "b".repeat(24) }),
			]);
			const id = first.body.requestId;
			expect([first, duplicate, concurrent].map((r) => r.body)).toEqual(
				Array.from({ length: 3 }, () => expect.objectContaining({ requestId: id, state: "pending" })),
			);
			expect(w.desk.applyCalls).toEqual([id]);
			expect(sibling.desk.applyCalls).toEqual([]);
			expect((await sibling.call("GET", `interrupt/${id}`, null, siblingGrant)).status).toBe(404);
			w.desk.release(id, { status: "refused", requestId: w.desk.requestOf(id)!.requestId, reason, detail: reason });
			await Promise.resolve();
			expect((await w.interrupt(grant)).body).toMatchObject({ requestId: id, state, runEnded: null });
			expect(w.desk.applyCalls).toEqual([id]);
		},
	);

	it("refuses a stale Pi observation and a run replaced during admission", async () => {
		const w = setup();
		const grant = await w.pair(true);
		w.session.runActive = true;
		const target = (await w.call("GET", "interrupt/target", null, grant)).body.targetTurnId;
		expect(target).toBe(w.session.runId);
		w.session.runId = "endo.event.fake.successor";
		expect(await w.interrupt(grant, { targetTurnId: target })).toMatchObject({
			status: 409,
			body: { error: "stale-turn" },
		});
		const propose = w.desk.propose.bind(w.desk);
		vi.spyOn(w.desk, "propose").mockImplementationOnce((input) => {
			w.session.runId = "endo.event.fake.successor-again";
			return propose(input);
		});
		expect(await w.interrupt(grant)).toMatchObject({ status: 409, body: { error: "stale-turn" } });
		expect(w.desk.applyCalls).toEqual([]);
		expect(w.asked).toEqual([]);
	});

	it("does not dispatch or fall back to the terminal when Pi authority is revoked during authorization", async () => {
		const w = setup();
		const { grant, retention } = await w.pairWithCookie(true);
		w.session.runActive = true;
		const authorize = w.desk.authorize.bind(w.desk);
		vi.spyOn(w.desk, "authorize").mockImplementationOnce((...args) => {
			const recorded = authorize(...args);
			expect(w.broker.revokeSessionControl()).toBe(true);
			return recorded;
		});
		expect((await w.interrupt(grant)).body).toMatchObject({ state: "refused", reason: "not-authorized" });
		expect(w.desk.applyCalls).toEqual([]);
		expect(w.asked).toEqual([]);
		expect((await w.call("POST", "pair/resume", {}, null, retention)).body).toMatchObject({ grant });
		expect((await w.authority(null, retention)).authority).toMatchObject({
			state: "none",
			ended: "revoked-on-terminal",
		});
		await w.pair(true);
		expect(await w.call("POST", "pair/resume", {}, null, retention)).toEqual({ status: 204, body: null });
		expect(await w.interrupt(null)).toMatchObject({ status: 401, body: { error: "grant-required" } });
	});

	it("does not retain a plain Pi pairing or grant control to an unpaired browser", async () => {
		const w = setup();
		const { retention } = await w.pairWithCookie(false);
		expect(retention).toBeUndefined();
		expect(await w.call("POST", "pair/resume", {})).toEqual({ status: 204, body: null });
		expect(await w.interrupt(null)).toMatchObject({ status: 401, body: { error: "grant-required" } });
	});

	it("withdraws a Pi authority when the native guard retires without reissuing interrupt", async () => {
		const w = setup();
		const armed = w.broker.issuePairingCode({ control: true });
		expect(armed.authority?.operations).toContain("interrupt");
		Object.defineProperty(w.desk, "exactWorkbenchInterrupt", { value: false, configurable: true });
		expect((await w.call("POST", "pair", { code: armed.code })).retention).toBeUndefined();
		const without = w.broker.issuePairingCode({ control: true });
		expect(without.authority?.operations).toEqual(["prompt", "steer", "queue"]);

		Object.defineProperty(w.desk, "exactWorkbenchInterrupt", { value: true, configurable: true });
		const grant = await w.pair(true);
		expect((await w.authority(grant)).authority.holder).toBe(true);
		Object.defineProperty(w.desk, "exactWorkbenchInterrupt", { value: false, configurable: true });
		expect(await w.authority(grant)).toMatchObject({
			mode: { requested: "everyday", effective: "strict" },
			authority: { holder: false, operations: [], ended: "policy-changed" },
		});
		expect(w.broker.issuePairingCode({ control: true }).authority?.operations).not.toContain("interrupt");
		expect(w.desk.applyCalls).toEqual([]);
	});

	it("does not dispatch a Pi stop when the run changes after admission", async () => {
		const w = setup();
		const grant = await w.pair(true);
		w.session.runActive = true;
		const targetTurnId = w.session.runId;
		const authorize = w.desk.authorize.bind(w.desk);
		vi.spyOn(w.desk, "authorize").mockImplementationOnce((...args) => {
			const recorded = authorize(...args);
			w.session.runId = "endo.event.fake.after-admission";
			return recorded;
		});
		expect((await w.interrupt(grant, { targetTurnId })).body).toMatchObject({
			state: "refused",
			reason: "run-changed",
			targetTurnId,
		});
		expect(w.desk.applyCalls).toEqual([]);
		expect(w.asked).toEqual([]);
	});

	it("does not dispatch or later claim interruption when the native guard target is lost", async () => {
		const w = setup();
		const grant = await w.pair(true);
		w.session.runActive = true;
		const target = vi.spyOn(w.desk, "interruptTarget");
		target.mockReturnValueOnce(null);
		expect((await w.interrupt(grant)).body).toMatchObject({
			requestId: null,
			state: "unknown",
			reason: "target-unavailable",
		});
		expect(w.desk.proposals.size).toBe(0);
		const authorize = w.desk.authorize.bind(w.desk);
		vi.spyOn(w.desk, "authorize").mockImplementationOnce((...args) => {
			const approved = authorize(...args);
			target.mockReturnValue(null);
			return approved;
		});
		const outcome = (await w.interrupt(grant)).body;
		expect(outcome).toMatchObject({ state: "unknown", reason: "target-unavailable" });
		w.session.live_({ type: "agent_settled", record: { aborted: true } });
		expect((await w.call("GET", `interrupt/${outcome.requestId}`, null, grant)).body).toMatchObject({
			state: "unknown",
		});
		expect(w.desk.applyCalls).toEqual([]);
	});
});

it("retires a missing acknowledgement at settlement and exposes the successor immediately", async () => {
	vi.useFakeTimers();
	try {
		let onEvent!: (event: RpcEventV0) => void;
		const answerExtensionUi = vi.fn(async () => {});
		const guard = new PiRunGuardV0(
			{
				subscribe: (on: typeof onEvent) => {
					onEvent = on;
				},
				exited: new Promise(() => {}),
				answerExtensionUi,
			} as unknown as RpcConnectionV0,
			"fixture",
		);
		const prefix = piRunGuardPrefixV0("fixture");
		const first = "12345678-1234-1234-1234-123456789abc";
		const second = "12345678-1234-1234-1234-123456789def";
		const emit = (type: string, record: Record<string, unknown> = {}) => onEvent({ type, record });
		const marker = (key: string, statusText: string) =>
			emit("extension_ui_request", { method: "setStatus", statusKey: prefix + key, statusText });
		const start = (epoch: string) => {
			emit("extension_ui_request", { method: "input", title: `${prefix}run:${epoch}`, id: epoch });
			emit("agent_start");
		};
		marker("ready", "v0");
		start(first);
		expect(guard.target).toBe(first);
		const expired = guard.stop(first).catch((error: unknown) => error);
		emit("agent_settled", { aborted: false });
		start(second);
		expect(guard.target).toBe(second);
		expect(await expired).toBeInstanceOf(Error);
		const stopped = guard.stop(second);
		marker(`ack:${first}`, "accepted");
		expect(vi.getTimerCount()).toBe(1);
		marker(`ack:${second}`, "accepted");
		await stopped;
		expect(answerExtensionUi).toHaveBeenCalledTimes(2);
	} finally {
		await vi.runOnlyPendingTimersAsync();
		vi.useRealTimers();
	}
});
