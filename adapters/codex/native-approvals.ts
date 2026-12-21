/**
 * Milestone D5 — Fail-closed native approval parsing and schema-accurate response encoding for Codex App Server.
 *
 * Grounded directly in `codex-cli 0.171.0` generated `ServerRequest` & response schemas:
 * - `item/commandExecution/requestApproval` -> `{ decision: "accept" | "decline" | "cancel" }`
 *   (NEVER `acceptForSession`, `acceptWithExecpolicyAmendment`, or `applyNetworkPolicyAmendment`)
 * - `item/fileChange/requestApproval`       -> `{ decision: "accept" | "decline" | "cancel" }`
 *   (NEVER `acceptForSession`)
 * - `item/permissions/requestApproval`      -> fail-closed `{ permissions: {}, scope: "turn" }` (zero extra permissions;
 *   NEVER `"session"` scope or scope broadening)
 * - `item/tool/requestUserInput`            -> fail-closed `{ answers: {} }` (no automated answers)
 * - `mcpServer/elicitation/request`         -> fail-closed `{ action: "decline" | "cancel", content: null, _meta: null }`
 * - Legacy `applyPatchApproval` / `execCommandApproval` -> fail-closed `{ decision: { denied: { rejection: ... } } }`
 * - `item/tool/call`                        -> fail-closed `{ contentItems: [], success: false }`
 * - `account/chatgptAuthTokens/refresh`, `attestation/generate`, and any unknown method -> JSON-RPC error `-32601`
 */

import type {
	EndoAdapterNativeApprovalKindV0,
	EndoAdapterNativeApprovalScopeV0,
	EndoDevelopNativeApprovalOutcomeV0,
	EndoDevelopNativeApprovalRequestV0,
} from "../../protocol/develop-adapter.ts";
import { CODEX_RPC_STRING_ID_MAX_V0, type CodexJsonRpcIdV0, type CodexServerRequestV0 } from "./app-server-client.ts";

/** Known native approval kinds that `CodexDevelopAdapterV0` recognizes (only command-execution & file-change allow one-time accept in v0). */
export const CODEX_INTERACTIVE_APPROVAL_KINDS_V0 = [
	"command-execution",
	"file-change",
] as const satisfies readonly Exclude<EndoAdapterNativeApprovalKindV0, "unknown">[];

export const CODEX_KNOWN_APPROVAL_KINDS_V0 = [
	"command-execution",
	"file-change",
	"permissions",
	"user-input",
	"mcp-elicitation",
] as const satisfies readonly Exclude<EndoAdapterNativeApprovalKindV0, "unknown">[];

/** Maximum command length that Endophasia displays in full for interactive one-time approval; longer commands fail closed. */
export const CODEX_MAX_DISPLAYABLE_COMMAND_CHARS_V0 = 4096;
/** Maximum complete approval summary length preserved without truncation for interactive display. */
export const CODEX_MAX_APPROVAL_SUMMARY_CHARS_V0 = 4608;

export interface ParsedCodexServerRequestV0 {
	readonly rpcId: CodexJsonRpcIdV0;
	readonly requestId: string;
	/**
	 * The thread the request named, exactly as sent, or null when it named none. 001B-R3 (R2-1): an identifier that display sanitising
	 * would change (padding, control or bidi characters, over 256 characters) is no identity: it is null here and `threadIdLossy`.
	 */
	readonly threadId: string | null;
	/** Whether the request named a thread that could not be kept exactly (see `threadId`). Never the owned thread. */
	readonly threadIdLossy: boolean;
	/** 001B-R4 (R3-F01): the turn the request named, kept exactly as `threadId` is; null when it named none or could not be kept. */
	readonly turnId: string | null;
	/** Whether the request named a turn that could not be kept exactly. Never the dispatched turn. */
	readonly turnIdLossy: boolean;
	readonly itemId: string | null;
	readonly nativeMethod: string;
	readonly approvalKind: EndoAdapterNativeApprovalKindV0;
	/** Whether an explicit one-time operator accept is supported for this method in v0. */
	readonly interactiveAcceptSupported: boolean;
	/** Whether the server proposed broadening beyond one-time execution (e.g. policy amendment, grantRoot, permissions). */
	readonly proposesBroadening: boolean;
	readonly normalized: EndoDevelopNativeApprovalRequestV0;
}

export type CodexServerRequestReplyV0 =
	| { readonly kind: "result"; readonly result: Record<string, unknown> }
	| { readonly kind: "error"; readonly code: number; readonly message: string };

const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

const UNSAFE_TERMINAL_CHARS = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g;
const EXTRA_UNSAFE_ESCAPED = /[\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g;

const sanitize = (value: string, max: number): string => value.replace(UNSAFE_TERMINAL_CHARS, " ").trim().slice(0, max);

/**
 * Faithfully and unambiguously render a shell command for operator review without mutating its visible semantics:
 * `JSON.stringify` escapes `\`, `"`, `\n`, `\r`, `\t`, and C0 controls (so `# comment\nrm -rf` stays unmistakably
 * `# comment\nrm -rf` rather than appearing commented out), and C1/line-separator/bidi characters are rendered as `\uXXXX`.
 */
export function escapeCodexCommandForDisplayV0(rawCommand: string): string {
	return JSON.stringify(rawCommand).replace(
		EXTRA_UNSAFE_ESCAPED,
		(ch) => `\\u${ch.charCodeAt(0).toString(16).padStart(4, "0")}`,
	);
}

const optStr = (value: unknown, max = 256): string | null => {
	if (typeof value !== "string") return null;
	const cleaned = sanitize(value, max);
	return cleaned.length > 0 ? cleaned : null;
};

/**
 * 001B-R3 (R2-1): an opaque identifier, kept apart from display sanitising. A string that sanitising would not change is kept
 * exactly; one it would change is lossy; an empty or non-string value names nothing. 001B-R4 (R3-F01): used for every Codex thread
 * and turn identifier that identity is established from (requests, thread/start, turn/start). 001B-R8 (R7-1): and well-formed
 * UTF-16, with no lone surrogate.
 */
export const codexExactIdentityV0 = (value: unknown, max = 256): { value: string | null; lossy: boolean } => {
	if (typeof value !== "string" || value.length === 0) return { value: null, lossy: false };
	// 001B-R8 (R7-1): a lone surrogate is no character, so an identifier holding one names nothing: one rule for every opaque
	// identity, whether it is validated, joined on or compared. Inside the RPC string encoding the body is the client's own id.
	return value.length <= max && sanitize(value, max) === value && value.isWellFormed()
		? { value, lossy: false }
		: { value: null, lossy: true };
};

/**
 * The identity fields every native request and resolution record carries: the thread the request named (001B-R2 A1, 001B-R3 R2-1),
 * and (001B-R4 R3-F01) a marker when the turn it named could not be kept exactly (the record's `turnId` is then null).
 */
export function codexRequestIdentityFieldsV0(parsed: {
	readonly threadId: string | null;
	readonly threadIdLossy: boolean;
	readonly turnIdLossy: boolean;
}): { requestThreadId: string | null; requestThreadIdLossy?: true; turnIdLossy?: true } {
	return {
		...(parsed.threadIdLossy
			? { requestThreadId: null, requestThreadIdLossy: true as const }
			: { requestThreadId: parsed.threadId }),
		...(parsed.turnIdLossy ? { turnIdLossy: true as const } : {}),
	};
}

export function codexServerRequestIdStringV0(id: CodexJsonRpcIdV0): string {
	return `codex-req:${typeof id}:${String(id)}`;
}

const CODEX_REQUEST_ID_PREFIX = "codex-req:";
const SAFE_INTEGER_TEXT = /^-?(?:0|[1-9][0-9]*)$/;
const SEQUENCE_TEXT = /^[1-9][0-9]*$/;
const safeIntegerText = (text: string, pattern: RegExp): boolean =>
	pattern.test(text) && text !== "-0" && Number.isSafeInteger(Number(text));
/** One id the RPC client admits, as `codexServerRequestIdStringV0` writes it after the prefix. */
const encodedRpcId = (text: string): boolean => {
	if (text.startsWith("string:")) {
		const raw = text.length - "string:".length;
		return raw >= 1 && raw <= CODEX_RPC_STRING_ID_MAX_V0;
	}
	return text.startsWith("number:") && safeIntegerText(text.slice("number:".length), SAFE_INTEGER_TEXT);
};

/**
 * 001B-R6 (F03): a native request id as an identity, by the writer's own encoding, apart from the thread, turn and instance rule
 * (`codexExactIdentityV0`). The adapter writes `codex-req:<string|number>:<id>` for an id the RPC client admits (a string of 1 to
 * `CODEX_RPC_STRING_ID_MAX_V0` code units, any content, or a safe integer), and since `4328f4b7ee` `:<sequence>` (from 1) after it;
 * earlier records have no sequence. Such an id is kept exactly whatever it contains (a newline, padding), since it is compared and
 * never displayed raw. An id outside that namespace is held to the exact-identity rule. Null when it is none of these.
 */
export function codexRequestIdIdentityV0(value: unknown, o: { readonly sequenced?: boolean } = {}): string | null {
	if (typeof value !== "string" || value.length === 0) return null;
	if (!value.startsWith(CODEX_REQUEST_ID_PREFIX)) return codexExactIdentityV0(value).value;
	const body = value.slice(CODEX_REQUEST_ID_PREFIX.length);
	if (encodedRpcId(body)) return value;
	// 001B-R7: `sequenced: false` asks for the encoding before `4328f4b7ee`, which had no sequence.
	if (o.sequenced === false) return null;
	const cut = body.lastIndexOf(":");
	return cut > 0 && safeIntegerText(body.slice(cut + 1), SEQUENCE_TEXT) && encodedRpcId(body.slice(0, cut))
		? value
		: null;
}

/**
 * 001B-R7: the kind `parseCodexServerRequestV0` gives each method it knows; every other method's kind is `unknown`. A record pairing
 * a method with another kind is one this parser never wrote.
 */
export const CODEX_NATIVE_APPROVAL_METHOD_KINDS_V0: ReadonlyMap<string, EndoAdapterNativeApprovalKindV0> = new Map([
	["item/commandExecution/requestApproval", "command-execution"],
	["item/fileChange/requestApproval", "file-change"],
	["item/permissions/requestApproval", "permissions"],
	["item/tool/requestUserInput", "user-input"],
	["mcpServer/elicitation/request", "mcp-elicitation"],
]);

/**
 * Parse an inbound Codex `ServerRequest` into an `EndoDevelopNativeApprovalRequestV0`.
 * Never trusts untrusted params without validation; unknown methods map to `approvalKind: "unknown"` and fail closed.
 */
export function parseCodexServerRequestV0(args: {
	readonly request: CodexServerRequestV0;
	readonly source: string;
	readonly sessionKey: string;
	/**
	 * Which request of this attachment it is. Codex may use an ID again once its request is settled, so the ID alone
	 * does not name one request.
	 */
	readonly sequence?: number;
}): ParsedCodexServerRequestV0 {
	const { request, source, sessionKey, sequence } = args;
	const params = isRecord(request.params) ? request.params : {};
	const requestId = `${codexServerRequestIdStringV0(request.id)}${sequence === undefined ? "" : `:${sequence}`}`;
	// `conversationId` is the older name, used only when `threadId` names nothing.
	const namedThread = codexExactIdentityV0(params.threadId);
	const thread =
		namedThread.value === null && !namedThread.lossy ? codexExactIdentityV0(params.conversationId) : namedThread;
	const threadId = thread.value;
	const turn = codexExactIdentityV0(params.turnId);
	const turnId = turn.value;
	const itemId = optStr(params.itemId, 256) ?? optStr(params.callId, 256);

	let approvalKind: EndoAdapterNativeApprovalKindV0 = "unknown";
	let requestedScope: EndoAdapterNativeApprovalScopeV0 = "once";
	let interactiveAcceptSupported = false;
	let proposesBroadening = false;
	let summary = `Codex server request: ${sanitize(request.method, 128)}`;

	switch (request.method) {
		case "item/commandExecution/requestApproval": {
			approvalKind = "command-execution";
			interactiveAcceptSupported = true;
			const rawCommand = params.command;
			let completeCmd: string | null = null;
			let commandUndisplayable = false;
			if (rawCommand !== undefined && rawCommand !== null) {
				if (typeof rawCommand !== "string") {
					commandUndisplayable = true;
				} else if (rawCommand.length > 0) {
					const escaped = escapeCodexCommandForDisplayV0(rawCommand);
					if (escaped.length > CODEX_MAX_DISPLAYABLE_COMMAND_CHARS_V0) {
						commandUndisplayable = true;
					} else {
						completeCmd = escaped;
					}
				}
			}
			const cwd = optStr(params.cwd, 160);
			const reason = optStr(params.reason, 160);
			const hasExecAmend =
				params.proposedExecpolicyAmendment !== undefined && params.proposedExecpolicyAmendment !== null;
			const hasNetAmend =
				Array.isArray(params.proposedNetworkPolicyAmendments) && params.proposedNetworkPolicyAmendments.length > 0;
			proposesBroadening = hasExecAmend || hasNetAmend;
			// Even if Codex attaches a proposed policy amendment, Endophasia NEVER asks for policy-amendment scope;
			// operator can only accept once, decline, or cancel.
			requestedScope = "once";
			const parts = [
				"Command execution approval",
				completeCmd ? `cmd=${completeCmd}` : null,
				cwd ? `cwd=${cwd}` : null,
				reason ? `reason=${reason}` : null,
				proposesBroadening ? "(proposed policy amendment withheld; one-time decision only)" : null,
			].filter(Boolean);
			const assembled = parts.join(" | ").replace(UNSAFE_TERMINAL_CHARS, " ").trim();
			// Never silently truncate a command before allowing interactive approval: if the complete command cannot
			// be displayed safely in full, refuse acceptance fail-closed.
			if (commandUndisplayable || assembled.length > CODEX_MAX_APPROVAL_SUMMARY_CHARS_V0) {
				interactiveAcceptSupported = false;
				summary = sanitize(
					`Command execution approval (complete command exceeds ${CODEX_MAX_DISPLAYABLE_COMMAND_CHARS_V0}-char safe display limit; declined fail-closed in v0)${cwd ? ` | cwd=${cwd}` : ""}`,
					380,
				);
			} else {
				summary = assembled;
			}
			break;
		}
		case "item/fileChange/requestApproval": {
			approvalKind = "file-change";
			interactiveAcceptSupported = true;
			const reason = optStr(params.reason, 160);
			const grantRoot = optStr(params.grantRoot, 160);
			proposesBroadening = grantRoot !== null;
			requestedScope = "once";
			const parts = [
				"File change approval",
				reason ? `reason=${reason}` : null,
				grantRoot ? `(requested grantRoot=${grantRoot} withheld; one-time decision only)` : null,
			].filter(Boolean);
			summary = sanitize(parts.join(" | "), 380);
			break;
		}
		case "item/permissions/requestApproval": {
			approvalKind = "permissions";
			interactiveAcceptSupported = false;
			proposesBroadening = true;
			requestedScope = "policy-amendment";
			const reason = optStr(params.reason, 160);
			summary = sanitize(
				`Additional permission request (declined fail-closed in v0)${reason ? `: ${reason}` : ""}`,
				380,
			);
			break;
		}
		case "item/tool/requestUserInput": {
			approvalKind = "user-input";
			interactiveAcceptSupported = false;
			requestedScope = "once";
			summary = "Tool user-input request (declined fail-closed in v0)";
			break;
		}
		case "mcpServer/elicitation/request": {
			approvalKind = "mcp-elicitation";
			interactiveAcceptSupported = false;
			requestedScope = "once";
			const server = optStr(params.serverName, 80);
			summary = sanitize(
				`MCP elicitation request${server ? ` from ${server}` : ""} (declined fail-closed in v0)`,
				380,
			);
			break;
		}
		default: {
			approvalKind = "unknown";
			interactiveAcceptSupported = false;
			requestedScope = "unknown";
			summary = sanitize(`Unknown/unsupported Codex server request (${request.method}) — fail-closed`, 380);
			break;
		}
	}

	return {
		rpcId: request.id,
		requestId,
		threadId,
		threadIdLossy: thread.lossy,
		turnId,
		turnIdLossy: turn.lossy,
		itemId,
		nativeMethod: sanitize(request.method, 128),
		approvalKind,
		interactiveAcceptSupported,
		proposesBroadening,
		normalized: {
			requestId,
			source,
			sessionKey,
			instanceId: request.instanceId,
			turnId,
			itemId,
			approvalKind,
			nativeMethod: sanitize(request.method, 128),
			requestedScope,
			summary,
		},
	};
}

/**
 * Encode the schema-accurate Codex App Server JSON-RPC reply for a resolved `ServerRequest`.
 * NEVER emits `acceptForSession`, `acceptWithExecpolicyAmendment`, `applyNetworkPolicyAmendment`,
 * `approved_for_session`, or non-empty `GrantedPermissionProfile` in v0.
 */
export function encodeCodexNativeApprovalReplyV0(
	parsed: ParsedCodexServerRequestV0,
	outcome: EndoDevelopNativeApprovalOutcomeV0,
): CodexServerRequestReplyV0 {
	switch (parsed.nativeMethod) {
		case "item/commandExecution/requestApproval": {
			if (outcome.resolution === "accepted" && outcome.scope === "once") {
				return { kind: "result", result: { decision: "accept" } };
			}
			return {
				kind: "result",
				result: { decision: outcome.resolution === "cancelled" ? "cancel" : "decline" },
			};
		}
		case "item/fileChange/requestApproval": {
			if (outcome.resolution === "accepted" && outcome.scope === "once") {
				return { kind: "result", result: { decision: "accept" } };
			}
			return {
				kind: "result",
				result: { decision: outcome.resolution === "cancelled" ? "cancel" : "decline" },
			};
		}
		case "item/permissions/requestApproval": {
			// Empty GrantedPermissionProfile with "turn" scope grants ZERO additional permissions.
			return { kind: "result", result: { permissions: {}, scope: "turn" } };
		}
		case "item/tool/requestUserInput": {
			return { kind: "result", result: { answers: {} } };
		}
		case "mcpServer/elicitation/request": {
			return {
				kind: "result",
				result: {
					action: outcome.resolution === "cancelled" ? "cancel" : "decline",
					content: null,
					_meta: null,
				},
			};
		}
		case "applyPatchApproval":
		case "execCommandApproval": {
			return {
				kind: "result",
				result: {
					decision: {
						denied: { rejection: "Endophasia v0 declines legacy approval RPCs fail-closed." },
					},
				},
			};
		}
		case "item/tool/call": {
			return {
				kind: "result",
				result: { contentItems: [], success: false },
			};
		}
		default: {
			return {
				kind: "error",
				code: -32601,
				message: `Unsupported Codex server request method (${parsed.nativeMethod}) — declined fail-closed by Endophasia.`,
			};
		}
	}
}
