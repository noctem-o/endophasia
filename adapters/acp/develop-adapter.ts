// Live ACP v1 operational adapter (`AcpDevelopAdapterV0`).
//
// Implements `EndoDevelopLiveAdapterV0` (`runtime/contracts/develop-adapter.ts`) on top of the existing `AcpClientV0`
// transport (`adapters/acp/client.ts`):
// - `source: "acp-live"`, `harness.family: "acp"`, `synthetic: false`, `controlPath: "acp-live-controller"`,
//   `everydayAuthority: { controlPath: "acp-live-controller", source: "acp-live" }`.
// - Explicit launch of an independently owned ACP v1 agent process via `AcpClientV0.connect()` (never shell-interpolated,
//   explicit child environment, fs/* and terminal/* disabled).
// - Preserves ACP's real native semantics without manufacturing parity:
//   - Agent-local session ID qualified by launched process instance (`endo.session.acp.<instance>.<id>`).
//   - Idle-only text prompting (`delivery: "idle-only"`, `yieldsTurnId: false`).
//   - No fabricated native turn IDs (`activeTurn.turnId: null`); uses an explicit controller-observed local run ref only
//     for internal correlation.
//   - `steer`, `queue`, `resume`, `nativeCommand`, and `attachments` remain explicitly unsupported.
//   - Exact Studio `stop` remains `unavailable` because ACP v1 `session/cancel` is an unacknowledged session-scoped
//     notification without a turn target; terminal-owned cancellation is exposed honestly via `requestTerminalCancel()`.
//   - Native `session/request_permission` requests flow through `endoEvaluateNativeApprovalV0` (never auto-approved by
//     Everyday authority, one-shot decisions preferred, duplicate/malformed/foreign/stale requests fail closed).
// - Durable ACP evidence stays strictly free of raw conversational text, thoughts, tool titles/content, plan text, and
//   permission labels (`adapters/acp/client.ts` + `translate.ts`). Live presentation state is held in memory only and
//   cleared on disconnect/close.

import { randomBytes } from "node:crypto";
import { resolve } from "node:path";
import {
	ENDO_DEVELOP_ADAPTER_DESCRIPTOR_SCHEMA_V0,
	ENDO_DEVELOP_ADAPTER_OBSERVATION_SCHEMA_V0,
	ENDO_DEVELOP_ADAPTER_SCHEMA_V0,
	type EndoAdapterCapabilityEntryV0,
	type EndoAdapterConnectionStateV0,
	type EndoAdapterCoordinationRefsV0,
	type EndoAdapterProcessCleanupV0,
	type EndoAdapterSessionIdentityV0,
	type EndoAdapterSessionStateV0,
	type EndoAdapterStateClaimV0,
	type EndoAdapterTurnStateV0,
	type EndoDevelopAdapterDescriptorV0,
	type EndoDevelopAdmissionDecisionV0,
	type EndoDevelopAuthorityProofV0,
	type EndoDevelopDispatchOutcomeV0,
	type EndoDevelopNativeApprovalDecisionV0,
	type EndoDevelopNativeApprovalOutcomeV0,
	type EndoDevelopNativeApprovalRequestV0,
	type EndoDevelopObservationBodyV0,
	type EndoDevelopObservationV0,
	type EndoDevelopOperationRequestV0,
	type EndoDevelopSessionSnapshotV0,
	endoAdapterSessionKeyV0,
} from "../../protocol/develop-adapter.ts";
import { type EndoEventSourceV0, type EndoEventV0, validateEndoEventV0 } from "../../protocol/event.ts";
import type { EndoCapabilityStateV0, EndoHarnessFingerprintRecordV0 } from "../../protocol/harness.ts";
import type { JsonValueV0 } from "../../protocol/primitives.ts";
import {
	ENDO_WORKBENCH_KINDS_V0,
	type EndoWorkbenchKindV0,
	type EndoWorkbenchTerminalCommandV0,
	endoWorkbenchPayloadProblemV0,
} from "../../protocol/workbench.ts";
import type { EndoWorkbenchNativeConfigurationV0 } from "../../protocol/workbench-http.ts";
import { canonicalEndoJsonV0, sha256HexV0 } from "../../runtime/contracts/canonical-json.ts";
import {
	type EndoDevelopAdmissionOptionsV0,
	type EndoDevelopCloseOutcomeV0,
	type EndoDevelopLiveAdapterV0,
	EndoObservationGuardV0,
	endoDevelopCapabilityFromStateV0,
	endoDevelopFingerprintRefV0,
	endoEvaluateDevelopAdmissionV0,
	endoEvaluateNativeApprovalV0,
} from "../../runtime/contracts/develop-adapter.ts";
import { endoDigestKeyFromEnvironmentV0 } from "../../storage/digest-key.ts";
import type { EndoDurableEventStoreV0 } from "../../storage/event-store.ts";
import { readEndoAttachmentResumeV0 } from "../../storage/event-store-read.ts";
import { openEndoHarnessRegistryV0 } from "../../storage/harness-registry.ts";
import { attachEndoEventStoreWriterV0, type EndoEventStoreWriterV0 } from "../../storage/store-format-write.ts";
import type { ProcessCleanupV0, ProcessExitV0, ProcessScopeV0 } from "../rpc-jsonl/process-group.ts";
import { acpChangeV0, buildAcpHandshakeCapabilityEvidenceV0 } from "./capabilities.ts";
import {
	ACP_DEFAULT_MAX_PENDING_PERMISSIONS_V0,
	ACP_MAX_PENDING_PERMISSIONS_CEILING_V0,
	ACP_MAX_PERMISSION_OPTIONS_V0,
	AcpClientV0,
	type AcpInitializeEvidenceV0,
	type AcpLiveUpdateEventV0,
	type AcpPermissionHandlerAnswerV0,
	type AcpPermissionOverflowInfoV0,
	type AcpSessionCapabilitiesV0,
	AcpTimeoutErrorV0,
	type AcpTurnSettlementV0,
	acpPermissionEndedByAgentV0,
} from "./client.ts";
import { acpConfigurationDigestV0, fingerprintAcpRuntimeV0, resolveAcpExecutableV0 } from "./identity.ts";
import {
	ACP_KNOWN_APPROVAL_KINDS_V0,
	ACP_MAX_PENDING_PERMISSION_BYTES_V0,
	type AcpOfferedPermissionOptionV0,
	type AcpPermissionOptionKindV0,
	acpPendingPermissionBytesV0,
	encodeAcpPermissionResponseV0,
	type ParsedAcpPermissionRequestV0,
	parseAcpPermissionRequestV0,
} from "./native-permissions.ts";
import {
	ACP_LIFECYCLE_PRODUCER_PREFIX_V0,
	ACP_RECORDING_PRODUCER_PREFIX_V0,
	type AcpStopReasonV0,
	acpEndoSessionIdV0,
	isRecord,
} from "./translate.ts";
import type { acp } from "./vendor.ts";

export const ACP_LIVE_CONTROL_PATH_V0 = "acp-live-controller";

export interface AcpLiveAgentInfoV0 {
	readonly name: string | null;
	readonly title: string | null;
	readonly version: string | null;
}

export interface AcpLiveContextUsageV0 {
	readonly used: number;
	readonly size: number;
	readonly cost: { readonly amount: number; readonly currency: string } | null;
}

export interface AcpLivePlanSummaryV0 {
	readonly total: number;
	readonly pending: number;
	readonly inProgress: number;
	readonly completed: number;
	readonly entries: readonly { readonly content: string; readonly status: string; readonly priority: string }[];
}

type AcpSelectors = NonNullable<EndoWorkbenchNativeConfigurationV0["selectors"]>;
type AcpLiveConfigurationV0 = EndoWorkbenchNativeConfigurationV0 & { readonly selectors: AcpSelectors };

export interface AcpLivePendingPermissionV0 {
	readonly requestId: string;
	readonly toolCallId: string | null;
	readonly toolTitle: string | null;
	readonly toolKind: string | null;
	readonly summary: string;
	readonly offersPersistentPolicy: boolean;
	readonly options: readonly AcpOfferedPermissionOptionV0[];
	readonly normalized: EndoDevelopNativeApprovalRequestV0;
}

export interface AcpRecentPermissionV0 {
	readonly requestId: string;
	readonly toolCallId: string | null;
	readonly resolution: "accepted" | "declined" | "cancelled";
	readonly chosenOptionKind: AcpPermissionOptionKindV0 | null;
	readonly code: string | null;
	readonly resolvedAtMs: number;
}

export type AcpCancelSettlementStateV0 =
	| "none"
	| "requested"
	| "notification-sent"
	| "agent-reported-cancelled"
	| "completed-despite-cancel"
	| "transport-lost"
	| "process-ended";

/** Memory-only live view of an ACP v1 session (never persisted into canonical evidence). */
export interface AcpLiveViewV0 {
	readonly protocolVersion: number | null;
	readonly agentInfo: AcpLiveAgentInfoV0;
	readonly sessionId: string | null;
	readonly sessionCapabilities: AcpSessionCapabilitiesV0;
	readonly reportedModel: string | null;
	readonly currentModeId: string | null;
	readonly configuration: AcpLiveConfigurationV0 | null;
	readonly contextUsage: AcpLiveContextUsageV0 | null;
	readonly contextReportedAtMs: number | null;
	readonly plan: AcpLivePlanSummaryV0 | null;
	readonly runActive: boolean;
	readonly localRunRef: string | null;
	readonly lastStopReason: AcpStopReasonV0 | null;
	/** Why the last turn ended without a stop reason. Null when it had one, and while a turn is open. */
	readonly lastTurnFailure: AcpTurnFailureV0 | null;
	readonly cancelState: AcpCancelSettlementStateV0;
	readonly pendingPermissions: readonly AcpLivePendingPermissionV0[];
	readonly recentPermissions: readonly AcpRecentPermissionV0[];
	readonly pendingPermissionLimit: number;
	readonly pendingPermissionBytes: number;
	readonly permissionOverflowCount: number;
	readonly lastPermissionOverflowReason: "pending-limit" | "option-limit" | "byte-limit" | null;
}

export type AcpNativePermissionDecisionInputV0 = {
	readonly decision: EndoDevelopNativeApprovalDecisionV0;
	readonly selectedOptionId?: string | null;
};

export type AcpNativePermissionHandlerV0 = (
	request: AcpLivePendingPermissionV0,
	signal: AbortSignal,
) => Promise<AcpNativePermissionDecisionInputV0 | null>;

export interface AcpDevelopAdapterOptionsV0 {
	/** Store root directory for this attachment's event store and harness registry. */
	readonly root: string;
	/** Attachment identifier (well-formed dotted kind, e.g. `acp.default`). */
	readonly attachmentId: string;
	/** Launch identifier for this run. Default: random 16-hex. */
	readonly launchId?: string;
	/** Explicit workspace directory bound to this owned session (absolute). */
	readonly projectScope: string;
	/** ACP agent executable path or bare command name (resolved on PATH; never shell-interpolated). */
	readonly command: string;
	/** Explicit argv passed to the ACP agent executable. Default: `[]`. */
	readonly args?: readonly string[];
	/** Complete environment passed to the child process. Never inherits unrelated credentials. */
	readonly env: Readonly<Record<string, string>>;
	/** Optional containment scope (`ProcessScopeV0`). */
	readonly scope?: ProcessScopeV0;
	/** Optional interactive terminal native-permission handler; if omitted, all permission requests fail closed. */
	readonly onNativePermissionRequest?: AcpNativePermissionHandlerV0;
	/** Maximum concurrently pending native permissions admitted per session. Default 8 (range 1..20). */
	readonly maxPendingPermissions?: number;
	/** Per-request timeout for `initialize` and `session/new`. Default: 30_000 ms. */
	readonly requestTimeoutMs?: number;
	/** Prompt turn wait timeout. Default: 600_000 ms. On timeout, attachment stays blocked until turn settles or closes. */
	readonly promptTimeoutMs?: number;
	/** How long a dispatch waits for the agent's input to take the whole prompt before its outcome is unknown. Default: 5_000 ms. */
	readonly promptWriteTimeoutMs?: number;
	/** Teardown grace period per close stage. Default: 2_000 ms. */
	readonly closeGraceMs?: number;
	/** Max single NDJSON line bytes accepted from stdout. Default: 4 MiB. */
	readonly maxLineBytes?: number;
	/** Optional evidence staleness hook. */
	readonly staleEvidenceReason?: () => string | null;
	/** Clock override for deterministic tests. */
	readonly now?: () => number;
	/** Optional runtime fingerprinting override for deterministic opening-window tests. */
	readonly fingerprintRuntime?: typeof fingerprintAcpRuntimeV0;
}

const UNSAFE_TERMINAL_CHARS = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g;
const sanitizeText = (value: string, max: number): string =>
	value.replace(UNSAFE_TERMINAL_CHARS, " ").trim().slice(0, max);
const sanitizeOptional = (value: unknown, max: number): string | null => {
	if (typeof value !== "string") return null;
	const cleaned = sanitizeText(value, max);
	return cleaned.length > 0 ? cleaned : null;
};

function summarizeCleanup(cleanup: ProcessCleanupV0 | null): EndoAdapterProcessCleanupV0 {
	if (cleanup === null) {
		return { boundary: "unverified", result: "unverified", remainingProcesses: null, scopeName: null };
	}
	if (cleanup.boundary === "scope") {
		if (cleanup.result === "confirmed") {
			return { boundary: "scope", result: "confirmed", remainingProcesses: 0, scopeName: cleanup.unit };
		}
		return {
			boundary: "scope",
			result: "incomplete",
			remainingProcesses: cleanup.remaining,
			scopeName: cleanup.unit,
		};
	}
	return {
		boundary: "process-group",
		result: cleanup.result,
		remainingProcesses: null,
		scopeName: null,
	};
}

/**
 * How a turn ended when the agent gave no stop reason. `agent-refused` is the agent's own answer, with its JSON-RPC error code:
 * its message and data are never kept. The others are what was seen from here, and leave the turn's outcome unknown.
 */
export type AcpTurnFailureV0 =
	| { readonly kind: "agent-refused"; readonly errorCode: number }
	| { readonly kind: "process-ended" | "no-valid-answer"; readonly errorCode: null };

/** ACP v1 `ErrorCode`: authentication is required before the operation can be performed. */
const ACP_AUTH_REQUIRED_CODE = -32000;
const ACP_MAX_LIVE_CONFIG_OPTIONS = 32;
const ACP_MAX_LIVE_CONFIG_CHOICES = 16;
/** An inert identifier. `[`, `]` and `@` are in because providers use them in model names: `sonnet[1m]`, `opus@20260101`. */
const configurationId = (x: unknown, limit: number): string | null =>
	typeof x === "string" && x.length <= limit && /^[A-Za-z0-9_][A-Za-z0-9._:/+@[\]-]*$/.test(x) ? x : null;
/** Nobody chose this: the adapter ended the request itself. */
const ACP_CANCELLED_BY_ADAPTER: AcpPermissionHandlerAnswerV0 = {
	outcome: { outcome: "cancelled" },
	decidedBy: "adapter-default",
};
const projectedConfigKeys = new Set(["id", "category", "type", "currentValue", "name"]);

function parseConfigOptionsForLiveView(
	raw: readonly unknown[],
	source: AcpLiveConfigurationV0["source"],
	observedAtMs: number,
): AcpLiveConfigurationV0 {
	type Candidate = number | "ambiguous" | null;
	const add = (previous: Candidate, index: number): Candidate => (previous === null ? index : "ambiguous");
	let model: Candidate = null;
	let modelId: Candidate = null;
	let uncategorisedModelId = false;
	let effort: Candidate = null;
	let mode: Candidate = null;
	for (const [index, entry] of raw.entries()) {
		if (!isRecord(entry)) continue;
		if (entry.category === "model") model = add(model, index);
		if (entry.category === "thought_level") effort = add(effort, index);
		if (entry.category === "mode") mode = add(mode, index);
		if (entry.id === "model") {
			modelId = add(modelId, index);
			if (entry.category == null) uncategorisedModelId = true;
		}
	}
	const options: AcpLiveConfigurationV0["options"][number][] = [];
	const projected = new Map<number, number>();
	let partial = raw.length > ACP_MAX_LIVE_CONFIG_OPTIONS;
	for (const [index, entry] of raw.slice(0, ACP_MAX_LIVE_CONFIG_OPTIONS).entries()) {
		if (!isRecord(entry)) {
			partial = true;
			continue;
		}
		const id = configurationId(entry.id, 128);
		const type = entry.type;
		if (id === null || (type !== "select" && type !== "boolean")) {
			partial = true;
			continue;
		}
		const category = configurationId(entry.category, 64);
		const currentValue =
			type === "boolean" && typeof entry.currentValue === "boolean"
				? entry.currentValue
				: type === "select"
					? configurationId(entry.currentValue, 128)
					: null;
		if (
			currentValue === null ||
			(entry.category != null && category === null) ||
			entry.name !== id ||
			Object.entries(entry).some(
				([key, value]) =>
					value != null && !projectedConfigKeys.has(key) && !(type === "select" && key === "options"),
			)
		)
			partial = true;
		const choices: string[] | null = type === "select" ? [] : null;
		if (choices !== null && Array.isArray(entry.options)) {
			for (const item of entry.options.slice(0, ACP_MAX_LIVE_CONFIG_CHOICES)) {
				const members = isRecord(item) && Array.isArray(item.options) ? item.options : [item];
				if (members[0] !== item) partial = true;
				const room = ACP_MAX_LIVE_CONFIG_CHOICES - choices.length;
				if (members.length > room) partial = true;
				for (const member of members.slice(0, room)) {
					const choice = isRecord(member) ? configurationId(member.value, 128) : null;
					if (choice === null || !isRecord(member)) {
						partial = true;
						continue;
					}
					if (
						member.name !== choice ||
						Object.entries(member).some(([key, value]) => value != null && key !== "value" && key !== "name")
					)
						partial = true;
					choices.push(choice);
				}
			}
			if (entry.options.length > ACP_MAX_LIVE_CONFIG_CHOICES) partial = true;
		}
		projected.set(index, options.length);
		options.push({ id, category, type, currentValue, choices });
	}
	const selector = (candidate: Candidate, allowBoolean = false): AcpSelectors["model"] => {
		if (candidate === "ambiguous") return { standing: "ambiguous" };
		const option = candidate === null ? undefined : projected.get(candidate);
		const value = option === undefined ? null : options[option]?.currentValue;
		return option !== undefined && (typeof value === "string" || (allowBoolean && typeof value === "boolean"))
			? { standing: "resolved", option }
			: { standing: "unavailable" };
	};
	return {
		source,
		observedAtMs,
		optionCount: raw.length,
		coverage: partial ? "partial" : "complete",
		validity: "current",
		selectors: {
			model: selector(model ?? (uncategorisedModelId ? modelId : null)),
			effort: selector(effort),
			mode: selector(mode, true),
		},
		options,
	};
}

/** The value the agent currently reports for one selector: what is selected, never what a turn actually used. */
export function acpReportedSelectorV0(
	configuration: AcpLiveConfigurationV0 | null,
	kind: "model" | "effort",
): string | null {
	if (configuration?.validity !== "current") return null;
	const selector = configuration.selectors[kind];
	const value = selector.standing === "resolved" ? configuration.options[selector.option]?.currentValue : null;
	return typeof value === "string" ? value : null;
}

function lastKnownConfiguration(configuration: AcpLiveConfigurationV0): AcpLiveConfigurationV0 {
	return {
		...configuration,
		validity: "last-known",
		selectors: {
			model: { standing: "unavailable" },
			effort: { standing: "unavailable" },
			mode: { standing: "unavailable" },
		},
	};
}

function parsePlanForLiveView(raw: unknown): AcpLivePlanSummaryV0 | null {
	if (!isRecord(raw) || !Array.isArray(raw.entries)) return null;
	let pending = 0;
	let inProgress = 0;
	let completed = 0;
	const entries: { content: string; status: string; priority: string }[] = [];
	for (const entry of raw.entries) {
		if (!isRecord(entry)) continue;
		const status = sanitizeOptional(entry.status, 32) ?? "unknown";
		if (status === "pending") pending += 1;
		else if (status === "in_progress") inProgress += 1;
		else if (status === "completed") completed += 1;
		if (entries.length < 32) {
			entries.push({
				content: sanitizeOptional(entry.content, 256) ?? "",
				status,
				priority: sanitizeOptional(entry.priority, 32) ?? "medium",
			});
		}
	}
	return { total: raw.entries.length, pending, inProgress, completed, entries };
}

interface PendingPermissionEntry {
	readonly parsed: ParsedAcpPermissionRequestV0;
	readonly view: AcpLivePendingPermissionV0;
	readonly abort: AbortController;
	readonly bytes: number;
}

interface ActiveRunState {
	/** Controller-observed local correlation reference ONLY; never presented as a native ACP turn ID. */
	readonly localRef: string;
	state: EndoAdapterTurnStateV0;
	stopRequested: boolean;
	timedOut: boolean;
}

/**
 * Live ACP v1 operational adapter implementing `EndoDevelopLiveAdapterV0`.
 */
export class AcpDevelopAdapterV0 implements EndoDevelopLiveAdapterV0 {
	readonly #o: AcpDevelopAdapterOptionsV0;
	readonly #launchId: string;
	readonly #now: () => number;

	#instanceId: string;
	#client: AcpClientV0 | null = null;
	#store: EndoDurableEventStoreV0 | null = null;
	#writer: EndoEventStoreWriterV0 | null = null;
	#adapterSeqOffset = 0;
	#lifecycleSeqOffset = 0;
	#workbenchSeq = 0;
	#workbenchCounter = 0;

	#fingerprint: EndoHarnessFingerprintRecordV0 | null = null;
	#capabilityState: EndoCapabilityStateV0 | null = null;
	#initialFingerprintId: string | null = null;
	#customStaleReason: string | null = null;

	#initialize: AcpInitializeEvidenceV0 | null = null;
	#agentInfo: AcpLiveAgentInfoV0 = { name: null, title: null, version: null };
	#sessionId: string | null = null;
	#sessionCapabilities: AcpSessionCapabilitiesV0 = { list: false, resume: false, close: false };
	#currentModeId: string | null = null;
	#configuration: AcpLiveConfigurationV0 | null = null;
	#contextReportedAtMs: number | null = null;
	#invalidConfigUpdate = false;
	#receivedConfigUpdate = false;
	#receivedModeUpdate = false;
	#contextUsage: AcpLiveContextUsageV0 | null = null;
	#plan: AcpLivePlanSummaryV0 | null = null;

	#activeRun: ActiveRunState | null = null;
	#runCounter = 0;
	#promptInFlight = false;
	#promptEpoch = 0;
	#promptUncertain = false;
	#lastStopReason: AcpStopReasonV0 | null = null;
	#lastTurnFailure: AcpTurnFailureV0 | null = null;
	#cancelState: AcpCancelSettlementStateV0 = "none";

	#opening = false;
	#connected = false;
	#disconnectedReason: string | null = "ACP adapter has not opened a live session yet.";
	#closed = false;
	#closing: Promise<EndoDevelopCloseOutcomeV0> | null = null;
	#cleanup: EndoAdapterProcessCleanupV0 = {
		boundary: "unverified",
		result: "unverified",
		remainingProcesses: null,
		scopeName: null,
	};

	readonly #maxPendingPermissions: number;
	readonly #consumedAuthorizations = new Set<string>();
	readonly #consumedPermissions = new Set<string>();
	readonly #pendingPermissions = new Map<string, PendingPermissionEntry>();
	readonly #recentPermissions: AcpRecentPermissionV0[] = [];
	#pendingPermissionBytes = 0;
	#permissionOverflowCount = 0;
	#lastPermissionOverflowReason: "pending-limit" | "option-limit" | "byte-limit" | null = null;
	#permissionSeq = 0;

	readonly #guard: EndoObservationGuardV0;
	readonly #listeners = new Set<(observation: EndoDevelopObservationV0) => void>();
	readonly #liveUpdateListeners = new Set<(event: AcpLiveUpdateEventV0) => void>();
	readonly #runEndWaiters = new Set<(state: EndoAdapterTurnStateV0 | "disconnected") => void>();
	readonly #coordination: EndoAdapterCoordinationRefsV0 = {
		parentSession: null,
		children: [],
		taskBindings: [],
	};

	constructor(options: AcpDevelopAdapterOptionsV0) {
		this.#o = options;
		const limit = options.maxPendingPermissions ?? ACP_DEFAULT_MAX_PENDING_PERMISSIONS_V0;
		if (!Number.isInteger(limit) || limit < 1 || limit > ACP_MAX_PENDING_PERMISSIONS_CEILING_V0) {
			throw new RangeError(
				`maxPendingPermissions must be an integer between 1 and ${ACP_MAX_PENDING_PERMISSIONS_CEILING_V0}`,
			);
		}
		this.#maxPendingPermissions = limit;
		this.#launchId = options.launchId ?? randomBytes(8).toString("hex");
		this.#instanceId = randomBytes(8).toString("hex");
		this.#now = options.now ?? Date.now;
		this.#guard = new EndoObservationGuardV0({
			source: "acp-live",
			attachmentId: options.attachmentId,
			instanceId: this.#instanceId,
			sessionKey: endoAdapterSessionKeyV0(this.#sessionIdentity()),
		});
	}

	get instanceId(): string {
		return this.#instanceId;
	}

	get launchId(): string {
		return this.#launchId;
	}

	get sessionId(): string | null {
		return this.#sessionId;
	}

	get endoSessionId(): string | null {
		if (this.#sessionId === null || this.#client === null) return null;
		return acpEndoSessionIdV0(this.#client.instanceId, this.#sessionId);
	}

	get runActive(): boolean {
		return this.#activeRun !== null || this.#promptInFlight;
	}

	get promptIdleEpoch(): number | null {
		return this.#connected &&
			this.#activeRun === null &&
			!this.#promptInFlight &&
			!this.#promptUncertain &&
			this.#client?.connected === true &&
			this.#client?.runOpen === false
			? this.#promptEpoch
			: null;
	}

	get runEpoch(): number | null {
		return this.#connected ? this.#promptEpoch : null;
	}

	get initializeEvidence(): AcpInitializeEvidenceV0 | null {
		return this.#initialize;
	}

	get fingerprint(): EndoHarnessFingerprintRecordV0 | null {
		return this.#fingerprint;
	}

	get capabilityState(): EndoCapabilityStateV0 | null {
		return this.#capabilityState;
	}

	/** Underlying ACP client pending permission count (exposed for D05 resource-bound verification). */
	get clientPendingPermissionCount(): number {
		return this.#client?.pendingPermissionCount ?? 0;
	}

	/** Memory-only live view for DEVELOP presentation and CLI inspection. */
	liveView(): AcpLiveViewV0 {
		return {
			protocolVersion: this.#initialize?.protocolVersion ?? null,
			agentInfo: { ...this.#agentInfo },
			sessionId: this.#sessionId,
			sessionCapabilities: { ...this.#sessionCapabilities },
			reportedModel: acpReportedSelectorV0(this.#configuration, "model"),
			currentModeId: this.#currentModeId,
			configuration: this.#configuration === null ? null : structuredClone(this.#configuration),
			contextReportedAtMs: this.#contextReportedAtMs,
			contextUsage:
				this.#contextUsage === null
					? null
					: {
							used: this.#contextUsage.used,
							size: this.#contextUsage.size,
							cost: this.#contextUsage.cost === null ? null : { ...this.#contextUsage.cost },
						},
			plan: this.#plan === null ? null : { ...this.#plan, entries: this.#plan.entries.map((e) => ({ ...e })) },
			runActive: this.runActive,
			localRunRef: this.#activeRun?.localRef ?? null,
			lastStopReason: this.#lastStopReason,
			lastTurnFailure: this.#lastTurnFailure,
			cancelState: this.#cancelState,
			pendingPermissions: [...this.#pendingPermissions.values()].map((e) => ({
				...e.view,
				options: [...e.view.options],
			})),
			recentPermissions: [...this.#recentPermissions],
			pendingPermissionLimit: this.#maxPendingPermissions,
			pendingPermissionBytes: this.#pendingPermissionBytes,
			permissionOverflowCount: this.#permissionOverflowCount,
			lastPermissionOverflowReason: this.#lastPermissionOverflowReason,
		};
	}

	/** Subscribe to validated memory-only ACP live updates (private presentation only). */
	subscribeLiveUpdates(listener: (event: AcpLiveUpdateEventV0) => void): () => void {
		this.#liveUpdateListeners.add(listener);
		return () => {
			this.#liveUpdateListeners.delete(listener);
		};
	}

	/** Wait for the current open run (if any) to settle or disconnect, bounded by `timeoutMs`. */
	waitForRunSettled(timeoutMs = 30_000): Promise<EndoAdapterTurnStateV0 | "idle" | "disconnected" | "timeout"> {
		if (!this.#connected) return Promise.resolve("disconnected");
		if (this.#activeRun === null && !this.#promptInFlight) return Promise.resolve("idle");
		return new Promise((done) => {
			let settled = false;
			const finish = (result: EndoAdapterTurnStateV0 | "disconnected" | "timeout") => {
				if (settled) return;
				settled = true;
				clearTimeout(timer);
				this.#runEndWaiters.delete(onEnd);
				done(result);
			};
			const onEnd = (state: EndoAdapterTurnStateV0 | "disconnected") => finish(state);
			const timer = setTimeout(() => finish("timeout"), timeoutMs);
			timer.unref();
			this.#runEndWaiters.add(onEnd);
		});
	}

	/**
	 * Open the live ACP v1 connection:
	 * 1. Attach to the durable event store under its writer lock (fail closed if sealed).
	 * 2. Resolve the explicit ACP executable without shell interpolation.
	 * 3. Launch via `AcpClientV0.connect()` (negotiate ACP v1 + `session/new`).
	 * 4. Collect runtime fingerprint, record handshake capability evidence in harness registry.
	 */
	async open(writer?: EndoEventStoreWriterV0): Promise<{
		sessionId: string;
		endoSessionId: string;
		initialize: AcpInitializeEvidenceV0;
		fingerprint: EndoHarnessFingerprintRecordV0;
		capabilityState: EndoCapabilityStateV0;
	}> {
		if (this.#closed) throw new Error("AcpDevelopAdapterV0 is closed and cannot be reopened.");
		if (this.#connected || this.#store !== null) {
			throw new Error("AcpDevelopAdapterV0 is already open.");
		}
		if (
			writer !== undefined &&
			(writer.root !== resolve(this.#o.root) || writer.attachment !== this.#o.attachmentId)
		) {
			throw new TypeError("ACP event writer must match the adapter's store root and attachment.");
		}
		if (writer === undefined) {
			writer = attachEndoEventStoreWriterV0(this.#o.root, this.#o.attachmentId);
			this.#writer = writer;
		}
		const openingInstance = this.#instanceId;
		try {
			this.#opening = true;
			this.#store = writer.store;
			const rec = this.#store.recovery();
			if (rec.sealed) {
				throw new Error(
					`Event store is sealed (frame ${String(rec.corruptAt)} failed verification); refusing to open a live ACP session without durable recording.`,
				);
			}
			this.#seedSequenceFromStore(writer);

			const resolved = await resolveAcpExecutableV0({
				command: this.#o.command,
				cwd: this.#o.projectScope,
				...(this.#o.env.PATH === undefined ? {} : { path: this.#o.env.PATH }),
			});
			if (resolved.resolvedPath === null) {
				throw new Error(
					`ACP agent command "${this.#o.command}" could not be resolved: ${resolved.reason ?? "not found"}`,
				);
			}

			const client = await AcpClientV0.connect(
				{
					launch: {
						command: resolved.resolvedPath,
						args: [...(this.#o.args ?? [])],
						cwd: this.#o.projectScope,
						env: { ...this.#o.env },
						...(this.#o.scope === undefined ? {} : { scope: this.#o.scope }),
					},
					attachment: this.#o.attachmentId,
					onEvent: (event) => this.#onAcpDurableEvent(event),
					onLiveUpdate: (event) => this.#onAcpLiveUpdate(event),
					onTurnSettled: (outcome) => this.#onAcpTurnSettled(outcome),
					onConnectionClosed: () => this.#onAcpConnectionClosed(),
					onProcessExit: (exit) => this.#onAcpProcessExit(exit),
					permissionHandler: (request, signal) => this.#onAcpPermissionRequest(request, signal),
					maxPendingPermissions: this.#maxPendingPermissions,
					onPermissionOverflow: (info) => this.#onAcpPermissionOverflow(info),
					...(this.#o.requestTimeoutMs === undefined ? {} : { requestTimeoutMs: this.#o.requestTimeoutMs }),
					...(this.#o.promptTimeoutMs === undefined ? {} : { promptTimeoutMs: this.#o.promptTimeoutMs }),
					...(this.#o.closeGraceMs === undefined ? {} : { closeGraceMs: this.#o.closeGraceMs }),
					...(this.#o.maxLineBytes === undefined ? {} : { maxLineBytes: this.#o.maxLineBytes }),
					now: () => new Date(this.#now()).toISOString().replace(/\.\d+Z$/, "Z"),
				},
				{ cwd: this.#o.projectScope },
			);
			this.#client = client;
			const openedAtMs = this.#now();
			this.#initialize = client.initialize;
			this.#sessionId = client.sessionId;
			this.#sessionCapabilities = client.sessionCapabilities;

			const info = isRecord(client.initialize.agentInfo) ? client.initialize.agentInfo : {};
			this.#agentInfo = {
				name: sanitizeOptional(info.name, 128),
				title: sanitizeOptional(info.title, 128),
				version: sanitizeOptional(info.version, 64),
			};

			// Collect runtime fingerprint bound to the exact resolved executable + runtime-reported version.
			const fingerprint = await (this.#o.fingerprintRuntime ?? fingerprintAcpRuntimeV0)({
				command: resolved.resolvedPath,
				attachment: this.#o.attachmentId,
				cwd: this.#o.projectScope,
				...(this.#agentInfo.version === null ? {} : { reportedVersion: this.#agentInfo.version }),
				now: () => new Date(this.#now()),
			});

			// Apply the older handshake snapshot only when no authoritative native replacement was received
			// during the opening window. An explicitly observed empty `config_option_update` (`[]`) establishes
			// `#receivedConfigUpdate = true` and must never be overwritten by the superseded handshake snapshot.
			const initialConfig = client.initialConfigOptions;
			if (openingInstance === this.#instanceId && initialConfig !== null && !this.#receivedConfigUpdate) {
				this.#configuration = parseConfigOptionsForLiveView(initialConfig, "session/new", openedAtMs);
				if (this.#invalidConfigUpdate) this.#configuration = lastKnownConfiguration(this.#configuration);
			}
			const initialModes = client.initialModes;
			if (openingInstance === this.#instanceId && isRecord(initialModes) && !this.#receivedModeUpdate) {
				this.#currentModeId = sanitizeOptional(initialModes.currentModeId, 128);
			}

			const capabilitiesDigest = sha256HexV0(
				canonicalEndoJsonV0(JSON.parse(JSON.stringify(client.initialize.agentCapabilities ?? null)) as JsonValueV0),
			);
			const configDigest = acpConfigurationDigestV0({
				command: resolved.resolvedPath,
				args: this.#o.args ?? [],
				cwd: this.#o.projectScope,
				protocolVersion: client.initialize.protocolVersion,
				capabilitiesDigest,
			});

			const at = new Date(this.#now()).toISOString();
			const built = buildAcpHandshakeCapabilityEvidenceV0({
				attachment: this.#o.attachmentId,
				fingerprint,
				configurationDigest: configDigest,
				protocolVersion: client.initialize.protocolVersion,
				sessionOpened: true,
				at,
			});

			const registry = openEndoHarnessRegistryV0(this.#o.root, this.#o.attachmentId);
			const prev = registry.last("fingerprint");
			const change = acpChangeV0({
				attachment: this.#o.attachmentId,
				previous: prev,
				current: fingerprint,
				at,
			});
			registry.appendIfMissing("fingerprint", fingerprint);
			registry.appendIfMissing("change", change);
			for (const ev of built.evidence) registry.appendIfMissing("evidence", ev);
			registry.appendIfMissing("state", built.capabilityState);

			if (this.#closed || !client.connected) {
				throw new Error("ACP transport closed before live attachment could be established.");
			}

			this.#fingerprint = fingerprint;
			this.#initialFingerprintId = fingerprint.id;
			this.#capabilityState = built.capabilityState;
			this.#opening = false;
			this.#connected = true;
			this.#disconnectedReason = null;
			this.#guard.rotateInstance(this.#instanceId, endoAdapterSessionKeyV0(this.#sessionIdentity()));
			const model = acpReportedSelectorV0(this.#configuration, "model");

			this.#emitObservation(
				{
					kind: "lifecycle",
					event: "session-attached",
					sessionState: "idle",
					turnState: null,
					detail: `ACP v1 session attached (${this.#agentInfo.name ?? "unnamed-acp-agent"}${model ? ` · ${model}` : ""})`,
				},
				"controller-observed",
			);

			return {
				sessionId: client.sessionId,
				endoSessionId: acpEndoSessionIdV0(client.instanceId, client.sessionId),
				initialize: client.initialize,
				fingerprint,
				capabilityState: built.capabilityState,
			};
		} catch (error) {
			this.#opening = false;
			this.#connected = false;
			if (this.#client !== null) {
				try {
					await this.#client.close();
					this.#cleanup = summarizeCleanup(this.#client.cleanup);
				} catch {}
				this.#client = null;
			}
			try {
				this.#writer?.close();
			} catch {}
			this.#store = null;
			this.#writer = null;
			this.#receivedConfigUpdate = false;
			this.#receivedModeUpdate = false;
			this.#contextUsage = null;
			this.#configuration = null;
			this.#contextReportedAtMs = null;
			this.#invalidConfigUpdate = false;
			this.#currentModeId = null;
			this.#disconnectedReason = error instanceof Error ? error.message : "Failed to open ACP session.";
			throw error;
		}
	}

	/** Rotate connection instance identity (invalidates prior proofs and flags stale observations). */
	rotateInstance(newInstanceId = randomBytes(8).toString("hex")): string {
		this.#cancelAllPendingPermissions("connection instance rotated");
		this.#instanceId = newInstanceId;
		this.#activeRun = null;
		this.#promptInFlight = false;
		this.#promptUncertain = false;
		this.#configuration = null;
		this.#invalidConfigUpdate = false;
		this.#receivedConfigUpdate = false;
		this.#receivedModeUpdate = false;
		this.#currentModeId = null;
		this.#contextUsage = null;
		this.#contextReportedAtMs = null;
		this.#promptEpoch += 1;
		this.#guard.rotateInstance(newInstanceId, endoAdapterSessionKeyV0(this.#sessionIdentity()));
		return newInstanceId;
	}

	/** Mark transport disconnected without claiming confirmed process termination. */
	markDisconnected(reason: string): void {
		if (!this.#connected && this.#disconnectedReason === reason) return;
		this.#connected = false;
		this.#disconnectedReason = reason;
		if (this.#activeRun !== null) {
			this.#cancelState = this.#activeRun.stopRequested ? "transport-lost" : this.#cancelState;
			this.#activeRun = null;
		}
		this.#promptInFlight = false;
		this.#cancelAllPendingPermissions(reason);
		this.#notifyRunWaiters("disconnected");
		this.#emitObservation(
			{
				kind: "lifecycle",
				event: "connection-lost",
				sessionState: "unknown",
				turnState: null,
				detail: sanitizeText(reason, 256),
			},
			"controller-observed",
		);
	}

	/** Mark capability evidence stale (e.g., runtime or config drift). */
	invalidateEvidence(reason: string): void {
		this.#customStaleReason = reason;
	}

	/** Inject an observation directly through `EndoObservationGuardV0` (for conformance tests). */
	injectGuardedObservation(obs: EndoDevelopObservationV0): void {
		const { accepted, gaps } = this.#guard.ingest(obs);
		for (const gap of gaps) {
			for (const listener of this.#listeners) listener(gap);
		}
		if (accepted !== null) {
			for (const listener of this.#listeners) listener(accepted);
		}
	}

	describe(): EndoDevelopAdapterDescriptorV0 {
		const session = this.#sessionIdentity();
		this.#guard.setSessionKey(endoAdapterSessionKeyV0(session));
		const conn = this.#connectionState();
		const connected = conn.state === "connected";
		const freshness = this.#evidenceFreshness();

		return {
			schemaVersion: ENDO_DEVELOP_ADAPTER_DESCRIPTOR_SCHEMA_V0,
			harness: {
				family: "acp",
				observedVersion: this.#fingerprint?.reported.version ?? this.#agentInfo.version ?? null,
			},
			synthetic: false,
			controlPath: ACP_LIVE_CONTROL_PATH_V0,
			everydayAuthority: { controlPath: ACP_LIVE_CONTROL_PATH_V0, source: "acp-live" },
			runtimeFingerprint: endoDevelopFingerprintRefV0(this.#fingerprint, "No ACP runtime fingerprint observed."),
			session,
			ownership:
				connected && this.#sessionId !== null
					? { status: "established", value: "direct", basis: "controller-observed", by: "endophasia" }
					: {
							status: "unavailable",
							reason:
								"Direct ownership holds only while Endophasia holds the live connection to its owned ACP process.",
						},
			attachment: {
				attachmentId: this.#o.attachmentId,
				launchId: this.#launchId,
				instanceId: this.#instanceId,
				projectScope: this.#o.projectScope,
			},
			capabilityState: this.#capabilityState,
			evidenceFreshness: freshness,
			operations: {
				prompt: {
					capability: this.#capFromState("acp.session.prompt"),
					delivery: "idle-only",
					yieldsTurnId: false,
				},
				steer: {
					capability: {
						standing: "unsupported",
						evidenceCapability: null,
						evidenceId: null,
						reason: "ACP v1 exposes no active-run steering method.",
					},
					delivery: "unsupported",
					requiresTargetTurnId: false,
					returnsReceiptId: false,
				},
				queue: {
					capability: {
						standing: "unsupported",
						evidenceCapability: null,
						evidenceId: null,
						reason: "ACP v1 exposes no follow-up queue method.",
					},
					delivery: "unsupported",
					returnsReceiptId: false,
				},
				stop: {
					capability: {
						standing: "unavailable",
						evidenceCapability: null,
						evidenceId: null,
						reason:
							"ACP v1 session/cancel targets the session without a native turn identifier or acknowledgement; exact Studio Stop is unavailable. Use terminal cancel instead.",
					},
					targeting: "untargeted-session-abort",
					requiresTargetTurnId: false,
					acknowledgementSemantics: "unknown",
				},
				resume: {
					capability: {
						standing: "unsupported",
						evidenceCapability: null,
						evidenceId: null,
						reason:
							"DEVELOP-ACP-LIVE-001 opens one fresh owned session per launch; automatic resume is not admitted.",
					},
					mode: "unsupported",
					replaysHistory: "unknown",
				},
				nativeCommand: {
					capability: {
						standing: "unsupported",
						evidenceCapability: null,
						evidenceId: null,
						reason: "ACP v1 exposes no governed programmatic native-command transport.",
					},
					transport: "unsupported",
					allowsArbitraryShell: false,
				},
				attachments: {
					supported: false,
					kinds: [],
					delivery: [],
					maxCount: null,
					maxBytesPerItem: null,
					requiresExplicitAdmission: true,
					allowsArbitraryPathRead: false,
				},
				nativeApprovals: {
					mode: "server-initiated-requests",
					knownKinds: ACP_KNOWN_APPROVAL_KINDS_V0,
					unknownPolicy: "fail-closed",
				},
				coordination: {
					canDiscoverChildren: false,
					reportsParentRef: false,
					delegationSupported: false,
				},
			},
		};
	}

	snapshot(): EndoDevelopSessionSnapshotV0 {
		const sessionKey = endoAdapterSessionKeyV0(this.#sessionIdentity());
		const connection = this.#connectionState();
		const connected = connection.state === "connected";
		const stateClaims: EndoAdapterStateClaimV0[] = [];
		if (connected) {
			const state: EndoAdapterSessionStateV0 =
				this.#pendingPermissions.size > 0
					? "waiting-approval"
					: this.#activeRun !== null || this.#promptInFlight
						? "active"
						: "idle";
			stateClaims.push({
				state,
				basis: "controller-observed",
				by: "endophasia",
				at: new Date(this.#now()).toISOString(),
			});
		}
		return {
			schemaVersion: ENDO_DEVELOP_ADAPTER_SCHEMA_V0,
			observedAt: new Date(this.#now()).toISOString(),
			sessionKey,
			attachment: {
				attachmentId: this.#o.attachmentId,
				launchId: this.#launchId,
				instanceId: this.#instanceId,
				projectScope: this.#o.projectScope,
			},
			connection,
			stateClaims,
			// ACP v1 has no native turn ID: `turnId` is ALWAYS null, and basis is explicitly `controller-observed`.
			activeTurn:
				connected && this.#activeRun !== null
					? { turnId: null, state: this.#activeRun.state, basis: "controller-observed" }
					: null,
			pendingNativeApprovalCount: connected ? this.#pendingPermissions.size : 0,
			processCleanup: this.#cleanup,
			coordination: this.#coordination,
		};
	}

	admitOperation(
		request: EndoDevelopOperationRequestV0,
		authority: EndoDevelopAuthorityProofV0 | null,
		options?: EndoDevelopAdmissionOptionsV0,
	): EndoDevelopAdmissionDecisionV0 {
		const base = endoEvaluateDevelopAdmissionV0({
			descriptor: this.describe(),
			snapshot: this.snapshot(),
			request,
			authority,
			options: { nowMs: this.#now(), ...options },
		});
		if (!base.admitted) return base;
		if (authority !== null && this.#consumedAuthorizations.has(authority.authorizationId)) {
			return {
				admitted: false,
				code: "authority-expired",
				reason: "Operator authorization proof was already consumed (single-use enforcement).",
			};
		}
		if (
			request.kind === "prompt" &&
			(this.#activeRun !== null || this.#promptInFlight || this.#promptUncertain || this.#client?.runOpen === true)
		) {
			return {
				admitted: false,
				code: "run-active",
				reason: this.#promptUncertain
					? "A previous ACP prompt timed out or has an uncertain outcome; cannot start a new prompt while the prior turn may still be active."
					: "An ACP prompt turn is already active; ACP prompts are idle-only.",
			};
		}
		return { admitted: true };
	}

	async dispatch(
		request: EndoDevelopOperationRequestV0,
		authority: EndoDevelopAuthorityProofV0 | null,
		options?: EndoDevelopAdmissionOptionsV0,
		expectedIdleEpoch?: number,
	): Promise<EndoDevelopDispatchOutcomeV0> {
		// Synchronous final admission boundary: ZERO `await` between these checks and sending `session/prompt`.
		if (
			expectedIdleEpoch !== undefined &&
			(request.kind !== "prompt" || this.promptIdleEpoch !== expectedIdleEpoch)
		) {
			return {
				status: "refused",
				operation: request.kind,
				stage: "admission",
				code: "target-turn-mismatch",
				reason: "The observed idle generation changed before dispatch.",
			};
		}
		const admission = this.admitOperation(request, authority, options);
		if (!admission.admitted) {
			return {
				status: "refused",
				operation: request.kind,
				stage: "admission",
				code: admission.code,
				reason: admission.reason,
			};
		}
		if (this.#client === null || this.#sessionId === null || !this.#client.connected || authority === null) {
			return {
				status: "refused",
				operation: request.kind,
				stage: "admission",
				code: "not-connected",
				reason: "ACP transport or session is not active.",
			};
		}
		if (request.kind !== "prompt") {
			return {
				status: "refused",
				operation: request.kind,
				stage: "admission",
				code: "operation-unsupported",
				reason: `${request.kind} is not supported by AcpDevelopAdapterV0.`,
			};
		}

		// Consume single-use authorization strictly BEFORE writing to transport.
		this.#consumedAuthorizations.add(authority.authorizationId);
		const dispatchedInstance = this.#instanceId;
		this.#runCounter += 1;
		const localRef = `acp-local-run-${this.#runCounter}`;
		this.#promptInFlight = true;
		this.#promptEpoch += 1;
		const dispatchedEpoch = this.#promptEpoch;
		this.#cancelState = "none";

		// Record authority-decision event (strictly no prompt text).
		this.#recordWorkbenchEvent(
			"acp.prompt-dispatched",
			{
				instanceId: dispatchedInstance,
				localRunRef: localRef,
				authorizationId: authority.authorizationId,
				authorityBasis: authority.mechanism,
				...(authority.sessionGrantId === null ? {} : { authorityId: authority.sessionGrantId }),
			},
			"authority-decision",
		);

		const run: ActiveRunState = {
			localRef,
			state: "in-progress",
			stopRequested: false,
			timedOut: false,
		};
		this.#activeRun = run;

		// Invoke `client.prompt()` synchronously: `AcpClientV0.prompt()` transitions its own `#run` and writes
		// `session/prompt` before its first `await`.
		let turnPromise: Promise<unknown>;
		try {
			turnPromise = this.#client.prompt(request.message);
		} catch (error) {
			if (this.#activeRun === run) this.#activeRun = null;
			this.#promptInFlight = false;
			return {
				status: "refused",
				operation: "prompt",
				stage: "runtime",
				code: "runtime-refused",
				reason: error instanceof Error ? sanitizeText(error.message, 256) : "ACP prompt failed before send.",
			};
		}

		this.#promptInFlight = false;
		this.#lastTurnFailure = null;
		const written = this.#client.promptWritten();
		this.#emitObservation(
			{
				kind: "lifecycle",
				event: "turn-started",
				sessionState: "active",
				turnState: "in-progress",
				detail: `Client sent session/prompt (${localRef}; controller-observed, no native turn ID)`,
			},
			"controller-observed",
		);

		// Monitor the long-running prompt promise for timeout so a timed-out turn NEVER silently releases the attachment.
		void turnPromise.then(
			() => {
				// Settlement is handled deterministically by `#onAcpTurnSettled`.
			},
			(error) => {
				if (error instanceof AcpTimeoutErrorV0) {
					if (this.#instanceId === dispatchedInstance && this.#activeRun === run) {
						run.timedOut = true;
						run.state = "unclassified";
						// Keep `#promptUncertain = true` and `#activeRun` open until the agent actually responds or closes!
						if (this.#promptEpoch === dispatchedEpoch) {
							this.#promptUncertain = true;
						}
						this.#emitObservation(
							{
								kind: "evidence-gap",
								gap: "partial-operation-result",
								reason:
									"ACP session/prompt exceeded wait bound; turn remains open until agent settles or attachment closes.",
							},
							"controller-observed",
						);
					}
				}
			},
		);

		// ACP v1 answers `session/prompt` only when the turn ends, so nothing here has accepted it, and there is no native turn ID.
		// What can be known now is whether the agent's input took the whole request.
		let timer: NodeJS.Timeout | undefined;
		const sent = await Promise.race([
			written,
			new Promise<false>((resolve) => {
				timer = setTimeout(() => resolve(false), this.#o.promptWriteTimeoutMs ?? 5_000);
			}),
		]);
		clearTimeout(timer);
		if (sent) {
			return { status: "sent", operation: "prompt", instanceId: dispatchedInstance, consequenceObserved: false };
		}
		return {
			status: "unknown",
			operation: "prompt",
			instanceId: dispatchedInstance,
			reason: "The prompt was not seen to be written whole to the agent's input.",
			dispatched: true,
		};
	}

	/**
	 * Explicit terminal-owned ACP `session/cancel` request.
	 * NOT exact Studio Stop: targets the whole session with no native turn ID and no JSON-RPC acknowledgement.
	 * Distinguishes cancellation requested vs notification written vs subsequent agent-reported settlement.
	 */
	async requestTerminalCancel(): Promise<{
		readonly requested: boolean;
		readonly notificationSent: boolean;
		readonly cancelState: AcpCancelSettlementStateV0;
		readonly note: string;
	}> {
		if (!this.#connected || this.#client === null || this.#activeRun === null) {
			return {
				requested: false,
				notificationSent: false,
				cancelState: this.#cancelState,
				note: "No open ACP prompt turn to cancel.",
			};
		}
		if (this.#activeRun.stopRequested) {
			return {
				requested: true,
				notificationSent: this.#cancelState === "notification-sent",
				cancelState: this.#cancelState,
				note: "Cancellation was already requested for the open turn; waiting for agent settlement.",
			};
		}
		const run = this.#activeRun;
		run.stopRequested = true;
		this.#cancelState = "requested";
		// Cancel any pending terminal permission prompt locally as well.
		this.#cancelAllPendingPermissions("session/cancel requested");
		try {
			const sent = await this.#client.cancel();
			if (!sent) {
				return {
					requested: false,
					notificationSent: false,
					cancelState: this.#cancelState,
					note: "The ACP client had no active cancellable turn when cancel ran.",
				};
			}
			if (this.#activeRun === run) {
				this.#cancelState = "notification-sent";
			}
			return {
				requested: true,
				notificationSent: true,
				cancelState: this.#cancelState,
				note: "session/cancel notification written to agent stdio. ACP gives no acknowledgement; wait for the agent's session/prompt stopReason.",
			};
		} catch (error) {
			if (this.#activeRun === run) {
				this.#cancelState = "transport-lost";
			}
			return {
				requested: true,
				notificationSent: false,
				cancelState: this.#cancelState,
				note:
					error instanceof Error
						? sanitizeText(error.message, 256)
						: "Failed to write session/cancel notification.",
			};
		}
	}

	/**
	 * Fail-closed operational boundary for ACP native permission requests (`session/request_permission`).
	 * Evaluates through `endoEvaluateNativeApprovalV0` without ever inheriting prompt/Everyday authority.
	 */
	handleNativeApproval(
		request: EndoDevelopNativeApprovalRequestV0,
		decision: EndoDevelopNativeApprovalDecisionV0 | null = null,
		options?: { nowMs?: number; allowSessionOrPolicyScope?: boolean },
	): EndoDevelopNativeApprovalOutcomeV0 {
		const d = this.describe();
		const outcome = endoEvaluateNativeApprovalV0({
			request,
			decision,
			current: {
				source: d.session.source,
				sessionKey: endoAdapterSessionKeyV0(d.session),
				instanceId: d.attachment.instanceId,
				connected: this.#connected,
				knownKinds: d.operations.nativeApprovals.knownKinds,
				mode: d.operations.nativeApprovals.mode,
				nowMs: options?.nowMs ?? this.#now(),
				// Tranche 1 enforces one-shot decisions only; never allow session or policy-amendment promotion.
				allowSessionOrPolicyScope: false,
			},
		});
		if (outcome.resolution === "accepted") {
			if (this.#consumedPermissions.has(request.requestId)) {
				return {
					resolution: "declined",
					requestId: request.requestId,
					code: "stale-attachment",
					reason: "Native permission request was already resolved (single-use enforcement).",
					grantsEndophasiaAuthority: false,
				};
			}
			this.#consumedPermissions.add(request.requestId);
		}
		return outcome;
	}

	subscribeObservations(listener: (observation: EndoDevelopObservationV0) => void): () => void {
		this.#listeners.add(listener);
		return () => {
			this.#listeners.delete(listener);
		};
	}

	recordWorkbenchCommandRefusal(proposal: "prompt" | "intervention", command: EndoWorkbenchTerminalCommandV0): void {
		this.#recordWorkbenchEvent(
			"acp.workbench-message-refused",
			{ reason: "terminal-command", proposal, command },
			"policy-conclusion",
		);
	}

	recordWorkbench(kind: EndoWorkbenchKindV0, payload: Record<string, JsonValueV0>): void {
		if (this.#store === null) throw new TypeError("the ACP session attachment is not recording");
		const problem = endoWorkbenchPayloadProblemV0(kind, payload);
		if (problem !== null) throw new TypeError(`the ${kind} record is malformed: ${problem}`);
		this.#recordWorkbenchEvent(kind, payload, ENDO_WORKBENCH_KINDS_V0[kind]);
	}

	authorityDigestKey() {
		return endoDigestKeyFromEnvironmentV0();
	}

	async close(): Promise<EndoDevelopCloseOutcomeV0> {
		if (this.#closing !== null) return this.#closing;
		this.#closing = (async () => {
			this.#closed = true;
			const wasConnected = this.#connected;
			this.#connected = false;
			this.#disconnectedReason = "ACP adapter closed.";
			this.#cancelAllPendingPermissions("adapter closing");
			this.#notifyRunWaiters("disconnected");
			if (this.#client !== null) {
				try {
					await this.#client.close();
					this.#cleanup = summarizeCleanup(this.#client.cleanup);
				} catch {
					// Preserve best-effort cleanup report.
				}
				this.#client = null;
			}
			if (wasConnected) {
				this.#emitObservation(
					{
						kind: "lifecycle",
						event: "session-detached",
						sessionState: "detached",
						turnState: null,
						detail: `ACP session closed (${this.#cleanup.boundary}/${this.#cleanup.result})`,
					},
					"controller-observed",
				);
			}
			try {
				this.#writer?.close();
			} catch {}
			this.#writer = null;
			this.#store = null;
			return { closed: true, cleanup: this.#cleanup };
		})();
		return this.#closing;
	}

	// -------------------------------------------------------------------------------------------------------------
	// Internal ACP client callbacks & event persistence
	// -------------------------------------------------------------------------------------------------------------

	#seedSequenceFromStore(writer: EndoEventStoreWriterV0): void {
		const adapterProducer = `${ACP_RECORDING_PRODUCER_PREFIX_V0}${this.#o.attachmentId}`;
		const lifecycleProducer = `${ACP_LIFECYCLE_PRODUCER_PREFIX_V0}${this.#o.attachmentId}`;
		const workbenchProducer = `acp-workbench:${this.#o.attachmentId}`;
		const seed = readEndoAttachmentResumeV0(
			this.#o.root,
			writer,
			(ev) =>
				ev.producer === adapterProducer || ev.producer === lifecycleProducer || ev.producer === workbenchProducer,
		);
		for (const ev of [...seed.legacy, ...seed.own]) {
			if (ev.producer === adapterProducer && ev.sequence > this.#adapterSeqOffset) {
				this.#adapterSeqOffset = ev.sequence;
			} else if (ev.producer === lifecycleProducer && ev.sequence > this.#lifecycleSeqOffset) {
				this.#lifecycleSeqOffset = ev.sequence;
			} else if (ev.producer === workbenchProducer && ev.sequence > this.#workbenchSeq) {
				this.#workbenchSeq = ev.sequence;
			}
		}
	}

	#onAcpDurableEvent(event: EndoEventV0): void {
		if (this.#store === null) return;
		const adapterProducer = `${ACP_RECORDING_PRODUCER_PREFIX_V0}${this.#o.attachmentId}`;
		const lifecycleProducer = `${ACP_LIFECYCLE_PRODUCER_PREFIX_V0}${this.#o.attachmentId}`;
		const offset =
			event.producer === adapterProducer
				? this.#adapterSeqOffset
				: event.producer === lifecycleProducer
					? this.#lifecycleSeqOffset
					: 0;
		const toAppend: EndoEventV0 = offset === 0 ? event : { ...event, sequence: event.sequence + offset };
		try {
			this.#store.ingest(toAppend);
		} catch {
			// Observation persistence failure never tears down transport or leaves permissions hanging.
		}
	}

	#recordWorkbenchEvent(
		kind: string,
		payload: Record<string, JsonValueV0>,
		source: EndoEventSourceV0 = "runtime-fact",
	): void {
		if (this.#store === null) return;
		this.#workbenchSeq += 1;
		this.#workbenchCounter += 1;
		const sessionId = this.endoSessionId;
		const event = validateEndoEventV0({
			schemaVersion: "endo.event.v0",
			id: `endo.event.acp-workbench.${this.#instanceId}.${this.#workbenchCounter}`,
			kind,
			source,
			sequence: this.#workbenchSeq,
			at: new Date(this.#now()).toISOString(),
			coordinates: sessionId === null ? {} : { sessionId },
			producer: `acp-workbench:${this.#o.attachmentId}`,
			derivedFrom: [],
			payload,
		});
		if (event === null) throw new TypeError(`ACP workbench event ${kind} failed validation`);
		this.#store.ingest(event);
	}

	#applySessionMetadataUpdate(variant: string, u: Record<string, unknown>): boolean {
		switch (variant) {
			case "current_mode_update": {
				const modeId = sanitizeOptional(u.currentModeId, 128);
				if (modeId !== null) {
					this.#receivedModeUpdate = true;
					this.#currentModeId = modeId;
				}
				return true;
			}
			case "config_option_update": {
				if (Array.isArray(u.configOptions)) {
					this.#receivedConfigUpdate = true;
					this.#invalidConfigUpdate = false;
					this.#configuration = parseConfigOptionsForLiveView(
						u.configOptions,
						"config_option_update",
						this.#now(),
					);
				}
				return true;
			}
			case "usage_update": {
				const { used, size } = u;
				if (
					typeof used === "number" &&
					Number.isSafeInteger(used) &&
					used >= 0 &&
					typeof size === "number" &&
					Number.isSafeInteger(size) &&
					size >= 0
				) {
					const rawCost = isRecord(u.cost) ? u.cost : null;
					const currency =
						typeof rawCost?.currency === "string" && sanitizeOptional(rawCost.currency, 16) === rawCost.currency
							? rawCost.currency
							: null;
					const amount = rawCost?.amount;
					this.#contextUsage = {
						used,
						size,
						cost:
							currency !== null && typeof amount === "number" && Number.isFinite(amount) && amount >= 0
								? { amount, currency }
								: null,
					};
					this.#contextReportedAtMs = this.#now();
				}
				return true;
			}
			default:
				return false;
		}
	}

	#onAcpLiveUpdate(event: AcpLiveUpdateEventV0): void {
		if (this.#closed) return;
		if (event.kind === "invalid-configuration") {
			if (this.#opening || this.#connected) {
				this.#invalidConfigUpdate = true;
				if (this.#configuration !== null) this.#configuration = lastKnownConfiguration(this.#configuration);
			}
			return;
		}
		if (!this.#connected) {
			// Agents may emit immediate post-`session/new` metadata updates (e.g. initial `usage_update`,
			// `config_option_update`, or `current_mode_update`) while `open()` is still hashing the
			// executable for fingerprinting. Record them for `liveView()` without emitting premature live
			// observations before `session-attached`.
			if (this.#opening && event.kind === "stable") {
				this.#applySessionMetadataUpdate(event.variant, event.update);
			}
			return;
		}
		if (event.kind === "unrecognized") {
			this.#emitObservation(
				{
					kind: "evidence-gap",
					gap: "unrecognized-runtime-event",
					reason: `ACP session/update variant "${sanitizeText(event.variant, 64)}" (${event.schemaStatus}) is not translated.`,
				},
				"runtime-reported",
			);
		} else {
			const u = event.update;
			if (!this.#applySessionMetadataUpdate(event.variant, u)) {
				switch (event.variant) {
					case "plan": {
						const parsed = parsePlanForLiveView(u);
						if (parsed !== null) this.#plan = parsed;
						break;
					}
					case "tool_call":
					case "tool_call_update": {
						const callId = sanitizeOptional(u.toolCallId, 256);
						const name =
							sanitizeOptional(u.name, 128) ??
							sanitizeOptional(u.kind, 64) ??
							sanitizeOptional(u.title, 128) ??
							"tool";
						const phase =
							u.status === "pending"
								? "started"
								: u.status === "in_progress"
									? "updated"
									: u.status === "completed"
										? "completed"
										: u.status === "failed"
											? "failed"
											: event.variant === "tool_call"
												? "started"
												: "updated";
						const activityKind =
							u.kind === "execute"
								? "command-execution"
								: u.kind === "edit" || u.kind === "delete" || u.kind === "move"
									? "file-change"
									: "tool-call";
						this.#emitObservation(
							{
								kind: "tool-activity",
								activityKind,
								name,
								phase,
								callId,
								exitCode: null,
							},
							"runtime-reported",
						);
						break;
					}
					default:
						break;
				}
			}
		}

		for (const listener of this.#liveUpdateListeners) {
			try {
				listener(event);
			} catch {
				// Isolated from transport.
			}
		}
	}

	#onAcpTurnSettled(outcome: AcpTurnSettlementV0): void {
		const run = this.#activeRun;
		// Late updates or duplicate settlements cannot resurrect a settled run.
		if (run === null) return;
		this.#activeRun = null;
		this.#promptUncertain = false;
		this.#promptEpoch += 1;
		// Cancel any pending permission request tied to the settled turn.
		this.#cancelAllPendingPermissions("originating ACP prompt turn settled");

		let lifecycleEvent: "turn-completed" | "turn-aborted" | "turn-interrupted" | "turn-failed";
		let turnState: EndoAdapterTurnStateV0;
		let detail: string;
		let basis: "runtime-reported" | "controller-observed" = "runtime-reported";

		if (outcome.kind === "responded") {
			this.#lastStopReason = outcome.stopReason;
			if (outcome.stopReason === "end_turn") {
				lifecycleEvent = "turn-completed";
				turnState = "completed";
				if (outcome.stopRequested) this.#cancelState = "completed-despite-cancel";
				detail = outcome.stopRequested
					? "Agent reported end_turn despite session/cancel request."
					: "Agent reported stopReason end_turn.";
			} else if (outcome.stopReason === "cancelled") {
				lifecycleEvent = "turn-aborted";
				turnState = "aborted";
				if (outcome.stopRequested) this.#cancelState = "agent-reported-cancelled";
				detail = "Agent reported stopReason cancelled.";
			} else {
				lifecycleEvent = "turn-completed";
				turnState = "unclassified";
				if (outcome.stopRequested) this.#cancelState = "completed-despite-cancel";
				detail = `Agent reported stopReason ${outcome.stopReason} (unclassified terminal stop).`;
			}
		} else if (outcome.kind === "refused") {
			this.#lastStopReason = null;
			this.#lastTurnFailure = { kind: "agent-refused", errorCode: outcome.code };
			lifecycleEvent = "turn-failed";
			turnState = "failed";
			detail =
				outcome.code === ACP_AUTH_REQUIRED_CODE
					? `Agent refused session/prompt (JSON-RPC error ${outcome.code}, ACP's code for authentication required). Sign in with the agent's own tool, outside Endophasia.`
					: `Agent refused session/prompt (JSON-RPC error ${outcome.code}).`;
		} else if (outcome.kind === "interrupted") {
			this.#lastStopReason = null;
			this.#lastTurnFailure = { kind: "process-ended", errorCode: null };
			lifecycleEvent = "turn-interrupted";
			turnState = "interrupted";
			basis = "controller-observed";
			if (outcome.stopRequested) this.#cancelState = "process-ended";
			detail = `ACP agent process exited during open turn (code=${String(outcome.exit.code)}, signal=${String(outcome.exit.signal)}).`;
		} else {
			this.#lastStopReason = null;
			this.#lastTurnFailure = { kind: "no-valid-answer", errorCode: null };
			lifecycleEvent = "turn-failed";
			turnState = "unclassified";
			basis = "controller-observed";
			if (outcome.stopRequested) this.#cancelState = "transport-lost";
			detail = `ACP prompt turn ended unclassified (${sanitizeText(outcome.reason, 128)}).`;
		}

		this.#emitObservation(
			{
				kind: "lifecycle",
				event: lifecycleEvent,
				sessionState: this.#connected ? "idle" : "unknown",
				turnState,
				detail,
			},
			basis,
		);
		this.#notifyRunWaiters(turnState);
	}

	#onAcpConnectionClosed(): void {
		if (this.#closed) return;
		this.markDisconnected("ACP stdio connection closed unexpectedly.");
	}

	#onAcpProcessExit(exit: ProcessExitV0): void {
		if (this.#closed) return;
		this.markDisconnected(
			`ACP agent process exited unexpectedly (code=${String(exit.code)}, signal=${String(exit.signal)}).`,
		);
	}

	#onAcpPermissionOverflow(info: AcpPermissionOverflowInfoV0): void {
		this.#permissionOverflowCount += 1;
		this.#lastPermissionOverflowReason = info.reason;
		this.#permissionSeq += 1;
		const requestId = `acp-perm:${this.#instanceId}:${this.#permissionSeq}`;
		const code = info.reason === "option-limit" ? "option-limit-exceeded" : "permission-limit-exceeded";
		this.#recentPermissions.push({
			requestId,
			toolCallId: null,
			resolution: "cancelled",
			chosenOptionKind: null,
			code,
			resolvedAtMs: this.#now(),
		});
		if (this.#recentPermissions.length > 20) this.#recentPermissions.shift();
		this.#emitObservation(
			{
				kind: "native-approval",
				phase: "resolved",
				requestId,
				approvalKind: "permissions",
				resolution: "cancelled",
			},
			"controller-observed",
		);
		this.#emitObservation(
			{
				kind: "evidence-gap",
				gap: "partial-operation-result",
				reason:
					info.reason === "option-limit"
						? `ACP native permission rejected fail-closed: offered ${info.optionCount} options (limit ${ACP_MAX_PERMISSION_OPTIONS_V0}).`
						: `ACP native permission rejected fail-closed: concurrent pending limit reached (${info.pendingCount}/${info.limit}).`,
			},
			"controller-observed",
		);
	}

	async #onAcpPermissionRequest(
		request: acp.RequestPermissionRequest,
		clientSignal?: AbortSignal,
	): Promise<AcpPermissionHandlerAnswerV0> {
		const sessionKey = endoAdapterSessionKeyV0(this.#sessionIdentity()) ?? "acp-live:launch:unknown";
		this.#permissionSeq += 1;
		const requestId = `acp-perm:${this.#instanceId}:${this.#permissionSeq}`;
		const recordRecent = (
			resolution: "accepted" | "declined" | "cancelled",
			chosenOptionKind: AcpPermissionOptionKindV0 | null,
			code: string | null,
			toolCallId: string | null,
		) => {
			this.#recentPermissions.push({
				requestId,
				toolCallId,
				resolution,
				chosenOptionKind,
				code,
				resolvedAtMs: this.#now(),
			});
			if (this.#recentPermissions.length > 20) this.#recentPermissions.shift();
		};

		// Defense-in-depth admission bound BEFORE allocating/retaining parsed private metadata.
		if (
			this.#pendingPermissions.size >= this.#maxPendingPermissions ||
			(Array.isArray(request?.options) && request.options.length > ACP_MAX_PERMISSION_OPTIONS_V0)
		) {
			const reason = this.#pendingPermissions.size >= this.#maxPendingPermissions ? "pending-limit" : "option-limit";
			this.#permissionOverflowCount += 1;
			this.#lastPermissionOverflowReason = reason;
			recordRecent(
				"cancelled",
				null,
				reason === "pending-limit" ? "permission-limit-exceeded" : "option-limit-exceeded",
				null,
			);
			this.#emitObservation(
				{
					kind: "native-approval",
					phase: "resolved",
					requestId,
					approvalKind: "permissions",
					resolution: "cancelled",
				},
				"controller-observed",
			);
			return ACP_CANCELLED_BY_ADAPTER;
		}

		const parsed = parseAcpPermissionRequestV0({
			requestId,
			request,
			source: "acp-live",
			sessionKey,
			instanceId: this.#instanceId,
		});

		// Foreign session, closed/disconnected, no open turn, client already aborted, or malformed/ambiguous options -> fail closed immediately.
		if (
			clientSignal?.aborted ||
			!this.#connected ||
			this.#closed ||
			this.#activeRun === null ||
			this.#activeRun.stopRequested ||
			parsed.sessionId !== this.#sessionId ||
			parsed.malformedReason !== null
		) {
			const code =
				parsed.malformedReason !== null
					? "unknown-approval-kind"
					: (acpPermissionEndedByAgentV0(clientSignal) ?? "stale-attachment");
			recordRecent("cancelled", null, code, parsed.toolCallId);
			this.#emitObservation(
				{
					kind: "native-approval",
					phase: "resolved",
					requestId,
					approvalKind: parsed.normalized.approvalKind,
					resolution: "cancelled",
				},
				"controller-observed",
			);
			return ACP_CANCELLED_BY_ADAPTER;
		}

		const retainedBytes = acpPendingPermissionBytesV0(parsed);
		if (this.#pendingPermissionBytes + retainedBytes > ACP_MAX_PENDING_PERMISSION_BYTES_V0) {
			this.#permissionOverflowCount += 1;
			this.#lastPermissionOverflowReason = "byte-limit";
			recordRecent("cancelled", null, "byte-limit-exceeded", null);
			this.#emitObservation(
				{
					kind: "native-approval",
					phase: "resolved",
					requestId,
					approvalKind: "permissions",
					resolution: "cancelled",
				},
				"controller-observed",
			);
			return ACP_CANCELLED_BY_ADAPTER;
		}

		const run = this.#activeRun;
		const requestInstance = this.#instanceId;
		const abort = new AbortController();
		const onClientAbort = () => abort.abort(acpPermissionEndedByAgentV0(clientSignal) ?? "client-cancelled");
		if (clientSignal !== undefined) {
			if (clientSignal.aborted) onClientAbort();
			else clientSignal.addEventListener("abort", onClientAbort, { once: true });
		}
		const view: AcpLivePendingPermissionV0 = {
			requestId,
			toolCallId: parsed.toolCallId,
			toolTitle: parsed.toolTitle,
			toolKind: parsed.toolKind,
			summary: parsed.normalized.summary,
			offersPersistentPolicy: parsed.offersPersistentPolicy,
			options: parsed.options,
			normalized: parsed.normalized,
		};
		this.#pendingPermissions.set(requestId, { parsed, view, abort, bytes: retainedBytes });
		this.#pendingPermissionBytes += retainedBytes;
		this.#emitObservation(
			{
				kind: "native-approval",
				phase: "requested",
				requestId,
				approvalKind: parsed.normalized.approvalKind,
				resolution: "pending",
			},
			"runtime-reported",
		);

		let decisionInput: AcpNativePermissionDecisionInputV0 | null = null;
		try {
			if (this.#o.onNativePermissionRequest !== undefined) {
				decisionInput = await this.#o.onNativePermissionRequest(view, abort.signal);
			}
		} catch {
			decisionInput = null;
		} finally {
			clientSignal?.removeEventListener("abort", onClientAbort);
			const held = this.#pendingPermissions.get(requestId);
			if (held !== undefined) {
				this.#pendingPermissions.delete(requestId);
				this.#pendingPermissionBytes = Math.max(0, this.#pendingPermissionBytes - held.bytes);
			}
		}

		// Re-verify AFTER awaiting operator decision: turn, connection, instance, and cancellation must all still hold.
		if (
			abort.signal.aborted ||
			clientSignal?.aborted ||
			!this.#connected ||
			this.#closed ||
			this.#instanceId !== requestInstance ||
			this.#activeRun !== run ||
			run.stopRequested
		) {
			recordRecent(
				"cancelled",
				null,
				acpPermissionEndedByAgentV0(abort.signal) ?? "stale-attachment",
				parsed.toolCallId,
			);
			this.#emitObservation(
				{
					kind: "native-approval",
					phase: "resolved",
					requestId,
					approvalKind: parsed.normalized.approvalKind,
					resolution: "cancelled",
				},
				"controller-observed",
			);
			return ACP_CANCELLED_BY_ADAPTER;
		}

		// The operator was asked and no answer came back (the terminal closed, or the handler failed). Declining would tell
		// the agent, and the record, that somebody refused.
		if (this.#o.onNativePermissionRequest !== undefined && decisionInput === null) {
			recordRecent("cancelled", null, "no-operator-decision", parsed.toolCallId);
			this.#emitObservation(
				{
					kind: "native-approval",
					phase: "resolved",
					requestId,
					approvalKind: parsed.normalized.approvalKind,
					resolution: "cancelled",
				},
				"controller-observed",
			);
			return ACP_CANCELLED_BY_ADAPTER;
		}

		const outcome = this.handleNativeApproval(parsed.normalized, decisionInput?.decision ?? null, {
			nowMs: this.#now(),
			allowSessionOrPolicyScope: false,
		});
		const encoded = encodeAcpPermissionResponseV0(parsed, outcome, decisionInput?.selectedOptionId);
		// If accept was requested but no valid one-shot allow_once option matched, the effective resolution is cancelled.
		const effectiveResolution: "accepted" | "declined" | "cancelled" =
			outcome.resolution === "accepted" && encoded.chosenOptionId === null ? "cancelled" : outcome.resolution;
		const code =
			outcome.resolution === "accepted"
				? encoded.chosenOptionId === null
					? "no-one-shot-option"
					: null
				: outcome.code;

		recordRecent(effectiveResolution, encoded.chosenOptionKind, code, parsed.toolCallId);
		this.#emitObservation(
			{
				kind: "native-approval",
				phase: "resolved",
				requestId,
				approvalKind: parsed.normalized.approvalKind,
				resolution: effectiveResolution,
			},
			"controller-observed",
		);
		const operatorsOwn = code === null || code === "operator-declined" || code === "operator-cancelled";
		return operatorsOwn ? encoded.response : { ...encoded.response, decidedBy: "adapter-default" };
	}

	#cancelAllPendingPermissions(reason: string): void {
		for (const [requestId, entry] of [...this.#pendingPermissions.entries()]) {
			this.#pendingPermissions.delete(requestId);
			this.#pendingPermissionBytes = Math.max(0, this.#pendingPermissionBytes - entry.bytes);
			entry.abort.abort(reason);
		}
		this.#pendingPermissionBytes = 0;
	}

	#notifyRunWaiters(state: EndoAdapterTurnStateV0 | "disconnected"): void {
		for (const waiter of [...this.#runEndWaiters]) {
			waiter(state);
		}
	}

	#sessionIdentity(): EndoAdapterSessionIdentityV0 {
		if (this.#sessionId !== null && this.#client !== null) {
			const endoId = acpEndoSessionIdV0(this.#client.instanceId, this.#sessionId);
			const alias = sanitizeOptional(this.#sessionId, 128);
			return {
				source: "acp-live",
				key: { status: "established", id: endoId, scope: "generation" },
				alias,
				nativeRef: { kind: "acp-session", sessionId: sanitizeText(this.#sessionId, 256) },
			};
		}
		return {
			source: "acp-live",
			key: { status: "established", id: this.#launchId, scope: "launch" },
			alias: null,
			nativeRef: null,
		};
	}

	#connectionState(): { state: EndoAdapterConnectionStateV0; reason: string | null } {
		if (this.#closed) return { state: "disconnected", reason: "The ACP adapter is closed." };
		if (!this.#connected || this.#client?.connected !== true) {
			return {
				state: "disconnected",
				reason: this.#disconnectedReason ?? "ACP session is not connected.",
			};
		}
		return { state: "connected", reason: null };
	}

	#evidenceFreshness(): EndoDevelopAdapterDescriptorV0["evidenceFreshness"] {
		if (this.#fingerprint === null) {
			return { status: "unidentified", reason: "No ACP runtime fingerprint has been observed." };
		}
		const custom = this.#o.staleEvidenceReason?.() ?? this.#customStaleReason;
		if (custom !== null) return { status: "stale", reason: custom };
		if (this.#initialFingerprintId !== null && this.#initialFingerprintId !== this.#fingerprint.id) {
			return {
				status: "stale",
				reason: `ACP runtime fingerprint changed from ${this.#initialFingerprintId} to ${this.#fingerprint.id}.`,
			};
		}
		if (this.#capabilityState === null || this.#capabilityState.fingerprintId !== this.#fingerprint.id) {
			return {
				status: "stale",
				reason: "ACP capability state does not match the current runtime fingerprint.",
			};
		}
		return { status: "current", reason: null };
	}

	#capFromState(capabilityId: string): EndoAdapterCapabilityEntryV0 {
		if (this.#capabilityState === null) {
			return {
				standing: "unverified",
				evidenceCapability: capabilityId,
				evidenceId: null,
				reason: `No capability evidence state is loaded for ${capabilityId}.`,
			};
		}
		return endoDevelopCapabilityFromStateV0({
			state: this.#capabilityState,
			capabilityId,
			expectedRuntime: "acp",
			expectedAttachment: this.#o.attachmentId,
			currentFingerprint: this.#fingerprint,
		});
	}

	#emitObservation(body: EndoDevelopObservationBodyV0, basis: "controller-observed" | "runtime-reported"): void {
		const obs: EndoDevelopObservationV0 = {
			schemaVersion: ENDO_DEVELOP_ADAPTER_OBSERVATION_SCHEMA_V0,
			observationId: `acp-obs:${this.#instanceId}:${randomBytes(8).toString("hex")}`,
			source: "acp-live",
			sessionKey: endoAdapterSessionKeyV0(this.#sessionIdentity()),
			attachmentId: this.#o.attachmentId,
			instanceId: this.#instanceId,
			sequence: this.#guard.allocateSequence(),
			observedAt: new Date(this.#now()).toISOString(),
			basis,
			nativeIds: {
				sessionId: this.#sessionId === null ? null : sanitizeText(this.#sessionId, 256),
				// ACP v1 has no native turn ID; never fabricate one.
				turnId: null,
				itemId: null,
				entryId: null,
			},
			body,
		};
		this.injectGuardedObservation(obs);
	}
}
