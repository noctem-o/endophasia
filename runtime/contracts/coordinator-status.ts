// COORDINATOR-STATUS-001 (docs/designs/coordinator-status.md): the pure status projection. Records already read in, one
// EndoCoordinatorStatusV0 out (protocol/coordinator-status.ts). Deterministic for the same inputs and the same `readAtMs`; zero I/O.
//
// It only relabels and joins what the records say. A session is `active` only while its own record says it is attached, its newest event
// is fresh and the log was read whole; a task's phase is the operator's status; a session belongs to a task only through a record that
// names both. Everything else is reported as last-observed, unknown, stale, incomplete or unavailable, never filled in.

import {
	ENDO_COORDINATOR_AUTHORITY_V0,
	ENDO_COORDINATOR_LIMITS_V0,
	ENDO_COORDINATOR_NOT_ESTABLISHED_V0,
	ENDO_COORDINATOR_PHASE_OF_STATUS_V0,
	ENDO_COORDINATOR_PHASES_V0,
	ENDO_COORDINATOR_STATUS_SCHEMA_V0,
	ENDO_COORDINATOR_STATUS_SCHEMA_V1,
	type EndoCoordinatorActivityV0,
	type EndoCoordinatorAttentionV0,
	type EndoCoordinatorBasisV0,
	type EndoCoordinatorEventFindingV1,
	type EndoCoordinatorEventStreamV1,
	type EndoCoordinatorFindingV0,
	type EndoCoordinatorFreshnessV0,
	type EndoCoordinatorGapV0,
	type EndoCoordinatorLinkV0,
	type EndoCoordinatorPhaseV0,
	type EndoCoordinatorProjectV0,
	type EndoCoordinatorResultV0,
	type EndoCoordinatorSessionEventStandingV1,
	type EndoCoordinatorSessionV0,
	type EndoCoordinatorSourceV0,
	type EndoCoordinatorStatusV0,
	type EndoCoordinatorStatusV1,
	type EndoCoordinatorTaskV0,
	type EndoCoordinatorVerificationStateV0,
	endoCoordinatorEventDiscoveryStandingV1,
	endoCoordinatorEventSourceStateV1,
	endoCoordinatorWeakestEventStandingV1,
} from "../../protocol/coordinator-status.ts";
import { endoDevelopAttemptStateV0 } from "../../protocol/develop-attempts.ts";
import type {
	EndoDevelopAttentionPlannedV1,
	EndoDevelopAttentionTaskV0,
	EndoDevelopAttentionViewV0,
} from "../../protocol/develop-attention.ts";
import type { EndoReceiptRelationV0 } from "../../protocol/develop-receipts.ts";
import type { EndoEventV0 } from "../../protocol/event.ts";
import type { EndoAttemptsReadV0 } from "../../storage/develop-attempts.ts";
import type { EndoTasksReadV0 } from "../../storage/develop-tasks.ts";
import type { EndoEventStoreReadV0, EndoEventStreamReadV0 } from "../../storage/event-store-read.ts";
import {
	type EndoStreamCountV0,
	endoCountStreamEventsV0,
	endoSessionLogOfStreamV0,
	endoSessionStreamsV0,
} from "../../storage/event-store-read.ts";
import type { EndoSessionLogReadV0 } from "./develop-attempt-execution.ts";
import { reduceEndoSessionOverviewV0 } from "./session-overview.ts";

/** One project's attention projection as read for this status, and when its HEAD was observed (null view: not computed). */
export interface EndoCoordinatorAttentionReadV0 {
	view: EndoDevelopAttentionViewV0 | null;
	observedAtMs: number;
	completeReceiptTasks: ReadonlySet<string>;
}

export function endoCoordinatorAttentionReadV0(
	view: EndoDevelopAttentionViewV0 | null,
	observedAtMs: number,
): EndoCoordinatorAttentionReadV0 {
	const completeReceiptTasks = new Set<string>();
	if (view?.state === "ready" && view.unattributed === 0)
		for (const t of view.tasks)
			if (t.unreadable === 0 && t.skipped === 0 && t.problems === 0 && t.records === 0)
				completeReceiptTasks.add(t.taskId);
	return { view, observedAtMs, completeReceiptTasks };
}

export interface EndoCoordinatorInputsV0 {
	readAtMs: number;
	staleAfterMs: number;
	/** Project ids asked for, or null for every project in the task file. */
	requested: readonly string[] | null;
	tasks: EndoTasksReadV0;
	attempts: EndoAttemptsReadV0;
	events: EndoSessionLogReadV0;
	attention: ReadonlyMap<string, EndoCoordinatorAttentionReadV0>;
	/**
	 * Whether the store's attempt and receipt directories exist. Their absence while the task file lists tasks (or attempts exist) is
	 * missing evidence, never "no checks": an absent record says nothing about the work. Defaults to both present.
	 */
	presence?: { attempts: boolean; receipts: boolean };
}

const fresh = (observedAtMs: number, readAtMs: number): EndoCoordinatorFreshnessV0 => ({
	state: "fresh",
	observedAtMs,
	ageMs: Math.max(0, readAtMs - observedAtMs),
	reason: null,
});
const notFresh = (
	state: "stale" | "unavailable" | "incomplete",
	reason: string,
	observedAtMs: number | null = null,
	readAtMs = 0,
): EndoCoordinatorFreshnessV0 => ({
	state,
	observedAtMs,
	ageMs: observedAtMs === null ? null : Math.max(0, readAtMs - observedAtMs),
	reason,
});

/**
 * Who says so, derived from the evidence rather than from an event's name. A directly recorded fact (no `derivedFrom`) is classified by
 * the recording namespace it was written under: `harness.*`, `workbench.*` and `control.*` are what Endophasia's controller did or saw;
 * everything else a recording relays (`agent.*`, `tool.*`, `message.*`, `session.*`, ...) is the agent runtime's report. An
 * interpretation (`lifecycle.*` and any other derived event) inherits the basis of the recorded events it says it derives from: all
 * controller-observed parents make it controller-observed (ACP v1's run start is derived from the controller's own prompt request), any
 * agent-reported parent makes it agent-reported (Pi's run start is derived from the runtime's own agent_start), and a parent that is
 * not in the log, a cycle, or an event of another source class leaves it `unclassified`, never promoted.
 */
const CONTROLLER_NAMESPACES = ["harness.", "workbench.", "control."];

export function endoCoordinatorBasisResolverV0(
	events: readonly EndoEventV0[],
	legacy?: {
		readonly events: ReadonlyMap<string, EndoEventV0>;
		readonly basisOf: (event: EndoEventV0) => EndoCoordinatorBasisV0;
	},
): (event: EndoEventV0) => EndoCoordinatorBasisV0 {
	const byId = new Map(events.map((e) => [e.id, e] as const));
	const memo = new Map<string, EndoCoordinatorBasisV0>();
	const resolve = (event: EndoEventV0, seen: Set<string>): EndoCoordinatorBasisV0 => {
		const known = memo.get(event.id);
		if (known !== undefined) return known;
		let basis: EndoCoordinatorBasisV0;
		if (seen.has(event.id)) return "unclassified";
		if (event.derivedFrom.length === 0)
			basis =
				event.source !== "runtime-fact"
					? "unclassified"
					: CONTROLLER_NAMESPACES.some((p) => event.kind.startsWith(p))
						? "controller-observed"
						: "agent-reported";
		else if (event.source !== "interpretation") basis = "unclassified";
		else {
			const next = new Set(seen).add(event.id);
			const bases = event.derivedFrom.map((id): EndoCoordinatorBasisV0 => {
				const parent = byId.get(id);
				if (parent !== undefined) return resolve(parent, next);
				const inherited = legacy?.events.get(id);
				return inherited === undefined ? "unclassified" : legacy!.basisOf(inherited);
			});
			basis = bases.includes("unclassified")
				? "unclassified"
				: bases.includes("agent-reported")
					? "agent-reported"
					: "controller-observed";
		}
		memo.set(event.id, basis);
		return basis;
	};
	return (event) => resolve(event, new Set());
}

const PLANNED_RELATION: Record<EndoDevelopAttentionPlannedV1["state"], EndoReceiptRelationV0 | null> = {
	passed: "at-head",
	failed: "at-head",
	inconclusive: "at-head",
	mixed: "at-head",
	"tree-changed": "at-head-changed",
	stale: "head-differs",
	elsewhere: "other-worktree",
	unavailable: "unavailable",
	"not-run": null,
};

const relationFreshness = (relation: EndoReceiptRelationV0 | null): EndoCoordinatorResultV0["freshness"] =>
	relation === "at-head"
		? "fresh"
		: relation === "unavailable"
			? "unavailable"
			: relation === null
				? "unavailable"
				: "stale";

/**
 * One check's latest result, and whether it speaks about the current HEAD. Only results at the current HEAD decide the current state;
 * a failure at an earlier commit, in a changed tree or another worktree is history, reported as such and never as a current failure.
 */
interface ReadResult {
	result: EndoCoordinatorResultV0;
	current: boolean;
	severity: number;
}

const SEVERITY: Record<EndoCoordinatorResultV0["outcome"], number> = {
	failed: 0,
	mixed: 0,
	inconclusive: 1,
	"not-run": 2,
	passed: 3,
};

function resultsOf(task: EndoDevelopAttentionTaskV0): ReadResult[] {
	const planned = task.planned.map((p): EndoCoordinatorResultV0 => {
		const relation = PLANNED_RELATION[p.state];
		const outcome: EndoCoordinatorResultV0["outcome"] =
			p.state === "passed" ||
			p.state === "failed" ||
			p.state === "inconclusive" ||
			p.state === "mixed" ||
			p.state === "not-run"
				? p.state
				: (p.receipt?.outcome ?? "not-run");
		return {
			command: p.command,
			reading: "planned",
			outcome,
			relation,
			freshness: relationFreshness(relation),
			attemptId: p.attemptId,
			receiptId: p.receipt?.receiptId ?? null,
			commit: p.receipt?.commit ?? null,
			startedAtMs: p.receipt?.startedAtMs ?? null,
			basis: "controller-observed",
		};
	});
	const unplanned = task.checks.map(
		(c): EndoCoordinatorResultV0 => ({
			command: c.command,
			reading: "unplanned",
			outcome: c.outcome,
			relation: c.relation,
			freshness: relationFreshness(c.relation),
			attemptId: c.attemptId,
			receiptId: c.receiptId,
			commit: c.commit,
			startedAtMs: c.startedAtMs,
			basis: "controller-observed",
		}),
	);
	return [...planned, ...unplanned]
		.map((result) => ({ result, current: result.relation === "at-head", severity: SEVERITY[result.outcome] }))
		.sort((a, b) => Number(b.current) - Number(a.current) || a.severity - b.severity);
}

const RUN_START: ReadonlySet<string> = new Set(["lifecycle.run-started"]);
const RUN_END: ReadonlySet<string> = new Set([
	"lifecycle.run-completed",
	"lifecycle.run-failed",
	"lifecycle.run-aborted",
	"lifecycle.run-unclassified",
	"lifecycle.interrupted",
	"lifecycle.detached",
]);

const PHASE_ORDER: Record<EndoCoordinatorPhaseV0, number> = {
	"awaiting-review": 0,
	"in-progress": 1,
	blocked: 2,
	open: 3,
	completed: 4,
};

/** The status projection. Pure: every record it needs is already read into `inputs`. */
interface CoordinatorSessionProjection {
	readonly events: readonly EndoEventV0[];
	readonly state: "complete" | "partial";
	readonly basisOf: ReturnType<typeof endoCoordinatorBasisResolverV0>;
}

interface CoordinatorStreamProjection {
	readonly sessions: ReadonlyMap<string, CoordinatorSessionProjection>;
	readonly inLog: (sessionId: string) => EndoCoordinatorLinkV0["inLog"];
	readonly count: EndoStreamCountV0;
	readonly unavailableReason: string | null;
}

export function endoCoordinatorStatusV0(inputs: EndoCoordinatorInputsV0): EndoCoordinatorStatusV0 {
	return projectCoordinatorStatus(inputs);
}

function projectCoordinatorStatus(
	inputs: EndoCoordinatorInputsV0,
	streams?: CoordinatorStreamProjection,
): EndoCoordinatorStatusV0 {
	const { readAtMs, staleAfterMs } = inputs;
	const findings: EndoCoordinatorFindingV0[] = [];
	const attention: EndoCoordinatorAttentionV0[] = [];

	// ---- sources -----------------------------------------------------------------------------------------------------------------------
	const tasksRead = inputs.tasks;
	const tasksSource: EndoCoordinatorSourceV0 = tasksRead.ok
		? {
				state: tasksRead.exists ? "ready" : "missing",
				freshness: tasksRead.exists
					? fresh(readAtMs, readAtMs)
					: notFresh("unavailable", "the task file is absent"),
				detail: tasksRead.exists
					? `task file revision ${tasksRead.file.revision}`
					: "no task file: no project is registered",
			}
		: {
				state: "unavailable",
				freshness: notFresh("unavailable", `the task file cannot be used (${tasksRead.reason})`),
				detail: tasksRead.reason,
			};
	if (!tasksRead.ok)
		findings.push({
			code: "tasks-unavailable",
			severity: "unavailable",
			subject: null,
			text: `The task file cannot be used (${tasksRead.reason}): nothing is said about any project or task.`,
		});
	const attemptsRead = inputs.attempts;
	const presence = inputs.presence ?? { attempts: true, receipts: true };
	const attemptsMissing = attemptsRead.ok && !presence.attempts;
	const receiptsMissing = attemptsRead.ok && !presence.receipts && attemptsRead.entries.length > 0;
	const attemptsSource: EndoCoordinatorSourceV0 = attemptsMissing
		? {
				state: "missing",
				freshness: notFresh("unavailable", "the attempt directory is absent"),
				detail: "no attempt directory",
			}
		: !attemptsRead.ok
			? {
					state: "unavailable",
					freshness: notFresh("unavailable", `the attempt records cannot be read (${attemptsRead.reason})`),
					detail: attemptsRead.reason,
				}
			: attemptsRead.problems.length > 0
				? {
						state: "partial",
						freshness: notFresh(
							"incomplete",
							`${attemptsRead.problems.length} attempt file(s) are not usable records`,
							readAtMs,
							readAtMs,
						),
						detail: `${attemptsRead.entries.length} attempt(s), ${attemptsRead.problems.length} unusable file(s)`,
					}
				: {
						state: "ready",
						freshness: fresh(readAtMs, readAtMs),
						detail: `${attemptsRead.entries.length} attempt(s)`,
					};
	if (attemptsMissing)
		findings.push({
			code: "attempt-records-missing",
			severity: "unavailable",
			subject: null,
			text: "The attempt directory is absent: attempt records, their checks and links are unknown, not assumed absent.",
		});
	if (receiptsMissing)
		findings.push({
			code: "receipt-records-missing",
			severity: "unavailable",
			subject: null,
			text: "The receipt directory is absent while attempts exist: no check result of any attempt is known, and none is assumed absent.",
		});
	if (!attemptsRead.ok)
		findings.push({
			code: "attempts-unavailable",
			severity: "unavailable",
			subject: null,
			text: `The attempt records cannot be read (${attemptsRead.reason}): no attempt, authorisation or send link is known.`,
		});
	else if (attemptsRead.problems.length > 0)
		findings.push({
			code: "attempt-records-unusable",
			severity: "integrity",
			subject: null,
			text: `${attemptsRead.problems.length} attempt file(s) are not usable records; attempts and links may be incomplete.`,
		});
	const log = inputs.events;
	const eventsSource: EndoCoordinatorSourceV0 =
		log.state === "unavailable"
			? {
					state: "unavailable",
					freshness: notFresh(
						"unavailable",
						streams?.unavailableReason ?? "the event log is absent or cannot be opened read-only",
					),
					detail: null,
				}
			: log.state === "partial"
				? {
						state: "partial",
						freshness: notFresh(
							"incomplete",
							streams === undefined
								? "the event log has a torn or unverifiable tail; only its verified prefix was read"
								: "some event streams are incomplete; only verified evidence was read",
							readAtMs,
							readAtMs,
						),
						detail: streams === undefined ? `${log.events.length} verified event(s)` : null,
					}
				: {
						state: "ready",
						freshness: fresh(readAtMs, readAtMs),
						detail:
							streams === undefined
								? `${log.events.length} event(s)`
								: streams.count.kind === "exact"
									? `${streams.count.count} event(s)`
									: null,
					};
	if (log.state === "unavailable")
		findings.push({
			code: "event-log-unavailable",
			severity: "unavailable",
			subject: null,
			text: "The event log is absent or cannot be opened read-only: no session is known.",
		});
	else if (log.state === "partial")
		findings.push({
			code: "event-log-incomplete",
			severity: "incomplete",
			subject: null,
			text:
				streams === undefined
					? "The event log has a torn or unverifiable tail: no session is reported active from it."
					: "Some event streams are incomplete: consult each session's evidence standing.",
		});

	// ---- scope -------------------------------------------------------------------------------------------------------------------------
	const file = tasksRead.ok ? tasksRead.file : null;
	const known = new Set(file?.projects.map((p) => p.id) ?? []);
	const requested = inputs.requested === null ? null : [...new Set(inputs.requested)];
	const inScope = file === null ? [] : file.projects.filter((p) => requested === null || requested.includes(p.id));
	const scopeIds = new Set(inScope.map((p) => p.id));
	const unknown = requested === null || file === null ? [] : requested.filter((id) => !known.has(id));
	for (const id of unknown)
		findings.push({
			code: "project-not-permitted-or-unknown",
			severity: "unavailable",
			subject: id,
			text: `Project ${id} is not in the task file; nothing is said about it.`,
		});

	// ---- explicit links ----------------------------------------------------------------------------------------------------------------
	const sessionEvents = new Map<string, EndoEventV0[]>();
	if (log.state !== "unavailable")
		for (const e of log.events) {
			const sid = e.coordinates.sessionId;
			if (sid === undefined) continue;
			const list = sessionEvents.get(sid);
			if (list === undefined) sessionEvents.set(sid, [e]);
			else list.push(e);
		}
	const inLog = (sessionId: string): EndoCoordinatorLinkV0["inLog"] =>
		streams?.inLog(sessionId) ?? (sessionEvents.has(sessionId) ? "yes" : log.state === "complete" ? "no" : "unknown");
	const taskProject = new Map(file?.tasks.map((t) => [t.id, t.projectId] as const) ?? []);
	const links: EndoCoordinatorLinkV0[] = [];
	for (const t of file?.tasks ?? [])
		for (const ref of t.sessions)
			links.push({
				taskId: t.id,
				sessionId: ref.sessionId,
				via: "operator-linked",
				basis: "operator-declared",
				source: ref.source,
				attemptId: null,
				launchId: ref.source === "pi-live" ? ref.launchId : null,
				recordedAtMs: ref.linkedAtMs,
				inLog: ref.source === "pi-live" ? inLog(ref.sessionId) : "not-applicable",
			});
	if (attemptsRead.ok)
		for (const e of attemptsRead.entries) {
			const a = e.authorized;
			if (a === null || taskProject.get(e.attempt.taskId) !== e.attempt.projectId) continue;
			links.push({
				taskId: e.attempt.taskId,
				sessionId: a.session,
				via: "send-authorized",
				basis: "controller-observed",
				source: "pi-live",
				attemptId: a.attemptId,
				launchId: a.launchId,
				recordedAtMs: a.recordedAtMs,
				inLog: inLog(a.session),
			});
		}
	const inScopeLink = (l: EndoCoordinatorLinkV0): boolean => scopeIds.has(taskProject.get(l.taskId) ?? "");
	for (const l of links)
		if (inScopeLink(l) && l.inLog === "no")
			findings.push({
				code: "session-link-not-in-log",
				severity: "integrity",
				subject: l.taskId,
				text: `Task ${l.taskId} names session ${l.sessionId} (${l.via}), which the complete event log does not record.`,
			});

	// ---- projects and tasks ------------------------------------------------------------------------------------------------------------
	const entriesByTask = new Map<string, NonNullable<Extract<EndoAttemptsReadV0, { ok: true }>["entries"]>>();
	if (attemptsRead.ok)
		for (const e of attemptsRead.entries) {
			if (taskProject.get(e.attempt.taskId) !== e.attempt.projectId) continue;
			entriesByTask.set(e.attempt.taskId, [...(entriesByTask.get(e.attempt.taskId) ?? []), e]);
		}
	const projects: EndoCoordinatorProjectV0[] = inScope.map((project) => {
		const read = inputs.attention.get(project.id);
		const view = read?.view ?? null;
		const head = view?.head ?? null;
		const headAt = read?.observedAtMs ?? readAtMs;
		const projectFreshness =
			view === null || view.state !== "ready"
				? notFresh("unavailable", "the project's verification records could not be read")
				: head === null
					? notFresh("unavailable", "HEAD of the project's registered path could not be observed")
					: view.truncated || view.unattributed > 0
						? notFresh(
								"incomplete",
								"some receipt or attempt files were not read or could not be placed",
								headAt,
								readAtMs,
							)
						: fresh(headAt, readAtMs);
		if (view !== null && view.state === "ready" && head === null)
			findings.push({
				code: "project-head-unavailable",
				severity: "unavailable",
				subject: project.id,
				text: `HEAD of project ${project.id}'s registered path could not be observed; no check reads as current.`,
			});
		const views = new Map(view?.state === "ready" ? view.tasks.map((t) => [t.taskId, t] as const) : []);
		const tasks: EndoCoordinatorTaskV0[] = (file?.tasks ?? [])
			.filter((t) => t.projectId === project.id)
			.map((t) => {
				const phase = ENDO_COORDINATOR_PHASE_OF_STATUS_V0[t.status];
				const entries = [...(entriesByTask.get(t.id) ?? [])].sort(
					(a, b) => b.attempt.preparedAtMs - a.attempt.preparedAtMs || (a.attempt.id < b.attempt.id ? 1 : -1),
				);
				const newest = entries[0];
				const latest =
					newest === undefined
						? null
						: {
								id: newest.attempt.id,
								state: endoDevelopAttemptStateV0(newest.handoff, newest.outcome),
								stateBasis: "operator-declared" as const,
								preparedAtMs: newest.attempt.preparedAtMs,
								sendAuthorized: newest.authorized !== null,
							};
				const gaps: EndoCoordinatorGapV0[] = [];
				let verification: EndoCoordinatorTaskV0["verification"];
				const tv = views.get(t.id);
				if (t.status === "done") {
					verification = {
						state: "not-read",
						basis: "controller-observed-host-check",
						receiptReadComplete: false,
						incomplete: false,
						freshness: notFresh("unavailable", "receipts of a completed task are not re-read by this status"),
						results: [],
						moreResults: 0,
					};
					gaps.push({
						code: "completed-not-reverified",
						text: "Completed by the operator's record; this status does not re-read its verification.",
					});
				} else if (attemptsMissing || (receiptsMissing && entries.length > 0)) {
					const code = attemptsMissing ? "attempt-records-missing" : "receipt-records-missing";
					verification = {
						state: "unavailable",
						basis: "controller-observed-host-check",
						receiptReadComplete: false,
						incomplete: true,
						freshness: notFresh(
							"unavailable",
							attemptsMissing
								? "the store's attempt directory is absent"
								: "the store's receipt directory is absent",
						),
						results: [],
						moreResults: 0,
					};
					gaps.push({
						code,
						text: attemptsMissing
							? "The store's attempt records are missing: its attempts and checks are unknown, not absent."
							: "The store's receipt records are missing: its check results are unknown, not absent.",
					});
				} else if (tv === undefined) {
					verification = {
						state: "unavailable",
						basis: "controller-observed-host-check",
						receiptReadComplete: false,
						incomplete: true,
						freshness: notFresh("unavailable", "the project's verification records could not be read"),
						results: [],
						moreResults: 0,
					};
					gaps.push({ code: "attention-unavailable", text: "Its verification records could not be read." });
				} else {
					const receiptReadComplete = read?.completeReceiptTasks.has(t.id) === true;
					const all = resultsOf(tv);
					const moreNotPassing = tv.more.notPassing + tv.morePlanned.notPassing;
					const moreNotCurrent = tv.more.notCurrent + tv.morePlanned.notCurrent;
					const moreAll = tv.more.commands + tv.morePlanned.checks;

					const current = head === null ? [] : all.filter((r) => r.current);
					const historicalFailure = all.some((r) => r.result.freshness === "stale" && r.severity === 0);
					const missing = receiptReadComplete
						? tv.planned.filter((p) => p.state === "not-run" && p.receipt === null)
						: [];
					const absence = missing.map((p) => `No receipt at HEAD for planned check "${p.name}".`).join(" ");
					const stale = all.flatMap(({ result }) => {
						if (result.receiptId === null) return [];
						switch (result.relation) {
							case "head-differs":
								return [`A check receipt records commit ${result.commit}, not current HEAD.`];
							case "at-head-changed":
								return ["A check receipt does not match the current clean tree."];
							case "other-worktree":
								return ["A check receipt is from another worktree."];
							case "other-repository":
								return ["A check receipt is from another repository."];
							default:
								return [];
						}
					});
					const staleReason = [...new Set(stale)].join(" ");
					let state: EndoCoordinatorVerificationStateV0;
					if (current.some((r) => r.severity === 0)) state = "failing";
					else if (current.some((r) => r.severity === 1)) state = "inconclusive";
					else if (!receiptReadComplete) state = "incomplete";
					else if (all.length + moreAll === 0) state = "no-checks";
					else if (head === null) state = "unavailable";
					else if (missing.length > 0) state = "incomplete";
					else if (
						head.clean &&
						all.length > 0 &&
						all.every((r) => r.current && r.result.outcome === "passed") &&
						moreNotCurrent === 0 &&
						moreNotPassing === 0
					)
						state = "incomplete";
					else state = "not-current";
					const incomplete = !receiptReadComplete || missing.length > 0 || state === "incomplete";
					let vFreshness: EndoCoordinatorFreshnessV0;
					if (incomplete)
						vFreshness = notFresh(
							"incomplete",
							!receiptReadComplete
								? "the receipt source was not read whole"
								: absence || "the receipt store cannot establish which receipts are missing",
							head === null ? null : headAt,
							readAtMs,
						);
					else if (head === null)
						vFreshness = notFresh("unavailable", "HEAD could not be observed, so no check reads as current");
					else if (state === "not-current")
						vFreshness = notFresh(
							stale.length > 0 ? "stale" : "unavailable",
							staleReason || "no receipt establishes a current result for every check",
							headAt,
							readAtMs,
						);
					else if (state === "no-checks")
						vFreshness = notFresh(
							"unavailable",
							"no check record was found; the absence of a record is not evidence about the work",
						);
					else vFreshness = fresh(headAt, readAtMs);
					verification = {
						state,
						basis: "controller-observed-host-check",
						receiptReadComplete,
						incomplete,
						freshness: vFreshness,
						results: all.slice(0, ENDO_COORDINATOR_LIMITS_V0.maxResultsPerTask).map((r) => r.result),
						moreResults: Math.max(0, all.length - ENDO_COORDINATOR_LIMITS_V0.maxResultsPerTask) + moreAll,
					};
					if (missing.length > 0) gaps.push({ code: "no-receipt-for-check", text: absence });
					if (state === "incomplete" && receiptReadComplete && missing.length === 0)
						gaps.push({
							code: "receipt-history-unverifiable",
							text: "The checks shown passed at this HEAD, but the store has no independent record of which receipts should exist. A surviving pass does not establish that a later receipt was retained or that the task passed.",
						});
					if (head === null)
						gaps.push({
							code: "head-unavailable",
							text: "HEAD of the project could not be observed for this read.",
						});
					if ((t.status === "in-progress" || t.status === "review") && entries.length === 0)
						gaps.push({ code: "no-attempt", text: "No attempt record exists for this task." });
					if (state === "no-checks")
						gaps.push({
							code: "no-check-recorded",
							text: "No verification receipt was found in the complete read of its attempts.",
						});
					if (historicalFailure && state !== "failing")
						gaps.push({
							code: "earlier-failure-not-current",
							text: "A failed receipt does not apply to the current clean HEAD. It is historical evidence, not a current failure.",
						});
					if (state === "not-current" || (missing.length > 0 && stale.length > 0)) {
						gaps.push({
							code: "checks-not-current",
							text: staleReason || "No receipt establishes a current result for every check.",
						});
						if (!all.some((r) => r.result.relation === "at-head"))
							gaps.push({
								code: "no-check-at-current-head",
								text: "No check receipt at the current HEAD was found.",
							});
					}
					if (tv.unreadable > 0)
						gaps.push({
							code: "receipts-unreadable",
							text: `${tv.unreadable} attempt receipt directory(ies) could not be read.`,
						});
					if (tv.skipped > 0)
						gaps.push({
							code: "receipts-skipped-at-limit",
							text: `${tv.skipped} attempt(s) were not read: the read limit was reached.`,
						});
					if (tv.problems > 0)
						gaps.push({
							code: "receipt-files-unusable",
							text: `${tv.problems} receipt file(s) are not usable receipts.`,
						});
					const unattributed = view?.unattributed ?? 0;
					if (tv.records > 0 || unattributed > 0)
						gaps.push({
							code: "attempt-records-unusable",
							text:
								unattributed > 0
									? `${unattributed} unusable attempt record file(s) could not be attributed to a task.`
									: `${tv.records} of its attempt record file(s) are not usable.`,
						});
					if (latest?.state === "reported" && !current.some((r) => r.result.outcome === "passed"))
						gaps.push({
							code: "report-recorded-unverified",
							text: "The operator recorded a report for its latest attempt (operator-declared; what the report claims is not read by this status). This read did not establish a passing check at the current clean HEAD.",
						});
					if (t.status === "review" && !current.some((r) => r.result.outcome === "passed"))
						gaps.push({
							code: "review-without-passing-check",
							text: "It awaits review and this read did not establish a passing check at the current clean HEAD.",
						});
					if (t.status === "review" && state === "failing")
						findings.push({
							code: "status-contradicts-verification",
							severity: "contradiction",
							subject: t.id,
							text: `Task ${t.id} is in review by the operator's record while a check of it fails.`,
						});
				}
				const taskLinks = links.filter((l) => l.taskId === t.id);
				return {
					taskId: t.id,
					projectId: t.projectId,
					title: t.title,
					status: t.status,
					phase,
					statusSource: "operator-declared" as const,
					updatedAtMs: t.updatedAtMs,
					revision: t.revision,
					attempts: { count: entries.length, latest },
					verification,
					gaps,
					sessions: taskLinks,
					association: taskLinks.length > 0 ? ("explicit" as const) : ("unknown" as const),
				};
			})
			.sort((a, b) => PHASE_ORDER[a.phase] - PHASE_ORDER[b.phase]);
		const counts = Object.fromEntries(ENDO_COORDINATOR_PHASES_V0.map((p) => [p, 0])) as Record<
			EndoCoordinatorPhaseV0,
			number
		>;
		for (const t of tasks) counts[t.phase] += 1;
		return {
			id: project.id,
			name: project.name,
			source: "operator-declared",
			head,
			freshness: projectFreshness,
			counts,
			tasks,
		};
	});

	// ---- sessions ----------------------------------------------------------------------------------------------------------------------
	const allSessions: { session: EndoCoordinatorSessionV0; outOfScope: boolean }[] = [];
	const futureEvents = new Map<string, number>();
	const legacyBasis = endoCoordinatorBasisResolverV0(log.state === "unavailable" ? [] : log.events);
	const sessionRows =
		streams?.sessions ??
		new Map(
			[...sessionEvents].map(([id, events]) => [
				id,
				{
					events,
					state: log.state === "complete" ? ("complete" as const) : ("partial" as const),
					basisOf: legacyBasis,
				},
			]),
		);
	for (const [sessionId, { events: sessionEventList, state: sessionState, basisOf }] of sessionRows) {
		let stateBasis: EndoCoordinatorBasisV0 = "unclassified";
		const overview = reduceEndoSessionOverviewV0(sessionEventList, (event) => {
			stateBasis = basisOf(event);
		});
		const allTimes = sessionEventList.map((e) => Date.parse(e.at)).filter((n) => Number.isFinite(n));
		// A time after the read is not evidence of recency: it is left out of freshness, and the session is not reported active from it.
		const future = allTimes.filter((n) => n > readAtMs).length;
		const times = allTimes.filter((n) => n <= readAtMs);
		const firstEventAtMs = times.length === 0 ? 0 : Math.min(...times);
		const lastEventAtMs = times.length === 0 ? 0 : Math.max(...times);
		const open = overview.state === "idle" || overview.state === "running";
		if (future > 0) futureEvents.set(sessionId, future);
		const sessionFreshness: EndoCoordinatorFreshnessV0 =
			sessionState === "partial"
				? notFresh("incomplete", "the event log's tail could not be verified", lastEventAtMs, readAtMs)
				: future > 0
					? notFresh("incomplete", "some of its events are dated after this read", lastEventAtMs, readAtMs)
					: readAtMs - lastEventAtMs > staleAfterMs
						? notFresh(
								"stale",
								`its newest recorded event is older than ${Math.round(staleAfterMs / 1000)} s`,
								lastEventAtMs,
								readAtMs,
							)
						: fresh(lastEventAtMs, readAtMs);
		const observation = open && sessionFreshness.state === "fresh" ? "active" : "last-observed";
		const basisCounts = { events: sessionEventList.length, agentReported: 0, controllerObserved: 0, unclassified: 0 };
		const activityAll: EndoCoordinatorActivityV0[] = sessionEventList.map((e) => {
			const basis = basisOf(e);
			if (basis === "agent-reported") basisCounts.agentReported += 1;
			else if (basis === "controller-observed") basisCounts.controllerObserved += 1;
			else basisCounts.unclassified += 1;
			return { kind: e.kind, atMs: Date.parse(e.at), basis, eventId: e.id };
		});
		const activity = activityAll.slice(-ENDO_COORDINATOR_LIMITS_V0.maxActivityPerSession).reverse();
		const newestBasis = (kinds: ReadonlySet<string>): EndoCoordinatorBasisV0 => {
			for (let i = sessionEventList.length - 1; i >= 0; i -= 1) {
				const e = sessionEventList[i] as EndoEventV0;
				if (kinds.has(e.kind)) return basisOf(e);
			}
			return "unclassified";
		};
		const sessionLinks = links.filter((l) => l.sessionId === sessionId);
		const scopedLinks = sessionLinks.filter(inScopeLink);
		const session: EndoCoordinatorSessionV0 = {
			sessionId,
			runtime: overview.session.status === "reported" ? overview.session.value.runtime : null,
			runtimeSessionId: overview.session.status === "reported" ? overview.session.value.runtimeSessionId : null,
			observation,
			recordedState: overview.state,
			stateBasis,
			freshness: sessionFreshness,
			firstEventAtMs,
			lastEventAtMs,
			openRun: overview.run === null ? null : { turns: overview.run.turns, basis: newestBasis(RUN_START) },
			lastRun:
				overview.lastRun === null
					? null
					: {
							outcome: overview.lastRun.outcome,
							turns: overview.lastRun.turns,
							basis: newestBasis(RUN_END),
						},
			activity,
			moreActivity: Math.max(0, activityAll.length - activity.length),
			counts: { ...basisCounts, anomalies: overview.anomalies.length },
			association: scopedLinks.length > 0 ? "explicit" : "unknown",
			links: scopedLinks,
		};
		// A session linked only to tasks out of scope is never listed, only counted.
		allSessions.push({ session, outOfScope: scopedLinks.length === 0 && sessionLinks.length > 0 });
	}
	allSessions.sort(
		(a, b) =>
			b.session.lastEventAtMs - a.session.lastEventAtMs || (a.session.sessionId < b.session.sessionId ? -1 : 1),
	);
	const unlistedSessions = { unknownRelationship: 0, unknownActive: 0, outOfScope: 0 };
	const listed: EndoCoordinatorSessionV0[] = [];
	for (const { session: s, outOfScope } of allSessions) {
		const show = s.association === "explicit" || (!outOfScope && requested === null);
		if (!show) {
			if (outOfScope) unlistedSessions.outOfScope += 1;
			else {
				unlistedSessions.unknownRelationship += 1;
				if (s.observation === "active") unlistedSessions.unknownActive += 1;
			}
			continue;
		}
		listed.push(s);
	}
	const sessions = listed.slice(0, ENDO_COORDINATOR_LIMITS_V0.maxSessions);
	if (listed.length > sessions.length)
		findings.push({
			code: "sessions-truncated",
			severity: "incomplete",
			subject: null,
			text: `${listed.length - sessions.length} older session(s) are not listed.`,
		});
	for (const s of sessions) {
		const future = futureEvents.get(s.sessionId);
		if (future !== undefined)
			findings.push({
				code: "event-time-in-future",
				severity: "integrity",
				subject: s.sessionId,
				text: `Session ${s.sessionId} has ${future} recorded event(s) dated after this read; they are not counted as recent activity.`,
			});
		if ((s.recordedState === "idle" || s.recordedState === "running") && s.observation !== "active")
			findings.push({
				code: "session-recorded-open-but-stale",
				severity: "stale",
				subject: s.sessionId,
				text: `Session ${s.sessionId} was last recorded as ${s.recordedState}, but that record is ${s.freshness.state}; it is not reported as active.`,
			});
		if (s.counts.anomalies > 0)
			findings.push({
				code: "session-lifecycle-anomalies",
				severity: "contradiction",
				subject: s.sessionId,
				text: `Session ${s.sessionId} has ${s.counts.anomalies} recorded event(s) out of lifecycle order.`,
			});
	}

	// ---- attention (advisory) ----------------------------------------------------------------------------------------------------------
	for (const f of findings)
		if (f.severity === "unavailable")
			attention.push({ kind: "source-unavailable", subject: f.subject, text: f.text });
	for (const p of projects)
		for (const t of p.tasks) {
			if (t.phase === "awaiting-review")
				attention.push({
					kind: "awaiting-your-review",
					subject: t.taskId,
					text: `Task ${t.taskId} awaits your review (verification: ${t.verification.state}).`,
				});
			if (t.verification.state === "failing")
				attention.push({
					kind: "verification-failing",
					subject: t.taskId,
					text: `A check of task ${t.taskId} fails.`,
				});
			if (t.verification.state === "inconclusive")
				attention.push({
					kind: "verification-inconclusive",
					subject: t.taskId,
					text: `A check of task ${t.taskId} is inconclusive.`,
				});
			if (t.phase === "blocked")
				attention.push({
					kind: "blocked",
					subject: t.taskId,
					text: `Task ${t.taskId} is blocked by the operator's record.`,
				});
			if (
				(t.phase === "in-progress" || t.phase === "awaiting-review") &&
				t.verification.state === "not-current" &&
				(t.verification.freshness.state === "stale" || t.verification.results.some((r) => r.freshness === "stale"))
			)
				attention.push({
					kind: "evidence-stale",
					subject: t.taskId,
					text: `Task ${t.taskId}'s checks are not current; recheck before relying on them.`,
				});
		}
	for (const f of findings) {
		if (f.severity === "contradiction") attention.push({ kind: "contradiction", subject: f.subject, text: f.text });
		if (f.code === "session-recorded-open-but-stale")
			attention.push({ kind: "evidence-stale", subject: f.subject, text: f.text });
	}

	return {
		schemaVersion: ENDO_COORDINATOR_STATUS_SCHEMA_V0,
		readAtMs,
		staleAfterMs,
		authority: ENDO_COORDINATOR_AUTHORITY_V0,
		scope: { requested, projects: inScope.map((p) => p.id), unknown },
		sources: { tasks: tasksSource, attempts: attemptsSource, events: eventsSource },
		projects,
		sessions,
		unlistedSessions,
		attention,
		findings,
		notEstablished: ENDO_COORDINATOR_NOT_ESTABLISHED_V0,
	};
}

type StoreInputs = Omit<EndoCoordinatorInputsV0, "events"> & { eventStore: EndoEventStoreReadV0 };

function eventStreamV1({ standing }: EndoEventStreamReadV0): EndoCoordinatorEventStreamV1 {
	return {
		...standing,
		findings: standing.findings.map(eventFindingV1),
	};
}

function eventFindingV1(
	finding: import("../../storage/event-store-read.ts").EndoEventStreamIntegrityFindingV0,
): EndoCoordinatorEventFindingV1 {
	return finding.code === "duplicate-event-id-across-streams"
		? {
				code: finding.code,
				stream: finding.stream,
				other: finding.other,
				eventId: finding.eventId,
				conflict: finding.conflict,
			}
		: { code: finding.code };
}

function storeProjection(inputs: StoreInputs, perSession: boolean) {
	const read = inputs.eventStore;
	const streams = read.evidence ? read.streams : [];
	const findings: EndoCoordinatorEventFindingV1[] = read.evidence
		? read.findings.map(eventFindingV1)
		: [{ code: read.reason === "format-barrier-broken" ? "format-barrier-broken" : "barrier-unavailable" }];
	const discovery = endoCoordinatorEventDiscoveryStandingV1(read.coverage.discoveryComplete, findings);
	const completeness = endoCoordinatorWeakestEventStandingV1([
		...streams.map(({ standing }) => standing.completeness),
		...discovery,
	]);
	const sourceState = endoCoordinatorEventSourceStateV1(completeness, read.coverage.verification);
	const count = endoCountStreamEventsV0(read, () => true).total;
	const bySession = new Map<string, Map<EndoEventStreamReadV0, EndoEventV0[]>>();
	const resolvers = new Map<EndoEventStreamReadV0, ReturnType<typeof endoCoordinatorBasisResolverV0>>();
	const legacyStream = streams.find(({ standing }) => standing.key === "legacy");
	const legacyEvents = legacyStream?.events.slice(0, legacyStream.evidenceLength) ?? [];
	const legacyBasis = endoCoordinatorBasisResolverV0(legacyEvents);
	const legacyByAttachment = new Map<string, Map<string, EndoEventV0>>();
	if (read.evidence && read.legacySealVerified === true) {
		for (const event of legacyEvents) {
			const owner = endoCoordinatorEventProducerAttachmentV0(event.producer);
			if (owner === undefined) continue;
			const history = legacyByAttachment.get(owner);
			if (history === undefined) legacyByAttachment.set(owner, new Map([[event.id, event]]));
			else history.set(event.id, event);
		}
	}
	for (const stream of streams) {
		const events = stream.events.slice(0, stream.evidenceLength);
		const { stream: identity } = stream.standing;
		const inherited = identity.kind === "attachment" ? legacyByAttachment.get(identity.attachmentId) : undefined;
		resolvers.set(
			stream,
			identity.kind === "legacy"
				? legacyBasis
				: endoCoordinatorBasisResolverV0(
						events,
						inherited === undefined ? undefined : { events: inherited, basisOf: legacyBasis },
					),
		);
		for (const event of events) {
			const id = event.coordinates.sessionId;
			if (id === undefined) continue;
			let segments = bySession.get(id);
			if (segments === undefined) {
				segments = new Map();
				bySession.set(id, segments);
			}
			const segment = segments.get(stream);
			if (segment === undefined) segments.set(stream, [event]);
			else segment.push(event);
		}
	}
	const standings = new Map<string, ReturnType<typeof endoSessionStreamsV0>>();
	const standingOf = (sessionId: string) => {
		let standing = standings.get(sessionId);
		if (standing !== undefined) return standing;
		const indexed = bySession.get(sessionId);
		standing = endoSessionStreamsV0(
			read.evidence
				? {
						...read,
						streams: streams.map((stream) => {
							const events = indexed?.get(stream) ?? [];
							return { ...stream, events, evidenceLength: events.length };
						}),
					}
				: read,
			sessionId,
		);
		standings.set(sessionId, standing);
		return standing;
	};
	let historiesAmbiguous = false;
	const displayed = new Map<string, EndoCoordinatorSessionEventStandingV1>();
	const sessions = new Map<string, CoordinatorSessionProjection>();
	if (sourceState !== "unavailable") {
		const states = new Map(streams.map(({ standing }) => [standing.key, standing.completeness]));
		for (const [id, segments] of bySession) {
			const { found, uncertain, discoveryIncomplete } = standingOf(id);
			let events: readonly EndoEventV0[];
			let basisOf: CoordinatorSessionProjection["basisOf"];
			if (segments.size === 1) {
				const [stream, segment] = segments.entries().next().value!;
				events = segment;
				basisOf = resolvers.get(stream)!;
			} else {
				const legacy = legacyStream === undefined ? undefined : segments.get(legacyStream);
				const own = [...segments].find(([stream]) => stream.standing.stream.kind === "attachment");
				const attachment = own?.[0].standing.stream;
				if (
					segments.size !== 2 ||
					legacy === undefined ||
					own === undefined ||
					attachment?.kind !== "attachment" ||
					!read.evidence ||
					read.legacySealVerified !== true ||
					legacy.some(
						({ producer }) => endoCoordinatorEventProducerAttachmentV0(producer) !== attachment.attachmentId,
					) ||
					own[1].some((event) => legacyByAttachment.get(attachment.attachmentId)?.has(event.id))
				) {
					historiesAmbiguous = true;
					continue;
				}
				events = [...legacy, ...own[1]];
				const historical = new Set(legacy);
				const ownBasis = resolvers.get(own[0])!;
				basisOf = (event) => (historical.has(event) ? legacyBasis(event) : ownBasis(event));
			}
			const sessionCompleteness = endoCoordinatorWeakestEventStandingV1([
				...[...new Set([...found, ...uncertain])].map((key) => states.get(key)!),
				...discovery,
			]);
			sessions.set(id, {
				events,
				basisOf,
				state: (perSession ? sessionCompleteness === "complete" : sourceState === "ready") ? "complete" : "partial",
			});
			displayed.set(id, { completeness: sessionCompleteness, found, uncertain, discoveryIncomplete });
		}
	}
	const legacyHistoryUnavailable = !perSession && historiesAmbiguous;
	if (legacyHistoryUnavailable) sessions.clear();
	if (historiesAmbiguous) findings.push({ code: "session-history-ambiguous" });
	const projectedLog =
		sourceState === "unavailable" || legacyHistoryUnavailable
			? { state: "unavailable" as const }
			: { state: sourceState === "ready" ? ("complete" as const) : ("partial" as const), events: [] };
	const base = projectCoordinatorStatus(
		{ ...inputs, events: projectedLog },
		{
			sessions,
			count,
			inLog: (id) => standingOf(id).inLog,
			unavailableReason: read.evidence
				? null
				: read.reason === "format-barrier-broken"
					? "the event store's format barrier cannot be trusted"
					: "the event store's format could not be established during this read",
		},
	);
	return { base, streams, findings, completeness, count, displayed };
}

export function endoCoordinatorEventProducerAttachmentV0(producer: string): string | undefined {
	return /^(?:pi-rpc-adapter|pi-lifecycle|codex-app-server|codex-lifecycle|acp-adapter|acp-lifecycle):(.+)$/.exec(
		producer,
	)?.[1];
}

export function endoCoordinatorStatusOfStoreV0(inputs: StoreInputs): EndoCoordinatorStatusV0 {
	const read = inputs.eventStore;
	if (read.evidence && read.format === "legacy-only" && read.coverage.verification === "global")
		return endoCoordinatorStatusV0({ ...inputs, events: endoSessionLogOfStreamV0(read.streams[0]) });
	return storeProjection(inputs, false).base;
}

export function endoCoordinatorStatusV1(inputs: StoreInputs): EndoCoordinatorStatusV1 {
	const { base, streams, findings, completeness, count, displayed } = storeProjection(inputs, true);
	return {
		...base,
		schemaVersion: ENDO_COORDINATOR_STATUS_SCHEMA_V1,
		sources: {
			...base.sources,
			events: {
				...base.sources.events,
				completeness,
				streams: streams.map(({ standing }) => standing.key),
				coverage: inputs.eventStore.coverage,
				discoveryComplete: inputs.eventStore.coverage.discoveryComplete,
				findings,
				count,
			},
		},
		eventStreams: streams.map(eventStreamV1),
		sessions: base.sessions.map((session) => ({ ...session, eventStanding: displayed.get(session.sessionId)! })),
	};
}

const iso = (ms: number | null): string => (ms === null ? "unknown" : new Date(ms).toISOString());
const age = (ms: number | null): string => {
	if (ms === null) return "age unknown";
	const s = Math.round(ms / 1000);
	if (s < 120) return `${s}s ago`;
	const m = Math.round(s / 60);
	if (m < 120) return `${m}m ago`;
	const h = Math.round(m / 60);
	return h < 48 ? `${h}h ago` : `${Math.round(h / 24)}d ago`;
};

/** The operator-facing text of a status reading (stderr of `endo coordinator status`). */
export function renderEndoCoordinatorStatusV0(status: EndoCoordinatorStatusV0): string {
	const out: string[] = [];
	out.push(
		`coordinator status ${status.schemaVersion} read ${iso(status.readAtMs)} (read-only; grants nothing; decisions are yours)`,
	);
	const src = status.sources;
	out.push(
		`  sources   tasks=${src.tasks.state}/${src.tasks.freshness.state} attempts=${src.attempts.state}/${src.attempts.freshness.state} events=${src.events.state}/${src.events.freshness.state}`,
	);
	for (const p of status.projects) {
		const head =
			p.head === null ? "HEAD unavailable" : `HEAD ${p.head.commit.slice(0, 12)}${p.head.clean ? "" : " (dirty)"}`;
		out.push(`  project   ${p.id} ${p.name} [${p.freshness.state}] ${head}`);
		for (const t of p.tasks) {
			out.push(
				`    task    [${t.phase}; operator-declared] ${t.taskId} ${t.title} — verification ${t.verification.state} [${t.verification.freshness.state}]; attempts ${t.attempts.count}${t.attempts.latest === null ? "" : ` (latest ${t.attempts.latest.state})`}; sessions ${t.association}`,
			);
			for (const g of t.gaps) out.push(`      gap   ${g.code}: ${g.text}`);
		}
	}
	if (status.sessions.length === 0) out.push("  sessions  none listed");
	for (const s of status.sessions)
		out.push(
			`  session   [${s.observation}] ${s.sessionId} recorded ${s.recordedState} (${s.stateBasis}) [${s.freshness.state}] last event ${iso(s.lastEventAtMs)} (${age(s.freshness.ageMs)}); last run ${s.lastRun === null ? "none" : `${s.lastRun.outcome} [${s.lastRun.basis}]`}; association ${s.association}`,
		);
	const u = status.unlistedSessions;
	if (u.unknownRelationship + u.outOfScope > 0)
		out.push(
			`  unlisted  ${u.unknownRelationship} session(s) of unknown relationship (${u.unknownActive} active); ${u.outOfScope} linked only to projects not asked for (activity not reported)`,
		);
	for (const a of status.attention) out.push(`  attention [${a.kind}] ${a.text}`);
	for (const f of status.findings) out.push(`  finding   [${f.severity}] ${f.code}: ${f.text}`);
	out.push("  not established:");
	for (const n of status.notEstablished) out.push(`    - ${n}`);
	return `${out.join("\n")}\n`;
}
