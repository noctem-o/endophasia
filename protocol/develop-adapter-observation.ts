// Controller-observed Git state around one governed adapter dispatch (REVIEW-PILOT-001A,
// docs/designs/review-pilot-001a-reviewer-evidence.md): what Git showed of the assignment's worktree at fixed points of
// `dispatchEndoAssignmentAttemptV0` (adapters/develop/assignment-dispatch.ts), recorded once per point and never rewritten
// (`<root>/develop/adapter-observations/<attemptId>.<point>.json`, storage/develop-adapter-observations.ts).
//
//   pre-transport    after the dispatch was committed (route claimed, authorisation written), before the harness write
//   post-transport   when the harness write returned or threw: the prompt may already be running
//   after-run        when the operator asked (`endo assign observe`): v0 has no automatic run-end point, so the run's end is never implied
//
// These are NOT the workbench's `before-send`/`after-run` observations (protocol/develop-observations.ts): those are bound to a workbench
// send's event ids, which an adapter dispatch does not have. Nothing here is written into develop/observations/, and no event id is made up.
//
// Six things are kept apart, and this record holds only two of them:
//   1. operator-declared intent    the assignment's accessIntent, copied here as `access.declared` (what was asked, not what held)
//   2. controller-observed state   `result`: what Git showed this process, at this point, of `directory`
//   3. OS-enforced restriction     `access.osEnforced`: in v0 the only value is `not-established`. No boundary that stops a write is
//                                  observed by this slice, so none can be recorded. A later schema may add a value; this one cannot.
//   4. harness-reported state      `access.harnessReported`: what the harness's own runtime said of its sandbox (Codex's effective
//                                  policy), sampled by this process. A report, not an enforcement this process observed.
//   5. agent-reported findings     never here (develop/coordination-reviews/, advisory only)
//   6. host receipts / acceptance  never here (develop/receipts/, the task's status)
//
// An observation is NOT authorship and NOT a boundary: two observations that read the same say nothing about what happened between them
// (a file written and removed, a commit made and reset, a write outside the worktree). Protocol imports only protocol.

import { ENDO_ATTEMPT_ID_PATTERN_V0 } from "./develop-attempts.ts";
import {
	ENDO_ACCESS_INTENTS_V0,
	ENDO_ASSIGNMENT_ID_PATTERN_V0,
	ENDO_CANDIDATE_ID_PATTERN_V0,
	ENDO_GIT_OID_PATTERN_V0,
	type EndoAccessIntentV0,
	isEndoCanonicalPathV0,
} from "./develop-coordination.ts";
import {
	ENDO_DEVELOP_OBSERVATION_LIMITS_V0,
	type EndoObservationResultV0,
	validateEndoObservationResultV0,
} from "./develop-observations.ts";
import { ENDO_TASK_ID_PATTERN_V0 } from "./develop-tasks.ts";
import { EndoInvalidRecordV0, endoFirstUnknownKeyV0 } from "./versioned.ts";

export const ENDO_DEVELOP_ADAPTER_OBSERVATION_SCHEMA_V0 = "endo.develop-adapter-observation.v0";
/** The same form as an advisory review's observation references (protocol/develop-coordination-reviews.ts). */
export const ENDO_ADAPTER_OBSERVATION_ID_PATTERN_V0 = /^endo\.obs\.[0-9a-f]{32}$/;

export const ENDO_ADAPTER_OBSERVATION_POINTS_V0 = ["pre-transport", "post-transport", "after-run"] as const;
export type EndoAdapterObservationPointV0 = (typeof ENDO_ADAPTER_OBSERVATION_POINTS_V0)[number];

export const ENDO_ADAPTER_OBSERVATION_TRIGGERS_V0 = [
	"dispatch-committed",
	"transport-returned",
	"transport-threw",
	// v0 records the after-run point only at the operator's command. A harness-reported turn end or a closing session is a later version's
	// trigger, added with the code that observes it: no record can claim one now.
	"operator-command",
] as const;
export type EndoAdapterObservationTriggerV0 = (typeof ENDO_ADAPTER_OBSERVATION_TRIGGERS_V0)[number];

/** `controller`: the dispatching terminal's own process. `operator-cli`: `endo assign observe`, a separate process the operator ran. */
export type EndoAdapterObservationRecorderV0 = "controller" | "operator-cli";

/**
 * What the harness's own runtime reported of its write boundary when this process sampled it:
 * - `read-only` / `writable`: the harness reported that (Codex's effective sandbox policy from `thread/start`).
 * - `not-reported`: the harness was asked and has nothing to report (Pi has no such report).
 * - `not-sampled`: this recorder holds no harness to ask (`endo assign observe` runs apart from the session).
 */
export const ENDO_ADAPTER_HARNESS_ACCESS_REPORTS_V0 = ["read-only", "writable", "not-reported", "not-sampled"] as const;
export type EndoAdapterHarnessAccessReportV0 = (typeof ENDO_ADAPTER_HARNESS_ACCESS_REPORTS_V0)[number];

/**
 * Where `access.harnessReported` came from (REVIEW-PILOT-001B, R02). `codex-thread-start`: Codex's effective policy as its `thread/start`
 * response gave it, cached by the adapter and re-read here; Codex was not asked again, and a later change to its policy is not seen.
 * `none`: there was no report to take. Absent on records made before 001B.
 */
export const ENDO_ADAPTER_HARNESS_REPORT_BASES_V0 = ["codex-thread-start", "none"] as const;
export type EndoAdapterHarnessReportBasisV0 = (typeof ENDO_ADAPTER_HARNESS_REPORT_BASES_V0)[number];

/**
 * Whether the session could accept a native escalation, as the session reported it when this record was made (REVIEW-PILOT-001B). A
 * report of the session's own fixed mode, not an observation that Codex obeyed it. Absent on records made before 001B.
 */
export const ENDO_ADAPTER_NATIVE_ESCALATION_REPORTS_V0 = [
	"refused-for-session",
	"operator-decided",
	"not-reported",
	"not-sampled",
] as const;
export type EndoAdapterNativeEscalationReportV0 = (typeof ENDO_ADAPTER_NATIVE_ESCALATION_REPORTS_V0)[number];

/**
 * What became of the Git processes this observation started (REVIEW-PILOT-001B). `settled`: the read finished. `stopped-and-reaped`: it
 * was cut short and every Git process it started directly had exited before the record was made. `not-confirmed`: it was cut short and
 * that could not be confirmed. `not-run`: no Git was started. Processes a Git process starts itself (a submodule's) are never covered.
 * Absent on records made before 001B.
 */
export const ENDO_ADAPTER_GIT_SETTLEMENTS_V0 = ["settled", "stopped-and-reaped", "not-confirmed", "not-run"] as const;
export type EndoAdapterGitSettlementV0 = (typeof ENDO_ADAPTER_GIT_SETTLEMENTS_V0)[number];

/** The only value v0 admits: no operating-system boundary that stops writes was observed. Not "absent": unknown is not none. */
export const ENDO_ADAPTER_OS_ENFORCEMENT_V0 = ["not-established"] as const;
export type EndoAdapterOsEnforcementV0 = (typeof ENDO_ADAPTER_OS_ENFORCEMENT_V0)[number];

/** Which triggers each point admits, and who records them. */
export const ENDO_ADAPTER_OBSERVATION_SHAPES_V0: Readonly<
	Record<
		EndoAdapterObservationPointV0,
		Readonly<Partial<Record<EndoAdapterObservationTriggerV0, EndoAdapterObservationRecorderV0>>>
	>
> = Object.freeze({
	"pre-transport": Object.freeze({ "dispatch-committed": "controller" }),
	"post-transport": Object.freeze({ "transport-returned": "controller", "transport-threw": "controller" }),
	"after-run": Object.freeze({ "operator-command": "operator-cli" }),
});

/** The candidate the assignment pinned for review, as the coordination file named it when this observation was recorded. */
export type EndoAdapterObservationTargetV0 =
	| {
			kind: "git-commit";
			taskId: string;
			candidateId: string;
			commonDir: string;
			commitSha: string;
			treeSha: string;
	  }
	| { kind: "protected-candidate"; taskId: string; candidateId: string };

/** `<root>/develop/adapter-observations/<attemptId>.<point>.json`: write-once. */
export interface EndoDevelopAdapterObservationV0 {
	schemaVersion: typeof ENDO_DEVELOP_ADAPTER_OBSERVATION_SCHEMA_V0;
	/** `endo.obs.<32 hex>`: the id an advisory review's `checkout.preObservationId` / `postObservationId` names. */
	id: string;
	attemptId: string;
	/** The adapter authorisation this observation was made for (`<attemptId>.authorized.json` names the same). */
	authorizationId: string;
	proposalDigest: string;
	assignmentId: string;
	assignmentRevision: number;
	point: EndoAdapterObservationPointV0;
	trigger: EndoAdapterObservationTriggerV0;
	recordedBy: EndoAdapterObservationRecorderV0;
	/** The canonical directory Git was asked to observe: the authorised worktree path. Git's answer for it is `result`. */
	directory: string;
	/** The repository the worktree was verified to belong to before the dispatch, or null when none was established then. */
	expectedCommonDir: string | null;
	target: EndoAdapterObservationTargetV0 | null;
	access: {
		declared: EndoAccessIntentV0;
		harnessReported: EndoAdapterHarnessAccessReportV0;
		osEnforced: EndoAdapterOsEnforcementV0;
		harnessReportBasis?: EndoAdapterHarnessReportBasisV0;
		nativeEscalation?: EndoAdapterNativeEscalationReportV0;
	};
	observer: { tool: "endo"; version: string };
	startedAtMs: number;
	endedAtMs: number;
	result: EndoObservationResultV0;
	git?: EndoAdapterGitSettlementV0;
}

/** One record file: an observation's own bound plus the record's fixed fields. */
export const ENDO_DEVELOP_ADAPTER_OBSERVATION_MAX_BYTES_V0 =
	ENDO_DEVELOP_OBSERVATION_LIMITS_V0.maxFileRecordBytes + 16 * 1024;

// ---- validation ---------------------------------------------------------------------------------------------------------------------

const bad = (what: string): never => {
	throw new EndoInvalidRecordV0(what);
};
const closed = (
	v: unknown,
	keys: readonly string[],
	what: string,
	/** Members that may be absent (REVIEW-PILOT-001B additions; records made before them lack them). */
	optional: readonly string[] = [],
): Record<string, unknown> => {
	if (
		typeof v !== "object" ||
		v === null ||
		Array.isArray(v) ||
		(Object.getPrototypeOf(v) !== Object.prototype && Object.getPrototypeOf(v) !== null)
	)
		return bad(`${what} is not an object`);
	if (endoFirstUnknownKeyV0(v, [...keys, ...optional]) !== undefined) return bad(`${what} has an unknown member`);
	for (const key of keys) if (!Object.hasOwn(v, key)) return bad(`${what} lacks ${key}`);
	return v as Record<string, unknown>;
};
const matching = (v: unknown, pattern: RegExp, what: string): string =>
	typeof v === "string" && pattern.test(v) ? v : bad(`${what} is not well formed`);
const oneOf = <T extends string>(v: unknown, values: readonly T[], what: string): T =>
	typeof v === "string" && (values as readonly string[]).includes(v) ? (v as T) : bad(`${what} is not known`);
const stamp = (v: unknown, what: string): number =>
	typeof v === "number" && Number.isSafeInteger(v) && v >= 0 && v <= 8.64e15 ? v : bad(`${what} is not a time`);
const canonical = (v: unknown, what: string): string =>
	isEndoCanonicalPathV0(v) ? v : bad(`${what} is not a canonical path`);
const HEX64 = /^[0-9a-f]{64}$/;
const SAFE_TOKEN = /^[\x21-\x7e]{1,256}$/;

function target(v: unknown): EndoAdapterObservationTargetV0 | null {
	if (v === null) return null;
	if (typeof v !== "object") return bad("target is not an object");
	const kind = oneOf(
		(v as Record<string, unknown>).kind,
		["git-commit", "protected-candidate"] as const,
		"target.kind",
	);
	if (kind === "protected-candidate") {
		const r = closed(v, ["kind", "taskId", "candidateId"], "target");
		return {
			kind,
			taskId: matching(r.taskId, ENDO_TASK_ID_PATTERN_V0, "target.taskId"),
			candidateId: matching(r.candidateId, ENDO_CANDIDATE_ID_PATTERN_V0, "target.candidateId"),
		};
	}
	const r = closed(v, ["kind", "taskId", "candidateId", "commonDir", "commitSha", "treeSha"], "target");
	const commitSha = matching(r.commitSha, ENDO_GIT_OID_PATTERN_V0, "target.commitSha");
	const treeSha = matching(r.treeSha, ENDO_GIT_OID_PATTERN_V0, "target.treeSha");
	if (commitSha.length !== treeSha.length) bad("target mixes object formats");
	return {
		kind,
		taskId: matching(r.taskId, ENDO_TASK_ID_PATTERN_V0, "target.taskId"),
		candidateId: matching(r.candidateId, ENDO_CANDIDATE_ID_PATTERN_V0, "target.candidateId"),
		commonDir: canonical(r.commonDir, "target.commonDir"),
		commitSha,
		treeSha,
	};
}

/**
 * An adapter dispatch observation, checked. `sha256` (hex of a UTF-8 string) re-derives the observed state's digest: callers pass
 * runtime/contracts/canonical-json.ts's `sha256HexV0`. A record claiming any operating-system enforcement is refused, as is a trigger its
 * point does not admit or a recorder that did not make it.
 */
export function validateEndoDevelopAdapterObservationV0(
	value: unknown,
	sha256: (text: string) => string,
): EndoDevelopAdapterObservationV0 {
	const r = closed(
		value,
		[
			"schemaVersion",
			"id",
			"attemptId",
			"authorizationId",
			"proposalDigest",
			"assignmentId",
			"assignmentRevision",
			"point",
			"trigger",
			"recordedBy",
			"directory",
			"expectedCommonDir",
			"target",
			"access",
			"observer",
			"startedAtMs",
			"endedAtMs",
			"result",
		],
		"adapter observation",
		["git"],
	);
	if (r.schemaVersion !== ENDO_DEVELOP_ADAPTER_OBSERVATION_SCHEMA_V0) bad("schemaVersion is not known");
	const point = oneOf(r.point, ENDO_ADAPTER_OBSERVATION_POINTS_V0, "point");
	const trigger = oneOf(r.trigger, ENDO_ADAPTER_OBSERVATION_TRIGGERS_V0, "trigger");
	const recorder = ENDO_ADAPTER_OBSERVATION_SHAPES_V0[point][trigger];
	if (recorder === undefined) bad(`trigger ${trigger} is not admitted at ${point}`);
	if (r.recordedBy !== recorder) bad(`recordedBy is not ${recorder}`);
	const access = closed(r.access, ["declared", "harnessReported", "osEnforced"], "access", [
		"harnessReportBasis",
		"nativeEscalation",
	]);
	const harnessReported = oneOf(
		access.harnessReported,
		ENDO_ADAPTER_HARNESS_ACCESS_REPORTS_V0,
		"access.harnessReported",
	);
	// A process that holds no harness cannot have sampled one; a controller that holds one never records "not-sampled".
	if ((recorder === "operator-cli") !== (harnessReported === "not-sampled"))
		bad("access.harnessReported does not match its recorder");
	// REVIEW-PILOT-001B: the same rule for the session's escalation mode and the report's basis.
	if (
		access.nativeEscalation !== undefined &&
		(recorder === "operator-cli") !== (access.nativeEscalation === "not-sampled")
	)
		bad("access.nativeEscalation does not match its recorder");
	if (recorder === "operator-cli" && access.harnessReportBasis !== undefined && access.harnessReportBasis !== "none")
		bad("access.harnessReportBasis does not match its recorder");
	const observer = closed(r.observer, ["tool", "version"], "observer");
	if (observer.tool !== "endo") bad("observer.tool is not endo");
	const startedAtMs = stamp(r.startedAtMs, "startedAtMs");
	const endedAtMs = stamp(r.endedAtMs, "endedAtMs");
	if (endedAtMs < startedAtMs) bad("endedAtMs is before startedAtMs");
	const assignmentRevision = r.assignmentRevision;
	if (typeof assignmentRevision !== "number" || !Number.isSafeInteger(assignmentRevision) || assignmentRevision < 1)
		bad("assignmentRevision is not a revision");
	return {
		schemaVersion: ENDO_DEVELOP_ADAPTER_OBSERVATION_SCHEMA_V0,
		id: matching(r.id, ENDO_ADAPTER_OBSERVATION_ID_PATTERN_V0, "id"),
		attemptId: matching(r.attemptId, ENDO_ATTEMPT_ID_PATTERN_V0, "attemptId"),
		authorizationId: matching(r.authorizationId, SAFE_TOKEN, "authorizationId"),
		proposalDigest: matching(r.proposalDigest, HEX64, "proposalDigest"),
		assignmentId: matching(r.assignmentId, ENDO_ASSIGNMENT_ID_PATTERN_V0, "assignmentId"),
		assignmentRevision: assignmentRevision as number,
		point,
		trigger,
		recordedBy: recorder as EndoAdapterObservationRecorderV0,
		directory: canonical(r.directory, "directory"),
		expectedCommonDir: r.expectedCommonDir === null ? null : canonical(r.expectedCommonDir, "expectedCommonDir"),
		target: target(r.target),
		access: {
			declared: oneOf(access.declared, ENDO_ACCESS_INTENTS_V0, "access.declared"),
			harnessReported,
			osEnforced: oneOf(access.osEnforced, ENDO_ADAPTER_OS_ENFORCEMENT_V0, "access.osEnforced"),
			...(access.harnessReportBasis === undefined
				? {}
				: {
						harnessReportBasis: oneOf(
							access.harnessReportBasis,
							ENDO_ADAPTER_HARNESS_REPORT_BASES_V0,
							"access.harnessReportBasis",
						),
					}),
			...(access.nativeEscalation === undefined
				? {}
				: {
						nativeEscalation: oneOf(
							access.nativeEscalation,
							ENDO_ADAPTER_NATIVE_ESCALATION_REPORTS_V0,
							"access.nativeEscalation",
						),
					}),
		},
		observer: { tool: "endo", version: matching(observer.version, /^[0-9A-Za-z.+-]{1,64}$/, "observer.version") },
		startedAtMs,
		endedAtMs,
		result: validateEndoObservationResultV0(r.result, sha256),
		...(r.git === undefined ? {} : { git: oneOf(r.git, ENDO_ADAPTER_GIT_SETTLEMENTS_V0, "git") }),
	};
}
