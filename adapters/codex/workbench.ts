import { LifecycleSource } from "../../runtime/contracts/broker-lifecycle.ts";
// Codex workbench broker: serves a single governed live Codex App Server session to Endophasia Studio's DEVELOP workspace.
//
// Authority & security invariants (DEVELOP-CODEX-STUDIO-001):
//  - Implements `EndoCockpitWorkbenchV0` (`protocol/workbench-http.ts`), reusing the existing loopback `cockpit-http/server.ts`
//    guards (127.0.0.1, Host, Origin, Fetch Metadata, no CORS, JSON content-type, 40 KiB cap, capability URL, CSP, no-store).
//  - Strict-only: EVERY prompt (`turn/start`), stop (`turn/interrupt`), and steer (`turn/steer`) flows exclusively through
//    `CodexLiveControllerV0` and requires explicit single-use controlling-terminal confirmation. Never mints Everyday grants,
//    never bypasses `CodexLiveControllerV0`, and never calls App Server RPCs directly.
//  - Native Codex approvals (`ServerRequest`s) remain strictly terminal-authorized inside `CodexDevelopAdapterV0`. This broker
//    exposes ONLY read-only bounded summaries to a paired page (never when unpaired) and has NO browser approval route.
//  - Prepared-attempt execution (`attempt/propose`) and Pi-style `queue` remain explicitly unsupported for Codex in v0.
//  - Memory-only live transcript (`CodexLiveTranscriptV0`) is served only to a paired page and cleared on disconnect/disposal.

import { createHash, randomBytes } from "node:crypto";
import { ENDO_DEVELOP_WORKSPACE_ABSENT_V1 } from "../../protocol/develop-tasks.ts";
import {
	ENDO_WORKBENCH_AUTHORITY_SCHEMA_V0,
	ENDO_WORKBENCH_MAX_PROMPT_BYTES_V0,
	type EndoWorkbenchAuthorizedByV0,
	endoWorkbenchTerminalCommandInV0,
} from "../../protocol/workbench.ts";
import {
	ENDO_WORKBENCH_INTERRUPT_TARGET_SCHEMA_V0,
	ENDO_WORKBENCH_PROMPT_TARGET_SCHEMA_V0,
	ENDO_WORKBENCH_RUN_TARGET_SCHEMA_V0,
	ENDO_WORKBENCH_SESSION_INFORMATION_QUERY_V0,
	type EndoCockpitWorkbenchReplyV0,
	type EndoCockpitWorkbenchRequestV0,
	type EndoCockpitWorkbenchV0,
	type EndoWorkbenchRunTargetV0,
	type EndoWorkbenchSessionInformationV0,
	endoWorkbenchRunPinV0,
	readEndoWorkbenchInterruptRequestV0,
} from "../../protocol/workbench-http.ts";
import { endoDevelopOperationPayloadDigestV0 } from "../../runtime/contracts/develop-adapter.ts";
import type { DevelopLaunchHostV0, DevelopLaunchWorkspaceV0 } from "../../runtime/contracts/develop-workspace.ts";
import {
	type EndoExecutionProtectionV0,
	endoObserveProtectionV0,
} from "../../runtime/contracts/execution-protection.ts";
import {
	type EndoInteractionModeV0,
	type EndoProtectionProfileV0,
	type EndoSessionAuthorityEndReasonV0,
	type EndoSessionAuthorityGrantV0,
	type EndoSessionAuthorityOperationV0,
	EndoSessionAuthorityV0,
	type EndoSessionAuthorityViewV0,
	endoLegacySessionControlV0,
	endoSameSecretV0,
	endoSessionAuthorityEndedPayloadV0,
	endoSessionAuthorityGrantedPayloadV0,
} from "../../runtime/contracts/session-authority.ts";
import { EndoPairingV0 } from "../../runtime/contracts/workbench-pairing.ts";
import {
	type EndoProjectSourceV0,
	EndoWorkspaceRoutesV0,
	endoProjectRouteV0,
} from "../../runtime/contracts/workspace-routes.ts";
import { type CodexApprovalPromptV0, CodexLiveControllerV0, type CodexOperationApproverV0 } from "./controller.ts";
import type { CodexDevelopAdapterV0 } from "./develop-adapter.ts";
import { codexEndoSessionIdV0 } from "./events.ts";
import { CodexLiveTranscriptV0, LIVE_TRANSCRIPT_SCHEMA_V3 } from "./live-transcript.ts";
import { CODEX_MAX_APPROVAL_SUMMARY_CHARS_V0 } from "./native-approvals.ts";

export const CODEX_WORKBENCH_STATUS_SCHEMA_V0 = "endo.workbench-status.v0";
export const CODEX_WORKBENCH_APPROVAL_WINDOW_MS_V0 = 120_000;

export interface CodexWorkbenchUsageSummaryV0 {
	readonly inputTokens: number;
	readonly outputTokens: number;
	readonly cachedInputTokens: number | null;
	readonly cacheWriteTokens: number | null;
	readonly reasoningTokens: number | null;
	readonly totalTokens: number;
	readonly costUsd: number | null;
}

export interface CodexWorkbenchPendingApprovalV0 {
	readonly requestId: string;
	readonly approvalKind: string;
	readonly nativeMethod: string;
	readonly requestedScope: string;
	readonly turnId: string | null;
	readonly itemId: string | null;
	readonly summary: string;
}

export interface CodexWorkbenchRecentApprovalV0 {
	readonly requestId: string;
	readonly approvalKind: string;
	readonly nativeMethod: string;
	readonly resolution: "accepted" | "declined" | "cancelled";
	readonly code: string | null;
	readonly resolvedAtMs: number;
}

export interface CodexWorkbenchInfoV0 {
	readonly version: string | null;
	readonly fingerprintConfidence: "strong" | "reduced" | "unidentified";
	readonly model: string | null;
	readonly reasoningEffort: string | null;
	readonly sandbox: string | null;
	readonly approvalPolicy: string | null;
	readonly approvalsReviewer: string | null;
	readonly threadId: string | null;
	readonly activeTurnId: string | null;
	readonly connectionReason: string | null;
	readonly usage: {
		readonly last: CodexWorkbenchUsageSummaryV0 | null;
		readonly total: CodexWorkbenchUsageSummaryV0 | null;
		readonly modelContextWindow: number | null;
	} | null;
	readonly pendingNativeApprovals: readonly CodexWorkbenchPendingApprovalV0[];
	readonly recentNativeApprovals: readonly CodexWorkbenchRecentApprovalV0[];
}

export type CodexWorkbenchCommandStateV0 = "awaiting-approval" | "dispatching" | "accepted" | "refused" | "unknown";
export type CodexWorkbenchInterventionStateV0 =
	| "awaiting-approval"
	| "dispatching"
	| "sent"
	| "accepted"
	| "refused"
	| "unknown";

export interface CodexWorkbenchCommandViewV0 {
	proposalId: string;
	state: CodexWorkbenchCommandStateV0;
	approved: boolean;
	authorizedBy: EndoWorkbenchAuthorizedByV0;
	reason: string | null;
	disposition: "started" | "queued" | "handled" | null;
	bytes: number;
	digestPrefix: string;
	expiresAtMs: number;
	attempt: null;
}

export interface CodexWorkbenchInterventionViewV0 {
	proposalId: string;
	operation: "steer" | "queue" | "stop";
	state: CodexWorkbenchInterventionStateV0;
	approved: boolean;
	authorizedBy: EndoWorkbenchAuthorizedByV0;
	reason: string | null;
	disposition: "started" | "queued" | "handled" | null;
	bytes: number | null;
	digestPrefix: string;
	expiresAtMs: number;
	afterSeq: number;
	runEnded: "completed" | "aborted" | "failed" | "unclassified" | null;
	consumption: null;
}

export interface CodexWorkbenchApprovalContextV0 {
	readonly prompt: CodexApprovalPromptV0;
	readonly fullMessage: string | null;
	readonly proposalId: string;
	readonly digestPrefix: string;
	readonly expiresAtMs: number;
	readonly requestedFrom: "page" | "terminal";
}

export type CodexWorkbenchApproverV0 = (
	context: CodexWorkbenchApprovalContextV0,
	signal: AbortSignal,
) => Promise<
	| { readonly approved: true; readonly mechanism: "terminal-phrase" | "terminal-code" }
	| { readonly approved: false; readonly reason: string }
>;

/**
 * The launch's interaction mode and protection profile, as the attached process's command line decided them. Never from a page.
 * (docs/designs/develop-everyday-first-001.md §4.1)
 */
export interface CodexWorkbenchControlOptionsV0 {
	mode: EndoInteractionModeV0;
	profile?: EndoProtectionProfileV0;
	readonly lifetimeMs?: number;
	readonly maxSends?: number;
	readonly operations?: readonly EndoSessionAuthorityOperationV0[];
	/** The canonical (real) path of the directory the runtime was launched in. */
	readonly workspaceRoot: string;
}

export interface CodexWorkbenchBrokerOptionsV0 {
	readonly adapter: CodexDevelopAdapterV0;
	readonly approver: CodexWorkbenchApproverV0;
	/** Session authority (DEVELOP-EVERYDAY-FIRST-001). Absent: Strict, as before. */
	readonly control?: CodexWorkbenchControlOptionsV0;
	/** Told when a session authority is issued or ends, so the attached terminal can say so. Never told a token. */
	readonly onSessionControl?: (event: CodexWorkbenchAuthorityEventV0) => void;
	readonly project?: EndoProjectSourceV0;
	readonly tasks?: { open(host: DevelopLaunchHostV0): DevelopLaunchWorkspaceV0 };
	readonly protection?: EndoExecutionProtectionV0;
	readonly aliasOf?: (sessionId: string) => string;
	readonly approvalWindowMs?: number;
	readonly now?: () => number;
}

export type CodexWorkbenchAuthorityEventV0 =
	| { readonly type: "granted"; readonly authority: EndoSessionAuthorityGrantV0 }
	| {
			readonly type: "ended";
			readonly authority: EndoSessionAuthorityGrantV0;
			readonly reason: EndoSessionAuthorityEndReasonV0;
			readonly sends: number;
	  };

interface ActivePromptRecord {
	readonly view: CodexWorkbenchCommandViewV0;
	readonly grant: string | null;
	readonly sessionKey: string;
	readonly instanceId: string;
	readonly abort: AbortController;
	withdrawn: boolean;
	timedOut: boolean;
	grantLost: boolean;
}

interface ActiveInterventionRecord {
	readonly view: CodexWorkbenchInterventionViewV0;
	readonly grant: string | null;
	readonly sessionKey: string;
	readonly instanceId: string;
	readonly targetTurnId: string;
	readonly runEpoch?: number;
	readonly interrupt: boolean;
	readonly abort: AbortController;
	dispatched: boolean;
	done: Promise<void>;
	withdrawn: boolean;
	timedOut: boolean;
	superseded: boolean;
	grantLost: boolean;
}

interface ApprovalBridgeContext {
	readonly kind: "prompt" | "steer" | "stop";
	readonly record: ActivePromptRecord | ActiveInterventionRecord;
	readonly proposalId: string;
	readonly digestPrefix: string;
	fullMessage: string | null;
	readonly expiresAtMs: number;
	readonly interrupt?: boolean;
}

const NONCE = /^[A-Za-z0-9_-]{16,64}$/;
const NONCES_KEPT = 256;
const INTERVENTIONS_KEPT = 40;
// Exact match with Pi's safe-prompt check (`adapters/pi/workbench.ts`): forbid all C0/C1/DEL/CR/LS/PS/bidi controls (allowing \n and \t).
const UNSAFE_PROMPT_CHARS_V0 = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/;
const UNSAFE_DISPLAY_CHARS = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g;
const OPEN_INTERVENTION = new Set<CodexWorkbenchInterventionStateV0>(["awaiting-approval", "dispatching", "sent"]);

/** A Codex operation as a session-authority operation: interruption is its own class, not a kind of message. */
const operationForAuthority = (operation: "prompt" | "steer" | "stop"): EndoSessionAuthorityOperationV0 =>
	operation === "stop" ? "interrupt" : operation;

const reply = (status: number, body: unknown) => ({ status, body });
const refuse = (status: number, error: string) => reply(status, { error });

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function sanitizeDisplay(value: string, max: number): string {
	return value.replace(UNSAFE_DISPLAY_CHARS, " ").trim().slice(0, max);
}

function summarizeSandbox(sandbox: unknown): string | null {
	if (typeof sandbox === "string") return sanitizeDisplay(sandbox, 64) || null;
	if (isRecord(sandbox) && typeof sandbox.type === "string") return sanitizeDisplay(sandbox.type, 64) || null;
	return null;
}

function summarizeScalarPolicy(value: unknown): string | null {
	if (typeof value === "string") return sanitizeDisplay(value, 64) || null;
	if (isRecord(value)) return "structured";
	return null;
}

function mapPromptRefusalCode(code: string | undefined, scoped: boolean): string {
	switch (code) {
		case "not-connected":
		case "stale-attachment":
		case "session-mismatch":
			return "session-ended";
		case "run-active":
			return "run-active";
		case "target-turn-mismatch":
			return scoped ? "stale-prompt-target" : "runtime-refused";
		case "capability-unavailable":
		case "unsupported-operation":
		case "stale-evidence":
			return "capability-unavailable";
		case "missing-authority":
		case "invalid-authority-scope":
		case "authority-expired":
		case "authority-replayed":
		case "payload-digest-mismatch":
			return "authorization-denied";
		default:
			return "runtime-refused";
	}
}

function mapInterventionRefusalCode(code: string | undefined): string {
	switch (code) {
		case "not-connected":
		case "stale-attachment":
			return "session-ended";
		case "run-active":
			return "run-active";
		case "no-active-run":
		case "target-turn-required":
			return "no-active-run";
		case "target-turn-mismatch":
			return "run-changed";
		case "capability-unavailable":
		case "unsupported-operation":
		case "stale-evidence":
			return "capability-unavailable";
		case "missing-authority":
		case "invalid-authority-scope":
		case "authority-expired":
		case "authority-replayed":
		case "payload-digest-mismatch":
			return "authorization-denied";
		case "session-mismatch":
			return "proposal-for-another-session";
		case "runtime-refused":
			return "runtime-refused";
		default:
			return "runtime-refused";
	}
}

export class CodexWorkbenchBrokerV0 implements EndoCockpitWorkbenchV0 {
	readonly #adapter: CodexDevelopAdapterV0;
	readonly #approver: CodexWorkbenchApproverV0;
	readonly #project: EndoProjectSourceV0 | undefined;
	readonly #aliasOf: ((sessionId: string) => string) | undefined;
	readonly #protection: EndoExecutionProtectionV0 | undefined;
	readonly #approvalWindowMs: number;
	readonly #now: () => number;
	readonly #pairing: EndoPairingV0;
	/** The standing session authority for this launch (runtime/contracts/session-authority.ts). */
	readonly #authority: EndoSessionAuthorityV0;
	/** The session-retention value this browser was given when it paired, and the pairing token it stands for. */
	#retention: { value: string; token: string } | null = null;
	/** How long a page grant lives before the browser's retention cookie renews it. */
	#grantMs = 60 * 60_000;
	#codeTarget: string | null = null;
	#pairedTarget: string | null = null;
	readonly #tasks: EndoWorkspaceRoutesV0 | null;
	readonly transcript: CodexLiveTranscriptV0;
	readonly controller: CodexLiveControllerV0;

	readonly #stopObservations: () => void;
	readonly #stopDeltas: () => void;

	#command: ActivePromptRecord | null = null;
	readonly #promptNonces = new Map<string, { view: CodexWorkbenchCommandViewV0; grant: string }>();
	readonly #interventions = new Map<string, ActiveInterventionRecord>();
	readonly #interventionNonces = new Map<string, { record: ActiveInterventionRecord; grant: string }>();
	/** One entry per interrupt nonce: the act it already made, so a replay makes no second one. */
	readonly #interruptNonces = new Map<string, { grant: string; requestId: string }>();
	#ended = false;
	#disposed = false;
	#closing = false;

	constructor(options: CodexWorkbenchBrokerOptionsV0) {
		this.#adapter = options.adapter;
		this.#approver = options.approver;
		this.#project = options.project;
		this.#aliasOf = options.aliasOf;
		this.#protection = options.protection;
		this.#approvalWindowMs = options.approvalWindowMs ?? CODEX_WORKBENCH_APPROVAL_WINDOW_MS_V0;
		this.#now = options.now ?? Date.now;
		this.#grantMs = 60 * 60_000;
		this.#pairing = new EndoPairingV0({
			now: this.#now,
			pairingWindowMs: 10 * 60_000,
			grantMs: this.#grantMs,
			closed: () => this.#disposed || this.#ended,
		});
		this.transcript = new CodexLiveTranscriptV0(() => this.#adapter.describe());
		const control = options.control;
		this.#authority = new EndoSessionAuthorityV0({
			mode: control?.mode ?? "strict",
			...(control?.profile === undefined ? {} : { profile: control.profile }),
			...(options.protection === undefined ? {} : { protection: options.protection }),
			...(control?.lifetimeMs === undefined ? {} : { lifetimeMs: control.lifetimeMs }),
			...(control?.maxSends === undefined ? {} : { maxSends: control.maxSends }),
			operations: (
				control?.operations ?? (control?.mode === "everyday" ? ["prompt", "steer", "interrupt"] : ["interrupt"])
			).filter((operation) => operation !== "queue"),
			now: this.#now,
			// A test's clock is both clocks; otherwise a budget's end is measured on one that cannot be set back.
			...(options.now === undefined ? {} : { monotonic: options.now }),
			closed: () => this.#disposed || this.#ended || this.#closing,
			subject: () => {
				const status = this.controller.status();
				const descriptor = this.#adapter.describe();
				const fingerprint =
					descriptor.runtimeFingerprint.status === "identified"
						? descriptor.runtimeFingerprint.fingerprintId
						: null;
				return {
					launchId: this.launchId,
					session: status.sessionKey === null ? null : (this.#sessionId() ?? null),
					attachment: descriptor.attachment.attachmentId,
					// The runner is the connection instance AND the runtime it was identified as: a replacement or a re-identification
					// is a different principal, and the authority ends rather than following it.
					runner:
						fingerprint === null ? null : { instanceId: this.#adapter.instanceId, fingerprintId: fingerprint },
					workspaceRoot: control?.workspaceRoot ?? descriptor.attachment.projectScope ?? "",
				};
			},
			onGranted: (authority) => {
				this.#adapter.recordWorkbench(
					"workbench.session-control-granted",
					endoSessionAuthorityGrantedPayloadV0(authority, this.#adapter.authorityDigestKey()),
				);
				queueMicrotask(() => {
					try {
						options.onSessionControl?.({ type: "granted", authority });
					} catch {}
				});
				return true;
			},
			onEnded: (authority, reason, sends) => {
				try {
					this.#adapter.recordWorkbench(
						"workbench.session-control-ended",
						endoSessionAuthorityEndedPayloadV0(authority, reason, sends, this.#now()),
					);
				} finally {
					try {
						options.onSessionControl?.({ type: "ended", authority, reason, sends });
					} catch {}
				}
			},
		});

		const approveOperation: CodexOperationApproverV0 = async (prompt, signal, context) => {
			const ctx = (context as ApprovalBridgeContext | undefined) ?? null;
			// A standing authority that covers this operation authorises it here, and nobody is asked. The operation names are the
			// authority's own: a Codex `turn/interrupt` is an `interrupt`, never a fourth kind of prompt.
			const covered =
				ctx !== null &&
				(prompt.operation !== "stop" || ctx.interrupt === true) &&
				ctx.record.grant !== null &&
				this.#granted(ctx.record.grant)
					? this.#authority.authorize(ctx.record.grant, operationForAuthority(prompt.operation))
					: null;
			if (covered !== null) {
				ctx!.record.view.approved = true;
				ctx!.record.view.authorizedBy = "session-grant";
				ctx!.record.view.state = "dispatching";
				ctx!.fullMessage = null;
				const grant = ctx!.record.grant!;
				return {
					approved: true,
					mechanism: "session-authority",
					authorityId: covered.authorityId,
					permitsDispatch: () => {
						const allowed =
							this.#granted(grant) && this.#authority.permitsAuthorizedDispatch(grant, covered.authorityId);
						if (!allowed) ctx!.record.grantLost = true;
						return allowed;
					},
				};
			}
			if (ctx?.interrupt === true) {
				ctx.record.grantLost = true;
				return { approved: false, reason: "not-authorized" };
			}
			const expiresAtMs = ctx?.expiresAtMs ?? this.#now() + this.#approvalWindowMs;
			const remainingMs = Math.max(1, expiresAtMs - this.#now());
			const timeout = AbortSignal.timeout(remainingMs);
			const combined = AbortSignal.any([signal, timeout]);
			const fullMessage = ctx?.fullMessage ?? null;
			let decision:
				| { readonly approved: true; readonly mechanism: "terminal-phrase" | "terminal-code" }
				| { readonly approved: false; readonly reason: string };
			try {
				decision = await this.#approver(
					{
						prompt,
						fullMessage,
						proposalId: ctx?.proposalId ?? `terminal:${prompt.operation}:${prompt.payloadDigest.slice(0, 12)}`,
						digestPrefix: ctx?.digestPrefix ?? prompt.payloadDigest.slice(0, 16),
						expiresAtMs,
						requestedFrom: ctx === null ? "terminal" : "page",
					},
					combined,
				);
			} finally {
				// Release private message text immediately once the approval prompt finishes.
				if (ctx !== null) ctx.fullMessage = null;
			}
			if (timeout.aborted && !signal.aborted) {
				if (ctx !== null) ctx.record.timedOut = true;
				return { approved: false, reason: "approval-timed-out" };
			}
			if (signal.aborted || !decision.approved) {
				return { approved: false, reason: decision.approved ? "aborted" : decision.reason };
			}
			// Re-verify broker-level invariants AFTER terminal approval and BEFORE returning `{ approved: true }` to the controller.
			if (this.#disposed || this.#ended || this.#closing) {
				return { approved: false, reason: "session-ended" };
			}
			if (ctx !== null) {
				if (ctx.record.withdrawn) return { approved: false, reason: "withdrawn" };
				if ("superseded" in ctx.record && ctx.record.superseded) {
					return { approved: false, reason: "superseded-by-stop" };
				}
				if (ctx.record.grant !== null && !this.#granted(ctx.record.grant)) {
					ctx.record.grantLost = true;
					return { approved: false, reason: "not-authorized" };
				}
				if (this.#now() > ctx.expiresAtMs) {
					ctx.record.timedOut = true;
					return { approved: false, reason: "approval-timed-out" };
				}
				const liveStatus = this.controller.status();
				if (
					liveStatus.connection !== "connected" ||
					liveStatus.sessionKey !== ctx.record.sessionKey ||
					this.#adapter.instanceId !== ctx.record.instanceId
				) {
					return { approved: false, reason: "session-ended" };
				}
				ctx.record.view.approved = true;
				ctx.record.view.authorizedBy = "terminal";
				ctx.record.view.state = "dispatching";
				const grant = ctx.record.grant;
				if (grant !== null)
					return {
						...decision,
						permitsDispatch: () => {
							const allowed = this.#granted(grant);
							if (!allowed) ctx.record.grantLost = true;
							return allowed;
						},
					};
			}
			return decision;
		};

		this.controller = new CodexLiveControllerV0({
			adapter: this.#adapter,
			approveOperation,
			approvalTtlMs: Math.min(60_000, this.#approvalWindowMs),
			now: this.#now,
		});

		this.#tasks =
			options.tasks === undefined
				? null
				: new EndoWorkspaceRoutesV0(
						options.tasks.open({
							launchId: this.launchId,
							attachment: this.#adapter.describe().attachment.attachmentId,
							session: {
								source: "codex-live",
								current: () => {
									const id = this.#sessionId();
									return !this.#disposed && !this.#ended && id !== null ? { sessionId: id } : null;
								},
							},
							...(this.#aliasOf === undefined ? {} : { aliasOf: this.#aliasOf }),
						}),
					);

		this.#stopObservations = this.#adapter.subscribeObservations((obs) => {
			let fileChangeCount: number | null = null;
			if (obs.body.kind === "tool-activity" && obs.body.activityKind === "file-change" && obs.body.callId !== null) {
				const targetCallId = obs.body.callId;
				const liveAct = this.#adapter.liveView().activity.find((a) => a.itemId === targetCallId);
				const match = liveAct?.name.match(/^fileChange\((\d+)\)$/);
				if (match !== null && match !== undefined) fileChangeCount = Number(match[1]);
			}
			this.transcript.pushObservation(obs, { fileChangeCount });

			if (obs.body.kind === "lifecycle") {
				this.observation.observe();
				if (
					obs.body.event === "turn-completed" ||
					obs.body.event === "turn-interrupted" ||
					obs.body.event === "turn-failed"
				) {
					const endedTurnId = obs.nativeIds.turnId;
					const ending: "completed" | "aborted" | "failed" | "unclassified" =
						obs.body.event === "turn-completed"
							? "completed"
							: obs.body.event === "turn-interrupted"
								? "aborted"
								: obs.body.turnState === "failed"
									? "failed"
									: "unclassified";
					for (const rec of this.#interventions.values()) {
						const matchesTurn =
							rec.targetTurnId === endedTurnId &&
							rec.instanceId === obs.instanceId &&
							rec.sessionKey === obs.sessionKey;
						if (matchesTurn && rec.view.runEnded === null) {
							rec.view.runEnded = ending;
						}
						// Abort any awaiting-approval stop/steer targeting the turn that just ended so it never blocks new prompts.
						if (matchesTurn && rec.view.state === "awaiting-approval") {
							rec.view.state = "refused";
							rec.view.reason = rec.runEpoch === undefined ? "no-active-run" : "stale-run-target";
							rec.abort.abort(rec.view.reason);
						}
					}
				} else if (obs.body.event === "connection-lost" || obs.body.event === "session-detached") {
					this.endSession();
				}
			}
		});

		this.#stopDeltas = this.#adapter.subscribeTranscriptDeltas((delta) => {
			if (delta.instanceId !== this.#adapter.instanceId) return;
			this.transcript.pushDelta(delta);
		});
	}

	readonly observation = new LifecycleSource(() => {
		if (this.#disposed || this.#ended || this.#closing) return null;
		const s = this.#adapter;
		if (s.runEpoch === null || !s.threadId) return null;
		return { instance: JSON.stringify([s.instanceId, s.threadId]), active: s.activeTurnId !== null };
	});
	get launchId(): string {
		return this.#adapter.launchId;
	}

	/** Issue a single-use pairing code on the controlling terminal. With `control`, it also carries session authority. */
	issuePairingCode(options: { control?: boolean } = {}): {
		code: string;
		expiresAtMs: number;
		authority: {
			operations: readonly EndoSessionAuthorityOperationV0[];
			workspaceRoot: string;
			basis: "trusted-local-operator";
			lifetimeMs: number | null;
			maxSends: number | null;
		} | null;
		refused: string | null;
	} {
		const issued = this.#pairing.issue();
		this.#codeTarget = this.#target();
		if (options.control !== true) {
			this.#authority.disarm();
			return { ...issued, authority: null, refused: null };
		}
		const armed = this.#authority.arm(issued.expiresAtMs);
		return armed.ok
			? { ...issued, authority: armed.scope, refused: null }
			: { ...issued, authority: null, refused: armed.reason };
	}

	/** THE TERMINAL ONLY. End the session authority now, and withdraw the authority an unredeemed code carries. */
	revokeSessionControl(): boolean {
		return this.#authority.revoke("revoked-on-terminal");
	}

	/** For the terminal: the mode in effect, the execution protection as observed now, and the authority (no token). */
	sessionControl(): EndoSessionAuthorityViewV0 & {
		current: (EndoSessionAuthorityGrantV0 & { sendsLeft: number | null }) | null;
	} {
		return { ...this.#authority.view(null, { terminal: true }), current: this.#authority.current() };
	}

	/**
	 * The pairing token this request is served as: the one it carried, or — for a request that carries none, which is what a reloaded
	 * page sends — the token the session-retention cookie the same browser holds was issued for.
	 */
	#holder(request: EndoCockpitWorkbenchRequestV0): string | null {
		const retention = request.retention ?? null;
		if (retention === null || this.#retention === null || !endoSameSecretV0(retention, this.#retention.value))
			return request.grant;
		if (request.grant !== null && !endoSameSecretV0(request.grant, this.#retention.token)) return request.grant;
		// The browser is still this one, so its grant keeps living: an expired token alone never sends the operator back to the terminal.
		this.#pairing.renew(this.#retention.token, this.#grantMs);
		return this.#retention.token;
	}

	/** Revoke the active pairing grant and abort any pending page-initiated approvals. */
	revokePairing(): void {
		this.#pairing.revoke();
		this.#abortPageRequests("grant-revoked");
	}

	revokeStudioJoin(): void {
		this.revokeSessionControl();
		this.revokePairing();
		this.#pairing.clear();
		this.#retention = null;
		this.#pairedTarget = null;
		this.#codeTarget = null;
		this.transcript.clear();
	}

	/** End the live session view: immediately drop all private transcript text, revoke grants, and abort pending requests. */
	endSession(): void {
		if (this.#ended) return;
		this.#ended = true;
		this.#authority.runtimeLost();
		this.#retention = null;
		this.#pairing.revoke();
		this.#abortAllRequests("session-ended");
		this.transcript.clear();
		this.#project?.dispose?.();
	}

	/** Stop accepting new requests while tearing down. */
	beginClose(): void {
		this.#closing = true;
		this.#authority.revoke("closing");
		this.#abortAllRequests("closing");
	}

	/** Release all resources held by this broker. Idempotent. */
	async dispose(): Promise<void> {
		if (this.#disposed) return;
		this.#disposed = true;
		this.#closing = true;
		this.#stopObservations();
		this.#stopDeltas();
		this.endSession();
		this.#command = null;
		this.#interventions.clear();
		this.#promptNonces.clear();
		this.#interventionNonces.clear();
		this.#interruptNonces.clear();
		await Promise.resolve();
	}

	async handle(request: EndoCockpitWorkbenchRequestV0): Promise<EndoCockpitWorkbenchReplyV0> {
		const live = this.controller.status();
		if (live.connection !== "connected" && !this.#ended && this.#adapter.threadId !== null) {
			this.endSession();
		}
		const [a, b, ...more] = request.route;
		// A reloaded page carries no token but the browser's retention cookie: it is served as the token it stands for.
		const holder = this.#holder(request);
		if (a === "pair" && b === "resume" && more.length === 0 && request.method === "POST" && request.query === "") {
			if (!isRecord(request.body) || Object.keys(request.body).length !== 0) return refuse(400, "bad-request");
			const resumed =
				request.grant === null && holder !== null && this.#granted(holder) ? this.#pairing.resume(holder) : null;
			return resumed === null ? reply(204, null) : reply(200, resumed);
		}
		const information = request.query === ENDO_WORKBENCH_SESSION_INFORMATION_QUERY_V0;
		if (a === "status" && b === undefined && request.method === "GET" && (request.query === "" || information)) {
			return reply(200, this.#status(holder !== null && this.#granted(holder), holder, information));
		}
		if (a === "pair" && b === undefined && request.method === "POST" && request.query === "") {
			const current = this.#target();
			if (this.#codeTarget !== current) return refuse(401, "pairing-refused");
			const answer = this.#pairing.pair(isRecord(request.body) ? request.body.code : undefined);
			if (answer.status !== 200) return answer;
			this.#pairedTarget = current;
			// Re-pairing invalidates the prior grant; cancel any pending approvals from the old grant.
			this.#abortPageRequests("grant-revoked");
			const token = (answer.body as { grant: string }).grant;
			this.#retention = null;
			if (this.#authority.paired(token) === null) return answer;
			// The retention value is this browser's re-authentication handle for the rest of the session, and it is replaced with
			// the token by any new pairing. It is never recorded, never logged and never sent to the page as a value it can read.
			const retention = randomBytes(32).toString("base64url");
			this.#retention = { value: retention, token };
			return { ...answer, retention };
		}
		// Everything below requires a live pairing grant.
		if (
			this.#pairing.granted(holder) &&
			request.method === "POST" &&
			(a === "prompt" || a === "attempt" || a === "intervention" || a === "interrupt") &&
			"target" in request &&
			request.target !== this.#target()
		)
			return refuse(409, "stale-target");
		// The standing authority answers an unpaired or revoked page too, and then says there is none: a page asks what it holds, not only
		// when it holds it. Its own route, so adding it never changes the exact shape the page already reads.
		if (a === "authority" && b === undefined && request.method === "GET" && request.query === "")
			return reply(200, {
				schemaVersion: ENDO_WORKBENCH_AUTHORITY_SCHEMA_V0,
				launchId: this.launchId,
				harness: "codex",
				...this.#authority.view(
					(() => {
						const asking = this.#holder(request);
						return asking !== null && this.#granted(asking) ? asking : null;
					})(),
				),
			});
		if (holder === null || !this.#granted(holder)) return refuse(401, "grant-required");
		const grant = holder;

		if (a === "prompt" && b === "target" && more.length === 0 && request.method === "GET" && request.query === "")
			return reply(200, {
				schemaVersion: ENDO_WORKBENCH_PROMPT_TARGET_SCHEMA_V0,
				target: this.#target(),
				idleGeneration: this.#promptTarget(this.#adapter.promptIdleEpoch),
			});
		if (
			a === "intervention" &&
			b === "target" &&
			more.length === 0 &&
			request.method === "GET" &&
			request.query === ""
		)
			return reply(200, this.#runTarget());

		if (a === "transcript" && b === undefined && request.method === "GET") {
			const match = /^after=(0|[1-9][0-9]{0,15})$/.exec(request.query);
			if (request.query !== "" && match === null) return refuse(400, "bad-request");
			const view = this.transcript.view(match === null ? 0 : Number(match[1]));
			return reply(200, { schemaVersion: LIVE_TRANSCRIPT_SCHEMA_V3, launchId: this.launchId, ...view });
		}
		if (a === "workspace") {
			if (this.#tasks === null) {
				return b === undefined && request.method === "GET" && request.query === ""
					? reply(200, ENDO_DEVELOP_WORKSPACE_ABSENT_V1)
					: refuse(404, "not-found");
			}
			const answer = await this.#tasks.route(request.route, request.method, request.query, request.body);
			return this.#granted(grant) ? answer : refuse(401, "grant-required");
		}
		if (a === "project") {
			const answer = await endoProjectRouteV0(this.#project, request.route, request.method, request.query);
			if (answer !== null) return this.#granted(grant) ? answer : refuse(401, "grant-required");
		}
		// The holder gives its session authority up. Reducing authority needs no terminal; nothing here can add any.
		if (
			a === "session-control" &&
			b === "revoke" &&
			more.length === 0 &&
			request.method === "POST" &&
			request.query === ""
		) {
			if (!isRecord(request.body) || Object.keys(request.body).length !== 0) return refuse(400, "bad-request");
			return this.#authority.relinquish(grant)
				? reply(200, this.#status(true, grant))
				: refuse(409, "no-session-control");
		}
		if (b === "propose" && more.length === 0 && request.method === "POST" && request.query === "") {
			const body = isRecord(request.body) ? request.body : null;
			// Prepared-attempt execution is explicitly out of scope for Codex in v0.
			if (a === "attempt") {
				if (body === null || Object.keys(body).join() !== "attemptId" || typeof body.attemptId !== "string")
					return refuse(400, "bad-request");
				return refuse(409, "not-offered");
			}
			if (a !== "prompt" && a !== "intervention") return refuse(404, "not-found");
			const runEpoch = request.runTarget === undefined ? undefined : (this.#adapter.runEpoch ?? undefined);
			if (
				a === "intervention" &&
				request.runTarget !== undefined &&
				(runEpoch === undefined || request.runTarget !== endoWorkbenchRunPinV0(this.#runTarget()))
			)
				return refuse(409, "stale-run-target");
			const terminal = typeof body?.message === "string" ? endoWorkbenchTerminalCommandInV0(body.message) : null;
			if (terminal !== null) {
				try {
					this.#adapter.recordWorkbenchCommandRefusal(a, terminal.command);
				} catch {}
				return reply(400, { error: "terminal-command", command: terminal.command });
			}
			return a === "prompt"
				? this.#proposePrompt(grant, body, request.promptTarget)
				: this.#proposeIntervention(grant, body, undefined, runEpoch);
		}
		if (a === "prompt" && b === "discard" && more.length === 0 && request.method === "POST" && request.query === "") {
			return this.#discardPrompt(isRecord(request.body) ? request.body : null);
		}
		if (a === "prompt" && b !== undefined && more.length === 0 && request.method === "GET" && request.query === "") {
			return this.#command?.view.proposalId === b ? reply(200, { ...this.#command.view }) : refuse(404, "not-found");
		}
		if (
			a === "interrupt" &&
			b === "request" &&
			more.length === 0 &&
			request.method === "POST" &&
			request.query === ""
		) {
			return this.#requestInterrupt(grant, isRecord(request.body) ? request.body : null);
		}
		if (a === "interrupt" && b === "target" && more.length === 0 && request.method === "GET" && request.query === "")
			return reply(200, {
				schemaVersion: ENDO_WORKBENCH_INTERRUPT_TARGET_SCHEMA_V0,
				target: this.#target(),
				targetTurnId: this.controller.status().activeTurnId,
			});
		if (
			a === "interrupt" &&
			b !== undefined &&
			more.length === 0 &&
			request.method === "GET" &&
			request.query === ""
		) {
			return this.#interruptView(grant, b);
		}
		if (a === "intervention" && b !== undefined && more.length === 0 && request.query === "") {
			const body = isRecord(request.body) ? request.body : null;
			if (request.method === "POST" && b === "discard") return this.#discardIntervention(body);
			if (request.method === "POST" && b === "check") return refuse(409, "not-offered");
			if (request.method === "GET") {
				const rec = this.#interventions.get(b);
				return rec === undefined ? refuse(404, "not-found") : reply(200, { ...rec.view });
			}
		}
		return refuse(404, "not-found");
	}

	// -------------------------------------------------------------------------------------------------------------
	// Prompt proposal & lifecycle
	// -------------------------------------------------------------------------------------------------------------

	#proposePrompt(
		grant: string,
		body: Record<string, unknown> | null,
		expected?: string,
	): { status: number; body: unknown } {
		const members = body === null ? "" : Object.keys(body).sort().join();
		if (body === null || (members !== "message" && members !== "message,nonce") || typeof body.message !== "string") {
			return refuse(400, "bad-request");
		}
		const nonce = members === "message" ? null : body.nonce;
		if (members !== "message") {
			if (typeof nonce !== "string" || !NONCE.test(nonce)) return refuse(400, "bad-request");
			const prior = this.#promptNonces.get(nonce);
			if (prior !== undefined)
				return prior.grant === grant ? reply(200, { ...prior.view }) : refuse(409, "not-offered");
		}
		const message = body.message;
		const byteLen = Buffer.byteLength(message, "utf8");
		if (
			message.trim().length === 0 ||
			byteLen > ENDO_WORKBENCH_MAX_PROMPT_BYTES_V0 ||
			UNSAFE_PROMPT_CHARS_V0.test(message)
		) {
			return refuse(400, "bad-request");
		}
		const offer = this.#promptOffer();
		const epoch = expected === undefined ? null : this.#adapter.promptIdleEpoch;
		if (expected !== undefined && this.#promptTarget(epoch) !== expected) return refuse(409, "stale-prompt-target");
		if (!offer.offered) return refuse(409, "not-offered");

		const status = this.controller.status();
		if (status.sessionKey === null) return refuse(409, "not-offered");

		const digest = endoDevelopOperationPayloadDigestV0({ kind: "prompt", message });
		const proposalId = `endo.evidence.workbench-prompt-${randomBytes(16).toString("hex")}`;
		const expiresAtMs = this.#now() + this.#approvalWindowMs;
		const view: CodexWorkbenchCommandViewV0 = {
			proposalId,
			state: "awaiting-approval",
			approved: false,
			authorizedBy: null,
			reason: null,
			disposition: null,
			bytes: byteLen,
			digestPrefix: digest.slice(0, 16),
			expiresAtMs,
			attempt: null,
		};
		const record: ActivePromptRecord = {
			view,
			grant,
			sessionKey: status.sessionKey,
			instanceId: this.#adapter.instanceId,
			abort: new AbortController(),
			withdrawn: false,
			timedOut: false,
			grantLost: false,
		};
		this.#command = record;
		if (typeof nonce === "string") {
			this.#promptNonces.set(nonce, { view, grant });
			if (this.#promptNonces.size > NONCES_KEPT) {
				const oldest = this.#promptNonces.keys().next().value;
				if (oldest !== undefined) this.#promptNonces.delete(oldest);
			}
		}

		const ctxEntry: ApprovalBridgeContext = {
			kind: "prompt",
			record,
			proposalId,
			digestPrefix: view.digestPrefix,
			fullMessage: message,
			expiresAtMs,
		};

		void this.controller
			.requestPrompt(message, record.abort.signal, ctxEntry, epoch ?? undefined)
			.then((outcome) => {
				if (outcome.status === "accepted") {
					record.view.state = "accepted";
					record.view.disposition = "started";
					record.view.reason = null;
					return;
				}
				if (outcome.status === "unknown") {
					record.view.state = "unknown";
					record.view.reason = null;
					return;
				}
				record.view.state = "refused";
				if (record.withdrawn || record.grantLost) {
					record.view.reason = "not-authorized";
				} else if (record.timedOut) {
					record.view.reason = "approval-timed-out";
				} else if (this.#ended || this.#closing || this.#disposed) {
					record.view.reason = "session-ended";
				} else {
					record.view.reason = mapPromptRefusalCode(outcome.code, epoch !== null);
				}
			})
			.catch(() => {
				record.view.state = "refused";
				record.view.reason = this.#ended ? "session-ended" : "runtime-refused";
			})
			.finally(() => {
				ctxEntry.fullMessage = null;
			});

		return reply(202, { ...view });
	}

	#discardPrompt(body: Record<string, unknown> | null): { status: number; body: unknown } {
		if (body === null || Object.keys(body).join() !== "proposalId" || typeof body.proposalId !== "string") {
			return refuse(400, "bad-request");
		}
		if (this.#command === null || this.#command.view.proposalId !== body.proposalId) {
			return refuse(404, "not-found");
		}
		if (this.#command.view.state !== "awaiting-approval") {
			return refuse(409, "not-awaiting");
		}
		this.#command.withdrawn = true;
		this.#command.view.state = "refused";
		this.#command.view.reason = "not-authorized";
		this.#command.abort.abort("withdrawn");
		return reply(200, { ...this.#command.view });
	}

	// -------------------------------------------------------------------------------------------------------------
	// Intervention proposal & lifecycle (targeted `stop` via `turn/interrupt`, plus `steer` only when admitted)
	// -------------------------------------------------------------------------------------------------------------

	/**
	 * `POST interrupt/request {targetTurnId, nonce}`: stop the exact turn the page observed, with no text and no phrase.
	 *
	 * Codex names its turns, so the target is the session's own `activeTurnId`: a `targetTurnId` that is not that turn is refused
	 * `stale-turn`, and a finished turn can never interrupt its successor. Where no session authority covers `interrupt` the page is told
	 * `needs-terminal` and nothing is dispatched. The STOP itself is one request class with one ledger; this route is its own door to it.
	 */
	async #requestInterrupt(
		grant: string,
		body: Record<string, unknown> | null,
	): Promise<{ status: number; body: unknown }> {
		const input = readEndoWorkbenchInterruptRequestV0(body);
		if (input === null) return refuse(400, "bad-request");
		const { nonce, targetTurnId } = input;
		const prior = this.#interruptNonces.get(nonce);
		if (prior !== undefined) {
			if (prior.grant !== grant) return refuse(409, "not-offered");
			const record = this.#interventions.get(prior.requestId);
			if (record === undefined) return refuse(404, "not-found");
			if (record.targetTurnId !== targetTurnId) return refuse(409, "stale-turn");
			return this.#interruptView(grant, prior.requestId);
		}
		const open = this.controller.status().activeTurnId;
		if (open === null)
			return reply(200, {
				schemaVersion: ENDO_WORKBENCH_AUTHORITY_SCHEMA_V0,
				requestId: null,
				targetTurnId: null,
				state: "unknown",
				reason: "no-run",
			});
		if (targetTurnId !== open) return refuse(409, "stale-turn");
		if (!this.#granted(grant) || !this.#authority.covers(grant, "interrupt")) return refuse(409, "needs-terminal");
		const answered = this.#proposeIntervention(grant, { operation: "stop" }, targetTurnId);
		if (answered.status !== 200 && answered.status !== 202) return answered;
		const requestId =
			isRecord(answered.body) && typeof answered.body.proposalId === "string" ? answered.body.proposalId : null;
		if (requestId === null) return answered;
		this.#interruptNonces.set(nonce, { grant, requestId });
		if (this.#interruptNonces.size > NONCES_KEPT)
			this.#interruptNonces.delete(this.#interruptNonces.keys().next().value!);
		if (answered.status === 200) return this.#interruptView(grant, requestId);
		const record = this.#interventions.get(requestId);
		if (record === undefined) return refuse(404, "not-found");
		let timer: ReturnType<typeof setTimeout> | undefined;
		try {
			await Promise.race([
				record.done,
				new Promise<void>((resolve) => {
					timer = setTimeout(resolve, 2000);
				}),
			]);
		} finally {
			clearTimeout(timer);
		}
		return this.#granted(grant) ? this.#interruptView(grant, requestId) : refuse(401, "grant-required");
	}

	/** One interruption, read live: the same record as the STOP it is, said in interruption's own vocabulary. */
	#interruptView(grant: string, requestId: string): { status: number; body: unknown } {
		const record = this.#interventions.get(requestId);
		if (record === undefined || !record.interrupt || record.grant !== grant) return refuse(404, "not-found");
		const { view, targetTurnId } = record;
		const body = {
			schemaVersion: ENDO_WORKBENCH_AUTHORITY_SCHEMA_V0,
			requestId: view.proposalId,
			targetTurnId,
			state:
				record.dispatched && view.approved && view.runEnded === "aborted"
					? "confirmed-interrupted"
					: OPEN_INTERVENTION.has(view.state)
						? "pending"
						: view.state,
			reason: view.reason,
			authorizedBy: view.authorizedBy,
			runEnded: view.runEnded,
		};
		return reply(body.state === "pending" ? 202 : 200, body);
	}

	#rememberInterventionNonce(nonce: unknown, record: ActiveInterventionRecord, grant: string): void {
		if (typeof nonce !== "string") return;
		this.#interventionNonces.set(nonce, { record, grant });
		if (this.#interventionNonces.size > NONCES_KEPT)
			this.#interventionNonces.delete(this.#interventionNonces.keys().next().value!);
	}

	#proposeIntervention(
		grant: string,
		body: Record<string, unknown> | null,
		interruptTarget?: string,
		runEpoch?: number,
	): { status: number; body: unknown } {
		if (body === null) return refuse(400, "bad-request");
		const keys = Object.keys(body).sort();
		const op = body.operation;
		if (op !== "stop" && op !== "steer" && op !== "queue") return refuse(400, "bad-request");

		if (op === "queue") {
			const validKeys = keys.join() === "message,operation" || keys.join() === "message,nonce,operation";
			if (!validKeys || typeof body.message !== "string") return refuse(400, "bad-request");
			return refuse(409, "not-offered");
		}

		const isStop = op === "stop";
		const allowedKeys = isStop
			? keys.join() === "operation" || keys.join() === "nonce,operation"
			: keys.join() === "message,operation" || keys.join() === "message,nonce,operation";
		if (!allowedKeys) return refuse(400, "bad-request");

		const nonce = "nonce" in body ? body.nonce : null;
		if (nonce !== null) {
			if (typeof nonce !== "string" || !NONCE.test(nonce)) return refuse(400, "bad-request");
			const prior = this.#interventionNonces.get(nonce);
			if (prior !== undefined) {
				return prior.grant === grant ? reply(200, { ...prior.record.view }) : refuse(409, "not-offered");
			}
		}

		let message: string | null = null;
		let byteLen: number | null = null;
		if (!isStop) {
			if (typeof body.message !== "string") return refuse(400, "bad-request");
			message = body.message;
			byteLen = Buffer.byteLength(message, "utf8");
			if (
				message.trim().length === 0 ||
				byteLen > ENDO_WORKBENCH_MAX_PROMPT_BYTES_V0 ||
				UNSAFE_PROMPT_CHARS_V0.test(message)
			) {
				return refuse(400, "bad-request");
			}
		}

		// Idempotent STOP: if a STOP is already open for THIS exact active turn, return it instead of starting a second.
		if (isStop) {
			const currentActiveTurnId = this.controller.status().activeTurnId;
			if (interruptTarget !== undefined && currentActiveTurnId !== interruptTarget) return refuse(409, "stale-turn");
			for (const existing of this.#interventions.values()) {
				if (
					existing.view.operation === "stop" &&
					(OPEN_INTERVENTION.has(existing.view.state) ||
						existing.view.state === "accepted" ||
						existing.view.state === "unknown") &&
					currentActiveTurnId !== null &&
					existing.targetTurnId === currentActiveTurnId
				) {
					if (existing.grant !== grant || (interruptTarget !== undefined && !existing.interrupt))
						return refuse(409, "not-offered");
					this.#rememberInterventionNonce(nonce, existing, grant);
					return reply(200, { ...existing.view });
				}
			}
		}

		const offer = isStop ? this.#stopOffer() : this.#steerOffer();
		if (!offer.offered) return refuse(409, "not-offered");

		const status = this.controller.status();
		if (status.sessionKey === null || status.activeTurnId === null) return refuse(409, "not-offered");
		const targetTurnId = status.activeTurnId;
		if (interruptTarget !== undefined && targetTurnId !== interruptTarget) return refuse(409, "stale-turn");

		// STOP supersedes any awaiting-approval STEER cleanly (matching Pi workbench semantics).
		if (isStop) {
			for (const existing of this.#interventions.values()) {
				if (existing.view.operation === "steer" && existing.view.state === "awaiting-approval") {
					existing.superseded = true;
					existing.view.state = "refused";
					existing.view.reason = "superseded-by-stop";
					existing.abort.abort("superseded-by-stop");
				}
			}
		}

		const digest = isStop
			? endoDevelopOperationPayloadDigestV0({ kind: "stop", targetTurnId })
			: endoDevelopOperationPayloadDigestV0({ kind: "steer", message: message as string, targetTurnId });
		const proposalId = `endo.evidence.intervention.proposal.${randomBytes(32).toString("hex")}`;
		const expiresAtMs = this.#now() + this.#approvalWindowMs;
		const view: CodexWorkbenchInterventionViewV0 = {
			proposalId,
			operation: op,
			state: "awaiting-approval",
			approved: false,
			authorizedBy: null,
			reason: null,
			disposition: null,
			bytes: byteLen,
			digestPrefix: digest.slice(0, 16),
			expiresAtMs,
			afterSeq: this.transcript.watermark,
			runEnded: null,
			consumption: null,
		};
		const record: ActiveInterventionRecord = {
			view,
			grant,
			sessionKey: status.sessionKey,
			instanceId: this.#adapter.instanceId,
			targetTurnId,
			interrupt: interruptTarget !== undefined,
			...(runEpoch === undefined ? {} : { runEpoch }),
			abort: new AbortController(),
			dispatched: false,
			done: Promise.resolve(),
			withdrawn: false,
			timedOut: false,
			superseded: false,
			grantLost: false,
		};
		this.#interventions.set(proposalId, record);
		if (this.#interventions.size > INTERVENTIONS_KEPT) {
			const oldest = this.#interventions.keys().next().value;
			if (oldest !== undefined) this.#interventions.delete(oldest);
		}
		this.#rememberInterventionNonce(nonce, record, grant);

		const kind: "steer" | "stop" = isStop ? "stop" : "steer";
		const ctxEntry: ApprovalBridgeContext = {
			kind,
			record,
			proposalId,
			digestPrefix: view.digestPrefix,
			fullMessage: message,
			expiresAtMs,
			interrupt: record.interrupt,
		};

		const runPromise = isStop
			? this.controller.requestStop(targetTurnId, record.abort.signal, ctxEntry)
			: this.controller.requestSteer(message as string, targetTurnId, record.abort.signal, ctxEntry, runEpoch);

		record.done = runPromise
			.then((outcome) => {
				record.dispatched = outcome.status === "accepted" || (outcome.status === "unknown" && outcome.dispatched);
				if (outcome.status === "accepted") {
					record.view.state = "accepted";
					record.view.disposition = isStop ? null : "handled";
					record.view.reason = null;
					return;
				}
				if (outcome.status === "unknown") {
					record.view.state = "unknown";
					record.view.reason = "runtime-failed";
					return;
				}
				record.view.state = "refused";
				if (record.superseded) {
					record.view.reason = "superseded-by-stop";
				} else if (record.withdrawn) {
					record.view.reason = "withdrawn";
				} else if (record.grantLost) {
					record.view.reason = "not-authorized";
				} else if (record.timedOut) {
					record.view.reason = "approval-timed-out";
				} else if (this.#ended || this.#closing || this.#disposed) {
					record.view.reason = "session-ended";
				} else {
					record.view.reason =
						runEpoch !== undefined &&
						(record.abort.signal.reason === "stale-run-target" ||
							outcome.code === "target-turn-mismatch" ||
							outcome.code === "no-active-run")
							? "stale-run-target"
							: mapInterventionRefusalCode(outcome.code);
				}
			})
			.catch(() => {
				record.view.state = "refused";
				record.view.reason = this.#ended ? "session-ended" : "runtime-failed";
			})
			.finally(() => {
				ctxEntry.fullMessage = null;
			});

		return reply(202, { ...view });
	}

	#discardIntervention(body: Record<string, unknown> | null): { status: number; body: unknown } {
		if (body === null || Object.keys(body).join() !== "proposalId" || typeof body.proposalId !== "string") {
			return refuse(400, "bad-request");
		}
		const rec = this.#interventions.get(body.proposalId);
		if (rec === undefined) return refuse(404, "not-found");
		if (rec.view.state !== "awaiting-approval") return refuse(409, "not-awaiting");
		rec.withdrawn = true;
		rec.view.state = "refused";
		rec.view.reason = "withdrawn";
		rec.abort.abort("withdrawn");
		return reply(200, { ...rec.view });
	}

	// -------------------------------------------------------------------------------------------------------------
	// Offers & status projection
	// -------------------------------------------------------------------------------------------------------------

	#promptAwaiting(): boolean {
		return this.#command !== null && this.#command.view.state === "awaiting-approval";
	}

	#interventionAwaiting(): boolean {
		for (const rec of this.#interventions.values()) {
			if (rec.view.state === "awaiting-approval") return true;
		}
		return false;
	}

	#offerRefusal(reason: string | null, fallback: string): { offered: false; reason: string } {
		const safe = reason === null ? "" : sanitizeDisplay(reason, 400);
		return { offered: false, reason: safe.length > 0 ? safe : fallback };
	}

	#promptOffer(): { offered: boolean; reason: string | null } {
		if (this.#disposed || this.#ended || this.#closing) {
			return this.#offerRefusal(null, "The Codex session has ended.");
		}
		const s = this.controller.status();
		if (s.connection !== "connected") {
			return this.#offerRefusal(s.connectionReason, "Codex session is disconnected.");
		}
		if (!s.capabilities.prompt.admitted) {
			return this.#offerRefusal(s.capabilities.prompt.reason, "Prompt dispatch is not admitted.");
		}
		if (s.activeTurnId !== null) {
			return this.#offerRefusal(null, "A Codex turn is already active. Wait for it to finish or request stop.");
		}
		if (this.#promptAwaiting() || this.#interventionAwaiting()) {
			return this.#offerRefusal(null, "Another request is already awaiting approval on the attached terminal.");
		}
		if (this.#command !== null && this.#command.view.state === "dispatching") {
			return this.#offerRefusal(null, "A prompt is currently being sent to Codex.");
		}
		return { offered: true, reason: null };
	}

	#stopOffer(): { offered: boolean; reason: string | null } {
		if (this.#disposed || this.#ended || this.#closing) {
			return this.#offerRefusal(null, "The Codex session has ended.");
		}
		const s = this.controller.status();
		if (s.connection !== "connected") {
			return this.#offerRefusal(s.connectionReason, "Codex session is disconnected.");
		}
		if (!s.capabilities.stop.admitted) {
			return this.#offerRefusal(s.capabilities.stop.reason, "Targeted turn interruption is not admitted.");
		}
		if (s.activeTurnId === null) {
			return this.#offerRefusal(null, "No active Codex turn to interrupt.");
		}
		if (this.#promptAwaiting()) {
			return this.#offerRefusal(null, "A prompt request is awaiting approval on the attached terminal.");
		}
		return { offered: true, reason: null };
	}

	#steerOffer(): { offered: boolean; reason: string | null } {
		if (this.#disposed || this.#ended || this.#closing) {
			return this.#offerRefusal(null, "The Codex session has ended.");
		}
		const s = this.controller.status();
		if (s.connection !== "connected") {
			return this.#offerRefusal(s.connectionReason, "Codex session is disconnected.");
		}
		if (!s.capabilities.steer.admitted) {
			return this.#offerRefusal(s.capabilities.steer.reason, "Codex turn/steer is not admitted for this session.");
		}
		if (s.activeTurnId === null) {
			return this.#offerRefusal(null, "No active Codex turn to steer.");
		}
		if (this.#promptAwaiting() || this.#interventionAwaiting()) {
			return this.#offerRefusal(null, "Another request is already awaiting approval on the attached terminal.");
		}
		return { offered: true, reason: null };
	}

	#granted(grant: string | null): boolean {
		if (this.#pairedTarget !== null && this.#pairedTarget !== this.#target()) this.#pairedTarget = null;
		return !this.#disposed && !this.#ended && this.#pairedTarget !== null && this.#pairing.granted(grant);
	}

	#sessionId(): string | null {
		const threadId = this.#adapter.threadId;
		return threadId === null ? null : codexEndoSessionIdV0(threadId);
	}

	#sessionAlias(): string | null {
		const id = this.#sessionId();
		if (id === null) return null;
		if (this.#aliasOf !== undefined) return this.#aliasOf(id);
		// Opaque launch-scoped alias when no cockpit digest key is wired (stable across unpaired->paired, never leaks raw threadId).
		const hash = createHash("sha256").update(`${this.launchId}:${id}`).digest("hex").slice(0, 32);
		return `endo.session.${hash}`;
	}

	#codexInfo(paired: boolean, lv: ReturnType<CodexDevelopAdapterV0["liveView"]>): CodexWorkbenchInfoV0 {
		const cs = this.controller.status();
		const ep = lv.effectivePolicy;
		const connected = cs.connection === "connected" && !this.#ended;
		const sanitizeUsage = (u: typeof lv.lastUsage): CodexWorkbenchUsageSummaryV0 | null =>
			u === null
				? null
				: {
						inputTokens: u.inputTokens,
						outputTokens: u.outputTokens,
						cachedInputTokens: u.cachedInputTokens,
						cacheWriteTokens: u.cacheWriteTokens,
						reasoningTokens: u.reasoningTokens,
						totalTokens: u.totalTokens,
						costUsd: u.costUsd,
					};
		return {
			version: cs.version === null ? null : sanitizeDisplay(cs.version, 64) || null,
			fingerprintConfidence: cs.fingerprintConfidence,
			model: ep?.model === null || ep?.model === undefined ? null : sanitizeDisplay(ep.model, 128) || null,
			reasoningEffort:
				ep?.reasoningEffort === null || ep?.reasoningEffort === undefined
					? null
					: sanitizeDisplay(ep.reasoningEffort, 32) || null,
			sandbox: summarizeSandbox(ep?.sandbox),
			approvalPolicy: summarizeScalarPolicy(ep?.approvalPolicy),
			approvalsReviewer: summarizeScalarPolicy(ep?.approvalsReviewer),
			// Privacy boundary: thread/turn coordinates, token usage, and native approval summaries are exposed ONLY to a paired page.
			threadId: paired && connected ? lv.threadId : null,
			activeTurnId: paired && connected ? lv.activeTurnId : null,
			connectionReason: connected
				? null
				: sanitizeDisplay(cs.connectionReason ?? "Codex session disconnected.", 240),
			usage:
				paired && connected
					? {
							last: sanitizeUsage(lv.lastUsage),
							total: sanitizeUsage(lv.totalUsage),
							modelContextWindow: lv.modelContextWindow,
						}
					: null,
			pendingNativeApprovals:
				paired && connected
					? lv.pendingApprovals.slice(0, 20).map((req) => ({
							requestId: sanitizeDisplay(req.requestId, 128),
							approvalKind: sanitizeDisplay(req.approvalKind, 64),
							nativeMethod: sanitizeDisplay(req.nativeMethod, 128),
							requestedScope: sanitizeDisplay(req.requestedScope, 32),
							turnId: req.turnId === null ? null : sanitizeDisplay(req.turnId, 128),
							itemId: req.itemId === null ? null : sanitizeDisplay(req.itemId, 128),
							summary: sanitizeDisplay(req.summary, CODEX_MAX_APPROVAL_SUMMARY_CHARS_V0),
						}))
					: [],
			recentNativeApprovals:
				paired && connected
					? lv.recentApprovals.slice(0, 20).map((r) => ({
							requestId: sanitizeDisplay(r.requestId, 128),
							approvalKind: sanitizeDisplay(r.approvalKind, 64),
							nativeMethod: sanitizeDisplay(r.nativeMethod, 128),
							resolution: r.resolution,
							code: r.code === null ? null : sanitizeDisplay(r.code, 64),
							resolvedAtMs: r.resolvedAtMs,
						}))
					: [],
		};
	}

	#target(): string {
		return createHash("sha256")
			.update(
				JSON.stringify([
					this.launchId,
					this.#adapter.describe().attachment.attachmentId,
					this.#adapter.threadId,
					this.#adapter.instanceId,
				]),
			)
			.digest("hex");
	}

	#promptTarget(epoch: number | null): string | null {
		return epoch === null
			? null
			: createHash("sha256")
					.update(JSON.stringify([ENDO_WORKBENCH_PROMPT_TARGET_SCHEMA_V0, this.#target(), epoch]))
					.digest("hex");
	}

	#runTarget(): EndoWorkbenchRunTargetV0 {
		const target = this.#target();
		const run = this.#adapter.activeTurnId;
		const epoch = this.#adapter.runEpoch;
		const schemaVersion = ENDO_WORKBENCH_RUN_TARGET_SCHEMA_V0;
		const hash = (value: string | number) =>
			createHash("sha256")
				.update(JSON.stringify([schemaVersion, target, value]))
				.digest("hex");
		return {
			schemaVersion,
			target,
			runId: run === null || epoch === null ? null : hash(run),
			idleGeneration: run === null || epoch === null ? null : hash(epoch),
		};
	}

	#status(paired: boolean, holder: string | null = null, information = false): Record<string, unknown> {
		const lv = this.#adapter.liveView();
		const cs = this.controller.status();
		const connected = cs.connection === "connected" && !this.#ended;
		const run: "active" | "idle" | "unknown" = !connected ? "unknown" : cs.activeTurnId !== null ? "active" : "idle";
		const seen = endoObserveProtectionV0(this.#protection);
		const protection = {
			state: seen.state,
			level: seen.level,
			mechanism: seen.mechanism,
			limitations: [...seen.limitations],
		};
		const view = this.#authority.view(paired ? holder : null);
		return {
			schemaVersion: CODEX_WORKBENCH_STATUS_SCHEMA_V0,
			launchId: this.launchId,
			harness: "codex",
			connection: connected ? "connected" : "disconnected",
			run,
			session: this.#sessionAlias(),
			attachment: this.#adapter.describe().attachment.attachmentId,
			target: connected ? this.#target() : null,
			offers: {
				prompt: this.#promptOffer(),
				attempt: {
					offered: false,
					reason: "Prepared-attempt execution is not yet supported for Codex sessions (v0).",
				},
				steer: this.#steerOffer(),
				queue: {
					offered: false,
					reason: "Codex App Server exposes no Pi-equivalent follow-up queue.",
				},
				stop: this.#stopOffer(),
			},
			paired,
			// What governs the next request, and what bounds the agent: two different answers, kept apart.
			mode: view.mode,
			protection,
			// The member a page built before this change still reads (see runtime/contracts/session-authority.ts).
			sessionControl: endoLegacySessionControlV0(view),
			command: paired && this.#command !== null ? { ...this.#command.view } : null,
			interventions: paired
				? [...this.#interventions.values()].map(({ view }) => ({
						...view,
						reason: view.reason === "stale-run-target" ? "run-changed" : view.reason,
					}))
				: [],
			transcript: { watermark: this.transcript.watermark, firstSeq: this.transcript.firstSeq },
			codex: this.#codexInfo(paired, lv),
			...(information && connected && paired
				? {
						sessionInformation: {
							configuration: {},
							resources: {
								contextReportedAtMs: lv.modelContextWindow === null ? null : lv.usageReportedAtMs,
								lastTurnReportedAtMs: lv.lastUsage === null ? null : lv.usageReportedAtMs,
								cumulativeReportedAtMs: lv.totalUsage === null ? null : lv.usageReportedAtMs,
							},
							authority: { promptAdmitted: cs.capabilities.prompt.admitted },
						} satisfies EndoWorkbenchSessionInformationV0,
					}
				: {}),
		};
	}

	#abortPageRequests(reason: string): void {
		if (this.#command !== null && this.#command.grant !== null && this.#command.view.state === "awaiting-approval") {
			this.#command.grantLost = true;
			this.#command.view.state = "refused";
			this.#command.view.reason = "not-authorized";
			this.#command.abort.abort(reason);
		}
		for (const rec of this.#interventions.values()) {
			if (rec.grant !== null && rec.view.state === "awaiting-approval") {
				rec.grantLost = true;
				rec.view.state = "refused";
				rec.view.reason = "not-authorized";
				rec.abort.abort(reason);
			}
		}
	}

	#abortAllRequests(reason: string): void {
		if (this.#command !== null && this.#command.view.state === "awaiting-approval") {
			this.#command.view.state = "refused";
			this.#command.view.reason = "session-ended";
			this.#command.abort.abort(reason);
		}
		for (const rec of this.#interventions.values()) {
			if (rec.view.state === "awaiting-approval") {
				rec.view.state = "refused";
				rec.view.reason = "session-ended";
				rec.abort.abort(reason);
			}
		}
	}
}
