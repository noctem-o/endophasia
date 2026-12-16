import { isWellFormedKindV0 } from "./identity.ts";
import {
	ENDO_LIVE_ATTACHMENT_SELECTOR_V0,
	ENDO_LIVE_MODEL_NAME_V0,
	type EndoLiveAttachmentHarnessV0,
	type EndoLiveAttachmentSelectorV0,
	endoLiveAttachmentRequestClassV0,
} from "./live-attachments.ts";
import {
	ENDO_WORKBENCH_RUN_TARGET_PATTERN_V0,
	type EndoCockpitWorkbenchReplyV0,
	type EndoCockpitWorkbenchRequestV0,
} from "./workbench-http.ts";

export const ENDO_LIVE_IPC_VERSION_V0 = 1;
export const ENDO_LIVE_IPC_REQUEST_MAX_V0 = 64 * 1024;
export const ENDO_LIVE_IPC_REPLY_MAX_V0 = 16 * 1024 * 1024;
export const ENDO_LIVE_BEARER_PATTERN_V0 = /^[A-Za-z0-9_-]{43}$/;
export const ENDO_LIVE_TARGET_PATTERN_V0 = /^[a-f0-9]{64}$/;
export const ENDO_LIVE_IPC_ERRORS_V0 = [
	"ipc-platform-unsupported",
	"ipc-path-invalid",
	"ipc-endpoint-exists",
	"ipc-endpoint-unsafe",
	"ipc-endpoint-unavailable",
	"ipc-endpoint-stale",
	"ipc-connection-lost",
	"ipc-version-unsupported",
	"ipc-frame-too-large",
	"ipc-frame-invalid",
	"ipc-registration-expired",
	"ipc-registration-refused",
	"ipc-key-mismatch",
	"invalid-registration",
	"duplicate-registration",
	"stale-registration",
	"registration-limit",
] as const;
export type EndoLiveIpcErrorV0 = (typeof ENDO_LIVE_IPC_ERRORS_V0)[number];
export type EndoLiveIpcRequestClassV0 = "read" | "pair" | "mutation";
export interface EndoLiveIpcRegistrationV0 {
	attachmentId: string;
	launchId: string;
	harness: EndoLiveAttachmentHarnessV0;
	model: string | null;
	root: string;
	keyFingerprint: string;
}

export type EndoLiveIpcFrameV0 = { version: typeof ENDO_LIVE_IPC_VERSION_V0 } & (
	| { kind: "register"; invitation: string; identity: EndoLiveIpcRegistrationV0 }
	| { kind: "registered"; selector: EndoLiveAttachmentSelectorV0 }
	| { kind: "retire"; reason: "closed" | "unavailable" }
	| { kind: "refused"; error: EndoLiveIpcErrorV0 }
	| { kind: "request"; id: number; class: EndoLiveIpcRequestClassV0; request: EndoCockpitWorkbenchRequestV0 }
	| { kind: "reply"; id: number; reply: EndoCockpitWorkbenchReplyV0 }
);

function record(value: unknown): Record<string, unknown> | null {
	return value !== null && typeof value === "object" && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: null;
}

function keys(value: Record<string, unknown>, required: string, optional = ""): boolean {
	const expected = required.split(" ");
	const allowed = new Set([...expected, ...optional.split(" ")]);
	return expected.every((key) => Object.hasOwn(value, key)) && Object.keys(value).every((key) => allowed.has(key));
}

function identityOf(value: unknown): EndoLiveIpcRegistrationV0 | null {
	const id = record(value);
	if (
		id === null ||
		!keys(id, "attachmentId launchId harness model root keyFingerprint") ||
		typeof id.attachmentId !== "string" ||
		!isWellFormedKindV0(id.attachmentId) ||
		typeof id.launchId !== "string" ||
		!/^[a-f0-9]{16}$/.test(id.launchId) ||
		(id.harness !== "pi" && id.harness !== "codex" && id.harness !== "acp") ||
		(id.model !== null && (typeof id.model !== "string" || !ENDO_LIVE_MODEL_NAME_V0.test(id.model))) ||
		typeof id.root !== "string" ||
		!id.root.startsWith("/") ||
		id.root.includes("\0") ||
		id.root.length > 4096 ||
		typeof id.keyFingerprint !== "string" ||
		!/^[a-f0-9]{32}$/.test(id.keyFingerprint)
	)
		return null;
	return id as unknown as EndoLiveIpcRegistrationV0;
}

function requestOf(value: unknown): EndoCockpitWorkbenchRequestV0 | null {
	const request = record(value);
	if (
		request === null ||
		!keys(request, "method route query grant retention body", "target promptTarget runTarget") ||
		(request.method !== "GET" && request.method !== "POST") ||
		!Array.isArray(request.route) ||
		request.route.length < 1 ||
		request.route.length > 3 ||
		request.route.some((part) => typeof part !== "string" || part.length > 128) ||
		typeof request.query !== "string" ||
		request.query.length > 96 ||
		(request.grant !== null &&
			(typeof request.grant !== "string" || !ENDO_LIVE_BEARER_PATTERN_V0.test(request.grant))) ||
		(request.retention !== null &&
			(typeof request.retention !== "string" || !ENDO_LIVE_BEARER_PATTERN_V0.test(request.retention))) ||
		(request.target != null &&
			(typeof request.target !== "string" || !ENDO_LIVE_TARGET_PATTERN_V0.test(request.target))) ||
		(request.promptTarget !== undefined &&
			(typeof request.promptTarget !== "string" || !ENDO_LIVE_TARGET_PATTERN_V0.test(request.promptTarget))) ||
		(request.runTarget !== undefined &&
			(typeof request.runTarget !== "string" || !ENDO_WORKBENCH_RUN_TARGET_PATTERN_V0.test(request.runTarget))) ||
		(request.method === "GET" && request.body !== null)
	)
		return null;
	return request as unknown as EndoCockpitWorkbenchRequestV0;
}

function replyOf(value: unknown): EndoCockpitWorkbenchReplyV0 | null {
	const reply = record(value);
	if (
		reply === null ||
		!keys(reply, "status body", "retention") ||
		typeof reply.status !== "number" ||
		![200, 202, 204, 400, 401, 403, 404, 409, 429, 503].includes(reply.status) ||
		(reply.retention !== undefined &&
			(typeof reply.retention !== "string" || !ENDO_LIVE_BEARER_PATTERN_V0.test(reply.retention)))
	)
		return null;
	return reply as unknown as EndoCockpitWorkbenchReplyV0;
}

export function readEndoLiveIpcFrameV0(value: unknown): EndoLiveIpcFrameV0 | EndoLiveIpcErrorV0 {
	const frame = record(value);
	if (frame === null || !Object.hasOwn(frame, "version")) return "ipc-frame-invalid";
	if (frame.version !== ENDO_LIVE_IPC_VERSION_V0) return "ipc-version-unsupported";
	const v = ENDO_LIVE_IPC_VERSION_V0;
	switch (frame.kind) {
		case "register": {
			const identity = identityOf(frame.identity);
			if (
				keys(frame, "version kind invitation identity") &&
				identity !== null &&
				typeof frame.invitation === "string" &&
				ENDO_LIVE_BEARER_PATTERN_V0.test(frame.invitation)
			)
				return { version: v, kind: "register", invitation: frame.invitation, identity };
			break;
		}
		case "registered":
			if (
				keys(frame, "version kind selector") &&
				typeof frame.selector === "string" &&
				ENDO_LIVE_ATTACHMENT_SELECTOR_V0.test(frame.selector)
			)
				return { version: v, kind: "registered", selector: frame.selector as EndoLiveAttachmentSelectorV0 };
			break;
		case "retire":
			if (keys(frame, "version kind reason") && (frame.reason === "closed" || frame.reason === "unavailable"))
				return { version: v, kind: "retire", reason: frame.reason };
			break;
		case "refused":
			if (keys(frame, "version kind error") && ENDO_LIVE_IPC_ERRORS_V0.some((error) => error === frame.error))
				return { version: v, kind: "refused", error: frame.error as EndoLiveIpcErrorV0 };
			break;
		case "request": {
			const request = requestOf(frame.request);
			if (
				!keys(frame, "version kind id class request") ||
				request === null ||
				typeof frame.id !== "number" ||
				!Number.isSafeInteger(frame.id) ||
				frame.id < 1
			)
				break;
			const kind = endoLiveAttachmentRequestClassV0(request.method, request.route, request.query);
			if ((kind === "read" || kind === "pair" || kind === "mutation") && frame.class === kind)
				return { version: v, kind: "request", id: frame.id, class: kind, request };
			break;
		}
		case "reply": {
			const reply = replyOf(frame.reply);
			if (
				keys(frame, "version kind id reply") &&
				reply !== null &&
				typeof frame.id === "number" &&
				Number.isSafeInteger(frame.id) &&
				frame.id > 0
			)
				return { version: v, kind: "reply", id: frame.id, reply };
			break;
		}
	}
	return "ipc-frame-invalid";
}
