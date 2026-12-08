// Memory-only live transcript for an ACP v1 session (`endo.workbench-transcript.v3`).
//
// Durable ACP events (`adapters/acp/client.ts` + `translate.ts`) intentionally omit conversational text, thought text,
// tool titles/content, plan text, and permission labels. A paired DEVELOP Studio workbench needs the live conversation,
// so this module maintains a separate, private, bounded, memory-only projection from validated ACP live updates.
// It is NEVER persisted to disk, durable event logs, exports, or error messages, is served only to a paired operator,
// and is cleared immediately when the session disconnects, detaches, or is disposed.
//
// Semantics:
// - `agent_message_chunk` and `agent_thought_chunk` update a single bounded `open` snapshot during an open turn
//   (including live `truncated` and `partsDropped` loss accounting), then finalize into one completed `message` item
//   with `from` pointing at that snapshot when the turn settles.
// - Thought chunks are ALWAYS marked with `provenance: "reasoning-summary"` (runtime-provided reasoning, never asserted
//   to be complete raw internal chain-of-thought).
// - Unsupported content block types (`image`, `audio`, `resource`, `resource_link`) render honestly as short bounded
//   placeholders rather than being silently dropped or fabricated.
// - `tool_call` and `tool_call_update` flow through `AcpToolLifecycleReducerV0` (bounded native/projected identity
//   separation, partial metadata updates, idempotency, contradiction handling, and capacity degradation) into
//   `PrivateActivity` (`kind: "tool"`, `source: "acp-live"`).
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
	ActivityDescriptor,
	ActivityField,
	DescriptorBasis,
	PrivateActivity,
} from "../../protocol/private-activity.ts";
import {
	type AcpToolLifecycleEmissionV0,
	AcpToolLifecycleReducerV0,
	type AcpToolReducerLimitsV0,
	type AcpToolTrackingStatsV0,
} from "./tool-lifecycle.ts";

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

export const ACP_USER_MESSAGE_MAX_SINGLE_ID_BYTES_V0 = 1024;
export const ACP_USER_MESSAGE_MAX_OPEN_V0 = 1;

export interface AcpUserMessageLimitsV0 {
	readonly maxSingleIdBytes?: number;
}

export interface AcpUserMessageStatsV0 {
	readonly openCount: number;
	readonly retainedMessageIdBytes: number;
	readonly degraded: boolean;
	readonly degradedReason: string | null;
}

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
	| { seq: number; kind: "run"; state: "started" | "ended"; stopReason?: string | null };

export interface AcpTranscriptOpenV1 {
	id: number;
	afterSeq: number;
	parts: AcpTranscriptPartV1[];
	truncated: boolean;
	partsDropped: number;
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
			? item.stopReason
				? bytes(item.stopReason)
				: 0
			: bytes(JSON.stringify(item));

const isHighSurrogate = (code: number): boolean => code >= 0xd800 && code <= 0xdbff;

/**
 * Bounded streaming text accumulator for ACP user messages (`R04`):
 * - Retains at most `maxDisplayBytes` of valid UTF-8 display text (recombining surrogate pairs split across JS chunks
 *   so 4-byte Unicode characters are never corrupted into U+FFFD or sliced mid-codepoint).
 * - Hashes the complete exact UTF-16LE code-unit stream with SHA-256 + total code-unit length (continuing after the
 *   display limit is reached), which is injective (zero normalization of distinct JS strings) and partition-invariant
 *   across arbitrary chunk boundaries including split surrogate pairs.
 */
class StreamingUserTextAccumulator {
	readonly #hash = createHash("sha256");
	readonly #maxDisplayBytes: number;
	#displayText = "";
	#displayBytes = 0;
	#truncated = false;
	#totalCodeUnits = 0;
	#pendingHighSurrogate = "";

	constructor(maxDisplayBytes = LIVE_TRANSCRIPT_MAX_MESSAGE_BYTES_V0) {
		this.#maxDisplayBytes = maxDisplayBytes;
	}

	append(chunk: string): void {
		if (chunk.length === 0) return;
		this.#totalCodeUnits += chunk.length;
		this.#hash.update(Buffer.from(chunk, "utf16le"));

		if (this.#truncated) return;
		let work = this.#pendingHighSurrogate.length > 0 ? this.#pendingHighSurrogate + chunk : chunk;
		this.#pendingHighSurrogate = "";
		if (isHighSurrogate(work.charCodeAt(work.length - 1))) {
			this.#pendingHighSurrogate = work.slice(-1);
			work = work.slice(0, -1);
		}
		if (work.length > 0) this.#appendDisplay(work);
	}

	finish(): { text: string; truncated: boolean; sha256: string; totalCodeUnits: number } {
		if (!this.#truncated && this.#pendingHighSurrogate.length > 0) {
			const lone = this.#pendingHighSurrogate;
			this.#pendingHighSurrogate = "";
			this.#appendDisplay(lone);
		} else {
			this.#pendingHighSurrogate = "";
		}
		return {
			text: this.#displayText,
			truncated: this.#truncated,
			sha256: this.#hash.digest("hex"),
			totalCodeUnits: this.#totalCodeUnits,
		};
	}

	#appendDisplay(text: string): void {
		const remaining = this.#maxDisplayBytes - this.#displayBytes;
		if (remaining <= 0) {
			this.#truncated = true;
			return;
		}
		const encoded = Buffer.from(text, "utf8");
		if (encoded.length <= remaining) {
			this.#displayText += text;
			this.#displayBytes += encoded.length;
			return;
		}
		let end = remaining;
		while (end > 0 && (encoded[end]! & 0xc0) === 0x80) end -= 1;
		this.#displayText += encoded.subarray(0, end).toString("utf8");
		this.#displayBytes += end;
		this.#truncated = true;
	}
}

function fingerprintFullUserText(text: string): {
	text: string;
	truncated: boolean;
	sha256: string;
	totalCodeUnits: number;
} {
	const acc = new StreamingUserTextAccumulator(LIVE_TRANSCRIPT_MAX_MESSAGE_BYTES_V0);
	acc.append(text);
	return acc.finish();
}

function isNonTextContentBlock(content: unknown): boolean {
	if (content === null || typeof content !== "object") return false;
	const rec = content as Record<string, unknown>;
	return !(rec.type === "text" && typeof rec.text === "string");
}

const UNSAFE_CHARS = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g;

function sanitizeShort(value: string, max: number): string {
	return value.replace(UNSAFE_CHARS, " ").trim().slice(0, max);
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

interface OpenUserMessage {
	/** Exact native `messageId` (never normalized/sanitized), or `null` for unidentified consecutive chunks. */
	readonly messageId: string | null;
	readonly messageIdBytes: number;
	readonly acc: StreamingUserTextAccumulator;
	hasNonTextBlock: boolean;
	hasContent: boolean;
}

type DistributiveOmit<T, K extends keyof never> = T extends unknown ? Omit<T, K> : never;

export class AcpLiveTranscriptV0 {
	readonly #describe: (() => EndoDevelopAdapterDescriptorV0) | undefined;
	readonly #tools: AcpToolLifecycleReducerV0;
	readonly #maxSingleUserMessageIdBytes: number;
	#items: AcpTranscriptItemV0[] = [];
	#bytes = 0;
	#seq = 0;
	#evicted = 0;
	#firstSeq = 1;
	#cleared = false;
	#runOpen = false;
	#turnCount = 0;
	#turn: number | null = null;
	#sawPermission = false;
	/**
	 * Complete-content fingerprint (`sha256` over UTF-16LE + exact code-unit length) of the locally committed prompt
	 * eligible for at-most-one post-completion echo deduplication. Never retains full prompt text beyond the 32 KiB
	 * display message already committed in `#items`.
	 */
	#pendingLocalUserPrompt: { readonly sha256: string; readonly totalCodeUnits: number } | null = null;
	#openUser: OpenUserMessage | null = null;
	#userMessageDegraded = false;
	#userMessageDegradedReason: string | null = null;
	#userMessageDegradedNotified = false;
	#open: {
		id: number;
		afterSeq: number;
		blocks: OpenBlock[];
		lastKind: "text" | "reasoning" | null;
		partsDropped: number;
	} | null = null;
	#openIds = 0;

	constructor(
		describe?: () => EndoDevelopAdapterDescriptorV0,
		toolLimits?: AcpToolReducerLimitsV0,
		userMessageLimits?: AcpUserMessageLimitsV0,
	) {
		this.#describe = describe;
		this.#tools = new AcpToolLifecycleReducerV0(toolLimits);
		this.#maxSingleUserMessageIdBytes =
			userMessageLimits?.maxSingleIdBytes ?? ACP_USER_MESSAGE_MAX_SINGLE_ID_BYTES_V0;
	}

	/** Record an operator-dispatched prompt immediately when sent, before the agent streams back. */
	pushUserPrompt(message: string): void {
		if (this.#cleared) return;
		this.#finalizeOpenUser();
		const fp = fingerprintFullUserText(message);
		this.#pendingLocalUserPrompt = { sha256: fp.sha256, totalCodeUnits: fp.totalCodeUnits };
		this.#add({
			kind: "message",
			role: "user",
			parts: [{ kind: "text", text: fp.text, truncated: fp.truncated }],
			truncated: fp.truncated,
			partsDropped: 0,
			stopReason: null,
			from: null,
		});
	}

	/** Mark the start of an active prompt turn. */
	pushRunStarted(): void {
		if (this.#cleared) return;
		this.#finalizeOpenUser();
		this.#turnCount += 1;
		this.#turn = this.#turnCount;
		this.#tools.beginTurn();
		this.#userMessageDegraded = false;
		this.#userMessageDegradedReason = null;
		this.#userMessageDegradedNotified = false;
		this.#open = null;
		if (!this.#runOpen) {
			this.#runOpen = true;
			this.#add({ kind: "run", state: "started" });
		}
	}

	/** Finalize any open user/assistant messages, close unsettled open tools honestly, and mark the run ended. */
	pushRunEnded(stopReason: string | null): void {
		if (this.#cleared) return;
		const cleanStop = stopReason === null ? null : sanitizeShort(stopReason, 32) || null;
		this.#finalizeOpenUser();
		this.#flushOpen(cleanStop);
		// Close any still-open tracked tools honestly as `unknown` (`outcome unavailable`) before releasing turn state.
		this.#emitToolEmissions(this.#tools.endTurn());
		this.#turn = null;
		this.#pendingLocalUserPrompt = null;
		if (this.#runOpen) {
			this.#runOpen = false;
			this.#add({
				kind: "run",
				state: "ended",
				...(cleanStop === null ? {} : { stopReason: cleanStop }),
			});
		}
	}

	/** Apply a streaming assistant text chunk (`agent_message_chunk`). */
	pushAgentMessageChunk(content: unknown): void {
		if (this.#cleared || !this.#runOpen) return;
		// Intervening non-user activity closes an UNIDENTIFIED user chunk group, but preserves an explicitly identified
		// `messageId` group per pinned ACP v1 `ContentChunk` semantics.
		this.#finalizeUnidentifiedOpenUser();
		const chunk = extractChunkText(content);
		if (chunk.length === 0) return;
		this.#appendOpenBlock("text", chunk);
	}

	/** Apply a streaming runtime-provided thought chunk (`agent_thought_chunk`). */
	pushAgentThoughtChunk(content: unknown): void {
		if (this.#cleared || !this.#runOpen) return;
		this.#finalizeUnidentifiedOpenUser();
		const chunk = extractChunkText(content);
		if (chunk.length === 0) return;
		this.#appendOpenBlock("reasoning", chunk);
	}

	/**
	 * Apply a `user_message_chunk` (`ContentChunk` with optional native `messageId`).
	 * - Preserves exact native `messageId` internally within `maxSingleIdBytes` (default 1 KiB); never normalizes or aliases IDs.
	 * - Groups chunks sharing an explicit `messageId` across intervening non-user activity; a change of `messageId`
	 *   (or transition between identified and unidentified chunks) finalizes the prior message and opens a new group.
	 * - Never deduplicates prematurely on a matching prefix; eligible local-prompt echo deduplication runs ONLY upon
	 *   message completion using exact full-content SHA-256 + code-unit length (content-equality heuristic, never
	 *   misrepresented as protocol identity).
	 * - Oversized `messageId`s degrade grouping honestly: never retained, never merged, never silently suppressed.
	 */
	pushUserMessageChunk(content: unknown, rawMessageId?: unknown): void {
		if (this.#cleared) return;
		const chunk = extractChunkText(content);
		const isNonText = isNonTextContentBlock(content);
		const explicitId = typeof rawMessageId === "string" && rawMessageId.length > 0 ? rawMessageId : null;

		if (explicitId !== null) {
			const idBytes = bytes(explicitId);
			if (idBytes > this.#maxSingleUserMessageIdBytes) {
				// Identity cannot safely be retained within budget: close any open group, unconditionally retire
				// pending echo eligibility (even if this chunk is empty), signal degradation once per turn, and
				// emit this chunk standalone without merging or echo suppression.
				this.#finalizeOpenUser();
				this.#pendingLocalUserPrompt = null;
				this.#markUserMessageDegraded("user-message-id-too-large");
				if (chunk.length === 0) return;
				const fp = fingerprintFullUserText(chunk);
				this.#add({
					kind: "message",
					role: "user",
					parts: [{ kind: "text", text: fp.text, truncated: fp.truncated }],
					truncated: fp.truncated,
					partsDropped: 0,
					stopReason: null,
					from: null,
				});
				return;
			}
			if (this.#openUser !== null && this.#openUser.messageId !== explicitId) {
				this.#finalizeOpenUser();
			}
			if (chunk.length === 0) return;
			if (this.#openUser === null) {
				this.#openUser = {
					messageId: explicitId,
					messageIdBytes: idBytes,
					acc: new StreamingUserTextAccumulator(LIVE_TRANSCRIPT_MAX_MESSAGE_BYTES_V0),
					hasNonTextBlock: false,
					hasContent: false,
				};
			}
			this.#openUser.acc.append(chunk);
			if (isNonText) this.#openUser.hasNonTextBlock = true;
			this.#openUser.hasContent = true;
			return;
		}

		// Omitted/null `messageId`: never silently append to an explicitly identified open message.
		if (this.#openUser !== null && this.#openUser.messageId !== null) {
			this.#finalizeOpenUser();
		}
		if (chunk.length === 0) return;
		if (this.#openUser === null) {
			this.#openUser = {
				messageId: null,
				messageIdBytes: 0,
				acc: new StreamingUserTextAccumulator(LIVE_TRANSCRIPT_MAX_MESSAGE_BYTES_V0),
				hasNonTextBlock: false,
				hasContent: false,
			};
		}
		this.#openUser.acc.append(chunk);
		if (isNonText) this.#openUser.hasNonTextBlock = true;
		this.#openUser.hasContent = true;
	}

	#markUserMessageDegraded(reason: string): void {
		this.#userMessageDegraded = true;
		this.#userMessageDegradedReason = reason;
		if (!this.#userMessageDegradedNotified) {
			this.#userMessageDegradedNotified = true;
			const occurrence = this.#seq + 1;
			this.#add({
				kind: "activity",
				source: "acp-live",
				turn: this.#turn,
				category: "other",
				occurrence,
				name: "user_message_identity_degraded",
				nativeRef: null,
				status: "reported",
				fields: [],
			});
		}
	}

	#finalizeUnidentifiedOpenUser(): void {
		if (this.#openUser !== null && this.#openUser.messageId === null) {
			this.#finalizeOpenUser();
		}
	}

	#finalizeOpenUser(): void {
		const openUser = this.#openUser;
		this.#openUser = null;
		if (openUser === null || !openUser.hasContent) return;
		const finished = openUser.acc.finish();
		if (finished.text.length === 0 && !finished.truncated) return;
		// Deduplicate at most one eligible exact echo of the locally committed prompt ONLY after the complete native
		// user message boundary is established, using complete-content SHA-256 + code-unit length (never display prefix).
		if (
			this.#pendingLocalUserPrompt !== null &&
			!openUser.hasNonTextBlock &&
			finished.sha256 === this.#pendingLocalUserPrompt.sha256 &&
			finished.totalCodeUnits === this.#pendingLocalUserPrompt.totalCodeUnits
		) {
			this.#pendingLocalUserPrompt = null;
			return;
		}
		// Any completed non-matching native user message consumes the local echo window so later distinct native
		// messages carrying identical text are never suppressed.
		this.#pendingLocalUserPrompt = null;
		this.#add({
			kind: "message",
			role: "user",
			parts: [{ kind: "text", text: finished.text, truncated: finished.truncated }],
			truncated: finished.truncated,
			partsDropped: 0,
			stopReason: null,
			from: null,
		});
	}

	/** Apply a validated `tool_call` or `tool_call_update` update via `AcpToolLifecycleReducerV0`. */
	pushToolUpdate(variant: "tool_call" | "tool_call_update", update: Readonly<Record<string, unknown>>): void {
		if (this.#cleared || !this.#runOpen) return;
		this.#finalizeUnidentifiedOpenUser();
		const emissions = this.#tools.reduce(variant, update, () => this.#seq + 1);
		this.#emitToolEmissions(emissions);
	}

	#emitToolEmissions(emissions: readonly AcpToolLifecycleEmissionV0[]): void {
		for (const emission of emissions) {
			if (emission.kind === "notice") {
				const occurrence = this.#seq + 1;
				this.#add({
					kind: "activity",
					source: "acp-live",
					turn: this.#turn,
					category: "other",
					occurrence,
					name: emission.name,
					nativeRef: null,
					status: "reported",
					fields: [],
				});
				continue;
			}
			if (emission.kind === "uncorrelated") {
				const occurrence = this.#seq + 1;
				const fields: ActivityField[] = emission.fields.map((f) => ({
					label: f.label,
					state: "reported" as const,
					text: f.text,
				}));
				this.#add({
					kind: "activity",
					source: "acp-live",
					turn: this.#turn,
					category: emission.category,
					occurrence,
					name: emission.name,
					nativeRef: null,
					status: emission.status,
					fields,
				});
				continue;
			}
			const fields: ActivityField[] = emission.fields.map((f) => ({
				label: f.label,
				state: "reported" as const,
				text: f.text,
			}));
			this.#add({
				kind: "tool",
				source: "acp-live",
				turn: this.#turn,
				category: emission.category,
				occurrence: emission.occurrence,
				callId: emission.projectedCallId,
				name: emission.name,
				status: emission.status,
				fields,
			});
		}
	}

	/** Apply a validated `plan` update as structured activity. */
	pushPlanUpdate(update: Readonly<Record<string, unknown>>): void {
		if (this.#cleared || !this.#runOpen) return;
		this.#finalizeUnidentifiedOpenUser();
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

	/** Current bounded size of the auxiliary open-tool metadata cache (exposed for regression verification). */
	get toolInfoCacheSize(): number {
		return this.#tools.stats().activeCount;
	}

	/** Full bounded tool-tracking stats (exposed for invariant and capacity tests). */
	toolTrackingStats(): AcpToolTrackingStatsV0 {
		return this.#tools.stats();
	}

	/** Current bounded native user-message assembly and identity-retention stats. */
	userMessageStats(): AcpUserMessageStatsV0 {
		return {
			openCount: this.#openUser === null ? 0 : 1,
			retainedMessageIdBytes: this.#openUser?.messageIdBytes ?? 0,
			degraded: this.#userMessageDegraded,
			degradedReason: this.#userMessageDegradedReason,
		};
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
		const { parts, truncated } = this.#materializeParts(open.blocks);
		if (parts.length === 0) return null;
		return {
			id: open.id,
			afterSeq: open.afterSeq,
			parts,
			truncated: truncated || open.partsDropped > 0,
			partsDropped: open.partsDropped,
		};
	}

	#descriptor(): ActivityDescriptor {
		const d = this.#describe?.();
		const ts = this.#tools.stats();
		return {
			observation: {
				nativeSessionIdentity: d?.session.nativeRef !== null && d !== undefined ? "observed" : "unknown",
				stableCallIdentity: !ts.degraded && (ts.sawStart || ts.sawEnd) ? "observed" : "unknown",
				toolBoundaries: !ts.degraded && ts.sawStart && ts.sawEnd ? "observed" : "unknown",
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
		this.#openUser = null;
		this.#userMessageDegraded = false;
		this.#userMessageDegradedReason = null;
		this.#userMessageDegradedNotified = false;
		this.#tools.clear();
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
