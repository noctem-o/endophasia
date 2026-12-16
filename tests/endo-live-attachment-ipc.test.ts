import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	symlinkSync,
} from "node:fs";
import { createConnection } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { joinEndoWorkbenchStudioV0 } from "../cli/studio-join.ts";
import { defaultEndoCockpitKeyFileV0 } from "../cockpit-http/host.ts";
import { joinEndoLiveAttachmentIpcV0, startEndoLiveAttachmentIpcV0 } from "../cockpit-http/live-attachment-ipc.ts";
import { EndoLiveAttachmentRegistryV0 } from "../cockpit-http/live-attachments.ts";
import { ENDO_LIVE_IPC_REQUEST_MAX_V0, type EndoLiveIpcRegistrationV0 } from "../protocol/live-attachment-ipc.ts";
import { loadOrCreateEndoDigestKeyV0 } from "../storage/digest-key.ts";

const ipcUrl = new URL("../cockpit-http/live-attachment-ipc.ts", import.meta.url).href;
const registryUrl = new URL("../cockpit-http/live-attachments.ts", import.meta.url).href;
const cleanups: Array<() => void | Promise<void>> = [];
const temp = () => {
	const path = mkdtempSync(join(realpathSync(tmpdir()), "endo-ipc-"));
	cleanups.push(() => rmSync(path, { recursive: true, force: true }));
	return path;
};
afterEach(async () => {
	while (cleanups.length) await cleanups.pop()!();
});

function identity(root: string, seed: string): EndoLiveIpcRegistrationV0 {
	return {
		attachmentId: `pi.${seed}`,
		launchId: seed.repeat(16),
		harness: "pi",
		root,
		keyFingerprint: "a".repeat(32),
		model: null,
	};
}

function status(id: EndoLiveIpcRegistrationV0) {
	return {
		status: 200,
		body: {
			schemaVersion: "endo.workbench-status.v0",
			connection: "connected",
			run: "idle",
			launchId: id.launchId,
			attachment: id.attachmentId,
			harness: id.harness,
			target: id.launchId.repeat(4),
		},
	};
}

function args(root: string, registry = new EndoLiveAttachmentRegistryV0()) {
	return { directory: join(root, "ipc"), root: join(root, "store"), keyFingerprint: "a".repeat(32), registry };
}

function frame(value: unknown) {
	const text = Buffer.from(JSON.stringify(value));
	const header = Buffer.alloc(4);
	header.writeUInt32BE(text.length);
	return Buffer.concat([header, text]);
}

async function firstReply(socketPath: string, bytes: Buffer): Promise<unknown> {
	const socket = createConnection({ path: socketPath });
	try {
		return await new Promise((resolve, reject) => {
			let data = Buffer.alloc(0);
			socket.setTimeout(4_000, () => reject(new Error("IPC refusal timed out")));
			socket.once("error", reject);
			socket.once("connect", () => socket.write(bytes));
			socket.on("data", (chunk) => {
				data = Buffer.concat([data, chunk]);
				if (data.length >= 4 && data.length === 4 + data.readUInt32BE())
					resolve(JSON.parse(data.subarray(4).toString("utf8")));
			});
		});
	} finally {
		socket.destroy();
	}
}

function startNode(source: string): ChildProcessWithoutNullStreams {
	const proc = spawn(process.execPath, ["--input-type=module", "-e", source]);
	cleanups.push(async () => {
		await kill(proc);
	});
	return proc;
}

async function kill(proc: ChildProcessWithoutNullStreams) {
	if (proc.exitCode !== null || proc.signalCode !== null) return;
	const done = new Promise<void>((resolve) => proc.once("close", () => resolve()));
	proc.kill("SIGKILL");
	await done;
}

function line(proc: ChildProcessWithoutNullStreams, expected: string): Promise<void> {
	return new Promise((resolve, reject) => {
		let output = "";
		const append = (chunk: Buffer) => {
			output += chunk.toString("utf8");
			if (output.includes(expected)) {
				proc.stdout.off("data", append);
				proc.off("exit", exited);
				resolve();
			}
		};
		const exited = () => reject(new Error(`fixture exited before ${expected}`));
		proc.stdout.on("data", append);
		proc.once("exit", exited);
	});
}

it("refuses malformed, oversized and unsupported IPC and admits only the private endpoint", async () => {
	const root = temp();
	const config = args(root);
	const { directory } = config;
	const service = await startEndoLiveAttachmentIpcV0(config);
	cleanups.push(() => service.close());
	const socket = join(directory, "studio.sock");
	const oversized = Buffer.alloc(4);
	oversized.writeUInt32BE(ENDO_LIVE_IPC_REQUEST_MAX_V0 + 1);
	const joinOptions = {
		directory,
		identity: identity(root, "b"),
		broker: {
			async handle() {
				return status(identity(root, "b"));
			},
		},
		onDetach: () => {},
	};
	for (const [bytes, code] of [
		[frame({ version: 2, kind: "register" }), "ipc-version-unsupported"],
		[frame({ version: 1, kind: "connect", path: "/tmp/unrelated" }), "ipc-frame-invalid"],
		[oversized, "ipc-frame-too-large"],
		[
			frame({ version: 1, kind: "register", identity: joinOptions.identity, invitation: "Z".repeat(43) }),
			"ipc-registration-refused",
		],
	] as const) {
		expect(await firstReply(socket, bytes)).toEqual({ version: 1, kind: "refused", error: code });
	}
	await expect(
		joinEndoLiveAttachmentIpcV0({
			...joinOptions,
			identity: { ...joinOptions.identity, keyFingerprint: "f".repeat(32) },
		}),
	).rejects.toMatchObject({ code: "ipc-key-mismatch" });
	const symlink = join(root, "wrong");
	symlinkSync(directory, symlink);
	await expect(joinEndoLiveAttachmentIpcV0({ ...joinOptions, directory: symlink })).rejects.toMatchObject({
		code: "ipc-endpoint-unsafe",
	});
	chmodSync(socket, 0o666);
	await expect(joinEndoLiveAttachmentIpcV0(joinOptions)).rejects.toMatchObject({ code: "ipc-endpoint-unsafe" });
	chmodSync(socket, 0o600);
	const joined = await joinEndoLiveAttachmentIpcV0(joinOptions);
	cleanups.push(() => joined.close());
	await expect(joinEndoLiveAttachmentIpcV0(joinOptions)).rejects.toMatchObject({ code: "duplicate-registration" });
	await joined.close();
	await expect(joinEndoLiveAttachmentIpcV0(joinOptions)).rejects.toMatchObject({ code: "stale-registration" });
	await service.close();
	expect(existsSync(directory)).toBe(false);
});

it("carries a model name with brackets and an at sign from a joining workbench to Studio's list", async () => {
	const root = temp();
	vi.stubEnv("ENDO_DIGEST_KEY_FILE", join(root, "keys", "digest-key"));
	cleanups.push(() => void vi.unstubAllEnvs());
	const { fingerprint } = loadOrCreateEndoDigestKeyV0(defaultEndoCockpitKeyFileV0(), () => {});
	const config = { ...args(root), keyFingerprint: fingerprint };
	mkdirSync(config.root);
	const service = await startEndoLiveAttachmentIpcV0(config);
	cleanups.push(() => service.close());
	const { keyFingerprint: _, ...id } = { ...identity(config.root, "c"), model: "opus@20260101[1m]" };
	const joined = await joinEndoWorkbenchStudioV0({
		directory: config.directory,
		identity: id,
		broker: { handle: async () => ({ status: 503, body: null }) },
		onAlias: () => {},
		onDetach: () => {},
	});
	cleanups.push(() => joined.close());
	expect((await config.registry.discover(new AbortController().signal)).attachments).toMatchObject([
		{ model: "opus@20260101[1m]" },
	]);
});

it("refuses takeover of a killed supervisor's socket and never routes a previous selector", async () => {
	const root = temp();
	const config = args(root);
	const proc = startNode(`
		import { startEndoLiveAttachmentIpcV0 } from ${JSON.stringify(ipcUrl)};
		import { EndoLiveAttachmentRegistryV0 } from ${JSON.stringify(registryUrl)};
		const opts = ${JSON.stringify({ directory: config.directory, root: config.root, keyFingerprint: config.keyFingerprint })};
		await startEndoLiveAttachmentIpcV0({ ...opts, registry: new EndoLiveAttachmentRegistryV0() });
		console.log("FIXTURE_READY");
	`);
	await line(proc, "FIXTURE_READY");
	const id = identity(root, "c");
	const joinOpts = {
		directory: config.directory,
		identity: id,
		broker: {
			async handle() {
				return status(id);
			},
		},
		onDetach: () => {},
	};
	const previous = await joinEndoLiveAttachmentIpcV0(joinOpts);
	await kill(proc);
	await previous.closed;
	expect(existsSync(join(config.directory, "studio.sock"))).toBe(true);
	await expect(startEndoLiveAttachmentIpcV0(config)).rejects.toMatchObject({ code: "ipc-endpoint-exists" });
	await expect(joinEndoLiveAttachmentIpcV0(joinOpts)).rejects.toMatchObject({ code: "ipc-endpoint-stale" });
	const replacement = await startEndoLiveAttachmentIpcV0({ ...config, directory: join(root, "next") });
	cleanups.push(() => replacement.close());
	const result = await config.registry.dispatch(
		previous.selector,
		{
			method: "GET",
			route: ["status"],
			query: "",
			grant: null,
			body: null,
		},
		new AbortController().signal,
	);
	expect(result).toEqual({ status: 404, body: { error: "attachment-not-found" } });
});

it("marks a dropped response unknown after dispatch and does not disturb a peer or replay", async () => {
	const root = temp();
	const config = args(root);
	const server = await startEndoLiveAttachmentIpcV0(config);
	cleanups.push(() => server.close());
	const id = identity(root, "d");
	const other = identity(root, "e");
	const sibling = await joinEndoLiveAttachmentIpcV0({
		directory: config.directory,
		identity: other,
		broker: {
			async handle() {
				return status(other);
			},
		},
		onDetach: () => {},
	});
	cleanups.push(() => sibling.close());
	const proc = startNode(`
		import { joinEndoLiveAttachmentIpcV0 } from ${JSON.stringify(ipcUrl)};
		const parsed = ${JSON.stringify(id)};
		const wire = ${JSON.stringify(status(id))};
		await joinEndoLiveAttachmentIpcV0({
			directory: ${JSON.stringify(config.directory)}, identity: parsed, onDetach: () => {},
			broker: { async handle(request) {
				if (request.method === "GET") return wire;
				console.log("FIXTURE_DISPATCH");
				return new Promise(() => {});
			} }
		});
		console.log("FIXTURE_READY");
	`);
	await line(proc, "FIXTURE_READY");
	const signal = new AbortController().signal;
	const s = (await config.registry.discover(signal)).attachments.find((row) => row.attachmentId === id.attachmentId)!;
	expect(s.broker).toBe("available");
	const arrived = line(proc, "FIXTURE_DISPATCH");
	const pending = config.registry.dispatch(
		s.selector,
		{
			method: "POST",
			route: ["session-control", "revoke"],
			query: "",
			grant: "b".repeat(43),
			body: {},
			target: id.launchId.repeat(4),
		},
		signal,
	);
	await arrived;
	await kill(proc);
	expect(await pending).toEqual({ status: 504, body: { error: "attachment-outcome-unknown" } });
	const read = { method: "GET" as const, route: ["status"], query: "", grant: null, body: null };
	expect(await config.registry.dispatch(s.selector, read, signal)).toEqual({
		status: 410,
		body: { error: "attachment-gone" },
	});
	expect((await config.registry.dispatch(sibling.selector, read, signal)).status).toBe(200);
	expect(readFileSync(join(config.directory, "invite"), "utf8")).toMatch(/^[A-Za-z0-9_-]{43}$/);
});

it("correlates reordered replies and never returns a late mutation reply after terminal detach", async () => {
	const root = temp();
	const config = args(root);
	const service = await startEndoLiveAttachmentIpcV0(config);
	cleanups.push(() => service.close());
	const first = Promise.withResolvers<void>();
	const releaseFirst = Promise.withResolvers<void>();
	const mutation = Promise.withResolvers<void>();
	const releaseMutation = Promise.withResolvers<void>();
	cleanups.push(() => {
		releaseFirst.resolve();
		releaseMutation.resolve();
	});
	const id = identity(root, "f");
	let detaches = 0;
	let writes = 0;
	const joined = await joinEndoLiveAttachmentIpcV0({
		directory: config.directory,
		identity: id,
		onDetach: () => {
			detaches += 1;
		},
		broker: {
			async handle(request) {
				const path = request.route.join("/");
				if (path === "status") return status(id);
				if (path === "authority") {
					first.resolve();
					await releaseFirst.promise;
				} else if (request.method === "POST") {
					writes += 1;
					mutation.resolve();
					await releaseMutation.promise;
				}
				return { status: 200, body: { path } };
			},
		},
	});
	cleanups.push(() => joined.close());
	const signal = new AbortController().signal;
	const read = { method: "GET" as const, query: "", grant: null, body: null };
	const before = config.registry.dispatch(joined.selector, { ...read, route: ["authority"] }, signal);
	await first.promise;
	const later = await config.registry.dispatch(joined.selector, { ...read, route: ["transcript"] }, signal);
	expect(later).toEqual({ status: 200, body: { path: "transcript" } });
	releaseFirst.resolve();
	expect(await before).toEqual({ status: 200, body: { path: "authority" } });

	const pending = config.registry.dispatch(
		joined.selector,
		{
			...read,
			method: "POST",
			route: ["session-control", "revoke"],
			body: {},
			target: id.launchId.repeat(4),
		},
		signal,
	);
	await mutation.promise;
	await joined.close();
	releaseMutation.resolve();
	expect(await pending).toEqual({ status: 504, body: { error: "attachment-outcome-unknown" } });
	expect((await config.registry.discover(signal)).attachments[0]?.broker).toBe("closed");
	expect({ writes, detaches }).toEqual({ writes: 1, detaches: 1 });
});

it("binds a side proof to the registered broker and isolates side EOF from v1", async () => {
	const config = args(temp());
	const service = await startEndoLiveAttachmentIpcV0(config);
	cleanups.push(() => service.close());
	const accepted = Promise.withResolvers<string>();
	await service.observe("a".repeat(36), (wire, binding) => {
		accepted.resolve(binding.attachment);
		wire.close();
	});
	let detached = false;
	const id = identity(config.root, "b");
	const joined = await joinEndoLiveAttachmentIpcV0({
		directory: config.directory,
		identity: id,
		broker: {
			async handle() {
				return status(id);
			},
		},
		onDetach: () => {
			detached = true;
		},
		onProof: (proof) => {
			if (!proof) {
				accepted.reject(Error("missing registration proof"));
				return () => {};
			}
			const link = proof.open([], () => {});
			return () => link.close();
		},
	});
	cleanups.push(() => joined.close());
	expect(await accepted.promise).toBe(id.attachmentId);
	expect(detached).toBe(false);
});

it("requires invitation and burns a mismatched ticket without consuming ordinary join", async () => {
	const { lstatSync } = await import("node:fs");
	const { bootstrap } = await import("../runtime/observation/registration.ts");
	const config = args(temp()),
		{ directory } = config;
	const service = await startEndoLiveAttachmentIpcV0(config);
	cleanups.push(() => service.close());
	await service.observe("a".repeat(36), (wire) => wire.close());
	const invite = { folder: lstatSync(directory), text: readFileSync(join(directory, "invite"), "utf8") };
	const id = identity(config.root, "b");
	expect(await bootstrap(directory, { ...invite, text: "z".repeat(43) }, id)).toBeNull();
	for (const change of [
		{ attachmentId: "pi.other" },
		{ launchId: "c".repeat(16) },
		{ keyFingerprint: "d".repeat(32) },
	]) {
		const result = await bootstrap(directory, invite, id);
		expect(result).not.toBeNull();
		for (const presented of [{ ...id, ...change }, id]) {
			const reply = await firstReply(
				join(directory, "studio.sock"),
				frame({ version: 1, kind: "register", invitation: result!.ticket, identity: presented }),
			);
			expect(reply).toMatchObject({ kind: "refused", error: "ipc-registration-refused" });
		}
	}
	const joined = await joinEndoLiveAttachmentIpcV0({
		directory,
		identity: id,
		broker: {
			async handle() {
				return status(id);
			},
		},
		onDetach() {},
	});
	await joined.close();
});

it("leaves a replaced side endpoint intact at shutdown", async () => {
	const { renameSync, writeFileSync } = await import("node:fs");
	const config = args(temp());
	const service = await startEndoLiveAttachmentIpcV0(config);
	cleanups.push(() => service.close());
	const close = await service.observe("a".repeat(36), (w) => w.close());
	const path = join(config.directory, "observe");
	renameSync(path, join(config.directory, "original"));
	writeFileSync(path, "replacement");
	await close();
	expect(readFileSync(path, "utf8")).toBe("replacement");
});

it("falls back once on a refused optional ticket and never retries a duplicate", async () => {
	const { lstatSync } = await import("node:fs");
	const { listen } = await import("../runtime/observation/wire.ts");
	const { EndoLiveIpcChannelV0 } = await import("../cockpit-http/live-attachment-channel.ts");
	const { vi } = await import("vitest");
	const config = args(temp()),
		{ directory } = config;
	const service = await startEndoLiveAttachmentIpcV0(config);
	cleanups.push(() => service.close());
	const side = await listen(directory, lstatSync(directory), (wire) => {
		wire.receive = () => wire.send("ticket", "c".repeat(43), "d".repeat(43), "a".repeat(36), "b".repeat(36));
	});
	cleanups.push(side);
	const sent = vi.spyOn(EndoLiveIpcChannelV0.prototype, "send");
	try {
		const id = identity(config.root, "b");
		const opts = {
			directory,
			identity: id,
			broker: {
				async handle() {
					return status(id);
				},
			},
			onDetach() {},
			onProof() {
				return () => {};
			},
		};
		const joined = await joinEndoLiveAttachmentIpcV0(opts);
		cleanups.push(() => joined.close());
		const attempts = () => sent.mock.calls.filter(([frame]) => frame.kind === "register").length;
		expect(attempts()).toBe(2);
		await side();
		await service.observe("a".repeat(36), (wire) => wire.close());
		await expect(joinEndoLiveAttachmentIpcV0(opts)).rejects.toMatchObject({ code: "duplicate-registration" });
		expect(attempts()).toBe(3);
	} finally {
		sent.mockRestore();
	}
});
