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
import type {
	EndoDevelopAdapterAuthorizationV0,
	EndoDevelopAdapterOutcomeV0,
} from "../../protocol/develop-adapter-authorization.ts";
import {
	ENDO_ADAPTER_OBSERVATION_POINTS_V0,
	ENDO_ADAPTER_OBSERVATION_SHAPES_V0,
	ENDO_DEVELOP_ADAPTER_OBSERVATION_SCHEMA_V0,
	type EndoAdapterGitSettlementV0,
	type EndoAdapterHarnessAccessReportV0,
	type EndoAdapterHarnessReportBasisV0,
	type EndoAdapterNativeEscalationReportV0,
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
import {
	ENDO_NATIVE_INTERPRETATION_NOT_READ_V0,
	type EndoNativeEscalationEvidenceV0,
	endoNativeEscalationGapsV0,
	readEndoNativeEscalationRequestsV0,
} from "./native-escalation-evidence.ts";

/** What a recorder needs to observe: a bounded, never-throwing take (runtime/contracts/develop-observations.ts) and Endophasia's version. */
export interface EndoDispatchObserverV0 {
	/**
	 * Observe `directory`. When `cancellable` is true (REVIEW-PILOT-001B), aborting `signal` stops the read, and the promise resolves only
	 * once every Git process the read started directly has exited.
	 */
	take(directory: string, options?: { signal?: AbortSignal }): Promise<DevelopTakenObservationV0>;
	readonly version: string;
	readonly cancellable?: boolean;
}

/**
 * The most a cut-short observation of a cancellable observer waits for its Git child to be killed and reaped before recording
 * `not-confirmed`. 001B-R (F04): it is kept back from the observation's own bound (at most a quarter of it), never added to it, and a
 * non-cancellable observer is not waited for at all.
 */
export const ENDO_OBSERVATION_STOP_GRACE_MS_V0 = 2_000;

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
	/** REVIEW-PILOT-001B: where `harnessReported` came from, and the session's escalation mode, as sampled now. */
	readonly harnessReportBasis?: EndoAdapterHarnessReportBasisV0;
	readonly nativeEscalation?: EndoAdapterNativeEscalationReportV0;
	readonly store?: DevelopAdapterObservationsStoreV0;
	/**
	 * The longest this call waits for the observer, on top of the observer's own bound: past it the observation is recorded as
	 * `timed-out`. At zero or below Git is not run at all. The dispatcher passes what is left of the authority window.
	 */
	readonly timeoutMs?: number;
}): Promise<EndoAdapterObservationRecordingV0> {
	const recordedBy = ENDO_ADAPTER_OBSERVATION_SHAPES_V0[args.point][args.trigger];
	if (recordedBy === undefined) throw new TypeError(`trigger ${args.trigger} is not admitted at ${args.point}`);
	const unavailable = (reason: "git-failed" | "timed-out"): DevelopTakenObservationV0 => {
		const at = Date.now();
		return { startedAtMs: at, endedAtMs: at, result: { state: "unavailable", reason } };
	};
	let taken: DevelopTakenObservationV0;
	// REVIEW-PILOT-001B: what became of the Git processes. Stopping waiting is not stopping Git: only a cancellable observer that has
	// resolved after its abort is recorded as stopped and reaped.
	let git: EndoAdapterGitSettlementV0;
	if (args.timeoutMs !== undefined && args.timeoutMs <= 0) {
		taken = unavailable("timed-out");
		git = "not-run";
	} else {
		let timer: ReturnType<typeof setTimeout> | undefined;
		const stop = new AbortController();
		const TIMED_OUT = Symbol("timed-out");
		let take: Promise<DevelopTakenObservationV0 | null>;
		try {
			take = args.observer.take(args.binding.worktreePath, { signal: stop.signal }).catch(() => null);
		} catch {
			take = Promise.resolve(null);
		}
		// 001B-R (F04): a cancellable observer's stop and reap are counted inside the bound, so the bound is the whole wait: part of it is
		// kept back for them. A non-cancellable observer is never asked to stop, so nothing is kept back and nothing is waited for after it.
		const cancellable = args.observer.cancellable === true;
		const deadline = args.timeoutMs === undefined ? null : Date.now() + args.timeoutMs;
		const reserve =
			args.timeoutMs === undefined || !cancellable
				? 0
				: Math.min(ENDO_OBSERVATION_STOP_GRACE_MS_V0, Math.floor(args.timeoutMs / 4));
		const first =
			args.timeoutMs === undefined
				? await take
				: await Promise.race([
						take,
						new Promise<typeof TIMED_OUT>((resolve) => {
							timer = setTimeout(() => resolve(TIMED_OUT), (args.timeoutMs as number) - reserve);
						}),
					]);
		if (timer !== undefined) clearTimeout(timer);
		if (first !== TIMED_OUT) {
			taken = first ?? unavailable("git-failed");
			git = "settled";
		} else {
			taken = unavailable("timed-out");
			stop.abort();
			if (!cancellable) git = "not-confirmed";
			else {
				let grace: ReturnType<typeof setTimeout> | undefined;
				const ended = await Promise.race([
					take.then(() => true),
					new Promise<false>((resolve) => {
						grace = setTimeout(() => resolve(false), Math.max(0, (deadline as number) - Date.now()));
					}),
				]);
				if (grace !== undefined) clearTimeout(grace);
				// The direct Git child only: a runner kills and reaps the process it started, never the processes that one started.
				git = ended ? "stopped-and-reaped" : "not-confirmed";
			}
		}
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
		access: {
			declared: args.binding.declared,
			harnessReported: args.harnessReported,
			osEnforced: "not-established",
			...(args.harnessReportBasis === undefined ? {} : { harnessReportBasis: args.harnessReportBasis }),
			...(args.nativeEscalation === undefined ? {} : { nativeEscalation: args.nativeEscalation }),
		},
		observer: { tool: "endo", version: args.observer.version },
		startedAtMs: taken.startedAtMs,
		endedAtMs: taken.endedAtMs,
		result: taken.result,
		git,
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
		// REVIEW-PILOT-001B: a process apart from the session holds no harness: neither report is sampled.
		harnessReportBasis: "none",
		nativeEscalation: "not-sampled",
		binding: {
			attemptId: a.attemptId,
			authorizationId: a.authorizationId,
			proposalDigest: a.proposalDigest,
			assignmentId: a.assignmentId,
			assignmentRevision: a.assignmentRevision,
			worktreePath: a.worktreePath,
			// R2: the repository only when it can still be established independently; otherwise no claim is made (null).
			expectedCommonDir: (() => {
				const ref = endoAdapterRecordReferenceV0(coord.file, assignment, a);
				return ref.repository.state === "verified" ? ref.repository.commonDir : null;
			})(),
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

/**
 * Where the observed worktree stands to the one authorised. `unknown`: no usable observation. `path-only` (R2): the observed worktree is
 * the authorised path, but the repository it had to be in can no longer be established independently, so it is not compared.
 */
export type EndoWorkspaceIdentityV0 = "matches" | "differs" | "path-only" | "unknown";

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
 * The tree at one point against the tree at a later one. `no-difference-observed` is exactly that: two snapshots read the same. It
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
	/**
	 * The record's binding (R2, `endoCheckAdapterObservationBindingV0`, shared with `endo review record --attempt`):
	 * - `matches`: bound to the authorisation, and its target, access intent and repository agree with the assignment's.
	 * - `repository-unverified`: as `matches`, except that the repository the worktree had to be in can no longer be established from
	 *   any record but the observations themselves (the sibling's registration is gone, or was made after the dispatch).
	 * - `assignment-unverified`: bound to the authorisation, but the assignment could not be read, so nothing else was checked.
	 * - `mismatch`: not this dispatch's evidence. `unchecked`: no authorisation to check against.
	 * Only `matches` is fully verified; the two `-unverified` states stay usable as evidence, each with a gap.
	 */
	binding: EndoAdapterBindingV0;
	/** The repository part of the binding: `verified`, `not-applicable` (none was expected), `unavailable`, `mismatch`, or `unchecked`. */
	repository: EndoAdapterRepositoryAuthorityV0 | "unchecked";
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
	/**
	 * 001B-R (F06): what became of the point's Git processes (`settled`, `stopped-and-reaped`, `not-confirmed`, `not-run`), or
	 * `not-recorded` for a record older than REVIEW-PILOT-001B. `not-confirmed`: a Git read the controller stopped waiting for may still
	 * have been running when the harness was written to. `stopped-and-reaped` is the direct Git child only, never its descendants.
	 */
	git: EndoAdapterGitSettlementV0 | "not-recorded" | null;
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
		| { state: "absent" }
		/** `unreadable`: a file at a record's name is not usable; `conflicting`: both an abort and an outcome are recorded; `misbound`: one
		 * names another authorisation. */
		/**
		 * `misbound`: the record names another authorisation, assignment, harness, source, session or instance than the authorisation.
		 * 001B-R2 (A2) `inconsistent`: its status contradicts its own fields as the dispatcher writes them (an accepted outcome carries a
		 * disposition and no refusal code; a refused one only a refusal code; an unknown one none of them).
		 */
		| { state: "damaged"; reason: "unreadable" | "conflicting" | "misbound" | "inconsistent" }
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
		/** post-transport against after-run (what changed after the send returned, even when pre-transport is not usable). */
		afterTransport: EndoBetweenV0;
	};
	/** 3. An operating-system restriction on writes: never established by this slice. */
	osEnforced: { readOnly: "not-established"; basis: string };
	/**
	 * 4. What the harness's own runtime reported of its sandbox, per point where it was sampled. For Codex this is the effective policy
	 * Codex reported when the thread started, re-read at each point: Codex is not asked again, and a later settings change is not seen.
	 */
	harnessReported: {
		readOnly: "reported-at-every-sample" | "not-reported" | "reported-writable" | "not-sampled";
		/** R02: where each sampled report came from; `codex-thread-start` is the thread/start policy re-read, never a fresh reading. */
		basis: ("codex-thread-start" | "none" | "not-recorded")[];
	};
	/**
	 * 4b. Native escalation (REVIEW-PILOT-001B): the session's reported mode, the requests its event stream recorded in the dispatch's
	 * window, and how each was resolved. A refused request does not show that nothing was written.
	 */
	nativeEscalation: EndoNativeEscalationEvidenceV0;
	/** 5. What agents said: advisory reviews naming this attempt. Never a receipt, never acceptance. */
	agentReported: {
		/** `not-read`: no project to read reviews from (no usable authorisation or assignment). Never "no reviews". */
		state: "read" | "unreadable" | "not-read";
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
	"That nothing was written between two observations that read the same: a file written and removed, a commit made and reset, or a write outside the worktree (another directory, the Git directory's reflogs and objects, the home directory), or a write to a path Git ignores inside the worktree (or to the ignore rules themselves) is not seen.",
	"Who wrote any byte: an observation names no writer. The operator, an editor, a hook or another agent can change the same worktree.",
	"That the run had ended at an `operator-command` after-run point: the operator chose when to observe.",
	"That the reviewer read the candidate, or that any finding, verdict or claimed check in a review is true.",
	"That any record was written only by its named writer: these are files of the same local account.",
	"Acceptance: only the task's status records the operator's decision, and nothing here changes it.",
	"That Codex obeyed a refusal of a native request, or that a refused request led to no write: the refusal is Endophasia's answer, and what followed is seen, if at all, only in the Git observations.",
	"That the native request list is complete outside the session's event stream, or that a request outside the dispatch's window was not this attempt's: the list runs from the authorisation to the after-run observation (or the read), plus later requests naming the authorised instance and the dispatched turn. An empty list is an empty record only when the stream was read whole and its native history interpreted whole; it is never an observation that Codex asked for nothing.",
	"That Codex's sandbox report was current: it is the policy Codex reported when the thread started, re-read at each point; Codex is not asked again.",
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

export type EndoAdapterBindingV0 =
	| "matches"
	| "repository-unverified"
	| "assignment-unverified"
	| "mismatch"
	| "unchecked";
export type EndoAdapterRepositoryAuthorityV0 = "verified" | "not-applicable" | "unavailable" | "mismatch";

/**
 * What a record is checked against (R2): the authorisation (write-once, the operator's approval) and the assignment it names, read from
 * the operator's coordination file. Its target candidate, worktree path and access intent are set when it is created and never rewritten;
 * candidates are never rewritten once declared. A record's own copies of these are claims, never the reference.
 *
 * The repository is the exception: a registered sibling's repository lives only in its registration, which the operator may remove (or
 * make again) after the dispatch, and no dispatch-time record keeps it. It is `verified` only from a registration that still exists and
 * predates the authorisation, or from the pinned Git candidate of an assignment on the project's path; otherwise `unavailable`, and the
 * records' own claims are never taken in its place.
 */
export interface EndoAdapterRecordReferenceV0 {
	readonly projectId: string;
	readonly assignmentId: string;
	readonly worktreePath: string;
	readonly target: EndoAdapterObservationTargetV0 | null;
	readonly declared: EndoAssignmentV0["workspace"]["accessIntent"];
	readonly repository:
		| { readonly state: "verified"; readonly commonDir: string }
		| { readonly state: "not-applicable" }
		| { readonly state: "unavailable"; readonly reason: string };
}

export function endoAdapterRecordReferenceV0(
	file: Pick<EndoDevelopCoordinationFileV0, "registeredWorktrees" | "taskCandidates">,
	assignment: Pick<EndoAssignmentV0, "assignmentId" | "projectId" | "workspace" | "targetCandidate">,
	authorization: Pick<EndoDevelopAdapterAuthorizationV0, "recordedAtMs">,
): EndoAdapterRecordReferenceV0 {
	const target = endoAssignmentTargetV0(file, assignment);
	let repository: EndoAdapterRecordReferenceV0["repository"];
	if (assignment.workspace.registration === "registered-sibling") {
		const reg = (file.registeredWorktrees ?? []).find(
			(w) => w.projectId === assignment.projectId && w.worktreePath === assignment.workspace.worktreePath,
		);
		repository =
			reg === undefined
				? {
						state: "unavailable",
						reason:
							"the sibling worktree's registration is gone, and no other record keeps the repository it was registered in",
					}
				: reg.registeredAtMs > authorization.recordedAtMs
					? {
							state: "unavailable",
							reason:
								"the sibling worktree was registered again after the dispatch; the registration it was dispatched under is gone",
						}
					: { state: "verified", commonDir: reg.commonDir };
	} else
		repository =
			target?.kind === "git-commit"
				? { state: "verified", commonDir: target.commonDir }
				: { state: "not-applicable" };
	return {
		projectId: assignment.projectId,
		assignmentId: assignment.assignmentId,
		worktreePath: assignment.workspace.worktreePath,
		target,
		declared: assignment.workspace.accessIntent,
		repository,
	};
}

/**
 * The binding of one observation record (R2): the single check shared by the evidence reading and `endo review record --attempt`.
 * `reference` null: the assignment could not be read, so only the authorisation is checked (`assignment-unverified`).
 */
export function endoCheckAdapterObservationBindingV0(
	record: EndoDevelopAdapterObservationV0,
	authorization: Pick<
		EndoDevelopAdapterAuthorizationV0,
		| "attemptId"
		| "authorizationId"
		| "proposalDigest"
		| "projectId"
		| "assignmentId"
		| "assignmentRevision"
		| "worktreePath"
	>,
	reference: EndoAdapterRecordReferenceV0 | null,
): {
	binding: Exclude<EndoAdapterBindingV0, "unchecked">;
	repository: EndoAdapterRepositoryAuthorityV0 | "unchecked";
	reasons: string[];
} {
	const reasons: string[] = [];
	if (!endoAdapterObservationBoundToV0(record, authorization)) reasons.push("not bound to the authorisation");
	if (reference === null)
		return reasons.length > 0
			? { binding: "mismatch", repository: "unchecked", reasons }
			: { binding: "assignment-unverified", repository: "unchecked", reasons: ["the assignment could not be read"] };
	if (
		authorization.assignmentId !== reference.assignmentId ||
		authorization.projectId !== reference.projectId ||
		authorization.worktreePath !== reference.worktreePath
	)
		reasons.push("the authorisation does not name this assignment, its project or its worktree");
	if (!sameTarget(record.target, reference.target)) reasons.push("its target is not the assignment's");
	if (record.access.declared !== reference.declared) reasons.push("its declared access is not the assignment's");
	let repository: EndoAdapterRepositoryAuthorityV0;
	if (reference.repository.state === "verified")
		repository = record.expectedCommonDir === reference.repository.commonDir ? "verified" : "mismatch";
	else if (reference.repository.state === "not-applicable")
		repository = record.expectedCommonDir === null ? "not-applicable" : "mismatch";
	else repository = "unavailable";
	if (repository === "mismatch") reasons.push("its repository is not the assignment's");
	if (reasons.length > 0) return { binding: "mismatch", repository, reasons };
	return repository === "unavailable"
		? {
				binding: "repository-unverified",
				repository,
				reasons: [reference.repository.state === "unavailable" ? reference.repository.reason : ""],
			}
		: { binding: "matches", repository, reasons };
}

/**
 * Whether an observation record names this authorisation: its id, its proposal, its assignment and approved revision, and the worktree
 * path it authorised. Shared by the evidence reading and `endo review record --attempt`.
 */
export function endoAdapterObservationBoundToV0(
	record: EndoDevelopAdapterObservationV0,
	authorization: Pick<
		EndoDevelopAdapterAuthorizationV0,
		"attemptId" | "authorizationId" | "proposalDigest" | "assignmentId" | "assignmentRevision" | "worktreePath"
	>,
): boolean {
	return (
		record.attemptId === authorization.attemptId &&
		record.authorizationId === authorization.authorizationId &&
		record.proposalDigest === authorization.proposalDigest &&
		record.assignmentId === authorization.assignmentId &&
		record.assignmentRevision === authorization.assignmentRevision &&
		record.directory === authorization.worktreePath
	);
}

function sameTarget(a: EndoAdapterObservationTargetV0 | null, b: EndoAdapterObservationTargetV0 | null): boolean {
	if (a === null || b === null) return a === b;
	if (a.kind !== b.kind || a.taskId !== b.taskId || a.candidateId !== b.candidateId) return false;
	if (a.kind === "git-commit" && b.kind === "git-commit")
		return a.commonDir === b.commonDir && a.commitSha === b.commitSha && a.treeSha === b.treeSha;
	return true;
}

function workspaceOf(
	record: EndoDevelopAdapterObservationV0,
	reference: EndoAdapterRecordReferenceV0 | null,
): EndoWorkspaceIdentityV0 {
	const r = record.result;
	if (r.state !== "observed") return "unknown";
	if (r.repository.worktree !== record.directory) return "differs";
	// The repository is compared only with an independent reference: never with the record's own claim (R2).
	if (reference === null || reference.repository.state === "unavailable") return "path-only";
	if (reference.repository.state === "verified" && r.repository.commonDir !== reference.repository.commonDir)
		return "differs";
	return "matches";
}

/** Where an observation's tree stands to its target (`reference`'s, else the record's own): shared by the evidence and the dispatcher. */
export function endoAdapterObservationTargetRelationV0(
	record: EndoDevelopAdapterObservationV0,
	reference: EndoAdapterRecordReferenceV0 | null,
): EndoTargetRelationV0 {
	return targetOf(record, reference);
}

function targetOf(
	record: EndoDevelopAdapterObservationV0,
	reference: EndoAdapterRecordReferenceV0 | null,
): EndoTargetRelationV0 {
	const t = reference === null ? record.target : reference.target;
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
 * Two observed states of one worktree compared without Git. Every definite difference is looked for first, and any one makes the result
 * `changed`: a different HEAD (commit, tree or branch); a path listed on a side whose list is whole (not truncated) and absent from the
 * other side's list; different areas at a path listed on two whole lists; different content read at a path listed on both. A truncated
 * list is a subset of what Git showed, so a path missing from it proves nothing. Only when no difference is found do a truncated list,
 * index entries Git hides (assume-unchanged, skip-worktree), a submodule or an unread path leave the result `unknown`; never `same`.
 */
export function endoCompareObservedStatesV0(
	x: EndoObservedStateV0,
	y: EndoObservedStateV0,
): "changed" | "same" | "unknown" {
	if (
		x.revision.commit !== y.revision.commit ||
		x.revision.tree !== y.revision.tree ||
		x.revision.branch !== y.revision.branch
	)
		return "changed";
	const xs = new Map(x.changes.map((c) => [c.path, c]));
	const ys = new Map(y.changes.map((c) => [c.path, c]));
	// A path one side listed that the other side's whole list does not have.
	if (!y.truncated && x.changes.some((c) => !ys.has(c.path))) return "changed";
	if (!x.truncated && y.changes.some((c) => !xs.has(c.path))) return "changed";
	let unknown = x.truncated || y.truncated || x.flaggedEntries || y.flaggedEntries || x.submodule || y.submodule;
	for (const c of x.changes) {
		const d = ys.get(c.path);
		if (d === undefined) continue;
		// Areas are compared only between whole lists: a list cut by the bound may hold a path with only some of its areas.
		if (!x.truncated && !y.truncated && c.areas.join() !== d.areas.join()) return "changed";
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
	const compared = endoCompareObservedStatesV0(x, y);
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
/**
 * 001B-R2 (A2) / 001B-R3 (R2-2): whether an outcome record is one its writer can write, and whether it starts a turn. The writer is
 * `dispatchEndoAssignmentAttemptV0` (unchanged since E2, `2263b63067`): an accepted outcome carries the adapter's disposition, turn and
 * receipt, no refusal code and no reason; a refused one only a refusal code (and perhaps a reason); an unknown one none of them.
 *
 * Codex adds its own adapter's acceptances, the only ones it has written since it was introduced (`b28292b6f3`): `turn-started`
 * with a turn (a prompt), `steered` (a steer) and `interrupt-accepted` (a stop), all without a receipt. 001B-R4 (R3-F04): a steer and
 * an interrupt name a turn too, the one they act on: the steer's from `turn/steer`'s required reply, the interrupt's from its target,
 * so either without a turn is one the writer cannot write. Only `turn-started` starts the turn this dispatch is about: a steer or an
 * interrupt names a turn that was already running. This is the explicit compatibility policy: every Codex outcome written since then
 * fits it, so none is rejected for its age. Pi is held to the generic rules only.
 */
export function endoAdapterOutcomeContractV0(o: EndoDevelopAdapterOutcomeV0): {
	consistent: boolean;
	startsTurn: boolean;
} {
	const generic =
		o.status === "accepted"
			? o.disposition !== null && o.refusalCode === null && o.reason === null
			: o.status === "refused"
				? o.turnId === null && o.disposition === null && o.receiptId === null && o.refusalCode !== null
				: o.turnId === null && o.disposition === null && o.receiptId === null && o.refusalCode === null;
	if (!generic) return { consistent: false, startsTurn: false };
	if (o.harnessFamily !== "codex" || o.status !== "accepted") return { consistent: true, startsTurn: false };
	const codex =
		o.receiptId === null &&
		o.turnId !== null &&
		(o.disposition === "turn-started" || o.disposition === "steered" || o.disposition === "interrupt-accepted");
	return { consistent: codex, startsTurn: codex && o.disposition === "turn-started" };
}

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

	// The transport's end: an abort record or an outcome record, never both, each naming this authorisation. Anything else is damaged.
	const authId = auth.state === "present" ? auth.record.authorizationId : null;
	// 001B-R2 (A2): an outcome is this dispatch's only if it names the authorisation's harness, source, session and instance too, and it
	// is consistent with itself as the one writer (`assignment-dispatch.ts`, unchanged since E2) writes it.
	const outcomeMisbound =
		auths.outcome.state === "present" &&
		auth.state === "present" &&
		(auths.outcome.record.harnessFamily !== auth.record.harnessFamily ||
			auths.outcome.record.source !== auth.record.source ||
			auths.outcome.record.sessionKey !== auth.record.sessionKey ||
			auths.outcome.record.instanceId !== auth.record.instanceId);
	const contract = auths.outcome.state === "present" ? endoAdapterOutcomeContractV0(auths.outcome.record) : null;
	const outcomeInconsistent = contract !== null && !contract.consistent;
	const transport: EndoAdapterDispatchEvidenceV0["transport"] =
		auths.abort.state === "problem" || auths.outcome.state === "problem"
			? { state: "damaged", reason: "unreadable" }
			: auths.abort.state === "present" && auths.outcome.state === "present"
				? { state: "damaged", reason: "conflicting" }
				: (auths.abort.state === "present" &&
							auth.state === "present" &&
							(auths.abort.record.authorizationId !== auth.record.authorizationId ||
								auths.abort.record.assignmentId !== auth.record.assignmentId)) ||
						(auths.outcome.state === "present" &&
							authId !== null &&
							auths.outcome.record.authorizationId !== authId) ||
						outcomeMisbound
					? { state: "damaged", reason: "misbound" }
					: outcomeInconsistent
						? { state: "damaged", reason: "inconsistent" }
						: auths.abort.state === "present"
							? { state: "aborted-before-transport" }
							: auths.outcome.state === "present"
								? { state: "recorded", status: auths.outcome.record.status, consequenceObserved: false }
								: { state: "absent" };
	if (transport.state === "recorded" && transport.status !== "accepted") gaps.push(`transport-${transport.status}`);
	if (transport.state === "absent" && auth.state === "present") gaps.push("transport-outcome-absent");
	if (transport.state === "damaged") gaps.push("transport-record-damaged");
	// 001B-R3 (R2-2): an acceptance the writer can write, but not a prompt start (a Codex interrupt or steer): it names no new turn.
	// 001B-R4 (R3-F04): a Codex acceptance that started no turn (a steer or an interrupt). Pi's acceptances never name a turn, so
	// this says nothing about them.
	if (
		transport.state === "recorded" &&
		transport.status === "accepted" &&
		contract !== null &&
		!contract.startsTurn &&
		auths.outcome.state === "present" &&
		auths.outcome.record.harnessFamily === "codex"
	)
		gaps.push("transport-accepted-without-prompt-start");

	// Declarations now, from the operator's coordination file; the assignment's fixed fields there are the reference for the records.
	let operatorDeclared: EndoAdapterDispatchEvidenceV0["operatorDeclared"] = null;
	let candidateNow: EndoAdapterDispatchEvidenceV0["candidateNow"] = "unknown";
	let reference: EndoAdapterRecordReferenceV0 | null = null;
	const coord = new DevelopCoordinationStoreV0(root).read();
	const assignmentId = auth.state === "present" ? auth.record.assignmentId : null;
	const assignment =
		coord.ok && assignmentId !== null
			? coord.file.assignments.find((x) => x.assignmentId === assignmentId)
			: undefined;
	if (assignment !== undefined && coord.ok) {
		operatorDeclared = {
			role: assignment.participant.role,
			accessIntent: assignment.workspace.accessIntent,
			worktreePath: assignment.workspace.worktreePath,
			targetCandidate: assignment.targetCandidate,
			assignmentState: assignment.state,
			assignmentRevision: assignment.revision,
		};
		if (auth.state === "present") reference = endoAdapterRecordReferenceV0(coord.file, assignment, auth.record);
		const pinned = assignment.targetCandidate;
		if (pinned === null) candidateNow = "no-target";
		else {
			const entry = coord.file.taskCandidates.find(
				(t) => t.projectId === assignment.projectId && t.taskId === pinned.taskId,
			);
			candidateNow = entry?.currentCandidateId === pinned.candidateId ? "current" : "not-current";
		}
	} else if (assignmentId !== null) gaps.push("assignment-unreadable");
	if (candidateNow === "not-current") gaps.push("candidate-not-current");

	// The observation records, each checked against the authorisation it claims and, when readable, against the assignment's fixed
	// fields. A record that disagrees with either is not this dispatch's evidence: it is shown, never compared or counted.
	const reads = DevelopAdapterObservationsStoreV0.forRoot(root).read(attemptId);
	const usable: Partial<Record<EndoAdapterObservationPointV0, EndoDevelopAdapterObservationV0>> = {};
	// R2: the repository claims of every record bound to the authorisation whose repository has no independent reference.
	const repositoryClaims = new Set<string>();
	let inconsistent = false;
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
				repository: "unchecked",
				state: null,
				workspace: "unknown",
				target: "unknown",
				harnessReported: null,
				git: null,
			};
		const r = read.record;
		const checked = auth.state === "present" ? endoCheckAdapterObservationBindingV0(r, auth.record, reference) : null;
		// Bound to the authorisation, yet disagreeing with the assignment: the records and the coordination file tell different stories.
		if (
			checked !== null &&
			checked.binding === "mismatch" &&
			auth.state === "present" &&
			endoAdapterObservationBoundToV0(r, auth.record)
		)
			inconsistent = true;
		const binding: EndoAdapterBindingV0 = checked === null ? "unchecked" : checked.binding;
		if (
			checked?.repository === "unavailable" &&
			r.expectedCommonDir !== null &&
			auth.state === "present" &&
			endoAdapterObservationBoundToV0(r, auth.record)
		)
			repositoryClaims.add(r.expectedCommonDir);
		if (binding === "matches" || binding === "repository-unverified" || binding === "assignment-unverified")
			usable[point] = r;
		return {
			point,
			record: "recorded",
			problem: null,
			id: r.id,
			trigger: r.trigger,
			recordedBy: r.recordedBy,
			startedAtMs: r.startedAtMs,
			binding,
			repository: checked === null ? "unchecked" : checked.repository,
			state: stateView(r.result),
			workspace: workspaceOf(r, reference),
			target: targetOf(r, reference),
			harnessReported: r.access.harnessReported,
			git: r.git ?? "not-recorded",
		};
	});
	// R2: with no independent repository, the records bound to the authorisation must at least agree with one another (a null claim, made
	// by an after-run record taken once the repository could no longer be established, claims nothing). Which one is wrong cannot be
	// told, so a disagreement sets every one of them apart. Records that agree are still only `repository-unverified`: a consistent
	// rewrite of all of them is not detectable without an independent record of the repository.
	if (repositoryClaims.size > 1) {
		inconsistent = true;
		for (const p of points.filter((x) => x.binding === "repository-unverified")) {
			p.binding = "mismatch";
			p.repository = "mismatch";
			delete usable[p.point];
		}
	}
	if (inconsistent) gaps.push("target-binding-inconsistent");
	if (points.some((p) => p.binding === "repository-unverified")) gaps.push("repository-identity-unavailable");
	for (const p of points) {
		if (p.record === "absent") gaps.push(`${p.point}-not-observed`);
		else if (p.record === "damaged") gaps.push(`${p.point}-damaged`);
		else if (p.binding === "mismatch") gaps.push(`${p.point}-binding-mismatch`);
		else if (p.binding === "unchecked") gaps.push(`${p.point}-binding-unchecked`);
		else if (p.state?.state === "unavailable") gaps.push(`${p.point}-unavailable`);
	}
	// Every usable observation (`matches`, `repository-unverified`, `assignment-unverified`) reports its workspace difference; a misbound,
	// damaged or set-apart one never does (RP001A-R2-F09).
	for (const p of points)
		if (usable[p.point] !== undefined && p.workspace === "differs") gaps.push(`${p.point}-workspace-differs`);
	// 001B-R (F06): a usable point whose Git read was given up on without confirming that Git stopped.
	for (const p of points)
		if (usable[p.point] !== undefined && p.git === "not-confirmed") gaps.push(`${p.point}-git-not-confirmed`);
	const pre = usable["pre-transport"] ?? null;
	const post = usable["post-transport"] ?? null;
	const afterRun = usable["after-run"] ?? null;
	const preView = points.find((p) => p.point === "pre-transport") as EndoAdapterPointViewV0;
	// Only an observed tree of a Git candidate can be "not at the candidate"; unavailable and protected candidates say so elsewhere.
	if (
		pre !== null &&
		pre.result.state === "observed" &&
		preView.target !== "no-target" &&
		preView.target !== "not-a-git-candidate" &&
		preView.target !== "at-candidate-clean"
	)
		// 001B-R2 (A5): an observation at the candidate that could not see everything (index entries Git hides) is inconclusive, not a
		// mismatch: it found nothing contrary and could not cover the whole tree. A positive difference stays `not-at-candidate`.
		gaps.push(
			preView.target === "at-candidate-incomplete"
				? "pre-transport-candidate-inconclusive"
				: "pre-transport-not-at-candidate",
		);
	if (afterRun?.trigger === "operator-command") gaps.push("after-run-timing-not-established");
	const duringRun = between(pre, afterRun);
	const duringTransport = between(pre, post);
	const afterTransport = between(post, afterRun);
	const intervals = [duringRun, duringTransport, afterTransport];
	if (intervals.includes("changed")) gaps.push("worktree-changed-after-dispatch");
	if (intervals.includes("different-worktree")) gaps.push("worktree-identity-changed-after-dispatch");
	// The run's interval: pre-transport to after-run, or post-transport to after-run when pre-transport is not usable.
	if (
		duringRun === "not-comparable-incomplete" ||
		(duringRun === "not-comparable-missing" && afterTransport === "not-comparable-incomplete")
	)
		gaps.push("run-interval-not-comparable");
	if (duringTransport === "not-comparable-incomplete") gaps.push("transport-interval-not-comparable");

	// 3 and 4: enforcement and the harness's own report. A read-only declaration is taken from the coordination file or, when that is
	// unreadable, from the usable records, so an unreadable file never drops these gaps.
	const declaredReadOnly =
		operatorDeclared?.accessIntent === "read-only-intended" ||
		Object.values(usable).some((r) => r.access.declared === "read-only-intended");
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
	const basis = [
		...new Set(
			Object.values(usable)
				.filter((r) => r.access.harnessReported !== "not-sampled")
				.map((r) => r.access.harnessReportBasis ?? "not-recorded"),
		),
	].sort();

	// 4b. Native escalation (REVIEW-PILOT-001B). Only a Codex authorisation has native requests to read.
	const modes = Object.values(usable)
		.map((r) => r.access.nativeEscalation)
		.filter((m) => m !== "not-sampled");
	const nativeEscalation: EndoNativeEscalationEvidenceV0 = {
		session:
			modes.length === 0
				? "not-sampled"
				: modes.every((m) => m === "refused-for-session")
					? "refused-for-session-at-every-sample"
					: modes.includes("operator-decided")
						? "operator-decided"
						: "not-reported",
		stream: "not-read",
		streamReasons: [],
		window: null,
		requests: [],
		beyondWindow: { listed: 0, listedThisTurn: 0, listedSession: 0, notListed: 0 },
		interpretation: ENDO_NATIVE_INTERPRETATION_NOT_READ_V0,
		consequence: "not-observed-by-native-records",
	};
	if (auth.state === "present" && auth.record.harnessFamily === "codex") {
		// The window ends at the after-run observation, which is when the operator chose to look, not when the turn ended (001B-R F03):
		// a later request naming the authorised instance and the dispatched turn is still read.
		const toMs = afterRun?.startedAtMs ?? readAtMs;
		const read = readEndoNativeEscalationRequestsV0({
			// 001B-R3 (R2-1): the authorised session, from the authorisation, is the reference for every request's thread.
			session: { source: auth.record.source, sessionKey: auth.record.sessionKey },
			root,
			attachmentId: auth.record.attachmentId,
			instanceId: auth.record.instanceId,
			// 001B-R (F02): the dispatched turn only from an outcome bound to this authorisation (transport `recorded`): a misbound or
			// conflicting outcome names no turn of this attempt.
			// 001B-R2 (A2): and only from an accepted one, consistent with the authorisation and with itself.
			turnId:
				transport.state === "recorded" &&
				transport.status === "accepted" &&
				auths.outcome.state === "present" &&
				contract?.startsTurn === true
					? auths.outcome.record.turnId
					: null,
			fromMs: auth.record.recordedAtMs,
			toMs,
			now,
		});
		nativeEscalation.stream = read.stream;
		nativeEscalation.streamReasons = read.reasons;
		nativeEscalation.window = {
			fromMs: auth.record.recordedAtMs,
			toMs,
			end: afterRun === null ? "read-time" : "after-run-observation",
		};
		nativeEscalation.requests = read.requests;
		nativeEscalation.beyondWindow = read.beyondWindow;
		nativeEscalation.interpretation = read.interpretation;
		gaps.push(
			...endoNativeEscalationGapsV0(nativeEscalation).filter(
				(g) => declaredReadOnly || g !== "native-escalation-open",
			),
		);
	}

	// 5. Agent reports, advisory. The project and task are the authorisation's (write-once), else the assignment's.
	const projectId = auth.state === "present" ? auth.record.projectId : (assignment?.projectId ?? null);
	const taskId = auth.state === "present" ? auth.record.taskId : (assignment?.taskId ?? null);
	const agentReported: EndoAdapterDispatchEvidenceV0["agentReported"] = { state: "not-read", reviews: [] };
	if (projectId !== null) {
		const reviews = new DevelopCoordinationReviewsStoreV0(root).readProject(projectId);
		agentReported.state = !reviews.ok || reviews.problems.length > 0 || reviews.truncated ? "unreadable" : "read";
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
	if (agentReported.state === "not-read") gaps.push("reviews-not-read");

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
		controllerObserved: { points, duringRun, duringTransport, afterTransport },
		osEnforced: {
			readOnly: "not-established",
			basis: "No operating-system write boundary around this session was observed; none is recorded.",
		},
		harnessReported: { readOnly: harness, basis },
		nativeEscalation,
		agentReported,
		operatorAcceptance,
		candidateNow,
		gaps,
		notEstablished: [...NOT_ESTABLISHED],
	};
}
