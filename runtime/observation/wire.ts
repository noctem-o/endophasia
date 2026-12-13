import {
	chmodSync,
	closeSync,
	constants,
	linkSync,
	lstatSync,
	mkdirSync,
	openSync,
	realpathSync,
	rmdirSync,
	type Stats,
	unlinkSync,
} from "node:fs";
import { createConnection, createServer, type Socket } from "node:net";
import { join } from "node:path";

function check(path: string, directory: boolean, previous?: Stats) {
	const s = lstatSync(path);
	if (
		process.platform !== "linux" ||
		Buffer.byteLength(path) > 107 ||
		realpathSync(path) !== path ||
		s.uid !== process.geteuid?.() ||
		(directory ? !s.isDirectory() : !s.isSocket()) ||
		(s.mode & 0o7777) !== (directory ? 0o700 : 0o600) ||
		(previous && (s.dev !== previous.dev || s.ino !== previous.ino))
	)
		throw Error("observation endpoint unavailable");
	return s;
}

export function endpoint(directory: string, folder: Stats) {
	check(directory, true, folder);
	const path = join(directory, "observe");
	if (Buffer.byteLength(path) > 107) throw Error("observation path too long");
	return path;
}

// Flat canonical string tuples only. The prefix includes the protocol version.
// Never retain a slice of a peer-provided chunk or allocate by a declared length.
export class Wire {
	readonly socket: Socket;
	readonly #buffer: Buffer;
	#used = 0;
	#length = 0;
	#partial: NodeJS.Timeout | undefined;
	#until = 0;
	#assembleBy = 0;
	#deadline: NodeJS.Timeout | undefined;
	#start = performance.now();
	#frames = 0;
	#closed = false;
	onClose = () => {};
	receive: (frame: string[]) => void = () => this.close();
	constructor(socket: Socket, limit: number) {
		this.socket = socket;
		this.#buffer = Buffer.alloc(limit + 3);
		this.deadline(2000);
		socket
			.on("error", () => this.close())
			.on("close", () => this.close())
			.on("end", () => this.close());
		socket.on("data", (chunk: Buffer) => {
			try {
				if (this.closed || performance.now() >= this.#until) return this.close();
				if (!this.#used) {
					this.#assembleBy = performance.now() + 2000;
					this.#partial = setTimeout(() => this.close(), 2000);
				} else if (performance.now() >= this.#assembleBy) return this.close();
				if (chunk.length + this.#used > this.#buffer.length) return this.close();
				chunk.copy(this.#buffer, this.#used);
				this.#used += chunk.length;
				if (this.#used < 3) return;
				if (this.#buffer[0] !== 1) return this.close();
				this.#length = this.#buffer.readUInt16BE(1) + 3;
				if (this.#length > this.#buffer.length || this.#used > this.#length) return this.close();
				if (this.#used < this.#length) return;
				clearTimeout(this.#partial);
				this.#used = 0;
				if (performance.now() - this.#start >= 1000) {
					this.#start = performance.now();
					this.#frames = 0;
				}
				if (++this.#frames > 12) return this.close();
				const bytes = this.#buffer.subarray(3, this.#length);
				const frame: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
				if (
					!Array.isArray(frame) ||
					frame.length > 18 ||
					!frame.every((v) => typeof v === "string") ||
					!bytes.equals(Buffer.from(JSON.stringify(frame)))
				)
					return this.close();
				this.receive(frame);
			} catch {
				this.close();
			}
		});
	}
	get closed() {
		return this.#closed || this.socket.destroyed;
	}
	deadline(ms?: number) {
		clearTimeout(this.#deadline);
		this.#until = ms === undefined ? Infinity : performance.now() + ms;
		if (ms !== undefined) this.#deadline = setTimeout(() => this.close(), ms);
	}
	send(...frame: string[]) {
		const body = Buffer.from(JSON.stringify(frame));
		if (
			this.closed ||
			performance.now() >= this.#until ||
			this.socket.writableLength ||
			body.length > (this.#buffer.length === 4099 ? 1024 : 4096)
		) {
			this.close();
			return false;
		}
		const header = Buffer.alloc(3);
		header[0] = 1;
		header.writeUInt16BE(body.length, 1);
		try {
			if (this.socket.write(Buffer.concat([header, body]))) return true;
		} catch {}
		this.close();
		return false;
	}
	close() {
		if (this.#closed) return;
		this.#closed = true;
		clearTimeout(this.#partial);
		clearTimeout(this.#deadline);
		this.socket.destroy();
		this.onClose();
	}
}

export function dial(directory: string, folder: Stats, expected: Stats, start: (wire: Wire) => void) {
	const path = endpoint(directory, folder);
	check(path, false, expected);
	const socket = createConnection(path);
	const wire = new Wire(socket, 1024);
	socket.once("connect", () => {
		try {
			check(endpoint(directory, folder), false, expected);
			if (!wire.closed) start(wire);
		} catch {
			wire.close();
		}
	});
	return wire;
}

export function socketIdentity(directory: string, folder: Stats) {
	return check(endpoint(directory, folder), false);
}

export async function listen(directory: string, folder: Stats, accept: (wire: Wire) => void) {
	const path = endpoint(directory, folder);
	const staging = join(directory, ".obs");
	mkdirSync(staging, { mode: 0o700 });
	const fd = openSync(staging, constants.O_DIRECTORY | constants.O_NOFOLLOW | constants.O_RDONLY);
	// libuv unlinks its bind pathname on close. Bind relative to a pinned
	// staging directory, then remove that directory before accepting any peers.
	const bound = `/proc/self/fd/${fd}/s`;
	let identity: Stats | undefined;
	const sockets = new Set<Wire>();
	const server = createServer((socket) => {
		try {
			if (!identity || sockets.size >= 20) return void socket.destroy();
			check(endpoint(directory, folder), false, identity);
			const wire = new Wire(socket, 4096);
			sockets.add(wire);
			socket.once("close", () => sockets.delete(wire));
			accept(wire);
		} catch {
			socket.destroy();
		}
	});
	server.maxConnections = 20;
	let closing: Promise<void> | undefined;
	const close = () => {
		closing ??= (async () => {
			for (const wire of sockets) wire.close();
			if (server.listening) await new Promise<void>((resolve) => server.close(() => resolve()));
			closeSync(fd);
			try {
				if (identity) {
					check(endpoint(directory, folder), false, identity);
					unlinkSync(path);
				}
			} catch {
				/* Leave any replacement alone. */
			}
		})();
		return closing;
	};
	try {
		await new Promise<void>((resolve, reject) => {
			server.once("error", reject);
			server.listen(bound, resolve);
		});
		server.on("error", () => void close());
		chmodSync(bound, 0o600);
		const own = lstatSync(bound);
		linkSync(bound, path);
		identity = check(path, false, own);
		unlinkSync(bound);
		rmdirSync(staging);
		return close;
	} catch (error) {
		await close();
		throw error;
	}
}
