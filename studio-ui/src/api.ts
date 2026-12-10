// The only frontend fetch boundary: fixed relative Observe snapshots and opaque Compare selections.
// Requests use document.baseURI without printing or persisting its per-launch capability.
// Every outcome becomes a classified reply with fixed failure text; raw exceptions and URLs never reach the page.

import type {
	CockpitStream,
	CockpitStreamHandoffPosition,
	CockpitStreamKey,
	CockpitStreams,
} from "../../cockpit/stream-contract.ts";
import { isEndoCockpitPublicIdV0 } from "../../protocol/cockpit-fields.ts";
import type { EndoLiveAttachmentSelectorV0 } from "../../protocol/live-attachments.ts";
import type { EndoObserveRepresentationSceneV0 } from "../../protocol/observe-representation.ts";
import type { EndoOmpSessionV0 } from "../../protocol/omp-observation.ts";
import {
	ENDO_WORKBENCH_PROMPT_TARGET_HEADER_V0,
	ENDO_WORKBENCH_RUN_TARGET_HEADER_V0,
	ENDO_WORKBENCH_RUN_TARGET_PATTERN_V0,
	ENDO_WORKBENCH_SESSION_INFORMATION_QUERY_V0,
} from "../../protocol/workbench-http.ts";
import {
	type CoordinatorCoordinationReply,
	type CoordinatorOperationsReply,
	type CoordinatorReply,
	readCoordinatorCoordination,
	readCoordinatorOperations,
	readCoordinatorStatus,
} from "./coordinator/read.ts";
import { readAttachmentDirectory, readPromptTarget, readRunTarget, workbenchPath } from "./model/attachment-routing.ts";
import { type AttemptsReply, readAttempts } from "./model/attempts-wire.ts";
import { type AttentionReply, readAttention } from "./model/attention-wire.ts";
import type { CompareRequest } from "./model/compare.ts";
import {
	type CompareReply,
	candidateCursor,
	compareFailure,
	opaqueSelector,
	readCandidates,
	readComparison,
} from "./model/compare-wire.ts";
import { classifyReply, type Reply } from "./model/contract.ts";
import type { DevelopRequest } from "./model/develop.ts";
import {
	activityCursor,
	type DevelopReply,
	developFailure,
	developSelector,
	readDevelopSession,
	readDevelopSessions,
	sessionsCursor,
} from "./model/develop-wire.ts";
import { type OmpList, ompSelector, readOmpSession, readOmpSessions } from "./model/omp-wire.ts";
import {
	type ProjectReply,
	type ProjectRequest,
	readWorkbenchDiff,
	readWorkbenchProject,
} from "./model/project-wire.ts";
import {
	type EvolveExperimentDetail,
	type EvolveExperimentsIndex,
	evolveExperimentSelector,
	readEvolveExperimentDetail,
	readEvolveExperimentsIndex,
} from "./model/protected-experiment-wire.ts";
import {
	type RepresentationIndex,
	readRepresentationScene,
	readRepresentationsIndex,
	representationSelector,
} from "./model/representation-wire.ts";
import type { ReadRequest } from "./model/state.ts";
import {
	readWorkbenchAuthority,
	readWorkbenchCommand,
	readWorkbenchGrant,
	readWorkbenchInterrupt,
	readWorkbenchInterruptTarget,
	readWorkbenchIntervention,
	readWorkbenchStatus,
	readWorkbenchTranscript,
	readWorkspaceHostStatus,
	type WorkbenchReply,
	type WorkbenchRequest,
	workbenchFailure,
} from "./model/workbench-wire.ts";
import {
	isNoWorkspace,
	readWorkspace,
	type WorkspaceRefusal,
	type WorkspaceReply,
	type WorkspaceRequest,
} from "./model/workspace-wire.ts";

export interface Fetched {
	reply: Reply;
	streams?: "per-attachment" | "unavailable";
	/** How long the request took, by the browser's monotonic clock. */
	durationMs: number;
}

/** Compare requests use only opaque selections and a fixed relative route; no display identifier becomes a URL argument. */
export async function fetchCompare(request: CompareRequest, cancel: AbortSignal): Promise<CompareReply> {
	const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
	let route = "./api/v0/compare/candidates";
	if (request.kind === "more") {
		if (!candidateCursor(request.cursor))
			return {
				kind: "failure",
				message: "Invalid discovery continuation. Rediscover recordings.",
				invalid: true,
				retrySeconds: null,
			};
		route += `?cursor=${request.cursor}`;
	}
	if (request.kind === "compare") {
		for (const row of [request.pair.a, request.pair.b])
			if ((row.source !== "pi" && row.source !== "dsh") || !opaqueSelector(row.selector))
				return {
					kind: "failure",
					message: "Invalid selection. Rediscover recordings.",
					invalid: true,
					retrySeconds: null,
				};
		route = `./api/v0/compare/selected/${request.pair.a.source}/${request.pair.a.selector}/${request.pair.b.source}/${request.pair.b.selector}`;
	}
	try {
		const response = await fetch(new URL(route, document.baseURI), {
			method: "GET",
			credentials: "omit",
			referrerPolicy: "no-referrer",
			redirect: "error",
			cache: "no-store",
			signal: AbortSignal.any([cancel, timeout]),
		});
		let body: unknown = null;
		try {
			body = await response.json();
		} catch {
			/* Status refusals still invalidate even when a refusal body is unreadable. */
		}
		if (response.status !== 200) return compareFailure(response.status, body, response.headers.get("retry-after"));
		if (!/^application\/json(?:\s*;|$)/i.test(response.headers.get("content-type") ?? ""))
			throw new Error("content type");
		if (request.kind === "compare") {
			const record = readComparison(body);
			if (record !== null) return { kind: "comparison", record };
		} else {
			const record = readCandidates(body);
			if (record !== null) return { kind: "candidates", record };
		}
		return {
			kind: "failure",
			message: "Unsupported or malformed Compare response. Nothing from it was accepted.",
			invalid: true,
			retrySeconds: null,
		};
	} catch {
		return {
			kind: "failure",
			message: cancel.aborted
				? "Request interrupted. Retry explicitly."
				: timeout.aborted
					? "The request timed out. Retry explicitly."
					: "The response could not be read or the server could not be reached. Retry explicitly.",
			invalid: false,
			retrySeconds: null,
		};
	}
}

/** DEVELOP requests use only opaque server tokens and two fixed relative routes; a display alias is never a URL argument. */
export async function fetchDevelop(
	request: DevelopRequest,
	cancel: AbortSignal,
	stream?: CockpitStreamKey,
): Promise<DevelopReply> {
	const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
	const invalid = (message: string): DevelopReply => ({ kind: "failure", message, invalid: true, retrySeconds: null });
	let route = "./api/v0/develop/sessions";
	if (request.kind === "more") {
		if (!sessionsCursor(request.cursor)) return invalid("Invalid discovery continuation. Rediscover sessions.");
		route += `?cursor=${request.cursor}`;
	} else if (request.kind === "session" || request.kind === "events") {
		if (!developSelector(request.selector)) return invalid("Invalid selection. Rediscover sessions.");
		route = `./api/v0/develop/session/${request.selector}`;
		if (request.kind === "events") {
			if (!activityCursor(request.cursor)) return invalid("Invalid activity continuation. Rediscover sessions.");
			route += `?cursor=${request.cursor}`;
		}
	}
	if (stream !== undefined) {
		if (!streamKey(stream)) return invalid("Invalid event stream.");
		route = `./api/v0/streams/${stream}/${route.slice("./api/v0/".length)}`;
	}
	try {
		const response = await fetch(new URL(route, document.baseURI), {
			method: "GET",
			credentials: "omit",
			referrerPolicy: "no-referrer",
			redirect: "error",
			cache: "no-store",
			signal: AbortSignal.any([cancel, timeout]),
		});
		let body: unknown = null;
		try {
			body = await response.json();
		} catch {
			/* Status refusals still invalidate even when a refusal body is unreadable. */
		}
		if (response.status !== 200) return developFailure(response.status, body, response.headers.get("retry-after"));
		if (!/^application\/json(?:\s*;|$)/i.test(response.headers.get("content-type") ?? ""))
			throw new Error("content type");
		if (request.kind === "list" || request.kind === "more") {
			const record = readDevelopSessions(body);
			if (record !== null) return { kind: "sessions", record };
		} else {
			const record = readDevelopSession(body);
			if (record !== null) return { kind: "session", record };
		}
		return invalid("Unsupported or malformed DEVELOP response. Nothing from it was accepted.");
	} catch {
		return {
			kind: "failure",
			message: cancel.aborted
				? "Request interrupted. Retry explicitly."
				: timeout.aborted
					? "The request timed out. Retry explicitly."
					: "The response could not be read or the server could not be reached. Retry explicitly.",
			invalid: false,
			retrySeconds: null,
		};
	}
}

export type OmpRequest = { kind: "list" } | { kind: "session"; selector: string };
export type OmpReply =
	| { kind: "list"; record: OmpList }
	| { kind: "session"; record: EndoOmpSessionV0 }
	| { kind: "failure"; message: string; stale: boolean };

/**
 * Oh My Pi's saved sessions, as the server observed them: two fixed relative GET routes, the second named by an opaque selector the list
 * gave (never a path, a title or an id). Read only when the page asks.
 */
export async function fetchOmp(request: OmpRequest, cancel: AbortSignal): Promise<OmpReply> {
	const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
	let route = "./api/v0/develop/omp/sessions";
	if (request.kind === "session") {
		if (!ompSelector(request.selector))
			return { kind: "failure", message: "Invalid selection. Read the OMP sessions again.", stale: true };
		route = `./api/v0/develop/omp/session/${request.selector}`;
	}
	try {
		const response = await fetch(new URL(route, document.baseURI), {
			method: "GET",
			credentials: "omit",
			referrerPolicy: "no-referrer",
			redirect: "error",
			cache: "no-store",
			signal: AbortSignal.any([cancel, timeout]),
		});
		let body: unknown = null;
		try {
			body = await response.json();
		} catch {
			/* a refusal is told by its status */
		}
		if (response.status === 404)
			return {
				kind: "failure",
				message:
					"That saved session is no longer where it was, or its file was replaced. Read the OMP sessions again.",
				stale: true,
			};
		if (response.status === 429)
			return {
				kind: "failure",
				message: "The server is pacing reads. Wait a moment, then read again.",
				stale: false,
			};
		if (response.status !== 200)
			return { kind: "failure", message: "The read failed. Nothing from it was accepted.", stale: false };
		if (!/^application\/json(?:\s*;|$)/i.test(response.headers.get("content-type") ?? ""))
			throw new Error("content type");
		if (request.kind === "list") {
			const record = readOmpSessions(body);
			if (record !== null) return { kind: "list", record };
		} else {
			const record = readOmpSession(body);
			if (record !== null) return { kind: "session", record };
		}
		return {
			kind: "failure",
			message: "Unsupported or malformed OMP observation. Nothing from it was accepted.",
			stale: false,
		};
	} catch {
		return {
			kind: "failure",
			message: cancel.aborted
				? "Request interrupted. Read again explicitly."
				: "The response could not be read or the server could not be reached. Read again explicitly.",
			stale: false,
		};
	}
}

/**
 * The workbench routes: fixed legacy and selector-scoped prefixes, a closed list, GET or POST. The grant (held in the page's memory, never in a URL, a cookie or
 * storage) goes in one header; a command is a JSON POST, which the browser sends with its own Origin. A request is built here from
 * validated pieces, never from a display value.
 */
export async function fetchWorkbench(
	request: WorkbenchRequest,
	grant: string | null,
	cancel: AbortSignal,
	target?: string | null,
	selector?: EndoLiveAttachmentSelectorV0,
): Promise<WorkbenchReply> {
	const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
	const bad = (message: string): WorkbenchReply => ({
		kind: "failure",
		status: 0,
		code: "bad-request",
		message,
		retrySeconds: null,
	});
	let route = "status";
	let body: string | null = null;
	let idleGeneration: string | undefined;
	let runPin: string | undefined;
	if (request.kind === "status" && request.information) route += `?${ENDO_WORKBENCH_SESSION_INFORMATION_QUERY_V0}`;
	if (request.kind === "transcript") {
		if (!Number.isSafeInteger(request.after) || request.after < 0) return bad("Invalid transcript position.");
		route = `transcript${request.after === 0 ? "" : `?after=${request.after}`}`;
	} else if (request.kind === "pair") {
		if (!/^[A-Za-z0-9-]{1,16}$/.test(request.code)) return bad("A pairing code is letters, digits and one hyphen.");
		route = "pair";
		body = JSON.stringify({ code: request.code });
	} else if (request.kind === "resume-pairing") {
		route = "pair/resume";
		body = "{}";
	} else if (request.kind === "propose") {
		route = "prompt/propose";
		if (!NONCE.test(request.nonce)) return bad("Invalid request reference.");
		if (selector !== undefined) {
			idleGeneration = request.idleGeneration;
			if (idleGeneration === undefined || !/^[a-f0-9]{64}$/.test(idleGeneration))
				return workbenchFailure(409, { error: "stale-prompt-target" }, null);
		}
		body = JSON.stringify({ message: request.message, nonce: request.nonce });
	} else if (request.kind === "prompt-target") {
		route = "prompt/target";
	} else if (request.kind === "run-target") {
		if (selector === undefined) return bad("A run target belongs to one joined attachment.");
		route = "intervention/target";
	} else if (request.kind === "relinquish") {
		route = "session-control/revoke";
		body = "{}";
	} else if (request.kind === "attempt") {
		if (!/^endo\.attempt\.[0-9a-f]{32}$/.test(request.attemptId)) return bad("Invalid attempt reference.");
		route = "attempt/propose";
		body = JSON.stringify({ attemptId: request.attemptId });
	} else if (request.kind === "intervene") {
		const stop = request.operation === "stop";
		if (stop !== (request.message === null)) return bad("Steer and queue need a message; stop carries none.");
		if (selector !== undefined) {
			if (stop) return workbenchFailure(409, { error: "exact-interrupt-required" }, null);
			runPin = request.runPin;
			if (runPin === undefined || !ENDO_WORKBENCH_RUN_TARGET_PATTERN_V0.test(runPin))
				return workbenchFailure(409, { error: "stale-run-target" }, null);
		}
		route = "intervention/propose";
		if (!NONCE.test(request.nonce)) return bad("Invalid request reference.");
		body = JSON.stringify(
			stop
				? { operation: "stop", nonce: request.nonce }
				: { operation: request.operation, message: request.message, nonce: request.nonce },
		);
	} else if (request.kind === "withdraw" || request.kind === "check") {
		if (!/^endo\.evidence\.intervention\.proposal\.[0-9a-f]{64}$/.test(request.proposalId))
			return bad("Invalid intervention reference.");
		route = `intervention/${request.kind === "withdraw" ? "discard" : "check"}`;
		body = JSON.stringify({ proposalId: request.proposalId });
	} else if (request.kind === "authority") {
		route = "authority";
	} else if (request.kind === "interrupt-target") {
		route = "interrupt/target";
	} else if (request.kind === "interrupt") {
		// One operator act against the run that is open, named as this page saw it: a successor run is never touched.
		if (!NONCE.test(request.nonce)) return bad("Invalid request reference.");
		if (request.targetTurnId.length === 0 || request.targetTurnId.length > 256) return bad("Invalid turn reference.");
		route = "interrupt/request";
		body = JSON.stringify({ targetTurnId: request.targetTurnId, nonce: request.nonce });
	} else if (request.kind === "interrupt-view") {
		if (!/^endo\.evidence\.intervention\.proposal\.[0-9a-f]{64}$/.test(request.requestId))
			return bad("Invalid interruption reference.");
		route = `interrupt/${request.requestId}`;
	} else if (request.kind === "command" || request.kind === "discard") {
		if (!/^endo\.evidence\.workbench-prompt-[0-9a-f]{32}$/.test(request.proposalId))
			return bad("Invalid prompt reference.");
		if (request.kind === "command") route = `prompt/${request.proposalId}`;
		else {
			route = "prompt/discard";
			body = JSON.stringify({ proposalId: request.proposalId });
		}
	}
	try {
		const response = await fetch(new URL(workbenchPath(route, selector), document.baseURI), {
			method: body === null ? "GET" : "POST",
			credentials: "same-origin",
			referrerPolicy: "no-referrer",
			redirect: "error",
			cache: "no-store",
			headers: {
				...(grant === null ? {} : { "X-Endo-Grant": grant }),
				...(target == null ? {} : { "X-Endo-Target": target }),
				...(idleGeneration === undefined ? {} : { [ENDO_WORKBENCH_PROMPT_TARGET_HEADER_V0]: idleGeneration }),
				...(runPin === undefined ? {} : { [ENDO_WORKBENCH_RUN_TARGET_HEADER_V0]: runPin }),
				...(body === null ? {} : { "Content-Type": "application/json" }),
			},
			...(body === null ? {} : { body }),
			signal: AbortSignal.any([cancel, timeout]),
		});
		if (request.kind === "status" && request.information && (response.status === 400 || response.status === 404)) {
			await response.body?.cancel();
			return fetchWorkbench({ kind: "status" }, grant, cancel, target, selector);
		}
		if (response.status === 204 && request.kind === "resume-pairing") return { kind: "absent" };
		let json: unknown = null;
		try {
			json = await response.json();
		} catch {
			/* a refusal whose body cannot be read is still a refusal */
		}
		if (response.status === 404 && request.kind === "status" && selector === undefined) return { kind: "absent" };
		if (response.status === 200 && request.kind === "status" && isNoWorkbench(json)) return { kind: "absent" };
		if (response.status !== 200 && response.status !== 202)
			return workbenchFailure(response.status, json, response.headers.get("retry-after"));
		if (!/^application\/json(?:\s*;|$)/i.test(response.headers.get("content-type") ?? ""))
			throw new Error("content type");
		if (request.kind === "status") {
			const record = readWorkbenchStatus(json, selector !== undefined);
			if (record !== null) return { kind: "status", record };
			const host = readWorkspaceHostStatus(json);
			if (host !== null) return { kind: "host", record: host };
		} else if (request.kind === "transcript") {
			const record = readWorkbenchTranscript(json);
			if (record !== null) return { kind: "transcript", record };
		} else if (request.kind === "relinquish") {
			const record = readWorkbenchStatus(json, selector !== undefined);
			if (record !== null) return { kind: "status", record };
		} else if (request.kind === "pair" || request.kind === "resume-pairing") {
			const record = readWorkbenchGrant(json);
			if (record !== null) return { kind: "grant", record };
		} else if (request.kind === "authority") {
			const record = readWorkbenchAuthority(json);
			if (record !== null) return { kind: "authority", record };
		} else if (request.kind === "interrupt-target") {
			const record = readWorkbenchInterruptTarget(json);
			if (record !== null) return { kind: "interrupt-target", record };
		} else if (request.kind === "prompt-target") {
			const record = readPromptTarget(json);
			if (record !== null) return { kind: "prompt-target", record };
		} else if (request.kind === "run-target") {
			const record = readRunTarget(json);
			if (record !== null) return { kind: "run-target", record };
		} else if (request.kind === "interrupt" || request.kind === "interrupt-view") {
			const record = readWorkbenchInterrupt(json);
			if (record !== null) return { kind: "interrupt", record };
		} else if (request.kind === "intervene" || request.kind === "withdraw" || request.kind === "check") {
			const record = readWorkbenchIntervention(json);
			if (record !== null) return { kind: "intervention", record };
		} else {
			const record = readWorkbenchCommand(json, selector !== undefined);
			if (record !== null) return { kind: "command", record };
		}
		return {
			kind: "failure",
			status: response.status,
			code: "",
			message: "Unsupported or malformed workbench response. Nothing from it was accepted.",
			retrySeconds: null,
		};
	} catch {
		return {
			kind: "failure",
			status: 0,
			code: "",
			message: cancel.aborted
				? "Request interrupted."
				: timeout.aborted
					? "The request timed out."
					: "The workbench could not be reached. It may have ended: that is not shown by this message alone.",
			retrySeconds: null,
		};
	}
}

export async function fetchAttachmentDirectory(cancel: AbortSignal) {
	try {
		const response = await fetch(new URL("./api/v0/attachments", document.baseURI), {
			credentials: "omit",
			redirect: "error",
			cache: "no-store",
			referrerPolicy: "no-referrer",
			signal: AbortSignal.any([cancel, AbortSignal.timeout(12_000)]),
		});
		if (!response.ok || !/^application\/json(?:\s*;|$)/i.test(response.headers.get("content-type") ?? ""))
			return null;
		return readAttachmentDirectory(await response.json());
	} catch {
		return null;
	}
}

/**
 * The project routes: two GETs under the workbench prefix, behind the grant. A diff is asked for by (snapshot, entry number), both
 * validated here; no path, no command and no Git argument is ever built from anything the page holds. A reply is checked whole before
 * it is accepted, and a failure is a classified reply with no body text.
 */
export async function fetchProject(request: ProjectRequest, grant: string, cancel: AbortSignal): Promise<ProjectReply> {
	const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
	let route = "./api/v0/workbench/project";
	if (request.kind === "project-diff") {
		if (
			!/^[0-9a-f]{16}$/.test(request.snapshot) ||
			!Number.isSafeInteger(request.id) ||
			request.id < 0 ||
			request.id > 999_999
		)
			return { kind: "failure", status: 0, code: "bad-request", retrySeconds: null };
		route += `/diff?snapshot=${request.snapshot}&file=${request.id}`;
	}
	try {
		const response = await fetch(new URL(route, document.baseURI), {
			method: "GET",
			credentials: "omit",
			referrerPolicy: "no-referrer",
			redirect: "error",
			cache: "no-store",
			headers: { "X-Endo-Grant": grant },
			signal: AbortSignal.any([cancel, timeout]),
		});
		let json: unknown = null;
		try {
			json = await response.json();
		} catch {
			/* a refusal whose body cannot be read is still a refusal */
		}
		const code =
			typeof json === "object" && json !== null && typeof (json as { error?: unknown }).error === "string"
				? ((json as { error: string }).error.match(/^[a-z-]{1,40}$/)?.[0] ?? "")
				: "";
		if (response.status === 404 && request.kind === "project") return { kind: "absent" };
		if (response.status === 200 && request.kind === "project" && isNoProject(json)) return { kind: "absent" };
		if (response.status === 409 && code === "stale-snapshot") return { kind: "stale" };
		if (response.status !== 200) {
			const retry = response.headers.get("retry-after");
			return {
				kind: "failure",
				status: response.status,
				code,
				retrySeconds:
					response.status === 429 && retry !== null && /^(0|[1-9][0-9]{0,3})$/.test(retry)
						? Math.min(3600, Number(retry))
						: null,
			};
		}
		if (!/^application\/json(?:\s*;|$)/i.test(response.headers.get("content-type") ?? ""))
			throw new Error("content type");
		if (request.kind === "project") {
			const record = readWorkbenchProject(json);
			if (record !== null) return { kind: "project", record };
		} else {
			const record = readWorkbenchDiff(json);
			// A diff is only accepted for the entry that was asked for.
			if (record !== null && record.snapshot === request.snapshot && record.id === request.id)
				return { kind: "diff", record };
		}
		return { kind: "failure", status: 200, code: "invalid", retrySeconds: null };
	} catch {
		return { kind: "failure", status: 0, code: "unreachable", retrySeconds: null };
	}
}

const WORKSPACE_REFUSALS: readonly WorkspaceRefusal[] = [
	"grant-required",
	"read-only",
	"stale-revision",
	"invalid-transition",
	"bad-request",
	"not-found",
	"limit-reached",
	"no-session",
	"unreadable",
	"busy",
	"storage-failed",
	"unavailable",
];

/**
 * The workspace routes: the operator's project and task metadata, behind the grant. One GET, and POSTs to a closed list of six task
 * operations. A body is built from a task id and a revision the page holds plus the operator's own words; the page never names a project,
 * a path, a session, a launch or a status of its own making, and nothing here reaches the agent. A reply is checked whole before it is
 * accepted, and a failure is a classified reply with no body text.
 */
export async function fetchWorkspace(
	request: WorkspaceRequest,
	grant: string,
	cancel: AbortSignal,
): Promise<WorkspaceReply> {
	const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
	const bad: WorkspaceReply = { kind: "failure", status: 0, code: "bad-request" };
	let route = "./api/v0/workbench/workspace";
	let body: string | null = null;
	const id = (v: string): boolean => /^endo\.task\.[0-9a-f]{32}$/.test(v);
	const revision = (v: number): boolean => Number.isSafeInteger(v) && v >= 0;
	if (request.kind !== "read") {
		if (request.kind === "create") {
			route += "/tasks/create";
			body = JSON.stringify({
				title: request.title,
				description: request.description,
				acceptance: request.acceptance,
			});
		} else if (request.kind === "select") {
			if (request.taskId !== null && !id(request.taskId)) return bad;
			route += "/tasks/select";
			body = JSON.stringify({ taskId: request.taskId });
		} else {
			if (!id(request.taskId) || !revision(request.revision)) return bad;
			if (request.kind === "update") {
				route += "/tasks/update";
				// Only the fields the operator changed are sent: a field they did not touch is never written back from an old copy.
				body = JSON.stringify({
					taskId: request.taskId,
					expectedRevision: request.revision,
					...(request.title === undefined ? {} : { title: request.title }),
					...(request.description === undefined ? {} : { description: request.description }),
					...(request.acceptance === undefined ? {} : { acceptance: request.acceptance }),
				});
			} else if (request.kind === "status") {
				route += "/tasks/status";
				body = JSON.stringify({
					taskId: request.taskId,
					expectedRevision: request.revision,
					to: request.to,
					...(request.note === "" ? {} : { note: request.note }),
				});
			} else if (request.kind === "link") {
				route += "/tasks/link-session";
				body = JSON.stringify({ taskId: request.taskId, expectedRevision: request.revision });
			} else {
				if (!/^[0-9a-f]{16}$/.test(request.linkId)) return bad;
				route += "/tasks/unlink-session";
				body = JSON.stringify({
					taskId: request.taskId,
					expectedRevision: request.revision,
					linkId: request.linkId,
				});
			}
		}
	}
	try {
		const response = await fetch(new URL(route, document.baseURI), {
			method: body === null ? "GET" : "POST",
			credentials: "omit",
			referrerPolicy: "no-referrer",
			redirect: "error",
			cache: "no-store",
			headers: { "X-Endo-Grant": grant, ...(body === null ? {} : { "Content-Type": "application/json" }) },
			...(body === null ? {} : { body }),
			signal: AbortSignal.any([cancel, timeout]),
		});
		let json: unknown = null;
		try {
			json = await response.json();
		} catch {
			/* a refusal whose body cannot be read is still a refusal */
		}
		if (response.status === 404 && request.kind === "read") return { kind: "absent" };
		if (response.status === 200 && request.kind === "read" && isNoWorkspace(json)) return { kind: "absent" };
		if (response.status !== 200) {
			const named =
				typeof json === "object" && json !== null && typeof (json as { error?: unknown }).error === "string"
					? (json as { error: string }).error
					: "";
			const code = WORKSPACE_REFUSALS.find((c) => c === named) ?? "other";
			return { kind: "failure", status: response.status, code };
		}
		if (!/^application\/json(?:\s*;|$)/i.test(response.headers.get("content-type") ?? ""))
			throw new Error("content type");
		const record = readWorkspace(json);
		if (record !== null) return { kind: "workspace", record };
		return { kind: "failure", status: 200, code: "invalid" };
	} catch {
		return { kind: "failure", status: 0, code: "unreachable" };
	}
}

/**
 * The work attempts of the task selected in this launch's project: one GET, behind the grant, with no query and no body. The page names no
 * project, task or attempt, and cannot make or record one: there is no route for it. A reply is checked whole before it is accepted.
 */
export async function fetchAttempts(grant: string, cancel: AbortSignal): Promise<AttemptsReply> {
	const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
	try {
		const response = await fetch(new URL("./api/v0/workbench/workspace/attempts", document.baseURI), {
			method: "GET",
			credentials: "omit",
			referrerPolicy: "no-referrer",
			redirect: "error",
			cache: "no-store",
			headers: { "X-Endo-Grant": grant },
			signal: AbortSignal.any([cancel, timeout]),
		});
		let json: unknown = null;
		try {
			json = await response.json();
		} catch {
			/* a refusal whose body cannot be read is still a refusal */
		}
		if (response.status === 404) return { kind: "absent" };
		if (response.status === 401) return { kind: "failure", status: 401, code: "grant-required" };
		if (response.status !== 200) return { kind: "failure", status: response.status, code: "other" };
		if (!/^application\/json(?:\s*;|$)/i.test(response.headers.get("content-type") ?? ""))
			throw new Error("content type");
		const record = readAttempts(json);
		return record === null ? { kind: "failure", status: 200, code: "invalid" } : { kind: "attempts", record };
	} catch {
		return { kind: "failure", status: 0, code: "unreachable" };
	}
}

/**
 * The attention projection of this launch's project: one GET, behind the grant, with no query and no body, exactly as the attempts are read.
 * The page names no project, task or path. A reply is checked whole before it is accepted.
 */
export async function fetchAttention(grant: string, cancel: AbortSignal): Promise<AttentionReply> {
	const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
	try {
		const response = await fetch(new URL("./api/v0/workbench/workspace/attention", document.baseURI), {
			method: "GET",
			credentials: "omit",
			referrerPolicy: "no-referrer",
			redirect: "error",
			cache: "no-store",
			headers: { "X-Endo-Grant": grant },
			signal: AbortSignal.any([cancel, timeout]),
		});
		let json: unknown = null;
		try {
			json = await response.json();
		} catch {
			/* a refusal whose body cannot be read is still a refusal */
		}
		if (response.status === 404) return { kind: "absent" };
		if (response.status === 401) return { kind: "failure", status: 401, code: "grant-required" };
		if (response.status !== 200) return { kind: "failure", status: response.status, code: "other" };
		if (!/^application\/json(?:\s*;|$)/i.test(response.headers.get("content-type") ?? ""))
			throw new Error("content type");
		const record = readAttention(json);
		return record === null ? { kind: "failure", status: 200, code: "invalid" } : { kind: "attention", record };
	} catch {
		return { kind: "failure", status: 0, code: "unreachable" };
	}
}

/** A workbench started without a project context answers the project route with one constant. */
const isNoProject = (v: unknown): boolean =>
	typeof v === "object" &&
	v !== null &&
	Object.keys(v).sort().join() === "available,schemaVersion" &&
	(v as { available: unknown }).available === false &&
	(v as { schemaVersion: unknown }).schemaVersion === "endo.workbench-project.v0";

/** The read-only server's constant answer: this server has no workbench. */
const isNoWorkbench = (v: unknown): boolean =>
	typeof v === "object" &&
	v !== null &&
	Object.keys(v).sort().join() === "available,schemaVersion" &&
	(v as { available: unknown }).available === false &&
	(v as { schemaVersion: unknown }).schemaVersion === "endo.workbench-status.v0";

const REQUEST_TIMEOUT_MS = 60_000;
/** The broker's own rule for a replay nonce (adapters/pi/workbench.ts). */
const NONCE = /^[A-Za-z0-9_-]{16,64}$/;

export type RepresentationRequest = { kind: "list" } | { kind: "scene"; selector: string; layer?: number | "all" };

export type RepresentationReply =
	| { kind: "list"; record: RepresentationIndex }
	| { kind: "scene"; record: EndoObserveRepresentationSceneV0 }
	| { kind: "failure"; message: string; stale: boolean };

/**
 * Recorded representation captures for Observe's Representation Explorer: two fixed relative GET routes,
 * gated by opaque server selector and explicit layer grammar. Read only when the operator opens the view.
 */
export async function fetchRepresentations(
	request: RepresentationRequest,
	cancel: AbortSignal,
): Promise<RepresentationReply> {
	const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
	let route = "./api/v0/observe/representations";
	if (request.kind === "scene") {
		if (!representationSelector(request.selector)) {
			return { kind: "failure", message: "Invalid artifact selection. Refresh the artifact list.", stale: true };
		}
		route = `./api/v0/observe/representation/${request.selector}`;
		if (request.layer !== undefined) {
			if (request.layer === "all") {
				route += "?layer=all";
			} else if (Number.isSafeInteger(request.layer) && request.layer >= 0 && request.layer <= 9999) {
				route += `?layer=${request.layer}`;
			} else {
				return { kind: "failure", message: "Invalid layer parameter. Refresh the artifact list.", stale: false };
			}
		}
	}
	try {
		const response = await fetch(new URL(route, document.baseURI), {
			method: "GET",
			credentials: "omit",
			referrerPolicy: "no-referrer",
			redirect: "error",
			cache: "no-store",
			signal: AbortSignal.any([cancel, timeout]),
		});
		if (response.status === 404) {
			return {
				kind: "failure",
				message: "That capture artifact is no longer present or was replaced on disk. Refresh the artifact list.",
				stale: true,
			};
		}
		if (response.status === 400) {
			return {
				kind: "failure",
				message: "The server refused that representation request (unsupported layer or invalid query).",
				stale: false,
			};
		}
		if (response.status === 429) {
			return {
				kind: "failure",
				message: "The server is pacing reads. Wait a moment, then refresh explicitly.",
				stale: false,
			};
		}
		if (response.status !== 200) {
			return {
				kind: "failure",
				message: "The representation read failed. Nothing from it was accepted.",
				stale: false,
			};
		}
		if (!/^application\/json(?:\s*;|$)/i.test(response.headers.get("content-type") ?? "")) {
			throw new Error("content type");
		}
		const body: unknown = await response.json();
		if (request.kind === "list") {
			const record = readRepresentationsIndex(body);
			if (record !== null) return { kind: "list", record };
		} else {
			const record = readRepresentationScene(body);
			if (record !== null) return { kind: "scene", record };
		}
		return {
			kind: "failure",
			message: "Unsupported or malformed representation payload. Nothing from it was accepted.",
			stale: false,
		};
	} catch {
		return {
			kind: "failure",
			message: cancel.aborted
				? "Request interrupted."
				: timeout.aborted
					? "The request timed out. Refresh explicitly."
					: "The response could not be read or the server could not be reached.",
			stale: false,
		};
	}
}

export type EvolveRequest = { kind: "list" } | { kind: "detail"; selector: string };

export type EvolveReply =
	| { kind: "list"; record: EvolveExperimentsIndex }
	| { kind: "detail"; record: EvolveExperimentDetail }
	| { kind: "failure"; message: string; stale: boolean };

/**
 * Evolve Protected Experiment Inspector: two fixed GET-only routes (`evolve/experiments` and `evolve/experiment/<selector>`),
 * gated by opaque server selector. Read only when the operator opens Evolve or refreshes explicitly.
 */
export async function fetchEvolveExperiments(request: EvolveRequest, cancel: AbortSignal): Promise<EvolveReply> {
	const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
	let route = "./api/v0/evolve/experiments";
	if (request.kind === "detail") {
		if (!evolveExperimentSelector(request.selector)) {
			return { kind: "failure", message: "Invalid experiment selection. Refresh the run list.", stale: true };
		}
		route = `./api/v0/evolve/experiment/${request.selector}`;
	}
	try {
		const response = await fetch(new URL(route, document.baseURI), {
			method: "GET",
			credentials: "omit",
			referrerPolicy: "no-referrer",
			redirect: "error",
			cache: "no-store",
			signal: AbortSignal.any([cancel, timeout]),
		});
		if (response.status === 404) {
			return {
				kind: "failure",
				message: "That protected run is no longer present or changed on disk. Refresh the run list.",
				stale: true,
			};
		}
		if (response.status === 429) {
			return {
				kind: "failure",
				message: "The server is pacing reads. Wait a moment, then refresh explicitly.",
				stale: false,
			};
		}
		if (response.status !== 200) {
			return {
				kind: "failure",
				message: "The protected-experiment read failed. Nothing from it was accepted.",
				stale: false,
			};
		}
		if (!/^application\/json(?:\s*;|$)/i.test(response.headers.get("content-type") ?? "")) {
			throw new Error("content type");
		}
		const body: unknown = await response.json();
		if (request.kind === "list") {
			const record = readEvolveExperimentsIndex(body);
			if (record !== null) return { kind: "list", record };
		} else {
			const record = readEvolveExperimentDetail(body);
			if (record !== null) return { kind: "detail", record };
		}
		return {
			kind: "failure",
			message: "Unsupported or malformed protected-experiment payload. Nothing from it was accepted.",
			stale: false,
		};
	} catch {
		return {
			kind: "failure",
			message: cancel.aborted
				? "Request interrupted."
				: timeout.aborted
					? "The request timed out. Refresh explicitly."
					: "The response could not be read or the server could not be reached.",
			stale: false,
		};
	}
}

/** Request one snapshot, relative to the page's own address. Never throws: a failure is a `Reply`. */
export async function fetchSnapshot(request: ReadRequest): Promise<Fetched> {
	const started = performance.now();
	const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
	try {
		const url = new URL(
			`./api/v0/snapshot?afterSequence=${request.afterSequence}&limit=${request.limit}`,
			document.baseURI,
		);
		const response = await fetch(url, {
			method: "GET",
			cache: "no-store",
			credentials: "omit",
			redirect: "error",
			referrerPolicy: "no-referrer",
			signal: timeout,
		});
		const body = await response.text();
		const streams = response.headers.get("X-Endo-Streams");
		return {
			...(streams === "per-attachment" || streams === "unavailable" ? { streams } : {}),
			reply: classifyReply(
				response.status,
				response.headers.get("retry-after"),
				response.headers.get("content-type"),
				body,
			),
			durationMs: performance.now() - started,
		};
	} catch {
		return {
			reply: { kind: "unreachable", reason: timeout.aborted ? "timeout" : "network" },
			durationMs: performance.now() - started,
		};
	}
}

const MAX_COORDINATOR_RESPONSE_BYTES = 2 * 1024 * 1024;

const streamKey = (value: unknown): value is CockpitStreamKey =>
	typeof value === "string" && (value === "legacy" || /^attachment:[a-z][a-z0-9.-]{0,127}$/.test(value));
const streamStanding = (value: unknown): value is CockpitStream => {
	if (value === null || typeof value !== "object") return false;
	const row = value as CockpitStream;
	const standing = [
		"absent",
		"complete",
		"torn-tail",
		"sealed",
		"incomplete-uncertain",
		"budget-exhausted",
		"unopenable",
	];
	return (
		streamKey(row.key) &&
		standing.includes(row.standing) &&
		standing.includes(row.localStanding) &&
		(row.verification === "global" || row.verification === "local") &&
		(row.newestEventAtMs === null ||
			(Number.isSafeInteger(row.newestEventAtMs) && Math.abs(row.newestEventAtMs) <= 8.64e15)) &&
		Number.isSafeInteger(row.eventsDatedAfterRead) &&
		row.eventsDatedAfterRead >= 0 &&
		Array.isArray(row.findings) &&
		row.findings.every((code) => typeof code === "string" && /^[a-z-]{1,80}$/.test(code)) &&
		(row.count === null ||
			(row.count !== undefined &&
				(row.count.kind === "exact" || row.count.kind === "atLeast") &&
				Number.isSafeInteger(row.count.count) &&
				row.count.count >= 0))
	);
};

async function fetchStreamsJson(path: string, signal: AbortSignal) {
	try {
		const response = await fetch(new URL(`./api/v0/streams${path}`, document.baseURI), {
			cache: "no-store",
			credentials: "omit",
			redirect: "error",
			referrerPolicy: "no-referrer",
			signal: AbortSignal.any([signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]),
		});
		if (!response.ok) return { status: response.status } as const;
		const body = await readBoundedJson(response, MAX_COORDINATOR_RESPONSE_BYTES);
		return body.ok && body.value !== null && typeof body.value === "object"
			? ({ status: 200, body: body.value as Record<string, unknown> } as const)
			: ({ status: 0 } as const);
	} catch {
		return { status: 0 } as const;
	}
}

export async function fetchCockpitStreams(signal: AbortSignal): Promise<CockpitStreams | null> {
	const { body } = await fetchStreamsJson("", signal);
	if (body?.schemaVersion !== "endo.cockpit-streams.v0" || !Number.isSafeInteger(body.readAtMs)) return null;
	if (body.mode === "unavailable")
		return body.reason === "format-barrier-broken" ||
			body.reason === "initialising" ||
			body.reason === "barrier-changed-during-read"
			? (body as unknown as CockpitStreams)
			: null;
	return (body.mode === "legacy" || body.mode === "per-attachment") &&
		typeof body.discoveryComplete === "boolean" &&
		Array.isArray(body.streams) &&
		body.streams.every(streamStanding) &&
		new Set(body.streams.map(({ key }) => key)).size === body.streams.length
		? (body as unknown as CockpitStreams)
		: null;
}

export async function fetchCockpitStreamPage(
	key: CockpitStreamKey,
	signal: AbortSignal,
	cursor?: string,
	handoff?: CockpitStreamHandoffPosition,
) {
	const cursorPattern = /^e1-(0|[1-9][0-9]{0,15})-[a-f0-9]{64}$/;
	if (
		!streamKey(key) ||
		(cursor !== undefined && !cursorPattern.test(cursor)) ||
		(handoff !== undefined && (cursor !== undefined || !isEndoCockpitPublicIdV0(handoff.session, "session")))
	)
		return { status: 0, page: null };
	const query = new URLSearchParams({ limit: "100" });
	if (cursor !== undefined) query.set("cursor", cursor);
	if (handoff !== undefined) {
		query.set("session", handoff.session);
		if (handoff.firstStorageSequence !== undefined)
			query.set("firstStorageSequence", String(handoff.firstStorageSequence));
	}
	const { status, body } = await fetchStreamsJson(`/${key}/snapshot?${query}`, signal);
	if (body?.schemaVersion !== "endo.cockpit-stream-page.v0" || !streamStanding(body.stream) || body.stream.key !== key)
		return { status, page: null };
	const checked = classifyReply(200, null, "application/json; charset=utf-8", JSON.stringify(body.record));
	const next = body.nextCursor;
	if (
		checked.kind !== "snapshot" ||
		(next !== null && (typeof next !== "string" || !cursorPattern.test(next))) ||
		(handoff !== undefined &&
			(checked.snapshot.timeline.entries[0]?.sessionId !== handoff.session ||
				(handoff.firstStorageSequence !== undefined &&
					checked.snapshot.timeline.entries[0]?.storageSequence !== handoff.firstStorageSequence))) ||
		(key !== "legacy" &&
			(checked.snapshot.runtimes.length !== 1 ||
				checked.snapshot.runtimes[0]?.identity.source.attachment !== key.slice(11)))
	)
		return { status: 0, page: null };
	return { status, page: { stream: body.stream, snapshot: checked.snapshot, next } };
}

async function readBoundedJson(
	response: Response,
	limit: number,
): Promise<{ ok: true; value: unknown } | { ok: false }> {
	const header = response.headers.get("content-length");
	if (header !== null && /^\d+$/.test(header.trim()) && Number(header.trim()) > limit) {
		await response.body?.cancel().catch(() => {});
		return { ok: false };
	}
	const reader = response.body?.getReader();
	let bytes: Uint8Array;
	if (reader === undefined) {
		const buffer = await response.arrayBuffer();
		if (buffer.byteLength > limit) return { ok: false };
		bytes = new Uint8Array(buffer);
	} else {
		const chunks: Uint8Array[] = [];
		let total = 0;
		for (;;) {
			const { done, value } = await reader.read();
			if (done) break;
			total += value.byteLength;
			if (total > limit) {
				await reader.cancel().catch(() => {});
				return { ok: false };
			}
			chunks.push(value);
		}
		bytes = new Uint8Array(total);
		let offset = 0;
		for (const chunk of chunks) {
			bytes.set(chunk, offset);
			offset += chunk.byteLength;
		}
	}
	return { ok: true, value: JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)) };
}

export async function fetchCoordinator(grant: string, cancel: AbortSignal, streams = false): Promise<CoordinatorReply> {
	const timeout = AbortSignal.timeout(60_000);
	try {
		const url = streams
			? new URL("./api/v0/workbench/workspace/coordinator/v1", document.baseURI)
			: new URL("./api/v0/workbench/workspace/coordinator", document.baseURI);
		const response = await fetch(url, {
			method: "GET",
			credentials: "omit",
			referrerPolicy: "no-referrer",
			redirect: "error",
			cache: "no-store",
			headers: { "X-Endo-Grant": grant },
			signal: AbortSignal.any([cancel, timeout]),
		});
		if (response.status === 401) return { kind: "failure", problem: "grant-required" };
		if (response.status === 403) return { kind: "failure", problem: "forbidden" };
		if (response.status === 404) return { kind: "failure", problem: "not-found" };
		if (response.status === 429) return { kind: "failure", problem: "too-many-requests" };
		if (response.status !== 200) return { kind: "failure", problem: "unavailable" };
		if (!/^application\/json(?:\s*;|$)/i.test(response.headers.get("content-type") ?? ""))
			return { kind: "failure", problem: "invalid" };
		try {
			const parsed = await readBoundedJson(response, MAX_COORDINATOR_RESPONSE_BYTES);
			if (!parsed.ok) return { kind: "failure", problem: "invalid" };
			const record = readCoordinatorStatus(parsed.value);
			return record === null ? { kind: "failure", problem: "invalid" } : { kind: "status", status: record };
		} catch {
			return { kind: "failure", problem: cancel.aborted ? "unreachable" : timeout.aborted ? "timeout" : "invalid" };
		}
	} catch {
		return { kind: "failure", problem: timeout.aborted ? "timeout" : "unreachable" };
	}
}

export async function fetchCoordinatorCoordination(
	grant: string,
	cancel: AbortSignal,
): Promise<CoordinatorCoordinationReply> {
	const timeout = AbortSignal.timeout(60_000);
	try {
		const response = await fetch(new URL("./api/v0/workbench/workspace/coordinator/coordination", document.baseURI), {
			method: "GET",
			credentials: "omit",
			referrerPolicy: "no-referrer",
			redirect: "error",
			cache: "no-store",
			headers: { "X-Endo-Grant": grant },
			signal: AbortSignal.any([cancel, timeout]),
		});
		if (response.status === 401) return { kind: "failure", problem: "grant-required" };
		if (response.status === 403) return { kind: "failure", problem: "forbidden" };
		if (response.status === 404) return { kind: "failure", problem: "not-found" };
		if (response.status === 429) return { kind: "failure", problem: "too-many-requests" };
		if (response.status !== 200) return { kind: "failure", problem: "unavailable" };
		if (!/^application\/json(?:\s*;|$)/i.test(response.headers.get("content-type") ?? ""))
			return { kind: "failure", problem: "invalid" };
		try {
			const parsed = await readBoundedJson(response, MAX_COORDINATOR_RESPONSE_BYTES);
			if (!parsed.ok) return { kind: "failure", problem: "invalid" };
			const record = readCoordinatorCoordination(parsed.value);
			return record === null
				? { kind: "failure", problem: "invalid" }
				: { kind: "coordination", coordination: record };
		} catch {
			return { kind: "failure", problem: cancel.aborted ? "unreachable" : timeout.aborted ? "timeout" : "invalid" };
		}
	} catch {
		return { kind: "failure", problem: timeout.aborted ? "timeout" : "unreachable" };
	}
}

export async function fetchCoordinatorOperations(
	grant: string,
	cancel: AbortSignal,
): Promise<CoordinatorOperationsReply> {
	const timeout = AbortSignal.timeout(60_000);
	try {
		const response = await fetch(new URL("./api/v0/workbench/workspace/coordinator/operations", document.baseURI), {
			method: "GET",
			credentials: "omit",
			referrerPolicy: "no-referrer",
			redirect: "error",
			cache: "no-store",
			headers: { "X-Endo-Grant": grant },
			signal: AbortSignal.any([cancel, timeout]),
		});
		if (response.status === 401) return { kind: "failure", problem: "grant-required" };
		if (response.status === 403) return { kind: "failure", problem: "forbidden" };
		if (response.status === 404) return { kind: "failure", problem: "not-found" };
		if (response.status === 429) return { kind: "failure", problem: "too-many-requests" };
		if (response.status !== 200) return { kind: "failure", problem: "unavailable" };
		if (!/^application\/json(?:\s*;|$)/i.test(response.headers.get("content-type") ?? ""))
			return { kind: "failure", problem: "invalid" };
		try {
			const parsed = await readBoundedJson(response, MAX_COORDINATOR_RESPONSE_BYTES);
			if (!parsed.ok) return { kind: "failure", problem: "invalid" };
			const record = readCoordinatorOperations(parsed.value);
			return record === null ? { kind: "failure", problem: "invalid" } : { kind: "operations", operations: record };
		} catch {
			return { kind: "failure", problem: cancel.aborted ? "unreachable" : timeout.aborted ? "timeout" : "invalid" };
		}
	} catch {
		return { kind: "failure", problem: timeout.aborted ? "timeout" : "unreachable" };
	}
}
