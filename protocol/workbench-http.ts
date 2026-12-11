// The shape of the one command surface a host may give the cockpit server (cockpit-http/server.ts), as types only, so the host that
// implements it (adapters/pi/workbench.ts) and the server that forwards to it need not import each other.

import type { EndoAdapterUsageReportV0 } from "./develop-adapter.ts";
import type { EndoWorkbenchRefusalReasonV0 } from "./workbench.ts";

/**
 * What a host that serves a command surface gives the server: ONE handler for the routes under `api/v0/workbench/`. Without it, which
 * is every `endo studio` launch, the server has no POST route at all and behaves exactly as before. With it the server still answers
 * every request only if it passes the Host, Origin and Fetch Metadata guards, and a POST additionally needs an Origin that is
 * exactly this server's own, `Content-Type: application/json` and a body of at most `MAX_WORKBENCH_BODY` bytes. The server forwards
 * the grant header and the parsed body and nothing else; it neither reads a store nor charges the read budget for these routes, and
 * the handler (not this module) decides what any command means.
 */
export interface EndoCockpitWorkbenchRequestV0 {
	method: "GET" | "POST";
	/** The path segments after `api/v0/workbench/`. */
	route: string[];
	/** The raw query string without `?`. */
	query: string;
	/** The value of the single `x-endo-grant` header, or null. */
	grant: string | null;
	/** The broker's current workbench target, distinct from the listener's attachment selector. */
	target?: string | null;
	/** A broker-minted idle generation precondition for a scoped prompt proposal. */
	promptTarget?: string;
	runTarget?: string;
	/**
	 * The value of the single session-retention cookie the browser sent, or null. It is how the same browser re-attaches to a standing
	 * session authority after a reload, without a new terminal act (docs/designs/develop-everyday-first-001.md §4.3). Never a token a page
	 * can read: the server forwards the cookie and the handler compares it, and nothing else about the cookie is used.
	 */
	retention?: string | null;
	/** The parsed JSON body of a POST, or null for a GET. */
	body: unknown;
}

export interface EndoCockpitWorkbenchReplyV0 {
	status: number;
	body: unknown;
	/**
	 * A session-retention value the server should set with THIS answer, or absent. The server owns the cookie's attributes: `HttpOnly`,
	 * `SameSite=Strict`, `Path=/<capability>/`, and no `Max-Age` (it dies with the browser session).
	 */
	retention?: string;
}

export interface EndoCockpitWorkbenchV0 {
	handle(request: EndoCockpitWorkbenchRequestV0): Promise<EndoCockpitWorkbenchReplyV0>;
}

export const ENDO_WORKBENCH_SESSION_INFORMATION_QUERY_V0 = "include=session-information";

export type EndoWorkbenchNativeSelectorV0 =
	| { readonly standing: "resolved"; readonly option: number }
	| { readonly standing: "ambiguous" | "unavailable" };

export interface EndoWorkbenchNativeConfigurationV0 {
	readonly source: "session/new" | "config_option_update";
	readonly observedAtMs: number;
	readonly optionCount: number;
	readonly coverage: "complete" | "partial";
	readonly validity: "current" | "last-known";
	readonly selectors?: {
		readonly model: EndoWorkbenchNativeSelectorV0;
		readonly effort: EndoWorkbenchNativeSelectorV0;
		readonly mode: EndoWorkbenchNativeSelectorV0;
	};
	readonly options: readonly {
		readonly id: string;
		readonly category: string | null;
		readonly type: "select" | "boolean";
		readonly currentValue: string | boolean | null;
		readonly choices: readonly string[] | null;
	}[];
}

export interface EndoWorkbenchSessionInformationV0 {
	readonly configuration: {
		readonly native?: EndoWorkbenchNativeConfigurationV0 | null;
		readonly piState?: {
			readonly reportedAtMs: number;
			readonly modelId: string | null;
			readonly displayName: string | null;
			readonly effort: string | null;
			readonly effortReportedAtMs: number;
		} | null;
		readonly runtimeVersion?: string | null;
	};
	readonly resources: {
		readonly contextReportedAtMs?: number | null;
		readonly lastTurnReportedAtMs?: number | null;
		readonly cumulativeReportedAtMs?: number | null;
		readonly lastMessage?: { readonly reportedAtMs: number; readonly usage: EndoAdapterUsageReportV0 } | null;
	};
	readonly authority?: {
		readonly promptAdmitted: boolean | null;
		readonly nativeSessionMethods?: { readonly list: boolean; readonly resume: boolean; readonly close: boolean };
	};
}
export const ENDO_WORKBENCH_INTERRUPT_TARGET_SCHEMA_V0 = "endo.workbench-interrupt-target.v0";
export const ENDO_WORKBENCH_PROMPT_TARGET_SCHEMA_V0 = "endo.workbench-prompt-target.v0";
export const ENDO_WORKBENCH_PROMPT_TARGET_HEADER_V0 = "x-endo-prompt-target";
export const ENDO_WORKBENCH_RUN_TARGET_SCHEMA_V0 = "endo.workbench-run-target.v0";
export const ENDO_WORKBENCH_RUN_TARGET_HEADER_V0 = "x-endo-run-target";
export const ENDO_WORKBENCH_RUN_TARGET_PATTERN_V0 = /^[a-f0-9]{64}\.[a-f0-9]{64}$/;

export interface EndoWorkbenchPromptTargetV0 {
	schemaVersion: typeof ENDO_WORKBENCH_PROMPT_TARGET_SCHEMA_V0;
	target: string;
	idleGeneration: string | null;
}

export type EndoScopedWorkbenchPromptRefusalV0 = EndoWorkbenchRefusalReasonV0 | "stale-prompt-target";

export interface EndoWorkbenchRunTargetV0 {
	schemaVersion: typeof ENDO_WORKBENCH_RUN_TARGET_SCHEMA_V0;
	target: string;
	runId: string | null;
	idleGeneration: string | null;
}

export function endoWorkbenchRunPinV0(view: EndoWorkbenchRunTargetV0): string | null {
	return view.runId === null || view.idleGeneration === null ? null : `${view.runId}.${view.idleGeneration}`;
}

export function readEndoWorkbenchInterruptRequestV0(body: Record<string, unknown> | null): {
	targetTurnId: string;
	nonce: string;
} | null {
	if (body === null || Object.keys(body).length !== 2) return null;
	const { targetTurnId, nonce } = body;
	return typeof targetTurnId === "string" &&
		targetTurnId.length > 0 &&
		targetTurnId.length <= 256 &&
		typeof nonce === "string" &&
		/^[A-Za-z0-9_-]{16,64}$/.test(nonce)
		? { targetTurnId, nonce }
		: null;
}
