// ENDOPHASIA-DISPATCH-001: one provider-free, end-to-end builder/reviewer workflow through the operator's own terminals.
//
// Real `endo` CLI processes for every step (task, worktrees, assignments, binding, attempts, candidate, receipt, review, status),
// and real `endo develop` terminals on a PTY for the two dispatches: Codex (fake App Server, which commits as a builder) and Pi
// (fake Pi, as a reviewer). Nothing in the dispatch path is mocked: the terminal's `dispatch` verb calls the governed dispatcher with
// the terminal's own live adapter. The negative controls run against the same processes and stores.

import { type ChildProcessWithoutNullStreams, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

const CLI = fileURLToPath(new URL("../cli/index.ts", import.meta.url));
const FAKE_CODEX = fileURLToPath(new URL("./fixtures/fake-codex-app-server.mjs", import.meta.url));
const FAKE_ACP = fileURLToPath(new URL("./fixtures/fake-acp-agent.ts", import.meta.url));
const hasScript = spawnSync("script", ["--version"]).status === 0;
const haveGit = spawnSync("git", ["--version"]).status === 0;
const ansi = /\x1b\[[0-9;?]*[A-Za-z]/g;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const sq = (s: string) => `'${s.replace(/'/g, "'\\''")}'`;
const cleanup: (() => void | Promise<void>)[] = [];
const ptys: Pty[] = [];

class Pty {
	output = "";
	private consumed = 0;
	readonly child: ChildProcessWithoutNullStreams;
	readonly exit: Promise<number | null>;
	constructor(argv: readonly string[], env: NodeJS.ProcessEnv) {
		const command = [process.execPath, CLI, ...argv].map(sq).join(" ");
		this.child = spawn("script", ["-qefc", `stty cols 250; exec ${command}`, "/dev/null"], {
			stdio: ["pipe", "pipe", "pipe"],
			env,
		});
		this.child.stdout.on("data", (chunk) => {
			this.output += String(chunk).replace(ansi, "");
		});
		this.exit = new Promise((resolve) => this.child.once("close", (code) => resolve(code)));
		ptys.push(this);
	}
	async waitFor(pattern: RegExp, timeoutMs = 45_000): Promise<RegExpExecArray> {
		const deadline = Date.now() + timeoutMs;
		for (;;) {
			const match = pattern.exec(this.output.slice(this.consumed));
			if (match) {
				this.consumed += match.index + match[0].length;
				return match;
			}
			if (Date.now() > deadline || this.child.exitCode !== null)
				throw new Error(`pattern ${pattern} not seen; output so far:\n${this.output.slice(-3000)}`);
			await sleep(25);
		}
	}
	type(line: string): void {
		this.child.stdin.write(`${line}\r`);
	}
	/** Ctrl-C, typed at the terminal: the PTY turns it into SIGINT for the foreground process. */
	interrupt(): void {
		this.child.stdin.write("\x03");
	}
	kill(): void {
		if (this.child.exitCode === null) this.child.kill("SIGKILL");
	}
}

beforeAll(async () => {
	const { ensureCheckoutStudioUiDir } = await import("./helpers/studio-ui-build.ts");
	await ensureCheckoutStudioUiDir();
}, 90_000);

afterEach(async () => {
	for (const pty of ptys.splice(0)) pty.kill();
	for (const done of cleanup.splice(0).reverse()) await done();
});

const git = (cwd: string, ...args: string[]): string => {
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
	if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
	return r.stdout.trim();
};

/** The dispatch summary line a terminal prints after each `dispatch`. */
const DISPATCH_JSON = /(\{"dispatch":\{[^\n]*\}\})/;
const PHRASE = /Type (APPROVE ATTEMPT [0-9a-f]{6}) to send exactly this brief/;

describe.skipIf(!hasScript || !haveGit)(
	"ENDOPHASIA-DISPATCH-001: governed builder/reviewer dispatch end to end",
	() => {
		it("dispatch, candidate, receipt, review and status stay separate records; every negative control fails closed", async () => {
			const base = realpathSync(mkdtempSync(join(process.env.ENDO_TEST_TMP ?? "/tmp", "endo-dispatch-e2e-")));
			cleanup.push(() => rmSync(base, { recursive: true, force: true }));
			const root = join(base, "store");
			const repo = join(base, "project");
			const builderWt = join(base, "builder");
			const reviewerWt = join(base, "reviewer");
			const env: NodeJS.ProcessEnv = {
				...process.env,
				HOME: base,
				XDG_DATA_HOME: join(base, "data"),
				XDG_CONFIG_HOME: join(base, "config"),
				XDG_STATE_HOME: join(base, "state"),
			};
			const endo = (...args: string[]): Record<string, any> => {
				const r = spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8", env, timeout: 60_000 });
				if (r.status !== 0) throw new Error(`endo ${args.join(" ")} exited ${r.status}: ${r.stderr}`);
				return r.stdout.trim() === "" ? {} : JSON.parse(r.stdout);
			};
			const endoRaw = (...args: string[]) =>
				spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8", env, timeout: 60_000 });

			// --- the repository: a primary checkout and two sibling worktrees (builder on a branch, reviewer detached) ---
			mkdirSync(repo);
			git(repo, "init", "-q", "-b", "main");
			spawnSync("sh", ["-c", "echo base > README.md"], { cwd: repo });
			git(repo, "add", "README.md");
			git(repo, "commit", "-q", "-m", "base");
			const baseCommit = git(repo, "rev-parse", "HEAD");
			git(repo, "worktree", "add", "-q", "-b", "build", builderWt);
			git(repo, "worktree", "add", "-q", "--detach", reviewerWt, baseCommit);

			// --- 1. task registration, attempts ---
			expect(endoRaw("store", "init", "--root", root, "--format", "per-attachment-v1").status).toBe(0);
			const projectId: string = endo("project", "add", "--root", root, "--name", "demo", "--path", repo).project.id;
			const task = endo("task", "add", "--root", root, "--project", projectId, "--title", "Add the build file").task;
			const taskId: string = task.id;
			const taskRevision: number = task.revision;
			const taskStatusAtStart: string = task.status;
			const prepare = (objective: string): string =>
				endo(
					"attempt",
					"prepare",
					"--root",
					root,
					"--project",
					projectId,
					"--task",
					taskId,
					"--objective",
					objective,
				).attempt.id;
			const builderAttempt = prepare("Build: add BUILT-BY-FAKE-CODEX.md and commit it.");
			const reviewerAttempt = prepare("Review the declared candidate read-only and report findings.");
			const strayAttempt = prepare("An attempt linked to the builder only, used by the negative controls.");

			// --- 2. two isolated worktree registrations ---
			const coordRevision = (): number => {
				const listed = endo("assign", "list", "--root", root, "--project", projectId);
				return listed.coordinationRevision as number;
			};
			endo(
				"worktree",
				"register",
				"--root",
				root,
				"--project",
				projectId,
				"--path",
				builderWt,
				"--revision",
				String(coordRevision()),
			);
			endo(
				"worktree",
				"register",
				"--root",
				root,
				"--project",
				projectId,
				"--path",
				reviewerWt,
				"--revision",
				String(coordRevision()),
			);

			// --- 3. builder assignment (rw) ---
			const builder = endo(
				"assign",
				"create",
				"--root",
				root,
				"--project",
				projectId,
				"--task",
				taskId,
				"--participant",
				"codex-builder",
				"--role",
				"builder",
				"--harness",
				"codex",
				"--worktree",
				builderWt,
				"--access",
				"rw",
				"--revision",
				String(coordRevision()),
				"--task-revision",
				String(taskRevision),
			).assignment;
			const assignmentOf = (id: string): Record<string, any> =>
				endo("assign", "show", "--root", root, "--assignment", id).assignment;
			const authorizationFile = (attemptId: string) =>
				join(root, "develop", "adapter-authorizations", `${attemptId}.authorized.json`);
			const routeFile = (attemptId: string) => join(root, "develop", "attempt-routes", `${attemptId}.route.json`);

			// --- 4. the Codex builder terminal (real `endo develop`, fake App Server that commits as a builder) ---
			const codex = new Pty(
				[
					"develop",
					"--harness",
					"codex",
					"--root",
					root,
					"--cwd",
					builderWt,
					"--executable",
					FAKE_CODEX,
					"--ephemeral",
					"--mode",
					"strict",
				],
				{ ...env, FAKE_CODEX_SCENARIO: "builder-commit" },
			);
			await codex.waitFor(/workbench: commands: .*dispatch <assignmentId> <attemptId>/);

			// --- 5. assignment binding, from the terminal's own `binding` line (read-only) ---
			codex.type("binding");
			const bindFlags = (
				await codex.waitFor(/endo assign bind --assignment <id> --revision <n> (--source [^\r\n]+)/)
			)[1]!
				.trim()
				.split(/\s+/);
			const bind = (assignmentId: string, flags: string[]) =>
				endo(
					"assign",
					"bind",
					"--root",
					root,
					"--assignment",
					assignmentId,
					"--revision",
					String(assignmentOf(assignmentId).revision),
					...flags,
				);
			const link = (assignmentId: string, attemptId: string) =>
				endo(
					"assign",
					"link",
					"--root",
					root,
					"--assignment",
					assignmentId,
					"--revision",
					String(assignmentOf(assignmentId).revision),
					"--attempt",
					attemptId,
				);
			bind(builder.assignmentId, bindFlags);
			link(builder.assignmentId, builderAttempt);

			const dispatchOn = async (
				term: Pty,
				assignmentId: string,
				attemptId: string,
				answer: (phrase: string) => string | Promise<string>,
			): Promise<Record<string, any>> => {
				term.type(`dispatch ${assignmentId} ${attemptId}`);
				// One waiter for whichever comes first: the question (its phrase) or an outcome with no question (refused in planning).
				const first = await term.waitFor(new RegExp(`${PHRASE.source}|${DISPATCH_JSON.source}`));
				if (first[1] === undefined) return JSON.parse(first[2] as string).dispatch as Record<string, any>;
				term.type(await answer(first[1]));
				return JSON.parse((await term.waitFor(DISPATCH_JSON))[1]!).dispatch;
			};

			// NC: a wrong phrase declines; nothing is claimed, recorded or sent.
			const wrong = await dispatchOn(codex, builder.assignmentId, builderAttempt, () => "APPROVE ATTEMPT 000000");
			expect(wrong).toMatchObject({ status: "declined", reason: "Approval phrase did not match." });
			expect(existsSync(routeFile(builderAttempt))).toBe(false);
			expect(existsSync(authorizationFile(builderAttempt))).toBe(false);

			// NC: a phrase seen for an earlier question is not this one's (replay): each plan has its own random code.
			let firstPhrase = "";
			const first = await dispatchOn(codex, builder.assignmentId, builderAttempt, (p) => {
				firstPhrase = p;
				return "no";
			});
			expect(first.status).toBe("declined");
			const replay = await dispatchOn(codex, builder.assignmentId, builderAttempt, (p) => {
				expect(p).not.toBe(firstPhrase);
				return firstPhrase;
			});
			expect(replay).toMatchObject({ status: "declined", reason: "Approval phrase did not match." });
			expect(existsSync(authorizationFile(builderAttempt))).toBe(false);

			// NC: `revoke` typed into an open dispatch question is still `revoke` (the page's pairing and any session authority end),
			// and the dispatch is declined; it is not taken as a wrong answer and left at that.
			const revokedBefore = codex.output.length;
			const revoked = await dispatchOn(codex, builder.assignmentId, builderAttempt, () => "revoke");
			expect(revoked).toMatchObject({ status: "declined", routeClaimed: false });
			expect(codex.output.slice(revokedBefore)).toMatch(
				/no session authority was in effect; the page is no longer paired/,
			);
			expect(existsSync(authorizationFile(builderAttempt))).toBe(false);

			// NC: the assignment changes while the question is open (stale revision): the correct phrase is refused at commitment.
			const stale = await dispatchOn(codex, builder.assignmentId, builderAttempt, (p) => {
				link(builder.assignmentId, strayAttempt); // an independent, revision-checked change by the operator
				return p;
			});
			expect(stale).toMatchObject({
				status: "refused",
				stage: "commit",
				routeClaimed: false,
				authorizationWritten: false,
			});
			expect(existsSync(authorizationFile(builderAttempt))).toBe(false);

			// NC: an unsupported harness (ACP) is refused, typed, before anything is read or recorded.
			const acp = new Pty(
				[
					"acp",
					"session",
					"--workbench",
					"--root",
					join(base, "acp-store"),
					"--cwd",
					builderWt,
					"--agent-command",
					process.execPath,
					"--agent-arg",
					FAKE_ACP,
				],
				env,
			);
			await acp.waitFor(/workbench: commands:/);
			acp.type(`dispatch ${builder.assignmentId} ${builderAttempt}`);
			expect(JSON.parse((await acp.waitFor(DISPATCH_JSON))[1]!).dispatch).toMatchObject({
				status: "refused",
				code: "harness-unsupported",
				routeClaimed: false,
				authorizationWritten: false,
			});
			acp.type("quit");
			await acp.exit;

			// --- 7/8. the builder dispatch: approved on the Codex terminal, accepted; the fake builder commits ---
			const accepted = await dispatchOn(codex, builder.assignmentId, builderAttempt, (p) => p);
			expect(accepted).toMatchObject({
				status: "accepted",
				stage: "transport",
				routeClaimed: true,
				outcomeRecorded: true,
			});
			const authorization = JSON.parse(readFileSync(authorizationFile(builderAttempt), "utf8"));
			expect(authorization).toMatchObject({
				attemptId: builderAttempt,
				assignmentId: builder.assignmentId,
				harnessFamily: "codex",
				mechanism: "terminal-phrase",
				approvedBy: "operator",
				via: "controlling-terminal",
				sessionGrantId: null,
			});
			const deadline = Date.now() + 20_000;
			while (git(builderWt, "rev-parse", "HEAD") === baseCommit && Date.now() < deadline) await sleep(50);
			const candidateCommit = git(builderWt, "rev-parse", "HEAD");
			expect(candidateCommit).not.toBe(baseCommit);
			expect(git(builderWt, "status", "--porcelain")).toBe("");

			// NC: the same attempt again (duplicate dispatch) is refused: its route is already claimed.
			const duplicate = await dispatchOn(codex, builder.assignmentId, builderAttempt, (p) => p);
			expect(duplicate).toMatchObject({ status: "refused" });
			expect(duplicate.code).toMatch(/already-authorized/);

			// --- 9. candidate declaration: a full immutable commit id, resolved to its tree ---
			const declared = endo(
				"candidate",
				"declare",
				"--root",
				root,
				"--project",
				projectId,
				"--task",
				taskId,
				"--worktree",
				builderWt,
				"--commit",
				candidateCommit,
				"--attempt",
				builderAttempt,
				"--revision",
				String(coordRevision()),
			);
			const candidateId: string = declared.candidate.candidateId;
			expect(declared.candidate).toMatchObject({
				kind: "git-commit",
				commitSha: candidateCommit,
				attemptId: builderAttempt,
			});

			// --- 10. attempt check: the host's own receipt at the clean candidate (a passing check of the builder's file) ---
			const check = endoRaw(
				"attempt",
				"check",
				"--root",
				root,
				"--attempt",
				builderAttempt,
				"--cwd",
				builderWt,
				"--",
				"git",
				"cat-file",
				"-e",
				"HEAD:BUILT-BY-FAKE-CODEX.md",
			);
			expect(check.status, check.stderr).toBe(0);
			const receipt = JSON.parse(check.stdout);

			// --- 11. reviewer assignment (ro), targeting exactly that candidate, in the reviewer's own worktree ---
			const reviewer = endo(
				"assign",
				"create",
				"--root",
				root,
				"--project",
				projectId,
				"--task",
				taskId,
				"--participant",
				"pi-reviewer",
				"--role",
				"reviewer",
				"--harness",
				"pi",
				"--worktree",
				reviewerWt,
				"--access",
				"ro",
				"--target-task",
				taskId,
				"--target-candidate",
				candidateId,
				"--revision",
				String(coordRevision()),
				"--task-revision",
				String(taskRevision),
			).assignment;
			const { installFakePi } = await import("./fixtures/fake-pi/install.ts");
			const fakePi = installFakePi("1.0.0");
			cleanup.push(() => fakePi.remove());
			const pi = new Pty(
				["develop", "--harness", "pi", "--root", root, "--cwd", reviewerWt, "--pi", fakePi.bin, "--mode", "strict"],
				env,
			);
			await pi.waitFor(/workbench: mode STRICT/);
			pi.type("binding");
			const piFlags = (await pi.waitFor(/endo assign bind --assignment <id> --revision <n> (--source [^\r\n]+)/))[1]!
				.trim()
				.split(/\s+/);
			expect(piFlags).toContain("pi-live");
			bind(reviewer.assignmentId, piFlags);
			link(reviewer.assignmentId, reviewerAttempt);

			// NC: wrong target binding: the builder's assignment (bound to the Codex session) cannot be dispatched from the Pi terminal.
			const wrongTarget = await dispatchOn(pi, builder.assignmentId, strayAttempt, (p) => p);
			// The builder's assignment is for Codex: a Pi session never sends it, whatever it is bound to.
			expect(wrongTarget).toMatchObject({
				status: "refused",
				stage: "plan",
				code: "harness-mismatch",
				routeClaimed: false,
			});
			expect(existsSync(routeFile(strayAttempt))).toBe(false);

			// NC: wrong reviewer attempt: an attempt not linked to the reviewer's assignment.
			const wrongAttempt = await dispatchOn(pi, reviewer.assignmentId, strayAttempt, (p) => p);
			expect(wrongAttempt).toMatchObject({ status: "refused", stage: "plan", code: "attempt-not-linked" });

			// NC: the reviewer's worktree is not at the candidate (still at the base commit).
			const notAtCandidate = await dispatchOn(pi, reviewer.assignmentId, reviewerAttempt, (p) => p);
			expect(notAtCandidate).toMatchObject({ status: "refused", stage: "plan", code: "target-candidate-mismatch" });
			// ... and at the candidate, but with an uncommitted change.
			git(reviewerWt, "checkout", "-q", "--detach", candidateCommit);
			spawnSync("sh", ["-c", "echo stray > STRAY.txt"], { cwd: reviewerWt });
			const dirty = await dispatchOn(pi, reviewer.assignmentId, reviewerAttempt, (p) => p);
			expect(dirty).toMatchObject({ status: "refused", code: "target-candidate-mismatch" });
			rmSync(join(reviewerWt, "STRAY.txt"));
			expect(existsSync(routeFile(reviewerAttempt))).toBe(false);

			// --- 12. reviewer dispatch, approved on the Pi terminal, at the exact clean candidate ---
			const reviewed = await dispatchOn(pi, reviewer.assignmentId, reviewerAttempt, (p) => p);
			expect(reviewed).toMatchObject({
				status: "accepted",
				stage: "transport",
				routeClaimed: true,
				outcomeRecorded: true,
			});
			expect(JSON.parse(readFileSync(authorizationFile(reviewerAttempt), "utf8"))).toMatchObject({
				attemptId: reviewerAttempt,
				assignmentId: reviewer.assignmentId,
				harnessFamily: "pi",
				mechanism: "terminal-phrase",
				approvedBy: "operator",
				via: "workbench-terminal",
				sessionGrantId: null,
			});
			await sleep(1500); // let the fake Pi's run finish
			expect(git(reviewerWt, "rev-parse", "HEAD")).toBe(candidateCommit);
			expect(git(reviewerWt, "status", "--porcelain")).toBe("");
			expect(git(builderWt, "rev-parse", "HEAD")).toBe(candidateCommit);
			// REVIEW-PILOT-001A: the Pi terminal recorded the reviewer worktree's Git state before and after the send, and the operator
			// records it once more after the run. The reading keeps intent, observation, enforcement and reports apart.
			expect(reviewed.observations).toEqual({ preTransport: "created", postTransport: "created" });
			const afterRun = endo("assign", "observe", "--root", root, "--attempt", reviewerAttempt);
			expect(afterRun).toMatchObject({
				written: "created",
				observation: { point: "after-run", recordedBy: "operator-cli", access: { osEnforced: "not-established" } },
			});
			expect(endoRaw("assign", "observe", "--root", root, "--attempt", reviewerAttempt).status).toBe(1);
			const reviewerEvidence = endo("assign", "evidence", "--root", root, "--attempt", reviewerAttempt).evidence;
			expect(
				reviewerEvidence.controllerObserved.points.map((p: any) => [p.point, p.record, p.binding, p.target]),
			).toEqual([
				["pre-transport", "recorded", "matches", "at-candidate-clean"],
				["post-transport", "recorded", "matches", "at-candidate-clean"],
				["after-run", "recorded", "matches", "at-candidate-clean"],
			]);
			expect(reviewerEvidence.controllerObserved.duringRun).toBe("no-difference-observed");
			// Pi has no read-only boundary and no sandbox report: intent only, and said so.
			expect(reviewerEvidence.osEnforced.readOnly).toBe("not-established");
			expect(reviewerEvidence.harnessReported.readOnly).toBe("not-reported");
			expect(reviewerEvidence.gaps).toEqual(
				expect.arrayContaining(["read-only-not-os-enforced", "harness-read-only-not-reported", "not-accepted"]),
			);
			// The Codex builder's own dispatch was observed too: its turn committed, so the tree changed across the send.
			const builderEvidence = endo("assign", "evidence", "--root", root, "--attempt", builderAttempt).evidence;
			expect(builderEvidence.controllerObserved.duringTransport).toBe("changed");
			expect(builderEvidence.gaps).not.toContain("read-only-not-os-enforced");

			// --- 13. the advisory review, recorded by the operator, bound to the exact candidate ---
			const review = endo(
				"review",
				"record",
				"--root",
				root,
				"--project",
				projectId,
				"--candidate-task",
				taskId,
				"--candidate",
				candidateId,
				"--participant",
				"pi-reviewer",
				"--verdict",
				"approve-advisory",
				"--summary",
				"Fake reviewer: no findings.",
				"--harness",
				"pi",
				"--assignment",
				reviewer.assignmentId,
				"--attempt",
				reviewerAttempt,
				"--worktree",
				reviewerWt,
			);

			// --- 14. the Coordinator status projection ---
			const status = endo("coordinator", "status", "--root", root, "--project", projectId, "--quiet");
			const coordination = endo(
				"coordinator",
				"coordination",
				"--root",
				root,
				"--project",
				projectId,
				"--quiet",
			).coordinatorCoordination;

			// --- 15. the records stay separate, and nothing moved that an operator did not move ---
			// Dispatch: one write-once authorisation and one outcome per dispatched attempt; none for the stray attempt.
			const authDir = join(root, "develop", "adapter-authorizations");
			expect(readdirSync(authDir).sort()).toEqual(
				[
					`${builderAttempt}.authorized.json`,
					`${builderAttempt}.outcome.json`,
					`${reviewerAttempt}.authorized.json`,
					`${reviewerAttempt}.outcome.json`,
				].sort(),
			);
			for (const attemptId of [builderAttempt, reviewerAttempt])
				expect(JSON.parse(readFileSync(join(authDir, `${attemptId}.outcome.json`), "utf8"))).toMatchObject({
					attemptId,
					status: "accepted",
					consequenceObserved: false,
					recordedBy: "controller",
				});
			// Candidate: declared by the operator, the builder's exact commit and tree.
			expect(declared.candidate.declaredBy).toBe("operator");
			expect(declared.candidate.treeSha).toBe(git(builderWt, "rev-parse", "HEAD^{tree}"));
			// Receipt: the host's observation of the check, at the candidate commit; only the builder's attempt has one.
			expect(receipt.receipt.receipt).toMatchObject({
				outcome: "passed",
				requestedBy: "operator",
				attemptId: builderAttempt,
			});
			expect(receipt.receipt.receipt.revision.commit).toBe(candidateCommit);
			expect(readdirSync(join(root, "develop", "receipts"))).toEqual([builderAttempt]);
			// Review: advisory, bound to the candidate's identity, in its own store, never a receipt.
			expect(review.review).toMatchObject({
				standing: "advisory-agent-review",
				recordedBy: "operator",
				candidateId,
				subject: { kind: "git-commit", commitSha: candidateCommit },
				checkout: { cleanAtCandidate: true },
			});
			expect(readdirSync(join(root, "develop", "coordination-reviews", projectId))).toEqual([
				`${review.review.reviewId}.json`,
			]);
			// The review references the controller's observations of its dispatch, and is still advisory.
			expect(review.review.checkout).toMatchObject({
				preObservationId: reviewerEvidence.controllerObserved.points[0].id,
				postObservationId: afterRun.observation.id,
			});
			expect(readdirSync(join(root, "develop", "adapter-observations")).sort()).toEqual(
				[
					`${builderAttempt}.post-transport.json`,
					`${builderAttempt}.pre-transport.json`,
					`${reviewerAttempt}.after-run.json`,
					`${reviewerAttempt}.post-transport.json`,
					`${reviewerAttempt}.pre-transport.json`,
				].sort(),
			);
			expect(existsSync(join(root, "develop", "receipts", reviewerAttempt))).toBe(false);
			// The Coordinator's projection shows each kind of record for what it is, and grants nothing.
			expect(coordination.authority).toMatchObject({
				assignmentIsAuthorization: false,
				grants: "none",
				writes: "none",
			});
			const projected = coordination.projects[0];
			const execution = Object.fromEntries(
				projected.assignments.flatMap((a: any) => a.attempts.map((t: any) => [t.attemptId, t.execution])),
			);
			expect(execution[builderAttempt]).toBe("adapter-accepted");
			expect(execution[reviewerAttempt]).toBe("adapter-accepted");
			expect(execution[strayAttempt]).not.toBe("adapter-accepted");
			expect(projected.tasks[0]).toMatchObject({ currentCandidateId: candidateId });
			expect(projected.tasks[0].candidates[0]).toMatchObject({
				candidateId,
				identity: "verified",
				receipts: "passing",
			});
			expect(projected.reviews).toHaveLength(1);
			expect(projected.reviews[0]).toMatchObject({ standing: "advisory-agent-review", candidateId });
			// No task status moved: not by dispatch, candidate, receipt or review.
			expect(status.coordinatorStatus.authority.grants).toBe("none");
			expect(endo("task", "show", "--root", root, "--project", projectId, "--task", taskId).task.status).toBe(
				taskStatusAtStart,
			);
			// Nothing was merged or promoted: the primary branch is where it started; the candidate is only on the builder's branch.
			expect(git(repo, "rev-parse", "main")).toBe(baseCommit);
			expect(git(repo, "rev-parse", "build")).toBe(candidateCommit);
			expect(git(reviewerWt, "rev-parse", "HEAD")).toBe(candidateCommit);
			expect(git(reviewerWt, "status", "--porcelain")).toBe("");

			// NC, after the records above are checked: on the Pi terminal too, `revoke` typed into an open dispatch question is read as
			// `revoke` and declines it. Then the terminal ending (Ctrl-C) while a dispatch question is open declines it cleanly: no
			// outcome is reported as unknown, and nothing is claimed, recorded or sent.
			const lateAttempt = prepare("Asked for on the Pi terminal and never approved.");
			link(reviewer.assignmentId, lateAttempt);
			const piRevokedBefore = pi.output.length;
			const piRevoked = await dispatchOn(pi, reviewer.assignmentId, lateAttempt, () => "revoke");
			expect(piRevoked).toMatchObject({ status: "declined", routeClaimed: false });
			expect(pi.output.slice(piRevokedBefore)).toContain(
				"no session control was in effect. That dispatch was declined.",
			);
			pi.type(`dispatch ${reviewer.assignmentId} ${lateAttempt}`);
			await pi.waitFor(PHRASE);
			const interruptedAt = pi.output.length;
			pi.interrupt();
			await Promise.race([pi.exit, sleep(30_000)]);
			expect(pi.child.exitCode ?? pi.child.signalCode).not.toBeNull();
			expect(pi.output.slice(interruptedAt)).not.toContain("dispatch failed before an outcome was known");
			expect(existsSync(routeFile(lateAttempt))).toBe(false);
			expect(existsSync(authorizationFile(lateAttempt))).toBe(false);

			codex.type("quit");
		}, 300_000);
	},
);
