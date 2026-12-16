// Browser wire gate for the workbench routes. The broker (adapters/pi/workbench.ts) is authoritative for state, authority and privacy;
// nothing of it runs here. These checks cover every field the workbench renderers read. A body that does not match is refused whole,
// and a failure becomes fixed text: no response body, grant or transcript text ever reaches a message.
import type { ActivityDescriptor, PrivateActivity } from "../../../protocol/private-activity.ts";
import type {
	EndoWorkbenchPromptTargetV0,
	EndoWorkbenchRunTargetV0,
	EndoWorkbenchSessionInformationV0,
} from "../../../protocol/workbench-http.ts";
import { type Check, count, eitherNull, list, obj, one, shape } from "./compare-wire.ts";

import { isPrivateActivity, validActivityDescriptor } from "./private-activity-wire.ts";

/** `accepted` is a runtime's reply to the request (Pi, Codex). ACP has none: there a prompt is `sent`, and `answered` when its turn ends. */
export type WorkbenchCommandState =
	| "awaiting-approval"
	| "dispatching"
	| "sent"
	| "accepted"
	| "answered"
	| "refused"
	| "unknown";
export interface WorkbenchCommand {
	proposalId: string;
	state: WorkbenchCommandState;
	/** Whether it was authorised to be sent (a withdrawn, timed-out or declined prompt never was). */
	approved: boolean;
	/** How, when it was: the operator typed for this request on the terminal, or a session-control grant covered it and nobody typed. */
	authorizedBy: AuthorizedBy | null;
	reason: string | null;
	disposition: string | null;
	bytes: number;
	digestPrefix: string;
	expiresAtMs: number;
	/**
	 * For a prepared work attempt's brief: which attempt and task, whether its one authorisation was written for this request (from then
	 * on it is never sent again), and why it could not be, when it could not. Null for a typed prompt.
	 */
	attempt: CommandAttempt | null;
	/** ACP only: the JSON-RPC error code of an agent that refused the prompt. Its message is never relayed. */
	errorCode?: number | null;
}
export interface CommandAttempt {
	attemptId: string;
	taskId: string;
	bound: boolean;
	refusal: AttemptRefusal | null;
}
/** Why an attempt could not be requested or bound (runtime/contracts/develop-attempt-dispatch.ts), as a closed list. */
export const ATTEMPT_REFUSALS = [
	"bad-request",
	"not-found",
	"other-project",
	"unreadable",
	"tasks-unreadable",
	"launch-not-registered",
	"task-not-found",
	"task-done",
	"task-words-changed",
	"outcome-recorded",
	"handed-off",
	"already-authorized",
	"brief-too-large",
	"brief-unsafe",
	"storage-failed",
] as const;
export type AttemptRefusal = (typeof ATTEMPT_REFUSALS)[number];
/** `interrupt` is the operation class; `stop` is the historical name the wire still accepts for it. */
export type InterventionOperation = "steer" | "queue" | "stop";
export type AuthorityOperation = "prompt" | "steer" | "queue" | "interrupt";
export type InteractionMode = "everyday" | "strict";
export type ProtectionProfile = "none" | "workspace" | "restricted";
export type AuthorizedBy = "terminal" | "session-grant";
/** The launch's mode (DEVELOP-UX-002): chosen on the terminal's command line. Nothing this page sends selects or raises it. */
export type WorkbenchMode = "everyday" | "protected" | "strict";
export type ControlOperation = "prompt" | InterventionOperation;
export const CONTROL_END_REASONS = [
	"expired",
	"budget-spent",
	"revoked-on-terminal",
	"revoked-by-page",
	"re-paired",
	"session-changed",
	"runner-changed",
	"workspace-changed",
	"protection-lost",
	"policy-changed",
	"closing",
] as const;
export type ControlEndReason = (typeof CONTROL_END_REASONS)[number];
/**
 * Bounded session authority as the broker reports it. `holder` is true only for the page whose pairing redeemed the code that carried
 * control; only the holder is told the scope. The page displays this: it never decides from it whether a request is authorised.
 */
export interface SessionControl {
	state: "active" | "none";
	holder: boolean;
	/** A code that carries control is waiting on the terminal to be typed into a page. */
	armed: boolean;
	grantId: string | null;
	operations: ControlOperation[];
	expiresAtMs: number | null;
	sendsLeft: number | null;
	workspaceRoot: string | null;
	/** Why the last grant of this launch ended, when there is none now. */
	ended: ControlEndReason | null;
}
/** What bounds the AGENT, as observed by the attached process. A grant is not a boundary; this is. */
export interface ExecutionProtection {
	state: "enforced" | "not-enforced" | "unknown";
	level: "none" | "workspace" | "restricted";
	mechanism: string | null;
	limitations: string[];
}
export type InterventionState = "awaiting-approval" | "dispatching" | "sent" | "accepted" | "refused" | "unknown";
export interface ScanProgress {
	requests: number;
	bytes: number;
}
/**
 * Only `observed` is a finding. `checking` and `incomplete` establish nothing about the message: an incomplete check (a limit reached,
 * a body that could not be read, the session closing) is not "not observed", and never "the model did not receive it".
 */
export type InterventionConsumption =
	| { status: "observed"; exchange: number; captureEvent: string }
	| { status: "not-observed"; reason: string }
	| { status: "not-applicable"; reason: string }
	| { status: "checking"; scanned: ScanProgress; total: number }
	| { status: "incomplete"; reason: string; scanned: ScanProgress; total: number; retryAtMs: number };
export interface WorkbenchIntervention {
	proposalId: string;
	operation: InterventionOperation;
	state: InterventionState;
	/** Whether it was authorised to be sent. */
	approved: boolean;
	authorizedBy: AuthorizedBy | null;
	reason: string | null;
	disposition: string | null;
	bytes: number | null;
	digestPrefix: string;
	expiresAtMs: number;
	/** The transcript position when it was requested. */
	afterSeq: number;
	/** The run it was made in ended, as the runtime reported it. Not a claim that the request caused it. */
	runEnded: "completed" | "aborted" | "failed" | "unclassified" | null;
	consumption: InterventionConsumption | null;
}
export interface Offer {
	offered: boolean;
	reason: string | null;
}
export interface CodexUsageSummary {
	inputTokens: number;
	outputTokens: number;
	cachedInputTokens: number | null;
	cacheWriteTokens: number | null;
	reasoningTokens: number | null;
	totalTokens: number;
	costUsd: number | null;
}
export interface CodexPendingNativeApproval {
	requestId: string;
	approvalKind: string;
	nativeMethod: string;
	requestedScope: string;
	turnId: string | null;
	itemId: string | null;
	summary: string;
}
export interface CodexRecentNativeApproval {
	requestId: string;
	approvalKind: string;
	nativeMethod: string;
	resolution: "accepted" | "declined" | "cancelled";
	code: string | null;
	resolvedAtMs: number;
}
export interface CodexStatusInfo {
	version: string | null;
	fingerprintConfidence: "strong" | "reduced" | "unidentified";
	model: string | null;
	reasoningEffort: string | null;
	sandbox: string | null;
	approvalPolicy: string | null;
	approvalsReviewer: string | null;
	threadId: string | null;
	activeTurnId: string | null;
	connectionReason: string | null;
	usage: {
		last: CodexUsageSummary | null;
		total: CodexUsageSummary | null;
		modelContextWindow: number | null;
	} | null;
	pendingNativeApprovals: CodexPendingNativeApproval[];
	recentNativeApprovals: CodexRecentNativeApproval[];
}
export interface AcpPendingNativePermissionOption {
	optionId: string;
	name: string;
	kind: string;
	oneShot: boolean;
}
export interface AcpPendingNativePermission {
	requestId: string;
	toolCallId: string | null;
	toolTitle: string | null;
	toolKind: string | null;
	summary: string;
	offersPersistentPolicy: boolean;
	options: AcpPendingNativePermissionOption[];
}
export interface AcpRecentNativePermission {
	requestId: string;
	toolCallId: string | null;
	resolution: "accepted" | "declined" | "cancelled";
	chosenOptionKind: string | null;
	code: string | null;
	resolvedAtMs: number;
}
export interface AcpStatusInfo {
	protocolVersion: number | null;
	agentName: string | null;
	agentTitle: string | null;
	agentVersion: string | null;
	fingerprintConfidence: "strong" | "reduced" | "unidentified";
	model: string | null;
	currentModeId: string | null;
	sessionId: string | null;
	connectionReason: string | null;
	cancelState:
		| "none"
		| "requested"
		| "notification-sent"
		| "agent-reported-cancelled"
		| "completed-despite-cancel"
		| "transport-lost"
		| "process-ended";
	lastStopReason: string | null;
	/** Why the last turn ended without a stop reason. Absent from an attachment older than it. */
	lastTurnFailure?: { kind: "agent-refused" | "process-ended" | "no-valid-answer"; errorCode: number | null } | null;
	contextUsage: {
		used: number;
		size: number;
		cost: { amount: number; currency: string } | null;
	} | null;
	plan: {
		total: number;
		pending: number;
		inProgress: number;
		completed: number;
	} | null;
	pendingNativePermissions: AcpPendingNativePermission[];
	recentNativePermissions: AcpRecentNativePermission[];
}
export interface WorkbenchStatus {
	schemaVersion: "endo.workbench-status.v0";
	launchId: string;
	harness: "pi" | "codex" | "acp";
	connection: "connected" | "disconnected";
	run: "active" | "idle" | "unknown";
	session: string | null;
	attachment: string;
	target?: string | null;
	/** `attempt`: whether a prepared work attempt's brief can be requested now (a prompt, on a workbench started with --project). */
	offers: { prompt: Offer; attempt: Offer; steer: Offer; queue: Offer; stop: Offer };
	paired: boolean;
	mode: { requested: WorkbenchMode; effective: WorkbenchMode; reason: string | null };
	protection: ExecutionProtection;
	sessionControl: SessionControl;
	command: WorkbenchCommand | null;
	interventions: WorkbenchIntervention[];
	transcript: { watermark: number; firstSeq: number };
	codex?: CodexStatusInfo;
	acp?: AcpStatusInfo;
	sessionInformation?: EndoWorkbenchSessionInformationV0;
}
/**
 * What a workspace host (`endo workspace open`, protocol/workspace-host.ts) answers on the status route: no harness, so no connection, run,
 * session or offer to report. A normal mode, not a degraded attachment.
 */
export interface WorkspaceHostStatus {
	schemaVersion: "endo.workspace-host-status.v0";
	launchId: string;
	host: "workspace";
	harness: null;
	paired: boolean;
	/** Whether the worktree's changes can be read. */
	changes: boolean;
}
/** One part of a message, in the runtime's order. Reasoning is what the model emitted as reasoning, relayed: not an account of its computation. */
export type MessagePart =
	| { kind: "text"; text: string; truncated: boolean }
	| {
			kind: "reasoning";
			/** `supplied`: text was given. `withheld`: the provider redacted it. `empty`: a block arrived with no text. */
			state: "supplied" | "withheld" | "empty";
			/** Optional reasoning provenance when reported by the harness (never relabels summary as raw thinking). */
			provenance?: "raw-thinking" | "reasoning-summary";
			text: string;
			truncated: boolean;
			/** The block's size as the runtime sent it, in UTF-8 bytes (before any cut). */
			bytes: number;
	  };
export type ReasoningPart = Extract<MessagePart, { kind: "reasoning" }>;

export type TranscriptItem =
	| {
			seq: number;
			kind: "message";
			role: "user" | "assistant";
			parts: MessagePart[];
			truncated: boolean;
			partsDropped: number;
			stopReason: string | null;
			/** The in-progress snapshot this completed message replaced, or null. */
			from: number | null;
	  }
	| PrivateActivity
	| { seq: number; kind: "run"; state: "started" | "ended"; stopReason?: string | null };
export type TranscriptMessage = Extract<TranscriptItem, { kind: "message" }>;
/** The assistant message being written, as the broker held it when the page read it. Replaced by the completed message. */
export interface OpenMessage {
	id: number;
	afterSeq: number;
	parts: MessagePart[];
	truncated?: boolean;
	partsDropped?: number;
}
/** What the source relays of model-provided reasoning: harness-neutral, said by the source, not inferred by the page. */
export interface ReasoningRelay {
	relay: "relayed" | "withheld" | "unsupported";
	reason: string | null;
}
export interface WorkbenchTranscript {
	schemaVersion: "endo.workbench-transcript.v3";
	launchId: string;
	items: TranscriptItem[];
	descriptor: ActivityDescriptor;
	watermark: number;
	firstSeq: number;
	evicted: number;
	more: boolean;
	open: OpenMessage | null;
	reasoning: ReasoningRelay;
}

const bool = (v: unknown): boolean => typeof v === "boolean";
const text =
	(max: number): Check =>
	(v) =>
		typeof v === "string" && v.length <= max;
const short: Check = text(256);
const REASONS = [
	"not-authorized",
	"authorization-denied",
	"approval-timed-out",
	"authorization-expired",
	"session-ended",
	"runner-changed",
	"run-active",
	"capability-unavailable",
	"duplicate",
	"runtime-refused",
	"attempt-changed",
	"attempt-not-recorded",
];
const errorCode: Check = eitherNull((n) => Number.isSafeInteger(n));

const commandShape = (
	scoped: boolean,
	states: readonly string[],
	reasons: readonly string[],
): Record<string, Check> => ({
	proposalId: (x) => typeof x === "string" && /^endo\.evidence\.workbench-prompt-[0-9a-f]{32}$/.test(x),
	state: one("awaiting-approval", "dispatching", ...states, "refused", "unknown"),
	approved: bool,
	authorizedBy: eitherNull(one("terminal", "session-grant")),
	reason: eitherNull(one(...REASONS, ...reasons, ...(scoped ? ["stale-prompt-target"] : []))),
	disposition: eitherNull(one("started", "queued", "handled")),
	bytes: (n) => count(n) && n <= 16384,
	digestPrefix: (x) => typeof x === "string" && /^[0-9a-f]{16}$/.test(x),
	expiresAtMs: count,
	attempt: eitherNull((x) =>
		shape(x, {
			attemptId: (y) => typeof y === "string" && /^endo\.attempt\.[0-9a-f]{32}$/.test(y),
			taskId: (y) => typeof y === "string" && y.length <= 128,
			bound: bool,
			refusal: eitherNull(one(...ATTEMPT_REFUSALS)),
		}),
	),
});

const readCommandShape = (v: unknown, scoped: boolean) =>
	shape(v, commandShape(scoped, ["accepted"], [])) ||
	(shape(v, { ...commandShape(scoped, ["sent", "answered"], ["agent-refused"]), errorCode }) &&
		// ACP carries no attempt. An agent's refusal names its code, and nothing else carries one.
		v.attempt === null &&
		(v.reason === "agent-refused") === (v.errorCode !== null));

const INTERVENTION_REASONS = [
	...REASONS,
	"approval-timed-out",
	"withdrawn",
	"superseded-by-stop",
	"target-unavailable",
];
const progress: Check = (v) => shape(v, { requests: count, bytes: count });
const intervention: Check = (v) =>
	shape(v, {
		proposalId: (x) => typeof x === "string" && /^endo\.evidence\.intervention\.proposal\.[0-9a-f]{64}$/.test(x),
		operation: one("steer", "queue", "stop"),
		state: one("awaiting-approval", "dispatching", "sent", "accepted", "refused", "unknown"),
		approved: bool,
		authorizedBy: eitherNull(one("terminal", "session-grant")),
		reason: eitherNull(
			one(
				...INTERVENTION_REASONS,
				"authorization-for-another-proposal",
				"authorization-for-another-session",
				"authorization-for-another-attachment",
				"proposal-tampered",
				"proposal-for-another-session",
				"no-active-run",
				"run-changed",
				"runtime-failed",
			),
		),
		disposition: eitherNull(one("started", "queued", "handled")),
		bytes: eitherNull((n) => count(n) && n >= 1 && n <= 16384),
		digestPrefix: (x) => typeof x === "string" && /^[0-9a-f]{16}$/.test(x),
		expiresAtMs: count,
		afterSeq: count,
		runEnded: eitherNull(one("completed", "aborted", "failed", "unclassified")),
		consumption: eitherNull(
			(c) =>
				shape(c, { status: one("observed"), exchange: count, captureEvent: short }) ||
				shape(c, { status: one("not-observed"), reason: text(400) }) ||
				shape(c, { status: one("not-applicable"), reason: text(400) }) ||
				shape(c, { status: one("checking"), scanned: progress, total: count }) ||
				shape(c, {
					status: one("incomplete"),
					reason: text(400),
					scanned: progress,
					total: count,
					retryAtMs: count,
				}),
		),
	});

const offer: Check = (o) => shape(o, { offered: bool, reason: eitherNull(text(400)) });
const MODE = one("everyday", "protected", "strict");
const mode: Check = (m) => shape(m, { requested: MODE, effective: MODE, reason: eitherNull(text(300)) });
const protection: Check = (p) =>
	shape(p, {
		state: one("enforced", "not-enforced", "unknown"),
		level: one("none", "workspace", "restricted"),
		mechanism: eitherNull(text(64)),
		limitations: (x) => Array.isArray(x) && x.length <= 8 && list(text(300))(x),
	});
const CONTROL_OPERATIONS = ["prompt", "steer", "queue", "stop"];
const sessionControl: Check = (c) =>
	shape(c, {
		state: one("active", "none"),
		holder: bool,
		armed: bool,
		grantId: eitherNull(
			(x) => typeof x === "string" && /^endo\.evidence\.workbench-session-grant-[0-9a-f]{32}$/.test(x),
		),
		operations: (x) =>
			Array.isArray(x) && x.length <= 4 && new Set(x).size === x.length && list(one(...CONTROL_OPERATIONS))(x),
		expiresAtMs: eitherNull(count),
		sendsLeft: eitherNull(count),
		workspaceRoot: eitherNull(text(4096)),
		ended: eitherNull(one(...CONTROL_END_REASONS)),
	}) && sessionControlConsistent(c as unknown as SessionControl);
/**
 * A body that contradicts itself is refused whole, so the page can never show control it does not hold: a scope is told only to the
 * holder of an active grant, and an active grant has an end.
 */
const sessionControlConsistent = (c: SessionControl): boolean =>
	c.state === "active"
		? c.expiresAtMs !== null &&
			c.ended === null &&
			(c.holder
				? c.grantId !== null && c.sendsLeft !== null && c.workspaceRoot !== null && c.operations.length > 0
				: c.grantId === null && c.sendsLeft === null && c.workspaceRoot === null && c.operations.length === 0)
		: !c.holder &&
			c.grantId === null &&
			c.expiresAtMs === null &&
			c.sendsLeft === null &&
			c.workspaceRoot === null &&
			c.operations.length === 0;

export const readWorkspaceHostStatus = (v: unknown): WorkspaceHostStatus | null =>
	shape(v, {
		schemaVersion: one("endo.workspace-host-status.v0"),
		launchId: (x) => typeof x === "string" && /^[0-9a-f]{16}$/.test(x),
		host: one("workspace"),
		harness: (x) => x === null,
		paired: bool,
		changes: bool,
	})
		? (v as unknown as WorkspaceHostStatus)
		: null;

const codexUsage: Check = (u) =>
	shape(u, {
		inputTokens: count,
		outputTokens: count,
		cachedInputTokens: eitherNull(count),
		cacheWriteTokens: eitherNull(count),
		reasoningTokens: eitherNull(count),
		totalTokens: count,
		costUsd: eitherNull((n) => typeof n === "number" && Number.isFinite(n) && n >= 0),
	});
const codexPendingApproval: Check = (p) =>
	shape(p, {
		requestId: text(128),
		approvalKind: text(64),
		nativeMethod: text(128),
		requestedScope: text(32),
		turnId: eitherNull(text(128)),
		itemId: eitherNull(text(128)),
		summary: text(4096),
	});
const codexRecentApproval: Check = (r) =>
	shape(r, {
		requestId: text(128),
		approvalKind: text(64),
		nativeMethod: text(128),
		resolution: one("accepted", "declined", "cancelled"),
		code: eitherNull(text(64)),
		resolvedAtMs: count,
	});
const codexInfo: Check = (c) =>
	shape(c, {
		version: eitherNull(text(64)),
		fingerprintConfidence: one("strong", "reduced", "unidentified"),
		model: eitherNull(text(128)),
		reasoningEffort: eitherNull(text(32)),
		sandbox: eitherNull(text(64)),
		approvalPolicy: eitherNull(text(64)),
		approvalsReviewer: eitherNull(text(64)),
		threadId: eitherNull(text(256)),
		activeTurnId: eitherNull(text(256)),
		connectionReason: eitherNull(text(300)),
		usage: eitherNull((u) =>
			shape(u, {
				last: eitherNull(codexUsage),
				total: eitherNull(codexUsage),
				modelContextWindow: eitherNull(count),
			}),
		),
		pendingNativeApprovals: (x) => Array.isArray(x) && x.length <= 20 && list(codexPendingApproval)(x),
		recentNativeApprovals: (x) => Array.isArray(x) && x.length <= 20 && list(codexRecentApproval)(x),
	});

const acpPermissionOption: Check = (o) =>
	shape(o, {
		optionId: text(128),
		name: text(128),
		kind: text(64),
		oneShot: bool,
	});
const acpPendingPermission: Check = (p) =>
	shape(p, {
		requestId: text(128),
		toolCallId: eitherNull(text(128)),
		toolTitle: eitherNull(text(256)),
		toolKind: eitherNull(text(64)),
		summary: text(4096),
		offersPersistentPolicy: bool,
		options: (x) => Array.isArray(x) && x.length <= 12 && list(acpPermissionOption)(x),
	});
const acpRecentPermission: Check = (r) =>
	shape(r, {
		requestId: text(128),
		toolCallId: eitherNull(text(128)),
		resolution: one("accepted", "declined", "cancelled"),
		chosenOptionKind: eitherNull(text(64)),
		code: eitherNull(text(64)),
		resolvedAtMs: count,
	});
const acpInfo: Check = (a) =>
	shape(a, acpInfoShape) ||
	shape(a, {
		...acpInfoShape,
		lastTurnFailure: eitherNull(
			(f) =>
				shape(f, { kind: one("agent-refused"), errorCode: (n) => Number.isSafeInteger(n) }) ||
				shape(f, { kind: one("process-ended", "no-valid-answer"), errorCode: (n) => n === null }),
		),
	});
const acpInfoShape: Record<string, Check> = {
	protocolVersion: eitherNull(count),
	agentName: eitherNull(text(128)),
	agentTitle: eitherNull(text(128)),
	agentVersion: eitherNull(text(64)),
	fingerprintConfidence: one("strong", "reduced", "unidentified"),
	model: eitherNull(text(128)),
	currentModeId: eitherNull(text(128)),
	sessionId: eitherNull(text(256)),
	connectionReason: eitherNull(text(300)),
	cancelState: one(
		"none",
		"requested",
		"notification-sent",
		"agent-reported-cancelled",
		"completed-despite-cancel",
		"transport-lost",
		"process-ended",
	),
	lastStopReason: eitherNull(text(64)),
	contextUsage: eitherNull((u) =>
		shape(u, {
			used: count,
			size: count,
			cost: eitherNull((c) =>
				shape(c, {
					amount: (n) => typeof n === "number" && Number.isFinite(n) && n >= 0,
					currency: text(16),
				}),
			),
		}),
	),
	plan: eitherNull((p) =>
		shape(p, {
			total: count,
			pending: count,
			inProgress: count,
			completed: count,
		}),
	),
	pendingNativePermissions: (x) => Array.isArray(x) && x.length <= 20 && list(acpPendingPermission)(x),
	recentNativePermissions: (x) => Array.isArray(x) && x.length <= 20 && list(acpRecentPermission)(x),
};

const statusBase = {
	schemaVersion: one("endo.workbench-status.v0"),
	launchId: (x: unknown) => typeof x === "string" && /^[0-9a-f]{16}$/.test(x),
	connection: one("connected", "disconnected"),
	run: one("active", "idle", "unknown"),
	session: eitherNull((x) => typeof x === "string" && x.length <= 269 && /^endo\.session\./.test(x)),
	attachment: short,
	offers: (o: unknown) => shape(o, { prompt: offer, attempt: offer, steer: offer, queue: offer, stop: offer }),
	paired: bool,
	mode,
	protection,
	sessionControl,
	interventions: (x: unknown) => Array.isArray(x) && x.length <= 40 && list(intervention)(x),
	transcript: (t: unknown) => shape(t, { watermark: count, firstSeq: count }),
};

const timestamp: Check = (x) => count(x) && (x as number) <= 8_640_000_000_000_000;
const configurationId =
	(limit: number): Check =>
	(x) =>
		typeof x === "string" && x.length <= limit && /^[A-Za-z0-9_][A-Za-z0-9._:/+@[\]-]*$/.test(x);
const configOption: Check = (x) =>
	obj(x) &&
	shape(x, {
		id: configurationId(128),
		category: eitherNull(configurationId(64)),
		type: one("boolean", "select"),
		currentValue: eitherNull(x.type === "boolean" ? bool : configurationId(128)),
		choices:
			x.type === "boolean"
				? (choices) => choices === null
				: (choices) => Array.isArray(choices) && choices.length <= 16 && list(configurationId(128))(choices),
	});
const nativeSelector =
	(options: unknown[], kind: "model" | "effort" | "mode"): Check =>
	(x) => {
		if (!obj(x) || x.standing !== "resolved") return shape(x, { standing: one("ambiguous", "unavailable") });
		if (!shape(x, { standing: one("resolved"), option: count })) return false;
		const option = options[x.option as number];
		if (!obj(option)) return false;
		if (kind === "mode") return option.category === "mode" && option.currentValue !== null;
		if (typeof option.currentValue !== "string") return false;
		return kind === "effort"
			? option.category === "thought_level"
			: option.category === "model" || (option.category === null && option.id === "model");
	};
const nativeConfiguration: Check = (x) =>
	shape(x, {
		source: one("session/new", "config_option_update"),
		observedAtMs: timestamp,
		optionCount: count,
		coverage: one("complete", "partial"),
		validity: one("current", "last-known"),
		options: (options) => Array.isArray(options) && options.length <= 32 && list(configOption)(options),
		...(obj(x) && "selectors" in x
			? {
					selectors: (selectors: unknown) =>
						Array.isArray(x.options) &&
						shape(selectors, {
							model: nativeSelector(x.options, "model"),
							effort: nativeSelector(x.options, "effort"),
							mode: nativeSelector(x.options, "mode"),
						}),
				}
			: {}),
	}) &&
	(x.optionCount as number) >= (x.options as unknown[]).length &&
	(x.coverage !== "complete" ||
		(x.optionCount === (x.options as unknown[]).length &&
			(x.options as Record<string, unknown>[]).every((option) => option.currentValue !== null)));

const sessionInformation =
	(harness: unknown): Check =>
	(value) => {
		const sampled = eitherNull(timestamp);
		if (harness === "acp")
			return shape(value, {
				configuration: (x) => shape(x, { native: eitherNull(nativeConfiguration) }),
				resources: (x) => shape(x, { contextReportedAtMs: sampled }),
				authority: (x) =>
					shape(x, {
						promptAdmitted: eitherNull(bool),
						nativeSessionMethods: (m) => shape(m, { list: bool, resume: bool, close: bool }),
					}),
			});
		if (harness === "codex")
			return shape(value, {
				configuration: (x) => shape(x, {}),
				resources: (x) =>
					shape(x, {
						contextReportedAtMs: sampled,
						lastTurnReportedAtMs: sampled,
						cumulativeReportedAtMs: sampled,
					}),
				authority: (x) => shape(x, { promptAdmitted: eitherNull(bool) }),
			});
		return shape(value, {
			configuration: (x) =>
				shape(x, {
					runtimeVersion: eitherNull(text(64)),
					piState: eitherNull((s) =>
						shape(s, {
							reportedAtMs: timestamp,
							modelId: eitherNull(text(128)),
							displayName: eitherNull(text(128)),
							effort: eitherNull(text(32)),
							effortReportedAtMs: timestamp,
						}),
					),
				}),
			resources: (x) =>
				shape(x, {
					lastMessage: eitherNull((s) =>
						shape(s, {
							reportedAtMs: timestamp,
							usage: codexUsage,
						}),
					),
				}),
			authority: (x) => shape(x, { promptAdmitted: eitherNull(bool) }),
		});
	};

export function readWorkbenchStatus(v: unknown, scoped = false): WorkbenchStatus | null {
	const base = { ...statusBase, command: eitherNull((x) => readCommandShape(x, scoped)) };
	const ordinary =
		obj(v) && "target" in v
			? { ...base, target: eitherNull((x) => typeof x === "string" && /^[a-f0-9]{64}$/.test(x)) }
			: base;
	const fields =
		obj(v) && "sessionInformation" in v && v.paired === true && v.connection === "connected"
			? { ...ordinary, sessionInformation: sessionInformation(v.harness) }
			: ordinary;
	return shape(v, { ...fields, harness: one("pi") }) ||
		shape(v, { ...fields, harness: one("codex"), codex: codexInfo }) ||
		shape(v, { ...fields, harness: one("acp"), acp: acpInfo })
		? (v as unknown as WorkbenchStatus)
		: null;
}

// The broker's bounds (adapters/pi/live-transcript.ts) in UTF-16 units: a UTF-8 byte is at most one unit, so these never refuse a body
// the broker may send, and they stop one it may not.
const MAX_PARTS = 32;
const reasoningBase = {
	kind: one("reasoning"),
	state: one("supplied", "withheld", "empty"),
	text: text(64 * 1024),
	truncated: bool,
	bytes: count,
};
const part: Check = (v) =>
	shape(v, { kind: one("text"), text: text(32 * 1024), truncated: bool }) ||
	((shape(v, reasoningBase) || shape(v, { ...reasoningBase, provenance: one("raw-thinking", "reasoning-summary") })) &&
		reasoningConsistent(v as unknown as ReasoningPart));
/** Withheld and empty blocks carry no text and no cut. A supplied block has text, unless the message's reasoning budget ran out first. */
const reasoningConsistent = (r: ReasoningPart): boolean =>
	r.state === "supplied"
		? r.text.length > 0 || r.truncated
		: r.text === "" && !r.truncated && r.bytes === 0 && r.provenance === undefined;
const parts: Check = (x) => Array.isArray(x) && x.length <= MAX_PARTS && list(part)(x);
const runBase = { seq: (n: unknown) => count(n) && n >= 1, kind: one("run") };
const runItem: Check = (v) =>
	shape(v, { ...runBase, state: one("started", "ended") }) ||
	shape(v, { ...runBase, state: one("ended"), stopReason: eitherNull(text(32)) });
const item: Check = (v) =>
	shape(v, {
		seq: (n) => count(n) && n >= 1,
		kind: one("message"),
		role: one("user", "assistant"),
		parts,
		truncated: bool,
		partsDropped: count,
		stopReason: eitherNull(text(32)),
		from: eitherNull((n) => count(n) && n >= 1),
	}) ||
	isPrivateActivity(v) ||
	runItem(v);

const openBase = { id: (n: unknown) => count(n) && n >= 1, afterSeq: count, parts };
const openMessage: Check = (o) =>
	shape(o, openBase) ||
	(shape(o, { ...openBase, truncated: bool, partsDropped: count }) &&
		((o.partsDropped as number) === 0 || (o.truncated as boolean)));

export function readWorkbenchTranscript(v: unknown): WorkbenchTranscript | null {
	if (
		!shape(v, {
			schemaVersion: one("endo.workbench-transcript.v3"),
			launchId: (x) => typeof x === "string" && /^[0-9a-f]{16}$/.test(x),
			items: (x) => Array.isArray(x) && x.length <= 200 && list(item)(x),
			descriptor: validActivityDescriptor,
			watermark: count,
			firstSeq: count,
			evicted: count,
			more: bool,
			open: eitherNull(openMessage),
			reasoning: (r) =>
				shape(r, { relay: one("relayed", "withheld", "unsupported"), reason: eitherNull(text(400)) }),
		})
	)
		return null;
	const t = v as unknown as WorkbenchTranscript;
	// The message being written belongs after an item the broker has issued.
	if (t.open !== null && t.open.afterSeq > t.watermark) return null;
	let previous = 0;
	for (const i of t.items) {
		if (i.seq <= previous || i.seq > t.watermark) return null;
		previous = i.seq;
	}
	return t;
}

export const readWorkbenchGrant = (v: unknown): { grant: string; expiresAtMs: number } | null =>
	shape(v, {
		schemaVersion: one("endo.workbench-grant.v0"),
		grant: (x) => typeof x === "string" && /^[A-Za-z0-9_-]{43}$/.test(x),
		expiresAtMs: count,
	})
		? (v as unknown as { grant: string; expiresAtMs: number })
		: null;

export const readWorkbenchCommand = (v: unknown, scoped = false): WorkbenchCommand | null =>
	readCommandShape(v, scoped) && obj(v) ? (v as unknown as WorkbenchCommand) : null;

export const readWorkbenchIntervention = (v: unknown): WorkbenchIntervention | null =>
	intervention(v) && obj(v) ? (v as unknown as WorkbenchIntervention) : null;

export type WorkbenchRequest =
	| { kind: "status"; information?: boolean }
	| { kind: "transcript"; after: number }
	| { kind: "pair"; code: string }
	| { kind: "resume-pairing" }
	/** `nonce` names this one act of the operator, so a repeated request is the same request and never a second send. No authority. */
	| { kind: "propose"; message: string; nonce: string; idleGeneration?: string }
	| { kind: "prompt-target" }
	/** Ask to send a prepared work attempt's brief: by its id only; the broker reads the brief from the attempt's own record. */
	| { kind: "attempt"; attemptId: string }
	| { kind: "command"; proposalId: string }
	| { kind: "discard"; proposalId: string }
	| { kind: "run-target" }
	| { kind: "intervene"; operation: InterventionOperation; message: string | null; nonce: string; runPin?: string }
	/** Give up this page's session control. It can only reduce what the page may do; nothing here asks for more. */
	| { kind: "relinquish" }
	| { kind: "withdraw"; proposalId: string }
	| { kind: "check"; proposalId: string }
	/** What this page holds: the mode in effect, what bounds the agent, and the standing session authority. */
	| { kind: "authority" }
	/** One operator act against the run that is open. `targetTurnId` is the run the page saw; a successor is never touched. */
	| { kind: "interrupt"; targetTurnId: string; nonce: string }
	| { kind: "interrupt-target" }
	/** The current view of an interruption already requested. */
	| { kind: "interrupt-view"; requestId: string };

export type WorkbenchReply =
	| { kind: "status"; record: WorkbenchStatus }
	/** The server is a workspace host: tasks and evidence, no harness (`endo workspace open`). */
	| { kind: "host"; record: WorkspaceHostStatus }
	| { kind: "transcript"; record: WorkbenchTranscript }
	| { kind: "grant"; record: { grant: string; expiresAtMs: number } }
	| { kind: "command"; record: WorkbenchCommand }
	| { kind: "prompt-target"; record: EndoWorkbenchPromptTargetV0 }
	| { kind: "run-target"; record: EndoWorkbenchRunTargetV0 }
	| { kind: "intervention"; record: WorkbenchIntervention }
	| { kind: "authority"; record: WorkbenchAuthority }
	| { kind: "interrupt-target"; record: WorkbenchInterruptTarget }
	| { kind: "interrupt"; record: WorkbenchInterrupt }
	/** 404 on the status route: this server has no workbench (it is the read-only Studio). */
	| { kind: "absent" }
	| { kind: "failure"; status: number; code: string; message: string; retrySeconds: number | null };

/** One clause per refusal, in the page's words (the terminal has its own). Nothing was recorded or sent when one is shown. */
export const ATTEMPT_REFUSAL_WORDS: Readonly<Record<AttemptRefusal, string>> = {
	"bad-request": "that is not an attempt id",
	"not-found": "it is not in this store",
	"other-project": "it belongs to another project than this workbench's",
	unreadable: "its records cannot be read safely",
	"tasks-unreadable": "the task file cannot be read now",
	"launch-not-registered":
		"Pi was not started in the project's registered directory, so the brief would run somewhere else",
	"task-not-found": "its task is no longer in this project",
	"task-done": "its task is done",
	"task-words-changed": "the task's words changed since the brief was prepared; prepare a new attempt",
	"outcome-recorded": "an outcome is already recorded for it",
	"handed-off": "you recorded handing it to another agent; prepare a new attempt to send one to Pi",
	"already-authorized": "it was already authorised to be sent once; prepare a new attempt to try again",
	"brief-too-large": "its brief is longer than a workbench prompt",
	"brief-unsafe": "its brief holds characters the terminal cannot show faithfully",
	"storage-failed": "its authorisation could not be recorded",
};

/**
 * What this page holds, on its own route (`endo.workbench-authority.v0`): the mode in effect, what bounds the agent, and the standing
 * session authority with its basis and any configured budget. `status` keeps its exact pre-change shape, so this is the only place the
 * authority is readable (docs/designs/develop-control-plane-everyday.md §0.3).
 */
export interface WorkbenchAuthority {
	schemaVersion: "endo.workbench-authority.v0";
	launchId: string;
	harness: "pi" | "codex" | "acp";
	mode: { requested: InteractionMode; effective: InteractionMode; reason: string | null };
	protection: {
		profile: ProtectionProfile;
		state: "enforced" | "not-enforced" | "unknown";
		level: "none" | "workspace" | "restricted";
		mechanism: string | null;
		limitations: string[];
	};
	authority: {
		state: "active" | "none";
		holder: boolean;
		profile: ProtectionProfile;
		armed: boolean;
		authorityId: string | null;
		operations: AuthorityOperation[];
		basis: string | null;
		grantedAtMs: number | null;
		/** Null when the operator configured no budget. Never rendered as a countdown when null. */
		endsAtMs: number | null;
		sendsLeft: number | null;
		workspaceRoot: string | null;
		ended: ControlEndReason | null;
	};
}
/** One interruption's own view: `accepted` is not "interrupted", and only `confirmed-interrupted` means the run was seen to end. */
export interface WorkbenchInterrupt {
	schemaVersion: "endo.workbench-authority.v0";
	requestId: string | null;
	targetTurnId: string | null;
	state: "pending" | "accepted" | "refused" | "unknown" | "confirmed-interrupted";
	reason: string | null;
	/** `session-authority` is the precise name; the runtime's interruption view still carries the older `session-grant` word. */
	authorizedBy: "session-authority" | "session-grant" | null;
	runEnded: string | null;
}

export interface WorkbenchInterruptTarget {
	schemaVersion: "endo.workbench-interrupt-target.v0";
	target: string;
	targetTurnId: string | null;
}

export const readWorkbenchInterruptTarget = (value: unknown): WorkbenchInterruptTarget | null =>
	shape(value, {
		schemaVersion: one("endo.workbench-interrupt-target.v0"),
		target: (x) => typeof x === "string" && /^[a-f0-9]{64}$/.test(x),
		targetTurnId: eitherNull(text(256)),
	})
		? (value as unknown as WorkbenchInterruptTarget)
		: null;

const INTERACTION_MODE = one("everyday", "strict");
const PROFILE = one("none", "workspace", "restricted");
const authorityRecord: Check = (v) =>
	shape(v, {
		schemaVersion: one("endo.workbench-authority.v0"),
		launchId: (x) => typeof x === "string" && /^[0-9a-f]{16}$/.test(x),
		harness: one("pi", "codex", "acp"),
		mode: (m) =>
			shape(m, { requested: INTERACTION_MODE, effective: INTERACTION_MODE, reason: eitherNull(text(400)) }),
		protection: (p) =>
			shape(p, {
				profile: PROFILE,
				state: one("enforced", "not-enforced", "unknown"),
				level: one("none", "workspace", "restricted"),
				mechanism: eitherNull(text(64)),
				limitations: (x) => Array.isArray(x) && x.length <= 8 && list(text(400))(x),
			}),
		authority: (a) =>
			shape(a, {
				state: one("active", "none"),
				holder: bool,
				profile: PROFILE,
				armed: bool,
				authorityId: eitherNull(
					(x) => typeof x === "string" && /^endo\.evidence\.workbench-session-authority-[0-9a-f]{32}$/.test(x),
				),
				operations: (x) =>
					Array.isArray(x) &&
					x.length <= 4 &&
					new Set(x).size === x.length &&
					list(one("prompt", "steer", "queue", "interrupt"))(x),
				basis: eitherNull(text(64)),
				grantedAtMs: eitherNull(count),
				endsAtMs: eitherNull(count),
				sendsLeft: eitherNull(count),
				workspaceRoot: eitherNull(text(4096)),
				ended: eitherNull(one(...CONTROL_END_REASONS)),
			}),
	}) && authorityConsistent(v as unknown as WorkbenchAuthority);

/** Only the holder is told the authority's identity and scope; a body that says otherwise is refused whole. */
const authorityConsistent = (a: WorkbenchAuthority): boolean =>
	a.authority.holder
		? a.authority.state === "active" &&
			a.authority.authorityId !== null &&
			a.authority.operations.length > 0 &&
			a.authority.workspaceRoot !== null
		: a.authority.authorityId === null && a.authority.operations.length === 0 && a.authority.workspaceRoot === null;

export const readWorkbenchAuthority = (v: unknown): WorkbenchAuthority | null =>
	authorityRecord(v) ? (v as unknown as WorkbenchAuthority) : null;

const interruptCore = {
	schemaVersion: one("endo.workbench-authority.v0"),
	requestId: eitherNull(
		(x) => typeof x === "string" && /^endo\.evidence\.intervention\.proposal\.[0-9a-f]{64}$/.test(x),
	),
	targetTurnId: eitherNull(text(256)),
	state: one("pending", "accepted", "refused", "unknown", "confirmed-interrupted"),
	reason: eitherNull((x) => typeof x === "string" && /^[a-z0-9-]{1,48}$/.test(x)),
};
/**
 * The runtime's interruption view, in its two shapes: five members when nothing was open to interrupt, and those five plus who authorised
 * it and how the run ended when one was acted on. `shape` is exact, so both are written out rather than one being read as a superset.
 */
const interruptRecord: Check = (v) =>
	shape(v, interruptCore) ||
	shape(v, {
		...interruptCore,
		authorizedBy: eitherNull(one("session-authority", "session-grant")),
		runEnded: eitherNull((x) => typeof x === "string" && /^[a-z-]{1,32}$/.test(x)),
	});

export const readWorkbenchInterrupt = (v: unknown): WorkbenchInterrupt | null => {
	if (!interruptRecord(v)) return null;
	const r = v as Record<string, unknown>;
	if (
		r.requestId === null &&
		(r.targetTurnId !== null || r.state !== "unknown" || (r.reason !== "no-run" && r.reason !== "target-unavailable"))
	)
		return null;
	if (r.requestId !== null && r.targetTurnId === null) return null;
	if (r.state === "confirmed-interrupted" && (r.runEnded !== "aborted" || r.authorizedBy == null)) return null;
	return {
		schemaVersion: "endo.workbench-authority.v0",
		requestId: r.requestId as string | null,
		targetTurnId: r.targetTurnId as string | null,
		state: r.state as WorkbenchInterrupt["state"],
		reason: r.reason as string | null,
		authorizedBy: (r.authorizedBy ?? null) as WorkbenchInterrupt["authorizedBy"],
		runEnded: (r.runEnded ?? null) as string | null,
	};
};

const FIXED: Record<string, string> = {
	"invalid-selector": "This attachment address is invalid. Select a live attachment from the list.",
	"attachment-not-found": "This registration is no longer known. Nothing was routed to a replacement.",
	"attachment-gone": "The selected registration ended. A replacement requires its own selection and pairing.",
	"attachment-unavailable": "This attachment is not answering. Other attachments may still be available.",
	"attachment-busy": "This attachment is busy. The request was not forwarded.",
	"attachment-outcome-unknown":
		"The broker's reply was lost after forwarding. Check this attachment before asking again.",
	"stale-target": "The selected attachment or runner changed. Refresh and review the live target before asking again.",
	"stale-prompt-target": "The original idle target is no longer current. This prompt was not sent.",
	"stale-run-target": "The observed run is no longer current. This intervention was not sent.",
	"exact-interrupt-required": "This route requires an exact native run for Stop. Nothing was interrupted.",
	"pairing-refused":
		"That pairing code was not accepted. Type `pair` in the terminal that started this server for a new one.",
	"grant-required": "This page is not paired. Enter the pairing code shown in the terminal that started this server.",
	"not-offered": "That cannot be requested right now. The reason is shown beside it.",
	"not-checkable": "Only an accepted steer or queue can be checked.",
	"bad-request": "The request was not in a form the workbench accepts.",
	"not-found": "That prompt is no longer known to the workbench.",
	"check-busy": "Other evidence checks are running. Try again in a moment; nothing was asked of the capture.",
	closing: "The session is closing. Closing it checks the capture once more and records what it shows.",
	"not-withdrawable": "That prompt is no longer waiting for approval.",
	"needs-terminal":
		"This page holds no session authority that covers interruption, so nothing was sent. Interrupt the run on the attached terminal.",
	"authorization-required":
		"This policy does not let this page interrupt. Nothing was sent: the attached terminal is the only way in.",
	"stale-turn": "That run is no longer the one open. Nothing was interrupted; read the session again before trying.",
	"no-run": "Nothing was open to interrupt.",
	"not-recording": "The session is not recording, so nothing was requested.",
	"no-session-control": "This page holds no session control to give up.",
	forbidden: "The workbench refused this request.",
	...Object.fromEntries(
		ATTEMPT_REFUSALS.map((code) => [
			`attempt-${code}`,
			`That attempt cannot be requested: ${ATTEMPT_REFUSAL_WORDS[code]}.`,
		]),
	),
};

/** A failure as fixed text. The body's `error` code selects a sentence; nothing else of it is shown. */
export function workbenchFailure(
	status: number,
	body: unknown,
	retry: string | null,
): Extract<WorkbenchReply, { kind: "failure" }> {
	const code = obj(body) && typeof body.error === "string" && /^[a-z-]{1,40}$/.test(body.error) ? body.error : "";
	return {
		kind: "failure",
		status,
		code,
		retrySeconds:
			status === 429 && retry !== null && /^(0|[1-9][0-9]{0,3})$/.test(retry) ? Math.min(3600, Number(retry)) : null,
		message:
			FIXED[code] ??
			(status === 429
				? "The server is pacing requests. Wait, then try again."
				: status >= 500
					? "The workbench could not complete the request."
					: "The workbench did not accept the request."),
	};
}
