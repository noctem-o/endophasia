// REVIEW-PILOT-001B: a reviewer session that can never escalate, native escalation evidence, authority revalidated after the
// pre-transport Git read (R03), Git reads that are really stopped, and the provenance of Codex's sandbox report (R02).
//
// Real: Git, the governed dispatcher and every store, the event store, and the Codex adapter talking to a real child process (the fake
// App Server, tests/fixtures/fake-codex-app-server.mjs), which sends the native requests a Codex runtime can send. Scripted: only the
// operator's approval. Nothing here shows that a real Codex obeys a refusal; the fake's answer to a decline is the fake's.

import { spawnSync } from "node:child_process";
import {
	appendFileSync,
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { runCodexLocalProtocolCheckV0 } from "../adapters/codex/checks.ts";
import { buildCodexNativeApprovalDecisionV0, CodexLiveControllerV0 } from "../adapters/codex/controller.ts";
import { CodexDevelopAdapterV0 } from "../adapters/codex/develop-adapter.ts";
import {
	dispatchEndoAssignmentAttemptV0,
	type EndoAssignmentDispatchOptionsV0,
	endoNativeEscalationProblemV0,
} from "../adapters/develop/assignment-dispatch.ts";
import {
	type EndoDispatchObserverV0,
	readEndoAdapterDispatchEvidenceV0,
	recordEndoAfterRunObservationV0,
} from "../adapters/develop/dispatch-observations.ts";
import { GIT_LIMITS_V0, runGitV0 } from "../adapters/git/readonly-git.ts";
import { GitRevisionObserverV0 } from "../adapters/git/revision-observer.ts";
import { endoCodexReadOnlyObserverV0, endoTerminalDispatchObserverV0 } from "../cli/assignment-dispatch-terminal.ts";
import { codexSessionCommand } from "../cli/codex.ts";
import { endoAdapterSessionKeyV0 } from "../protocol/develop-adapter.ts";
import {
	type EndoDevelopAdapterObservationV0,
	validateEndoDevelopAdapterObservationV0,
} from "../protocol/develop-adapter-observation.ts";
import { sha256HexV0 } from "../runtime/contracts/canonical-json.ts";
import { DevelopAttemptsServiceV0 } from "../runtime/contracts/develop-attempts.ts";
import { DevelopAdapterAuthorizationsStoreV0 } from "../storage/develop-adapter-authorizations.ts";
import { DevelopAdapterObservationsStoreV0 } from "../storage/develop-adapter-observations.ts";
import { DevelopAttemptsStoreV0 } from "../storage/develop-attempts.ts";
import { DevelopCoordinationStoreV0 } from "../storage/develop-coordination.ts";
import { DevelopTasksStoreV0 } from "../storage/develop-tasks.ts";
import { readEndoEventStoreV0 } from "../storage/event-store-read.ts";

const FAKE_CODEX = fileURLToPath(new URL("./fixtures/fake-codex-app-server.mjs", import.meta.url));
const OBSERVER = endoTerminalDispatchObserverV0("0.0.0-test");
const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
	while (cleanups.length > 0) await cleanups.pop()?.();
});

function git(cwd: string, ...args: string[]): string {
	const r = spawnSync("git", ["-C", cwd, ...args], {
		encoding: "utf8",
		env: {
			...process.env,
			GIT_AUTHOR_NAME: "t",
			GIT_AUTHOR_EMAIL: "t@t",
			GIT_COMMITTER_NAME: "t",
			GIT_COMMITTER_EMAIL: "t@t",
		},
	});
	if (r.status !== 0) throw new Error(r.stderr);
	return r.stdout.trim();
}

function tempDir(prefix: string): string {
	const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
	cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
	return dir;
}

async function until(check: () => boolean, ms = 5_000): Promise<void> {
	const end = Date.now() + ms;
	while (!check()) {
		if (Date.now() > end) throw new Error("condition not reached");
		await new Promise((r) => setTimeout(r, 10));
	}
}

const wireReplies = (logFile: string): { result?: Record<string, unknown>; error?: Record<string, unknown> }[] =>
	existsSync(logFile)
		? (
				JSON.parse(readFileSync(logFile, "utf8")) as {
					direction: string;
					result?: Record<string, unknown>;
					error?: Record<string, unknown>;
				}[]
			).filter((w) => w.direction === "server-request-reply")
		: [];

const baseEnv = () => ({ PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "", FAKE_CODEX_SCENARIO: "default" });

interface AdapterOptionsV0 {
	root: string;
	cwd: string;
	attachmentId: string;
	scenario?: string;
	logFile?: string;
	triggerFile?: string;
	sandboxMode?: "read-only" | "workspace-write";
	nativeEscalation?: "operator" | "refused";
	onNativeApprovalRequest?: ConstructorParameters<typeof CodexDevelopAdapterV0>[0]["onNativeApprovalRequest"];
}

async function openAdapter(o: AdapterOptionsV0): Promise<CodexDevelopAdapterV0> {
	const check = await runCodexLocalProtocolCheckV0({
		root: o.root,
		attachment: o.attachmentId,
		executable: FAKE_CODEX,
		checkCwd: o.cwd,
		env: baseEnv(),
	});
	const adapter = new CodexDevelopAdapterV0({
		root: o.root,
		attachmentId: o.attachmentId,
		projectScope: o.cwd,
		executable: FAKE_CODEX,
		env: {
			...baseEnv(),
			FAKE_CODEX_SCENARIO: o.scenario ?? "default",
			...(o.logFile === undefined ? {} : { FAKE_CODEX_LOG_FILE: o.logFile }),
			...(o.triggerFile === undefined ? {} : { FAKE_CODEX_TRIGGER_FILE: o.triggerFile }),
		},
		sandboxMode: o.sandboxMode ?? "read-only",
		...(o.nativeEscalation === undefined ? {} : { nativeEscalation: o.nativeEscalation }),
		...(o.onNativeApprovalRequest === undefined ? {} : { onNativeApprovalRequest: o.onNativeApprovalRequest }),
		fingerprint: check.fingerprint,
		capabilityState: check.capabilityState,
	});
	await adapter.open();
	cleanups.push(async () => {
		await adapter.close();
	});
	return adapter;
}

const approveAll = (adapter: CodexDevelopAdapterV0) =>
	new CodexLiveControllerV0({
		adapter,
		approveOperation: async () => ({ approved: true, mechanism: "terminal-phrase" }),
	});

async function oneTurn(adapter: CodexDevelopAdapterV0, text = "go"): Promise<void> {
	const sent = await approveAll(adapter).requestPrompt(text);
	if (sent.status !== "accepted" || sent.turnId === null) throw new Error(`prompt ${sent.status}`);
	await adapter.waitForTurnCompletion(sent.turnId, 5_000);
}

function nativeEvents(root: string, kind: string): Record<string, unknown>[] {
	const read = readEndoEventStoreV0(root);
	if (!read.evidence) throw new Error("event store unreadable");
	return read.streams
		.flatMap((s) => s.events)
		.filter((e) => e.kind === kind)
		.map((e) => e.payload as Record<string, unknown>);
}

interface ReviewerFixtureOptionsV0 {
	scenario?: string;
	accessIntent?: "read-only-intended" | "read-write-intended";
	sandboxMode?: "read-only" | "workspace-write";
	nativeEscalation?: "operator" | "refused";
	logFile?: string;
	triggerFile?: string;
}

/** A store, a repository with one declared candidate at HEAD, and a Codex reviewer assignment pinned to it, bound and linked. */
async function reviewerFixture(opts: ReviewerFixtureOptionsV0 = {}) {
	const base = tempDir("endo-review-pilot-001b-");
	const root = join(base, "store");
	const repo = join(base, "repo");
	mkdirSync(root);
	mkdirSync(repo);
	git(repo, "init", "-q");
	writeFileSync(join(repo, "README.md"), "candidate\n");
	git(repo, "add", ".");
	git(repo, "commit", "-q", "-m", "init");
	const tasks = new DevelopTasksStoreV0(root);
	const project = tasks.registerProject({ name: "demo", path: repo, observedGitRoot: repo });
	if (!project.ok) throw new Error(project.code);
	const prerequisite = tasks.createTask(project.value.id, { title: "build", description: "d" });
	if (!prerequisite.ok) throw new Error(prerequisite.code);
	const task = tasks.createTask(project.value.id, { title: "review", description: "d" });
	if (!task.ok) throw new Error(task.code);
	const attempts = new DevelopAttemptsStoreV0(root);
	const prepared = new DevelopAttemptsServiceV0(tasks, attempts).prepare(project.value.id, task.value.id, {
		objective: "Review the candidate. Do not change any file.",
	});
	if (!prepared.ok) throw new Error(prepared.code);
	const adapter = await openAdapter({
		root,
		cwd: repo,
		attachmentId: "codex.reviewer",
		...(opts.scenario === undefined ? {} : { scenario: opts.scenario }),
		...(opts.logFile === undefined ? {} : { logFile: opts.logFile }),
		...(opts.triggerFile === undefined ? {} : { triggerFile: opts.triggerFile }),
		sandboxMode: opts.sandboxMode ?? "read-only",
		nativeEscalation: opts.nativeEscalation ?? "refused",
	});
	const coord = new DevelopCoordinationStoreV0(root);
	const commonDir = realpathSync(join(repo, ".git"));
	const c1 = coord.declareCandidate({
		expectedFileRevision: 0,
		projectId: project.value.id,
		taskId: task.value.id,
		candidate: {
			kind: "git-commit",
			commonDir,
			worktreePath: repo,
			commitSha: git(repo, "rev-parse", "HEAD"),
			treeSha: git(repo, "rev-parse", "HEAD^{tree}"),
			attemptId: null,
		},
	});
	if (!c1.ok) throw new Error(c1.code);
	const created = coord.createAssignment({
		expectedFileRevision: c1.file.revision,
		expectedTaskRevision: 0,
		projectId: project.value.id,
		taskId: task.value.id,
		participant: { participantId: "codex-reviewer", role: "reviewer", intendedHarnessFamily: "codex" },
		workspace: {
			worktreePath: repo,
			registration: "project-path",
			accessIntent: opts.accessIntent ?? "read-only-intended",
			pathHints: [],
			allowSharedWorktree: false,
		},
		targetCandidate: { taskId: task.value.id, candidateId: c1.value.candidateId },
	});
	if (!created.ok) throw new Error(`${created.code} ${created.detail ?? ""}`);
	const d = adapter.describe();
	const bound = coord.associateSession(created.value.assignmentId, created.value.revision, {
		source: "codex-live",
		sessionKey: endoAdapterSessionKeyV0(d.session) as string,
		attachmentId: d.attachment.attachmentId,
		instanceId: d.attachment.instanceId,
		runtimeFingerprintId: d.runtimeFingerprint.status === "identified" ? d.runtimeFingerprint.fingerprintId : null,
	});
	if (!bound.ok) throw new Error(bound.code);
	const linked = coord.linkAttempt(bound.value.assignmentId, bound.value.revision, prepared.value.id);
	if (!linked.ok) throw new Error(linked.code);
	return {
		base,
		root,
		repo,
		adapter,
		coord,
		tasks,
		projectId: project.value.id,
		taskId: task.value.id,
		prerequisiteTaskId: prerequisite.value.id,
		assignmentId: linked.value.assignmentId,
		attemptId: prepared.value.id,
	};
}

type Fixture = Awaited<ReturnType<typeof reviewerFixture>>;

function dispatch(f: Fixture, extra: Partial<EndoAssignmentDispatchOptionsV0> = {}) {
	return dispatchEndoAssignmentAttemptV0({
		root: f.root,
		assignmentId: f.assignmentId,
		attemptId: f.attemptId,
		adapter: f.adapter,
		approve: async () => ({ approved: true, mechanism: "terminal-phrase", via: "controlling-terminal" }),
		observeReadOnly: endoCodexReadOnlyObserverV0(() => f.adapter.liveView()),
		harnessReportBasis: "codex-thread-start",
		observeNativeEscalation: () => f.adapter.nativeEscalation,
		observe: OBSERVER,
		...extra,
	});
}

/** An observer that does something to the store while the pre-transport Git read runs, then reads as usual. */
const during = (act: () => void): EndoDispatchObserverV0 => ({
	version: "0.0.0-test",
	cancellable: true,
	take: async (directory, options) => {
		act();
		return OBSERVER.take(directory, options);
	},
});

const abortOf = (f: Fixture) => DevelopAdapterAuthorizationsStoreV0.forRoot(f.root).read(f.attemptId).abort;

const ALL_METHODS = [
	["item/commandExecution/requestApproval", "native-approval-cmd"],
	["item/fileChange/requestApproval", "native-approval-file"],
	["item/permissions/requestApproval", "native-approval-permissions"],
	["item/tool/requestUserInput", "native-approval-user-input"],
	["mcpServer/elicitation/request", "native-approval-mcp-elicitation"],
	["applyPatchApproval", "native-approval-legacy-patch"],
	["execCommandApproval", "native-approval-legacy-exec"],
	["item/tool/call", "native-approval-tool-call"],
	["an unknown method", "native-approval-unknown"],
] as const;

const acceptsSomething = (reply: { result?: Record<string, unknown> }): boolean => {
	const r = reply.result;
	if (r === undefined) return false;
	if (r.decision === "accept" || r.decision === "acceptForSession" || r.decision === "approved") return true;
	if (r.action === "accept") return true;
	const perms = r.permissions as Record<string, unknown> | undefined;
	return perms !== undefined && Object.keys(perms).length > 0;
};

describe("REVIEW-PILOT-001B: a Codex session that can never escalate", () => {
	it("is fixed at construction: it takes no approval handler, rejects an unknown mode, and reports its mode", async () => {
		const dir = tempDir("endo-001b-ctor-");
		const base = {
			root: dir,
			attachmentId: "codex.x",
			projectScope: dir,
			executable: FAKE_CODEX,
			fingerprint: {} as never,
			capabilityState: {} as never,
		};
		expect(
			() =>
				new CodexDevelopAdapterV0({
					...base,
					nativeEscalation: "refused",
					onNativeApprovalRequest: async () => null,
				}),
		).toThrow(/takes no native approval handler/);
		expect(() => new CodexDevelopAdapterV0({ ...base, nativeEscalation: "sometimes" as never })).toThrow(
			/Invalid nativeEscalation/,
		);
		expect(new CodexDevelopAdapterV0({ ...base, nativeEscalation: "refused" }).nativeEscalation).toBe(
			"refused-for-session",
		);
		expect(new CodexDevelopAdapterV0(base).nativeEscalation).toBe("operator-decided");
	});

	it.each(ALL_METHODS)(
		"refuses %s before any queue or handler, records the request and the policy refusal, and never encodes an accept",
		async (_method, scenario) => {
			const dir = tempDir("endo-001b-method-");
			const logFile = join(dir, "wire.json");
			const adapter = await openAdapter({
				root: join(dir, "store"),
				cwd: dir,
				attachmentId: "codex.reviewer",
				scenario,
				logFile,
				nativeEscalation: "refused",
			});
			mkdirSync(join(dir, "store"), { recursive: true });
			await oneTurn(adapter);
			await until(() => wireReplies(logFile).length > 0);
			const replies = wireReplies(logFile);
			expect(replies.some(acceptsSomething)).toBe(false);
			if (scenario === "native-approval-cmd" || scenario === "native-approval-file")
				expect(replies.map((r) => r.result)).toEqual([{ decision: "decline" }]);
			expect(adapter.liveView().pendingApprovals).toEqual([]);
			if (scenario !== "native-approval-unknown") {
				expect(adapter.liveView().recentApprovals).toEqual([
					expect.objectContaining({ resolution: "declined", code: "reviewer-session-refused" }),
				]);
				const resolved = nativeEvents(join(dir, "store"), "codex.native-approval-resolved");
				expect(resolved).toEqual([
					expect.objectContaining({ resolution: "declined", code: "reviewer-session-refused", reply: "sent" }),
				]);
				expect(nativeEvents(join(dir, "store"), "codex.native-approval-requested")).toHaveLength(1);
			}
		},
	);

	it("refuses a request that arrives before any turn exists, with or without a turn id", async () => {
		for (const scenario of ["native-approval-idle", "native-approval-idle-null-turn"]) {
			const dir = tempDir("endo-001b-idle-");
			const logFile = join(dir, "wire.json");
			mkdirSync(join(dir, "store"));
			const adapter = await openAdapter({
				root: join(dir, "store"),
				cwd: dir,
				attachmentId: "codex.reviewer",
				scenario,
				logFile,
				nativeEscalation: "refused",
			});
			await until(() => wireReplies(logFile).length > 0);
			expect(wireReplies(logFile).map((r) => r.result)).toEqual([{ decision: "decline" }]);
			expect(adapter.liveView().recentApprovals).toEqual([
				expect.objectContaining({ code: "reviewer-session-refused" }),
			]);
		}
	});

	it("refuses and records a request naming another thread, or none, which it cannot attribute", async () => {
		for (const scenario of ["native-approval-missing-thread", "foreign-thread-event"]) {
			const dir = tempDir("endo-001b-misbound-");
			const logFile = join(dir, "wire.json");
			mkdirSync(join(dir, "store"));
			const adapter = await openAdapter({
				root: join(dir, "store"),
				cwd: dir,
				attachmentId: "codex.reviewer",
				scenario,
				logFile,
				nativeEscalation: "refused",
			});
			await oneTurn(adapter);
			await until(() => wireReplies(logFile).length > 0);
			expect(wireReplies(logFile).some(acceptsSomething)).toBe(false);
			const resolved = nativeEvents(join(dir, "store"), "codex.native-approval-resolved");
			expect(resolved.length).toBeGreaterThan(0);
			expect(resolved.every((r) => r.code === "reviewer-session-refused")).toBe(true);
			expect(nativeEvents(join(dir, "store"), "codex.native-approval-requested").length).toBe(resolved.length);
		}
	});

	it("refuses a duplicated request id each time, and an accept offered by any caller is refused", async () => {
		const dir = tempDir("endo-001b-dup-");
		const logFile = join(dir, "wire.json");
		mkdirSync(join(dir, "store"));
		const adapter = await openAdapter({
			root: join(dir, "store"),
			cwd: dir,
			attachmentId: "codex.reviewer",
			scenario: "native-approval-cmd,same-server-req-id",
			logFile,
			nativeEscalation: "refused",
		});
		await oneTurn(adapter, "one");
		await oneTurn(adapter, "two");
		await until(() => wireReplies(logFile).length >= 2);
		expect(wireReplies(logFile).map((r) => r.result)).toEqual([{ decision: "decline" }, { decision: "decline" }]);
		// A caller with an accept in hand (a stale queued prompt, another operation) never gets one through.
		const accepted = adapter.handleNativeApproval(
			{ requestId: "srv-req-anything", approvalKind: "command" } as never,
			{ requestId: "srv-req-anything", resolution: "accepted", scope: "once" } as never,
		);
		expect(accepted.resolution).not.toBe("accepted");
	});

	it("keeps refusing through disconnects and instance rotation: the mode is never released", async () => {
		const dir = tempDir("endo-001b-life-");
		mkdirSync(join(dir, "store"));
		const adapter = await openAdapter({
			root: join(dir, "store"),
			cwd: dir,
			attachmentId: "codex.reviewer",
			nativeEscalation: "refused",
		});
		adapter.rotateInstance();
		expect(adapter.nativeEscalation).toBe("refused-for-session");
		expect(adapter.liveView().nativeEscalation).toBe("refused-for-session");
		adapter.markDisconnected("test");
		expect(adapter.nativeEscalation).toBe("refused-for-session");
		await adapter.close();
		expect(adapter.nativeEscalation).toBe("refused-for-session");
		expect(
			adapter.handleNativeApproval(
				{ requestId: "srv-late", approvalKind: "command" } as never,
				{ requestId: "srv-late", resolution: "accepted", scope: "once" } as never,
			).resolution,
		).not.toBe("accepted");
	});

	it("does not leak: an ordinary session beside a reviewer session, at the same time, still asks its operator and can accept", async () => {
		const dir = tempDir("endo-001b-leak-");
		mkdirSync(join(dir, "store"));
		const reviewerLog = join(dir, "reviewer.json");
		const ordinaryLog = join(dir, "ordinary.json");
		const asked: string[] = [];
		const reviewer = await openAdapter({
			root: join(dir, "store"),
			cwd: dir,
			attachmentId: "codex.reviewer",
			scenario: "native-approval-cmd",
			logFile: reviewerLog,
			nativeEscalation: "refused",
		});
		const ordinary = await openAdapter({
			root: join(dir, "store"),
			cwd: dir,
			attachmentId: "codex.ordinary",
			scenario: "native-approval-cmd",
			logFile: ordinaryLog,
			sandboxMode: "workspace-write",
			onNativeApprovalRequest: async (request) => {
				asked.push(request.requestId);
				return buildCodexNativeApprovalDecisionV0({ request, decision: "accept" });
			},
		});
		await Promise.all([oneTurn(reviewer), oneTurn(ordinary)]);
		await until(() => wireReplies(reviewerLog).length > 0 && wireReplies(ordinaryLog).length > 0);
		expect(wireReplies(reviewerLog).map((r) => r.result)).toEqual([{ decision: "decline" }]);
		expect(wireReplies(ordinaryLog).map((r) => r.result)).toEqual([{ decision: "accept" }]);
		expect(asked).toHaveLength(1);
		expect(ordinary.nativeEscalation).toBe("operator-decided");
	});

	it("`endo codex session --reviewer` needs --sandbox read-only, before anything starts", async () => {
		const dir = tempDir("endo-001b-cli-");
		await expect(codexSessionCommand([dir, "--cwd", dir, "--reviewer"])).rejects.toThrow(
			/--reviewer requires --sandbox read-only/,
		);
		await expect(
			codexSessionCommand([dir, "--cwd", dir, "--reviewer", "--sandbox", "workspace-write"]),
		).rejects.toThrow(/--reviewer requires --sandbox read-only/);
	});
});

describe("REVIEW-PILOT-001B: read-only Codex work is dispatched only from a session that refuses escalation", () => {
	it("an ordinary session is refused before the operator is asked, with or without an escalation observer", async () => {
		const f = await reviewerFixture({ nativeEscalation: "operator" });
		let asked = false;
		const approve = async () => {
			asked = true;
			return {
				approved: true as const,
				mechanism: "terminal-phrase" as const,
				via: "controlling-terminal" as const,
			};
		};
		expect(await dispatch(f, { approve })).toMatchObject({
			status: "refused",
			stage: "plan",
			code: "native-escalation-open",
			routeClaimed: false,
		});
		expect(await dispatch(f, { approve, observeNativeEscalation: undefined })).toMatchObject({
			status: "refused",
			code: "native-escalation-open",
		});
		expect(await dispatch(f, { approve, observeNativeEscalation: () => null })).toMatchObject({
			code: "native-escalation-open",
		});
		expect(
			await dispatch(f, {
				approve,
				observeNativeEscalation: () => {
					throw new Error("gone");
				},
			}),
		).toMatchObject({ code: "native-escalation-open" });
		expect(asked).toBe(false);
	});

	it("a mode that changes while the operator is answering is refused before anything is recorded", async () => {
		const f = await reviewerFixture();
		let mode: "refused-for-session" | "operator-decided" = "refused-for-session";
		const out = await dispatch(f, {
			observeNativeEscalation: () => mode,
			approve: async () => {
				mode = "operator-decided";
				return { approved: true, mechanism: "terminal-phrase", via: "controlling-terminal" };
			},
		});
		expect(out).toMatchObject({
			status: "refused",
			stage: "commit",
			code: "native-escalation-open",
			routeClaimed: false,
			authorizationWritten: false,
		});
	});

	it("a mode that changes during the pre-transport Git read aborts before the send", async () => {
		const f = await reviewerFixture();
		let mode: "refused-for-session" | "operator-decided" = "refused-for-session";
		const out = await dispatch(f, {
			observeNativeEscalation: () => mode,
			observe: during(() => {
				mode = "operator-decided";
			}),
		});
		expect(out).toMatchObject({ status: "aborted-before-transport" });
		const abort = abortOf(f);
		expect(abort.state === "present" && abort.record.observedAssignmentState).toBe("native-escalation-open");
	});

	it("read-write Codex work and Pi are untouched: the rule is only for read-only work on Codex", async () => {
		const f = await reviewerFixture({
			accessIntent: "read-write-intended",
			sandboxMode: "workspace-write",
			nativeEscalation: "operator",
		});
		expect((await dispatch(f, { observeReadOnly: undefined })).status).toBe("accepted");
		expect(endoNativeEscalationProblemV0("read-only-intended", "pi", undefined)).toBeNull();
		expect(endoNativeEscalationProblemV0("read-write-intended", "codex", undefined)).toBeNull();
		expect(endoNativeEscalationProblemV0("read-only-intended", "codex", () => "refused-for-session")).toBeNull();
	});
});

describe("REVIEW-PILOT-001B: authority checked again after the pre-transport Git read (R03)", () => {
	it("a task closed during the read aborts the send (task-changed)", async () => {
		const f = await reviewerFixture();
		const out = await dispatch(f, {
			observe: during(() => {
				for (const [from, to] of [
					[0, "in-progress"],
					[1, "review"],
					[2, "done"],
				] as const)
					expect(f.tasks.setStatus(f.projectId, f.taskId, from, to, null).ok).toBe(true);
			}),
		});
		expect(out).toMatchObject({ status: "aborted-before-transport", observations: { preTransport: "created" } });
		const abort = abortOf(f);
		expect(abort.state === "present" && abort.record.observedAssignmentState).toBe("task-changed");
	});

	it("a task edited during the read aborts the send (task-changed)", async () => {
		const f = await reviewerFixture();
		const out = await dispatch(f, {
			observe: during(() => {
				expect(f.tasks.updateTask(f.projectId, f.taskId, 0, { description: "changed" }).ok).toBe(true);
			}),
		});
		expect(out.status).toBe("aborted-before-transport");
		const abort = abortOf(f);
		expect(abort.state === "present" && abort.record.observedAssignmentState).toBe("task-changed");
	});

	it("a prerequisite reopened during the read aborts the send (prerequisites-changed)", async () => {
		const f = await reviewerFixture();
		for (const [from, to] of [
			[0, "in-progress"],
			[1, "review"],
			[2, "done"],
		] as const)
			expect(f.tasks.setStatus(f.projectId, f.prerequisiteTaskId, from, to, null).ok).toBe(true);
		const read = f.coord.read();
		if (!read.ok) throw new Error("coordination unreadable");
		expect(
			f.coord.addDependency({
				expectedFileRevision: read.file.revision,
				projectId: f.projectId,
				dependentTaskId: f.taskId,
				prerequisiteTaskId: f.prerequisiteTaskId,
				condition: "operator-task-done",
			}).ok,
		).toBe(true);
		const out = await dispatch(f, {
			observe: during(() => {
				expect(f.tasks.setStatus(f.projectId, f.prerequisiteTaskId, 3, "open", "reopened").ok).toBe(true);
			}),
		});
		expect(out.status).toBe("aborted-before-transport");
		const abort = abortOf(f);
		expect(abort.state === "present" && abort.record.observedAssignmentState).toBe("prerequisites-changed");
	});

	it("control: the same dispatch with nothing changed during the read is sent", async () => {
		const f = await reviewerFixture();
		expect((await dispatch(f, { observe: during(() => {}) })).status).toBe("accepted");
	});
});

describe("REVIEW-PILOT-001B: native escalation evidence", () => {
	it("a refused request is reported as requested and refused by policy, and the write that happened anyway is still seen", async () => {
		const f = await reviewerFixture({ scenario: "native-approval-cmd,reviewer-write" });
		const out = await dispatch(f);
		expect(out.status).toBe("accepted");
		const turnId = out.status === "accepted" ? out.outcomeRecord?.turnId : null;
		if (typeof turnId === "string") await f.adapter.waitForTurnCompletion(turnId, 5_000);
		expect(
			(
				await recordEndoAfterRunObservationV0({
					root: f.root,
					attemptId: f.attemptId,
					observer: OBSERVER,
					trigger: "operator-command",
					harnessReported: "not-sampled",
				})
			).ok,
		).toBe(true);
		const e = readEndoAdapterDispatchEvidenceV0(f.root, f.attemptId);
		expect(e.nativeEscalation.session).toBe("refused-for-session-at-every-sample");
		expect(e.nativeEscalation.stream).toBe("read");
		expect(e.nativeEscalation.requests).toEqual([
			expect.objectContaining({
				nativeMethod: "item/commandExecution/requestApproval",
				resolution: "policy-refused",
				code: "reviewer-session-refused",
				attribution: "this-turn",
				instance: "authorised",
				reply: "sent",
			}),
		]);
		expect(e.nativeEscalation.consequence).toBe("not-observed-by-native-records");
		expect(e.gaps).toContain("native-escalation-requested");
		expect(e.gaps).not.toContain("native-escalation-accepted");
		expect(e.gaps).not.toContain("native-escalation-open");
		// A refusal is not "nothing was written": the fake wrote, and only the Git observation shows it.
		expect(e.gaps).toContain("worktree-changed-after-dispatch");
		expect(e.notEstablished.join(" ")).toMatch(/obeyed a refusal/);
		// R02: the harness report is named as Codex's thread-start report.
		expect(e.harnessReported.basis).toEqual(["codex-thread-start"]);
		expect(e.notEstablished.join(" ")).toMatch(/thread started/);
	});

	it("a request that does not name the dispatched turn is listed as session-level, never as this attempt's", async () => {
		const dir = tempDir("endo-001b-trigger-");
		const triggerFile = join(dir, "go");
		const f = await reviewerFixture({ scenario: "native-approval-idle", triggerFile });
		const out = await dispatch(f);
		expect(out.status).toBe("accepted");
		writeFileSync(triggerFile, "go");
		await until(() => f.adapter.liveView().recentApprovals.length > 0);
		const e = readEndoAdapterDispatchEvidenceV0(f.root, f.attemptId);
		expect(e.nativeEscalation.requests).toEqual([
			expect.objectContaining({ attribution: "session", resolution: "policy-refused" }),
		]);
	});

	it("an unreadable event stream is a gap, never an empty list of requests", async () => {
		const f = await reviewerFixture();
		expect((await dispatch(f)).status).toBe("accepted");
		const logs: string[] = [];
		const walk = (d: string) => {
			for (const name of readdirSync(d)) {
				const p = join(d, name);
				if (statSync(p).isDirectory()) walk(p);
				else if (name.endsWith(".log")) logs.push(p);
			}
		};
		walk(join(f.root, "events"));
		expect(logs.length).toBeGreaterThan(0);
		for (const log of logs) appendFileSync(log, "\u0000not a frame\n");
		const e = readEndoAdapterDispatchEvidenceV0(f.root, f.attemptId);
		expect(e.nativeEscalation.stream).not.toBe("read");
		expect(e.gaps).toContain("native-evidence-unreadable");
	});

	it("records say what sampled them: a controller samples the session's mode, a separate process never claims to", async () => {
		const f = await reviewerFixture();
		expect((await dispatch(f)).status).toBe("accepted");
		const pre = DevelopAdapterObservationsStoreV0.forRoot(f.root).readPoint(f.attemptId, "pre-transport");
		if (pre.state !== "present") throw new Error("no pre-transport record");
		expect(pre.record.access).toMatchObject({
			harnessReportBasis: "codex-thread-start",
			nativeEscalation: "refused-for-session",
			osEnforced: "not-established",
		});
		expect(pre.record.git).toBe("settled");
		const raw = JSON.parse(JSON.stringify(pre.record)) as EndoDevelopAdapterObservationV0;
		// Older records, without the 001B members, stay valid.
		const legacy = JSON.parse(JSON.stringify(raw)) as Record<string, Record<string, unknown>>;
		delete legacy.access?.harnessReportBasis;
		delete legacy.access?.nativeEscalation;
		delete (legacy as Record<string, unknown>).git;
		expect(() => validateEndoDevelopAdapterObservationV0(legacy, sha256HexV0)).not.toThrow();
		// A record whose members disagree with its recorder, or carry an unknown value, is refused.
		const forged = { ...raw, recordedBy: "operator-cli", point: "after-run", trigger: "operator-command" } as never;
		const forgedAccess = {
			...(forged as Record<string, unknown>),
			access: { ...raw.access, harnessReported: "not-sampled", nativeEscalation: "refused-for-session" },
		};
		expect(() => validateEndoDevelopAdapterObservationV0(forgedAccess, sha256HexV0)).toThrow(/nativeEscalation/);
		expect(() => validateEndoDevelopAdapterObservationV0({ ...raw, git: "probably-stopped" }, sha256HexV0)).toThrow(
			/git/,
		);
	});
});

describe("REVIEW-PILOT-001B: a cut-short Git read is stopped and reaped, and the record says only what is known", () => {
	it("the runner kills and reaps its child on abort, and starts none when already aborted", async () => {
		const dir = tempDir("endo-001b-git-");
		const pidFile = join(dir, "pid");
		const fake = join(dir, "git");
		writeFileSync(fake, `#!/bin/sh\necho $$ > "${pidFile}"\nexec sleep 30\n`);
		chmodSync(fake, 0o755);
		const stop = new AbortController();
		const run = runGitV0(["status"], {
			cwd: dir,
			env: { PATH: process.env.PATH ?? "" },
			limits: { timeoutMs: GIT_LIMITS_V0.timeoutMs, maxBytes: 1024 },
			gitPath: fake,
			signal: stop.signal,
		});
		await until(() => existsSync(pidFile) && readFileSync(pidFile, "utf8").trim() !== "");
		const pid = Number(readFileSync(pidFile, "utf8").trim());
		const started = Date.now();
		stop.abort();
		const result = await run;
		expect(result.aborted).toBe(true);
		expect(Date.now() - started).toBeLessThan(5_000);
		expect(() => process.kill(pid, 0)).toThrow();
		rmSync(pidFile);
		const never = await runGitV0(["status"], {
			cwd: dir,
			env: { PATH: process.env.PATH ?? "" },
			limits: { timeoutMs: GIT_LIMITS_V0.timeoutMs, maxBytes: 1024 },
			gitPath: fake,
			signal: stop.signal,
		});
		expect(never.aborted).toBe(true);
		await new Promise((r) => setTimeout(r, 100));
		expect(existsSync(pidFile)).toBe(false);
	});

	it("the revision observer starts no further Git once aborted, and idle() waits for the running one", async () => {
		const dir = tempDir("endo-001b-obs-");
		const stop = new AbortController();
		let calls = 0;
		let running = 0;
		const observer = new GitRevisionObserverV0({
			signal: stop.signal,
			runner: (_args, { signal }) => {
				calls += 1;
				running += 1;
				return new Promise((resolve) => {
					signal?.addEventListener("abort", () =>
						setTimeout(() => {
							running -= 1;
							resolve({
								code: null,
								stdout: Buffer.alloc(0),
								truncated: false,
								timedOut: false,
								notFound: false,
								stderr: "",
								aborted: true,
							});
						}, 50),
					);
				});
			},
		});
		const observed = observer.observe(dir);
		await until(() => calls === 1);
		stop.abort();
		await observed;
		await observer.idle();
		expect(running).toBe(0);
		expect(calls).toBe(1);
	});

	it.each([
		["a cancellable read that stops when asked", true, true, "stopped-and-reaped"],
		["a cancellable read that ignores the stop", true, false, "not-confirmed"],
		["a read that never said it could be cancelled", false, true, "not-confirmed"],
	] as const)(
		"%s is recorded as %s",
		async (_name, cancellable, honours, expected) => {
			const f = await reviewerFixture();
			// Only the pre-transport read is cut short; the post-transport read, which has no bound of its own, reads as usual.
			let first = true;
			const observer: EndoDispatchObserverV0 = {
				version: "0.0.0-test",
				cancellable,
				take: (directory, options) => {
					if (!first) return OBSERVER.take(directory, options);
					first = false;
					return new Promise((resolve) => {
						const end = () =>
							resolve({ startedAtMs: 1, endedAtMs: 2, result: { state: "unavailable", reason: "git-failed" } });
						if (honours) options?.signal?.addEventListener("abort", end);
						else setTimeout(end, 4_000);
					});
				},
			};
			const out = await dispatch(f, { observe: observer, approvalTtlMs: 6_500 });
			expect(out.status).toBe("accepted");
			const pre = DevelopAdapterObservationsStoreV0.forRoot(f.root).readPoint(f.attemptId, "pre-transport");
			if (pre.state !== "present") throw new Error("no pre-transport record");
			expect(pre.record.result).toEqual({ state: "unavailable", reason: "timed-out" });
			expect(pre.record.git).toBe(expected);
		},
		20_000,
	);

	it("no time left: Git is not run at all, and the record says so", async () => {
		const f = await reviewerFixture();
		const out = await dispatch(f, { approvalTtlMs: 1_500 });
		expect(out.status).toBe("accepted");
		const pre = DevelopAdapterObservationsStoreV0.forRoot(f.root).readPoint(f.attemptId, "pre-transport");
		expect(pre.state === "present" && pre.record.git).toBe("not-run");
	});
});
