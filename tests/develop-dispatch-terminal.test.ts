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
	endoCodexReadOnlyObserverV0,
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

interface FixtureOptionsV0 {
	intended?: "pi" | "codex" | "any" | null;
	accessIntent?: "read-write-intended" | "read-only-intended";
	sandboxMode?: "read-only" | "workspace-write";
	/** Bind the assignment to this Codex session first (default true). */
	bind?: boolean;
	/** REVIEW-PILOT-001B: the session's native escalation mode (default `operator`, an ordinary session). */
	nativeEscalation?: "operator" | "refused";
}

async function fixture(scenario = "default", opts: FixtureOptionsV0 = {}) {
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
		...(opts.sandboxMode === undefined ? {} : { sandboxMode: opts.sandboxMode }),
		...(opts.nativeEscalation === undefined ? {} : { nativeEscalation: opts.nativeEscalation }),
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
		participant: {
			participantId: "codex-participant",
			role: opts.accessIntent === "read-only-intended" ? "reviewer" : "builder",
			intendedHarnessFamily: opts.intended === undefined ? "codex" : opts.intended,
		},
		workspace: {
			worktreePath: realpathSync(repo),
			registration: "project-path",
			accessIntent: opts.accessIntent ?? "read-write-intended",
			pathHints: [],
			allowSharedWorktree: false,
		},
		targetCandidate: null,
	});
	if (!created.ok) throw new Error(created.code);
	const d = adapter.describe();
	let current = { assignmentId: created.value.assignmentId, revision: created.value.revision };
	if (opts.bind !== false) {
		const bound = coord.associateSession(current.assignmentId, current.revision, {
			source: "codex-live",
			sessionKey: endoAdapterSessionKeyV0(d.session) as string,
			attachmentId: d.attachment.attachmentId,
			instanceId: d.attachment.instanceId,
			runtimeFingerprintId: d.runtimeFingerprint.status === "identified" ? d.runtimeFingerprint.fingerprintId : null,
		});
		if (!bound.ok) throw new Error(bound.code);
		current = { assignmentId: bound.value.assignmentId, revision: bound.value.revision };
	}
	const linked = coord.linkAttempt(current.assignmentId, current.revision, prepared.value.id);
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
				accessEnforcement: "read-only-not-enforceable",
			},
			Date.now(),
		);
		expect(fake).toContain("line one\nline two\\x1b[31m red \\u202e rtl");
		expect(fake).toContain("session     s\\x0afake line");
		expect(fake).toContain("access      read-only INTENDED, NOT ENFORCED");
		expect(fake).not.toMatch(/[\u001b\u202e]/);
	});

	const neverAsked: EndoTerminalDispatchAskV0 = async () => {
		throw new Error("the operator must not be asked");
	};

	it("an assignment for another harness is refused before asking, whether or not it is bound", async () => {
		for (const bind of [false, true]) {
			const f = await fixture("default", { intended: "pi", bind });
			const out = await runEndoTerminalDispatchV0({
				root: f.root,
				adapter: f.adapter,
				assignmentId: f.assignmentId,
				attemptId: f.attemptId,
				via: "controlling-terminal",
				signal: new AbortController().signal,
				ask: neverAsked,
			});
			expect(out).toMatchObject({ status: "refused", stage: "plan", code: "harness-mismatch", routeClaimed: false });
			expect(existsSync(f.routeFile)).toBe(false);
			expect(existsSync(f.authFile)).toBe(false);
		}
		// `any` is for any harness.
		const any = await fixture("default", { intended: "any" });
		const out = await runEndoTerminalDispatchV0({
			root: any.root,
			adapter: any.adapter,
			assignmentId: any.assignmentId,
			attemptId: any.attemptId,
			via: "controlling-terminal",
			signal: new AbortController().signal,
			ask: async () => "no",
		});
		expect(out).toMatchObject({ status: "declined" });
	});

	it("a read-only assignment is refused on a writable Codex sandbox, and on Codex with no observation, before asking", async () => {
		const writable = await fixture("default", { accessIntent: "read-only-intended", sandboxMode: "workspace-write" });
		const observed = await runEndoTerminalDispatchV0({
			root: writable.root,
			adapter: writable.adapter,
			assignmentId: writable.assignmentId,
			attemptId: writable.attemptId,
			via: "controlling-terminal",
			signal: new AbortController().signal,
			observeReadOnly: endoCodexReadOnlyObserverV0(() => writable.adapter.liveView()),
			ask: neverAsked,
		});
		expect(observed).toMatchObject({
			status: "refused",
			stage: "plan",
			code: "access-not-enforced",
			routeClaimed: false,
		});
		// A caller that passes no observation does not get a Codex read-only dispatch either: Codex can be observed, so it must be.
		const unobserved = await runEndoTerminalDispatchV0({
			root: writable.root,
			adapter: writable.adapter,
			assignmentId: writable.assignmentId,
			attemptId: writable.attemptId,
			via: "controlling-terminal",
			signal: new AbortController().signal,
			ask: neverAsked,
		});
		expect(unobserved).toMatchObject({ status: "refused", stage: "plan", code: "access-not-enforced" });
		expect(existsSync(writable.routeFile)).toBe(false);
		expect(existsSync(writable.authFile)).toBe(false);
	});

	it("a read-only assignment on a Codex session observed read-only says so in the question and can be sent", async () => {
		const f = await fixture("default", {
			accessIntent: "read-only-intended",
			sandboxMode: "read-only",
			nativeEscalation: "refused",
		});
		let shown = "";
		const out = await runEndoTerminalDispatchV0({
			root: f.root,
			adapter: f.adapter,
			assignmentId: f.assignmentId,
			attemptId: f.attemptId,
			via: "controlling-terminal",
			signal: new AbortController().signal,
			observeReadOnly: endoCodexReadOnlyObserverV0(() => f.adapter.liveView()),
			observeNativeEscalation: () => f.adapter.nativeEscalation,
			ask: async (text) => {
				shown = text;
				return phraseIn(text);
			},
		});
		expect(shown).toContain("access      read-only, observed: this session's own sandbox reports read-only");
		expect(out).toMatchObject({ status: "accepted", stage: "transport", routeClaimed: true });
	});

	it("a route record that cannot be read is refused before asking; it is never taken as absent", async () => {
		const f = await fixture();
		mkdirSync(join(f.root, "develop", "attempt-routes"), { recursive: true });
		writeFileSync(f.routeFile, "{ not json");
		const out = await runEndoTerminalDispatchV0({
			root: f.root,
			adapter: f.adapter,
			assignmentId: f.assignmentId,
			attemptId: f.attemptId,
			via: "controlling-terminal",
			signal: new AbortController().signal,
			ask: neverAsked,
		});
		expect(out).toMatchObject({ status: "refused", stage: "plan", code: "unreadable", routeClaimed: false });
		expect(existsSync(f.authFile)).toBe(false);
		expect(readFileSync(f.routeFile, "utf8")).toBe("{ not json");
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
