import { type ChildProcessWithoutNullStreams, spawn, spawnSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeAll, expect, it } from "vitest";
import type { EndoLiveAttachmentsV0 } from "../protocol/live-attachments.ts";
import {
	type EndoWorkbenchPromptTargetV0,
	type EndoWorkbenchRunTargetV0,
	endoWorkbenchRunPinV0,
} from "../protocol/workbench-http.ts";
import { initEndoEventStoreV0 } from "../storage/store-format-write.ts";
import { readWorkbenchStatus } from "../studio-ui/src/model/workbench-wire.ts";
import { installFakePi } from "./fixtures/fake-pi/install.ts";
import { loopbackPortIsFreeV0 } from "./helpers/process-lifecycle.ts";
import { ensureCheckoutStudioUiDir } from "./helpers/studio-ui-build.ts";

const CLI = fileURLToPath(new URL("../cli/index.ts", import.meta.url));
const CODEX = fileURLToPath(new URL("./fixtures/fake-codex-app-server.mjs", import.meta.url));
const cleanups: (() => void | Promise<void>)[] = [];
const sq = (s: string) => `'${s.replace(/'/g, "'\\''")}'`;
const nonce = (n: number) => `separate_process_nonce_${n}`;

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
		pid: () => pid,
		type: (line: string) => {
			proc.stdin.write(`${line}\r`);
		},
		async wait(pattern: RegExp) {
			const deadline = performance.now() + 12_000;
			while (performance.now() < deadline && proc.exitCode === null && proc.signalCode === null) {
				const match = pattern.exec(output.slice(cursor));
				if (match !== null) {
					cursor += match.index + match[0].length;
					return match;
				}
				await new Promise((done) => setTimeout(done, 10));
			}
			throw new Error(
				`fixture output did not reach ${pattern} (exit ${proc.exitCode}): ${output
					.slice(-1200)
					.replace(/[A-Z0-9]{4}-[A-Z0-9]{4}|[A-Za-z0-9_-]{43}/g, "[redacted]")}`,
			);
		},
	};
}

function browser(base: string) {
	const discovery = async () => (await (await fetch(`${base}/api/v0/attachments`)).json()) as EndoLiveAttachmentsV0;
	const send = (
		selector: string,
		path: string,
		options: { body?: unknown; grant?: string; target?: string; idle?: string; cookie?: string; run?: string } = {},
	) =>
		fetch(`${base}/api/v0/attachments/${selector}/workbench/${path}`, {
			method: options.body === undefined ? "GET" : "POST",
			headers: {
				...(options.body === undefined ? {} : { Origin: new URL(base).origin, "Content-Type": "application/json" }),
				...(options.grant === undefined ? {} : { "X-Endo-Grant": options.grant }),
				...(options.target === undefined ? {} : { "X-Endo-Target": options.target }),
				...(options.idle === undefined ? {} : { "X-Endo-Prompt-Target": options.idle }),
				...(options.run === undefined ? {} : { "X-Endo-Run-Target": options.run }),
				...(options.cookie === undefined ? {} : { Cookie: options.cookie }),
			},
			body: options.body === undefined ? undefined : JSON.stringify(options.body),
		});
	const pair = async (selector: string, code: string) => {
		const response = await send(selector, "pair", { body: { code } });
		expect(response.status).toBe(200);
		const { grant } = (await response.json()) as { grant: string };
		expect(readWorkbenchStatus(await (await send(selector, "status", { grant })).json())?.paired).toBe(true);
		const pin = (await (await send(selector, "prompt/target", { grant })).json()) as EndoWorkbenchPromptTargetV0;
		expect(pin.idleGeneration).toMatch(/^[a-f0-9]{64}$/);
		return {
			grant,
			target: pin.target,
			idle: pin.idleGeneration!,
			cookie: response.headers.get("set-cookie")!.split(";")[0]!,
		};
	};
	return { discovery, send, pair };
}

it("joins independent Pi and Codex CLI processes to one Studio with isolated control and recordings", async () => {
	const parent = mkdtempSync(join(realpathSync(tmpdir()), "endo-join-"));
	cleanups.push(() => rmSync(parent, { recursive: true, force: true }));
	const install = installFakePi("1.0.0");
	cleanups.push(install.remove);
	const root = join(parent, "store");
	const home = join(parent, "home");
	const piCwd = join(parent, "pi");
	const codexCwd = join(parent, "codex");
	for (const path of [home, piCwd, codexCwd]) mkdirSync(path, { mode: 0o700 });
	initEndoEventStoreV0(root);
	const directory = join(parent, "join");
	const env = { PATH: process.env.PATH, HOME: home, ENDO_DIGEST_KEY_FILE: join(home, "digest-key") };
	const seed = spawnSync(
		process.execPath,
		[CLI, "harness", "study", "--root", root, "--pi", install.bin, "--cwd", piCwd, "--authorize-live-study"],
		{ env, encoding: "utf8", timeout: 20_000 },
	);
	expect(seed.status, seed.stderr).toBe(0);
	install.setScenario("hold-run-until-steer");

	const studio = child(["studio", "--root", root, "--join", directory], env);
	const base = (
		await studio.wait(
			/Endophasia Studio \(joined attachments, loopback only\): (http:\/\/127\.0\.0\.1:\d+\/[A-Za-z0-9_-]+)\//,
		)
	)[1]!;
	expect(lstatSync(directory).mode & 0o777).toBe(0o700);
	expect(lstatSync(join(directory, "studio.sock")).mode & 0o777).toBe(0o600);
	expect(lstatSync(join(directory, "invite")).mode & 0o777).toBe(0o600);
	expect(await (await fetch(`${base}/`)).text()).toContain('data-attachments="v0"');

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
		{ ...env, FAKE_CODEX_SCENARIO: "native-approval-cmd" },
		true,
	);
	const codePattern = /pairing code ([A-Z0-9]{4}-[A-Z0-9]{4})/;
	const [piCode] = await Promise.all([
		pi.wait(codePattern).then((match) => match[1]!),
		codex.wait(codePattern).then(() => {}),
	]);
	codex.type("control");
	const codexCode = (await codex.wait(codePattern))[1]!;
	const pids = [pi.pid(), codex.pid(), studio.pid()];
	expect(pids.every((pid) => typeof pid === "number" && pid !== process.pid)).toBe(true);
	expect(new Set(pids).size).toBe(3);

	const { discovery, send, pair } = browser(base);
	const listed = await discovery();
	expect(listed.attachments).toHaveLength(2);
	const piRow = listed.attachments.find((row) => row.harness === "pi")!;
	const codexRow = listed.attachments.find((row) => row.harness === "codex")!;
	expect([piRow.broker, codexRow.broker]).toEqual(["available", "available"]);
	expect([piRow.recording, codexRow.recording]).toEqual(["available", "available"]);
	const p = piRow.selector;
	const c = codexRow.selector;
	const pa = await pair(p, piCode);
	const ca = await pair(c, codexCode);
	expect((await send(c, "pair/resume", { body: {}, cookie: pa.cookie })).status).toBe(204);
	expect((await send(p, "pair/resume", { body: {}, cookie: pa.cookie })).status).toBe(200);
	const prompt = (n: number, message: string) => ({ message, nonce: nonce(n) });
	const [piAck, codexAck] = await Promise.all([
		send(p, "prompt/propose", { ...pa, body: prompt(1, "PI_PROCESS_CANARY") }),
		send(c, "prompt/propose", { ...ca, body: prompt(2, "CODEX_PROCESS_CANARY") }),
	]);
	expect([piAck.status, codexAck.status]).toEqual([202, 202]);
	const phrase = (await codex.wait(/(APPROVE PROMPT [a-f0-9]{6})/))[1]!;
	codex.type(phrase);
	await codex.wait(/native-approval>/);
	await expect
		.poll(async () => (await discovery()).attachments.map((r) => r.lifecycle), { timeout: 10_000 })
		.toEqual(["working", "working"]);
	const status = async (selector: string, grant?: string) =>
		readWorkbenchStatus(await (await send(selector, "status", grant === undefined ? {} : { grant })).json());
	expect((await status(c, ca.grant))?.codex?.pendingNativeApprovals).toMatchObject([
		{ approvalKind: "command-execution" },
	]);
	expect((await status(p, pa.grant))?.codex).toBeUndefined();
	expect((await status(c))?.codex?.pendingNativeApprovals ?? []).toEqual([]);
	expect((await send(c, "native-approval/decide", { ...ca, body: { decision: "accept" } })).status).toBe(404);
	const run = async (selector: string, grant: string) => {
		const response = await send(selector, "intervention/target", { grant });
		expect(response.status).toBe(200);
		const view = (await response.json()) as EndoWorkbenchRunTargetV0;
		expect(view).toMatchObject({
			schemaVersion: "endo.workbench-run-target.v0",
			runId: expect.stringMatching(/^[a-f0-9]{64}$/),
			idleGeneration: expect.stringMatching(/^[a-f0-9]{64}$/),
		});
		return view;
	};
	const originalPiRun = await run(p, pa.grant);
	const originalCodexRun = await run(c, ca.grant);
	const finishOriginalPiRun = await send(p, "intervention/propose", {
		...pa,
		run: endoWorkbenchRunPinV0(originalPiRun)!,
		body: { operation: "steer", ...prompt(5, "PI_FIRST_RUN_FINISH") },
	});
	expect(finishOriginalPiRun.status).toBe(202);
	await expect.poll(async () => (await status(p, pa.grant))?.run, { timeout: 10_000 }).toBe("idle");
	const nextIdle = (await (await send(p, "prompt/target", pa)).json()) as EndoWorkbenchPromptTargetV0;
	expect(nextIdle.idleGeneration).toMatch(/^[a-f0-9]{64}$/);
	expect(
		(await send(p, "prompt/propose", { ...pa, idle: nextIdle.idleGeneration!, body: prompt(6, "PI_SUCCESSOR") }))
			.status,
	).toBe(202);
	await expect.poll(async () => (await status(p, pa.grant))?.run, { timeout: 10_000 }).toBe("active");
	const successorPiRun = await run(p, pa.grant);
	expect(successorPiRun.runId).not.toBe(originalPiRun.runId);
	expect(successorPiRun.idleGeneration).not.toBe(originalPiRun.idleGeneration);
	for (const [operation, pin] of [
		["steer", undefined],
		["steer", endoWorkbenchRunPinV0(originalPiRun)!],
		["queue", endoWorkbenchRunPinV0(originalPiRun)!],
		["steer", `${successorPiRun.runId}.${originalPiRun.idleGeneration}`],
		["steer", `${originalPiRun.runId}.${successorPiRun.idleGeneration}`],
	] as const) {
		const stale = await send(p, "intervention/propose", {
			...pa,
			...(pin === undefined ? {} : { run: pin }),
			body: { operation, ...prompt(7, "PI_MUST_NOT_CROSS_RUNS") },
		});
		expect(stale.status).toBe(409);
		expect(await stale.json()).toEqual({ error: "stale-run-target" });
	}
	expect(await run(c, ca.grant)).toEqual(originalCodexRun);
	expect((await status(c, ca.grant))?.codex?.pendingNativeApprovals).toHaveLength(1);
	const unsupportedQueue = await send(c, "intervention/propose", {
		...ca,
		run: endoWorkbenchRunPinV0(originalCodexRun)!,
		body: { operation: "queue", ...prompt(8, "CODEX_QUEUE_UNSUPPORTED") },
	});
	expect(unsupportedQueue.status).toBe(409);
	expect(await unsupportedQueue.json()).toEqual({ error: "not-offered" });
	const interrupt = (await (await send(c, "interrupt/target", ca)).json()) as { targetTurnId: string };
	const stop = await send(c, "interrupt/request", {
		...ca,
		body: { targetTurnId: interrupt.targetTurnId, nonce: nonce(3) },
	});
	expect(stop.status).toBe(200);
	const { requestId } = (await stop.json()) as { requestId: string };
	await expect
		.poll(async () => await (await send(c, `interrupt/${requestId}`, ca)).json(), { timeout: 10_000 })
		.toMatchObject({ state: "confirmed-interrupted", targetTurnId: interrupt.targetTurnId });
	expect((await discovery()).attachments.find((r) => r.selector === p)?.lifecycle).toBe("working");
	expect(await run(p, pa.grant)).toEqual(successorPiRun);
	expect(
		(
			await send(p, "intervention/propose", {
				...pa,
				run: endoWorkbenchRunPinV0(successorPiRun)!,
				body: { operation: "steer", message: "PI_STILL_RUNNING", nonce: nonce(4) },
			})
		).status,
	).toBe(202);
	await expect
		.poll(async () => (await discovery()).attachments.find((r) => r.selector === p)?.lifecycle, { timeout: 10_000 })
		.toBe("idle");
	const piTranscript = await (await send(p, "transcript", pa)).text();
	expect(piTranscript).toContain("PI_STILL_RUNNING");
	expect(piTranscript).not.toContain("PI_MUST_NOT_CROSS_RUNS");

	codex.type("unjoin");
	await codex.wait(/detached from Studio; browser pairing ended/);
	await expect.poll(async () => (await send(c, "status")).status, { timeout: 4_000 }).toBe(410);
	expect((await send(p, "status", pa)).status).toBe(200);
	expect(await codex.stop()).toBe(0);
	const separate = join(parent, "separate");
	initEndoEventStoreV0(separate);
	const replacement = child(
		[
			"develop",
			"--harness",
			"codex",
			"--mode",
			"strict",
			"--root",
			separate,
			"--cwd",
			codexCwd,
			"--executable",
			CODEX,
			"--join",
			directory,
		],
		env,
		true,
	);
	await replacement.wait(codePattern);
	const otherRoot = (await discovery()).attachments.find(
		(row) => row.harness === "codex" && row.broker === "available",
	)!;
	expect(otherRoot.selector).not.toBe(c);
	expect(otherRoot.recording).toBe("unavailable");
	expect((await send(otherRoot.selector, "pair/resume", { body: {}, cookie: ca.cookie })).status).toBe(204);
	expect(await replacement.stop()).toBe(0);
	const inventory = await (await fetch(`${base}/api/v0/streams`)).json();
	expect(inventory).toMatchObject({
		mode: "per-attachment",
		streams: expect.arrayContaining([
			expect.objectContaining({ key: "attachment:pi.default" }),
			expect.objectContaining({ key: "attachment:codex.default" }),
		]),
	});
	for (const id of ["pi.default", "codex.default"]) {
		const replay = await fetch(`${base}/api/v0/streams/attachment:${id}/timeline`);
		expect(replay.status).toBe(200);
		const bytes = await replay.text();
		expect(bytes).not.toMatch(/PI_PROCESS_CANARY|CODEX_PROCESS_CANARY|PI_STILL_RUNNING/);
		expect(bytes).not.toContain(pa.grant);
		expect(bytes).not.toContain(ca.grant);
	}
	const port = Number(new URL(base).port);
	expect(await studio.stop()).toBe(0);
	await pi.wait(/detached from Studio; browser pairing ended/);
	expect(existsSync(directory)).toBe(false);
	expect(await loopbackPortIsFreeV0(port)).toBe(true);
	expect(await pi.stop()).toBe(0);
}, 60_000);
