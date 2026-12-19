// ENDOPHASIA-REVIEW-PILOT-001B-R, Phase 4: the reviewer session through its real entrypoints, on a real controlling terminal (PTY).
//
// Real: the `endo` CLI process (`endo codex session --workbench --reviewer --sandbox read-only` and `endo develop --harness codex
// --reviewer --sandbox read-only`), its terminal, its loopback workbench, Git, every store, and the Codex adapter talking to a child
// process: the fake App Server (tests/fixtures/fake-codex-app-server.mjs), which sends a command, a file-change and a permissions request
// on the dispatched turn and logs every reply it is given. Scripted: the operator's typing. No model is called. Nothing here shows that a
// real Codex obeys a refusal: the fake's behaviour after a decline is the fake's.

import { type ChildProcessWithoutNullStreams, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { readEndoAdapterDispatchEvidenceV0 } from "../adapters/develop/dispatch-observations.ts";
import { DevelopAttemptsServiceV0 } from "../runtime/contracts/develop-attempts.ts";
import { DevelopAttemptsStoreV0 } from "../storage/develop-attempts.ts";
import { DevelopCoordinationStoreV0 } from "../storage/develop-coordination.ts";
import { DevelopTasksStoreV0 } from "../storage/develop-tasks.ts";

const CLI = fileURLToPath(new URL("../cli/index.ts", import.meta.url));
const FAKE_CODEX = fileURLToPath(new URL("./fixtures/fake-codex-app-server.mjs", import.meta.url));
const hasScript = spawnSync("script", ["--version"]).status === 0;
const haveGit = spawnSync("git", ["--version"]).status === 0;
const ansi = /\x1b\[[0-9;?]*[A-Za-z]/g;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const cleanup: (() => void | Promise<void>)[] = [];
const ptys: Pty[] = [];

class Pty {
	output = "";
	private consumed = 0;
	readonly child: ChildProcessWithoutNullStreams;
	readonly exit: Promise<number | null>;
	constructor(command: string, env: NodeJS.ProcessEnv) {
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
	kill(): void {
		if (this.child.exitCode === null) this.child.kill("SIGKILL");
	}
}

const temp = (prefix: string) => {
	const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
	cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
	return dir;
};
const sq = (s: string) => `'${s.replace(/'/g, "'\\''")}'`;
const git = (cwd: string, ...args: string[]) => {
	const r = spawnSync("git", ["-C", cwd, ...args], { encoding: "utf8" });
	if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
	return r.stdout.trim();
};

beforeAll(async () => {
	const { ensureCheckoutStudioUiDir } = await import("./helpers/studio-ui-build.ts");
	await ensureCheckoutStudioUiDir();
}, 90_000);

afterEach(async () => {
	for (const pty of ptys.splice(0)) pty.kill();
	for (const done of cleanup.splice(0).reverse()) await done();
});

interface WireLineV0 {
	direction: string;
	id?: string;
	msg?: { method?: string };
	result?: Record<string, unknown>;
	error?: Record<string, unknown>;
}
/** The fake's wire log (one JSON array, rewritten after each message); a file caught mid-write is read again on the next poll. */
const wire = (logFile: string): WireLineV0[] => {
	if (!existsSync(logFile)) return [];
	try {
		return JSON.parse(readFileSync(logFile, "utf8")) as WireLineV0[];
	} catch {
		return [];
	}
};
const replies = (logFile: string) => wire(logFile).filter((l) => l.direction === "server-request-reply");
const turnStarts = (logFile: string) =>
	wire(logFile).filter((l) => l.direction === "in" && l.msg?.method === "turn/start");

const acceptsSomething = (r: Record<string, unknown> | undefined): boolean => {
	if (r === undefined) return false;
	if (r.decision === "accept" || r.decision === "acceptForSession" || r.decision === "approved") return true;
	const perms = r.permissions as Record<string, unknown> | undefined;
	return perms !== undefined && Object.keys(perms).length > 0;
};

/** The store's project, task, attempt, candidate and a read-only Codex reviewer assignment pinned to it (not yet bound). */
function prepareReviewerAssignment(root: string, repo: string) {
	const tasks = new DevelopTasksStoreV0(root);
	const project = tasks.registerProject({ name: "demo", path: repo, observedGitRoot: repo });
	if (!project.ok) throw new Error(project.code);
	const task = tasks.createTask(project.value.id, { title: "review", description: "d" });
	if (!task.ok) throw new Error(task.code);
	const prepared = new DevelopAttemptsServiceV0(tasks, new DevelopAttemptsStoreV0(root)).prepare(
		project.value.id,
		task.value.id,
		{ objective: "Review the candidate. Do not change any file." },
	);
	if (!prepared.ok) throw new Error(prepared.code);
	const coord = new DevelopCoordinationStoreV0(root);
	const c1 = coord.declareCandidate({
		expectedFileRevision: 0,
		projectId: project.value.id,
		taskId: task.value.id,
		candidate: {
			kind: "git-commit",
			commonDir: realpathSync(join(repo, ".git")),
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
			accessIntent: "read-only-intended",
			pathHints: [],
			allowSharedWorktree: false,
		},
		targetCandidate: { taskId: task.value.id, candidateId: c1.value.candidateId },
	});
	if (!created.ok) throw new Error(`${created.code} ${created.detail ?? ""}`);
	return {
		coord,
		assignmentId: created.value.assignmentId,
		revision: created.value.revision,
		attemptId: prepared.value.id,
	};
}

/** Bind the assignment to the session the terminal's `binding` command names, and link the attempt (what `endo assign bind/link` do). */
async function bindFromTerminal(term: Pty, a: ReturnType<typeof prepareReviewerAssignment>): Promise<void> {
	term.type("binding");
	const m = await term.waitFor(
		/--source (\S+) --session-key (\S+) --attachment (\S+) --instance (\S+)(?: --fingerprint (\S+))?/,
	);
	const bound = a.coord.associateSession(a.assignmentId, a.revision, {
		source: m[1] as "codex-live",
		sessionKey: m[2] as string,
		attachmentId: m[3] as string,
		instanceId: m[4] as string,
		runtimeFingerprintId: m[5] ?? null,
	});
	if (!bound.ok) throw new Error(bound.code);
	const linked = a.coord.linkAttempt(bound.value.assignmentId, bound.value.revision, a.attemptId);
	if (!linked.ok) throw new Error(linked.code);
}

function launch(entry: "codex-session" | "develop", opts: { reviewer: boolean; scenario?: string }) {
	const root = temp("endo-001b-r-pty-store-");
	const repo = temp("endo-001b-r-pty-repo-");
	git(repo, "init", "-q");
	writeFileSync(join(repo, "README.md"), "candidate\n");
	git(repo, "add", ".");
	git(repo, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-q", "-m", "init");
	const logFile = join(temp("endo-001b-r-pty-wire-"), "wire.json");
	const head = entry === "codex-session" ? ["codex", "session", "--workbench"] : ["develop", "--harness", "codex"];
	const cmd = [
		sq(process.execPath),
		sq(CLI),
		...head,
		"--root",
		sq(root),
		"--cwd",
		sq(repo),
		"--executable",
		sq(FAKE_CODEX),
		"--sandbox",
		"read-only",
		"--ephemeral",
		...(opts.reviewer ? ["--reviewer"] : ["--mode", "strict"]),
	].join(" ");
	const term = new Pty(cmd, {
		...process.env,
		FAKE_CODEX_SCENARIO: opts.scenario ?? "native-approval-trio",
		FAKE_CODEX_LOG_FILE: logFile,
		ENDO_DIGEST_KEY_FILE: join(temp("endo-001b-r-pty-key-"), "digest-key.json"),
		GIT_AUTHOR_NAME: "t",
		GIT_AUTHOR_EMAIL: "t@example.invalid",
		GIT_COMMITTER_NAME: "t",
		GIT_COMMITTER_EMAIL: "t@example.invalid",
	});
	return { root, repo, logFile, term };
}

describe.skipIf(!hasScript || !haveGit)(
	"REVIEW-PILOT-001B-R Phase 4: the reviewer session on a real terminal (PTY)",
	() => {
		for (const entry of ["codex-session", "develop"] as const) {
			it(`${entry === "codex-session" ? "endo codex session --workbench" : "endo develop --harness codex"} --reviewer --sandbox read-only: fixed before any request, refuses all three on the wire, never asks, dispatches read-only work, grants a page nothing`, async () => {
				const { root, repo, logFile, term } = launch(entry, { reviewer: true });
				// The mode is fixed and said before the session is ready; Strict is the default and nothing carries session authority.
				await term.waitFor(
					/Reviewer session: every native Codex escalation is refused for the life of this session/,
				);
				const baseUrl = (
					await term.waitFor(/workbench: (http:\/\/127\.0\.0\.1:\d+\/[A-Za-z0-9_-]+)\//)
				)[1] as string;
				await term.waitFor(/mode STRICT/);
				const code = (await term.waitFor(/workbench: pairing code ([A-Za-z0-9-]+)\s+/))[1] as string;
				await term.waitFor(/workbench: commands: pair \| status/);
				expect(term.output).not.toMatch(/ALSO GRANTS SESSION AUTHORITY/);
				expect(term.output).toMatch(
					/Every native Codex request is refused by this reviewer session; none is asked here/,
				);
				term.type("control");
				await term.waitFor(/refused: a reviewer session grants no page session authority/);

				// Governed read-only dispatch from this terminal.
				const a = prepareReviewerAssignment(root, repo);
				await bindFromTerminal(term, a);
				term.type(`dispatch ${a.assignmentId} ${a.attemptId}`);
				const phrase = (await term.waitFor(/Type (.+?) to send exactly this brief/))[1] as string;
				await term.waitFor(/dispatch-approval>/);
				term.type(phrase);
				await term.waitFor(/dispatch: accepted/);
				const deadline = Date.now() + 15_000;
				while (replies(logFile).length < 3 && Date.now() < deadline) await sleep(50);

				// Every request was refused on the wire; none was ever offered to the operator.
				const sent = replies(logFile);
				expect(sent.map((r) => r.id)).toEqual([
					expect.stringMatching(/-cmd$/),
					expect.stringMatching(/-file$/),
					expect.stringMatching(/-perm$/),
				]);
				for (const r of sent) expect(acceptsSomething(r.result)).toBe(false);
				expect(sent[0]?.result).toMatchObject({ decision: "decline" });
				expect(sent[1]?.result).toMatchObject({ decision: "decline" });
				expect(sent[2]?.result).toMatchObject({ permissions: {} });
				expect(term.output).not.toMatch(/native-approval>|NATIVE CODEX APPROVAL REQUEST/);
				const e = readEndoAdapterDispatchEvidenceV0(root, a.attemptId);
				expect(e.nativeEscalation.session).toBe("refused-for-session-at-every-sample");
				expect(e.nativeEscalation.requests.map((r) => [r.resolution, r.attribution, r.reply])).toEqual([
					["policy-refused", "this-turn", "sent"],
					["policy-refused", "this-turn", "sent"],
					["policy-refused", "this-turn", "sent"],
				]);

				// A paired page holds no authority: its prompt is a request the operator must approve here, and declined, nothing is sent.
				const origin = new URL(baseUrl).origin;
				const paired = await fetch(`${baseUrl}/api/v0/workbench/pair`, {
					method: "POST",
					headers: { "content-type": "application/json", origin },
					body: JSON.stringify({ code }),
				});
				expect(paired.status).toBe(200);
				const { grant } = (await paired.json()) as { grant: string };
				const starts = turnStarts(logFile).length;
				const proposed = await fetch(`${baseUrl}/api/v0/workbench/prompt/propose`, {
					method: "POST",
					headers: { "content-type": "application/json", origin, "x-endo-grant": grant },
					body: JSON.stringify({ message: "UNCONFIRMED_PAGE_PROMPT" }),
				});
				expect(proposed.status).toBe(202);
				await term.waitFor(/GOVERNED APPROVAL REQUIRED/);
				term.type("no");
				await sleep(500);
				expect(turnStarts(logFile).length).toBe(starts);

				term.type("quit");
				expect(await term.exit).toBe(0);
			}, 90_000);
		}

		it("001B-R2 A1: requests that name no thread are refused on the wire and recorded as session-level, never this turn's", async () => {
			const { root, repo, logFile, term } = launch("codex-session", {
				reviewer: true,
				scenario: "native-approval-trio,request-thread-omitted",
			});
			await term.waitFor(/workbench: commands: pair \| status/);
			const a = prepareReviewerAssignment(root, repo);
			await bindFromTerminal(term, a);
			term.type(`dispatch ${a.assignmentId} ${a.attemptId}`);
			const phrase = (await term.waitFor(/Type (.+?) to send exactly this brief/))[1] as string;
			await term.waitFor(/dispatch-approval>/);
			term.type(phrase);
			await term.waitFor(/dispatch: accepted/);
			const deadline = Date.now() + 15_000;
			while (replies(logFile).length < 3 && Date.now() < deadline) await sleep(50);
			const sent = replies(logFile);
			expect(sent).toHaveLength(3);
			for (const r of sent) expect(acceptsSomething(r.result)).toBe(false);
			expect(term.output).not.toMatch(/native-approval>|NATIVE CODEX APPROVAL REQUEST/);
			const e = readEndoAdapterDispatchEvidenceV0(root, a.attemptId);
			expect(e.nativeEscalation.requests.map((r) => [r.thread, r.attribution, r.resolution])).toEqual([
				["missing", "session", "policy-refused"],
				["missing", "session", "policy-refused"],
				["missing", "session", "policy-refused"],
			]);
			term.type("quit");
			expect(await term.exit).toBe(0);
		}, 90_000);

		it("negative control: the same read-only assignment from an ordinary read-only session is refused before the operator is asked", async () => {
			const { root, repo, term } = launch("codex-session", { reviewer: false });
			await term.waitFor(/workbench: commands: pair \| control/);
			expect(term.output).not.toMatch(/Reviewer session/);
			const a = prepareReviewerAssignment(root, repo);
			await bindFromTerminal(term, a);
			term.type(`dispatch ${a.assignmentId} ${a.attemptId}`);
			await term.waitFor(/"code":"native-escalation-open"/);
			expect(term.output).not.toMatch(/dispatch-approval>/);
			expect(term.output).toMatch(/endo codex session --workbench --reviewer --sandbox read-only/);
			term.type("quit");
			expect(await term.exit).toBe(0);
		}, 90_000);
	},
);
