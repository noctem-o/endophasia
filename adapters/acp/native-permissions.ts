// Fail-closed native permission parsing and decision encoding for ACP v1 `session/request_permission`.
//
// Integrates ACP native permissions with Endophasia's native approval boundary (`endoEvaluateNativeApprovalV0`),
// completely separate from ordinary prompt authority:
// - Never auto-approves based on Everyday session authority.
// - Preserves offered option identifiers, names, and kinds verbatim (sanitized for display).
// - Refuses duplicate option IDs, missing/empty options, malformed option structures, or foreign session IDs fail-closed.
// - Tranche 1 prefers one-shot allow/deny decisions (`allow_once`, `reject_once`, or `cancelled`) and refuses to promote
//   decisions into persistent policy mutations (`allow_always`, `reject_always`).
// - Endophasia does NOT claim to intercept every native tool operation: an ACP agent may execute tools under its own
//   previously configured permission rules without sending `session/request_permission`.

import type {
	EndoDevelopNativeApprovalDecisionV0,
	EndoDevelopNativeApprovalOutcomeV0,
	EndoDevelopNativeApprovalRequestV0,
} from "../../protocol/develop-adapter.ts";
import type { acp } from "./vendor.ts";

export const ACP_KNOWN_APPROVAL_KINDS_V0 = ["permissions"] as const;
export const ACP_MAX_PERMISSION_SUMMARY_CHARS_V0 = 4096;
export const ACP_MAX_PERMISSION_OPTIONS_V0 = 12;
export const ACP_MAX_PENDING_PERMISSIONS_V0 = 8;
export const ACP_MAX_PENDING_PERMISSION_BYTES_V0 = 64 * 1024;

const VALID_OPTION_KINDS = new Set(["allow_once", "allow_always", "reject_once", "reject_always"]);
export type AcpPermissionOptionKindV0 = "allow_once" | "allow_always" | "reject_once" | "reject_always";

export interface AcpOfferedPermissionOptionV0 {
	readonly optionId: string;
	readonly name: string;
	readonly kind: AcpPermissionOptionKindV0;
	/** True for `allow_once` / `reject_once`; false for persistent `allow_always` / `reject_always`. */
	readonly oneShot: boolean;
}

export interface ParsedAcpPermissionRequestV0 {
	readonly requestId: string;
	readonly sessionId: string | null;
	readonly toolCallId: string | null;
	readonly toolTitle: string | null;
	readonly toolKind: string | null;
	readonly options: readonly AcpOfferedPermissionOptionV0[];
	/** Non-null when the request is malformed, ambiguous (duplicate IDs), or offers no valid options. */
	readonly malformedReason: string | null;
	/** Whether an explicit one-shot allow (`allow_once`) was offered by the agent. */
	readonly hasAllowOnce: boolean;
	/** Whether an explicit one-shot reject (`reject_once`) was offered by the agent. */
	readonly hasRejectOnce: boolean;
	/** Whether the agent offered persistent policy options (`allow_always` / `reject_always`), which tranche 1 withholds. */
	readonly offersPersistentPolicy: boolean;
	readonly normalized: EndoDevelopNativeApprovalRequestV0;
}

const UNSAFE_DISPLAY_CHARS = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g;
const sanitize = (value: string, max: number): string => value.replace(UNSAFE_DISPLAY_CHARS, " ").trim().slice(0, max);

function optStr(value: unknown, max: number): string | null {
	if (typeof value !== "string") return null;
	const cleaned = sanitize(value, max);
	return cleaned.length > 0 ? cleaned : null;
}

function summarizeRawInput(rawInput: unknown): string | null {
	if (rawInput === undefined || rawInput === null) return null;
	try {
		const text = typeof rawInput === "string" ? rawInput : JSON.stringify(rawInput);
		if (typeof text !== "string" || text.length === 0) return null;
		const cleaned = sanitize(text, 512);
		return cleaned.length > 0 ? (text.length > 512 ? `${cleaned}...` : cleaned) : null;
	} catch {
		return null;
	}
}

/**
 * Parse and validate an inbound ACP `session/request_permission` request into a normalized native approval request.
 * Malformed or ambiguous option sets are flagged in `malformedReason` so the caller fails closed immediately.
 */
export function parseAcpPermissionRequestV0(args: {
	readonly requestId: string;
	readonly request: acp.RequestPermissionRequest;
	readonly source: string;
	readonly sessionKey: string;
	readonly instanceId: string;
}): ParsedAcpPermissionRequestV0 {
	const { requestId, request, source, sessionKey, instanceId } = args;
	const rawSessionId = typeof request?.sessionId === "string" ? request.sessionId : null;
	const tc = request?.toolCall;
	const toolCallId = optStr(tc?.toolCallId, 256);
	const toolTitle = optStr(tc?.title, 256) ?? optStr((tc as Record<string, unknown> | undefined)?.name, 128);
	const toolKind = optStr(tc?.kind, 64);
	const inputPreview = summarizeRawInput(tc?.rawInput);

	let malformedReason: string | null = null;
	const options: AcpOfferedPermissionOptionV0[] = [];
	const seenIds = new Set<string>();

	if (!Array.isArray(request?.options) || request.options.length === 0) {
		malformedReason = "ACP permission request offered no options.";
	} else if (request.options.length > ACP_MAX_PERMISSION_OPTIONS_V0) {
		malformedReason = `ACP permission request offered ${request.options.length} options (exceeds limit of ${ACP_MAX_PERMISSION_OPTIONS_V0}).`;
	} else {
		for (const rawOption of request.options) {
			if (rawOption === null || typeof rawOption !== "object") {
				malformedReason = "ACP permission request contained a malformed option entry.";
				break;
			}
			const optionId = typeof rawOption.optionId === "string" ? rawOption.optionId : "";
			const kind = typeof rawOption.kind === "string" ? rawOption.kind : "";
			const name = optStr(rawOption.name, 128);
			if (optionId.length === 0 || optionId.length > 256 || /[\u0000-\u001f\u007f]/.test(optionId)) {
				malformedReason = "ACP permission option carries an empty or invalid optionId.";
				break;
			}
			if (!VALID_OPTION_KINDS.has(kind)) {
				malformedReason = `ACP permission option "${sanitize(optionId, 64)}" carries an unknown kind "${sanitize(kind, 32)}".`;
				break;
			}
			if (seenIds.has(optionId)) {
				malformedReason = `ACP permission request carries duplicate optionId "${sanitize(optionId, 64)}".`;
				break;
			}
			seenIds.add(optionId);
			const typedKind = kind as AcpPermissionOptionKindV0;
			options.push({
				optionId,
				name: name ?? typedKind,
				kind: typedKind,
				oneShot: typedKind === "allow_once" || typedKind === "reject_once",
			});
		}
	}

	const hasAllowOnce = malformedReason === null && options.some((o) => o.kind === "allow_once");
	const hasRejectOnce = malformedReason === null && options.some((o) => o.kind === "reject_once");
	const offersPersistentPolicy =
		malformedReason === null && options.some((o) => o.kind === "allow_always" || o.kind === "reject_always");

	const optionSummary =
		malformedReason !== null
			? `refused fail-closed: ${malformedReason}`
			: options.map((o) => `${o.name} [${o.kind}:${sanitize(o.optionId, 64)}]`).join(", ");

	const parts = [
		"ACP permission request",
		toolKind ? `kind=${toolKind}` : null,
		toolTitle ? `action=${toolTitle}` : null,
		toolCallId ? `call=${toolCallId}` : null,
		inputPreview ? `input=${inputPreview}` : null,
		`options=${optionSummary}`,
		offersPersistentPolicy ? "(persistent allow_always/reject_always withheld; one-shot decision only)" : null,
	].filter(Boolean);

	const summary = sanitize(parts.join(" | "), ACP_MAX_PERMISSION_SUMMARY_CHARS_V0);

	return {
		requestId,
		sessionId: rawSessionId,
		toolCallId,
		toolTitle,
		toolKind,
		options: malformedReason === null ? Object.freeze(options) : Object.freeze([]),
		malformedReason,
		hasAllowOnce,
		hasRejectOnce,
		offersPersistentPolicy,
		normalized: {
			requestId,
			source,
			sessionKey,
			instanceId,
			// ACP v1 has no native turn identifier; never fabricate one.
			turnId: null,
			itemId: toolCallId,
			approvalKind: malformedReason === null ? "permissions" : "unknown",
			nativeMethod: "session/request_permission",
			requestedScope: "once",
			summary,
		},
	};
}

/** Compute retained UTF-8 byte footprint of one parsed pending permission view for admission accounting. */
export function acpPendingPermissionBytesV0(parsed: ParsedAcpPermissionRequestV0): number {
	let total = Buffer.byteLength(parsed.requestId, "utf8") + Buffer.byteLength(parsed.normalized.summary, "utf8");
	if (parsed.toolCallId !== null) total += Buffer.byteLength(parsed.toolCallId, "utf8");
	if (parsed.toolTitle !== null) total += Buffer.byteLength(parsed.toolTitle, "utf8");
	if (parsed.toolKind !== null) total += Buffer.byteLength(parsed.toolKind, "utf8");
	for (const opt of parsed.options) {
		total +=
			Buffer.byteLength(opt.optionId, "utf8") +
			Buffer.byteLength(opt.name, "utf8") +
			Buffer.byteLength(opt.kind, "utf8");
	}
	return total;
}

/** Build an explicit single-use operator decision bound to one pending ACP `session/request_permission`. */
export function buildAcpNativePermissionDecisionV0(args: {
	readonly request: EndoDevelopNativeApprovalRequestV0;
	readonly decision: "accept" | "decline" | "cancel";
	readonly selectedOptionId?: string | null;
	readonly nowMs?: number;
	readonly ttlMs?: number;
}): {
	readonly decision: EndoDevelopNativeApprovalDecisionV0;
	readonly selectedOptionId: string | null;
} {
	const nowMs = args.nowMs ?? Date.now();
	const ttlMs = args.ttlMs ?? 60_000;
	return {
		decision: {
			requestId: args.request.requestId,
			source: args.request.source,
			sessionKey: args.request.sessionKey,
			instanceId: args.request.instanceId,
			turnId: args.request.turnId,
			itemId: args.request.itemId,
			decision: args.decision,
			approvedScope: "once",
			basis: "explicit-operator-native-approval",
			decidedAtMs: nowMs,
			expiresAtMs: nowMs + ttlMs,
		},
		selectedOptionId: args.selectedOptionId ?? null,
	};
}

/**
 * Encode the ACP `RequestPermissionResponse` for a validated `EndoDevelopNativeApprovalOutcomeV0`.
 * Strict fail-closed rules:
 * - Only one-shot options (`allow_once` on accept, `reject_once` on decline) are selected in tranche 1.
 * - Persistent `allow_always` / `reject_always` are NEVER selected automatically or promoted in tranche 1.
 * - If no matching offered one-shot option exists, or on cancel / malformed / expired / stale, returns `cancelled`.
 */
export function encodeAcpPermissionResponseV0(
	parsed: ParsedAcpPermissionRequestV0,
	outcome: EndoDevelopNativeApprovalOutcomeV0,
	selectedOptionId?: string | null,
): {
	readonly response: acp.RequestPermissionResponse;
	readonly chosenOptionId: string | null;
	readonly chosenOptionKind: AcpPermissionOptionKindV0 | null;
} {
	if (parsed.malformedReason !== null) {
		return {
			response: { outcome: { outcome: "cancelled" } },
			chosenOptionId: null,
			chosenOptionKind: null,
		};
	}
	if (outcome.resolution === "accepted" && outcome.scope === "once") {
		const match =
			selectedOptionId !== undefined && selectedOptionId !== null
				? parsed.options.find((o) => o.optionId === selectedOptionId && o.kind === "allow_once")
				: parsed.options.find((o) => o.kind === "allow_once");
		if (match !== undefined) {
			return {
				response: { outcome: { outcome: "selected", optionId: match.optionId } },
				chosenOptionId: match.optionId,
				chosenOptionKind: match.kind,
			};
		}
		// Offered options did not contain an admissible one-shot allow_once option -> fail closed!
		return {
			response: { outcome: { outcome: "cancelled" } },
			chosenOptionId: null,
			chosenOptionKind: null,
		};
	}
	if (outcome.resolution === "declined") {
		const match =
			selectedOptionId !== undefined && selectedOptionId !== null
				? parsed.options.find((o) => o.optionId === selectedOptionId && o.kind === "reject_once")
				: parsed.options.find((o) => o.kind === "reject_once");
		if (match !== undefined) {
			return {
				response: { outcome: { outcome: "selected", optionId: match.optionId } },
				chosenOptionId: match.optionId,
				chosenOptionKind: match.kind,
			};
		}
	}
	return {
		response: { outcome: { outcome: "cancelled" } },
		chosenOptionId: null,
		chosenOptionKind: null,
	};
}
