// Memory-only live transcript for an ACP v1 session (`endo.workbench-transcript.v3`).
//
// Durable ACP events (`adapters/acp/client.ts` + `translate.ts`) intentionally omit conversational text, thought text,
// tool titles/content, plan text, and permission labels. A paired DEVELOP Studio workbench needs the live conversation,
// so this module maintains a separate, private, bounded, memory-only projection from validated ACP live updates.
// It is NEVER persisted to disk, durable event logs, exports, or error messages, is served only to a paired operator,
// and is cleared immediately when the session disconnects, detaches, or is disposed.
//
// Semantics:
// - `agent_message_chunk` and `agent_thought_chunk` update a single bounded `open` snapshot during an open turn, then
//   finalize into one completed `message` item with `from` pointing at that snapshot when the turn settles.
// - Thought chunks are ALWAYS marked with `provenance: "reasoning-summary"` (runtime-provided reasoning, never asserted
//   to be complete raw internal chain-of-thought).
// - Unsupported content block types (`image`, `audio`, `resource`, `resource_link`) render honestly as short bounded
//   placeholders rather than being silently dropped or fabricated.
// - `tool_call` and `tool_call_update` correlate by `toolCallId` into `PrivateActivity` (`kind: "tool"`, `source: "acp-live"`).
// - `plan` updates render as `PrivateActivity` (`kind: "activity"`, `name: "plan"`).
// - All untrusted runtime strings are bounded and sanitized before display.

import { createHash } from "node:crypto";
import type { EndoDevelopAdapterDescriptorV0 } from "../../protocol/develop-adapter.ts";
import {
	LIVE_TRANSCRIPT_MAX_BYTES_V0,
	LIVE_TRANSCRIPT_MAX_ITEMS_V0,
	LIVE_TRANSCRIPT_MAX_MESSAGE_BYTES_V0,
	LIVE_TRANSCRIPT_MAX_PARTS_V1,
	LIVE_TRANSCRIPT_MAX_REASONING_BLOCK_BYTES_V1,
	LIVE_TRANSCRIPT_MAX_REASONING_MESSAGE_BYTES_V1,
	LIVE_TRANSCRIPT_PAGE_BYTES_V1,
	LIVE_TRANSCRIPT_PAGE_V0,
	LIVE_TRANSCRIPT_SCHEMA_V3,
	type LiveTranscriptReasoningV1,
} from "../../protocol/live-transcript.ts";
import type {
	ActivityCategory,
	ActivityDescriptor,
	ActivityField,
	DescriptorBasis,
	PrivateActivity,
} from "../../protocol/private-activity.ts";

export {
	LIVE_TRANSCRIPT_MAX_BYTES_V0,
	LIVE_TRANSCRIPT_MAX_ITEMS_V0,
	LIVE_TRANSCRIPT_MAX_MESSAGE_BYTES_V0,
	LIVE_TRANSCRIPT_MAX_PARTS_V1,
	LIVE_TRANSCRIPT_MAX_REASONING_BLOCK_BYTES_V1,
	LIVE_TRANSCRIPT_MAX_REASONING_MESSAGE_BYTES_V1,
	LIVE_TRANSCRIPT_PAGE_BYTES_V1,
	LIVE_TRANSCRIPT_PAGE_V0,
	LIVE_TRANSCRIPT_SCHEMA_V3,
};

export type AcpTranscriptPartV1 =
	| { kind: "text"; text: string; truncated: boolean }
	| {
			kind: "reasoning";
			state: "supplied" | "withheld" | "empty";
			provenance?: "raw-thinking" | "reasoning-summary";
			text: string;
			truncated: boolean;
			bytes: number;
	  };

export type AcpTranscriptItemV0 =
	| {
			seq: number;
			kind: "message";
			role: "user" | "assistant";
			parts: AcpTranscriptPartV1[];
			truncated: boolean;
			partsDropped: number;
			stopReason: string | null;
			from: number | null;
	  }
	| PrivateActivity
	| { seq: number; kind: "run"; state: "started" | "ended" };

export interface AcpTranscriptOpenV1 {
	id: number;
	afterSeq: number;
	parts: AcpTranscriptPartV1[];
}

export interface AcpTranscriptViewV0 {
	items: AcpTranscriptItemV0[];
	descriptor: ActivityDescriptor;
	watermark: number;
	firstSeq: number;
	evicted: number;
	more: boolean;
	open: AcpTranscriptOpenV1 | null;
	reasoning: LiveTranscriptReasoningV1;
}

const bytes = (text: string): number => Buffer.byteLength(text, "utf8");

function cut(text: string, limit: number): { text: string; truncated: boolean } {
	if (limit <= 0) return { text: "", truncated: text.length > 0 };
	if (text.length * 3 <= limit) return { text, truncated: false };
	const encoded = Buffer.from(text, "utf8");
	if (encoded.length <= limit) return { text, truncated: false };
	let end = limit;
	while (end > 0 && (encoded[end]! & 0xc0) === 0x80) end -= 1;
	return { text: encoded.subarray(0, end).toString("utf8"), truncated: true };
}

const partBytes = (part: AcpTranscriptPartV1): number => (part.text.length === 0 ? 0 : bytes(part.text));
const itemBytes = (item: AcpTranscriptItemV0): number =>
	item.kind === "message"
		? item.parts.reduce((sum, part) => sum + partBytes(part), 0)
		: item.kind === "run"
			? 0
			: bytes(JSON.stringify(item));

const SAFE_NAME = /^[a-zA-Z][a-zA-Z0-9_.-]{0,127}$/;
const SAFE_REF = /^[a-zA-Z0-9_.:|-]{1,128}$/;
const UNSAFE_CHARS = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g;

const MAX_ACTIVITY_FIELD_BYTES = 256;

function sanitizeShort(value: string, max: number): string {
	return value.replace(UNSAFE_CHARS, " ").trim().slice(0, max);
}

/** Sanitize and bound a private-activity field text by UTF-8 bytes (guarantees <= 256 bytes and <= 256 UTF-16 units, within the 512-byte wire gate). */
function sanitizeActivityField(value: string, maxBytes = MAX_ACTIVITY_FIELD_BYTES): string {
	return cut(value.replace(UNSAFE_CHARS, " ").trim(), maxBytes).text.trimEnd();
}

function safeActivityName(raw: string | null | undefined, fallback = "tool"): string {
	if (typeof raw !== "string") return fallback;
	const cleaned = sanitizeShort(raw, 128);
	if (SAFE_NAME.test(cleaned)) return cleaned;
	const normalized = cleaned.replace(/[^a-zA-Z0-9_.-]+/g, "_").replace(/^[^a-zA-Z]+/, "");
	if (normalized.length > 0 && SAFE_NAME.test(normalized)) return normalized;
	return cleaned.length === 0 ? "name unavailable" : "name withheld";
}

function safeRef(raw: string | null | undefined): string | null {
	if (typeof raw !== "string" || raw.length === 0) return null;
	if (SAFE_REF.test(raw)) return raw;
	// Encode valid opaque ACP IDs outside SAFE_REF (e.g. `call/1`, spaces, >128 chars) into a deterministic wire-safe ref
	// so native call identity and Studio occurrence folding are preserved.
	return `acp-ref:${createHash("sha256").update(raw).digest("hex").slice(0, 48)}`;
}

function mapToolCategory(kind: unknown): ActivityCategory {
	switch (kind) {
		case "execute":
			return "command";
		case "read":
			return "file-read";
		case "edit":
		case "delete":
		case "move":
			return "file-change";
		case "search":
		case "fetch":
			return "retrieval";
		default:
			return "other";
	}
}

function mapToolStatus(status: unknown): "requested" | "running" | "completed" | "failed" | "unknown" {
	switch (status) {
		case "pending":
			return "requested";
		case "in_progress":
			return "running";
		case "completed":
			return "completed";
		case "failed":
			return "failed";
		default:
			return "unknown";
	}
}

function extractChunkText(content: unknown): string {
	if (content === null || typeof content !== "object") return "";
	const rec = content as Record<string, unknown>;
	if (rec.type === "text" && typeof rec.text === "string") return rec.text;
	if (typeof rec.type === "string" && rec.type.length > 0) {
		return `[unsupported content: ${sanitizeShort(rec.type, 32)}]`;
	}
	return "[unsupported content]";
}

function standingToBasis(standing: string | undefined): DescriptorBasis {
	if (standing === "admitted" || standing === "admitted-partial") return "assessed";
	if (standing === "unsupported" || standing === "unavailable") return "unavailable";
	return "unknown";
}

interface OpenBlock {
	readonly kind: "text" | "reasoning";
	text: string;
	received: number;
	kept: number;
	truncated: boolean;
}

type DistributiveOmit<T, K extends keyof never> = T extends unknown ? Omit<T, K> : never;

export class AcpLiveTranscriptV0 {
	readonly #describe: (() => EndoDevelopAdapterDescriptorV0) | undefined;
	#items: AcpTranscriptItemV0[] = [];
	#bytes = 0;
	#seq = 0;
	#evicted = 0;
	#firstSeq = 1;
	#cleared = false;
	#runOpen = false;
	#turnCount = 0;
	#turn: number | null = null;
	#sawToolStart = false;
	#sawToolEnd = false;
	#sawPermission = false;
	#pendingLocalUserPrompt: string | null = null;
	readonly #toolInfo = new Map<string, { name: string; category: ActivityCategory }>();
	readonly #pending = new Map<
		string,
		{ kind: PrivateActivity["kind"]; occurrence: number; status: "requested" | "running" } | null
	>();
	#overflow = false;
	#open: {
		id: number;
		afterSeq: number;
		blocks: OpenBlock[];
		lastKind: "text" | "reasoning" | null;
		partsDropped: number;
	} | null = null;
	#openIds = 0;

	constructor(describe?: () => EndoDevelopAdapterDescriptorV0) {
		this.#describe = describe;
	}

	/** Record an operator-dispatched prompt immediately when sent, before the agent streams back. */
	pushUserPrompt(message: string): void {
		if (this.#cleared) return;
		const shown = cut(message, LIVE_TRANSCRIPT_MAX_MESSAGE_BYTES_V0);
		this.#pendingLocalUserPrompt = shown.text;
		this.#add({
			kind: "message",
			role: "user",
			parts: [{ kind: "text", text: shown.text, truncated: shown.truncated }],
			truncated: shown.truncated,
			partsDropped: 0,
			stopReason: null,
			from: null,
		});
	}

	/** Mark the start of an active prompt turn. */
	pushRunStarted(): void {
		if (this.#cleared) return;
		this.#turnCount += 1;
		this.#turn = this.#turnCount;
		this.#pending.clear();
		this.#toolInfo.clear();
		this.#overflow = false;
		this.#open = null;
		if (!this.#runOpen) {
			this.#runOpen = true;
			this.#add({ kind: "run", state: "started" });
		}
	}

	/** Finalize any open streamed assistant message/thought blocks and mark the run ended. */
	pushRunEnded(stopReason: string | null): void {
		if (this.#cleared) return;
		this.#flushOpen(stopReason);
		this.#turn = null;
		this.#pending.clear();
		this.#toolInfo.clear();
		this.#pendingLocalUserPrompt = null;
		this.#overflow = false;
		if (this.#runOpen) {
			this.#runOpen = false;
			this.#add({ kind: "run", state: "ended" });
		}
	}

	/** Apply a streaming assistant text chunk (`agent_message_chunk`). */
	pushAgentMessageChunk(content: unknown): void {
		if (this.#cleared || !this.#runOpen) return;
		const chunk = extractChunkText(content);
		if (chunk.length === 0) return;
		this.#appendOpenBlock("text", chunk);
	}

	/** Apply a streaming runtime-provided thought chunk (`agent_thought_chunk`). */
	pushAgentThoughtChunk(content: unknown): void {
		if (this.#cleared || !this.#runOpen) return;
		const chunk = extractChunkText(content);
		if (chunk.length === 0) return;
		this.#appendOpenBlock("reasoning", chunk);
	}

	/** Apply a `user_message_chunk` (attributed user text when the agent emits one). */
	pushUserMessageChunk(content: unknown): void {
		if (this.#cleared) return;
		const chunk = extractChunkText(content);
		if (chunk.length === 0) return;
		const shown = cut(chunk, LIVE_TRANSCRIPT_MAX_MESSAGE_BYTES_V0);
		// Avoid duplicating a user prompt we already recorded locally for this turn (even after `run: started` was pushed).
		if (this.#pendingLocalUserPrompt !== null && shown.text === this.#pendingLocalUserPrompt) {
			this.#pendingLocalUserPrompt = null;
			return;
		}
		this.#add({
			kind: "message",
			role: "user",
			parts: [{ kind: "text", text: shown.text, truncated: shown.truncated }],
			truncated: shown.truncated,
			partsDropped: 0,
			stopReason: null,
			from: null,
		});
	}

	/** Apply a validated `tool_call` or `tool_call_update` update into PrivateActivity. */
	pushToolUpdate(variant: "tool_call" | "tool_call_update", update: Readonly<Record<string, unknown>>): void {
		if (this.#cleared || !this.#runOpen) return;
		const hasStatus = update.status !== undefined && update.status !== null;
		if (variant === "tool_call_update" && !hasStatus) {
			// Status-less `tool_call_update` patches (title/location/content only) preserve prior status and
			// must never fabricate a new `running` occurrence (especially for already-settled tools).
			return;
		}
		const callId = safeRef(typeof update.toolCallId === "string" ? update.toolCallId : null);
		const priorInfo = callId !== null ? this.#toolInfo.get(callId) : undefined;
		const status = hasStatus ? mapToolStatus(update.status) : "requested";
		const preservePrior = priorInfo !== undefined && status !== "requested";
		const rawName =
			typeof update.name === "string"
				? update.name
				: typeof update.kind === "string"
					? update.kind
					: typeof update.title === "string"
						? update.title
						: undefined;
		const name = preservePrior ? priorInfo.name : safeActivityName(rawName, "tool");
		const category = preservePrior
			? priorInfo.category
			: update.kind !== undefined
				? mapToolCategory(update.kind)
				: "other";
		const isOpen = status === "requested" || status === "running";
		if (callId !== null) {
			if (isOpen) {
				this.#rememberToolInfo(callId, { name, category });
			} else {
				this.#toolInfo.delete(callId);
			}
		}
		if (isOpen) this.#sawToolStart = true;
		else this.#sawToolEnd = true;

		const occurrence = this.#correlate("tool", callId, name, status);
		if (occurrence === null) return;
		const fields: ActivityField[] = [];
		const locations = Array.isArray(update.locations) ? update.locations : [];
		const firstLoc =
			locations.length > 0 && locations[0] !== null && typeof locations[0] === "object"
				? (locations[0] as Record<string, unknown>).path
				: undefined;
		if (typeof firstLoc === "string" && firstLoc.length > 0) {
			const safePath = sanitizeActivityField(firstLoc);
			if (safePath.length > 0) fields.push({ label: "Path", state: "reported", text: safePath });
		} else if (typeof update.title === "string" && update.title.length > 0 && category === "command") {
			const safeCmd = sanitizeActivityField(update.title);
			if (safeCmd.length > 0) fields.push({ label: "Command", state: "reported", text: safeCmd });
		}
		this.#add({
			kind: "tool",
			source: "acp-live",
			turn: this.#turn,
			category,
			occurrence,
			callId,
			name,
			status,
			fields,
		});
	}

	/** Apply a validated `plan` update as structured activity. */
	pushPlanUpdate(update: Readonly<Record<string, unknown>>): void {
		if (this.#cleared || !this.#runOpen) return;
		const entries = Array.isArray(update.entries) ? update.entries : [];
		if (entries.length === 0) return;
		const occurrence = this.#seq + 1;
		this.#add({
			kind: "activity",
			source: "acp-live",
			turn: this.#turn,
			category: "other",
			occurrence,
			name: "plan",
			nativeRef: null,
			status: "reported",
			fields: [],
		});
	}

	/** Note that a native ACP permission request was observed during this connection. */
	notePermissionObserved(): void {
		this.#sawPermission = true;
	}

	#appendOpenBlock(kind: "text" | "reasoning", chunk: string): void {
		if (this.#open === null) {
			this.#openIds += 1;
			this.#open = { id: this.#openIds, afterSeq: this.#seq, blocks: [], lastKind: null, partsDropped: 0 };
		}
		if (this.#open.partsDropped > 0) {
			if (this.#open.lastKind !== kind) {
				this.#open.partsDropped += 1;
				this.#open.lastKind = kind;
			}
			return;
		}
		let block = this.#open.blocks[this.#open.blocks.length - 1];
		if (block === undefined || block.kind !== kind) {
			if (this.#open.blocks.length >= LIVE_TRANSCRIPT_MAX_PARTS_V1) {
				this.#open.partsDropped += 1;
				this.#open.lastKind = kind;
				return;
			}
			block = { kind, text: "", received: 0, kept: 0, truncated: false };
			this.#open.blocks.push(block);
			this.#open.lastKind = kind;
		}
		const limit =
			kind === "text" ? LIVE_TRANSCRIPT_MAX_MESSAGE_BYTES_V0 : LIVE_TRANSCRIPT_MAX_REASONING_BLOCK_BYTES_V1;
		const size = bytes(chunk);
		block.received += size;
		if (block.truncated) return;
		const shown = cut(chunk, limit - block.kept);
		block.text += shown.text;
		block.kept += shown.truncated ? bytes(shown.text) : size;
		block.truncated = shown.truncated;
	}

	#flushOpen(stopReason: string | null): void {
		const open = this.#open;
		this.#open = null;
		if (open === null || open.blocks.length === 0) return;
		const view = this.#materializeParts(open.blocks);
		if (view.parts.length === 0) return;
		this.#add({
			kind: "message",
			role: "assistant",
			parts: view.parts,
			truncated: view.truncated || open.partsDropped > 0,
			partsDropped: open.partsDropped,
			stopReason: stopReason === null ? null : sanitizeShort(stopReason, 32) || null,
			from: open.id,
		});
	}

	#materializeParts(blocks: readonly OpenBlock[]): { parts: AcpTranscriptPartV1[]; truncated: boolean } {
		let textLeft = LIVE_TRANSCRIPT_MAX_MESSAGE_BYTES_V0;
		let reasoningLeft = LIVE_TRANSCRIPT_MAX_REASONING_MESSAGE_BYTES_V1;
		let anyTruncated = false;
		const parts: AcpTranscriptPartV1[] = [];
		for (const block of blocks) {
			if (block.kind === "text") {
				const shown = cut(block.text, textLeft);
				textLeft -= bytes(shown.text);
				const truncated = block.truncated || shown.truncated;
				if (truncated) anyTruncated = true;
				parts.push({ kind: "text", text: shown.text, truncated });
			} else {
				const shown = cut(block.text, reasoningLeft);
				reasoningLeft -= bytes(shown.text);
				const truncated = block.truncated || shown.truncated;
				if (truncated) anyTruncated = true;
				parts.push({
					kind: "reasoning",
					state: block.received === 0 ? "empty" : "supplied",
					// Always labelled as runtime-provided reasoning summary, never asserted to be complete internal reasoning.
					...(block.received === 0 ? {} : { provenance: "reasoning-summary" as const }),
					text: shown.text,
					truncated,
					bytes: block.received,
				});
			}
		}
		return { parts, truncated: anyTruncated };
	}

	#rememberToolInfo(callId: string, info: { name: string; category: ActivityCategory }): void {
		if (this.#toolInfo.has(callId)) {
			this.#toolInfo.delete(callId);
		} else if (this.#toolInfo.size >= LIVE_TRANSCRIPT_MAX_ITEMS_V0) {
			const oldest = this.#toolInfo.keys().next().value;
			if (oldest !== undefined) this.#toolInfo.delete(oldest);
		}
		this.#toolInfo.set(callId, info);
	}

	/** Current bounded size of the auxiliary open-tool metadata cache (exposed for regression verification). */
	get toolInfoCacheSize(): number {
		return this.#toolInfo.size;
	}

	#correlate(
		kind: PrivateActivity["kind"],
		ref: string | null,
		name: string,
		status: "requested" | "running" | "completed" | "failed" | "unknown",
	): number | null {
		const nextSeq = this.#seq + 1;
		if (this.#overflow || ref === null) return nextSeq;
		const key = JSON.stringify([kind, ref, name]);
		const prior = this.#pending.get(key);
		if (status === "requested") {
			if (prior === undefined) {
				if (this.#pending.size >= LIVE_TRANSCRIPT_MAX_ITEMS_V0) {
					this.#pending.clear();
					this.#overflow = true;
				} else {
					this.#pending.set(key, { kind, occurrence: nextSeq, status: "requested" });
				}
			} else {
				// Re-used `callId` on a fresh `requested` cannot reuse an earlier occurrence (wire rule: requested => occurrence === seq).
				this.#pending.set(key, null);
			}
			return nextSeq;
		}
		if (status === "running") {
			if (prior === undefined) {
				if (this.#pending.size >= LIVE_TRANSCRIPT_MAX_ITEMS_V0) {
					this.#pending.clear();
					this.#overflow = true;
				} else {
					this.#pending.set(key, { kind, occurrence: nextSeq, status: "running" });
				}
				return nextSeq;
			}
			if (prior !== null && prior.kind === kind) {
				if (prior.status === "requested") {
					// Fold `pending -> in_progress` onto the original occurrence so Studio updates the single open row.
					prior.status = "running";
					return prior.occurrence;
				}
				// Already reported as `running` for this occurrence: skip redundant progress tick so Studio never spawns an un-foldable duplicate row.
				return null;
			}
			return nextSeq;
		}
		if (prior !== undefined && prior !== null && prior.kind === kind) {
			this.#pending.delete(key);
			return prior.occurrence;
		}
		return nextSeq;
	}

	#add(item: DistributiveOmit<AcpTranscriptItemV0, "seq">): void {
		this.#seq += 1;
		const full = { ...item, seq: this.#seq } as AcpTranscriptItemV0;
		if (this.#items.length === 0) this.#firstSeq = this.#seq;
		this.#items.push(full);
		this.#bytes += itemBytes(full);
		while (
			this.#items.length > LIVE_TRANSCRIPT_MAX_ITEMS_V0 ||
			(this.#bytes > LIVE_TRANSCRIPT_MAX_BYTES_V0 && this.#items.length > 1)
		) {
			const gone = this.#items.shift()!;
			this.#bytes -= itemBytes(gone);
			this.#evicted += 1;
		}
		this.#firstSeq = this.#items[0]?.seq ?? this.#seq + 1;
	}

	#openView(): AcpTranscriptOpenV1 | null {
		const open = this.#open;
		if (open === null || open.blocks.length === 0) return null;
		const { parts } = this.#materializeParts(open.blocks);
		return parts.length === 0 ? null : { id: open.id, afterSeq: open.afterSeq, parts };
	}

	#descriptor(): ActivityDescriptor {
		const d = this.#describe?.();
		return {
			observation: {
				nativeSessionIdentity: d?.session.nativeRef !== null && d !== undefined ? "observed" : "unknown",
				stableCallIdentity: this.#sawToolStart || this.#sawToolEnd ? "observed" : "unknown",
				toolBoundaries: this.#sawToolStart && this.#sawToolEnd ? "observed" : "unknown",
				argumentPreview: "unavailable",
				resultPreview: "unavailable",
				fileChanges: "unknown",
				subagents: "unavailable",
			},
			providerControls: {
				interrupt: standingToBasis(d?.operations.stop.capability.standing),
				steer: standingToBasis(d?.operations.steer.capability.standing),
				approvals: this.#sawPermission ? "observed" : "advertised",
				toolCancellation: "unavailable",
				resume: "unavailable",
			},
		};
	}

	view(after = 0): AcpTranscriptViewV0 {
		const rest = this.#items.filter((item) => item.seq > after);
		const items: AcpTranscriptItemV0[] = [];
		let pageBytes = 0;
		for (const item of rest) {
			if (items.length >= LIVE_TRANSCRIPT_PAGE_V0) break;
			const size = itemBytes(item);
			if (items.length > 0 && pageBytes + size > LIVE_TRANSCRIPT_PAGE_BYTES_V1) break;
			pageBytes += size;
			items.push(item);
		}
		return {
			descriptor: this.#descriptor(),
			items: items.map((item) =>
				item.kind === "message"
					? { ...item, parts: item.parts.map((part) => ({ ...part })) }
					: item.kind === "tool" || item.kind === "file-change" || item.kind === "activity"
						? { ...item, fields: item.fields.map((f) => ({ ...f })) }
						: { ...item },
			),
			watermark: this.#seq,
			firstSeq: this.#firstSeq,
			evicted: this.#evicted,
			more: rest.length > items.length,
			open: this.#openView(),
			reasoning: { relay: "relayed", reason: null },
		};
	}

	/** Forget all private text immediately and ignore any further updates. Idempotent. */
	clear(): void {
		this.#items = [];
		this.#bytes = 0;
		this.#open = null;
		this.#pending.clear();
		this.#toolInfo.clear();
		this.#pendingLocalUserPrompt = null;
		this.#cleared = true;
	}

	get watermark(): number {
		return this.#seq;
	}

	get firstSeq(): number {
		return this.#firstSeq;
	}

	get cleared(): boolean {
		return this.#cleared;
	}

	get size(): { items: number; bytes: number } {
		return { items: this.#items.length, bytes: this.#bytes };
	}
}
