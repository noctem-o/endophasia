/**
 * `endo assign ...`, `endo dep ...`, `endo candidate ...`: the operator's coordination metadata (`<root>/develop/coordination.json`,
 * storage/develop-coordination.ts; docs/designs/coordinator-assignment-implementation.md).
 *
 * Every mutating command is an explicit operator act with a revision precondition (`--revision`): the coordination FILE revision for a
 * creation (assign create, dep add, candidate declare), the RECORD revision for a change to one record. A stale revision is refused and
 * nothing is written. Each command prints one canonical JSON document on stdout: the result, or `{ "refusal": { code, ... } }` followed
 * by a one-line error on stderr and exit status 1.
 *
 * Nothing here launches a model turn, dispatches or prepares an attempt, grants or answers a native approval, interrupts or attaches to a
 * session, checks out, creates or deletes a worktree, or changes a task. An assignment is not an authorisation; readiness is not
 * permission to execute. A session association recorded here is the operator's declaration (`operator-declared`), never an observation
 * of a live session. These commands are not exposed to the Coordinator, whose only tool reads status.
 */

import { escapeCodexCommandForDisplayV0 } from "../adapters/codex/native-approvals.ts";
import { DevelopCoordinationGitV0, resolveProtectedCandidateV0 } from "../adapters/develop/coordination.ts";
import {
	endoAdapterRecordReferenceV0,
	endoCheckAdapterObservationBindingV0,
	readEndoAdapterDispatchEvidenceV0,
	recordEndoAfterRunObservationV0,
} from "../adapters/develop/dispatch-observations.ts";
import { ENDO_NATIVE_SETTLED_RESOLUTIONS_V0 } from "../adapters/develop/native-escalation-evidence.ts";
import { ENDO_ATTEMPT_ID_PATTERN_V0 } from "../protocol/develop-attempts.ts";
import {
	ENDO_ACCESS_INTENTS_V0,
	ENDO_DEPENDENCY_CONDITIONS_V0,
	ENDO_HARNESS_FAMILIES_V0,
	ENDO_PARTICIPANT_ROLES_V0,
	type EndoAccessIntentV0,
	type EndoDependencyConditionV0,
	type EndoIntendedHarnessFamilyV0,
	type EndoParticipantRoleV0,
	type EndoRegisteredWorktreeV0,
} from "../protocol/develop-coordination.ts";
import {
	ENDO_ADVISORY_FINDING_SEVERITIES_V0,
	ENDO_ADVISORY_REVIEW_VERDICTS_V0,
	type EndoAdvisoryFindingSeverityV0,
	type EndoAdvisoryReviewFindingV0,
	type EndoAdvisoryReviewVerdictV0,
} from "../protocol/develop-coordination-reviews.ts";
import { ENDO_PROJECT_ID_PATTERN_V0, type EndoDevelopProjectV0 } from "../protocol/develop-tasks.ts";
import { canonicalEndoJsonV0 } from "../runtime/contracts/canonical-json.ts";
import { readEndoCoordinatorCoordinationV0 } from "../storage/coordinator-coordination.ts";
import { DevelopAdapterAuthorizationsStoreV0 } from "../storage/develop-adapter-authorizations.ts";
import { DevelopAdapterObservationsStoreV0 } from "../storage/develop-adapter-observations.ts";
import {
	DevelopCoordinationStoreV0,
	type EndoAssignmentSpecV0,
	type EndoCoordinationResultV0,
} from "../storage/develop-coordination.ts";
import { DevelopCoordinationReviewsStoreV0 } from "../storage/develop-coordination-reviews.ts";
import { DevelopTasksStoreV0 } from "../storage/develop-tasks.ts";
import { endoTerminalDispatchObserverV0 } from "./assignment-dispatch-terminal.ts";
import { flagsOf } from "./develop-tasks.ts";
import { endoVersionV0 } from "./help.ts";

const NO_AUTHORITY =
	"coordination metadata only: this grants no execution authority, dispatches nothing, and does not change the task; readiness is not permission to execute.\n";

const REFUSALS: Readonly<Record<string, string>> = {
	"not-found": "no such project, task, assignment, dependency, candidate or attempt",
	"stale-revision": "the record changed since that revision; read it again",
	"stale-evidence":
		"observed execution evidence changed since that digest; run endo assign show and re-verify before clearing the hazard",
	"invalid-transition": "that change is not allowed from the record's current state",
	"bad-request": "the input was not acceptable",
	limit: "a limit of the coordination file was reached",
	duplicate: "that already exists",
	"dependency-cycle": "that dependency would create a cycle",
	"cross-project": "that crosses a project, task or repository boundary",
	"worktree-write-overlap":
		"another writable assignment (active, or ended with liveness unverified) uses that worktree; pass --allow-shared-worktree to acknowledge sharing it",
	"worktree-not-registered":
		"that sibling worktree is not explicitly registered or failed validation; register it with `endo worktree register`",
	"synthetic-not-admitted": "a synthetic (test-*) session source cannot be associated with an assignment",
	"unsupported-source": "that session source cannot be recorded by this version",
	unsupported: "that operation is not supported by this version",
	unreadable: "the coordination file exists but cannot be used; it was not changed",
	"tasks-unreadable": "the task file cannot be read; nothing was changed",
	"attempts-unreadable": "the attempt records cannot be read; nothing was changed",
	busy: "another process is writing the coordination file; try again",
	"storage-failed": "the coordination file could not be written; nothing was changed",
	"not-authorized": "that attempt has no adapter authorisation: it was not dispatched through the governed dispatcher",
	"already-observed": "that point is already recorded for this attempt; the first observation is kept",
	"worktree-changed": "the coordination file no longer names the authorised worktree; nothing was observed",
	"commit-uncertain":
		"the coordination file was replaced but its durability could not be confirmed; read it again before acting on it",
};

const print = (value: unknown): void => {
	process.stdout.write(`${canonicalEndoJsonV0(JSON.parse(JSON.stringify(value)) as never)}\n`);
};

function refuse(code: string, detail?: string, reason?: string): never {
	print({
		refusal: { code, ...(reason === undefined ? {} : { reason }), ...(detail === undefined ? {} : { detail }) },
	});
	throw new Error(
		`${code}: ${REFUSALS[code] ?? code}${reason === undefined ? "" : ` (${reason})`}${detail === undefined ? "" : ` — ${detail}`}`,
	);
}

function done<T>(result: EndoCoordinationResultV0<T>): { value: T; revision: number; commit: string } {
	if (!result.ok) return refuse(result.code, result.detail, result.reason);
	return { value: result.value, revision: result.file.revision, commit: result.commit };
}

const need = (flags: Map<string, string>, flag: string, usage: string): string => {
	const v = flags.get(flag);
	if (v === undefined || v.length === 0) throw new TypeError(usage);
	return v;
};
const revisionOf = (flags: Map<string, string>, usage: string, flag = "--revision"): number => {
	const raw = need(flags, flag, usage);
	if (!/^(0|[1-9][0-9]{0,14})$/.test(raw)) throw new TypeError(`${flag} must be a non-negative integer`);
	return Number(raw);
};
const oneOf = <T extends string>(value: string, values: readonly T[], flag: string): T => {
	if (!(values as readonly string[]).includes(value))
		throw new TypeError(`${flag} must be one of ${values.join(", ")}`);
	return value as T;
};

function projectOf(root: string, projectId: string): EndoDevelopProjectV0 {
	if (!ENDO_PROJECT_ID_PATTERN_V0.test(projectId)) throw new TypeError("--project needs one endo.project.<32 hex> id");
	const tasks = new DevelopTasksStoreV0(root).read();
	if (!tasks.ok) return refuse("tasks-unreadable", undefined, tasks.reason);
	const project = tasks.file.projects.find((p) => p.id === projectId);
	if (project === undefined) return refuse("not-found", `project ${projectId}`);
	return project;
}

// ---- assignments -------------------------------------------------------------------------------------------------------------------

const ASSIGN_USAGE =
	"usage: endo assign <create|supersede|revoke|close|bind|unbind|link|reconfirm|clear-hazard|list|show|observe|evidence> [<root> | --root dir] ... (see endo --help)";
const SPEC_FLAGS = [
	"--task-revision",
	"--participant",
	"--role",
	"--harness",
	"--worktree",
	"--access",
	"--path-hints",
	"--target-task",
	"--target-candidate",
	"--allow-shared-worktree",
];

async function specOf(
	flags: Map<string, string>,
	project: EndoDevelopProjectV0,
	usage: string,
	registeredWorktrees: readonly EndoRegisteredWorktreeV0[] = [],
): Promise<EndoAssignmentSpecV0> {
	const role = oneOf<EndoParticipantRoleV0>(need(flags, "--role", usage), ENDO_PARTICIPANT_ROLES_V0, "--role");
	const harness = flags.get("--harness");
	const access = need(flags, "--access", usage);
	const accessIntent = oneOf<EndoAccessIntentV0>(
		access === "rw" ? "read-write-intended" : access === "ro" ? "read-only-intended" : access,
		ENDO_ACCESS_INTENTS_V0,
		"--access (rw | ro)",
	);
	const shared = flags.get("--allow-shared-worktree");
	if (shared !== undefined && shared !== "yes") throw new TypeError("--allow-shared-worktree takes the value yes");
	const targetTask = flags.get("--target-task");
	const targetCandidate = flags.get("--target-candidate");
	if ((targetTask === undefined) !== (targetCandidate === undefined))
		throw new TypeError("--target-task and --target-candidate go together");
	const place = await new DevelopCoordinationGitV0().resolveWorkspace(
		project,
		need(flags, "--worktree", usage),
		registeredWorktrees,
	);
	if (!place.ok) return refuse(place.code, place.detail);
	const hints = flags.get("--path-hints");
	return {
		participant: {
			participantId: need(flags, "--participant", usage),
			role,
			intendedHarnessFamily:
				harness === undefined
					? null
					: oneOf<EndoIntendedHarnessFamilyV0>(harness, ENDO_HARNESS_FAMILIES_V0, "--harness"),
		},
		workspace: {
			worktreePath: place.worktreePath,
			registration: place.registration,
			accessIntent,
			pathHints: hints === undefined || hints === "" ? [] : hints.split(","),
			allowSharedWorktree: shared === "yes",
		},
		targetCandidate:
			targetTask === undefined || targetCandidate === undefined
				? null
				: { taskId: targetTask, candidateId: targetCandidate },
	};
}

const describe = (a: { assignmentId: string; projectId: string; taskId: string; state: string; revision: number }) =>
	`assignment ${a.assignmentId} (${a.state}, revision ${a.revision}) on task ${a.taskId} of project ${a.projectId}`;

async function assignCreate(argv: readonly string[]): Promise<void> {
	const usage =
		"usage: endo assign create [<root> | --root dir] --project <id> --task <id> --participant <slug> --role <builder|reviewer|investigator> [--harness <pi|codex|claude-code|any>] --worktree <dir> --access <rw|ro> [--path-hints a,b] [--target-task <id> --target-candidate <id>] [--allow-shared-worktree yes] --revision <file revision> --task-revision <task revision>";
	const { root, flags } = flagsOf(argv, ["--project", "--task", "--revision", ...SPEC_FLAGS], usage);
	const project = projectOf(root, need(flags, "--project", usage));
	const coordStore = new DevelopCoordinationStoreV0(root);
	const coordRead = coordStore.read();
	const registeredWorktrees = coordRead.ok ? (coordRead.file.registeredWorktrees ?? []) : [];
	const spec = await specOf(flags, project, usage, registeredWorktrees);
	const r = done(
		coordStore.createAssignment({
			expectedTaskRevision: revisionOf(flags, usage, "--task-revision"),
			expectedFileRevision: revisionOf(flags, usage),
			projectId: project.id,
			taskId: need(flags, "--task", usage),
			...spec,
		}),
	);
	print({ assignment: r.value, coordinationRevision: r.revision, commit: r.commit });
	process.stderr.write(`confirmed ${describe(r.value)}.\n${NO_AUTHORITY}`);
}

async function assignSupersede(argv: readonly string[]): Promise<void> {
	const usage =
		"usage: endo assign supersede [<root> | --root dir] --assignment <id> --revision <assignment revision> --participant ... --role ... --worktree ... --access ... [--reason <text>] (the replacement's flags as for create) --task-revision <task revision>";
	const { root, flags } = flagsOf(argv, ["--assignment", "--revision", "--reason", ...SPEC_FLAGS], usage);
	const store = new DevelopCoordinationStoreV0(root);
	const read = store.read();
	if (!read.ok) return refuse("unreadable", undefined, read.reason);
	const id = need(flags, "--assignment", usage);
	const current = read.file.assignments.find((a) => a.assignmentId === id);
	if (current === undefined) return refuse("not-found", `assignment ${id}`);
	const spec = await specOf(flags, projectOf(root, current.projectId), usage, read.file.registeredWorktrees ?? []);
	const r = done(
		store.supersedeAssignment(
			id,
			revisionOf(flags, usage),
			revisionOf(flags, usage, "--task-revision"),
			spec,
			flags.get("--reason"),
		),
	);
	print({
		superseded: r.value.superseded,
		replacement: r.value.replacement,
		coordinationRevision: r.revision,
		commit: r.commit,
	});
	process.stderr.write(
		`superseded ${describe(r.value.superseded)}; hazard: ${r.value.superseded.worktreeHazard.state}.\nconfirmed ${describe(r.value.replacement)}.\nsuperseding does not stop any process the old participant may still be running.\n${NO_AUTHORITY}`,
	);
}

function assignEnd(to: "revoked" | "closed") {
	return (argv: readonly string[]): void => {
		const usage = `usage: endo assign ${to === "revoked" ? "revoke" : "close"} [<root> | --root dir] --assignment <id> --revision <assignment revision> [--reason <text>]`;
		const { root, flags } = flagsOf(argv, ["--assignment", "--revision", "--reason"], usage);
		const r = done(
			new DevelopCoordinationStoreV0(root).endAssignment(
				need(flags, "--assignment", usage),
				revisionOf(flags, usage),
				to,
				flags.get("--reason"),
			),
		);
		print({ assignment: r.value, coordinationRevision: r.revision, commit: r.commit });
		process.stderr.write(
			`${to} ${describe(r.value)}; hazard: ${r.value.worktreeHazard.state}.\nthis does not stop, and does not establish that anything stopped; the worktree is not declared safe to reuse.\n`,
		);
	};
}

function assignBind(argv: readonly string[]): void {
	const usage =
		"usage: endo assign bind [<root> | --root dir] --assignment <id> --revision <assignment revision> --source <pi-live|codex-live> --session-key <source:scope:id> --attachment <name> [--instance <id>] [--fingerprint <id>]";
	const { root, flags } = flagsOf(
		argv,
		["--assignment", "--revision", "--source", "--session-key", "--attachment", "--instance", "--fingerprint"],
		usage,
	);
	const r = done(
		new DevelopCoordinationStoreV0(root).associateSession(
			need(flags, "--assignment", usage),
			revisionOf(flags, usage),
			{
				source: need(flags, "--source", usage) as never,
				sessionKey: need(flags, "--session-key", usage),
				attachmentId: need(flags, "--attachment", usage),
				instanceId: flags.get("--instance") ?? null,
				runtimeFingerprintId: flags.get("--fingerprint") ?? null,
			},
		),
	);
	print({ assignment: r.value, coordinationRevision: r.revision, commit: r.commit });
	process.stderr.write(
		`recorded an operator-declared session association on ${describe(r.value)}.\nthis is not an observation: whether that session is live, or is the session you meant, is not established here.\n${NO_AUTHORITY}`,
	);
}

function assignUnbind(argv: readonly string[]): void {
	const usage = "usage: endo assign unbind [<root> | --root dir] --assignment <id> --revision <assignment revision>";
	const { root, flags } = flagsOf(argv, ["--assignment", "--revision"], usage);
	const r = done(
		new DevelopCoordinationStoreV0(root).associateSession(
			need(flags, "--assignment", usage),
			revisionOf(flags, usage),
			null,
		),
	);
	print({ assignment: r.value, coordinationRevision: r.revision, commit: r.commit });
	process.stderr.write(`cleared the session association on ${describe(r.value)}. The session itself is untouched.\n`);
}

function assignLink(argv: readonly string[]): void {
	const usage =
		"usage: endo assign link [<root> | --root dir] --assignment <id> --revision <assignment revision> --attempt <id>";
	const { root, flags } = flagsOf(argv, ["--assignment", "--revision", "--attempt"], usage);
	const r = done(
		new DevelopCoordinationStoreV0(root).linkAttempt(
			need(flags, "--assignment", usage),
			revisionOf(flags, usage),
			need(flags, "--attempt", usage),
		),
	);
	print({ assignment: r.value, coordinationRevision: r.revision, commit: r.commit });
	process.stderr.write(`linked; a link is a reference, not a dispatch. ${NO_AUTHORITY}`);
}

function assignReconfirm(argv: readonly string[]): void {
	const usage =
		"usage: endo assign reconfirm [<root> | --root dir] --assignment <id> --revision <assignment revision> --task-revision <task revision>";
	const { root, flags } = flagsOf(argv, ["--assignment", "--revision", "--task-revision"], usage);
	const r = done(
		new DevelopCoordinationStoreV0(root).reconfirmTask(
			need(flags, "--assignment", usage),
			revisionOf(flags, usage),
			revisionOf(flags, usage, "--task-revision"),
		),
	);
	print({ assignment: r.value, coordinationRevision: r.revision, commit: r.commit });
	process.stderr.write(`${describe(r.value)} now names task revision ${r.value.taskRevisionAtBind}.\n`);
}

function assignClearHazard(argv: readonly string[]): void {
	const usage =
		"usage: endo assign clear-hazard [<root> | --root dir] --assignment <id> --revision <assignment revision> --evidence-digest <64-hex sha256 from endo assign show> --note <what you verified>";
	const { root, flags } = flagsOf(argv, ["--assignment", "--revision", "--evidence-digest", "--note"], usage);
	const r = done(
		new DevelopCoordinationStoreV0(root).clearHazard(
			need(flags, "--assignment", usage),
			revisionOf(flags, usage),
			need(flags, "--evidence-digest", usage),
			need(flags, "--note", usage),
		),
	);
	print({ assignment: r.value, coordinationRevision: r.revision, commit: r.commit });
	process.stderr.write(
		`recorded your statement that the processes behind ${describe(r.value)} have stopped, bound to the acknowledged evidence snapshot. Endophasia did not verify it; newly observed or unreadable execution evidence will reactivate the hazard.\n`,
	);
}

function assignList(argv: readonly string[]): void {
	const usage = "usage: endo assign list [<root> | --root dir] --project <id>";
	const { root, flags } = flagsOf(argv, ["--project"], usage);
	const projectId = need(flags, "--project", usage);
	projectOf(root, projectId);
	const read = new DevelopCoordinationStoreV0(root).read();
	if (!read.ok) refuse("unreadable", undefined, read.reason);
	print({
		coordinationRevision: read.file.revision,
		exists: read.exists,
		assignments: read.file.assignments.filter((a) => a.projectId === projectId),
	});
}

async function assignShow(argv: readonly string[]): Promise<void> {
	const usage = "usage: endo assign show [<root> | --root dir] --assignment <id>";
	const { root, flags } = flagsOf(argv, ["--assignment"], usage);
	const id = need(flags, "--assignment", usage);
	const hazardRead = new DevelopCoordinationStoreV0(root).readHazardEvidence(id);
	if (!hazardRead.ok) return refuse(hazardRead.code, hazardRead.detail, hazardRead.reason);
	const projection = await hostProjection(root, [hazardRead.assignment.projectId]);
	print({
		coordinationRevision: hazardRead.coordinationRevision,
		assignment: hazardRead.assignment,
		effectiveHazard: hazardRead.effectiveHazard,
		hazardEvidence: { snapshot: hazardRead.snapshot, digest: hazardRead.digest },
		reading: projection.projects[0]?.assignments.find((a) => a.assignmentId === id) ?? null,
	});
}

/**
 * `endo assign observe --attempt <id>` (REVIEW-PILOT-001A): the after-run point of a governed adapter dispatch, at the operator's
 * command. Git is asked, read-only, about the authorised worktree, which must still be the one the coordination file names. Written once:
 * a second call is refused and the first is kept. The operator chooses when: the reading says the run's end is not established by it.
 */
async function assignObserve(argv: readonly string[]): Promise<void> {
	const usage = "usage: endo assign observe [<root> | --root dir] --attempt <id>";
	const { root, flags } = flagsOf(argv, ["--attempt"], usage);
	const attemptId = need(flags, "--attempt", usage);
	if (!ENDO_ATTEMPT_ID_PATTERN_V0.test(attemptId)) refuse("bad-request", "--attempt is not an attempt id");
	const result = await recordEndoAfterRunObservationV0({
		root,
		attemptId,
		observer: endoTerminalDispatchObserverV0(endoVersionV0()),
		trigger: "operator-command",
		harnessReported: "not-sampled",
	});
	if (!result.ok) return refuse(result.code, result.detail);
	const { written, observation } = result.recording;
	print({ written, observation });
	if (written !== "created") {
		process.stderr.write(
			`the after-run observation was taken but NOT recorded (${written}); nothing else was changed.\n`,
		);
		process.exitCode = 1;
		return;
	}
	const r = observation.result;
	process.stderr.write(
		`recorded after-run observation ${observation.id} of attempt ${attemptId} at the operator's command: ${
			r.state === "observed"
				? `HEAD ${r.revision.commit}, ${r.changes.length} changed path(s)${r.complete ? "" : " (incomplete)"}`
				: `unavailable (${r.reason})`
		}.\nAn observation names no writer and is not a write boundary; whether the run had ended is not established by it.\n`,
	);
}

/**
 * `endo assign evidence --attempt <id>` (REVIEW-PILOT-001A): read-only. What was declared, what this host's Endophasia observed of the
 * worktree around the dispatch, what no boundary established, what the harness and the agents reported, and what the operator decided,
 * each under its own name, with the gaps. Runs no Git and writes nothing.
 */
function assignEvidence(argv: readonly string[]): void {
	const usage = "usage: endo assign evidence [<root> | --root dir] --attempt <id>";
	const { root, flags } = flagsOf(argv, ["--attempt"], usage);
	const attemptId = need(flags, "--attempt", usage);
	if (!ENDO_ATTEMPT_ID_PATTERN_V0.test(attemptId)) refuse("bad-request", "--attempt is not an attempt id");
	const evidence = readEndoAdapterDispatchEvidenceV0(root, attemptId);
	print({ evidence });
	const points = evidence.controllerObserved.points
		.map((p) => {
			const notes = [
				p.state?.state === "unavailable" ? `unavailable: ${p.state.reason}` : null,
				p.record === "recorded" && (p.binding === "mismatch" || p.binding === "unchecked")
					? `binding ${p.binding}: not this dispatch's evidence`
					: null,
				p.binding === "repository-unverified"
					? "repository NOT VERIFIED: the sibling's registration at dispatch can no longer be established"
					: null,
				p.binding === "assignment-unverified" ? "assignment unreadable: only the authorisation was checked" : null,
				p.workspace === "differs" ? "another worktree" : null,
				// 001B-R (F06): a Git read given up on whose child was not confirmed stopped may have run beside the send.
				p.git === "not-confirmed" ? "Git NOT CONFIRMED STOPPED: the read may have run alongside the send" : null,
				p.git === "stopped-and-reaped" ? "Git stopped and reaped (the direct child only)" : null,
			].filter((n) => n !== null);
			return `${p.point}: ${p.record}${notes.length === 0 ? "" : ` (${notes.join("; ")})`}`;
		})
		.join("; ");
	const observed = evidence.controllerObserved;
	const agents =
		evidence.agentReported.state === "read"
			? `${evidence.agentReported.reviews.length} advisory review(s)`
			: `reviews ${evidence.agentReported.state === "unreadable" ? "UNREADABLE" : "NOT READ"} (${evidence.agentReported.reviews.length} read)`;
	const native = evidence.nativeEscalation;
	const nativeCounts = new Map<string, number>();
	for (const r of native.requests) nativeCounts.set(r.resolution, (nativeCounts.get(r.resolution) ?? 0) + 1);
	// 001B-R (F06, F03, F01): a reply not handed to the connection, a request after the window, and why a stream is not whole, each said.
	// 001B-R8 (R7-3): a reply not sent is a decision made, Codex not told, only on a row whose decision is settled; on any other it is a
	// recorded field of records whose decision is not established, and is said so.
	const notSent = native.requests.filter(
		(r) => r.reply === "not-sent" && ENDO_NATIVE_SETTLED_RESOLUTIONS_V0.has(r.resolution),
	).length;
	const notSentUnsettled = native.requests.filter(
		(r) => r.reply === "not-sent" && !ENDO_NATIVE_SETTLED_RESOLUTIONS_V0.has(r.resolution),
	).length;
	// 001B-R2 (A3): late rows split by attribution, as the structured counts are.
	const lateThisTurn = native.beyondWindow.listedThisTurn;
	const lateSession = native.beyondWindow.listedSession;
	const lateEnd = native.window?.end === "after-run-observation" ? "after-run observation" : "read";
	const interp = native.interpretation;
	const excludedAcceptances = (interp.acceptanceWitnesses ?? []).filter((w) => w.disposition === "excluded");
	const excludedReasons = new Map<string, number>();
	for (const w of excludedAcceptances)
		if (w.exclusion !== null) excludedReasons.set(w.exclusion, (excludedReasons.get(w.exclusion) ?? 0) + 1);
	const nativeLine =
		native.stream === "not-read"
			? "not read (no Codex authorisation)"
			: `session ${native.session}; ${native.requests.length} request(s)${
					native.requests.length === 0 ? "" : ` (${[...nativeCounts].map(([k, n]) => `${n} ${k}`).join(", ")})`
				}${notSent === 0 ? "" : `; ${notSent} REPLY NOT SENT (the decision was made, Codex was not told)`}${
					notSentUnsettled === 0
						? ""
						: `; ${notSentUnsettled} request(s) whose decision is UNSETTLED record a reply not sent (a recorded field: no decision is established)`
				}${
					lateThisTurn === 0 ? "" : `; ${lateThisTurn} on this turn AFTER the ${lateEnd}`
				}${lateSession === 0 ? "" : `; ${lateSession} session-level (not attributable to this turn) AFTER the ${lateEnd}`}${
					// 001B-R2 (A4): a verified stream whose history could not all be interpreted.
					interp.state !== "incomplete"
						? ""
						: `; HISTORY INCOMPLETE (${interp.malformedRequests} malformed request record(s), ${interp.malformedResolutions} malformed resolution record(s), ${interp.unmatchedDecisions.length} decision(s) not shown on a listed request${
								interp.contradictedRequests === 0
									? ""
									: `, ${interp.contradictedRequests} request(s) whose thread contradicts the authorisation or whose coordinates contradict their record`
							}${
								// 001B-R4 (R3-F02): decisions that disagree about one request.
								(interp.disputedRequests ?? 0) === 0 ? "" : `, ${interp.disputedRequests} DISPUTED request(s)`
							}${
								// 001B-R7: decision records of which nothing definitive could be said, wherever they are shown.
								(interp.unresolvedDecisions ?? 0) === 0
									? ""
									: `, ${interp.unresolvedDecisions} decision record(s) UNRESOLVED`
							}${
								interp.unmatchedDecisions.some((d) => d.relevance === "uncertain-late")
									? ", one or more LATE and possibly this attempt's"
									: ""
							}${
								// 001B-R4 (I3): an acceptance claimed off a listed request, or inside a disputed one, is said. 001B-R5 (R4-4): or
								// inside an unreadable one: any acceptance claim the counts above do not already show as accepted.
								interp.unmatchedDecisions.some((d) => d.resolution === "accepted") ||
								native.requests.some(
									(r) => r.resolution !== "operator-accepted" && r.acceptanceClaimed === true,
								)
									? ", one or more ACCEPTED"
									: ""
							}): the list does not show what was or was not asked`
				}${
					// 001B-R5 (R4-2, I3): acceptances excluded for a stated reason are counted apart from ordinary excluded records.
					excludedAcceptances.length === 0
						? ""
						: `; ${excludedAcceptances.length} acceptance record(s) EXCLUDED (${[...excludedReasons]
								.map(([k, n]) => `${n} ${k}`)
								.join(", ")}): judged another exchange's or before the window, not shown`
				}${
					native.beyondWindow.notListed === 0
						? ""
						: `; ${native.beyondWindow.notListed} later session-level request(s) not listed`
				}${
					native.stream === "read"
						? ""
						: `; stream ${native.stream.toUpperCase()} (${native.streamReasons.join(", ")}): the list may be missing requests`
				}; a refusal does not show nothing was written`;
	// 001B-R6 (F04): every acceptance claim by disposition, and each claim on its own line (its place in the read, its record, its
	// request, and what became of it), so that no claim is added or resolved without the reading changing. A request id may hold any
	// character the RPC client admits, so it is shown escaped.
	const claimsRead = interp.acceptanceWitnesses ?? [];
	const claimAccount = interp.acceptanceAccount;
	const SHOWN_CLAIMS = 50;
	const claimLines =
		native.stream === "not-read" || claimsRead.length === 0 || claimAccount === undefined
			? []
			: [
					`  [claims]     ${claimAccount.claims} acceptance claim(s): ${claimAccount.established} established, ${claimAccount.disputed} disputed, ${claimAccount.unreadable} unreadable, ${claimAccount.uncertain} uncertain, ${claimAccount.excluded} excluded`,
					...claimsRead.slice(0, SHOWN_CLAIMS).map((w) => {
						const kept = interp.unmatchedDecisions.find(
							(u) =>
								u.record === w.record &&
								u.occurrence?.stream === w.occurrence.stream &&
								u.occurrence?.position === w.occurrence.position,
						);
						// 001B-R7: why a claim is not definitive, in the reading's own words, and the request it matches field for field.
						const why = (w.reasons ?? []).length === 0 ? "" : `; ${(w.reasons ?? []).join(", ")}`;
						const matching =
							(w.associations ?? []).length === 0
								? ""
								: `; matches the request at ${(w.associations ?? []).map((o) => `${o.stream}:${o.position}`).join(", ")}`;
						const detail =
							w.disposition === "excluded"
								? ` (${w.exclusion})`
								: w.row === null
									? kept === undefined
										? ` (${(w.reasons ?? []).join(", ")})`
										: ` (${kept.cause}, ${kept.relevance}${why}${matching})`
									: w.disposition === "established"
										? `, on request ${w.row} (${w.attribution})`
										: `, on request ${w.row} (no decision attribution${why}${matching})`;
						const request = w.requestId === null ? "none" : escapeCodexCommandForDisplayV0(w.requestId);
						return `               claim ${w.ordinal} at ${w.occurrence.stream}:${w.occurrence.position} (record ${w.record}, request ${request}): ${w.disposition}${detail}`;
					}),
					...(claimsRead.length > SHOWN_CLAIMS
						? [`               ${claimsRead.length - SHOWN_CLAIMS} more claim(s) not listed here`]
						: []),
					"               every claim in full: evidence.nativeEscalation.interpretation.acceptanceWitnesses, in the JSON on stdout",
				];
	process.stderr.write(
		[
			`attempt ${attemptId}`,
			`  [declared]   ${evidence.operatorDeclared === null ? "unknown" : `${evidence.operatorDeclared.role}, ${evidence.operatorDeclared.accessIntent}`}`,
			`  [observed]   ${points}`,
			`               before send to after-run: ${observed.duringRun}; across the send: ${observed.duringTransport}; after the send to after-run: ${observed.afterTransport}`,
			"  [enforced]   read-only: NOT ESTABLISHED (no operating-system write boundary was observed)",
			`  [harness]    ${evidence.harnessReported.readOnly} (basis: ${evidence.harnessReported.basis.length === 0 ? "none sampled" : evidence.harnessReported.basis.join(", ")}; a thread-start report is not a fresh reading)`,
			`  [native]     ${nativeLine}`,
			...claimLines,
			`  [agents]     ${agents}: agent-reported, never a receipt`,
			`  [operator]   task status ${evidence.operatorAcceptance.taskStatus ?? "unknown"}`,
			`  gaps: ${evidence.gaps.length === 0 ? "none" : evidence.gaps.join(", ")}`,
			"",
		].join("\n"),
	);
}

export const ASSIGN_COMMANDS_V0: Record<string, (argv: readonly string[]) => void | Promise<void>> = {
	create: assignCreate,
	supersede: assignSupersede,
	revoke: assignEnd("revoked"),
	close: assignEnd("closed"),
	bind: assignBind,
	unbind: assignUnbind,
	link: assignLink,
	reconfirm: assignReconfirm,
	"clear-hazard": assignClearHazard,
	list: assignList,
	show: assignShow,
	observe: assignObserve,
	evidence: assignEvidence,
};
export const ASSIGN_USAGE_V0 = ASSIGN_USAGE;

// ---- dependencies ------------------------------------------------------------------------------------------------------------------

function depAdd(argv: readonly string[]): void {
	const usage = `usage: endo dep add [<root> | --root dir] --project <id> --dependent <task id> --prerequisite <task id> --condition <${ENDO_DEPENDENCY_CONDITIONS_V0.join("|")}> --revision <file revision>`;
	const { root, flags } = flagsOf(
		argv,
		["--project", "--dependent", "--prerequisite", "--condition", "--revision"],
		usage,
	);
	const r = done(
		new DevelopCoordinationStoreV0(root).addDependency({
			expectedFileRevision: revisionOf(flags, usage),
			projectId: need(flags, "--project", usage),
			dependentTaskId: need(flags, "--dependent", usage),
			prerequisiteTaskId: need(flags, "--prerequisite", usage),
			condition: oneOf<EndoDependencyConditionV0>(
				need(flags, "--condition", usage),
				ENDO_DEPENDENCY_CONDITIONS_V0,
				"--condition",
			),
		}),
	);
	print({ dependency: r.value, coordinationRevision: r.revision, commit: r.commit });
	process.stderr.write(
		`declared dependency ${r.value.dependencyId}: task ${r.value.dependentTaskId} waits on ${r.value.prerequisiteTaskId} (${r.value.condition}).\n${NO_AUTHORITY}`,
	);
}

function depDecide(withdraw: boolean) {
	return (argv: readonly string[]): void => {
		const usage = withdraw
			? "usage: endo dep withdraw-decision [<root> | --root dir] --dependency <id> --revision <dependency revision>"
			: "usage: endo dep decide [<root> | --root dir] --dependency <id> --revision <dependency revision> --rationale <text> --prerequisite-revision <task revision>";
		const { root, flags } = flagsOf(
			argv,
			withdraw
				? ["--dependency", "--revision"]
				: ["--dependency", "--revision", "--rationale", "--prerequisite-revision"],
			usage,
		);
		const r = done(
			new DevelopCoordinationStoreV0(root).decideDependency(
				need(flags, "--dependency", usage),
				revisionOf(flags, usage),
				withdraw ? null : need(flags, "--rationale", usage),
				withdraw ? null : revisionOf(flags, usage, "--prerequisite-revision"),
			),
		);
		print({ dependency: r.value, coordinationRevision: r.revision, commit: r.commit });
		process.stderr.write(
			withdraw
				? "withdrew the operator decision.\n"
				: `recorded your decision, bound to the prerequisite's revision ${r.value.operatorDecision?.prerequisiteTaskRevision}; any edit to that task makes it stale.\n${NO_AUTHORITY}`,
		);
	};
}

function depRemove(argv: readonly string[]): void {
	const usage = "usage: endo dep remove [<root> | --root dir] --dependency <id> --revision <dependency revision>";
	const { root, flags } = flagsOf(argv, ["--dependency", "--revision"], usage);
	const r = done(
		new DevelopCoordinationStoreV0(root).removeDependency(
			need(flags, "--dependency", usage),
			revisionOf(flags, usage),
		),
	);
	print({ removed: r.value, coordinationRevision: r.revision, commit: r.commit });
}

async function depList(argv: readonly string[]): Promise<void> {
	const usage = "usage: endo dep list [<root> | --root dir] --project <id>";
	const { root, flags } = flagsOf(argv, ["--project"], usage);
	const projectId = need(flags, "--project", usage);
	projectOf(root, projectId);
	const projection = await hostProjection(root, [projectId]);
	const project = projection.projects[0];
	print({
		source: projection.source,
		gaps: projection.gaps,
		dependencies: project?.dependencies ?? [],
		readiness: (project?.tasks ?? []).map((t) => ({ taskId: t.taskId, readiness: t.readiness })),
	});
}

export const DEP_COMMANDS_V0: Record<string, (argv: readonly string[]) => void | Promise<void>> = {
	add: depAdd,
	decide: depDecide(false),
	"withdraw-decision": depDecide(true),
	remove: depRemove,
	list: depList,
};

// ---- candidates --------------------------------------------------------------------------------------------------------------------

async function candidateDeclare(argv: readonly string[]): Promise<void> {
	const usage =
		"usage: endo candidate declare [<root> | --root dir] --project <id> --task <id> --worktree <dir> --commit <full object id> [--attempt <id>] --revision <file revision>";
	const { root, flags } = flagsOf(
		argv,
		["--project", "--task", "--worktree", "--commit", "--attempt", "--revision"],
		usage,
	);
	const project = projectOf(root, need(flags, "--project", usage));
	const expected = revisionOf(flags, usage);
	// Git runs here, BEFORE the store takes its lock: no lock is ever held across a Git subprocess.
	const resolved = await new DevelopCoordinationGitV0().resolveGitCandidate(
		project,
		need(flags, "--worktree", usage),
		need(flags, "--commit", usage),
		flags.get("--attempt") ?? null,
	);
	if (!resolved.ok) return refuse(resolved.code, resolved.detail);
	const r = done(
		new DevelopCoordinationStoreV0(root).declareCandidate({
			expectedFileRevision: expected,
			projectId: project.id,
			taskId: need(flags, "--task", usage),
			candidate: resolved.candidate,
		}),
	);
	print({ candidate: r.value, coordinationRevision: r.revision, commit: r.commit });
	process.stderr.write(
		`declared candidate ${r.value.candidateId} as the current candidate of task ${need(flags, "--task", usage)}${r.value.supersedesCandidateId === null ? "" : `, superseding ${r.value.supersedesCandidateId} (kept, with its history)`}.\na candidate declaration is not task acceptance. ${NO_AUTHORITY}`,
	);
}

function candidateDeclareProtected(argv: readonly string[]): void {
	const usage =
		"usage: endo candidate declare-protected [<root> | --root dir] --project <id> --task <id> --attempt <id> --revision <file revision>";
	const { root, flags } = flagsOf(argv, ["--project", "--task", "--attempt", "--revision"], usage);
	const project = projectOf(root, need(flags, "--project", usage));
	const resolved = resolveProtectedCandidateV0(root, need(flags, "--attempt", usage));
	if (!resolved.ok) refuse(resolved.code, resolved.detail);
	const r = done(
		new DevelopCoordinationStoreV0(root).declareCandidate({
			expectedFileRevision: revisionOf(flags, usage),
			projectId: project.id,
			taskId: need(flags, "--task", usage),
			candidate: resolved.candidate,
		}),
	);
	print({ candidate: r.value, coordinationRevision: r.revision, commit: r.commit });
	process.stderr.write(
		`declared protected candidate ${r.value.candidateId} (experimental, non-authoritative; H0 BLOCKED).\n`,
	);
}

function candidateSelect(argv: readonly string[]): void {
	const usage =
		"usage: endo candidate select [<root> | --root dir] --task <id> --candidate <id|none> --revision <task candidates revision>";
	const { root, flags } = flagsOf(argv, ["--task", "--candidate", "--revision"], usage);
	const chosen = need(flags, "--candidate", usage);
	const r = done(
		new DevelopCoordinationStoreV0(root).selectCandidate(
			need(flags, "--task", usage),
			revisionOf(flags, usage),
			chosen === "none" ? null : chosen,
		),
	);
	print({ selection: r.value, coordinationRevision: r.revision, commit: r.commit });
}

async function candidateList(argv: readonly string[]): Promise<void> {
	const usage = "usage: endo candidate list [<root> | --root dir] --project <id>";
	const { root, flags } = flagsOf(argv, ["--project"], usage);
	const projectId = need(flags, "--project", usage);
	projectOf(root, projectId);
	const read = new DevelopCoordinationStoreV0(root).read();
	if (!read.ok) return refuse("unreadable", undefined, read.reason);
	const projection = await hostProjection(root, [projectId]);
	print({
		coordinationRevision: read.file.revision,
		taskCandidates: read.file.taskCandidates.filter((t) => t.projectId === projectId),
		readings: (projection.projects[0]?.tasks ?? []).filter((t) => t.candidates.length > 0),
	});
}

export const CANDIDATE_COMMANDS_V0: Record<string, (argv: readonly string[]) => void | Promise<void>> = {
	declare: candidateDeclare,
	"declare-protected": candidateDeclareProtected,
	select: candidateSelect,
	list: candidateList,
};

// ---- registered sibling worktrees (E2-C) ------------------------------------------------------------------------------------------

async function worktreeRegister(argv: readonly string[]): Promise<void> {
	const usage =
		"usage: endo worktree register [<root> | --root dir] --project <id> --path <dir> [--label <text>] --revision <file revision>";
	const { root, flags } = flagsOf(argv, ["--project", "--path", "--label", "--revision"], usage);
	const project = projectOf(root, need(flags, "--project", usage));
	const expected = revisionOf(flags, usage);
	const validated = await new DevelopCoordinationGitV0().validateSiblingWorktree(
		project,
		need(flags, "--path", usage),
	);
	if (!validated.ok) return refuse(validated.code, validated.detail);
	const r = done(
		new DevelopCoordinationStoreV0(root).registerWorktree({
			expectedFileRevision: expected,
			projectId: project.id,
			worktreePath: validated.worktree.worktreePath,
			commonDir: validated.worktree.commonDir,
			gitDir: validated.worktree.gitDir,
			label: flags.get("--label") ?? null,
		}),
	);
	print({
		worktree: r.value,
		observed: {
			headCommit: validated.worktree.headCommit,
			headTree: validated.worktree.headTree,
			clean: validated.worktree.clean,
		},
		coordinationRevision: r.revision,
		commit: r.commit,
	});
	process.stderr.write(
		`registered sibling worktree ${r.value.worktreeId} (${r.value.worktreePath}) for project ${project.id}.\nNo Git worktree was created, checked out, or modified. ${NO_AUTHORITY}`,
	);
}

function worktreeUnregister(argv: readonly string[]): void {
	const usage = "usage: endo worktree unregister [<root> | --root dir] --worktree <id> --revision <file revision>";
	const { root, flags } = flagsOf(argv, ["--worktree", "--revision"], usage);
	const r = done(
		new DevelopCoordinationStoreV0(root).unregisterWorktree(
			need(flags, "--worktree", usage),
			revisionOf(flags, usage),
		),
	);
	print({ removed: r.value, coordinationRevision: r.revision, commit: r.commit });
	process.stderr.write(`unregistered sibling worktree ${r.value.worktreeId}. Files on disk were not modified.\n`);
}

async function worktreeList(argv: readonly string[]): Promise<void> {
	const usage = "usage: endo worktree list [<root> | --root dir] --project <id>";
	const { root, flags } = flagsOf(argv, ["--project"], usage);
	const projectId = need(flags, "--project", usage);
	projectOf(root, projectId);
	const read = new DevelopCoordinationStoreV0(root).read();
	if (!read.ok) return refuse("unreadable", undefined, read.reason);
	const projection = await hostProjection(root, [projectId]);
	print({
		coordinationRevision: read.file.revision,
		registeredWorktrees: (read.file.registeredWorktrees ?? []).filter((w) => w.projectId === projectId),
		observations: projection.projects[0]?.registeredWorktrees ?? [],
	});
}

export const WORKTREE_COMMANDS_V0: Record<string, (argv: readonly string[]) => void | Promise<void>> = {
	register: worktreeRegister,
	unregister: worktreeUnregister,
	list: worktreeList,
};

// ---- structured advisory reviews (E2-D) -------------------------------------------------------------------------------------------

async function reviewRecord(argv: readonly string[]): Promise<void> {
	const usage = `usage: endo review record [<root> | --root dir] --project <id> --candidate-task <id> --candidate <id> --participant <slug> --verdict <${ENDO_ADVISORY_REVIEW_VERDICTS_V0.join("|")}> --summary <text> [--harness <pi|codex|claude-code|any>] [--session-key <key>] [--fingerprint <id>] [--assignment <id>] [--attempt <id>] [--worktree <dir>] [--agent-claimed-checks <text>] [--finding <severity:category:summary>]`;
	const { root, flags } = flagsOf(
		argv,
		[
			"--project",
			"--candidate-task",
			"--candidate",
			"--participant",
			"--verdict",
			"--summary",
			"--harness",
			"--session-key",
			"--fingerprint",
			"--assignment",
			"--attempt",
			"--worktree",
			"--agent-claimed-checks",
			"--finding",
		],
		usage,
	);
	const project = projectOf(root, need(flags, "--project", usage));
	const candidateTaskId = need(flags, "--candidate-task", usage);
	const candidateId = need(flags, "--candidate", usage);
	const verdict = oneOf<EndoAdvisoryReviewVerdictV0>(
		need(flags, "--verdict", usage),
		ENDO_ADVISORY_REVIEW_VERDICTS_V0,
		"--verdict",
	);
	const harness = flags.get("--harness");
	const findings: EndoAdvisoryReviewFindingV0[] = [];
	const findingRaw = flags.get("--finding");
	if (findingRaw !== undefined && findingRaw.length > 0) {
		const first = findingRaw.indexOf(":");
		const second = first === -1 ? -1 : findingRaw.indexOf(":", first + 1);
		if (first === -1 || second === -1)
			throw new TypeError("--finding must have the form <severity>:<category>:<summary>");
		const severity = oneOf<EndoAdvisoryFindingSeverityV0>(
			findingRaw.slice(0, first),
			ENDO_ADVISORY_FINDING_SEVERITIES_V0,
			"--finding severity",
		);
		findings.push({
			severity,
			category: findingRaw.slice(first + 1, second),
			summary: findingRaw.slice(second + 1),
			location: null,
		});
	}

	let checkout: {
		standing: "controller-observed" | "unobserved";
		worktreePath: string | null;
		preObservationId: string | null;
		postObservationId: string | null;
		cleanAtCandidate: boolean;
		reason: string | null;
	} = {
		standing: "unobserved",
		worktreePath: null,
		preObservationId: null,
		postObservationId: null,
		cleanAtCandidate: false,
		reason: "no checkout worktree was observed at review recording time",
	};

	const worktreeFlag = flags.get("--worktree");
	let reviewWorktree: string | null = null;
	if (worktreeFlag !== undefined) {
		const coordRead = new DevelopCoordinationStoreV0(root).read();
		const registered = coordRead.ok ? (coordRead.file.registeredWorktrees ?? []) : [];
		const git = new DevelopCoordinationGitV0();
		const place = await git.resolveWorkspace(project, worktreeFlag, registered);
		if (!place.ok) return refuse(place.code, place.detail);
		reviewWorktree = place.worktreePath;
		const obs = await git.workspace(place.worktreePath);
		const candidate = coordRead.ok
			? coordRead.file.taskCandidates
					.find((t) => t.taskId === candidateTaskId)
					?.candidates.find((c) => c.candidateId === candidateId)
			: undefined;
		if (obs !== null && candidate !== undefined && candidate.kind === "git-commit") {
			const cleanAtCandidate =
				obs.clean && obs.commonDir === candidate.commonDir && obs.commit === candidate.commitSha;
			checkout = {
				standing: "controller-observed",
				worktreePath: place.worktreePath,
				preObservationId: null,
				postObservationId: null,
				cleanAtCandidate,
				reason: cleanAtCandidate
					? null
					: !obs.clean
						? "worktree had uncommitted changes when review was recorded"
						: "worktree HEAD did not match the reviewed candidate commit",
			};
		}
	}

	// REVIEW-PILOT-001A: a review naming an attempt that was dispatched through the governed dispatcher references the controller's
	// observations of that dispatch (pre-transport, and after-run when recorded). Only when the attempt's authorisation is this project's
	// and agrees with what this review names (its assignment, its worktree, its candidate), and only an observation bound to that
	// authorisation and naming that candidate; otherwise no reference is made, and stderr says why. A reference only: the review stays
	// advisory, and its checkout standing is the review-time observation's, as before.
	const reviewAttemptId = flags.get("--attempt");
	let unlinked: string | null = null;
	if (reviewAttemptId !== undefined) {
		const auth = DevelopAdapterAuthorizationsStoreV0.forRoot(root).read(reviewAttemptId).authorization;
		const assignmentFlag = flags.get("--assignment");
		if (auth.state !== "present") unlinked = "the attempt has no usable adapter authorisation";
		else if (auth.record.projectId !== project.id) unlinked = "the attempt was authorised for another project";
		else if (assignmentFlag !== undefined && auth.record.assignmentId !== assignmentFlag)
			unlinked = "the attempt was authorised for another assignment";
		else if (reviewWorktree !== null && auth.record.worktreePath !== reviewWorktree)
			unlinked = "the attempt was authorised for another worktree";
		else {
			// R2: the same binding check the evidence reading makes (endoCheckAdapterObservationBindingV0), and only a fully verified one:
			// the authorisation, the assignment it names (project, worktree, target candidate, access intent) and the repository.
			const a = auth.record;
			const coordRead = new DevelopCoordinationStoreV0(root).read();
			const assignment =
				coordRead.ok && a.assignmentId !== null
					? coordRead.file.assignments.find((x) => x.assignmentId === a.assignmentId)
					: undefined;
			if (!coordRead.ok || assignment === undefined)
				unlinked = "the assignment the attempt was authorised for could not be read";
			else {
				const reference = endoAdapterRecordReferenceV0(coordRead.file, assignment, a);
				const observations = DevelopAdapterObservationsStoreV0.forRoot(root);
				const reasons = new Set<string>();
				const bound = (point: "pre-transport" | "after-run"): string | null => {
					const read = observations.readPoint(reviewAttemptId, point);
					if (read.state !== "present") return null;
					const checked = endoCheckAdapterObservationBindingV0(read.record, a, reference);
					if (checked.binding !== "matches") {
						for (const r of checked.reasons) reasons.add(`${point}: ${r}`);
						return null;
					}
					if (
						read.record.target === null ||
						read.record.target.taskId !== candidateTaskId ||
						read.record.target.candidateId !== candidateId
					) {
						reasons.add(`${point}: it does not name this candidate`);
						return null;
					}
					return read.record.id;
				};
				checkout = { ...checkout, preObservationId: bound("pre-transport"), postObservationId: bound("after-run") };
				if (checkout.preObservationId === null && checkout.postObservationId === null)
					unlinked = `no observation of the attempt is fully bound to its authorisation and assignment and names this candidate${
						reasons.size === 0 ? "" : ` (${[...reasons].join("; ")})`
					}`;
			}
		}
	}

	const written = new DevelopCoordinationReviewsStoreV0(root).recordReview({
		projectId: project.id,
		candidateTaskId,
		candidateId,
		assignmentId: flags.get("--assignment") ?? null,
		attemptId: flags.get("--attempt") ?? null,
		reviewer: {
			participantId: need(flags, "--participant", usage),
			harnessFamily:
				harness === undefined
					? null
					: oneOf<EndoIntendedHarnessFamilyV0>(harness, ENDO_HARNESS_FAMILIES_V0, "--harness"),
			sessionKey: flags.get("--session-key") ?? null,
			runtimeFingerprintId: flags.get("--fingerprint") ?? null,
		},
		verdict,
		summary: need(flags, "--summary", usage),
		findings,
		agentClaimedChecks: flags.get("--agent-claimed-checks") ?? null,
		checkout,
		recordedBy: "operator",
	});
	if (!written.ok) return refuse(written.code, written.detail);
	print({ review: written.review });
	process.stderr.write(
		`recorded advisory review ${written.review.reviewId} (standing: advisory-agent-review; basis: agent-reported) for candidate ${candidateId}.\n${
			unlinked === null ? "" : `No dispatch observation is referenced: ${unlinked}.\n`
		}An advisory review is NOT a host check receipt and NOT operator acceptance.\n`,
	);
}

async function reviewList(argv: readonly string[]): Promise<void> {
	const usage = "usage: endo review list [<root> | --root dir] --project <id>";
	const { root, flags } = flagsOf(argv, ["--project"], usage);
	const projectId = need(flags, "--project", usage);
	projectOf(root, projectId);
	const read = new DevelopCoordinationReviewsStoreV0(root).readProject(projectId);
	if (!read.ok) return refuse("unreadable", read.reason);
	const projection = await hostProjection(root, [projectId]);
	print({
		reviews: read.reviews,
		problems: read.problems,
		readings: projection.projects[0]?.reviews ?? [],
	});
}

function reviewShow(argv: readonly string[]): void {
	const usage = "usage: endo review show [<root> | --root dir] --project <id> --review <id>";
	const { root, flags } = flagsOf(argv, ["--project", "--review"], usage);
	const projectId = need(flags, "--project", usage);
	const reviewId = need(flags, "--review", usage);
	projectOf(root, projectId);
	const read = new DevelopCoordinationReviewsStoreV0(root).readProject(projectId);
	if (!read.ok) refuse("unreadable", read.reason);
	const found = read.reviews.find((r) => r.reviewId === reviewId);
	if (found === undefined) refuse("not-found", `review ${reviewId}`);
	print({ review: found });
}

export const REVIEW_COMMANDS_V0: Record<string, (argv: readonly string[]) => void | Promise<void>> = {
	record: reviewRecord,
	list: reviewList,
	show: reviewShow,
};

// ---- the host projection -----------------------------------------------------------------------------------------------------------

/** The companion projection read on the host: Git and protected re-verification on, route reservations read. Read-only. */
export function hostProjection(root: string, projects: readonly string[] | null) {
	const git = new DevelopCoordinationGitV0();
	const tasksRead = new DevelopTasksStoreV0(root).read();
	const projectsById = new Map(tasksRead.ok ? tasksRead.file.projects.map((p) => [p.id, p]) : []);
	return readEndoCoordinatorCoordinationV0({
		root,
		projects,
		identity: (c) => git.identity(root, c),
		workspace: (path) => git.workspace(path),
		registeredWorktree: async (wt) => {
			const proj = projectsById.get(wt.projectId);
			if (proj === undefined) return null;
			return git.observeRegisteredWorktree(proj, wt);
		},
	});
}
