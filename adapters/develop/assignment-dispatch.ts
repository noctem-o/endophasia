// Harness-neutral governed assignment-attempt dispatcher (E2-A & E2-B, docs/designs/coordinator-assignment.md §6.2–§6.3).
//
// Connects operator-confirmed assignments in `develop/coordination.json` to governed execution across ANY admitted
// live harness implementing `EndoDevelopLiveAdapterV0` (Pi and Codex), without introducing a competing execution
// abstraction or separate reservation domain:
// - Shares `<root>/develop/attempt-routes/<attemptId>.route.json` (`route: "adapter-live"`) with Pi workbench and
//   protected attempts.
// - Linearises final assignment/task/dependency/worktree/hazard checks + `.route.json` claim + write-once
//   `develop/adapter-authorizations/<attemptId>.authorized.json` + `assignment.dispatchedAttemptIds` inside
//   `<root>/develop/coordination.lock.<n>` and releases the lock BEFORE harness transport I/O.
// - Preserves Strict-only Codex enforcement (`session-grant` refused for Codex), Pi Everyday boundaries, native
//   approval separation inside the adapter, honest unsupported operation refusals, and conservative recovery
//   (zero automatic retries on partial commit, pre-transport abort, or unknown transport outcome).

import { randomBytes } from "node:crypto";
import { realpathSync } from "node:fs";
import type { EndoCandidateIdentityReadingV0 } from "../../protocol/coordinator-coordination.ts";
import {
	type EndoAdapterAuthorityMechanismV0,
	type EndoDevelopAnsweredDispatchOutcomeV0,
	type EndoDevelopAuthorityProofV0,
	type EndoDevelopOperationRequestV0,
	endoAdapterSessionKeyV0,
} from "../../protocol/develop-adapter.ts";
import {
	ENDO_DEVELOP_ADAPTER_ABORT_SCHEMA_V0,
	ENDO_DEVELOP_ADAPTER_AUTHORIZATION_SCHEMA_V0,
	ENDO_DEVELOP_ADAPTER_OUTCOME_SCHEMA_V0,
	type EndoAdapterAbortObservedStateV0,
	type EndoDevelopAdapterAbortV0,
	type EndoDevelopAdapterAuthorizationV0,
	type EndoDevelopAdapterOutcomeV0,
} from "../../protocol/develop-adapter-authorization.ts";
import type {
	EndoAdapterHarnessReportBasisV0,
	EndoDevelopAdapterObservationV0,
} from "../../protocol/develop-adapter-observation.ts";
import {
	ENDO_ATTEMPT_ID_PATTERN_V0,
	endoDevelopTaskWordsChangedV0,
	renderEndoDevelopBriefV0,
} from "../../protocol/develop-attempts.ts";
import { ENDO_ASSIGNMENT_ID_PATTERN_V0 } from "../../protocol/develop-coordination.ts";
import { canonicalEndoJsonV0, sha256HexV0 } from "../../runtime/contracts/canonical-json.ts";
import {
	type EndoDevelopAdmissionOptionsV0,
	type EndoDevelopLiveAdapterV0,
	endoDevelopOperationPayloadDigestV0,
} from "../../runtime/contracts/develop-adapter.ts";
import { endoBriefSha256V0 } from "../../runtime/contracts/develop-attempt-execution.ts";
import { DevelopAdapterAuthorizationsStoreV0 } from "../../storage/develop-adapter-authorizations.ts";
import { DevelopAttemptsStoreV0, endoAttemptProblemsOfV0 } from "../../storage/develop-attempts.ts";
import {
	DevelopCoordinationStoreV0,
	type EndoDevelopCoordinationStoreOptionsV0,
	endoRevalidateCommittedDispatchV0,
} from "../../storage/develop-coordination.ts";
import { DevelopTasksStoreV0 } from "../../storage/develop-tasks.ts";
import { endoApprovalPhraseV0 } from "./approval-phrase.ts";
import { DevelopCoordinationGitV0 } from "./coordination.ts";
import {
	type EndoDispatchObserverV0,
	endoAdapterObservationTargetRelationV0,
	endoAdapterRecordReferenceV0,
	endoHarnessAccessReportV0,
	recordEndoAdapterObservationV0,
} from "./dispatch-observations.ts";

export interface EndoAssignmentDispatchPlanV0 {
	readonly assignmentId: string;
	readonly assignmentRevision: number;
	readonly projectId: string;
	readonly taskId: string;
	readonly taskRevision: number;
	readonly attemptId: string;
	readonly brief: string;
	readonly briefSha256: string;
	readonly proposalDigest: string;
	readonly harnessFamily: "pi" | "codex";
	readonly source: "pi-live" | "codex-live";
	readonly controlPath: "pi-workbench-broker" | "codex-live-controller";
	readonly sessionKey: string;
	readonly attachmentId: string;
	readonly launchId: string;
	readonly instanceId: string;
	readonly runtimeFingerprintId: string;
	readonly worktreePath: string;
	readonly verifiedWorktree?: { commonDir: string; gitDir: string | null };
	readonly verifiedCandidates: ReadonlyMap<string, EndoCandidateIdentityReadingV0>;
	readonly request: EndoDevelopOperationRequestV0;
	readonly payloadDigest: string;
	readonly requiredPhrase: string;
	/**
	 * What bounds this session's writes for this assignment, as observed before the operator is asked (ENDOPHASIA-DISPATCH-001):
	 * - `read-write`: the assignment intends writes.
	 * - `read-only-observed`: the session's own runtime reports a read-only sandbox (Codex `--sandbox read-only`).
	 * - `read-only-not-enforceable`: the harness has no read-only boundary to observe (Pi), so read-only is recorded intent only.
	 */
	readonly accessEnforcement: "read-write" | "read-only-observed" | "read-only-not-enforceable";
}

/**
 * What a session's own runtime observes about its write boundary: `true` an observed read-only sandbox, `false` an observed writable
 * one, `null` nothing observable. A harness that has no such observation passes no observer at all.
 */
export type EndoAssignmentReadOnlyObserverV0 = () => boolean | null;

/**
 * Whether a session can ever accept a native escalation (REVIEW-PILOT-001B), as the session reports it: `refused-for-session` a session
 * that refuses every native escalation for its whole life (`endo codex --reviewer`); `operator-decided` one whose operator may accept a
 * command or file request once; `null` nothing reported.
 */
export type EndoAssignmentNativeEscalationObserverV0 = () => "refused-for-session" | "operator-decided" | null;

/** The session's escalation mode in the observation record's vocabulary, sampled once. A throw or no observer is `not-reported`. */
export function endoNativeEscalationReportV0(
	observe: EndoAssignmentNativeEscalationObserverV0 | undefined,
): "refused-for-session" | "operator-decided" | "not-reported" {
	try {
		return observe?.() ?? "not-reported";
	} catch {
		return "not-reported";
	}
}

/**
 * A read-only assignment on a harness with native escalation (Codex) is sent only into a session that refuses it for its whole life.
 * Null when that holds or does not apply; otherwise why not.
 */
export function endoNativeEscalationProblemV0(
	accessIntent: string,
	family: string,
	observe: EndoAssignmentNativeEscalationObserverV0 | undefined,
): string | null {
	if (accessIntent !== "read-only-intended" || family !== "codex") return null;
	let seen: ReturnType<EndoAssignmentNativeEscalationObserverV0>;
	try {
		seen = observe?.() ?? null;
	} catch {
		seen = null;
	}
	if (seen === "refused-for-session") return null;
	return seen === "operator-decided"
		? "the assignment is read-only, and this Codex session lets the operator accept a native command or file escalation; dispatch read-only work from a reviewer session (endo codex session --workbench --reviewer --sandbox read-only, or endo develop --harness codex --reviewer --sandbox read-only)"
		: "the assignment is read-only, and this Codex session does not report that it refuses native escalation";
}

export type EndoAssignmentDispatchPlanResultV0 =
	| { ok: true; plan: EndoAssignmentDispatchPlanV0 }
	| {
			ok: false;
			code:
				| "bad-request"
				| "not-found"
				| "unreadable"
				| "tasks-unreadable"
				| "attempts-unreadable"
				| "assignment-not-active"
				| "attempt-not-linked"
				| "cross-project"
				| "task-done"
				| "task-words-changed"
				| "stale-revision"
				| "worktree-not-registered"
				| "session-binding-stale"
				| "already-authorized"
				| "admission-refused"
				| "target-candidate-mismatch"
				| "harness-mismatch"
				| "access-not-enforced"
				| "native-escalation-open";
			admissionCode?: string;
			detail: string;
	  };

export type EndoAssignmentDispatchApprovalV0 =
	| {
			readonly approved: true;
			readonly mechanism: EndoAdapterAuthorityMechanismV0;
			readonly sessionGrantId?: string | null;
			readonly via?: "controlling-terminal" | "workbench-terminal";
	  }
	| { readonly approved: false; readonly reason: string };

export type EndoAssignmentDispatchOutcomeV0 =
	| {
			readonly status: "accepted" | "refused" | "unknown";
			readonly stage: "transport";
			readonly attemptId: string;
			readonly assignmentId: string;
			readonly authorization: EndoDevelopAdapterAuthorizationV0;
			readonly transportOutcome: EndoDevelopAnsweredDispatchOutcomeV0;
			readonly outcomeRecord: EndoDevelopAdapterOutcomeV0 | null;
			readonly routeClaimed: true;
			readonly observations: EndoDispatchObservationsReportV0;
	  }
	| {
			readonly status: "aborted-before-transport";
			readonly attemptId: string;
			readonly assignmentId: string;
			readonly authorization: EndoDevelopAdapterAuthorizationV0;
			readonly abortRecord: EndoDevelopAdapterAbortV0 | null;
			readonly observedAssignmentState: EndoAdapterAbortObservedStateV0;
			readonly hazardCleared: boolean;
			readonly routeClaimed: true;
			readonly observations: EndoDispatchObservationsReportV0;
	  }
	| {
			readonly status: "declined";
			readonly attemptId: string;
			readonly assignmentId: string;
			readonly reason: string;
			readonly routeClaimed: false;
	  }
	| {
			readonly status: "refused";
			readonly stage: "plan" | "commit" | "authority";
			readonly attemptId: string;
			readonly assignmentId: string;
			readonly code: string;
			readonly admissionCode?: string;
			readonly detail: string;
			readonly routeClaimed: boolean;
			readonly authorizationWritten: boolean;
	  };

/**
 * What became of the controller's Git observations of this dispatch (REVIEW-PILOT-001A): `created` recorded now; `exists` an earlier
 * record of that point is kept; `unsafe-path`/`failed` not recorded; `not-configured` no observer was given; `not-reached` the dispatch
 * ended before that point (for pre-transport: the assignment was already revoked, changed or unreadable, and Git was not run). Only
 * `created` and `exists` are records.
 */
export interface EndoDispatchObservationsReportV0 {
	readonly preTransport: "created" | "exists" | "unsafe-path" | "failed" | "not-configured" | "not-reached";
	readonly postTransport: "created" | "exists" | "unsafe-path" | "failed" | "not-configured" | "not-reached";
	/** The ids of the records written now, for a caller that reports them. */
	readonly ids: { readonly preTransport: string | null; readonly postTransport: string | null };
}

/**
 * What the pre-transport observation leaves of the authority window for the send (REVIEW-PILOT-001A): the observation waits at most until
 * this long before the authority expires, so a slow Git read is recorded as `timed-out` instead of expiring an already-committed dispatch.
 */
export const ENDO_PRE_TRANSPORT_SEND_MARGIN_MS_V0 = 5_000;

export interface EndoAssignmentDispatchOptionsV0 {
	readonly root: string;
	readonly assignmentId: string;
	readonly attemptId: string;
	readonly adapter: EndoDevelopLiveAdapterV0;
	/** Optional override operation (defaults to `{ kind: "prompt", message: brief }`). Useful for testing unsupported ops. */
	readonly buildRequest?: (brief: string) => EndoDevelopOperationRequestV0;
	readonly approve: (plan: EndoAssignmentDispatchPlanV0) => Promise<EndoAssignmentDispatchApprovalV0>;
	/** This session's own read-only observation, required for a read-only-intended assignment on a harness that can run read-only. */
	readonly observeReadOnly?: EndoAssignmentReadOnlyObserverV0;
	/**
	 * This session's native escalation mode (REVIEW-PILOT-001B), required to be `refused-for-session` for a read-only-intended assignment
	 * on Codex: checked when planning, after approval, and immediately before the send.
	 */
	readonly observeNativeEscalation?: EndoAssignmentNativeEscalationObserverV0;
	/** Where `observeReadOnly`'s answer comes from, written beside it in each observation record (R02). Default `none`. */
	readonly harnessReportBasis?: EndoAdapterHarnessReportBasisV0;
	readonly admissionOptions?: Omit<EndoDevelopAdmissionOptionsV0, "nowMs">;
	readonly coordinationOptions?: EndoDevelopCoordinationStoreOptionsV0;
	readonly git?: DevelopCoordinationGitV0;
	readonly approvalTtlMs?: number;
	readonly now?: () => number;
	/**
	 * The controller's Git observer (REVIEW-PILOT-001A). When given, the worktree is observed and recorded once after the dispatch is
	 * committed and before the harness write (`pre-transport`), and once after that write returned or threw (`post-transport`). The
	 * observations never gate the dispatch: they record what Git showed, and the evidence reading reports a mismatch.
	 */
	readonly observe?: EndoDispatchObserverV0;
	/** Test hook: runs AFTER `coordination.lock.<n>` release and BEFORE the pre-transport revocation check & harness write (window W2). */
	readonly beforeTransportWrite?: () => void | Promise<void>;
	/** Whether to attempt conservative hazard clearing after a clean pre-transport abort. Default: true. */
	readonly attemptHazardClearOnPreTransportAbort?: boolean;
}

const real = (p: string): string | null => {
	try {
		return realpathSync(p);
	} catch {
		return null;
	}
};

/**
 * A read-only assignment that targets a candidate (a reviewer) is dispatched only into a clean worktree whose HEAD is exactly that
 * candidate's commit, in the candidate's repository (ENDOPHASIA-DISPATCH-001). This is an observation at the moment of the check,
 * not an enforcement: nothing here stops a later change to the worktree, and the read-only intent is not a filesystem boundary.
 * Returns null when there is nothing to check or the check holds; otherwise the refusal detail.
 */
async function targetCandidateProblemV0(
	file: { taskCandidates: readonly { taskId: string; projectId: string; candidates: readonly unknown[] }[] },
	assignment: {
		projectId: string;
		targetCandidate: { taskId: string; candidateId: string } | null;
		workspace: { worktreePath: string; accessIntent: string };
	},
	git: DevelopCoordinationGitV0,
): Promise<string | null> {
	if (assignment.targetCandidate === null || assignment.workspace.accessIntent !== "read-only-intended") return null;
	const target = assignment.targetCandidate;
	const entry = file.taskCandidates.find((t) => t.projectId === assignment.projectId && t.taskId === target.taskId);
	const candidate = entry?.candidates.find(
		(c) => (c as { candidateId?: string }).candidateId === target.candidateId,
	) as { kind?: string; commitSha?: string; commonDir?: string } | undefined;
	if (candidate === undefined) return `target candidate ${target.candidateId} is not declared`;
	if (candidate.kind !== "git-commit" || candidate.commitSha === undefined)
		return `target candidate ${target.candidateId} is not a Git commit whose checkout can be observed`;
	const here = await git.workspace(assignment.workspace.worktreePath);
	if (here === null) return "the assignment's worktree could not be observed with Git";
	if (here.commonDir !== candidate.commonDir) return "the assignment's worktree is not in the candidate's repository";
	if (here.commit !== candidate.commitSha)
		return `the assignment's worktree HEAD (${here.commit}) is not the target candidate's commit (${candidate.commitSha})`;
	if (!here.clean)
		return "the assignment's worktree has uncommitted changes; a read-only participant reviews a clean candidate";
	return null;
}

export function computeEndoAssignmentProposalDigestV0(fields: {
	attemptId: string;
	briefSha256: string;
	projectId: string;
	taskId: string;
	taskRevision: number;
	assignmentId: string;
	assignmentRevision: number;
	harnessFamily: string;
	source: string;
	controlPath: string;
	sessionKey: string;
	attachmentId: string;
	launchId: string;
	instanceId: string;
	runtimeFingerprintId: string;
	worktreePath: string;
	operationKind: string;
	payloadDigest: string;
}): string {
	return sha256HexV0(canonicalEndoJsonV0(fields as never));
}

/**
 * Preflight plan for an assignment-linked attempt dispatch (read-only, runs outside `coordination.lock.<n>`).
 * Re-validates worktree registration (including sibling worktree identity & symlink/pointer safety), prerequisite
 * candidate identities, live adapter session/instance binding, and adapter admission before asking the operator.
 */
export async function planEndoAssignmentDispatchV0(args: {
	root: string;
	assignmentId: string;
	attemptId: string;
	adapter: EndoDevelopLiveAdapterV0;
	buildRequest?: (brief: string) => EndoDevelopOperationRequestV0;
	admissionOptions?: Omit<EndoDevelopAdmissionOptionsV0, "nowMs">;
	git?: DevelopCoordinationGitV0;
	now?: () => number;
	observeReadOnly?: EndoAssignmentReadOnlyObserverV0;
	observeNativeEscalation?: EndoAssignmentNativeEscalationObserverV0;
}): Promise<EndoAssignmentDispatchPlanResultV0> {
	const refuse = (
		code: Extract<EndoAssignmentDispatchPlanResultV0, { ok: false }>["code"],
		detail: string,
		admissionCode?: string,
	): EndoAssignmentDispatchPlanResultV0 => ({
		ok: false,
		code,
		detail,
		...(admissionCode === undefined ? {} : { admissionCode }),
	});
	const now = args.now ?? Date.now;
	const git = args.git ?? new DevelopCoordinationGitV0();

	if (!ENDO_ASSIGNMENT_ID_PATTERN_V0.test(args.assignmentId) || !ENDO_ATTEMPT_ID_PATTERN_V0.test(args.attemptId))
		return refuse("bad-request", "invalid assignmentId or attemptId");

	const coordRead = new DevelopCoordinationStoreV0(args.root).read();
	if (!coordRead.ok) return refuse("unreadable", `coordination store unreadable (${coordRead.reason})`);
	if (!coordRead.exists) return refuse("not-found", `assignment ${args.assignmentId}`);

	const assignment = coordRead.file.assignments.find((a) => a.assignmentId === args.assignmentId);
	if (assignment === undefined) return refuse("not-found", `assignment ${args.assignmentId}`);
	if (assignment.state !== "active")
		return refuse("assignment-not-active", `assignment ${args.assignmentId} is ${assignment.state}`);
	if (!assignment.attemptIds.includes(args.attemptId))
		return refuse("attempt-not-linked", `attempt ${args.attemptId} is not linked to ${args.assignmentId}`);

	const tasksRead = new DevelopTasksStoreV0(args.root).read();
	if (!tasksRead.ok) return refuse("tasks-unreadable", `tasks unreadable (${tasksRead.reason})`);
	const project = tasksRead.file.projects.find((p) => p.id === assignment.projectId);
	if (project === undefined) return refuse("not-found", `project ${assignment.projectId}`);
	const task = tasksRead.file.tasks.find((t) => t.id === assignment.taskId && t.projectId === assignment.projectId);
	if (task === undefined) return refuse("not-found", `task ${assignment.taskId}`);
	if (task.status === "done") return refuse("task-done", `task ${assignment.taskId} is done`);
	if (task.revision !== assignment.taskRevisionAtBind)
		return refuse(
			"stale-revision",
			`assignment is bound to task revision ${assignment.taskRevisionAtBind}, current is ${task.revision}`,
		);

	// Revalidate worktree OUTSIDE the lock (AT13/AT14).
	let verifiedWorktree: { commonDir: string; gitDir: string | null } | undefined;
	if (assignment.workspace.registration === "project-path") {
		const primaryReal = real(project.path);
		if (primaryReal === null || primaryReal !== assignment.workspace.worktreePath)
			return refuse("worktree-not-registered", "project primary worktree path does not match or is missing");
	} else if (assignment.workspace.registration === "registered-sibling") {
		const reg = (coordRead.file.registeredWorktrees ?? []).find(
			(w) => w.projectId === assignment.projectId && w.worktreePath === assignment.workspace.worktreePath,
		);
		if (reg === undefined)
			return refuse("worktree-not-registered", "sibling worktree is not registered in coordination.json");
		const reval = await git.revalidateRegisteredWorktree(project, reg);
		if (!reval.ok) return refuse("worktree-not-registered", reval.detail);
		verifiedWorktree = { commonDir: reval.worktree.commonDir, gitDir: reval.worktree.gitDir };
	} else {
		return refuse(
			"worktree-not-registered",
			"unregistered sibling worktrees are refused for governed execution; register with `endo worktree register`",
		);
	}

	const targetProblem = await targetCandidateProblemV0(coordRead.file, assignment, git);
	if (targetProblem !== null) return refuse("target-candidate-mismatch", targetProblem);

	const attemptsRead = new DevelopAttemptsStoreV0(args.root).read();
	if (!attemptsRead.ok) return refuse("attempts-unreadable", `attempts unreadable (${attemptsRead.reason})`);
	if (endoAttemptProblemsOfV0(attemptsRead.problems, args.attemptId).length > 0)
		return refuse("unreadable", `attempt ${args.attemptId} has unreadable records`);
	const entry = attemptsRead.entries.find((e) => e.attempt.id === args.attemptId);
	if (entry === undefined) return refuse("not-found", `attempt ${args.attemptId}`);
	if (entry.attempt.projectId !== assignment.projectId || entry.attempt.taskId !== assignment.taskId)
		return refuse("cross-project", "attempt does not belong to assignment's project/task");
	if (endoDevelopTaskWordsChangedV0(entry.attempt, task).length > 0)
		return refuse("task-words-changed", "task words changed since attempt preparation");

	// Re-verify candidate identities for prerequisite tasks OUTSIDE the lock.
	const verifiedCandidates = new Map<string, EndoCandidateIdentityReadingV0>();
	const prereqTaskIds = new Set(
		coordRead.file.dependencies
			.filter((d) => d.projectId === assignment.projectId && d.dependentTaskId === assignment.taskId)
			.map((d) => d.prerequisiteTaskId),
	);
	for (const tc of coordRead.file.taskCandidates) {
		if (tc.projectId !== assignment.projectId || !prereqTaskIds.has(tc.taskId)) continue;
		const current = tc.candidates.find((c) => c.candidateId === tc.currentCandidateId);
		if (current !== undefined) {
			verifiedCandidates.set(current.candidateId, await git.identity(args.root, current));
		}
	}

	// Inspect live adapter descriptor & snapshot (in-process live staleness check, AT11).
	const d = args.adapter.describe();
	const s = args.adapter.snapshot();
	const sessionKey = endoAdapterSessionKeyV0(d.session);
	if (
		(d.harness.family !== "pi" && d.harness.family !== "codex") ||
		(d.session.source !== "pi-live" && d.session.source !== "codex-live") ||
		(d.controlPath !== "pi-workbench-broker" && d.controlPath !== "codex-live-controller")
	)
		return refuse(
			"admission-refused",
			`adapter ${d.harness.family}/${d.session.source}/${d.controlPath} is not an admitted live production harness`,
			"control-path-mismatch",
		);
	if (sessionKey === null || s.sessionKey !== sessionKey)
		return refuse("session-binding-stale", "live adapter has no established session key", "cross-session-control");
	if (d.runtimeFingerprint.status !== "identified")
		return refuse("admission-refused", d.runtimeFingerprint.reason, "runtime-unidentified");

	// The assignment names the harness it is for; a session of another harness never sends it, bound or not (ENDOPHASIA-DISPATCH-001).
	// The participant cannot change without a new assignment revision, which the in-lock check pins, so this holds through commitment.
	const intended = assignment.participant.intendedHarnessFamily;
	if (intended !== null && intended !== "any" && intended !== d.harness.family)
		return refuse(
			"harness-mismatch",
			`assignment ${assignment.assignmentId} is for ${intended}; this session is ${d.harness.family}`,
		);

	// A read-only reviewer is sent only into a sandbox observed as read-only where the harness has one (Codex). Pi has no read-only
	// boundary: its read-only stays recorded intent, and the operator is told so in the question before approving.
	const accessEnforcement = readOnlyAccessV0(
		assignment.workspace.accessIntent,
		d.harness.family,
		args.observeReadOnly,
	);
	if (accessEnforcement.ok === false) return refuse("access-not-enforced", accessEnforcement.detail);
	// REVIEW-PILOT-001B: and only into a session that can never accept a native escalation.
	const escalation = endoNativeEscalationProblemV0(
		assignment.workspace.accessIntent,
		d.harness.family,
		args.observeNativeEscalation,
	);
	if (escalation !== null) return refuse("native-escalation-open", escalation);

	// Verify live adapter matches the assignment's declared session binding when present (AT11).
	if (assignment.session !== null) {
		if (
			assignment.session.source !== d.session.source ||
			assignment.session.sessionKey !== sessionKey ||
			assignment.session.attachmentId !== d.attachment.attachmentId
		) {
			return refuse(
				"session-binding-stale",
				`live adapter (${d.session.source} / ${sessionKey}) does not match assignment session (${assignment.session.source} / ${assignment.session.sessionKey})`,
				"cross-session-control",
			);
		}
		if (assignment.session.instanceId !== null && assignment.session.instanceId !== d.attachment.instanceId) {
			return refuse(
				"session-binding-stale",
				`live runtime instanceId (${d.attachment.instanceId}) differs from assignment binding (${assignment.session.instanceId})`,
				"stale-attachment",
			);
		}
		if (
			assignment.session.runtimeFingerprintId !== null &&
			assignment.session.runtimeFingerprintId !== d.runtimeFingerprint.fingerprintId
		) {
			return refuse(
				"session-binding-stale",
				`live runtime fingerprint (${d.runtimeFingerprint.fingerprintId}) differs from assignment binding (${assignment.session.runtimeFingerprintId})`,
				"capability-stale",
			);
		}
	}
	if (d.attachment.projectScope !== assignment.workspace.worktreePath) {
		return refuse(
			"admission-refused",
			`adapter projectScope (${d.attachment.projectScope ?? "null"}) does not match assignment worktree (${assignment.workspace.worktreePath})`,
			"project-scope-mismatch",
		);
	}

	const brief = renderEndoDevelopBriefV0(entry.attempt);
	const briefSha256 = endoBriefSha256V0(brief);
	const request: EndoDevelopOperationRequestV0 =
		args.buildRequest !== undefined ? args.buildRequest(brief) : { kind: "prompt", message: brief };
	let payloadDigest: string;
	try {
		payloadDigest = endoDevelopOperationPayloadDigestV0(request);
	} catch {
		return refuse("bad-request", "operation request could not be canonicalized");
	}

	// Probe admission gate BEFORE asking the operator (catches unsupported operations like Pi `queue` on Codex, AT21).
	const nowPre = now();
	const probeProof: EndoDevelopAuthorityProofV0 = {
		authorizationId: `endo.evidence.probe.${randomBytes(8).toString("hex")}`,
		operation: request.kind,
		source: d.session.source,
		sessionKey,
		attachmentId: d.attachment.attachmentId,
		launchId: d.attachment.launchId,
		instanceId: d.attachment.instanceId,
		controlPath: d.controlPath,
		projectScope: d.attachment.projectScope,
		payloadDigest,
		mechanism: "terminal-phrase",
		sessionGrantId: null,
		authorizedAtMs: nowPre,
		expiresAtMs: nowPre + 60_000,
	};
	const preAdmit = args.adapter.admitOperation(request, probeProof, {
		mode: "production",
		...args.admissionOptions,
		nowMs: nowPre,
	});
	if (!preAdmit.admitted) return refuse("admission-refused", preAdmit.reason, preAdmit.code);

	const proposalDigest = computeEndoAssignmentProposalDigestV0({
		attemptId: args.attemptId,
		briefSha256,
		projectId: assignment.projectId,
		taskId: assignment.taskId,
		taskRevision: task.revision,
		assignmentId: assignment.assignmentId,
		assignmentRevision: assignment.revision,
		harnessFamily: d.harness.family,
		source: d.session.source,
		controlPath: d.controlPath,
		sessionKey,
		attachmentId: d.attachment.attachmentId,
		launchId: d.attachment.launchId,
		instanceId: d.attachment.instanceId,
		runtimeFingerprintId: d.runtimeFingerprint.fingerprintId,
		worktreePath: assignment.workspace.worktreePath,
		operationKind: request.kind,
		payloadDigest,
	});

	return {
		ok: true,
		plan: {
			assignmentId: assignment.assignmentId,
			assignmentRevision: assignment.revision,
			projectId: assignment.projectId,
			taskId: assignment.taskId,
			taskRevision: task.revision,
			attemptId: args.attemptId,
			brief,
			briefSha256,
			proposalDigest,
			harnessFamily: d.harness.family,
			source: d.session.source,
			controlPath: d.controlPath,
			sessionKey,
			attachmentId: d.attachment.attachmentId,
			launchId: d.attachment.launchId,
			instanceId: d.attachment.instanceId,
			runtimeFingerprintId: d.runtimeFingerprint.fingerprintId,
			worktreePath: assignment.workspace.worktreePath,
			...(verifiedWorktree === undefined ? {} : { verifiedWorktree }),
			verifiedCandidates,
			request,
			payloadDigest,
			// A new random code for each plan (ENDOPHASIA-DISPATCH-001): never derived from the proposal digest, so it cannot be
			// computed in advance or carried from one asking to another. What is approved stays bound by proposalDigest and the
			// in-lock revision checks, not by this code.
			requiredPhrase: endoApprovalPhraseV0("attempt"),
			accessEnforcement: accessEnforcement.value,
		},
	};
}

function readOnlyAccessV0(
	accessIntent: string,
	family: string,
	observe: EndoAssignmentReadOnlyObserverV0 | undefined,
): { ok: true; value: EndoAssignmentDispatchPlanV0["accessEnforcement"] } | { ok: false; detail: string } {
	if (accessIntent !== "read-only-intended") return { ok: true, value: "read-write" };
	let observed: boolean | null;
	try {
		observed = observe?.() ?? null;
	} catch {
		observed = null;
	}
	if (observed === true) return { ok: true, value: "read-only-observed" };
	if (observed === false)
		return { ok: false, detail: "the assignment is read-only, but this session's sandbox is observed as writable" };
	if (family === "codex")
		return {
			ok: false,
			detail:
				"the assignment is read-only, and Codex can run read-only (--sandbox read-only), but no read-only sandbox was observed",
		};
	return { ok: true, value: "read-only-not-enforceable" };
}

/**
 * Full governed assignment-linked dispatch across any admitted `EndoDevelopLiveAdapterV0` (Codex or Pi).
 */
export async function dispatchEndoAssignmentAttemptV0(
	options: EndoAssignmentDispatchOptionsV0,
): Promise<EndoAssignmentDispatchOutcomeV0> {
	const now = options.now ?? Date.now;
	const ttlMs = options.approvalTtlMs ?? 60_000;

	const planned = await planEndoAssignmentDispatchV0({
		root: options.root,
		assignmentId: options.assignmentId,
		attemptId: options.attemptId,
		adapter: options.adapter,
		...(options.buildRequest === undefined ? {} : { buildRequest: options.buildRequest }),
		...(options.admissionOptions === undefined ? {} : { admissionOptions: options.admissionOptions }),
		...(options.git === undefined ? {} : { git: options.git }),
		...(options.observeReadOnly === undefined ? {} : { observeReadOnly: options.observeReadOnly }),
		...(options.observeNativeEscalation === undefined
			? {}
			: { observeNativeEscalation: options.observeNativeEscalation }),
		now,
	});
	if (!planned.ok) {
		return {
			status: "refused",
			stage: "plan",
			attemptId: options.attemptId,
			assignmentId: options.assignmentId,
			code: planned.code,
			...(planned.admissionCode === undefined ? {} : { admissionCode: planned.admissionCode }),
			detail: planned.detail,
			routeClaimed: false,
			authorizationWritten: false,
		};
	}
	const { plan } = planned;

	// Operator explicit approval (runs OUTSIDE `coordination.lock.<n>`).
	const approval = await options.approve(plan);
	if (!approval.approved) {
		return {
			status: "declined",
			attemptId: plan.attemptId,
			assignmentId: plan.assignmentId,
			reason: approval.reason,
			routeClaimed: false,
		};
	}
	// Prepared work attempts NEVER accept a session authority, on any harness: an Everyday authority covers ordinary operator
	// interaction, and an assignment is delegated work with its own authorisation (docs/designs/develop-everyday-first-001.md §9).
	if (approval.mechanism === "session-authority" || approval.mechanism === "session-grant") {
		return {
			status: "refused",
			stage: "authority",
			attemptId: plan.attemptId,
			assignmentId: plan.assignmentId,
			code: "session-grant-not-permitted",
			detail:
				"A prepared work attempt needs its own explicit confirmation on the attached terminal; a session authority never covers it.",
			routeClaimed: false,
			authorizationWritten: false,
		};
	}

	// The operator may take minutes to answer: the session's write boundary, as observed, must still be what the question said.
	if (plan.accessEnforcement === "read-only-observed") {
		const again = readOnlyAccessV0("read-only-intended", plan.harnessFamily, options.observeReadOnly);
		if (!again.ok || again.value !== "read-only-observed")
			return {
				status: "refused",
				stage: "commit",
				attemptId: plan.attemptId,
				assignmentId: plan.assignmentId,
				code: "access-not-enforced",
				detail: again.ok ? "the read-only sandbox is no longer observed" : again.detail,
				routeClaimed: false,
				authorizationWritten: false,
			};
	}
	// REVIEW-PILOT-001B: and the session must still refuse native escalation.
	{
		const problem = endoNativeEscalationProblemV0(
			plan.accessEnforcement === "read-write" ? "read-write-intended" : "read-only-intended",
			plan.harnessFamily,
			options.observeNativeEscalation,
		);
		if (problem !== null)
			return {
				status: "refused",
				stage: "commit",
				attemptId: plan.attemptId,
				assignmentId: plan.assignmentId,
				code: "native-escalation-open",
				detail: problem,
				routeClaimed: false,
				authorizationWritten: false,
			};
	}
	// The operator may take minutes to answer: a reviewer's checkout is observed again after approval, before anything is recorded.
	{
		const reread = new DevelopCoordinationStoreV0(options.root).read();
		const current =
			reread.ok && reread.exists
				? reread.file.assignments.find((a) => a.assignmentId === plan.assignmentId)
				: undefined;
		const problem =
			reread.ok && reread.exists && current !== undefined
				? await targetCandidateProblemV0(reread.file, current, options.git ?? new DevelopCoordinationGitV0())
				: null;
		if (problem !== null)
			return {
				status: "refused",
				stage: "commit",
				attemptId: plan.attemptId,
				assignmentId: plan.assignmentId,
				code: "target-candidate-mismatch",
				detail: problem,
				routeClaimed: false,
				authorizationWritten: false,
			};
	}

	const approvedAtMs = now();
	const authorizationId = `endo.evidence.adapter-auth.${randomBytes(12).toString("hex")}`;
	const authorityProof: EndoDevelopAuthorityProofV0 = {
		authorizationId,
		operation: plan.request.kind,
		source: plan.source,
		sessionKey: plan.sessionKey,
		attachmentId: plan.attachmentId,
		launchId: plan.launchId,
		instanceId: plan.instanceId,
		controlPath: plan.controlPath,
		projectScope: plan.worktreePath,
		payloadDigest: plan.payloadDigest,
		mechanism: approval.mechanism,
		sessionGrantId: null,
		authorizedAtMs: approvedAtMs,
		expiresAtMs: approvedAtMs + ttlMs,
	};

	// Atomic commitment inside `coordination.lock.<n>` (released BEFORE harness transport I/O).
	const coordStore = new DevelopCoordinationStoreV0(options.root, {
		now,
		...options.coordinationOptions,
	});
	const committed = coordStore.commitAssignmentDispatch({
		assignmentId: plan.assignmentId,
		expectedAssignmentRevision: plan.assignmentRevision,
		expectedTaskRevision: plan.taskRevision,
		projectId: plan.projectId,
		taskId: plan.taskId,
		attemptId: plan.attemptId,
		expectedBriefSha256: plan.briefSha256,
		worktreePath: plan.worktreePath,
		...(plan.verifiedWorktree === undefined ? {} : { verifiedWorktree: plan.verifiedWorktree }),
		verifiedCandidates: plan.verifiedCandidates,
		sessionBinding: {
			source: plan.source,
			sessionKey: plan.sessionKey,
			attachmentId: plan.attachmentId,
			instanceId: plan.instanceId,
			runtimeFingerprintId: plan.runtimeFingerprintId,
		},
		route: "adapter-live",
		admitInLock: () =>
			options.adapter.admitOperation(plan.request, authorityProof, {
				mode: "production",
				...options.admissionOptions,
				nowMs: now(),
			}),
		adapterAuthorization: {
			schemaVersion: ENDO_DEVELOP_ADAPTER_AUTHORIZATION_SCHEMA_V0,
			attemptId: plan.attemptId,
			authorizationId,
			projectId: plan.projectId,
			taskId: plan.taskId,
			taskRevision: plan.taskRevision,
			assignmentId: plan.assignmentId,
			assignmentRevision: plan.assignmentRevision,
			briefSha256: plan.briefSha256,
			proposalDigest: plan.proposalDigest,
			harnessFamily: plan.harnessFamily,
			source: plan.source,
			controlPath: plan.controlPath,
			sessionKey: plan.sessionKey,
			attachmentId: plan.attachmentId,
			launchId: plan.launchId,
			instanceId: plan.instanceId,
			runtimeFingerprintId: plan.runtimeFingerprintId,
			worktreePath: plan.worktreePath,
			mechanism: approval.mechanism,
			sessionGrantId: authorityProof.sessionGrantId,
			approvedBy: "operator",
			via: approval.via ?? "controlling-terminal",
		},
	});

	if (!committed.ok) {
		return {
			status: "refused",
			stage: "commit",
			attemptId: plan.attemptId,
			assignmentId: plan.assignmentId,
			code: committed.code,
			...(committed.admissionCode === undefined ? {} : { admissionCode: committed.admissionCode }),
			detail: committed.detail ?? committed.code,
			routeClaimed: committed.routeClaimed,
			authorizationWritten: committed.authorizationWritten,
		};
	}

	const authorization = committed.adapterAuthorization as EndoDevelopAdapterAuthorizationV0;
	const authStore = DevelopAdapterAuthorizationsStoreV0.forRoot(options.root);

	// Test hook for crash/revocation window W2 (after lock release, before transport write).
	await options.beforeTransportWrite?.();

	// Best-effort pre-transport revocation check (Winner B, Boundary B3). With an observer (REVIEW-PILOT-001A) it runs before the
	// pre-transport observation, so a revoked or changed assignment aborts without running Git, and again after it, so a revocation during
	// the Git read still aborts before the harness write.
	const abortStateOf = (read: ReturnType<typeof coordStore.read>): EndoAdapterAbortObservedStateV0 | null => {
		if (!read.ok) return "unreadable";
		const latest = read.file.assignments.find((a) => a.assignmentId === plan.assignmentId);
		if (latest === undefined) return "missing";
		if (latest.state !== "active") return latest.state;
		if (latest.revision !== committed.assignment.revision) return "revision-changed";
		return null;
	};
	let postCommitRead = coordStore.read();
	let observedAbortState = abortStateOf(postCommitRead);

	// REVIEW-PILOT-001A: the worktree as Git shows it now, after commitment and before the harness write. Bound to this authorisation, its
	// proposal and the assignment revision it approved; the target, the expected repository and the declared access are the assignment's
	// fixed fields in the coordination file just read (set when the assignment was created, never rewritten). The observer's wait is
	// bounded by what is left of the authority window, less a margin for the send, so an observation never expires the authority.
	type Binding = Parameters<typeof recordEndoAdapterObservationV0>[0]["binding"];
	let observationBinding: Binding | null = null;
	if (options.observe !== undefined && observedAbortState === null && postCommitRead.ok) {
		const current = postCommitRead.file.assignments.find((a) => a.assignmentId === plan.assignmentId);
		if (current !== undefined) {
			// R2: the same reference the evidence reading and `endo review record` check the records against.
			const reference = endoAdapterRecordReferenceV0(postCommitRead.file, current, authorization);
			observationBinding = {
				attemptId: plan.attemptId,
				authorizationId: authorization.authorizationId,
				proposalDigest: authorization.proposalDigest,
				assignmentId: plan.assignmentId,
				// The revision the operator approved and the authorisation names (commitment then advances the assignment's own revision).
				assignmentRevision: plan.assignmentRevision,
				worktreePath: plan.worktreePath,
				expectedCommonDir: reference.repository.state === "verified" ? reference.repository.commonDir : null,
				target: reference.target,
				declared: reference.declared,
			};
		}
	}
	const observeAt = async (
		point: "pre-transport" | "post-transport",
		trigger: "dispatch-committed" | "transport-returned" | "transport-threw",
		timeoutMs?: number,
	): Promise<{
		written: EndoDispatchObservationsReportV0["preTransport"];
		id: string | null;
		observation?: EndoDevelopAdapterObservationV0;
	}> => {
		if (options.observe === undefined || observationBinding === null) return { written: "not-configured", id: null };
		const recorded = await recordEndoAdapterObservationV0({
			root: options.root,
			observer: options.observe,
			binding: observationBinding,
			point,
			trigger,
			harnessReported: endoHarnessAccessReportV0(options.observeReadOnly),
			// No observer: no report, basis `none`. An observer whose caller did not say where its answer comes from: left unrecorded.
			...(options.observeReadOnly === undefined
				? { harnessReportBasis: "none" as const }
				: options.harnessReportBasis === undefined
					? {}
					: { harnessReportBasis: options.harnessReportBasis }),
			nativeEscalation: endoNativeEscalationReportV0(options.observeNativeEscalation),
			...(timeoutMs === undefined ? {} : { timeoutMs }),
		});
		return {
			written: recorded.written,
			id: recorded.written === "created" ? recorded.observation.id : null,
			observation: recorded.observation,
		};
	};
	let preTransport: Awaited<ReturnType<typeof observeAt>> =
		options.observe === undefined ? { written: "not-configured", id: null } : { written: "not-reached", id: null };
	if (observationBinding !== null) {
		preTransport = await observeAt(
			"pre-transport",
			"dispatch-committed",
			authorityProof.expiresAtMs - now() - ENDO_PRE_TRANSPORT_SEND_MARGIN_MS_V0,
		);
		postCommitRead = coordStore.read();
		observedAbortState = abortStateOf(postCommitRead);
		// REVIEW-PILOT-001B (R03): the Git read took time, so the rest of what the commitment checked inside its lock is checked again:
		// the task (present, not done, at the approved revision) and its prerequisites, with the same shared check and candidate
		// identities. Without an observer the window is #228's and nothing more is checked.
		if (observedAbortState === null && postCommitRead.ok) {
			const stale = endoRevalidateCommittedDispatchV0({
				root: options.root,
				file: postCommitRead.file,
				projectId: plan.projectId,
				taskId: plan.taskId,
				taskRevision: plan.taskRevision,
				verifiedCandidates: plan.verifiedCandidates,
				now,
				// 001B-R (F04): and the worktree's identity and write overlaps, with the commitment's own rules.
				assignmentId: plan.assignmentId,
				worktreePath: plan.worktreePath,
				verifiedWorktree: plan.verifiedWorktree,
			});
			if (stale !== null) observedAbortState = stale.state;
		}
		// 001B-R (F04): the checkout the Git read just observed, against the authorised worktree, its verified repository and the pinned
		// target. Only a definite difference aborts: an unavailable or incomplete observation is reported as a gap, never taken as a match.
		const seen = preTransport.observation;
		if (observedAbortState === null && seen !== undefined && seen.result.state === "observed") {
			const r = seen.result;
			if (
				r.repository.worktree !== seen.directory ||
				(seen.expectedCommonDir !== null && r.repository.commonDir !== seen.expectedCommonDir)
			)
				observedAbortState = "worktree-changed";
			else if (
				plan.accessEnforcement !== "read-write" &&
				["other-repository", "other-commit", "at-candidate-with-changes"].includes(
					endoAdapterObservationTargetRelationV0(seen, null),
				)
			)
				observedAbortState = "target-changed";
		}
	}
	// 001B-R (F04): the read-only sandbox the approval relied on must still be reported.
	if (observedAbortState === null && plan.accessEnforcement === "read-only-observed") {
		const again = readOnlyAccessV0("read-only-intended", plan.harnessFamily, options.observeReadOnly);
		if (!again.ok || again.value !== "read-only-observed") observedAbortState = "access-changed";
	}
	// REVIEW-PILOT-001B: immediately before the send, a read-only Codex attempt's session must still refuse native escalation.
	if (
		observedAbortState === null &&
		endoNativeEscalationProblemV0(
			plan.accessEnforcement === "read-write" ? "read-write-intended" : "read-only-intended",
			plan.harnessFamily,
			options.observeNativeEscalation,
		) !== null
	)
		observedAbortState = "native-escalation-open";

	if (observedAbortState !== null) {
		const abortRecord: EndoDevelopAdapterAbortV0 = {
			schemaVersion: ENDO_DEVELOP_ADAPTER_ABORT_SCHEMA_V0,
			attemptId: plan.attemptId,
			authorizationId: authorization.authorizationId,
			recordedAtMs: now(),
			reason: "dispatch-aborted-post-reservation",
			assignmentId: plan.assignmentId,
			observedAssignmentState: observedAbortState,
			recordedBy: "controller",
		};
		const abortWritten = authStore.writeAbort(abortRecord);
		let hazardCleared = false;
		if (abortWritten === "created" && options.attemptHazardClearOnPreTransportAbort !== false && postCommitRead.ok) {
			const latest = postCommitRead.file.assignments.find((a) => a.assignmentId === plan.assignmentId);
			if (
				latest !== undefined &&
				latest.state !== "active" &&
				latest.worktreeHazard.state === "liveness-unverified"
			) {
				const cleared = coordStore.clearHazardAfterPreTransportAbort(
					latest.assignmentId,
					latest.revision,
					plan.attemptId,
					authorization.authorizationId,
				);
				hazardCleared = cleared.ok;
			}
		}
		return {
			status: "aborted-before-transport",
			attemptId: plan.attemptId,
			assignmentId: plan.assignmentId,
			authorization,
			abortRecord: abortWritten === "created" ? abortRecord : null,
			observedAssignmentState: observedAbortState,
			hazardCleared,
			routeClaimed: true,
			observations: {
				preTransport: preTransport.written,
				postTransport: "not-reached",
				ids: { preTransport: preTransport.id, postTransport: null },
			},
		};
	}

	// Harness transport delivery (strictly OUTSIDE `coordination.lock.<n>`).
	let transportOutcome: EndoDevelopAnsweredDispatchOutcomeV0;
	let transportThrew = false;
	try {
		const outcome = await options.adapter.dispatch(plan.request, authorityProof, {
			mode: "production",
			...options.admissionOptions,
			nowMs: now(),
		});
		// Sent to a runtime that has no reply accepting it: an outcome record knows accepted, refused and unknown, and this is unknown.
		transportOutcome =
			outcome.status === "sent"
				? {
						status: "unknown",
						operation: outcome.operation,
						instanceId: outcome.instanceId,
						reason: "Sent. The runtime's protocol has no reply that accepts it.",
						dispatched: true,
					}
				: outcome;
	} catch (error) {
		transportThrew = true;
		transportOutcome = {
			status: "unknown",
			operation: plan.request.kind,
			instanceId: plan.instanceId,
			reason: error instanceof Error ? error.message.slice(0, 256) : "transport threw during dispatch",
			dispatched: true,
		};
	}

	// Record write-once controller-observed outcome evidence (never retries on `unknown`).
	const sanitizeOutcomeReason = (raw: string | null): string | null => {
		if (raw === null) return null;
		const cleaned = raw
			.replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ")
			.trim()
			.slice(0, 512);
		return cleaned.length > 0 ? cleaned : null;
	};
	const outcomeRecord: EndoDevelopAdapterOutcomeV0 = {
		schemaVersion: ENDO_DEVELOP_ADAPTER_OUTCOME_SCHEMA_V0,
		attemptId: plan.attemptId,
		authorizationId: authorization.authorizationId,
		recordedAtMs: now(),
		harnessFamily: plan.harnessFamily,
		source: plan.source,
		sessionKey: plan.sessionKey,
		instanceId: plan.instanceId,
		status: transportOutcome.status,
		disposition: transportOutcome.status === "accepted" ? transportOutcome.disposition : null,
		turnId: transportOutcome.status === "accepted" ? transportOutcome.turnId : null,
		receiptId: transportOutcome.status === "accepted" ? transportOutcome.receiptId : null,
		refusalCode: transportOutcome.status === "refused" ? transportOutcome.code : null,
		reason: transportOutcome.status === "accepted" ? null : sanitizeOutcomeReason(transportOutcome.reason),
		consequenceObserved: false,
		recordedBy: "controller",
	};
	const outcomeWritten = authStore.writeOutcome(outcomeRecord);
	// The tree once the harness write returned or threw: the prompt may already be running, so this is not the run's end.
	const postTransport = await observeAt("post-transport", transportThrew ? "transport-threw" : "transport-returned");

	return {
		status: transportOutcome.status,
		stage: "transport",
		attemptId: plan.attemptId,
		assignmentId: plan.assignmentId,
		authorization,
		transportOutcome,
		outcomeRecord: outcomeWritten === "created" ? outcomeRecord : null,
		routeClaimed: true,
		observations: {
			preTransport: preTransport.written,
			postTransport: postTransport.written,
			ids: { preTransport: preTransport.id, postTransport: postTransport.id },
		},
	};
}
