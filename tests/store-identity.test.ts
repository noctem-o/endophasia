import { type ChildProcessWithoutNullStreams, spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
	chmodSync,
	cpSync,
	existsSync,
	linkSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	renameSync,
	rmSync,
	symlinkSync,
	unlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { afterEach, expect, it } from "vitest";
import { readEndoEventStoreV0 } from "../storage/event-store-read.ts";
import { endoStoreFormatPathsV0, inspectEndoStoreBarrierV0 } from "../storage/store-format.ts";
import {
	attachEndoEventStoreWriterV0,
	initEndoEventStoreV0,
	migrateEndoEventStoreV0,
} from "../storage/store-format-write.ts";
import {
	enrollEndoStoreIdentityV0,
	inspectEndoStoreIdentityV0,
	ENDO_STORE_IDENTITY_NAME_V0 as NAME,
} from "../storage/store-identity.ts";
import {
	encodeEndoStoreIdentityV0,
	endoStoreIdentityReceiptV0,
	readEndoStoreIdentityReceiptV0,
} from "../storage/store-identity-encoding.ts";
import { concurrentEvent } from "./helpers/concurrent-event-fixture.ts";
import { openTestLegacyStoreV0 } from "./helpers/legacy-store.ts";

const CLI = fileURLToPath(new URL("../cli/index.ts", import.meta.url));
const WORKER = fileURLToPath(new URL("./fixtures/store-identity-worker.ts", import.meta.url));
const roots: string[] = [];
const children: {
	child: ChildProcessWithoutNullStreams;
	done: Promise<{ code: number | null; signal: string | null }>;
}[] = [];
const adopt = { kind: "commissioned-new" } as const;
const newLineage = { kind: "new-lineage" } as const;
const receiptFor = (uuid = randomUUID()) => JSON.stringify(endoStoreIdentityReceiptV0(uuid));
const restore = (receipt: string) => ({ kind: "recover", receipt }) as const;
const recorded = (root: string) => readEndoEventStoreV0(root, { now: () => 42 });

function scratch(init = true): string {
	const root = mkdtempSync(join(process.env.ENDO_IDENTITY_TEST_ROOT ?? tmpdir(), "endo-id-"));
	roots.push(root);
	if (init) initEndoEventStoreV0(root);
	return root;
}

function stages(root: string): string[] {
	return readdirSync(root).filter((name) => name.startsWith(`.${NAME}.`));
}

function worker(root: string, pause = "", kill = "", fault = "", receipt = "") {
	const child = spawn(process.execPath, [WORKER, root, pause, kill, fault, receipt]);
	const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
	const done = new Promise<{ code: number | null; signal: string | null }>((resolve, reject) => {
		child.once("error", reject);
		child.once("close", (code, signal) => resolve({ code, signal }));
	});
	children.push({ child, done });
	return {
		done,
		next: async () => (await lines.next()).value,
		proceed: () => child.stdin.end("!"),
	};
}

afterEach(async () => {
	for (const { child } of children) if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
	await Promise.allSettled(children.splice(0).map(({ done }) => done));
	for (const root of roots.splice(0)) rmSync(root, { force: true, recursive: true });
});

it.each([
	["A1", NAME, true, "format-barrier-broken"],
	["A2", `.${NAME}.tmp-negative`, true, "format-barrier-broken"],
	["A3", NAME, false, "legacy-uninitialised"],
] as const)("retains DR-01 %s verbatim and refuses before staging", async (_id, name, initial, expected) => {
	const root = scratch(false);
	if (initial) {
		mkdirSync(join(root, "events"));
		writeFileSync(
			endoStoreFormatPathsV0(root).lock,
			`${JSON.stringify({ pid: process.pid, attachment: `endo-store-init:${randomUUID()}`, startedAt: new Date().toISOString() })}\n`,
		);
	}
	expect(inspectEndoStoreBarrierV0(root).state).toBe(initial ? "initialising" : "absent");
	const before = readdirSync(root);
	for (const request of [adopt, restore(receiptFor()), newLineage]) {
		expect(await enrollEndoStoreIdentityV0(root, request, true)).toMatchObject({ state: "format-unavailable" });
		expect(readdirSync(root)).toEqual(before);
	}
	writeFileSync(join(root, name), "{}");
	expect(inspectEndoStoreBarrierV0(root).state).toBe(expected);
});

it("refuses mixed, lost or missing-witness E4 and unresolved format residue without changing them", async () => {
	const mixed = scratch(false);
	const legacy = openTestLegacyStoreV0(mixed);
	legacy.ingest(concurrentEvent("pi.legacy"));
	legacy.close();
	expect(migrateEndoEventStoreV0(mixed, true).state.state).toBe("mixed");
	const mutations = [
		(root: string) => unlinkSync(endoStoreFormatPathsV0(root).witness),
		(root: string) => unlinkSync(endoStoreFormatPathsV0(root).lock),
		(root: string) => writeFileSync(endoStoreFormatPathsV0(root).recovery, ""),
		(root: string) => writeFileSync(join(endoStoreFormatPathsV0(root).streams, `FORMAT.tmp-${randomUUID()}`), ""),
		(root: string) => writeFileSync(endoStoreFormatPathsV0(root).legacy, ""),
	];
	for (const mutate of mutations) {
		const root = scratch();
		mutate(root);
		expect(await enrollEndoStoreIdentityV0(root, adopt, true)).toMatchObject({ state: "format-unavailable" });
		expect(readdirSync(root)).toEqual(["events"]);
	}
	expect(await enrollEndoStoreIdentityV0(mixed, adopt, true)).toMatchObject({ state: "format-unavailable" });
});

it("accepts only canonical bounded closed UUIDv4 manifests with private regular-file metadata", () => {
	const root = scratch();
	const path = join(root, NAME);
	expect(inspectEndoStoreIdentityV0(root)).toMatchObject({ state: "absent" });
	const uuid = randomUUID();
	const canonical = encodeEndoStoreIdentityV0(uuid);
	for (const bytes of [
		"",
		canonical.trim(),
		` ${canonical}`,
		" ".repeat(513),
		Buffer.concat([Buffer.from(canonical), Buffer.from([0xff])]),
		`${uuid}\n`,
		canonical.replace("{", `{"storeUuid":"${uuid}",`),
		canonical.replace("{", '{"schemaVersion":"endo.store-identity.v0",'),
		canonical.replace("{", '{"extra":1,'),
		canonical.replace(uuid, uuid.toUpperCase()),
		canonical.replace(uuid, `${uuid.slice(0, 14)}7${uuid.slice(15)}`),
		canonical.replace(uuid, `${uuid.slice(0, 19)}7${uuid.slice(20)}`),
		`{"storeUuid":"${uuid}","schemaVersion":"endo.store-identity.v0"}\n`,
	]) {
		writeFileSync(path, bytes, { mode: 0o600 });
		expect(inspectEndoStoreIdentityV0(root)).toMatchObject({ state: "malformed" });
	}
	writeFileSync(path, canonical.replace(".v0", ".v1"));
	expect(inspectEndoStoreIdentityV0(root)).toMatchObject({ state: "unsupported-version" });
	writeFileSync(path, canonical);
	chmodSync(path, 0o640);
	expect(inspectEndoStoreIdentityV0(root)).toMatchObject({ state: "malformed" });
	chmodSync(path, 0o4600);
	expect(inspectEndoStoreIdentityV0(root)).toMatchObject({ state: "malformed" });
	chmodSync(path, 0o600);
	expect(inspectEndoStoreIdentityV0(root)).toMatchObject({ state: "valid", identity: { storeUuid: uuid } });
	linkSync(path, join(root, "alias"));
	expect(inspectEndoStoreIdentityV0(root)).toMatchObject({ state: "conflict" });
	unlinkSync(path);
	symlinkSync("alias", path);
	expect(inspectEndoStoreIdentityV0(root)).toMatchObject({ state: "malformed" });
	unlinkSync(path);
	mkdirSync(path);
	expect(inspectEndoStoreIdentityV0(root)).toMatchObject({ state: "malformed" });
	rmSync(path, { recursive: true });
	expect(spawnSync("mkfifo", [path]).status).toBe(0);
	expect(inspectEndoStoreIdentityV0(root)).toMatchObject({ state: "malformed" });
});

it("retains the recorded barrier, reader and real writer at every enrollment and sync phase", async () => {
	const root = scratch();
	const write = (sequence: number) => {
		const writer = attachEndoEventStoreWriterV0(root, "pi.identity", {});
		try {
			writer.store.ingest(concurrentEvent("pi.identity", sequence));
		} finally {
			writer.close();
		}
	};
	write(1);
	const snapshot = recorded(root);
	expect(snapshot.evidence).toBe(true);
	const phases: string[] = [];
	const observe = (point: string) => {
		expect(inspectEndoStoreBarrierV0(root)).toMatchObject({
			state: "e4-sentinel-only",
			witness: "present",
			residue: [],
		});
		expect(recorded(root)).toEqual(snapshot);
		const writer = attachEndoEventStoreWriterV0(root, "pi.identity", {});
		try {
			expect(writer.mode).toBe("attachment");
			expect(writer.store.length).toBe(1);
		} finally {
			writer.close();
		}
		phases.push(point);
	};
	const { fsyncSync } = await import("node:fs");
	const out = await enrollEndoStoreIdentityV0(root, adopt, true, {
		checkpoint: observe,
		sync(fd, point) {
			observe(point);
			fsyncSync(fd);
		},
	});
	expect(out).toMatchObject({ state: "enrolled", published: true });
	expect(phases).toEqual([
		"before-stage",
		"stage-file",
		"before-link",
		"after-link",
		"published-directory",
		"after-publication-sync",
		"after-cleanup",
		"clean-directory",
	]);
	expect(recorded(root)).toEqual(snapshot);
	write(2);
	expect(recorded(root)).toMatchObject({ evidence: true });
	expect(recorded(root)).not.toEqual(snapshot);
});

it("converges eight gated processes on one immutable publication after cleanup", async () => {
	const root = scratch();
	const workers = Array.from({ length: 8 }, () => worker(root, "before-stage"));
	expect(await Promise.all(workers.map((w) => w.next()))).toEqual(Array(8).fill("before-stage"));
	for (const w of workers) w.proceed();
	const results = await Promise.all(workers.map(async (w) => JSON.parse((await w.next()) as string)));
	console.log(
		JSON.stringify({
			fixture: "8 gated adopters",
			attempts: results.map(({ state, published, detail }) => ({ state, published, detail })),
			stages: stages(root).length,
		}),
	);
	expect(await Promise.all(workers.map((w) => w.done))).toEqual(Array(8).fill({ code: 0, signal: null }));
	expect(results.filter((r) => r.published)).toHaveLength(1);
	const { receipt } = results[0];
	expect(results).toEqual(results.map(({ published }) => ({ state: "enrolled", published, receipt })));
	expect(stages(root)).toEqual([]);
	expect(lstatSync(join(root, NAME), { bigint: true }).nlink).toBe(1n);
	expect(readFileSync(join(root, NAME), "utf8")).toBe(encodeEndoStoreIdentityV0(receipt.storeUuid));
});

it("cleans a losing recovery's own stage but refuses a different trusted UUID", async () => {
	const root = scratch();
	const recovering = worker(root, "before-stage", "", "", receiptFor());
	expect(await recovering.next()).toBe("before-stage");
	const winner = await enrollEndoStoreIdentityV0(root, adopt, true);
	expect(winner).toMatchObject({ state: "enrolled", published: true });
	recovering.proceed();
	expect(JSON.parse((await recovering.next()) as string)).toMatchObject({ state: "conflict" });
	expect(await recovering.done).toEqual({ code: 1, signal: null });
	expect(stages(root)).toEqual([]);
	expect(await enrollEndoStoreIdentityV0(root, adopt, true)).toEqual({ ...winner, published: false });
	expect(await enrollEndoStoreIdentityV0(root, newLineage, true)).toMatchObject({ state: "conflict" });
});

it("refuses a timed-out contender without stranding a slow publisher", async () => {
	const root = scratch();
	const waiting = worker(root, "before-stage");
	expect(await waiting.next()).toBe("before-stage");
	const publishing = worker(root, "after-link");
	expect(await publishing.next()).toBe("after-link");
	waiting.proceed();
	expect(JSON.parse((await waiting.next()) as string)).toMatchObject({ state: "incomplete-enrollment" });
	expect(await waiting.done).toEqual({ code: 1, signal: null });
	expect(inspectEndoStoreIdentityV0(root)).toMatchObject({ state: "incomplete-enrollment" });
	expect(lstatSync(join(root, NAME), { bigint: true }).nlink).toBe(2n);
	const remaining = stages(root);
	publishing.proceed();
	const winner = JSON.parse((await publishing.next()) as string);
	expect({ remaining: remaining.length, winner: winner.state, exit: await publishing.done }).toEqual({
		remaining: 1,
		winner: "enrolled",
		exit: { code: 0, signal: null },
	});
	expect(stages(root)).toEqual([]);
});

it("requires the converging loser to sync the actual winning inode", async () => {
	const root = scratch();
	const loser = worker(root, "before-stage", "", "existing-file");
	expect(await loser.next()).toBe("before-stage");
	const winner = await enrollEndoStoreIdentityV0(root, adopt, true);
	expect(winner).toMatchObject({ state: "enrolled", published: true });
	loser.proceed();
	expect(JSON.parse((await loser.next()) as string)).toMatchObject({
		state: "incomplete-enrollment",
		detail: expect.stringContaining("fsync failed at existing-file (EIO)"),
	});
	expect(await loser.done).toEqual({ code: 1, signal: null });
	expect(stages(root)).toEqual([]);
	expect(await enrollEndoStoreIdentityV0(root, adopt, true)).toEqual({ ...winner, published: false });
});

it.each([
	["before-link", false, true],
	["after-link", true, true],
	["after-publication-sync", true, true],
	["after-cleanup", true, false],
] as const)(
	"handles SIGKILL at %s without assuming a receipt or promoting residue",
	async (point, published, residue) => {
		const root = scratch();
		const w = worker(root, "", point);
		expect(await w.done).toEqual({ code: null, signal: "SIGKILL" });
		expect(await w.next()).toBeUndefined();
		expect(existsSync(join(root, NAME))).toBe(published);
		expect(stages(root)).toHaveLength(residue ? 1 : 0);
		expect(recorded(root).evidence).toBe(true);
		const alias = residue ? join(root, stages(root)[0]) : undefined;
		const original = published ? readFileSync(join(root, NAME), "utf8") : null;
		const independent = receiptFor();
		if (alias !== undefined) {
			const saved = readFileSync(alias, "utf8");
			expect(inspectEndoStoreIdentityV0(root)).toMatchObject({ state: "incomplete-enrollment" });
			expect(await enrollEndoStoreIdentityV0(root, restore(independent), true, { waitMs: 0 })).toMatchObject({
				state: "incomplete-enrollment",
			});
			expect(readFileSync(alias, "utf8")).toBe(saved);
			if (published) expect(lstatSync(alias).ino).toBe(lstatSync(join(root, NAME)).ino);
			unlinkSync(alias);
		}
		if (original === null) {
			expect(inspectEndoStoreIdentityV0(root)).toMatchObject({ state: "absent" });
			expect(await enrollEndoStoreIdentityV0(root, restore(independent), true)).toMatchObject({
				state: "enrolled",
				receipt: JSON.parse(independent),
			});
		} else {
			expect(await enrollEndoStoreIdentityV0(root, restore(independent), true)).toMatchObject({ state: "conflict" });
			expect(readFileSync(join(root, NAME), "utf8")).toBe(original);
			expect(await enrollEndoStoreIdentityV0(root, adopt, true)).toMatchObject({
				state: "enrolled",
				published: false,
			});
		}
		console.log(JSON.stringify({ fixture: "SIGKILL", point, published, residue, exit: await w.done }));
	},
);

it.each([
	["stage-file", false, true],
	["published-directory", true, true],
	["clean-directory", true, false],
] as const)("fails closed on injected %s fsync EIO", async (point, published, residue) => {
	const root = scratch();
	const trusted = receiptFor();
	const w = worker(root, "", "", point, trusted);
	expect(JSON.parse((await w.next()) as string)).toMatchObject({ state: "incomplete-enrollment" });
	expect(await w.done).toEqual({ code: 1, signal: null });
	expect(stages(root)).toHaveLength(residue ? 1 : 0);
	expect(existsSync(join(root, NAME))).toBe(published);
	if (residue) {
		expect(await enrollEndoStoreIdentityV0(root, restore(trusted), true, { waitMs: 0 })).toMatchObject({
			state: "incomplete-enrollment",
		});
		unlinkSync(join(root, stages(root)[0]));
	}
	expect(await enrollEndoStoreIdentityV0(root, restore(trusted), true)).toEqual({
		state: "enrolled",
		published: !published,
		receipt: JSON.parse(trusted),
	});
	const existing = worker(root, "", "", "existing-file", trusted);
	expect(JSON.parse((await existing.next()) as string)).toMatchObject({ state: "incomplete-enrollment" });
	expect(await existing.done).toEqual({ code: 1, signal: null });
	console.log(JSON.stringify({ fixture: "fsync EIO", point, published, residue, exit: await w.done }));
});

it("refuses unknown residue without following or removing it", async () => {
	const root = scratch();
	const foreign = join(root, `.${NAME}.unexplained`);
	symlinkSync("missing", foreign);
	expect(await enrollEndoStoreIdentityV0(root, adopt, true, { waitMs: 0 })).toMatchObject({
		state: "incomplete-enrollment",
	});
	expect(lstatSync(foreign).isSymbolicLink()).toBe(true);
	expect(existsSync(join(root, NAME))).toBe(false);
});

it("will not publish into the moved or replacement root after a stage has been synced", async () => {
	const parent = scratch(false);
	const root = join(parent, "store");
	const moved = join(parent, "move");
	initEndoEventStoreV0(root);
	expect(
		await enrollEndoStoreIdentityV0(root, adopt, true, {
			checkpoint(point) {
				if (point !== "before-link") return;
				renameSync(root, moved);
				initEndoEventStoreV0(root);
			},
		}),
	).toMatchObject({ state: "conflict" });
	expect(stages(moved)).toHaveLength(1);
	expect(existsSync(join(moved, NAME))).toBe(false);
	expect(readdirSync(root)).toEqual(["events"]);
});

it("distinguishes physical substitution, logical copy/rename/restore, and deliberate fork", async () => {
	const parent = scratch(false);
	const root = join(parent, "store");
	const moved = join(parent, "move");
	initEndoEventStoreV0(root);
	const stale = await enrollEndoStoreIdentityV0(root, adopt, true, {
		checkpoint(point) {
			if (point === "before-stage") {
				renameSync(root, moved);
				initEndoEventStoreV0(root);
			}
		},
	});
	expect(stale).toMatchObject({ state: "conflict" });
	expect(readdirSync(root)).toEqual(["events"]);
	expect(readdirSync(moved)).toEqual(["events"]);
	symlinkSync(moved, join(parent, "symlink"));
	expect(inspectEndoStoreIdentityV0(join(parent, "symlink"))).toMatchObject({ state: "format-unavailable" });
	chmodSync(moved, 0o770);
	expect(inspectEndoStoreIdentityV0(moved)).toMatchObject({ state: "format-unavailable" });
	chmodSync(moved, 0o700);
	const trusted = receiptFor();
	expect(await enrollEndoStoreIdentityV0(moved, restore(trusted), true)).toMatchObject({ state: "enrolled" });
	const copied = join(parent, "copy");
	const relocated = join(parent, "relocated");
	cpSync(moved, copied, { recursive: true });
	renameSync(moved, relocated);
	expect(inspectEndoStoreIdentityV0(relocated)).toEqual(inspectEndoStoreIdentityV0(copied));
	expect(lstatSync(relocated, { bigint: true }).ino).not.toBe(lstatSync(copied, { bigint: true }).ino);
	const bytes = readFileSync(join(copied, NAME));
	unlinkSync(join(copied, NAME));
	expect(await enrollEndoStoreIdentityV0(copied, restore(trusted), true)).toMatchObject({ state: "enrolled" });
	expect(readFileSync(join(copied, NAME))).toEqual(bytes);
	unlinkSync(join(copied, NAME));
	expect(await enrollEndoStoreIdentityV0(copied, newLineage, true)).toMatchObject({ state: "enrolled" });
	expect(readFileSync(join(copied, NAME))).not.toEqual(bytes);
	expect(readFileSync(join(relocated, NAME))).toEqual(bytes);
});

it("requires explicit CLI root and intent, defaults to dry-run, and round trips exact receipt bytes", () => {
	const root = scratch(false);
	const cli = (...args: string[]) => spawnSync(process.execPath, [CLI, "store", ...args], { encoding: "utf8" });
	expect(cli("init", "--root", root, "--format", "per-attachment-v1").status).toBe(0);
	expect(readdirSync(root)).toEqual(["events"]);
	expect(cli("identity", "--help").stdout).toContain("--commissioned-new");
	expect(cli("identity", "inspect").status).toBe(1);
	expect(cli("identity", "adopt", "--root", root, "--commit").status).toBe(1);
	expect(cli("identity", "enroll", "--root", root, "--commit").status).toBe(1);
	const dryRun = cli("identity", "adopt", "--root", root, "--commissioned-new");
	expect(dryRun.status).toBe(0);
	expect(JSON.parse(dryRun.stdout)).toEqual({ state: "dry-run", action: "publish" });
	expect(readdirSync(root)).toEqual(["events"]);
	const committed = cli("identity", "adopt", "--root", root, "--commissioned-new", "--commit");
	expect(committed.status).toBe(0);
	expect(committed.stderr).toBe("");
	expect(committed.stdout.trim().split("\n")).toHaveLength(1);
	const receipt = readEndoStoreIdentityReceiptV0(committed.stdout);
	expect(receipt).not.toBeNull();
	expect(readFileSync(join(root, NAME), "utf8")).toBe(encodeEndoStoreIdentityV0(receipt?.storeUuid as string));
	const wrong = cli("identity", "recover", "--root", root, "--receipt", receiptFor(), "--commit");
	expect(wrong.status).toBe(1);
	expect(wrong.stdout).toBe("");
	expect(wrong.stderr).toContain("conflict");
	unlinkSync(join(root, NAME));
	const bad = committed.stdout.replace(/"sha256":"[0-9a-f]{64}"/, `"sha256":"${"0".repeat(64)}"`);
	expect(cli("identity", "recover", "--root", root, "--receipt", bad, "--commit").stderr).toContain("malformed");
	expect(cli("identity", "recover", "--root", root, "--receipt", committed.stdout).status).toBe(0);
	expect(existsSync(join(root, NAME))).toBe(false);
	expect(cli("identity", "recover", "--root", root, "--receipt", committed.stdout.trim(), "--commit").stdout).toBe(
		committed.stdout,
	);
	expect(readEndoStoreIdentityReceiptV0(committed.stdout.replace("{", '{"extra":1,'))).toBeNull();
	expect(
		readEndoStoreIdentityReceiptV0(committed.stdout.replace("{", `{"storeUuid":"${receipt?.storeUuid}",`)),
	).toBeNull();
});
