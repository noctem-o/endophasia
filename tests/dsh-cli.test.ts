// CLI acceptance uses retained sanitised runtime fixtures and explicitly synthetic mutations only. Every process has
// isolated HOME/XDG/key/store paths; no DSH installation, active session or provider is consulted.
import { execFile, spawnSync } from "node:child_process";
import {
	appendFileSync,
	chmodSync,
	existsSync,
	linkSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	renameSync,
	rmSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { COORDINATOR_ENV_V0, coordinatorBwrapV0, projectStatusCommandV0 } from "../adapters/coordinator/status.ts";
import { DSH_NATIVE_LOSS_ACCOUNTING_V0, projectDshTrajectoryV0, readDshLog } from "../adapters/dsh-native/index.ts";
import { dshRecordedEventIdV0 } from "../adapters/dsh-native/mapping.ts";
import { dshImportCommand } from "../cli/dsh.ts";
import { cockpitStreamsInventory, readCockpitStreams } from "../cockpit/streams.ts";
import type { EndoEventV0 } from "../protocol/event.ts";
import { encodeFrames, encodeRaw } from "../research/dsh-native/synthetic.ts";
import { canonicalEndoJsonV0 } from "../runtime/contracts/canonical-json.ts";
import { DevelopTasksStoreV0 } from "../storage/develop-tasks.ts";
import * as storeModule from "../storage/event-store.ts";
import { createEndoDurableEventStoreV0 } from "../storage/event-store.ts";
import { readEndoEventStoreV0 } from "../storage/event-store-read.ts";
import { createEndoFrameLogV0 } from "../storage/log.ts";
import {
	attachEndoEventStoreWriterV0,
	initEndoEventStoreV0,
	migrateEndoEventStoreV0,
} from "../storage/store-format-write.ts";
import { concurrentEvent } from "./helpers/concurrent-event-fixture.ts";
import { readEventLogBytesV0 } from "./helpers/event-log-bytes.ts";

const CLI = fileURLToPath(new URL("../cli/index.ts", import.meta.url));
const FIXTURES = fileURLToPath(new URL("../research/dsh-native/fixtures/real/", import.meta.url));
const roots: string[] = [];
function scratch() {
	const root = mkdtempSync(join(tmpdir(), "endo-dsh-cli-"));
	roots.push(root);
	return root;
}
afterAll(() => {
	for (const root of roots) rmSync(root, { recursive: true, force: true });
});
afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllEnvs();
	process.exitCode = undefined;
});
function env(root: string) {
	return {
		PATH: process.env.PATH ?? "",
		HOME: join(root, "home"),
		XDG_DATA_HOME: join(root, "data"),
		ENDO_DIGEST_KEY_FILE: join(root, "key"),
		NO_COLOR: "1",
		NODE_NO_WARNINGS: "1",
	};
}
function run(root: string, args: string[], extra: Record<string, string | undefined> = {}) {
	return spawnSync(process.execPath, [CLI, ...args], {
		cwd: root,
		env: { ...env(root), ...extra },
		encoding: "utf8",
		timeout: 20000,
	});
}
function source(
	root: string,
	name = "tool-read",
	bytes: Uint8Array = readFileSync(join(FIXTURES, `${name}.events.jsonl`)),
) {
	const directory = join(root, "source");
	mkdirSync(directory, { recursive: true });
	writeFileSync(join(directory, "session.v4.jsonl"), bytes);
	writeFileSync(join(directory, "session.lock"), "synthetic lock; never opened by the CLI");
	return directory;
}
// Access time is deliberately excluded: reads may update it at the filesystem's discretion. No metadata restoration writes.
function snapshot(directory: string): unknown {
	return [".", ...readdirSync(directory)].sort().map((name) => {
		const path = join(directory, name),
			st = lstatSync(path);
		return {
			name,
			size: st.size,
			mode: st.mode,
			mtime: st.mtimeMs,
			ctime: st.ctimeMs,
			ino: st.ino,
			bytes: st.isFile() ? readFileSync(path).toString("hex") : null,
		};
	});
}
function attempt(root: string, args: string[], extra: Record<string, string | undefined> = {}) {
	const dir = join(root, "source"),
		before = snapshot(dir),
		result = run(root, args, extra);
	expect(snapshot(dir)).toEqual(before);
	expect(result.signal).toBeNull();
	return result;
}
function report(result: ReturnType<typeof run>, status: string, exit: number) {
	expect(result.status, result.stderr).toBe(exit);
	const value = JSON.parse(result.stdout);
	expect(value.status).toBe(status);
	expect(result.stdout).toBe(canonicalEndoJsonV0(value));
	return value;
}
function events(root: string) {
	const store = createEndoDurableEventStoreV0(root, { readOnly: true });
	try {
		return store.page({ limit: 10000 }).events;
	} finally {
		store.close();
	}
}
const logPath = (root: string) => join(root, "store", "events", "events.log");
const keyFile = (byte: string) =>
	JSON.stringify({ schemaVersion: "endo.digest-key.v0", domain: "installation", key: byte.repeat(32) });

describe("native DSH CLI dispatch and resource-free commands", () => {
	it("help advertises explicit cold import and static fidelity accounting without creating resources", () => {
		const root = scratch();
		const result = run(root, ["--help"]);
		expect(result.status).toBe(0);
		expect(result.stdout).toContain("dsh import");
		expect(result.stdout).toContain("dsh loss-accounting");
		expect(readdirSync(root)).toEqual([]);
	});
	it.each([
		[],
		["bad"],
		["constructor"],
		["toString"],
		["__proto__"],
		["loss-accounting", "extra"],
		["loss-accounting", "--root", "store"],
	])("rejects invalid family invocation %j without side effects", (...args: string[]) => {
		const root = scratch(),
			result = run(root, ["dsh", ...args]);
		expect(result.status).toBe(1);
		expect(result.stdout).toBe("");
		expect(result.stderr).toContain("usage: endo dsh");
		expect(readdirSync(root)).toEqual([]);
	});
	it("loss accounting is exactly the exported static contract even without HOME, key, store or DSH", () => {
		const root = scratch(),
			result = run(root, ["dsh", "loss-accounting"], {
				HOME: undefined,
				XDG_DATA_HOME: undefined,
				ENDO_DIGEST_KEY_FILE: undefined,
			});
		expect(result.status).toBe(0);
		expect(result.stdout).toBe(canonicalEndoJsonV0(DSH_NATIVE_LOSS_ACCOUNTING_V0));
		expect(result.stderr).toBe("");
		expect(readdirSync(root)).toEqual([]);
	});
	it.each([
		[],
		["--root"],
		["--root", ""],
		["--root", "store"],
		["--bad"],
		[""],
		["--root", "a", "--root", "b", "source"],
		["a", "b", "source"],
		["a", "source", "--root", "b"],
		["source", "--unknown"],
		["source", "extra", "--root", "a"],
	])("rejects malformed import %j before creating resources", (...args: string[]) => {
		const root = scratch(),
			result = run(root, ["dsh", "import", ...args]);
		expect(result.status).toBe(1);
		expect(result.stdout).toBe("");
		expect(result.stderr).toContain("usage: endo dsh import");
		expect(readdirSync(root)).toEqual([]);
	});
});

describe("native DSH CLI import", () => {
	it.each(["named", "positional", "default-env", "default-xdg", "default-home"])(
		"imports and reimports with %s root",
		(kind) => {
			const root = scratch(),
				dir = source(root);
			let args = ["dsh", "import", dir],
				extra: Record<string, string | undefined> = {},
				dest = join(root, "store");
			if (kind === "named") args = ["dsh", "import", "--root", dest, dir];
			if (kind === "positional") args = ["dsh", "import", dest, dir];
			if (kind === "default-env") extra.ENDO_STORE_ROOT = dest;
			if (kind === "default-xdg") dest = join(root, "data", "endophasia", "store");
			if (kind === "default-home") {
				extra.XDG_DATA_HOME = undefined;
				dest = join(root, "home", ".local", "share", "endophasia", "store");
			}
			mkdirSync(join(dest, "events"), { recursive: true });
			const first = attempt(root, args, extra);
			report(first, "imported", 0);
			expect(existsSync(join(root, "key"))).toBe(true);
			expect(events(dest).length).toBeGreaterThan(0);
			const before = readFileSync(join(dest, "events", "events.log"));
			const same = report(attempt(root, args, extra), "unchanged", 0);
			expect(Object.values(same.appended)).toEqual([0, 0, 0, 0]);
			expect(readFileSync(join(dest, "events", "events.log"))).toEqual(before);
			if (kind.startsWith("default")) expect(first.stderr).toContain("using the default store");
			else expect(first.stderr).toBe("");
		},
	);
	it.each(["xdg", "home"])("creates the existing installation key at its %s default", (kind) => {
		const root = scratch(),
			dir = source(root),
			extra: Record<string, string | undefined> = { ENDO_DIGEST_KEY_FILE: undefined };
		mkdirSync(join(root, "store", "events"), { recursive: true });
		if (kind === "home") extra.XDG_DATA_HOME = undefined;
		report(attempt(root, ["dsh", "import", join(root, "store"), dir], extra), "imported", 0);
		const key =
			kind === "xdg"
				? join(root, "data", "endophasia", "digest-key")
				: join(root, "home", ".local", "share", "endophasia", "digest-key");
		expect(existsSync(key)).toBe(true);
		expect(statSync(key).mode & 0o077).toBe(0);
	});
	it("incremental import preserves the same evidence and layers while retaining per-import clocks/checkpoints", () => {
		const root = scratch(),
			bytes = readFileSync(join(FIXTURES, "tool-read.events.jsonl")),
			read = readDshLog(bytes);
		const dir = source(root, "tool-read", encodeRaw(read.header!, read.events.slice(0, 10))),
			dest = join(root, "store"),
			one = join(root, "one-shot");
		for (const path of [dest, one]) mkdirSync(join(path, "events"), { recursive: true });
		report(attempt(root, ["dsh", "import", dest, dir]), "imported", 0);
		writeFileSync(join(dir, "session.v4.jsonl"), bytes);
		report(attempt(root, ["dsh", "import", dest, dir]), "imported", 0);
		report(attempt(root, ["dsh", "import", one, dir]), "imported", 0);
		const incremental = events(dest),
			single = events(one);
		const evidence = (all: typeof single) =>
			all
				.filter((e) => e.kind !== "dsh.import-checkpoint")
				.map(({ at: _at, ...e }) => e)
				.sort((a, b) => a.id.localeCompare(b.id));
		expect(evidence(incremental)).toEqual(evidence(single));
		expect(incremental.filter((e) => e.kind === "dsh.import-checkpoint")).toHaveLength(2);
		expect(single.filter((e) => e.kind === "dsh.import-checkpoint")).toHaveLength(1);
		expect(projectDshTrajectoryV0(incremental, { session: "session-1", store: dest }).layers).toEqual(
			projectDshTrajectoryV0(single, { session: "session-1", store: one }).layers,
		);
	});
	it.each(["history", "shorter", "domain", "mapping"])(
		"refuses changed %s without replacing destination evidence",
		(kind) => {
			const root = scratch(),
				dir = source(root),
				dest = join(root, "store"),
				args = ["dsh", "import", dest, dir];
			mkdirSync(join(dest, "events"), { recursive: true });
			report(attempt(root, args), "imported", 0);
			if (kind === "domain") writeFileSync(join(root, "key"), keyFile("77"));
			if (kind === "history" || kind === "shorter") {
				const read = readDshLog(readFileSync(join(dir, "session.v4.jsonl")));
				if (kind === "history") (read.events[0]!.data as any).message = "synthetic changed history";
				writeFileSync(
					join(dir, "session.v4.jsonl"),
					encodeRaw(read.header!, kind === "shorter" ? read.events.slice(0, 10) : read.events),
				);
			}
			if (kind === "mapping") {
				const saved = JSON.parse(JSON.stringify(events(dest))) as EndoEventV0[];
				const header = saved.find((e) => e.kind === "dsh.session-imported")!;
				(header.payload as any).mapping = "dsh-native-mapping.0";
				writeFileSync(logPath(root), Buffer.alloc(0));
				const log = createEndoFrameLogV0(logPath(root));
				for (const e of saved) log.append(Buffer.from(canonicalEndoJsonV0(e)));
			}
			const before = readFileSync(logPath(root)),
				r = report(attempt(root, args), "refused", 1);
			expect(r.refusals.map((x: any) => x.code)).toContain(
				{
					history: "history-changed",
					shorter: "source-shorter",
					domain: "digest-domain-differs",
					mapping: "mapping-changed",
				}[kind],
			);
			expect(readFileSync(logPath(root))).toEqual(before);
		},
	);
	it.each(["new-generation", "malformed", "invalid-utf8", "infinite-seq"])(
		"emits a structured refusal for %s and creates no event log",
		(kind) => {
			const root = scratch(),
				dir = source(root),
				dest = join(root, "store");
			if (kind === "new-generation") writeFileSync(join(dir, "session.v5.jsonl"), "unsupported");
			if (kind === "malformed") writeFileSync(join(dir, "session.v4.jsonl"), "{ private malformed text\n");
			if (kind === "invalid-utf8") writeFileSync(join(dir, "session.v4.jsonl"), Buffer.from([0xff, 0x0a]));
			if (kind === "infinite-seq")
				writeFileSync(
					join(dir, "session.v4.jsonl"),
					readFileSync(join(dir, "session.v4.jsonl"), "utf8").replace('"seq":0', '"seq":1e999'),
				);
			mkdirSync(join(dest, "events"), { recursive: true });
			const r = report(attempt(root, ["dsh", "import", dest, dir]), "refused", 1);
			expect(r.refusals.length).toBeGreaterThan(0);
			expect(readdirSync(join(dest, "events"))).toEqual([]);
		},
	);
	it("reports a torn source row without repairing it or losing the complete prefix", () => {
		const root = scratch(),
			dir = source(root);
		mkdirSync(join(root, "store", "events"), { recursive: true });
		appendFileSync(join(dir, "session.v4.jsonl"), '{"cut":');
		const r = report(attempt(root, ["dsh", "import", join(root, "store"), dir]), "imported", 0);
		expect(r.tail.kind).toBe("torn-row");
		expect(events(join(root, "store")).find((e) => e.kind === "dsh.import-checkpoint")!.payload).toMatchObject({
			tail: "torn-row",
		});
	});
	it.each(["missing", "file", "empty", "multiple", "symlink-log"])(
		"fails source preflight for %s without acquiring resources",
		(kind) => {
			const root = scratch();
			const dir = join(root, "source");
			if (kind === "file") writeFileSync(dir, "not a directory");
			if (kind === "empty") mkdirSync(dir);
			if (kind === "multiple") {
				source(root);
				writeFileSync(join(dir, "session.v4.jsonl.zstd"), "ambiguous");
			}
			if (kind === "symlink-log") {
				mkdirSync(dir);
				writeFileSync(join(root, "elsewhere"), "not source");
				symlinkSync(join(root, "elsewhere"), join(dir, "session.v4.jsonl"));
			}
			const result = run(root, ["dsh", "import", join(root, "store"), dir]);
			expect(result.status).toBe(1);
			expect(result.stdout).toBe("");
			expect(result.stderr).toContain("source preflight failed");
			expect(existsSync(join(root, "key"))).toBe(false);
			expect(existsSync(join(root, "store"))).toBe(false);
		},
	);
	it("an unwritable destination gives no fabricated report and leaves source intact", () => {
		const root = scratch(),
			dir = source(root),
			dest = join(root, "store");
		mkdirSync(join(dest, "develop"), { recursive: true });
		chmodSync(dest, 0o500);
		try {
			const result = attempt(root, ["dsh", "import", dest, dir]);
			expect(result.status).toBe(1);
			expect(result.stdout).toBe("");
			expect(result.stderr).toContain("DSH import failed");
		} finally {
			chmodSync(dest, 0o700);
		}
	});
	it.each(["torn", "sealed"])("does not recover a %s destination even before a refusal", (kind) => {
		const root = scratch(),
			dir = source(root),
			dest = join(root, "store"),
			args = ["dsh", "import", dest, dir];
		mkdirSync(join(dest, "events"), { recursive: true });
		report(attempt(root, args), "imported", 0);
		if (kind === "torn") appendFileSync(logPath(root), Buffer.from([1, 2, 3]));
		else {
			const bytes = readFileSync(logPath(root));
			bytes[20] ^= 1;
			writeFileSync(logPath(root), bytes);
		}
		const before = readFileSync(logPath(root)),
			names = readdirSync(join(dest, "events"));
		const r = attempt(root, args);
		expect(r.status).toBe(1);
		expect(r.stdout).toBe("");
		expect(readFileSync(logPath(root))).toEqual(before);
		expect(readdirSync(join(dest, "events"))).toEqual(names);
	});
});

describe("native DSH CLI privacy and destination isolation", () => {
	const canary = "PRIVATE/transcript-DO-NOT-DISCLOSE-7f93";
	it.each(["tool", "unknown-required", "unknown-ignorable", "version", "malformed", "stored-mapping"])(
		"withholds %s canaries from output and durable records",
		(kind) => {
			const root = scratch(),
				read = readDshLog(readFileSync(join(FIXTURES, "tool-read.events.jsonl")));
			if (kind === "tool") {
				const call = read.events.find((e) => e.type === "tool/call")!;
				(call.data as any).name = canary;
				(call.data as any).callId = canary;
				(call.data as any).arguments = JSON.stringify({ private: canary });
				const result = read.events.find((e) => e.type === "tool/result")!;
				(result.data as any).message.toolCallId = canary;
				(result.data as any).message.content = [{ type: "text", text: canary }];
				read.events = read.events.slice(0, read.events.indexOf(result)); // Unpaired call warning echoes its name in the API report.
			}
			if (kind === "unknown-required" || kind === "unknown-ignorable")
				read.events.push({
					type: canary,
					seq: read.events.length,
					time: 2000,
					data: { private: canary },
					...(kind === "unknown-ignorable" ? { ignorable: true as const } : {}),
				});
			if (kind === "version") (read.header as any).version = canary;
			let bytes = encodeRaw(read.header!, read.events);
			if (kind === "malformed") bytes = Buffer.from(`{${canary}\n`);
			const dir = source(root, "tool-read", bytes),
				dest = join(root, "store"),
				args = ["dsh", "import", dest, dir];
			mkdirSync(join(dest, "events"), { recursive: true });
			if (kind === "stored-mapping") {
				report(attempt(root, args), "imported", 0);
				const all = JSON.parse(JSON.stringify(events(dest)));
				(all.find((e: any) => e.kind === "dsh.session-imported").payload as any).mapping = canary;
				writeFileSync(logPath(root), Buffer.alloc(0));
				const log = createEndoFrameLogV0(logPath(root));
				for (const e of all) log.append(Buffer.from(canonicalEndoJsonV0(e)));
			}
			const result = attempt(root, args);
			expect(result.stdout).not.toContain(canary);
			expect(result.stderr).not.toContain(canary);
			if (["tool", "unknown-ignorable"].includes(kind))
				expect(readEventLogBytesV0(dest).toString("utf8")).not.toContain(canary);
			else if (kind !== "stored-mapping") expect(() => readEventLogBytesV0(dest)).toThrow(/no recorded event bytes/);
			if (kind === "stored-mapping") expect(result.status).toBe(1);
			else
				report(
					result,
					["tool", "unknown-ignorable"].includes(kind) ? "imported" : "refused",
					["tool", "unknown-ignorable"].includes(kind) ? 0 : 1,
				);
			const key = JSON.parse(readFileSync(join(root, "key"), "utf8")).key;
			expect(result.stdout + result.stderr).not.toContain(key);
		},
	);
	it.each(["public", "malformed"])("does not use a %s key or echo its contents/path", (kind) => {
		const root = scratch(),
			dir = source(root),
			key = join(root, canary.replaceAll("/", "-"));
		writeFileSync(
			key,
			kind === "public"
				? JSON.stringify({
						schemaVersion: "endo.digest-key.v0",
						domain: "fixture-public",
						public: true,
						key: "11".repeat(32),
					})
				: canary,
		);
		mkdirSync(join(root, "store", "events"), { recursive: true });
		const result = attempt(root, ["dsh", "import", join(root, "store"), dir], { ENDO_DIGEST_KEY_FILE: key });
		expect(result.status).toBe(1);
		expect(result.stdout).toBe("");
		expect(result.stderr).not.toContain(canary);
		expect(result.stderr).not.toContain(key);
		expect(readdirSync(join(root, "store", "events"))).toEqual([]);
	});
	it.each([
		"same",
		"nested",
		"ancestor",
		"store-alias",
		"events-alias",
		"key-source",
		"key-store",
		"dangling-key",
		"hardlink",
	])("rejects %s overlap/alias before acquiring a writer", (kind) => {
		const root = scratch(),
			dir = source(root),
			dest = join(root, "store");
		let target = dest,
			key = join(root, "key");
		if (kind === "same") target = dir;
		if (kind === "nested") target = join(dir, "new-store");
		if (kind === "ancestor") target = root;
		if (kind === "store-alias") {
			symlinkSync(dir, dest);
		}
		if (kind === "events-alias") {
			mkdirSync(dest);
			symlinkSync(dir, join(dest, "events"));
		}
		if (kind === "key-source") key = join(dir, "new-key");
		if (kind === "key-store") key = join(dest, "new-key");
		if (kind === "dangling-key") {
			key = join(root, "key-link");
			symlinkSync(join(dir, "missing-key"), key);
		}
		if (kind === "hardlink") {
			mkdirSync(join(dest, "events"), { recursive: true });
			writeFileSync(join(dir, "sidecar"), "");
			linkSync(join(dir, "sidecar"), logPath(root));
		}
		const result = attempt(root, ["dsh", "import", target, dir], { ENDO_DIGEST_KEY_FILE: key });
		expect(result.status).toBe(1);
		expect(result.stdout).toBe("");
		expect(result.stderr).toContain("destination preflight failed");
		expect(existsSync(join(root, "key"))).toBe(false);
	});
});

describe("DSH CLI acquired-store lifecycle", () => {
	it.each(["success", "refusal", "throw"])("closes every acquired store on %s", (kind) => {
		const root = scratch(),
			dir = source(root),
			dest = join(root, "store");
		mkdirSync(join(dest, "events"), { recursive: true });
		if (kind === "refusal") writeFileSync(join(dir, "session.v5.jsonl"), "unsupported");
		for (const [name, value] of Object.entries(env(root))) vi.stubEnv(name, value);
		const actual = storeModule.createEndoDurableEventStoreV0;
		const opened: ReturnType<typeof actual>[] = [];
		vi.spyOn(storeModule, "createEndoDurableEventStoreV0").mockImplementation((path, options) => {
			const store = actual(path, options);
			opened.push(store);
			if (kind === "throw" && options?.readOnly !== true)
				vi.spyOn(store, "ingest").mockImplementation(() => {
					throw new Error("PRIVATE/raw exception fragment");
				});
			return store;
		});
		const output = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
		if (kind === "throw") expect(() => dshImportCommand([dest, dir])).toThrow("DSH import failed");
		else dshImportCommand([dest, dir]);
		expect(opened).toHaveLength(kind === "refusal" ? 1 : 2);
		for (const store of opened) expect(() => store.page()).toThrow("closed");
		if (kind === "throw") expect(output).not.toHaveBeenCalled();
		expect(existsSync(join(dest, "events", "events.log"))).toBe(kind === "success");
		expect(existsSync(join(dest, "events", "session-attachment.lock"))).toBe(false);
	});
});

describe("compressed and read-only source directories", () => {
	it.each([false, true])("imports a compressed snapshot and preserves torn-frame evidence (torn=%s)", (torn) => {
		const root = scratch(),
			read = readDshLog(readFileSync(join(FIXTURES, "tool-read.events.jsonl")));
		const frames = encodeFrames(read.header!, read.events, 3);
		const dir = source(root, "tool-read", torn ? frames.subarray(0, frames.length - 5) : frames);
		mkdirSync(join(root, "store", "events"), { recursive: true });
		renameSync(join(dir, "session.v4.jsonl"), join(dir, "session.v4.jsonl.zstd"));
		const result = report(attempt(root, ["dsh", "import", join(root, "store"), dir]), "imported", 0);
		expect(result.tail.kind).toBe(torn ? "torn-frame" : "clean");
	});
	it("needs only read/search permission on source, not write permission", () => {
		const root = scratch(),
			dir = source(root);
		mkdirSync(join(root, "store", "events"), { recursive: true });
		for (const name of readdirSync(dir)) chmodSync(join(dir, name), 0o400);
		chmodSync(dir, 0o500);
		try {
			report(attempt(root, ["dsh", "import", join(root, "store"), dir]), "imported", 0);
		} finally {
			chmodSync(dir, 0o700);
			for (const name of readdirSync(dir)) chmodSync(join(dir, name), 0o600);
		}
	});
});

it.each([["-x"], ["--root", "-x"]])(
	"rejects flag-shaped root %j with a valid source before writes",
	(...prefix: string[]) => {
		const root = scratch(),
			dir = source(root),
			before = readdirSync(root).sort();
		const result = attempt(root, ["dsh", "import", ...prefix, dir]);
		expect(result.status).toBe(1);
		expect(result.stdout).toBe("");
		expect(result.stderr).toContain("usage: endo dsh import");
		expect(readdirSync(root).sort()).toEqual(before);
	},
);

it("refuses an absent destination without making the store or key", () => {
	const root = scratch();
	const dir = source(root);
	const dest = join(root, "store");
	const result = attempt(root, ["dsh", "import", dest, dir]);
	expect(result.status).toBe(1);
	expect(result.stdout).toBe("");
	expect(result.stderr).toContain("endo store init");
	expect(existsSync(dest)).toBe(false);
	expect(existsSync(join(root, "key"))).toBe(false);
});

it.each(["dsh.import", "dsh.override"])("imports into %s without a legacy append", (attachment) => {
	const root = scratch();
	const dir = source(root);
	const dest = join(root, "store");
	initEndoEventStoreV0(dest);
	const args = ["dsh", "import", dest, dir, ...(attachment === "dsh.import" ? [] : ["--attachment", attachment])];
	report(attempt(root, args), "imported", 0);
	report(attempt(root, args), "unchanged", 0);
	const read = readEndoEventStoreV0(dest);
	expect(read.evidence).toBe(true);
	if (!read.evidence) throw new Error("expected an established store");
	expect(read.streams.map(({ standing }) => standing.key)).toEqual([`attachment:${attachment}`]);
	expect(read.streams[0]?.events.length).toBeGreaterThan(0);
	expect(existsSync(logPath(root))).toBe(false);
});

it("reimports a sealed legacy prefix idempotently after migration", () => {
	const root = scratch();
	const dir = source(root);
	const dest = join(root, "store");
	mkdirSync(join(dest, "events"), { recursive: true });
	const args = ["dsh", "import", dest, dir];
	report(attempt(root, args), "imported", 0);
	const before = readFileSync(logPath(root));
	migrateEndoEventStoreV0(dest, true);
	report(attempt(root, args), "unchanged", 0);
	expect(readFileSync(logPath(root))).toEqual(before);
	expect(existsSync(join(dest, "events", "attachments", "dsh.import", "events.log"))).toBe(false);
});

it("refuses a second attachment for a DSH session without changing the owning stream", () => {
	const root = scratch();
	const dir = source(root);
	const dest = join(root, "store");
	initEndoEventStoreV0(dest);
	const args = ["dsh", "import", dest, dir, "--attachment"];
	report(attempt(root, [...args, "dsh.first"]), "imported", 0);
	const before = readEventLogBytesV0(dest);
	const duplicate = attempt(root, [...args, "dsh.second"]);
	expect(duplicate.status).toBe(1);
	expect(duplicate.stderr).toContain("attachment:dsh.first");
	expect(readEventLogBytesV0(dest)).toEqual(before);
	expect(existsSync(join(dest, "events", "attachments", "dsh.second"))).toBe(false);
	report(attempt(root, [...args, "dsh.first"]), "unchanged", 0);
});

it("keeps a recoverable first committed DSH header owned by its stream", () => {
	const root = scratch();
	const dir = source(root);
	const dest = join(root, "store");
	const legacy = join(root, "legacy");
	mkdirSync(join(legacy, "events"), { recursive: true });
	report(attempt(root, ["dsh", "import", legacy, dir]), "imported", 0);
	const header = events(legacy)[0]!;
	expect(header.kind).toBe("dsh.session-imported");
	initEndoEventStoreV0(dest);
	const writer = attachEndoEventStoreWriterV0(dest, "dsh.first");
	try {
		writer.store.ingest(header);
	} finally {
		writer.close();
	}
	const before = readEventLogBytesV0(dest);
	const args = ["dsh", "import", dest, dir, "--attachment"];
	const refused = attempt(root, [...args, "dsh.second"]);
	expect(refused.status).toBe(1);
	expect(refused.stderr).toContain("attachment:dsh.first");
	expect(readEventLogBytesV0(dest)).toEqual(before);
	expect(report(attempt(root, [...args, "dsh.first"]), "imported", 0).appended.header).toBe(0);
});

it("refuses a DSH import whose deterministic event id collides with old committed generic evidence", () => {
	const root = scratch();
	const dir = source(root);
	const dest = join(root, "store");
	const sourceLog = readDshLog(readFileSync(join(dir, "session.v4.jsonl")));
	initEndoEventStoreV0(dest);
	const writer = attachEndoEventStoreWriterV0(dest, "endo.existing");
	try {
		writer.store.ingest({
			...concurrentEvent("endo.existing"),
			producer: "endo.ingest",
			id: dshRecordedEventIdV0(sourceLog.header!.id, 2),
		});
	} finally {
		writer.close();
	}
	const before = readEventLogBytesV0(dest);
	const duplicate = attempt(root, ["dsh", "import", dest, dir]);
	expect(duplicate.status).toBe(1);
	expect(duplicate.stderr).toContain("event identity conflicts");
	expect(readEventLogBytesV0(dest)).toEqual(before);
	expect(existsSync(join(dest, "events", "attachments", "dsh.import"))).toBe(false);
});

it("serializes competing first DSH imports across attachment overrides", async () => {
	const root = scratch();
	const dir = source(root);
	const dest = join(root, "store");
	initEndoEventStoreV0(dest);
	const before = snapshot(dir);
	const results = await Promise.all(
		["dsh.first", "dsh.second"].map(
			(attachment) =>
				new Promise<{ attachment: string; code: number | string; stderr: string }>((resolve) => {
					execFile(
						process.execPath,
						[CLI, "dsh", "import", dest, dir, "--attachment", attachment],
						{ cwd: root, env: env(root), timeout: 20_000 },
						(error, _stdout, stderr) => resolve({ attachment, code: error?.code ?? 0, stderr }),
					);
				}),
		),
	);
	expect(snapshot(dir)).toEqual(before);
	expect(results.map(({ code }) => code).sort()).toEqual([0, 1]);
	const winner = results.find(({ code }) => code === 0)!;
	expect(results.find(({ code }) => code === 1)?.stderr).toContain(`attachment:${winner.attachment}`);
	const read = readEndoEventStoreV0(dest);
	if (!read.evidence) throw new Error("expected an established store");
	expect(read.streams.map(({ standing }) => [standing.key, standing.completeness])).toEqual([
		[`attachment:${winner.attachment}`, "complete"],
	]);
});

function migrateDshPrefix(cut: number) {
	const root = scratch();
	const bytes = readFileSync(join(FIXTURES, "tool-read.events.jsonl"));
	const sourceLog = readDshLog(bytes);
	const dir = source(root, "tool-read", encodeRaw(sourceLog.header!, sourceLog.events.slice(0, cut)));
	const dest = join(root, "store");
	mkdirSync(join(dest, "events"), { recursive: true });
	const args = ["dsh", "import", dest, dir];
	report(attempt(root, args), "imported", 0);
	const sealedBytes = readFileSync(logPath(root));
	migrateEndoEventStoreV0(dest, true);
	writeFileSync(join(dir, "session.v4.jsonl"), bytes);
	report(attempt(root, args), "imported", 0);
	vi.stubEnv("ENDO_DIGEST_KEY_FILE", join(root, "key"));
	return { root, dest, args, sealedBytes };
}

it.each([4, 5, 6, 7, 16, 17, 18, 19, 20])("verifies migrated DSH extension at lifecycle cut %s", (cut) => {
	const { root, dest, args, sealedBytes } = migrateDshPrefix(cut);
	const read = readEndoEventStoreV0(dest);
	if (!read.evidence) throw new Error("expected an established store");
	const [legacy, added] = read.streams;
	const legacyIds = new Set(legacy?.events.map(({ id }) => id));
	if (cut === 17)
		expect(added?.events.some(({ derivedFrom }) => derivedFrom.some((id) => legacyIds.has(id)))).toBe(true);
	expect(added?.standing.completeness).toBe("complete");
	expect(added?.evidenceLength).toBe(added?.events.length);
	expect(readFileSync(logPath(root))).toEqual(sealedBytes);
	const selected = readEndoEventStoreV0(dest, {
		only: [{ kind: "legacy" }, { kind: "attachment", attachmentId: "dsh.import" }],
	});
	if (!selected.evidence) throw new Error("expected selected evidence");
	expect(selected.coverage.verification).toBe("local");
	expect(selected.streams[1]?.standing).toMatchObject({ findings: [], watermark: { length: added?.events.length } });
	expect(selected.streams[1]?.evidenceLength).toBe(0);
	report(attempt(root, args), "unchanged", 0);
});

it("verifies DSH lineage through stock status and the Studio read boundary, but rejects an untrusted verifier locally", () => {
	const { root, dest } = migrateDshPrefix(17);
	const writer = attachEndoEventStoreWriterV0(dest, "pi.healthy");
	try {
		writer.store.ingest(concurrentEvent("pi.healthy"));
	} finally {
		writer.close();
	}
	const status = run(root, ["status", dest]);
	expect(status.status, status.stderr).toBe(0);
	expect(JSON.parse(status.stdout).eventStreams).toContainEqual(
		expect.objectContaining({ key: "attachment:dsh.import", completeness: "complete", findings: [] }),
	);
	const page = run(root, ["events", dest, "--stream", "attachment:dsh.import"]);
	expect(page.status, page.stderr).toBe(0);
	const selected = JSON.parse(page.stdout);
	expect(selected.coverage).toMatchObject({
		scope: "selected",
		verification: "local",
		includedStreams: ["legacy", "attachment:dsh.import"],
	});
	expect(selected.events).toContainEqual(
		expect.objectContaining({ payload: expect.objectContaining({ legacyImportBinding: expect.any(String) }) }),
	);
	const studio = cockpitStreamsInventory(readCockpitStreams(dest), Date.now());
	if (studio.mode !== "per-attachment") throw new Error("expected Studio attachment inventory");
	expect(studio.streams).toContainEqual(
		expect.objectContaining({ key: "attachment:dsh.import", standing: "complete", findings: [] }),
	);
	const absentKey = join(root, "missing-key");
	for (const keyPath of [absentKey, join(root, "unrelated-key")]) {
		if (keyPath !== absentKey) writeFileSync(keyPath, keyFile("b2"), { mode: 0o600 });
		const unavailable = run(root, ["status", dest], { ENDO_DIGEST_KEY_FILE: keyPath });
		expect(unavailable.status, unavailable.stderr).toBe(0);
		const found = JSON.parse(unavailable.stdout).eventStreams;
		expect(found).toContainEqual(
			expect.objectContaining({
				key: "attachment:dsh.import",
				completeness: "incomplete-uncertain",
				evidenceLength: 0,
				findings: expect.arrayContaining([expect.objectContaining({ code: "cross-stream-derivation" })]),
			}),
		);
		expect(found).toContainEqual(
			expect.objectContaining({ key: "attachment:pi.healthy", completeness: "complete", evidenceLength: 1 }),
		);
	}
	expect(existsSync(absentKey)).toBe(false);
});

it("does not let a forged or relocated DSH proof claim a sealed parent", () => {
	const { dest } = migrateDshPrefix(17);
	const read = readEndoEventStoreV0(dest);
	if (!read.evidence) throw new Error("expected an established store");
	const signed = read.streams[1]!.events.find(({ payload }) =>
		Object.hasOwn(payload as object, "legacyImportBinding"),
	)!;
	expect(signed).toBeDefined();
	const { legacyImportBinding: _binding, ...payload } = signed.payload as Record<string, EndoEventV0["payload"]>;
	for (const [id, event] of [
		["dsh.relocated", signed],
		[
			"dsh.forged",
			{
				...signed,
				id: "endo.event.dsh-lifecycle.forged",
				payload: { ...payload, legacyImportBinding: "ab".repeat(64) },
			},
		],
	] as const) {
		const writer = attachEndoEventStoreWriterV0(dest, id);
		try {
			writer.store.ingest(event);
		} finally {
			writer.close();
		}
	}
	const checked = readEndoEventStoreV0(dest);
	if (!checked.evidence) throw new Error("expected an established store");
	for (const id of ["dsh.relocated", "dsh.forged"]) {
		expect(checked.streams.find(({ standing }) => standing.key === `attachment:${id}`)).toMatchObject({
			evidenceLength: 0,
			standing: {
				completeness: "incomplete-uncertain",
				findings: expect.arrayContaining([expect.objectContaining({ code: "cross-stream-derivation" })]),
			},
		});
	}
	expect(checked.streams.find(({ standing }) => standing.key === "attachment:dsh.import")?.standing.completeness).toBe(
		"complete",
	);
});

const sandboxAvailable = (() => {
	try {
		return (
			process.platform === "linux" &&
			spawnSync("/usr/bin/bwrap", coordinatorBwrapV0([], ["-e", ""]), {
				env: COORDINATOR_ENV_V0,
			}).status === 0
		);
	} catch {
		return false;
	}
})();

it.skipIf(!sandboxAvailable)(
	"verifies migrated DSH evidence in the descriptor-pinned Coordinator status worker",
	async () => {
		const { root, dest } = migrateDshPrefix(17);
		const project = join(root, "project");
		mkdirSync(project);
		const registered = new DevelopTasksStoreV0(dest).registerProject({
			name: "DSH continuation",
			path: project,
			observedGitRoot: null,
		});
		if (!registered.ok) throw new Error("project registration refused");
		const prepared = await projectStatusCommandV0(dest, registered.value.id);
		if (!prepared.ok) throw new Error(prepared.reason);
		try {
			expect(prepared.mounts).not.toContain(join(root, "key"));
			expect(prepared.command.env).not.toHaveProperty("ENDO_DIGEST_KEY_FILE");
			const worker = spawnSync(prepared.command.file, [...prepared.command.args, "--v1"], {
				env: prepared.command.env,
				stdio: ["ignore", "pipe", "pipe", ...prepared.fds],
				encoding: "utf8",
			});
			expect(worker.status, worker.stderr).toBe(0);
			const host = readEndoEventStoreV0(dest);
			if (!host.evidence) throw new Error("expected host event evidence");
			const count = host.streams.reduce((total, { evidenceLength }) => total + evidenceLength, 0);
			expect(count).toBeGreaterThan(host.streams[0]!.events.length);
			const view = JSON.parse(worker.stdout).coordinatorStatus;
			expect(view.sources.events, JSON.stringify(view.sources.events)).toMatchObject({
				state: "ready",
				detail: `${count} event(s)`,
				count: { kind: "exact", count, streams: ["legacy", "attachment:dsh.import"] },
			});
		} finally {
			prepared.close();
		}
	},
);

it.each(["anchor", "provenance"] as const)("refuses an E4 import with unverified %s without writing", (damage) => {
	const root = scratch();
	const dir = source(root);
	const dest = join(root, "store");
	initEndoEventStoreV0(dest);
	const writer = attachEndoEventStoreWriterV0(dest, "dsh.import");
	try {
		writer.store.ingest(concurrentEvent(damage === "anchor" ? "dsh.import" : "pi.other"));
	} finally {
		writer.close();
	}
	if (damage === "anchor") rmSync(join(dest, "events", "attachment-commitments", "FORMAT"));
	const before = readEventLogBytesV0(dest);
	const result = attempt(root, ["dsh", "import", dest, dir]);
	expect(result.status).toBe(1);
	expect(result.stdout).toBe("");
	expect(result.stderr).toContain(
		damage === "anchor" ? "verified destination commitments" : "conflicting event evidence",
	);
	expect(readEventLogBytesV0(dest)).toEqual(before);
	expect(existsSync(join(root, "key"))).toBe(false);
});
