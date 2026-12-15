import { spawn } from "node:child_process";
import { once } from "node:events";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
	assertProcessStartStableV0,
	LinuxInspectionFailureV0,
	selectLoopbackListenerV0,
} from "../research/governed-initial-continuation/aa/linux-host-inspection.ts";
import { inspectSocketOwnersV0 } from "../research/governed-initial-continuation/aa/linux-ownership.ts";
import {
	parseModelMappingsV0,
	parseProcessStartTicksV0,
	parseTcpListenersV0,
} from "../research/governed-initial-continuation/aa/linux-proc.ts";
import { validateExplicitServerArgsV0 } from "../research/governed-initial-continuation/aa/linux-profile.ts";

describe("bounded Linux observer parsers", () => {
	it("decodes the exact IPv4 address and listener inode", () => {
		const header = "sl local_address rem_address st tx_queue rx_queue tr tm->when retrnsmt uid timeout inode";
		const row = "0: 0100007F:1F90 00000000:0000 0A 00000000:00000000 00:00000000 00000000 1000 0 12345";
		expect(parseTcpListenersV0(`${header}\n${row}\n`)).toEqual([
			{ address: "127.0.0.1", port: 8080, inode: "12345" },
		]);
		expect(parseTcpListenersV0(`${header}\n${row.replace(" 0A ", " 0a ")}`)).toHaveLength(1);
		expect(() => parseTcpListenersV0(`${header}\n0: bad`)).toThrow();
		expect(() => parseTcpListenersV0(`${header}\n${row.replace(" 0A ", " ZZ ")}`)).toThrow();
	});
	it("extracts start ticks despite parentheses in the process name", () => {
		const fields = ["S", ...Array(18).fill("0"), "123456", ...Array(5).fill("0")];
		expect(parseProcessStartTicksV0(`42 (a ) b) ${fields.join(" ")}`, 42)).toBe("123456");
		try {
			assertProcessStartStableV0(42, "123455", `42 (a ) b) ${fields.join(" ")}`);
			throw new Error("accepted");
		} catch (error) {
			expect(error).toMatchObject({ field: "process", classification: "MISMATCH" });
		}
		try {
			assertProcessStartStableV0(42, "123455", "42 (bad) S");
			throw new Error("accepted");
		} catch (error) {
			expect(error).toMatchObject({ field: "process", classification: "UNAVAILABLE" });
		}
		expect(() => parseProcessStartTicksV0("42 (bad) S", 42)).toThrow();
	});
	it("classifies IPv6 and multiple IPv4 listeners conservatively", () => {
		const header = "sl local_address rem_address st tx_queue rx_queue tr tm->when retrnsmt uid timeout inode";
		const v4 = "0: 0100007F:1F90 00000000:0000 0A 00000000:00000000 00:00000000 00000000 1000 0 12345";
		const v6 =
			"1: 00000000000000000000000000000000:1F90 00000000000000000000000000000000:0000 0A 00000000:00000000 00:00000000 00000000 1000 0 12346";
		expect(selectLoopbackListenerV0(`${header}\n${v4}`, header, 8080)).toHaveLength(1);
		try {
			selectLoopbackListenerV0(`${header}\n${v4}`, `${header}\n${v6}`, 8080);
			throw new Error("accepted");
		} catch (error) {
			expect(error).toBeInstanceOf(LinuxInspectionFailureV0);
			expect(error).toMatchObject({ field: "ipv6", classification: "MISMATCH" });
		}
		try {
			selectLoopbackListenerV0(`${header}\n${v4}\n${v4.replace("12345", "99999")}`, header, 8080);
			throw new Error("accepted");
		} catch (error) {
			expect(error).toMatchObject({ field: "listenerPort", classification: "MISMATCH" });
		}
	});
	it("distinguishes sole, shared and unobservable socket owners", async () => {
		const root = mkdtempSync(join(tmpdir(), "endo-owner-fixture-"));
		try {
			mkdirSync(join(root, "100", "fd"), { recursive: true });
			symlinkSync("socket:[123]", join(root, "100", "fd", "3"));
			expect(await inspectSocketOwnersV0(root, "123", 100, () => {})).toBe("MATCH");
			mkdirSync(join(root, "101", "fd"), { recursive: true });
			symlinkSync("socket:[123]", join(root, "101", "fd", "4"));
			expect(await inspectSocketOwnersV0(root, "123", 100, () => {})).toBe("MISMATCH");
			rmSync(join(root, "101", "fd"), { recursive: true });
			expect(await inspectSocketOwnersV0(root, "123", 100, () => {})).toBe("UNAVAILABLE");
			if (process.getuid?.() !== 0) {
				mkdirSync(join(root, "101", "fd"));
				chmodSync(join(root, "101", "fd"), 0);
				try {
					expect(await inspectSocketOwnersV0(root, "123", 100, () => {})).toBe("UNAVAILABLE");
				} finally {
					chmodSync(join(root, "101", "fd"), 0o700);
				}
			}
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});
	it("keeps scanning past a process that exits during the scan", async () => {
		const root = mkdtempSync(join(tmpdir(), "endo-owner-fixture-"));
		const owner = (pid: string, inode: string) => {
			mkdirSync(join(root, pid, "fd"), { recursive: true });
			symlinkSync(`socket:[${inode}]`, join(root, pid, "fd", "3"));
		};
		// Every process is already listed when the first check runs; 101 exits then, before it can be read.
		const exitDuringScan = () => rmSync(join(root, "101"), { recursive: true, force: true });
		try {
			owner("100", "123");
			owner("101", "999");
			expect(await inspectSocketOwnersV0(root, "123", 100, () => {})).toBe("MATCH");
			// Its descriptors were never seen, so sole ownership is not claimed.
			expect(await inspectSocketOwnersV0(root, "123", 100, exitDuringScan)).toBe("UNAVAILABLE");
			// And it hides nobody: another holder is still found.
			owner("101", "999");
			owner("102", "123");
			expect(await inspectSocketOwnersV0(root, "123", 100, exitDuringScan)).toBe("MISMATCH");
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});
	// A task that exits while procfs is listing it is reported without a type, and an entry without a type makes
	// `opendir` stat a path that is already gone. No ordinary directory does that, so this uses the kernel's own task
	// listing of one child that keeps starting and ending threads; nothing else on the host is involved.
	it.runIf(process.platform === "linux")("is not stopped by tasks that exit while procfs lists them", async () => {
		const churn = `import threading
print("ready", flush=True)
while True:
 ts=[threading.Thread(target=int) for _ in range(8)]
 for t in ts: t.start()
 for t in ts: t.join()
`;
		const child = spawn("/usr/bin/python3", ["-I", "-S", "-c", churn], { stdio: ["ignore", "pipe", "ignore"] });
		try {
			await once(child.stdout, "data");
			const outcomes = new Set<string>();
			for (let scan = 0; scan < 3000; scan++)
				outcomes.add(await inspectSocketOwnersV0(`/proc/${child.pid}/task`, "1", child.pid!, () => {}));
			expect(child.exitCode).toBeNull();
			// Nobody holds inode 1, so ownership is never established either.
			expect([...outcomes]).toEqual(["UNAVAILABLE"]);
		} finally {
			child.kill("SIGKILL");
		}
	});
	it("retains deleted GGUF mappings instead of treating them as valid paths", () => {
		const lines =
			"1000-2000 r--p 00000000 08:01 55 /tmp/model.gguf (deleted)\n2000-3000 r-xp 00000000 00:00 0 [vdso]\n";
		expect(parseModelMappingsV0(lines)).toEqual([
			{
				start: "1000",
				end: "2000",
				permissions: "r--p",
				offset: "00000000",
				deviceMajor: "8",
				deviceMinor: "1",
				inode: "55",
				path: "/tmp/model.gguf (deleted)",
			},
		]);
		expect(() => parseModelMappingsV0("not-a-mapping")).toThrow();
		expect(() => parseModelMappingsV0("2000-1000 r--p 00000000 08:01 55 /tmp/model.gguf")).toThrow();
	});
});

describe("explicit llama.cpp configuration profile", () => {
	const profile = {
		endpoint: "http://127.0.0.1:8080",
		modelPath: "/private/model.gguf",
		modelAlias: "test-model",
		gpuLayers: "12",
	};
	const args = [
		"llama-server",
		"--host",
		"127.0.0.1",
		"--port",
		"8080",
		"--model",
		profile.modelPath,
		"--alias",
		profile.modelAlias,
		"--ctx-size",
		"65536",
		"--parallel",
		"1",
		"--batch-size",
		"512",
		"--ubatch-size",
		"128",
		"--cache-type-k",
		"q4_0",
		"--cache-type-v",
		"q4_0",
		"--flash-attn",
		"on",
		"--n-gpu-layers",
		"12",
		"--fit",
		"off",
		"--cache-ram",
		"0",
		"--ctx-checkpoints",
		"0",
		"--reasoning-format",
		"deepseek",
		"--jinja",
		"--no-context-shift",
		"--no-cache-idle-slots",
	];
	it("requires every supported value explicitly", () => {
		expect(() => validateExplicitServerArgsV0(args, ["PATH", "HOME"], profile)).not.toThrow();
		expect(() => validateExplicitServerArgsV0(args.slice(0, -1), [], profile)).toThrow();
	});
	it("refuses router, conflicting flags, environment overrides and remote endpoints", () => {
		for (const extra of [
			["--models-dir", "/tmp"],
			["--port", "8081"],
			["--api-key", "secret"],
		])
			expect(() => validateExplicitServerArgsV0([...args, ...extra], [], profile)).toThrow();
		expect(() => validateExplicitServerArgsV0(args, ["LLAMA_ARG_CTX_SIZE"], profile)).toThrow();
		expect(() => validateExplicitServerArgsV0(args, ["LD_PRELOAD"], profile)).toThrow();
		expect(() => validateExplicitServerArgsV0(args, [], { ...profile, endpoint: "http://192.0.2.1:8080" })).toThrow();
	});
});
