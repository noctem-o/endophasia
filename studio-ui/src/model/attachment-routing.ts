import {
	ENDO_LIVE_ATTACHMENT_OPERATIONS_V0,
	ENDO_LIVE_ATTACHMENT_SELECTOR_V0,
	ENDO_LIVE_ATTACHMENTS_SCHEMA_V0,
	type EndoLiveAttachmentSelectorV0,
	type EndoLiveAttachmentV0,
} from "../../../protocol/live-attachments.ts";
import {
	ENDO_WORKBENCH_PROMPT_TARGET_SCHEMA_V0,
	ENDO_WORKBENCH_RUN_TARGET_SCHEMA_V0,
	type EndoWorkbenchPromptTargetV0,
	type EndoWorkbenchRunTargetV0,
} from "../../../protocol/workbench-http.ts";

export type LiveRegistration = EndoLiveAttachmentV0;
export type AttachmentDirectory =
	| { kind: "legacy" }
	| { kind: "routed"; entries: readonly LiveRegistration[]; problem: string | null };

const record = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value);
const shortText = (value: unknown): value is string =>
	typeof value === "string" && value.length > 0 && value.length <= 256 && !/[\p{Cc}\p{Cf}]/u.test(value);

export function workbenchPath(path: string, selector?: EndoLiveAttachmentSelectorV0): string {
	if (selector !== undefined && !ENDO_LIVE_ATTACHMENT_SELECTOR_V0.test(selector))
		throw new TypeError("Invalid attachment selector");
	const prefix = selector === undefined ? "./api/v0/workbench/" : `./api/v0/attachments/${selector}/workbench/`;
	return `${prefix}${path}`;
}

export function readPromptTarget(value: unknown): EndoWorkbenchPromptTargetV0 | null {
	return record(value) &&
		Object.keys(value).length === 3 &&
		value.schemaVersion === ENDO_WORKBENCH_PROMPT_TARGET_SCHEMA_V0 &&
		typeof value.target === "string" &&
		/^[a-f0-9]{64}$/.test(value.target) &&
		(value.idleGeneration === null ||
			(typeof value.idleGeneration === "string" && /^[a-f0-9]{64}$/.test(value.idleGeneration)))
		? { schemaVersion: value.schemaVersion, target: value.target, idleGeneration: value.idleGeneration }
		: null;
}

export function readRunTarget(value: unknown): EndoWorkbenchRunTargetV0 | null {
	return record(value) &&
		Object.keys(value).length === 4 &&
		value.schemaVersion === ENDO_WORKBENCH_RUN_TARGET_SCHEMA_V0 &&
		typeof value.target === "string" &&
		/^[a-f0-9]{64}$/.test(value.target) &&
		((value.runId === null && value.idleGeneration === null) ||
			(typeof value.runId === "string" &&
				/^[a-f0-9]{64}$/.test(value.runId) &&
				typeof value.idleGeneration === "string" &&
				/^[a-f0-9]{64}$/.test(value.idleGeneration)))
		? {
				schemaVersion: value.schemaVersion,
				target: value.target,
				runId: value.runId,
				idleGeneration: value.idleGeneration,
			}
		: null;
}

function registration(value: unknown): value is LiveRegistration {
	return (
		record(value) &&
		shortText(value.attachmentId) &&
		typeof value.selector === "string" &&
		ENDO_LIVE_ATTACHMENT_SELECTOR_V0.test(value.selector) &&
		(value.harness === "pi" || value.harness === "codex" || value.harness === "acp") &&
		(value.model === null || shortText(value.model)) &&
		shortText(value.displayLabel) &&
		(value.broker === "available" || value.broker === "unavailable" || value.broker === "closed") &&
		(value.lifecycle === "working" ||
			value.lifecycle === "idle" ||
			value.lifecycle === "awaiting-terminal-approval" ||
			value.lifecycle === "closed" ||
			value.lifecycle === "unknown") &&
		(value.recording === "available" || value.recording === "unavailable" || value.recording === "unknown") &&
		record(value.capabilities) &&
		ENDO_LIVE_ATTACHMENT_OPERATIONS_V0.every((operation) => {
			const capability = (value.capabilities as Record<string, unknown>)[operation];
			return capability === null || typeof capability === "boolean";
		}) &&
		(value.sampledAt === null || (shortText(value.sampledAt) && Number.isFinite(Date.parse(value.sampledAt)))) &&
		(value.evidence === "broker-observed" ||
			value.evidence === "registration-only" ||
			value.evidence === "unavailable")
	);
}

export function readAttachmentDirectory(wire: unknown): Extract<AttachmentDirectory, { kind: "routed" }> | null {
	if (
		!record(wire) ||
		wire.schemaVersion !== ENDO_LIVE_ATTACHMENTS_SCHEMA_V0 ||
		wire.sampling !== "independent" ||
		!Array.isArray(wire.attachments) ||
		wire.attachments.length > 256
	)
		return null;
	const seen = new Set<string>();
	const duplicated = new Set<string>();
	const valid = wire.attachments.filter(registration);
	for (const entry of valid) {
		if (seen.has(entry.selector)) duplicated.add(entry.selector);
		seen.add(entry.selector);
	}
	const entries = valid.filter((entry) => !duplicated.has(entry.selector));
	return {
		kind: "routed",
		entries,
		problem:
			entries.length === wire.attachments.length ? null : "Some attachment registrations could not be read safely.",
	};
}
