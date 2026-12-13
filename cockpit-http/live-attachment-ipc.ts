import { randomBytes, timingSafeEqual } from "node:crypto";
import {
	chmodSync,
	closeSync,
	constants,
	fstatSync,
	lstatSync,
	mkdirSync,
	openSync,
	readSync,
	realpathSync,
	renameSync,
	rmdirSync,
	type Stats,
	unlinkSync,
	writeFileSync,
} from "node:fs";
import { createConnection, createServer } from "node:net";
import { dirname, join, relative, resolve } from "node:path";
import {
	ENDO_LIVE_BEARER_PATTERN_V0,
	ENDO_LIVE_IPC_REPLY_MAX_V0,
	ENDO_LIVE_IPC_REQUEST_MAX_V0,
	type EndoLiveIpcErrorV0,
	type EndoLiveIpcRegistrationV0,
} from "../protocol/live-attachment-ipc.ts";
import {
	type EndoLiveAttachmentSelectorV0,
	endoLiveAttachmentRequestClassV0,
	endoScopedInterventionRefusalV0,
} from "../protocol/live-attachments.ts";
import type { EndoCockpitWorkbenchReplyV0, EndoCockpitWorkbenchV0 } from "../protocol/workbench-http.ts";
import { type BrokerProof, bootstrap, type HostLink, RegistrationBook } from "../runtime/observation/registration.ts";
import { hasEndoStoreSentinelV0, inspectEndoStoreBarrierV0 } from "../storage/store-format.ts";
import { EndoLiveIpcChannelV0 } from "./live-attachment-channel.ts";
import type { EndoLiveAttachmentRegistryV0 } from "./live-attachments.ts";

const REGISTER_MS = 2_000;
const CALL_MS = 4_500;
const IN_FLIGHT = 4;
const SOCKET_NAME = "studio.sock";
const INVITATION_NAME = "invite";
const PROBE = { method: "GET", query: "", grant: null, retention: null, body: null } as const;

export class EndoLiveIpcFailureV0 extends TypeError {
	readonly code: EndoLiveIpcErrorV0;
	constructor(code: EndoLiveIpcErrorV0) {
		super(`Studio join: ${code}`);
		this.code = code;
	}
}

const failure = (code: EndoLiveIpcErrorV0) => new EndoLiveIpcFailureV0(code);
const present = (path: string) => lstatSync(path, { throwIfNoEntry: false });
const same = (a: Stats | undefined, b: Stats) => a?.dev === b.dev && a.ino === b.ino;
const owned = (stat: Stats | undefined, uid: number, mode: number): stat is Stats =>
	stat !== undefined && stat.uid === uid && (stat.mode & 0o7777) === mode;

function rendezvous(name: string) {
	const uid = process.getuid?.();
	if (process.platform !== "linux" || uid === undefined) throw failure("ipc-platform-unsupported");
	if (name === "" || name.includes("\0")) throw failure("ipc-path-invalid");
	const directory = resolve(name);
	const endpoint = join(directory, SOCKET_NAME);
	if (directory === "/" || Buffer.byteLength(endpoint) > 107) throw failure("ipc-path-invalid");
	for (let path = dirname(directory); ; path = dirname(path)) {
		const dir = present(path);
		if (dir === undefined) throw failure("ipc-endpoint-unavailable");
		if (
			!dir.isDirectory() ||
			(dir.uid !== uid && dir.uid !== 0) ||
			((dir.mode & 0o022) !== 0 && !(dir.uid === 0 && (dir.mode & 0o1000) !== 0))
		)
			throw failure("ipc-endpoint-unsafe");
		if (path === "/") break;
	}
	return { uid, directory, endpoint, invitationPath: join(directory, INVITATION_NAME) };
}

type JoinPaths = ReturnType<typeof rendezvous>;

function readInvitation(paths: JoinPaths): { text: string; folder: Stats; socket: Stats } {
	const { directory, endpoint, uid, invitationPath } = paths;
	const folder = present(directory);
	if (folder === undefined) throw failure("ipc-endpoint-unavailable");
	if (!owned(folder, uid, 0o700) || !folder.isDirectory()) throw failure("ipc-endpoint-unsafe");
	const socket = present(endpoint);
	if (socket === undefined) throw failure("ipc-endpoint-unavailable");
	if (!owned(socket, uid, 0o600) || !socket.isSocket()) throw failure("ipc-endpoint-unsafe");
	let fd: number;
	try {
		fd = openSync(invitationPath, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
	} catch (error) {
		throw failure(
			(error as NodeJS.ErrnoException).code === "ENOENT" ? "ipc-endpoint-unavailable" : "ipc-endpoint-unsafe",
		);
	}
	try {
		const stat = fstatSync(fd);
		if (!owned(stat, uid, 0o600) || !stat.isFile() || stat.nlink !== 1 || stat.size !== 43)
			throw failure("ipc-endpoint-unsafe");
		const bytes = Buffer.alloc(44);
		if (readSync(fd, bytes, 0, bytes.length, 0) !== 43) throw failure("ipc-endpoint-unsafe");
		const text = bytes.subarray(0, 43).toString("latin1");
		if (!ENDO_LIVE_BEARER_PATTERN_V0.test(text)) throw failure("ipc-endpoint-unsafe");
		return { text, folder, socket };
	} finally {
		closeSync(fd);
	}
}

export function checkEndoStudioJoinV0(directory: string): void {
	readInvitation(rendezvous(directory));
}

export async function startEndoLiveAttachmentIpcV0(options: {
	directory: string;
	root: string;
	keyFingerprint: string;
	registry: EndoLiveAttachmentRegistryV0;
}): Promise<{ close(): Promise<void>; observe(host: string, accept: HostLink): Promise<() => Promise<void>> }> {
	const paths = rendezvous(options.directory);
	const { directory, endpoint, uid, invitationPath } = paths;
	let root: string;
	try {
		root = realpathSync(options.root);
	} catch {
		root = resolve(options.root);
	}
	const relativeJoin = relative(root, directory);
	if (relativeJoin === "" || (!relativeJoin.startsWith("../") && relativeJoin !== ".."))
		throw failure("ipc-path-invalid");
	try {
		mkdirSync(directory, { mode: 0o700 });
	} catch (error) {
		throw failure(
			(error as NodeJS.ErrnoException).code === "EEXIST" ? "ipc-endpoint-exists" : "ipc-endpoint-unavailable",
		);
	}
	const folder = lstatSync(directory);
	const invitation = randomBytes(32).toString("base64url");
	const staging = join(directory, ".invite");
	let invitationFile: Stats | undefined;
	const side = new RegistrationBook();
	const channels = new Set<EndoLiveIpcChannelV0>();
	let closing: Promise<void> | undefined;

	const server = createServer((socket) => {
		let retire: (() => void) | undefined;
		const pending = new Map<
			number,
			{ answer: PromiseWithResolvers<EndoCockpitWorkbenchReplyV0>; timer: ReturnType<typeof setTimeout> }
		>();
		let registration: Extract<ReturnType<EndoLiveAttachmentRegistryV0["register"]>, { ok: true }> | null = null;
		let nextId = 0;
		const timer = setTimeout(() => channel.refuse("ipc-registration-expired"), REGISTER_MS).unref();
		const broker: EndoCockpitWorkbenchV0 = {
			async handle(request) {
				if (pending.size >= IN_FLIGHT || nextId >= Number.MAX_SAFE_INTEGER) throw failure("ipc-frame-invalid");
				const kind = endoLiveAttachmentRequestClassV0(request.method, request.route, request.query);
				if (kind === "not-found" || kind === "bad-request") throw failure("ipc-frame-invalid");
				const id = ++nextId;
				const answer = Promise.withResolvers<EndoCockpitWorkbenchReplyV0>();
				const timer = setTimeout(() => {
					pending.delete(id);
					answer.reject(failure("ipc-connection-lost"));
					channel.destroy();
				}, CALL_MS).unref();
				pending.set(id, { answer, timer });
				if (
					!channel.send({
						kind: "request",
						id,
						class: kind,
						request: { ...request, retention: request.retention ?? null },
					})
				) {
					clearTimeout(timer);
					pending.delete(id);
					channel.destroy();
					throw failure("ipc-frame-too-large");
				}
				return answer.promise;
			},
		};
		const channel = new EndoLiveIpcChannelV0(
			socket,
			ENDO_LIVE_IPC_REQUEST_MAX_V0,
			ENDO_LIVE_IPC_REQUEST_MAX_V0,
			(frame) => {
				if (registration === null) {
					if (frame.kind !== "register") return channel.refuse("ipc-frame-invalid");
					clearTimeout(timer);
					const ordinary = timingSafeEqual(Buffer.from(invitation), Buffer.from(frame.invitation));
					const bind = ordinary ? null : side.consume(frame.invitation, frame.identity);
					if (!ordinary && !bind) return channel.refuse("ipc-registration-refused");
					if (frame.identity.keyFingerprint !== options.keyFingerprint) return channel.refuse("ipc-key-mismatch");
					const { attachmentId, harness, launchId, model } = frame.identity;
					const recording =
						frame.identity.root === root && hasEndoStoreSentinelV0(inspectEndoStoreBarrierV0(root))
							? "available"
							: "unavailable";
					const attempt = options.registry.register({ attachmentId, harness, launchId, model, recording, broker });
					if (!attempt.ok) return channel.refuse(attempt.error);
					registration = attempt;
					retire = bind?.();
					channel.allowLargerFrames(ENDO_LIVE_IPC_REPLY_MAX_V0);
					if (!channel.send({ kind: "registered", selector: attempt.selector })) channel.destroy();
					return;
				}
				if (frame.kind === "retire") {
					retire?.();
					registration.deregister(frame.reason);
					channel.end();
					return;
				}
				if (frame.kind !== "reply") return channel.refuse("ipc-frame-invalid");
				const waiting = pending.get(frame.id);
				if (waiting === undefined) return channel.refuse("ipc-frame-invalid");
				pending.delete(frame.id);
				clearTimeout(waiting.timer);
				waiting.answer.resolve(frame.reply);
			},
		);
		channels.add(channel);
		void channel.closed.then(() => {
			channels.delete(channel);
			clearTimeout(timer);
			retire?.();
			registration?.deregister("unavailable");
			for (const { answer, timer } of pending.values()) {
				clearTimeout(timer);
				answer.reject(failure("ipc-connection-lost"));
			}
			pending.clear();
		});
	});
	server.maxConnections = 20;
	const close = () => {
		closing ??= (async () => {
			await side.close();
			if (server.listening) {
				const closed = new Promise<void>((done) => server.close(() => done()));
				for (const channel of channels) channel.destroy();
				await closed;
			}
			if (!same(present(directory), folder)) return;
			for (const path of [invitationPath, staging]) {
				if (invitationFile !== undefined && same(present(path), invitationFile)) unlinkSync(path);
			}
			try {
				rmdirSync(directory);
			} catch (error) {
				const code = (error as NodeJS.ErrnoException).code;
				if (code !== "ENOENT" && code !== "ENOTEMPTY") throw error;
			}
		})();
		return closing;
	};
	try {
		chmodSync(directory, 0o700);
		if (!owned(present(directory), uid, 0o700)) throw failure("ipc-endpoint-unsafe");
		await new Promise<void>((done, reject) => {
			const err = () => reject(failure("ipc-endpoint-unavailable"));
			server.once("error", err);
			server.listen(endpoint, () => {
				server.off("error", err);
				done();
			});
		});
		server.on("error", () => {
			void close().catch(() => {});
		});
		const endpointStat = present(endpoint);
		if (endpointStat?.uid !== uid || !endpointStat.isSocket()) throw failure("ipc-endpoint-unsafe");
		chmodSync(endpoint, 0o600);
		const fd = openSync(
			staging,
			constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
			0o600,
		);
		try {
			invitationFile = fstatSync(fd);
			if (!owned(invitationFile, uid, 0o600)) throw failure("ipc-endpoint-unsafe");
			writeFileSync(fd, invitation);
		} finally {
			closeSync(fd);
		}
		renameSync(staging, invitationPath);
		return {
			close,
			async observe(host, accept) {
				await side.start(directory, folder, invitation, host, accept);
				return () => side.close();
			},
		};
	} catch (error) {
		await close();
		throw error instanceof EndoLiveIpcFailureV0 ? error : failure("ipc-endpoint-unavailable");
	}
}

export interface EndoJoinedAttachmentV0 {
	observationCommand?: (line: string) => void;
	readonly selector: EndoLiveAttachmentSelectorV0;
	readonly closed: Promise<void>;
	close(reason?: "closed" | "unavailable"): Promise<void>;
}

type JoinOptions = {
	onProof?: (proof: BrokerProof | null) => () => void;
	directory: string;
	identity: EndoLiveIpcRegistrationV0;
	broker: EndoCockpitWorkbenchV0;
	onDetach: () => void;
};
export async function joinEndoLiveAttachmentIpcV0(options: JoinOptions): Promise<EndoJoinedAttachmentV0> {
	const paths = rendezvous(options.directory);
	const invite = readInvitation(paths);
	const side = options.onProof ? await bootstrap(paths.directory, invite, options.identity) : null;
	if (side) {
		try {
			return await connectV1(options, paths, { ...invite, text: side.ticket }, side.proof);
		} catch (e) {
			if (!(e instanceof EndoLiveIpcFailureV0) || e.code !== "ipc-registration-refused") throw e;
			const current = readInvitation(paths);
			if (!same(current.folder, invite.folder) || !same(current.socket, invite.socket))
				throw failure("ipc-endpoint-unsafe");
		}
	}
	return connectV1(options, paths, invite, null);
}
async function connectV1(
	options: JoinOptions,
	paths: JoinPaths,
	invite: ReturnType<typeof readInvitation>,
	proof: BrokerProof | null,
): Promise<EndoJoinedAttachmentV0> {
	let retire: (() => void) | undefined;
	const joined = Promise.withResolvers<EndoLiveAttachmentSelectorV0>();
	let negotiated = false;
	let active = true;
	let inFlight = 0;
	let seen = 0;
	const detach = () => {
		if (!active) return;
		active = false;
		retire?.();
		if (negotiated) options.onDetach();
	};
	const socket = createConnection({ path: paths.endpoint });
	let startupError: EndoLiveIpcErrorV0 = "ipc-connection-lost";
	socket.once("error", (error: NodeJS.ErrnoException) => {
		if (error.code === "ECONNREFUSED") startupError = "ipc-endpoint-stale";
	});
	const timer = setTimeout(() => {
		startupError = "ipc-registration-expired";
		channel.destroy();
	}, REGISTER_MS).unref();
	const channel = new EndoLiveIpcChannelV0(
		socket,
		ENDO_LIVE_IPC_REQUEST_MAX_V0,
		ENDO_LIVE_IPC_REPLY_MAX_V0,
		(frame) => {
			if (frame.kind === "refused") {
				startupError = frame.error;
				channel.destroy();
				return;
			}
			if (!negotiated) {
				if (frame.kind !== "registered") return channel.refuse("ipc-frame-invalid");
				negotiated = true;
				clearTimeout(timer);
				try {
					retire = options.onProof?.(proof);
				} catch {
					/* Optional observation setup cannot fail v1. */
				}
				joined.resolve(frame.selector);
				return;
			}
			if (!active || frame.kind !== "request" || frame.id <= seen || inFlight >= IN_FLIGHT)
				return channel.refuse("ipc-frame-invalid");
			seen = frame.id;
			inFlight += 1;
			const { request, id } = frame;
			void (async (): Promise<EndoCockpitWorkbenchReplyV0> => {
				if (frame.class === "mutation") {
					const answer = await options.broker.handle({ ...PROBE, route: ["status"] });
					const status = answer.body as { target?: unknown; connection?: unknown; launchId?: unknown } | null;
					if (!active || !channel.active) return { status: 503, body: { error: "attachment-unavailable" } };
					if (
						answer.status !== 200 ||
						status?.connection !== "connected" ||
						status.launchId !== options.identity.launchId ||
						typeof request.target !== "string" ||
						status.target !== request.target
					)
						return { status: 409, body: { error: "stale-target" } };
					if (request.route.join("/") === "prompt/propose" && request.promptTarget === undefined)
						return { status: 409, body: { error: "stale-prompt-target" } };
					const refused = endoScopedInterventionRefusalV0(request);
					if (refused !== null) return { status: 409, body: { error: refused } };
				}
				if (!active || !channel.active) return { status: 503, body: { error: "attachment-unavailable" } };
				return options.broker.handle(request);
			})()
				.then((reply) => {
					inFlight -= 1;
					if (active && !channel.send({ kind: "reply", id, reply })) channel.refuse("ipc-frame-too-large");
				})
				.catch(() => channel.refuse("ipc-frame-invalid"));
		},
	);
	void channel.closed.then(() => {
		clearTimeout(timer);
		detach();
		if (!negotiated) joined.reject(failure(startupError));
	});
	socket.once("connect", () => {
		try {
			if (!same(present(paths.directory), invite.folder) || !same(present(paths.endpoint), invite.socket))
				throw failure("ipc-endpoint-unsafe");
			if (!channel.send({ kind: "register", invitation: invite.text, identity: options.identity }))
				throw failure("ipc-frame-too-large");
		} catch (error) {
			startupError = error instanceof EndoLiveIpcFailureV0 ? error.code : "ipc-endpoint-unavailable";
			channel.destroy();
		}
	});
	return {
		selector: await joined.promise,
		closed: channel.closed,
		close: (reason = "closed") => {
			detach();
			channel.end({ kind: "retire", reason });
			return channel.closed;
		},
	};
}
