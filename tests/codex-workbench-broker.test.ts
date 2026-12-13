import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { runCodexLocalProtocolCheckV0 } from "../adapters/codex/checks.ts";
import { buildCodexNativeApprovalDecisionV0, CodexLiveControllerV0 } from "../adapters/codex/controller.ts";
import { CodexDevelopAdapterV0, type CodexNativeApprovalHandlerV0 } from "../adapters/codex/develop-adapter.ts";
import {
	CodexLiveTranscriptV0,
	LIVE_TRANSCRIPT_MAX_BYTES_V0,
	LIVE_TRANSCRIPT_MAX_ITEMS_V0,
} from "../adapters/codex/live-transcript.ts";
import {
	type CodexWorkbenchApprovalContextV0,
	type CodexWorkbenchApproverV0,
	CodexWorkbenchBrokerV0,
} from "../adapters/codex/workbench.ts";
import { GitProjectInspectorV0 } from "../adapters/git/project-inspector.ts";
import { codexSessionCommand } from "../cli/codex.ts";
import { developCommand } from "../cli/harness.ts";
import { launchEndoCockpitV0 } from "../cockpit-http/host.ts";
import { ENDO_WORKBENCH_BARE_COMMANDS_V0 } from "../protocol/workbench.ts";
import { type EndoWorkbenchRunTargetV0, endoWorkbenchRunPinV0 } from "../protocol/workbench-http.ts";
import { endoStoreSessionLogV0 } from "../storage/event-store-read.ts";
import { acquireEndoEventStoreWriterLockV0 } from "../storage/writer-lock.ts";
import { presentLiveWorkbenchSession } from "../studio-ui/src/model/develop-session.ts";
import { readWorkbenchStatus, readWorkbenchTranscript } from "../studio-ui/src/model/workbench-wire.ts";
import { readEventLogBytesV0 } from "./helpers/event-log-bytes.ts";

const FAKE_CODEX = fileURLToPath(new URL("./fixtures/fake-codex-app-server.mjs", import.meta.url));
let UI_DIR = "";

beforeAll(async () => {
	const { ensureSharedStudioUiDir } = await import("./helpers/studio-ui-build.ts");
	UI_DIR = await ensureSharedStudioUiDir();
}, 90_000);

const tempDirs: string[] = [];
const cleanups: Array<() => Promise<void> | void> = [];

function makeTempDir(prefix: string): string {
	const dir = mkdtempSync(join(tmpdir(), prefix));
	tempDirs.push(dir);
	return dir;
}

function makeGitRepo(): string {
	const repo = makeTempDir("endo-codex-wb-repo-");
	execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repo });
	execFileSync("git", ["config", "user.email", "test@example.invalid"], { cwd: repo });
	execFileSync("git", ["config", "user.name", "Endo Test"], { cwd: repo });
	writeFileSync(join(repo, "README.md"), "# synthetic codex workbench repo\n");
	execFileSync("git", ["add", "README.md"], { cwd: repo });
	execFileSync("git", ["commit", "-q", "-m", "init"], { cwd: repo });
	writeFileSync(join(repo, "README.md"), "# synthetic codex workbench repo\nmodified line\n");
	return repo;
}

afterEach(async () => {
	while (cleanups.length > 0) {
		const fn = cleanups.pop()!;
		await fn();
	}
	while (tempDirs.length > 0) {
		const dir = tempDirs.pop()!;
		rmSync(dir, { recursive: true, force: true });
	}
});

async function createCodexBroker(
	options: {
		scenario?: string;
		approver?: CodexWorkbenchApproverV0;
		onNativeApprovalRequest?: CodexNativeApprovalHandlerV0;
		withGit?: boolean;
		now?: () => number;
		approvalWindowMs?: number;
		admitSteer?: boolean;
		wireLog?: string;
		/** A session authority for the launch (DEVELOP-EVERYDAY-FIRST-001); absent is Strict. */
		control?: { mode: "everyday" | "strict"; profile?: "none" | "workspace" | "restricted"; maxSends?: number };
	} = {},
) {
	const root = makeTempDir("endo-codex-wb-store-");
	const cwd = options.withGit ? makeGitRepo() : makeTempDir("endo-codex-wb-cwd-");
	const baseEnv = Object.fromEntries(
		Object.entries(process.env).filter((entry): entry is [string, string] => typeof entry[1] === "string"),
	);
	const env = {
		...baseEnv,
		ENDO_DIGEST_KEY_FILE: join(root, "digest-key.json"),
		...(options.wireLog === undefined ? {} : { FAKE_CODEX_LOG_FILE: options.wireLog }),
		...(options.scenario === undefined ? {} : { FAKE_CODEX_SCENARIO: options.scenario }),
	};
	const check = await runCodexLocalProtocolCheckV0({
		root,
		attachment: "codex.wb",
		executable: FAKE_CODEX,
		checkCwd: cwd,
		env: baseEnv,
	});
	const startCap = check.capabilityState.capabilities.find((entry) => entry.capability === "codex.turn.start")!;
	const capabilityState = options.admitSteer
		? {
				...check.capabilityState,
				capabilities: check.capabilityState.capabilities.map((entry) =>
					entry.capability === "codex.turn.steer"
						? { ...startCap, capability: "codex.turn.steer", reason: "test-admitted" }
						: entry,
				),
			}
		: check.capabilityState;
	const adapter = new CodexDevelopAdapterV0({
		root,
		attachmentId: "codex.wb",
		projectScope: cwd,
		executable: FAKE_CODEX,
		env,
		fingerprint: check.fingerprint,
		capabilityState,
		sandboxMode: "read-only",
		ephemeral: true,
		...(options.now === undefined ? {} : { now: options.now }),
		...(options.onNativeApprovalRequest === undefined
			? {}
			: { onNativeApprovalRequest: options.onNativeApprovalRequest }),
	});
	const broker = new CodexWorkbenchBrokerV0({
		adapter,
		approver:
			options.approver ??
			(async () => ({
				approved: true,
				mechanism: "terminal-phrase",
			})),
		...(options.withGit ? { project: new GitProjectInspectorV0({ cwd }) } : {}),
		...(options.now === undefined ? {} : { now: options.now }),
		...(options.approvalWindowMs === undefined ? {} : { approvalWindowMs: options.approvalWindowMs }),
		...(options.control === undefined
			? {}
			: {
					control: {
						mode: options.control.mode,
						...(options.control.profile === undefined || options.control.profile === "none"
							? {}
							: { profile: options.control.profile }),
						workspaceRoot: realpathSync(cwd),
						...(options.control.maxSends === undefined ? {} : { maxSends: options.control.maxSends }),
					},
				}),
	});
	await adapter.open();
	cleanups.push(async () => {
		await broker.dispose();
		await adapter.close();
	});
	return { root, cwd, adapter, broker };
}

async function waitUntil(pred: () => boolean | Promise<boolean>, timeoutMs = 4_000): Promise<void> {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		if (await pred()) return;
		await new Promise((r) => setTimeout(r, 15));
	}
	throw new Error("timed out waiting for condition");
}

describe("CodexWorkbenchBrokerV0 — authority, privacy, wire validation, and negative controls", () => {
	it("cannot approve a browser prompt after the Codex instance changes", async () => {
		let answer!: (decision: { approved: true; mechanism: "terminal-phrase" }) => void;
		const { adapter, broker } = await createCodexBroker({
			approver: () =>
				new Promise((resolve) => {
					answer = resolve;
				}),
		});
		const dispatch = vi.spyOn(broker.controller, "requestPrompt");
		const call = (method: "GET" | "POST", route: string[], body: unknown, grant: string | null, target?: string) =>
			broker.handle({ method, route, query: "", body, grant, ...(target === undefined ? {} : { target }) });
		const paired = await call("POST", ["pair"], { code: broker.issuePairingCode().code }, null);
		expect(paired.status).toBe(200);
		const { grant } = paired.body as { grant: string };
		const read = await call("GET", ["status"], null, grant);
		const target = readWorkbenchStatus(read.body)!.target!;
		expect(target).toMatch(/^[a-f0-9]{64}$/);
		const proposal = await call("POST", ["prompt", "propose"], { message: "old instance" }, grant, target);
		expect(proposal.status).toBe(202);
		await waitUntil(() => answer !== undefined);
		const thread = adapter.threadId;
		adapter.rotateInstance();
		expect(adapter.threadId).toBe(thread);
		answer({ approved: true, mechanism: "terminal-phrase" });
		expect(dispatch).toHaveBeenCalledTimes(1);
		await expect(dispatch.mock.results[0]!.value).resolves.toMatchObject({ status: "refused" });
		expect(readWorkbenchStatus((await call("GET", ["status"], null, grant)).body)).toMatchObject({
			paired: false,
			command: null,
		});
		expect(adapter.activeTurnId).toBeNull();
		for (const body of [{ operation: "stop" }, { operation: "steer", message: "stale" }]) {
			const refused = await call("POST", ["intervention", "propose"], body, grant, target);
			expect(refused).toEqual({ status: 409, body: { error: "stale-target" } });
		}
	});
	it("redacts private fields when unpaired, validates through Studio wire gates, and enforces Strict-only mode", async () => {
		const { broker } = await createCodexBroker({ withGit: true });

		// Unpaired status is valid under Studio's closed wire gate and hides private coordinates/usage/approvals.
		const unp = await broker.handle({ method: "GET", route: ["status"], query: "", grant: null, body: undefined });
		expect(unp.status).toBe(200);
		const parsedUnp = readWorkbenchStatus(unp.body);
		expect(parsedUnp).not.toBeNull();
		expect(parsedUnp!.harness).toBe("codex");
		expect(parsedUnp!.paired).toBe(false);
		expect(parsedUnp!.mode).toEqual({ requested: "strict", effective: "strict", reason: null });
		expect(parsedUnp!.sessionControl.state).toBe("none");
		expect(parsedUnp!.codex!.threadId).toBeNull();
		expect(parsedUnp!.codex!.activeTurnId).toBeNull();
		expect(parsedUnp!.codex!.usage).toBeNull();
		expect(parsedUnp!.codex!.pendingNativeApprovals).toEqual([]);
		expect(parsedUnp!.offers.queue.offered).toBe(false);
		expect(parsedUnp!.offers.attempt.offered).toBe(false);

		// Unpaired private routes are all refused with 401 grant-required.
		for (const req of [
			{ method: "GET" as const, route: ["transcript"], query: "", grant: null, body: undefined },
			{ method: "GET" as const, route: ["project"], query: "", grant: null, body: undefined },
			{ method: "POST" as const, route: ["prompt", "propose"], query: "", grant: null, body: { message: "hi" } },
			{
				method: "POST" as const,
				route: ["intervention", "propose"],
				query: "",
				grant: null,
				body: { operation: "stop" },
			},
		]) {
			const res = await broker.handle(req);
			expect(res.status).toBe(401);
			expect(res.body).toEqual({ error: "grant-required" });
		}

		// Pair with terminal code.
		const { code } = broker.issuePairingCode();
		const pairedRes = await broker.handle({
			method: "POST",
			route: ["pair"],
			query: "",
			grant: null,
			body: { code },
		});
		expect(pairedRes.status).toBe(200);
		const grant = (pairedRes.body as { grant: string }).grant;

		// Replaying single-use pairing code fails.
		const replayPair = await broker.handle({
			method: "POST",
			route: ["pair"],
			query: "",
			grant: null,
			body: { code },
		});
		expect(replayPair.status).not.toBe(200);

		// Paired status exposes owned threadId, policy, and projects cleanly through presentLiveWorkbenchSession -> presentLiveCodex.
		const st = await broker.handle({ method: "GET", route: ["status"], query: "", grant, body: undefined });
		const parsedPaired = readWorkbenchStatus(st.body);
		expect(parsedPaired).not.toBeNull();
		expect(parsedPaired!.paired).toBe(true);
		expect(parsedPaired!.codex!.threadId).toBe("019a0000-0000-7000-8000-000000000010");
		expect(parsedPaired!.codex!.model).toBe("gpt-6.2-sol");
		expect(parsedPaired!.codex!.sandbox).toBe("readOnly");
		expect(parsedPaired!.codex!.approvalPolicy).toBe("on-request");
		expect(parsedPaired!.codex!.approvalsReviewer).toBe("user");

		const presented = presentLiveWorkbenchSession(parsedPaired, false);
		expect(presented.identity.source).toBe("codex-live");
		expect(presented.integration.label).toBe("Codex App Server");
		expect(presented.capabilities.control.queue.status).toBe("unsupported");
		expect(presented.capabilities.control.prompt.status).toBe("supported");

		// Strict-only: session-control/revoke returns 409 no-session-control; attempt/propose & queue return 409 not-offered.
		expect(
			(await broker.handle({ method: "POST", route: ["session-control", "revoke"], query: "", grant, body: {} }))
				.status,
		).toBe(409);
		expect(
			(
				await broker.handle({
					method: "POST",
					route: ["attempt", "propose"],
					query: "",
					grant,
					body: { attemptId: "endo.attempt.0123456789abcdef0123456789abcdef" },
				})
			).status,
		).toBe(409);
		expect(
			(
				await broker.handle({
					method: "POST",
					route: ["intervention", "propose"],
					query: "",
					grant,
					body: { operation: "queue", message: "later" },
				})
			).status,
		).toBe(409);

		// Browser cannot inject proofs or call non-existent native-approval routes.
		expect(
			(
				await broker.handle({
					method: "POST",
					route: ["prompt", "propose"],
					query: "",
					grant,
					body: { message: "hi", proof: { authorizationId: "fake" } },
				})
			).status,
		).toBe(400);
		expect(
			(
				await broker.handle({
					method: "POST",
					route: ["native-approval", "decide"],
					query: "",
					grant,
					body: { requestId: "srv-req-1", decision: "accept" },
				})
			).status,
		).toBe(404);

		// Paired Git project context works read-only.
		const proj = await broker.handle({ method: "GET", route: ["project"], query: "", grant, body: undefined });
		expect(proj.status).toBe(200);
		expect((proj.body as { repository: { label: string } }).repository.label).toBeTruthy();
	});

	describe.each(["prompt", "steer"] as const)("Everyday %s text admission", (operation) => {
		async function ready() {
			const wireLog = join(makeTempDir("endo-codex-command-wire-"), "wire.json");
			const asked = vi.fn<CodexWorkbenchApproverV0>(async () => ({ approved: false, reason: "not approved" }));
			const { root, broker } = await createCodexBroker({
				scenario: "slow-turn",
				admitSteer: true,
				wireLog,
				control: { mode: "everyday", maxSends: 3 },
				approver: asked,
			});
			expect(broker.controller.status().capabilities.steer.admitted).toBe(true);
			const call = (method: "GET" | "POST", route: string, grant: string | null, body: unknown = null) =>
				broker.handle({ method, route: route.split("/"), query: "", grant, body });
			const paired = await call("POST", "pair", null, { code: broker.issuePairingCode({ control: true }).code });
			expect(paired.status).toBe(200);
			const grant = (paired.body as { grant: string }).grant;
			const status = async () => readWorkbenchStatus((await call("GET", "status", grant)).body);
			if (operation === "steer") {
				expect((await call("POST", "prompt/propose", grant, { message: "Open the synthetic turn." })).status).toBe(
					202,
				);
				await waitUntil(() => broker.controller.status().activeTurnId !== null);
			}
			expect((await status())?.offers[operation].offered).toBe(true);
			const submit = (message: string) =>
				operation === "prompt"
					? call("POST", "prompt/propose", grant, { message })
					: call("POST", "intervention/propose", grant, { operation, message });
			const budget = async () =>
				((await call("GET", "authority", grant)).body as { authority: { sendsLeft: number } }).authority.sendsLeft;
			const methods = () =>
				(JSON.parse(readFileSync(wireLog, "utf8")) as { msg?: { method?: string } }[]).filter(
					({ msg }) => msg?.method === (operation === "prompt" ? "turn/start" : "turn/steer"),
				);
			const events = () => {
				const log = endoStoreSessionLogV0(root);
				if (log.state === "unavailable") throw new Error("canonical log unavailable");
				return log.events;
			};
			return { submit, budget, methods, events, asked, status };
		}

		it.each([
			...ENDO_WORKBENCH_BARE_COMMANDS_V0.map((command) => [command, command] as const),
			["attempt", "attempt"],
			["attempt endo.attempt.fixture", "attempt"],
		] as const)("refuses browser text %s without dispatch or budget spend", async (message, command) => {
			const w = await ready();
			const before = await w.budget();
			expect(before).toBe(operation === "prompt" ? 3 : 2);
			const writes = w.methods().length;
			const dispatchedKind = `codex.${operation}-dispatched`;
			const recordedWrites = w.events().filter((event) => event.kind === dispatchedKind).length;
			const answer = await w.submit(message);
			if (answer.status === 202) {
				await waitUntil(async () => {
					const status = await w.status();
					const view = operation === "prompt" ? status?.command : status?.interventions[0];
					return view?.state === "accepted" || view?.state === "refused";
				});
			}
			expect({
				status: answer.status,
				nativeWrites: w.methods().length - writes,
				remaining: await w.budget(),
				asked: w.asked.mock.calls.length,
			}).toEqual({ status: 400, nativeWrites: 0, remaining: before, asked: 0 });
			expect(answer.body).toEqual({ error: "terminal-command", command });
			const recorded = w.events();
			expect(recorded.filter((event) => event.kind === dispatchedKind)).toHaveLength(recordedWrites);
			const refused = recorded.filter((event) => event.kind === "codex.workbench-message-refused");
			expect(refused).toHaveLength(1);
			expect(refused[0]?.source).toBe("policy-conclusion");
			expect(refused[0]?.payload).toEqual({
				command,
				proposal: operation === "prompt" ? "prompt" : "intervention",
				reason: "terminal-command",
			});
		});

		it("admits ordinary questions containing command words", async () => {
			const w = await ready();
			const before = await w.budget();
			const writes = w.methods().length;
			expect(
				(await w.submit("Why did the last revoke not take effect when you tried to control the pair?")).status,
			).toBe(202);
			await waitUntil(async () => {
				const status = await w.status();
				const view = operation === "prompt" ? status?.command : status?.interventions[0];
				return view?.state === "accepted" && view.authorizedBy === "session-grant";
			});
			expect(w.methods()).toHaveLength(writes + 1);
			expect(await w.budget()).toBe(before - 1);
			expect(w.asked).not.toHaveBeenCalled();
			expect(w.events().find((event) => event.kind === `codex.${operation}-dispatched`)).toMatchObject({
				payload: { authorityBasis: "session-authority", authorityId: expect.any(String) },
			});
		});
	});

	it("Everyday: one code carries the session authority and Codex sends prompts and interruptions with no terminal question", async () => {
		let asked = 0;
		const { root, broker } = await createCodexBroker({
			scenario: "stream-slow-deltas",
			control: { mode: "everyday" },
			approver: async () => {
				asked += 1;
				return { approved: false, reason: "the terminal is never asked in Everyday" };
			},
		});
		const generation = broker.observation.observe();
		expect(generation).not.toBeNull();
		expect(broker.observation.capture(generation!, 1)).toEqual({
			sequence: 1,
			lifecycle: "idle",
			transitionAgeMs: null,
		});
		const issued = broker.issuePairingCode({ control: true });
		expect(issued.authority).toMatchObject({ operations: ["prompt", "steer", "interrupt"], maxSends: null });
		const paired = await broker.handle({
			method: "POST",
			route: ["pair"],
			query: "",
			grant: null,
			body: { code: issued.code },
		});
		const grant = (paired.body as { grant: string }).grant;
		const authority = await broker.handle({ method: "GET", route: ["authority"], query: "", grant, body: undefined });
		// What the terminal granted, no ceiling invented here: no deadline and no send count unless one was configured.
		expect((authority.body as any).authority).toMatchObject({
			state: "active",
			holder: true,
			basis: "trusted-local-operator",
			endsAtMs: null,
			sendsLeft: null,
		});
		const canonical = () => {
			const log = endoStoreSessionLogV0(root);
			if (log.state === "unavailable") throw new Error("canonical log unavailable");
			return log.events;
		};
		const granted = canonical().find((event) => event.kind === "workbench.session-control-granted");
		expect(granted).toMatchObject({
			source: "authority-decision",
			payload: {
				grantId: expect.any(String),
				attachment: "codex.wb",
				launchId: broker.launchId,
				confirmation: "terminal-pairing-code",
				maxSends: null,
			},
		});
		const proposed = await broker.handle({
			method: "POST",
			route: ["prompt", "propose"],
			query: "",
			grant,
			body: { message: "Everyday send, no phrase" },
		});
		expect(proposed.status).toBe(202);
		const proposalId = (proposed.body as { proposalId: string }).proposalId;
		// The authority decides it, not this terminal: the proposal reaches the runtime without a question and is recorded as such.
		let read: Record<string, any> = {};
		await waitUntil(async () => {
			read = (
				await broker.handle({ method: "GET", route: ["prompt", proposalId], query: "", grant, body: undefined })
			).body as Record<string, any>;
			return read.state === "accepted" || read.state === "sent";
		});
		expect(read).toMatchObject({ approved: true, authorizedBy: "session-grant" });
		expect(asked).toBe(0);
		const grantId = broker.sessionControl().current?.authorityId;
		expect(grantId).toBeDefined();
		const records = canonical();
		const grantIndex = records.findIndex((event) => event.kind === "workbench.session-control-granted");
		const dispatched = records.findIndex((event) => event.kind === "codex.prompt-dispatched");
		expect(grantIndex).toBeGreaterThanOrEqual(0);
		expect(dispatched).toBeGreaterThan(grantIndex);
		expect(records[dispatched]?.payload).toMatchObject({ authorityId: grantId });
		expect(broker.revokeSessionControl()).toBe(true);
		expect(canonical().find((event) => event.kind === "workbench.session-control-ended")).toMatchObject({
			source: "policy-conclusion",
			payload: { grantId, reason: "revoked-on-terminal", sends: 1 },
		});
	});

	it("records the holder's revocation and issues no new authority if the canonical write fails", async () => {
		const { root, adapter, broker } = await createCodexBroker({ control: { mode: "everyday" } });
		const pair = () =>
			broker.handle({
				method: "POST",
				route: ["pair"],
				query: "",
				grant: null,
				body: { code: broker.issuePairingCode({ control: true }).code },
			});
		const issued = await pair();
		expect(issued.status).toBe(200);
		expect(issued.retention).toBeDefined();
		const grantId = broker.sessionControl().current?.authorityId;
		const answer = await broker.handle({
			method: "POST",
			route: ["session-control", "revoke"],
			query: "",
			grant: (issued.body as { grant: string }).grant,
			body: {},
		});
		expect(answer.status).toBe(200);
		expect(broker.sessionControl().current).toBeNull();

		vi.spyOn(adapter, "recordWorkbench").mockImplementationOnce(() => {
			throw new Error("test canonical storage failure");
		});
		const failed = await pair();
		expect(failed.status).toBe(200);
		expect(failed.retention).toBeUndefined();
		expect(broker.sessionControl().current).toBeNull();
		const log = endoStoreSessionLogV0(root);
		if (log.state === "unavailable") throw new Error("canonical log unavailable");
		expect(log.events.filter((event) => event.kind.startsWith("workbench.session-control-"))).toMatchObject([
			{ kind: "workbench.session-control-granted", payload: { grantId } },
			{ kind: "workbench.session-control-ended", payload: { grantId, reason: "revoked-by-page", sends: 0 } },
		]);
	});

	it("Everyday interruption on Codex: accepted with no phrase, and confirmed only when that same turn is reported interrupted", async () => {
		let asked = 0;
		const { broker } = await createCodexBroker({
			scenario: "slow-turn",
			control: { mode: "everyday" },
			approver: async () => {
				asked += 1;
				return { approved: false, reason: "the terminal is never asked in Everyday" };
			},
		});
		const issued = broker.issuePairingCode({ control: true });
		const grant = (
			(await broker.handle({ method: "POST", route: ["pair"], query: "", grant: null, body: { code: issued.code } }))
				.body as { grant: string }
		).grant;
		const prompt = await broker.handle({
			method: "POST",
			route: ["prompt", "propose"],
			query: "",
			grant,
			body: { message: "start a slow turn" },
		});
		expect(prompt.status).toBe(202);
		await waitUntil(async () => {
			const st = await broker.handle({ method: "GET", route: ["status"], query: "", grant, body: undefined });
			return readWorkbenchStatus(st.body)?.run === "active";
		});
		const status = readWorkbenchStatus(
			(await broker.handle({ method: "GET", route: ["status"], query: "", grant, body: undefined })).body,
		)!;
		const turn = status.codex!.activeTurnId!;
		// Nothing is running but this turn: one act, no text, no phrase, and the target compared rather than counted.
		const idle = await broker.handle({
			method: "POST",
			route: ["interrupt", "request"],
			query: "",
			grant,
			body: {},
		});
		expect(idle).toMatchObject({ status: 400, body: { error: "bad-request" } });
		const first = await broker.handle({
			method: "POST",
			route: ["interrupt", "request"],
			query: "",
			grant,
			body: { targetTurnId: turn, nonce: "nonce_interrupt_0001" },
		});
		expect(first.status, JSON.stringify(first.body)).toBe(200);
		expect(first.body).toMatchObject({
			state: "accepted",
			targetTurnId: turn,
			authorizedBy: "session-grant",
			runEnded: null,
		});
		expect(asked).toBe(0);
		// A run that is not this one is refused before anything is asked of the runtime.
		const stale = await broker.handle({
			method: "POST",
			route: ["interrupt", "request"],
			query: "",
			grant,
			body: { targetTurnId: "019a0000-0000-7000-8000-0000000000ff", nonce: "nonce_interrupt_stale" },
		});
		expect(stale.status).toBe(409);
		// Acceptance is not confirmation; the page reads the same act, live, until the runtime reports that turn's end.
		const read = async (id: string) =>
			(await broker.handle({ method: "GET", route: ["interrupt", id], query: "", grant, body: undefined }))
				.body as Record<string, unknown>;
		const requestId = (first.body as { requestId: string }).requestId;
		expect(await read(requestId)).toMatchObject({ state: "accepted" });
		await waitUntil(async () => (await read(requestId)).runEnded !== null);
		const done = await read(requestId);
		expect(done.state, JSON.stringify(done)).toBe("confirmed-interrupted");
		expect(done).toMatchObject({ runEnded: "aborted", targetTurnId: turn });
	});

	it("Strict on Codex: the authority interrupts with no phrase, and every prompt still asks the terminal", async () => {
		let asked = 0;
		const { broker } = await createCodexBroker({
			scenario: "slow-turn",
			control: { mode: "strict" },
			approver: async () => {
				asked += 1;
				return { approved: true, mechanism: "terminal-phrase" };
			},
		});
		const issued = broker.issuePairingCode({ control: true });
		// A Strict code carries interrupt alone: sending is still this terminal's.
		expect(issued.authority).toMatchObject({ operations: ["interrupt"] });
		const grant = (
			(await broker.handle({ method: "POST", route: ["pair"], query: "", grant: null, body: { code: issued.code } }))
				.body as { grant: string }
		).grant;
		// Nothing is running: the honest answer, before any authority is consulted.
		expect(
			(
				await broker.handle({
					method: "POST",
					route: ["interrupt", "request"],
					query: "",
					grant,
					body: { targetTurnId: "ended-turn", nonce: "nonce_interrupt_idle" },
				})
			).body,
		).toMatchObject({ state: "unknown", reason: "no-run" });

		const prompt = await broker.handle({
			method: "POST",
			route: ["prompt", "propose"],
			query: "",
			grant,
			body: { message: "strict prompt" },
		});
		expect(prompt.status).toBe(202);
		// One terminal question for the send, as Strict has always required.
		await waitUntil(() => asked === 1);
		await waitUntil(async () => {
			const st = await broker.handle({ method: "GET", route: ["status"], query: "", grant, body: undefined });
			return readWorkbenchStatus(st.body)?.run === "active";
		});
		const targetTurnId = broker.controller.status().activeTurnId;
		const stop = await broker.handle({
			method: "POST",
			route: ["interrupt", "request"],
			query: "",
			grant,
			body: { targetTurnId, nonce: "nonce_interrupt_strict" },
		});
		expect(stop.status, JSON.stringify(stop.body)).toBe(200);
		expect(stop.body).toMatchObject({ state: "accepted", authorizedBy: "session-grant" });
		// The interruption asked nobody; the prompt had, and the count says so.
		expect(asked).toBe(1);
	});

	it.each(["normal completion", "interruption before dispatch"] as const)(
		"shares one Codex interrupt receipt for concurrent requests: %s",
		async (testCase) => {
			const nativeSeen = Promise.withResolvers<void>();
			const nativeAnswer = Promise.withResolvers<null>();
			const { broker, adapter, root } = await createCodexBroker({
				scenario:
					testCase === "normal completion"
						? "native-approval-cmd,interrupt-ack-only"
						: "native-approval-cmd,replace-turn-after-approval,interrupt-before-dispatch",
				control: { mode: "everyday" },
				onNativeApprovalRequest: () => {
					nativeSeen.resolve();
					return nativeAnswer.promise;
				},
			});
			const call = (method: "GET" | "POST", path: string, grant: string | null, body: unknown = null) =>
				broker.handle({ method, route: path.split("/"), query: "", grant, body });
			const paired = await call("POST", "pair", null, { code: broker.issuePairingCode({ control: true }).code });
			const { grant } = paired.body as { grant: string };
			await call("POST", "prompt/propose", grant, { message: "Wait for native approval." });
			await nativeSeen.promise;
			const turn = (await call("GET", "interrupt/target", grant)).body as { targetTurnId: string };
			const entered = Promise.withResolvers<void>();
			const release = Promise.withResolvers<void>();
			const dispatch = adapter.dispatch.bind(adapter);
			const dispatched = vi.spyOn(adapter, "dispatch").mockImplementation(async (...args) => {
				if (args[0].kind === "stop") {
					entered.resolve();
					await release.promise;
				}
				return dispatch(...args);
			});
			const stop = (nonce: string) =>
				call("POST", "interrupt/request", grant, { targetTurnId: turn.targetTurnId, nonce });
			const first = stop("codex-stop-click-1");
			await entered.promise;
			const legacy = () =>
				call("POST", "intervention/propose", grant, {
					operation: "stop",
					nonce: "codex-legacy-stop-click",
				});
			try {
				const duplicate = await stop("codex-stop-click-1");
				const concurrent = await stop("codex-stop-click-2");
				expect(duplicate).toMatchObject({
					status: 202,
					body: { state: "pending", targetTurnId: turn.targetTurnId },
				});
				expect(concurrent.body).toEqual(duplicate.body);
				expect((await legacy()).body).toMatchObject({
					proposalId: (duplicate.body as { requestId: string }).requestId,
				});
				expect(dispatched.mock.calls.filter(([request]) => request.kind === "stop")).toHaveLength(1);
				if (testCase === "interruption before dispatch") {
					const replacement = Promise.withResolvers<string>();
					const unsubscribe = adapter.subscribeObservations((obs) => {
						if (
							obs.body.kind === "lifecycle" &&
							obs.body.event === "turn-started" &&
							obs.nativeIds.turnId !== null
						)
							replacement.resolve(obs.nativeIds.turnId);
					});
					try {
						nativeAnswer.resolve(null);
						const successor = await replacement.promise;
						expect(successor).not.toBe(turn.targetTurnId);
						expect((await stop("codex-stop-click-1")).body).toMatchObject({
							state: "pending",
							runEnded: "aborted",
						});
						release.resolve();
						expect((await first).body).toMatchObject({
							state: "refused",
							reason: "run-changed",
							targetTurnId: turn.targetTurnId,
						});
						expect(broker.controller.status().activeTurnId).toBe(successor);
						expect((await legacy()).body).toMatchObject({
							proposalId: (duplicate.body as { requestId: string }).requestId,
							state: "refused",
						});
						expect(readEventLogBytesV0(root).toString()).not.toContain("codex.stop-requested");
					} finally {
						unsubscribe();
					}
					return;
				}
			} finally {
				release.resolve();
			}
			const ack = await first;
			expect(ack.body).toMatchObject({ state: "accepted", runEnded: null });
			expect(adapter.snapshot().pendingNativeApprovalCount).toBe(1);
			const ended = Promise.withResolvers<void>();
			const unsubscribe = adapter.subscribeObservations((obs) => {
				if (
					obs.nativeIds.turnId === turn.targetTurnId &&
					obs.body.kind === "lifecycle" &&
					obs.body.event === "turn-completed"
				)
					ended.resolve();
			});
			try {
				nativeAnswer.resolve(null);
				await ended.promise;
				expect((await stop("codex-stop-click-1")).body).toMatchObject({ state: "accepted", runEnded: "completed" });
				const id = (ack.body as { requestId: string }).requestId;
				expect((await legacy()).body).toMatchObject({ proposalId: id, runEnded: "completed" });
				expect((await call("GET", `interrupt/${id}`, grant)).body).toMatchObject({
					state: "accepted",
					runEnded: "completed",
				});
			} finally {
				unsubscribe();
			}
		},
	);

	it("revalidates Codex authority after approval but before dispatch, without falling back to the terminal", async () => {
		const opened = Promise.withResolvers<string>();
		const { broker, adapter } = await createCodexBroker({ scenario: "slow-turn", control: { mode: "everyday" } });
		const unsubscribe = adapter.subscribeObservations((obs) => {
			if (obs.body.kind === "lifecycle" && obs.body.event === "turn-started" && obs.nativeIds.turnId !== null) {
				opened.resolve(obs.nativeIds.turnId);
			}
		});
		try {
			const call = (method: "GET" | "POST", route: string[], grant: string | null, body: unknown = null) =>
				broker.handle({ method, route, query: "", grant, body });
			const { grant } = (
				await call("POST", ["pair"], null, { code: broker.issuePairingCode({ control: true }).code })
			).body as { grant: string };
			await call("POST", ["prompt", "propose"], grant, { message: "Open an active turn." });
			const targetTurnId = await opened.promise;
			const check = adapter.admitOperation.bind(adapter);
			vi.spyOn(adapter, "admitOperation").mockImplementationOnce((...args) => {
				const result = check(...args);
				queueMicrotask(() => broker.revokeSessionControl());
				return result;
			});
			const dispatched = vi.spyOn(adapter, "dispatch");
			const answer = await call("POST", ["interrupt", "request"], grant, {
				targetTurnId,
				nonce: "codex-revoked-click",
			});
			expect(answer.body).toMatchObject({
				state: "refused",
				reason: "not-authorized",
				authorizedBy: "session-grant",
			});
			expect(dispatched.mock.calls.filter(([request]) => request.kind === "stop")).toEqual([]);
		} finally {
			unsubscribe();
		}
	});

	it("refuses scoped Codex steer if the observed run is replaced while approval is pending", async () => {
		const asked = Promise.withResolvers<void>();
		const approve = Promise.withResolvers<void>();
		const wireLog = join(makeTempDir("endo-codex-steer-fence-"), "wire.json");
		const { adapter, broker } = await createCodexBroker({
			scenario: "slow-turn",
			admitSteer: true,
			wireLog,
			approver: async () => {
				asked.resolve();
				await approve.promise;
				return { approved: true, mechanism: "terminal-phrase" };
			},
		});
		const terminal = new CodexLiveControllerV0({
			adapter,
			approveOperation: async () => ({ approved: true, mechanism: "terminal-phrase" }),
		});
		try {
			const { grant } = (
				await broker.handle({
					method: "POST",
					route: ["pair"],
					query: "",
					grant: null,
					body: { code: broker.issuePairingCode().code },
				})
			).body as { grant: string };
			const call = (method: "GET" | "POST", route: string[], body: unknown = null, runTarget?: string) =>
				broker.handle({ method, route, query: "", grant, body, ...(runTarget === undefined ? {} : { runTarget }) });
			const first = await terminal.requestPrompt("First fixture turn");
			expect(first.status).toBe("accepted");
			const turn = adapter.activeTurnId!;
			const target = (await call("GET", ["intervention", "target"])).body as EndoWorkbenchRunTargetV0;
			const pending = await call(
				"POST",
				["intervention", "propose"],
				{ operation: "steer", message: "STALE_CODEX_STEER" },
				endoWorkbenchRunPinV0(target)!,
			);
			expect(pending.status).toBe(202);
			const { proposalId } = pending.body as { proposalId: string };
			await asked.promise;
			const settled = adapter.waitForTurnCompletion(turn, 5_000);
			expect((await terminal.requestStop(turn)).status).toBe("accepted");
			expect(await settled).toBe("interrupted");
			expect((await terminal.requestPrompt("Replacement fixture turn")).status).toBe("accepted");
			expect(adapter.activeTurnId).not.toBe(turn);
			approve.resolve();
			await expect
				.poll(async () => (await call("GET", ["intervention", proposalId])).body)
				.toMatchObject({ state: "refused", reason: "stale-run-target" });
			expect(readWorkbenchStatus((await call("GET", ["status"])).body)?.interventions).toContainEqual(
				expect.objectContaining({ proposalId, state: "refused", reason: "run-changed" }),
			);
			const methods = (JSON.parse(readFileSync(wireLog, "utf8")) as { msg?: { method?: string } }[]).map(
				({ msg }) => msg?.method,
			);
			expect(methods).not.toContain("turn/steer");
		} finally {
			approve.resolve();
		}
	});

	it("enforces terminal approval, nonce idempotency, streaming partial->completed transcript without duplication, and zero private text in canonical store", async () => {
		let pendingApproval: {
			ctx: CodexWorkbenchApprovalContextV0;
			resolve: (v: { approved: true; mechanism: "terminal-phrase" } | { approved: false; reason: string }) => void;
		} | null = null;
		const { root, broker } = await createCodexBroker({
			scenario: "stream-slow-deltas",
			approver: (ctx, signal) =>
				new Promise((resolve) => {
					pendingApproval = { ctx, resolve };
					signal.addEventListener("abort", () => resolve({ approved: false, reason: "aborted" }), { once: true });
				}),
		});

		const { code } = broker.issuePairingCode();
		const grant = (
			(await broker.handle({ method: "POST", route: ["pair"], query: "", grant: null, body: { code } })).body as {
				grant: string;
			}
		).grant;

		const nonce = "nonce_0123456789abcdef";
		const p1 = await broker.handle({
			method: "POST",
			route: ["prompt", "propose"],
			query: "",
			grant,
			body: { message: "PROMPT_PRIVATE_BROWSER_SECRET", nonce },
		});
		expect(p1.status).toBe(202);
		const proposalId = (p1.body as { proposalId: string }).proposalId;

		// Duplicate click with same nonce returns 200 with same proposal (no second approval!).
		const pDup = await broker.handle({
			method: "POST",
			route: ["prompt", "propose"],
			query: "",
			grant,
			body: { message: "PROMPT_PRIVATE_BROWSER_SECRET", nonce },
		});
		expect(pDup.status).toBe(200);
		expect((pDup.body as { proposalId: string }).proposalId).toBe(proposalId);

		await waitUntil(() => pendingApproval !== null);
		expect(pendingApproval!.ctx.fullMessage).toBe("PROMPT_PRIVATE_BROWSER_SECRET");
		expect(pendingApproval!.ctx.requestedFrom).toBe("page");

		// Approve on controlling terminal.
		pendingApproval!.resolve({ approved: true, mechanism: "terminal-phrase" });
		await waitUntil(async () => {
			const res = await broker.handle({
				method: "GET",
				route: ["prompt", proposalId],
				query: "",
				grant,
				body: undefined,
			});
			return (res.body as { state: string }).state === "accepted";
		});

		// Wait until turn finishes and verify transcript passes strict browser wire gate with no duplicate messages!
		await waitUntil(async () => {
			const st = await broker.handle({ method: "GET", route: ["status"], query: "", grant, body: undefined });
			const parsed = readWorkbenchStatus(st.body);
			return parsed !== null && parsed.run === "idle" && parsed.codex!.usage?.total !== null;
		});

		const tr = await broker.handle({
			method: "GET",
			route: ["transcript"],
			query: "after=0",
			grant,
			body: undefined,
		});
		expect(tr.status).toBe(200);
		const parsedTr = readWorkbenchTranscript(tr.body);
		expect(parsedTr).not.toBeNull();
		expect(parsedTr!.open).toBeNull();

		const messages = parsedTr!.items.filter((i) => i.kind === "message");
		const assistantTextMsgs = messages.filter(
			(m) => m.role === "assistant" && m.parts.some((p) => p.kind === "text"),
		);
		const reasoningMsgs = messages.filter(
			(m) => m.role === "assistant" && m.parts.some((p) => p.kind === "reasoning"),
		);
		expect(assistantTextMsgs).toHaveLength(1);
		expect(assistantTextMsgs[0]!.parts[0]).toMatchObject({
			kind: "text",
			text: "Streaming reply part 1. Streaming reply part 2.",
		});
		expect(reasoningMsgs).toHaveLength(1);
		expect(reasoningMsgs[0]!.parts[0]).toMatchObject({
			kind: "reasoning",
			state: "supplied",
			provenance: "reasoning-summary",
			text: "Inspecting workspace and verifying tests.",
		});
		// Activity includes both commandExecution (tool) and fileChange (file-change with Edits count).
		expect(
			parsedTr!.items.some((i) => i.kind === "tool" && i.name === "commandExecution" && i.status === "completed"),
		).toBe(true);
		expect(parsedTr!.items.some((i) => i.kind === "file-change" && i.status === "completed")).toBe(true);

		// Usage preserves cached tokens and leaves costUsd null (never fabricated 0).
		const stFinal = readWorkbenchStatus(
			(await broker.handle({ method: "GET", route: ["status"], query: "", grant, body: undefined })).body,
		)!;
		expect(stFinal.codex!.usage!.total).toMatchObject({
			inputTokens: 210,
			cachedInputTokens: 64,
			outputTokens: 110,
			reasoningTokens: 35,
			totalTokens: 320,
			costUsd: null,
		});

		// Privacy boundary: canonical event log NEVER contains prompt/assistant/reasoning text.
		const eventLog = readEventLogBytesV0(root).toString("utf8");
		expect(eventLog).not.toContain("PROMPT_PRIVATE_BROWSER_SECRET");
		expect(eventLog).not.toContain("Streaming reply part 1");
		expect(eventLog).not.toContain("Inspecting workspace");
	});

	it("handles prompt withdrawal, re-pair revocation during approval, targeted stop, and stop while native approval is pending", async () => {
		let resolvePrompt: ((v: { approved: boolean; mechanism?: "terminal-phrase"; reason?: string }) => void) | null =
			null;
		let nativeSeen = false;
		const { broker } = await createCodexBroker({
			scenario: "native-approval-cmd",
			approver: (ctx, signal) =>
				new Promise((resolve) => {
					if (ctx.prompt.operation === "stop") {
						resolve({ approved: true, mechanism: "terminal-phrase" });
						return;
					}
					resolvePrompt = resolve as typeof resolvePrompt;
					signal.addEventListener("abort", () => resolve({ approved: false, reason: "aborted" }), { once: true });
				}),
			onNativeApprovalRequest: (_req, signal) =>
				new Promise((resolve) => {
					nativeSeen = true;
					signal.addEventListener("abort", () => resolve(null), { once: true });
				}),
		});

		const { code: c1 } = broker.issuePairingCode();
		const g1 = (
			(await broker.handle({ method: "POST", route: ["pair"], query: "", grant: null, body: { code: c1 } }))
				.body as { grant: string }
		).grant;

		// Propose and withdraw before approval.
		const w = await broker.handle({
			method: "POST",
			route: ["prompt", "propose"],
			query: "",
			grant: g1,
			body: { message: "withdraw me" },
		});
		const wId = (w.body as { proposalId: string }).proposalId;
		const disc = await broker.handle({
			method: "POST",
			route: ["prompt", "discard"],
			query: "",
			grant: g1,
			body: { proposalId: wId },
		});
		expect(disc.status).toBe(200);
		expect((disc.body as { state: string; reason: string }).state).toBe("refused");

		// Propose, then re-pair with a second code -> old grant's pending prompt is aborted!
		const r = await broker.handle({
			method: "POST",
			route: ["prompt", "propose"],
			query: "",
			grant: g1,
			body: { message: "revoked mid approval" },
		});
		expect(r.status).toBe(202);
		await waitUntil(() => resolvePrompt !== null);
		const { code: c2 } = broker.issuePairingCode();
		const g2 = (
			(await broker.handle({ method: "POST", route: ["pair"], query: "", grant: null, body: { code: c2 } }))
				.body as { grant: string }
		).grant;
		expect(
			(await broker.handle({ method: "GET", route: ["transcript"], query: "", grant: g1, body: undefined })).status,
		).toBe(401);

		// Start native-approval turn under g2, wait for pending native approval, then interrupt via targeted STOP!
		resolvePrompt = null;
		const p = await broker.handle({
			method: "POST",
			route: ["prompt", "propose"],
			query: "",
			grant: g2,
			body: { message: "trigger native approval" },
		});
		expect(p.status).toBe(202);
		await waitUntil(() => resolvePrompt !== null);
		resolvePrompt!({ approved: true, mechanism: "terminal-phrase" });
		await waitUntil(() => nativeSeen);

		// Paired status exposes read-only pending native approval; unpaired status hides it!
		const stPaired = readWorkbenchStatus(
			(await broker.handle({ method: "GET", route: ["status"], query: "", grant: g2, body: undefined })).body,
		)!;
		expect(stPaired.codex!.pendingNativeApprovals).toHaveLength(1);
		expect(stPaired.codex!.pendingNativeApprovals[0]!.approvalKind).toBe("command-execution");

		const stUnpaired = readWorkbenchStatus(
			(await broker.handle({ method: "GET", route: ["status"], query: "", grant: null, body: undefined })).body,
		)!;
		expect(stUnpaired.codex!.pendingNativeApprovals).toEqual([]);

		// Request targeted STOP while native approval is pending -> turn is interrupted and native approval is cancelled!
		const stopRes = await broker.handle({
			method: "POST",
			route: ["intervention", "propose"],
			query: "",
			grant: g2,
			body: { operation: "stop" },
		});
		expect(stopRes.status).toBe(202);
		const stopId = (stopRes.body as { proposalId: string }).proposalId;

		await waitUntil(async () => {
			const res = await broker.handle({
				method: "GET",
				route: ["intervention", stopId],
				query: "",
				grant: g2,
				body: undefined,
			});
			const v = res.body as { state: string; runEnded: string | null };
			return v.state === "accepted" && v.runEnded === "aborted";
		});

		const stAfter = readWorkbenchStatus(
			(await broker.handle({ method: "GET", route: ["status"], query: "", grant: g2, body: undefined })).body,
		)!;
		expect(stAfter.codex!.pendingNativeApprovals).toEqual([]);
		expect(stAfter.codex!.recentNativeApprovals.some((a) => a.resolution === "cancelled")).toBe(true);
	});

	it("clears transcript and revokes grant immediately on late unexpected MCP policy teardown", async () => {
		const { broker } = await createCodexBroker({ scenario: "late-unexpected-mcp-startup" });
		const { code } = broker.issuePairingCode();
		const grant = (
			(await broker.handle({ method: "POST", route: ["pair"], query: "", grant: null, body: { code } })).body as {
				grant: string;
			}
		).grant;

		await waitUntil(async () => {
			const st = readWorkbenchStatus(
				(await broker.handle({ method: "GET", route: ["status"], query: "", grant, body: undefined })).body,
			);
			return st !== null && st.connection === "disconnected";
		});

		expect(broker.transcript.cleared).toBe(true);
		const tr = await broker.handle({ method: "GET", route: ["transcript"], query: "", grant, body: undefined });
		expect(tr.status).toBe(401);
	});

	it("enforces HTTP server loopback/Origin/Host/Content-Type/size guards and keeps read-only endo studio mutation-free", async () => {
		const { root, broker } = await createCodexBroker({ control: { mode: "everyday" } });
		const launched = await launchEndoCockpitV0({ root, uiDirectory: UI_DIR, workbench: broker, start: "develop" });
		cleanups.push(() => launched.server.close());
		const base = launched.server.baseUrl;
		const origin = new URL(base).origin;

		// Valid GET status succeeds.
		const okStatus = await fetch(`${base}/api/v0/workbench/status`);
		expect(okStatus.status).toBe(200);
		expect(readWorkbenchStatus(await okStatus.json())?.harness).toBe("codex");

		const post = (route: string, body: object, cookie?: string) =>
			fetch(`${base}/api/v0/workbench/${route}`, {
				method: "POST",
				headers: { "content-type": "application/json", origin, ...(cookie === undefined ? {} : { cookie }) },
				body: JSON.stringify(body),
			});
		const plainPairing = await post("pair", { code: broker.issuePairingCode().code });
		expect(plainPairing.status).toBe(200);
		expect(plainPairing.headers.get("set-cookie")).toBeNull();
		const noRetention = await post("pair/resume", {});
		expect(noRetention.status).toBe(204);
		expect(noRetention.headers.get("set-cookie")).toBeNull();
		expect(noRetention.headers.get("content-length")).toBeNull();
		expect(await noRetention.text()).toBe("");
		const unpairedPrompt = await post("prompt/propose", { message: "must not send" });
		expect(unpairedPrompt.status).toBe(401);
		expect(await unpairedPrompt.json()).toEqual({ error: "grant-required" });
		const standing = await post("pair", { code: broker.issuePairingCode({ control: true }).code });
		const cookie = standing.headers.get("set-cookie")?.split(";")[0];
		if (cookie === undefined) throw new Error("expected the synthetic retention cookie");
		expect((await post("pair/resume", {}, cookie)).status).toBe(200);
		expect((await post("pair/resume", {}, `${cookie}; ${cookie}`)).status).toBe(204);

		// Foreign Origin on POST is rejected.
		const foreignOrigin = await fetch(`${base}/api/v0/workbench/pair`, {
			method: "POST",
			headers: { "content-type": "application/json", origin: "https://evil.example" },
			body: JSON.stringify({ code: "abc" }),
		});
		expect(foreignOrigin.status).toBe(403);

		// Missing Origin on POST is rejected.
		const noOrigin = await fetch(`${base}/api/v0/workbench/pair`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ code: "abc" }),
		});
		expect(noOrigin.status).toBe(403);

		// Non-JSON Content-Type on POST is rejected.
		const badType = await fetch(`${base}/api/v0/workbench/pair`, {
			method: "POST",
			headers: { "content-type": "text/plain", origin },
			body: "{}",
		});
		expect([400, 415]).toContain(badType.status);

		// Oversized body (> 40 KiB) is rejected.
		const huge = await fetch(`${base}/api/v0/workbench/pair`, {
			method: "POST",
			headers: { "content-type": "application/json", origin },
			body: JSON.stringify({ code: "x".repeat(45 * 1024) }),
		});
		expect([400, 413]).toContain(huge.status);

		// Cross-site Fetch Metadata is rejected.
		const crossSite = await fetch(`${base}/api/v0/workbench/status`, {
			headers: { "sec-fetch-site": "cross-site" },
		});
		expect(crossSite.status).toBe(403);

		// Read-only `endo studio` (no workbench) rejects all workbench mutations.
		const ro = await launchEndoCockpitV0({ root, uiDirectory: UI_DIR });
		cleanups.push(() => ro.server.close());
		const roOrigin = new URL(ro.server.baseUrl).origin;
		const roMut = await fetch(`${ro.server.baseUrl}/api/v0/workbench/prompt/propose`, {
			method: "POST",
			headers: { "content-type": "application/json", origin: roOrigin },
			body: JSON.stringify({ message: "hi" }),
		});
		expect([404, 405]).toContain(roMut.status);
	});

	it("preserves redacted reasoning, raw vs summary provenance, missing usage=null, and transcript eviction bounds", async () => {
		const { broker } = await createCodexBroker({ scenario: "redacted-reasoning,missing-usage" });
		const { code } = broker.issuePairingCode();
		const grant = (
			(await broker.handle({ method: "POST", route: ["pair"], query: "", grant: null, body: { code } })).body as {
				grant: string;
			}
		).grant;

		const p = await broker.handle({
			method: "POST",
			route: ["prompt", "propose"],
			query: "",
			grant,
			body: { message: "test redacted" },
		});
		expect(p.status).toBe(202);
		await waitUntil(async () => {
			const st = readWorkbenchStatus(
				(await broker.handle({ method: "GET", route: ["status"], query: "", grant, body: undefined })).body,
			);
			return st !== null && st.run === "idle" && st.transcript.watermark >= 4;
		});

		const tr = readWorkbenchTranscript(
			(await broker.handle({ method: "GET", route: ["transcript"], query: "after=0", grant, body: undefined })).body,
		)!;
		const redacted = tr.items.find(
			(i) => i.kind === "message" && i.parts.some((part) => part.kind === "reasoning" && part.state === "withheld"),
		);
		expect(redacted).toBeDefined();

		const st = readWorkbenchStatus(
			(await broker.handle({ method: "GET", route: ["status"], query: "", grant, body: undefined })).body,
		)!;
		expect(st.codex!.usage!.total).toBeNull();
		expect(st.codex!.usage!.last).toBeNull();

		// Eviction bounds on CodexLiveTranscriptV0.
		const bounded = new CodexLiveTranscriptV0();
		for (let i = 0; i < LIVE_TRANSCRIPT_MAX_ITEMS_V0 + 15; i += 1) {
			bounded.pushObservation({
				schemaVersion: "endo.develop-adapter-observation.v0",
				observationId: `obs-${i}`,
				source: "codex-live",
				sessionKey: "codex-live:persistent:s1",
				attachmentId: "codex.test",
				instanceId: "inst-1",
				sequence: i + 1,
				observedAt: new Date().toISOString(),
				basis: "runtime-reported",
				nativeIds: { sessionId: "t1", turnId: "turn1", itemId: `i-${i}`, entryId: null },
				body: {
					kind: "transcript",
					role: "assistant",
					contentKind: "text",
					reasoningKind: null,
					text: `msg-${i}`,
					truncated: false,
					stopReason: null,
				},
			});
		}
		expect(bounded.size.items).toBe(LIVE_TRANSCRIPT_MAX_ITEMS_V0);
		expect(bounded.size.bytes).toBeLessThanOrEqual(LIVE_TRANSCRIPT_MAX_BYTES_V0);
		expect(bounded.recount()).toBe(bounded.size.bytes);
		expect(bounded.view(0).evicted).toBe(15);
	});

	it("enforces Pi/Codex shared writer-lock mutual exclusion and CLI Strict-only / TTY / flag rejections", async () => {
		const root = makeTempDir("endo-codex-lock-");
		mkdirSync(join(root, "events"));
		const cwd = makeTempDir("endo-codex-lock-cwd-");
		const check = await runCodexLocalProtocolCheckV0({
			root,
			attachment: "codex.lock",
			executable: FAKE_CODEX,
			checkCwd: cwd,
		});
		const releasePiLock = acquireEndoEventStoreWriterLockV0(root, "pi.default");
		cleanups.push(() => releasePiLock());

		const adapter = new CodexDevelopAdapterV0({
			root,
			attachmentId: "codex.lock",
			projectScope: cwd,
			executable: FAKE_CODEX,
			fingerprint: check.fingerprint,
			capabilityState: check.capabilityState,
		});
		await expect(adapter.open()).rejects.toThrow(/already attached|lock/i);
		await expect(adapter.open()).rejects.toThrow(/endo store migrate/);

		// CLI negative controls (no TTY, Pi-only flags rejected, unknown harness and mode rejected).
		await expect(developCommand(["--harness", "unknown"])).rejects.toThrow(/unknown --harness/);
		await expect(developCommand(["--harness", "codex", "--mode", "root", "--cwd", cwd])).rejects.toThrow(
			/--mode is everyday, strict or protected/,
		);
		await expect(developCommand(["--harness", "codex", "--pi", "/bin/pi", "--cwd", cwd])).rejects.toThrow(
			/not supported/,
		);
		await expect(codexSessionCommand([root, "--cwd", cwd, "--workbench"])).rejects.toThrow(/terminal/);
	});

	it("records resolved native approval decisions cleanly when accepted once on terminal", async () => {
		const { broker } = await createCodexBroker({
			scenario: "native-approval-cmd",
			onNativeApprovalRequest: async (request) =>
				buildCodexNativeApprovalDecisionV0({ request, decision: "accept" }),
		});
		const { code } = broker.issuePairingCode();
		const grant = (
			(await broker.handle({ method: "POST", route: ["pair"], query: "", grant: null, body: { code } })).body as {
				grant: string;
			}
		).grant;
		const p = await broker.handle({
			method: "POST",
			route: ["prompt", "propose"],
			query: "",
			grant,
			body: { message: "run cmd" },
		});
		expect(p.status).toBe(202);
		await waitUntil(async () => {
			const st = readWorkbenchStatus(
				(await broker.handle({ method: "GET", route: ["status"], query: "", grant, body: undefined })).body,
			);
			return st !== null && st.run === "idle" && st.codex!.recentNativeApprovals.length > 0;
		});
		const st = readWorkbenchStatus(
			(await broker.handle({ method: "GET", route: ["status"], query: "", grant, body: undefined })).body,
		)!;
		expect(st.codex!.recentNativeApprovals[0]!.resolution).toBe("accepted");
	});

	it("handles rapid withdraw+re-propose without context misbinding, aborts awaiting stop on turn end, rejects bare CR, and clears adapter live transcript on disconnect", async () => {
		let pendingForId: string | null = null;
		let pendingResolve:
			| ((v: { approved: true; mechanism: "terminal-phrase" } | { approved: false; reason: string }) => void)
			| null = null;
		const { adapter, broker } = await createCodexBroker({
			approver: (ctx, signal) => {
				return new Promise((resolve) => {
					pendingForId = ctx.proposalId;
					pendingResolve = resolve;
					signal.addEventListener("abort", () => resolve({ approved: false, reason: "aborted" }), { once: true });
				});
			},
		});
		const { code } = broker.issuePairingCode();
		const grant = (
			(await broker.handle({ method: "POST", route: ["pair"], query: "", grant: null, body: { code } })).body as {
				grant: string;
			}
		).grant;

		// Bare CR is rejected (matches Pi safe-prompt check).
		expect(
			(
				await broker.handle({
					method: "POST",
					route: ["prompt", "propose"],
					query: "",
					grant,
					body: { message: "line1\rline2" },
				})
			).status,
		).toBe(400);

		// Rapid withdraw + identical-message re-propose must bind to the second record cleanly.
		const first = await broker.handle({
			method: "POST",
			route: ["prompt", "propose"],
			query: "",
			grant,
			body: { message: "same prompt text" },
		});
		const firstId = (first.body as { proposalId: string }).proposalId;
		await broker.handle({
			method: "POST",
			route: ["prompt", "discard"],
			query: "",
			grant,
			body: { proposalId: firstId },
		});

		const second = await broker.handle({
			method: "POST",
			route: ["prompt", "propose"],
			query: "",
			grant,
			body: { message: "same prompt text" },
		});
		expect(second.status).toBe(202);
		const secondId = (second.body as { proposalId: string }).proposalId;
		await waitUntil(() => pendingForId === secondId && pendingResolve !== null);
		pendingResolve!({ approved: true, mechanism: "terminal-phrase" });
		await waitUntil(async () => {
			const res = await broker.handle({
				method: "GET",
				route: ["prompt", secondId],
				query: "",
				grant,
				body: undefined,
			});
			return (res.body as { state: string }).state === "accepted";
		});

		// Wait for turn completion so adapter liveView has transcript, then disconnect -> adapter liveView transcript is cleared!
		await waitUntil(() => adapter.activeTurnId === null && adapter.liveView().transcript.length > 0);
		adapter.markDisconnected("test disconnect");
		expect(adapter.liveView().transcript).toEqual([]);
	});
});
