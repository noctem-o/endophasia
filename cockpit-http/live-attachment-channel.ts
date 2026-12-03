import type { Socket } from "node:net";
import {
	ENDO_LIVE_IPC_VERSION_V0,
	type EndoLiveIpcErrorV0,
	type EndoLiveIpcFrameV0,
	readEndoLiveIpcFrameV0,
} from "../protocol/live-attachment-ipc.ts";

type Frame = EndoLiveIpcFrameV0;
type Outgoing<T = Frame> = T extends Frame ? Omit<T, "version"> : never;
const FRAME_DEADLINE_MS = 3_000;

export class EndoLiveIpcChannelV0 {
	readonly #socket: Socket;
	#inboundLimit: number;
	readonly #outboundLimit: number;
	readonly #accept: (frame: Frame) => void;
	readonly #header = Buffer.alloc(4);
	readonly #closed = Promise.withResolvers<void>();
	#body: Buffer | null = null;
	#read = 0;
	#timer: ReturnType<typeof setTimeout> | null = null;
	#ending = false;

	constructor(socket: Socket, inboundLimit: number, outboundLimit: number, accept: (frame: Frame) => void) {
		this.#socket = socket;
		this.#inboundLimit = inboundLimit;
		this.#outboundLimit = outboundLimit;
		this.#accept = accept;
		socket.on("data", (chunk: Buffer) => this.#feed(chunk));
		socket.on("error", () => socket.destroy());
		socket.once("close", () => {
			this.#reset();
			this.#closed.resolve();
		});
	}

	get closed(): Promise<void> {
		return this.#closed.promise;
	}

	get active(): boolean {
		return !this.#ending && !this.#socket.destroyed && !this.#socket.readableEnded;
	}

	allowLargerFrames(limit: number): void {
		this.#inboundLimit = limit;
	}

	send(frame: Outgoing): boolean {
		if (!this.active) return false;
		const text = JSON.stringify({ version: ENDO_LIVE_IPC_VERSION_V0, ...frame });
		const bytes = Buffer.byteLength(text);
		if (bytes > this.#outboundLimit || this.#socket.writableLength + bytes > 2 * this.#outboundLimit) return false;
		const header = Buffer.alloc(4);
		header.writeUInt32BE(bytes);
		this.#socket.cork();
		this.#socket.write(header);
		this.#socket.write(text, "utf8");
		this.#socket.uncork();
		return true;
	}

	end(frame?: Outgoing): void {
		if (this.#ending) return;
		if (frame !== undefined && !this.send(frame)) {
			this.destroy();
			return;
		}
		this.#ending = true;
		this.#reset();
		this.#socket.setTimeout(250, () => this.#socket.destroy());
		this.#socket.end();
	}

	refuse(error: EndoLiveIpcErrorV0): void {
		this.end({ kind: "refused", error });
	}

	destroy(): void {
		this.#ending = true;
		this.#reset();
		this.#socket.destroy();
	}

	#reset(): void {
		if (this.#timer !== null) clearTimeout(this.#timer);
		this.#timer = null;
		this.#body = null;
		this.#read = 0;
	}

	#feed(chunk: Buffer): void {
		let offset = 0;
		while (offset < chunk.length && !this.#ending) {
			this.#timer ??= setTimeout(() => this.refuse("ipc-frame-invalid"), FRAME_DEADLINE_MS).unref();
			const buffer = this.#body ?? this.#header;
			const bytes = Math.min(chunk.length - offset, buffer.length - this.#read);
			chunk.copy(buffer, this.#read, offset, offset + bytes);
			offset += bytes;
			this.#read += bytes;
			if (this.#read < buffer.length) continue;
			if (this.#body === null) {
				const size = this.#header.readUInt32BE();
				if (size === 0 || size > this.#inboundLimit) {
					this.refuse(size === 0 ? "ipc-frame-invalid" : "ipc-frame-too-large");
					return;
				}
				this.#body = Buffer.allocUnsafe(size);
				this.#read = 0;
				continue;
			}
			this.#reset();
			try {
				const value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(buffer)) as unknown;
				const frame = readEndoLiveIpcFrameV0(value);
				if (typeof frame === "string") this.refuse(frame);
				else this.#accept(frame);
			} catch {
				this.refuse("ipc-frame-invalid");
			}
		}
	}
}
