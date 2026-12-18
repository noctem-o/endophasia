// Real PTY controlling-terminal integration test for `endo develop --harness codex` / `endo codex session --workbench`.
// Proves the real authority boundary: prompts are proposed over HTTP, approved ONLY by typing the exact phrase on the
// process's controlling terminal, native Codex ServerRequests are approved ONLY on the terminal (`ALLOW ONCE` and the request's own code), and
// the process shuts down cleanly releasing the event-store writer lock.

import { type ChildProcessWithoutNullStreams, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { endoStoreSessionLogV0 } from "../storage/event-store-read.ts";
import { attachEndoEventStoreWriterV0 } from "../storage/store-format-write.ts";
import { readWorkbenchStatus, readWorkbenchTranscript } from "../studio-ui/src/model/workbench-wire.ts";

const CLI = fileURLToPath(new URL("../cli/index.ts", import.meta.url));
const FAKE_CODEX = fileURLToPath(new URL("./fixtures/fake-codex-app-server.mjs", import.meta.url));
const hasScript = spawnSync("script", ["--version"]).status === 0;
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
			if (Date.now() > deadline || this.child.exitCode !== null) {
				throw new Error(`pattern ${pattern} not seen; output so far:\n${this.output.slice(-2000)}`);
			}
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
	const dir = mkdtempSync(join(tmpdir(), prefix));
	cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
	return dir;
};

beforeAll(async () => {
	const { ensureCheckoutStudioUiDir } = await import("./helpers/studio-ui-build.ts");
	await ensureCheckoutStudioUiDir();
}, 90_000);

afterEach(async () => {
	for (const pty of ptys.splice(0)) pty.kill();
	for (const done of cleanup.splice(0).reverse()) await done();
});

const sq = (s: string) => `'${s.replace(/'/g, "'\\''")}'`;

describe.skipIf(!hasScript)("endo develop --harness codex controlling-terminal workbench (PTY)", () => {
	it.each(["session", "workbench"])("refuses %s on a busy legacy root before the offline check", async (mode) => {
		const root = temp("endo-codex-pty-legacy-store-");
		const cwd = temp("endo-codex-pty-legacy-cwd-");
		const wireLog = join(cwd, "wire.json");
		const records = join(root, "harness", "codex.default", "records.log");
		mkdirSync(join(root, "events"));
		const writer = attachEndoEventStoreWriterV0(root, "pi.test");
		const common = ["--root", sq(root), "--cwd", sq(cwd), "--executable", sq(FAKE_CODEX)];
		const cli = [sq(process.execPath), sq(CLI), "codex"];
		const env = { ...process.env, FAKE_CODEX_SCENARIO: "default", FAKE_CODEX_LOG_FILE: wireLog };
		try {
			expect(writer.mode).toBe("legacy");
			const args = ["session", ...(mode === "workbench" ? ["--workbench"] : []), ...common];
			const term = new Pty([...cli, ...args].join(" "), env);
			expect(await term.exit).toBe(1);
			expect(term.output).toMatch(/Concurrent sessions need per-attachment-v1.*endo store migrate/);
			expect(existsSync(records)).toBe(false);
			expect(existsSync(wireLog)).toBe(false);

			const standalone = new Pty([...cli, "check", ...common].join(" "), env);
			expect(await standalone.exit).toBe(0);
			expect(existsSync(records)).toBe(true);
			expect(existsSync(wireLog)).toBe(true);
		} finally {
			writer.close();
		}
	});

	it.each(["session", "workbench"])("releases the E4 %s writer if the offline policy check fails", async (mode) => {
		const root = temp("endo-codex-pty-rejected-store-");
		const cwd = temp("endo-codex-pty-rejected-cwd-");
		const cmd = [
			sq(process.execPath),
			sq(CLI),
			"codex",
			"session",
			...(mode === "workbench" ? ["--workbench"] : []),
			"--root",
			sq(root),
			"--cwd",
			sq(cwd),
			"--executable",
			sq(FAKE_CODEX),
		].join(" ");
		const term = new Pty(cmd, { ...process.env, FAKE_CODEX_SCENARIO: "permissive-approval-never" });
		expect(await term.exit).toBe(1);
		expect(term.output).toContain('Codex offline policy check failed: effective approvalPolicy is "never"');
		expect(existsSync(join(root, "harness", "codex.default", "records.log"))).toBe(true);
		expect(existsSync(join(root, "events", "session-attachment.lock"))).toBe(true);
		expect(existsSync(join(root, "events", "attachments", "codex.default", "attachment.lock"))).toBe(false);
	});

	it.each([
		["ALLOW ONCE", "accept", "accepted"],
		["CANCEL", "cancel", "cancelled"],
		["DECLINE", "decline", "declined"],
		["server cancellation", null, "cancelled"],
	] as const)(
		"leaves native approval pending after revoke and honors %s independently",
		async (answer, decision, resolution) => {
			const root = temp("endo-codex-pty-revoke-native-");
			const cwd = temp("endo-codex-pty-revoke-cwd-");
			const wire = join(cwd, "wire.json");
			const trigger = join(cwd, "cancel-native");
			const cmd = [
				process.execPath,
				CLI,
				"develop",
				"--harness",
				"codex",
				"--root",
				root,
				"--cwd",
				cwd,
				"--executable",
				FAKE_CODEX,
			]
				.map(sq)
				.join(" ");
			const term = new Pty(cmd, {
				...process.env,
				ENDO_DIGEST_KEY_FILE: join(temp("endo-codex-pty-key-"), "digest-key.json"),
				FAKE_CODEX_LOG_FILE: wire,
				FAKE_CODEX_TRIGGER_FILE: trigger,
				FAKE_CODEX_SCENARIO:
					decision === null ? "native-approval-cmd,native-approval-external-cancel" : "native-approval-cmd",
			});
			const base = (await term.waitFor(/workbench: (http:\/\/127\.0\.0\.1:\d+\/[A-Za-z0-9_-]+\/)/))[1]!;
			const code = (await term.waitFor(/workbench: pairing code ([A-Za-z0-9-]+)\s+/))[1]!;
			const origin = new URL(base).origin;
			const call = (route: string, headers: Record<string, string> = {}, body?: object) =>
				fetch(`${base}api/v0/workbench/${route}`, {
					...(body === undefined ? {} : { method: "POST", body: JSON.stringify(body) }),
					headers: { "content-type": "application/json", origin, ...headers },
				});
			const paired = await call("pair", {}, { code });
			expect(paired.status).toBe(200);
			const { grant } = (await paired.json()) as { grant: string };
			const cookie = paired.headers.get("set-cookie")?.split(";")[0];
			if (cookie === undefined) throw new Error("expected the synthetic retention cookie");
			const bearer = { "x-endo-grant": grant };
			expect(await (await call("authority", bearer)).json()).toMatchObject({
				authority: { holder: true, state: "active" },
			});
			expect((await call("prompt/propose", bearer, { message: "Open a synthetic native approval." })).status).toBe(
				202,
			);
			const prompt =
				/Request: (codex-req:string:srv-req-\d+:\d+)[\s\S]*?Type "(ALLOW ONCE \w{4})"[\s\S]*?native-approval> /;
			const first = await term.waitFor(prompt);
			const requestId = first[1]!;
			// `codex-req:string:<Codex's own ID>:<which request of this attachment>`
			const rpcId = requestId.split(":").at(-2);
			const events = (kind: string) => {
				const log = endoStoreSessionLogV0(root);
				if (log.state === "unavailable") throw new Error("canonical log unavailable");
				return log.events.filter((event) => event.kind === kind);
			};
			const resolutions = () => events("codex.native-approval-resolved");
			const replies = () =>
				(
					JSON.parse(readFileSync(wire, "utf8")) as {
						direction: string;
						id?: string;
						result?: { decision: string };
					}[]
				).filter((entry) => entry.direction === "server-request-reply" && entry.id === rpcId);
			expect(
				readWorkbenchStatus(await (await call("status", bearer)).json())?.codex?.pendingNativeApprovals,
			).toMatchObject([{ requestId }]);
			expect(events("codex.native-approval-requested")).toMatchObject([{ payload: { requestId } }]);
			expect(replies()).toEqual([]);

			term.type("revoke");
			await term.waitFor(/session authority ended; the page is no longer paired/);
			expect(await (await call("authority", bearer)).json()).toMatchObject({
				authority: { holder: false, state: "none", ended: "revoked-on-terminal" },
			});
			expect((await call("transcript", bearer)).status).toBe(401);
			expect((await call("pair/resume", { cookie }, {})).status).toBe(204);
			expect(replies()).toEqual([]);
			expect(resolutions()).toEqual([]);
			let shown = await term.waitFor(prompt);
			expect(shown[1]).toBe(requestId);
			// Shown again, it is a new question: the code of the first showing is used up.
			expect(shown[2]).not.toBe(first[2]);

			if (decision === "accept") {
				term.type("revoke");
				await term.waitFor(/no session authority was in effect; the page is no longer paired/);
				shown = await term.waitFor(prompt);
				expect(shown[1]).toBe(requestId);
				expect(replies()).toEqual([]);
				expect(resolutions()).toEqual([]);
			}
			expect(events("codex.native-approval-requested")).toHaveLength(1);
			expect(events("workbench.session-control-ended")).toMatchObject([
				{ payload: { reason: "revoked-on-terminal", sends: 1 } },
			]);
			if (decision === null) writeFileSync(trigger, "");
			else term.type(answer === "ALLOW ONCE" ? shown[2]! : answer);
			await expect
				.poll(resolutions)
				.toMatchObject([
					{ payload: { requestId, resolution, ...(decision === null ? { code: "server-resolved" } : {}) } },
				]);
			await term.waitFor(/codex> /);
			expect(replies()).toMatchObject(decision === null ? [] : [{ result: { decision } }]);
			term.type("quit");
			await term.waitFor(/Closed Codex workbench/);
			expect(await term.exit).toBe(0);
			expect(existsSync(join(root, "events", "attachments", "codex.default", "attachment.lock"))).toBe(false);
			await expect(fetch(`${base}api/v0/workbench/status`)).rejects.toThrow();
		},
	);

	it("honors budget flags and revokes the Everyday holder from inside a Codex terminal approval", async () => {
		const root = temp("endo-codex-pty-budget-");
		const cwd = temp("endo-codex-pty-budget-cwd-");
		const wire = join(cwd, "wire.json");
		const cmd = [
			process.execPath,
			CLI,
			"develop",
			"--harness",
			"codex",
			"--root",
			root,
			"--cwd",
			cwd,
			"--executable",
			FAKE_CODEX,
			"--protection",
			"none",
			"--authority-lifetime",
			"30m",
			"--authority-max-sends",
			"2",
		]
			.map(sq)
			.join(" ");
		const term = new Pty(cmd, {
			...process.env,
			ENDO_DIGEST_KEY_FILE: join(temp("endo-codex-pty-key-"), "digest-key.json"),
			FAKE_CODEX_LOG_FILE: wire,
			FAKE_CODEX_SCENARIO: "slow-turn",
		});
		const base = (await term.waitFor(/workbench: (http:\/\/127\.0\.0\.1:\d+\/[A-Za-z0-9_-]+\/)/))[1]!;
		const code = (await term.waitFor(/workbench: pairing code ([A-Za-z0-9-]+)\s+/))[1]!;
		const origin = new URL(base).origin;
		const fetchRoute = (route: string, grant?: string, body?: object) =>
			fetch(`${base}api/v0/workbench/${route}`, {
				...(body === undefined ? {} : { method: "POST", body: JSON.stringify(body) }),
				headers: { "content-type": "application/json", origin, ...(grant ? { "x-endo-grant": grant } : {}) },
			});
		const paired = await fetchRoute("pair", undefined, { code });
		expect(paired.status).toBe(200);
		const { grant } = (await paired.json()) as { grant: string };
		const view = (await (await fetchRoute("authority", grant)).json()) as {
			authority: { sendsLeft: number; grantedAtMs: number; endsAtMs: number };
		};
		expect(view.authority.sendsLeft).toBe(2);
		expect(view.authority.endsAtMs - view.authority.grantedAtMs).toBe(30 * 60_000);
		expect((await fetchRoute("prompt/propose", grant, { message: "Open the synthetic turn." })).status).toBe(202);
		await expect
			.poll(async () => readWorkbenchStatus(await (await fetchRoute("status", grant)).json())?.run)
			.toBe("active");
		const proposed = await fetchRoute("intervention/propose", grant, { operation: "stop" });
		expect(proposed.status).toBe(202);
		await term.waitFor(/Type APPROVE STOP [0-9a-f]+ to approve/);
		await term.waitFor(/approval> /);
		term.type("revoke");
		await term.waitFor(/session authority ended; the page is no longer paired/);
		expect(await (await fetchRoute("authority", grant)).json()).toMatchObject({
			mode: { requested: "everyday", effective: "strict" },
			authority: { holder: false, state: "none", ended: "revoked-on-terminal" },
		});
		expect((await fetchRoute("transcript", grant)).status).toBe(401);
		expect(readFileSync(wire, "utf8")).not.toContain('"method": "turn/interrupt"');
		term.type("quit");
		expect(await term.exit).toBe(0);
	});

	it("serves Codex workbench over loopback, enforces terminal phrase approval and terminal-only native approval, and exits cleanly", async () => {
		const root = temp("endo-codex-pty-store-");
		const cwd = temp("endo-codex-pty-cwd-");
		const cmd = [
			sq(process.execPath),
			sq(CLI),
			"develop",
			"--harness",
			"codex",
			"--root",
			sq(root),
			"--cwd",
			sq(cwd),
			"--executable",
			sq(FAKE_CODEX),
			"--sandbox",
			"read-only",
			"--ephemeral",
			// This suite is the Strict flow, said out loud: Everyday is the default since DEVELOP-EVERYDAY-FIRST-001 and sends no phrase.
			"--mode",
			"strict",
		].join(" ");
		const term = new Pty(cmd, { ...process.env, FAKE_CODEX_SCENARIO: "native-approval-cmd" });

		const urlMatch = await term.waitFor(/workbench: (http:\/\/127\.0\.0\.1:\d+\/[A-Za-z0-9_-]+\/)/);
		const baseUrl = urlMatch[1]!.replace(/\/$/, "");
		const origin = new URL(baseUrl).origin;
		const codeMatch = await term.waitFor(/workbench: pairing code ([A-Za-z0-9-]+)\s+/);
		const pairCode = codeMatch[1]!;

		// Pair over HTTP with exact same-origin Origin header.
		const pairRes = await fetch(`${baseUrl}/api/v0/workbench/pair`, {
			method: "POST",
			headers: { "content-type": "application/json", origin },
			body: JSON.stringify({ code: pairCode }),
		});
		expect(pairRes.status).toBe(200);
		const { grant } = (await pairRes.json()) as { grant: string };

		// Request a prompt from the paired page -> terminal must print exact phrase and full prompt text.
		const propRes = await fetch(`${baseUrl}/api/v0/workbench/prompt/propose`, {
			method: "POST",
			headers: { "content-type": "application/json", origin, "x-endo-grant": grant },
			body: JSON.stringify({ message: "PTY_GOVERNED_CODEX_PROMPT" }),
		});
		expect(propRes.status).toBe(202);
		const { proposalId } = (await propRes.json()) as { proposalId: string };

		await term.waitFor(/\[GOVERNED APPROVAL REQUIRED — STRICT CODEX WORKBENCH\]/);
		await term.waitFor(/PTY_GOVERNED_CODEX_PROMPT/);
		const phraseMatch = await term.waitFor(/Type (APPROVE PROMPT [0-9a-f]{6}) to approve/);
		term.type(phraseMatch[1]!);

		// Fake Codex emits a native commandExecution approval -> terminal prompts `native-approval>` AND HTTP status shows read-only pendingNativeApprovals!
		await term.waitFor(/\[NATIVE CODEX APPROVAL REQUEST\]/);
		const allow = (await term.waitFor(/Type "(ALLOW ONCE \w{4})"[\s\S]*?native-approval>/))[1]!;

		const stPending = readWorkbenchStatus(
			await (await fetch(`${baseUrl}/api/v0/workbench/status`, { headers: { "x-endo-grant": grant } })).json(),
		)!;
		expect(stPending.harness).toBe("codex");
		expect(stPending.codex!.pendingNativeApprovals).toHaveLength(1);

		// Approve once on controlling terminal.
		term.type(allow);

		// Wait for prompt & turn completion.
		const deadline = Date.now() + 15_000;
		let settled = false;
		while (Date.now() < deadline) {
			const st = readWorkbenchStatus(
				await (await fetch(`${baseUrl}/api/v0/workbench/status`, { headers: { "x-endo-grant": grant } })).json(),
			);
			const pr = (await (
				await fetch(`${baseUrl}/api/v0/workbench/prompt/${proposalId}`, { headers: { "x-endo-grant": grant } })
			).json()) as { state: string };
			if (
				st !== null &&
				st.run === "idle" &&
				pr.state === "accepted" &&
				st.codex!.recentNativeApprovals.length > 0
			) {
				settled = true;
				expect(st.codex!.recentNativeApprovals[0]!.resolution).toBe("accepted");
				break;
			}
			await sleep(50);
		}
		expect(settled).toBe(true);

		const tr = readWorkbenchTranscript(
			await (
				await fetch(`${baseUrl}/api/v0/workbench/transcript?after=0`, { headers: { "x-endo-grant": grant } })
			).json(),
		)!;
		expect(tr.items.some((i) => i.kind === "tool" && i.status === "completed")).toBe(true);

		// Quit cleanly on controlling terminal.
		term.type("quit");
		await term.waitFor(/Closed Codex workbench/);
		const code = await term.exit;
		expect(code).toBe(0);
		expect(existsSync(join(root, "events", "session-attachment.lock"))).toBe(true);
		expect(existsSync(join(root, "events", "attachments", "codex.default", "attachment.lock"))).toBe(false);
	}, 60_000);

	it("preempts a waiting native-approval> prompt when the paired page requests STOP on the active turn", async () => {
		const root = temp("endo-codex-pty-stop-store-");
		const cwd = temp("endo-codex-pty-stop-cwd-");
		const cmd = [
			sq(process.execPath),
			sq(CLI),
			"develop",
			"--harness",
			"codex",
			"--root",
			sq(root),
			"--cwd",
			sq(cwd),
			"--executable",
			sq(FAKE_CODEX),
			"--sandbox",
			"read-only",
			"--ephemeral",
			"--mode",
			"strict",
		].join(" ");
		const term = new Pty(cmd, { ...process.env, FAKE_CODEX_SCENARIO: "native-approval-cmd" });

		const urlMatch = await term.waitFor(/workbench: (http:\/\/127\.0\.0\.1:\d+\/[A-Za-z0-9_-]+\/)/);
		const baseUrl = urlMatch[1]!.replace(/\/$/, "");
		const origin = new URL(baseUrl).origin;
		const codeMatch = await term.waitFor(/workbench: pairing code ([A-Za-z0-9-]+)\s+/);

		const pairRes = await fetch(`${baseUrl}/api/v0/workbench/pair`, {
			method: "POST",
			headers: { "content-type": "application/json", origin },
			body: JSON.stringify({ code: codeMatch[1]! }),
		});
		const { grant } = (await pairRes.json()) as { grant: string };

		// Propose & approve prompt that pauses on native-approval>.
		await fetch(`${baseUrl}/api/v0/workbench/prompt/propose`, {
			method: "POST",
			headers: { "content-type": "application/json", origin, "x-endo-grant": grant },
			body: JSON.stringify({ message: "trigger native approval then stop" }),
		});
		const promptPhrase = await term.waitFor(/Type (APPROVE PROMPT [0-9a-f]{6}) to approve/);
		term.type(promptPhrase[1]!);
		await term.waitFor(/native-approval>/);

		// While native-approval> is waiting, browser requests STOP -> terminal MUST preempt native-approval> and show STOP phrase!
		const stopRes = await fetch(`${baseUrl}/api/v0/workbench/intervention/propose`, {
			method: "POST",
			headers: { "content-type": "application/json", origin, "x-endo-grant": grant },
			body: JSON.stringify({ operation: "stop" }),
		});
		expect(stopRes.status).toBe(202);
		const { proposalId: stopId } = (await stopRes.json()) as { proposalId: string };

		const stopPhrase = await term.waitFor(/Type (APPROVE STOP [0-9a-f]{6}) to approve/);
		term.type(stopPhrase[1]!);

		const deadline = Date.now() + 15_000;
		let interrupted = false;
		while (Date.now() < deadline) {
			const iv = (await (
				await fetch(`${baseUrl}/api/v0/workbench/intervention/${stopId}`, { headers: { "x-endo-grant": grant } })
			).json()) as { state: string; runEnded: string | null };
			if (iv.state === "accepted" && iv.runEnded === "aborted") {
				interrupted = true;
				break;
			}
			await sleep(50);
		}
		expect(interrupted).toBe(true);

		term.type("quit");
		await term.waitFor(/Closed Codex workbench/);
		expect(await term.exit).toBe(0);
	}, 60_000);
});

it.skipIf(!hasScript).each(["codex", "acp", "pi"])(
	"admits an explicitly joined synthetic %s from two terminals without issuing native RPCs",
	async (kind) => {
		const base = temp("cl-");
		const root = join(base, "r"),
			cwd = join(base, "p"),
			directory = join(base, "j");
		mkdirSync(root, { mode: 0o700 });
		mkdirSync(cwd, { mode: 0o700 });
		const { initEndoEventStoreV0 } = await import("../storage/store-format-write.ts");
		const { enrollEndoStoreIdentityV0 } = await import("../storage/store-identity.ts");
		const { DevelopTasksStoreV0 } = await import("../storage/develop-tasks.ts");
		const { createHash, randomBytes } = await import("node:crypto");
		initEndoEventStoreV0(root);
		expect((await enrollEndoStoreIdentityV0(root, { kind: "commissioned-new" }, true)).state).toBe("enrolled");
		expect(spawnSync("git", ["init", "-q", cwd]).status).toBe(0);
		const project = new DevelopTasksStoreV0(root).registerProject({
			name: "fixture",
			path: cwd,
			observedGitRoot: cwd,
		});
		if (!project.ok) throw Error("project");
		const wire = join(base, "native.jsonl");
		const env = {
			...process.env,
			HOME: base,
			XDG_DATA_HOME: join(base, "data"),
			XDG_CONFIG_HOME: join(base, "config"),
			FAKE_CODEX_LOG_FILE: wire,
			FAKE_PI_LOG: wire,
			FAKE_ACP_OUT: wire,
			FAKE_ACP_MODE: "live-multi",
			FAKE_ACP_CONFIG: "1",
		};
		const start = (...args: string[]) =>
			new Pty(
				[
					process.execPath,
					process.env.ENDO_OBSERVATION_CLI ?? CLI,
					...args,
					"--root",
					root,
					"--project",
					project.value.id,
					"--join",
					directory,
				]
					.map(sq)
					.join(" "),
				env,
			);
		const host = start("studio");
		const origin = (await host.waitFor(/independent Coordinator observation .*: (http:\/\/127\.0\.0\.1:\d+)\//))[1]!;
		const pi = kind === "pi" ? (await import("./fixtures/fake-pi/install.ts")).installFakePi("1.0.0") : null;
		if (pi) cleanup.push(pi.remove);
		const broker = pi
			? start("harness", "attach", "--control", "--workbench", "--cwd", cwd, "--pi", pi.bin)
			: kind === "acp"
				? start(
						"acp",
						"session",
						"--workbench",
						"--cwd",
						cwd,
						"--agent-command",
						process.execPath,
						"--agent-arg",
						fileURLToPath(new URL("./fixtures/fake-acp-agent.ts", import.meta.url)),
						"--env-pass",
						"FAKE_ACP_MODE",
						"--env-pass",
						"FAKE_ACP_OUT",
						"--env-pass",
						"FAKE_ACP_CONFIG",
					)
				: start("codex", "session", "--workbench", "--cwd", cwd, "--executable", FAKE_CODEX);
		await broker.waitFor(/joined Studio as/);
		const initial = readFileSync(wire);
		expect(initial.byteLength).toBeGreaterThan(0);
		broker.type("observe connect");
		host.type((await host.waitFor(/Type (observe request [a-f0-9-]{36})/, 5000))[1]!);
		const allow = (await broker.waitFor(/Type (observe allow [a-f0-9-]{36})/, 5000))[1]!;
		const post = async (path: string, body: object, credential?: string) =>
			fetch(origin + path, {
				method: "POST",
				headers: {
					origin,
					"content-type": "application/json",
					...(credential ? { authorization: `Bearer ${credential}` } : {}),
				},
				body: JSON.stringify(body),
			});
		const secret = randomBytes(32).toString("base64url"),
			commitment = createHash("sha256").update(secret).digest("hex");
		expect((await post("/auth/challenge", { commitment })).status).toBe(404);
		broker.type(allow);
		const id = (await host.waitFor(/admitted ([a-f0-9-]{36})/))[1]!;
		const { code } = (await (await post("/auth/challenge", { commitment })).json()) as { code: string };
		host.type(`observe allow ${code}`);
		await host.waitFor(/view approved/);
		const { credential, rows } = (await (await post("/auth/exchange", { code, secret })).json()) as {
			credential: string;
			rows: string[];
		};
		const read = () => post("/read/lifecycle", { row: rows[0] }, credential);
		const value = await (await read()).json();
		expect(Object.keys(value as object).sort()).toEqual([
			"assemblyMs",
			"connection",
			"lifecycle",
			"receiptMs",
			"sampleAgeUpperMs",
			"sequence",
			"source",
			"transitionAgeMs",
		]);
		expect(value).toMatchObject({
			lifecycle: "idle",
			source: "broker-held",
			sequence: 1,
			connection: "connected",
			transitionAgeMs: null,
		});
		expect(readFileSync(wire)).toEqual(initial);
		host.type(`observe revoke ${id}`);
		await host.waitFor(/observation: revoked/);
		expect((await read()).status).toBe(404);
		await broker.waitFor(/unavailable or retired/);
		if (pi) broker.child.stdin.write("\x03");
		else broker.type("quit");
		await broker.exit;
		host.child.stdin.write("\x03");
		await host.exit;
	},
	60000,
);
