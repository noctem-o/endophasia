// Governing controller for live ACP v1 sessions (`acp-live-controller`).
//
// Enforces the seven-fact authority separation at the operator approval boundary:
// - Never auto-approves operations: every prompt flows through `AcpOperationApproverV0`.
// - Supports both Everyday standing `session-authority` (when established on this attachment's controlling terminal)
//   and Strict per-prompt `terminal-phrase` / `terminal-code`.
// - Binds each proof to exact `(source: "acp-live", sessionKey, attachmentId, launchId, instanceId, controlPath,
//   projectScope, operation: "prompt", payloadDigest)` captured BEFORE awaiting approval, with bounded TTL.
// - Revalidates `expectedIdleEpoch` and `decision.permitsDispatch()` right before `adapter.dispatch()`, which then
//   performs its final synchronous check with zero async window before writing `session/prompt`.
// - Exposes terminal-owned cancellation honestly via `requestTerminalCancel()` (distinct from exact Studio Stop).

import { randomBytes } from "node:crypto";
import {
	type EndoDevelopAuthorityProofV0,
	type EndoDevelopDispatchOutcomeV0,
	endoAdapterSessionKeyV0,
} from "../../protocol/develop-adapter.ts";
import { endoDevelopOperationPayloadDigestV0 } from "../../runtime/contracts/develop-adapter.ts";
import { endoObserveAdapterLivenessV0 } from "../../runtime/contracts/develop-session-liveness.ts";
import { endoApprovalPhraseV0 } from "../develop/approval-phrase.ts";
import { ACP_LIVE_CONTROL_PATH_V0, type AcpDevelopAdapterV0 } from "./develop-adapter.ts";

export interface AcpApprovalPromptV0 {
	readonly operation: "prompt";
	readonly sessionKey: string;
	readonly sessionId: string;
	readonly instanceId: string;
	readonly projectScope: string;
	readonly payloadDigest: string;
	readonly preview: string;
	/** Exact confirmation phrase expected on the controlling terminal in Strict mode. */
	readonly requiredPhrase: string;
}

export type AcpOperationAuthorizationV0 =
	| {
			readonly approved: true;
			readonly mechanism: "terminal-phrase" | "terminal-code";
			readonly permitsDispatch?: () => boolean;
	  }
	| {
			readonly approved: true;
			readonly mechanism: "session-authority";
			readonly authorityId: string;
			readonly permitsDispatch?: () => boolean;
	  }
	| { readonly approved: false; readonly reason: string };

export type AcpOperationApproverV0 = (
	prompt: AcpApprovalPromptV0,
	signal: AbortSignal,
	context?: unknown,
) => Promise<AcpOperationAuthorizationV0>;

export interface AcpLiveControllerStatusV0 {
	readonly source: "acp-live";
	readonly controlPath: typeof ACP_LIVE_CONTROL_PATH_V0;
	readonly version: string | null;
	readonly fingerprintConfidence: "strong" | "reduced" | "unidentified";
	readonly connection: "connected" | "disconnected" | "reconnecting" | "unknown" | "not-applicable";
	readonly connectionReason: string | null;
	readonly launchId: string;
	readonly sessionKey: string | null;
	readonly sessionId: string | null;
	readonly projectScope: string | null;
	readonly runActive: boolean;
	readonly pendingNativePermissionCount: number;
	readonly capabilities: {
		readonly prompt: { readonly admitted: boolean; readonly reason: string | null };
	};
}

export interface AcpLiveControllerOptionsV0 {
	readonly adapter: AcpDevelopAdapterV0;
	readonly approveOperation: AcpOperationApproverV0;
	/** Proof TTL in ms after approval. Default: 60_000 ms. */
	readonly approvalTtlMs?: number;
	/** Clock override for deterministic tests. */
	readonly now?: () => number;
	/** Optional lifecycle hooks around the actual post-approval dispatch call. */
	readonly onBeforeDispatch?: (message: string) => void;
	readonly onAfterDispatch?: (message: string, outcome: EndoDevelopDispatchOutcomeV0) => void;
}

const sanitizePreview = (text: string, max = 160): string =>
	text
		.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g, " ")
		.trim()
		.slice(0, max);

export class AcpLiveControllerV0 {
	readonly adapter: AcpDevelopAdapterV0;
	readonly #approve: AcpOperationApproverV0;
	readonly #ttlMs: number;
	readonly #now: () => number;
	readonly #onBeforeDispatch: ((message: string) => void) | undefined;
	readonly #onAfterDispatch: ((message: string, outcome: EndoDevelopDispatchOutcomeV0) => void) | undefined;
	#approvalQueue: Promise<unknown> = Promise.resolve();

	constructor(options: AcpLiveControllerOptionsV0) {
		this.adapter = options.adapter;
		this.#approve = options.approveOperation;
		this.#ttlMs = options.approvalTtlMs ?? 60_000;
		this.#now = options.now ?? Date.now;
		this.#onBeforeDispatch = options.onBeforeDispatch;
		this.#onAfterDispatch = options.onAfterDispatch;
	}

	status(): AcpLiveControllerStatusV0 {
		const d = this.adapter.describe();
		const s = this.adapter.snapshot();
		const isAdmitted = (standing: string) => standing === "admitted" || standing === "admitted-partial";
		const stale = d.evidenceFreshness.status !== "current" ? d.evidenceFreshness.reason : null;
		return {
			source: "acp-live",
			controlPath: ACP_LIVE_CONTROL_PATH_V0,
			version: d.harness.observedVersion,
			fingerprintConfidence:
				d.runtimeFingerprint.status === "identified" ? d.runtimeFingerprint.confidence : "unidentified",
			connection: s.connection.state,
			connectionReason: s.connection.reason,
			launchId: d.attachment.launchId,
			sessionKey: endoAdapterSessionKeyV0(d.session),
			sessionId: d.session.nativeRef?.kind === "acp-session" ? d.session.nativeRef.sessionId : null,
			projectScope: d.attachment.projectScope,
			runActive: this.adapter.runActive,
			pendingNativePermissionCount: s.pendingNativeApprovalCount,
			capabilities: {
				prompt: {
					admitted: stale === null && isAdmitted(d.operations.prompt.capability.standing),
					reason: stale ?? d.operations.prompt.capability.reason,
				},
			},
		};
	}

	observeLiveness(options?: { staleAfterMs?: number }) {
		return endoObserveAdapterLivenessV0(this.adapter, {
			nowMs: this.#now(),
			...(options?.staleAfterMs === undefined ? {} : { staleAfterMs: options.staleAfterMs }),
		});
	}

	/** Request operator authorization and dispatch an idle-only ACP prompt (`session/prompt`). */
	requestPrompt(
		message: string,
		signal?: AbortSignal,
		context?: unknown,
		expectedIdleEpoch?: number,
	): Promise<EndoDevelopDispatchOutcomeV0> {
		const task = this.#approvalQueue.then(() => this.#runPrompt(message, signal, context, expectedIdleEpoch));
		this.#approvalQueue = task.catch(() => {});
		return task;
	}

	/** Explicit terminal-owned session cancellation (NOT exact Studio Stop). */
	requestTerminalCancel() {
		return this.adapter.requestTerminalCancel();
	}

	async #runPrompt(
		message: string,
		signal?: AbortSignal,
		context?: unknown,
		expectedIdleEpoch?: number,
	): Promise<EndoDevelopDispatchOutcomeV0> {
		const request = { kind: "prompt" as const, message };
		if (expectedIdleEpoch !== undefined && this.adapter.promptIdleEpoch !== expectedIdleEpoch) {
			return {
				status: "refused",
				operation: "prompt",
				stage: "admission",
				code: "target-turn-mismatch",
				reason: "The observed idle generation changed before approval.",
			};
		}
		const d = this.adapter.describe();
		const s = this.adapter.snapshot();
		const sessionKey = endoAdapterSessionKeyV0(d.session);
		const sessionId = d.session.nativeRef?.kind === "acp-session" ? d.session.nativeRef.sessionId : null;
		const projectScope = d.attachment.projectScope;
		if (s.connection.state !== "connected" || sessionKey === null || sessionId === null || projectScope === null) {
			return {
				status: "refused",
				operation: "prompt",
				stage: "admission",
				code: "not-connected",
				reason: s.connection.reason ?? "ACP session is not connected.",
			};
		}

		let payloadDigest: string;
		try {
			payloadDigest = endoDevelopOperationPayloadDigestV0(request);
		} catch {
			return {
				status: "refused",
				operation: "prompt",
				stage: "admission",
				code: "invalid-request",
				reason: "Prompt payload could not be canonicalized.",
			};
		}

		const nowPre = this.#now();
		const preAuthId = `endo.evidence.acp-auth.${randomBytes(12).toString("hex")}`;
		const preProof: EndoDevelopAuthorityProofV0 = {
			authorizationId: preAuthId,
			operation: "prompt",
			source: "acp-live",
			sessionKey,
			attachmentId: d.attachment.attachmentId,
			launchId: d.attachment.launchId,
			instanceId: d.attachment.instanceId,
			controlPath: ACP_LIVE_CONTROL_PATH_V0,
			projectScope,
			payloadDigest,
			mechanism: "terminal-phrase",
			sessionGrantId: null,
			authorizedAtMs: nowPre,
			expiresAtMs: nowPre + this.#ttlMs,
		};
		const preCheck = this.adapter.admitOperation(request, preProof, { mode: "production", nowMs: nowPre });
		if (!preCheck.admitted) {
			return {
				status: "refused",
				operation: "prompt",
				stage: "admission",
				code: preCheck.code,
				reason: preCheck.reason,
			};
		}

		if (signal?.aborted) {
			return {
				status: "refused",
				operation: "prompt",
				stage: "admission",
				code: "missing-authority",
				reason: "Authorization request aborted before approval.",
			};
		}

		const requiredPhrase = endoApprovalPhraseV0("prompt");
		const preview = sanitizePreview(message, 160);
		const abort = new AbortController();
		const onExternalAbort = () => abort.abort(signal?.reason);
		signal?.addEventListener("abort", onExternalAbort, { once: true });
		try {
			const decision = await this.#approve(
				{
					operation: "prompt",
					sessionKey,
					sessionId,
					instanceId: d.attachment.instanceId,
					projectScope,
					payloadDigest,
					preview,
					requiredPhrase,
				},
				abort.signal,
				context,
			);
			if (signal?.aborted || abort.signal.aborted) {
				return {
					status: "refused",
					operation: "prompt",
					stage: "admission",
					code: "missing-authority",
					reason: "Authorization request aborted before dispatch.",
				};
			}
			if (!decision.approved) {
				return {
					status: "refused",
					operation: "prompt",
					stage: "admission",
					code: "missing-authority",
					reason: decision.reason || "Operator declined authorization.",
				};
			}
			const authorizedAtMs = this.#now();
			const proof: EndoDevelopAuthorityProofV0 = {
				...preProof,
				mechanism: decision.mechanism,
				sessionGrantId: decision.mechanism === "session-authority" ? decision.authorityId : null,
				authorizedAtMs,
				expiresAtMs: authorizedAtMs + this.#ttlMs,
			};
			if (decision.permitsDispatch?.() === false) {
				return {
					status: "refused",
					operation: "prompt",
					stage: "admission",
					code: "missing-authority",
					reason: "The workbench grant or its authority ended before dispatch.",
				};
			}
			// Final synchronous re-verification happens inside adapter.dispatch() immediately adjacent to session/prompt.
			this.#onBeforeDispatch?.(message);
			let outcome: EndoDevelopDispatchOutcomeV0 | undefined;
			try {
				outcome = await this.adapter.dispatch(
					request,
					proof,
					{ mode: "production", nowMs: authorizedAtMs },
					expectedIdleEpoch,
				);
				return outcome;
			} finally {
				this.#onAfterDispatch?.(
					message,
					outcome ?? {
						status: "refused",
						operation: "prompt",
						stage: "runtime",
						code: "runtime-refused",
						reason: "ACP prompt dispatch threw before settling.",
					},
				);
			}
		} finally {
			signal?.removeEventListener("abort", onExternalAbort);
		}
	}
}
