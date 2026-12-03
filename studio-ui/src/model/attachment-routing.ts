import type { WorkbenchReply, WorkbenchRequest } from "./workbench-wire.ts";

// Provisional seam: the runtime owns the discovery schema, selector validation and routed request construction. Until it publishes
// these, only the existing single-broker contract is served. These are Studio inputs, not a second wire format.
export interface LiveRegistration {
	id: string;
	name: string;
	harness: "pi" | "codex";
	model: string | null;
	availability: "available" | "closed" | "unavailable" | "unknown";
	transport(
		request: WorkbenchRequest,
		grant: string | null,
		signal: AbortSignal,
		target?: string | null,
	): Promise<WorkbenchReply>;
}

export type AttachmentDirectory = { kind: "legacy" } | { kind: "routed"; entries: readonly LiveRegistration[] };

export function attachmentDirectory(): AttachmentDirectory {
	return { kind: "legacy" };
}
