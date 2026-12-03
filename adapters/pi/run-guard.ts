import { fileURLToPath } from "node:url";
import type { RpcConnectionV0, RpcEventV0 } from "../rpc-jsonl/rpc-connection.ts";
import { piRunGuardPrefixV0 } from "./run-guard-extension.ts";

const EPOCH = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
export const PI_GUARDED_STOP_CAPABILITY_V0 = "steering.stop-exact";

export const PI_RUN_GUARD_EXTENSION_V0 = fileURLToPath(
	new URL(`./run-guard-extension.${import.meta.url.endsWith(".ts") ? "ts" : "js"}`, import.meta.url),
);

interface GuardedRun {
	epoch: string;
	dialogId: string;
	used: boolean;
}

export class PiRunGuardV0 {
	readonly #connection: RpcConnectionV0;
	readonly #prefix: string;
	#ready = false;
	#staged: GuardedRun | null = null;
	#active: GuardedRun | null = null;
	#pending: { epoch: string; finish: (accepted: boolean) => void } | null = null;

	constructor(connection: RpcConnectionV0, nonce: string) {
		this.#connection = connection;
		this.#prefix = piRunGuardPrefixV0(nonce);
		connection.subscribe((event) => this.#observe(event));
		void connection.exited.then(() => {
			this.#ready = false;
			this.#active = null;
			this.#pending?.finish(false);
		});
	}

	get ready(): boolean {
		return this.#ready;
	}

	get target(): string | null {
		const active = this.#active;
		return this.#ready && active !== null && (this.#pending === null || this.#pending.epoch === active.epoch)
			? active.epoch
			: null;
	}

	#marker(event: RpcEventV0): string | null {
		if (event.type !== "extension_ui_request") return null;
		const { method, statusKey, title } = event.record;
		const key = method === "setStatus" ? statusKey : method === "input" ? title : null;
		return typeof key === "string" && key.startsWith(this.#prefix) ? key.slice(this.#prefix.length) : null;
	}

	owns(event: RpcEventV0): boolean {
		return this.#marker(event) !== null;
	}

	#observe(event: RpcEventV0): void {
		const marker = this.#marker(event);
		if (event.type === "agent_settled") {
			this.#active = this.#staged = null;
			this.#pending?.finish(false);
		} else if (event.type === "agent_start" && this.#active === null) {
			this.#active = this.#staged;
			this.#staged = null;
		} else if (marker === "ready" && event.record.method === "setStatus" && event.record.statusText === "v0") {
			this.#ready = true;
		} else if (marker === "retired" && event.record.method === "setStatus") {
			this.#ready = false;
			this.#active = this.#staged = null;
			this.#pending?.finish(false);
		} else if (marker?.startsWith("run:") && this.#ready && event.record.method === "input") {
			const epoch = marker.slice(4);
			const dialogId = event.record.id;
			if (EPOCH.test(epoch) && typeof dialogId === "string" && EPOCH.test(dialogId))
				this.#staged = { epoch, dialogId, used: false };
		} else if (marker === `ack:${this.#pending?.epoch}` && event.record.method === "setStatus") {
			this.#pending?.finish(event.record.statusText === "accepted");
		}
	}

	async stop(expectedTarget: string): Promise<void> {
		const run = this.#active;
		if (!this.#ready || run === null || run.epoch !== expectedTarget || run.used || this.#pending !== null)
			throw new Error("No writable native Pi guard for this run");
		run.used = true;
		const observed = new Promise<boolean>((resolve) => {
			const finish = (accepted: boolean) => {
				if (this.#pending?.finish !== finish) return;
				clearTimeout(timer);
				this.#pending = null;
				resolve(accepted);
			};
			const timer = setTimeout(() => finish(false), 3000);
			this.#pending = { epoch: run.epoch, finish };
			void this.#connection.answerExtensionUi(run.dialogId, { value: run.epoch }).catch(() => finish(false));
		});
		if (!(await observed)) throw new Error("The native Pi guard did not acknowledge an abort");
	}
}
