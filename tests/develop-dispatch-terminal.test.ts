// ENDOPHASIA-DISPATCH-001: the terminal dispatch module's own controls, against a real Codex adapter (fake App Server process) and
// the real governed dispatcher and stores. Only the operator's typing is scripted: `ask` stands in for the terminal's one question.

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { runCodexLocalProtocolCheckV0 } from "../adapters/codex/checks.ts";
import { CodexDevelopAdapterV0 } from "../adapters/codex/develop-adapter.ts";
import {
	ENDO_TERMINAL_DISPATCH_ACP_REFUSAL_V0,
	type EndoTerminalDispatchAskV0,
	endoTerminalDispatchQuestionV0,
	endoTerminalDispatchReportV0,
	parseEndoTerminalDispatchLineV0,
	runEndoTerminalDispatchV0,
} from "../cli/assignment-dispatch-terminal.ts";
import { endoAdapterSessionKeyV0 } from "../protocol/develop-adapter.ts";
import { DevelopAttemptsServiceV0 } from "../runtime/contracts/develop-attempts.ts";
import { DevelopAttemptsStoreV0 } from "../storage/develop-attempts.ts";
import { DevelopCoordinationStoreV0 } from "../storage/develop-coordination.ts";
import { DevelopTasksStoreV0 } from "../storage/develop-tasks.ts";

const FAKE_CODEX = fileURLToPath(new URL("./fixtures/fake-codex-app-server.mjs", import.meta.url));
const haveGit = spawnSync("git", ["--version"]).status === 0;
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

async function fixture(scenario = "default") {
	const base = realpathSync(mkdtempSync(join(tmpdir(), "endo-dispatch-terminal-")));
	cleanups.push(() => rmSync(base, { recursive: true, force: true }));
	const root = join(base, "store");
	const repo = join(base, "repo");
	mkdirSync(root);
	mkdirSync(repo);
	git(repo, "init", "-q");
	writeFileSync(join(repo, "README.md"), "x\n");
	git(repo, "add", ".");
	git(repo, "commit", "-q", "-m", "init");
	const tasks = new DevelopTasksStoreV0(root);
	const project = tasks.registerProject({ name: "demo", path: repo, observedGitRoot: repo });
	if (!project.ok) throw new Error(project.code);
	const task = tasks.createTask(project.value.id, { title: "t", description: "d" });
	if (!task.ok) throw new Error(task.code);
	const attempts = new DevelopAttemptsStoreV0(root);
	const prepared = new DevelopAttemptsServiceV0(tasks, attempts).prepare(project.value.id, task.value.id, {
		objective: "o",
	});
	if (!prepared.ok) throw new Error(prepared.code);
	const env = { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "", FAKE_CODEX_SCENARIO: "default" };
	const check = await runCodexLocalProtocolCheckV0({
		root,
		attachment: "codex.terminal",
		executable: FAKE_CODEX,
		checkCwd: repo,
		env,
	});
	const adapter = new CodexDevelopAdapterV0({
		root,
		attachmentId: "codex.terminal",
		projectScope: repo,
		executable: FAKE_CODEX,
		env: { ...env, FAKE_CODEX_SCENARIO: scenario },
		fingerprint: check.fingerprint,
		capabilityState: check.capabilityState,
	});
	await adapter.open();
	cleanups.push(async () => {
		await adapter.close();
	});
	const coord = new DevelopCoordinationStoreV0(root);
	const created = coord.createAssignment({
		expectedFileRevision: 0,
		expectedTaskRevision: 0,
		projectId: project.value.id,
		taskId: task.value.id,
		participant: { participantId: "codex-builder", role: "builder", intendedHarnessFamily: "codex" },
		workspace: {
			worktreePath: realpathSync(repo),
			registration: "project-path",
			accessIntent: "read-write-intended",
			pathHints: [],
			allowSharedWorktree: false,
		},
		targetCandidate: null,
	});
	if (!created.ok) throw new Error(created.code);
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
	const routeFile = join(root, "develop", "attempt-routes", `${prepared.value.id}.route.json`);
	const authFile = join(root, "develop", "adapter-authorizations", `${prepared.value.id}.authorized.json`);
	const outcomeFile = join(root, "develop", "adapter-authorizations", `${prepared.value.id}.outcome.json`);
	return {
		root,
		adapter,
		assignmentId: linked.value.assignmentId,
		attemptId: prepared.value.id,
		routeFile,
		authFile,
		outcomeFile,
	};
}

/** The phrase the question asked for, read from the text the terminal would show. */
const phraseIn = (text: string): string => /Type (APPROVE ATTEMPT [0-9a-f]{6}) to send/.exec(text)?.[1] ?? "";

describe.skipIf(!haveGit)("ENDOPHASIA-DISPATCH-001: terminal dispatch controls", () => {
	it("parses only `dispatch <assignmentId> <attemptId>`", () => {
		expect(parseEndoTerminalDispatchLineV0("prompt dispatch a b")).toBeNull();
		expect(parseEndoTerminalDispatchLineV0("dispatch")).toEqual({ kind: "usage" });
		expect(parseEndoTerminalDispatchLineV0("dispatch a")).toEqual({ kind: "usage" });
		expect(parseEndoTerminalDispatchLineV0("dispatch a b c")).toEqual({ kind: "usage" });
		expect(parseEndoTerminalDispatchLineV0("  dispatch   a   b ")).toEqual({
			kind: "dispatch",
			assignmentId: "a",
			attemptId: "b",
		});
	});

	it("an expired question declines, records nothing and sends nothing, even if the right phrase comes late", async () => {
		const f = await fixture();
		let shown = "";
		const ask: EndoTerminalDispatchAskV0 = (text, signal) =>
			new Promise((resolve) => {
				shown = text;
				// The operator types the right phrase only after the window has ended: the question is already gone.
				signal.addEventListener("abort", () => resolve(null), { once: true });
			});
		const out = await runEndoTerminalDispatchV0({
			root: f.root,
			adapter: f.adapter,
			assignmentId: f.assignmentId,
			attemptId: f.attemptId,
			via: "controlling-terminal",
			signal: new AbortController().signal,
			approvalWindowMs: 200,
			ask,
		});
		expect(phraseIn(shown)).toMatch(/^APPROVE ATTEMPT [0-9a-f]{6}$/);
		expect(out).toMatchObject({ status: "declined", reason: "expired", routeClaimed: false });
		expect(existsSync(f.routeFile)).toBe(false);
		expect(existsSync(f.authFile)).toBe(false);
	});

	it("an answer given after the window, even the right phrase, declines (the clock is checked when the answer arrives)", async () => {
		const f = await fixture();
		let t = 1_000_000;
		const out = await runEndoTerminalDispatchV0({
			root: f.root,
			adapter: f.adapter,
			assignmentId: f.assignmentId,
			attemptId: f.attemptId,
			via: "controlling-terminal",
			signal: new AbortController().signal,
			approvalWindowMs: 60_000,
			now: () => t,
			ask: async (text) => {
				t += 60_001;
				return phraseIn(text);
			},
		});
		expect(out).toMatchObject({ status: "declined", routeClaimed: false });
		expect(existsSync(f.authFile)).toBe(false);
	});

	it("cancellation while the question is open (the terminal closing) declines; nothing is recorded or sent", async () => {
		const f = await fixture();
		const closing = new AbortController();
		const out = await runEndoTerminalDispatchV0({
			root: f.root,
			adapter: f.adapter,
			assignmentId: f.assignmentId,
			attemptId: f.attemptId,
			via: "controlling-terminal",
			signal: closing.signal,
			ask: (_text, signal) =>
				new Promise((resolve) => {
					signal.addEventListener("abort", () => resolve(null), { once: true });
					setTimeout(() => closing.abort(), 20);
				}),
		});
		expect(out).toMatchObject({ status: "declined", reason: "aborted", routeClaimed: false });
		expect(existsSync(f.routeFile)).toBe(false);
		expect(existsSync(f.authFile)).toBe(false);
	});

	it("each plan has its own unpredictable phrase; one plan's phrase does not approve the next", async () => {
		const f = await fixture();
		const phrases: string[] = [];
		for (let i = 0; i < 3; i += 1) {
			const out = await runEndoTerminalDispatchV0({
				root: f.root,
				adapter: f.adapter,
				assignmentId: f.assignmentId,
				attemptId: f.attemptId,
				via: "controlling-terminal",
				signal: new AbortController().signal,
				ask: async (text) => {
					phrases.push(phraseIn(text));
					return phrases.length > 1 ? (phrases[0] as string) : "no";
				},
			});
			expect(out.status).toBe("declined");
		}
		expect(new Set(phrases).size).toBe(3);
		expect(existsSync(f.authFile)).toBe(false);
	});

	it("an adapter failure after sending is `unknown`, recorded once; the same dispatch again is refused and sends nothing", async () => {
		const f = await fixture("disconnect-mid-turn");
		const approveRight: EndoTerminalDispatchAskV0 = async (text) => phraseIn(text);
		const first = await runEndoTerminalDispatchV0({
			root: f.root,
			adapter: f.adapter,
			assignmentId: f.assignmentId,
			attemptId: f.attemptId,
			via: "controlling-terminal",
			signal: new AbortController().signal,
			ask: approveRight,
		});
		expect(first).toMatchObject({ status: "unknown", stage: "transport", routeClaimed: true });
		const outcome = JSON.parse(readFileSync(f.outcomeFile, "utf8"));
		expect(outcome).toMatchObject({ status: "unknown", consequenceObserved: false, recordedBy: "controller" });
		const report = endoTerminalDispatchReportV0(first, f);
		expect(report.words).toMatch(/^dispatch: unknown\. .*will not be retried/);
		expect(JSON.parse(report.json).dispatch).toMatchObject({ status: "unknown", outcomeRecorded: true });

		let asked = false;
		const again = await runEndoTerminalDispatchV0({
			root: f.root,
			adapter: f.adapter,
			assignmentId: f.assignmentId,
			attemptId: f.attemptId,
			via: "controlling-terminal",
			signal: new AbortController().signal,
			ask: async (text) => {
				asked = true;
				return phraseIn(text);
			},
		});
		expect(again).toMatchObject({ status: "refused", authorizationWritten: false });
		// Refused while planning: the operator is not even asked to approve a send that cannot happen.
		expect(again).toMatchObject({ stage: "plan", code: "already-authorized", routeClaimed: false });
		expect(asked).toBe(false);
		// The outcome record of the first send is unchanged: written once, never rewritten by the repeat.
		expect(JSON.parse(readFileSync(f.outcomeFile, "utf8"))).toEqual(outcome);
	});

	it("the question shows the plan whole, and escapes control characters a record might carry", async () => {
		const f = await fixture();
		let shown = "";
		await runEndoTerminalDispatchV0({
			root: f.root,
			adapter: f.adapter,
			assignmentId: f.assignmentId,
			attemptId: f.attemptId,
			via: "controlling-terminal",
			signal: new AbortController().signal,
			ask: async (text) => {
				shown = text;
				return "no";
			},
		});
		for (const field of [
			f.assignmentId,
			f.attemptId,
			"--- the exact brief, sent as the prompt ---",
			"A session authority does not cover it.",
		])
			expect(shown).toContain(field);
		const fake = endoTerminalDispatchQuestionV0(
			{
				assignmentId: "a",
				assignmentRevision: 1,
				projectId: "p",
				taskId: "t",
				taskRevision: 0,
				attemptId: "x",
				brief: "line one\nline two\u001b[31m red \u202e rtl",
				briefSha256: "",
				proposalDigest: "d",
				harnessFamily: "codex",
				source: "codex-live",
				controlPath: "codex-live-controller",
				sessionKey: "s\nfake line",
				attachmentId: "att",
				launchId: "l",
				instanceId: "i",
				runtimeFingerprintId: "f",
				worktreePath: "/w",
				verifiedCandidates: new Map(),
				request: { kind: "prompt", message: "" },
				payloadDigest: "",
				requiredPhrase: "APPROVE ATTEMPT abcdef",
			},
			Date.now(),
		);
		expect(fake).toContain("line one\nline two\\x1b[31m red \\u202e rtl");
		expect(fake).toContain("session     s\\x0afake line");
		expect(fake).not.toMatch(/[\u001b\u202e]/);
	});

	it("the ACP refusal is typed and says nothing was read, recorded or sent", () => {
		const report = endoTerminalDispatchReportV0(ENDO_TERMINAL_DISPATCH_ACP_REFUSAL_V0, {
			assignmentId: "a",
			attemptId: "b",
		});
		expect(JSON.parse(report.json).dispatch).toEqual({
			status: "refused",
			assignmentId: "a",
			attemptId: "b",
			stage: "plan",
			code: "harness-unsupported",
			routeClaimed: false,
			authorizationWritten: false,
			detail: ENDO_TERMINAL_DISPATCH_ACP_REFUSAL_V0.detail,
		});
		expect(report.words).toMatch(/^dispatch: refused \(plan\/harness-unsupported\)/);
	});
});
