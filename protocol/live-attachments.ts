import {
	ENDO_WORKBENCH_RUN_TARGET_PATTERN_V0,
	ENDO_WORKBENCH_SESSION_INFORMATION_QUERY_V0,
	type EndoCockpitWorkbenchRequestV0,
} from "./workbench-http.ts";

export const ENDO_LIVE_ATTACHMENTS_SCHEMA_V0 = "endo.live-attachments.v0";
export const ENDO_LIVE_ATTACHMENT_SELECTOR_V0 = /^a1-[a-f0-9]{32}-[a-f0-9]{8}$/;
/** A model name or label. `[`, `]`, `@` and `+` are in because agents report them: `sonnet[1m]`, `opus@20260101`. */
export const ENDO_LIVE_MODEL_NAME_V0 = /^[A-Za-z0-9_][A-Za-z0-9._:/+@[\] -]{0,127}$/;
export const ENDO_LIVE_ATTACHMENT_COOKIE_V0 = "endo_live_wa";
export const ENDO_LIVE_ATTACHMENT_OPERATIONS_V0 = ["prompt", "attempt", "steer", "queue", "stop"] as const;

export type EndoLiveAttachmentSelectorV0 = `a1-${string}-${string}`;
export type EndoLiveAttachmentHarnessV0 = "pi" | "codex" | "acp";
export type EndoLiveAttachmentRecordingV0 = "available" | "unavailable" | "unknown";
export type EndoLiveAttachmentOperationV0 = (typeof ENDO_LIVE_ATTACHMENT_OPERATIONS_V0)[number];

export interface EndoLiveAttachmentV0 {
	readonly attachmentId: string;
	readonly selector: EndoLiveAttachmentSelectorV0;
	readonly harness: EndoLiveAttachmentHarnessV0;
	readonly model: string | null;
	readonly displayLabel: string;
	readonly broker: "available" | "unavailable" | "closed";
	readonly lifecycle: "working" | "idle" | "awaiting-terminal-approval" | "closed" | "unknown";
	readonly recording: EndoLiveAttachmentRecordingV0;
	readonly capabilities: Readonly<Record<EndoLiveAttachmentOperationV0, boolean | null>>;
	readonly sampledAt: string | null;
	readonly evidence: "broker-observed" | "registration-only" | "unavailable";
}

export interface EndoLiveAttachmentsV0 {
	readonly schemaVersion: typeof ENDO_LIVE_ATTACHMENTS_SCHEMA_V0;
	readonly sampling: "independent";
	readonly attachments: readonly EndoLiveAttachmentV0[];
}

export const ENDO_LIVE_ATTACHMENT_REFUSALS_V0 = {
	"invalid-selector": 400,
	"attachment-not-found": 404,
	"attachment-gone": 410,
	"attachment-unavailable": 503,
	"attachment-busy": 429,
	"attachment-outcome-unknown": 504,
	"stale-target": 409,
	"stale-prompt-target": 409,
	"stale-run-target": 409,
	"exact-interrupt-required": 409,
} as const;

export function endoScopedInterventionRefusalV0(
	request: EndoCockpitWorkbenchRequestV0,
): "exact-interrupt-required" | "stale-run-target" | null {
	if (request.method !== "POST" || request.route.join("/") !== "intervention/propose") return null;
	const operation = (request.body as { operation?: unknown } | null)?.operation;
	if (operation === "stop") return "exact-interrupt-required";
	if (
		(operation === "steer" || operation === "queue") &&
		(typeof request.runTarget !== "string" || !ENDO_WORKBENCH_RUN_TARGET_PATTERN_V0.test(request.runTarget))
	)
		return "stale-run-target";
	return null;
}

const get =
	/^(?:status|authority|transcript|(?:interrupt|intervention)\/target|workspace(?:\/(?:attempts|attention))?|project(?:\/diff)?|prompt\/(?:target|endo\.evidence\.workbench-prompt-[a-f0-9]{32})|(?:interrupt|intervention)\/endo\.evidence\.intervention\.proposal\.[a-f0-9]{64})$/;
const post =
	/^(?:pair(?:\/resume)?|prompt\/(?:propose|discard)|attempt\/propose|intervention\/(?:propose|discard|check)|interrupt\/request|session-control\/revoke|workspace\/tasks\/(?:create|update|status|select|link-session|unlink-session))$/;

export function endoLiveAttachmentRequestClassV0(
	method: EndoCockpitWorkbenchRequestV0["method"],
	route: readonly string[],
	query: string,
): "read" | "pair" | "mutation" | "not-found" | "bad-request" {
	if (route.some((part) => !/^[A-Za-z0-9._-]+$/.test(part))) return "not-found";
	const path = route.join("/");
	if (method === "POST") {
		if (!post.test(path)) return "not-found";
		if (query !== "") return "bad-request";
		return path === "pair" || path === "pair/resume" ? "pair" : "mutation";
	}
	if (!get.test(path)) return "not-found";
	if (path === "project/diff")
		return /^snapshot=[a-f0-9]{16}&file=(0|[1-9][0-9]{0,5})$/.test(query) ? "read" : "bad-request";
	return query === "" ||
		(path === "status" && query === ENDO_WORKBENCH_SESSION_INFORMATION_QUERY_V0) ||
		(path === "transcript" && /^after=(0|[1-9][0-9]{0,15})$/.test(query))
		? "read"
		: "bad-request";
}
