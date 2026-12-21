// `dispatch <assignmentId> <attemptId>` on an attached `endo develop` terminal (ENDOPHASIA-DISPATCH-001).
//
// The operator's way to reach the existing governed dispatcher (`dispatchEndoAssignmentAttemptV0`,
// adapters/develop/assignment-dispatch.ts) with the live adapter this terminal already holds. Nothing here adds authority:
// - the dispatcher plans, re-validates, claims the shared attempt route and records the write-once authorisation and outcome;
// - this file only shows the plan whole, asks for that plan's own random phrase on THIS terminal, and reports the outcome;
// - a session authority (a paired page's grant) never answers it, and no browser route reaches it;
// - an `unknown` outcome is reported as unknown and never retried (a second `dispatch` of the attempt is refused by the route).

import {
	dispatchEndoAssignmentAttemptV0,
	type EndoAssignmentDispatchOutcomeV0,
	type EndoAssignmentDispatchPlanV0,
	type EndoAssignmentNativeEscalationObserverV0,
	type EndoAssignmentReadOnlyObserverV0,
} from "../adapters/develop/assignment-dispatch.ts";
import type { EndoDispatchObserverV0 } from "../adapters/develop/dispatch-observations.ts";
import { GitRevisionObserverV0 } from "../adapters/git/revision-observer.ts";
import { gitStateReaderV0 } from "../adapters/git/state-observer.ts";
import { endoAdapterSessionKeyV0 } from "../protocol/develop-adapter.ts";
import type { EndoAdapterHarnessReportBasisV0 } from "../protocol/develop-adapter-observation.ts";
import type { EndoDevelopLiveAdapterV0 } from "../runtime/contracts/develop-adapter.ts";
import { takeEndoStateObservationV0 } from "../runtime/contracts/develop-observations.ts";
import { DevelopAttemptRoutesStoreV0 } from "../storage/develop-attempt-routes.ts";

export const ENDO_TERMINAL_DISPATCH_USAGE_V0 =
	"usage: dispatch <assignmentId> <attemptId>   (`endo assign list` and `endo attempt list` show them)";

/** How long the operator has to answer one dispatch question. After that the plan is declined, and a new `dispatch` makes a new one. */
export const ENDO_TERMINAL_DISPATCH_APPROVAL_WINDOW_MS_V0 = 5 * 60_000;

export type EndoTerminalDispatchLineV0 =
	| { kind: "dispatch"; assignmentId: string; attemptId: string }
	| { kind: "usage" }
	| null;

/** `dispatch <assignmentId> <attemptId>`, exactly two words after the verb; anything else that starts with `dispatch` is a usage error. */
export function parseEndoTerminalDispatchLineV0(line: string): EndoTerminalDispatchLineV0 {
	const words = line.trim().split(/\s+/);
	if (words[0] !== "dispatch") return null;
	if (words.length !== 3) return { kind: "usage" };
	return { kind: "dispatch", assignmentId: words[1] as string, attemptId: words[2] as string };
}

/** The refusal an ACP terminal gives: assignment dispatch is not offered for ACP, and nothing is read, recorded or sent. */
export const ENDO_TERMINAL_DISPATCH_ACP_REFUSAL_V0 = {
	status: "refused",
	stage: "plan",
	code: "harness-unsupported",
	detail:
		"assignment dispatch is offered on Pi and Codex terminals only; an ACP session cannot carry an assignment-linked attempt. Nothing was read, recorded or sent.",
	routeClaimed: false,
	authorizationWritten: false,
} as const;

// Terminal output never carries control characters, bidi overrides or line breaks from a record: a field is one line, and the brief
// keeps only its own newlines and tabs. Escaped, not dropped, so what was there is still visible.
const UNSAFE_FIELD = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g;
const UNSAFE_MULTILINE = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g;
const escapeChar = (ch: string): string => {
	const code = ch.charCodeAt(0);
	return code <= 0xff ? `\\x${code.toString(16).padStart(2, "0")}` : `\\u${code.toString(16).padStart(4, "0")}`;
};
const clip = (value: string, max: number): string => value.replace(UNSAFE_FIELD, escapeChar).slice(0, max);
const clipMultiline = (value: string, max: number): string =>
	value.replace(/\r\n/g, "\n").replace(UNSAFE_MULTILINE, escapeChar).slice(0, max);

const ACCESS_WORDS: Record<EndoAssignmentDispatchPlanV0["accessEnforcement"], string> = {
	"read-write": "read-write intended",
	"read-only-observed": "read-only, observed: this session's own sandbox reports read-only",
	"read-only-not-enforceable":
		"read-only INTENDED, NOT ENFORCED: this harness has no read-only boundary, so the session can still write to this worktree",
};

/** The plan, whole, as the operator reads it before typing the phrase. The brief is the exact prompt that would be sent. */
export function endoTerminalDispatchQuestionV0(plan: EndoAssignmentDispatchPlanV0, expiresAtMs: number): string {
	const hhmmss = new Date(expiresAtMs).toTimeString().slice(0, 8);
	return [
		"",
		"=== DISPATCH: approve sending this assignment's attempt? ===",
		`assignment  ${plan.assignmentId} (revision ${plan.assignmentRevision})`,
		`task        ${plan.taskId} (revision ${plan.taskRevision}) in project ${plan.projectId}`,
		`attempt     ${plan.attemptId}`,
		`harness     ${plan.harnessFamily} (${plan.source}, ${plan.controlPath})`,
		`session     ${clip(plan.sessionKey, 200)}`,
		`attachment  ${clip(plan.attachmentId, 120)}  instance ${clip(plan.instanceId, 80)}`,
		`worktree    ${clip(plan.worktreePath, 400)}`,
		`access      ${ACCESS_WORDS[plan.accessEnforcement]}`,
		`proposal    ${plan.proposalDigest}`,
		`expires     ${hhmmss}`,
		"--- the exact brief, sent as the prompt ---",
		clipMultiline(plan.brief, 64 * 1024),
		"--- end of brief ---",
		"Approving sends this brief once, as a new prompt, to this session. It is not completion, it changes no task status,",
		"and it is never retried. A session authority does not cover it.",
		`Type ${plan.requiredPhrase} to send exactly this brief; anything else declines.`,
		"",
	].join("\n");
}

/**
 * Codex's own read-only observation, for a read-only-intended assignment: the effective sandbox Codex reported when its thread started
 * (`adapters/codex/checks.ts` verifies it against what was asked). `true` only for `readOnly`; `null` before any thread policy is known.
 */
export function endoCodexReadOnlyObserverV0(
	view: () => {
		effectivePolicy: { sandbox: unknown } | null;
	},
): EndoAssignmentReadOnlyObserverV0 {
	return () => {
		const sandbox = view().effectivePolicy?.sandbox;
		if (typeof sandbox !== "object" || sandbox === null || !("type" in sandbox)) return null;
		return sandbox.type === "readOnly";
	};
}

/**
 * The controller's Git observer for dispatches from a terminal (REVIEW-PILOT-001A): the hardened, read-only state reader
 * (adapters/git/state-observer.ts), bounded in time. It observes the authorised worktree's top only; it runs no hook and writes nothing.
 */
export function endoTerminalDispatchObserverV0(version: string, timeoutMs = 30_000): EndoDispatchObserverV0 {
	return {
		version,
		// REVIEW-PILOT-001B: one Git observer per take, bound to the caller's signal. On abort, or at this take's own bound, no further
		// Git process starts and the running one is killed; the take resolves only once every Git process it started has exited.
		cancellable: true,
		take: async (directory, options = {}) => {
			const own = new AbortController();
			const signal = options.signal === undefined ? own.signal : AbortSignal.any([options.signal, own.signal]);
			const git = new GitRevisionObserverV0({ signal });
			try {
				return await takeEndoStateObservationV0(gitStateReaderV0(git), directory, { timeoutMs });
			} finally {
				own.abort();
				await git.idle();
			}
		},
	};
}

/**
 * One terminal question: the caller writes `text`, reads ONE answer line on this terminal, and returns it, or null when the question
 * ended without an answer (cancelled, shutting down, or out of time). The caller serialises it with its other questions.
 */
export type EndoTerminalDispatchAskV0 = (text: string, signal: AbortSignal) => Promise<string | null>;

export async function runEndoTerminalDispatchV0(options: {
	root: string;
	adapter: EndoDevelopLiveAdapterV0;
	assignmentId: string;
	attemptId: string;
	ask: EndoTerminalDispatchAskV0;
	via: "controlling-terminal" | "workbench-terminal";
	signal: AbortSignal;
	/** This session's own read-only observation (Codex); a harness with none (Pi) passes nothing. */
	observeReadOnly?: EndoAssignmentReadOnlyObserverV0;
	/** Where that answer comes from (R02). */
	harnessReportBasis?: EndoAdapterHarnessReportBasisV0;
	/** This session's native escalation mode (REVIEW-PILOT-001B); a harness without native escalation (Pi) passes nothing. */
	observeNativeEscalation?: EndoAssignmentNativeEscalationObserverV0;
	/** The controller's Git observer: pre-transport and post-transport observations are recorded when it is given. */
	observe?: EndoDispatchObserverV0;
	approvalWindowMs?: number;
	now?: () => number;
}): Promise<EndoAssignmentDispatchOutcomeV0> {
	const now = options.now ?? Date.now;
	const windowMs = options.approvalWindowMs ?? ENDO_TERMINAL_DISPATCH_APPROVAL_WINDOW_MS_V0;
	// An attempt whose route is already claimed (accepted, refused after commitment, or unknown) is never sent again. Say so before
	// asking the operator to approve a send that cannot happen. Read-only: the dispatcher's claim inside the coordination lock stays
	// the authority on exclusivity, and still refuses a claim that appears after this read.
	const route = DevelopAttemptRoutesStoreV0.forRoot(options.root).read(options.attemptId);
	if (route.state === "present")
		return {
			status: "refused",
			stage: "plan",
			attemptId: options.attemptId,
			assignmentId: options.assignmentId,
			code: "already-authorized",
			detail: `attempt route already claimed by ${route.record.route}; an attempt is never sent again`,
			routeClaimed: false,
			authorizationWritten: false,
		};
	// A route record that cannot be read is never taken as absent: refuse before asking, as the in-lock claim would.
	if (route.state === "problem")
		return {
			status: "refused",
			stage: "plan",
			attemptId: options.attemptId,
			assignmentId: options.assignmentId,
			code: "unreadable",
			detail: `attempt route record could not be read (${route.reason}); nothing was asked or sent`,
			routeClaimed: false,
			authorizationWritten: false,
		};
	return dispatchEndoAssignmentAttemptV0({
		root: options.root,
		assignmentId: options.assignmentId,
		attemptId: options.attemptId,
		adapter: options.adapter,
		...(options.observeReadOnly === undefined ? {} : { observeReadOnly: options.observeReadOnly }),
		...(options.harnessReportBasis === undefined ? {} : { harnessReportBasis: options.harnessReportBasis }),
		...(options.observeNativeEscalation === undefined
			? {}
			: { observeNativeEscalation: options.observeNativeEscalation }),
		...(options.observe === undefined ? {} : { observe: options.observe }),
		...(options.now === undefined ? {} : { now: options.now }),
		approve: async (plan) => {
			if (options.signal.aborted) return { approved: false, reason: "aborted" };
			const expiresAtMs = now() + windowMs;
			const signal = AbortSignal.any([options.signal, AbortSignal.timeout(windowMs)]);
			const answer = await options.ask(endoTerminalDispatchQuestionV0(plan, expiresAtMs), signal);
			if (answer === null)
				return { approved: false, reason: signal.aborted && !options.signal.aborted ? "expired" : "aborted" };
			// The phrase is this plan's own: exact match only, typed on this terminal, before its window ended.
			if (answer.trim() !== plan.requiredPhrase || now() > expiresAtMs)
				return { approved: false, reason: "Approval phrase did not match." };
			return { approved: true, mechanism: "terminal-phrase", via: options.via };
		},
	});
}

/** One canonical summary line (JSON) and one plain sentence for an outcome; the JSON is what a script or test reads. */
export function endoTerminalDispatchReportV0(
	outcome: EndoAssignmentDispatchOutcomeV0 | typeof ENDO_TERMINAL_DISPATCH_ACP_REFUSAL_V0,
	ids: { assignmentId: string; attemptId: string },
): { json: string; words: string } {
	const summary: Record<string, unknown> = {
		status: outcome.status,
		assignmentId: ids.assignmentId,
		attemptId: ids.attemptId,
	};
	if ("stage" in outcome) summary.stage = outcome.stage;
	if ("code" in outcome) summary.code = outcome.code;
	if ("admissionCode" in outcome && outcome.admissionCode !== undefined) summary.admissionCode = outcome.admissionCode;
	if ("routeClaimed" in outcome) summary.routeClaimed = outcome.routeClaimed;
	if ("authorizationWritten" in outcome) summary.authorizationWritten = outcome.authorizationWritten;
	if ("authorization" in outcome) summary.authorizationId = outcome.authorization.authorizationId;
	if ("outcomeRecord" in outcome) summary.outcomeRecorded = outcome.outcomeRecord !== null;
	if ("transportOutcome" in outcome && outcome.transportOutcome.status === "accepted")
		summary.disposition = outcome.transportOutcome.disposition;
	if ("observations" in outcome)
		summary.observations = {
			preTransport: outcome.observations.preTransport,
			postTransport: outcome.observations.postTransport,
		};
	if ("reason" in outcome && typeof outcome.reason === "string") summary.reason = clip(outcome.reason, 256);
	if ("detail" in outcome && typeof outcome.detail === "string") summary.detail = clip(outcome.detail, 512);
	const json = JSON.stringify({ dispatch: summary });
	const attempt = ids.attemptId;
	let words: string;
	switch (outcome.status) {
		case "accepted":
			words = `dispatch: accepted. The harness accepted attempt ${attempt}. That is not completion, no task status changed, and nothing will be retried; \`endo attempt show --attempt ${attempt}\` and the outcome record show what was observed.`;
			break;
		case "unknown":
			words = `dispatch: unknown. Attempt ${attempt} was sent, and the harness's reply was not seen. Work may have started. It will not be retried, and dispatching this attempt again is refused.`;
			break;
		case "declined":
			words = `dispatch: declined (${clip(outcome.reason, 120)}). Nothing was recorded for attempt ${attempt}, and nothing was sent.`;
			break;
		case "aborted-before-transport":
			words = `dispatch: aborted before sending (the assignment is ${outcome.observedAssignmentState}). The authorisation was recorded, nothing was sent, and this attempt cannot be dispatched again.`;
			break;
		default:
			words = `dispatch: refused (${"stage" in outcome ? `${outcome.stage}/` : ""}${"code" in outcome ? outcome.code : "refused"}): ${"detail" in outcome ? clip(String(outcome.detail), 300) : ""}. ${
				"routeClaimed" in outcome && outcome.routeClaimed
					? "The attempt's route was claimed, so it will not be sent again."
					: "Nothing was sent."
			}`;
	}
	if ("observations" in outcome && (outcome.status === "accepted" || outcome.status === "unknown")) {
		const o = outcome.observations;
		words +=
			o.preTransport === "created" && o.postTransport === "created"
				? ` The worktree was observed before and after the send. After the run, \`endo assign observe --attempt ${attempt}\` records its state then; \`endo assign evidence --attempt ${attempt}\` reads what was and was not observed. No write boundary was observed.`
				: ` The worktree's Git state was NOT recorded at every point (before the send: ${o.preTransport}; after it: ${o.postTransport}): what is missing stays unknown.`;
	}
	return { json, words };
}

/**
 * `binding`: this terminal's live session identity, printed as the flags `endo assign bind` takes. Read-only: it records nothing,
 * and binding an assignment stays the operator's separate, revision-checked statement.
 */
export function endoTerminalBindingWordsV0(adapter: EndoDevelopLiveAdapterV0): string {
	const d = adapter.describe();
	const sessionKey = endoAdapterSessionKeyV0(d.session);
	if (sessionKey === null) return "binding: this session has no established session key yet, so it cannot be bound.";
	const fingerprint = d.runtimeFingerprint.status === "identified" ? d.runtimeFingerprint.fingerprintId : null;
	return [
		`binding: ${clip(d.harness.family, 40)} ${clip(d.session.source, 40)} in ${d.attachment.projectScope === null ? "(no workspace)" : clip(d.attachment.projectScope, 400)}`,
		`  endo assign bind --assignment <id> --revision <n> --source ${clip(d.session.source, 40)} --session-key ${clip(sessionKey, 200)} --attachment ${clip(d.attachment.attachmentId, 120)} --instance ${clip(d.attachment.instanceId, 80)}${fingerprint === null ? "" : ` --fingerprint ${clip(fingerprint, 120)}`}`,
	].join("\n");
}
