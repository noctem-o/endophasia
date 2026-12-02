// DEVELOP-UX-002 (research/develop-ux/DEVELOP-UX-002.md) and DEVELOP-EVERYDAY-FIRST-001 (docs/designs/develop-everyday-first-001.md):
// session authority, at the broker's own boundary.
//
// What these tests prove: the broker's AUTHORITY checks. A session authority is issued only when a pairing code the controlling terminal
// armed is redeemed; it is checked against the live session, attachment, runner, workspace and any configured budget at every use;
// nothing a page sends widens, renews or revives it; a landed boundary is reported, never implied, and is required only by a launch that
// asked for a protection profile; and every send it authorises is recorded as authorised by the authority, never as a typed approval.
//
// What they do NOT prove: containment. `Boundary` below is a stand-in the test constructs in process and tells what to report. It
// stands for "some provider says a boundary is enforced"; no agent is confined by it, and no test here is evidence that one would be.
// The only production provider (cli/execution-protection.ts) never reports `enforced`, which is tested at the end.
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { type WorkbenchApprovalRequestV0, WorkbenchBrokerV0 } from "../adapters/pi/workbench.ts";
import { hostExecutionLimitationsV0, hostExecutionProtectionV0 } from "../cli/execution-protection.ts";
import {
	ENDO_WORKBENCH_GRANT_END_REASONS_V0,
	ENDO_WORKBENCH_SCHEMA_V0,
	endoWorkbenchPayloadProblemV0,
} from "../protocol/workbench.ts";
import { DevelopAttemptDispatchV0 } from "../runtime/contracts/develop-attempt-dispatch.ts";
import { DevelopAttemptsServiceV0 } from "../runtime/contracts/develop-attempts.ts";
import {
	type EndoExecutionProtectionStatusV0,
	type EndoExecutionProtectionV0,
	endoObserveProtectionV0,
	endoProtectionHoldsV0,
} from "../runtime/contracts/execution-protection.ts";
import {
	ENDO_SESSION_AUTHORITY_END_REASONS_V0,
	ENDO_SESSION_AUTHORITY_MAX_BUDGET_LIFETIME_MS_V0,
	type EndoInteractionModeV0,
	type EndoProtectionProfileV0,
	type EndoSessionAuthorityOperationV0,
	type EndoSessionAuthorityOptionsV0,
	EndoSessionAuthorityV0,
} from "../runtime/contracts/session-authority.ts";
import { DevelopAttemptsStoreV0 } from "../storage/develop-attempts.ts";
import { DevelopTasksStoreV0 } from "../storage/develop-tasks.ts";
import { OTHER_KEY } from "./cockpit-keyed.ts";
import { FakeDesk, FakeSession, settle } from "./workbench-fixtures.ts";

const SECRET = "CANARY-prompt-5c1a-do-not-record";
const WORKSPACE = "/work/CANARY-workspace-path";
const RUNNER = { instanceId: "a".repeat(16), fingerprintId: "endo.evidence.fake-pi-fp" };
const SESSION = "endo.session.pi.fake-session-1";
const MINUTE = 60_000;

/** A STAND-IN for an execution boundary: it reports what the test tells it to. It confines nothing. */
class Boundary implements EndoExecutionProtectionV0 {
	status: EndoExecutionProtectionStatusV0 = {
		state: "enforced",
		level: "workspace",
		mechanism: "test-stand-in.v0",
		session: SESSION,
		workspaceRoot: WORKSPACE,
		limitations: [],
	};
	throws = false;
	observations = 0;
	observe(): EndoExecutionProtectionStatusV0 {
		this.observations += 1;
		if (this.throws) throw new Error("the boundary could not be read");
		return this.status;
	}
}

/** The controlling terminal: every question it is asked is counted, and answered only when the test types. */
class Terminal {
	asked: WorkbenchApprovalRequestV0[] = [];
	#open: { request: WorkbenchApprovalRequestV0; done(answer: "allow" | "allow-code" | "deny" | null): void } | null =
		null;
	readonly approver = (request: WorkbenchApprovalRequestV0, signal: AbortSignal) =>
		new Promise<"allow" | "allow-code" | "deny" | null>((resolve) => {
			this.asked.push(request);
			let finished = false;
			const done = (answer: "allow" | "allow-code" | "deny" | null) => {
				if (finished) return;
				finished = true;
				if (this.#open?.request === request) this.#open = null;
				resolve(answer);
			};
			this.#open = { request, done };
			const release = () => queueMicrotask(() => done(null));
			if (signal.aborted) release();
			else signal.addEventListener("abort", release, { once: true });
		});
	/** Type a line: the exact phrase allows, anything else declines. */
	type(line: string): void {
		const open = this.#open;
		open?.done(line === open.request.phrase ? "allow" : "deny");
	}
	approve(): void {
		this.type(this.#open?.request.phrase ?? "");
	}
	answerWithCode(): void {
		this.#open?.done("allow-code");
	}
	async waitFor(count: number): Promise<WorkbenchApprovalRequestV0> {
		for (let i = 0; i < 400 && this.asked.length < count; i++) await new Promise((r) => setTimeout(r, 5));
		const question = this.asked[count - 1];
		if (question === undefined) throw new Error(`question ${count} was never asked (${this.asked.length} asked)`);
		return question;
	}
}

/** Ways a test weakens the stand-in. */
const change = (members: Partial<EndoExecutionProtectionStatusV0>) => (b: Boundary) => {
	b.status = { ...b.status, ...members };
};
const replace = (status: EndoExecutionProtectionStatusV0) => (b: Boundary) => {
	b.status = status;
};
const unreadable = (b: Boundary) => {
	b.throws = true;
};

type Reply = { status: number; body: any };

function setup(
	options: {
		mode?: EndoInteractionModeV0;
		profile?: EndoProtectionProfileV0;
		boundary?: Boundary | null;
		operations?: readonly EndoSessionAuthorityOperationV0[];
		maxSends?: number;
		lifetimeMs?: number;
		noControl?: boolean;
		attempts?: Pick<DevelopAttemptDispatchV0, "check" | "authorize">;
	} = {},
) {
	const session = new FakeSession();
	const desk = new FakeDesk(session);
	const terminal = new Terminal();
	const boundary = options.boundary === undefined ? new Boundary() : options.boundary;
	const clock = { now: 1_700_000_000_000 };
	const notices: string[] = [];
	const broker = new WorkbenchBrokerV0({
		session,
		key: OTHER_KEY,
		attachment: "pi.default",
		approver: terminal.approver,
		interventions: desk,
		now: () => clock.now,
		onSessionControl: (event) => notices.push(event.type === "granted" ? "granted" : `ended:${event.reason}`),
		...(options.attempts === undefined ? {} : { attempts: options.attempts }),
		...(options.noControl === true
			? {}
			: {
					control: {
						mode: options.mode ?? "everyday",
						...(options.profile === undefined ? {} : { profile: options.profile }),
						workspaceRoot: WORKSPACE,
						...(boundary === null ? {} : { protection: boundary }),
						...(options.operations === undefined ? {} : { operations: options.operations }),
						...(options.maxSends === undefined ? {} : { maxSends: options.maxSends }),
						...(options.lifetimeMs === undefined ? {} : { lifetimeMs: options.lifetimeMs }),
					},
				}),
	});
	const call = (
		method: "GET" | "POST",
		route: string,
		body: unknown = null,
		grant: string | null = null,
	): Promise<Reply> => broker.handle({ method, route: route.split("/"), query: "", grant, body }) as Promise<Reply>;
	/** Pair with a code the TERMINAL issued: plain, or armed with session control. */
	const pair = async (control: boolean): Promise<string> => {
		const issued = broker.issuePairingCode({ control });
		return (await call("POST", "pair", { code: issued.code })).body.grant as string;
	};
	const status = async (grant: string | null = null) => (await call("GET", "status", null, grant)).body;
	/** The authority as the page sees it: mode, protection and what the request's token holds. */
	const authority = async (grant: string | null = null) => (await call("GET", "authority", null, grant)).body;
	const held = async (grant: string | null = null) => (await authority(grant)).authority as Record<string, unknown>;
	const prompt = (grant: string, message: string, extra: Record<string, unknown> = {}) =>
		call("POST", "prompt/propose", { message, ...extra }, grant);
	const intervene = (grant: string, operation: string, message?: string, extra: Record<string, unknown> = {}) =>
		call(
			"POST",
			"intervention/propose",
			message === undefined ? { operation, ...extra } : { operation, message, ...extra },
			grant,
		);
	const interrupt = (grant: string, nonce = crypto.randomUUID().toString(), targetTurnId = session.runStartId) =>
		call("POST", "interrupt/request", { nonce, targetTurnId }, grant);
	const kinds = () => session.records.map((r) => r.kind);
	const ended = () =>
		session.records.filter((r) => r.kind === "workbench.session-control-ended").map((r) => r.payload.reason);
	return {
		session,
		desk,
		terminal,
		boundary,
		clock,
		notices,
		broker,
		call,
		pair,
		status,
		authority,
		held,
		prompt,
		intervene,
		interrupt,
		kinds,
		ended,
	};
}

describe("1. Everyday: one terminal authorisation, then repeated sends", () => {
	it("sends ten prompts after one armed pairing, asks the terminal nothing, and records each as authorised by the grant", async () => {
		const w = setup();
		const grant = await w.pair(true);
		const held = await w.held(grant);
		expect(held).toMatchObject({
			state: "active",
			holder: true,
			operations: ["prompt", "steer", "queue", "interrupt"],
			sendsLeft: null,
			workspaceRoot: WORKSPACE,
		});
		// No configured budget: no deadline and no count, and the record says so rather than implying a ceiling.
		expect(held.endsAtMs).toBeNull();
		expect(w.session.records[0]!.payload.expiresAt).toBeNull();
		for (let i = 0; i < 10; i++) {
			const reply = await w.prompt(grant, `message ${i} ${SECRET}`);
			expect(reply.status).toBe(202);
			// Proposed, authorised and dispatched happened within the request; each is still its own state and record.
			expect(reply.body).toMatchObject({ approved: true, authorizedBy: "session-grant" });
			await settle(5);
			expect((await w.call("GET", `prompt/${reply.body.proposalId}`, null, grant)).body).toMatchObject({
				state: "accepted",
				disposition: "started",
				authorizedBy: "session-grant",
			});
		}
		expect(w.session.promptCalls).toHaveLength(10);
		expect(w.session.promptCalls[9]).toBe(`message 9 ${SECRET}`);
		expect(w.terminal.asked).toEqual([]);
		expect(w.kinds()).toEqual([
			"workbench.session-control-granted",
			...Array.from({ length: 10 }, () => [
				"workbench.prompt-proposed",
				"workbench.prompt-authorized",
				"workbench.prompt-dispatched",
				"workbench.prompt-accepted",
			]).flat(),
		]);
		const authorityId = w.session.records[0]!.payload.grantId;
		const authorizations = w.session.records.filter((r) => r.kind === "workbench.prompt-authorized");
		// Never labelled as a typed approval.
		for (const a of authorizations)
			expect(a.payload).toMatchObject({
				decision: "allow",
				confirmation: "session-authority",
				sessionAuthority: authorityId,
			});
		expect((await w.held(grant)).sendsLeft).toBeNull();
		expect(w.notices).toEqual(["granted"]);
	});

	it("steers and queues an open run under the grant, on the existing intervention chain, recorded with the grant's authority", async () => {
		const w = setup();
		const grant = await w.pair(true);
		w.session.runActive = true;
		w.desk.hold = false;
		const steer = await w.intervene(grant, "steer", `turn left ${SECRET}`);
		const queue = await w.intervene(grant, "queue", "then stop");
		await settle(5);
		expect([steer.status, queue.status]).toEqual([202, 202]);
		expect(w.terminal.asked).toEqual([]);
		expect(w.desk.applyCalls).toHaveLength(2);
		const authorityId = w.session.records[0]!.payload.grantId;
		expect(w.desk.authorizations.map((a) => [a.decision, a.authority])).toEqual([
			["allow", { kind: "local-operator", confirmation: "session-authority", sessionAuthority: authorityId }],
			["allow", { kind: "local-operator", confirmation: "session-authority", sessionAuthority: authorityId }],
		]);
		const view = (await w.call("GET", `intervention/${steer.body.proposalId}`, null, grant)).body;
		expect(view).toMatchObject({ state: "accepted", approved: true, authorizedBy: "session-grant" });
	});
});

describe("2. Strict is unchanged", () => {
	it("asks the terminal for each of ten prompts and records each as a terminal confirmation, with no grant anywhere", async () => {
		for (const w of [setup({ noControl: true }), setup({ mode: "strict" })]) {
			// A code the terminal arms in Strict carries ONE operation: interruption. Every send still needs this terminal.
			const issued = w.broker.issuePairingCode({ control: true });
			expect(issued.authority).toMatchObject({ operations: ["interrupt"] });
			expect(issued.refused).toBeNull();
			const grant = (await w.call("POST", "pair", { code: issued.code })).body.grant as string;
			for (let i = 0; i < 10; i++) {
				const reply = await w.prompt(grant, `message ${i}`);
				expect(reply.body).toMatchObject({ state: "awaiting-approval", approved: false, authorizedBy: null });
				expect(w.session.promptCalls).toHaveLength(i);
				const question = await w.terminal.waitFor(i + 1);
				expect(question.phrase).toMatch(/^APPROVE PROMPT [0-9a-f]{16}$/);
				w.terminal.approve();
				await settle(5);
			}
			expect(w.session.promptCalls).toHaveLength(10);
			expect(w.terminal.asked).toHaveLength(10);
			expect(w.kinds().filter((k) => k === "workbench.session-control-ended")).toEqual([]);
			for (const a of w.session.records.filter((r) => r.kind === "workbench.prompt-authorized")) {
				expect(a.payload.confirmation).toBe("terminal");
				expect(Object.keys(a.payload)).not.toContain("sessionAuthority");
			}
			expect((await w.status(grant)).mode).toMatchObject({ requested: "strict", effective: "strict", reason: null });
		}
	});

	it("an Everyday launch with no enforced boundary is Everyday, says what is not enforced, and needs no phrase under an authority", async () => {
		const boundary = new Boundary();
		boundary.status = {
			state: "not-enforced",
			level: "none",
			mechanism: null,
			session: null,
			workspaceRoot: null,
			limitations: ["Pi is not placed inside an execution boundary by this build."],
		};
		const w = setup({ boundary });
		const issued = w.broker.issuePairingCode({ control: true });
		expect(issued.refused).toBeNull();
		const grant = (await w.call("POST", "pair", { code: issued.code })).body.grant as string;
		const status = await w.status(grant);
		// The mode is the operator's choice and is not withdrawn because containment is absent; what is absent is said plainly.
		expect(status.mode).toEqual({ requested: "everyday", effective: "everyday", reason: null });
		expect((await w.authority(grant)).protection).toMatchObject({ profile: "none" });
		expect(status.protection).toMatchObject({
			state: "not-enforced",
			level: "none",
			limitations: ["Pi is not placed inside an execution boundary by this build."],
		});
		for (let i = 0; i < 3; i++) {
			await w.prompt(grant, `m${i}`);
			await settle(5);
		}
		expect(w.session.promptCalls).toEqual(["m0", "m1", "m2"]);
		expect(w.terminal.asked).toEqual([]);
	});

	it("records the short terminal code as a code, never as the phrase, for a prompt and for an intervention", async () => {
		const w = setup({ noControl: true });
		const grant = await w.pair(false);
		await w.prompt(grant, "one");
		await w.terminal.waitFor(1);
		w.terminal.answerWithCode();
		await settle(5);
		expect(w.session.promptCalls).toEqual(["one"]);
		expect(w.session.records.find((r) => r.kind === "workbench.prompt-authorized")!.payload).toMatchObject({
			decision: "allow",
			confirmation: "terminal-code",
		});
		w.session.runActive = true;
		w.desk.hold = false;
		const steer = await w.intervene(grant, "steer", "left");
		await w.terminal.waitFor(2);
		w.terminal.answerWithCode();
		await settle(5);
		expect(w.desk.authorizations[0]).toMatchObject({
			decision: "allow",
			authority: { kind: "local-operator", confirmation: "terminal-code" },
		});
		expect((await w.call("GET", `intervention/${steer.body.proposalId}`, null, grant)).body.authorizedBy).toBe(
			"terminal",
		);
	});
});

describe("3. Wrong session or attachment", () => {
	it("ends the grant when another session is connected and requires fresh pairing even for a terminal-approved request", async () => {
		const w = setup();
		const grant = await w.pair(true);
		await w.prompt(grant, "first");
		await settle(5);
		expect(w.session.promptCalls).toEqual(["first"]);
		// The runtime behind the broker is now another session (a substitution, a restart into another id).
		w.session.piSessionId = "another-session";
		const reply = await w.prompt(grant, "second");
		expect(reply).toMatchObject({ status: 401, body: { error: "grant-required" } });
		expect(w.session.promptCalls).toEqual(["first"]);
		expect(w.ended()).toEqual(["session-changed"]);
		expect(await w.held(grant)).toMatchObject({ state: "none", ended: "session-changed" });
		// Going back does not revive it.
		w.session.piSessionId = "fake-session-1";
		expect((await w.held(grant)).state).toBe("none");
		expect((await w.prompt(grant, "old grant")).status).toBe(401);
		expect(w.session.promptCalls).toEqual(["first"]);
		const fresh = await w.pair(false);
		expect((await w.prompt(fresh, "second")).body).toMatchObject({
			state: "awaiting-approval",
			approved: false,
			authorizedBy: null,
		});
		expect(w.session.promptCalls).toEqual(["first"]);
	});

	it("a runtime that is no longer live ends the grant with the session", async () => {
		const w = setup();
		const grant = await w.pair(true);
		w.session.live = false;
		expect((await w.prompt(grant, "x")).status).toBe(401);
		expect(w.session.promptCalls).toEqual([]);
		expect(w.ended()).toEqual(["closing"]);
	});

	it.each([
		["lost", change({ state: "not-enforced" })],
		["unreadable", unreadable],
		["different session", change({ session: "endo.session.pi.other" })],
		["different workspace", change({ workspaceRoot: "/other" })],
	] as const)("runtime loss revokes rather than recording closing when the boundary is %s", async (_name, lose) => {
		const w = setup({ profile: "workspace" });
		const token = await w.pair(true);
		lose(w.boundary!);
		w.session.piSessionId = "other";
		w.session.live = false;
		expect((await w.prompt(token, "must not send")).status).toBe(401);
		expect(w.session.promptCalls).toEqual([]);
		expect(w.ended()).toEqual(["protection-lost"]);
		expect(w.broker.sessionControl().current).toBeNull();
	});

	it("runtime loss fails closed if the provider implementation is absent", () => {
		const endings: string[] = [];
		const opts: EndoSessionAuthorityOptionsV0 = {
			mode: "everyday",
			profile: "workspace",
			protection: new Boundary(),
			now: () => 1000,
			subject: () => ({
				launchId: "a".repeat(16),
				session: SESSION,
				attachment: "pi.default",
				runner: RUNNER,
				workspaceRoot: WORKSPACE,
			}),
			closed: () => false,
			onGranted: () => true,
			onEnded: (_authority: unknown, reason: string) => {
				endings.push(reason);
			},
		};
		const control = new EndoSessionAuthorityV0(opts);
		expect(control.arm(2000).ok).toBe(true);
		expect(control.paired("token-a")).not.toBeNull();
		delete opts.protection;
		control.runtimeLost();
		expect(endings).toEqual(["protection-lost"]);
		expect(control.authorize("token-a", "prompt")).toBeNull();
		expect(control.paired("token-b")).toBeNull();
	});

	it("explicit shutdown remains closing when the boundary is lost, and Strict has no runtime grant to revoke", async () => {
		const everyday = setup();
		await everyday.pair(true);
		unreadable(everyday.boundary!);
		everyday.broker.beginClose();
		everyday.broker.endSession();
		expect(everyday.ended()).toEqual(["closing"]);
		const strict = setup({ mode: "strict" });
		// A Strict launch's authority covers interruption only: it can never authorise a send.
		const issued = strict.broker.issuePairingCode({ control: true });
		expect(issued.authority).toMatchObject({ operations: ["interrupt"] });
		const strictGrant = (await strict.call("POST", "pair", { code: issued.code })).body.grant as string;
		expect((await strict.status(strictGrant)).mode).toMatchObject({ requested: "strict", effective: "strict" });
		strict.broker.endSession();
		expect(strict.ended()).toEqual(["closing"]);
		expect((await strict.held(strictGrant)).state).toBe("none");
	});

	it("the grant itself refuses another launch, attachment or session (the contract, where each can be varied)", () => {
		for (const change of ["launchId", "attachment", "session"] as const) {
			const boundary = new Boundary();
			const subject = {
				launchId: "a".repeat(16),
				session: SESSION as string | null,
				attachment: "pi.default",
				runner: RUNNER,
				workspaceRoot: WORKSPACE,
			};
			const endings: string[] = [];
			const control = new EndoSessionAuthorityV0({
				mode: "everyday",
				profile: "workspace",
				protection: boundary,
				now: () => 1000,
				subject: () => subject,
				closed: () => false,
				onGranted: () => true,
				onEnded: (_authority, reason) => endings.push(reason),
			});
			expect(control.arm(2000).ok).toBe(true);
			expect(control.paired("token-a")).not.toBeNull();
			expect(control.authorize("token-a", "prompt")).not.toBeNull();
			if (change === "session") {
				subject.session = "endo.session.pi.other";
				boundary.status = { ...boundary.status, session: "endo.session.pi.other" };
			} else subject[change] = change === "launchId" ? "b".repeat(16) : "pi.other";
			expect(control.authorize("token-a", "prompt"), change).toBeNull();
			expect(endings, change).toEqual(["session-changed"]);
		}
	});
});

describe("4. Wrong workspace or scope", () => {
	it.each(["instance", "fingerprint"] as const)(
		"revokes browser control when the %s changes, even within one session",
		async (change) => {
			const w = setup();
			const grant = await w.pair(true);
			const oldCode = w.broker.issuePairingCode({ control: true }).code;
			if (change === "instance") w.session.connectionInstance = "b".repeat(16);
			else w.session.fingerprint = { ...w.session.fingerprint!, id: "endo.evidence.fake-pi-fp.reidentified" };
			expect((await w.prompt(grant, "not for this runner")).status).toBe(401);
			expect(w.session.promptCalls).toEqual([]);
			expect(w.ended()).toEqual(["runner-changed"]);
			expect((await w.call("POST", "pair", { code: oldCode })).status).toBe(401);
			if (change === "fingerprint") w.session.connectionInstance = "b".repeat(16);
			const fresh = await w.pair(true);
			expect((await w.prompt(fresh, "approved for this runner")).status).toBe(202);
			await settle();
			expect(w.session.promptCalls).toEqual(["approved for this runner"]);
		},
	);

	it("ends the authority when the boundary it requires is observed around another workspace", async () => {
		const w = setup({ profile: "workspace" });
		const grant = await w.pair(true);
		w.boundary!.status = { ...w.boundary!.status, workspaceRoot: "/somewhere/else" };
		expect((await w.prompt(grant, "x")).body.state).toBe("awaiting-approval");
		expect(w.session.promptCalls).toEqual([]);
		expect(w.ended()).toEqual(["protection-lost"]);
	});

	it("ends the grant when the host's own workspace is not the granted one (the contract)", () => {
		const subject = {
			launchId: "a".repeat(16),
			session: SESSION,
			attachment: "pi.default",
			runner: RUNNER,
			workspaceRoot: WORKSPACE,
		};
		const boundary = new Boundary();
		const endings: string[] = [];
		const control = new EndoSessionAuthorityV0({
			mode: "everyday",
			protection: boundary,
			now: () => 1000,
			subject: () => subject,
			closed: () => false,
			onGranted: () => true,
			onEnded: (_authority, reason) => endings.push(reason),
		});
		control.arm(2000);
		control.paired("token-a");
		subject.workspaceRoot = "/work/other";
		boundary.status = { ...boundary.status, workspaceRoot: "/work/other" };
		expect(control.authorize("token-a", "prompt")).toBeNull();
		expect(endings).toEqual(["workspace-changed"]);
	});

	it("an operation the grant does not list takes the terminal path; the listed ones do not", async () => {
		const w = setup({ operations: ["prompt", "interrupt"] });
		const grant = await w.pair(true);
		expect((await w.held(grant)).operations).toEqual(["prompt", "interrupt"]);
		w.session.runActive = true;
		w.desk.hold = false;
		const steer = await w.intervene(grant, "steer", "left");
		expect(steer.body).toMatchObject({ state: "awaiting-approval", authorizedBy: null });
		expect(w.desk.applyCalls).toEqual([]);
		expect((await w.terminal.waitFor(1)).phrase).toMatch(/^APPROVE STEER /);
		// The grant is untouched by a request outside its scope.
		expect(await w.held(grant)).toMatchObject({ state: "active", sendsLeft: null });
	});

	it("never covers a message that is one of the terminal's own commands: it waits for the terminal, which says so", async () => {
		const w = setup();
		const grant = await w.pair(true);
		for (const text of ["revoke", "control", " pair\n", `attempt endo.attempt.${"a".repeat(32)}`]) {
			const reply = await w.prompt(grant, text);
			expect(reply.body, text).toMatchObject({ state: "awaiting-approval", authorizedBy: null });
			expect(w.session.promptCalls, text).toEqual([]);
			w.terminal.type("no");
			await settle(5);
		}
		// Words around them are ordinary messages, and the grant covers them.
		await w.prompt(grant, "revoke the old token in auth.ts");
		await settle(5);
		expect(w.session.promptCalls).toEqual(["revoke the old token in auth.ts"]);
		// Steer and queue the same; and such a steer does not jump a question already open on the terminal.
		w.session.runActive = true;
		w.desk.hold = false;
		const steer = await w.intervene(grant, "steer", "revoke");
		expect(steer.body).toMatchObject({ state: "awaiting-approval", authorizedBy: null });
		expect((await w.intervene(grant, "queue", "control")).status).toBe(409);
		expect(w.desk.applyCalls).toEqual([]);
		// The grant itself is untouched by them.
		expect(await w.held(grant)).toMatchObject({ state: "active", sendsLeft: null });
	});

	it("never covers an attempt's brief: it is approved on the terminal by its own phrase, grant or no grant", async () => {
		const root = realpathSync(mkdtempSync(join(tmpdir(), "endo-ux2-")));
		cleanup.push(() => rmSync(root, { recursive: true, force: true }));
		const tasks = new DevelopTasksStoreV0(root);
		const ok = <T>(r: { ok: true; value: T } | { ok: false; code: string }): T => {
			if (!r.ok) throw new Error(r.code);
			return r.value;
		};
		const project = ok(tasks.registerProject({ name: "demo", path: root, observedGitRoot: null }));
		const task = ok(tasks.createTask(project.id, { title: "Fix", acceptance: "tests pass" }, { select: true }));
		const attempts = new DevelopAttemptsStoreV0(root);
		const attempt = ok(
			new DevelopAttemptsServiceV0(tasks, attempts).prepare(project.id, task.id, { objective: "Do it" }),
		);
		const w = setup({
			attempts: new DevelopAttemptDispatchV0(tasks, attempts, { projectId: project.id, launchDirectory: root }),
		});
		const grant = await w.pair(true);
		const reply = await w.call("POST", "attempt/propose", { attemptId: attempt.id }, grant);
		expect(reply.status).toBe(202);
		expect(reply.body).toMatchObject({ state: "awaiting-approval", approved: false, authorizedBy: null });
		expect(w.session.promptCalls).toEqual([]);
		expect((await w.terminal.waitFor(1)).phrase).toMatch(/^APPROVE ATTEMPT [0-9a-f]{16}$/);
		expect((await w.held(grant)).sendsLeft).toBeNull();
		w.terminal.approve();
		await settle(20);
		expect(w.session.records.find((r) => r.kind === "workbench.prompt-authorized")!.payload.confirmation).toBe(
			"terminal",
		);
	});
});

const cleanup: (() => void)[] = [];
afterEach(() => {
	for (const done of cleanup.splice(0).reverse()) done();
});

describe("5. Expired or revoked: refused before dispatch", () => {
	it("an expired grant authorises nothing; the request waits for the terminal and nothing was sent", async () => {
		const w = setup({ lifetimeMs: 30 * MINUTE });
		const grant = await w.pair(true);
		w.clock.now += 30 * MINUTE - 1;
		await w.prompt(grant, "in time");
		await settle(5);
		expect(w.session.promptCalls).toEqual(["in time"]);
		w.clock.now += 1;
		const late = await w.prompt(grant, "late");
		expect(late.body).toMatchObject({ state: "awaiting-approval", approved: false });
		expect(w.session.promptCalls).toEqual(["in time"]);
		// The request is recorded as proposed, the grant as ended, and nothing as authorised or dispatched.
		expect(w.kinds().slice(-2)).toEqual(["workbench.prompt-proposed", "workbench.session-control-ended"]);
		expect(w.ended()).toEqual(["expired"]);
		expect(w.notices).toEqual(["granted", "ended:expired"]);
		// Using the grant never moved its end.
		expect(w.session.records[0]!.payload.expiresAt).toBe(new Date(1_700_000_000_000 + 30 * MINUTE).toISOString());
	});

	it("a configured budget is capped at the maximum, whatever the host asks for", async () => {
		const w = setup({ lifetimeMs: 24 * 60 * MINUTE });
		const grant = await w.pair(true);
		expect((await w.held(grant)).endsAtMs).toBe(w.clock.now + ENDO_SESSION_AUTHORITY_MAX_BUDGET_LIFETIME_MS_V0);
	});

	it("revoked on the terminal: the very next request is not sent", async () => {
		const w = setup();
		const grant = await w.pair(true);
		expect(w.broker.revokeSessionControl()).toBe(true);
		expect((await w.prompt(grant, "x")).body.state).toBe("awaiting-approval");
		expect(w.session.promptCalls).toEqual([]);
		expect(w.ended()).toEqual(["revoked-on-terminal"]);
		// The page is still paired: it can read and ask.
		expect((await w.status(grant)).paired).toBe(true);
		expect(w.broker.revokeSessionControl()).toBe(false);
	});

	it("revoking on the terminal also disarms a code that was never typed", async () => {
		const w = setup();
		const issued = w.broker.issuePairingCode({ control: true });
		expect(w.broker.sessionControl().authority.armed).toBe(true);
		// An unpaired caller is not told that such a code is waiting.
		expect((await w.held()).armed).toBe(false);
		w.broker.revokeSessionControl();
		const grant = (await w.call("POST", "pair", { code: issued.code })).body.grant as string;
		expect(await w.held(grant)).toMatchObject({ state: "none", armed: false });
		expect(w.kinds()).toEqual([]);
	});

	it("the holder can give the grant up; that can only reduce authority", async () => {
		const w = setup();
		const grant = await w.pair(true);
		expect((await w.call("POST", "session-control/revoke", { extend: true }, grant)).status).toBe(400);
		expect((await w.held(grant)).state).toBe("active");
		const revoked = await w.call("POST", "session-control/revoke", {}, grant);
		expect(revoked.status).toBe(200);
		expect(revoked.body.sessionControl).toMatchObject({ state: "none", ended: "revoked-by-page" });
		expect((await w.call("POST", "session-control/revoke", {}, grant)).status).toBe(409);
		expect((await w.prompt(grant, "x")).body.state).toBe("awaiting-approval");
		expect(w.session.promptCalls).toEqual([]);
	});

	it("the budget is a hard count: the send after the last one waits for the terminal", async () => {
		const w = setup({ maxSends: 3 });
		const grant = await w.pair(true);
		for (let i = 0; i < 3; i++) {
			await w.prompt(grant, `m${i}`);
			await settle(5);
		}
		expect(w.session.promptCalls).toHaveLength(3);
		expect((await w.prompt(grant, "m3")).body.state).toBe("awaiting-approval");
		expect(w.session.promptCalls).toHaveLength(3);
		expect(w.session.records.find((r) => r.kind === "workbench.session-control-ended")!.payload).toMatchObject({
			reason: "budget-spent",
			sends: 3,
		});
	});

	it("closing the session ends the grant before anything else", async () => {
		const w = setup();
		const grant = await w.pair(true);
		w.desk.finish();
		expect(w.ended()).toEqual(["closing"]);
		expect((await w.prompt(grant, "x")).status).toBe(409);
		expect(w.session.promptCalls).toEqual([]);
		await w.broker.dispose();
		expect(w.ended()).toEqual(["closing"]);
	});
});

describe("6. Replay and duplicates", () => {
	it("a repeated nonce returns the request already made: one send, one chain", async () => {
		const w = setup();
		const grant = await w.pair(true);
		const nonce = "n0nce-0123456789abcdef";
		const first = await w.prompt(grant, "once", { nonce });
		const replay = await w.prompt(grant, "once", { nonce });
		const again = await w.prompt(grant, "something else entirely", { nonce });
		await settle(5);
		expect(first.status).toBe(202);
		expect([replay.status, again.status]).toEqual([200, 200]);
		expect([replay.body.proposalId, again.body.proposalId]).toEqual([first.body.proposalId, first.body.proposalId]);
		expect(w.session.promptCalls).toEqual(["once"]);
		expect(w.kinds().filter((k) => k === "workbench.prompt-dispatched")).toHaveLength(1);
		expect((await w.held(grant)).sendsLeft).toBeNull();
		// Even long after it settled.
		expect((await w.prompt(grant, "once", { nonce })).status).toBe(200);
		expect(w.session.promptCalls).toEqual(["once"]);
	});

	it("a repeated steer nonce is one steer; a duplicate STOP is the one in flight", async () => {
		const w = setup();
		const grant = await w.pair(true);
		w.session.runActive = true;
		const nonce = "steer-nonce-0123456789";
		const first = await w.intervene(grant, "steer", "left", { nonce });
		const replay = await w.intervene(grant, "steer", "left", { nonce });
		expect([first.status, replay.status]).toEqual([202, 200]);
		expect(replay.body.proposalId).toBe(first.body.proposalId);
		expect(w.desk.applyCalls).toHaveLength(1);
		const stop = await w.interrupt(grant);
		const stopAgain = await w.interrupt(grant);
		expect([stop.status, stopAgain.status]).toEqual([202, 202]);
		expect(stopAgain.body.requestId).toBe(stop.body.requestId);
		expect(w.desk.applyCalls).toHaveLength(2);
		expect((await w.held(grant)).sendsLeft).toBeNull();
	});

	it("a nonce sent with a duplicate STOP names the STOP in flight: replayed in a later run it stops nothing", async () => {
		const w = setup();
		const grant = await w.pair(true);
		w.session.runActive = true;
		const target = w.session.runStartId;
		const first = await w.interrupt(grant);
		const nonce = "second-click-0123456789";
		const duplicate = await w.interrupt(grant, nonce, target);
		expect(duplicate.body.requestId).toBe(first.body.requestId);
		w.desk.release(first.body.requestId);
		await Promise.resolve();
		// The run ended; another is open. The old request, sent again, is still the old request.
		w.session.live_({ type: "agent_settled", record: {} });
		w.session.runId = "endo.event.fake.successor";
		w.session.live_({ type: "agent_start", record: {} });
		const replay = await w.interrupt(grant, nonce, target);
		expect([replay.status, replay.body.requestId]).toEqual([200, first.body.requestId]);
		expect((await w.interrupt(grant, nonce)).body).toEqual({ error: "stale-turn" });
		expect(w.desk.applyCalls).toHaveLength(1);
	});

	it("a page that paired again cannot reuse or read an earlier pairing's interruption", async () => {
		const w = setup();
		const first = await w.pair(true);
		w.session.runActive = true;
		const nonce = "after-repairing-0123456";
		const stop = await w.interrupt(first, nonce);
		const second = await w.pair(true);
		expect((await w.interrupt(second, nonce)).status).toBe(409);
		expect((await w.interrupt(second)).status).toBe(409);
		expect((await w.call("GET", `interrupt/${stop.body.requestId}`, null, second)).status).toBe(404);
		expect(w.desk.applyCalls).toHaveLength(1);
	});

	it("a nonce is not a credential and not free text", async () => {
		const w = setup();
		const grant = await w.pair(true);
		for (const nonce of ["short", "x".repeat(65), "has space 0123456789", 1234567890123456, null, { a: 1 }])
			expect((await w.prompt(grant, "x", { nonce })).status, String(nonce)).toBe(400);
		expect(w.session.promptCalls).toEqual([]);
		// Another pairing cannot fetch a request by guessing its nonce.
		const nonce = "shared-nonce-0123456789";
		await w.prompt(grant, "mine", { nonce });
		await settle(5);
		const other = await w.pair(false);
		expect((await w.prompt(other, "mine", { nonce })).status).toBe(409);
		expect(w.session.promptCalls).toEqual(["mine"]);
	});
});

describe("7. Reconnection and reload: no silent renewal", () => {
	it("a page that pairs again with a plain code holds no control, and the old token is dead", async () => {
		const w = setup();
		const first = await w.pair(true);
		await w.prompt(first, "before");
		await settle(5);
		// The page reloaded: its memory, and so its tokens, are gone. The operator types `pair` and the page pairs again.
		const second = await w.pair(false);
		expect(w.ended()).toEqual(["re-paired"]);
		expect(await w.held(second)).toMatchObject({
			state: "none",
			holder: false,
			ended: "re-paired",
		});
		expect((await w.prompt(second, "after")).body.state).toBe("awaiting-approval");
		expect((await w.prompt(first, "from the old page")).status).toBe(401);
		expect(w.session.promptCalls).toEqual(["before"]);
		// Nor does pairing a third time.
		const third = await w.pair(false);
		expect((await w.held(third)).state).toBe("none");
		expect(w.kinds().filter((k) => k === "workbench.session-control-granted")).toHaveLength(1);
	});

	it("an armed code is used once: the grant it made is not remade by it, and a plain code disarms an unused one", async () => {
		const w = setup();
		const issued = w.broker.issuePairingCode({ control: true });
		const grant = (await w.call("POST", "pair", { code: issued.code })).body.grant as string;
		expect((await w.held(grant)).state).toBe("active");
		expect((await w.call("POST", "pair", { code: issued.code })).status).toBe(401);
		// `control` then `pair` on the terminal: the plain code replaces the armed one, and carries nothing.
		w.broker.issuePairingCode({ control: true });
		const plain = w.broker.issuePairingCode();
		const next = (await w.call("POST", "pair", { code: plain.code })).body.grant as string;
		expect(await w.held(next)).toMatchObject({ state: "none", armed: false });
	});

	it("an armed code that expires unredeemed arms nothing", async () => {
		const w = setup();
		w.broker.issuePairingCode({ control: true });
		expect(w.broker.sessionControl().authority.armed).toBe(true);
		w.clock.now += 10 * MINUTE;
		expect(w.broker.sessionControl().authority.armed).toBe(false);
	});

	it("a code armed for one session grants nothing once another session is connected, even if the boundary follows it", async () => {
		const w = setup();
		const issued = w.broker.issuePairingCode({ control: true });
		w.session.piSessionId = "another-session";
		w.boundary!.status = { ...w.boundary!.status, session: "endo.session.pi.another-session" };
		const grant = (await w.call("POST", "pair", { code: issued.code })).body.grant as string;
		expect((await w.held(grant)).state).toBe("none");
		expect(w.kinds()).toEqual([]);
	});

	it("a wall clock that is set back does not lengthen a configured budget: its end is measured on a monotonic clock", () => {
		const wall = { now: 1_700_000_000_000 };
		const steady = { now: 5_000 };
		const endings: string[] = [];
		const control = new EndoSessionAuthorityV0({
			mode: "everyday",
			lifetimeMs: 30 * MINUTE,
			now: () => wall.now,
			monotonic: () => steady.now,
			subject: () => ({
				launchId: "a".repeat(16),
				session: SESSION,
				attachment: "pi.default",
				runner: RUNNER,
				workspaceRoot: WORKSPACE,
			}),
			closed: () => false,
			onGranted: () => true,
			onEnded: (_authority, reason) => endings.push(reason),
		});
		control.arm(wall.now + MINUTE);
		control.paired("token-a");
		steady.now += 29 * MINUTE;
		wall.now -= 24 * 60 * MINUTE; // set back a day
		expect(control.covers("token-a", "prompt")).toBe(true);
		steady.now += MINUTE;
		expect(control.authorize("token-a", "prompt")).toBeNull();
		expect(endings).toEqual(["expired"]);
		// And a wall clock set FORWARD ends it early, as the operator was told an end by that clock.
		control.arm(wall.now + MINUTE);
		control.paired("token-b");
		wall.now += 31 * MINUTE;
		expect(control.covers("token-b", "prompt")).toBe(false);
	});

	it("a new terminal `control` makes a NEW grant: a new id, a new end, a new budget, never an extension", async () => {
		const w = setup({ maxSends: 5 });
		const first = await w.pair(true);
		await w.prompt(first, "a");
		await settle(5);
		w.clock.now += 20 * MINUTE;
		const second = await w.pair(true);
		const granted = w.session.records.filter((r) => r.kind === "workbench.session-control-granted");
		expect(granted).toHaveLength(2);
		expect(granted[1]!.payload.grantId).not.toBe(granted[0]!.payload.grantId);
		expect(w.ended()).toEqual(["re-paired"]);
		expect(await w.held(second)).toMatchObject({
			state: "active",
			sendsLeft: 5,
			endsAtMs: null,
		});
		expect((await w.held(first)).holder).toBe(false);
	});

	it("a grant that cannot be recorded is not issued", async () => {
		const w = setup();
		w.session.failRecording = true;
		const grant = await w.pair(true);
		w.session.failRecording = false;
		expect((await w.held(grant)).state).toBe("none");
		expect((await w.prompt(grant, "x")).body.state).toBe("awaiting-approval");
		expect(w.notices).toEqual([]);
	});
});

describe("8. Concurrency and STOP", () => {
	it("a STOP is sent at once while a steer is still waiting for Pi's reply, in the order requested", async () => {
		const w = setup();
		const grant = await w.pair(true);
		w.session.runActive = true;
		const steer = await w.intervene(grant, "steer", "left");
		expect(steer.body.state).toBe("sent");
		const stop = await w.interrupt(grant);
		expect(stop.status).toBe(202);
		expect(stop.body).toMatchObject({ state: "pending", authorizedBy: "session-grant" });
		expect(w.desk.applyCalls).toEqual([steer.body.proposalId, stop.body.requestId]);
		expect(w.terminal.asked).toEqual([]);
		// Steer and queue are withheld while the stop is pending, as before.
		expect((await w.intervene(grant, "queue", "later")).status).toBe(409);
		w.desk.release(stop.body.requestId);
		w.desk.release(steer.body.proposalId);
		await Promise.resolve();
		expect((await w.call("GET", `interrupt/${stop.body.requestId}`, null, grant)).body.state).toBe("accepted");
	});

	it("a STOP under the grant does not wait behind a steer that is waiting for the terminal: it supersedes it and is sent", async () => {
		const w = setup({ operations: ["interrupt"] });
		const grant = await w.pair(true);
		w.session.runActive = true;
		const steer = await w.intervene(grant, "steer", "left");
		const question = await w.terminal.waitFor(1);
		const stop = await w.interrupt(grant);
		expect(stop.status).toBe(202);
		// The steer's phrase, typed in the same instant, is discarded: a superseded request is never sent.
		w.terminal.type(question.phrase);
		await settle(20);
		expect(w.desk.applyCalls).toEqual([stop.body.requestId]);
		expect(w.terminal.asked).toHaveLength(1);
		expect((await w.call("GET", `intervention/${steer.body.proposalId}`, null, grant)).body).toMatchObject({
			state: "refused",
			reason: "superseded-by-stop",
			approved: false,
		});
		expect(
			w.desk.authorizations.map((a) => a.authority.kind === "local-operator" && a.authority.confirmation),
		).toEqual(["session-authority"]);
	});

	it("a STOP under the grant is not held back by a prompt that is waiting for the terminal", async () => {
		const w = setup({ operations: ["interrupt"] });
		const grant = await w.pair(true);
		await w.prompt(grant, "needs the terminal");
		await w.terminal.waitFor(1);
		// A run opens meanwhile (the only way the two meet).
		w.session.runActive = true;
		const offers = (await w.status(grant)).offers;
		expect(offers.stop.offered).toBe(true);
		// A page WITHOUT the grant's standing is still told to wait, as on main.
		expect((await w.status()).offers.stop.offered).toBe(false);
		const stop = await w.interrupt(grant);
		expect(stop.status).toBe(202);
		expect(w.desk.applyCalls).toEqual([stop.body.requestId]);
		expect(w.terminal.asked).toHaveLength(1);
	});

	it("many requests at once: each covered one is sent once, in arrival order, and none is asked of the terminal", async () => {
		const w = setup();
		const grant = await w.pair(true);
		w.session.runActive = true;
		w.desk.hold = false;
		const replies = await Promise.all([
			w.intervene(grant, "steer", "one"),
			w.intervene(grant, "queue", "two"),
			w.intervene(grant, "steer", "three"),
			w.interrupt(grant),
			w.intervene(grant, "steer", "four"),
		]);
		await settle(10);
		// The stop is pending when the last steer arrives, so that one is refused before anything is recorded.
		expect(replies.map((r) => r.status)).toEqual([202, 202, 202, 202, 409]);
		expect(w.desk.applyCalls).toEqual(replies.slice(0, 4).map((r) => r.body.proposalId ?? r.body.requestId));
		expect(w.terminal.asked).toEqual([]);
	});

	it("a second prompt while one is being sent is refused, not queued behind it", async () => {
		const w = setup();
		const grant = await w.pair(true);
		let release: (value: string) => void = () => {};
		w.session.promptResult = () =>
			new Promise((resolve) => {
				release = resolve;
			});
		const first = await w.prompt(grant, "one");
		expect(first.body.state).toBe("dispatching");
		expect((await w.prompt(grant, "two")).status).toBe(409);
		release("started");
		await settle(5);
		expect(w.session.promptCalls).toEqual(["one"]);
	});
});

describe("9. A compromised page cannot widen its authority", () => {
	it("no member of a request selects a mode, a scope or a lifetime: an unknown member refuses the request whole", async () => {
		const w = setup({ operations: ["prompt"], maxSends: 2 });
		const grant = await w.pair(true);
		for (const extra of [
			{ mode: "everyday" },
			{ sessionControl: true },
			{ authorizedBy: "terminal" },
			{ operations: ["interrupt"] },
			{ expiresAtMs: 9e15 },
			{ confirmation: "terminal" },
			{ grant },
		])
			expect((await w.prompt(grant, "x", extra)).status, JSON.stringify(extra)).toBe(400);
		w.session.runActive = true;
		expect((await w.intervene(grant, "stop", undefined, { authorizedBy: "session-grant" })).status).toBe(400);
		expect((await w.intervene(grant, "approve")).status).toBe(400);
		expect(w.session.promptCalls).toEqual([]);
		expect(w.desk.applyCalls).toEqual([]);
		expect(await w.held(grant)).toMatchObject({ operations: ["prompt"], sendsLeft: 2 });
	});

	it("no route issues, arms, extends or describes a grant", async () => {
		const w = setup();
		const grant = await w.pair(false);
		for (const route of [
			"session-control",
			"session-control/grant",
			"session-control/arm",
			"session-control/extend",
			"session-control/renew",
			"session-control/issue",
			"mode",
			"mode/everyday",
			"control",
		]) {
			expect((await w.call("POST", route, {}, grant)).status, route).toBe(404);
			expect((await w.call("GET", route, null, grant)).status, route).toBe(404);
		}
		// Asking for control while pairing changes nothing: the code decides, and this one was plain.
		const plain = w.broker.issuePairingCode();
		const token = (await w.call("POST", "pair", { code: plain.code, control: true, mode: "everyday" })).body
			.grant as string;
		expect((await w.held(token)).state).toBe("none");
		expect((await w.call("POST", "session-control/revoke", {}, token)).status).toBe(409);
		expect(w.kinds()).toEqual([]);
	});

	it("only the holder is told the scope, and only the holder's requests are covered", async () => {
		const w = setup();
		const grant = await w.pair(true);
		const anonymous = await w.authority();
		expect(anonymous.authority).toMatchObject({
			state: "active",
			holder: false,
			authorityId: null,
			operations: [],
			sendsLeft: null,
			workspaceRoot: null,
		});
		expect(JSON.stringify(anonymous)).not.toContain(WORKSPACE);
		for (const token of [null, "", "x".repeat(43), `${grant}x`, grant.slice(0, -1)])
			expect((await w.call("POST", "prompt/propose", { message: "x" }, token)).status, String(token)).toBe(401);
		expect((await w.call("POST", "session-control/revoke", {}, null)).status).toBe(401);
		expect(w.session.promptCalls).toEqual([]);
		expect((await w.held(grant)).state).toBe("active");
	});

	it("the grant's own holder check is exact (the contract)", () => {
		const control = new EndoSessionAuthorityV0({
			mode: "everyday",
			now: () => 1000,
			subject: () => ({
				launchId: "a".repeat(16),
				session: SESSION,
				attachment: "pi.default",
				runner: RUNNER,
				workspaceRoot: WORKSPACE,
			}),
			closed: () => false,
			onGranted: () => true,
			onEnded: () => {},
		});
		control.arm(2000);
		control.paired("the-holder-token");
		for (const token of [null, "", "the-holder-toke", "the-holder-token ", "THE-HOLDER-TOKEN", "another-token-xx"]) {
			expect(control.covers(token, "prompt"), String(token)).toBe(false);
			expect(control.authorize(token, "prompt"), String(token)).toBeNull();
			expect(control.relinquish(token), String(token)).toBe(false);
		}
		expect(control.covers("the-holder-token", "prompt")).toBe(true);
		expect(control.view("another-token-xx").authority).toMatchObject({
			holder: false,
			workspaceRoot: null,
			authorityId: null,
		});
		expect(() => new EndoSessionAuthorityV0({ ...({} as any), mode: "root" })).toThrow("unknown interaction mode");
		expect(
			() =>
				new EndoSessionAuthorityV0({
					mode: "everyday",
					operations: ["prompt", "attempt" as never],
					now: () => 0,
					subject: () => ({ launchId: "", session: null, attachment: "", runner: null, workspaceRoot: "" }),
					closed: () => false,
					onGranted: () => true,
					onEnded: () => {},
				}),
		).toThrow("covers only prompt, steer, queue and interrupt");
	});
});

describe("10. Protection is reported, never implied; a required profile fails closed", () => {
	it("an Everyday authority needs no execution boundary: a weak, absent or unreadable observation is reported, not gated", async () => {
		const cases: [string, (b: Boundary) => void][] = [
			["unknown", change({ state: "unknown" })],
			["not enforced", change({ state: "not-enforced" })],
			["throws", unreadable],
			["level none", change({ level: "none" })],
			["no mechanism", change({ mechanism: null })],
			["another session", change({ session: "endo.session.pi.other" })],
			["no session", change({ session: null })],
			["another workspace", change({ workspaceRoot: "/elsewhere" })],
			["malformed", replace({ state: "enforced" } as never)],
			["a truthy lie", change({ state: "yes" as never })],
		];
		for (const [name, weaken] of cases) {
			const boundary = new Boundary();
			weaken(boundary);
			const w = setup({ boundary });
			const issued = w.broker.issuePairingCode({ control: true });
			expect(issued.authority, name).not.toBeNull();
			const grant = (await w.call("POST", "pair", { code: issued.code })).body.grant as string;
			const status = await w.status(grant);
			// Everyday is usable, and the status says exactly what the provider observed — never `enforced` unless it said so.
			expect(status.mode.effective, name).toBe("everyday");
			// `profile` is served on `GET authority`, not in `status`: the page's status gate reads that shape exactly.
			expect((await w.authority(grant)).protection.profile, name).toBe("none");
			expect((await w.held(grant)).state, name).toBe("active");
			// The recorded authority names containment only when it was observed as enforced.
			expect(w.session.records[0]!.payload, name).toMatchObject({ protection: { level: "none", mechanism: null } });
		}
		const w = setup({ boundary: null });
		const issued = w.broker.issuePairingCode({ control: true });
		expect(issued.authority).not.toBeNull();
		const grant = (await w.call("POST", "pair", { code: issued.code })).body.grant as string;
		expect((await w.status(grant)).protection).toMatchObject({
			state: "not-enforced",
			limitations: ["No execution boundary is configured for this launch."],
		});
		await w.prompt(grant, "x");
		await settle(5);
		expect(w.session.promptCalls).toEqual(["x"]);
		expect(w.terminal.asked).toEqual([]);
	});

	it("a launch that requires a protection profile issues no authority until the profile is observed as enforced", async () => {
		for (const [name, weaken, profile] of [
			["nothing enforced", change({ state: "not-enforced", level: "none", mechanism: null }), "workspace"],
			["unreadable", unreadable, "restricted"],
			["too weak for restricted", () => {}, "restricted"],
			["another session", change({ session: "endo.session.pi.other" }), "workspace"],
		] as [string, (b: Boundary) => void, EndoProtectionProfileV0][]) {
			const boundary = new Boundary();
			weaken(boundary);
			const w = setup({ boundary, profile });
			const issued = w.broker.issuePairingCode({ control: true });
			expect(issued.authority, name).toBeNull();
			expect(issued.refused, name).toEqual(expect.any(String));
			const grant = (await w.call("POST", "pair", { code: issued.code })).body.grant as string;
			const status = await w.status(grant);
			expect(status.mode.effective, name).toBe("strict");
			expect((await w.authority(grant)).protection.profile, name).toBe(profile);
			expect((await w.held(grant)).state, name).toBe("none");
			expect((await w.prompt(grant, "x")).body.state, name).toBe("awaiting-approval");
			expect(w.session.promptCalls, name).toEqual([]);
			expect(w.kinds(), name).toEqual(["workbench.prompt-proposed"]);
		}
		const none = setup({ boundary: null, profile: "workspace" });
		expect(none.broker.issuePairingCode({ control: true }).refused).toBe(
			"No execution boundary is configured for this launch.",
		);
	});

	it("an unknown interaction mode or protection profile is refused at construction: nothing unparsed becomes Everyday", () => {
		const common = {
			now: () => 0,
			subject: () => ({ launchId: "", session: null, attachment: "", runner: null, workspaceRoot: "" }),
			closed: () => false,
			onGranted: () => true,
			onEnded: () => {},
		};
		expect(() => new EndoSessionAuthorityV0({ ...common, mode: "root" as never })).toThrow(
			"unknown interaction mode",
		);
		expect(() => new EndoSessionAuthorityV0({ ...common, mode: "everyday", profile: "root" as never })).toThrow(
			"unknown protection profile",
		);
	});

	it("Protected is a protection profile: Everyday interaction that requires the restricted level", async () => {
		const boundary = new Boundary();
		boundary.status = { ...boundary.status, level: "restricted" };
		const w = setup({ boundary, mode: "everyday", profile: "restricted" });
		const grant = await w.pair(true);
		expect((await w.status(grant)).mode).toMatchObject({ requested: "everyday", effective: "everyday" });
		expect((await w.status(grant)).protection).toMatchObject({ level: "restricted" });
		expect((await w.authority(grant)).protection).toMatchObject({ profile: "restricted", level: "restricted" });
		expect(w.session.records[0]!.payload).toMatchObject({
			mode: "everyday",
			basis: "trusted-local-operator",
			protection: { level: "restricted" },
		});
		boundary.status = { ...boundary.status, level: "workspace" };
		expect((await w.prompt(grant, "x")).body.state).toBe("awaiting-approval");
		expect(w.ended()).toEqual(["protection-lost"]);
	});

	it("a boundary that is lost mid-session ends a required profile's authority at the next use, before anything is sent", async () => {
		for (const lose of [change({ state: "not-enforced" }), unreadable, change({ level: "none" })]) {
			const w = setup({ profile: "workspace" });
			const grant = await w.pair(true);
			w.session.runActive = true;
			await w.intervene(grant, "steer", "ok");
			expect(w.desk.applyCalls).toHaveLength(1);
			lose(w.boundary!);
			const stop = await w.interrupt(grant);
			expect(stop).toMatchObject({ status: 409, body: { error: "needs-terminal" } });
			expect(w.terminal.asked).toHaveLength(0);
			expect(w.desk.applyCalls).toHaveLength(1);
			expect(w.ended()).toEqual(["protection-lost"]);
			expect((await w.status(grant)).mode.effective).toBe("strict");
			// The boundary coming back does not bring the authority back.
			w.boundary!.throws = false;
			w.boundary!.status = new Boundary().status;
			expect(await w.held(grant)).toMatchObject({ state: "none", ended: "protection-lost" });
		}
	});

	it("a boundary seen as lost by ANY observation ends a required profile's authority, even if it is back before the next use", async () => {
		const w = setup({ profile: "workspace" });
		const grant = await w.pair(true);
		const good = w.boundary!.status;
		w.boundary!.status = { ...good, state: "not-enforced" };
		// The terminal asks for a new code (`control`): that observes the boundary, finds it gone, and the authority ends there.
		expect(w.broker.issuePairingCode({ control: true }).authority).toBeNull();
		expect(w.ended()).toEqual(["protection-lost"]);
		w.boundary!.status = good;
		expect((await w.prompt(grant, "x")).body.state).toBe("awaiting-approval");
		expect(w.session.promptCalls).toEqual([]);
	});

	it("a boundary that flickers between two observations of one check still ends a required profile's authority", () => {
		const good = new Boundary().status;
		let calls = 0;
		let flickerAt = -1;
		const endings: string[] = [];
		const control = new EndoSessionAuthorityV0({
			mode: "everyday",
			profile: "workspace",
			protection: { observe: () => (++calls === flickerAt ? { ...good, state: "not-enforced" } : good) },
			now: () => 1000,
			subject: () => ({
				launchId: "a".repeat(16),
				session: SESSION,
				attachment: "pi.default",
				runner: RUNNER,
				workspaceRoot: WORKSPACE,
			}),
			closed: () => false,
			onGranted: () => true,
			onEnded: (_authority, reason) => endings.push(reason),
		});
		control.arm(2000);
		control.paired("token-a");
		// The standing check sees it enforced; the availability observation right after it does not.
		flickerAt = calls + 2;
		expect(control.availability().available).toBe(false);
		expect(endings).toEqual(["protection-lost"]);
		expect(control.authorize("token-a", "prompt")).toBeNull();
		// And a status never describes an authority that its own observation just ended.
		control.arm(2000);
		control.paired("token-b");
		flickerAt = calls + 2;
		expect(control.view("token-b").authority).toMatchObject({
			state: "none",
			holder: false,
			ended: "protection-lost",
		});
	});

	it("the boundary is observed again at every use of a profile that requires one, not remembered from the issue", async () => {
		const w = setup({ profile: "workspace" });
		const grant = await w.pair(true);
		const before = w.boundary!.observations;
		await w.prompt(grant, "a");
		await settle(5);
		expect(w.boundary!.observations).toBeGreaterThan(before);
	});

	it("the observation is accepted only when well formed, and holds only for the exact subject", () => {
		const good = new Boundary().status;
		expect(endoObserveProtectionV0(undefined).state).toBe("not-enforced");
		expect(endoObserveProtectionV0({ observe: () => good })).toEqual(good);
		expect(endoObserveProtectionV0({ observe: () => null as never }).state).toBe("unknown");
		expect(endoObserveProtectionV0({ observe: () => ({ ...good, limitations: "none" as never }) }).state).toBe(
			"unknown",
		);
		expect(endoObserveProtectionV0({ observe: () => ({ ...good, level: "total" as never }) }).state).toBe("unknown");
		const flood = endoObserveProtectionV0({
			observe: () => ({
				...good,
				state: "not-enforced",
				limitations: Array.from({ length: 50 }, () => "x".repeat(5000)),
			}),
		});
		expect(flood.limitations).toHaveLength(8);
		expect(flood.limitations[0]).toHaveLength(300);
		const subject = { session: SESSION, workspaceRoot: WORKSPACE };
		expect(endoProtectionHoldsV0(good, "workspace", subject)).toBe(true);
		expect(endoProtectionHoldsV0(good, "restricted", subject)).toBe(false);
		expect(endoProtectionHoldsV0(good, "none", subject)).toBe(false);
		expect(endoProtectionHoldsV0({ ...good, level: "restricted" }, "workspace", subject)).toBe(true);
		expect(endoProtectionHoldsV0(good, "workspace", { ...subject, workspaceRoot: `${WORKSPACE}/` })).toBe(false);
	});

	it("the production provider never reports an enforced boundary, on any host, and says what it found", () => {
		const hosts = [
			{ uid: () => 1000, writable: () => false, read: () => null },
			{ uid: () => 1000, writable: (p: string) => p === "/run/docker.sock", read: () => "1\n" },
			{ uid: () => 0, writable: () => true, read: () => "0\n" },
			{ uid: () => null, writable: () => false, read: () => null },
		];
		for (const facts of hosts) {
			const status = hostExecutionProtectionV0(facts).observe();
			expect(status).toMatchObject({ state: "not-enforced", level: "none", mechanism: null, session: null });
			expect(status.limitations[0]).toContain("No attested execution boundary is available for this launch.");
		}
		const privileged = hostExecutionLimitationsV0(hosts[1]!);
		expect(privileged.join("\n")).toContain("the Docker daemon's socket (/run/docker.sock)");
		expect(privileged.join("\n")).toContain("a route to root");
		expect(privileged.join("\n")).toContain("dev.tty.legacy_tiocsti=1");
		const root = hostExecutionLimitationsV0(hosts[2]!);
		expect(root.join("\n")).toContain("This process is root");
		expect(root.join("\n")).toContain("the system libvirt socket");
		expect(root.filter((line) => line.includes("Docker"))).toHaveLength(1);
		expect(hostExecutionLimitationsV0(hosts[0]!)).toHaveLength(1);
		// With the real provider wired in, Everyday authority exists and containment does not: the launch says so plainly, and only a
		// launch that REQUIRES a profile is refused before it starts.
		const w = setup({ boundary: hostExecutionProtectionV0() as Boundary });
		expect(w.broker.issuePairingCode({ control: true }).authority).not.toBeNull();
		expect(w.broker.sessionControl().mode).toMatchObject({ requested: "everyday", effective: "everyday" });
		expect(w.broker.sessionControl().protection.state).toBe("not-enforced");
		expect(w.broker.sessionControl().protection.limitations.length).toBeGreaterThan(0);
		const required = setup({ profile: "workspace", boundary: hostExecutionProtectionV0() as Boundary });
		expect(required.broker.issuePairingCode({ control: true }).authority).toBeNull();
		expect(required.broker.sessionControl().mode).toMatchObject({ requested: "everyday", effective: "strict" });
	});
});

describe("12. Evidence and privacy", () => {
	it("records no prompt text, path, pairing code or token, and claims nothing it did not see", async () => {
		const w = setup();
		const issued = w.broker.issuePairingCode({ control: true });
		const grant = (await w.call("POST", "pair", { code: issued.code })).body.grant as string;
		await w.prompt(grant, `do it ${SECRET}`);
		await settle(5);
		w.session.runActive = true;
		w.desk.hold = false;
		await w.intervene(grant, "steer", `steer ${SECRET}`);
		await w.interrupt(grant);
		await settle(5);
		w.broker.revokeSessionControl();
		const everything = JSON.stringify([w.session.records, w.desk.authorizations, w.desk.refusals]);
		for (const forbidden of [SECRET, WORKSPACE, "CANARY", grant, issued.code, "verified", "approved by the operator"])
			expect(everything).not.toContain(forbidden);
		const granted = w.session.records[0]!.payload;
		expect(Object.keys(granted).sort()).toEqual([
			"attachment",
			"basis",
			"confirmation",
			"expiresAt",
			"grantId",
			"issuedAt",
			"launchId",
			"maxSends",
			"mode",
			"operations",
			"protection",
			"runner",
			"schemaVersion",
			"session",
			"workspace",
		]);
		expect(granted).toMatchObject({
			session: SESSION,
			attachment: "pi.default",
			launchId: w.broker.launchId,
			mode: "everyday",
			operations: ["prompt", "steer", "queue", "interrupt"],
			protection: { level: "workspace", mechanism: "test-stand-in.v0" },
			confirmation: "terminal-pairing-code",
			// No configured budget: the record says "none" rather than an implied ceiling.
			maxSends: null,
			expiresAt: null,
			basis: "trusted-local-operator",
		});
		expect(granted.workspace).toMatchObject({
			algorithm: "hmac-sha256",
			value: expect.stringMatching(/^[0-9a-f]{64}$/),
		});
		expect(w.session.records.at(-1)!.payload).toMatchObject({ reason: "revoked-on-terminal", sends: 3 });
		// The statuses a page reads carry no text either; and the unpaired one no scope.
		expect(JSON.stringify(await w.status(grant))).not.toContain(SECRET);
		expect(JSON.stringify(await w.status())).not.toContain(grant);
	});

	it("the record schema is closed: a grant-authorised send names its grant, a typed one names none, and nothing free-form fits", () => {
		const proposalId = `endo.evidence.workbench-prompt-${"a".repeat(32)}`;
		const grantId = `endo.evidence.workbench-session-grant-${"b".repeat(32)}`;
		const authorityId = `endo.evidence.workbench-session-authority-${"b".repeat(32)}`;
		const authorized = (extra: Record<string, unknown>) =>
			endoWorkbenchPayloadProblemV0("workbench.prompt-authorized", {
				schemaVersion: ENDO_WORKBENCH_SCHEMA_V0,
				proposalId,
				proposalDigest: "c".repeat(64),
				decision: "allow",
				decidedAt: "2026-11-16T00:00:00.000Z",
				...extra,
			} as never);
		expect(authorized({ confirmation: "terminal" })).toBeNull();
		expect(authorized({ confirmation: "terminal-code" })).toBeNull();
		expect(authorized({ confirmation: "session-authority", sessionAuthority: authorityId })).toBeNull();
		expect(authorized({ confirmation: "session-grant" })).toBe("unexpected members");
		expect(authorized({ confirmation: "session-grant", sessionGrant: "anything" })).toContain(
			"sessionGrant must name",
		);
		expect(authorized({ confirmation: "session-authority", sessionAuthority: authorityId, decision: "deny" })).toBe(
			"a session authority only allows",
		);
		expect(authorized({ confirmation: "terminal", sessionGrant: grantId })).toBe("unexpected members");
		expect(authorized({ confirmation: "browser" })).toContain("confirmation must be");
		const granted = {
			schemaVersion: ENDO_WORKBENCH_SCHEMA_V0,
			grantId,
			session: SESSION,
			attachment: "pi.default",
			launchId: "0123456789abcdef",
			mode: "everyday",
			operations: ["prompt", "interrupt"],
			workspace: { algorithm: "hmac-sha256", keyId: "k", value: "d".repeat(64) },
			protection: { level: "workspace", mechanism: "some-sandbox.v0" },
			confirmation: "terminal-pairing-code",
			issuedAt: "2026-11-16T00:00:00.000Z",
			expiresAt: "2026-11-16T00:30:00.000Z",
			maxSends: 200,
		};
		const problem = (change: Record<string, unknown>) =>
			endoWorkbenchPayloadProblemV0("workbench.session-control-granted", { ...granted, ...change } as never);
		expect(problem({})).toBeNull();
		expect(problem({ workspace: "/home/operator/project" })).toBe("workspace must be a keyed digest");
		expect(problem({ workspaceRoot: "/home/operator/project" })).toBe("unexpected members");
		expect(problem({ mode: "strict" })).toBeNull();
		expect(problem({ mode: "protected" })).toBeNull();
		expect(problem({ mode: "root" })).toContain("mode must be");
		expect(problem({ operations: ["prompt", "attempt"] })).toContain("operations must be");
		expect(problem({ operations: ["prompt", "prompt"] })).toContain("operations must be");
		expect(problem({ operations: [] })).toContain("operations must be");
		expect(problem({ protection: { level: "none", mechanism: "x" } })).toContain("protection must name");
		expect(problem({ protection: { level: "workspace", mechanism: "Free text here" } })).toContain(
			"protection must name",
		);
		expect(problem({ confirmation: "browser" })).toContain("confirmation must be");
		expect(problem({ expiresAt: "2026-11-17T00:00:00.000Z" })).toBe("a configured budget lives at most one hour");
		expect(problem({ expiresAt: "2026-11-15T00:00:00.000Z" })).toBe("a configured budget lives at most one hour");
		expect(problem({ maxSends: 0 })).toContain("maxSends");
		const ended = (change: Record<string, unknown>) =>
			endoWorkbenchPayloadProblemV0("workbench.session-control-ended", {
				schemaVersion: ENDO_WORKBENCH_SCHEMA_V0,
				grantId,
				reason: "expired",
				sends: 3,
				endedAt: "2026-11-16T00:30:00.000Z",
				...change,
			} as never);
		expect(ended({})).toBeNull();
		expect(ended({ reason: "because" })).toBe("unknown end reason");
		expect(ended({ note: "free text" })).toBe("unexpected members");
		expect([...ENDO_WORKBENCH_GRANT_END_REASONS_V0]).toEqual([...ENDO_SESSION_AUTHORITY_END_REASONS_V0]);
	});
});
