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
import { buildCodexCanonicalEventV0, codexEndoSessionIdV0 } from "../adapters/codex/events.ts";
import {
	CODEX_NATIVE_APPROVAL_METHOD_KINDS_V0,
	codexExactIdentityV0,
	codexRequestIdIdentityV0,
	parseCodexServerRequestV0,
} from "../adapters/codex/native-approvals.ts";
import {
	dispatchEndoAssignmentAttemptV0,
	type EndoAssignmentDispatchOptionsV0,
	endoNativeEscalationProblemV0,
} from "../adapters/develop/assignment-dispatch.ts";
import { DevelopCoordinationGitV0 } from "../adapters/develop/coordination.ts";
import {
	type EndoDispatchObserverV0,
	endoAdapterOutcomeContractV0,
	readEndoAdapterDispatchEvidenceV0,
	recordEndoAdapterObservationV0,
	recordEndoAfterRunObservationV0,
} from "../adapters/develop/dispatch-observations.ts";
import {
	assessEndoNativeApprovalRecordsV0,
	type EndoNativeApprovalRecordV0,
	endoCodexAuthorisedSessionV0,
} from "../adapters/develop/native-escalation-assessment.ts";
import {
	endoNativeEscalationGapsV0,
	endoNativeEscalationStreamOfV0,
	readEndoNativeEscalationRequestsV0,
} from "../adapters/develop/native-escalation-evidence.ts";
import { GIT_LIMITS_V0, runGitV0 } from "../adapters/git/readonly-git.ts";
import { GitRevisionObserverV0 } from "../adapters/git/revision-observer.ts";
import { endoCodexReadOnlyObserverV0, endoTerminalDispatchObserverV0 } from "../cli/assignment-dispatch-terminal.ts";
import { codexSessionCommand } from "../cli/codex.ts";
import { endoAdapterSessionKeyV0 } from "../protocol/develop-adapter.ts";
import { ENDO_DEVELOP_ADAPTER_OUTCOME_SCHEMA_V0 } from "../protocol/develop-adapter-authorization.ts";
import {
	type EndoDevelopAdapterObservationV0,
	validateEndoDevelopAdapterObservationV0,
} from "../protocol/develop-adapter-observation.ts";
import { sha256HexV0 } from "../runtime/contracts/canonical-json.ts";
import { DevelopAttemptsServiceV0 } from "../runtime/contracts/develop-attempts.ts";
import { acquireEndoAttachmentLockV0 } from "../storage/attachment-lock.ts";
import { endoAttachmentReceiptPathV0 } from "../storage/commitment-inventory.ts";
import { DevelopAdapterAuthorizationsStoreV0 } from "../storage/develop-adapter-authorizations.ts";
import { DevelopAdapterObservationsStoreV0 } from "../storage/develop-adapter-observations.ts";
import { DevelopAttemptsStoreV0 } from "../storage/develop-attempts.ts";
import { DevelopCoordinationStoreV0 } from "../storage/develop-coordination.ts";
import { DevelopTasksStoreV0 } from "../storage/develop-tasks.ts";
import { openEndoAttachmentEventStreamV0 } from "../storage/event-store.ts";
import { readEndoEventStoreV0 } from "../storage/event-store-read.ts";
import { endoEventStreamPathV0 } from "../storage/event-stream-path.ts";
import { detectEndoStoreFormatV0 } from "../storage/store-format.ts";
import { migrateEndoEventStoreV0 } from "../storage/store-format-write.ts";
import { openTestLegacyStoreV0 } from "./helpers/legacy-store.ts";

const FAKE_CODEX = fileURLToPath(new URL("./fixtures/fake-codex-app-server.mjs", import.meta.url));
const CLI = fileURLToPath(new URL("../cli/index.ts", import.meta.url));
/** `endo assign evidence`, as the operator runs it: its human-readable lines on stderr. */
const evidenceWords = (root: string, attemptId: string): string => {
	const r = spawnSync(process.execPath, [CLI, "assign", "evidence", "--root", root, "--attempt", attemptId], {
		encoding: "utf8",
		timeout: 60_000,
	});
	if (r.status !== 0) throw new Error(`assign evidence exited ${r.status}: ${r.stderr}`);
	return r.stderr;
};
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
	/** 001B-R2 (Astra's control): change the options object the adapter keeps, after it is built. */
	afterConstruction?: (retained: ConstructorParameters<typeof CodexDevelopAdapterV0>[0]) => void;
}

async function openAdapter(o: AdapterOptionsV0): Promise<CodexDevelopAdapterV0> {
	const check = await runCodexLocalProtocolCheckV0({
		root: o.root,
		attachment: o.attachmentId,
		executable: FAKE_CODEX,
		checkCwd: o.cwd,
		env: baseEnv(),
	});
	const retained: ConstructorParameters<typeof CodexDevelopAdapterV0>[0] = {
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
	};
	const adapter = new CodexDevelopAdapterV0(retained);
	o.afterConstruction?.(retained);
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
	/** 001B-R (F04): the assignment works in a registered sibling worktree of the repository (the session is opened there). */
	sibling?: boolean;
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
	const coord = new DevelopCoordinationStoreV0(root);
	// 001B-R (F04): a registered sibling worktree, validated as the CLI validates it.
	let worktree = repo;
	let fileRevision = 0;
	if (opts.sibling === true) {
		const sibling = join(base, "sibling");
		git(repo, "worktree", "add", "-q", "-b", "sibling-wt", sibling);
		const tasksRead = tasks.read();
		if (!tasksRead.ok) throw new Error("tasks unreadable");
		const proj = tasksRead.file.projects.find((p) => p.id === project.value.id);
		if (proj === undefined) throw new Error("no project");
		const validated = await new DevelopCoordinationGitV0().validateSiblingWorktree(proj, sibling);
		if (!validated.ok) throw new Error(validated.detail);
		const reg = coord.registerWorktree({
			expectedFileRevision: 0,
			projectId: project.value.id,
			worktreePath: validated.worktree.worktreePath,
			commonDir: validated.worktree.commonDir,
			gitDir: validated.worktree.gitDir,
			label: "sibling",
		});
		if (!reg.ok) throw new Error(reg.code);
		worktree = reg.value.worktreePath;
		fileRevision = reg.file.revision;
	}
	const adapter = await openAdapter({
		root,
		cwd: worktree,
		attachmentId: "codex.reviewer",
		...(opts.scenario === undefined ? {} : { scenario: opts.scenario }),
		...(opts.logFile === undefined ? {} : { logFile: opts.logFile }),
		...(opts.triggerFile === undefined ? {} : { triggerFile: opts.triggerFile }),
		sandboxMode: opts.sandboxMode ?? "read-only",
		nativeEscalation: opts.nativeEscalation ?? "refused",
	});
	const commonDir = realpathSync(join(repo, ".git"));
	const c1 = coord.declareCandidate({
		expectedFileRevision: fileRevision,
		projectId: project.value.id,
		taskId: task.value.id,
		candidate: {
			kind: "git-commit",
			commonDir,
			worktreePath: worktree,
			commitSha: git(worktree, "rev-parse", "HEAD"),
			treeSha: git(worktree, "rev-parse", "HEAD^{tree}"),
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
			worktreePath: worktree,
			registration: opts.sibling === true ? "registered-sibling" : "project-path",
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
		worktree,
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

// ---- ENDOPHASIA-REVIEW-PILOT-001B-R: Neon's independent audit of #232 ---------------------------------------------------------------
//
// Synthetic native records are written into the reviewer's own attachment stream, through the store's own writer, after the adapter has
// closed: they stand for what a Codex session could have recorded, and each test says which part of the reading it exercises.

let syntheticLive = 1_000_000;
interface SyntheticNativeV0 {
	kind: "requested" | "resolved";
	atMs: number;
	payload: Record<string, string | number | boolean | null>;
	/** 001B-R3 (R2-1): the thread of the event's own session coordinate, when it is not the payload's session thread. */
	eventThreadId?: string | null;
	/** 001B-R4 (R3-F01): the turn of the event's own run coordinate, when it is not the payload's turn. */
	eventTurnId?: string | null;
	/**
	 * 001B-R4 (R3-F02): the event's source. By default the writer's: Codex's own `server-resolved` notice (a cancellation, no reply)
	 * is a runtime fact, and every adapter decision an authority decision.
	 */
	source?: "runtime-fact" | "authority-decision";
}

/** The fake App Server's thread: the session every reviewer fixture is authorised for. */
const FAKE_THREAD = "019a0000-0000-7000-8000-000000000010";
const FOREIGN_THREAD = "019a0000-0000-7000-8000-0000000000ff";
/** 001B-R3 (R2-1): the authorised persistent session, as the authorisation records it, for synthetic reads. */
const BOUND = { source: "codex-live", sessionKey: `codex-live:persistent:endo.session.codex.${FAKE_THREAD}` } as const;

/** Into the attachment's own stream on an E4 store, or into the legacy log on a legacy one (where the fixture's adapter writes). */
function appendNative(root: string, attachmentId: string, items: readonly SyntheticNativeV0[]): void {
	const legacy = detectEndoStoreFormatV0(root).state === "legacy-only";
	const lock = legacy ? null : acquireEndoAttachmentLockV0(root, attachmentId);
	const store = lock === null ? openTestLegacyStoreV0(root) : openEndoAttachmentEventStreamV0(root, lock);
	try {
		for (const it of items) {
			syntheticLive += 1;
			const live = syntheticLive;
			const turnId =
				it.eventTurnId !== undefined
					? it.eventTurnId
					: typeof it.payload.turnId === "string"
						? it.payload.turnId
						: null;
			const notice =
				it.payload.code === "server-resolved" && it.payload.resolution === "cancelled" && !("reply" in it.payload);
			store.ingest(
				buildCodexCanonicalEventV0({
					context: {
						attachment: attachmentId,
						instanceId: String(it.payload.instanceId ?? "synthetic"),
						threadId:
							it.eventThreadId !== undefined
								? it.eventThreadId
								: typeof it.payload.threadId === "string"
									? it.payload.threadId
									: null,
						nextSequence: () => live,
						nextLive: () => live,
						now: () => new Date(it.atMs).toISOString(),
					},
					kind: it.kind === "requested" ? "codex.native-approval-requested" : "codex.native-approval-resolved",
					source: it.source ?? (it.kind === "requested" || notice ? "runtime-fact" : "authority-decision"),
					payload: it.payload,
					turnId,
				}),
			);
		}
	} finally {
		store.close();
		lock?.release();
	}
}

const nativeRequest = (o: {
	instanceId: string;
	turnId: string | null;
	requestId: string;
	threadId?: string;
	requestThreadId?: string | null;
	/** 001B-R2 (A1): a record as the adapter wrote it before every request kept its own thread (no `requestThreadId` at all). */
	historical?: true;
}): SyntheticNativeV0["payload"] => ({
	instanceId: o.instanceId,
	threadId: o.threadId ?? FAKE_THREAD,
	// As the adapter now writes it: the thread the request itself named, apart from the session's own.
	...(o.historical === true
		? {}
		: { requestThreadId: o.requestThreadId === undefined ? (o.threadId ?? FAKE_THREAD) : o.requestThreadId }),
	turnId: o.turnId,
	itemId: "item-synthetic",
	requestId: o.requestId,
	nativeMethod: "item/commandExecution/requestApproval",
	// 001B-R7: the kind the parser gives this method (`native-approvals.ts`); the fixture said "command", which no writer writes.
	approvalKind: "command-execution",
	proposesBroadening: false,
});

const nativeResolution = (
	request: SyntheticNativeV0["payload"],
	o: { resolution: "accepted" | "declined" | "cancelled"; code?: string; reply?: "sent" | "not-sent" },
): SyntheticNativeV0["payload"] => ({
	...request,
	resolution: o.resolution,
	...(o.resolution === "accepted" ? { scope: "once" } : { code: o.code ?? "reviewer-session-refused" }),
	...(o.reply === undefined ? {} : { reply: o.reply }),
});

/** A dispatched reviewer attempt whose turn has finished, its adapter closed so its stream can be written. */
async function dispatchedAndClosed(opts: ReviewerFixtureOptionsV0 = {}) {
	const f = await reviewerFixture(opts);
	const out = await dispatch(f);
	if (out.status !== "accepted") throw new Error(`dispatch ${out.status}`);
	const turnId = out.outcomeRecord?.turnId;
	if (typeof turnId !== "string") throw new Error("no turn id");
	await f.adapter.waitForTurnCompletion(turnId, 5_000);
	const auth = DevelopAdapterAuthorizationsStoreV0.forRoot(f.root).read(f.attemptId).authorization;
	if (auth.state !== "present") throw new Error("no authorisation");
	await f.adapter.close();
	return { f, turnId, instanceId: auth.record.instanceId };
}

async function afterRunNow(f: Fixture): Promise<number> {
	const r = await recordEndoAfterRunObservationV0({
		root: f.root,
		attemptId: f.attemptId,
		observer: OBSERVER,
		trigger: "operator-command",
		harnessReported: "not-sampled",
	});
	if (!r.ok) throw new Error(r.code);
	return r.recording.observation.startedAtMs;
}

/** A migrated (mixed) store whose sealed legacy log holds one record of the reviewer's producer. */
function migratedStore(): string {
	const root = tempDir("endo-001b-r-mixed-");
	const legacy = openTestLegacyStoreV0(root);
	legacy.ingest(
		buildCodexCanonicalEventV0({
			context: {
				attachment: "codex.reviewer",
				instanceId: "inst-legacy",
				threadId: "thread-legacy",
				nextSequence: () => 1,
				nextLive: () => 1,
				now: () => new Date(1_000).toISOString(),
			},
			kind: "codex.thread-started",
			payload: { instanceId: "inst-legacy", threadId: "thread-legacy" },
		}),
	);
	legacy.close();
	expect(migrateEndoEventStoreV0(root, true).state.state).toBe("mixed");
	return root;
}

const evidenceOf = ({ reasons, ...r }: ReturnType<typeof readEndoNativeEscalationRequestsV0>) =>
	({
		session: "refused-for-session-at-every-sample",
		window: null,
		consequence: "not-observed-by-native-records",
		streamReasons: reasons,
		...r,
	}) as Parameters<typeof endoNativeEscalationGapsV0>[0];

describe("REVIEW-PILOT-001B-R F01: an event stream is read only when the reviewer's own stream is there and verified", () => {
	it("on a migrated store, a missing reviewer stream is absent, never read and empty, though the sealed legacy stream is whole", () => {
		const root = migratedStore();
		const r = readEndoNativeEscalationRequestsV0({
			root,
			attachmentId: "codex.reviewer",
			instanceId: "inst-a",
			turnId: null,
			session: BOUND,
			fromMs: 0,
			toMs: Date.now(),
		});
		expect(r.stream).toBe("absent");
		expect(r.requests).toEqual([]);
		expect(endoNativeEscalationGapsV0(evidenceOf(r))).toEqual(
			expect.arrayContaining(["native-evidence-unreadable", "native-evidence-stream-absent"]),
		);
		// Control: once the reviewer's stream exists and is committed, the same store reads whole, and an empty list is genuinely empty.
		appendNative(root, "codex.reviewer", [
			{
				kind: "resolved",
				atMs: 2_000,
				payload: nativeResolution(nativeRequest({ instanceId: "x", turnId: null, requestId: "r0" }), {
					resolution: "cancelled",
					code: "server-resolved",
				}),
			},
		]);
		const again = readEndoNativeEscalationRequestsV0({
			root,
			attachmentId: "codex.reviewer",
			instanceId: "inst-a",
			turnId: null,
			session: BOUND,
			fromMs: 0,
			toMs: Date.now(),
		});
		expect(again.stream).toBe("read");
		expect(again.requests).toEqual([]);
		expect(endoNativeEscalationGapsV0(evidenceOf(again))).not.toContain("native-evidence-unreadable");
	});

	it("a truncated discovery, an undiscovered store and an uncommitted suffix are incomplete; unverified requests are marked", () => {
		const root = migratedStore();
		appendNative(root, "codex.aaa", [
			{
				kind: "requested",
				atMs: 2_000,
				payload: nativeRequest({ instanceId: "x", turnId: null, requestId: "r-aaa" }),
			},
		]);
		const req = nativeRequest({ instanceId: "inst-a", turnId: "t", requestId: "r1" });
		appendNative(root, "codex.reviewer", [{ kind: "requested", atMs: 2_000, payload: req }]);
		// Truncated: the reader stopped before the reviewer's attachment.
		const truncated = endoNativeEscalationStreamOfV0(
			readEndoEventStoreV0(root, { maxAttachments: 1 }),
			"codex.reviewer",
		);
		expect(truncated.stream).toBe("incomplete");
		expect(truncated.reasons).toContain("attachments-truncated");
		// Uncommitted: a later frame lies past the stream's committed watermark and receipt (written, then its commitment put back).
		const log = endoEventStreamPathV0(root, { kind: "attachment", attachmentId: "codex.reviewer" });
		const commitment = [endoAttachmentReceiptPathV0(root, "codex.reviewer"), join(`${log}.commit`, "watermark")].map(
			(p) => [p, readFileSync(p)] as const,
		);
		appendNative(root, "codex.reviewer", [
			{
				kind: "requested",
				atMs: 3_000,
				payload: nativeRequest({ instanceId: "inst-a", turnId: "t", requestId: "r2" }),
			},
		]);
		for (const [p, bytes] of commitment) {
			rmSync(p);
			writeFileSync(p, bytes);
		}
		const args = {
			root,
			attachmentId: "codex.reviewer",
			instanceId: "inst-a",
			turnId: "t",
			session: BOUND,
			fromMs: 0,
			toMs: Date.now(),
		};
		const uncommitted = readEndoNativeEscalationRequestsV0(args);
		// The store reader decodes nothing past the committed receipt: r2 cannot be listed, and the list says it may be missing requests.
		expect(uncommitted.stream).toBe("incomplete");
		expect(uncommitted.reasons).toContain("attachment-stream-incomplete-uncertain");
		expect(uncommitted.requests.map((r) => [r.requestId, r.record])).toEqual([["r1", "verified"]]);
		expect(endoNativeEscalationGapsV0(evidenceOf(uncommitted))).toContain("native-evidence-unreadable");
		// Undiscovered: a directory the reader rejects leaves discovery incomplete, so no stream is verified (evidenceLength 0): what is read
		// is listed and marked unverified, never as verified.
		mkdirSync(join(root, "events", "attachments", "not a valid attachment"), { recursive: true });
		const undiscovered = readEndoNativeEscalationRequestsV0(args);
		expect(undiscovered.stream).toBe("incomplete");
		expect(undiscovered.reasons).toEqual(
			expect.arrayContaining(["discovery-incomplete", "unverified-records-included"]),
		);
		expect(undiscovered.requests.map((r) => [r.requestId, r.record])).toEqual([["r1", "unverified"]]);
	});
});

describe("REVIEW-PILOT-001B-R F02: attribution binds the instance, the turn and the thread, and resolutions their instance", () => {
	it("a turn id is taken only from a recorded transport outcome: a misbound outcome attributes nothing to the turn", async () => {
		const { f, turnId, instanceId } = await dispatchedAndClosed();
		const file = join(DevelopAdapterAuthorizationsStoreV0.forRoot(f.root).directory, `${f.attemptId}.outcome.json`);
		const outcome = JSON.parse(readFileSync(file, "utf8"));
		outcome.authorizationId = "endo.evidence.adapter-auth.000000000000000000000000";
		rmSync(file);
		writeFileSync(file, `${JSON.stringify(outcome)}\n`);
		appendNative(f.root, "codex.reviewer", [
			{
				kind: "requested",
				atMs: Date.now(),
				payload: nativeRequest({ instanceId, turnId, requestId: "r-misbound" }),
			},
		]);
		const e = readEndoAdapterDispatchEvidenceV0(f.root, f.attemptId);
		expect(e.transport).toEqual({ state: "damaged", reason: "misbound" });
		expect(e.nativeEscalation.requests).toEqual([
			expect.objectContaining({ requestId: "r-misbound", attribution: "session", instance: "authorised" }),
		]);
	});

	it("a request from another instance, for another thread or for none, naming the dispatched turn is session-level", async () => {
		const { f, turnId, instanceId } = await dispatchedAndClosed();
		const at = Date.now();
		appendNative(f.root, "codex.reviewer", [
			{
				kind: "requested",
				atMs: at,
				payload: nativeRequest({ instanceId: "inst-other", turnId, requestId: "r-other" }),
			},
			{
				kind: "requested",
				atMs: at,
				payload: nativeRequest({ instanceId, turnId, requestId: "r-foreign", requestThreadId: "thread-foreign" }),
			},
			{
				kind: "requested",
				atMs: at,
				payload: nativeRequest({ instanceId, turnId, requestId: "r-none", requestThreadId: null }),
			},
			{ kind: "requested", atMs: at, payload: nativeRequest({ instanceId, turnId, requestId: "r-owned" }) },
		]);
		const by = new Map(
			readEndoAdapterDispatchEvidenceV0(f.root, f.attemptId).nativeEscalation.requests.map((r) => [r.requestId, r]),
		);
		expect(by.get("r-other")).toMatchObject({ attribution: "session", instance: "other", thread: "owned" });
		expect(by.get("r-foreign")).toMatchObject({
			attribution: "session",
			instance: "authorised",
			thread: "other",
			requestThreadId: "thread-foreign",
		});
		expect(by.get("r-none")).toMatchObject({ attribution: "session", thread: "missing", requestThreadId: null });
		// Control: the authorised instance, its own thread, the dispatched turn.
		expect(by.get("r-owned")).toMatchObject({ attribution: "this-turn", instance: "authorised", thread: "owned" });
	});

	it("a request id reused by another instance shares no resolution with it", async () => {
		const { f, turnId, instanceId } = await dispatchedAndClosed();
		const at = Date.now();
		const theirs = nativeRequest({ instanceId: "inst-other", turnId: null, requestId: "codex-req:number:1:1" });
		const ours = nativeRequest({ instanceId, turnId, requestId: "codex-req:number:1:1" });
		appendNative(f.root, "codex.reviewer", [
			{ kind: "requested", atMs: at, payload: theirs },
			{
				kind: "resolved",
				atMs: at,
				payload: nativeResolution(theirs, { resolution: "cancelled", code: "server-resolved" }),
			},
			{ kind: "resolved", atMs: at, payload: nativeResolution(theirs, { resolution: "declined", reply: "sent" }) },
			{ kind: "requested", atMs: at, payload: ours },
		]);
		const e = readEndoAdapterDispatchEvidenceV0(f.root, f.attemptId);
		const mine = e.nativeEscalation.requests.find((r) => r.instanceId === instanceId);
		expect(mine).toMatchObject({ resolution: "none-recorded", reply: "not-recorded", code: null });
		expect(e.gaps).toContain("native-escalation-resolution-not-recorded");
	});
});

describe("REVIEW-PILOT-001B-R F02: Codex's notice is never the decision", () => {
	it("a server-resolved notice recorded before the adapter's own refusal does not stand in for it", async () => {
		const { f, turnId, instanceId } = await dispatchedAndClosed();
		const at = Date.now();
		const ours = nativeRequest({ instanceId, turnId, requestId: "r-notice-first" });
		appendNative(f.root, "codex.reviewer", [
			{ kind: "requested", atMs: at, payload: ours },
			{
				kind: "resolved",
				atMs: at,
				payload: nativeResolution(ours, { resolution: "cancelled", code: "server-resolved" }),
			},
			{ kind: "resolved", atMs: at, payload: nativeResolution(ours, { resolution: "declined", reply: "sent" }) },
		]);
		const e = readEndoAdapterDispatchEvidenceV0(f.root, f.attemptId);
		// 001B-R7 (contract 4): the notice never stands in for the refusal, and the two now conflict in outcome (resolution and code
		// differ, Codex's notices included), so neither is the settled outcome. Before R7 the refusal was read as the decision.
		expect(e.nativeEscalation.requests.find((r) => r.requestId === "r-notice-first")).toMatchObject({
			resolution: "disputed",
			code: null,
			reply: "sent",
		});
	});
});

describe("REVIEW-PILOT-001B-R F03: a manual after-run observation does not end the native record", () => {
	it("a request on the dispatched turn after a manual after-run observation is listed, set apart, and counted in the gaps", async () => {
		const { f, turnId, instanceId } = await dispatchedAndClosed();
		const observedAt = await afterRunNow(f);
		await new Promise((r) => setTimeout(r, 20));
		const late = nativeRequest({ instanceId, turnId, requestId: "r-late" });
		const unrelated = nativeRequest({ instanceId: "inst-other", turnId: "turn-other", requestId: "r-unrelated" });
		appendNative(f.root, "codex.reviewer", [
			{ kind: "requested", atMs: observedAt + 10, payload: late },
			{
				kind: "resolved",
				atMs: observedAt + 11,
				payload: nativeResolution(late, { resolution: "accepted", reply: "sent" }),
			},
			{ kind: "requested", atMs: observedAt + 12, payload: unrelated },
		]);
		const e = readEndoAdapterDispatchEvidenceV0(f.root, f.attemptId);
		expect(e.nativeEscalation.requests).toEqual([
			expect.objectContaining({
				requestId: "r-late",
				attribution: "this-turn",
				resolution: "operator-accepted",
				timing: "after-window",
			}),
		]);
		expect(e.nativeEscalation.beyondWindow).toEqual({ listed: 1, listedThisTurn: 1, listedSession: 0, notListed: 1 });
		expect(evidenceWords(f.root, f.attemptId)).toMatch(
			/1 on this turn AFTER the after-run observation; 1 later session-level request\(s\) not listed/,
		);
		expect(e.gaps).toEqual(
			expect.arrayContaining([
				"native-escalation-accepted",
				"native-escalation-requested",
				"native-escalation-after-window",
				"native-records-beyond-window-not-listed",
			]),
		);
	});
});

describe("REVIEW-PILOT-001B-R F06: what was not sent, and Git that was not stopped, are reported", () => {
	it("a refusal whose reply was not handed to the connection is its own gap", async () => {
		const { f, turnId, instanceId } = await dispatchedAndClosed();
		const req = nativeRequest({ instanceId, turnId, requestId: "r-unsent" });
		appendNative(f.root, "codex.reviewer", [
			{ kind: "requested", atMs: Date.now(), payload: req },
			{
				kind: "resolved",
				atMs: Date.now(),
				payload: nativeResolution(req, { resolution: "declined", reply: "not-sent" }),
			},
		]);
		const e = readEndoAdapterDispatchEvidenceV0(f.root, f.attemptId);
		expect(e.nativeEscalation.requests).toEqual([
			expect.objectContaining({ resolution: "policy-refused", reply: "not-sent" }),
		]);
		expect(e.gaps).toContain("native-escalation-reply-not-sent");
		// The operator's own reading says it, apart from the policy refusal.
		expect(evidenceWords(f.root, f.attemptId)).toMatch(/\(1 policy-refused\); 1 REPLY NOT SENT/);
	});

	it("a timed-out Git read whose child was not confirmed stopped is shown at its point and is a gap", async () => {
		const f = await reviewerFixture();
		const slow: EndoDispatchObserverV0 = {
			version: "0.0.0-test",
			take: () => new Promise((resolve) => setTimeout(() => resolve(null as never), 4_000)),
		};
		expect((await dispatch(f, { observe: slow, approvalTtlMs: 6_500 })).status).toBe("accepted");
		const e = readEndoAdapterDispatchEvidenceV0(f.root, f.attemptId);
		const pre = e.controllerObserved.points.find((p) => p.point === "pre-transport");
		expect(pre?.git).toBe("not-confirmed");
		expect(e.gaps).toContain("pre-transport-git-not-confirmed");
		expect(evidenceWords(f.root, f.attemptId)).toMatch(
			/pre-transport: recorded \(unavailable: timed-out; Git NOT CONFIRMED STOPPED/,
		);
	});

	it("a request refused because the connection was not current is recorded, not dropped", async () => {
		const dir = tempDir("endo-001b-r-stale-");
		mkdirSync(join(dir, "store"));
		const logFile = join(dir, "wire.jsonl");
		const triggerFile = join(dir, "go");
		const adapter = await openAdapter({
			root: join(dir, "store"),
			cwd: dir,
			attachmentId: "codex.reviewer",
			nativeEscalation: "refused",
			scenario: "native-approval-idle",
			logFile,
			triggerFile,
		});
		adapter.markDisconnected("test: connection not current");
		writeFileSync(triggerFile, "go");
		await until(() => wireReplies(logFile).length > 0);
		expect(wireReplies(logFile)[0]?.error?.code).toBe(-32000);
		await adapter.close();
		const requested = nativeEvents(join(dir, "store"), "codex.native-approval-requested");
		const resolved = nativeEvents(join(dir, "store"), "codex.native-approval-resolved");
		expect(requested).toHaveLength(1);
		expect(resolved).toEqual([
			expect.objectContaining({ resolution: "declined", code: "connection-not-current", reply: "sent" }),
		]);
	});

	it("an operator's pending request cancelled by a disconnect records its resolution", async () => {
		const dir = tempDir("endo-001b-r-cancel-");
		mkdirSync(join(dir, "store"));
		const triggerFile = join(dir, "go");
		let asked = false;
		const adapter = await openAdapter({
			root: join(dir, "store"),
			cwd: dir,
			attachmentId: "codex.builder",
			sandboxMode: "workspace-write",
			nativeEscalation: "operator",
			scenario: "native-approval-idle",
			triggerFile,
			onNativeApprovalRequest: () => {
				asked = true;
				return new Promise(() => {});
			},
		});
		writeFileSync(triggerFile, "go");
		await until(() => asked);
		adapter.markDisconnected("test: lost");
		await adapter.close();
		expect(nativeEvents(join(dir, "store"), "codex.native-approval-resolved")).toEqual([
			expect.objectContaining({ resolution: "cancelled", code: "stale-attachment", reply: "not-sent" }),
		]);
	});
});

describe("REVIEW-PILOT-001B-R F04: after the pre-transport Git read, the worktree, the target and the policy are checked again", () => {
	it("a sibling worktree whose .git pointer is swapped during the read aborts before the send", async () => {
		const f = await reviewerFixture({ sibling: true });
		const out = await dispatch(f, {
			observe: during(() => {
				const pointer = join(f.worktree, ".git");
				rmSync(pointer);
				writeFileSync(pointer, `gitdir: ${join(f.base, "elsewhere")}\n`);
			}),
		});
		expect(out).toMatchObject({ status: "aborted-before-transport" });
		const abort = abortOf(f);
		expect(abort.state === "present" && abort.record.observedAssignmentState).toBe("worktree-changed");
	});

	it("a sibling registration removed from the coordination file during the read aborts before the send", async () => {
		const f = await reviewerFixture({ sibling: true });
		const out = await dispatch(f, {
			observe: during(() => {
				const path = join(f.root, "develop", "coordination.json");
				const file = JSON.parse(readFileSync(path, "utf8"));
				delete file.registeredWorktrees;
				rmSync(path);
				writeFileSync(path, `${JSON.stringify(file)}\n`);
			}),
		});
		expect(out).toMatchObject({ status: "aborted-before-transport" });
		const abort = abortOf(f);
		expect(abort.state === "present" && abort.record.observedAssignmentState).toMatch(
			/^(worktree-changed|unreadable)$/,
		);
	});

	it("a project worktree replaced by a symlink during the read aborts before the send", async () => {
		const f = await reviewerFixture();
		const out = await dispatch(f, {
			observe: during(() => {
				const real = `${f.repo}-real`;
				spawnSync("mv", [f.repo, real]);
				spawnSync("ln", ["-s", real, f.repo]);
			}),
		});
		expect(out).toMatchObject({ status: "aborted-before-transport" });
		const abort = abortOf(f);
		expect(abort.state === "present" && abort.record.observedAssignmentState).toBe("worktree-changed");
	});

	it("HEAD moved off the target candidate, or the worktree dirtied, during the read aborts before the send", async () => {
		for (const act of ["commit", "dirty"] as const) {
			const f = await reviewerFixture();
			const out = await dispatch(f, {
				observe: during(() => {
					writeFileSync(join(f.repo, "README.md"), "changed\n");
					if (act === "commit") git(f.repo, "commit", "-qam", "moved");
				}),
			});
			expect(out).toMatchObject({ status: "aborted-before-transport" });
			const abort = abortOf(f);
			expect(abort.state === "present" && abort.record.observedAssignmentState).toBe("target-changed");
		}
	});

	it("a read-only sandbox no longer reported after the read aborts before the send", async () => {
		const f = await reviewerFixture();
		let readOnly = true;
		const out = await dispatch(f, {
			observeReadOnly: () => readOnly,
			observe: during(() => {
				readOnly = false;
			}),
		});
		expect(out).toMatchObject({ status: "aborted-before-transport" });
		const abort = abortOf(f);
		expect(abort.state === "present" && abort.record.observedAssignmentState).toBe("access-changed");
	});

	it("control: none of these changed during the read, and the same dispatch is sent", async () => {
		const f = await reviewerFixture({ sibling: true });
		expect((await dispatch(f, { observe: during(() => {}) })).status).toBe("accepted");
	});
});

describe("REVIEW-PILOT-001B-R F04: the stop grace fits inside the authority budget", () => {
	const binding = (f: Fixture) => {
		const auth = DevelopAdapterAuthorizationsStoreV0.forRoot(f.root);
		void auth;
		return {
			attemptId: f.attemptId,
			authorizationId: "endo.evidence.adapter-auth.000000000000000000000001",
			proposalDigest: "0".repeat(64),
			assignmentId: f.assignmentId,
			assignmentRevision: 1,
			worktreePath: f.repo,
			expectedCommonDir: null,
			target: null,
			declared: "read-only-intended" as const,
		};
	};
	const timed = async (observer: EndoDispatchObserverV0, timeoutMs: number) => {
		const f = await reviewerFixture();
		const started = Date.now();
		const r = await recordEndoAdapterObservationV0({
			root: f.root,
			observer,
			binding: binding(f),
			point: "pre-transport",
			trigger: "dispatch-committed",
			harnessReported: "not-sampled",
			timeoutMs,
		});
		return { elapsed: Date.now() - started, git: r.observation.git, result: r.observation.result };
	};

	it("a non-cancellable observer is not waited for past its bound, and a late rejection is harmless", async () => {
		const out = await timed(
			{ version: "t", take: () => new Promise((_, reject) => setTimeout(() => reject(new Error("late")), 1_500)) },
			300,
		);
		expect(out.elapsed).toBeLessThan(700);
		expect(out.git).toBe("not-confirmed");
		expect(out.result).toEqual({ state: "unavailable", reason: "timed-out" });
		await new Promise((r) => setTimeout(r, 1_400));
	});

	it("a cancellable observer that ignores its abort is waited for only inside the bound", async () => {
		const out = await timed(
			{
				version: "t",
				cancellable: true,
				take: () => new Promise((resolve) => setTimeout(() => resolve(null as never), 4_000)),
			},
			1_000,
		);
		expect(out.elapsed).toBeLessThan(1_400);
		expect(out.git).toBe("not-confirmed");
	});

	it("a cancellable observer that stops on its abort is recorded as stopped and reaped, inside the bound", async () => {
		const out = await timed(
			{
				version: "t",
				cancellable: true,
				take: (_d, o) =>
					new Promise((resolve) => {
						const t = setTimeout(() => resolve(null as never), 4_000);
						// Stopping takes time, as killing and reaping a real child does: the stop must fit in what the bound kept back.
						o?.signal?.addEventListener("abort", () => {
							clearTimeout(t);
							setTimeout(() => resolve(null as never), 60);
						});
					}),
			},
			1_000,
		);
		expect(out.elapsed).toBeLessThan(1_400);
		expect(out.git).toBe("stopped-and-reaped");
	});

	it("a non-cancellable observer is given up at its bound, not earlier", async () => {
		// The bound is the authority's: a slow but finishing read inside it is recorded, not cut short by a reserve it does not need.
		const out = await timed(
			{ version: "t", take: () => new Promise((resolve) => setTimeout(() => resolve(null as never), 250)) },
			300,
		);
		expect(out.git).toBe("settled");
	});
});

describe("REVIEW-PILOT-001B-R F05: a reviewer workbench grants no browser session authority", () => {
	it("refuses Everyday (and Protected) for a reviewer before anything starts, and names the reviewer command correctly", async () => {
		const dir = tempDir("endo-001b-r-mode-");
		for (const mode of ["everyday", "protected"])
			await expect(
				codexSessionCommand([
					dir,
					"--cwd",
					dir,
					"--workbench",
					"--reviewer",
					"--sandbox",
					"read-only",
					"--mode",
					mode,
				]),
			).rejects.toThrow(/--reviewer.*strict/);
		// The refusal of a read-only assignment on an ordinary session names commands that exist.
		const hint = endoNativeEscalationProblemV0("read-only-intended", "codex", () => "operator-decided");
		expect(hint).toContain("endo codex session --workbench --reviewer --sandbox read-only");
		expect(hint).toContain("endo develop --harness codex --reviewer --sandbox read-only");
		expect(hint).not.toMatch(/endo codex --reviewer/);
	});
});

describe("REVIEW-PILOT-001B-R B3: unverified bindings and the reviewer evidence", () => {
	it("a repository that can no longer be verified, or an unreadable assignment, promotes nothing and drops nothing", async () => {
		const logFile = join(tempDir("endo-001b-r-b3-"), "wire.json");
		const { f } = await dispatchedAndClosed({ sibling: true, scenario: "native-approval-cmd", logFile });
		await afterRunNow(f);
		const before = readEndoAdapterDispatchEvidenceV0(f.root, f.attemptId);
		expect(before.controllerObserved.points.map((p) => p.binding)).toEqual(["matches", "matches", "matches"]);
		expect(before.nativeEscalation.requests.map((r) => [r.resolution, r.attribution])).toEqual([
			["policy-refused", "this-turn"],
		]);

		// The sibling's registration goes, as #231 allows once its assignment has ended.
		const read = f.coord.read();
		if (!read.ok) throw new Error(read.reason);
		const assignment = read.file.assignments.find((a) => a.assignmentId === f.assignmentId);
		const reg = (read.file.registeredWorktrees ?? []).find((w) => w.worktreePath === f.worktree);
		if (assignment === undefined || reg === undefined) throw new Error("fixture");
		expect(f.coord.endAssignment(f.assignmentId, assignment.revision, "closed").ok).toBe(true);
		const again = f.coord.read();
		if (!again.ok) throw new Error(again.reason);
		expect(f.coord.unregisterWorktree(reg.worktreeId, again.file.revision).ok).toBe(true);
		const unverified = readEndoAdapterDispatchEvidenceV0(f.root, f.attemptId);
		expect(unverified.controllerObserved.points.map((p) => p.binding)).toEqual([
			"repository-unverified",
			"repository-unverified",
			"repository-unverified",
		]);
		// The session's own reports (harness basis, escalation mode), the native list, its window and its attribution are read as before:
		// they describe the session, not the repository. Nothing is stronger; every earlier gap stays and the repository's is added.
		expect(unverified.harnessReported).toEqual(before.harnessReported);
		expect(unverified.nativeEscalation).toEqual(before.nativeEscalation);
		expect(unverified.gaps).toEqual(expect.arrayContaining([...before.gaps, "repository-identity-unavailable"]));

		writeFileSync(f.coord.path, "{not json");
		const unreadable = readEndoAdapterDispatchEvidenceV0(f.root, f.attemptId);
		expect(unreadable.controllerObserved.points.map((p) => p.binding)).toEqual([
			"assignment-unverified",
			"assignment-unverified",
			"assignment-unverified",
		]);
		expect(unreadable.harnessReported).toEqual(before.harnessReported);
		expect(unreadable.nativeEscalation).toEqual(before.nativeEscalation);
		expect(unreadable.gaps).toEqual(expect.arrayContaining([...before.gaps, "assignment-unreadable"]));
	});
});

// ---- ENDOPHASIA-REVIEW-PILOT-001B-R2: Astra's acceptance findings A1-A5 and two distinguishing controls -------------------------------

describe("REVIEW-PILOT-001B-R2 A1: a request's own thread is kept, never taken from the session", () => {
	const cases: readonly [string, "owned" | "other" | "missing", "this-turn" | "session"][] = [
		["native-approval-permissions,request-thread-omitted", "missing", "session"],
		["native-approval-unknown,request-thread-omitted", "missing", "session"],
		["native-approval-cmd,request-thread-omitted", "missing", "session"],
		["native-approval-permissions,request-thread-foreign", "other", "session"],
		["native-approval-unknown,request-thread-foreign", "other", "session"],
		["native-approval-permissions", "owned", "this-turn"],
		["native-approval-unknown", "owned", "this-turn"],
		["native-approval-cmd", "owned", "this-turn"],
	];
	for (const [scenario, thread, attribution] of cases)
		it(`${scenario}: ${thread} thread, ${attribution}, refused on the wire`, async () => {
			const logFile = join(tempDir("endo-001b-r2-a1-"), "wire.json");
			const { f } = await dispatchedAndClosed({ scenario, logFile });
			const e = readEndoAdapterDispatchEvidenceV0(f.root, f.attemptId);
			expect(e.nativeEscalation.requests).toHaveLength(1);
			expect(e.nativeEscalation.requests[0]).toMatchObject({
				thread,
				attribution,
				resolution: "policy-refused",
				reply: "sent",
				...(thread === "missing" ? { requestThreadId: null } : {}),
			});
			// The construction-fixed refusal: whatever the thread, nothing was accepted on the wire.
			const replies = wireReplies(logFile);
			expect(replies).toHaveLength(1);
			const r = replies[0]?.result as Record<string, unknown> | undefined;
			expect(r?.decision === "accept" || r?.decision === "acceptForSession").toBe(false);
			if (r?.permissions !== undefined) expect(r.permissions).toEqual({});
		});

	it("a historical record that never named its request's thread is unestablished, never owned", async () => {
		const { f, turnId, instanceId } = await dispatchedAndClosed();
		const at = Date.now();
		const old = nativeRequest({ instanceId, turnId, requestId: "r-historical", historical: true });
		appendNative(f.root, "codex.reviewer", [
			{ kind: "requested", atMs: at, payload: old },
			{ kind: "resolved", atMs: at, payload: nativeResolution(old, { resolution: "declined", reply: "sent" }) },
		]);
		const e = readEndoAdapterDispatchEvidenceV0(f.root, f.attemptId);
		expect(e.nativeEscalation.requests.find((r) => r.requestId === "r-historical")).toMatchObject({
			thread: "unestablished",
			requestThreadId: null,
			attribution: "session",
		});
		expect(e.gaps).toContain("native-request-thread-unestablished");
	});
});

describe("REVIEW-PILOT-001B-R2 A2: a turn comes only from an outcome consistent with its authorisation", () => {
	it("each contradictory field, one at a time, leaves the record damaged and the request session-level", async () => {
		const { f } = await dispatchedAndClosed({ scenario: "native-approval-cmd" });
		const file = join(DevelopAdapterAuthorizationsStoreV0.forRoot(f.root).directory, `${f.attemptId}.outcome.json`);
		const original = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
		const read = () => readEndoAdapterDispatchEvidenceV0(f.root, f.attemptId);
		const rewrite = (delta: Record<string, unknown>) => {
			rmSync(file);
			writeFileSync(file, JSON.stringify({ ...original, ...delta }));
		};
		// Control: the record as written.
		rewrite({});
		expect(read().transport).toMatchObject({ state: "recorded", status: "accepted" });
		expect(read().nativeEscalation.requests[0]?.attribution).toBe("this-turn");
		const variants: readonly [string, Record<string, unknown>, "misbound" | "inconsistent"][] = [
			["instance", { instanceId: "inst-foreign" }, "misbound"],
			["session key", { sessionKey: "codex-live:launch:foreign" }, "misbound"],
			[
				"harness, source and session",
				{ harnessFamily: "pi", source: "pi-live", sessionKey: "pi-live:foreign" },
				"misbound",
			],
			[
				"refused, keeping the turn",
				{ status: "refused", disposition: null, receiptId: null, refusalCode: "stale-attachment" },
				"inconsistent",
			],
			["unknown, keeping the turn", { status: "unknown", disposition: null, receiptId: null }, "inconsistent"],
			["accepted without a disposition", { disposition: null }, "inconsistent"],
			[
				"refused without a code",
				{ status: "refused", turnId: null, disposition: null, receiptId: null },
				"inconsistent",
			],
		];
		for (const [what, delta, reason] of variants) {
			rewrite(delta);
			const e = read();
			expect(e.transport, what).toEqual({ state: "damaged", reason });
			expect(e.gaps, what).toContain("transport-record-damaged");
			// Kept, as session-level evidence: never this turn's.
			expect(
				e.nativeEscalation.requests.map((r) => [r.resolution, r.attribution]),
				what,
			).toEqual([["policy-refused", "session"]]);
		}
	});
});

describe("REVIEW-PILOT-001B-R2 A3: late requests are counted by their attribution", () => {
	it("late owned, foreign and threadless requests on the dispatched turn: one on this turn, two session-level, in both readings", async () => {
		const { f, turnId, instanceId } = await dispatchedAndClosed();
		const at = await afterRunNow(f);
		await new Promise((r) => setTimeout(r, 20));
		appendNative(
			f.root,
			"codex.reviewer",
			([FAKE_THREAD, "thread-foreign", null] as const).map((requestThreadId, i) => ({
				kind: "requested" as const,
				atMs: at + 10 + i,
				payload: nativeRequest({ instanceId, turnId, requestThreadId, requestId: `r-late-${i}` }),
			})),
		);
		const e = readEndoAdapterDispatchEvidenceV0(f.root, f.attemptId);
		expect(e.nativeEscalation.requests.map((r) => [r.thread, r.attribution, r.timing])).toEqual([
			["owned", "this-turn", "after-window"],
			["other", "session", "after-window"],
			["missing", "session", "after-window"],
		]);
		expect(e.nativeEscalation.beyondWindow).toEqual({ listed: 3, listedThisTurn: 1, listedSession: 2, notListed: 0 });
		const words = evidenceWords(f.root, f.attemptId);
		expect(words).toMatch(/1 on this turn AFTER the after-run observation/);
		expect(words).toMatch(/2 session-level \(not attributable to this turn\) AFTER the after-run observation/);
		expect(words).not.toMatch(/[23] on this turn AFTER/);
	});
});

describe("REVIEW-PILOT-001B-R2 A4: a stream read whole is not a history read whole", () => {
	const read = (root: string) =>
		readEndoNativeEscalationRequestsV0({
			root,
			attachmentId: "codex.reviewer",
			instanceId: "a",
			turnId: "t",
			session: BOUND,
			fromMs: 2_000,
			toMs: 4_000,
		});

	it("a request record without its id is counted, and the history is incomplete", () => {
		const root = migratedStore();
		const req = nativeRequest({ instanceId: "a", turnId: "t", requestId: "lost" });
		delete req.requestId;
		appendNative(root, "codex.reviewer", [{ kind: "requested", atMs: 3_000, payload: req }]);
		const r = read(root);
		expect(r.stream).toBe("read");
		expect(r.requests).toEqual([]);
		expect(r.interpretation).toMatchObject({ state: "incomplete", malformedRequests: 1, malformedResolutions: 0 });
		expect(endoNativeEscalationGapsV0(evidenceOf(r))).toContain("native-evidence-semantically-incomplete");
	});

	it("a resolution record without its id is counted too", () => {
		const root = migratedStore();
		const res = nativeResolution(nativeRequest({ instanceId: "a", turnId: "t", requestId: "lost" }), {
			resolution: "accepted",
			reply: "sent",
		});
		delete res.requestId;
		appendNative(root, "codex.reviewer", [{ kind: "resolved", atMs: 3_000, payload: res }]);
		expect(read(root).interpretation).toMatchObject({ state: "incomplete", malformedResolutions: 1 });
	});

	it("an accepted decision with no request is kept, attributed to no turn, and is a gap; no request is invented", () => {
		const root = migratedStore();
		const req = nativeRequest({ instanceId: "a", turnId: "t", requestId: "orphan" });
		appendNative(root, "codex.reviewer", [
			{ kind: "resolved", atMs: 3_000, payload: nativeResolution(req, { resolution: "accepted", reply: "sent" }) },
		]);
		const r = read(root);
		expect(r.requests).toEqual([]);
		expect(r.interpretation.unmatchedDecisions).toMatchObject([
			{ requestId: "orphan", instanceId: "a", resolution: "accepted", reply: "sent", attribution: "none" },
		]);
		expect(endoNativeEscalationGapsV0(evidenceOf(r))).toEqual(
			expect.arrayContaining([
				"native-evidence-semantically-incomplete",
				"native-decision-without-request",
				"native-escalation-accepted",
			]),
		);
	});

	it("controls: a decision whose request came before the window, and a lone server notice, are not orphans", () => {
		const root = migratedStore();
		const early = nativeRequest({ instanceId: "a", turnId: "t-earlier", requestId: "early" });
		const noticed = nativeRequest({ instanceId: "a", turnId: "t", requestId: "noticed" });
		appendNative(root, "codex.reviewer", [
			{ kind: "requested", atMs: 1_000, payload: early },
			{ kind: "resolved", atMs: 3_000, payload: nativeResolution(early, { resolution: "declined", reply: "sent" }) },
			{
				kind: "resolved",
				atMs: 3_100,
				payload: nativeResolution(noticed, { resolution: "cancelled", code: "server-resolved" }),
			},
		]);
		const r = read(root);
		expect(r.interpretation).toEqual({
			state: "complete",
			malformedRequests: 0,
			malformedResolutions: 0,
			contradictedRequests: 0,
			// 001B-R4: the new counts, and where each record went (the early decision answers a pre-window request).
			disputedRequests: 0,
			// 001B-R7: no decision record here is left unresolved by its stages.
			unresolvedDecisions: 0,
			unmatchedDecisions: [],
			decisionAccount: {
				records: 2,
				onListedRows: 0,
				standalone: 0,
				notices: 1,
				beforeWindow: 1,
				provenUnrelated: 0,
			},
			// 001B-R5: no record here claims acceptance.
			acceptanceWitnesses: [],
			acceptanceAccount: { claims: 0, established: 0, disputed: 0, unreadable: 0, uncertain: 0, excluded: 0 },
		});
		const gaps = endoNativeEscalationGapsV0(evidenceOf(r));
		expect(gaps).not.toContain("native-evidence-semantically-incomplete");
		expect(gaps).not.toContain("native-decision-without-request");
	});

	it("the operator's reading says the history is incomplete, not that nothing was asked", async () => {
		const { f, instanceId } = await dispatchedAndClosed();
		const req = nativeRequest({ instanceId, turnId: "t", requestId: "lost" });
		delete req.requestId;
		appendNative(f.root, "codex.reviewer", [{ kind: "requested", atMs: Date.now(), payload: req }]);
		expect(evidenceWords(f.root, f.attemptId)).toMatch(/HISTORY INCOMPLETE \(1 malformed request record/);
	});
});

describe("REVIEW-PILOT-001B-R2 A5: an incomplete clean-looking checkout is inconclusive, not a mismatch", () => {
	it("an index entry Git hides is inconclusive and sent; a definite change beside it still aborts", async () => {
		for (const dirty of [false, true]) {
			const f = await reviewerFixture();
			const out = await dispatch(f, {
				observe: during(() => {
					git(f.repo, "update-index", "--assume-unchanged", "README.md");
					if (dirty) writeFileSync(join(f.repo, "added"), "changed\n");
				}),
			});
			if (!dirty) {
				expect(out.status).toBe("accepted");
				const e = readEndoAdapterDispatchEvidenceV0(f.root, f.attemptId);
				expect(e.controllerObserved.points.find((p) => p.point === "pre-transport")?.target).toBe(
					"at-candidate-incomplete",
				);
				expect(e.gaps).toContain("pre-transport-candidate-inconclusive");
				expect(e.gaps).not.toContain("pre-transport-not-at-candidate");
			} else {
				expect(out.status).toBe("aborted-before-transport");
				const abort = abortOf(f);
				expect(abort.state === "present" && abort.record.observedAssignmentState).toBe("target-changed");
			}
		}
	});
});

describe("REVIEW-PILOT-001B-R2: Astra's distinguishing mutation controls", () => {
	it("a short cancellable read inside its bound settles: the reserve does not cut it short", async () => {
		const f = await reviewerFixture();
		const r = await recordEndoAdapterObservationV0({
			root: f.root,
			observer: {
				version: "t",
				cancellable: true,
				take: () => new Promise((resolve) => setTimeout(() => resolve(null as never), 150)),
			},
			binding: {
				attemptId: f.attemptId,
				authorizationId: "endo.evidence.adapter-auth.000000000000000000000002",
				proposalDigest: "0".repeat(64),
				assignmentId: f.assignmentId,
				assignmentRevision: 1,
				worktreePath: f.repo,
				expectedCommonDir: null,
				target: null,
				declared: "read-only-intended",
			},
			point: "pre-transport",
			trigger: "dispatch-committed",
			harnessReported: "not-sampled",
			timeoutMs: 800,
		});
		expect(r.observation.git).toBe("settled");
	});

	it("a refused session never consults an approval callback added to its options after construction", async () => {
		const dir = tempDir("endo-001b-r2-retained-");
		mkdirSync(join(dir, "store"));
		const logFile = join(dir, "wire.json");
		let consulted = 0;
		const adapter = await openAdapter({
			root: join(dir, "store"),
			cwd: dir,
			attachmentId: "codex.retained",
			scenario: "native-approval-cmd",
			logFile,
			nativeEscalation: "refused",
			afterConstruction: (retained) => {
				Object.assign(retained, {
					onNativeApprovalRequest: async () => {
						consulted += 1;
						return null;
					},
				});
			},
		});
		await oneTurn(adapter);
		await until(() => wireReplies(logFile).length > 0);
		expect(consulted).toBe(0);
		expect(wireReplies(logFile).map((r) => r.result)).toEqual([{ decision: "decline" }]);
	});
});

// ---- ENDOPHASIA-REVIEW-PILOT-001B-R3: Astra's acceptance audit of 785f590d24 (R2-1..R2-4) ----------------------------------------------

describe("REVIEW-PILOT-001B-R3 R2-1: a thread is owned only when the request, the record and the authorisation agree", () => {
	it("a request whose fields all name a foreign session, on the authorised instance and turn, is contradicted and never this turn's", async () => {
		const { f, turnId, instanceId } = await dispatchedAndClosed({ scenario: "native-approval-cmd" });
		appendNative(f.root, "codex.reviewer", [
			{
				kind: "requested",
				atMs: Date.now(),
				payload: nativeRequest({
					instanceId,
					turnId,
					threadId: FOREIGN_THREAD,
					requestThreadId: FOREIGN_THREAD,
					requestId: "foreign-pair",
				}),
			},
		]);
		const e = readEndoAdapterDispatchEvidenceV0(f.root, f.attemptId);
		const by = new Map(e.nativeEscalation.requests.map((r) => [r.requestId, r]));
		expect(by.get("foreign-pair")).toMatchObject({ thread: "contradicted", attribution: "session" });
		// Control: the genuine request of the same dispatch.
		expect(e.nativeEscalation.requests.find((r) => r.requestId !== "foreign-pair")).toMatchObject({
			thread: "owned",
			attribution: "this-turn",
		});
		expect(e.gaps).toContain("native-request-thread-contradicted");
		expect(e.nativeEscalation.interpretation).toMatchObject({ state: "incomplete", contradictedRequests: 1 });
		// The operator's reading says so too (R3-M28 survived without this).
		expect(evidenceWords(f.root, f.attemptId)).toMatch(
			/HISTORY INCOMPLETE \(.*1 request\(s\) whose thread contradicts the authorisation/,
		);
	});

	it("no field is chosen because it matches: each disagreement with the authorised session is a contradiction", async () => {
		const { f, turnId, instanceId } = await dispatchedAndClosed();
		const at = Date.now();
		appendNative(f.root, "codex.reviewer", [
			// The request claims the authorised thread; the record's session thread is another.
			{
				kind: "requested",
				atMs: at,
				payload: nativeRequest({
					instanceId,
					turnId,
					threadId: FOREIGN_THREAD,
					requestThreadId: FAKE_THREAD,
					requestId: "claims-ours",
				}),
			},
			// Both payload threads are the authorised one; the event's own session coordinate is another.
			{
				kind: "requested",
				atMs: at,
				eventThreadId: FOREIGN_THREAD,
				payload: nativeRequest({ instanceId, turnId, requestId: "coordinate-foreign" }),
			},
			// Both payload threads are the authorised one; the event carries no session coordinate at all.
			{
				kind: "requested",
				atMs: at,
				eventThreadId: null,
				payload: nativeRequest({ instanceId, turnId, requestId: "coordinate-absent" }),
			},
			// Controls: all agree (owned); the session is ours and the request names another thread (other).
			{ kind: "requested", atMs: at, payload: nativeRequest({ instanceId, turnId, requestId: "agree" }) },
			{
				kind: "requested",
				atMs: at,
				payload: nativeRequest({ instanceId, turnId, requestThreadId: FOREIGN_THREAD, requestId: "names-other" }),
			},
		]);
		const by = new Map(
			readEndoAdapterDispatchEvidenceV0(f.root, f.attemptId).nativeEscalation.requests.map((r) => [
				r.requestId,
				[r.thread, r.attribution],
			]),
		);
		expect(by.get("claims-ours")).toEqual(["contradicted", "session"]);
		expect(by.get("coordinate-foreign")).toEqual(["contradicted", "session"]);
		expect(by.get("coordinate-absent")).toEqual(["contradicted", "session"]);
		expect(by.get("agree")).toEqual(["owned", "this-turn"]);
		expect(by.get("names-other")).toEqual(["other", "session"]);
	});

	it("without an independently established persistent session, a request is unbound, never owned", () => {
		const root = migratedStore();
		appendNative(root, "codex.reviewer", [
			{ kind: "requested", atMs: 3_000, payload: nativeRequest({ instanceId: "a", turnId: "t", requestId: "r" }) },
		]);
		for (const session of [null, { source: "codex-live", sessionKey: "codex-live:launch:endo-launch-1" }]) {
			const r = readEndoNativeEscalationRequestsV0({
				root,
				attachmentId: "codex.reviewer",
				instanceId: "a",
				turnId: "t",
				session,
				fromMs: 2_000,
				toMs: 4_000,
			});
			expect(
				r.requests.map((q) => [q.thread, q.attribution]),
				JSON.stringify(session),
			).toEqual([["unbound", "session"]]);
			expect(endoNativeEscalationGapsV0(evidenceOf(r))).toContain("native-request-thread-unbound");
		}
		// Control: the same record under the authorised persistent session.
		const bound = readEndoNativeEscalationRequestsV0({
			root,
			attachmentId: "codex.reviewer",
			instanceId: "a",
			turnId: "t",
			session: BOUND,
			fromMs: 2_000,
			toMs: 4_000,
		});
		expect(bound.requests.map((q) => [q.thread, q.attribution])).toEqual([["owned", "this-turn"]]);
	});

	it("a thread identifier that display sanitising would change is not an identity: parsed as lossy, never the owned thread", () => {
		const parse = (threadId: unknown) =>
			parseCodexServerRequestV0({
				request: {
					id: 1,
					instanceId: "i",
					method: "item/permissions/requestApproval",
					params: { threadId, turnId: "t" },
				},
				source: "codex-live",
				sessionKey: "k",
			});
		for (const raw of [` ${FAKE_THREAD} `, `${FAKE_THREAD}\u0007`, `${FAKE_THREAD}\u202e`, "x".repeat(300)])
			expect(parse(raw), JSON.stringify(raw)).toMatchObject({ threadId: null, threadIdLossy: true });
		// Controls: an exact identifier, an absent one, an empty one.
		expect(parse(FAKE_THREAD)).toMatchObject({ threadId: FAKE_THREAD, threadIdLossy: false });
		expect(parse(undefined)).toMatchObject({ threadId: null, threadIdLossy: false });
		expect(parse("")).toMatchObject({ threadId: null, threadIdLossy: false });
	});

	it("a padded thread on the wire: every method refused, recorded as unestablished and session-level, never owned", async () => {
		const logFile = join(tempDir("endo-001b-r3-padded-"), "wire.json");
		const { f } = await dispatchedAndClosed({ scenario: "native-approval-trio,request-thread-padded", logFile });
		const e = readEndoAdapterDispatchEvidenceV0(f.root, f.attemptId);
		expect(
			e.nativeEscalation.requests.map((r) => [r.thread, r.attribution, r.resolution, r.requestThreadId]),
		).toEqual([
			// 001B-R7 (contract 4): every record of a request marked lossy is unresolved: the adapter's refusal is kept as a
			// recorded claim, not the settled outcome (R6: policy-refused).
			["unestablished", "session", "uncertain", null],
			["unestablished", "session", "uncertain", null],
			["unestablished", "session", "uncertain", null],
		]);
		expect(e.gaps).toContain("native-request-thread-unestablished");
		const requested = nativeEvents(f.root, "codex.native-approval-requested");
		expect(requested.map((p) => p.requestThreadIdLossy)).toEqual([true, true, true]);
		const replies = wireReplies(logFile);
		expect(replies).toHaveLength(3);
		for (const reply of replies) {
			const r = reply.result as Record<string, unknown> | undefined;
			expect(r?.decision === "accept" || r?.decision === "acceptForSession").toBe(false);
			if (r?.permissions !== undefined) expect(r.permissions).toEqual({});
		}
	});
});

describe("REVIEW-PILOT-001B-R3 R2-2: an accepted outcome is checked against what its writer can write", () => {
	it("writer-incompatible accepted records are damaged; a non-prompt acceptance is recorded but starts no turn", async () => {
		const { f } = await dispatchedAndClosed({ scenario: "native-approval-cmd" });
		const file = join(DevelopAdapterAuthorizationsStoreV0.forRoot(f.root).directory, `${f.attemptId}.outcome.json`);
		const original = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
		const rewrite = (delta: Record<string, unknown>) => {
			rmSync(file);
			writeFileSync(file, JSON.stringify({ ...original, ...delta }));
			return readEndoAdapterDispatchEvidenceV0(f.root, f.attemptId);
		};
		// Control: as written (turn-started, a turn, no receipt, no reason).
		const control = rewrite({});
		expect(original).toMatchObject({
			status: "accepted",
			disposition: "turn-started",
			receiptId: null,
			reason: null,
		});
		expect(control.transport).toMatchObject({ state: "recorded", status: "accepted" });
		expect(control.nativeEscalation.requests[0]?.attribution).toBe("this-turn");
		expect(control.gaps).not.toContain("transport-accepted-without-prompt-start");
		const damaged: readonly [string, Record<string, unknown>][] = [
			["a reason on an accepted outcome", { reason: "refused" }],
			["a receipt Codex never writes", { receiptId: "alien" }],
			["a disposition Codex never writes", { disposition: "started" }],
			["a prompt start without a turn", { turnId: null }],
		];
		for (const [what, delta] of damaged) {
			const e = rewrite(delta);
			expect(e.transport, what).toEqual({ state: "damaged", reason: "inconsistent" });
			expect(e.gaps, what).toContain("transport-record-damaged");
			expect(
				e.nativeEscalation.requests.map((r) => r.attribution),
				what,
			).toEqual(["session"]);
		}
		// Codex's own non-prompt acceptances: the writer can write them, so they are not damaged, but they start no turn.
		for (const disposition of ["interrupt-accepted", "steered"]) {
			const e = rewrite({ disposition });
			expect(e.transport, disposition).toMatchObject({ state: "recorded", status: "accepted" });
			expect(e.gaps, disposition).toContain("transport-accepted-without-prompt-start");
			expect(
				e.nativeEscalation.requests.map((r) => r.attribution),
				disposition,
			).toEqual(["session"]);
		}
	});

	it("the contract is the writer's: Codex prompt starts derive a turn, Pi's own acknowledgements are not held to Codex's rules", () => {
		const base = {
			schemaVersion: ENDO_DEVELOP_ADAPTER_OUTCOME_SCHEMA_V0,
			attemptId: "a",
			authorizationId: "z",
			recordedAtMs: 1,
			instanceId: "i",
			status: "accepted",
			refusalCode: null,
			reason: null,
			consequenceObserved: false,
			recordedBy: "controller",
		} as const;
		const codex = {
			...base,
			harnessFamily: "codex",
			source: "codex-live",
			sessionKey: "codex-live:persistent:x",
		} as const;
		const pi = { ...base, harnessFamily: "pi", source: "pi-live", sessionKey: "pi-live:persistent:x" } as const;
		expect(
			endoAdapterOutcomeContractV0({ ...codex, disposition: "turn-started", turnId: "t", receiptId: null }),
		).toEqual({ consistent: true, startsTurn: true });
		expect(
			endoAdapterOutcomeContractV0({ ...codex, disposition: "interrupt-accepted", turnId: "t", receiptId: null }),
		).toEqual({ consistent: true, startsTurn: false });
		// Pi: every acknowledgement its adapter writes, and a receipt, which the generic writer permits.
		for (const disposition of ["started", "queued", "steered", "aborted-acknowledged"])
			expect(
				endoAdapterOutcomeContractV0({ ...pi, disposition, turnId: null, receiptId: "receipt-1" }),
				disposition,
			).toEqual({ consistent: true, startsTurn: false });
		// The generic rules hold for Pi too.
		expect(
			endoAdapterOutcomeContractV0({ ...pi, disposition: "started", turnId: null, receiptId: null, reason: "x" }),
		).toEqual({ consistent: false, startsTurn: false });
		expect(
			endoAdapterOutcomeContractV0({
				...codex,
				status: "refused",
				disposition: null,
				turnId: null,
				receiptId: null,
				refusalCode: "stale-attachment",
				reason: "stale",
			}),
		).toEqual({ consistent: true, startsTurn: false });
	});
});

describe("REVIEW-PILOT-001B-R3 R2-3: a join must be consistent, and a missing decision value is not a cancellation", () => {
	const read = (items: SyntheticNativeV0[], turnId: string | null = "t") => {
		const root = migratedStore();
		appendNative(root, "codex.reviewer", items);
		const r = readEndoNativeEscalationRequestsV0({
			root,
			attachmentId: "codex.reviewer",
			instanceId: "a",
			turnId,
			session: BOUND,
			fromMs: 2_000,
			toMs: 4_000,
		});
		expect(r.stream).toBe("read");
		return { r, gaps: endoNativeEscalationGapsV0(evidenceOf(r)) };
	};
	const q = nativeRequest({ instanceId: "a", turnId: "t", requestId: "r" });
	const accepted = nativeResolution(q, { resolution: "accepted", reply: "sent" });

	it("a pre-window request on another turn does not absorb an accepted decision on this turn", () => {
		const { r, gaps } = read([
			{ kind: "requested", atMs: 1_000, payload: { ...q, turnId: "old" } },
			{ kind: "resolved", atMs: 3_100, payload: accepted },
		]);
		expect(r.interpretation.state).toBe("incomplete");
		expect(r.interpretation.unmatchedDecisions).toMatchObject([
			{ requestId: "r", resolution: "accepted", cause: "identity-conflict", attribution: "none" },
		]);
		expect(gaps).toEqual(
			expect.arrayContaining([
				"native-evidence-semantically-incomplete",
				"native-decision-contradicts-request",
				"native-escalation-accepted",
			]),
		);
	});

	it("records without an instance join nothing: the decision is kept as unusable identity", () => {
		const { r, gaps } = read([
			{ kind: "requested", atMs: 1_000, payload: { ...q, instanceId: null } },
			{ kind: "resolved", atMs: 3_100, payload: { ...accepted, instanceId: null } },
		]);
		expect(r.interpretation.state).toBe("incomplete");
		expect(r.interpretation.unmatchedDecisions).toMatchObject([
			{ requestId: "r", instanceId: null, resolution: "accepted", cause: "identity-unusable" },
		]);
		expect(gaps).toContain("native-escalation-accepted");
	});

	it("an acceptance naming another request thread is not attached to the owned request; both are kept", () => {
		const { r, gaps } = read([
			{ kind: "requested", atMs: 3_000, payload: q },
			{ kind: "resolved", atMs: 3_100, payload: { ...accepted, requestThreadId: FOREIGN_THREAD } },
		]);
		expect(r.requests.map((x) => [x.requestId, x.attribution, x.resolution])).toEqual([
			["r", "this-turn", "none-recorded"],
		]);
		expect(r.interpretation.unmatchedDecisions).toMatchObject([
			{ requestId: "r", resolution: "accepted", cause: "identity-conflict", attribution: "none" },
		]);
		expect(gaps).toEqual(
			expect.arrayContaining([
				"native-evidence-semantically-incomplete",
				"native-escalation-accepted",
				"native-escalation-resolution-not-recorded",
			]),
		);
	});

	it("a decision whose resolution value is missing or unknown is unreadable, never a cancellation", () => {
		for (const value of [undefined, "approved"]) {
			const d: SyntheticNativeV0["payload"] = { ...accepted };
			if (value === undefined) delete d.resolution;
			else d.resolution = value;
			const { r, gaps } = read([
				{ kind: "requested", atMs: 3_000, payload: q },
				{ kind: "resolved", atMs: 3_100, payload: d },
			]);
			expect(
				r.requests.map((x) => x.resolution),
				String(value),
			).toEqual(["decision-unreadable"]);
			expect(r.interpretation, String(value)).toMatchObject({ state: "incomplete", malformedResolutions: 1 });
			expect(gaps, String(value)).toContain("native-escalation-resolution-not-recorded");
		}
	});

	it("another instance's decision never joins this instance's only request of the same id", () => {
		// Survivor F02-M03' (decisions keyed by request id alone): with no second request to make the join ambiguous, only the
		// instance in the key keeps another instance's acceptance off this request.
		const { r, gaps } = read([
			{ kind: "requested", atMs: 3_000, payload: q },
			{ kind: "resolved", atMs: 3_100, payload: { ...accepted, instanceId: "b" } },
		]);
		expect(r.requests.map((x) => [x.requestId, x.resolution])).toEqual([["r", "none-recorded"]]);
		expect(r.interpretation.unmatchedDecisions).toMatchObject([
			{ requestId: "r", instanceId: "b", resolution: "accepted", cause: "no-request" },
		]);
		expect(gaps).toContain("native-escalation-accepted");
	});

	it("controls: a consistent cross-window join, historical records, and explicit cancellations stay complete", () => {
		const historical = nativeRequest({ instanceId: "a", turnId: "t", requestId: "h", historical: true });
		const cancelled = nativeRequest({ instanceId: "a", turnId: "t", requestId: "c" });
		const noticed = nativeRequest({ instanceId: "a", turnId: "t", requestId: "n" });
		const { r, gaps } = read([
			{ kind: "requested", atMs: 1_000, payload: q },
			{ kind: "requested", atMs: 1_000, payload: noticed },
			{ kind: "resolved", atMs: 3_100, payload: nativeResolution(q, { resolution: "declined", reply: "sent" }) },
			// A record from before the request thread was kept, resolved by a record of the same age.
			{ kind: "requested", atMs: 3_000, payload: historical },
			{
				kind: "resolved",
				atMs: 3_100,
				payload: nativeResolution(historical, { resolution: "declined", reply: "sent" }),
			},
			{ kind: "requested", atMs: 3_000, payload: cancelled },
			{
				kind: "resolved",
				atMs: 3_200,
				payload: nativeResolution(cancelled, { resolution: "cancelled", code: "stale-attachment", reply: "sent" }),
			},
			// 001B-R7: Codex's notice answers a pre-window request of its own (appended first, above). Beside the cross-window
			// refusal of `q` it would conflict in outcome (contract 4, notices included), and the control is of consistent records.
			{
				kind: "resolved",
				atMs: 3_300,
				payload: nativeResolution(noticed, { resolution: "cancelled", code: "server-resolved" }),
			},
		]);
		expect(r.interpretation).toEqual({
			state: "complete",
			malformedRequests: 0,
			malformedResolutions: 0,
			contradictedRequests: 0,
			// 001B-R4: the new counts, and where each record went (the cross-window decision and notice answer a pre-window request).
			disputedRequests: 0,
			unresolvedDecisions: 0,
			unmatchedDecisions: [],
			decisionAccount: {
				records: 4,
				onListedRows: 2,
				standalone: 0,
				notices: 1,
				beforeWindow: 1,
				provenUnrelated: 0,
			},
			// 001B-R5: no record here claims acceptance.
			acceptanceWitnesses: [],
			acceptanceAccount: { claims: 0, established: 0, disputed: 0, unreadable: 0, uncertain: 0, excluded: 0 },
		});
		expect(r.requests.map((x) => [x.requestId, x.resolution])).toEqual([
			["h", "policy-refused"],
			["c", "cancelled"],
		]);
		expect(gaps).not.toContain("native-evidence-semantically-incomplete");
	});
});

describe("REVIEW-PILOT-001B-R3 R2-4: a late decision that may be this attempt's is kept without a turn", () => {
	const read = (items: SyntheticNativeV0[], turnId: string | null) => {
		const root = migratedStore();
		appendNative(root, "codex.reviewer", items);
		const r = readEndoNativeEscalationRequestsV0({
			root,
			attachmentId: "codex.reviewer",
			instanceId: "a",
			turnId,
			session: BOUND,
			fromMs: 2_000,
			toMs: 4_000,
		});
		return { r, gaps: endoNativeEscalationGapsV0(evidenceOf(r)) };
	};
	const late = (instanceId: string, turnId: string | null): SyntheticNativeV0 => ({
		kind: "resolved",
		atMs: 4_100,
		payload: nativeResolution(nativeRequest({ instanceId, turnId, requestId: "late" }), {
			resolution: "accepted",
			reply: "sent",
		}),
	});

	it("with no dispatched turn known, a late acceptance on the authorised instance is uncertain and kept", () => {
		const { r, gaps } = read([late("a", "t")], null);
		expect(r.interpretation.state).toBe("incomplete");
		expect(r.interpretation.unmatchedDecisions).toMatchObject([
			{ requestId: "late", instanceId: "a", turnId: "t", relevance: "uncertain-late", attribution: "none" },
		]);
		expect(gaps).toEqual(
			expect.arrayContaining(["native-escalation-accepted", "native-decision-relevance-uncertain"]),
		);
	});

	it("matching, uncertain and proven-unrelated late decisions are told apart", () => {
		expect(read([late("a", "t")], "t").r.interpretation.unmatchedDecisions).toMatchObject([
			{ relevance: "matching-late" },
		]);
		expect(read([late("a", null)], "t").r.interpretation.unmatchedDecisions).toMatchObject([
			{ relevance: "uncertain-late" },
		]);
		// Proven unrelated: another known instance, or another known turn of this instance. 001B-R7: an acceptance of the current
		// shape with no turn is no record its writer writes (contract 2), so it proves nothing, whatever instance it names: it is
		// kept, unreadable (before R7 another instance's was proven unrelated).
		{
			const { r, gaps } = read([late("b", null)], "t");
			expect(r.interpretation.unmatchedDecisions).toMatchObject([
				{ requestId: "late", instanceId: "b", turnId: null },
			]);
			expect(r.interpretation.acceptanceWitnesses).toMatchObject([{ disposition: "unreadable", exclusion: null }]);
			expect(gaps).toContain("native-escalation-accepted");
		}
		for (const [instanceId, turnId, dispatched] of [
			["b", "t", "t"],
			["b", "t", null],
			["a", "other", "t"],
		] as const) {
			const { r, gaps } = read([late(instanceId, turnId)], dispatched);
			expect(r.interpretation, `${instanceId}/${turnId}/${dispatched}`).toMatchObject({
				state: "complete",
				unmatchedDecisions: [],
			});
			expect(gaps).not.toContain("native-escalation-accepted");
		}
	});

	it("after a manual observation and with the outcome gone, a late orphan acceptance is visible as unattributed", async () => {
		const { f, turnId, instanceId } = await dispatchedAndClosed();
		const at = await afterRunNow(f);
		rmSync(join(DevelopAdapterAuthorizationsStoreV0.forRoot(f.root).directory, `${f.attemptId}.outcome.json`));
		const req = nativeRequest({ instanceId, turnId, requestId: "late" });
		appendNative(f.root, "codex.reviewer", [
			{ kind: "resolved", atMs: at + 1, payload: nativeResolution(req, { resolution: "accepted", reply: "sent" }) },
		]);
		const e = readEndoAdapterDispatchEvidenceV0(f.root, f.attemptId);
		expect(e.nativeEscalation.interpretation.unmatchedDecisions).toMatchObject([
			{ requestId: "late", relevance: "uncertain-late", attribution: "none" },
		]);
		expect(e.gaps).toEqual(expect.arrayContaining(["native-escalation-accepted", "native-decision-without-request"]));
		expect(evidenceWords(f.root, f.attemptId)).toMatch(
			/HISTORY INCOMPLETE \(.*one or more LATE and possibly this attempt's, one or more ACCEPTED\)/,
		);
	});
});

// ---- ENDOPHASIA-REVIEW-PILOT-001B-R4: Astra's R3 acceptance audit ---------------------------------------------------------------------
//
// Each of Astra's reproductions is here as a behavioural test, with a control beside it. The bounded property test of the evidence
// invariants (I1-I7 in the design) is in review-pilot-001b-invariants.test.ts.

/** A synthetic read on a migrated store: window 2000-4000 ms, the authorised instance `a`. */
const readR4 = (
	items: SyntheticNativeV0[],
	o: { turnId?: string | null; session?: { source: string; sessionKey: string } | null } = {},
) => {
	const root = migratedStore();
	appendNative(root, "codex.reviewer", items);
	const r = readEndoNativeEscalationRequestsV0({
		root,
		attachmentId: "codex.reviewer",
		instanceId: "a",
		turnId: o.turnId === undefined ? "t" : o.turnId,
		session: o.session === undefined ? BOUND : o.session,
		fromMs: 2_000,
		toMs: 4_000,
	});
	expect(r.stream).toBe("read");
	return { r, gaps: endoNativeEscalationGapsV0(evidenceOf(r)) };
};

describe("REVIEW-PILOT-001B-R4 R3-F01: a positive attribution needs exact raw identity and agreeing coordinates", () => {
	const q = nativeRequest({ instanceId: "a", turnId: "t", requestId: "r" });

	it("control: an ordinary request on the authorised thread and the dispatched turn is this turn's", () => {
		const { r, gaps } = readR4([{ kind: "requested", atMs: 2_500, payload: q }]);
		expect(r.requests).toMatchObject([{ attribution: "this-turn", thread: "owned", turnId: "t" }]);
		expect(r.interpretation.state).toBe("complete");
		expect(gaps).not.toContain("native-request-turn-contradicted");
	});

	it("two raw threads that one canonical coordinate stands for never make a thread owned (Astra: distinct raw threads)", () => {
		const threadId = "thread:source";
		const coordinate = codexEndoSessionIdV0(threadId);
		const alias = coordinate.slice("endo.session.codex.".length);
		expect(alias).not.toBe(threadId);
		expect(codexEndoSessionIdV0(alias)).toBe(coordinate);
		const session = { source: "codex-live", sessionKey: `codex-live:persistent:${coordinate}` };
		// The authorisation's coordinate is one more than one raw thread maps to: it names no thread exactly, whatever the records say.
		for (const [requestThreadId, recordThreadId] of [
			[alias, threadId],
			[threadId, threadId],
			[alias, alias],
		] as const) {
			const { r, gaps } = readR4(
				[
					{
						kind: "requested",
						atMs: 2_500,
						payload: { ...q, threadId: recordThreadId, requestThreadId },
					},
				],
				{ session },
			);
			expect(r.requests, `${requestThreadId}/${recordThreadId}`).toMatchObject([
				{ attribution: "session", thread: "unbound" },
			]);
			expect(gaps).toContain("native-request-thread-unbound");
		}
	});

	it("an event whose run coordinate names another turn is not this turn's, and the history is incomplete (Astra: run contradiction)", () => {
		for (const eventTurnId of ["other", null] as const) {
			const { r, gaps } = readR4([{ kind: "requested", atMs: 2_500, payload: q, eventTurnId }]);
			expect(r.requests, String(eventTurnId)).toMatchObject([{ attribution: "session", turn: "contradicted" }]);
			expect(r.interpretation).toMatchObject({ state: "incomplete", contradictedRequests: 1 });
			expect(gaps).toContain("native-request-turn-contradicted");
		}
		// A run coordinate on a request that names no turn is one the writer never writes, either.
		const { r } = readR4([{ kind: "requested", atMs: 2_500, payload: { ...q, turnId: null }, eventTurnId: "t" }]);
		expect(r.requests).toMatchObject([{ attribution: "session", turn: "contradicted" }]);
		expect(r.interpretation.state).toBe("incomplete");
	});

	it("the parser keeps a turn exactly; one sanitising would change is no turn", () => {
		const parse = (turnId: string) =>
			parseCodexServerRequestV0({
				request: {
					id: 1,
					instanceId: "i",
					method: "item/permissions/requestApproval",
					params: { threadId: FAKE_THREAD, turnId },
				},
				source: "codex-live",
				sessionKey: "k",
			});
		expect(parse("t")).toMatchObject({ turnId: "t", turnIdLossy: false });
		expect(parse(" t ")).toMatchObject({ turnId: null, turnIdLossy: true });
		expect(parse("t\u202e")).toMatchObject({ turnId: null, turnIdLossy: true });
	});

	it("a padded turn on the wire is not the dispatched turn (Astra: padded wire turn)", async () => {
		const { f } = await dispatchedAndClosed({ scenario: "native-approval-permissions,request-turn-padded" });
		const e = readEndoAdapterDispatchEvidenceV0(f.root, f.attemptId);
		expect(e.nativeEscalation.requests).toMatchObject([{ attribution: "session", turnId: null, turn: "inexact" }]);
		expect(e.gaps).toContain("native-request-turn-inexact");
	});

	it("a padded turn in the turn/start reply starts no known turn, and a padded thread at thread/start opens no session", async () => {
		const f = await reviewerFixture({ scenario: "turn-id-padded" });
		const out = await dispatch(f);
		expect(out.status).toBe("unknown");
		await expect(reviewerFixture({ scenario: "thread-id-padded" })).rejects.toThrow(/thread\.id/);
	});
});

describe("REVIEW-PILOT-001B-R4 R3-F02: every decision about a request is read, and a dispute stays one", () => {
	const q = nativeRequest({ instanceId: "a", turnId: "t", requestId: "r" });
	const accept = nativeResolution(q, { resolution: "accepted", reply: "sent" });
	const refuse = nativeResolution(q, { resolution: "declined", reply: "sent" });

	it("a refusal and an acceptance of one request are disputed in either order, and the acceptance is said (Astra: conflicting decisions)", () => {
		const rows = [];
		for (const [first, second] of [
			[refuse, accept],
			[accept, refuse],
		] as const) {
			const { r, gaps } = readR4([
				{ kind: "requested", atMs: 2_500, payload: q },
				{ kind: "resolved", atMs: 3_000, payload: first },
				{ kind: "resolved", atMs: 3_100, payload: second },
			]);
			expect(r.requests).toMatchObject([{ resolution: "disputed", acceptanceClaimed: true }]);
			expect(r.interpretation).toMatchObject({ state: "incomplete", disputedRequests: 1 });
			expect(gaps).toEqual(expect.arrayContaining(["native-escalation-accepted", "native-decision-disputed"]));
			rows.push({ requests: r.requests, gaps });
		}
		expect(rows[1]).toEqual(rows[0]);
	});

	it("control: the same decision recorded twice is one decision, not a dispute", () => {
		const { r, gaps } = readR4([
			{ kind: "requested", atMs: 2_500, payload: q },
			{ kind: "resolved", atMs: 3_000, payload: refuse },
			{ kind: "resolved", atMs: 3_100, payload: refuse },
		]);
		expect(r.requests).toMatchObject([{ resolution: "policy-refused", acceptanceClaimed: false }]);
		expect(r.interpretation.state).toBe("complete");
		expect(gaps).not.toContain("native-decision-disputed");
	});

	it("a decision whose own session or run coordinate contradicts the request does not join it (Astra: decision session contradiction)", () => {
		for (const extra of [{ eventThreadId: FOREIGN_THREAD }, { eventTurnId: "other" }]) {
			const { r, gaps } = readR4([
				{ kind: "requested", atMs: 2_500, payload: q },
				{ kind: "resolved", atMs: 3_000, payload: accept, ...extra },
			]);
			expect(r.requests, JSON.stringify(extra)).toMatchObject([{ resolution: "none-recorded" }]);
			expect(r.interpretation.state).toBe("incomplete");
			expect(r.interpretation.unmatchedDecisions).toMatchObject([
				{ resolution: "accepted", cause: "identity-conflict", attribution: "none" },
			]);
			expect(gaps).toContain("native-escalation-accepted");
		}
	});

	it("a record with the notice's code but not the notice's shape is malformed, and its acceptance is kept (Astra: notice contradiction)", () => {
		const { r, gaps } = readR4([{ kind: "resolved", atMs: 3_000, payload: { ...accept, code: "server-resolved" } }]);
		expect(r.interpretation).toMatchObject({ state: "incomplete", malformedResolutions: 1 });
		expect(r.interpretation.unmatchedDecisions).toMatchObject([{ resolution: "accepted" }]);
		expect(gaps).toContain("native-escalation-accepted");
		// The notice's code and resolution with the source of a decision: not Codex's notice either.
		const notice = nativeResolution(q, { resolution: "cancelled", code: "server-resolved" });
		const forged = readR4([
			{ kind: "requested", atMs: 2_500, payload: q },
			{ kind: "resolved", atMs: 3_000, payload: notice, source: "authority-decision" },
		]);
		expect(forged.r.requests).toMatchObject([{ resolution: "decision-unreadable" }]);
		expect(forged.r.interpretation).toMatchObject({ state: "incomplete", malformedResolutions: 1 });
	});

	it("the operator's reading says a request is disputed, and that a record about it says accepted", async () => {
		const { f, turnId, instanceId } = await dispatchedAndClosed();
		const req = nativeRequest({ instanceId, turnId, requestId: "disputed" });
		const now = Date.now();
		appendNative(f.root, "codex.reviewer", [
			{ kind: "requested", atMs: now, payload: req },
			{ kind: "resolved", atMs: now, payload: nativeResolution(req, { resolution: "declined", reply: "sent" }) },
			{ kind: "resolved", atMs: now, payload: nativeResolution(req, { resolution: "accepted", reply: "sent" }) },
		]);
		const words = evidenceWords(f.root, f.attemptId);
		expect(words).toMatch(/1 disputed/);
		expect(words).toMatch(/HISTORY INCOMPLETE \(.*1 DISPUTED request\(s\).*one or more ACCEPTED\)/);
	});

	it("control: Codex's own notice, as its writer writes it, is a notice and nothing more", () => {
		const notice = nativeResolution(q, { resolution: "cancelled", code: "server-resolved" });
		const { r } = readR4([
			{ kind: "requested", atMs: 2_500, payload: q },
			{ kind: "resolved", atMs: 3_000, payload: notice },
		]);
		expect(r.requests).toMatchObject([{ resolution: "server-resolved-only", acceptanceClaimed: false }]);
		expect(r.interpretation).toMatchObject({ state: "complete", malformedResolutions: 0 });
		// An orphan notice is accounted for as a notice, not as a decision.
		const orphan = readR4([{ kind: "resolved", atMs: 3_000, payload: notice }]);
		expect(orphan.r.interpretation).toMatchObject({ state: "complete", unmatchedDecisions: [] });
		expect(orphan.r.interpretation.decisionAccount).toMatchObject({ records: 1, notices: 1 });
	});
});

describe("REVIEW-PILOT-001B-R4 R3-F03: a decision joined to a request that is not listed stays visible", () => {
	const a = nativeRequest({ instanceId: "a", turnId: "t", requestId: "late" });
	const accepted = (req: SyntheticNativeV0["payload"]) =>
		nativeResolution(req, { resolution: "accepted", reply: "sent" });

	it("a later request and its acceptance, when the request is not listed, keep the acceptance (Astra: late pairs)", () => {
		const noTurn = { ...a, turnId: null };
		for (const [request, decision, dispatched] of [
			[a, accepted(a), null],
			[noTurn, accepted(a), "t"],
			[noTurn, accepted(noTurn), "t"],
		] as const) {
			const what = `${request.turnId}/${decision.turnId}/${dispatched}`;
			const { r, gaps } = readR4(
				[
					{ kind: "requested", atMs: 4_100, payload: request },
					{ kind: "resolved", atMs: 4_200, payload: decision },
				],
				{ turnId: dispatched },
			);
			expect(r.requests, what).toEqual([]);
			expect(r.beyondWindow.notListed, what).toBe(1);
			expect(r.interpretation.unmatchedDecisions, what).toMatchObject([
				{ resolution: "accepted", cause: "request-not-listed", attribution: "none" },
			]);
			expect(r.interpretation.state, what).toBe("incomplete");
			expect(gaps, what).toContain("native-escalation-accepted");
			// Accounted for once.
			expect(r.interpretation.decisionAccount, what).toEqual({
				records: 1,
				onListedRows: 0,
				standalone: 1,
				notices: 0,
				beforeWindow: 0,
				provenUnrelated: 0,
			});
		}
	});

	it("an orphan whose run coordinate contradicts its turn is not proven unrelated by that turn (Astra: late contrary run)", () => {
		const { r, gaps } = readR4([
			{ kind: "resolved", atMs: 4_200, payload: accepted({ ...a, turnId: "other" }), eventTurnId: "t" },
		]);
		expect(r.interpretation.state).toBe("incomplete");
		expect(r.interpretation.unmatchedDecisions).toMatchObject([{ relevance: "uncertain-late" }]);
		expect(gaps).toContain("native-escalation-accepted");
	});

	it("a decision answering a request from before the window is excluded for that stated reason, and counted once", () => {
		// 001B-R2 A4 and the 001B-R3 cross-window control: that exchange began before the authorisation.
		for (const decidedAt of [2_500, 1_600]) {
			const { r, gaps } = readR4([
				{ kind: "requested", atMs: 1_500, payload: a },
				{ kind: "resolved", atMs: decidedAt, payload: accepted(a) },
			]);
			expect(r.interpretation, String(decidedAt)).toMatchObject({ state: "complete", unmatchedDecisions: [] });
			expect(r.interpretation.decisionAccount, String(decidedAt)).toMatchObject({ records: 1, beforeWindow: 1 });
			expect(gaps, String(decidedAt)).not.toContain("native-escalation-accepted");
		}
	});

	it("controls: a proven-unrelated later pair is excluded for that reason; a listed later pair is counted once, on its row", () => {
		const other = nativeRequest({ instanceId: "b", turnId: "t", requestId: "late" });
		const unrelated = readR4([
			{ kind: "requested", atMs: 4_100, payload: other },
			{ kind: "resolved", atMs: 4_200, payload: accepted(other) },
		]);
		expect(unrelated.r.interpretation).toMatchObject({ state: "complete", unmatchedDecisions: [] });
		expect(unrelated.r.interpretation.decisionAccount).toMatchObject({ records: 1, provenUnrelated: 1 });
		expect(unrelated.gaps).not.toContain("native-escalation-accepted");
		const listed = readR4([
			{ kind: "requested", atMs: 4_100, payload: a },
			{ kind: "resolved", atMs: 4_200, payload: accepted(a) },
		]);
		expect(listed.r.requests).toMatchObject([{ resolution: "operator-accepted", timing: "after-window" }]);
		expect(listed.r.interpretation.unmatchedDecisions).toEqual([]);
		expect(listed.r.interpretation.decisionAccount).toMatchObject({ records: 1, onListedRows: 1, standalone: 0 });
	});
});

describe("REVIEW-PILOT-001B-R4 R3-F04: a steer or interrupt names its turn, and Codex's non-start gap is Codex's", () => {
	it("a Codex steer or interrupt acceptance without a turn is damaged; with one it is recorded and starts no turn (Astra: nonstarts)", async () => {
		const { f } = await dispatchedAndClosed({ scenario: "native-approval-cmd" });
		const file = join(DevelopAdapterAuthorizationsStoreV0.forRoot(f.root).directory, `${f.attemptId}.outcome.json`);
		const original = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
		for (const disposition of ["steered", "interrupt-accepted"])
			for (const turnId of [original.turnId, null]) {
				rmSync(file);
				writeFileSync(file, JSON.stringify({ ...original, disposition, turnId }));
				const e = readEndoAdapterDispatchEvidenceV0(f.root, f.attemptId);
				const what = `${disposition}/${String(turnId)}`;
				if (turnId === null) expect(e.transport, what).toEqual({ state: "damaged", reason: "inconsistent" });
				else {
					expect(e.transport, what).toMatchObject({ state: "recorded", status: "accepted" });
					expect(e.gaps, what).toContain("transport-accepted-without-prompt-start");
				}
				expect(e.nativeEscalation.requests[0]?.attribution, what).toBe("session");
			}
	});

	it("a legitimate Pi prompt outcome gets no Codex non-start gap (Astra: Pi started)", async () => {
		const { f } = await dispatchedAndClosed();
		const directory = DevelopAdapterAuthorizationsStoreV0.forRoot(f.root).directory;
		for (const suffix of ["authorized", "outcome"]) {
			const file = join(directory, `${f.attemptId}.${suffix}.json`);
			const o = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
			rmSync(file);
			writeFileSync(
				file,
				JSON.stringify({
					...o,
					harnessFamily: "pi",
					source: "pi-live",
					sessionKey: "pi-live:persistent:x",
					...(suffix === "authorized"
						? { controlPath: "pi-workbench-broker" }
						: { disposition: "started", turnId: null }),
				}),
			);
		}
		const e = readEndoAdapterDispatchEvidenceV0(f.root, f.attemptId);
		expect(e.authorization.state).toBe("recorded");
		expect(e.transport).toMatchObject({ state: "recorded", status: "accepted" });
		expect(e.gaps).not.toContain("transport-accepted-without-prompt-start");
	});
});

describe("REVIEW-PILOT-001B-R4: controls added after mutants survived", () => {
	const q = nativeRequest({ instanceId: "a", turnId: "t", requestId: "r" });
	const accept = nativeResolution(q, { resolution: "accepted", reply: "sent" });

	it("a decision in the window that answers a later, proven-unrelated request is still kept (R4-M16)", () => {
		// Recorded out of order on purpose: the decision is in the window, so the later request's coordinates do not exclude it.
		const other = nativeRequest({ instanceId: "b", turnId: "t", requestId: "r" });
		const { r, gaps } = readR4([
			{ kind: "requested", atMs: 4_500, payload: other },
			{ kind: "resolved", atMs: 3_000, payload: nativeResolution(other, { resolution: "accepted", reply: "sent" }) },
		]);
		expect(r.interpretation.unmatchedDecisions).toMatchObject([
			{ resolution: "accepted", cause: "request-not-listed", relevance: "window" },
		]);
		expect(gaps).toContain("native-escalation-accepted");
	});

	it("a decision from the notice's source, or an acceptance with a code, is malformed (R4-M26, R4-M27)", () => {
		for (const [what, payload, source] of [
			[
				"a refusal recorded as a runtime fact",
				nativeResolution(q, { resolution: "declined", reply: "sent" }),
				"runtime-fact",
			],
			["an acceptance with a code", { ...accept, code: "operator-declined" }, "authority-decision"],
		] as const) {
			const { r } = readR4([
				{ kind: "requested", atMs: 2_500, payload: q },
				{ kind: "resolved", atMs: 3_000, payload, source },
			]);
			expect(r.requests, what).toMatchObject([{ resolution: "decision-unreadable" }]);
			expect(r.interpretation, what).toMatchObject({ state: "incomplete", malformedResolutions: 1 });
		}
	});

	it("a decision does not join a request whose own event coordinates disagree with the decision's (R4-M29)", () => {
		for (const extra of [{ eventThreadId: FOREIGN_THREAD }, { eventTurnId: "other" }]) {
			const { r, gaps } = readR4([
				{ kind: "requested", atMs: 2_500, payload: q, ...extra },
				{ kind: "resolved", atMs: 3_000, payload: accept },
			]);
			expect(r.requests, JSON.stringify(extra)).toMatchObject([
				{ attribution: "session", resolution: "none-recorded" },
			]);
			expect(r.interpretation.unmatchedDecisions).toMatchObject([
				{ cause: "identity-conflict", resolution: "accepted" },
			]);
			expect(gaps).toContain("native-escalation-accepted");
		}
	});

	it("a request whose turn could not be kept and a decision whose turn was simply absent do not join (R4-M31)", () => {
		const lossy = { ...q, turnId: null, turnIdLossy: true };
		const { r } = readR4([
			{ kind: "requested", atMs: 2_500, payload: lossy },
			{ kind: "resolved", atMs: 3_000, payload: { ...accept, turnId: null } },
		]);
		expect(r.requests).toMatchObject([{ turn: "inexact", resolution: "none-recorded" }]);
		expect(r.interpretation.unmatchedDecisions).toMatchObject([{ cause: "identity-conflict" }]);
		// Control: the same marker on both, as the adapter writes them from one parsed request, joins.
		const joined = readR4([
			{ kind: "requested", atMs: 2_500, payload: lossy },
			{ kind: "resolved", atMs: 3_000, payload: { ...accept, turnId: null, turnIdLossy: true } },
		]);
		// 001B-R7: it joins, as one exchange's records; but no Codex writer accepts a request whose turn it could not keep (contract
		// 2: an acceptance never carries the turn's loss marker), so the decision is unreadable, not the operator's (R5: accepted).
		expect(joined.r.requests).toMatchObject([
			{ turn: "inexact", resolution: "decision-unreadable", acceptanceClaimed: true },
		]);
	});
});

// ---- 001B-R5: exclusions need identity (I8), and every acceptance claim has a witness (I3) -------------------------------------------
//
// Astra's R4 reproductions (R4-1..R4-4), adapted to this file's helpers: `readR4` reads a migrated store for instance a and turn t over
// the window 2000-4000. The two end-to-end cases run the real dispatch and the real evidence CLI.

describe("REVIEW-PILOT-001B-R5 R4-1: an unusable identity proves nothing irrelevant", () => {
	const q = nativeRequest({ instanceId: "a", turnId: "t", requestId: "r" });
	const accept = nativeResolution(q, { resolution: "accepted", reply: "sent" });

	it("a late acceptance with an empty or padded instance or turn is kept as uncertain, not proven unrelated (Astra)", () => {
		for (const [what, extra] of [
			["empty instance", { instanceId: "" }],
			["padded instance", { instanceId: " a" }],
			["empty turn", { turnId: "" }],
			["padded turn", { turnId: " t " }],
			["absent instance (control)", { instanceId: null }],
			["turn marked lossy (control)", { turnId: null, turnIdLossy: true }],
		] as const) {
			const { r, gaps } = readR4([{ kind: "resolved", atMs: 4_100, payload: { ...accept, ...extra } }]);
			expect(r.interpretation.decisionAccount, what).toMatchObject({
				records: 1,
				standalone: 1,
				provenUnrelated: 0,
			});
			expect(r.interpretation.unmatchedDecisions, what).toMatchObject([
				{ resolution: "accepted", relevance: "uncertain-late" },
			]);
			expect(r.interpretation.state, what).toBe("incomplete");
			expect(gaps, what).toContain("native-escalation-accepted");
			expect(r.interpretation.acceptanceWitnesses, what).toMatchObject([
				{ ordinal: 0, disposition: "unreadable", exclusion: null },
			]);
		}
	});

	it("a known other instance, or this instance and a known other turn, still proves a late acceptance unrelated (control)", () => {
		for (const [what, extra] of [
			["other instance", { instanceId: "b" }],
			["other turn", { turnId: "u" }],
		] as const) {
			const { r, gaps } = readR4([{ kind: "resolved", atMs: 4_100, payload: { ...accept, ...extra } }]);
			expect(r.interpretation, what).toMatchObject({ state: "complete", unmatchedDecisions: [] });
			expect(r.interpretation.decisionAccount, what).toMatchObject({ records: 1, provenUnrelated: 1 });
			expect(r.interpretation.acceptanceWitnesses, what).toMatchObject([
				{ ordinal: 0, disposition: "excluded", exclusion: "proven-unrelated" },
			]);
			expect(r.interpretation.acceptanceAccount, what).toEqual({
				claims: 1,
				established: 0,
				disputed: 0,
				unreadable: 0,
				uncertain: 0,
				excluded: 1,
			});
			expect(gaps, what).not.toContain("native-escalation-accepted");
		}
	});

	it("a late acceptance whose own coordinates contradict it proves nothing, even naming another instance", () => {
		const { r } = readR4([
			{ kind: "resolved", atMs: 4_100, payload: { ...accept, instanceId: "b" }, eventThreadId: FOREIGN_THREAD },
		]);
		expect(r.interpretation.acceptanceWitnesses).toMatchObject([{ disposition: "unreadable" }]);
		expect(r.interpretation.state).toBe("incomplete");
	});

	it("a request with no instance is of an unknown instance, not another one, and is not a complete history (Astra)", () => {
		for (const instanceId of [null, ""]) {
			const { r } = readR4([{ kind: "requested", atMs: 2_500, payload: { ...q, instanceId } }]);
			expect(r.requests, String(instanceId)).toMatchObject([{ instance: "unknown", attribution: "session" }]);
			expect(r.interpretation, String(instanceId)).toMatchObject({ state: "incomplete", malformedRequests: 1 });
		}
	});

	it("a request whose turn is an unusable string is inexact, not a turn", () => {
		for (const turnId of ["", " t "]) {
			const { r, gaps } = readR4([{ kind: "requested", atMs: 2_500, payload: { ...q, turnId } }]);
			expect(r.requests, JSON.stringify(turnId)).toMatchObject([{ turn: "inexact", attribution: "session" }]);
			expect(r.interpretation.state).toBe("incomplete");
			expect(gaps).toContain("native-request-turn-inexact");
		}
	});
});

describe("REVIEW-PILOT-001B-R5 R4-2: only an established earlier exchange can justify a temporal exclusion", () => {
	const q = nativeRequest({ instanceId: "a", turnId: "t", requestId: "r" });
	const accept = nativeResolution(q, { resolution: "accepted", reply: "sent" });

	it("an earlier request that contradicts itself or the acceptance excludes nothing (Astra)", () => {
		for (const at of [3_000, 4_200])
			for (const [what, request, decision] of [
				["another item", { kind: "requested", atMs: 1_500, payload: { ...q, itemId: "different" } }, accept],
				[
					"request turn contradicted by its run, turnless acceptance",
					{ kind: "requested", atMs: 1_500, payload: { ...q, turnId: "u" }, eventTurnId: "t" },
					{ ...accept, turnId: null },
				],
				["request run missing", { kind: "requested", atMs: 1_500, payload: q, eventTurnId: null }, accept],
				["request session missing", { kind: "requested", atMs: 1_500, payload: q, eventThreadId: null }, accept],
				[
					"request instance empty",
					{ kind: "requested", atMs: 1_500, payload: { ...q, instanceId: "" } },
					{ ...accept, instanceId: "" },
				],
				[
					"both turns marked lossy",
					{ kind: "requested", atMs: 1_500, payload: { ...q, turnId: null, turnIdLossy: true } },
					{ ...accept, turnId: null, turnIdLossy: true },
				],
				["acceptance without a turn", { kind: "requested", atMs: 1_500, payload: q }, { ...accept, turnId: null }],
			] as const) {
				const label = `${what} at ${at}`;
				const { r, gaps } = readR4([
					request as SyntheticNativeV0,
					{ kind: "resolved", atMs: at, payload: decision },
				]);
				expect(r.interpretation.decisionAccount, label).toMatchObject({
					records: 1,
					beforeWindow: 0,
					standalone: 1,
				});
				expect(r.interpretation.state, label).toBe("incomplete");
				expect(gaps, label).toContain("native-escalation-accepted");
				// 001B-R7: kept, with the contract's label (conflicts first, then a claim no writer writes, then uncertainty):
				// the item is a copied field both name differently; a turnless acceptance of the current shape, an empty
				// instance and the turn's loss marker are no acceptance a writer writes; a damaged request beside a valid
				// acceptance leaves it uncertain. Before R7 every one was uncertain.
				const kept: Record<string, string> = {
					"another item": "disputed",
					"request run missing": "uncertain",
					"request session missing": "uncertain",
				};
				expect(r.interpretation.acceptanceWitnesses, label).toMatchObject([
					{ disposition: kept[what] ?? "unreadable", exclusion: null },
				]);
			}
	});

	it("an earlier exchange whose acceptance is malformed excludes nothing (Astra)", () => {
		const { r, gaps } = readR4([
			{ kind: "requested", atMs: 1_500, payload: q },
			{ kind: "resolved", atMs: 3_000, payload: { ...accept, code: "server-resolved" } },
		]);
		expect(r.interpretation.state).toBe("incomplete");
		expect(gaps).toContain("native-escalation-accepted");
		expect(r.interpretation.unmatchedDecisions).toMatchObject([{ cause: "exchange-unestablished" }]);
		expect(gaps).toContain("native-decision-exchange-unestablished");
	});

	it("an established earlier exchange still excludes its acceptance, as the 001B-R2 A4 policy says, with a witness (control)", () => {
		for (const at of [1_999, 2_000, 4_000, 4_001]) {
			const { r, gaps } = readR4([
				{ kind: "requested", atMs: 1_500, payload: q },
				{ kind: "resolved", atMs: at, payload: accept },
			]);
			const reason = at < 2_000 ? "recorded-before-window" : "earlier-exchange";
			expect(r.interpretation, String(at)).toMatchObject({ state: "complete", unmatchedDecisions: [] });
			expect(r.interpretation.decisionAccount, String(at)).toMatchObject({ records: 1, beforeWindow: 1 });
			expect(r.interpretation.acceptanceWitnesses, String(at)).toMatchObject([
				{ disposition: "excluded", exclusion: reason },
			]);
			expect(gaps, String(at)).not.toContain("native-escalation-accepted");
		}
	});
});

describe("REVIEW-PILOT-001B-R5 R4-3: the records about one request must agree with each other", () => {
	const q = nativeRequest({ instanceId: "a", turnId: "t", requestId: "r" });
	const accept = nativeResolution(q, { resolution: "accepted", reply: "sent" });

	it("two acceptances naming different turns through a turnless request are disputed, in either order (Astra)", () => {
		const turnless = { ...q, turnId: null };
		for (const pair of [
			[accept, { ...accept, turnId: "u" }],
			[{ ...accept, turnId: "u" }, accept],
		]) {
			const { r, gaps } = readR4([
				{ kind: "requested", atMs: 2_500, payload: turnless },
				{ kind: "resolved", atMs: 3_000, payload: pair[0] as SyntheticNativeV0["payload"] },
				{ kind: "resolved", atMs: 3_100, payload: pair[1] as SyntheticNativeV0["payload"] },
			]);
			expect(r.requests).toMatchObject([{ resolution: "disputed", acceptanceClaimed: true }]);
			expect(r.interpretation).toMatchObject({ state: "incomplete", disputedRequests: 1 });
			expect(gaps).toContain("native-escalation-accepted");
			expect(r.interpretation.acceptanceWitnesses).toMatchObject([
				{ ordinal: 0, disposition: "disputed", row: 0 },
				{ ordinal: 1, disposition: "disputed", row: 0 },
			]);
		}
	});

	it("two acceptances naming different items about an itemless request are disputed", () => {
		const itemless = { ...q, itemId: null };
		const { r } = readR4([
			{ kind: "requested", atMs: 2_500, payload: itemless },
			{ kind: "resolved", atMs: 3_000, payload: { ...accept, itemId: "x" } },
			{ kind: "resolved", atMs: 3_100, payload: { ...accept, itemId: "y" } },
		]);
		expect(r.requests).toMatchObject([{ resolution: "disputed" }]);
	});

	it("an acceptance naming another item than its request is not that request's decision (Astra)", () => {
		const { r, gaps } = readR4([
			{ kind: "requested", atMs: 2_500, payload: q },
			{ kind: "resolved", atMs: 3_000, payload: { ...accept, itemId: "another" } },
		]);
		expect(r.requests).toMatchObject([{ resolution: "none-recorded", attribution: "this-turn" }]);
		expect(r.interpretation.unmatchedDecisions).toMatchObject([
			{ cause: "identity-conflict", resolution: "accepted" },
		]);
		expect(r.interpretation.state).toBe("incomplete");
		expect(gaps).toContain("native-escalation-accepted");
	});

	it("the same acceptance recorded twice is one decision (control)", () => {
		const { r } = readR4([
			{ kind: "requested", atMs: 2_500, payload: q },
			{ kind: "resolved", atMs: 3_000, payload: accept },
			{ kind: "resolved", atMs: 3_100, payload: accept },
		]);
		expect(r.requests).toMatchObject([{ resolution: "operator-accepted", attribution: "this-turn" }]);
		expect(r.interpretation.state).toBe("complete");
		expect(r.interpretation.acceptanceWitnesses).toMatchObject([
			{ disposition: "established", row: 0, attribution: "this-turn" },
			{ disposition: "established", row: 0, attribution: "this-turn" },
		]);
	});
});

describe("REVIEW-PILOT-001B-R5 R4-4: an acceptance its writer could not have written is unreadable", () => {
	const q = nativeRequest({ instanceId: "a", turnId: "t", requestId: "r" });
	const accept = nativeResolution(q, { resolution: "accepted", reply: "sent" });
	const { scope: _scope, ...withoutScope } = accept;

	it("a missing or unknown scope, or an unknown reply, is unreadable and incomplete, and still an acceptance claim (Astra)", () => {
		for (const [what, payload] of [
			["missing scope", withoutScope],
			["unknown scope", { ...accept, scope: "nonsense" }],
			["null scope", { ...accept, scope: null }],
			["unknown reply", { ...accept, reply: "never" }],
			["null reply", { ...accept, reply: null }],
		] as const) {
			const { r, gaps } = readR4([
				{ kind: "requested", atMs: 2_500, payload: q },
				{ kind: "resolved", atMs: 3_000, payload },
			]);
			expect(r.requests, what).toMatchObject([{ resolution: "decision-unreadable", acceptanceClaimed: true }]);
			expect(r.interpretation, what).toMatchObject({ state: "incomplete", malformedResolutions: 1 });
			expect(gaps, what).toContain("native-escalation-accepted");
			expect(r.interpretation.acceptanceWitnesses, what).toMatchObject([{ disposition: "unreadable", row: 0 }]);
		}
	});

	it("every scope the writer writes, and an absent historical reply, read as the operator's acceptance (control)", () => {
		// 001B-R7 (contract 2): the Codex writers record `once` only. The generic outcome type's `session` and `policy-amendment`
		// scopes, which R5 read here as the operator's acceptance, are no Codex acceptance: unreadable, and still a claim.
		for (const scope of ["session", "policy-amendment"]) {
			const { r } = readR4([
				{ kind: "requested", atMs: 2_500, payload: q },
				{ kind: "resolved", atMs: 3_000, payload: { ...accept, scope } },
			]);
			expect(r.requests, scope).toMatchObject([{ resolution: "decision-unreadable", acceptanceClaimed: true }]);
			expect(r.interpretation.state, scope).toBe("incomplete");
		}
		for (const [what, payload] of [
			["once", accept],
			["reply not sent", { ...accept, reply: "not-sent" }],
			["historical: no reply", nativeResolution(q, { resolution: "accepted" })],
		] as const) {
			const { r } = readR4([
				{ kind: "requested", atMs: 2_500, payload: q },
				{ kind: "resolved", atMs: 3_000, payload },
			]);
			expect(r.requests, what).toMatchObject([{ resolution: "operator-accepted" }]);
			expect(r.interpretation.state, what).toBe("complete");
		}
	});

	it("a present reply on a refusal must be one the writer writes", () => {
		const refusal = nativeResolution(q, { resolution: "declined", reply: "sent" });
		const { r } = readR4([
			{ kind: "requested", atMs: 2_500, payload: q },
			{ kind: "resolved", atMs: 3_000, payload: { ...refusal, reply: "never" } },
		]);
		expect(r.requests).toMatchObject([{ resolution: "decision-unreadable" }]);
	});
});

describe("REVIEW-PILOT-001B-R5 (I3): every acceptance claim has its own witness", () => {
	const q = nativeRequest({ instanceId: "a", turnId: "t", requestId: "r" });
	const accept = nativeResolution(q, { resolution: "accepted", reply: "sent" });

	it("five claims in one history, each with its own disposition: one retained claim never stands in for another", () => {
		const early = nativeRequest({ instanceId: "a", turnId: "t", requestId: "e" });
		// 001B-R6 (F01): the earlier request is appended first, as its writer would have: appended after a record of the window, its
		// earlier time would be contradicted by the order of the stream, and it would establish no exchange.
		// 001B-R7 (contract 4, boundary order): the acceptance recorded before the window is appended first, as its writer would
		// have; appended after records of the window (as at R6) its earlier time loses temporal support and it is uncertain.
		const { r, gaps } = readR4([
			// 0: recorded before the window.
			{ kind: "resolved", atMs: 1_000, payload: { ...accept, requestId: "z" } },
			{ kind: "requested", atMs: 1_500, payload: early },
			{ kind: "requested", atMs: 2_500, payload: q },
			// 1: on the listed request, the operator's acceptance.
			{ kind: "resolved", atMs: 3_000, payload: accept },
			// 2: late, no instance: no record its writer writes (001B-R7: unreadable; R6: uncertain).
			{ kind: "resolved", atMs: 4_100, payload: { ...accept, requestId: "s", instanceId: null } },
			// 3: late, another instance: proven unrelated.
			{ kind: "resolved", atMs: 4_100, payload: { ...accept, requestId: "u", instanceId: "b" } },
			// 4: an established earlier exchange: excluded.
			{ kind: "resolved", atMs: 3_200, payload: nativeResolution(early, { resolution: "accepted", reply: "sent" }) },
		]);
		const w = r.interpretation.acceptanceWitnesses;
		expect(w.map((x) => [x.ordinal, x.requestId, x.disposition, x.exclusion])).toEqual([
			[0, "z", "excluded", "recorded-before-window"],
			[1, "r", "established", null],
			[2, "s", "unreadable", null],
			[3, "u", "excluded", "proven-unrelated"],
			[4, "e", "excluded", "earlier-exchange"],
		]);
		// Each witness names its own record; the uncertain one is the very record kept apart.
		expect(new Set(w.map((x) => x.record)).size).toBe(5);
		expect(r.interpretation.unmatchedDecisions.map((u) => u.record)).toEqual([w[2]?.record]);
		expect(r.interpretation.acceptanceAccount).toEqual({
			claims: 5,
			established: 1,
			disputed: 0,
			unreadable: 1,
			uncertain: 0,
			excluded: 3,
		});
		expect(r.interpretation.decisionAccount).toEqual({
			records: 5,
			onListedRows: 1,
			standalone: 1,
			notices: 0,
			beforeWindow: 2,
			provenUnrelated: 1,
		});
		expect(gaps).toContain("native-escalation-accepted");
	});

	it("a history with no acceptance has no witnesses (control)", () => {
		const { r } = readR4([
			{ kind: "requested", atMs: 2_500, payload: q },
			{ kind: "resolved", atMs: 3_000, payload: nativeResolution(q, { resolution: "declined", reply: "sent" }) },
		]);
		expect(r.interpretation.acceptanceWitnesses).toEqual([]);
		expect(r.interpretation.acceptanceAccount).toMatchObject({ claims: 0 });
	});
});

describe("REVIEW-PILOT-001B-R5: the operator's reading, end to end (Astra's CLI reproductions)", () => {
	const q = nativeRequest({ instanceId: "a", turnId: "t", requestId: "r" });

	for (const kind of ["late blank instance", "pre-window missing run"] as const)
		it(`${kind}: the acceptance is said and the history is incomplete`, async () => {
			const { f, turnId, instanceId } = await dispatchedAndClosed();
			const end = await afterRunNow(f);
			const auth = DevelopAdapterAuthorizationsStoreV0.forRoot(f.root).read(f.attemptId).authorization;
			if (auth.state !== "present") throw new Error("missing authorisation");
			const ours = { ...q, instanceId, turnId };
			const accept = nativeResolution(ours, { resolution: "accepted", reply: "sent" });
			appendNative(
				f.root,
				"codex.reviewer",
				kind === "late blank instance"
					? [{ kind: "resolved", atMs: end + 1, payload: { ...accept, instanceId: "" } }]
					: [
							{ kind: "requested", atMs: auth.record.recordedAtMs - 5, payload: ours, eventTurnId: null },
							{ kind: "resolved", atMs: end + 1, payload: accept },
						],
			);
			const ev = readEndoAdapterDispatchEvidenceV0(f.root, f.attemptId);
			expect(ev.nativeEscalation.stream).toBe("read");
			expect(ev.transport.state).toBe("recorded");
			expect(ev.nativeEscalation.interpretation.state).toBe("incomplete");
			const words = evidenceWords(f.root, f.attemptId);
			expect(words).toContain("native-escalation-accepted");
			expect(words).toMatch(/HISTORY INCOMPLETE \(.*one or more ACCEPTED/);
		});

	it("an excluded acceptance is counted apart in the operator's reading", async () => {
		const { f, turnId, instanceId } = await dispatchedAndClosed();
		const end = await afterRunNow(f);
		const auth = DevelopAdapterAuthorizationsStoreV0.forRoot(f.root).read(f.attemptId).authorization;
		if (auth.state !== "present") throw new Error("missing authorisation");
		const ours = { ...q, instanceId, turnId };
		appendNative(f.root, "codex.reviewer", [
			{ kind: "requested", atMs: auth.record.recordedAtMs - 5, payload: ours },
			{
				kind: "resolved",
				atMs: end - 1,
				payload: nativeResolution(ours, { resolution: "accepted", reply: "sent" }),
			},
		]);
		const words = evidenceWords(f.root, f.attemptId);
		expect(words).toMatch(/1 acceptance record\(s\) EXCLUDED \(1 earlier-exchange\)/);
	});

	it("a malformed acceptance on a listed request is said as ACCEPTED in the summary", async () => {
		const { f, turnId, instanceId } = await dispatchedAndClosed();
		const n = Date.now();
		const ours = { ...q, instanceId, turnId };
		appendNative(f.root, "codex.reviewer", [
			{ kind: "requested", atMs: n, payload: ours },
			{
				kind: "resolved",
				atMs: n,
				payload: {
					...nativeResolution(ours, { resolution: "accepted", reply: "sent" }),
					code: "operator-declined",
				},
			},
		]);
		const words = evidenceWords(f.root, f.attemptId);
		expect(words).toContain("native-escalation-accepted");
		expect(words).toMatch(/HISTORY INCOMPLETE \(.*one or more ACCEPTED/);
	});
});

describe("REVIEW-PILOT-001B-R5: controls for the mutants that survived", () => {
	const q = nativeRequest({ instanceId: "a", turnId: "t", requestId: "r" });
	const accept = nativeResolution(q, { resolution: "accepted", reply: "sent" });

	it("an acceptance naming another approval kind than its request is not that request's decision (R5-M24)", () => {
		const { r, gaps } = readR4([
			{ kind: "requested", atMs: 2_500, payload: q },
			{ kind: "resolved", atMs: 3_000, payload: { ...accept, approvalKind: "file-change" } },
		]);
		expect(r.requests).toMatchObject([{ resolution: "none-recorded", attribution: "this-turn" }]);
		expect(r.interpretation.unmatchedDecisions).toMatchObject([
			{ cause: "identity-conflict", resolution: "accepted" },
		]);
		expect(r.interpretation.acceptanceWitnesses).toMatchObject([{ disposition: "disputed", row: null }]);
		expect(r.interpretation.state).toBe("incomplete");
		expect(gaps).toContain("native-escalation-accepted");
	});

	it("two acceptances naming different approval kinds about a request that names none are disputed (R5-M24)", () => {
		const kindless = { ...q, approvalKind: null };
		const { r } = readR4([
			{ kind: "requested", atMs: 2_500, payload: kindless },
			{ kind: "resolved", atMs: 3_000, payload: accept },
			{ kind: "resolved", atMs: 3_100, payload: { ...accept, approvalKind: "file-change" } },
		]);
		expect(r.requests).toMatchObject([{ resolution: "disputed" }]);
		expect(r.interpretation.state).toBe("incomplete");
	});

	it("records that name the same unusable instance or request id do not join: the acceptance stays uncertain (R5-M05)", () => {
		for (const [what, ids] of [
			["padded instance", { instanceId: " a" }],
			["padded request id", { requestId: " r" }],
		] as const) {
			const { r, gaps } = readR4([
				{ kind: "requested", atMs: 2_500, payload: { ...q, ...ids } },
				{ kind: "resolved", atMs: 3_000, payload: { ...accept, ...ids } },
			]);
			expect(r.requests, what).toMatchObject([{ resolution: "none-recorded" }]);
			expect(r.interpretation.unmatchedDecisions, what).toMatchObject([
				{ cause: "identity-unusable", resolution: "accepted" },
			]);
			expect(r.interpretation.acceptanceWitnesses, what).toMatchObject([{ disposition: "unreadable", row: null }]);
			expect(r.interpretation.state, what).toBe("incomplete");
			expect(gaps, what).toContain("native-escalation-accepted");
		}
	});
});

// ---- 001B-R6 -------------------------------------------------------------------------------------------------------------------------

/** 001B-R6: a store whose sealed legacy log holds `legacy` (written before the migration) and whose attachment stream holds `attachment`. */
function storeAcrossMigration(legacy: SyntheticNativeV0[], attachment: SyntheticNativeV0[]): string {
	const root = tempDir("endo-001b-r6-mixed-");
	const log = openTestLegacyStoreV0(root);
	log.ingest(
		buildCodexCanonicalEventV0({
			context: {
				attachment: "codex.reviewer",
				instanceId: "a",
				threadId: FAKE_THREAD,
				nextSequence: () => 1,
				nextLive: () => 1,
				now: () => new Date(1_000).toISOString(),
			},
			kind: "codex.thread-started",
			payload: { instanceId: "a", threadId: FAKE_THREAD },
		}),
	);
	log.close();
	appendNative(root, "codex.reviewer", legacy);
	expect(migrateEndoEventStoreV0(root, true).state.state).toBe("mixed");
	appendNative(root, "codex.reviewer", attachment);
	return root;
}

const readRoot = (root: string, turnId: string | null = "t") => {
	const r = readEndoNativeEscalationRequestsV0({
		root,
		attachmentId: "codex.reviewer",
		instanceId: "a",
		turnId,
		session: BOUND,
		fromMs: 2_000,
		toMs: 4_000,
	});
	return { r, gaps: endoNativeEscalationGapsV0(evidenceOf(r)) };
};

describe("REVIEW-PILOT-001B-R6 F01: an earlier request excludes an acceptance only as the one valid request, recorded first", () => {
	const q = nativeRequest({ instanceId: "a", turnId: "t", requestId: "r" });
	const accept = nativeResolution(q, { resolution: "accepted", reply: "sent" });
	// 001B-R7: kept unresolved, with the contract's label: `disputed` when two records of its request conflict, `unreadable`
	// when the claim is no acceptance its writer writes, `uncertain` when only its neighbours are damaged or out of order. Before
	// R7 every claim kept off a row was `uncertain`.
	const keptUncertain = (
		{ r, gaps }: { r: ReturnType<typeof readEndoNativeEscalationRequestsV0>; gaps: string[] },
		label: string,
		disposition: "disputed" | "unreadable" | "uncertain" = "uncertain",
	) => {
		expect(r.interpretation.decisionAccount, label).toMatchObject({ beforeWindow: 0, standalone: 1 });
		expect(r.interpretation.acceptanceWitnesses, label).toMatchObject([{ disposition, exclusion: null }]);
		expect(r.interpretation.unmatchedDecisions, label).toMatchObject([{ resolution: "accepted" }]);
		expect(r.interpretation.state, label).toBe("incomplete");
		expect(gaps, label).toContain("native-escalation-accepted");
	};

	it("a request recorded under any source but the writer's runtime fact excludes nothing (Astra)", () => {
		const read = readR4([
			{ kind: "requested", atMs: 1_500, payload: q, source: "authority-decision" },
			{ kind: "resolved", atMs: 3_000, payload: accept },
		]);
		keptUncertain(read, "authority-decision request");
		expect(read.r.interpretation.unmatchedDecisions).toMatchObject([{ cause: "exchange-unestablished" }]);
		expect(read.gaps).toContain("native-decision-exchange-unestablished");
	});

	it("a request without a field its writer always writes excludes nothing, absent from both records or not (Astra)", () => {
		for (const field of ["threadId", "turnId", "itemId", "nativeMethod", "approvalKind"] as const) {
			const { [field]: _gone, ...request } = q;
			const { [field]: _alsoGone, ...decision } = accept;
			keptUncertain(
				readR4([
					{ kind: "requested", atMs: 1_500, payload: request },
					{ kind: "resolved", atMs: 3_000, payload: decision },
				]),
				`${field} absent from both`,
				"unreadable",
			);
		}
		const { proposesBroadening: _p, ...unflagged } = q;
		keptUncertain(
			readR4([
				{ kind: "requested", atMs: 1_500, payload: unflagged },
				{ kind: "resolved", atMs: 3_000, payload: accept },
			]),
			"proposesBroadening absent",
		);
		for (const [field, value] of [
			["nativeMethod", null],
			["approvalKind", null],
			["proposesBroadening", "no"],
			["itemId", " item "],
			["threadId", ""],
		] as const)
			keptUncertain(
				readR4([
					{ kind: "requested", atMs: 1_500, payload: { ...q, [field]: value } },
					{
						kind: "resolved",
						atMs: 3_000,
						payload: field === "proposesBroadening" ? accept : { ...accept, [field]: value },
					},
				]),
				`${field} ${JSON.stringify(value)} on both`,
				field === "proposesBroadening" ? "uncertain" : "unreadable",
			);
	});

	it("Astra's minimal pair: a request and an acceptance that carry only an instance, a turn and an id", () => {
		keptUncertain(
			readR4([
				{ kind: "requested", atMs: 1_500, payload: { instanceId: "a", turnId: "t", requestId: "r" } },
				{
					kind: "resolved",
					atMs: 3_000,
					payload: { instanceId: "a", turnId: "t", requestId: "r", resolution: "accepted", scope: "once" },
				},
			]),
			"minimal pair",
			"unreadable",
		);
	});

	it("a request appended after the acceptance it would answer excludes nothing, whatever its time says (Astra)", () => {
		keptUncertain(
			readR4([
				{ kind: "resolved", atMs: 3_000, payload: accept },
				{ kind: "requested", atMs: 1_500, payload: q },
			]),
			"decision first",
		);
	});

	it("a request whose time is contradicted by the append order excludes nothing", () => {
		// A record of the window is appended before it: its earlier time is not corroborated by the order the stream was written in.
		const other = nativeRequest({ instanceId: "a", turnId: "t", requestId: "r2" });
		const { r, gaps } = readR4([
			{ kind: "requested", atMs: 2_500, payload: other },
			{ kind: "requested", atMs: 1_500, payload: q },
			{ kind: "resolved", atMs: 3_000, payload: accept },
		]);
		expect(r.interpretation.acceptanceWitnesses).toMatchObject([{ disposition: "uncertain", exclusion: null }]);
		expect(r.interpretation.unmatchedDecisions).toMatchObject([
			{ cause: "exchange-unestablished", resolution: "accepted" },
		]);
		expect(gaps).toContain("native-escalation-accepted");
	});

	it("an earlier request that is not the only one of its id excludes nothing: a duplicate, or one whose instance is unknown", () => {
		for (const [what, twin] of [
			["duplicate", q],
			["unknown instance", { ...q, instanceId: "" }],
			["padded instance", { ...q, instanceId: " a" }],
		] as const)
			keptUncertain(
				readR4([
					{ kind: "requested", atMs: 1_500, payload: q },
					{ kind: "requested", atMs: 1_600, payload: twin },
					{ kind: "resolved", atMs: 3_000, payload: accept },
				]),
				what,
				// 001B-R7: an instance known to both and named differently is a conflict.
				what === "duplicate" ? "uncertain" : "disputed",
			);
	});

	it("an earlier request of the same id on another known instance does not stop an established exchange (control)", () => {
		const { r, gaps } = readR4([
			{ kind: "requested", atMs: 1_500, payload: q },
			{ kind: "requested", atMs: 1_600, payload: { ...q, instanceId: "b" } },
			{ kind: "resolved", atMs: 3_000, payload: accept },
		]);
		expect(r.interpretation.acceptanceWitnesses).toMatchObject([
			{ disposition: "excluded", exclusion: "earlier-exchange" },
		]);
		expect(gaps).not.toContain("native-escalation-accepted");
	});

	it("an established exchange is still excluded: as written now, as written before requests kept their thread or replies (control)", () => {
		const { requestThreadId: _t, ...old } = q;
		const oldAccept = nativeResolution(old, { resolution: "accepted" });
		for (const [what, request, decision] of [
			["current", q, accept],
			["historical", old, oldAccept],
		] as const) {
			const { r, gaps } = readR4([
				{ kind: "requested", atMs: 1_500, payload: request },
				{ kind: "resolved", atMs: 3_000, payload: decision },
			]);
			expect(r.interpretation, what).toMatchObject({ state: "complete", unmatchedDecisions: [] });
			expect(r.interpretation.acceptanceWitnesses, what).toMatchObject([
				{ disposition: "excluded", exclusion: "earlier-exchange" },
			]);
			expect(gaps, what).not.toContain("native-escalation-accepted");
		}
	});

	it("across a migration: a request in the sealed legacy log precedes a decision in the attachment stream, never the reverse", () => {
		const forward = readRoot(
			storeAcrossMigration(
				[{ kind: "requested", atMs: 1_500, payload: q }],
				[{ kind: "resolved", atMs: 3_000, payload: accept }],
			),
		);
		expect(forward.r.stream).toBe("read");
		expect(forward.r.interpretation.acceptanceWitnesses).toMatchObject([
			{ disposition: "excluded", exclusion: "earlier-exchange", occurrence: { stream: "attachment" } },
		]);
		const backward = readRoot(
			storeAcrossMigration(
				[{ kind: "resolved", atMs: 3_000, payload: accept }],
				[{ kind: "requested", atMs: 1_500, payload: q }],
			),
		);
		expect(backward.r.stream).toBe("read");
		keptUncertain(backward, "decision in the legacy log, request after the migration");
	});

	for (const variant of ["authority-decision source", "decision appended first", "minimal pair"] as const)
		it(`the operator's reading: ${variant} (Astra's CLI reproduction)`, async () => {
			const { f, turnId, instanceId } = await dispatchedAndClosed();
			const end = await afterRunNow(f);
			const auth = DevelopAdapterAuthorizationsStoreV0.forRoot(f.root).read(f.attemptId).authorization;
			if (auth.state !== "present") throw new Error("missing authorisation");
			const ours = { ...q, instanceId, turnId };
			const minimal = { instanceId, turnId, requestId: "r" };
			const request: SyntheticNativeV0 =
				variant === "minimal pair"
					? { kind: "requested", atMs: auth.record.recordedAtMs - 5, payload: minimal }
					: {
							kind: "requested",
							atMs: auth.record.recordedAtMs - 5,
							payload: ours,
							...(variant === "authority-decision source" ? { source: "authority-decision" as const } : {}),
						};
			const decision: SyntheticNativeV0 = {
				kind: "resolved",
				atMs: end + 1,
				payload:
					variant === "minimal pair"
						? { ...minimal, resolution: "accepted", scope: "once" }
						: nativeResolution(ours, { resolution: "accepted", reply: "sent" }),
			};
			appendNative(
				f.root,
				"codex.reviewer",
				variant === "decision appended first" ? [decision, request] : [request, decision],
			);
			const ev = readEndoAdapterDispatchEvidenceV0(f.root, f.attemptId).nativeEscalation;
			expect(ev.stream).toBe("read");
			// 001B-R7: the minimal pair's acceptance is no record its writer writes (no thread, item, method or kind).
			expect(ev.interpretation.acceptanceWitnesses).toMatchObject([
				{ disposition: variant === "minimal pair" ? "unreadable" : "uncertain", exclusion: null },
			]);
			const words = evidenceWords(f.root, f.attemptId);
			expect(words).toContain("native-escalation-accepted");
			expect(words).toContain("HISTORY INCOMPLETE");
			expect(words).not.toContain("EXCLUDED");
		});
});

describe("REVIEW-PILOT-001B-R6 F02: an acceptance that conflicts with a record of its own request is never proven unrelated", () => {
	const q = nativeRequest({ instanceId: "a", turnId: "t", requestId: "r" });
	const accept = nativeResolution(q, { resolution: "accepted", reply: "sent" });
	const refuse = nativeResolution(q, { resolution: "declined", code: "reviewer-session-refused", reply: "sent" });

	for (const order of ["refusal first", "acceptance first"] as const)
		it(`Astra's CLI reproduction: a refusal at the endpoint and a conflicting acceptance one millisecond later, ${order}`, async () => {
			const { f, turnId, instanceId } = await dispatchedAndClosed();
			const end = await afterRunNow(f);
			const ours = {
				...nativeRequest({ instanceId, turnId, requestId: "codex-req:number:42:1" }),
				approvalKind: "command-execution",
			};
			const refusal: SyntheticNativeV0 = {
				kind: "resolved",
				atMs: end,
				payload: nativeResolution(ours, {
					resolution: "declined",
					code: "reviewer-session-refused",
					reply: "sent",
				}),
			};
			const acceptance: SyntheticNativeV0 = {
				kind: "resolved",
				atMs: end + 1,
				payload: nativeResolution({ ...ours, turnId: "other-turn" }, { resolution: "accepted", reply: "sent" }),
			};
			appendNative(f.root, "codex.reviewer", [
				{ kind: "requested", atMs: end, payload: ours },
				...(order === "refusal first" ? [refusal, acceptance] : [acceptance, refusal]),
			]);
			const ev = readEndoAdapterDispatchEvidenceV0(f.root, f.attemptId).nativeEscalation;
			expect(ev.stream).toBe("read");
			// 001B-R7 (contract 5): the refusal is a recorded claim in a contested group, never the settled outcome (R6 read it as
			// the request's refusal: Astra's R6 adverse case `late`); and the acceptance, naming another turn than its request and
			// the refusal, is disputed.
			expect(ev.requests).toMatchObject([{ resolution: "disputed", acceptanceClaimed: false }]);
			expect(ev.interpretation.state).toBe("incomplete");
			expect(ev.interpretation.decisionAccount).toMatchObject({ provenUnrelated: 0, standalone: 1 });
			expect(ev.interpretation.unmatchedDecisions).toMatchObject([
				{ resolution: "accepted", cause: "identity-conflict", relevance: "uncertain-late" },
			]);
			expect(ev.interpretation.acceptanceWitnesses).toMatchObject([
				{ disposition: "disputed", exclusion: null, attribution: "none" },
			]);
			const words = evidenceWords(f.root, f.attemptId);
			expect(words).toContain("native-escalation-accepted");
			expect(words).toContain("HISTORY INCOMPLETE");
			expect(words).not.toContain("EXCLUDED");
		});

	it("a later acceptance naming another turn than a request or decision of its own request is kept, in either order (Astra)", () => {
		const u = { ...accept, turnId: "u" };
		for (const [what, items] of [
			[
				"request in the window",
				[
					{ kind: "requested", atMs: 2_500, payload: q },
					{ kind: "resolved", atMs: 4_100, payload: u },
				],
			],
			[
				"request before the window",
				[
					{ kind: "requested", atMs: 1_500, payload: q },
					{ kind: "resolved", atMs: 4_100, payload: u },
				],
			],
			[
				"refusal, no request",
				[
					{ kind: "resolved", atMs: 3_000, payload: refuse },
					{ kind: "resolved", atMs: 4_100, payload: u },
				],
			],
			[
				"refusal after it, no request",
				[
					{ kind: "resolved", atMs: 4_100, payload: u },
					{ kind: "resolved", atMs: 3_000, payload: refuse },
				],
			],
			[
				"request on another thread",
				[
					{ kind: "requested", atMs: 4_050, payload: { ...q, turnId: "u", requestThreadId: FOREIGN_THREAD } },
					{ kind: "resolved", atMs: 4_100, payload: u },
				],
			],
			[
				"refusal of another session",
				[
					{ kind: "resolved", atMs: 3_000, payload: { ...refuse, turnId: "u" }, eventThreadId: FOREIGN_THREAD },
					{ kind: "resolved", atMs: 4_100, payload: u },
				],
			],
		] as const) {
			const { r, gaps } = readR4([...items] as SyntheticNativeV0[]);
			const claim = r.interpretation.acceptanceWitnesses.find((w) => w.at === new Date(4_100).toISOString());
			expect(claim, what).toMatchObject({ disposition: "disputed", exclusion: null });
			expect(r.interpretation.decisionAccount.provenUnrelated, what).toBe(0);
			expect(r.interpretation.state, what).toBe("incomplete");
			expect(gaps, what).toContain("native-escalation-accepted");
			expect(gaps, what).toContain("native-decision-contradicts-request");
		}
	});

	it("Astra's further probes: a later acceptance that is no record its writer writes proves nothing unrelated", () => {
		for (const [what, payload] of [
			["no request id, another instance", { ...accept, requestId: null, instanceId: "b" }],
			["padded turn, another instance", { ...accept, instanceId: "b", turnId: " t " }],
			["turn marked lossy beside a turn", { ...accept, turnId: "u", turnIdLossy: true }],
			["session thread other than the thread its request named", { ...accept, threadId: "other", turnId: "u" }],
			["request thread marked lossy", { ...accept, turnId: "u", requestThreadId: null, requestThreadIdLossy: true }],
			["no item field", (({ itemId: _i, ...x }) => ({ ...x, turnId: "u" }))(accept)],
			["control character in the instance", { ...accept, instanceId: "a\u0000b" }],
			["over-long instance", { ...accept, instanceId: "b".repeat(257) }],
		] as const) {
			const { r, gaps } = readR4([
				{ kind: "resolved", atMs: 4_100, payload: payload as SyntheticNativeV0["payload"] },
			]);
			expect(r.interpretation.acceptanceWitnesses, what).toMatchObject([
				{ disposition: "unreadable", exclusion: null },
			]);
			expect(gaps, what).toContain("native-escalation-accepted");
		}
	});

	it("an acceptance on another turn or instance, with nothing of its request contradicting it, is still unrelated (control)", () => {
		const u = nativeRequest({ instanceId: "a", turnId: "u", requestId: "r2" });
		const b = nativeRequest({ instanceId: "b", turnId: "t", requestId: "r" });
		for (const [what, items] of [
			[
				"lone acceptance on another instance",
				[{ kind: "resolved", atMs: 4_100, payload: { ...accept, instanceId: "b" } }],
			],
			["lone acceptance on another turn", [{ kind: "resolved", atMs: 4_100, payload: { ...accept, turnId: "u" } }]],
			[
				"its own request on another turn, beside a request of the dispatched turn",
				[
					{ kind: "requested", atMs: 2_500, payload: q },
					{ kind: "requested", atMs: 4_050, payload: u },
					{
						kind: "resolved",
						atMs: 4_100,
						payload: nativeResolution(u, { resolution: "accepted", reply: "sent" }),
					},
				],
			],
			[
				"the same request id on another instance, beside this instance's request",
				[
					{ kind: "requested", atMs: 2_500, payload: q },
					{ kind: "requested", atMs: 4_050, payload: b },
					{
						kind: "resolved",
						atMs: 4_100,
						payload: nativeResolution(b, { resolution: "accepted", reply: "sent" }),
					},
				],
			],
		] as const) {
			const { r } = readR4([...items] as SyntheticNativeV0[]);
			const claim = r.interpretation.acceptanceWitnesses.find((w) => w.at === new Date(4_100).toISOString());
			expect(claim, what).toMatchObject({ disposition: "excluded", exclusion: "proven-unrelated" });
		}
		// 001B-R7 (contract 4): a refusal of the same exchange beside it differs from it in outcome, so the two conflict and the
		// acceptance is disputed, not proven unrelated (R6 listed this among the controls).
		const { r } = readR4([
			{ kind: "resolved", atMs: 4_090, payload: { ...refuse, turnId: "u" } },
			{ kind: "resolved", atMs: 4_100, payload: { ...accept, turnId: "u" } },
		]);
		expect(r.interpretation.acceptanceWitnesses).toMatchObject([
			{ disposition: "disputed", exclusion: null, attribution: "none" },
		]);
	});
});

describe("REVIEW-PILOT-001B-R6 F03: a request id is valid by the writer's own encoding, apart from turns and instances", () => {
	const q = nativeRequest({ instanceId: "a", turnId: "t", requestId: "r" });
	const parsedId = (id: string | number, sequence?: number) =>
		parseCodexServerRequestV0({
			request: {
				instanceId: "i",
				id,
				method: "item/commandExecution/requestApproval",
				params: { threadId: FAKE_THREAD, turnId: "t", itemId: "item-synthetic" },
			},
			source: "codex",
			sessionKey: "s",
			...(sequence === undefined ? {} : { sequence }),
		}).requestId;
	const established = (requestId: string, label: string) => {
		const ours = { ...q, requestId };
		const { r, gaps } = readR4([
			{ kind: "requested", atMs: 2_500, payload: ours },
			{ kind: "resolved", atMs: 3_000, payload: nativeResolution(ours, { resolution: "accepted", reply: "sent" }) },
		]);
		expect(r.requests, label).toMatchObject([{ requestId, resolution: "operator-accepted" }]);
		expect(r.interpretation.acceptanceWitnesses, label).toMatchObject([{ disposition: "established", row: 0 }]);
		expect(r.interpretation.state, label).toBe("complete");
		expect(gaps, label).not.toContain("native-decision-without-request");
	};

	it("every identifier the RPC client admits joins once the parser has encoded it, at the limits too (Astra)", () => {
		expect(parsedId("x".repeat(237), 1)).toHaveLength(256);
		expect(parsedId("x".repeat(238), 1)).toHaveLength(257);
		const raws: (string | number)[] = [
			"ok",
			"x".repeat(237),
			"x".repeat(238),
			"x".repeat(250),
			"x".repeat(256),
			"one\ntwo",
			"nul\u0000x",
			" padded ",
			`bidi${String.fromCharCode(0x202e)}x`,
			"a:1",
			0,
			-1,
			42,
			Number.MAX_SAFE_INTEGER,
			Number.MIN_SAFE_INTEGER,
		];
		for (const raw of raws)
			for (const sequence of [undefined, 1, 4_096, Number.MAX_SAFE_INTEGER]) {
				const requestId = parsedId(raw, sequence);
				established(requestId, `${JSON.stringify(raw)} sequence ${sequence} (${requestId.length})`);
			}
	});

	it("an encoding no writer produces joins nothing", () => {
		for (const requestId of [
			"codex-req:string:",
			`codex-req:string:${"x".repeat(257)}`,
			`codex-req:string:${"x".repeat(256)}:0`,
			`codex-req:string:${"x".repeat(257)}:1`,
			"codex-req:number:01",
			"codex-req:number:-0",
			"codex-req:number:1.5",
			"codex-req:number:9007199254740992",
			"codex-req:number:5:0",
			"codex-req:number:5:01",
			"codex-req:number:5:9007199254740992",
			"codex-req:boolean:true",
			"codex-req:",
			" codex-req:number:5:1",
		]) {
			const ours = { ...q, requestId };
			const { r, gaps } = readR4([
				{ kind: "requested", atMs: 2_500, payload: ours },
				{
					kind: "resolved",
					atMs: 3_000,
					payload: nativeResolution(ours, { resolution: "accepted", reply: "sent" }),
				},
			]);
			expect(r.interpretation.unmatchedDecisions, requestId).toMatchObject([{ cause: "identity-unusable" }]);
			expect(r.interpretation.acceptanceWitnesses, requestId).toMatchObject([{ disposition: "unreadable" }]);
			expect(gaps, requestId).toContain("native-escalation-accepted");
		}
	});

	it("an unusable request id proves nothing unrelated, however valid its instance", () => {
		const { r } = readR4([
			{
				kind: "resolved",
				atMs: 4_100,
				payload: {
					...nativeResolution(q, { resolution: "accepted" }),
					instanceId: "b",
					requestId: "codex-req:number:01",
				},
			},
		]);
		expect(r.interpretation.acceptanceWitnesses).toMatchObject([{ disposition: "unreadable" }]);
	});

	it("turns and instances keep their own rule: a newline or padding is no turn or instance, though it may be in a request id", () => {
		const id = parsedId("one\ntwo", 1);
		for (const [what, fields, turn] of [
			["newline turn", { turnId: "t\nx" }, "inexact"],
			["padded turn", { turnId: " t" }, "inexact"],
		] as const) {
			const { r } = readR4([{ kind: "requested", atMs: 2_500, payload: { ...q, requestId: id, ...fields } }]);
			expect(r.requests, what).toMatchObject([{ turn, attribution: "session" }]);
		}
		for (const instanceId of ["a\nb", " a"]) {
			const { r } = readR4([{ kind: "requested", atMs: 2_500, payload: { ...q, requestId: id, instanceId } }]);
			expect(r.requests, instanceId).toMatchObject([{ instance: "unknown" }]);
			expect(r.interpretation.malformedRequests, instanceId).toBe(1);
		}
	});

	it("ids that encode to the same string are one key, so two requests under it leave the acceptance ambiguous", () => {
		// A historical unsequenced `a:1` and a sequenced `a` (sequence 1) are the same string: no rule picks one of them.
		const historical = parsedId("a:1");
		const sequenced = parsedId("a", 1);
		expect(historical).toBe(sequenced);
		const ours = { ...q, requestId: sequenced };
		const { r } = readR4([
			{ kind: "requested", atMs: 2_500, payload: ours },
			{ kind: "requested", atMs: 2_600, payload: ours },
			{ kind: "resolved", atMs: 3_000, payload: nativeResolution(ours, { resolution: "accepted", reply: "sent" }) },
		]);
		expect(r.interpretation.unmatchedDecisions).toMatchObject([{ cause: "ambiguous" }]);
		expect(r.interpretation.acceptanceWitnesses).toMatchObject([{ disposition: "uncertain" }]);
	});

	it("the same encoded id on two instances is two keys (the tuple, not a concatenation)", () => {
		const id = parsedId("one\ntwo", 1);
		const a = { ...q, requestId: id };
		const b = { ...q, requestId: id, instanceId: "b" };
		const { r } = readR4([
			{ kind: "requested", atMs: 2_500, payload: a },
			{ kind: "requested", atMs: 2_600, payload: b },
			{ kind: "resolved", atMs: 3_000, payload: nativeResolution(a, { resolution: "accepted", reply: "sent" }) },
			{
				kind: "resolved",
				atMs: 3_100,
				payload: nativeResolution(b, { resolution: "declined", code: "reviewer-session-refused", reply: "sent" }),
			},
		]);
		expect(r.requests).toMatchObject([
			{ instanceId: "a", resolution: "operator-accepted" },
			{ instanceId: "b", resolution: "policy-refused" },
		]);
	});
});

describe("REVIEW-PILOT-001B-R6 F04: every acceptance claim can be found, and the operator is told each disposition", () => {
	const q = nativeRequest({ instanceId: "a", turnId: "t", requestId: "r" });
	const accept = nativeResolution(q, { resolution: "accepted", reply: "sent" });

	it("each witness, and each record kept on its own, names its stream and its position in it", () => {
		const { r } = readR4([
			{ kind: "resolved", atMs: 3_000, payload: { ...accept, requestId: "s" } },
			{ kind: "requested", atMs: 2_500, payload: q },
			{ kind: "resolved", atMs: 3_000, payload: accept },
		]);
		const [kept, onRow] = r.interpretation.acceptanceWitnesses;
		expect(kept).toMatchObject({ disposition: "uncertain", occurrence: { stream: "attachment" } });
		expect(onRow).toMatchObject({ disposition: "established", occurrence: { stream: "attachment" } });
		expect((onRow?.occurrence.position ?? 0) - (kept?.occurrence.position ?? 0)).toBe(2);
		expect(r.interpretation.unmatchedDecisions).toMatchObject([
			{ record: kept?.record, occurrence: kept?.occurrence },
		]);
	});

	it("the same event id in the sealed legacy log and the attachment stream: two claims, told apart by occurrence (Astra)", () => {
		const root = tempDir("endo-001b-r6-dup-");
		const event = (payload: SyntheticNativeV0["payload"]) =>
			buildCodexCanonicalEventV0({
				context: {
					attachment: "codex.reviewer",
					instanceId: "a",
					threadId: FAKE_THREAD,
					nextSequence: () => 41,
					nextLive: () => 41,
					now: () => new Date(3_000).toISOString(),
				},
				kind: "codex.native-approval-resolved",
				source: "authority-decision",
				payload,
				turnId: "t",
			});
		const legacy = openTestLegacyStoreV0(root);
		legacy.ingest(event(accept));
		legacy.close();
		migrateEndoEventStoreV0(root, true);
		const lock = acquireEndoAttachmentLockV0(root, "codex.reviewer");
		const stream = openEndoAttachmentEventStreamV0(root, lock);
		try {
			stream.ingest(event({ ...accept, requestId: "s" }));
		} finally {
			stream.close();
			lock.release();
		}
		const { r } = readRoot(root);
		expect(r.stream).not.toBe("read");
		const witnesses = r.interpretation.acceptanceWitnesses;
		expect(witnesses).toHaveLength(2);
		expect(witnesses[0]?.record).toBe(witnesses[1]?.record);
		expect(witnesses.map((w) => w.occurrence.stream)).toEqual(["legacy", "attachment"]);
		expect(r.interpretation.unmatchedDecisions.map((u) => u.occurrence)).toEqual(witnesses.map((w) => w.occurrence));
	});

	it("the operator's reading counts claims by disposition, lists each one, and changes when a disputed claim is added (Astra)", async () => {
		const { f, turnId, instanceId } = await dispatchedAndClosed();
		const end = await afterRunNow(f);
		const auth = DevelopAdapterAuthorizationsStoreV0.forRoot(f.root).read(f.attemptId).authorization;
		if (auth.state !== "present") throw new Error("missing authorisation");
		const ours = { ...q, instanceId, turnId };
		const y = { ...ours, requestId: "s" };
		const acceptY = nativeResolution(y, { resolution: "accepted", reply: "sent" });
		const earlier = { ...ours, requestId: "e" };
		appendNative(f.root, "codex.reviewer", [
			{ kind: "requested", atMs: auth.record.recordedAtMs - 5, payload: earlier },
			{
				kind: "resolved",
				atMs: end - 1,
				payload: nativeResolution(earlier, { resolution: "accepted", reply: "sent" }),
			},
			{ kind: "requested", atMs: end + 2, payload: y },
			{ kind: "resolved", atMs: end + 3, payload: acceptY },
			{
				kind: "resolved",
				atMs: end + 4,
				payload: nativeResolution(y, { resolution: "declined", code: "operator-declined" }),
			},
			{
				kind: "resolved",
				atMs: end + 5,
				payload: { ...nativeResolution(ours, { resolution: "accepted" }), requestId: "other", instanceId: "" },
			},
		]);
		const first = evidenceWords(f.root, f.attemptId);
		expect(first).toMatch(
			// 001B-R7: the claim with an empty instance is no acceptance its writer writes: unreadable (R6: uncertain).
			/\[claims\] +3 acceptance claim\(s\): 0 established, 1 disputed, 1 unreadable, 0 uncertain, 1 excluded/,
		);
		expect(first).toMatch(
			/claim 0 at (?:legacy|attachment):\d+ \(record endo\.event\.[^,]+, request "e"\): excluded \(earlier-exchange\)/,
		);
		expect(first).toMatch(
			/claim 1 at (?:legacy|attachment):\d+ \(record endo\.event\.[^,]+, request "s"\): disputed, on request 0/,
		);
		expect(first).toMatch(
			/claim 3 at (?:legacy|attachment):\d+ \(record endo\.event\.[^,]+, request "other"\): unreadable \(identity-unusable, /,
		);
		appendNative(f.root, "codex.reviewer", [{ kind: "resolved", atMs: end + 6, payload: acceptY }]);
		const second = evidenceWords(f.root, f.attemptId);
		expect(second).not.toBe(first);
		expect(second).toMatch(
			/\[claims\] +4 acceptance claim\(s\): 0 established, 2 disputed, 1 unreadable, 0 uncertain, 1 excluded/,
		);
		expect(second).toMatch(
			/claim 4 at (?:legacy|attachment):\d+ \(record endo\.event\.[^,]+, request "s"\): disputed, on request 0/,
		);
	});

	it("a request id is shown escaped: no newline or bidi control reaches the operator's terminal", async () => {
		const { f, turnId, instanceId } = await dispatchedAndClosed();
		const end = await afterRunNow(f);
		const rlo = String.fromCharCode(0x202e);
		const requestId = `codex-req:string:a\nb${rlo}c:1`;
		appendNative(f.root, "codex.reviewer", [
			{
				kind: "resolved",
				atMs: end - 1,
				payload: nativeResolution(
					{ ...q, instanceId, turnId, requestId },
					{ resolution: "accepted", reply: "sent" },
				),
			},
		]);
		const words = evidenceWords(f.root, f.attemptId);
		expect(words).toContain('request "codex-req:string:a\\nb\\u202ec:1"');
		expect(words).not.toContain(rlo);
		expect(words).not.toContain("a\nb");
	});
});

describe("REVIEW-PILOT-001B-R6: controls added after mutants survived", () => {
	const q = nativeRequest({ instanceId: "a", turnId: "t", requestId: "r" });
	const refusal = nativeResolution(q, { resolution: "declined", reply: "sent" });

	it("a record without the session thread its writer always writes excludes nothing, an acceptance or not (R6-M05)", () => {
		const { threadId: _q, ...request } = q;
		const { threadId: _d, ...decision } = refusal;
		const earlier = readR4([
			{ kind: "requested", atMs: 1_500, payload: request },
			{ kind: "resolved", atMs: 3_000, payload: decision },
		]);
		expect(earlier.r.interpretation.decisionAccount).toMatchObject({ beforeWindow: 0, standalone: 1 });
		expect(earlier.r.interpretation.unmatchedDecisions).toMatchObject([
			{ resolution: "declined", cause: "exchange-unestablished" },
		]);
		const late = readR4([{ kind: "resolved", atMs: 4_100, payload: { ...decision, instanceId: "b" } }]);
		expect(late.r.interpretation.decisionAccount).toMatchObject({ provenUnrelated: 0, standalone: 1 });
		// Controls: with the thread written, the same refusal is excluded, before the window and later.
		const whole = readR4([
			{ kind: "requested", atMs: 1_500, payload: q },
			{ kind: "resolved", atMs: 3_000, payload: refusal },
		]);
		expect(whole.r.interpretation.decisionAccount).toMatchObject({ beforeWindow: 1, standalone: 0 });
		const wholeLate = readR4([{ kind: "resolved", atMs: 4_100, payload: { ...refusal, instanceId: "b" } }]);
		expect(wholeLate.r.interpretation.decisionAccount).toMatchObject({ provenUnrelated: 1, standalone: 0 });
	});

	it("an exchange the store could not verify excludes nothing (R6-M13)", () => {
		const accept = nativeResolution(q, { resolution: "accepted", reply: "sent" });
		const read = (verified: boolean) => {
			const root = migratedStore();
			appendNative(root, "codex.reviewer", [
				{ kind: "requested", atMs: 1_500, payload: q },
				{ kind: "resolved", atMs: 3_000, payload: accept },
			]);
			// A directory the reader rejects leaves discovery incomplete, so nothing read is verified.
			if (!verified) mkdirSync(join(root, "events", "attachments", "not a valid attachment"), { recursive: true });
			return readEndoNativeEscalationRequestsV0({
				root,
				attachmentId: "codex.reviewer",
				instanceId: "a",
				turnId: "t",
				session: BOUND,
				fromMs: 2_000,
				toMs: 4_000,
			});
		};
		const unverified = read(false);
		expect(unverified.stream).toBe("incomplete");
		expect(unverified.interpretation.acceptanceWitnesses).toMatchObject([
			{ disposition: "unreadable", exclusion: null },
		]);
		expect(unverified.interpretation.unmatchedDecisions).toMatchObject([
			{ resolution: "accepted", cause: "exchange-unestablished" },
		]);
		const verified = read(true);
		expect(verified.stream).toBe("read");
		expect(verified.interpretation.acceptanceWitnesses).toMatchObject([
			{ disposition: "excluded", exclusion: "earlier-exchange" },
		]);
	});

	it("join keys keep instance and request id apart: no two pairs share a key (R6-M35)", () => {
		const theirs = nativeRequest({ instanceId: "ab", turnId: "t", requestId: "codex-req:number:1" });
		const ours = nativeRequest({ instanceId: "a", turnId: "t", requestId: "bcodex-req:number:1" });
		const { r } = readR4([
			{ kind: "requested", atMs: 2_500, payload: theirs },
			{ kind: "resolved", atMs: 3_000, payload: nativeResolution(ours, { resolution: "accepted", reply: "sent" }) },
		]);
		expect(r.requests).toMatchObject([
			{ requestId: "codex-req:number:1", resolution: "none-recorded", acceptanceClaimed: false },
		]);
		expect(r.interpretation.acceptanceWitnesses).toMatchObject([{ disposition: "uncertain", row: null }]);
		expect(r.interpretation.unmatchedDecisions).toMatchObject([
			{ requestId: "bcodex-req:number:1", instanceId: "a", cause: "no-request" },
		]);
	});
});

// ---- 001B-R7: the reading against Astra's ratified semantic contract (ENDOPHASIA-EPISTEMIC-001B v1.0) ----------------------------------
//
// Small synthetic histories, each as a writer records it unless the test says otherwise: one instance `a`, the authorised session's
// thread, the dispatched turn `t`, the window 2000 to 4000. Five questions are kept apart: which records are verified (provenance),
// whether each could have been written (validity), what else of its request challenges it (consistency), what positive evidence a
// conclusion has (justification), and what the operator is told (disposition).

const R7_REQUEST: SyntheticNativeV0["payload"] = {
	instanceId: "a",
	threadId: FAKE_THREAD,
	requestThreadId: FAKE_THREAD,
	turnId: "t",
	itemId: "item",
	requestId: "codex-req:number:42:1",
	nativeMethod: "item/commandExecution/requestApproval",
	approvalKind: "command-execution",
	proposesBroadening: false,
};
const r7Request = (
	o: SyntheticNativeV0["payload"] = {},
	drop: readonly string[] = [],
): SyntheticNativeV0["payload"] => {
	const p: SyntheticNativeV0["payload"] = { ...R7_REQUEST, ...o };
	for (const k of drop) delete p[k];
	return p;
};
const r7Decision = (
	resolution: "accepted" | "declined" | "cancelled",
	o: SyntheticNativeV0["payload"] = {},
	drop: readonly string[] = [],
): SyntheticNativeV0["payload"] => {
	const { proposesBroadening: _, ...base } = R7_REQUEST;
	const p: SyntheticNativeV0["payload"] = {
		...base,
		resolution,
		...(resolution === "accepted" ? { scope: "once" } : { code: "reviewer-session-refused" }),
		reply: "sent",
		...o,
	};
	for (const k of drop) delete p[k];
	return p;
};
const R7_RESIDUAL = ["disputed", "unreadable", "uncertain"];
const R7_REFUSAL_ROWS = ["policy-refused", "operator-declined", "declined-other", "cancelled"];
/** A store whose discovery cannot complete (an attachment directory no attachment could have), as the frozen bridge damages it. */
const r7Undiscoverable = (root: string) =>
	mkdirSync(join(root, "events", "attachments", "not a valid attachment"), { recursive: true });
const r7Read = (items: SyntheticNativeV0[], o: { damage?: true; turnId?: string | null } = {}) => {
	const root = migratedStore();
	appendNative(root, "codex.reviewer", items);
	if (o.damage === true) r7Undiscoverable(root);
	const r = readEndoNativeEscalationRequestsV0({
		root,
		attachmentId: "codex.reviewer",
		instanceId: "a",
		turnId: o.turnId === undefined ? "t" : o.turnId,
		session: BOUND,
		fromMs: 2_000,
		toMs: 4_000,
	});
	expect(r.stream).toBe(o.damage === true ? "incomplete" : "read");
	return { r, gaps: endoNativeEscalationGapsV0(evidenceOf(r)) };
};
/** A claim kept, unresolved: no exclusion, no decision attribution, the history incomplete, and the acceptance said. */
const r7Kept = ({ r, gaps }: ReturnType<typeof r7Read>, label: string) => {
	const [w, ...more] = r.interpretation.acceptanceWitnesses;
	expect(more, label).toEqual([]);
	expect(R7_RESIDUAL, `${label}: ${JSON.stringify(w)}`).toContain(w?.disposition);
	expect(w?.exclusion, label).toBeNull();
	expect(w?.attribution, label).toBe("none");
	expect(w?.reasons.length ?? 0, label).toBeGreaterThan(0);
	expect(r.interpretation.state, label).toBe("incomplete");
	expect(gaps, label).toContain("native-evidence-semantically-incomplete");
	expect(gaps, label).toContain("native-escalation-accepted");
	expect(
		r.requests.filter((q) => q.resolution === "operator-accepted"),
		label,
	).toEqual([]);
	return w;
};

describe("REVIEW-PILOT-001B-R7: the R6 adverse histories are kept, never excluded or established", () => {
	it("a backdated acceptance beside a refusal of its own request is not excluded as recorded before the window (R6/backdated)", () => {
		const read = r7Read([
			{ kind: "requested", atMs: 3_000, payload: r7Request() },
			{ kind: "resolved", atMs: 3_000, payload: r7Decision("declined") },
			{ kind: "resolved", atMs: 1_500, payload: r7Decision("accepted", { turnId: "u" }) },
		]);
		r7Kept(read, "backdated");
		expect(read.r.interpretation.decisionAccount.beforeWindow).toBe(0);
		expect(R7_REFUSAL_ROWS).not.toContain(read.r.requests[0]?.resolution);
	});

	it("an earlier request with a contrary refusal is no earlier exchange for a later acceptance (R6/priorConflict)", () => {
		const read = r7Read([
			{ kind: "requested", atMs: 1_500, payload: r7Request() },
			{ kind: "resolved", atMs: 1_600, payload: r7Decision("declined", { turnId: "u" }) },
			{ kind: "resolved", atMs: 4_100, payload: r7Decision("accepted") },
		]);
		r7Kept(read, "priorConflict");
		expect(read.r.interpretation.decisionAccount).toMatchObject({ beforeWindow: 0, provenUnrelated: 0 });
	});

	for (const [label, at] of [
		["in the window", 2_500],
		["before it", 1_500],
	] as const)
		it(`a command method with a file-change kind establishes and excludes nothing, the request ${label} (R6/invalidKind)`, () => {
			const read = r7Read([
				{ kind: "requested", atMs: at, payload: r7Request({ approvalKind: "file-change" }) },
				{
					kind: "resolved",
					atMs: at === 2_500 ? 3_000 : 4_100,
					payload: r7Decision("accepted", { approvalKind: "file-change" }),
				},
			]);
			r7Kept(read, "invalidKind");
			// The request is no request its writer could have written: it is listed, at session level only, and counted.
			for (const q of read.r.requests) expect(q.attribution).toBe("session");
		});

	for (const [label, qAt, dAt] of [
		["in the window", 2_500, 3_000],
		["after an earlier request", 1_500, 4_100],
	] as const)
		it(`an acceptance without the session thread its writer always writes is kept, ${label} (R6/missingThread)`, () => {
			r7Kept(
				r7Read([
					{ kind: "requested", atMs: qAt, payload: r7Request() },
					{
						kind: "resolved",
						atMs: dAt,
						payload: r7Decision("accepted", {}, ["threadId", "requestThreadId"]),
						eventThreadId: null,
					},
				]),
				"missingThread",
			);
		});

	it("a refusal beside a contrary later acceptance is a recorded claim, never the settled outcome (R6/late)", () => {
		const read = r7Read([
			{ kind: "requested", atMs: 3_000, payload: r7Request() },
			{ kind: "resolved", atMs: 3_000, payload: r7Decision("declined") },
			{ kind: "resolved", atMs: 4_100, payload: r7Decision("accepted", { turnId: "other" }) },
		]);
		r7Kept(read, "late");
		expect(read.r.requests).toHaveLength(1);
		expect(R7_REFUSAL_ROWS).not.toContain(read.r.requests[0]?.resolution);
	});
});

describe("REVIEW-PILOT-001B-R7: legitimate conclusions stand", () => {
	const only = ({ r }: ReturnType<typeof r7Read>) => {
		const [w, ...more] = r.interpretation.acceptanceWitnesses;
		expect(more).toEqual([]);
		expect(w?.reasons).toEqual([]);
		return w;
	};

	it("a clean earlier pair is an earlier exchange", () => {
		const read = r7Read([
			{ kind: "requested", atMs: 1_500, payload: r7Request() },
			{ kind: "resolved", atMs: 3_000, payload: r7Decision("accepted") },
		]);
		expect(only(read)).toMatchObject({ disposition: "excluded", exclusion: "earlier-exchange", attribution: "none" });
		expect(read.r.interpretation.state).toBe("complete");
	});

	it("a historical pair (no request thread, no reply, no sequence) is an earlier exchange", () => {
		const read = r7Read([
			{
				kind: "requested",
				atMs: 1_500,
				payload: r7Request({ requestId: "codex-req:number:42" }, ["requestThreadId"]),
			},
			{
				kind: "resolved",
				atMs: 3_000,
				payload: r7Decision("accepted", { requestId: "codex-req:number:42" }, ["requestThreadId", "reply"]),
			},
		]);
		expect(only(read)).toMatchObject({ disposition: "excluded", exclusion: "earlier-exchange" });
	});

	it("a clean acceptance recorded before the window is excluded by its time", () => {
		const read = r7Read([{ kind: "resolved", atMs: 1_999, payload: r7Decision("accepted") }]);
		expect(only(read)).toMatchObject({ disposition: "excluded", exclusion: "recorded-before-window" });
	});

	it("a later acceptance of this instance and another known turn is proven unrelated", () => {
		const read = r7Read([{ kind: "resolved", atMs: 4_100, payload: r7Decision("accepted", { turnId: "u" }) }]);
		expect(only(read)).toMatchObject({ disposition: "excluded", exclusion: "proven-unrelated" });
	});

	it("a later acceptance of another known instance is proven unrelated", () => {
		const read = r7Read([{ kind: "resolved", atMs: 4_100, payload: r7Decision("accepted", { instanceId: "b" }) }]);
		expect(only(read)).toMatchObject({ disposition: "excluded", exclusion: "proven-unrelated" });
	});

	it("a genuine refusal is the request's settled outcome", () => {
		const { r, gaps } = r7Read([
			{ kind: "requested", atMs: 2_500, payload: r7Request() },
			{ kind: "resolved", atMs: 3_000, payload: r7Decision("declined") },
		]);
		expect(r.requests).toMatchObject([
			{ resolution: "policy-refused", code: "reviewer-session-refused", attribution: "this-turn", reply: "sent" },
		]);
		expect(r.interpretation.state).toBe("complete");
		expect(gaps).not.toContain("native-evidence-semantically-incomplete");
	});

	it("a clean pair in the window is this turn's established acceptance", () => {
		const read = r7Read([
			{ kind: "requested", atMs: 2_500, payload: r7Request() },
			{ kind: "resolved", atMs: 3_000, payload: r7Decision("accepted") },
		]);
		expect(only(read)).toMatchObject({ disposition: "established", row: 0, attribution: "this-turn" });
		expect(read.r.requests).toMatchObject([{ resolution: "operator-accepted", attribution: "this-turn" }]);
		expect(read.r.interpretation.state).toBe("complete");
	});

	it("an identical acceptance recorded twice keeps two witnesses, both established", () => {
		const read = r7Read([
			{ kind: "requested", atMs: 2_500, payload: r7Request() },
			{ kind: "resolved", atMs: 3_000, payload: r7Decision("accepted") },
			{ kind: "resolved", atMs: 3_100, payload: r7Decision("accepted") },
		]);
		expect(read.r.interpretation.acceptanceWitnesses).toMatchObject([
			{ disposition: "established", row: 0 },
			{ disposition: "established", row: 0 },
		]);
	});
});

describe("REVIEW-PILOT-001B-R7: every definitive conclusion meets every stage", () => {
	it("recorded times that reverse the response keep the claim, with its matching request visible", () => {
		const read = r7Read([
			{ kind: "requested", atMs: 2_500, payload: r7Request() },
			{ kind: "resolved", atMs: 2_100, payload: r7Decision("accepted") },
		]);
		const w = r7Kept(read, "reversed time");
		expect(w?.reasons).toContain("reversed-time");
		expect(w?.associations).toEqual([{ stream: "attachment", position: 0 }]);
		// The request's own identity is still this turn's; only the decision is unresolved.
		expect(read.r.requests).toMatchObject([{ attribution: "this-turn" }]);
	});

	it("an acceptance appended before its request is kept, whatever its time", () => {
		const w = r7Kept(
			r7Read([
				{ kind: "resolved", atMs: 3_000, payload: r7Decision("accepted") },
				{ kind: "requested", atMs: 2_500, payload: r7Request() },
			]),
			"append order",
		);
		expect(w?.reasons).toContain("append-order");
	});

	it("an earlier request appended after a record in the window supports no exclusion by time", () => {
		const w = r7Kept(
			r7Read([
				{ kind: "requested", atMs: 2_500, payload: r7Request({ requestId: "codex-req:number:7:2" }) },
				{ kind: "requested", atMs: 1_500, payload: r7Request() },
				{ kind: "resolved", atMs: 3_000, payload: r7Decision("accepted") },
			]),
			"boundary order",
		);
		expect(w?.reasons).toContain("boundary-order");
	});

	for (const [label, items] of [
		[
			"an earlier exchange",
			[
				{ kind: "requested", atMs: 1_500, payload: r7Request() },
				{ kind: "resolved", atMs: 3_000, payload: r7Decision("accepted") },
			],
		],
		["a time before the window", [{ kind: "resolved", atMs: 1_999, payload: r7Decision("accepted") }]],
		["another known turn", [{ kind: "resolved", atMs: 4_100, payload: r7Decision("accepted", { turnId: "u" }) }]],
		[
			"this turn's acceptance",
			[
				{ kind: "requested", atMs: 2_500, payload: r7Request() },
				{ kind: "resolved", atMs: 3_000, payload: r7Decision("accepted") },
			],
		],
	] as const)
		it(`incomplete coverage supports neither exclusion nor establishment: ${label}`, () => {
			const w = r7Kept(r7Read(items as unknown as SyntheticNativeV0[], { damage: true }), label);
			expect(w?.reasons).toContain("incomplete-coverage");
		});

	for (const [label, qAt] of [
		["in the window", 2_500],
		["before it", 1_500],
	] as const)
		it(`a null-turn acceptance of the old shape, without independent writer provenance, is kept, the request ${label}`, () => {
			const old = { requestId: "codex-req:number:42", turnId: null };
			const w = r7Kept(
				r7Read([
					{ kind: "requested", atMs: qAt, payload: r7Request(old, ["requestThreadId"]) },
					{ kind: "resolved", atMs: 3_000, payload: r7Decision("accepted", old, ["requestThreadId", "reply"]) },
				]),
				label,
			);
			expect(w?.reasons).toContain("writer-undated");
		});

	// 001B-R7 (mutation control R7-M17): the old shape had no request-id sequence, so a null-turn acceptance whose id carries one is
	// no record any writer made: unreadable, not merely undated.
	it("a null-turn acceptance of the old shape whose request id carries a sequence is unreadable, not undated", () => {
		const old = { turnId: null };
		const w = r7Kept(
			r7Read([
				{ kind: "requested", atMs: 2_500, payload: r7Request(old, ["requestThreadId"]) },
				{ kind: "resolved", atMs: 3_000, payload: r7Decision("accepted", old, ["requestThreadId", "reply"]) },
			]),
			"sequenced",
		);
		expect(w?.disposition).toBe("unreadable");
		expect(w?.reasons).toContain("writer-shape");
		expect(w?.reasons).not.toContain("writer-undated");
	});

	for (const scope of ["session", "policy-amendment"])
		it(`a Codex acceptance with scope ${scope}, which no Codex writer sends, is kept`, () => {
			const w = r7Kept(
				r7Read([
					{ kind: "requested", atMs: 2_500, payload: r7Request() },
					{ kind: "resolved", atMs: 3_000, payload: r7Decision("accepted", { scope }) },
				]),
				scope,
			);
			expect(w?.reasons).toContain("writer-shape");
		});

	it("Codex's notice beside an acceptance of the same request leaves the outcome unsettled", () => {
		const w = r7Kept(
			r7Read([
				{ kind: "requested", atMs: 2_500, payload: r7Request() },
				{ kind: "resolved", atMs: 3_000, payload: r7Decision("accepted") },
				{
					kind: "resolved",
					atMs: 3_100,
					payload: r7Decision("cancelled", { code: "server-resolved" }, ["reply"]),
					source: "runtime-fact",
				},
			]),
			"notice",
		);
		expect(w?.reasons).toContain("outcome-conflict");
	});

	it("one sequence-qualified request id on two turns of one instance establishes neither exchange", () => {
		const { r } = r7Read([
			{ kind: "requested", atMs: 2_500, payload: r7Request() },
			{ kind: "resolved", atMs: 2_600, payload: r7Decision("accepted") },
			{ kind: "requested", atMs: 3_000, payload: r7Request({ turnId: "u" }) },
			{ kind: "resolved", atMs: 3_100, payload: r7Decision("accepted", { turnId: "u" }) },
		]);
		expect(r.interpretation.acceptanceWitnesses.map((w) => w.disposition)).not.toContain("established");
		expect(r.interpretation.acceptanceWitnesses.map((w) => w.attribution)).toEqual(["none", "none"]);
		expect(r.interpretation.state).toBe("incomplete");
	});

	it("a lone request no writer could have written is listed at session level and makes the history incomplete", () => {
		const { r, gaps } = r7Read([
			{ kind: "requested", atMs: 2_500, payload: r7Request({ approvalKind: "file-change" }) },
		]);
		expect(r.requests).toMatchObject([{ attribution: "session", resolution: "none-recorded" }]);
		expect(r.interpretation.state).toBe("incomplete");
		expect(gaps).toContain("native-evidence-semantically-incomplete");
	});

	it("an unresolved claim on a this-turn request keeps the request's attribution on the row and none of its own", () => {
		const { r } = r7Read([
			{ kind: "requested", atMs: 2_500, payload: r7Request() },
			{ kind: "resolved", atMs: 3_000, payload: r7Decision("accepted") },
			{ kind: "resolved", atMs: 3_100, payload: r7Decision("declined") },
		]);
		expect(r.requests).toMatchObject([{ attribution: "this-turn", resolution: "disputed", acceptanceClaimed: true }]);
		expect(r.interpretation.acceptanceWitnesses).toMatchObject([
			{ disposition: "disputed", row: 0, attribution: "none" },
		]);
		expect(r.interpretation.acceptanceWitnesses[0]?.reasons).toContain("outcome-conflict");
	});
});

describe("REVIEW-PILOT-001B-R7: the operator's reading of the adverse histories, through the CLI", () => {
	const q = (instanceId: string, turnId: string) => r7Request({ instanceId, turnId });
	const decision = (instanceId: string, turnId: string, ...a: Parameters<typeof r7Decision>) => ({
		...r7Decision(...a),
		instanceId,
		...(a[1]?.turnId === undefined ? { turnId } : {}),
	});

	it("a backdated acceptance beside a refusal is kept and said; the refusal is not the request's settled outcome", async () => {
		const { f, turnId, instanceId } = await dispatchedAndClosed();
		const end = await afterRunNow(f);
		const auth = DevelopAdapterAuthorizationsStoreV0.forRoot(f.root).read(f.attemptId).authorization;
		if (auth.state !== "present") throw new Error("missing authorisation");
		appendNative(f.root, "codex.reviewer", [
			{ kind: "requested", atMs: end - 1, payload: q(instanceId, turnId) },
			{ kind: "resolved", atMs: end - 1, payload: decision(instanceId, turnId, "declined") },
			{
				kind: "resolved",
				atMs: auth.record.recordedAtMs - 5,
				payload: decision(instanceId, turnId, "accepted", { turnId: "other-turn" }),
			},
		]);
		const words = evidenceWords(f.root, f.attemptId);
		expect(words).toMatch(
			/\[claims\] +1 acceptance claim\(s\): 0 established, [01] disputed, [01] unreadable, [01] uncertain, 0 excluded/,
		);
		expect(words).not.toMatch(/\d+ policy-refused/);
		expect(words).toMatch(/HISTORY INCOMPLETE/);
		const ev = readEndoAdapterDispatchEvidenceV0(f.root, f.attemptId);
		expect(ev.gaps).toContain("native-escalation-accepted");
		expect(ev.nativeEscalation.interpretation.acceptanceWitnesses).toMatchObject([
			{ attribution: "none", exclusion: null },
		]);
	});

	it("an acceptance without its session thread, answering an earlier request, is kept and said", async () => {
		const { f, turnId, instanceId } = await dispatchedAndClosed();
		const end = await afterRunNow(f);
		const auth = DevelopAdapterAuthorizationsStoreV0.forRoot(f.root).read(f.attemptId).authorization;
		if (auth.state !== "present") throw new Error("missing authorisation");
		appendNative(f.root, "codex.reviewer", [
			{ kind: "requested", atMs: auth.record.recordedAtMs - 5, payload: q(instanceId, turnId) },
			{
				kind: "resolved",
				atMs: end + 1,
				payload: decision(instanceId, turnId, "accepted", {}, ["threadId", "requestThreadId"]),
				eventThreadId: null,
			},
		]);
		const words = evidenceWords(f.root, f.attemptId);
		expect(words).toMatch(
			/\[claims\] +1 acceptance claim\(s\): 0 established, \d disputed, \d unreadable, \d uncertain, 0 excluded/,
		);
		expect(words).not.toMatch(/EXCLUDED \(1 earlier-exchange\)/);
	});
});

describe("REVIEW-PILOT-001B-R7: the reader's method table is the parser's", () => {
	it("every method the reader knows maps to the kind the parser records for it, and any other method to unknown", () => {
		const kindOf = (method: string) =>
			parseCodexServerRequestV0({
				request: { instanceId: "i", id: 1, method, params: { threadId: FAKE_THREAD, turnId: "t" } },
				source: "codex-live",
				sessionKey: "k",
			}).approvalKind;
		expect([...CODEX_NATIVE_APPROVAL_METHOD_KINDS_V0.keys()]).toHaveLength(5);
		for (const [method, kind] of CODEX_NATIVE_APPROVAL_METHOD_KINDS_V0) expect(kindOf(method), method).toBe(kind);
		for (const method of ["item/commandExecution/requestapproval", "item/other/requestApproval", ""])
			expect(kindOf(method), method).toBe("unknown");
		// The kinds are distinct: no two methods claim one kind.
		expect(new Set(CODEX_NATIVE_APPROVAL_METHOD_KINDS_V0.values()).size).toBe(5);
	});
});

// 001B-R7 mutation controls R7-M04, M19 and M27. The assessment is a module with its own contract. Through the reader these three
// are masked by other stages: the store refuses a second record of an event id in one stream, and a duplicate across streams or an
// unverified record makes the read incomplete (`incomplete-coverage`). So they are checked here, on the assessment itself.
describe("REVIEW-PILOT-001B-R7: the assessment's own stages, called directly", () => {
	const at = (ms: number) => new Date(ms).toISOString();
	const record = (
		kind: "requested" | "resolved",
		payload: SyntheticNativeV0["payload"],
		atMs: number,
		live: number,
		o: { verified?: boolean; position?: number } = {},
	): EndoNativeApprovalRecordV0 => ({
		event: buildCodexCanonicalEventV0({
			context: {
				attachment: "codex.reviewer",
				instanceId: "a",
				threadId: FAKE_THREAD,
				nextSequence: () => live,
				nextLive: () => live,
				now: () => at(atMs),
			},
			kind: kind === "requested" ? "codex.native-approval-requested" : "codex.native-approval-resolved",
			source: kind === "requested" ? "runtime-fact" : "authority-decision",
			payload,
			turnId: typeof payload.turnId === "string" ? payload.turnId : null,
		}),
		verified: o.verified ?? true,
		stream: "attachment",
		position: o.position ?? live,
	});
	// 001B-R8 (R7-2): the context carries the authorised session itself, which the assessment validates; not a thread derived from it.
	const assess = (
		records: EndoNativeApprovalRecordV0[],
		session: { source: string; sessionKey: string } | null = BOUND,
	) =>
		assessEndoNativeApprovalRecordsV0(records, {
			instanceId: "a",
			turnId: "t",
			session,
			fromMs: 2_000,
			toMs: 4_000,
			complete: true,
		});

	it("control: a written exchange in the window, verified and in distinct slots, is established", () => {
		const [, d] = assess([
			record("requested", r7Request(), 2_500, 1),
			record("resolved", r7Decision("accepted"), 3_000, 2),
		]);
		expect(d).toMatchObject({ disposition: "established", request: 0, attribution: "this-turn", reasons: [] });
	});

	it("an unverified decision, even where coverage is said to be complete, is not established (metadata-or-provenance)", () => {
		const [q, d] = assess([
			record("requested", r7Request(), 2_500, 1),
			record("resolved", r7Decision("accepted"), 3_000, 2, { verified: false }),
		]);
		expect(d).toMatchObject({ disposition: "unreadable", valid: false, attribution: "none", request: null });
		expect(d?.reasons).toContain("metadata-or-provenance");
		expect(q?.reasons).toContain("metadata-or-provenance");
	});

	it("two records in one slot, with different event ids, are neither one's own: not established", () => {
		const [, d, e] = assess([
			record("requested", r7Request(), 2_500, 1),
			record("resolved", r7Decision("accepted"), 3_000, 2, { position: 5 }),
			record("resolved", r7Decision("accepted"), 3_000, 3, { position: 5 }),
		]);
		for (const x of [d, e]) {
			expect(x).toMatchObject({ disposition: "unreadable", valid: false, attribution: "none" });
			expect(x?.reasons).toContain("metadata-or-provenance");
		}
	});

	it("an exchange wholly before the window is excluded as recorded before it, and only so", () => {
		const [, d] = assess([
			record("requested", r7Request(), 1_500, 1),
			record("resolved", r7Decision("accepted"), 1_800, 2),
		]);
		expect(d).toMatchObject({ disposition: "excluded", proofs: ["recorded-before-window"], attribution: "none" });
	});

	it("a decision in the window answering a request before it is excluded as an earlier exchange, and only so", () => {
		const [, d] = assess([
			record("requested", r7Request(), 1_500, 1),
			record("resolved", r7Decision("accepted"), 2_500, 2),
		]);
		expect(d).toMatchObject({ disposition: "excluded", proofs: ["earlier-exchange"], attribution: "none" });
	});

	// 001B-R8 (R7-2): the session is part of the context. Invalid, it supports no definitive conclusion and owns nothing; a valid one
	// naming no thread (a launch key, a hash-form coordinate) still supports conclusions, at session level.
	const INVALID_SESSIONS: readonly [string, { source: string; sessionKey: string } | null][] = [
		["no session", null],
		[
			"a persistent key outside the session grammar",
			{ source: "codex-live", sessionKey: "codex-live:persistent:foreign" },
		],
		["an empty launch suffix", { source: "codex-live", sessionKey: "codex-live:launch:" }],
		["another source", { source: "pi-live", sessionKey: BOUND.sessionKey }],
		["a key of another source", { source: "codex-live", sessionKey: "pi-live:launch:x" }],
		[
			"a persistent coordinate over 200 characters",
			{ source: "codex-live", sessionKey: `codex-live:persistent:endo.session.codex.${"x".repeat(201)}` },
		],
		[
			"a launch key with a control character",
			{ source: "codex-live", sessionKey: `codex-live:launch:a${String.fromCharCode(10)}b` },
		],
		["a launch key over 512 units", { source: "codex-live", sessionKey: `codex-live:launch:${"x".repeat(500)}` }],
	];
	for (const [label, session] of INVALID_SESSIONS)
		it(`an invalid authorised session (${label}) establishes nothing, excludes nothing and owns nothing`, () => {
			expect(endoCodexAuthorisedSessionV0(session).valid, label).toBe(false);
			for (const [qAt, dAt] of [
				[2_500, 3_000],
				[1_500, 2_500],
				[1_500, 1_800],
			] as const) {
				const [q, d] = assess(
					[record("requested", r7Request(), qAt, 1), record("resolved", r7Decision("accepted"), dAt, 2)],
					session,
				);
				expect(d, `${label} ${qAt}`).toMatchObject({
					disposition: "uncertain",
					proofs: [],
					attribution: "none",
					request: null,
				});
				expect(d?.reasons, `${label} ${qAt}`).toContain("invalid-context");
				expect(q?.attribution, `${label} ${qAt}`).toBe("session");
			}
		});

	for (const [label, session] of [
		["a launch key", { source: "codex-live", sessionKey: "codex-live:launch:legitimate" }],
		[
			"a hash-form persistent coordinate",
			{ source: "codex-live", sessionKey: `codex-live:persistent:${codexEndoSessionIdV0("thread:source")}` },
		],
	] as const)
		it(`control: a valid session naming no thread (${label}) supports conclusions at session level`, () => {
			expect(endoCodexAuthorisedSessionV0(session)).toEqual({ valid: true, thread: null });
			const [, d] = assess(
				[record("requested", r7Request(), 2_500, 1), record("resolved", r7Decision("accepted"), 3_000, 2)],
				session,
			);
			expect(d).toMatchObject({ disposition: "established", attribution: "session", reasons: [] });
			const [, e] = assess(
				[record("requested", r7Request(), 1_500, 1), record("resolved", r7Decision("accepted"), 2_500, 2)],
				session,
			);
			expect(e).toMatchObject({ disposition: "excluded", proofs: ["earlier-exchange"] });
		});

	it("the authorised session's owner is the raw thread its persistent coordinate names exactly", () => {
		expect(endoCodexAuthorisedSessionV0(BOUND)).toEqual({ valid: true, thread: FAKE_THREAD });
	});

	// 001B-R8 mutation controls R8-P04 and P11.
	it("a dispatched turn over 256 units is no turn: a later exchange of another turn is kept, not proven unrelated (R8-P04)", () => {
		const late = (turnId: string) => [
			record("requested", r7Request({ turnId }), 4_500, 1),
			record("resolved", r7Decision("accepted", { turnId }), 4_600, 2),
		];
		const ctx = (turnId: string) => ({
			instanceId: "a",
			turnId,
			session: BOUND,
			fromMs: 2_000,
			toMs: 4_000,
			complete: true,
		});
		const [, kept] = assessEndoNativeApprovalRecordsV0(late("u"), ctx("Z".repeat(257)));
		expect(kept).toMatchObject({ disposition: "uncertain", proofs: [], attribution: "none" });
		// Control: a dispatched turn kept exactly proves the same exchange unrelated.
		const [, excluded] = assessEndoNativeApprovalRecordsV0(late("u"), ctx("Z".repeat(256)));
		expect(excluded).toMatchObject({ disposition: "excluded", proofs: ["proven-unrelated"] });
	});

	it("a record naming another session is a session conflict whatever the session's validity, as the contract reads it (R8-P11)", () => {
		const invalid = { source: "pi-live", sessionKey: BOUND.sessionKey };
		expect(endoCodexAuthorisedSessionV0(invalid)).toEqual({ valid: false, thread: FAKE_THREAD });
		const other = {
			threadId: "019a0000-0000-7000-8000-0000000000ff",
			requestThreadId: "019a0000-0000-7000-8000-0000000000ff",
		};
		for (const session of [invalid, BOUND]) {
			const [, d] = assess(
				[
					record("requested", r7Request(other), 2_500, 1),
					record("resolved", r7Decision("accepted", other), 3_000, 2),
				],
				session,
			);
			expect(d?.reasons, session.source).toContain("session-conflict");
			expect(d?.disposition, session.source).not.toBe("established");
		}
	});
});

// ---- 001B-R8: Astra's R7 acceptance audit (R7-1, R7-2, R7-3) ---------------------------------------------------------------------
//
// Each finding through the production evidence CLI, on a closed synthetic reviewer dispatch, with the controls that must stand. A lone
// surrogate and a supplementary character are built from code points, so no escape sequence sits in this file.

const R8_LONE_HIGH = String.fromCharCode(0xd800);
const R8_LONE_LOW = String.fromCharCode(0xdc00);
const R8_SUPPLEMENTARY = String.fromCodePoint(0x1f600);

async function r8Dispatched() {
	const { f, turnId, instanceId } = await dispatchedAndClosed();
	const end = await afterRunNow(f);
	const store = DevelopAdapterAuthorizationsStoreV0.forRoot(f.root);
	const auth = store.read(f.attemptId).authorization;
	if (auth.state !== "present") throw new Error("missing authorisation");
	const { proposesBroadening, ...shared } = nativeRequest({ instanceId, turnId, requestId: "codex-req:number:42:1" });
	return { f, end, early: auth.record.recordedAtMs - 5, store, shared, proposesBroadening };
}
type R8FixtureV0 = Awaited<ReturnType<typeof r8Dispatched>>;
const r8Request = (x: R8FixtureV0, o: SyntheticNativeV0["payload"] = {}): SyntheticNativeV0["payload"] => ({
	...x.shared,
	proposesBroadening: x.proposesBroadening,
	...o,
});
const r8Accept = (
	x: R8FixtureV0,
	o: SyntheticNativeV0["payload"] = {},
	reply: "sent" | "not-sent" = "sent",
): SyntheticNativeV0["payload"] => ({ ...nativeResolution(x.shared, { resolution: "accepted", reply }), ...o });
const r8Refuse = (x: R8FixtureV0, reply: "sent" | "not-sent"): SyntheticNativeV0["payload"] =>
	nativeResolution(x.shared, { resolution: "declined", code: "reviewer-session-refused", reply });
/** The authorisation's own files carrying another session key, as a damaged or foreign file would. */
function r8SessionKey(x: R8FixtureV0, key: string, files: readonly ("authorized" | "outcome")[]): void {
	for (const suffix of files) {
		const file = join(x.store.directory, `${x.f.attemptId}.${suffix}.json`);
		const o = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
		o.sessionKey = key;
		rmSync(file);
		writeFileSync(file, JSON.stringify(o));
	}
}
/** The operator's reading (`endo assign evidence`) and the evidence it states, which must be the same. */
function r8Read(x: R8FixtureV0) {
	const out = spawnSync(
		process.execPath,
		[CLI, "assign", "evidence", "--root", x.f.root, "--attempt", x.f.attemptId],
		{
			encoding: "utf8",
			timeout: 60_000,
			maxBuffer: 16_000_000,
		},
	);
	expect(out.status, out.stderr).toBe(0);
	const evidence = readEndoAdapterDispatchEvidenceV0(x.f.root, x.f.attemptId);
	const printed = JSON.parse(out.stdout) as { evidence: typeof evidence };
	expect(printed.evidence.nativeEscalation.interpretation.acceptanceWitnesses).toEqual(
		evidence.nativeEscalation.interpretation.acceptanceWitnesses,
	);
	return { native: evidence.nativeEscalation, gaps: evidence.gaps, words: out.stderr };
}
/** One acceptance claim, kept unresolved and said: never excluded, never established, no decision attribution. */
function r8Unresolved(o: ReturnType<typeof r8Read>, label: string) {
	const [w, ...more] = o.native.interpretation.acceptanceWitnesses;
	expect(more, label).toEqual([]);
	expect(["disputed", "unreadable", "uncertain"], `${label}: ${JSON.stringify(w)}`).toContain(w?.disposition);
	expect(w?.exclusion, label).toBeNull();
	expect(w?.attribution, label).toBe("none");
	expect(
		o.native.requests.filter((q) => q.resolution === "operator-accepted"),
		label,
	).toEqual([]);
	expect(o.gaps, label).toContain("native-escalation-accepted");
	expect(o.words, label).toMatch(/HISTORY INCOMPLETE/);
	expect(o.words, label).not.toMatch(/acceptance record\(s\) EXCLUDED/);
	return w;
}

describe("REVIEW-PILOT-001B-R8 R7-1: a malformed opaque request id neither joins nor disappears", () => {
	it("a malformed companion request beside the one answered: the acceptance is disputed, never excluded (Astra: companion)", async () => {
		const x = await r8Dispatched();
		appendNative(x.f.root, "codex.reviewer", [
			{ kind: "requested", atMs: x.early, payload: r8Request(x) },
			{ kind: "requested", atMs: x.early, payload: r8Request(x, { requestId: R8_LONE_HIGH }) },
			{ kind: "resolved", atMs: x.end, payload: r8Accept(x) },
		]);
		const w = r8Unresolved(r8Read(x), "companion");
		expect(w?.disposition).toBe("disputed");
		expect(w?.reasons).toEqual(expect.arrayContaining(["writer-shape", "ambiguous-request", "identity-conflict"]));
	});

	for (const [label, at] of [
		["before the window", "early"],
		["in the window", "end"],
	] as const)
		it(`an exchange whose request id is a lone surrogate, ${label}: unreadable, neither excluded nor established (Astra: bare)`, async () => {
			const x = await r8Dispatched();
			const id = { requestId: R8_LONE_HIGH };
			appendNative(x.f.root, "codex.reviewer", [
				{ kind: "requested", atMs: x[at], payload: r8Request(x, id) },
				{ kind: "resolved", atMs: x.end, payload: r8Accept(x, id) },
			]);
			const w = r8Unresolved(r8Read(x), label);
			expect(w?.disposition).toBe("unreadable");
			expect(w?.reasons).toContain("writer-shape");
		});

	for (const [label, requestId] of [
		["a lone surrogate inside the RPC string encoding", `codex-req:string:${R8_LONE_HIGH}`],
		["a supplementary character", `x${R8_SUPPLEMENTARY}`],
		["a supplementary character inside the RPC string encoding", `codex-req:string:${R8_SUPPLEMENTARY}`],
	] as const)
		it(`control: an earlier exchange whose request id is ${label} is still excluded`, async () => {
			const x = await r8Dispatched();
			appendNative(x.f.root, "codex.reviewer", [
				{ kind: "requested", atMs: x.early, payload: r8Request(x, { requestId }) },
				{ kind: "resolved", atMs: x.end, payload: r8Accept(x, { requestId }) },
			]);
			const o = r8Read(x);
			expect(o.native.interpretation.acceptanceWitnesses).toMatchObject([
				{ disposition: "excluded", exclusion: "earlier-exchange", attribution: "none" },
			]);
			expect(o.words).toMatch(/1 acceptance record\(s\) EXCLUDED \(1 earlier-exchange\)/);
		});

	it("one opaque rule for every identity: a lone surrogate names nothing; inside the RPC string encoding it is the id the client sent", () => {
		for (const bad of [R8_LONE_HIGH, R8_LONE_LOW, `a${R8_LONE_HIGH}b`, `${R8_SUPPLEMENTARY}${R8_LONE_LOW}`]) {
			expect(codexExactIdentityV0(bad), JSON.stringify(bad)).toEqual({ value: null, lossy: true });
			expect(codexRequestIdIdentityV0(bad), JSON.stringify(bad)).toBeNull();
		}
		expect(codexExactIdentityV0(`a${R8_SUPPLEMENTARY}`)).toEqual({ value: `a${R8_SUPPLEMENTARY}`, lossy: false });
		expect(codexRequestIdIdentityV0(`codex-req:string:${R8_LONE_LOW}:3`)).toBe(`codex-req:string:${R8_LONE_LOW}:3`);
	});
});

describe("REVIEW-PILOT-001B-R8 R7-2: an invalid authorised session supports no definitive conclusion", () => {
	for (const [label, key, files] of [
		[
			"a foreign persistent key on the authorisation alone (Astra: authOnly)",
			"codex-live:persistent:foreign",
			["authorized"],
		],
		[
			"a foreign persistent key on authorisation and outcome (Astra: auth)",
			"codex-live:persistent:foreign",
			["authorized", "outcome"],
		],
		["an empty launch suffix (Astra: badLaunch)", "codex-live:launch:", ["authorized", "outcome"]],
	] as const)
		for (const [placed, at] of [
			["an earlier exchange", "early"],
			["an exchange in the window", "end"],
		] as const)
			it(`${label}: ${placed} is neither excluded nor established`, async () => {
				const x = await r8Dispatched();
				r8SessionKey(x, key, files);
				appendNative(x.f.root, "codex.reviewer", [
					{ kind: "requested", atMs: x[at], payload: r8Request(x) },
					{ kind: "resolved", atMs: x.end, payload: r8Accept(x) },
				]);
				const o = r8Read(x);
				const w = r8Unresolved(o, `${label}, ${placed}`);
				expect(w?.disposition).toBe("uncertain");
				expect(w?.reasons).toContain("invalid-context");
				expect(o.native.requests.map((q) => q.attribution)).not.toContain("this-turn");
				expect(o.native.requests.map((q) => q.thread)).not.toContain("owned");
			});

	it("control: a well-formed launch session, which names no thread, still excludes an earlier exchange", async () => {
		const x = await r8Dispatched();
		r8SessionKey(x, "codex-live:launch:legitimate", ["authorized", "outcome"]);
		appendNative(x.f.root, "codex.reviewer", [
			{ kind: "requested", atMs: x.early, payload: r8Request(x) },
			{ kind: "resolved", atMs: x.end, payload: r8Accept(x) },
		]);
		expect(r8Read(x).native.interpretation.acceptanceWitnesses).toMatchObject([
			{ disposition: "excluded", exclusion: "earlier-exchange" },
		]);
	});

	it("control: under a well-formed launch session an exchange in the window is established, at session level", async () => {
		const x = await r8Dispatched();
		r8SessionKey(x, "codex-live:launch:legitimate", ["authorized", "outcome"]);
		appendNative(x.f.root, "codex.reviewer", [
			{ kind: "requested", atMs: x.end, payload: r8Request(x) },
			{ kind: "resolved", atMs: x.end, payload: r8Accept(x) },
		]);
		const o = r8Read(x);
		expect(o.native.requests).toMatchObject([
			{ resolution: "operator-accepted", attribution: "session", thread: "unbound" },
		]);
		expect(o.native.interpretation.acceptanceWitnesses).toMatchObject([
			{ disposition: "established", attribution: "session" },
		]);
	});

	it("control: an outcome turn over 256 units starts no known turn, and a late claim stays uncertain", async () => {
		const x = await r8Dispatched();
		const file = join(x.store.directory, `${x.f.attemptId}.outcome.json`);
		const o = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
		o.turnId = "Z".repeat(257);
		rmSync(file);
		writeFileSync(file, JSON.stringify(o));
		appendNative(x.f.root, "codex.reviewer", [{ kind: "resolved", atMs: x.end + 1, payload: r8Accept(x) }]);
		expect(r8Unresolved(r8Read(x), "long turn")?.disposition).toBe("uncertain");
	});
});

describe("REVIEW-PILOT-001B-R8 R7-3: the operator is told a decision was made only when one is established", () => {
	for (const [label, events, resolution, disposition] of [
		[
			"an acceptance with a scope no writer writes",
			(x: R8FixtureV0): SyntheticNativeV0[] => [
				{ kind: "requested", atMs: x.end, payload: r8Request(x) },
				{ kind: "resolved", atMs: x.end, payload: r8Accept(x, { scope: "invalid" }, "not-sent") },
			],
			"decision-unreadable",
			"unreadable",
		],
		[
			"an acceptance recorded before its request's time",
			(x: R8FixtureV0): SyntheticNativeV0[] => [
				{ kind: "requested", atMs: x.end, payload: r8Request(x) },
				{ kind: "resolved", atMs: x.end - 1, payload: r8Accept(x, {}, "not-sent") },
			],
			"uncertain",
			"uncertain",
		],
		[
			"an acceptance and a refusal of one request",
			(x: R8FixtureV0): SyntheticNativeV0[] => [
				{ kind: "requested", atMs: x.end, payload: r8Request(x) },
				{ kind: "resolved", atMs: x.end, payload: r8Accept(x, {}, "not-sent") },
				{ kind: "resolved", atMs: x.end, payload: r8Refuse(x, "not-sent") },
			],
			"disputed",
			"disputed",
		],
	] as const)
		it(`${label}, its reply recorded as not sent: a recorded field, not a decision made (Astra)`, async () => {
			const x = await r8Dispatched();
			appendNative(x.f.root, "codex.reviewer", events(x));
			const o = r8Read(x);
			expect(o.native.requests).toMatchObject([{ resolution, attribution: "this-turn", reply: "not-sent" }]);
			expect(o.native.interpretation.acceptanceWitnesses).toMatchObject([{ disposition, attribution: "none" }]);
			expect(o.words).not.toMatch(/the decision was made/);
			expect(o.words).not.toMatch(/REPLY NOT SENT/);
			expect(o.words).toMatch(
				/1 request\(s\) whose decision is UNSETTLED record a reply not sent \(a recorded field: no decision is established\)/,
			);
		});

	it("control: an established acceptance whose reply was not sent is said as a decision made, Codex not told", async () => {
		const x = await r8Dispatched();
		appendNative(x.f.root, "codex.reviewer", [
			{ kind: "requested", atMs: x.end, payload: r8Request(x) },
			{ kind: "resolved", atMs: x.end, payload: r8Accept(x, {}, "not-sent") },
		]);
		const o = r8Read(x);
		expect(o.native.requests).toMatchObject([{ resolution: "operator-accepted", reply: "not-sent" }]);
		expect(o.words).toMatch(/1 REPLY NOT SENT \(the decision was made, Codex was not told\)/);
		expect(o.words).not.toMatch(/UNSETTLED/);
	});
});

describe("REVIEW-PILOT-001B-R8: the same acceptance on each side of a migration reaches the provenance stage through the reader", () => {
	// Astra's R7 audit: R7's docs said a duplicate event id across the streams always makes the read incomplete. An identical record
	// (same id, same data) on each side leaves the stream `read`; only the unique-id requirement (metadata-or-provenance) keeps it.
	it("both copies unreadable, neither established (Astra: dup)", async () => {
		const x = await r8Dispatched();
		appendNative(x.f.root, "codex.reviewer", [
			{ kind: "requested", atMs: x.end, payload: r8Request(x) },
			{ kind: "resolved", atMs: x.end, payload: r8Accept(x) },
		]);
		expect(migrateEndoEventStoreV0(x.f.root, true).state.state).toBe("mixed");
		syntheticLive -= 1;
		appendNative(x.f.root, "codex.reviewer", [{ kind: "resolved", atMs: x.end, payload: r8Accept(x) }]);
		const o = r8Read(x);
		expect(o.native.stream).toBe("read");
		const ws = o.native.interpretation.acceptanceWitnesses;
		expect(ws.map((w) => [w.disposition, w.occurrence.stream, w.attribution])).toEqual([
			["unreadable", "legacy", "none"],
			["unreadable", "attachment", "none"],
		]);
		for (const w of ws) expect(w.reasons).toContain("metadata-or-provenance");
		expect(o.native.requests.filter((q) => q.resolution === "operator-accepted")).toEqual([]);
	});
});

describe("REVIEW-PILOT-001B-R8: the reader under a session that names a thread but is not valid (mutation controls R8-P12, P13)", () => {
	// The authorisation's key is a well-formed persistent coordinate of the fake thread; its source is not Codex's live source.
	const read = (items: SyntheticNativeV0[]) => {
		const root = migratedStore();
		appendNative(root, "codex.reviewer", items);
		return readEndoNativeEscalationRequestsV0({
			root,
			attachmentId: "codex.reviewer",
			instanceId: "a",
			turnId: "t",
			session: { source: "pi-live", sessionKey: BOUND.sessionKey },
			fromMs: 2_000,
			toMs: 4_000,
		});
	};

	it("nothing is owned: a request of the thread the key names is unbound (R8-P12)", () => {
		const r = read([
			{ kind: "requested", atMs: 2_500, payload: r7Request() },
			{ kind: "resolved", atMs: 3_000, payload: r7Decision("accepted") },
		]);
		expect(r.requests).toMatchObject([{ thread: "unbound", attribution: "session" }]);
		expect(r.interpretation.acceptanceWitnesses).toMatchObject([{ disposition: "uncertain", attribution: "none" }]);
		expect(r.interpretation.acceptanceWitnesses[0]?.reasons).toContain("invalid-context");
	});

	it("no later request is bound to the outcome's turn, so none is listed as this turn's (R8-P13)", () => {
		const r = read([
			{ kind: "requested", atMs: 4_500, payload: r7Request() },
			{ kind: "resolved", atMs: 4_600, payload: r7Decision("accepted") },
		]);
		expect(r.requests).toEqual([]);
		expect(r.beyondWindow.listedThisTurn).toBe(0);
		expect(r.interpretation.acceptanceWitnesses).toMatchObject([
			{ disposition: "uncertain", exclusion: null, attribution: "none" },
		]);
	});
});
