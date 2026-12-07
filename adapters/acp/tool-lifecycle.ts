// Unified, bounded ACP v1 tool-lifecycle reducer for live private transcript projection (`ACP-LIVE-REMEDIATION-001`).
//
// Separates four concerns explicitly so identity, lifecycle state, and mutable presentation cannot corrupt one another:
//   1. Exact native tool-call identity (`toolCallId` string, retained strictly within bounded entry + UTF-8 byte budgets).
//   2. Stable public projected reference (`acp-t<turn>-<ordinal>`) allocated from a disjoint namespace so NO native ID
//      can ever alias a generated reference, and NEVER reused while an earlier occurrence remains observable.
//   3. Reported lifecycle state (`requested` | `running` | `completed` | `failed` | `unknown`), with explicit handling
//      for idempotent repeats, partial updates, regressive/contradictory reports, capacity degradation, and turn end.
//   4. Mutable bounded presentation metadata (`name`, `kind` -> `category`, `title`, `locations`), following pinned
//      ACP v1 `ToolCall` / `ToolCallUpdate` field semantics while withholding raw `content`, `rawInput`, `rawOutput`, `_meta`.
//
// This module is pure ACP domain logic (no dependency on Studio UI or shared activity descriptors): callers project
// emitted `AcpToolLifecycleEmissionV0` records onto the live transcript wire.

export const ACP_TOOL_MAX_ACTIVE_V0 = 128;
export const ACP_TOOL_MAX_SETTLED_V0 = 256;
export const ACP_TOOL_MAX_NATIVE_ID_BYTES_V0 = 16 * 1024;
export const ACP_TOOL_MAX_SINGLE_NATIVE_ID_BYTES_V0 = 1024;
export const ACP_TOOL_MAX_FIELD_BYTES_V0 = 256;

export type AcpToolCategoryV0 = "command" | "file-read" | "file-change" | "retrieval" | "external" | "other";
export type AcpToolStatusV0 = "requested" | "running" | "completed" | "failed" | "unknown";

export interface AcpToolPathFieldV0 {
	readonly label: "Path";
	readonly text: string;
}

export interface AcpToolProjectedFieldV0 {
	readonly label: "Path" | "Command";
	readonly text: string;
}

export interface AcpToolProjectedSnapshotV0 {
	readonly kind: "tool";
	/** Allocated occurrence sequence number (equals `seq` on first emission, earlier `seq` on folded updates). */
	readonly occurrence: number;
	/** Disjoint allocator-assigned wire-safe ref (`acp-t<turn>-<ordinal>`), or `null` when unadmitted/degraded. */
	readonly projectedCallId: string | null;
	readonly name: string;
	readonly category: AcpToolCategoryV0;
	readonly status: AcpToolStatusV0;
	readonly fields: readonly AcpToolProjectedFieldV0[];
}

export interface AcpToolSystemNoticeV0 {
	readonly kind: "notice";
	readonly name: "tool_tracking_degraded" | "tool_lifecycle_anomaly";
}

export type AcpToolUncorrelatedReportNameV0 =
	| "uncorrelated_tool_completed"
	| "uncorrelated_tool_failed"
	| "uncorrelated_tool_update";

/**
 * An agent-reported tool update or terminal outcome whose occurrence identity cannot be established (for example,
 * because bounded settled history was evicted, an earlier open call exceeded active capacity, or the native ID was
 * missing/oversized). Preserves what the agent reported (`completed` / `failed` / `update`, category, safe `Path`)
 * while refusing to fabricate a correlated tool occurrence or definite lifecycle outcome.
 */
export interface AcpToolUncorrelatedReportV0 {
	readonly kind: "uncorrelated";
	readonly name: AcpToolUncorrelatedReportNameV0;
	readonly category: AcpToolCategoryV0;
	/** `"unknown"` (outcome unavailable) for status-bearing reports; `"reported"` (no lifecycle) for metadata-only updates. */
	readonly status: "unknown" | "reported";
	readonly fields: readonly AcpToolPathFieldV0[];
}

export type AcpToolLifecycleEmissionV0 =
	| AcpToolProjectedSnapshotV0
	| AcpToolSystemNoticeV0
	| AcpToolUncorrelatedReportV0;

export interface AcpToolTrackingStatsV0 {
	readonly activeCount: number;
	readonly settledCount: number;
	readonly retainedNativeIdBytes: number;
	readonly degraded: boolean;
	readonly degradedReason: string | null;
	readonly settledEvicted: boolean;
	readonly sawStart: boolean;
	readonly sawEnd: boolean;
}

export interface AcpToolReducerLimitsV0 {
	readonly maxActive?: number;
	readonly maxSettled?: number;
	readonly maxNativeIdBytes?: number;
	readonly maxSingleNativeIdBytes?: number;
}

const SAFE_NAME = /^[a-zA-Z][a-zA-Z0-9_.-]{0,127}$/;
const UNSAFE_CHARS = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g;
const KNOWN_TOOL_KINDS = new Set([
	"read",
	"edit",
	"delete",
	"move",
	"search",
	"execute",
	"think",
	"fetch",
	"switch_mode",
	"other",
]);

function cutUtf8(text: string, limit: number): string {
	if (limit <= 0) return "";
	if (text.length * 3 <= limit) return text;
	const encoded = Buffer.from(text, "utf8");
	if (encoded.length <= limit) return text;
	let end = limit;
	while (end > 0 && (encoded[end]! & 0xc0) === 0x80) end -= 1;
	return encoded.subarray(0, end).toString("utf8");
}

function sanitizeFieldText(value: string, maxBytes = ACP_TOOL_MAX_FIELD_BYTES_V0): string {
	return cutUtf8(value.replace(UNSAFE_CHARS, " ").trim(), maxBytes).trimEnd();
}

function sanitizeShort(value: string, max: number): string {
	return value.replace(UNSAFE_CHARS, " ").trim().slice(0, max);
}

function safeActivityName(raw: string | null | undefined, fallback = "tool"): string {
	if (typeof raw !== "string") return fallback;
	const cleaned = sanitizeShort(raw, 128);
	if (SAFE_NAME.test(cleaned)) return cleaned;
	const normalized = cleaned.replace(/[^a-zA-Z0-9_.-]+/g, "_").replace(/^[^a-zA-Z]+/, "");
	if (normalized.length > 0 && SAFE_NAME.test(normalized)) return normalized;
	return cleaned.length === 0 ? "name unavailable" : "name withheld";
}

function mapToolKindCategory(kind: string | null): AcpToolCategoryV0 {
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

function mapToolStatus(status: unknown): AcpToolStatusV0 {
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

function extractFirstLocation(locations: unknown): string | null {
	if (!Array.isArray(locations) || locations.length === 0) return null;
	for (const entry of locations) {
		if (entry !== null && typeof entry === "object") {
			const rawPath = (entry as Record<string, unknown>).path;
			if (typeof rawPath === "string" && rawPath.length > 0) {
				const safe = sanitizeFieldText(rawPath);
				if (safe.length > 0) return safe;
			}
		}
	}
	return null;
}

interface ToolPresentationState {
	/** Explicit programmatic `name` field when supplied by the agent (`null` if absent). */
	programmaticName: string | null;
	/** Explicit ACP `kind` string when supplied (`null` if absent). */
	toolKind: string | null;
	/** Human-readable `title` string (bounded, sanitized) when supplied (`null` if absent). */
	title: string | null;
	/** First sanitized path from `locations`, or `null` if none / cleared via `locations: []`. */
	firstPath: string | null;
}

interface ProjectedSignature {
	readonly name: string;
	readonly category: AcpToolCategoryV0;
	readonly fields: readonly AcpToolProjectedFieldV0[];
}

function projectPresentation(meta: ToolPresentationState): ProjectedSignature {
	const category = mapToolKindCategory(meta.toolKind);
	const rawDisplayName =
		meta.programmaticName !== null
			? meta.programmaticName
			: meta.toolKind !== null && meta.toolKind !== "other"
				? meta.toolKind
				: meta.title !== null
					? meta.title
					: meta.toolKind;
	const name = safeActivityName(rawDisplayName, "tool");
	const fields: AcpToolProjectedFieldV0[] = [];
	if (meta.firstPath !== null && meta.firstPath.length > 0) {
		fields.push({ label: "Path", text: meta.firstPath });
	}
	if (category === "command" && meta.title !== null && meta.title.length > 0) {
		fields.push({ label: "Command", text: meta.title });
	}
	return { name, category, fields };
}

function sameProjection(a: ProjectedSignature, b: ProjectedSignature): boolean {
	if (a.name !== b.name || a.category !== b.category || a.fields.length !== b.fields.length) return false;
	for (let i = 0; i < a.fields.length; i += 1) {
		if (a.fields[i]!.label !== b.fields[i]!.label || a.fields[i]!.text !== b.fields[i]!.text) return false;
	}
	return true;
}

function applyMetadataPatch(
	meta: ToolPresentationState,
	variant: "tool_call" | "tool_call_update",
	update: Readonly<Record<string, unknown>>,
): void {
	// `name`: pinned ACP v1 schema — "Omitting it or sending `null` both mean that the existing name is left unchanged."
	if (typeof update.name === "string" && update.name.trim().length > 0) {
		meta.programmaticName = sanitizeShort(update.name, 128) || meta.programmaticName;
	}
	// `kind`: omitted or `null` leaves existing kind unchanged; valid ToolKind updates it.
	if (typeof update.kind === "string" && KNOWN_TOOL_KINDS.has(update.kind)) {
		meta.toolKind = update.kind;
	}
	// `title`: omitted or `null` leaves existing title unchanged; non-empty string replaces it.
	if (typeof update.title === "string") {
		const cleaned = sanitizeFieldText(update.title);
		if (cleaned.length > 0) meta.title = cleaned;
		else if (variant === "tool_call") meta.title = null;
	}
	// `locations`: omitted or `null` leaves existing locations unchanged; an array (including `[]`) REPLACES locations.
	if (Array.isArray(update.locations)) {
		meta.firstPath = extractFirstLocation(update.locations);
	}
}

interface TrackedToolRecord {
	readonly nativeIdBytes: number;
	readonly projectedCallId: string;
	readonly occurrence: number;
	status: AcpToolStatusV0;
	readonly meta: ToolPresentationState;
	lastEmitted: ProjectedSignature;
	anomalyNotified: boolean;
}

const isOpenStatus = (status: AcpToolStatusV0): boolean => status === "requested" || status === "running";

export class AcpToolLifecycleReducerV0 {
	readonly #maxActive: number;
	readonly #maxSettled: number;
	readonly #maxNativeIdBytes: number;
	readonly #maxSingleNativeIdBytes: number;

	/** Monotonic across the entire launch so projected refs (`acp-t<turn>-<ordinal>`) are never reused across turns. */
	#turnOrdinal = 0;
	#callOrdinal = 0;

	readonly #active = new Map<string, TrackedToolRecord>();
	readonly #settled = new Map<string, TrackedToolRecord>();
	#activeIdBytes = 0;
	#settledIdBytes = 0;

	#degraded = false;
	#degradedReason: string | null = null;
	#degradedNotified = false;
	#settledEvicted = false;
	#unadmittedOpen = false;
	#sawStart = false;
	#sawEnd = false;

	constructor(limits?: AcpToolReducerLimitsV0) {
		this.#maxActive = limits?.maxActive ?? ACP_TOOL_MAX_ACTIVE_V0;
		this.#maxSettled = limits?.maxSettled ?? ACP_TOOL_MAX_SETTLED_V0;
		this.#maxNativeIdBytes = limits?.maxNativeIdBytes ?? ACP_TOOL_MAX_NATIVE_ID_BYTES_V0;
		this.#maxSingleNativeIdBytes = limits?.maxSingleNativeIdBytes ?? ACP_TOOL_MAX_SINGLE_NATIVE_ID_BYTES_V0;
	}

	/** Reset per-turn correlation state cleanly for a fresh prompt turn while advancing the monotonic turn namespace. */
	beginTurn(): void {
		this.#turnOrdinal += 1;
		this.#callOrdinal = 0;
		this.#active.clear();
		this.#settled.clear();
		this.#activeIdBytes = 0;
		this.#settledIdBytes = 0;
		this.#degraded = false;
		this.#degradedReason = null;
		this.#degradedNotified = false;
		this.#settledEvicted = false;
		this.#unadmittedOpen = false;
	}

	/**
	 * Settle a turn: any still-open tracked tool calls can no longer receive settlement in this turn, so emit an explicit
	 * `unknown` (`outcome unavailable`) update on each open occurrence instead of leaving them stuck as `running`.
	 */
	endTurn(): AcpToolLifecycleEmissionV0[] {
		const emitted: AcpToolLifecycleEmissionV0[] = [];
		for (const rec of this.#active.values()) {
			if (isOpenStatus(rec.status)) {
				rec.status = "unknown";
				emitted.push({
					kind: "tool",
					occurrence: rec.occurrence,
					projectedCallId: rec.projectedCallId,
					name: rec.lastEmitted.name,
					category: rec.lastEmitted.category,
					status: "unknown",
					fields: rec.lastEmitted.fields,
				});
			}
		}
		this.#active.clear();
		this.#settled.clear();
		this.#activeIdBytes = 0;
		this.#settledIdBytes = 0;
		return emitted;
	}

	/** Clear all retained memory immediately (on disconnect/detach/dispose). */
	clear(): void {
		this.#active.clear();
		this.#settled.clear();
		this.#activeIdBytes = 0;
		this.#settledIdBytes = 0;
		this.#degraded = false;
		this.#degradedReason = null;
		this.#degradedNotified = false;
		this.#settledEvicted = false;
		this.#unadmittedOpen = false;
	}

	/** Current bounded memory & tracking status (used for descriptor honesty and invariant tests). */
	stats(): AcpToolTrackingStatsV0 {
		return {
			activeCount: this.#active.size,
			settledCount: this.#settled.size,
			retainedNativeIdBytes: this.#activeIdBytes + this.#settledIdBytes,
			degraded: this.#degraded,
			degradedReason: this.#degradedReason,
			settledEvicted: this.#settledEvicted,
			sawStart: this.#sawStart,
			sawEnd: this.#sawEnd,
		};
	}

	/**
	 * Process one validated ACP v1 `tool_call` or `tool_call_update` event.
	 * `peekNextSeq` supplies the next transcript sequence number that will be assigned to the first emitted item.
	 */
	reduce(
		variant: "tool_call" | "tool_call_update",
		update: Readonly<Record<string, unknown>>,
		peekNextSeq: () => number,
	): AcpToolLifecycleEmissionV0[] {
		if (this.#turnOrdinal === 0) this.#turnOrdinal = 1;
		const rawId = typeof update.toolCallId === "string" && update.toolCallId.length > 0 ? update.toolCallId : null;
		const hasExplicitStatus = update.status !== undefined && update.status !== null;
		const explicitStatus: AcpToolStatusV0 | null = hasExplicitStatus ? mapToolStatus(update.status) : null;

		// Missing native toolCallId: cannot correlate safely.
		if (rawId === null) {
			if (variant === "tool_call_update" && explicitStatus === null) return [];
			const status = explicitStatus ?? "requested";
			const meta: ToolPresentationState = { programmaticName: null, toolKind: null, title: null, firstPath: null };
			applyMetadataPatch(meta, variant, update);
			const proj = projectPresentation(meta);
			return isOpenStatus(status)
				? this.#emitUnadmittedOpen(proj, peekNextSeq, "missing-tool-call-id")
				: this.#emitUncorrelated(status, proj, "missing-tool-call-id");
		}

		// 1. Existing ACTIVE call?
		const activeRec = this.#active.get(rawId);
		if (activeRec !== undefined) {
			return this.#updateActive(rawId, activeRec, variant, update, explicitStatus);
		}

		// 2. Existing SETTLED call?
		const settledRec = this.#settled.get(rawId);
		if (settledRec !== undefined) {
			return this.#updateSettled(settledRec, variant, update, explicitStatus);
		}

		// 3. Previously unseen (or evicted/unadmitted) native toolCallId.
		const historyIncomplete = this.#settledEvicted || this.#unadmittedOpen;
		const incompleteReason = this.#settledEvicted ? "settled-history-evicted" : "active-capacity-reached";

		const meta: ToolPresentationState = { programmaticName: null, toolKind: null, title: null, firstPath: null };
		applyMetadataPatch(meta, variant, update);
		const proj = projectPresentation(meta);

		// A metadata-only `tool_call_update` for an untracked ID must never fabricate a new `running` row.
		// When turn identity history is incomplete, emit an explicit uncorrelated-update notice instead of dropping silently.
		if (variant === "tool_call_update" && explicitStatus === null) {
			return historyIncomplete ? this.#emitUncorrelated(null, proj, incompleteReason) : [];
		}

		const initialStatus: AcpToolStatusV0 = explicitStatus ?? "requested";

		// Once settled identity history is incomplete (or an earlier open call could not be admitted), an untracked
		// `tool_call_update` (open, terminal, or unknown) OR an untracked terminal `tool_call` cannot be distinguished
		// from a duplicate, contradictory, or regressive report for an evicted/unadmitted call. Refuse to manufacture
		// a new definite tool occurrence; preserve the reported outcome explicitly as uncorrelated (`status: "unknown"`).
		// Genuinely new `tool_call` creations with open status still fall through to active admission below.
		if (historyIncomplete && (variant === "tool_call_update" || !isOpenStatus(initialStatus))) {
			return this.#emitUncorrelated(initialStatus, proj, incompleteReason);
		}

		const idBytes = Buffer.byteLength(rawId, "utf8");
		if (idBytes > this.#maxSingleNativeIdBytes) {
			return isOpenStatus(initialStatus)
				? this.#emitUnadmittedOpen(proj, peekNextSeq, "native-id-too-large")
				: this.#emitUncorrelated(initialStatus, proj, "native-id-too-large");
		}

		if (isOpenStatus(initialStatus)) {
			if (!this.#reserveActiveCapacity(idBytes)) {
				return this.#emitUnadmittedOpen(proj, peekNextSeq, "active-capacity-reached");
			}
			this.#sawStart = true;
			const projectedCallId = this.#allocateProjectedId();
			const occurrence = peekNextSeq();
			const rec: TrackedToolRecord = {
				nativeIdBytes: idBytes,
				projectedCallId,
				occurrence,
				status: initialStatus,
				meta,
				lastEmitted: proj,
				anomalyNotified: false,
			};
			this.#active.set(rawId, rec);
			this.#activeIdBytes += idBytes;
			return [
				{
					kind: "tool",
					occurrence,
					projectedCallId,
					name: proj.name,
					category: proj.category,
					status: initialStatus,
					fields: proj.fields,
				},
			];
		}

		// First-observed terminal report BEFORE any identity loss (`!historyIncomplete`): emit honestly without
		// inventing a start event, and retain in `#settled` within budget to correlate subsequent updates.
		this.#sawEnd = true;
		const projectedCallId = this.#allocateProjectedId();
		const occurrence = peekNextSeq();
		if (this.#reserveSettledCapacity(idBytes)) {
			const rec: TrackedToolRecord = {
				nativeIdBytes: idBytes,
				projectedCallId,
				occurrence,
				status: initialStatus,
				meta,
				lastEmitted: proj,
				anomalyNotified: false,
			};
			this.#settled.set(rawId, rec);
			this.#settledIdBytes += idBytes;
		}
		return [
			{
				kind: "tool",
				occurrence,
				projectedCallId,
				name: proj.name,
				category: proj.category,
				status: initialStatus,
				fields: proj.fields,
			},
		];
	}

	#updateActive(
		rawId: string,
		rec: TrackedToolRecord,
		variant: "tool_call" | "tool_call_update",
		update: Readonly<Record<string, unknown>>,
		explicitStatus: AcpToolStatusV0 | null,
	): AcpToolLifecycleEmissionV0[] {
		const emissions: AcpToolLifecycleEmissionV0[] = [];
		const prevStatus = rec.status;
		let nextStatus = prevStatus;

		if (explicitStatus !== null && explicitStatus !== prevStatus) {
			if (prevStatus === "running" && explicitStatus === "requested") {
				// Regressive `running -> pending`: never regress lifecycle state; signal anomaly once.
				if (!rec.anomalyNotified) {
					rec.anomalyNotified = true;
					emissions.push({ kind: "notice", name: "tool_lifecycle_anomaly" });
				}
			} else {
				// Normal progression: requested -> running | completed | failed | unknown, or running -> completed | failed | unknown.
				nextStatus = explicitStatus;
			}
		}

		applyMetadataPatch(rec.meta, variant, update);
		const proj = projectPresentation(rec.meta);
		const statusChanged = nextStatus !== prevStatus;
		const metaChanged = !sameProjection(rec.lastEmitted, proj);

		rec.status = nextStatus;
		if (!isOpenStatus(nextStatus)) {
			this.#sawEnd = true;
			// Transition from active -> settled (evicting oldest settled entries if needed, never evicting active calls).
			this.#active.delete(rawId);
			this.#activeIdBytes -= rec.nativeIdBytes;
			if (this.#reserveSettledCapacity(rec.nativeIdBytes)) {
				this.#settled.set(rawId, rec);
				this.#settledIdBytes += rec.nativeIdBytes;
			}
		}

		if (statusChanged || metaChanged) {
			rec.lastEmitted = proj;
			emissions.push({
				kind: "tool",
				occurrence: rec.occurrence,
				projectedCallId: rec.projectedCallId,
				name: proj.name,
				category: proj.category,
				status: nextStatus,
				fields: proj.fields,
			});
		}
		return emissions;
	}

	#updateSettled(
		rec: TrackedToolRecord,
		variant: "tool_call" | "tool_call_update",
		update: Readonly<Record<string, unknown>>,
		explicitStatus: AcpToolStatusV0 | null,
	): AcpToolLifecycleEmissionV0[] {
		const emissions: AcpToolLifecycleEmissionV0[] = [];
		const prevStatus = rec.status;
		let nextStatus = prevStatus;
		let anomalous = false;

		if (explicitStatus !== null && explicitStatus !== prevStatus) {
			if (isOpenStatus(explicitStatus)) {
				// Regressive reopen attempt (`completed|failed|unknown -> pending|in_progress`): NEVER reopen!
				anomalous = true;
			} else if (
				(prevStatus === "completed" && explicitStatus === "failed") ||
				(prevStatus === "failed" && explicitStatus === "completed")
			) {
				// Contradictory terminal outcomes (`completed <-> failed`): degrade outcome to `unknown` so Studio
				// never presents contradictory evidence as an ordinary successful lifecycle!
				nextStatus = "unknown";
				anomalous = true;
			} else if (prevStatus === "unknown" && (explicitStatus === "completed" || explicitStatus === "failed")) {
				// Already degraded to contradictory/unknown: never revert to claiming definite success/failure.
				anomalous = true;
			}
		}

		if (anomalous && !rec.anomalyNotified) {
			rec.anomalyNotified = true;
			emissions.push({ kind: "notice", name: "tool_lifecycle_anomaly" });
		}

		// Apply legitimate metadata updates (omitted/null status or same terminal status); skip mutating presentation
		// on rejected/contradictory status traffic so anomalous reports do not overwrite settled presentation.
		if (!anomalous) {
			applyMetadataPatch(rec.meta, variant, update);
		}
		const proj = projectPresentation(rec.meta);
		const statusChanged = nextStatus !== prevStatus;
		const metaChanged = !anomalous && !sameProjection(rec.lastEmitted, proj);
		rec.status = nextStatus;

		if (statusChanged || metaChanged) {
			rec.lastEmitted = proj;
			emissions.push({
				kind: "tool",
				occurrence: rec.occurrence,
				projectedCallId: rec.projectedCallId,
				name: proj.name,
				category: proj.category,
				status: nextStatus,
				fields: proj.fields,
			});
		}
		return emissions;
	}

	#markDegraded(reason: string, emissions: AcpToolLifecycleEmissionV0[]): void {
		this.#degraded = true;
		this.#degradedReason = reason;
		if (!this.#degradedNotified) {
			this.#degradedNotified = true;
			emissions.push({ kind: "notice", name: "tool_tracking_degraded" });
		}
	}

	/** Emit an unadmitted open tool call honestly as `status: "unknown"` with `projectedCallId: null`. */
	#emitUnadmittedOpen(
		proj: ProjectedSignature,
		peekNextSeq: () => number,
		reason: string,
	): AcpToolLifecycleEmissionV0[] {
		const emissions: AcpToolLifecycleEmissionV0[] = [];
		this.#unadmittedOpen = true;
		this.#markDegraded(reason, emissions);
		const occurrence = peekNextSeq() + emissions.length;
		emissions.push({
			kind: "tool",
			occurrence,
			projectedCallId: null,
			name: proj.name,
			category: proj.category,
			status: "unknown",
			fields: proj.fields,
		});
		return emissions;
	}

	/**
	 * Emit an uncorrelated report when retained state is insufficient to establish whether an update belongs to an
	 * earlier evicted/unadmitted occurrence or a fresh one. Preserves the reported outcome (`completed` / `failed` /
	 * `update`) while explicitly refusing to establish a correlated tool lifecycle outcome.
	 */
	#emitUncorrelated(
		reportedStatus: AcpToolStatusV0 | null,
		proj: ProjectedSignature,
		reason: string,
	): AcpToolLifecycleEmissionV0[] {
		const emissions: AcpToolLifecycleEmissionV0[] = [];
		this.#markDegraded(reason, emissions);
		const name: AcpToolUncorrelatedReportNameV0 =
			reportedStatus === "completed"
				? "uncorrelated_tool_completed"
				: reportedStatus === "failed"
					? "uncorrelated_tool_failed"
					: "uncorrelated_tool_update";
		const pathFields: AcpToolPathFieldV0[] = proj.fields
			.filter((f) => f.label === "Path")
			.map((f) => ({ label: "Path" as const, text: f.text }));
		emissions.push({
			kind: "uncorrelated",
			name,
			category: proj.category,
			status: reportedStatus === null ? "reported" : "unknown",
			fields: pathFields,
		});
		return emissions;
	}

	#allocateProjectedId(): string {
		this.#callOrdinal += 1;
		return `acp-t${this.#turnOrdinal}-${this.#callOrdinal}`;
	}

	/** Reserve active-map count and byte budget, evicting oldest settled entries first, never evicting active calls. */
	#reserveActiveCapacity(idBytes: number): boolean {
		if (this.#active.size >= this.#maxActive) return false;
		if (this.#activeIdBytes + idBytes > this.#maxNativeIdBytes) return false;
		while (this.#activeIdBytes + this.#settledIdBytes + idBytes > this.#maxNativeIdBytes && this.#settled.size > 0) {
			this.#evictOldestSettled();
		}
		return this.#activeIdBytes + this.#settledIdBytes + idBytes <= this.#maxNativeIdBytes;
	}

	/** Reserve settled-map count and byte budget, evicting oldest settled entries FIFO, never evicting active calls. */
	#reserveSettledCapacity(idBytes: number): boolean {
		if (this.#maxSettled <= 0 || this.#activeIdBytes + idBytes > this.#maxNativeIdBytes) {
			this.#settledEvicted = true;
			return false;
		}
		while (
			(this.#settled.size >= this.#maxSettled ||
				this.#activeIdBytes + this.#settledIdBytes + idBytes > this.#maxNativeIdBytes) &&
			this.#settled.size > 0
		) {
			this.#evictOldestSettled();
		}
		if (
			this.#settled.size >= this.#maxSettled ||
			this.#activeIdBytes + this.#settledIdBytes + idBytes > this.#maxNativeIdBytes
		) {
			this.#settledEvicted = true;
			return false;
		}
		return true;
	}

	#evictOldestSettled(): void {
		const oldest = this.#settled.entries().next().value as [string, TrackedToolRecord] | undefined;
		if (oldest === undefined) return;
		this.#settled.delete(oldest[0]);
		this.#settledIdBytes -= oldest[1].nativeIdBytes;
		this.#settledEvicted = true;
	}
}
