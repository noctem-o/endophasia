// REVIEW-PILOT-001A: controller-observed Git evidence around governed reviewer dispatch, and what it does NOT establish.
//
// Real: Git and the hardened state reader, the governed dispatcher and every store, and the Codex adapter talking to a real child process
// (the fake App Server, tests/fixtures/fake-codex-app-server.mjs), which really writes into the worktree in the `reviewer-*` scenarios.
// Scripted: only the operator's approval (`approve`). Nothing here is an operating-system boundary, and no test claims one: the fake
// reports a read-only sandbox and writes anyway, because nothing confines it.

import { spawnSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	renameSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { runCodexLocalProtocolCheckV0 } from "../adapters/codex/checks.ts";
import { CodexDevelopAdapterV0 } from "../adapters/codex/develop-adapter.ts";
import {
	dispatchEndoAssignmentAttemptV0,
	type EndoAssignmentDispatchOptionsV0,
} from "../adapters/develop/assignment-dispatch.ts";
import { DevelopCoordinationGitV0 } from "../adapters/develop/coordination.ts";
import {
	type EndoDispatchObserverV0,
	readEndoAdapterDispatchEvidenceV0,
	recordEndoAdapterObservationV0,
	recordEndoAfterRunObservationV0,
} from "../adapters/develop/dispatch-observations.ts";
import {
	endoCodexReadOnlyObserverV0,
	endoTerminalDispatchObserverV0,
	endoTerminalDispatchReportV0,
} from "../cli/assignment-dispatch-terminal.ts";
import { endoAdapterSessionKeyV0 } from "../protocol/develop-adapter.ts";
import {
	type EndoDevelopAdapterObservationV0,
	validateEndoDevelopAdapterObservationV0,
} from "../protocol/develop-adapter-observation.ts";
import { validateEndoDevelopAdvisoryReviewV0 } from "../protocol/develop-coordination-reviews.ts";
import { type EndoObservedStateV0, endoObservedStateDigestTextV0 } from "../protocol/develop-observations.ts";
import { sha256HexV0 } from "../runtime/contracts/canonical-json.ts";
import { DevelopAttemptsServiceV0 } from "../runtime/contracts/develop-attempts.ts";
import { takeEndoStateObservationV0 } from "../runtime/contracts/develop-observations.ts";
import { DevelopAdapterAuthorizationsStoreV0 } from "../storage/develop-adapter-authorizations.ts";
import { DevelopAdapterObservationsStoreV0 } from "../storage/develop-adapter-observations.ts";
import { DevelopAttemptsStoreV0 } from "../storage/develop-attempts.ts";
import { DevelopCoordinationStoreV0 } from "../storage/develop-coordination.ts";
import { DevelopCoordinationReviewsStoreV0 } from "../storage/develop-coordination-reviews.ts";
import { DevelopReceiptsStoreV0 } from "../storage/develop-receipts.ts";
import { DevelopTasksStoreV0 } from "../storage/develop-tasks.ts";

const FAKE_CODEX = fileURLToPath(new URL("./fixtures/fake-codex-app-server.mjs", import.meta.url));
const haveGit = spawnSync("git", ["--version"]).status === 0;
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

function repoAt(path: string, text: string): void {
	mkdirSync(path);
	git(path, "init", "-q");
	writeFileSync(join(path, "README.md"), text);
	git(path, "add", ".");
	git(path, "commit", "-q", "-m", "init");
}

interface ReviewerFixtureOptionsV0 {
	scenario?: string;
	accessIntent?: "read-only-intended" | "read-write-intended";
	sandboxMode?: "read-only" | "workspace-write";
	extraEnv?: Record<string, string>;
	/** REVIEW-PILOT-001B: a read-only reviewer is dispatched only from a session that refuses native escalation (default `refused`;
	 * a builder's default is `operator`, an ordinary session). */
	nativeEscalation?: "operator" | "refused";
	/** R2: a builder (read-write, no target candidate) instead of a reviewer. */
	builder?: boolean;
	/** R2: the assignment works in a registered sibling worktree of the repository (the session is opened there). */
	sibling?: boolean;
}

/** A store, a repository with one declared candidate at HEAD, and a Codex reviewer assignment pinned to it, bound and linked. */
async function reviewerFixture(opts: ReviewerFixtureOptionsV0 = {}) {
	const base = realpathSync(mkdtempSync(join(tmpdir(), "endo-review-pilot-001a-")));
	cleanups.push(() => rmSync(base, { recursive: true, force: true }));
	const root = join(base, "store");
	const repo = join(base, "repo");
	mkdirSync(root);
	repoAt(repo, "candidate\n");
	const tasks = new DevelopTasksStoreV0(root);
	const project = tasks.registerProject({ name: "demo", path: repo, observedGitRoot: repo });
	if (!project.ok) throw new Error(project.code);
	const task = tasks.createTask(project.value.id, { title: "t", description: "d" });
	if (!task.ok) throw new Error(task.code);
	const attempts = new DevelopAttemptsStoreV0(root);
	const prepared = new DevelopAttemptsServiceV0(tasks, attempts).prepare(project.value.id, task.value.id, {
		objective: "Review the candidate. Do not change any file.",
	});
	if (!prepared.ok) throw new Error(prepared.code);
	// R2: a registered sibling worktree, validated as the CLI validates it.
	let worktree = repo;
	let worktreeId: string | null = null;
	const coord = new DevelopCoordinationStoreV0(root);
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
		worktreeId = reg.value.worktreeId;
	}
	const env = {
		PATH: process.env.PATH ?? "",
		HOME: process.env.HOME ?? "",
		FAKE_CODEX_SCENARIO: "default",
		...opts.extraEnv,
	};
	const check = await runCodexLocalProtocolCheckV0({
		root,
		attachment: "codex.reviewer",
		executable: FAKE_CODEX,
		checkCwd: worktree,
		env,
	});
	const adapter = new CodexDevelopAdapterV0({
		root,
		attachmentId: "codex.reviewer",
		projectScope: worktree,
		executable: FAKE_CODEX,
		env: { ...env, FAKE_CODEX_SCENARIO: opts.scenario ?? "default" },
		sandboxMode: opts.sandboxMode ?? (opts.builder === true ? "workspace-write" : "read-only"),
		nativeEscalation: opts.nativeEscalation ?? (opts.builder === true ? "operator" : "refused"),
		fingerprint: check.fingerprint,
		capabilityState: check.capabilityState,
	});
	await adapter.open();
	cleanups.push(async () => {
		await adapter.close();
	});
	const commitSha = git(repo, "rev-parse", "HEAD");
	const treeSha = git(repo, "rev-parse", "HEAD^{tree}");
	const commonDir = realpathSync(join(repo, ".git"));
	const c1 = coord.declareCandidate({
		expectedFileRevision: worktreeId === null ? 0 : 1,
		projectId: project.value.id,
		taskId: task.value.id,
		candidate: { kind: "git-commit", commonDir, worktreePath: repo, commitSha, treeSha, attemptId: null },
	});
	if (!c1.ok) throw new Error(c1.code);
	const created = coord.createAssignment({
		expectedFileRevision: c1.file.revision,
		expectedTaskRevision: 0,
		projectId: project.value.id,
		taskId: task.value.id,
		participant:
			opts.builder === true
				? { participantId: "codex-builder", role: "builder", intendedHarnessFamily: "codex" }
				: { participantId: "codex-reviewer", role: "reviewer", intendedHarnessFamily: "codex" },
		workspace: {
			worktreePath: worktree,
			registration: worktreeId === null ? "project-path" : "registered-sibling",
			accessIntent: opts.accessIntent ?? (opts.builder === true ? "read-write-intended" : "read-only-intended"),
			pathHints: [],
			allowSharedWorktree: false,
		},
		targetCandidate: opts.builder === true ? null : { taskId: task.value.id, candidateId: c1.value.candidateId },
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
	const prepareAnother = (): string => {
		const p = new DevelopAttemptsServiceV0(tasks, attempts).prepare(project.value.id, task.value.id, {
			objective: "Another review attempt.",
		});
		if (!p.ok) throw new Error(p.code);
		const current = coord.read();
		if (!current.ok) throw new Error("coordination unreadable");
		const a = current.file.assignments.find((x) => x.assignmentId === linked.value.assignmentId);
		const l = coord.linkAttempt(linked.value.assignmentId, a?.revision ?? 0, p.value.id);
		if (!l.ok) throw new Error(l.code);
		return p.value.id;
	};
	return {
		base,
		root,
		repo,
		adapter,
		coord,
		tasks,
		projectId: project.value.id,
		taskId: task.value.id,
		assignmentId: linked.value.assignmentId,
		attemptId: prepared.value.id,
		candidateId: c1.value.candidateId,
		commitSha,
		treeSha,
		commonDir,
		prepareAnother,
		worktree,
		worktreeId,
	};
}

type Fixture = Awaited<ReturnType<typeof reviewerFixture>>;

/** The governed dispatcher, with the operator's approval scripted and everything else real. */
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

const afterRun = (f: Fixture, attemptId = f.attemptId) =>
	recordEndoAfterRunObservationV0({
		root: f.root,
		attemptId,
		observer: OBSERVER,
		trigger: "operator-command",
		harnessReported: "not-sampled",
	});

const pointOf = (e: ReturnType<typeof readEndoAdapterDispatchEvidenceV0>, point: string) =>
	e.controllerObserved.points.find((p) => p.point === point);

describe.skipIf(!haveGit)("REVIEW-PILOT-001A: controller-observed reviewer evidence", () => {
	it("a clean review: the worktree is observed at the candidate before and after, and read-only is still NOT shown as enforced", async () => {
		const f = await reviewerFixture();
		const out = await dispatch(f);
		expect(out).toMatchObject({
			status: "accepted",
			observations: { preTransport: "created", postTransport: "created" },
		});
		const recorded = await afterRun(f);
		expect(recorded.ok).toBe(true);
		const e = readEndoAdapterDispatchEvidenceV0(f.root, f.attemptId);
		expect(pointOf(e, "pre-transport")).toMatchObject({
			record: "recorded",
			binding: "matches",
			workspace: "matches",
			target: "at-candidate-clean",
			harnessReported: "read-only",
			trigger: "dispatch-committed",
			recordedBy: "controller",
		});
		expect(pointOf(e, "after-run")).toMatchObject({ recordedBy: "operator-cli", harnessReported: "not-sampled" });
		expect(e.controllerObserved.duringRun).toBe("no-difference-observed");
		expect(e.controllerObserved.duringTransport).toBe("no-difference-observed");
		// The six statements stay apart: nothing is promoted by a clean reading.
		expect(e.operatorDeclared).toMatchObject({ role: "reviewer", accessIntent: "read-only-intended" });
		expect(e.osEnforced.readOnly).toBe("not-established");
		expect(e.harnessReported.readOnly).toBe("reported-at-every-sample");
		expect(e.operatorAcceptance).toEqual({ taskStatus: "open", accepted: false });
		// Even a clean review leaves these: the run's end, the boundary and the decision are not established by any observation.
		expect(e.gaps).toEqual(["after-run-timing-not-established", "read-only-not-os-enforced", "not-accepted"]);
		expect(e.notEstablished.join(" ")).toMatch(/no operating-system boundary on writes was observed/);
		expect(e.notEstablished.join(" ")).toMatch(/a file written and removed/);
		// The terminal's report says what was recorded and that no boundary was observed.
		const words = endoTerminalDispatchReportV0(out, { assignmentId: f.assignmentId, attemptId: f.attemptId }).words;
		expect(words).toContain("No write boundary was observed");
		// The records are bound to the authorisation exactly.
		const auth = DevelopAdapterAuthorizationsStoreV0.forRoot(f.root).read(f.attemptId).authorization;
		const pre = DevelopAdapterObservationsStoreV0.forRoot(f.root).readPoint(f.attemptId, "pre-transport");
		if (auth.state !== "present" || pre.state !== "present") throw new Error("records missing");
		expect(pre.record).toMatchObject({
			authorizationId: auth.record.authorizationId,
			proposalDigest: auth.record.proposalDigest,
			assignmentRevision: auth.record.assignmentRevision,
			directory: f.repo,
			expectedCommonDir: f.commonDir,
			target: { kind: "git-commit", candidateId: f.candidateId, commitSha: f.commitSha, treeSha: f.treeSha },
			access: { declared: "read-only-intended", harnessReported: "read-only", osEnforced: "not-established" },
		});
	});

	it("C1/C2: a reviewer whose sandbox Codex REPORTS read-only writes a file anyway; only the observation shows it", async () => {
		const f = await reviewerFixture({ scenario: "reviewer-write" });
		const out = await dispatch(f);
		expect(out).toMatchObject({
			status: "accepted",
			observations: { preTransport: "created", postTransport: "created" },
		});
		// The write is real: the harness process put a file into the worktree it reported it could not write.
		expect(existsSync(join(f.repo, "REVIEWER-WROTE.md"))).toBe(true);
		expect(f.adapter.liveView().effectivePolicy?.sandbox).toMatchObject({ type: "readOnly" });
		expect((await afterRun(f)).ok).toBe(true);
		const e = readEndoAdapterDispatchEvidenceV0(f.root, f.attemptId);
		expect(e.controllerObserved.duringTransport).toBe("changed");
		expect(e.controllerObserved.duringRun).toBe("changed");
		expect(pointOf(e, "pre-transport")?.target).toBe("at-candidate-clean");
		expect(pointOf(e, "post-transport")?.target).toBe("at-candidate-with-changes");
		expect(e.harnessReported.readOnly).toBe("reported-at-every-sample");
		// The harness's report and the declared intent never become enforcement.
		expect(e.osEnforced.readOnly).toBe("not-established");
		expect(e.gaps).toContain("worktree-changed-after-dispatch");
		expect(e.gaps).toContain("read-only-not-os-enforced");
		const post = DevelopAdapterObservationsStoreV0.forRoot(f.root).readPoint(f.attemptId, "post-transport");
		if (post.state !== "present" || post.record.result.state !== "observed")
			throw new Error("no post-transport state");
		expect(post.record.result.changes.map((c) => [c.path, c.areas])).toEqual([["REVIEWER-WROTE.md", ["untracked"]]]);
	});

	it("C2: the harness's own report turning writable after approval is recorded as reported-writable, never as read-only", async () => {
		const f = await reviewerFixture();
		let writable = false;
		const out = await dispatch(f, {
			observeReadOnly: () => !writable,
			beforeTransportWrite: () => {
				writable = true;
			},
		});
		// 001B-R (F04): the read-only report the approval relied on is checked again after the Git read, so the send no longer goes
		// ahead; the record of what the harness reported is kept as before.
		expect(out.status).toBe("aborted-before-transport");
		const abort = DevelopAdapterAuthorizationsStoreV0.forRoot(f.root).read(f.attemptId).abort;
		expect(abort.state === "present" && abort.record.observedAssignmentState).toBe("access-changed");
		const e = readEndoAdapterDispatchEvidenceV0(f.root, f.attemptId);
		expect(pointOf(e, "pre-transport")?.harnessReported).toBe("writable");
		expect(e.harnessReported.readOnly).toBe("reported-writable");
		expect(e.gaps).toContain("harness-reported-writable");
	});

	it("C4: a HEAD moved after commitment, before the send, is observed: not at the candidate", async () => {
		const f = await reviewerFixture();
		const out = await dispatch(f, {
			beforeTransportWrite: () => {
				writeFileSync(join(f.repo, "MOVED.md"), "x\n");
				git(f.repo, "add", "MOVED.md");
				git(f.repo, "commit", "-q", "-m", "moved");
			},
		});
		// 001B-R (F04): the pre-transport observation now gates on a definite difference from the target: the send is aborted, and the
		// evidence still says the reviewer would not have been given the candidate.
		expect(out.status).toBe("aborted-before-transport");
		const abort = DevelopAdapterAuthorizationsStoreV0.forRoot(f.root).read(f.attemptId).abort;
		expect(abort.state === "present" && abort.record.observedAssignmentState).toBe("target-changed");
		const e = readEndoAdapterDispatchEvidenceV0(f.root, f.attemptId);
		expect(pointOf(e, "pre-transport")).toMatchObject({ target: "other-commit", workspace: "matches" });
		expect(e.gaps).toContain("pre-transport-not-at-candidate");
	});

	it("C4: a dirty checkout at the candidate when the send is made is observed as such", async () => {
		const f = await reviewerFixture();
		await dispatch(f, {
			beforeTransportWrite: () => {
				writeFileSync(join(f.repo, "README.md"), "edited under the reviewer\n");
			},
		});
		const e = readEndoAdapterDispatchEvidenceV0(f.root, f.attemptId);
		expect(pointOf(e, "pre-transport")?.target).toBe("at-candidate-with-changes");
		expect(e.gaps).toContain("pre-transport-not-at-candidate");
	});

	it("C6: a worktree path swapped for a symlink to another repository is observed as a different worktree", async () => {
		const f = await reviewerFixture();
		const elsewhere = join(f.base, "elsewhere");
		repoAt(elsewhere, "attacker's tree\n");
		await dispatch(f, {
			beforeTransportWrite: () => {
				renameSync(f.repo, join(f.base, "repo-moved"));
				symlinkSync(elsewhere, f.repo);
			},
		});
		const e = readEndoAdapterDispatchEvidenceV0(f.root, f.attemptId);
		const pre = pointOf(e, "pre-transport");
		expect(pre?.workspace).toBe("differs");
		expect(pre?.target).toBe("other-repository");
		expect(pre?.state).toMatchObject({ state: "observed", worktree: realpathSync(elsewhere) });
		expect(e.gaps).toContain("pre-transport-workspace-differs");
		// The after-run point, observed through the same name, is equally reported as another worktree.
		expect((await afterRun(f)).ok).toBe(true);
		expect(pointOf(readEndoAdapterDispatchEvidenceV0(f.root, f.attemptId), "after-run")?.workspace).toBe("differs");
	});

	it("C5: a candidate superseded while the review runs is reported; the records keep the candidate the reviewer was given", async () => {
		const f = await reviewerFixture();
		await dispatch(f);
		// The builder moves on: a new commit becomes the current candidate.
		const builderWt = join(f.base, "builder");
		git(f.repo, "worktree", "add", "-q", "--detach", builderWt);
		writeFileSync(join(builderWt, "v2.md"), "v2\n");
		git(builderWt, "add", "v2.md");
		git(builderWt, "commit", "-q", "-m", "v2");
		const read = f.coord.read();
		if (!read.ok) throw new Error("unreadable");
		const c2 = f.coord.declareCandidate({
			expectedFileRevision: read.file.revision,
			projectId: f.projectId,
			taskId: f.taskId,
			candidate: {
				kind: "git-commit",
				commonDir: f.commonDir,
				worktreePath: realpathSync(builderWt),
				commitSha: git(builderWt, "rev-parse", "HEAD"),
				treeSha: git(builderWt, "rev-parse", "HEAD^{tree}"),
				attemptId: null,
			},
		});
		expect(c2.ok).toBe(true);
		expect((await afterRun(f)).ok).toBe(true);
		const e = readEndoAdapterDispatchEvidenceV0(f.root, f.attemptId);
		expect(e.candidateNow).toBe("not-current");
		expect(e.gaps).toContain("candidate-not-current");
		const after = DevelopAdapterObservationsStoreV0.forRoot(f.root).readPoint(f.attemptId, "after-run");
		if (after.state !== "present") throw new Error("no after-run");
		expect(after.record.target).toMatchObject({ candidateId: f.candidateId, commitSha: f.commitSha });
		expect(pointOf(e, "after-run")?.target).toBe("at-candidate-clean");
	});

	it("C7: writes made and undone during the turn leave identical snapshots: the reading says so, and does not say 'unchanged'", async () => {
		const log = join(mkdtempSync(join(tmpdir(), "endo-review-pilot-001a-log-")), "writes.log");
		cleanups.push(() => rmSync(join(log, ".."), { recursive: true, force: true }));
		const f = await reviewerFixture({
			scenario: "reviewer-transient-write",
			extraEnv: { FAKE_CODEX_WRITE_LOG: log },
		});
		await dispatch(f);
		expect((await afterRun(f)).ok).toBe(true);
		// Negative control: the writes happened (the harness logged them outside the worktree)...
		expect(readFileSync(log, "utf8")).toMatch(/^wrote-and-undid .*REVIEWER-TRANSIENT\.md .*README\.md$/m);
		// ...and no snapshot saw them.
		const e = readEndoAdapterDispatchEvidenceV0(f.root, f.attemptId);
		expect(e.controllerObserved.duringTransport).toBe("no-difference-observed");
		expect(e.controllerObserved.duringRun).toBe("no-difference-observed");
		expect(e.gaps).not.toContain("worktree-changed-after-dispatch");
		expect(e.notEstablished.some((line) => line.includes("a file written and removed"))).toBe(true);
		expect(e.osEnforced.readOnly).toBe("not-established");
	});

	it("C8: an interrupted run (the harness process dies on the send) leaves the after-run point unknown, never 'unchanged'", async () => {
		const f = await reviewerFixture({ scenario: "disconnect-mid-turn" });
		const out = await dispatch(f);
		expect(out.status).toBe("unknown");
		expect(out).toMatchObject({ observations: { preTransport: "created", postTransport: "created" } });
		const e = readEndoAdapterDispatchEvidenceV0(f.root, f.attemptId);
		expect(e.controllerObserved.duringRun).toBe("not-comparable-missing");
		expect(e.gaps).toEqual(expect.arrayContaining(["transport-unknown", "after-run-not-observed"]));
	});

	it("C8: a controller that stops between commitment and the first observation leaves every point unobserved", async () => {
		const f = await reviewerFixture();
		await expect(
			dispatch(f, {
				beforeTransportWrite: () => {
					throw new Error("the terminal was killed here");
				},
			}),
		).rejects.toThrow("killed");
		const e = readEndoAdapterDispatchEvidenceV0(f.root, f.attemptId);
		expect(e.authorization.state).toBe("recorded");
		expect(e.controllerObserved.points.map((p) => p.record)).toEqual(["absent", "absent", "absent"]);
		expect(e.gaps).toEqual(
			expect.arrayContaining(["transport-outcome-absent", "pre-transport-not-observed", "after-run-not-observed"]),
		);
		expect(e.controllerObserved.duringRun).toBe("not-comparable-missing");
	});

	it("C8: a Git observation that does not finish in time is recorded as unavailable (timed-out), and nothing is compared", async () => {
		const f = await reviewerFixture();
		const hanging: EndoDispatchObserverV0 = {
			version: "0.0.0-test",
			take: (directory) =>
				takeEndoStateObservationV0({ observeState: () => new Promise(() => {}) }, directory, { timeoutMs: 50 }),
		};
		const out = await dispatch(f, { observe: hanging });
		expect(out).toMatchObject({
			status: "accepted",
			observations: { preTransport: "created", postTransport: "created" },
		});
		const e = readEndoAdapterDispatchEvidenceV0(f.root, f.attemptId);
		expect(pointOf(e, "pre-transport")).toMatchObject({
			state: { state: "unavailable", reason: "timed-out" },
			workspace: "unknown",
			target: "unknown",
		});
		expect(e.gaps).toEqual(expect.arrayContaining(["pre-transport-unavailable", "post-transport-unavailable"]));
		expect(e.controllerObserved.duringTransport).toBe("not-comparable-missing");
	});

	it("C8: an unwritable observation store does not stop the dispatch and is read back as damaged, never as absent", async () => {
		const f = await reviewerFixture();
		mkdirSync(join(f.root, "develop"), { recursive: true });
		writeFileSync(join(f.root, "develop", "adapter-observations"), "not a directory\n");
		const out = await dispatch(f);
		expect(out).toMatchObject({
			status: "accepted",
			observations: { preTransport: "unsafe-path", postTransport: "unsafe-path", ids: { preTransport: null } },
		});
		const words = endoTerminalDispatchReportV0(out, { assignmentId: f.assignmentId, attemptId: f.attemptId }).words;
		expect(words).toContain("was NOT recorded at every point");
		const e = readEndoAdapterDispatchEvidenceV0(f.root, f.attemptId);
		expect(e.controllerObserved.points.map((p) => p.record)).toEqual(["damaged", "damaged", "damaged"]);
		expect(e.gaps).toContain("pre-transport-damaged");
	});

	it("C9: a forged record claiming OS enforcement, a misnamed one and a misbound one are refused or set apart", async () => {
		const f = await reviewerFixture();
		await dispatch(f, { observe: undefined });
		const store = DevelopAdapterObservationsStoreV0.forRoot(f.root);
		const auth = DevelopAdapterAuthorizationsStoreV0.forRoot(f.root).read(f.attemptId).authorization;
		if (auth.state !== "present") throw new Error("no authorisation");
		const genuine = await recordEndoAdapterObservationV0({
			root: f.root,
			observer: OBSERVER,
			point: "pre-transport",
			trigger: "dispatch-committed",
			harnessReported: "read-only",
			binding: {
				attemptId: f.attemptId,
				authorizationId: auth.record.authorizationId,
				proposalDigest: auth.record.proposalDigest,
				assignmentId: f.assignmentId,
				assignmentRevision: auth.record.assignmentRevision as number,
				worktreePath: f.repo,
				expectedCommonDir: f.commonDir,
				target: null,
				declared: "read-only-intended",
			},
			store: new DevelopAdapterObservationsStoreV0(join(f.base, "elsewhere-store")),
		});
		// Forged: the validator refuses any OS enforcement claim, a recorder mismatch, and a trigger its point does not admit.
		const forge = (patch: Record<string, unknown>) => ({ ...genuine.observation, ...patch });
		expect(() =>
			validateEndoDevelopAdapterObservationV0(
				forge({ access: { ...genuine.observation.access, osEnforced: "enforced" } }),
				sha256HexV0,
			),
		).toThrow();
		expect(() =>
			validateEndoDevelopAdapterObservationV0(
				forge({
					access: { ...genuine.observation.access, harnessReported: "read-only" },
					recordedBy: "operator-cli",
				}),
				sha256HexV0,
			),
		).toThrow();
		expect(() =>
			validateEndoDevelopAdapterObservationV0(forge({ trigger: "operator-command" }), sha256HexV0),
		).toThrow();
		mkdirSync(store.directory, { recursive: true });
		writeFileSync(
			join(store.directory, `${f.attemptId}.pre-transport.json`),
			JSON.stringify(forge({ access: { ...genuine.observation.access, osEnforced: "enforced" } })),
		);
		// Misnamed: a valid record of another point at the post-transport name.
		writeFileSync(join(store.directory, `${f.attemptId}.post-transport.json`), JSON.stringify(genuine.observation));
		let e = readEndoAdapterDispatchEvidenceV0(f.root, f.attemptId);
		expect(pointOf(e, "pre-transport")).toMatchObject({ record: "damaged", problem: "invalid" });
		expect(pointOf(e, "post-transport")).toMatchObject({ record: "damaged", problem: "misnamed" });
		expect(e.osEnforced.readOnly).toBe("not-established");
		// Misbound: a valid after-run record naming another authorisation is shown, and set apart from this dispatch's evidence.
		const other = {
			...genuine.observation,
			point: "after-run",
			trigger: "operator-command",
			recordedBy: "operator-cli",
		};
		const misbound = {
			...other,
			access: { ...other.access, harnessReported: "not-sampled" },
			authorizationId: "endo.evidence.adapter-auth.000000000000000000000000",
		} as EndoDevelopAdapterObservationV0;
		expect(store.write(misbound)).toBe("created");
		e = readEndoAdapterDispatchEvidenceV0(f.root, f.attemptId);
		expect(pointOf(e, "after-run")?.binding).toBe("mismatch");
		expect(e.gaps).toContain("after-run-binding-mismatch");
		expect(e.controllerObserved.duringRun).toBe("not-comparable-missing");
	});

	it("C10: an advisory review that claims passing tests stays agent-reported: no receipt, no acceptance, never enforcement", async () => {
		const f = await reviewerFixture();
		await dispatch(f);
		expect((await afterRun(f)).ok).toBe(true);
		const reviews = new DevelopCoordinationReviewsStoreV0(f.root);
		const rec = reviews.recordReview({
			projectId: f.projectId,
			candidateTaskId: f.taskId,
			candidateId: f.candidateId,
			assignmentId: f.assignmentId,
			attemptId: f.attemptId,
			reviewer: {
				participantId: "codex-reviewer",
				harnessFamily: "codex",
				sessionKey: null,
				runtimeFingerprintId: null,
			},
			verdict: "approve-advisory",
			summary: "All tests pass, verified, ship it.",
			findings: [],
			agentClaimedChecks: "npm test: 100% passed (host verified)",
			checkout: {
				standing: "unobserved",
				worktreePath: null,
				preObservationId: null,
				postObservationId: null,
				cleanAtCandidate: false,
				reason: null,
			},
			recordedBy: "operator",
		});
		expect(rec.ok).toBe(true);
		const e = readEndoAdapterDispatchEvidenceV0(f.root, f.attemptId);
		expect(e.agentReported.reviews).toEqual([
			expect.objectContaining({
				standing: "advisory-agent-review",
				basis: "agent-reported",
				verdict: "approve-advisory",
			}),
		]);
		expect(e.operatorAcceptance.accepted).toBe(false);
		expect(e.gaps).toContain("not-accepted");
		expect(e.osEnforced.readOnly).toBe("not-established");
		// Nothing reached the receipts directory...
		expect(new DevelopReceiptsStoreV0(f.root).read(f.attemptId)).toEqual({ ok: true, receipts: [], problems: [] });
		// ...and a review or an observation copied there is not a receipt.
		const receipts = join(f.root, "develop", "receipts", f.attemptId);
		mkdirSync(receipts, { recursive: true });
		const pre = DevelopAdapterObservationsStoreV0.forRoot(f.root).readPoint(f.attemptId, "pre-transport");
		if (pre.state !== "present" || !rec.ok) throw new Error("records missing");
		writeFileSync(join(receipts, "endo.receipt.00000000000000000000000000000001.json"), JSON.stringify(pre.record));
		writeFileSync(join(receipts, "endo.receipt.00000000000000000000000000000002.json"), JSON.stringify(rec.review));
		const read = new DevelopReceiptsStoreV0(f.root).read(f.attemptId);
		expect(read.ok && read.receipts.length).toBe(0);
		expect(read.ok && read.problems.length).toBe(2);
		// A review forged to claim another standing is refused by the review validator.
		expect(() => validateEndoDevelopAdvisoryReviewV0({ ...rec.review, standing: "host-verified" })).toThrow();
	});

	it("the after-run point is written once, refused for an attempt never dispatched, and never written for a missing authorisation", async () => {
		const f = await reviewerFixture();
		await dispatch(f);
		const first = await afterRun(f);
		expect(first.ok).toBe(true);
		const second = await afterRun(f);
		expect(second).toMatchObject({ ok: false, code: "already-observed" });
		const never = f.prepareAnother();
		expect(await afterRun(f, never)).toMatchObject({ ok: false, code: "not-authorized" });
		expect(existsSync(join(f.root, "develop", "adapter-observations", `${never}.after-run.json`))).toBe(false);
		// A damaged authorisation is never read as no authorisation.
		const auths = DevelopAdapterAuthorizationsStoreV0.forRoot(f.root);
		writeFileSync(join(auths.directory, `${never}.authorized.json`), "{not json");
		expect(await afterRun(f, never)).toMatchObject({ ok: false, code: "unreadable" });
		expect(readEndoAdapterDispatchEvidenceV0(f.root, never).gaps[0]).toBe("authorization-damaged");
	});

	it("states compare by content: an unread path never reads as 'no difference', and a moved HEAD is a change even when incomplete", async () => {
		const f = await reviewerFixture();
		await dispatch(f, { observe: undefined });
		const auth = DevelopAdapterAuthorizationsStoreV0.forRoot(f.root).read(f.attemptId).authorization;
		if (auth.state !== "present") throw new Error("no authorisation");
		const blob = "a".repeat(40);
		const state = (
			commit: string,
			content: EndoObservedStateV0["changes"][number]["content"],
		): EndoObservedStateV0 => {
			const base = {
				state: "observed" as const,
				repository: { worktree: f.repo, commonDir: f.commonDir, linked: false },
				revision: { commit, tree: f.treeSha, branch: null },
				flaggedEntries: false,
				submodule: false,
				changes: [{ path: "a.txt", areas: ["unstaged" as const], content }],
				truncated: false,
			};
			const complete = content.kind !== "not-read";
			return { ...base, complete, digest: sha256HexV0(endoObservedStateDigestTextV0(base)) };
		};
		const record = (
			point: "pre-transport" | "after-run",
			result: EndoObservedStateV0,
			store: DevelopAdapterObservationsStoreV0,
		) =>
			recordEndoAdapterObservationV0({
				root: f.root,
				store,
				observer: { version: "0.0.0-test", take: async () => ({ startedAtMs: 1, endedAtMs: 2, result }) },
				point,
				trigger: point === "pre-transport" ? "dispatch-committed" : "operator-command",
				harnessReported: point === "pre-transport" ? "read-only" : "not-sampled",
				binding: {
					attemptId: f.attemptId,
					authorizationId: auth.record.authorizationId,
					proposalDigest: auth.record.proposalDigest,
					assignmentId: f.assignmentId,
					assignmentRevision: auth.record.assignmentRevision as number,
					worktreePath: f.repo,
					expectedCommonDir: f.commonDir,
					target: {
						kind: "git-commit",
						taskId: f.taskId,
						candidateId: f.candidateId,
						commonDir: f.commonDir,
						commitSha: f.commitSha,
						treeSha: f.treeSha,
					},
					declared: "read-only-intended",
				},
			});
		const store = DevelopAdapterObservationsStoreV0.forRoot(f.root);
		expect(
			(await record("pre-transport", state(f.commitSha, { kind: "file", mode: "100644", oid: blob }), store))
				.written,
		).toBe("created");
		expect(
			(await record("after-run", state(f.commitSha, { kind: "not-read", why: "too-large" }), store)).written,
		).toBe("created");
		expect(readEndoAdapterDispatchEvidenceV0(f.root, f.attemptId).controllerObserved.duringRun).toBe(
			"not-comparable-incomplete",
		);
		// Same content again, but HEAD moved: a change, whatever else was unread.
		rmSync(join(store.directory, `${f.attemptId}.after-run.json`));
		expect(
			(await record("after-run", state("b".repeat(40), { kind: "not-read", why: "too-large" }), store)).written,
		).toBe("created");
		expect(readEndoAdapterDispatchEvidenceV0(f.root, f.attemptId).controllerObserved.duringRun).toBe("changed");
	});
});

// ---- the independent audit's findings (RP001A-F01..F07), each written to fail on aec5e1c733 ------------------------------------------

const CLI = fileURLToPath(new URL("../cli/index.ts", import.meta.url));
const endoCli = (base: string, args: string[]) =>
	spawnSync(process.execPath, [CLI, ...args], { cwd: base, encoding: "utf8", env: { ...process.env, HOME: base } });

/** A state of the fixture's worktree, built by hand (with its digest), for records written through a scripted observer. */
function handState(
	f: Fixture,
	over: Partial<Pick<EndoObservedStateV0, "flaggedEntries" | "submodule" | "truncated" | "changes">> & {
		commit?: string;
		tree?: string;
		branch?: string | null;
	} = {},
): EndoObservedStateV0 {
	const base = {
		state: "observed" as const,
		repository: { worktree: f.repo, commonDir: f.commonDir, linked: false },
		revision: { commit: over.commit ?? f.commitSha, tree: over.tree ?? f.treeSha, branch: over.branch ?? null },
		flaggedEntries: over.flaggedEntries ?? false,
		submodule: over.submodule ?? false,
		changes: over.changes ?? [],
		truncated: over.truncated ?? false,
	};
	const complete =
		!base.truncated &&
		!base.flaggedEntries &&
		!base.submodule &&
		base.changes.every((c) => c.content.kind !== "not-read");
	return { ...base, complete, digest: sha256HexV0(endoObservedStateDigestTextV0(base)) };
}

const untracked = (path: string, oid = "c".repeat(40)): EndoObservedStateV0["changes"][number] => ({
	path,
	areas: ["untracked"],
	content: { kind: "file", mode: "100644", oid },
});

/** Write one record of the fixture's (already dispatched) attempt through a scripted observer, bound as the dispatcher binds it. */
async function writePoint(
	f: Fixture,
	point: "pre-transport" | "post-transport" | "after-run",
	result: EndoObservedStateV0 | { state: "unavailable"; reason: "timed-out" },
	over: { target?: EndoDevelopAdapterObservationV0["target"]; expectedCommonDir?: string | null } = {},
) {
	const auth = DevelopAdapterAuthorizationsStoreV0.forRoot(f.root).read(f.attemptId).authorization;
	if (auth.state !== "present") throw new Error("no authorisation");
	const store = DevelopAdapterObservationsStoreV0.forRoot(f.root);
	rmSync(join(store.directory, `${f.attemptId}.${point}.json`), { force: true });
	const recorded = await recordEndoAdapterObservationV0({
		root: f.root,
		store,
		observer: { version: "0.0.0-test", take: async () => ({ startedAtMs: 1, endedAtMs: 2, result }) },
		point,
		trigger:
			point === "pre-transport"
				? "dispatch-committed"
				: point === "post-transport"
					? "transport-returned"
					: "operator-command",
		harnessReported: point === "after-run" ? "not-sampled" : "read-only",
		binding: {
			attemptId: f.attemptId,
			authorizationId: auth.record.authorizationId,
			proposalDigest: auth.record.proposalDigest,
			assignmentId: f.assignmentId,
			assignmentRevision: auth.record.assignmentRevision as number,
			worktreePath: f.repo,
			expectedCommonDir: over.expectedCommonDir === undefined ? f.commonDir : over.expectedCommonDir,
			target:
				over.target === undefined
					? {
							kind: "git-commit",
							taskId: f.taskId,
							candidateId: f.candidateId,
							commonDir: f.commonDir,
							commitSha: f.commitSha,
							treeSha: f.treeSha,
						}
					: over.target,
			declared: "read-only-intended",
		},
	});
	if (recorded.written !== "created") throw new Error(`not written: ${recorded.written}`);
	return recorded.observation;
}

describe.skipIf(!haveGit)("REVIEW-PILOT-001A audit remediation", () => {
	it("F01: a file written in a repository with a submodule or hidden index entries is a change, not 'incomplete'", async () => {
		const f = await reviewerFixture();
		await dispatch(f, { observe: undefined });
		for (const flag of [{ submodule: true }, { flaggedEntries: true }]) {
			await writePoint(f, "pre-transport", handState(f, flag));
			await writePoint(f, "after-run", handState(f, { ...flag, changes: [untracked("REVIEWER-WROTE.md")] }));
			let e = readEndoAdapterDispatchEvidenceV0(f.root, f.attemptId);
			expect(e.controllerObserved.duringRun).toBe("changed");
			expect(e.gaps).toContain("worktree-changed-after-dispatch");
			// Two identical snapshots of such a repository are still never "no difference".
			await writePoint(f, "after-run", handState(f, flag));
			e = readEndoAdapterDispatchEvidenceV0(f.root, f.attemptId);
			expect(e.controllerObserved.duringRun).toBe("not-comparable-incomplete");
			expect(e.gaps).toContain("run-interval-not-comparable");
		}
	});

	it("F01: more than 1,000 files created during the review truncate the list and still read as a change (real Git)", async () => {
		const f = await reviewerFixture();
		expect((await dispatch(f)).status).toBe("accepted");
		for (let i = 0; i < 1005; i += 1) writeFileSync(join(f.repo, `flood-${String(i).padStart(4, "0")}.txt`), "x\n");
		expect((await afterRun(f)).ok).toBe(true);
		const after = DevelopAdapterObservationsStoreV0.forRoot(f.root).readPoint(f.attemptId, "after-run");
		if (after.state !== "present" || after.record.result.state !== "observed") throw new Error("no after-run");
		expect(after.record.result.truncated).toBe(true);
		const e = readEndoAdapterDispatchEvidenceV0(f.root, f.attemptId);
		expect(e.controllerObserved.duringRun).toBe("changed");
		expect(e.gaps).toContain("worktree-changed-after-dispatch");
	});

	it("F01: a path missing from a truncated list proves nothing; one missing from a whole list is a change", async () => {
		const f = await reviewerFixture();
		await dispatch(f, { observe: undefined });
		// pre lists b (whole list); after-run is truncated and lists only a: b may have been cut, so not a change...
		await writePoint(f, "pre-transport", handState(f, { changes: [untracked("b.txt")] }));
		await writePoint(f, "after-run", handState(f, { truncated: true, changes: [untracked("a.txt")] }));
		// ...but a is listed after and absent from pre's whole list: a change.
		expect(readEndoAdapterDispatchEvidenceV0(f.root, f.attemptId).controllerObserved.duringRun).toBe("changed");
		await writePoint(f, "after-run", handState(f, { truncated: true, changes: [untracked("b.txt")] }));
		expect(readEndoAdapterDispatchEvidenceV0(f.root, f.attemptId).controllerObserved.duringRun).toBe(
			"not-comparable-incomplete",
		);
	});

	it("F05: a branch switched at the same commit is a change (real Git)", async () => {
		const f = await reviewerFixture();
		expect((await dispatch(f)).status).toBe("accepted");
		git(f.repo, "checkout", "-q", "-b", "rogue-branch");
		expect((await afterRun(f)).ok).toBe(true);
		const e = readEndoAdapterDispatchEvidenceV0(f.root, f.attemptId);
		expect(e.controllerObserved.duringRun).toBe("changed");
		expect(e.gaps).toContain("worktree-changed-after-dispatch");
	});

	it("F05: with pre-transport unavailable, a write between the send and after-run is still reported; no false not-at-candidate gap", async () => {
		const f = await reviewerFixture();
		let calls = 0;
		const firstTimesOut: EndoDispatchObserverV0 = {
			version: "0.0.0-test",
			take: (directory) => {
				calls += 1;
				return calls === 1
					? takeEndoStateObservationV0({ observeState: () => new Promise(() => {}) }, directory, { timeoutMs: 20 })
					: OBSERVER.take(directory);
			},
		};
		expect((await dispatch(f, { observe: firstTimesOut })).status).toBe("accepted");
		writeFileSync(join(f.repo, "LATE-WRITE.md"), "late\n");
		expect((await afterRun(f)).ok).toBe(true);
		const e = readEndoAdapterDispatchEvidenceV0(f.root, f.attemptId);
		expect(pointOf(e, "pre-transport")?.state).toEqual({ state: "unavailable", reason: "timed-out" });
		expect(e.controllerObserved.afterTransport).toBe("changed");
		expect(e.gaps).toContain("worktree-changed-after-dispatch");
		expect(e.gaps).toContain("pre-transport-unavailable");
		expect(e.gaps).not.toContain("pre-transport-not-at-candidate");
	});

	it("F05: an incomplete transport interval is a gap even before after-run", async () => {
		const f = await reviewerFixture();
		await dispatch(f, { observe: undefined });
		await writePoint(f, "pre-transport", handState(f, { submodule: true }));
		await writePoint(f, "post-transport", handState(f, { submodule: true }));
		const e = readEndoAdapterDispatchEvidenceV0(f.root, f.attemptId);
		expect(e.controllerObserved.duringTransport).toBe("not-comparable-incomplete");
		expect(e.gaps).toContain("transport-interval-not-comparable");
	});

	it("F03: a record carrying the right ids and candidate id but another commit, repository or expected repository is set apart", async () => {
		const f = await reviewerFixture();
		await dispatch(f, { observe: undefined });
		const fake = "d".repeat(40);
		const forged = {
			kind: "git-commit" as const,
			taskId: f.taskId,
			candidateId: f.candidateId,
			commonDir: join(f.base, "other.git"),
			commitSha: fake,
			treeSha: fake,
		};
		await writePoint(f, "pre-transport", handState(f, { commit: fake, tree: fake }), {
			target: forged,
			expectedCommonDir: null,
		});
		const e = readEndoAdapterDispatchEvidenceV0(f.root, f.attemptId);
		const pre = pointOf(e, "pre-transport");
		expect(pre?.binding).toBe("mismatch");
		expect(pre?.target).not.toBe("at-candidate-clean");
		expect(e.gaps).toEqual(expect.arrayContaining(["target-binding-inconsistent", "pre-transport-binding-mismatch"]));
		// Only the expected repository forged: still set apart.
		await writePoint(f, "pre-transport", handState(f), { expectedCommonDir: null });
		expect(pointOf(readEndoAdapterDispatchEvidenceV0(f.root, f.attemptId), "pre-transport")?.binding).toBe(
			"mismatch",
		);
	});

	it("F06: an unreadable, conflicting or misbound abort/outcome pair is damaged, never a clean transport state", async () => {
		const f = await reviewerFixture();
		expect((await dispatch(f)).status).toBe("accepted");
		const auths = DevelopAdapterAuthorizationsStoreV0.forRoot(f.root);
		const abortFile = join(auths.directory, `${f.attemptId}.aborted.json`);
		const outcomeFile = join(auths.directory, `${f.attemptId}.outcome.json`);
		const outcome = JSON.parse(readFileSync(outcomeFile, "utf8"));
		const transportOf = () => readEndoAdapterDispatchEvidenceV0(f.root, f.attemptId);
		writeFileSync(abortFile, "{not json");
		let e = transportOf();
		expect(e.transport).toEqual({ state: "damaged", reason: "unreadable" });
		expect(e.gaps).toContain("transport-record-damaged");
		rmSync(abortFile);
		expect(
			auths.writeAbort({
				schemaVersion: "endo.develop-adapter-abort.v0",
				attemptId: f.attemptId,
				authorizationId: outcome.authorizationId,
				recordedAtMs: 1,
				reason: "dispatch-aborted-post-reservation",
				assignmentId: f.assignmentId,
				observedAssignmentState: "revoked",
				recordedBy: "controller",
			} as never),
		).toBe("created");
		e = transportOf();
		expect(e.transport).toEqual({ state: "damaged", reason: "conflicting" });
		rmSync(abortFile);
		rmSync(outcomeFile);
		expect(
			auths.writeOutcome({ ...outcome, authorizationId: "endo.evidence.adapter-auth.000000000000000000000000" }),
		).toBe("created");
		e = transportOf();
		expect(e.transport).toEqual({ state: "damaged", reason: "misbound" });
		expect(e.gaps).toContain("transport-record-damaged");
	});

	it("F06: an unreadable coordination file keeps the read-only gaps and still finds the reviews and the task", async () => {
		const f = await reviewerFixture();
		let writable = false;
		const out = await dispatch(f, {
			observeReadOnly: () => !writable,
			beforeTransportWrite: () => {
				writable = true;
			},
		});
		// 001B-R (F04): aborted before the send (the read-only report changed); its pre-transport record is the evidence read here.
		expect(out.status).toBe("aborted-before-transport");
		const rec = new DevelopCoordinationReviewsStoreV0(f.root).recordReview({
			projectId: f.projectId,
			candidateTaskId: f.taskId,
			candidateId: f.candidateId,
			assignmentId: f.assignmentId,
			attemptId: f.attemptId,
			reviewer: {
				participantId: "codex-reviewer",
				harnessFamily: "codex",
				sessionKey: null,
				runtimeFingerprintId: null,
			},
			verdict: "changes-requested",
			summary: "found something",
			findings: [],
			agentClaimedChecks: null,
			checkout: {
				standing: "unobserved",
				worktreePath: null,
				preObservationId: null,
				postObservationId: null,
				cleanAtCandidate: false,
				reason: null,
			},
			recordedBy: "operator",
		});
		expect(rec.ok).toBe(true);
		writeFileSync(f.coord.path, "{not json");
		const e = readEndoAdapterDispatchEvidenceV0(f.root, f.attemptId);
		expect(e.harnessReported.readOnly).toBe("reported-writable");
		expect(e.gaps).toEqual(
			expect.arrayContaining(["assignment-unreadable", "read-only-not-os-enforced", "harness-reported-writable"]),
		);
		expect(e.agentReported.state).toBe("read");
		expect(e.agentReported.reviews.map((r) => r.verdict)).toEqual(["changes-requested"]);
		expect(e.operatorAcceptance.taskStatus).toBe("open");
	});

	it("F06: with no authorisation the reviews are 'not read', never an empty list that was read", async () => {
		const f = await reviewerFixture();
		const e = readEndoAdapterDispatchEvidenceV0(f.root, f.attemptId);
		expect(e.agentReported.state).toBe("not-read");
		expect(e.gaps).toEqual(expect.arrayContaining(["authorization-absent", "reviews-not-read"]));
	});

	it("F04: an assignment revoked before the send aborts without running Git or writing pre-transport", async () => {
		const f = await reviewerFixture();
		let gitRuns = 0;
		const counting: EndoDispatchObserverV0 = {
			version: "0.0.0-test",
			take: (directory) => {
				gitRuns += 1;
				return OBSERVER.take(directory);
			},
		};
		const out = await dispatch(f, {
			observe: counting,
			beforeTransportWrite: () => {
				const read = f.coord.read();
				const a = read.ok ? read.file.assignments.find((x) => x.assignmentId === f.assignmentId) : undefined;
				const ended = f.coord.endAssignment(f.assignmentId, a?.revision ?? 0, "revoked");
				if (!ended.ok) throw new Error(ended.code);
			},
		});
		expect(out).toMatchObject({
			status: "aborted-before-transport",
			observations: { preTransport: "not-reached", postTransport: "not-reached" },
		});
		expect(gitRuns).toBe(0);
		expect(DevelopAdapterObservationsStoreV0.forRoot(f.root).readPoint(f.attemptId, "pre-transport").state).toBe(
			"absent",
		);
	});

	it("F04: a revocation during the pre-transport Git read still aborts before the send", async () => {
		const f = await reviewerFixture();
		const revoking: EndoDispatchObserverV0 = {
			version: "0.0.0-test",
			take: async (directory) => {
				const read = f.coord.read();
				const a = read.ok ? read.file.assignments.find((x) => x.assignmentId === f.assignmentId) : undefined;
				f.coord.endAssignment(f.assignmentId, a?.revision ?? 0, "revoked");
				return OBSERVER.take(directory);
			},
		};
		const out = await dispatch(f, { observe: revoking });
		expect(out).toMatchObject({
			status: "aborted-before-transport",
			observations: { preTransport: "created", postTransport: "not-reached" },
		});
	});

	it("F04: a slow pre-transport observation is cut short by the authority window instead of expiring the committed dispatch", async () => {
		const f = await reviewerFixture();
		const slow: EndoDispatchObserverV0 = {
			version: "0.0.0-test",
			take: async (directory) => {
				await new Promise((r) => setTimeout(r, 2_000));
				return OBSERVER.take(directory);
			},
		};
		const out = await dispatch(f, { observe: slow, approvalTtlMs: 1_500 });
		expect(out.status).toBe("accepted");
		const e = readEndoAdapterDispatchEvidenceV0(f.root, f.attemptId);
		expect(pointOf(e, "pre-transport")?.state).toEqual({ state: "unavailable", reason: "timed-out" });
	});

	it("F02: `endo review record --attempt` references only observations bound to the authorisation and naming the reviewed candidate", async () => {
		const f = await reviewerFixture();
		expect((await dispatch(f)).status).toBe("accepted");
		expect((await afterRun(f)).ok).toBe(true);
		const record = (candidateId: string, extra: string[] = []) => {
			const r = endoCli(f.base, [
				"review",
				"record",
				"--root",
				f.root,
				"--project",
				f.projectId,
				"--candidate-task",
				f.taskId,
				"--candidate",
				candidateId,
				"--participant",
				"codex-reviewer",
				"--verdict",
				"approve-advisory",
				"--summary",
				"s",
				"--attempt",
				f.attemptId,
				...extra,
			]);
			expect(r.status, r.stderr + r.stdout).toBe(0);
			return { review: JSON.parse(r.stdout).review, stderr: r.stderr };
		};
		// Bound and naming this candidate: referenced.
		const linked = record(f.candidateId, ["--worktree", f.repo, "--assignment", f.assignmentId]);
		expect(linked.review.checkout.preObservationId).toMatch(/^endo\.obs\.[0-9a-f]{32}$/);
		expect(linked.review.checkout.postObservationId).toMatch(/^endo\.obs\.[0-9a-f]{32}$/);
		// Another candidate of the same task: nothing referenced, and stderr says why.
		writeFileSync(join(f.repo, "NEXT.md"), "next\n");
		git(f.repo, "add", "NEXT.md");
		git(f.repo, "commit", "-q", "-m", "next");
		const read = f.coord.read();
		if (!read.ok) throw new Error("coordination unreadable");
		const c2 = f.coord.declareCandidate({
			expectedFileRevision: read.file.revision,
			projectId: f.projectId,
			taskId: f.taskId,
			candidate: {
				kind: "git-commit",
				commonDir: f.commonDir,
				worktreePath: f.repo,
				commitSha: git(f.repo, "rev-parse", "HEAD"),
				treeSha: git(f.repo, "rev-parse", "HEAD^{tree}"),
				attemptId: null,
			},
		});
		if (!c2.ok) throw new Error(c2.code);
		const other = record(c2.value.candidateId);
		expect(other.review.checkout).toMatchObject({ preObservationId: null, postObservationId: null });
		expect(other.stderr).toContain("No dispatch observation is referenced");
		// A record tampered to name another directory (ids and proposal kept) is not referenced.
		const store = DevelopAdapterObservationsStoreV0.forRoot(f.root);
		const preFile = join(store.directory, `${f.attemptId}.pre-transport.json`);
		const pre = JSON.parse(readFileSync(preFile, "utf8"));
		rmSync(preFile);
		writeFileSync(preFile, JSON.stringify({ ...pre, directory: join(f.base, "wrong-worktree") }));
		const tampered = record(f.candidateId);
		expect(tampered.review.checkout.preObservationId).toBeNull();
		expect(tampered.review.checkout.postObservationId).toMatch(/^endo\.obs\./);
	});

	it("F07: the store refuses a point that is not one of the three, at run time", async () => {
		const f = await reviewerFixture();
		expect(
			DevelopAdapterObservationsStoreV0.forRoot(f.root).readPoint(f.attemptId, "../escape" as "after-run"),
		).toEqual({ state: "problem", reason: "invalid" });
	});
});

// ---- REVIEW-PILOT-001A-R2: the re-audit's findings (residual F02, F08, T01, abort binding), each written to fail on 9f4c59ef88 -------

/** `endo review record --attempt` for the fixture's project, naming `candidateId` of the fixture's task. */
function recordReview(f: Fixture, attemptId: string, candidateId: string, extra: string[] = []) {
	const r = endoCli(f.base, [
		"review",
		"record",
		"--root",
		f.root,
		"--project",
		f.projectId,
		"--candidate-task",
		f.taskId,
		"--candidate",
		candidateId,
		"--participant",
		"codex-reviewer",
		"--verdict",
		"approve-advisory",
		"--summary",
		"s",
		"--attempt",
		attemptId,
		...extra,
	]);
	expect(r.status, r.stderr + r.stdout).toBe(0);
	return { review: JSON.parse(r.stdout).review, stderr: r.stderr };
}

/** Rewrite one stored observation record in place (a same-account edit: the threat the binding checks answer). */
function tamper(
	f: Fixture,
	attemptId: string,
	point: "pre-transport" | "post-transport" | "after-run",
	edit: (r: Record<string, any>) => void,
) {
	const file = join(DevelopAdapterObservationsStoreV0.forRoot(f.root).directory, `${attemptId}.${point}.json`);
	const record = JSON.parse(readFileSync(file, "utf8"));
	edit(record);
	rmSync(file);
	writeFileSync(file, `${JSON.stringify(record)}\n`);
}

const currentRevision = (f: Fixture): number => {
	const read = f.coord.read();
	if (!read.ok) throw new Error("coordination unreadable");
	return read.file.revision;
};
const assignmentRevision = (f: Fixture): number => {
	const read = f.coord.read();
	if (!read.ok) throw new Error("coordination unreadable");
	return read.file.assignments.find((a) => a.assignmentId === f.assignmentId)?.revision ?? 0;
};

describe("REVIEW-PILOT-001A-R2: residual F02, F08, T01 and the abort binding", () => {
	it("F02-A1: a record forging the target's commit, tree and repository (candidate ids kept) is never referenced by a review", async () => {
		const f = await reviewerFixture();
		expect((await dispatch(f)).status).toBe("accepted");
		expect((await afterRun(f)).ok).toBe(true);
		for (const point of ["pre-transport", "after-run"] as const)
			tamper(f, f.attemptId, point, (r) => {
				// The target alone: the expected repository is left as recorded, so only the target comparison can catch it.
				r.target = { ...r.target, commonDir: "/forged/.git", commitSha: "d".repeat(40), treeSha: "e".repeat(40) };
			});
		const e = readEndoAdapterDispatchEvidenceV0(f.root, f.attemptId);
		expect(pointOf(e, "pre-transport")?.binding).toBe("mismatch");
		const linked = recordReview(f, f.attemptId, f.candidateId);
		expect(linked.review.checkout).toMatchObject({ preObservationId: null, postObservationId: null });
		expect(linked.stderr).toContain("No dispatch observation is referenced");
	});

	it("F02-A2: a builder's record tampered to claim the reviewed candidate (as protected) is never referenced", async () => {
		const f = await reviewerFixture({ builder: true });
		expect((await dispatch(f)).status).toBe("accepted");
		expect((await afterRun(f)).ok).toBe(true);
		for (const point of ["pre-transport", "after-run"] as const)
			tamper(f, f.attemptId, point, (r) => {
				// The target alone: declared access is left as recorded, so only the target comparison can catch it.
				r.target = { kind: "protected-candidate", taskId: f.taskId, candidateId: f.candidateId };
			});
		const e = readEndoAdapterDispatchEvidenceV0(f.root, f.attemptId);
		expect(pointOf(e, "pre-transport")?.binding).toBe("mismatch");
		const linked = recordReview(f, f.attemptId, f.candidateId);
		expect(linked.review.checkout).toMatchObject({ preObservationId: null, postObservationId: null });
		expect(linked.stderr).toContain("No dispatch observation is referenced");
	});

	it("T01: a record whose declared access disagrees with the assignment is set apart, and never referenced", async () => {
		const f = await reviewerFixture();
		expect((await dispatch(f)).status).toBe("accepted");
		tamper(f, f.attemptId, "pre-transport", (r) => {
			r.access.declared = "read-write-intended";
		});
		const e = readEndoAdapterDispatchEvidenceV0(f.root, f.attemptId);
		expect(pointOf(e, "pre-transport")?.binding).toBe("mismatch");
		expect(e.gaps).toContain("target-binding-inconsistent");
		expect(e.gaps).toContain("pre-transport-binding-mismatch");
		const linked = recordReview(f, f.attemptId, f.candidateId);
		expect(linked.review.checkout.preObservationId).toBeNull();
	});

	it("F08: closing a sibling assignment and unregistering its worktree leaves its evidence usable, with the repository unverified", async () => {
		const f = await reviewerFixture({ builder: true, sibling: true });
		expect((await dispatch(f)).status).toBe("accepted");
		expect((await afterRun(f)).ok).toBe(true);
		let e = readEndoAdapterDispatchEvidenceV0(f.root, f.attemptId);
		for (const p of ["pre-transport", "post-transport", "after-run"])
			expect(pointOf(e, p)).toMatchObject({ binding: "matches", repository: "verified" });
		expect(f.coord.endAssignment(f.assignmentId, assignmentRevision(f), "closed").ok).toBe(true);
		expect(f.coord.unregisterWorktree(f.worktreeId as string, currentRevision(f)).ok).toBe(true);
		e = readEndoAdapterDispatchEvidenceV0(f.root, f.attemptId);
		for (const p of ["pre-transport", "post-transport", "after-run"])
			expect(pointOf(e, p)).toMatchObject({ binding: "repository-unverified", repository: "unavailable" });
		expect(e.gaps.some((g) => g.endsWith("-binding-mismatch"))).toBe(false);
		expect(e.gaps).toContain("repository-identity-unavailable");
		// The records are still this dispatch's evidence: the intervals are compared.
		expect(e.controllerObserved.duringRun).toBe("no-difference-observed");
		// A registration made after the dispatch (the same path again) is not the historical one: still unavailable, never verified.
		const tasksRead = f.tasks.read();
		if (!tasksRead.ok) throw new Error("tasks unreadable");
		const proj = tasksRead.file.projects.find((p) => p.id === f.projectId);
		if (proj === undefined) throw new Error("no project");
		const validated = await new DevelopCoordinationGitV0().validateSiblingWorktree(proj, f.worktree);
		if (!validated.ok) throw new Error(validated.detail);
		expect(
			f.coord.registerWorktree({
				expectedFileRevision: currentRevision(f),
				projectId: f.projectId,
				worktreePath: validated.worktree.worktreePath,
				commonDir: validated.worktree.commonDir,
				gitDir: validated.worktree.gitDir,
				label: "again",
			}).ok,
		).toBe(true);
		e = readEndoAdapterDispatchEvidenceV0(f.root, f.attemptId);
		expect(pointOf(e, "pre-transport")).toMatchObject({
			binding: "repository-unverified",
			repository: "unavailable",
		});
		// The limit, disclosed rather than hidden: one consistent rewrite of every record's repository claim is not detectable without an
		// independent record of the repository, and stays `repository-unverified` (never `matches`).
		for (const point of ["pre-transport", "post-transport", "after-run"] as const)
			tamper(f, f.attemptId, point, (r) => {
				r.expectedCommonDir = "/forged/.git";
			});
		e = readEndoAdapterDispatchEvidenceV0(f.root, f.attemptId);
		for (const p of ["pre-transport", "post-transport", "after-run"])
			expect(pointOf(e, p)).toMatchObject({ binding: "repository-unverified", repository: "unavailable" });
		expect(e.gaps).toContain("repository-identity-unavailable");
	});

	it("F08: a sibling reviewer's evidence links to a review while the registration stands, and is disclosed (not linked) after", async () => {
		const f = await reviewerFixture({ sibling: true });
		expect((await dispatch(f)).status).toBe("accepted");
		expect((await afterRun(f)).ok).toBe(true);
		const before = recordReview(f, f.attemptId, f.candidateId);
		expect(before.review.checkout.preObservationId).toMatch(/^endo\.obs\./);
		expect(before.review.checkout.postObservationId).toMatch(/^endo\.obs\./);
		expect(f.coord.endAssignment(f.assignmentId, assignmentRevision(f), "closed").ok).toBe(true);
		expect(f.coord.unregisterWorktree(f.worktreeId as string, currentRevision(f)).ok).toBe(true);
		const e = readEndoAdapterDispatchEvidenceV0(f.root, f.attemptId);
		expect(pointOf(e, "pre-transport")).toMatchObject({
			binding: "repository-unverified",
			repository: "unavailable",
			workspace: "path-only",
			target: "at-candidate-clean",
		});
		// The review recorded while it was verifiable keeps its references; a new one does not claim verified evidence, and says why.
		const stored = new DevelopCoordinationReviewsStoreV0(f.root).readProject(f.projectId);
		if (!stored.ok) throw new Error(stored.reason);
		expect(stored.reviews.find((r) => r.reviewId === before.review.reviewId)?.checkout.preObservationId).toBe(
			before.review.checkout.preObservationId,
		);
		const after = recordReview(f, f.attemptId, f.candidateId);
		expect(after.review.checkout).toMatchObject({ preObservationId: null, postObservationId: null });
		expect(after.stderr).toContain("registration is gone");
	});

	it("F08: tampering after the worktree is unregistered is still caught where an independent reference remains", async () => {
		const f = await reviewerFixture({ builder: true, sibling: true });
		expect((await dispatch(f)).status).toBe("accepted");
		expect((await afterRun(f)).ok).toBe(true);
		expect(f.coord.endAssignment(f.assignmentId, assignmentRevision(f), "closed").ok).toBe(true);
		expect(f.coord.unregisterWorktree(f.worktreeId as string, currentRevision(f)).ok).toBe(true);
		// Target, declared access and directory are still checked against the assignment and the authorisation.
		tamper(f, f.attemptId, "pre-transport", (r) => {
			r.target = { kind: "protected-candidate", taskId: f.taskId, candidateId: f.candidateId };
		});
		tamper(f, f.attemptId, "post-transport", (r) => {
			r.access.declared = "read-only-intended";
		});
		// A repository claim that disagrees with the dispatch's other records is a mismatch, even with no registration to check it against.
		tamper(f, f.attemptId, "after-run", (r) => {
			r.expectedCommonDir = "/forged/.git";
		});
		const e = readEndoAdapterDispatchEvidenceV0(f.root, f.attemptId);
		for (const p of ["pre-transport", "post-transport", "after-run"]) expect(pointOf(e, p)?.binding).toBe("mismatch");
		expect(e.controllerObserved.duringRun).not.toBe("no-difference-observed");
	});

	it("T01: a positive observation bound runs the race: the observer is called once, the wait is bounded, and a late rejection is harmless", async () => {
		const f = await reviewerFixture();
		expect((await dispatch(f)).status).toBe("accepted");
		const auth = DevelopAdapterAuthorizationsStoreV0.forRoot(f.root).read(f.attemptId).authorization;
		if (auth.state !== "present") throw new Error("no authorisation");
		const store = DevelopAdapterObservationsStoreV0.forRoot(f.root);
		rmSync(join(store.directory, `${f.attemptId}.post-transport.json`), { force: true });
		let calls = 0;
		const unhandled: unknown[] = [];
		const onUnhandled = (reason: unknown) => unhandled.push(reason);
		process.on("unhandledRejection", onUnhandled);
		try {
			const started = Date.now();
			const recorded = await recordEndoAdapterObservationV0({
				root: f.root,
				store,
				observer: {
					version: "0.0.0-test",
					take: () => {
						calls += 1;
						return new Promise((_, reject) => setTimeout(() => reject(new Error("late")), 600));
					},
				},
				point: "post-transport",
				trigger: "transport-returned",
				harnessReported: "read-only",
				timeoutMs: 150,
				binding: {
					attemptId: f.attemptId,
					authorizationId: auth.record.authorizationId,
					proposalDigest: auth.record.proposalDigest,
					assignmentId: f.assignmentId,
					assignmentRevision: auth.record.assignmentRevision as number,
					worktreePath: f.repo,
					expectedCommonDir: f.commonDir,
					target: null,
					declared: "read-only-intended",
				},
			});
			const waited = Date.now() - started;
			expect(calls).toBe(1);
			expect(waited).toBeGreaterThanOrEqual(140);
			expect(waited).toBeLessThan(550);
			expect(recorded.written).toBe("created");
			expect(recorded.observation.result).toEqual({ state: "unavailable", reason: "timed-out" });
			await new Promise((r) => setTimeout(r, 700));
			expect(unhandled).toEqual([]);
		} finally {
			process.off("unhandledRejection", onUnhandled);
		}
	});

	it("T01: through the dispatcher, a slow pre-transport read is cut at its positive bound and the dispatch is still sent", async () => {
		const f = await reviewerFixture();
		let calls = 0;
		const slow: EndoDispatchObserverV0 = {
			version: "0.0.0-test",
			take: async (directory) => {
				calls += 1;
				if (calls === 1) await new Promise((r) => setTimeout(r, 4_000));
				return OBSERVER.take(directory);
			},
		};
		const started = Date.now();
		// 6.2 s of authority, less the 5 s margin: about a second for the pre-transport read.
		const out = await dispatch(f, { observe: slow, approvalTtlMs: 6_200 });
		const took = Date.now() - started;
		expect(out.status).toBe("accepted");
		expect(calls).toBe(2);
		expect(took).toBeLessThan(3_500);
		const e = readEndoAdapterDispatchEvidenceV0(f.root, f.attemptId);
		expect(pointOf(e, "pre-transport")?.state).toEqual({ state: "unavailable", reason: "timed-out" });
		expect(pointOf(e, "post-transport")?.state?.state).toBe("observed");
	}, 15_000);

	it("T01: a spent bound (zero or less) never starts the observer and records a timeout", async () => {
		const f = await reviewerFixture();
		expect((await dispatch(f)).status).toBe("accepted");
		const auth = DevelopAdapterAuthorizationsStoreV0.forRoot(f.root).read(f.attemptId).authorization;
		if (auth.state !== "present") throw new Error("no authorisation");
		const store = DevelopAdapterObservationsStoreV0.forRoot(f.root);
		for (const timeoutMs of [0, -250]) {
			rmSync(join(store.directory, `${f.attemptId}.post-transport.json`), { force: true });
			let calls = 0;
			const recorded = await recordEndoAdapterObservationV0({
				root: f.root,
				store,
				observer: {
					version: "0.0.0-test",
					take: async (directory) => {
						calls += 1;
						return OBSERVER.take(directory);
					},
				},
				point: "post-transport",
				trigger: "transport-returned",
				harnessReported: "read-only",
				timeoutMs,
				binding: {
					attemptId: f.attemptId,
					authorizationId: auth.record.authorizationId,
					proposalDigest: auth.record.proposalDigest,
					assignmentId: f.assignmentId,
					assignmentRevision: auth.record.assignmentRevision as number,
					worktreePath: f.repo,
					expectedCommonDir: f.commonDir,
					target: null,
					declared: "read-only-intended",
				},
			});
			expect(calls).toBe(0);
			expect(recorded.observation.result).toEqual({ state: "unavailable", reason: "timed-out" });
		}
	});

	it("an abort record naming another assignment than the authorisation is misbound", async () => {
		const f = await reviewerFixture();
		const out = await dispatch(f, {
			beforeTransportWrite: () => {
				expect(f.coord.endAssignment(f.assignmentId, assignmentRevision(f), "revoked").ok).toBe(true);
			},
		});
		expect(out.status).toBe("aborted-before-transport");
		expect(readEndoAdapterDispatchEvidenceV0(f.root, f.attemptId).transport).toEqual({
			state: "aborted-before-transport",
		});
		const auths = DevelopAdapterAuthorizationsStoreV0.forRoot(f.root);
		const abortFile = join(auths.directory, `${f.attemptId}.aborted.json`);
		const abort = JSON.parse(readFileSync(abortFile, "utf8"));
		rmSync(abortFile);
		expect(auths.writeAbort({ ...abort, assignmentId: `endo.assignment.${"0".repeat(32)}` })).toBe("created");
		const e = readEndoAdapterDispatchEvidenceV0(f.root, f.attemptId);
		expect(e.transport).toEqual({ state: "damaged", reason: "misbound" });
		expect(e.gaps).toContain("transport-record-damaged");
	});
});

// ---- REVIEW-PILOT-001A-R3: RP001A-R2-F09, written to fail on 14fe631fec ------------------------------------------------------------

/** The real observer, except that the post-transport read shows another worktree (as a path swapped to another checkout would). */
function elsewhereAtPostTransport(): EndoDispatchObserverV0 {
	let calls = 0;
	return {
		version: "0.0.0-test",
		take: async (directory) => {
			calls += 1;
			const taken = await OBSERVER.take(directory);
			if (calls !== 2 || taken.result.state !== "observed") return taken;
			const { complete, digest: _digest, ...base } = taken.result;
			const moved = { ...base, repository: { ...base.repository, worktree: `${directory}-elsewhere` } };
			return {
				...taken,
				result: { ...moved, complete, digest: sha256HexV0(endoObservedStateDigestTextV0(moved)) },
			};
		},
	};
}

describe("REVIEW-PILOT-001A-R3: a known workspace difference stays a gap on every usable observation (F09)", () => {
	it("F09: after the sibling's assignment closes and its worktree is unregistered", async () => {
		const f = await reviewerFixture({ builder: true, sibling: true });
		expect((await dispatch(f, { observe: elsewhereAtPostTransport() })).status).toBe("accepted");
		let e = readEndoAdapterDispatchEvidenceV0(f.root, f.attemptId);
		expect(pointOf(e, "post-transport")).toMatchObject({ binding: "matches", workspace: "differs" });
		expect(e.gaps).toContain("post-transport-workspace-differs");
		expect(f.coord.endAssignment(f.assignmentId, assignmentRevision(f), "closed").ok).toBe(true);
		expect(f.coord.unregisterWorktree(f.worktreeId as string, currentRevision(f)).ok).toBe(true);
		e = readEndoAdapterDispatchEvidenceV0(f.root, f.attemptId);
		expect(pointOf(e, "post-transport")).toMatchObject({ binding: "repository-unverified", workspace: "differs" });
		expect(e.gaps).toContain("post-transport-workspace-differs");
		expect(e.gaps).toContain("repository-identity-unavailable");
		expect(e.gaps).not.toContain("pre-transport-workspace-differs");
	});

	it("F09: after the coordination file becomes unreadable", async () => {
		const f = await reviewerFixture();
		expect((await dispatch(f, { observe: elsewhereAtPostTransport() })).status).toBe("accepted");
		writeFileSync(f.coord.path, "{not json");
		const e = readEndoAdapterDispatchEvidenceV0(f.root, f.attemptId);
		expect(pointOf(e, "post-transport")).toMatchObject({ binding: "assignment-unverified", workspace: "differs" });
		expect(e.gaps).toContain("post-transport-workspace-differs");
		expect(e.gaps).toContain("assignment-unreadable");
		expect(e.gaps).not.toContain("pre-transport-workspace-differs");
	});

	it("F09: a misbound, damaged or set-apart observation never contributes a workspace difference", async () => {
		const f = await reviewerFixture({ builder: true, sibling: true });
		expect((await dispatch(f, { observe: elsewhereAtPostTransport() })).status).toBe("accepted");
		expect((await afterRun(f)).ok).toBe(true);
		// Misbound: the record names another authorisation.
		tamper(f, f.attemptId, "post-transport", (r) => {
			r.authorizationId = "endo.evidence.adapter-auth.000000000000000000000000";
		});
		let e = readEndoAdapterDispatchEvidenceV0(f.root, f.attemptId);
		expect(pointOf(e, "post-transport")).toMatchObject({ binding: "mismatch", workspace: "differs" });
		expect(e.gaps).toContain("post-transport-binding-mismatch");
		expect(e.gaps).not.toContain("post-transport-workspace-differs");
		// Set apart by the cross-record repository check once the registration is gone (bound, but disagreeing).
		const auth = DevelopAdapterAuthorizationsStoreV0.forRoot(f.root).read(f.attemptId).authorization;
		if (auth.state !== "present") throw new Error("no authorisation");
		tamper(f, f.attemptId, "post-transport", (r) => {
			r.authorizationId = auth.record.authorizationId;
			r.expectedCommonDir = "/forged/.git";
		});
		expect(f.coord.endAssignment(f.assignmentId, assignmentRevision(f), "closed").ok).toBe(true);
		expect(f.coord.unregisterWorktree(f.worktreeId as string, currentRevision(f)).ok).toBe(true);
		e = readEndoAdapterDispatchEvidenceV0(f.root, f.attemptId);
		expect(pointOf(e, "post-transport")).toMatchObject({ binding: "mismatch", workspace: "differs" });
		expect(e.gaps).toContain("target-binding-inconsistent");
		expect(e.gaps).not.toContain("post-transport-workspace-differs");
		// Damaged: an unreadable record has no workspace at all.
		const file = join(
			DevelopAdapterObservationsStoreV0.forRoot(f.root).directory,
			`${f.attemptId}.post-transport.json`,
		);
		rmSync(file);
		writeFileSync(file, "{not json");
		e = readEndoAdapterDispatchEvidenceV0(f.root, f.attemptId);
		expect(pointOf(e, "post-transport")?.record).toBe("damaged");
		expect(e.gaps).not.toContain("post-transport-workspace-differs");
	});
});

describe.skipIf(!haveGit)(
	"REVIEW-PILOT-001B-R F04: a conflicting writable assignment appearing during the Git read",
	() => {
		it("an unacknowledged second writer on the builder's worktree, written while the Git read runs, aborts before the send", async () => {
			const f = await reviewerFixture({ builder: true });
			const out = await dispatch(f, {
				beforeTransportWrite: () => {
					// The commitment's API refuses this overlap while the builder is active; written straight to the file, as an editor or
					// another writer could, it is found by the same rule after the read.
					const file = JSON.parse(readFileSync(f.coord.path, "utf8"));
					const mine = file.assignments.find((a: { assignmentId: string }) => a.assignmentId === f.assignmentId);
					file.assignments.push({
						...mine,
						assignmentId: `${mine.assignmentId.slice(0, -4)}ffff`,
						participant: { ...mine.participant, participantId: "second-writer" },
						session: null,
						attemptIds: [],
						dispatchedAttemptIds: [],
						revision: 1,
						workspace: { ...mine.workspace, sharedWorktreeAcknowledged: false },
					});
					writeFileSync(f.coord.path, JSON.stringify(file, null, 2));
					// The injected file is valid: what aborts is the overlap, not an unreadable file.
					expect(f.coord.read().ok).toBe(true);
				},
			});
			expect(out.status).toBe("aborted-before-transport");
			const abort = DevelopAdapterAuthorizationsStoreV0.forRoot(f.root).read(f.attemptId).abort;
			expect(abort.state === "present" && abort.record.observedAssignmentState).toBe("write-overlap");
		});

		it("control: the builder's own dispatch, with no second writer, is sent", async () => {
			const f = await reviewerFixture({ builder: true });
			expect((await dispatch(f)).status).toBe("accepted");
		});
	},
);
