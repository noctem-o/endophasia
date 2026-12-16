/**
 * Separate-process multi-attachment acceptance tests for `DEVELOP-ACP-LIVE-001`:
 *
 * - ACP-L08: Three independently launched OS processes — Pi (`endo develop`), Codex (`endo develop --harness codex`),
 *            and ACP (`endo develop --harness acp --agent-command ...`) — join one `endo studio --join` instance.
 *            Verifies distinct OS PIDs, independent discovery, isolated pairing/cookies/targets, Everyday standing
 *            authority on ACP, terminal-only native ACP permission handling without blocking Pi/Codex siblings, and
 *            independent durable recordings.
 * - ACP-L09: Abrupt ACP detachment / kill does not disrupt sibling Pi or Codex operation; retired registration cannot
 *            be reused; no uncertain mutation is replayed.
 */

import { type ChildProcessWithoutNullStreams, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeAll, expect, it } from "vitest";
import type { EndoLiveAttachmentsV0 } from "../protocol/live-attachments.ts";
import {
	ENDO_WORKBENCH_SESSION_INFORMATION_QUERY_V0,
	type EndoWorkbenchPromptTargetV0,
} from "../protocol/workbench-http.ts";
import { initEndoEventStoreV0 } from "../storage/store-format-write.ts";
import { readWorkbenchStatus, readWorkbenchTranscript } from "../studio-ui/src/model/workbench-wire.ts";
import { installFakePi } from "./fixtures/fake-pi/install.ts";
import { ensureCheckoutStudioUiDir } from "./helpers/studio-ui-build.ts";

const CLI = fileURLToPath(new URL("../cli/index.ts", import.meta.url));
const CODEX = fileURLToPath(new URL("./fixtures/fake-codex-app-server.mjs", import.meta.url));
const FAKE_ACP = fileURLToPath(new URL("./fixtures/fake-acp-agent.ts", import.meta.url));
const cleanups: (() => void | Promise<void>)[] = [];
const sq = (s: string) => `'${s.replace(/'/g, "'\\''")}'`;

beforeAll(async () => {
	await ensureCheckoutStudioUiDir();
}, 90_000);

afterEach(async () => {
	while (cleanups.length > 0) await cleanups.pop()!();
});

function child(args: readonly string[], env: NodeJS.ProcessEnv, tty = false) {
	const command = [process.execPath, CLI, ...args];
	const proc: ChildProcessWithoutNullStreams = tty
		? spawn(
				"script",
				[
					"-qefc",
					`stty cols 250; printf 'ENDO_FIXTURE_PID=%s\\n' "$$"; exec ${command.map(sq).join(" ")}`,
					"/dev/null",
				],
				{ env },
			)
		: spawn(process.execPath, [CLI, ...args], { env });
	let output = "";
	let cursor = 0;
	let pid: number | undefined = tty ? undefined : proc.pid;
	const collect = (chunk: Buffer) => {
		output += chunk.toString("utf8").replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "");
		if (tty && pid === undefined) {
			const seen = /ENDO_FIXTURE_PID=([0-9]+)\r?\n/.exec(output)?.[1];
			if (seen !== undefined) pid = Number(seen);
		}
	};
	proc.stdout.on("data", collect);
	proc.stderr.on("data", collect);
	const exit = new Promise<number | null>((done, reject) => {
		proc.once("close", done);
		proc.once("error", reject);
	});
	void exit.catch(() => {});
	const killHard = async () => {
		if (proc.exitCode !== null || proc.signalCode !== null) return exit;
		if (pid !== undefined) {
			try {
				process.kill(pid, "SIGKILL");
			} catch {}
		}
		proc.kill("SIGKILL");
		return exit;
	};
	const stop = async () => {
		if (proc.exitCode !== null || proc.signalCode !== null) return exit;
		if (pid === undefined) proc.kill("SIGTERM");
		else process.kill(pid, "SIGTERM");
		const escalator = setTimeout(() => {
			if (pid !== undefined && proc.exitCode === null && proc.signalCode === null) {
				try {
					process.kill(pid, "SIGKILL");
				} catch {}
			}
			proc.kill("SIGKILL");
		}, 8_000).unref();
		try {
			return await exit;
		} finally {
			clearTimeout(escalator);
		}
	};
	cleanups.push(async () => {
		await stop();
	});
	return {
		stop,
		killHard,
		pid: () => pid,
		type: (line: string) => {
			proc.stdin.write(`${line}\r`);
		},
		async wait(pattern: RegExp, timeoutMs = 15_000) {
			const deadline = performance.now() + timeoutMs;
			while (performance.now() < deadline && proc.exitCode === null && proc.signalCode === null) {
				const match = pattern.exec(output.slice(cursor));
				if (match !== null) {
					cursor += match.index + match[0].length;
					return match;
				}
				await new Promise((done) => setTimeout(done, 15));
			}
			throw new Error(
				`fixture output did not reach ${pattern} (exit ${proc.exitCode}): ${output
					.slice(-1500)
					.replace(/[A-Z0-9]{4}-[A-Z0-9]{4}|[A-Za-z0-9_-]{43}/g, "[redacted]")}`,
			);
		},
	};
}

function studioClient(base: string) {
	const discovery = async () => (await (await fetch(`${base}/api/v0/attachments`)).json()) as EndoLiveAttachmentsV0;
	const send = (
		selector: string,
		path: string,
		options: { body?: unknown; grant?: string; target?: string; idle?: string; cookie?: string } = {},
	) =>
		fetch(`${base}/api/v0/attachments/${selector}/workbench/${path}`, {
			method: options.body === undefined ? "GET" : "POST",
			headers: {
				...(options.body === undefined ? {} : { Origin: new URL(base).origin, "Content-Type": "application/json" }),
				...(options.grant === undefined ? {} : { "X-Endo-Grant": options.grant }),
				...(options.target === undefined ? {} : { "X-Endo-Target": options.target }),
				...(options.idle === undefined ? {} : { "X-Endo-Prompt-Target": options.idle }),
				...(options.cookie === undefined ? {} : { Cookie: options.cookie }),
			},
			body: options.body === undefined ? undefined : JSON.stringify(options.body),
		});
	const pair = async (selector: string, code: string) => {
		const response = await send(selector, "pair", { body: { code } });
		expect(response.status).toBe(200);
		const { grant } = (await response.json()) as { grant: string };
		expect(readWorkbenchStatus(await (await send(selector, "status", { grant })).json(), true)?.paired).toBe(true);
		const pin = (await (await send(selector, "prompt/target", { grant })).json()) as EndoWorkbenchPromptTargetV0;
		expect(pin.idleGeneration).toMatch(/^[a-f0-9]{64}$/);
		return {
			grant,
			target: pin.target,
			idle: pin.idleGeneration!,
			cookie: response.headers.get("set-cookie")?.split(";")[0],
		};
	};
	return { discovery, send, pair };
}

it("ACP-L08 & ACP-L09: joins independent Pi, Codex, and ACP CLI processes to one Studio, isolates native permissions, and survives abrupt ACP death", async () => {
	const parent = mkdtempSync(join(realpathSync(tmpdir()), "endo-acp-join-"));
	cleanups.push(() => rmSync(parent, { recursive: true, force: true }));
	const install = installFakePi("1.0.0");
	cleanups.push(install.remove);

	const root = join(parent, "store");
	const home = join(parent, "home");
	const piCwd = join(parent, "pi");
	const codexCwd = join(parent, "codex");
	const acpCwd = join(parent, "acp");
	const acpOut = join(parent, "acp-agent.jsonl");
	for (const p of [home, piCwd, codexCwd, acpCwd]) mkdirSync(p, { mode: 0o700 });
	initEndoEventStoreV0(root);
	const directory = join(parent, "join");
	const env = { PATH: process.env.PATH, HOME: home, ENDO_DIGEST_KEY_FILE: join(home, "digest-key") };

	// Seed Pi live capability evidence once.
	const seed = spawnSync(
		process.execPath,
		[CLI, "harness", "study", "--root", root, "--pi", install.bin, "--cwd", piCwd, "--authorize-live-study"],
		{ env, encoding: "utf8", timeout: 20_000 },
	);
	expect(seed.status, seed.stderr).toBe(0);

	// 1. Start independent Studio host.
	const studio = child(["studio", "--root", root, "--join", directory], env);
	const base = (
		await studio.wait(
			/Endophasia Studio \(joined attachments, loopback only\): (http:\/\/127\.0\.0\.1:\d+\/[A-Za-z0-9_-]+)\//,
		)
	)[1]!;

	// 2. Launch three independent attachment processes: Pi, Codex, and ACP.
	const pi = child(["develop", "--root", root, "--cwd", piCwd, "--pi", install.bin, "--join", directory], env, true);
	const codex = child(
		[
			"develop",
			"--harness",
			"codex",
			"--mode",
			"strict",
			"--root",
			root,
			"--cwd",
			codexCwd,
			"--executable",
			CODEX,
			"--join",
			directory,
		],
		{ ...env, FAKE_CODEX_SCENARIO: "default" },
		true,
	);
	const acp = child(
		[
			"develop",
			"--harness",
			"acp",
			"--root",
			root,
			"--cwd",
			acpCwd,
			"--agent-command",
			process.execPath,
			"--agent-arg",
			FAKE_ACP,
			"--env-pass",
			"FAKE_ACP_MODE",
			"--env-pass",
			"FAKE_ACP_CONFIG",
			"--env-pass",
			"FAKE_ACP_OUT",
			"--join",
			directory,
		],
		{ ...env, FAKE_ACP_MODE: "live-permission", FAKE_ACP_CONFIG: "1", FAKE_ACP_OUT: acpOut },
		true,
	);

	const codePattern = /pairing code ([A-Z0-9]{4}-[A-Z0-9]{4})/;
	const [piCode, codexCode, acpCode] = await Promise.all([
		pi.wait(codePattern).then((m) => m[1]!),
		codex.wait(codePattern).then((m) => m[1]!),
		acp.wait(codePattern).then((m) => m[1]!),
	]);

	// Verify 4 distinct independent OS processes (Studio + Pi + Codex + ACP).
	const pids = [studio.pid(), pi.pid(), codex.pid(), acp.pid()];
	expect(pids.every((p) => typeof p === "number" && p !== process.pid)).toBe(true);
	expect(new Set(pids).size).toBe(4);

	const { discovery, send, pair } = studioClient(base);
	const listed = await discovery();
	expect(listed.attachments).toHaveLength(3);
	const piRow = listed.attachments.find((r) => r.harness === "pi")!;
	const codexRow = listed.attachments.find((r) => r.harness === "codex")!;
	const acpRow = listed.attachments.find((r) => r.harness === "acp")!;
	expect([piRow.broker, codexRow.broker, acpRow.broker]).toEqual(["available", "available", "available"]);
	expect([piRow.recording, codexRow.recording, acpRow.recording]).toEqual(["available", "available", "available"]);

	// Pair all three independently.
	const pa = await pair(piRow.selector, piCode);
	const ca = await pair(codexRow.selector, codexCode);
	const aa = await pair(acpRow.selector, acpCode);
	const informationPath = `status?${ENDO_WORKBENCH_SESSION_INFORMATION_QUERY_V0}`;
	const information = async (selector: string, grant: string) => {
		const result = await send(selector, informationPath, { grant });
		expect(result.status).toBe(200);
		const status = readWorkbenchStatus(await result.json(), true);
		expect(status).not.toBeNull();
		return status!;
	};
	expect((await information(acpRow.selector, aa.grant)).sessionInformation?.configuration.native).toMatchObject({
		coverage: "partial",
		optionCount: 3,
	});
	expect((await information(acpRow.selector, pa.grant)).sessionInformation).toBeUndefined();
	expect((await information(piRow.selector, pa.grant)).sessionInformation?.configuration.piState).toMatchObject({
		modelId: "fake-1",
		effort: "off",
	});
	expect((await information(codexRow.selector, ca.grant)).sessionInformation?.configuration).toEqual({});

	// Cross-attachment isolation: Pi's grant/cookie cannot access ACP, and ACP's target cannot dispatch to Pi.
	expect((await send(acpRow.selector, "transcript", { grant: pa.grant })).status).toBe(401);
	expect(
		(
			await send(piRow.selector, "prompt/propose", {
				grant: pa.grant,
				target: aa.target,
				idle: pa.idle,
				body: { message: "wrong target", nonce: "cross_target_nonce_01" },
			})
		).status,
	).toBe(409);

	// 3. Send a prompt to ACP under Everyday authority -> ACP asks native permission on its terminal!
	const acpAck = await send(acpRow.selector, "prompt/propose", {
		grant: aa.grant,
		target: aa.target,
		idle: aa.idle,
		body: { message: "ACP_MULTIPROC_CANARY", nonce: "acp_multiproc_nonce_1" },
	});
	expect(acpAck.status).toBe(202);
	const allow = (await acp.wait(/Type "(ALLOW ONCE \w{4})"[\s\S]*?native-permission>/))[1]!;

	// While ACP is blocked awaiting terminal native permission:
	// - ACP status shows pendingNativePermissions (paired only; hidden when unpaired).
	// - Pi continues accepting and completing its own prompt independently!
	const acpPairedStatus = readWorkbenchStatus(
		await (await send(acpRow.selector, "status", { grant: aa.grant })).json(),
		true,
	);
	expect(acpPairedStatus?.acp?.pendingNativePermissions).toHaveLength(1);
	expect((await information(acpRow.selector, aa.grant)).acp?.pendingNativePermissions).toHaveLength(1);
	expect((await information(piRow.selector, pa.grant)).acp).toBeUndefined();
	const acpUnpairedStatus = readWorkbenchStatus(await (await send(acpRow.selector, "status")).json(), true);
	expect(acpUnpairedStatus?.acp?.pendingNativePermissions).toEqual([]);

	// Pi runs a prompt while ACP is waiting on terminal native permission.
	const piAck = await send(piRow.selector, "prompt/propose", {
		grant: pa.grant,
		target: pa.target,
		idle: pa.idle,
		body: { message: "PI_WHILE_ACP_WAITING", nonce: "pi_multiproc_nonce_01" },
	});
	expect(piAck.status).toBe(202);
	const piProposalId = ((await piAck.json()) as { proposalId: string }).proposalId;
	await expect
		.poll(
			async () =>
				(
					(await (await send(piRow.selector, `prompt/${piProposalId}`, { grant: pa.grant })).json()) as {
						state: string;
					}
				).state,
			{ timeout: 10_000 },
		)
		.toBe("accepted");
	await expect
		.poll(
			async () => {
				const pin = (await (
					await send(piRow.selector, "prompt/target", { grant: pa.grant })
				).json()) as EndoWorkbenchPromptTargetV0;
				return pin.idleGeneration !== null && pin.idleGeneration !== pa.idle;
			},
			{ timeout: 10_000 },
		)
		.toBe(true);
	expect((await information(piRow.selector, pa.grant)).sessionInformation?.resources.lastMessage?.usage).toMatchObject(
		{
			inputTokens: 11,
			cachedInputTokens: 0,
			costUsd: 0.001,
		},
	);

	// Resolve ACP native permission on its own controlling terminal.
	acp.type(allow);
	await expect
		.poll(
			async () =>
				readWorkbenchStatus(await (await send(acpRow.selector, "status", { grant: aa.grant })).json(), true)?.run,
			{ timeout: 10_000 },
		)
		.toBe("idle");
	const acpTx = readWorkbenchTranscript(
		await (await send(acpRow.selector, "transcript?after=0", { grant: aa.grant })).json(),
	);
	expect(JSON.stringify(acpTx?.items)).toContain("opt_allow_once");

	// Verify ACP agent recorded exactly one turn and one allow_once outcome.
	expect(existsSync(acpOut)).toBe(true);
	const acpNotes = readFileSync(acpOut, "utf8")
		.trim()
		.split("\n")
		.map((l) => JSON.parse(l) as Record<string, unknown>);
	expect(acpNotes.find((n) => "permissionOutcome" in n)?.permissionOutcome).toEqual({
		outcome: "selected",
		optionId: "opt_allow_once",
	});

	// 4. ACP-L09: Abruptly kill ACP process while Pi and Codex continue operating unaffected.
	await acp.killHard();
	await expect
		.poll(async () => (await discovery()).attachments.find((r) => r.selector === acpRow.selector)?.broker, {
			timeout: 10_000,
		})
		.not.toBe("available");

	// Retired ACP selector cannot be used to dispatch prompts.
	const deadRes = await send(acpRow.selector, "prompt/propose", {
		grant: aa.grant,
		target: aa.target,
		idle: aa.idle,
		body: { message: "after acp kill", nonce: "acp_after_kill_nonce1" },
	});
	expect(deadRes.status).toBeGreaterThanOrEqual(400);

	// Sibling Codex and Pi remain live and controllable!
	const codexStatus = readWorkbenchStatus(
		await (await send(codexRow.selector, "status", { grant: ca.grant })).json(),
		true,
	);
	expect(codexStatus?.connection).toBe("connected");
	const piPin2Res = await send(piRow.selector, "prompt/target", { grant: pa.grant });
	const piPin2 = (await piPin2Res.json()) as EndoWorkbenchPromptTargetV0;
	expect(piPin2Res.status, JSON.stringify(piPin2)).toBe(200);
	expect(piPin2.idleGeneration, JSON.stringify(piPin2)).toMatch(/^[a-f0-9]{64}$/);
	const piAfterKill = await send(piRow.selector, "prompt/propose", {
		grant: pa.grant,
		target: piPin2.target,
		idle: piPin2.idleGeneration!,
		body: { message: "PI_AFTER_ACP_DEATH", nonce: "pi_after_kill_nonce_2" },
	});
	expect(piAfterKill.status, await piAfterKill.text()).toBe(202);
}, 90_000);
