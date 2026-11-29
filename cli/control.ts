/**
 * The local control endpoint (`endo.control.v0`): how `endo steer …` reaches the intervention desk of a session that
 * `endo harness attach --control` keeps open. It is a Unix socket at `<root>/control/<attachment>/endpoint.sock`, inside a
 * directory only the owner can enter (0700); the socket itself is 0600. The attached process owns the store, so every
 * step is written there by it, never by the client.
 *
 * Messages are one JSON object per line; each gets one JSON line back, `{ id, ok, result }` or `{ id, ok: false,
 * error }`:
 *
 *   { type: "propose",   operation: "steer"|"queue"|"stop", message?, nonce?, observationId?, interpretationId? }
 *   { type: "authorize", proposalId, confirmDigest }      the local operator confirms the exact proposal digest
 *   { type: "apply",     proposalId, authorizationId }
 *   { type: "status" }
 *   { type: "finish" }                                     record consumption and consequences now
 *   { type: "close" }                                      finish, then end the attached session
 *
 * An unknown type or a malformed line is answered with an error and recorded (`control.message-refused`); it changes
 * nothing else. The server refuses to start, and the client refuses to connect, when the directory or the socket is
 * not owned by this user or is open to anyone else.
 */

import { chmodSync, lstatSync, mkdirSync, readdirSync, rmSync, type Stats } from "node:fs";
import { createConnection, createServer, type Server, type Socket } from "node:net";
import { join } from "node:path";
import type { PiInterventionDeskV0 } from "../adapters/pi/intervention.ts";
import { isWellFormedKindV0 } from "../protocol/identity.ts";
import type { JsonValueV0 } from "../protocol/primitives.ts";
import { localOperatorAuthorityV0 } from "../runtime/contracts/intervention.ts";

export const ENDO_CONTROL_PROTOCOL_V0 = "endo.control.v0";
export const ENDO_CONTROL_SOCKET_MAX_BYTES_V0 = 100;
const MAX_LINE = 64 * 1024;

export function endoControlDirectoryV0(root: string, attachment?: string): string {
	const control = join(root, "control");
	if (attachment === undefined) return control;
	if (!isWellFormedKindV0(attachment)) throw new TypeError("attachment must be a well-formed dotted kind");
	return join(control, attachment);
}

export function endoControlSocketV0(root: string, attachment?: string): string {
	return join(endoControlDirectoryV0(root, attachment), "endpoint.sock");
}

function pathProblem(path: string, info: Stats | undefined, kind: "directory" | "socket"): string | null {
	if (info === undefined) return `${path} does not exist`;
	const uid = process.getuid?.();
	if (info.isSymbolicLink()) return `${path} is a symbolic link`;
	if (kind === "directory" ? !info.isDirectory() : !info.isSocket()) return `${path} is not a ${kind}`;
	if (uid !== undefined && info.uid !== uid) return `${path} is owned by uid ${info.uid}, not ${uid}`;
	if ((info.mode & 0o077) !== 0)
		return `${path} is open to others (mode ${(info.mode & 0o777).toString(8)}); it must be ${kind === "directory" ? "0700" : "0600"}`;
	return null;
}

const stat = (path: string) => lstatSync(path, { throwIfNoEntry: false });
const sameFile = (a: Stats, b: Stats) => a.dev === b.dev && a.ino === b.ino && a.ctimeMs === b.ctimeMs;

/** Why the control directories or socket are unsafe for this user, or null. */
export function endoControlEndpointProblemV0(
	root: string,
	options: { socket: boolean; attachment?: string },
): string | null {
	const control = endoControlDirectoryV0(root);
	const directory = endoControlDirectoryV0(root, options.attachment);
	for (const dir of options.attachment === undefined ? [control] : [control, directory]) {
		const problem = pathProblem(dir, stat(dir), "directory");
		if (problem !== null) return problem;
	}
	if (options.socket) {
		const socket = endoControlSocketV0(root, options.attachment);
		const info = stat(socket);
		if (info === undefined) return `${socket} does not exist: no attached session serves control here`;
		const lengthProblem = socketLengthProblem(socket);
		return lengthProblem ?? pathProblem(socket, info, "socket");
	}
	return null;
}

function socketLengthProblem(path: string): string | null {
	return Buffer.byteLength(path) > ENDO_CONTROL_SOCKET_MAX_BYTES_V0
		? `the control socket path is too long for a Unix socket: ${path}`
		: null;
}

function probeEndpoint(path: string): Promise<boolean> {
	return new Promise((done, fail) => {
		const probe = createConnection(path);
		const timer = setTimeout(() => {
			probe.destroy();
			fail(new Error(`could not determine whether control is live at ${path}`));
		}, 1_000);
		probe.once("connect", () => {
			clearTimeout(timer);
			probe.destroy();
			done(true);
		});
		probe.once("error", (error: NodeJS.ErrnoException) => {
			clearTimeout(timer);
			if (error.code === "ECONNREFUSED" || error.code === "ENOENT") done(false);
			else fail(error);
		});
	});
}

export interface EndoControlServerV0 {
	readonly path: string;
	/** Resolves when a `close` message arrives (after finishing the desk). */
	readonly closeRequested: Promise<void>;
	close(): Promise<void>;
}

type Message = Record<string, unknown>;

/** Serve the desk for the lifetime of its session's writer lock. */
export async function startEndoControlServerV0(
	root: string,
	desk: PiInterventionDeskV0,
	attachment?: string,
): Promise<EndoControlServerV0> {
	const path = endoControlSocketV0(root, attachment);
	const lengthProblem = socketLengthProblem(path);
	if (lengthProblem !== null) throw new TypeError(lengthProblem);
	const control = endoControlDirectoryV0(root);
	const directory = endoControlDirectoryV0(root, attachment);
	for (const dir of attachment === undefined ? [control] : [control, directory]) {
		try {
			mkdirSync(dir, { mode: 0o700 });
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
		}
		const problem = pathProblem(dir, stat(dir), "directory");
		if (problem !== null) throw new TypeError(`refusing to serve control: ${problem}`);
	}
	const observed = stat(path);
	if (observed !== undefined) {
		const problem = pathProblem(path, observed, "socket");
		if (problem !== null) throw new TypeError(`refusing to serve control: ${problem}`);
		if (await probeEndpoint(path)) throw new TypeError(`another attached session already serves control at ${path}`);
		const current = stat(path);
		if (current !== undefined) {
			if (!sameFile(observed, current))
				throw new TypeError(`refusing to serve control: ${path} changed during recovery`);
			rmSync(path, { force: true });
		}
	}
	let requestClose: () => void = () => {};
	const closeRequested = new Promise<void>((done) => {
		requestClose = done;
	});
	// Messages are started one at a time, in arrival order, across connections: the desk's maps are not re-entrant. An
	// `apply` is started the same way but not waited for (below).
	let queue: Promise<unknown> = Promise.resolve();
	const handle = async (message: Message): Promise<JsonValueV0> => {
		switch (message.type) {
			case "propose": {
				const operation = message.operation;
				if (operation !== "steer" && operation !== "queue" && operation !== "stop")
					throw new TypeError("operation must be steer, queue or stop");
				const proposal = desk.propose({
					operation,
					...(typeof message.message === "string" ? { message: message.message } : {}),
					...(typeof message.nonce === "string" ? { nonce: message.nonce } : {}),
					basis: {
						observationId: typeof message.observationId === "string" ? message.observationId : null,
						interpretationId: typeof message.interpretationId === "string" ? message.interpretationId : null,
					},
				});
				return proposal as unknown as JsonValueV0;
			}
			case "authorize": {
				if (typeof message.proposalId !== "string") throw new TypeError("proposalId is required");
				const confirmed = typeof message.confirmDigest === "string" ? message.confirmDigest : null;
				return desk.authorize(message.proposalId, localOperatorAuthorityV0(confirmed)) as unknown as JsonValueV0;
			}
			case "apply": {
				if (typeof message.proposalId !== "string" || typeof message.authorizationId !== "string")
					throw new TypeError("proposalId and authorizationId are required");
				return (await desk.apply(message.proposalId, message.authorizationId)) as unknown as JsonValueV0;
			}
			case "status":
				return desk.status();
			case "finish":
				await desk.finish();
				return desk.status();
			case "close":
				await desk.finish({ final: true });
				requestClose();
				return { closing: true };
			default: {
				const type = typeof message.type === "string" ? message.type : String(message.type);
				desk.session.recordControlRefusal(type, "unknown control message type");
				throw new TypeError(`unknown control message type ${JSON.stringify(type)}`);
			}
		}
	};
	const respond = (socket: Socket, line: string) => {
		let message: Message;
		try {
			const parsed = JSON.parse(line) as unknown;
			if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed))
				throw new TypeError("not an object");
			message = parsed as Message;
		} catch (error) {
			queue = queue.then(() => {
				desk.session.recordControlRefusal("malformed", (error as Error).message);
				socket.write(`${JSON.stringify({ id: null, ok: false, error: "malformed control message" })}\n`);
			});
			return;
		}
		queue = queue.then(() => {
			const work = (async () => {
				try {
					const result = await handle(message);
					socket.write(`${JSON.stringify({ id: message.id ?? null, ok: true, result })}\n`);
				} catch (error) {
					socket.write(
						`${JSON.stringify({ id: message.id ?? null, ok: false, error: (error as Error).message })}\n`,
					);
				}
			})();
			// An apply can wait a long time for Pi (an abort is answered only once the run is idle). It is started in
			// arrival order but not waited for, so status, close and further proposals are never held behind it; the
			// desk makes a duplicate apply wait for the first, and `finish` and `close` wait for the ones in flight.
			return message.type === "apply" ? undefined : work;
		});
	};
	const server: Server = createServer((socket) => {
		let buffer = "";
		socket.setEncoding("utf8");
		socket.on("error", () => {});
		socket.on("data", (chunk: string) => {
			buffer += chunk;
			if (buffer.length > MAX_LINE) {
				socket.end(`${JSON.stringify({ id: null, ok: false, error: "control message too long" })}\n`);
				buffer = "";
				return;
			}
			for (let index = buffer.indexOf("\n"); index !== -1; index = buffer.indexOf("\n")) {
				const line = buffer.slice(0, index).replace(/\r$/, "");
				buffer = buffer.slice(index + 1);
				if (line.trim() !== "") respond(socket, line);
			}
		});
	});
	await new Promise<void>((done, fail) => {
		server.once("error", fail);
		server.listen(path, () => done());
	});
	let served: Stats | undefined;
	try {
		chmodSync(path, 0o600);
		served = stat(path);
	} catch (error) {
		await new Promise<void>((done) => server.close(() => done()));
		throw error;
	}
	let closed: Promise<void> | undefined;
	return {
		path,
		closeRequested,
		close() {
			closed ??= queue
				.catch(() => {})
				.then(() => new Promise<void>((done) => server.close(() => done())))
				.then(() => {
					const current = stat(path);
					if (served !== undefined && current !== undefined && sameFile(served, current)) rmSync(path);
				});
			return closed;
		},
	};
}

async function resolveControlEndpoint(
	root: string,
	attachment: string | undefined,
): Promise<{ path: string; identity: Stats }> {
	const refuse = (problem: string) => new TypeError(`refusing to use the control endpoint: ${problem}`);
	const pin = (path: string) => {
		const identity = stat(path);
		const problem = pathProblem(path, identity, "socket");
		if (identity === undefined || problem !== null) throw refuse(problem ?? `${path} disappeared`);
		return { path, identity };
	};
	if (attachment !== undefined) {
		const problem = endoControlEndpointProblemV0(root, { socket: true, attachment });
		if (problem !== null) throw refuse(problem);
		return pin(endoControlSocketV0(root, attachment));
	}
	const problem = endoControlEndpointProblemV0(root, { socket: false });
	if (problem !== null) throw refuse(problem);
	const control = endoControlDirectoryV0(root);
	const candidates: { attachment?: string; path: string; identity: Stats }[] = [];
	for (const entry of readdirSync(control, { withFileTypes: true })) {
		const legacy = entry.name === "endpoint.sock" && !entry.isDirectory();
		if (!legacy && !(isWellFormedKindV0(entry.name) && (entry.isDirectory() || entry.isSymbolicLink()))) continue;
		const id = legacy ? undefined : entry.name;
		const path = endoControlSocketV0(root, id);
		if (!legacy) {
			const directory = endoControlDirectoryV0(root, id);
			const info = stat(directory);
			if (info === undefined) continue;
			const problem = pathProblem(directory, info, "directory");
			if (problem !== null) throw refuse(problem);
			if (stat(path) === undefined) continue;
		}
		const problem = endoControlEndpointProblemV0(root, {
			socket: true,
			...(id === undefined ? {} : { attachment: id }),
		});
		if (problem !== null) throw refuse(problem);
		candidates.push({ ...(id === undefined ? {} : { attachment: id }), ...pin(path) });
	}
	const live = (
		await Promise.all(candidates.map(async (candidate) => ((await probeEndpoint(candidate.path)) ? candidate : null)))
	).filter((candidate) => candidate !== null);
	if (live.length === 0) throw refuse(`no live attached session serves control in ${control}`);
	if (live.length > 1)
		throw refuse(
			`multiple attached sessions serve control (${live
				.map((item) => item.attachment ?? "legacy")
				.sort()
				.join(", ")}); pass --attachment <id>`,
		);
	return live[0]!;
}

/** Send one control message to the named session, or to the sole live endpoint at `root`. */
export async function endoControlRequestV0(
	root: string,
	message: Message,
	options: { attachment?: string; timeoutMs?: number } = {},
): Promise<{ id: unknown; ok: boolean; result?: JsonValueV0; error?: string }> {
	const { path, identity } = await resolveControlEndpoint(root, options.attachment);
	return new Promise((done, fail) => {
		const socket = createConnection(path);
		let buffer = "";
		const timer = setTimeout(() => {
			socket.destroy();
			fail(new Error("the control endpoint did not answer in time"));
		}, options.timeoutMs ?? 120_000);
		socket.setEncoding("utf8");
		socket.on("error", (error) => {
			clearTimeout(timer);
			fail(error);
		});
		socket.once("end", () => {
			clearTimeout(timer);
			fail(new Error("the control endpoint closed before answering"));
		});
		socket.on("data", (chunk: string) => {
			buffer += chunk;
			const index = buffer.indexOf("\n");
			if (index === -1) return;
			clearTimeout(timer);
			socket.end();
			try {
				done(JSON.parse(buffer.slice(0, index)));
			} catch (error) {
				fail(error);
			}
		});
		socket.once("connect", () => {
			try {
				const current = stat(path);
				if (current === undefined || !sameFile(identity, current))
					throw new Error("the control endpoint changed before the request was sent");
				socket.write(`${JSON.stringify({ id: 1, ...message })}\n`);
			} catch (error) {
				clearTimeout(timer);
				socket.destroy();
				fail(error);
			}
		});
	});
}
