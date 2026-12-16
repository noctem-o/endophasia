import { LifecycleSource } from "../../runtime/contracts/broker-lifecycle.ts";
// ACP v1 workbench broker: serves one governed live ACP v1 attachment to Endophasia Studio's DEVELOP workspace.
//
// Authority & security invariants (DEVELOP-ACP-LIVE-001):
// - Implements `EndoCockpitWorkbenchV0` (`protocol/workbench-http.ts`), reusing `cockpit-http/server.ts` loopback guards
//   and the independent multi-attachment registry / IPC relay.
// - Everyday-first by default (`mode: "everyday"`, standing authority covering `["prompt"]` only — one explicit
//   controlling-terminal pairing act, no arbitrary time/send limits unless configured). Strict mode remains available
//   with per-prompt terminal confirmation.
// - Idle-only prompting: pins every scoped prompt to `X-Endo-Target` and `X-Endo-Prompt-Target` (`idleGeneration`)
//   and revalidates attachment, connection instance, authority holder, and idle generation immediately before dispatch.
// - Native ACP `session/request_permission` requests remain strictly terminal-owned; this broker exposes ONLY read-only
//   bounded summaries to a paired page (never unpaired) and exposes NO browser approval route.
// - Unsupported operations (`steer`, `queue`, exact Studio `stop`, `attempt`, `resume`) are refused explicitly as
//   `not-offered` with clear, truthful explanations.
// - Memory-only live transcript (`AcpLiveTranscriptV0`) is served only to a paired page and cleared on disconnect/dispose.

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
	type EndoWorkbenchSessionInformationV0,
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
import { type AcpApprovalPromptV0, AcpLiveControllerV0, type AcpOperationApproverV0 } from "./controller.ts";
import type { AcpCancelSettlementStateV0, AcpDevelopAdapterV0, AcpTurnFailureV0 } from "./develop-adapter.ts";
import { AcpLiveTranscriptV0, LIVE_TRANSCRIPT_SCHEMA_V3 } from "./live-transcript.ts";
import { ACP_MAX_PERMISSION_SUMMARY_CHARS_V0 } from "./native-permissions.ts";

export const ACP_WORKBENCH_STATUS_SCHEMA_V0 = "endo.workbench-status.v0";
export const ACP_WORKBENCH_APPROVAL_WINDOW_MS_V0 = 120_000;

export interface AcpWorkbenchPendingPermissionV0 {
	readonly requestId: string;
	readonly toolCallId: string | null;
	readonly toolTitle: string | null;
	readonly toolKind: string | null;
	readonly summary: string;
	readonly offersPersistentPolicy: boolean;
	readonly options: readonly {
		readonly optionId: string;
		readonly name: string;
		readonly kind: string;
		readonly oneShot: boolean;
	}[];
}

export interface AcpWorkbenchRecentPermissionV0 {
	readonly requestId: string;
	readonly toolCallId: string | null;
	readonly resolution: "accepted" | "declined" | "cancelled";
	readonly chosenOptionKind: string | null;
	readonly code: string | null;
	readonly resolvedAtMs: number;
}

export interface AcpWorkbenchInfoV0 {
	readonly protocolVersion: number | null;
	readonly agentName: string | null;
	readonly agentTitle: string | null;
	readonly agentVersion: string | null;
	readonly fingerprintConfidence: "strong" | "reduced" | "unidentified";
	readonly model: string | null;
	readonly currentModeId: string | null;
	readonly sessionId: string | null;
	readonly connectionReason: string | null;
	readonly cancelState: AcpCancelSettlementStateV0;
	readonly lastStopReason: string | null;
	/** Why the last turn ended without a stop reason: at most a JSON-RPC error code, never the agent's words. Paired pages only. */
	readonly lastTurnFailure: AcpTurnFailureV0 | null;
	readonly contextUsage: {
		readonly used: number;
		readonly size: number;
		readonly cost: { readonly amount: number; readonly currency: string } | null;
	} | null;
	readonly plan: {
		readonly total: number;
		readonly pending: number;
		readonly inProgress: number;
		readonly completed: number;
	} | null;
	readonly pendingNativePermissions: readonly AcpWorkbenchPendingPermissionV0[];
	readonly recentNativePermissions: readonly AcpWorkbenchRecentPermissionV0[];
}

/**
 * What can be known of one prompt over ACP v1, in order. Nothing here is an acceptance, because ACP has no reply that accepts:
 * - `dispatching`: authorised here, and being written to the agent's input.
 * - `sent`: written. Whether the agent read it is not known.
 * - `answered`: the agent ended the turn with a stop reason. That is the turn's end, not proof of what it did.
 * - `refused`: not sent, or (reason `agent-refused`) sent and answered with a JSON-RPC error.
 * - `unknown`: sent in whole or in part, and no valid answer was seen. It is never sent again.
 */
export type AcpWorkbenchCommandStateV0 =
	| "awaiting-approval"
	| "dispatching"
	| "sent"
	| "answered"
	| "refused"
	| "unknown";

export interface AcpWorkbenchCommandViewV0 {
	proposalId: string;
	state: AcpWorkbenchCommandStateV0;
	approved: boolean;
	authorizedBy: EndoWorkbenchAuthorizedByV0;
	reason: string | null;
	/** Always null: ACP v1 reports no disposition for a prompt. */
	disposition: null;
	bytes: number;
	digestPrefix: string;
	expiresAtMs: number;
	attempt: null;
	/** The agent's JSON-RPC error code, when it refused this prompt. */
	errorCode: number | null;
}

export interface AcpWorkbenchApprovalContextV0 {
	readonly prompt: AcpApprovalPromptV0;
	readonly fullMessage: string | null;
	readonly proposalId: string;
	readonly digestPrefix: string;
	readonly expiresAtMs: number;
	readonly requestedFrom: "page" | "terminal";
}

export type AcpWorkbenchApproverV0 = (
	context: AcpWorkbenchApprovalContextV0,
	signal: AbortSignal,
) => Promise<
	| { readonly approved: true; readonly mechanism: "terminal-phrase" | "terminal-code" }
	| { readonly approved: false; readonly reason: string }
>;

export interface AcpWorkbenchControlOptionsV0 {
	readonly mode: EndoInteractionModeV0;
	readonly profile?: EndoProtectionProfileV0;
	readonly lifetimeMs?: number;
	readonly maxSends?: number;
	readonly workspaceRoot: string;
}

export type AcpWorkbenchAuthorityEventV0 =
	| { readonly type: "granted"; readonly authority: EndoSessionAuthorityGrantV0 }
	| {
			readonly type: "ended";
			readonly authority: EndoSessionAuthorityGrantV0;
			readonly reason: EndoSessionAuthorityEndReasonV0;
			readonly sends: number;
	  };

export interface AcpWorkbenchBrokerOptionsV0 {
	readonly adapter: AcpDevelopAdapterV0;
	readonly approver: AcpWorkbenchApproverV0;
	readonly control?: AcpWorkbenchControlOptionsV0;
	readonly onSessionControl?: (event: AcpWorkbenchAuthorityEventV0) => void;
	readonly project?: EndoProjectSourceV0;
	readonly tasks?: { open(host: DevelopLaunchHostV0): DevelopLaunchWorkspaceV0 };
	readonly protection?: EndoExecutionProtectionV0;
	readonly aliasOf?: (sessionId: string) => string;
	readonly approvalWindowMs?: number;
	readonly now?: () => number;
}

interface ActivePromptRecord {
	readonly view: AcpWorkbenchCommandViewV0;
	readonly grant: string | null;
	readonly sessionKey: string;
	readonly instanceId: string;
	readonly abort: AbortController;
	/** The turn this prompt opened has ended: its state is final. */
	settled: boolean;
	withdrawn: boolean;
	timedOut: boolean;
	grantLost: boolean;
}

interface ApprovalBridgeContext {
	readonly record: ActivePromptRecord;
	readonly proposalId: string;
	readonly digestPrefix: string;
	fullMessage: string | null;
	readonly expiresAtMs: number;
}

const NONCE = /^[A-Za-z0-9_-]{16,64}$/;
const NONCES_KEPT = 256;
const UNSAFE_PROMPT_CHARS_V0 = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/;
const UNSAFE_DISPLAY_CHARS = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g;

const reply = (status: number, body: unknown) => ({ status, body });
const refuse = (status: number, error: string) => reply(status, { error });

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function sanitizeDisplay(value: string, max: number): string {
	return value.replace(UNSAFE_DISPLAY_CHARS, " ").trim().slice(0, max);
}

function mapPromptRefusalCode(code: string | undefined, scoped: boolean): string {
	switch (code) {
		case "not-connected":
		case "stale-attachment":
		case "cross-session-control":
			return "session-ended";
		case "run-active":
			return "run-active";
		case "target-turn-mismatch":
			return scoped ? "stale-prompt-target" : "runtime-refused";
		case "operation-unavailable":
		case "operation-unsupported":
		case "capability-not-admitted":
		case "capability-stale":
			return "capability-unavailable";
		case "missing-authority":
		case "authority-expired":
		case "authority-operation-mismatch":
		case "authority-payload-mismatch":
		case "cross-source-control":
		case "control-path-mismatch":
		case "project-scope-mismatch":
		case "session-grant-not-permitted":
			return "authorization-denied";
		default:
			return "runtime-refused";
	}
}

export class AcpWorkbenchBrokerV0 implements EndoCockpitWorkbenchV0 {
	readonly #adapter: AcpDevelopAdapterV0;
	readonly #approver: AcpWorkbenchApproverV0;
	readonly #project: EndoProjectSourceV0 | undefined;
	readonly #aliasOf: ((sessionId: string) => string) | undefined;
	readonly #protection: EndoExecutionProtectionV0 | undefined;
	readonly #approvalWindowMs: number;
	readonly #now: () => number;
	readonly #pairing: EndoPairingV0;
	readonly #authority: EndoSessionAuthorityV0;
	#retention: { value: string; token: string } | null = null;
	readonly #grantMs = 60 * 60_000;
	#codeTarget: string | null = null;
	#pairedTarget: string | null = null;
	readonly #tasks: EndoWorkspaceRoutesV0 | null;
	readonly transcript: AcpLiveTranscriptV0;
	readonly controller: AcpLiveControllerV0;

	readonly #stopObservations: () => void;
	readonly #stopLiveUpdates: () => void;

	#command: ActivePromptRecord | null = null;
	/** The page's request that was approved last, until its turn opens. Null when the terminal's own prompt was. */
	#approved: ActivePromptRecord | null = null;
	/** The page's request whose turn is open. ACP allows one open turn, so a turn's end is this request's end. */
	#openTurn: ActivePromptRecord | null = null;
	readonly #promptNonces = new Map<string, { view: AcpWorkbenchCommandViewV0; grant: string }>();
	#ended = false;
	#disposed = false;
	#closing = false;

	constructor(options: AcpWorkbenchBrokerOptionsV0) {
		this.#adapter = options.adapter;
		this.#approver = options.approver;
		this.#project = options.project;
		this.#aliasOf = options.aliasOf;
		this.#protection = options.protection;
		this.#approvalWindowMs = options.approvalWindowMs ?? ACP_WORKBENCH_APPROVAL_WINDOW_MS_V0;
		this.#now = options.now ?? Date.now;
		this.#pairing = new EndoPairingV0({
			now: this.#now,
			pairingWindowMs: 10 * 60_000,
			grantMs: this.#grantMs,
			closed: () => this.#disposed || this.#ended,
		});
		this.transcript = new AcpLiveTranscriptV0(() => this.#adapter.describe());

		const control = options.control;
		const mode: EndoInteractionModeV0 = control?.mode ?? "everyday";
		this.#authority = new EndoSessionAuthorityV0({
			mode,
			...(control?.profile === undefined ? {} : { profile: control.profile }),
			...(options.protection === undefined ? {} : { protection: options.protection }),
			...(control?.lifetimeMs === undefined ? {} : { lifetimeMs: control.lifetimeMs }),
			...(control?.maxSends === undefined ? {} : { maxSends: control.maxSends }),
			// Everyday covers idle-only `prompt` only. Strict covers no browser operation because exact Studio Stop is unavailable.
			operations: mode === "everyday" ? ["prompt"] : ["interrupt"],
			operationAvailable: (op) => op === "prompt" && mode === "everyday",
			now: this.#now,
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
					session: status.sessionKey === null ? null : (this.#adapter.endoSessionId ?? null),
					attachment: descriptor.attachment.attachmentId,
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

		const approveOperation: AcpOperationApproverV0 = async (prompt, signal, context) => {
			const ctx = (context as ApprovalBridgeContext | undefined) ?? null;
			this.#approved = null;
			const covered =
				ctx !== null && ctx.record.grant !== null && this.#granted(ctx.record.grant)
					? this.#authority.authorize(ctx.record.grant, "prompt")
					: null;
			if (covered !== null) {
				this.#approved = ctx!.record;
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
							!this.#disposed &&
							!this.#ended &&
							!this.#closing &&
							!ctx!.record.withdrawn &&
							this.#granted(grant) &&
							this.#authority.permitsAuthorizedDispatch(grant, covered.authorityId);
						if (!allowed) ctx!.record.grantLost = true;
						return allowed;
					},
				};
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
						proposalId: ctx?.proposalId ?? `terminal:prompt:${prompt.payloadDigest.slice(0, 12)}`,
						digestPrefix: ctx?.digestPrefix ?? prompt.payloadDigest.slice(0, 16),
						expiresAtMs,
						requestedFrom: ctx === null ? "terminal" : "page",
					},
					combined,
				);
			} finally {
				if (ctx !== null) ctx.fullMessage = null;
			}
			if (timeout.aborted && !signal.aborted) {
				if (ctx !== null) ctx.record.timedOut = true;
				return { approved: false, reason: "approval-timed-out" };
			}
			if (signal.aborted || !decision.approved) {
				return { approved: false, reason: decision.approved ? "aborted" : decision.reason };
			}
			if (this.#disposed || this.#ended || this.#closing) {
				return { approved: false, reason: "session-ended" };
			}
			if (ctx !== null) {
				if (ctx.record.withdrawn) return { approved: false, reason: "withdrawn" };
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
				this.#approved = ctx.record;
				ctx.record.view.approved = true;
				ctx.record.view.authorizedBy = "terminal";
				ctx.record.view.state = "dispatching";
				const grant = ctx.record.grant;
				return {
					...decision,
					permitsDispatch: () => {
						const allowed =
							!this.#disposed &&
							!this.#ended &&
							!this.#closing &&
							!ctx.record.withdrawn &&
							(grant === null || this.#granted(grant));
						if (!allowed) ctx.record.grantLost = true;
						return allowed;
					},
				};
			}
			return {
				...decision,
				permitsDispatch: () => !this.#disposed && !this.#ended && !this.#closing,
			};
		};

		let pendingDispatchedPrompt: string | null = null;
		this.controller = new AcpLiveControllerV0({
			adapter: this.#adapter,
			approveOperation,
			approvalTtlMs: Math.min(60_000, this.#approvalWindowMs),
			now: this.#now,
			onBeforeDispatch: (message) => {
				pendingDispatchedPrompt = message;
			},
			onAfterDispatch: (_message, outcome) => {
				const pending = pendingDispatchedPrompt;
				pendingDispatchedPrompt = null;
				this.#approved = null;
				if (outcome.status === "sent" && pending !== null) {
					this.transcript.pushUserPrompt(pending);
				}
			},
		});

		this.#tasks =
			options.tasks === undefined
				? null
				: new EndoWorkspaceRoutesV0(
						options.tasks.open({
							launchId: this.launchId,
							attachment: this.#adapter.describe().attachment.attachmentId,
							session: {
								source: "acp-live",
								current: () => {
									const id = this.#adapter.endoSessionId;
									return !this.#disposed && !this.#ended && id !== null ? { sessionId: id } : null;
								},
							},
							...(this.#aliasOf === undefined ? {} : { aliasOf: this.#aliasOf }),
						}),
					);

		this.#stopObservations = this.#adapter.subscribeObservations((obs) => {
			if (obs.body.kind === "lifecycle") {
				this.observation.observe();
				if (obs.body.event === "turn-started") {
					this.#openTurn = this.#approved;
					this.#approved = null;
					if (pendingDispatchedPrompt !== null) {
						const pending = pendingDispatchedPrompt;
						pendingDispatchedPrompt = null;
						this.transcript.pushUserPrompt(pending);
					}
					this.transcript.pushRunStarted();
				} else if (
					obs.body.event === "turn-completed" ||
					obs.body.event === "turn-aborted" ||
					obs.body.event === "turn-interrupted" ||
					obs.body.event === "turn-failed"
				) {
					const stopReason =
						obs.body.event === "turn-failed"
							? "error"
							: obs.body.event === "turn-interrupted"
								? "aborted"
								: obs.body.event === "turn-aborted"
									? (this.#adapter.liveView().lastStopReason ?? "aborted")
									: this.#adapter.liveView().lastStopReason;
					this.transcript.pushRunEnded(stopReason);
					this.#settleOpenTurn();
				} else if (obs.body.event === "connection-lost" || obs.body.event === "session-detached") {
					this.endSession();
				}
			} else if (obs.body.kind === "native-approval") {
				this.transcript.notePermissionObserved();
			}
		});

		this.#stopLiveUpdates = this.#adapter.subscribeLiveUpdates((event) => {
			if (event.kind !== "stable") return;
			const u = event.update;
			switch (event.variant) {
				case "agent_message_chunk":
					this.transcript.pushAgentMessageChunk(u.content);
					break;
				case "agent_thought_chunk":
					this.transcript.pushAgentThoughtChunk(u.content);
					break;
				case "user_message_chunk":
					this.transcript.pushUserMessageChunk(u.content, u.messageId);
					break;
				case "tool_call":
				case "tool_call_update":
					this.transcript.pushToolUpdate(event.variant, u);
					break;
				case "plan":
					this.transcript.pushPlanUpdate(u);
					break;
				default:
					break;
			}
		});
	}

	readonly observation = new LifecycleSource(() => {
		if (this.#disposed || this.#ended || this.#closing) return null;
		const s = this.#adapter;
		if (s.runEpoch === null || !s.sessionId) return null;
		return { instance: JSON.stringify([s.instanceId, s.sessionId]), active: s.runActive };
	});
	get launchId(): string {
		return this.#adapter.launchId;
	}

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

	revokeSessionControl(): boolean {
		return this.#authority.revoke("revoked-on-terminal");
	}

	sessionControl(): EndoSessionAuthorityViewV0 & {
		current: (EndoSessionAuthorityGrantV0 & { sendsLeft: number | null }) | null;
	} {
		return { ...this.#authority.view(null, { terminal: true }), current: this.#authority.current() };
	}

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

	beginClose(): void {
		this.#closing = true;
		this.#authority.revoke("closing");
		this.#abortAllRequests("closing");
	}

	async dispose(): Promise<void> {
		if (this.#disposed) return;
		this.#disposed = true;
		this.#closing = true;
		this.#stopObservations();
		this.#stopLiveUpdates();
		this.endSession();
		this.#command = null;
		this.#promptNonces.clear();
		await Promise.resolve();
	}

	async handle(request: EndoCockpitWorkbenchRequestV0): Promise<EndoCockpitWorkbenchReplyV0> {
		const live = this.controller.status();
		if (live.connection !== "connected" && !this.#ended && this.#adapter.sessionId !== null) {
			this.endSession();
		}
		const [a, b, ...more] = request.route;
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
			this.#abortPageRequests("grant-revoked");
			const token = (answer.body as { grant: string }).grant;
			this.#retention = null;
			if (this.#authority.paired(token) === null) return answer;
			const retention = randomBytes(32).toString("base64url");
			this.#retention = { value: retention, token };
			return { ...answer, retention };
		}
		if (
			this.#pairing.granted(holder) &&
			request.method === "POST" &&
			(a === "prompt" || a === "attempt" || a === "intervention" || a === "interrupt") &&
			"target" in request &&
			request.target !== this.#target()
		) {
			return refuse(409, "stale-target");
		}
		if (a === "authority" && b === undefined && request.method === "GET" && request.query === "") {
			return reply(200, {
				schemaVersion: ENDO_WORKBENCH_AUTHORITY_SCHEMA_V0,
				launchId: this.launchId,
				harness: "acp",
				...this.#authority.view(holder !== null && this.#granted(holder) ? holder : null),
			});
		}

		if (holder === null || !this.#granted(holder)) return refuse(401, "grant-required");
		const grant = holder;

		if (a === "prompt" && b === "target" && more.length === 0 && request.method === "GET" && request.query === "") {
			return reply(200, {
				schemaVersion: ENDO_WORKBENCH_PROMPT_TARGET_SCHEMA_V0,
				target: this.#target(),
				idleGeneration: this.#promptTarget(this.#adapter.promptIdleEpoch),
			});
		}
		if (
			a === "intervention" &&
			b === "target" &&
			more.length === 0 &&
			request.method === "GET" &&
			request.query === ""
		) {
			return reply(200, {
				schemaVersion: ENDO_WORKBENCH_RUN_TARGET_SCHEMA_V0,
				target: this.#target(),
				// ACP v1 exposes no active-run steering or follow-up queue targets.
				runId: null,
				idleGeneration: null,
			});
		}
		if (
			a === "interrupt" &&
			b === "target" &&
			more.length === 0 &&
			request.method === "GET" &&
			request.query === ""
		) {
			return reply(200, {
				schemaVersion: ENDO_WORKBENCH_INTERRUPT_TARGET_SCHEMA_V0,
				target: this.#target(),
				// ACP v1 has no native turn ID for exact Studio Stop.
				targetTurnId: null,
			});
		}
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
			if (a === "attempt") {
				if (body === null || Object.keys(body).join() !== "attemptId" || typeof body.attemptId !== "string")
					return refuse(400, "bad-request");
				return refuse(409, "not-offered");
			}
			if (a === "intervention") {
				// Steer, queue, and unscoped stop are explicitly unsupported/unavailable on ACP v1.
				return refuse(409, "not-offered");
			}
			if (a !== "prompt") return refuse(404, "not-found");
			const terminal = typeof body?.message === "string" ? endoWorkbenchTerminalCommandInV0(body.message) : null;
			if (terminal !== null) {
				try {
					this.#adapter.recordWorkbenchCommandRefusal("prompt", terminal.command);
				} catch {}
				return reply(400, { error: "terminal-command", command: terminal.command });
			}
			return this.#proposePrompt(grant, body, request.promptTarget);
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
			// Exact Studio Stop is unavailable in ACP v1 (session/cancel has no turn target or acknowledgement).
			return refuse(409, "not-offered");
		}
		return refuse(404, "not-found");
	}

	#holder(request: EndoCockpitWorkbenchRequestV0): string | null {
		const retention = request.retention ?? null;
		if (retention === null || this.#retention === null || !endoSameSecretV0(retention, this.#retention.value))
			return request.grant;
		if (request.grant !== null && !endoSameSecretV0(request.grant, this.#retention.token)) return request.grant;
		this.#pairing.renew(this.#retention.token, this.#grantMs);
		return this.#retention.token;
	}

	#granted(grant: string | null): boolean {
		if (this.#pairedTarget !== null && this.#pairedTarget !== this.#target()) this.#pairedTarget = null;
		return !this.#disposed && !this.#ended && this.#pairedTarget !== null && this.#pairing.granted(grant);
	}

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
		const view: AcpWorkbenchCommandViewV0 = {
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
			errorCode: null,
		};
		const record: ActivePromptRecord = {
			view,
			grant,
			sessionKey: status.sessionKey,
			instanceId: this.#adapter.instanceId,
			abort: new AbortController(),
			settled: false,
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
			record,
			proposalId,
			digestPrefix: view.digestPrefix,
			fullMessage: message,
			expiresAtMs,
		};

		void this.controller
			.requestPrompt(message, record.abort.signal, ctxEntry, epoch ?? undefined)
			.then((outcome) => {
				// The turn can end before its dispatch returns (an immediate refusal, say). How it ended is what stands.
				if (record.settled) return;
				if (outcome.status !== "refused") {
					record.view.state = outcome.status === "sent" ? "sent" : "unknown";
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

	/** The open turn ended: say how for the request that opened it, from what the agent answered or failed to. */
	#settleOpenTurn(): void {
		const record = this.#openTurn;
		this.#openTurn = null;
		if (record === null || record.settled) return;
		record.settled = true;
		const failure = this.#adapter.liveView().lastTurnFailure;
		record.view.state = failure === null ? "answered" : failure.kind === "agent-refused" ? "refused" : "unknown";
		record.view.reason = failure?.kind === "agent-refused" ? "agent-refused" : null;
		record.view.errorCode = failure?.errorCode ?? null;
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

	#promptAwaiting(): boolean {
		return this.#command !== null && this.#command.view.state === "awaiting-approval";
	}

	#offerRefusal(reason: string | null, fallback: string): { offered: false; reason: string } {
		const safe = reason === null ? "" : sanitizeDisplay(reason, 400);
		return { offered: false, reason: safe.length > 0 ? safe : fallback };
	}

	#promptOffer(): { offered: boolean; reason: string | null } {
		if (this.#disposed || this.#ended || this.#closing) {
			return this.#offerRefusal(null, "The ACP session has ended.");
		}
		const s = this.controller.status();
		if (s.connection !== "connected") {
			return this.#offerRefusal(s.connectionReason, "ACP session is disconnected.");
		}
		if (!s.capabilities.prompt.admitted) {
			return this.#offerRefusal(s.capabilities.prompt.reason, "Prompt dispatch is not admitted.");
		}
		if (this.#adapter.promptIdleEpoch === null) {
			return this.#offerRefusal(
				null,
				"An ACP prompt turn is already active or has an unsettled timeout; ACP prompts are idle-only.",
			);
		}
		if (this.#promptAwaiting()) {
			return this.#offerRefusal(null, "Another prompt is already awaiting approval on the attached terminal.");
		}
		if (this.#command !== null && this.#command.view.state === "dispatching") {
			return this.#offerRefusal(null, "A prompt is currently being sent to the ACP agent.");
		}
		return { offered: true, reason: null };
	}

	#sessionAlias(): string | null {
		const id = this.#adapter.endoSessionId;
		if (id === null) return null;
		if (this.#aliasOf !== undefined) return this.#aliasOf(id);
		const hash = createHash("sha256").update(`${this.launchId}:${id}`).digest("hex").slice(0, 32);
		return `endo.session.${hash}`;
	}

	#target(): string {
		return createHash("sha256")
			.update(
				JSON.stringify([
					this.launchId,
					this.#adapter.describe().attachment.attachmentId,
					this.#adapter.sessionId,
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

	#acpInfo(paired: boolean, lv: ReturnType<AcpDevelopAdapterV0["liveView"]>): AcpWorkbenchInfoV0 {
		const cs = this.controller.status();
		const connected = cs.connection === "connected" && !this.#ended;
		return {
			protocolVersion: lv.protocolVersion,
			agentName: lv.agentInfo.name === null ? null : sanitizeDisplay(lv.agentInfo.name, 128) || null,
			agentTitle: lv.agentInfo.title === null ? null : sanitizeDisplay(lv.agentInfo.title, 128) || null,
			agentVersion: lv.agentInfo.version === null ? null : sanitizeDisplay(lv.agentInfo.version, 64) || null,
			fingerprintConfidence: cs.fingerprintConfidence,
			model: lv.reportedModel === null ? null : sanitizeDisplay(lv.reportedModel, 128) || null,
			currentModeId: lv.currentModeId === null ? null : sanitizeDisplay(lv.currentModeId, 128) || null,
			// Privacy boundary: native session ID, context usage, plan, and native permission details are paired-only.
			sessionId: paired && connected && lv.sessionId !== null ? sanitizeDisplay(lv.sessionId, 256) : null,
			connectionReason: connected ? null : sanitizeDisplay(cs.connectionReason ?? "ACP session disconnected.", 240),
			cancelState: lv.cancelState,
			lastStopReason: lv.lastStopReason,
			lastTurnFailure: paired && connected ? lv.lastTurnFailure : null,
			contextUsage: paired && connected ? lv.contextUsage : null,
			plan:
				paired && connected && lv.plan !== null
					? {
							total: lv.plan.total,
							pending: lv.plan.pending,
							inProgress: lv.plan.inProgress,
							completed: lv.plan.completed,
						}
					: null,
			pendingNativePermissions:
				paired && connected
					? lv.pendingPermissions.slice(0, 20).map((req) => ({
							requestId: sanitizeDisplay(req.requestId, 128),
							toolCallId: req.toolCallId === null ? null : sanitizeDisplay(req.toolCallId, 128),
							toolTitle: req.toolTitle === null ? null : sanitizeDisplay(req.toolTitle, 256),
							toolKind: req.toolKind === null ? null : sanitizeDisplay(req.toolKind, 64),
							summary: sanitizeDisplay(req.summary, ACP_MAX_PERMISSION_SUMMARY_CHARS_V0),
							offersPersistentPolicy: req.offersPersistentPolicy,
							options: req.options.slice(0, 12).map((o) => ({
								optionId: sanitizeDisplay(o.optionId, 128),
								name: sanitizeDisplay(o.name, 128),
								kind: o.kind,
								oneShot: o.oneShot,
							})),
						}))
					: [],
			recentNativePermissions:
				paired && connected
					? lv.recentPermissions.slice(0, 20).map((r) => ({
							requestId: sanitizeDisplay(r.requestId, 128),
							toolCallId: r.toolCallId === null ? null : sanitizeDisplay(r.toolCallId, 128),
							resolution: r.resolution,
							chosenOptionKind: r.chosenOptionKind,
							code: r.code === null ? null : sanitizeDisplay(r.code, 64),
							resolvedAtMs: r.resolvedAtMs,
						}))
					: [],
		};
	}

	#status(paired: boolean, holder: string | null = null, information = false): Record<string, unknown> {
		const cs = this.controller.status();
		const lv = this.#adapter.liveView();
		const connected = cs.connection === "connected" && !this.#ended;
		const run: "active" | "idle" | "unknown" = !connected ? "unknown" : cs.runActive ? "active" : "idle";
		const seen = endoObserveProtectionV0(this.#protection);
		const protection = {
			state: seen.state,
			level: seen.level,
			mechanism: seen.mechanism,
			limitations: [...seen.limitations],
		};
		const view = this.#authority.view(paired ? holder : null);
		return {
			schemaVersion: ACP_WORKBENCH_STATUS_SCHEMA_V0,
			launchId: this.launchId,
			harness: "acp",
			connection: connected ? "connected" : "disconnected",
			run,
			session: this.#sessionAlias(),
			attachment: this.#adapter.describe().attachment.attachmentId,
			target: connected ? this.#target() : null,
			offers: {
				prompt: this.#promptOffer(),
				attempt: {
					offered: false,
					reason: "Prepared-attempt execution is not supported for ACP v1 attachments.",
				},
				steer: {
					offered: false,
					reason: "ACP v1 exposes no active-run steering method.",
				},
				queue: {
					offered: false,
					reason: "ACP v1 exposes no follow-up queue method.",
				},
				stop: {
					offered: false,
					reason:
						"Exact Studio Stop is unavailable for ACP v1 (session/cancel has no turn target or acknowledgement); use terminal cancel instead.",
				},
			},
			paired,
			mode: view.mode,
			protection,
			sessionControl: endoLegacySessionControlV0(view),
			command: paired && this.#command !== null ? { ...this.#command.view } : null,
			interventions: [],
			transcript: { watermark: this.transcript.watermark, firstSeq: this.transcript.firstSeq },
			acp: this.#acpInfo(paired, lv),
			...(information && connected && paired
				? {
						sessionInformation: {
							configuration: { native: lv.configuration },
							resources: { contextReportedAtMs: lv.contextReportedAtMs },
							authority: {
								promptAdmitted: cs.capabilities.prompt.admitted,
								nativeSessionMethods: lv.sessionCapabilities,
							},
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
	}

	#abortAllRequests(reason: string): void {
		if (this.#command !== null && this.#command.view.state === "awaiting-approval") {
			this.#command.view.state = "refused";
			this.#command.view.reason = "session-ended";
			this.#command.abort.abort(reason);
		}
	}
}
