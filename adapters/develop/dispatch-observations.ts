// Controller-observed Git evidence around governed adapter dispatches (REVIEW-PILOT-001A,
// docs/designs/review-pilot-001a-reviewer-evidence.md).
//
//   recordEndoAdapterObservationV0      one observation, taken now by this process and written once (the dispatcher's two points)
//   recordEndoAfterRunObservationV0     the after-run point, for a caller that holds only the attempt id (`endo assign observe`)
//   readEndoAdapterDispatchEvidenceV0   the read model: six kinds of statement kept apart, derived checks, gaps, what is not established
//
// Nothing here changes a worktree, an assignment, a task, a review or a receipt, and nothing here gates a dispatch: an observation records
// what Git showed, and the reading says what that does and does not show. Git is run only through the injected, hardened state reader
// (adapters/git/state-observer.ts), and only in the authorised worktree path, which must equal the path the operator's coordination file
// names for that assignment. A missing, damaged or unavailable observation is reported as such and never read as "unchanged".

import { randomBytes } from "node:crypto";
import {
	ENDO_ADAPTER_OBSERVATION_POINTS_V0,
	ENDO_ADAPTER_OBSERVATION_SHAPES_V0,
	ENDO_DEVELOP_ADAPTER_OBSERVATION_SCHEMA_V0,
	type EndoAdapterHarnessAccessReportV0,
	type EndoAdapterObservationPointV0,
	type EndoAdapterObservationTargetV0,
	type EndoAdapterObservationTriggerV0,
	type EndoDevelopAdapterObservationV0,
} from "../../protocol/develop-adapter-observation.ts";
import type { EndoAssignmentV0, EndoDevelopCoordinationFileV0 } from "../../protocol/develop-coordination.ts";
import type { EndoObservationResultV0, EndoObservedStateV0 } from "../../protocol/develop-observations.ts";
import type { DevelopTakenObservationV0 } from "../../runtime/contracts/develop-observations.ts";
import { DevelopAdapterAuthorizationsStoreV0 } from "../../storage/develop-adapter-authorizations.ts";
import {
	DevelopAdapterObservationsStoreV0,
	type EndoAdapterObservationReadV0,
	type EndoAdapterObservationWriteV0,
} from "../../storage/develop-adapter-observations.ts";
import { DevelopCoordinationStoreV0 } from "../../storage/develop-coordination.ts";
import { DevelopCoordinationReviewsStoreV0 } from "../../storage/develop-coordination-reviews.ts";
import { DevelopTasksStoreV0 } from "../../storage/develop-tasks.ts";

/** What a recorder needs to observe: a bounded, never-throwing take (runtime/contracts/develop-observations.ts) and Endophasia's version. */
export interface EndoDispatchObserverV0 {
	take(directory: string): Promise<DevelopTakenObservationV0>;
	readonly version: string;
}

/** A harness's read-only observer (`() => true | false | null`), sampled once, as the record's vocabulary. A throw is "not-reported". */
export function endoHarnessAccessReportV0(
	observe: (() => boolean | null) | undefined,
): EndoAdapterHarnessAccessReportV0 {
	if (observe === undefined) return "not-reported";
	try {
		const seen = observe();
		return seen === true ? "read-only" : seen === false ? "writable" : "not-reported";
	} catch {
		return "not-reported";
	}
}

/** The candidate an assignment pinned, as the coordination file names it now (candidates are never rewritten once declared). */
export function endoAssignmentTargetV0(
	file: Pick<EndoDevelopCoordinationFileV0, "taskCandidates">,
	assignment: Pick<EndoAssignmentV0, "projectId" | "targetCandidate">,
): EndoAdapterObservationTargetV0 | null {
	const pinned = assignment.targetCandidate;
	if (pinned === null) return null;
	const candidate = file.taskCandidates
		.find((t) => t.projectId === assignment.projectId && t.taskId === pinned.taskId)
		?.candidates.find((c) => c.candidateId === pinned.candidateId);
	if (candidate === undefined || candidate.kind !== "git-commit")
		return { kind: "protected-candidate", taskId: pinned.taskId, candidateId: pinned.candidateId };
	return {
		kind: "git-commit",
		taskId: pinned.taskId,
		candidateId: pinned.candidateId,
		commonDir: candidate.commonDir,
		commitSha: candidate.commitSha,
		treeSha: candidate.treeSha,
	};
}

/**
 * The repository the assignment's worktree must be in: a registered sibling's verified common directory, else the pinned Git candidate's.
 * Null when neither establishes one (a builder on the project path): then only the worktree path itself is compared.
 */
export function endoExpectedCommonDirV0(
	file: Pick<EndoDevelopCoordinationFileV0, "registeredWorktrees" | "taskCandidates">,
	assignment: Pick<EndoAssignmentV0, "projectId" | "workspace" | "targetCandidate">,
): string | null {
	if (assignment.workspace.registration === "registered-sibling") {
		const reg = (file.registeredWorktrees ?? []).find(
			(w) => w.projectId === assignment.projectId && w.worktreePath === assignment.workspace.worktreePath,
		);
		if (reg !== undefined) return reg.commonDir;
	}
	const target = endoAssignmentTargetV0(file, assignment);
	return target?.kind === "git-commit" ? target.commonDir : null;
}

export interface EndoAdapterObservationBindingV0 {
	readonly attemptId: string;
	readonly authorizationId: string;
	readonly proposalDigest: string;
	readonly assignmentId: string;
	readonly assignmentRevision: number;
	/** The authorised, canonical worktree path. Git is asked about this directory and no other. */
	readonly worktreePath: string;
	readonly expectedCommonDir: string | null;
	readonly target: EndoAdapterObservationTargetV0 | null;
	readonly declared: EndoAssignmentV0["workspace"]["accessIntent"];
}

export interface EndoAdapterObservationRecordingV0 {
	/** `created`: recorded now. `exists`: an earlier observation of this point is kept and this one was dropped. Others: not recorded. */
	readonly written: EndoAdapterObservationWriteV0;
	/** The observation as taken (recorded or not): a caller may report it, never treat an unrecorded one as evidence. */
	readonly observation: EndoDevelopAdapterObservationV0;
}

/** Take one observation of the binding's worktree now and write it once. Never throws for Git, the clock or the store. */
export async function recordEndoAdapterObservationV0(args: {
	readonly root: string;
	readonly observer: EndoDispatchObserverV0;
	readonly binding: EndoAdapterObservationBindingV0;
	readonly point: EndoAdapterObservationPointV0;
	readonly trigger: EndoAdapterObservationTriggerV0;
	readonly harnessReported: EndoAdapterHarnessAccessReportV0;
	readonly store?: DevelopAdapterObservationsStoreV0;
}): Promise<EndoAdapterObservationRecordingV0> {
	const recordedBy = ENDO_ADAPTER_OBSERVATION_SHAPES_V0[args.point][args.trigger];
	if (recordedBy === undefined) throw new TypeError(`trigger ${args.trigger} is not admitted at ${args.point}`);
	let taken: DevelopTakenObservationV0;
	try {
		taken = await args.observer.take(args.binding.worktreePath);
	} catch {
		const at = Date.now();
		taken = { startedAtMs: at, endedAtMs: at, result: { state: "unavailable", reason: "git-failed" } };
	}
	const observation: EndoDevelopAdapterObservationV0 = {
		schemaVersion: ENDO_DEVELOP_ADAPTER_OBSERVATION_SCHEMA_V0,
		id: `endo.obs.${randomBytes(16).toString("hex")}`,
		attemptId: args.binding.attemptId,
		authorizationId: args.binding.authorizationId,
		proposalDigest: args.binding.proposalDigest,
		assignmentId: args.binding.assignmentId,
		assignmentRevision: args.binding.assignmentRevision,
		point: args.point,
		trigger: args.trigger,
		recordedBy,
		directory: args.binding.worktreePath,
		expectedCommonDir: args.binding.expectedCommonDir,
		target: args.binding.target,
		access: { declared: args.binding.declared, harnessReported: args.harnessReported, osEnforced: "not-established" },
		observer: { tool: "endo", version: args.observer.version },
		startedAtMs: taken.startedAtMs,
		endedAtMs: taken.endedAtMs,
		result: taken.result,
	};
	let written: EndoAdapterObservationWriteV0;
	try {
		written = (args.store ?? DevelopAdapterObservationsStoreV0.forRoot(args.root)).write(observation);
	} catch {
		written = "failed";
	}
	return { written, observation };
}

export type EndoAfterRunObservationResultV0 =
	| { ok: true; recording: EndoAdapterObservationRecordingV0 }
	| {
			ok: false;
			code: "bad-request" | "not-authorized" | "unreadable" | "not-found" | "worktree-changed" | "already-observed";
			detail: string;
	  };

/**
 * The after-run point, for a process that holds only the attempt id. The binding is read from the attempt's adapter authorisation; the
 * directory observed is that authorisation's worktree path, and only when the operator's coordination file still names the same path for
 * the same assignment. An after-run point already recorded is kept and this one refused (`already-observed`): the first is the one kept.
 */
export async function recordEndoAfterRunObservationV0(args: {
	readonly root: string;
	readonly attemptId: string;
	readonly observer: EndoDispatchObserverV0;
	readonly trigger: Extract<EndoAdapterObservationTriggerV0, "operator-command">;
	readonly harnessReported: EndoAdapterHarnessAccessReportV0;
}): Promise<EndoAfterRunObservationResultV0> {
	const records = DevelopAdapterAuthorizationsStoreV0.forRoot(args.root).read(args.attemptId);
	const auth = records.authorization;
	if (auth.state === "absent")
		return { ok: false, code: "not-authorized", detail: `attempt ${args.attemptId} has no adapter authorisation` };
	if (auth.state === "problem")
		return {
			ok: false,
			code: "unreadable",
			detail: `the adapter authorisation of ${args.attemptId} is not usable (${auth.reason})`,
		};
	const a = auth.record;
	if (a.assignmentId === null || a.assignmentRevision === null)
		return { ok: false, code: "bad-request", detail: "the authorisation is not linked to an assignment" };
	const existing = DevelopAdapterObservationsStoreV0.forRoot(args.root).readPoint(args.attemptId, "after-run");
	if (existing.state === "present")
		return {
			ok: false,
			code: "already-observed",
			detail: `an after-run observation (${existing.record.id}) is already recorded and is kept`,
		};
	if (existing.state === "problem")
		return {
			ok: false,
			code: "unreadable",
			detail: `a file at the after-run observation's name is not usable (${existing.reason}); it is left as found`,
		};
	const coord = new DevelopCoordinationStoreV0(args.root).read();
	if (!coord.ok) return { ok: false, code: "unreadable", detail: `coordination store unreadable (${coord.reason})` };
	const assignment = coord.file.assignments.find((x) => x.assignmentId === a.assignmentId);
	if (assignment === undefined) return { ok: false, code: "not-found", detail: `assignment ${a.assignmentId}` };
	if (assignment.workspace.worktreePath !== a.worktreePath)
		return {
			ok: false,
			code: "worktree-changed",
			detail:
				"the coordination file no longer names the authorised worktree for this assignment; nothing was observed",
		};
	const recording = await recordEndoAdapterObservationV0({
		root: args.root,
		observer: args.observer,
		point: "after-run",
		trigger: args.trigger,
		harnessReported: args.harnessReported,
		binding: {
			attemptId: a.attemptId,
			authorizationId: a.authorizationId,
			proposalDigest: a.proposalDigest,
			assignmentId: a.assignmentId,
			assignmentRevision: a.assignmentRevision,
			worktreePath: a.worktreePath,
			expectedCommonDir: endoExpectedCommonDirV0(coord.file, assignment),
			target: endoAssignmentTargetV0(coord.file, assignment),
			declared: assignment.workspace.accessIntent,
		},
	});
	if (recording.written === "exists")
		return {
			ok: false,
			code: "already-observed",
			detail: "an after-run observation was recorded concurrently and is kept",
		};
	return { ok: true, recording };
}

// ---- the read model -----------------------------------------------------------------------------------------------------------------

export const ENDO_ADAPTER_DISPATCH_EVIDENCE_SCHEMA_V0 = "endo.develop-adapter-dispatch-evidence.v0";

/** Where the observed worktree stands to the one authorised. `unknown`: no usable observation. */
export type EndoWorkspaceIdentityV0 = "matches" | "differs" | "unknown";

/** Where the observed tree stands to the pinned candidate. */
export type EndoTargetRelationV0 =
	| "at-candidate-clean"
	| "at-candidate-with-changes"
	| "at-candidate-incomplete"
	| "other-commit"
	| "other-repository"
	| "not-a-git-candidate"
	| "no-target"
	| "unknown";

/**
 * The tree at pre-transport against the tree at a later point. `no-difference-observed` is exactly that: two snapshots read the same. It
 * never means nothing was written in between.
 */
export type EndoBetweenV0 =
	| "changed"
	| "no-difference-observed"
	| "different-worktree"
	| "not-comparable-incomplete"
	| "not-comparable-missing";

export interface EndoAdapterPointViewV0 {
	point: EndoAdapterObservationPointV0;
	record: "recorded" | "absent" | "damaged";
	/** The store's reason for a damaged file (never its contents). */
	problem: string | null;
	id: string | null;
	trigger: EndoAdapterObservationTriggerV0 | null;
	recordedBy: "controller" | "operator-cli" | null;
	startedAtMs: number | null;
	/** The record's binding to the authorisation (id, proposal, assignment): `mismatch` makes it unusable as this dispatch's evidence. */
	binding: "matches" | "mismatch" | "unchecked";
	state:
		| null
		| { state: "unavailable"; reason: string }
		| {
				state: "observed";
				worktree: string;
				commonDir: string;
				commit: string;
				tree: string;
				branch: string | null;
				changedPaths: number;
				complete: boolean;
		  };
	workspace: EndoWorkspaceIdentityV0;
	target: EndoTargetRelationV0;
	harnessReported: EndoAdapterHarnessAccessReportV0 | null;
}

export interface EndoAdapterDispatchEvidenceV0 {
	schemaVersion: typeof ENDO_ADAPTER_DISPATCH_EVIDENCE_SCHEMA_V0;
	attemptId: string;
	readAtMs: number;
	authorization:
		| { state: "absent" }
		| { state: "damaged"; reason: string }
		| {
				state: "recorded";
				authorizationId: string;
				assignmentId: string | null;
				assignmentRevision: number | null;
				harnessFamily: "pi" | "codex";
				worktreePath: string;
				approvedBy: "operator";
				via: string;
				recordedAtMs: number;
		  };
	transport:
		| { state: "absent" | "damaged" }
		| { state: "aborted-before-transport" }
		| { state: "recorded"; status: "accepted" | "refused" | "unknown"; consequenceObserved: false };
	/** 1. What the operator declared, read from the coordination file now. */
	operatorDeclared: null | {
		role: string;
		accessIntent: string;
		worktreePath: string;
		targetCandidate: { taskId: string; candidateId: string } | null;
		assignmentState: string;
		assignmentRevision: number;
	};
	/** 2. What this host's Endophasia processes saw Git show, at each point. */
	controllerObserved: {
		points: EndoAdapterPointViewV0[];
		/** pre-transport against after-run (the run's interval as far as it was observed). */
		duringRun: EndoBetweenV0;
		/** pre-transport against post-transport (the harness write's interval). */
		duringTransport: EndoBetweenV0;
	};
	/** 3. An operating-system restriction on writes: never established by this slice. */
	osEnforced: { readOnly: "not-established"; basis: string };
	/** 4. What the harness's own runtime reported of its sandbox, per point where it was sampled. */
	harnessReported: { readOnly: "reported-at-every-sample" | "not-reported" | "reported-writable" | "not-sampled" };
	/** 5. What agents said: advisory reviews naming this attempt. Never a receipt, never acceptance. */
	agentReported: {
		state: "read" | "unreadable";
		reviews: {
			reviewId: string;
			verdict: string;
			standing: "advisory-agent-review";
			basis: "agent-reported";
			preObservationId: string | null;
			postObservationId: string | null;
		}[];
	};
	/** 6. The operator's decision: the task's status now. A review or an observation never moves it. */
	operatorAcceptance: { taskStatus: string | null; accepted: boolean | null };
	candidateNow: "current" | "not-current" | "no-target" | "unknown";
	gaps: string[];
	notEstablished: string[];
}

const NOT_ESTABLISHED: readonly string[] = Object.freeze([
	"That the reviewer could not write: no operating-system boundary on writes was observed by Endophasia. A declared read-only intent is the operator's statement, and a harness's sandbox report is the harness's statement.",
	"That nothing was written between two observations that read the same: a file written and removed, a commit made and reset, or a write outside the worktree (another directory, the Git directory's reflogs and objects, the home directory) is not seen.",
	"Who wrote any byte: an observation names no writer. The operator, an editor, a hook or another agent can change the same worktree.",
	"That the run had ended at an `operator-command` after-run point: the operator chose when to observe.",
	"That the reviewer read the candidate, or that any finding, verdict or claimed check in a review is true.",
	"That any record was written only by its named writer: these are files of the same local account.",
	"Acceptance: only the task's status records the operator's decision, and nothing here changes it.",
]);

function stateView(result: EndoObservationResultV0): EndoAdapterPointViewV0["state"] {
	if (result.state === "unavailable") return { state: "unavailable", reason: result.reason };
	return {
		state: "observed",
		worktree: result.repository.worktree,
		commonDir: result.repository.commonDir,
		commit: result.revision.commit,
		tree: result.revision.tree,
		branch: result.revision.branch,
		changedPaths: result.changes.length,
		complete: result.complete,
	};
}

function workspaceOf(record: EndoDevelopAdapterObservationV0): EndoWorkspaceIdentityV0 {
	const r = record.result;
	if (r.state !== "observed") return "unknown";
	if (r.repository.worktree !== record.directory) return "differs";
	if (record.expectedCommonDir !== null && r.repository.commonDir !== record.expectedCommonDir) return "differs";
	return "matches";
}

function targetOf(record: EndoDevelopAdapterObservationV0): EndoTargetRelationV0 {
	const t = record.target;
	if (t === null) return "no-target";
	if (t.kind !== "git-commit") return "not-a-git-candidate";
	const r = record.result;
	if (r.state !== "observed") return "unknown";
	if (r.repository.commonDir !== t.commonDir) return "other-repository";
	if (r.revision.commit !== t.commitSha || r.revision.tree !== t.treeSha) return "other-commit";
	if (r.changes.length > 0) return "at-candidate-with-changes";
	if (!r.complete) return "at-candidate-incomplete";
	return "at-candidate-clean";
}

/**
 * Two observed states of one worktree compared without Git: a different HEAD (commit or tree), a different set of status entries, different
 * areas at a path, or different content read at a path is a change of the observed state. A path whose content was not read on either side,
 * a truncated list, or index entries Git hides (assume-unchanged, skip-worktree, submodules) leaves that part unknown.
 */
function compareStates(x: EndoObservedStateV0, y: EndoObservedStateV0): "changed" | "same" | "unknown" {
	if (x.revision.commit !== y.revision.commit || x.revision.tree !== y.revision.tree) return "changed";
	if (x.truncated || y.truncated || x.flaggedEntries || y.flaggedEntries || x.submodule || y.submodule)
		return "unknown";
	if (x.changes.length !== y.changes.length) return "changed";
	let unknown = false;
	for (let i = 0; i < x.changes.length; i += 1) {
		const c = x.changes[i] as EndoObservedStateV0["changes"][number];
		const d = y.changes[i] as EndoObservedStateV0["changes"][number];
		if (c.path !== d.path || c.areas.join() !== d.areas.join()) return "changed";
		if (c.content.kind === "not-read" || d.content.kind === "not-read") {
			unknown = true;
			continue;
		}
		if (JSON.stringify(c.content) !== JSON.stringify(d.content)) return "changed";
	}
	return unknown ? "unknown" : "same";
}

function between(a: EndoDevelopAdapterObservationV0 | null, b: EndoDevelopAdapterObservationV0 | null): EndoBetweenV0 {
	if (a === null || b === null) return "not-comparable-missing";
	const x = a.result;
	const y = b.result;
	if (x.state !== "observed" || y.state !== "observed") return "not-comparable-missing";
	if (x.repository.worktree !== y.repository.worktree || x.repository.commonDir !== y.repository.commonDir)
		return "different-worktree";
	const compared = compareStates(x, y);
	return compared === "changed"
		? "changed"
		: compared === "unknown"
			? "not-comparable-incomplete"
			: "no-difference-observed";
}

/**
 * The evidence of one adapter dispatch, read now. Read-only: it runs no Git and writes nothing. Records are read one after another, not
 * under a lock; `readAtMs` is when the reading began.
 */
export function readEndoAdapterDispatchEvidenceV0(
	root: string,
	attemptId: string,
	now: () => number = Date.now,
): EndoAdapterDispatchEvidenceV0 {
	const readAtMs = now();
	const gaps: string[] = [];
	const auths = DevelopAdapterAuthorizationsStoreV0.forRoot(root).read(attemptId);
	const auth = auths.authorization;
	const authorization: EndoAdapterDispatchEvidenceV0["authorization"] =
		auth.state === "absent"
			? { state: "absent" }
			: auth.state === "problem"
				? { state: "damaged", reason: auth.reason }
				: {
						state: "recorded",
						authorizationId: auth.record.authorizationId,
						assignmentId: auth.record.assignmentId,
						assignmentRevision: auth.record.assignmentRevision,
						harnessFamily: auth.record.harnessFamily,
						worktreePath: auth.record.worktreePath,
						approvedBy: auth.record.approvedBy,
						via: auth.record.via,
						recordedAtMs: auth.record.recordedAtMs,
					};
	if (auth.state === "absent") gaps.push("authorization-absent");
	if (auth.state === "problem") gaps.push("authorization-damaged");

	const transport: EndoAdapterDispatchEvidenceV0["transport"] =
		auths.abort.state === "present"
			? { state: "aborted-before-transport" }
			: auths.outcome.state === "present"
				? { state: "recorded", status: auths.outcome.record.status, consequenceObserved: false }
				: { state: auths.outcome.state === "problem" || auths.abort.state === "problem" ? "damaged" : "absent" };
	if (transport.state === "recorded" && transport.status !== "accepted") gaps.push(`transport-${transport.status}`);
	if (transport.state === "absent" && auth.state === "present") gaps.push("transport-outcome-absent");
	if (transport.state === "damaged") gaps.push("transport-record-damaged");

	// The observation records, each checked against the authorisation it claims.
	const reads = DevelopAdapterObservationsStoreV0.forRoot(root).read(attemptId);
	const usable: Partial<Record<EndoAdapterObservationPointV0, EndoDevelopAdapterObservationV0>> = {};
	const points: EndoAdapterPointViewV0[] = ENDO_ADAPTER_OBSERVATION_POINTS_V0.map((point) => {
		const read: EndoAdapterObservationReadV0 = reads[point];
		if (read.state !== "present")
			return {
				point,
				record: read.state === "absent" ? "absent" : "damaged",
				problem: read.state === "problem" ? read.reason : null,
				id: null,
				trigger: null,
				recordedBy: null,
				startedAtMs: null,
				binding: "unchecked",
				state: null,
				workspace: "unknown",
				target: "unknown",
				harnessReported: null,
			};
		const r = read.record;
		const binding =
			auth.state !== "present"
				? "unchecked"
				: r.authorizationId === auth.record.authorizationId &&
						r.proposalDigest === auth.record.proposalDigest &&
						r.assignmentId === auth.record.assignmentId &&
						r.assignmentRevision === auth.record.assignmentRevision &&
						r.directory === auth.record.worktreePath
					? "matches"
					: "mismatch";
		if (binding === "matches") usable[point] = r;
		return {
			point,
			record: "recorded",
			problem: null,
			id: r.id,
			trigger: r.trigger,
			recordedBy: r.recordedBy,
			startedAtMs: r.startedAtMs,
			binding,
			state: stateView(r.result),
			workspace: workspaceOf(r),
			target: targetOf(r),
			harnessReported: r.access.harnessReported,
		};
	});
	for (const p of points) {
		if (p.record === "absent") gaps.push(`${p.point}-not-observed`);
		else if (p.record === "damaged") gaps.push(`${p.point}-damaged`);
		else if (p.binding === "mismatch") gaps.push(`${p.point}-binding-mismatch`);
		else if (p.binding === "unchecked") gaps.push(`${p.point}-binding-unchecked`);
		else if (p.state?.state === "unavailable") gaps.push(`${p.point}-unavailable`);
	}
	for (const p of points)
		if (p.binding === "matches" && p.workspace === "differs") gaps.push(`${p.point}-workspace-differs`);
	const pre = usable["pre-transport"] ?? null;
	const preView = points.find((p) => p.point === "pre-transport") as EndoAdapterPointViewV0;
	if (pre !== null && preView.target !== "no-target" && preView.target !== "at-candidate-clean")
		gaps.push("pre-transport-not-at-candidate");
	const afterRun = usable["after-run"] ?? null;
	if (afterRun?.trigger === "operator-command") gaps.push("after-run-timing-not-established");
	const duringRun = between(pre, afterRun);
	const duringTransport = between(pre, usable["post-transport"] ?? null);
	if (duringRun === "changed" || duringTransport === "changed") gaps.push("worktree-changed-after-dispatch");
	if (duringRun === "different-worktree" || duringTransport === "different-worktree")
		gaps.push("worktree-identity-changed-after-dispatch");
	if (duringRun === "not-comparable-incomplete") gaps.push("run-interval-not-comparable");

	// Declarations now, from the operator's coordination file.
	let operatorDeclared: EndoAdapterDispatchEvidenceV0["operatorDeclared"] = null;
	let candidateNow: EndoAdapterDispatchEvidenceV0["candidateNow"] = "unknown";
	let projectId: string | null = null;
	let taskId: string | null = null;
	const coord = new DevelopCoordinationStoreV0(root).read();
	const assignmentId = auth.state === "present" ? auth.record.assignmentId : null;
	const assignment =
		coord.ok && assignmentId !== null
			? coord.file.assignments.find((x) => x.assignmentId === assignmentId)
			: undefined;
	if (assignment !== undefined && coord.ok) {
		projectId = assignment.projectId;
		taskId = assignment.taskId;
		operatorDeclared = {
			role: assignment.participant.role,
			accessIntent: assignment.workspace.accessIntent,
			worktreePath: assignment.workspace.worktreePath,
			targetCandidate: assignment.targetCandidate,
			assignmentState: assignment.state,
			assignmentRevision: assignment.revision,
		};
		const pinned = assignment.targetCandidate;
		if (pinned === null) candidateNow = "no-target";
		else {
			const entry = coord.file.taskCandidates.find(
				(t) => t.projectId === assignment.projectId && t.taskId === pinned.taskId,
			);
			candidateNow = entry?.currentCandidateId === pinned.candidateId ? "current" : "not-current";
		}
		// A record that names another candidate than the assignment pins now was made for another binding.
		const pinnedId = pinned?.candidateId ?? null;
		if (Object.values(usable).some((r) => (r.target?.candidateId ?? null) !== pinnedId))
			gaps.push("target-binding-inconsistent");
	} else if (assignmentId !== null) gaps.push("assignment-unreadable");
	if (candidateNow === "not-current") gaps.push("candidate-not-current");

	// 3 and 4: enforcement and the harness's own report.
	const declaredReadOnly = operatorDeclared?.accessIntent === "read-only-intended";
	const samples = Object.values(usable)
		.map((r) => r.access.harnessReported)
		.filter((h) => h !== "not-sampled");
	const harness: EndoAdapterDispatchEvidenceV0["harnessReported"]["readOnly"] =
		samples.length === 0
			? "not-sampled"
			: samples.includes("writable")
				? "reported-writable"
				: samples.every((h) => h === "read-only")
					? "reported-at-every-sample"
					: "not-reported";
	if (declaredReadOnly) {
		gaps.push("read-only-not-os-enforced");
		if (harness === "reported-writable") gaps.push("harness-reported-writable");
		else if (harness !== "reported-at-every-sample") gaps.push("harness-read-only-not-reported");
	}

	// 5. Agent reports, advisory.
	const agentReported: EndoAdapterDispatchEvidenceV0["agentReported"] = { state: "read", reviews: [] };
	if (projectId !== null) {
		const reviews = new DevelopCoordinationReviewsStoreV0(root).readProject(projectId);
		if (!reviews.ok || reviews.problems.length > 0 || reviews.truncated) agentReported.state = "unreadable";
		if (reviews.ok)
			for (const r of reviews.reviews)
				if (r.attemptId === attemptId)
					agentReported.reviews.push({
						reviewId: r.reviewId,
						verdict: r.verdict,
						standing: r.standing,
						basis: r.basis,
						preObservationId: r.checkout.preObservationId,
						postObservationId: r.checkout.postObservationId,
					});
	}
	if (agentReported.state === "unreadable") gaps.push("reviews-unreadable");

	// 6. The operator's decision.
	let operatorAcceptance: EndoAdapterDispatchEvidenceV0["operatorAcceptance"] = { taskStatus: null, accepted: null };
	if (taskId !== null) {
		const tasks = new DevelopTasksStoreV0(root).read();
		const task = tasks.ok ? tasks.file.tasks.find((t) => t.id === taskId) : undefined;
		if (task !== undefined) operatorAcceptance = { taskStatus: task.status, accepted: task.status === "done" };
	}
	if (operatorAcceptance.accepted !== true) gaps.push("not-accepted");

	return {
		schemaVersion: ENDO_ADAPTER_DISPATCH_EVIDENCE_SCHEMA_V0,
		attemptId,
		readAtMs,
		authorization,
		transport,
		operatorDeclared,
		controllerObserved: { points, duringRun, duringTransport },
		osEnforced: {
			readOnly: "not-established",
			basis: "No operating-system write boundary around this session was observed; none is recorded.",
		},
		harnessReported: { readOnly: harness },
		agentReported,
		operatorAcceptance,
		candidateNow,
		gaps,
		notEstablished: [...NOT_ESTABLISHED],
	};
}
