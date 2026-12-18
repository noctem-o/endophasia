import { randomBytes } from "node:crypto";
import { isWellFormedKindV0 } from "../protocol/identity.ts";
import {
	ENDO_LIVE_ATTACHMENT_OPERATIONS_V0,
	ENDO_LIVE_ATTACHMENT_REFUSALS_V0,
	ENDO_LIVE_ATTACHMENT_SELECTOR_V0,
	ENDO_LIVE_ATTACHMENTS_SCHEMA_V0,
	ENDO_LIVE_MODEL_NAME_V0,
	type EndoLiveAttachmentHarnessV0,
	type EndoLiveAttachmentRecordingV0,
	type EndoLiveAttachmentSelectorV0,
	type EndoLiveAttachmentsV0,
	type EndoLiveAttachmentV0,
	endoLiveAttachmentRequestClassV0,
	endoScopedInterventionRefusalV0,
} from "../protocol/live-attachments.ts";
import type {
	EndoCockpitWorkbenchReplyV0,
	EndoCockpitWorkbenchRequestV0,
	EndoCockpitWorkbenchV0,
} from "../protocol/workbench-http.ts";

const LIMIT = 16;
const MAX_GENERATIONS = 4096;
const MAX_PENDING = 4;
export const ENDO_LIVE_ATTACHMENT_MAX_REPLY_BYTES_V0 = 16 * 1024 * 1024;
const PROBE: EndoCockpitWorkbenchRequestV0 = { method: "GET", route: ["status"], query: "", grant: null, body: null };
const WORKBENCH_SCHEMA = "endo.workbench-status.v0";
const TARGET = /^[a-f0-9]{64}$/;
const NO_CAPABILITIES = { prompt: null, attempt: null, steer: null, queue: null, stop: null };

export interface EndoLiveAttachmentRegistrationV0 {
	readonly attachmentId: string;
	readonly launchId: string;
	readonly harness: EndoLiveAttachmentHarnessV0;
	readonly displayLabel?: string;
	readonly model?: string | null;
	readonly recording?: EndoLiveAttachmentRecordingV0;
	readonly broker: EndoCockpitWorkbenchV0;
}

type Entry = {
	readonly row: EndoLiveAttachmentV0;
	readonly launchId: string;
	readonly broker: EndoCockpitWorkbenchV0;
	readonly ended: AbortController;
	pending: number;
};

type Outcome<T> = { kind: "ok"; value: T } | { kind: "busy" | "stopped" | "fault" };
type Refusal = keyof typeof ENDO_LIVE_ATTACHMENT_REFUSALS_V0;
const refuse = (error: Refusal): EndoCockpitWorkbenchReplyV0 => ({
	status: ENDO_LIVE_ATTACHMENT_REFUSALS_V0[error],
	body: { error },
});

function record(value: unknown): Record<string, unknown> | null {
	return typeof value === "object" && value !== null && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: null;
}

function statusOf(entry: Entry, answer: EndoCockpitWorkbenchReplyV0): Record<string, unknown> | null {
	const status = record(answer.body);
	return answer.status === 200 &&
		status?.schemaVersion === WORKBENCH_SCHEMA &&
		status.launchId === entry.launchId &&
		status.attachment === entry.row.attachmentId &&
		status.harness === entry.row.harness &&
		(status.connection === "connected" || status.connection === "disconnected")
		? status
		: null;
}

export class EndoLiveAttachmentRegistryV0 {
	readonly #live = new Map<string, Entry>();
	readonly #retired = new Map<string, EndoLiveAttachmentV0>();
	readonly #usedLaunches = new Set<string>();
	readonly #now: () => number;
	readonly #timeoutMs: number;
	#generation = 0;

	constructor(options: { now?: () => number; timeoutMs?: number } = {}) {
		this.#now = options.now ?? Date.now;
		this.#timeoutMs = options.timeoutMs ?? 5_000;
		if (!Number.isInteger(this.#timeoutMs) || this.#timeoutMs <= 0 || this.#timeoutMs > 10_000)
			throw new TypeError("invalid attachment request deadline");
	}

	register(input: EndoLiveAttachmentRegistrationV0):
		| {
				ok: true;
				selector: EndoLiveAttachmentSelectorV0;
				deregister(reason?: "closed" | "unavailable"): void;
		  }
		| {
				ok: false;
				error: "invalid-registration" | "duplicate-registration" | "stale-registration" | "registration-limit";
		  } {
		const { attachmentId, launchId, harness, model, broker, recording } = input;
		const displayLabel = input.displayLabel ?? attachmentId;
		if (
			!isWellFormedKindV0(attachmentId) ||
			!/^[a-f0-9]{16}$/.test(launchId) ||
			(harness !== "pi" && harness !== "codex" && harness !== "acp") ||
			!ENDO_LIVE_MODEL_NAME_V0.test(displayLabel) ||
			(model != null && !ENDO_LIVE_MODEL_NAME_V0.test(model)) ||
			(recording !== undefined &&
				recording !== "available" &&
				recording !== "unavailable" &&
				recording !== "unknown")
		)
			return { ok: false, error: "invalid-registration" };
		for (const row of this.#live.values()) {
			if (row.row.attachmentId === attachmentId || row.launchId === launchId || row.broker === broker)
				return { ok: false, error: "duplicate-registration" };
		}
		if (this.#usedLaunches.has(launchId)) return { ok: false, error: "stale-registration" };
		if (this.#live.size >= LIMIT || this.#generation >= MAX_GENERATIONS)
			return { ok: false, error: "registration-limit" };
		const selector: EndoLiveAttachmentSelectorV0 = `a1-${randomBytes(16).toString("hex")}-${(++this.#generation).toString(16).padStart(8, "0")}`;
		const entry: Entry = {
			row: {
				attachmentId,
				selector,
				harness,
				model: model ?? null,
				displayLabel,
				recording: recording ?? "unknown",
				broker: "unavailable",
				lifecycle: "unknown",
				capabilities: NO_CAPABILITIES,
				sampledAt: null,
				evidence: "registration-only",
			},
			launchId,
			broker,
			ended: new AbortController(),
			pending: 0,
		};
		this.#live.set(selector, entry);
		this.#usedLaunches.add(launchId);
		return {
			ok: true,
			selector,
			deregister: (reason = "closed") => {
				if (entry.ended.signal.aborted) return;
				this.#live.delete(selector);
				entry.ended.abort();
				this.#retired.set(selector, {
					...entry.row,
					broker: reason,
					lifecycle: reason === "closed" ? "closed" : "unknown",
					sampledAt: new Date(this.#now()).toISOString(),
				});
				if (this.#retired.size > LIMIT) this.#retired.delete(this.#retired.keys().next().value!);
			},
		};
	}

	async #run<T>(entry: Entry, client: AbortSignal, work: (signal: AbortSignal) => Promise<T>): Promise<Outcome<T>> {
		if (entry.pending >= MAX_PENDING) return { kind: "busy" };
		const deadline = new AbortController();
		const signal = AbortSignal.any([client, entry.ended.signal, deadline.signal]);
		if (signal.aborted) return { kind: "stopped" };
		const timer = setTimeout(() => deadline.abort(), this.#timeoutMs);
		timer.unref();
		entry.pending += 1;
		const task = Promise.resolve().then(async (): Promise<Outcome<T>> => {
			try {
				if (signal.aborted) return { kind: "stopped" };
				return { kind: "ok", value: await work(signal) };
			} catch {
				return { kind: "fault" };
			} finally {
				entry.pending -= 1;
			}
		});
		let stop: () => void;
		return new Promise<Outcome<T>>((resolve) => {
			stop = () => resolve({ kind: "stopped" });
			signal.addEventListener("abort", stop, { once: true });
			void task.then(resolve);
		}).finally(() => {
			clearTimeout(timer);
			signal.removeEventListener("abort", stop);
		});
	}

	async discover(signal: AbortSignal): Promise<EndoLiveAttachmentsV0> {
		const live = [...this.#live.values()];
		const retired = [...this.#retired.values()];
		const sampled = await Promise.all(
			live.map(async (entry): Promise<EndoLiveAttachmentV0> => {
				const outcome = await this.#run(entry, signal, () => entry.broker.handle({ ...PROBE, route: ["status"] }));
				const gone = this.#retired.get(entry.row.selector);
				if (gone !== undefined) return gone;
				const sampledAt = new Date(this.#now()).toISOString();
				const status = outcome.kind === "ok" ? statusOf(entry, outcome.value) : null;
				if (status === null) return { ...entry.row, sampledAt, evidence: "unavailable" };
				const offers = record(status.offers);
				const capabilities = { ...NO_CAPABILITIES } as Record<keyof typeof NO_CAPABILITIES, boolean | null>;
				for (const operation of ENDO_LIVE_ATTACHMENT_OPERATIONS_V0) {
					const offered = record(offers?.[operation])?.offered;
					if (typeof offered === "boolean") capabilities[operation] = offered;
				}
				const connected = status.connection === "connected";
				const native = entry.row.harness === "pi" ? null : record(status[entry.row.harness]);
				const effectiveModel = native?.model;
				const model =
					!connected || native === null || !Object.hasOwn(native, "model")
						? entry.row.model
						: typeof effectiveModel === "string" && ENDO_LIVE_MODEL_NAME_V0.test(effectiveModel)
							? effectiveModel
							: null;
				const awaiting = record(status.command)?.state === "awaiting-approval";
				return {
					...entry.row,
					model,
					broker: connected ? "available" : "unavailable",
					lifecycle: !connected
						? "unknown"
						: awaiting
							? "awaiting-terminal-approval"
							: status.run === "active"
								? "working"
								: status.run === "idle"
									? "idle"
									: "unknown",
					capabilities: connected ? capabilities : NO_CAPABILITIES,
					sampledAt,
					evidence: "broker-observed",
				};
			}),
		);
		return {
			schemaVersion: ENDO_LIVE_ATTACHMENTS_SCHEMA_V0,
			sampling: "independent",
			attachments: [...sampled, ...retired],
		};
	}

	async dispatch(
		selector: string,
		request: EndoCockpitWorkbenchRequestV0,
		signal: AbortSignal,
	): Promise<EndoCockpitWorkbenchReplyV0> {
		if (!ENDO_LIVE_ATTACHMENT_SELECTOR_V0.test(selector)) return refuse("invalid-selector");
		const entry = this.#live.get(selector);
		if (entry === undefined) return refuse(this.#retired.has(selector) ? "attachment-gone" : "attachment-not-found");
		const kind = endoLiveAttachmentRequestClassV0(request.method, request.route, request.query);
		if (kind === "bad-request" || kind === "not-found")
			return { status: kind === "bad-request" ? 400 : 404, body: { error: kind } };
		if (kind === "mutation" && (typeof request.target !== "string" || !TARGET.test(request.target)))
			return refuse("stale-target");
		if (
			request.method === "POST" &&
			request.route.join("/") === "prompt/propose" &&
			(typeof request.promptTarget !== "string" || !TARGET.test(request.promptTarget))
		)
			return refuse("stale-prompt-target");
		const interventionRefusal = endoScopedInterventionRefusalV0(request);
		if (interventionRefusal !== null) return refuse(interventionRefusal);
		let dispatched = false;
		const outcome = await this.#run(entry, signal, async (pending) => {
			const status = statusOf(entry, await entry.broker.handle({ ...PROBE, route: ["status"] }));
			if (pending.aborted || status === null) return refuse("attachment-unavailable");
			if (kind !== "read" && status.connection !== "connected") return refuse("attachment-unavailable");
			if (kind === "mutation" && request.target !== status.target) return refuse("stale-target");
			dispatched = true;
			return entry.broker.handle(request);
		});
		if (outcome.kind === "ok" && !signal.aborted && !entry.ended.signal.aborted) return outcome.value;
		if (outcome.kind === "busy") return refuse("attachment-busy");
		if (dispatched && request.method === "POST") return refuse("attachment-outcome-unknown");
		return refuse(entry.ended.signal.aborted ? "attachment-gone" : "attachment-unavailable");
	}
}
