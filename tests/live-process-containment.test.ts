// LIVE-PROCESS-CONTAINMENT-001 (docs/live-process-containment.md): a live harness process, and everything it starts, is owned through a
// systemd user scope where the host has a user manager; its cleanup is reported as confirmed only when the scope is stopped and its
// cgroup is empty. A harness's exit is never reported as its cleanup.
//
// Real containment needs a systemd user manager (this suite detects one and says so when it skips); GitHub's runners have none, so
// there only the uncontained reproduction, the reporting and the end-to-end attach in its uncontained form run.
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { type ProcessCleanupV0, ProcessGroupV0, type ProcessScopeV0 } from "../adapters/rpc-jsonl/process-group.ts";
import { RpcConnectionV0 } from "../adapters/rpc-jsonl/rpc-connection.ts";
import { detectContainmentV0, liveScopesV0, liveScopeV0, stopScopeV0 } from "../adapters/sandbox/containment.ts";
import { harnessAttachCommand } from "../cli/harness.ts";
import { describeProcessCleanupV0, liveContainmentV0 } from "../cli/process-cleanup.ts";
import { fakePiEnv, installFakePi } from "./fixtures/fake-pi/install.ts";

const CLI = fileURLToPath(new URL("../cli/index.ts", import.meta.url));
const CONTROLLER = fileURLToPath(new URL("./fixtures/live-scope-controller.ts", import.meta.url));
const linux = process.platform === "linux" && existsSync("/proc/self/stat");
const detected = process.env.ENDO_REAL_SCOPES === "1" && linux ? await detectContainmentV0() : null;
const contained = detected?.ok === true ? detected.containment : null;

const cleanup: (() => void | Promise<void>)[] = [];
afterEach(async () => {
	for (const done of cleanup.splice(0).reverse()) await done();
});
const temp = (prefix: string) => {
	const dir = mkdtempSync(join(tmpdir(), prefix));
	cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
	return dir;
};
/** Running, not a zombie: a killed process whose parent is gone may stay a zombie until it is reaped, and a zombie runs nothing. */
const running = (pid: number): boolean => {
	try {
		const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
		return !/^[ZX]$/.test(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[0] as string);
	} catch {
		return false;
	}
};
/** A process this test started and must not leave behind, whatever an assertion did. */
const owned = (pid: number) =>
	cleanup.push(() => {
		if (running(pid))
			try {
				process.kill(pid, "SIGKILL");
			} catch {}
	});
const until = async (condition: () => boolean, ms = 10_000) => {
	const deadline = Date.now() + ms;
	while (!condition() && Date.now() < deadline) await new Promise((r) => setTimeout(r, 20));
	return condition();
};
/** A command that starts a detached descendant (its own process group, as Pi's bash tool does), writes its pid, and stays. */
const startsDetached = (pidFile: string, extra = "") =>
	`${extra} const c = require("node:child_process").spawn("sleep", ["300"], { detached: true, stdio: "ignore" }); c.unref(); require("node:fs").writeFileSync(${JSON.stringify(pidFile)}, String(c.pid)); setInterval(() => {}, 1000);`;
const descendantOf = async (pidFile: string) => {
	expect(await until(() => existsSync(pidFile) && readFileSync(pidFile, "utf8") !== "")).toBe(true);
	const pid = Number(readFileSync(pidFile, "utf8"));
	owned(pid);
	return pid;
};
const unitActive = (unit: string) => contained !== null && liveScopesV0(contained).some((scope) => scope.unit === unit);

describe.runIf(linux)("LIVE-PROCESS-CONTAINMENT-001: the gap, reproduced without a scope", () => {
	it("a detached descendant outlives the process group's release, and the cleanup says unverified, never confirmed", async () => {
		const pidFile = join(temp("endo-lpc-repro-"), "descendant.pid");
		const group = new ProcessGroupV0(process.execPath, ["-e", startsDetached(pidFile)], {
			cwd: tmpdir(),
			env: { PATH: process.env.PATH ?? "" },
			stderr: "ignore",
		});
		const descendant = await descendantOf(pidFile);
		const result = await group.release();
		expect(result).toEqual({ boundary: "process-group", result: "unverified" });
		// What WORK-CYCLE-001B observed with Pi's bash tool: the group is gone, the detached descendant is not.
		expect(running(descendant)).toBe(true);
		expect(describeProcessCleanupV0([result])[0]).toMatch(/UNVERIFIED/);
	});
});

describe.runIf(contained !== null)(
	`LIVE-PROCESS-CONTAINMENT-001: a live scope (systemd user manager: ${detected?.ok ? "present" : (detected?.detail ?? "not Linux")})`,
	() => {
		const c = contained as NonNullable<typeof contained>;

		it("release ends a detached descendant and a setsid one, confirms the scope empty, and the manager forgets it", async () => {
			const dir = temp("endo-lpc-release-");
			const pidFile = join(dir, "descendant.pid");
			const setsidFile = join(dir, "setsid.pid");
			const scope = liveScopeV0(c);
			const group = new ProcessGroupV0(
				process.execPath,
				[
					"-e",
					startsDetached(
						pidFile,
						`const s = require("node:child_process").spawn("setsid", ["sleep", "300"], { detached: true, stdio: "ignore" }); s.unref(); require("node:fs").writeFileSync(${JSON.stringify(setsidFile)}, String(s.pid));`,
					),
				],
				{ cwd: tmpdir(), env: { PATH: process.env.PATH ?? "" }, stderr: "ignore", scope },
			);
			const descendant = await descendantOf(pidFile);
			const setsid = await descendantOf(setsidFile);
			expect(group.scopeUnit).toBe(scope.unit);
			expect(readFileSync(`/proc/${descendant}/cgroup`, "utf8").trim()).toMatch(
				new RegExp(`/${scope.unit}\\.scope$`),
			);
			const result = await group.release();
			expect(result).toEqual({ boundary: "scope", unit: scope.unit, result: "confirmed" });
			expect(running(descendant)).toBe(false);
			expect(running(setsid)).toBe(false);
			expect(unitActive(scope.unit)).toBe(false);
			// Idempotent: the same report, nothing stopped twice.
			expect(await group.release()).toBe(result);
		});

		it("timeout: a runtime that ignores the end of its input and SIGTERM is ended, its descendant with it, and cleanup is confirmed", async () => {
			const pidFile = join(temp("endo-lpc-timeout-"), "descendant.pid");
			const scope = liveScopeV0(c);
			const connection = new RpcConnectionV0({
				launch: {
					command: process.execPath,
					leadingArgs: [
						"-e",
						startsDetached(pidFile, `process.on("SIGTERM", () => {}); process.stdin.resume();`),
						"--",
					],
				},
				env: { PATH: process.env.PATH ?? "" },
				cwd: tmpdir(),
				closeTimeoutMs: 200,
				scope,
			});
			const descendant = await descendantOf(pidFile);
			const started = Date.now();
			await connection.close();
			expect(await connection.cleanup()).toEqual({ boundary: "scope", unit: scope.unit, result: "confirmed" });
			expect(Date.now() - started).toBeLessThan(10_000);
			expect(running(descendant)).toBe(false);
		});

		it("cancellation: terminate() ends the runtime and its descendant at once, and cleanup is confirmed", async () => {
			const pidFile = join(temp("endo-lpc-cancel-"), "descendant.pid");
			const scope = liveScopeV0(c);
			const connection = new RpcConnectionV0({
				launch: {
					command: process.execPath,
					leadingArgs: ["-e", startsDetached(pidFile, "process.stdin.resume();"), "--"],
				},
				env: { PATH: process.env.PATH ?? "" },
				cwd: tmpdir(),
				scope,
			});
			const descendant = await descendantOf(pidFile);
			await connection.terminate();
			expect(await connection.cleanup()).toEqual({ boundary: "scope", unit: scope.unit, result: "confirmed" });
			expect(running(descendant)).toBe(false);
		});

		const controller = async (pidFile: string) => {
			const child: ChildProcess = spawn(process.execPath, [CONTROLLER, pidFile], {
				stdio: ["ignore", "pipe", "pipe"],
			});
			cleanup.push(() => {
				if (child.exitCode === null) child.kill("SIGKILL");
			});
			let out = "";
			child.stdout?.on("data", (chunk) => {
				out += chunk;
			});
			expect(await until(() => out.includes("\n"), 15_000)).toBe(true);
			const started = JSON.parse(out) as { unit: string; keeper: number; descendant: number };
			owned(started.descendant);
			cleanup.push(async () => {
				await stopScopeV0(c, started.unit);
			});
			return { child, ...started };
		};

		it("the controller killed (SIGKILL): its keeper has the scope stopped, and the detached descendant ends", async () => {
			const run = await controller(join(temp("endo-lpc-ctl-"), "descendant.pid"));
			expect(running(run.descendant)).toBe(true);
			run.child.kill("SIGKILL");
			expect(await until(() => !running(run.descendant) && !unitActive(run.unit))).toBe(true);
		});

		it("the controller AND its keeper killed: the scope is left running, it is reported with its dead owner, and stopping it ends it", async () => {
			const run = await controller(join(temp("endo-lpc-both-"), "descendant.pid"));
			process.kill(run.keeper, "SIGKILL");
			run.child.kill("SIGKILL");
			await until(() => !running(run.keeper) && run.child.exitCode !== null);
			// Nothing is left to stop the scope: this is the residual case, reported, never claimed contained.
			expect(running(run.descendant)).toBe(true);
			const left = liveScopesV0(c).find((scope) => scope.unit === run.unit);
			expect(left).toMatchObject({ unit: run.unit, ownerAlive: false, owner: { pid: run.child.pid } });
			const notes = (await liveContainmentV0()).notes;
			expect(notes.some((note) => note.includes(run.unit) && note.includes("systemctl --user stop"))).toBe(true);
			expect(await stopScopeV0(c, run.unit)).toBe("confirmed");
			expect(running(run.descendant)).toBe(false);
		});
	},
);

describe.runIf(linux)("LIVE-PROCESS-CONTAINMENT-001: incomplete cleanup is reported, never rounded up", () => {
	it("a scope that cannot be confirmed empty is reported incomplete, with what is left", async () => {
		// A scope stand-in that runs the keeper unwrapped and whose stop is not confirmed: what release reports, not how a scope fails.
		let stops = 0;
		const scope: ProcessScopeV0 = {
			unit: "endo-live-000000000000000000000000",
			wrap: (command) => ({ command: command[0] as string, args: command.slice(1), env: {} }),
			stopWithoutWaiting: ["true"],
			stop: async () => {
				stops += 1;
				return "unconfirmed";
			},
			remaining: () => 2,
		};
		const group = new ProcessGroupV0(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
			cwd: tmpdir(),
			env: {},
			stderr: "ignore",
			scope,
		});
		await until(() => group.pid !== undefined);
		const result = await group.release();
		expect(result).toEqual({ boundary: "scope", unit: scope.unit, result: "incomplete", remaining: 2 });
		expect(stops).toBe(1);
		expect(describeProcessCleanupV0([result])[0]).toMatch(/^harness: CLEANUP INCOMPLETE: .*2 processes left/);
	});

	it("the words: only a confirmed scope says everything ended", () => {
		const reports: ProcessCleanupV0[] = [
			{ boundary: "scope", unit: "endo-live-aaaaaaaaaaaaaaaaaaaaaaaa", result: "confirmed" },
			{ boundary: "scope", unit: "endo-live-bbbbbbbbbbbbbbbbbbbbbbbb", result: "incomplete", remaining: null },
			{ boundary: "process-group", result: "incomplete" },
			{ boundary: "process-group", result: "unverified" },
		];
		const lines = describeProcessCleanupV0(reports);
		expect(lines[0]).toMatch(/Pi \(process 1 of 4\) and every process it started have ended/);
		for (const line of lines.slice(1)) expect(line).not.toMatch(/have ended/);
		expect(lines[1]).toMatch(/CLEANUP INCOMPLETE.*systemctl --user stop endo-live-b+\.scope/);
		expect(lines[2]).toMatch(/CLEANUP INCOMPLETE/);
		expect(lines[3]).toMatch(/UNVERIFIED/);
	});

	it.runIf(contained !== null)(
		"a host where a live scope's cgroup.events cannot be read is refused: a missing file must never read as an empty scope (Codex, #133)",
		async () => {
			const refused = await detectContainmentV0({
				cgroupRoot: join(temp("endo-lpc-nocgroup-"), "not-a-cgroup-root"),
			});
			expect(refused).toMatchObject({ ok: false, reason: "containment-unavailable" });
			expect((refused as { detail: string }).detail).toMatch(
				/cgroup\.events is not readable in a unified cgroup v2 hierarchy/,
			);
			expect((await detectContainmentV0()).ok).toBe(true);
		},
	);

	it("a failed live scope that still holds processes is reported at the next attach; a failed empty one is not (Codex, #133)", async () => {
		const stub = async () =>
			({ ok: true, containment: { systemctl: "/usr/bin/systemctl", env: {} } }) as unknown as Awaited<
				ReturnType<typeof detectContainmentV0>
			>;
		const scope = (unit: string, state: "active" | "failed") => ({
			unit,
			state,
			owner: { pid: process.pid, startTime: "1" },
			ownerAlive: true,
		});
		const populated = "endo-live-cccccccccccccccccccccccc";
		const empty = "endo-live-dddddddddddddddddddddddd";
		const ownLive = "endo-live-eeeeeeeeeeeeeeeeeeeeeeee";
		const live = await liveContainmentV0(stub, {
			liveScopes: () => [scope(populated, "failed"), scope(empty, "failed"), scope(ownLive, "active")],
			scopeProcesses: (_c, unit) => (unit === populated ? [101, 102] : unit === ownLive ? [7] : []),
		});
		expect(live.notes).toEqual([
			`warning: an earlier live session left scope ${populated} (failed) with 2 processes; its stop failed and processes are still in it. \`systemctl --user stop ${populated}.scope\` ends them.`,
		]);
	});

	it("without a user manager, the operator is told before the session starts that cleanup will be unverified", async () => {
		const live = await liveContainmentV0(async () => ({
			ok: false,
			reason: "containment-unavailable",
			detail: "no user manager: XDG_RUNTIME_DIR is not set",
		}));
		expect(live.containment).toBeNull();
		expect(live.notes).toEqual([expect.stringMatching(/not contained here \(no user manager.*unverified/)]);
	});
});

describe.runIf(linux)("LIVE-PROCESS-CONTAINMENT-001: Ctrl-C on `endo harness attach --control` (fake Pi)", () => {
	it("a session whose start fails after Pi launched still reports its cleanup (Codex, #133)", async () => {
		const install = installFakePi("1.0.0");
		cleanup.push(() => install.remove());
		const root = temp("endo-lpc-failstart-");
		const cwd = temp("endo-lpc-failstart-cwd-");
		const pidFile = join(temp("endo-lpc-failstart-pid-"), "descendant.pid");
		const run = spawnSync(process.execPath, [CLI, "harness", "attach", root, "--pi", install.bin, "--cwd", cwd], {
			env: { ...process.env, ...fakePiEnv({ FAKE_PI_SCENARIO: `refuse-get-state,detached-child:${pidFile}` }) },
			encoding: "utf8",
			timeout: 60_000,
		});
		expect(run.status).not.toBe(0);
		const descendant = await descendantOf(pidFile);
		if (contained === null) {
			expect(run.stderr).toMatch(
				/^harness: Pi has exited; whether every process it started has ended is UNVERIFIED/m,
			);
			expect(running(descendant)).toBe(true);
		} else {
			expect(run.stderr).toMatch(
				/^harness: Pi and every process it started have ended \(scope endo-live-[0-9a-f]{24} stopped/m,
			);
			expect(running(descendant)).toBe(false);
		}
	}, 60_000);

	it(`the session ends, and the report says ${contained === null ? "UNVERIFIED (no user manager here)" : "every process Pi started has ended, and none has"}`, async () => {
		const install = installFakePi("1.0.0");
		cleanup.push(() => install.remove());
		const root = temp("endo-lpc-attach-");
		const cwd = temp("endo-lpc-attach-cwd-");
		const pidFile = join(temp("endo-lpc-attach-pid-"), "descendant.pid");
		let stderr = "";
		const child = spawn(
			process.execPath,
			[CLI, "harness", "attach", root, "--pi", install.bin, "--cwd", cwd, "--control"],
			{
				env: { ...process.env, ...fakePiEnv({ FAKE_PI_SCENARIO: `detached-child:${pidFile}` }) },
				stdio: ["ignore", "ignore", "pipe"],
			},
		);
		cleanup.push(() => {
			if (child.exitCode === null) child.kill("SIGKILL");
		});
		child.stderr?.on("data", (chunk) => {
			stderr += chunk;
		});
		const exited = new Promise<number | null>((done) => child.on("exit", (code) => done(code)));
		const descendant = await descendantOf(pidFile);
		expect(await until(() => stderr.includes("serving control at"), 30_000)).toBe(true);
		child.kill("SIGINT");
		expect(await exited).toBe(0);
		if (contained === null) {
			expect(stderr).toMatch(/^note: Pi's processes are not contained here/m);
			expect(stderr).toMatch(/^harness: Pi has exited; whether every process it started has ended is UNVERIFIED/m);
			expect(running(descendant)).toBe(true);
		} else {
			expect(stderr).toMatch(
				/^harness: Pi and every process it started have ended \(scope endo-live-[0-9a-f]{24} stopped/m,
			);
			expect(running(descendant)).toBe(false);
		}
	}, 60_000);

	it("Ctrl-C while Pi has not answered --prompt still ends the session, reports the cleanup, and does not say no prompt was given", async () => {
		const install = installFakePi("1.0.0");
		cleanup.push(() => install.remove());
		const root = temp("endo-lpc-unanswered-");
		const cwd = temp("endo-lpc-unanswered-cwd-");
		const log = join(temp("endo-lpc-unanswered-log-"), "commands.log");
		let stdout = "";
		let stderr = "";
		const child = spawn(
			process.execPath,
			[CLI, "harness", "attach", root, "--pi", install.bin, "--cwd", cwd, "--control", "--prompt", "hello"],
			{
				env: { ...process.env, ...fakePiEnv({ FAKE_PI_SCENARIO: "hang-on:prompt", FAKE_PI_LOG: log }) },
				stdio: ["ignore", "pipe", "pipe"],
			},
		);
		cleanup.push(() => {
			if (child.exitCode === null) child.kill("SIGKILL");
		});
		child.stdout?.on("data", (chunk) => {
			stdout += chunk;
		});
		child.stderr?.on("data", (chunk) => {
			stderr += chunk;
		});
		const exited = new Promise<number | null>((done) => child.on("close", (code) => done(code)));
		// Pi has the prompt and never answers it: the signal arrives while the command waits for that answer.
		expect(await until(() => existsSync(log) && /^prompt$/m.test(readFileSync(log, "utf8")), 30_000)).toBe(true);
		child.kill("SIGINT");
		expect(await exited).toBe(0);
		expect(stderr).toMatch(/^harness: Pi (has exited; whether every|and every) process it started/m);
		expect(stderr).toContain("the prompt was sent, and the session was closed before Pi answered it");
		expect(stderr).not.toContain("no --prompt was sent");
		expect(JSON.parse(stdout)).toMatchObject({ prompt: "unanswered" });
		const overview = spawnSync(process.execPath, [CLI, "harness", "overview", "--root", root], { encoding: "utf8" });
		expect(overview.stdout).toContain('"state": "detached"');
	}, 60_000);
});

// F-02 (ENDOPHASIA-INDEPENDENT-AUDIT-003): before "serving control", while Pi has not answered get_state, a signal used to end the
// command by the default disposition (no exit code, no cleanup report). Both places Pi can stall there are covered: the automatic
// local check's ephemeral Pi (a first start, before any evidence), and the session's own Pi (local checks already recorded).
describe.runIf(linux)("F-02: SIGINT or SIGTERM while Pi is starting (fake Pi that never answers get_state)", () => {
	const piPid = (install: ReturnType<typeof installFakePi>) => {
		const file = join(dirname(install.packageJson), "rpc-pid");
		return existsSync(file) && readFileSync(file, "utf8") !== "" ? Number(readFileSync(file, "utf8")) : null;
	};
	const cmdline = (pid: number) => {
		try {
			return readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0");
		} catch {
			return [];
		}
	};
	for (const phase of ["local check", "session start"] as const)
		for (const signal of ["SIGINT", "SIGTERM"] as const)
			it(`${signal} during the ${phase}: the start is abandoned, Pi is ended and its cleanup reported, and the exit is deliberate and non-zero`, async () => {
				const install = installFakePi("1.0.0");
				cleanup.push(() => install.remove());
				const root = temp("endo-f02-");
				const cwd = temp("endo-f02-cwd-");
				const dir = temp("endo-f02-log-");
				const log = join(dir, "commands.log");
				const descendantFile = join(dir, "descendant.pid");
				if (phase === "session start") {
					// The local checks are recorded first, so the next start goes straight to the session's own Pi.
					const checked = spawnSync(process.execPath, [CLI, "harness", "check", root, "--pi", install.bin], {
						env: { ...process.env, ...fakePiEnv() },
						encoding: "utf8",
						timeout: 60_000,
					});
					expect(checked.status, checked.stderr).toBe(0);
				}
				let stdout = "";
				let stderr = "";
				const child = spawn(
					process.execPath,
					[CLI, "harness", "attach", root, "--pi", install.bin, "--cwd", cwd, "--control"],
					{
						env: {
							...process.env,
							...fakePiEnv({
								FAKE_PI_SCENARIO: `hang-on:get_state,record-rpc-pid,detached-child:${descendantFile}`,
								FAKE_PI_LOG: log,
							}),
						},
						stdio: ["ignore", "pipe", "pipe"],
					},
				);
				cleanup.push(() => {
					if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
				});
				child.stdout?.on("data", (chunk) => {
					stdout += chunk;
				});
				child.stderr?.on("data", (chunk) => {
					stderr += chunk;
				});
				const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((done) =>
					child.on("close", (code, signal) => done({ code, signal })),
				);
				// Pi has get_state and never answers it.
				expect(
					await until(
						() => existsSync(log) && /^get_state$/m.test(readFileSync(log, "utf8")) && piPid(install) !== null,
						30_000,
					),
				).toBe(true);
				const pi = piPid(install) as number;
				owned(pi);
				expect(running(pi)).toBe(true);
				// The Pi that is stalled is the one this phase is about: the ephemeral check's, or the session's own.
				expect(cmdline(pi).includes("--no-session")).toBe(phase === "local check");
				const descendant = phase === "session start" ? await descendantOf(descendantFile) : null;
				child.kill(signal);
				const end = await exited;
				expect(end).toEqual({ code: 1, signal: null });
				expect(stderr).not.toContain("serving control at");
				expect(stderr).toMatch(/^harness: Pi (has exited; whether every|and every) process it started/m);
				expect(stderr).toContain(`${signal} while Pi was starting: the session was not opened`);
				expect(stdout).toBe("");
				expect(running(pi)).toBe(false);
				if (descendant !== null) {
					if (contained === null) {
						expect(stderr).toMatch(
							/^harness: Pi has exited; whether every process it started has ended is UNVERIFIED/m,
						);
					} else {
						expect(stderr).toMatch(
							/^harness: Pi and every process it started have ended \(scope endo-live-[0-9a-f]{24} stopped/m,
						);
						expect(running(descendant)).toBe(false);
					}
				}
			}, 90_000);
});

// F230-01, F230-02 and F230-04 of the independent review of #230 (30 December 2026): one listener has to span the whole attach. A signal
// that is waiting when its listener is removed is lost, and a listener that goes with the first signal lets a quick second one end endo
// while it is closing the recording, after which the next attach refuses the store.
describe.runIf(linux)("F-02: one signal listener for the whole attach (fake Pi)", () => {
	const REPORTED = /^harness: Pi (has exited; whether every|and every) process it started/m;
	/** An attach, by default with its local checks already recorded, so that it goes straight to the session's own Pi. */
	const attaching = (
		scenario: string,
		args: string[],
		{
			recorded = true,
			installed = "",
			node = [CLI],
			env = {},
		}: { recorded?: boolean; installed?: string; node?: string[]; env?: Record<string, string> } = {},
	) => {
		const install = installFakePi("1.0.0");
		cleanup.push(() => install.remove());
		const root = temp("endo-sig-");
		const cwd = temp("endo-sig-cwd-");
		const log = join(temp("endo-sig-log-"), "commands.log");
		if (recorded) {
			const checked = spawnSync(process.execPath, [CLI, "harness", "check", root, "--pi", install.bin], {
				env: { ...process.env, ...fakePiEnv() },
				encoding: "utf8",
				timeout: 60_000,
			});
			expect(checked.status, checked.stderr).toBe(0);
		}
		if (installed !== "") install.setScenario(installed);
		const attach = ["harness", "attach", root, "--pi", install.bin, "--cwd", cwd];
		const child = spawn(process.execPath, [...node, ...attach, ...args], {
			env: { ...process.env, ...fakePiEnv({ FAKE_PI_SCENARIO: scenario, FAKE_PI_LOG: log, ...env }) },
			stdio: ["ignore", "ignore", "pipe"],
		});
		let stderr = "";
		child.stderr?.on("data", (chunk) => {
			stderr += chunk;
		});
		cleanup.push(() => {
			if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
		});
		const closed = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((done) =>
			child.on("close", (code, signal) => done({ code, signal })),
		);
		return {
			child,
			install,
			stderr: () => stderr,
			received: (command: string) => existsSync(log) && readFileSync(log, "utf8").split("\n").includes(command),
			times: (command: string) =>
				readFileSync(log, "utf8")
					.split("\n")
					.filter((line) => line === command).length,
			/** A signal to Pi itself (needs `record-rpc-pid`); a stopped Pi no longer answers, as if it hung. */
			signalPi: (signal: NodeJS.Signals) => {
				const pi = Number(readFileSync(join(dirname(install.packageJson), "rpc-pid"), "utf8"));
				owned(pi);
				process.kill(pi, signal);
			},
			/** What Pi itself saved of its sessions. */
			saved: () =>
				readdirSync(join(root, "pi-sessions", "pi.default"))
					.map((file) => readFileSync(join(root, "pi-sessions", "pi.default", file), "utf8"))
					.join("\n"),
			/** How the store says that the session before the last one ended, as an attach that resumes it records it. */
			previousEnd: () =>
				readdirSync(root, { recursive: true, encoding: "utf8" })
					.filter((file) => file.endsWith("events.log"))
					.flatMap((file) => [...readFileSync(join(root, file), "utf8").matchAll(/"previousEnd":\s*"([^"]*)"/g)])
					.at(-1)?.[1],
			/** How it ended, or null when it is still running after 15 s: the signal was lost. */
			ended: () => Promise.race([closed, new Promise<null>((done) => setTimeout(done, 15_000, null))]),
			/** The recording was left whole: an ordinary attach opens the same store again. */
			expectAttachable: () => {
				const next = spawnSync(process.execPath, [CLI, ...attach], {
					env: { ...process.env, ...fakePiEnv() },
					encoding: "utf8",
					timeout: 60_000,
				});
				expect(next.status, next.stderr).toBe(0);
			},
		};
	};

	for (const signal of ["SIGINT", "SIGTERM"] as const)
		it(`${signal} together with the answer that completes the open is not lost: nothing is served, the prompt is not sent, and the cleanup is reported`, async () => {
			const hold = join(temp("endo-sig-hold-"), "answer");
			const run = attaching(`hold-answer:get_entries:${hold}`, ["--control", "--prompt", "hello"]);
			expect(await until(() => run.received("get_entries"), 30_000)).toBe(true);
			// endo is stopped while the answer and the signal arrive, so it finds both at once however busy this host is.
			run.child.kill("SIGSTOP");
			writeFileSync(hold, "");
			expect(await until(() => existsSync(`${hold}.sent`))).toBe(true);
			run.child.kill(signal);
			run.child.kill("SIGCONT");
			expect(await run.ended()).toEqual({ code: 1, signal: null });
			expect(run.stderr()).toContain(`${signal} while Pi was starting: the session was not opened`);
			expect(run.stderr()).toMatch(REPORTED);
			expect(run.stderr()).not.toContain("serving control at");
			expect(run.received("prompt")).toBe(false);
			// The start was given up: Pi is not asked for its entries once more.
			expect(run.times("get_entries")).toBe(1);
			run.expectAttachable();
		}, 90_000);

	for (const signal of ["SIGINT", "SIGTERM"] as const)
		it(`${signal} while the control endpoint is starting: nothing is served and the prompt is not sent`, async () => {
			// endo raises the signal itself as it starts to listen, so it is always waiting at the same place.
			const raise = `import { Server } from "node:net";
				const listen = Server.prototype.listen;
				Server.prototype.listen = function (...args) {
					if (String(args[0]).endsWith("endpoint.sock")) process.kill(process.pid, "${signal}");
					return listen.apply(this, args);
				};`;
			const run = attaching("", ["--control", "--prompt", "hello"], {
				node: ["--import", `data:text/javascript,${encodeURIComponent(raise)}`, CLI],
			});
			expect(await run.ended()).toEqual({ code: 1, signal: null });
			expect(run.stderr()).toContain(`${signal} while Pi was starting: the session was not opened`);
			expect(run.stderr()).toMatch(REPORTED);
			expect(run.stderr()).not.toContain("serving control at");
			expect(run.received("prompt")).toBe(false);
			run.expectAttachable();
		}, 90_000);

	it("Ctrl-C as the open completes, with a Pi that no longer answers: the start ends without waiting for it", async () => {
		const hold = join(temp("endo-sig-hold-"), "answer");
		const run = attaching(`record-rpc-pid,hold-answer:get_entries:${hold}`, ["--control"]);
		expect(await until(() => run.received("get_entries"), 30_000)).toBe(true);
		run.child.kill("SIGSTOP");
		writeFileSync(hold, "");
		expect(await until(() => existsSync(`${hold}.sent`))).toBe(true);
		run.signalPi("SIGSTOP");
		run.child.kill("SIGINT");
		run.child.kill("SIGCONT");
		expect(await run.ended()).toEqual({ code: 1, signal: null });
		expect(run.stderr()).toMatch(REPORTED);
		run.expectAttachable();
	}, 90_000);

	for (const [control, code] of [
		[false, 1],
		[true, 0],
	] as const)
		it(`Ctrl-C during --prompt ${control ? "with" : "without"} --control, with a Pi that no longer answers: the last read is given up, and the session is closed and reported`, async () => {
			const run = attaching("record-rpc-pid,hang-on:prompt", [
				...(control ? ["--control"] : []),
				"--prompt",
				"hello",
			]);
			expect(await until(() => run.received("prompt"), 30_000)).toBe(true);
			run.signalPi("SIGSTOP");
			run.child.kill("SIGINT");
			expect(await run.ended()).toEqual({ code, signal: null });
			expect(run.stderr()).toMatch(REPORTED);
			run.expectAttachable();
			// endo stopped Pi itself, so the recording must not call it a crash (F230F-01).
			expect(run.previousEnd()).toBe("runtime-exited-expected");
		}, 90_000);

	it("Ctrl-C while an attach is already closing, with a Pi that does not answer the last read: that read is given up too", async () => {
		const hold = join(temp("endo-sig-hold-"), "answer");
		const run = attaching(`hold-answer:get_entries:${hold}`, []);
		expect(await until(() => run.received("get_entries"), 30_000)).toBe(true);
		// The read that completes the open is answered; the last one, which follows at once, is held again.
		run.child.kill("SIGSTOP");
		writeFileSync(hold, "");
		expect(await until(() => existsSync(`${hold}.sent`))).toBe(true);
		rmSync(hold);
		run.child.kill("SIGCONT");
		expect(await until(() => run.times("get_entries") === 2)).toBe(true);
		run.child.kill("SIGINT");
		expect(await run.ended()).toEqual({ code: 0, signal: null });
		expect(run.stderr()).toMatch(REPORTED);
		run.expectAttachable();
	}, 90_000);

	it("Ctrl-C during a run, with a Pi that still answers: Pi keeps its usual time to finish and save its session", async () => {
		// The run ends 7 s after the prompt: later than a Pi that no longer answers is stopped (5 s), and within the usual 10 s.
		const run = attaching("", ["--prompt", "hello"], { env: { FAKE_PI_STEP_MS: "3500" } });
		expect(await until(() => run.received("prompt"), 30_000)).toBe(true);
		run.child.kill("SIGINT");
		expect(await run.ended()).toEqual({ code: 1, signal: null });
		expect(run.stderr()).toMatch(REPORTED);
		expect(run.saved()).toContain("fake reply");
	}, 90_000);

	it("Ctrl-C while the run after --prompt has not settled leaves no timer that keeps the process alive", async () => {
		// Called as a function, so that nothing but its own work ends this process.
		const program = `const { harnessAttachCommand } = await import(${JSON.stringify(new URL("../cli/harness.ts", import.meta.url).href)});
			await harnessAttachCommand(process.argv.slice(3)).catch((error) => {
				console.error(error.message);
				process.exitCode = 1;
			});`;
		const run = attaching("record-rpc-pid", ["--prompt", "hello", "--wait", "60000"], {
			node: ["--input-type=module", "--eval", program, "--"],
			env: { FAKE_PI_STEP_MS: "60000" },
		});
		expect(await until(() => run.received("prompt"), 30_000)).toBe(true);
		// Pi accepts the prompt at once; endo then waits for the run.
		await new Promise((done) => setTimeout(done, 500));
		const reads = run.times("get_entries");
		run.child.kill("SIGINT");
		expect(await until(() => run.times("get_entries") > reads)).toBe(true);
		// Pi ends once the last read has reached it, so the close has nothing left to wait for.
		const interrupted = performance.now();
		run.signalPi("SIGKILL");
		expect(await run.ended()).toEqual({ code: 1, signal: null });
		// Less than the 5 s limit of a last read, whose timer is not left behind either.
		expect(performance.now() - interrupted).toBeLessThan(4000);
		expect(run.stderr()).toContain("SIGINT while waiting for Pi: the session was closed");
		expect(run.stderr()).toMatch(REPORTED);
	}, 90_000);

	for (const signal of ["SIGINT", "SIGTERM"] as const) {
		it(`two ${signal} in quick succession while Pi is starting: the start is still closed and reported, and the store can be attached again`, async () => {
			const run = attaching("hang-on:get_state", ["--control"]);
			expect(await until(() => run.received("get_state"), 30_000)).toBe(true);
			run.child.kill(signal);
			await new Promise((done) => setTimeout(done, 5));
			run.child.kill(signal);
			expect(await run.ended()).toEqual({ code: 1, signal: null });
			expect(run.stderr()).toMatch(REPORTED);
			run.expectAttachable();
		}, 90_000);

		it(`two ${signal} in quick succession on a served session: it is still closed and reported, and the store can be attached again`, async () => {
			const run = attaching("", ["--control"]);
			expect(await until(() => run.stderr().includes("serving control at"), 30_000)).toBe(true);
			run.child.kill(signal);
			await new Promise((done) => setTimeout(done, 5));
			run.child.kill(signal);
			expect(await run.ended()).toEqual({ code: 0, signal: null });
			expect(run.stderr()).toMatch(REPORTED);
			run.expectAttachable();
		}, 90_000);
	}

	it("a start that does not stop is still ended by a second Ctrl-C more than two seconds after the first", async () => {
		const run = attaching("", ["--control"], { recorded: false, installed: "version-hang" });
		expect(await until(() => existsSync(join(dirname(run.install.packageJson), "version-asked")), 30_000)).toBe(true);
		run.child.kill("SIGINT");
		await new Promise((done) => setTimeout(done, 2500));
		expect(run.child.exitCode ?? run.child.signalCode).toBeNull();
		const second = performance.now();
		run.child.kill("SIGINT");
		expect(await run.ended()).toEqual({ code: null, signal: "SIGINT" });
		// By the signal, not because the version was answered (9 s after it was asked).
		expect(performance.now() - second).toBeLessThan(3000);
	}, 60_000);

	it("Ctrl-C without --control while Pi has not answered --prompt closes the session and reports its cleanup", async () => {
		const run = attaching("hang-on:prompt", ["--prompt", "hello"]);
		expect(await until(() => run.received("prompt"), 30_000)).toBe(true);
		run.child.kill("SIGINT");
		expect(await run.ended()).toEqual({ code: 1, signal: null });
		expect(run.stderr()).toContain("SIGINT while waiting for Pi: the session was closed");
		expect(run.stderr()).toMatch(REPORTED);
		run.expectAttachable();
	}, 90_000);

	it("an attach leaves no signal listener behind, however it ends, and has one of each while it runs", async () => {
		const install = installFakePi("1.0.0");
		cleanup.push(() => install.remove());
		const root = temp("endo-sig-listeners-");
		const cwd = temp("endo-sig-listeners-cwd-");
		const counts = () => [process.listenerCount("SIGINT"), process.listenerCount("SIGTERM")];
		const before = counts();
		const args = [root, "--pi", install.bin, "--cwd", cwd];
		await harnessAttachCommand(args);
		expect(counts()).toEqual(before);

		const served = harnessAttachCommand([...args, "--control"]);
		const socket = join(root, "control", "pi.default", "endpoint.sock");
		expect(await until(() => existsSync(socket), 30_000)).toBe(true);
		expect(counts()).toEqual(before.map((count) => count + 1));
		const close = spawn(process.execPath, [CLI, "steer", "close", root], { stdio: "ignore" });
		await Promise.all([served, new Promise((done) => close.on("close", done))]);
		expect(counts()).toEqual(before);

		install.setScenario("refuse-get-state");
		await expect(harnessAttachCommand(args)).rejects.toThrow();
		expect(counts()).toEqual(before);
	}, 90_000);
});
