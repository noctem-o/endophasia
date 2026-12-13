import { LifecycleSource } from "../../runtime/contracts/broker-lifecycle.ts";
// The workbench broker: the ONLY writable boundary of the DEVELOP workbench. It lives in the attached process (`endo harness attach
// --workbench`), beside the Pi child it launched, and controls nothing else: it never attaches to a Pi another tool started.
//
// What it offers, as a closed list of routes under `api/v0/workbench/` (cockpit-http/server.ts guards every one of them: Host, Origin,
// Fetch Metadata, and for a POST an exact same-origin Origin, `application/json` and a bounded body):
//
//   GET  status                 connection, run state, the one command in flight, what is offered and why not. Read capability only.
//   POST pair {code}            exchange the one-time code shown on the attached terminal for an operator grant.
//   GET  transcript?after=n     the live, private, in-memory transcript (with model-provided reasoning, when the runtime supplies it in
//                               structured form, and the message being written). Needs the grant.
//   POST prompt/propose {message}   ask to send ONE new user prompt. Needs the grant. This only REQUESTS: see below.
//   GET  prompt/<id>            the state of that prompt. Needs the grant.
//   POST prompt/discard {proposalId}  withdraw it before it is approved.
//   POST intervention/propose {operation, message?}   ask to STEER, QUEUE or STOP the open run. Needs the grant. Only REQUESTS.
//   GET  intervention/<id>      the state of that request. Needs the grant.
//   POST intervention/discard {proposalId}   withdraw it before it is approved.
//   GET  project                the launch directory's Git context (repository, worktree, branch, linked worktrees, changed files). Needs the grant. READ ONLY.
//   GET  project/diff?snapshot=&file=   one changed file's diff, for an entry of that snapshot. Needs the grant. READ ONLY.
//   GET  workspace              the operator's registered project and its tasks (metadata they wrote), and POST workspace/tasks/<create|update|status|
//                               select|link-session|unlink-session>: see runtime/contracts/workspace-routes.ts. Needs the grant. METADATA ONLY: none of them sends a command.
//   GET  workspace/attempts     the selected task's work attempts and their briefs (docs/designs/develop-work-attempts.md). Needs the grant.
//                               READ ONLY: no attempt is made or recorded here, and no brief is sent anywhere.
//   GET  workspace/attention    every open task's attempts and latest checks, summarised for triage (docs/designs/develop-attention.md).
//                               Needs the grant. READ ONLY: nothing is decided, written or run here.
//   POST intervention/check {proposalId}     start a bounded check of whether the capture shows a STEER or QUEUE was consumed; the answer is read
//                                             back from the request's view. Needs the grant.
//   POST attempt/propose {attemptId}   ask to send a prepared work attempt's brief as ONE new prompt. Needs the grant. Only REQUESTS: the
//                                      page names the attempt and nothing else; the brief is read from the attempt's own record here. Its
//                                      state is read, and it is withdrawn, through prompt/<id> and prompt/discard, as any prompt.
//
//   POST session-control/revoke {}     the page that holds the session-control grant gives it up. It can only REDUCE authority: no route
//                                      issues, extends, widens or describes a grant.
//
// Authority. The browser can request and can never authorise. A prompt is sent only after the operator types its exact digest on the
// attached process's CONTROLLING TERMINAL (the `approver` below); a page script cannot do that. The grant (obtained by typing the
// terminal's pairing code into the page) only lets the page ask and read. It is single, held in the page's memory, expires, and is
// replaced by a new pairing. The approval is a local operator's decision, not proof of identity.
//
// Bounded session authority (DEVELOP-UX-002, runtime/contracts/session-control.ts). In a launch whose mode is Everyday or Protected, and
// only while an execution boundary around the agent is OBSERVED as enforced (runtime/contracts/execution-protection.ts), the terminal may
// arm a pairing code with session control. The page that redeems it holds a session-control grant: for a closed set of operations, this
// session and attachment, this workspace, a fixed time and a count of sends, its `prompt/propose` and `intervention/propose` are
// authorised by the grant and dispatched without a terminal phrase, and RECORDED AS SUCH (`confirmation: "session-grant"`, with the
// grant's id), never as a typed approval. Whether a request is covered is decided here, per request, from the broker's own state: no
// member of any request selects a mode or a scope. A request the grant does not cover takes the terminal path above, unchanged. An
// attempt's brief is never covered. A grant is not a sandbox and this file enforces none: it only refuses to issue or use a grant
// without one.
//
// A prompt is not an intervention: it opens a run, STEER/QUEUE/STOP change one. It has its own record chain (protocol/workbench.ts):
// proposed → authorized → dispatched → accepted, or refused with a closed reason. HTTP acceptance of a request means only that it was
// REQUESTED. The prompt text is never recorded; it is held in memory until the prompt is dispatched or refused, then dropped.
//
// A DEVELOP work attempt's brief can be sent as such a prompt (docs/designs/develop-attempt-execution.md). The operator asks for it on the
// attached terminal (`attempt <id>`, cli/workbench.ts) or from the paired page (`attempt/propose`, docs/designs/develop-attempt-workbench.md):
// either way it is only a REQUEST, and the page's request is one more thing a grant may ask, never approve. The broker renders the brief
// from the attempt's own record (never text from a page), shows it whole on the terminal for approval under its own phrase (`APPROVE
// ATTEMPT <16 hex>`) with where it was requested from, and, once approved and gated, writes the attempt's one authorisation record
// (runtime/contracts/develop-attempt-dispatch.ts) BEFORE it records the send. The prompt chain is the same chain; nothing else changes.
//
// STEER, QUEUE and STOP are not new machinery: they go through the existing intervention desk and its chain (adapters/pi/
// workbench-interventions.ts), behind the same terminal approval. Not here: a shell, a PTY, a raw Pi RPC passthrough, or any store read
// or write other than those two record chains.

import { createHash, randomBytes } from "node:crypto";
import { ENDO_DEVELOP_WORKSPACE_ABSENT_V1 } from "../../protocol/develop-tasks.ts";
import type { EndoEventV0 } from "../../protocol/event.ts";
import type { JsonValueV0 } from "../../protocol/primitives.ts";
import { type EndoRunnerAuthorityV0, endoSameRunnerAuthorityV0 } from "../../protocol/runner-authority.ts";
import {
	ENDO_WORKBENCH_AUTHORITY_SCHEMA_V0,
	ENDO_WORKBENCH_DISPOSITIONS_V0,
	ENDO_WORKBENCH_MAX_PROMPT_BYTES_V0,
	ENDO_WORKBENCH_SCHEMA_V0,
	type EndoWorkbenchAuthorizedByV0,
	type EndoWorkbenchKindV0,
	endoWorkbenchTerminalCommandInV0,
} from "../../protocol/workbench.ts";
import {
	ENDO_WORKBENCH_INTERRUPT_TARGET_SCHEMA_V0,
	ENDO_WORKBENCH_PROMPT_TARGET_SCHEMA_V0,
	ENDO_WORKBENCH_RUN_TARGET_SCHEMA_V0,
	ENDO_WORKBENCH_SESSION_INFORMATION_QUERY_V0,
	type EndoCockpitWorkbenchRequestV0,
	type EndoCockpitWorkbenchV0,
	type EndoScopedWorkbenchPromptRefusalV0,
	type EndoWorkbenchRunTargetV0,
	type EndoWorkbenchSessionInformationV0,
	endoWorkbenchRunPinV0,
	readEndoWorkbenchInterruptRequestV0,
} from "../../protocol/workbench-http.ts";
import { canonicalEndoJsonV0 } from "../../runtime/contracts/canonical-json.ts";
import { endoDevelopOperationPayloadDigestV0 } from "../../runtime/contracts/develop-adapter.ts";
import type {
	DevelopAttemptCandidateV0,
	DevelopAttemptDispatchRefusalV0,
	DevelopAttemptDispatchV0,
} from "../../runtime/contracts/develop-attempt-dispatch.ts";
import type { DevelopTakenObservationV0 } from "../../runtime/contracts/develop-observations.ts";
import type { DevelopLaunchHostV0, DevelopLaunchWorkspaceV0 } from "../../runtime/contracts/develop-workspace.ts";
import type { EndoExecutionProtectionV0 } from "../../runtime/contracts/execution-protection.ts";
import type { EndoDigestKeyV0 } from "../../runtime/contracts/keyed-digest.ts";
import {
	ENDO_SESSION_AUTHORITY_OPERATIONS_V0,
	type EndoInteractionModeV0,
	type EndoProtectionProfileV0,
	type EndoSessionAuthorityEndReasonV0,
	type EndoSessionAuthorityGrantV0,
	type EndoSessionAuthorityOperationV0,
	EndoSessionAuthorityV0,
	type EndoSessionAuthorityViewV0,
	endoLegacySessionControlV0,
	endoSameSecretV0,
	endoSessionAuthorityEndedPayloadV0,
	endoSessionAuthorityGrantedPayloadV0,
} from "../../runtime/contracts/session-authority.ts";
import { EndoPairingV0 } from "../../runtime/contracts/workbench-pairing.ts";
import {
	type EndoProjectSourceV0,
	EndoWorkspaceRoutesV0,
	endoProjectRouteV0,
} from "../../runtime/contracts/workspace-routes.ts";
import type { RpcEventV0 } from "../rpc-jsonl/rpc-connection.ts";
import { PiControlTargetChangedErrorV0, type PiControlTargetV0 } from "./attachment.ts";
import { PiDevelopAdapterV0 } from "./develop-adapter.ts";
import { PiNativeInputUnverifiedV0 } from "./input-fence.ts";
import { LIVE_TRANSCRIPT_SCHEMA_V3, LiveTranscriptV0 } from "./live-transcript.ts";
import { piEndoSessionIdV0 } from "./mapping.ts";
import { PiRpcRefusalV0 } from "./rpc.ts";
import {
	type WorkbenchDeskV0,
	type WorkbenchEvidenceBudgetV0,
	WorkbenchInterventionsV0,
} from "./workbench-interventions.ts";

/** An attempt's send whose run the broker watches, to observe the tree when it ends. */
interface WatchedRunV0 {
	attemptId: string;
	binding: { proposalId: string; authorizationEventId: string };
	/** The run that followed the send has started. */
	started: boolean;
}

export const ENDO_WORKBENCH_STATUS_SCHEMA_V0 = "endo.workbench-status.v0";

/** What the broker needs of the attached session (PiSessionAttachmentV0 satisfies it). */
export interface WorkbenchSessionV0 {
	readonly piSessionId: string | null;
	readonly connectionInstance?: string | null;
	readonly sessionInformation?: EndoWorkbenchSessionInformationV0;
	readonly fingerprint?: import("../../protocol/harness.ts").EndoHarnessFingerprintRecordV0;
	readonly capabilityState?: import("../../protocol/harness.ts").EndoCapabilityStateV0;
	readonly controlRunner: EndoRunnerAuthorityV0 | null;
	readonly runStartId: string | null;
	/** The Pi process is running and can receive a command. */
	readonly live: boolean;
	/** A run is open, by the live lifecycle. */
	readonly runActive: boolean;
	readonly promptIdleEpoch?: string | null;
	readonly runEpoch?: string | null;
	readonly nativeInputBlocked?: boolean;
	preparePrompt?(target?: PiControlTargetV0): Promise<void>;
	prompt(message: string, target?: PiControlTargetV0): Promise<string>;
	recordWorkbench(
		kind: EndoWorkbenchKindV0,
		payload: Record<string, JsonValueV0>,
		derivedFrom?: readonly string[],
	): EndoEventV0;
	onLiveEvent: ((event: RpcEventV0) => void) | null;
	onExtensionDialogCancelled?: ((event: { id: string; method: string; instanceId: string }) => void) | null;
}

/** What the operator is shown on the controlling terminal to decide. */
export interface WorkbenchApprovalRequestV0 {
	/**
	 * What the operator is being asked to approve. A prompt starts a run, and so does an attempt (a prompt whose text is a work attempt's
	 * brief); the others act on the run that is open.
	 */
	operation: "prompt" | "attempt" | "steer" | "queue" | "stop";
	proposalId: string;
	/** The exact phrase that approves this request. Anything else declines. */
	phrase: string;
	session: string;
	attachment: string;
	bytes: number;
	/** The whole message (null for STOP): it is the operator's own terminal, and they must see exactly what they authorise. */
	message: string | null;
	expiresAtMs: number;
	/** For a STOP: the steer or queue it superseded while that was still awaiting approval (it was cancelled unapproved), else null. */
	supersedes?: "steer" | "queue" | null;
	/** For an attempt: which one, and its task as checked when it was requested. The message is its brief. */
	attempt?: { attemptId: string; taskId: string; taskRevision: number; preparedOnRevision: number };
	/** For a prompt or an attempt: where it was requested, on this terminal or from the paired page. Either way only the terminal approves. */
	requestedFrom?: "terminal" | "page";
}
/**
 * "allow" only for the exact phrase; "allow-code" for the short code the terminal showed for this one question (only a terminal started
 * with `--confirm short` gives it, and never for an attempt); "deny" for any other answer; null when there was no answer in time or it
 * was withdrawn.
 */
export type WorkbenchApproverV0 = (
	request: WorkbenchApprovalRequestV0,
	signal: AbortSignal,
) => Promise<"allow" | "allow-code" | "deny" | null>;

/** The launch's mode and what would bound the agent, as the attached process's command line and host decided them. Never from a page. */
export interface WorkbenchControlOptionsV0 {
	mode: EndoInteractionModeV0;
	/** The protection profile this launch asked for. Absent: none, and the launch says so. */
	profile?: EndoProtectionProfileV0;
	/** What observes the execution boundary. Reported, never a condition of Everyday authority. */
	protection?: EndoExecutionProtectionV0;
	/** The canonical (real) path of the directory the runtime was launched in. */
	workspaceRoot: string;
	/** Explicitly configured budgets for the session authority. Absent: none. */
	lifetimeMs?: number;
	maxSends?: number;
	operations?: readonly EndoSessionAuthorityOperationV0[];
}

/**
 * The project context the broker may serve: two READS about the directory the session was launched in (adapters/git/project-inspector.ts),
 * served by the shared `endoProjectRouteV0` (runtime/contracts/workspace-routes.ts). Not part of the command surface.
 */
export type WorkbenchProjectSourceV0 = EndoProjectSourceV0;

export interface WorkbenchOptionsV0 {
	session: WorkbenchSessionV0;
	/** The comparison-domain key the prompt's digest is made under (its text never enters a record). */
	key: EndoDigestKeyV0;
	/** The attachment name as recorded (for example `pi.default`). */
	attachment: string;
	approver: WorkbenchApproverV0;
	/** The intervention desk STEER, QUEUE and STOP go through. Without it they are not offered. */
	interventions?: WorkbenchDeskV0;
	/** Read-only project context (the launch directory's Git state). Without it the project routes do not exist. */
	project?: WorkbenchProjectSourceV0;
	/**
	 * The operator's project and tasks (runtime/contracts/workspace-routes.ts over runtime/contracts/develop-workspace.ts): opens the launch scope of the
	 * project the operator named for this launch with `--project`, from the directory the process was launched in. The broker supplies the
	 * host's facts (its launch id, attachment and connected session) from its own state; the broker never holds the operator scope or the
	 * store. Without it the workspace routes answer one constant. It adds no command.
	 */
	tasks?: { open(host: DevelopLaunchHostV0): DevelopLaunchWorkspaceV0 };
	/** The presented alias of a session id (the cockpit's own), so the page can link the live session to its recording. */
	aliasOf?: (sessionId: string) => string;
	/**
	 * Sending a work attempt's brief (runtime/contracts/develop-attempt-dispatch.ts), for the project named with `--project`. Reached only by
	 * `requestAttempt` (the attached terminal's `attempt <id>`) and the page's `attempt/propose` (under its grant); both only request.
	 * Without it, attempts cannot be sent from this workbench.
	 */
	attempts?: Pick<DevelopAttemptDispatchV0, "check" | "authorize">;
	/**
	 * Observing the launch directory around an attempt (runtime/contracts/develop-observations.ts): just before its send, and when the run
	 * that followed ended. Optional; it never decides whether anything is sent. The broker supplies the binding; the directory is the
	 * launch's own.
	 */
	provenance?: {
		take(): Promise<DevelopTakenObservationV0>;
		record(
			attemptId: string,
			input: {
				point: "before-send" | "after-run";
				trigger: "send-approved" | "run-settled" | "workbench-closing";
				binding: { proposalId: string; authorizationEventId: string };
				taken: DevelopTakenObservationV0;
			},
		): unknown;
	};
	/**
	 * Session authority (docs/designs/develop-everyday-first-001.md §4). Absent, the launch is Strict: every request is approved on the
	 * terminal, as before.
	 */
	control?: WorkbenchControlOptionsV0;
	/** Told when a session authority is issued or ends, so the attached terminal can say so. Never told a token. */
	onSessionControl?: (
		event:
			| { type: "granted"; authority: EndoSessionAuthorityGrantV0 }
			| {
					type: "ended";
					authority: EndoSessionAuthorityGrantV0;
					reason: EndoSessionAuthorityEndReasonV0;
					sends: number;
			  },
	) => void;
	now?: () => number;
	/** How long the operator has to approve a prompt. Default 5 minutes. */
	approvalWindowMs?: number;
	/** How long a pairing code lives. Default 10 minutes. */
	pairingWindowMs?: number;
	/** How long a pairing grant lives. Default 1 hour. */
	grantMs?: number;
	/** For tests: where an evidence check yields between slices, and its work limits. */
	yieldToLoop?: () => Promise<void>;
	evidenceBudget?: Partial<WorkbenchEvidenceBudgetV0>;
}

/**
 * `unknown`: the prompt was dispatched and the runtime's reply was not seen (a timeout, a lost connection, an odd answer). Agent work may
 * have started: it is neither accepted nor refused, and the page says so rather than inviting a duplicate.
 */
export type WorkbenchCommandStateV0 = "awaiting-approval" | "dispatching" | "accepted" | "refused" | "unknown";
export interface WorkbenchCommandViewV0 {
	proposalId: string;
	state: WorkbenchCommandStateV0;
	/** Whether it was authorised to be sent. A withdrawn, timed-out or declined prompt never was. */
	approved: boolean;
	/**
	 * HOW it was authorised, when it was: `terminal` (the operator typed for this request, the phrase or the short code) or
	 * `session-grant` (nobody typed for it: a session-control grant covered it). Null until then.
	 */
	/** HOW it was authorised: `terminal` (the operator typed for this request), `session-authority` (nobody did), or the historical spelling. */
	authorizedBy: EndoWorkbenchAuthorizedByV0;
	/** Why it was refused, when it was. */
	reason: EndoScopedWorkbenchPromptRefusalV0 | null;
	/** The runtime's disposition, when it accepted. Acceptance is not completion. */
	disposition: string | null;
	bytes: number;
	/** The first 16 hex characters of the digest the operator types to approve. */
	digestPrefix: string;
	expiresAtMs: number;
	/**
	 * For a work attempt's brief: which attempt and task, as checked when it was requested, and whether its one authorisation record was
	 * written for this request (from then on the attempt can never be sent again, whatever happened next). Null for a typed prompt.
	 */
	attempt: {
		attemptId: string;
		taskId: string;
		bound: boolean;
		/** Why it could not be bound at the moment of sending (a closed code), when it could not. */
		refusal: DevelopAttemptDispatchRefusalV0 | null;
	} | null;
}

interface Proposal {
	view: WorkbenchCommandViewV0;
	proposalDigest: string;
	proposedEventId: string;
	message: string | null;
	/** The message's keyed digest and length, as the proposal recorded them. */
	ref: { digest: { algorithm: "hmac-sha256"; keyId: string; value: string }; bytes: number };
	session: string;
	/** Canonical session coordinate (`piEndoSessionIdV0(piId)`) bound at proposal open for adapter admission checks. */
	canonicalSession: string;
	attachment: string;
	runner: EndoRunnerAuthorityV0;
	/** The page grant it was requested under, or null when the operator requested it on the attached terminal itself. */
	grant: string | null;
	idleEpoch: string | null;
	/** The work attempt whose brief this is, as checked when it was requested; null for a typed prompt. */
	attempt: DevelopAttemptCandidateV0 | null;
	/** Why the attempt could not be bound at the moment of sending, when it could not. For the terminal's own account. */
	attemptRefusal: DevelopAttemptDispatchRefusalV0 | null;
	/** The attempt's authorisation record was written for this request (so the attempt can never be sent again). */
	attemptBound: boolean;
	abort: AbortController;
	done: Promise<void>;
}

/** The answer to a request made on the attached terminal: the request's view, or why nothing was requested. */
export type WorkbenchTerminalRequestV0 =
	| { ok: true; view: WorkbenchCommandViewV0 }
	| {
			ok: false;
			code: DevelopAttemptDispatchRefusalV0 | "not-offered" | "not-configured" | "not-recording";
			reason: string | null;
	  };

/**
 * What a prompt may not contain, because the operator reads it on a terminal to approve it: every control character except a newline and a
 * tab (a carriage return or an escape could overwrite or hide text on the line), the C1 controls (0x9b is a terminal escape), the line and
 * paragraph separators, and the bidirectional overrides and isolates that reorder what is shown. A prompt with any of them is refused,
 * not shown. What the operator sees is what would be sent.
 */
const UNSAFE_PROMPT_CHARS = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/;
/** A replay nonce: URL-safe, chosen by the page for one act of the operator. */
const NONCE = /^[A-Za-z0-9_-]{16,64}$/;
const NONCES_KEPT = 256;
const sha256 = (text: string): string => createHash("sha256").update(text).digest("hex");
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

const reply = (status: number, body: unknown) => ({ status, body });
const refuse = (status: number, error: string) => reply(status, { error });
const NO_EXACT_PI_STOP = "Pi cannot interrupt an exact run from Studio. Use the attached terminal.";

export class WorkbenchBrokerV0 implements EndoCockpitWorkbenchV0 {
	readonly observation = new LifecycleSource(() => {
		if (this.#disposed || this.#ended || this.#closing) return null;
		const s = this.#o.session;
		if (!s.live || !s.piSessionId || !s.connectionInstance) return null;
		return { instance: JSON.stringify([s.connectionInstance, s.piSessionId]), active: s.runActive };
	});
	readonly launchId = randomBytes(8).toString("hex");
	readonly transcript: LiveTranscriptV0;
	/** Harness-neutral operational adapter boundary wrapping this Pi session (`endo.develop-adapter.v0`). */
	readonly adapter: PiDevelopAdapterV0;
	readonly #transcriptSession: string | null;
	readonly #o: Required<Pick<WorkbenchOptionsV0, "approvalWindowMs" | "pairingWindowMs" | "grantMs">> &
		WorkbenchOptionsV0;
	readonly #now: () => number;
	/** The page's pairing (runtime/contracts/workbench-pairing.ts): one code at a time from the terminal, one grant at a time for the page. */
	readonly #pairing: EndoPairingV0;
	#codeTarget: string | null = null;
	#pairedTarget: string | null = null;
	readonly #interventionReceipts = new Map<string, string>();
	/** One entry per interrupt nonce seen in this launch: the act it already made, so a replay makes no second one. */
	readonly #interrupts = new Map<string, { grant: string; requestId: string; targetTurnId: string }>();
	/** Session authority: the mode, the observed execution boundary and the one standing authority (runtime/contracts/session-authority.ts). */
	readonly #authority: EndoSessionAuthorityV0;
	/**
	 * The session-retention value this browser was given when it paired, and the pairing token it stands for. It is what makes a
	 * reloaded page the same operator (docs/designs/develop-everyday-first-001.md §4.3): a request without a token whose retention value
	 * matches is served as that token. Never recorded, never sent to a page.
	 */
	#retention: { value: string; token: string } | null = null;
	/** Requests by the page's replay nonce: a repeated one returns the request already made and does nothing else. */
	readonly #nonces = new Map<string, Proposal>();
	#command: Proposal | null = null;
	/** An attempt's send whose run is watched for its end (see `#watchRun`). */
	#afterRun: WatchedRunV0 | null = null;
	/** Observations being made now, awaited (bounded) on disposal. */
	readonly #observing = new Set<Promise<void>>();
	readonly #interventions: WorkbenchInterventionsV0 | null;
	readonly #tasks: EndoWorkspaceRoutesV0 | null;
	/** The desk's final finish began: no prompt is offered or sent from here on, and one waiting for the terminal is withdrawn. */
	#closing = false;
	#disposed = false;
	/** The runtime ended: the workbench for this session is over. Terminal: a later process is a new connection, never a continuation. */
	#ended = false;

	constructor(options: WorkbenchOptionsV0) {
		this.#transcriptSession = options.session.piSessionId;
		this.transcript = new LiveTranscriptV0((id) => {
			const status = options.session.capabilityState?.capabilities.find((c) => c.capability === id)?.status;
			// Only what the existing assessment admits is "assessed"; partial or missing evidence is not support.
			return status === "admitted" ? "assessed" : status === "unavailable" ? "unavailable" : "unknown";
		});
		this.#o = {
			approvalWindowMs: 5 * 60_000,
			pairingWindowMs: 10 * 60_000,
			grantMs: 60 * 60_000,
			...options,
		};
		this.#now = options.now ?? Date.now;
		this.adapter = new PiDevelopAdapterV0({
			session: options.session,
			attachmentId: options.attachment,
			launchId: this.launchId,
			projectScope: options.control?.workspaceRoot ?? null,
			now: this.#now,
		});
		this.#pairing = new EndoPairingV0({
			now: this.#now,
			pairingWindowMs: this.#o.pairingWindowMs,
			grantMs: this.#o.grantMs,
			closed: () => this.#disposed || this.#ended,
		});
		const control = options.control;
		const mode = control?.mode ?? "strict";
		const operations =
			control?.operations ?? (mode === "strict" ? (["interrupt"] as const) : ENDO_SESSION_AUTHORITY_OPERATIONS_V0);
		this.#authority = new EndoSessionAuthorityV0({
			mode,
			...(control?.profile === undefined ? {} : { profile: control.profile }),
			...(control?.protection === undefined ? {} : { protection: control.protection }),
			...(control?.lifetimeMs === undefined ? {} : { lifetimeMs: control.lifetimeMs }),
			...(control?.maxSends === undefined ? {} : { maxSends: control.maxSends }),
			operations,
			operationAvailable: (op) => op !== "interrupt" || this.#exactInterrupt,
			now: this.#now,
			// A test's clock is both clocks; otherwise a grant's end is measured on one that cannot be set back.
			...(options.now === undefined ? {} : { monotonic: options.now }),
			closed: () => this.#disposed || this.#ended || this.#closing,
			subject: () => {
				const id = options.session.live ? options.session.piSessionId : null;
				return {
					launchId: this.launchId,
					session: id === null ? null : `endo.session.pi.${id}`,
					attachment: options.attachment,
					runner: this.#runner(),
					workspaceRoot: control?.workspaceRoot ?? "",
				};
			},
			onGranted: (authority) => {
				options.session.recordWorkbench(
					"workbench.session-control-granted",
					endoSessionAuthorityGrantedPayloadV0(authority, this.#o.key),
				);
				// The terminal is told after the record exists; what it does with the news cannot undo the authority.
				queueMicrotask(() => {
					try {
						options.onSessionControl?.({ type: "granted", authority });
					} catch {
						// the terminal's own notice is not part of the authority
					}
				});
				return true;
			},
			onEnded: (authority, reason, sends) => {
				try {
					options.session.recordWorkbench(
						"workbench.session-control-ended",
						endoSessionAuthorityEndedPayloadV0(authority, reason, sends, this.#now()),
					);
				} finally {
					try {
						options.onSessionControl?.({ type: "ended", authority, reason, sends });
					} catch {}
				}
			},
		});
		this.#interventions =
			options.interventions === undefined
				? null
				: new WorkbenchInterventionsV0({
						session: options.session,
						desk: options.interventions,
						approver: options.approver,
						launchId: this.launchId,
						now: this.#now,
						approvalWindowMs: this.#o.approvalWindowMs,
						granted: (grant) => this.#granted(grant),
						sessionControl: {
							covers: (grant, operation) => this.#granted(grant) && this.#authority.covers(grant, operation),
							authorize: (grant, operation) =>
								this.#granted(grant) ? this.#authority.authorize(grant, operation) : null,
							permitsAuthorizedDispatch: (grant, authorityId) =>
								this.#authority.permitsAuthorizedDispatch(grant, authorityId),
						},
						closed: () => this.#disposed || this.#ended,
						unsafe: (message) => UNSAFE_PROMPT_CHARS.test(message),
						watermark: () => this.transcript.watermark,
						promptAwaitingApproval: () => this.#command?.view.state === "awaiting-approval",
						maxMessageBytes: ENDO_WORKBENCH_MAX_PROMPT_BYTES_V0,
						...(options.yieldToLoop === undefined ? {} : { yieldToLoop: options.yieldToLoop }),
						...(options.evidenceBudget === undefined ? {} : { evidenceBudget: options.evidenceBudget }),
					});
		this.#tasks =
			options.tasks === undefined
				? null
				: new EndoWorkspaceRoutesV0(
						options.tasks.open({
							launchId: this.launchId,
							attachment: options.attachment,
							// The one session this host can vouch for: its own Pi session, by the canonical mapping, while it is connected.
							session: {
								source: "pi-live",
								current: () => {
									const s = options.session;
									return !this.#disposed && !this.#ended && s.live && s.piSessionId !== null
										? { sessionId: piEndoSessionIdV0(s.piSessionId) }
										: null;
								},
							},
							...(options.aliasOf === undefined ? {} : { aliasOf: options.aliasOf }),
						}),
					);
		// The desk records consequences when it finishes: a prompt still waiting for the terminal is withdrawn then too.
		options.interventions?.onFinishing(() => this.beginClose());
		options.session.onLiveEvent = (event) => {
			this.observation.observe();
			if (options.session.piSessionId !== this.#transcriptSession) this.transcript.clear();
			this.transcript.push(event);
			this.adapter.observePiLiveEvent(event);
			this.#interventions?.observe(event);
			this.#watchRun(event.type);
		};
		if ("onExtensionDialogCancelled" in options.session) {
			options.session.onExtensionDialogCancelled = (event) => {
				this.adapter.observePiDialogCancelled(event);
			};
		}
	}

	// --- pairing and grant ---------------------------------------------------------------------------------------------------

	/** What the page would be told of the project and tasks now (null without `--project`). For the terminal's own account at start. */
	workspaceView() {
		return this.#tasks?.view() ?? null;
	}

	/**
	 * THE TERMINAL ONLY. A new one-time pairing code, replacing any earlier one. It is shown only on the attached terminal.
	 *
	 * With `control`, the code also carries session control: the page that redeems it holds a session-control grant with the scope
	 * returned here, which the terminal tells the operator before they type the code anywhere. It is refused, with the reason, when a grant
	 * could not be issued now (Strict mode, no session, no enforced execution boundary); the code is then a plain one. A plain code
	 * withdraws the control an earlier, unredeemed code carried.
	 */
	issuePairingCode(options: { control?: boolean } = {}): {
		code: string;
		expiresAtMs: number;
		authority: {
			operations: readonly EndoSessionAuthorityOperationV0[];
			workspaceRoot: string;
			basis: "trusted-local-operator";
			lifetimeMs: number | null;
			maxSends: number | null;
		} | null;
		/** Why the code carries no authority, when one was asked for. */
		refused: string | null;
	} {
		const issued = this.#pairing.issue();
		this.#codeTarget = this.#target();
		if (options.control !== true) {
			this.#authority.disarm();
			return { ...issued, authority: null, refused: null };
		}
		const armed = this.#authority.arm(issued.expiresAtMs);
		return armed.ok
			? { ...issued, authority: armed.scope, refused: null }
			: { ...issued, authority: null, refused: armed.reason };
	}

	/** THE TERMINAL ONLY. End the session authority now, and withdraw the authority an unredeemed code carries. The page stays paired. */
	revokeSessionControl(): boolean {
		return this.#authority.revoke("revoked-on-terminal");
	}

	revokeStudioJoin(): void {
		this.revokeSessionControl();
		this.#pairing.clear();
		this.#retention = null;
		this.#codeTarget = null;
		this.#pairedTarget = null;
		this.#interventionReceipts.clear();
		this.#interrupts.clear();
		if (this.#command?.grant != null) this.#command.abort.abort();
		this.#interventions?.beginClose();
		this.transcript.clear();
	}

	get #exactInterrupt(): boolean {
		return this.#o.interventions?.exactWorkbenchInterrupt === true;
	}

	/** For the terminal: the mode in effect, the execution boundary as observed now, and the authority (no token). */
	sessionControl(): EndoSessionAuthorityViewV0 & {
		current: (EndoSessionAuthorityGrantV0 & { sendsLeft: number | null }) | null;
	} {
		if (!this.#o.session.live) this.endSession();
		return { ...this.#authority.view(null, { terminal: true }), current: this.#authority.current() };
	}

	/**
	 * The pairing token this request is served as: the one it carried, or — for a request that carries none, which is what a reloaded
	 * page sends — the token the session-retention cookie the same browser holds was issued for. Anything else is unpaired.
	 */
	#holder(request: { grant: string | null; retention?: string | null }): string | null {
		const retention = request.retention ?? null;
		if (retention === null || this.#retention === null || !endoSameSecretV0(retention, this.#retention.value))
			return request.grant;
		if (request.grant !== null && !endoSameSecretV0(request.grant, this.#retention.token)) return request.grant;
		// The browser is still this one, so its grant keeps living: an expired token alone never sends the operator back to the terminal.
		this.#pairing.renew(this.#retention.token, this.#o.grantMs);
		return this.#retention.token;
	}

	#granted(grant: string | null): boolean {
		if (this.#pairedTarget !== null && this.#pairedTarget !== this.#target()) {
			this.#pairedTarget = null;
			this.#authority.current();
		}
		return this.#pairedTarget !== null && this.#pairing.granted(grant);
	}

	// --- status --------------------------------------------------------------------------------------------------------------

	#runner(): EndoRunnerAuthorityV0 | null {
		const runner = this.#o.session.controlRunner;
		return runner?.instanceId === this.adapter.instanceId ? runner : null;
	}

	#target(): string {
		return createHash("sha256")
			.update(JSON.stringify([this.launchId, this.#o.attachment, this.#o.session.piSessionId, this.#runner()]))
			.digest("hex");
	}

	#promptTarget(epoch: string | null): string | null {
		return epoch === null
			? null
			: sha256(JSON.stringify([ENDO_WORKBENCH_PROMPT_TARGET_SCHEMA_V0, this.#target(), epoch]));
	}

	#runTarget(): EndoWorkbenchRunTargetV0 {
		const target = this.#target();
		const run = this.#o.session.runStartId;
		const epoch = this.#o.session.runEpoch ?? null;
		const schemaVersion = ENDO_WORKBENCH_RUN_TARGET_SCHEMA_V0;
		return {
			schemaVersion,
			target,
			runId: run === null || epoch === null ? null : sha256(JSON.stringify([schemaVersion, target, run])),
			idleGeneration: run === null || epoch === null ? null : sha256(JSON.stringify([schemaVersion, target, epoch])),
		};
	}

	/**
	 * `paired`: the request carried the grant. Status needs no grant, so what it says of the prompt in flight is only its state: which work
	 * attempt and task it carries is told to the paired page alone (as the attempts themselves are, behind the grant).
	 */
	#sessionInformation(): EndoWorkbenchSessionInformationV0 {
		const info = this.#o.session.sessionInformation;
		const d = this.adapter.describe();
		const prompt = d.operations.prompt.capability.standing;
		return {
			configuration: {
				piState: info?.configuration.piState ?? null,
				runtimeVersion: d.harness.observedVersion?.slice(0, 64) ?? null,
			},
			resources: { lastMessage: info?.resources.lastMessage ?? null },
			authority: {
				promptAdmitted:
					d.evidenceFreshness.status === "current" && (prompt === "admitted" || prompt === "admitted-partial"),
			},
		};
	}

	#status(paired: boolean, grant: string | null, information = false) {
		const session = this.#o.session;
		// The grant is consulted for the holder only: a request without the pairing token is told no scope.
		const holder = paired ? grant : null;
		const view = this.#authority.view(holder);
		const id = session.piSessionId;
		const connected = !this.#disposed && !this.#ended && session.live && id !== null;
		const sessionId = id === null ? null : `endo.session.pi.${id}`;
		const prompt = this.#promptOffer();
		return {
			schemaVersion: ENDO_WORKBENCH_STATUS_SCHEMA_V0,
			launchId: this.launchId,
			harness: "pi",
			...(information && paired && connected ? { sessionInformation: this.#sessionInformation() } : {}),
			connection: connected ? "connected" : "disconnected",
			run: connected ? (session.runActive ? "active" : "idle") : "unknown",
			session: sessionId === null ? null : (this.#o.aliasOf?.(sessionId) ?? sessionId),
			attachment: this.#o.attachment,
			target: connected ? this.#target() : null,
			offers: {
				prompt,
				attempt: this.#attemptOffer(prompt),
				...Object.fromEntries(
					(["steer", "queue", "stop"] as const).map((operation) => {
						const offer = this.#interventions?.offer(
							operation,
							holder,
							operation === "stop" && this.#exactInterrupt,
						) ?? {
							offered: false,
							reason: "Interventions are not configured for this launch.",
						};
						return [
							operation,
							operation === "stop" && offer.offered && !this.#exactInterrupt
								? { offered: false, reason: NO_EXACT_PI_STOP }
								: offer,
						];
					}),
				),
			},
			paired: this.#pairing.paired() && this.#pairedTarget === this.#target(),
			mode: view.mode,
			// The observed boundary, in its pre-change shape: `profile` is what the operator ASKED for and is served on `GET authority`
			// with the rest of the standing authority (the page's wire gate reads status exactly, and refuses an extra member).
			protection: {
				state: view.protection.state,
				level: view.protection.level,
				mechanism: view.protection.mechanism,
				limitations: view.protection.limitations,
			},
			// The pre-change member, unchanged in shape. It described a BOUNDED grant; this change replaced that with a standing
			// authority that usually has no budget at all, so it says there is none and the authority is served on `GET authority`.
			sessionControl: endoLegacySessionControlV0(view),
			command:
				this.#command === null
					? null
					: paired || this.#command.view.attempt === null
						? this.#command.view
						: { ...this.#command.view, attempt: null },
			interventions: this.#interventions?.views() ?? [],
			transcript: {
				watermark: this.transcript.watermark,
				firstSeq: this.transcript.firstSeq,
			},
		};
	}

	/** Whether a work attempt's brief can be requested now: as a prompt can, on a workbench started with `--project`. */
	#attemptOffer(prompt: { offered: boolean; reason: string | null }): { offered: boolean; reason: string | null } {
		if (this.#o.attempts === undefined)
			return { offered: false, reason: "Attempts can be sent only from a workbench started with --project." };
		return prompt;
	}

	/** Whether a new prompt can be proposed now, and if not, why (fixed sentences). */
	#promptOffer(): { offered: boolean; reason: string | null } {
		const session = this.#o.session;
		if (this.#disposed || this.#ended || !session.live || session.piSessionId === null || this.#runner() === null)
			return { offered: false, reason: "The session has no admitted connection now." };
		if (this.#closing) return { offered: false, reason: "The session is closing." };
		if (session.nativeInputBlocked === true)
			return {
				offered: false,
				reason:
					"Earlier Pi steering or queued input could not be verified empty. Reconnect or restart Pi before starting a new run.",
			};
		if (this.#interventions?.awaitingApproval())
			return {
				offered: false,
				reason:
					"An intervention is waiting for approval in the terminal. Press Enter there to decline it, or withdraw it on this page.",
			};
		if (session.runActive)
			return {
				offered: false,
				reason:
					"A run is open. A new prompt is sent only when the agent is idle; steer or queue changes the open run.",
			};
		if (
			this.#command !== null &&
			(this.#command.view.state === "awaiting-approval" || this.#command.view.state === "dispatching")
		)
			return { offered: false, reason: "Another prompt is waiting for approval or being sent." };
		return { offered: true, reason: null };
	}

	// --- the request surface -------------------------------------------------------------------------------------------------

	/**
	 * The runtime this broker serves has ended (or was lost): withdraw a waiting approval, revoke the grant and forget the transcript NOW,
	 * not when the host eventually exits. Idempotent. The listener may live on, answering status only, until the host stops it.
	 */
	endSession(): void {
		if (this.#ended) return;
		this.#ended = true;
		this.adapter.markDisconnected("The Pi workbench session ended.");
		this.#authority.runtimeLost();
		this.#pairing.clear();
		this.#interventionReceipts.clear();
		this.#command?.abort.abort();
		this.#interventions?.beginClose();
		this.transcript.clear();
		this.#o.project?.dispose?.();
		this.#o.session.onLiveEvent = null;
	}

	/**
	 * The session is about to close and record its consequences: take nothing new and withdraw what waits for the terminal, so no
	 * request is approved after the chains have been closed off. The desk calls this when its `finish` begins.
	 */
	beginClose(): void {
		this.#authority.revoke("closing");
		this.#closing = true;
		this.#interventions?.beginClose();
		this.#command?.abort.abort();
	}

	async handle(
		request: EndoCockpitWorkbenchRequestV0,
	): Promise<{ status: number; body: unknown; retention?: string }> {
		// A runtime that is no longer running ends the session before anything is answered: no private text outlives it.
		if (!this.#o.session.live) this.endSession();
		const [a, b, ...more] = request.route;
		const explicitGrant = request.grant;
		request = { ...request, grant: this.#holder(request) };
		if (a === "pair" && b === "resume" && more.length === 0 && request.method === "POST" && request.query === "") {
			if (!isRecord(request.body) || Object.keys(request.body).length !== 0) return refuse(400, "bad-request");
			const holder = request.grant;
			const resumed =
				explicitGrant === null && holder !== null && this.#granted(holder) ? this.#pairing.resume(holder) : null;
			return resumed === null ? reply(204, null) : reply(200, resumed);
		}
		if (this.#o.session.piSessionId !== this.#transcriptSession) this.transcript.clear();
		const information = request.query === ENDO_WORKBENCH_SESSION_INFORMATION_QUERY_V0;
		if (a === "status" && b === undefined && request.method === "GET" && (request.query === "" || information))
			return reply(200, this.#status(this.#granted(request.grant), request.grant, information));
		if (a === "pair" && b === undefined && request.method === "POST" && request.query === "") {
			const current = this.#target();
			if (this.#codeTarget !== current || this.#runner() === null) return refuse(401, "pairing-refused");
			const answer = this.#pairing.pair(isRecord(request.body) ? request.body.code : undefined);
			// A new pairing replaces the page: the grant the old one held ends, and a new one is issued only if THIS code was armed on the
			// terminal. The answer is the same either way: what the page holds is told by the status, never by the pairing.
			if (answer.status === 200) {
				this.#pairedTarget = current;
				this.#interventionReceipts.clear();
				const { grant } = answer.body as { grant: string };
				const authority = this.#authority.paired(grant);
				this.#retention = null;
				if (authority === null) return answer;
				// The retention value is this browser's handle for the rest of the launch: a reloaded page sends it instead of the token,
				// and it is replaced with every pairing, as the token is.
				const retention = randomBytes(32).toString("base64url");
				this.#retention = { value: retention, token: grant };
				return { ...answer, retention };
			}
			return answer;
		}
		// The standing authority: the interaction mode in force, the protection observed, its basis and any configured budget. Its own
		// route, so that adding it never changes the exact shape the page already reads (docs/designs/develop-control-plane-everyday.md).
		// It answers an unpaired or revoked page too, and then says there is none: a page asks what it holds, not only when it holds it.
		if (a === "authority" && b === undefined && request.method === "GET" && request.query === "")
			return reply(200, {
				schemaVersion: ENDO_WORKBENCH_AUTHORITY_SCHEMA_V0,
				launchId: this.launchId,
				harness: "pi",
				...this.#authority.view(
					(() => {
						const holder = this.#holder(request);
						return holder !== null && this.#granted(holder) ? holder : null;
					})(),
				),
			});
		// Everything below needs the grant.
		const paired = this.#granted(request.grant);
		if (
			this.#pairing.granted(request.grant) &&
			request.method === "POST" &&
			(a === "prompt" || a === "attempt" || a === "intervention" || a === "interrupt") &&
			"target" in request &&
			request.target !== this.#target()
		)
			return refuse(409, "stale-target");
		if (!paired) {
			if (
				request.method === "GET" &&
				request.query === "" &&
				more.length === 0 &&
				b !== undefined &&
				this.#pairing.granted(request.grant)
			) {
				if (a === "prompt" && this.#command?.view.proposalId === b && this.#command.grant === request.grant)
					return reply(200, this.#command.view);
				if (a === "intervention" && this.#interventionReceipts.get(b) === request.grant) {
					const view = this.#interventions?.viewOf(b);
					if (view != null) return reply(200, view);
				}
			}
			return refuse(401, "grant-required");
		}
		if (a === "transcript" && b === undefined && request.method === "GET") {
			const match = /^after=(0|[1-9][0-9]{0,15})$/.exec(request.query);
			if (request.query !== "" && match === null) return refuse(400, "bad-request");
			const view = this.transcript.view(match === null ? 0 : Number(match[1]));
			return reply(200, { schemaVersion: LIVE_TRANSCRIPT_SCHEMA_V3, launchId: this.launchId, ...view });
		}
		// The operator's tasks: metadata only, behind the grant. Without a registered project the workbench says so with one constant answer.
		if (a === "workspace") {
			if (this.#tasks === null)
				return b === undefined && request.method === "GET" && request.query === ""
					? reply(200, ENDO_DEVELOP_WORKSPACE_ABSENT_V1)
					: refuse(404, "not-found");
			const answer = await this.#tasks.route(request.route, request.method, request.query, request.body);
			// A read that waited (the attempts and the attention overview read the launch directory's HEAD) answers only if the grant it was
			// asked under still holds: a pairing revoked meanwhile gets the refusal, never data that would look current.
			return this.#granted(request.grant) ? answer : refuse(401, "grant-required");
		}
		// The project context (read-only Git), by the shared translation: without a source, the bare route answers one constant (as the
		// read-only server does for status), so a page can ask quietly: a 404 would be logged by every browser as a failed request.
		if (a === "project") {
			const answer = await endoProjectRouteV0(this.#o.project, request.route, request.method, request.query);
			// As for the workspace reads: a pairing revoked while Git was being read gets the refusal, never the read.
			if (answer !== null) return this.#granted(request.grant) ? answer : refuse(401, "grant-required");
		}
		// The holder gives its session-control grant up. Reducing authority needs no terminal; nothing here can add any.
		if (
			a === "session-control" &&
			b === "revoke" &&
			more.length === 0 &&
			request.method === "POST" &&
			request.query === ""
		) {
			if (!isRecord(request.body) || Object.keys(request.body).length !== 0) return refuse(400, "bad-request");
			return this.#authority.relinquish(request.grant)
				? reply(200, this.#status(true, request.grant))
				: refuse(409, "no-session-control");
		}
		if (a === "prompt" && b === "target" && more.length === 0 && request.method === "GET" && request.query === "")
			return reply(200, {
				schemaVersion: ENDO_WORKBENCH_PROMPT_TARGET_SCHEMA_V0,
				target: this.#target(),
				idleGeneration: this.#promptTarget(this.#o.session.promptIdleEpoch ?? null),
			});
		if (a === "prompt" && b === "propose" && more.length === 0 && request.method === "POST" && request.query === "")
			return this.#propose(
				request.grant as string,
				isRecord(request.body) ? request.body : null,
				request.promptTarget,
			);
		if (a === "attempt" && b === "propose" && more.length === 0 && request.method === "POST" && request.query === "")
			return this.#proposeAttempt(request.grant as string, isRecord(request.body) ? request.body : null);
		if (a === "prompt" && b === "discard" && more.length === 0 && request.method === "POST" && request.query === "")
			return this.#discard(isRecord(request.body) ? request.body.proposalId : undefined);
		if (a === "prompt" && b !== undefined && more.length === 0 && request.method === "GET" && request.query === "") {
			return this.#command?.view.proposalId === b ? reply(200, this.#command.view) : refuse(404, "not-found");
		}
		if (
			a === "interrupt" &&
			b === "request" &&
			more.length === 0 &&
			request.method === "POST" &&
			request.query === ""
		)
			return this.#requestInterrupt(request.grant as string, isRecord(request.body) ? request.body : null);
		if (a === "interrupt" && b === "target" && more.length === 0 && request.method === "GET" && request.query === "")
			return reply(200, {
				schemaVersion: ENDO_WORKBENCH_INTERRUPT_TARGET_SCHEMA_V0,
				target: this.#target(),
				targetTurnId: this.#exactInterrupt ? (this.#interventions?.interruptTarget() ?? null) : null,
			});
		if (a === "interrupt" && b !== undefined && more.length === 0 && request.method === "GET" && request.query === "")
			return this.#interruptView(request.grant as string, b);
		if (this.#interventions !== null && a === "intervention" && b !== undefined) {
			const body = isRecord(request.body) ? request.body : null;
			if (request.query === "" && more.length === 0) {
				if (request.method === "GET" && b === "target") return reply(200, this.#runTarget());
				if (request.method === "POST" && b === "propose") {
					const grant = request.grant as string;
					const runEpoch = request.runTarget === undefined ? undefined : (this.#o.session.runEpoch ?? undefined);
					if (
						request.runTarget !== undefined &&
						(runEpoch === undefined || request.runTarget !== endoWorkbenchRunPinV0(this.#runTarget()))
					)
						return refuse(409, "stale-run-target");
					const answer = this.#interventions.propose(grant, body, undefined, runEpoch);
					const receipt = isRecord(answer.body) ? answer.body.proposalId : undefined;
					if (typeof receipt === "string") {
						this.#interventionReceipts.set(receipt, grant);
						for (const id of this.#interventionReceipts.keys())
							if (this.#interventions.viewOf(id) === null) this.#interventionReceipts.delete(id);
					}
					return answer;
				}
				if (request.method === "POST" && b === "discard") return this.#interventions.discard(body?.proposalId);
				if (request.method === "POST" && b === "check") return this.#interventions.check(body?.proposalId);
				if (request.method === "GET") {
					const view = this.#interventions.viewOf(b);
					return view === null ? refuse(404, "not-found") : reply(200, view);
				}
			}
		}
		return refuse(404, "not-found");
	}

	// --- the prompt command --------------------------------------------------------------------------------------------------

	// --- interruption, as its own request class -------------------------------------------------------------------------------

	/**
	 * `POST interrupt/request {targetTurnId, nonce}`: stop the exact run the page observed, with no text and no phrase.
	 *
	 * Interruption only ever reduces what is happening, so it is not a send: it takes no terminal question when a session authority covers
	 * `interrupt`, and only if the desk can abort that run atomically. A mismatched observed run is refused as stale.
	 */
	#requestInterrupt(grant: string, body: Record<string, unknown> | null): { status: number; body: unknown } {
		const input = readEndoWorkbenchInterruptRequestV0(body);
		if (input === null) return refuse(400, "bad-request");
		if (!this.#exactInterrupt) return refuse(409, "needs-terminal");
		const { nonce, targetTurnId } = input;
		const prior = this.#interrupts.get(nonce);
		if (prior !== undefined) {
			if (prior.grant !== grant) return refuse(409, "not-offered");
			if (prior.targetTurnId !== targetTurnId) return refuse(409, "stale-turn");
			return this.#interruptView(grant, prior.requestId);
		}
		const desk = this.#interventions;
		if (desk === null) return refuse(409, "needs-terminal");
		const open = desk.interruptTarget();
		// Nothing is running: an interruption is not offered, and it says which nothing it found rather than pretending to act.
		if (open === null)
			return reply(200, {
				schemaVersion: ENDO_WORKBENCH_AUTHORITY_SCHEMA_V0,
				requestId: null,
				targetTurnId: null,
				state: "unknown",
				reason: this.#o.session.runActive ? "target-unavailable" : "no-run",
			});
		if (targetTurnId !== open) return refuse(409, "stale-turn");
		if (!this.#granted(grant) || !this.#authority.covers(grant, "interrupt")) return refuse(409, "needs-terminal");
		// The desk dispatches a STOP without asking when the authority covers it; this route is one more door to that single path.
		const answered = desk.propose(grant, { operation: "stop" }, targetTurnId);
		if (answered.status !== 200 && answered.status !== 202) return answered;
		const requestId = isRecord(answered.body) ? answered.body.proposalId : null;
		if (typeof requestId !== "string") return refuse(404, "not-found");
		this.#interrupts.set(nonce, { grant, requestId, targetTurnId });
		if (this.#interrupts.size > NONCES_KEPT) this.#interrupts.delete(this.#interrupts.keys().next().value!);
		return this.#interruptView(grant, requestId);
	}

	#interruptView(grant: string, id: string): { status: number; body: unknown } {
		const entry = [...this.#interrupts.values()].find((v) => v.grant === grant && v.requestId === id);
		const view = this.#interventions?.viewOf(id);
		if (entry === undefined || view == null) return refuse(404, "not-found");
		const state =
			view.state !== "refused" &&
			view.approved &&
			view.runEnded === "aborted" &&
			this.#interventions?.interruptWasRequested(id)
				? "confirmed-interrupted"
				: view.state === "awaiting-approval" || view.state === "dispatching" || view.state === "sent"
					? "pending"
					: view.state;
		return reply(state === "pending" ? 202 : 200, {
			schemaVersion: ENDO_WORKBENCH_AUTHORITY_SCHEMA_V0,
			requestId: id,
			targetTurnId: entry.targetTurnId,
			state,
			reason: view.reason,
			authorizedBy: view.authorizedBy,
			runEnded: view.runEnded,
		});
	}

	#propose(grant: string, body: Record<string, unknown> | null, expected?: string): { status: number; body: unknown } {
		const members = body === null ? "" : Object.keys(body).sort().join();
		if (body === null || (members !== "message" && members !== "message,nonce") || typeof body.message !== "string")
			return refuse(400, "bad-request");
		// A replay nonce names one act of the page. Seen before in this launch: the request already made is the answer, and nothing else
		// happens (under a session grant a repeated request would otherwise be a second send). It carries no authority.
		const nonce = members === "message" ? null : body.nonce;
		if (members !== "message") {
			if (typeof nonce !== "string" || !NONCE.test(nonce)) return refuse(400, "bad-request");
			const made = this.#nonces.get(nonce);
			if (made !== undefined) return made.grant === grant ? reply(200, made.view) : refuse(409, "not-offered");
		}
		const message = body.message;
		const bytes = Buffer.byteLength(message, "utf8");
		if (
			message.trim().length === 0 ||
			bytes > ENDO_WORKBENCH_MAX_PROMPT_BYTES_V0 ||
			UNSAFE_PROMPT_CHARS.test(message)
		)
			return refuse(400, "bad-request");
		const offer = this.#promptOffer();
		const epoch = expected === undefined ? null : (this.#o.session.promptIdleEpoch ?? null);
		if (expected !== undefined && this.#promptTarget(epoch) !== expected) return refuse(409, "stale-prompt-target");
		if (!offer.offered) return refuse(409, "not-offered");
		const opened = this.#open(grant, message, null, nonce as string | null, epoch);
		return opened === null ? refuse(503, "not-recording") : reply(202, opened.view);
	}

	/**
	 * The operator typed `attempt <id>` on the attached terminal: request that attempt's brief as a new prompt. The same chain, offer and
	 * approval as a prompt from the page, with the brief rendered here from the attempt's own record (never text from a page), shown whole
	 * on the terminal under its own phrase. The terminal calls this (no grant); the page's route is `#proposeAttempt`. It sends nothing: it only REQUESTS.
	 */
	requestAttempt(attemptId: string): WorkbenchTerminalRequestV0 {
		return this.#requestAttempt(null, attemptId);
	}

	/**
	 * The paired page asks to send a prepared attempt's brief. The body names the attempt and nothing else: no text, task, session or
	 * project is taken from the page. The same checks and the same chain as the terminal's `attempt <id>`, under the page's grant (which
	 * must still hold when it is sent). It only REQUESTS: the operator approves it on the terminal, where it is shown whole.
	 */
	#proposeAttempt(grant: string, body: Record<string, unknown> | null): { status: number; body: unknown } {
		if (body === null || Object.keys(body).join() !== "attemptId" || typeof body.attemptId !== "string")
			return refuse(400, "bad-request");
		const asked = this.#requestAttempt(grant, body.attemptId);
		if (asked.ok) return reply(202, asked.view);
		switch (asked.code) {
			case "not-configured":
				return refuse(404, "not-found");
			case "not-offered":
				return refuse(409, "not-offered");
			case "not-recording":
				return refuse(503, "not-recording");
			case "bad-request":
				return refuse(400, "bad-request");
			default:
				// Why this attempt cannot be requested, as a closed code: the page words it; nothing was recorded or sent.
				return refuse(409, `attempt-${asked.code}`);
		}
	}

	#requestAttempt(grant: string | null, attemptId: string): WorkbenchTerminalRequestV0 {
		const attempts = this.#o.attempts;
		if (attempts === undefined)
			return {
				ok: false,
				code: "not-configured",
				reason: "Attempts can be sent only from a workbench started with --project.",
			};
		const offer = this.#promptOffer();
		if (!offer.offered) return { ok: false, code: "not-offered", reason: offer.reason };
		const checked = attempts.check(attemptId);
		if (!checked.ok) return { ok: false, code: checked.code, reason: null };
		// The checks the page's prompts get: a brief is the operator's own text, but the terminal must still show it faithfully.
		const brief = checked.value.brief;
		const bytes = Buffer.byteLength(brief, "utf8");
		if (brief.trim().length === 0 || bytes > ENDO_WORKBENCH_MAX_PROMPT_BYTES_V0)
			return { ok: false, code: "brief-too-large", reason: null };
		if (UNSAFE_PROMPT_CHARS.test(brief)) return { ok: false, code: "brief-unsafe", reason: null };
		const opened = this.#open(grant, brief, checked.value);
		return opened === null
			? { ok: false, code: "not-recording", reason: "The session is not recording." }
			: { ok: true, view: opened.view };
	}

	/** Record the proposal and start asking. The caller has checked the message and the offer. Null when the proposal cannot be recorded. */
	#open(
		grant: string | null,
		message: string,
		attempt: DevelopAttemptCandidateV0 | null,
		nonce: string | null = null,
		idleEpoch: string | null = null,
	): Proposal | null {
		const session = this.#o.session;
		const runner = this.#runner();
		if (runner === null) return null;
		const piId = session.piSessionId as string;
		const sessionId = `endo.session.pi.${piId}`;
		const proposedAt = new Date(this.#now()).toISOString();
		const bytes = Buffer.byteLength(message, "utf8");
		const ref = {
			digest: this.#o.key.digest({ purpose: "endo.workbench.prompt-message.v0", message }),
			bytes,
		};
		const content = {
			session: sessionId,
			attachment: this.#o.attachment,
			runner,
			message: ref,
			origin: "operator-workbench",
			proposedAt,
		};
		const proposalDigest = sha256(canonicalEndoJsonV0(content as never));
		const proposalId = `endo.evidence.workbench-prompt-${proposalDigest.slice(0, 32)}`;
		let proposed: EndoEventV0;
		try {
			proposed = session.recordWorkbench("workbench.prompt-proposed", {
				schemaVersion: ENDO_WORKBENCH_SCHEMA_V0,
				proposalId,
				proposalDigest,
				...content,
			} as unknown as Record<string, JsonValueV0>);
		} catch {
			return null;
		}
		const abort = new AbortController();
		const expiresAtMs = this.#now() + this.#o.approvalWindowMs;
		const proposal: Proposal = {
			view: {
				proposalId,
				state: "awaiting-approval",
				approved: false,
				authorizedBy: null,
				reason: null,
				disposition: null,
				bytes,
				digestPrefix: proposalDigest.slice(0, 16),
				expiresAtMs,
				attempt:
					attempt === null
						? null
						: { attemptId: attempt.attemptId, taskId: attempt.taskId, bound: false, refusal: null },
			},
			proposalDigest,
			proposedEventId: proposed.id,
			message,
			ref: ref as Proposal["ref"],
			session: sessionId,
			canonicalSession: piEndoSessionIdV0(piId),
			attachment: this.#o.attachment,
			runner,
			grant,
			idleEpoch,
			attempt,
			attemptRefusal: null,
			attemptBound: false,
			abort,
			done: Promise.resolve(),
		};
		this.#command = proposal;
		if (nonce !== null) {
			this.#nonces.set(nonce, proposal);
			if (this.#nonces.size > NONCES_KEPT) this.#nonces.delete(this.#nonces.keys().next().value as string);
		}
		proposal.done = this.#run(proposal);
		return proposal;
	}

	/** For the terminal: whether the attempt request with this id was bound to its attempt, and if binding was refused, why. */
	attemptBindingOf(proposalId: string): { bound: boolean; refusal: DevelopAttemptDispatchRefusalV0 | null } | null {
		const p = this.#command;
		return p !== null && p.view.proposalId === proposalId && p.attempt !== null
			? { bound: p.attemptBound, refusal: p.attemptRefusal }
			: null;
	}

	/** Settles when the request with this id has settled (for the terminal's own account of what happened). */
	settled(proposalId: string): Promise<WorkbenchCommandViewV0 | null> {
		const p = this.#command;
		if (p === null || p.view.proposalId !== proposalId) return Promise.resolve(null);
		return p.done.then(
			() => p.view,
			() => p.view,
		);
	}

	#discard(proposalId: unknown): { status: number; body: unknown } {
		const proposal = this.#command;
		if (proposal === null || proposal.view.proposalId !== proposalId) return refuse(404, "not-found");
		// Once the operator approved it on the terminal it is no longer the page's to withdraw: the broker may be observing the tree before
		// the send (an await), and a 200 here must never sit beside a send that follows.
		if (proposal.view.state !== "awaiting-approval" || proposal.view.approved === true)
			return refuse(409, "not-withdrawable");
		proposal.abort.abort();
		return reply(200, proposal.view);
	}

	/** Ask the operator, then gate and send. The only place a prompt leaves the broker. */
	async #run(p: Proposal): Promise<void> {
		const session = this.#o.session;
		const settle = (reason: EndoScopedWorkbenchPromptRefusalV0, derived: string): void => {
			p.message = null;
			p.view = { ...p.view, state: "refused", reason };
			try {
				session.recordWorkbench(
					"workbench.prompt-refused",
					{
						schemaVersion: ENDO_WORKBENCH_SCHEMA_V0,
						proposalId: p.view.proposalId,
						reason: reason === "stale-prompt-target" ? "runtime-refused" : reason,
					},
					[derived],
				);
			} catch {
				// the store is closed: the view still says refused
			}
		};
		// An attempt has its own phrase: a prompt's approval, typed into an attempt's question, declines it, and the other way round.
		const phrase = `APPROVE ${p.attempt === null ? "PROMPT" : "ATTEMPT"} ${p.proposalDigest.slice(0, 16)}`;
		let answer: "allow" | "allow-code" | "deny" | null = null;
		// A typed prompt from the page that holds a standing session-control grant covering `prompt` is authorised by that grant, here and
		// now, and nobody is asked. Everything else (an attempt's brief, a request made on the terminal, no grant, a grant that ended a
		// moment ago) takes the terminal path below, unchanged. From this line to the send there is no await for a typed prompt, so a grant
		// that authorised it cannot be revoked in between.
		// A prompt whose text is one of the terminal's own commands (`revoke`, `control`, `pair`, `attempt …`) is almost certainly typed in
		// the wrong window: it would reach Pi as chat and do nothing it names. A grant never covers it; the terminal is asked, and says so.
		const covered =
			p.attempt === null && p.grant !== null && endoWorkbenchTerminalCommandInV0(p.message as string) === null
				? this.#authority.authorize(p.grant, "prompt")
				: null;
		if (covered !== null) answer = "allow";
		else
			try {
				answer = await this.#o.approver(
					{
						operation: p.attempt === null ? "prompt" : "attempt",
						proposalId: p.view.proposalId,
						phrase,
						session: p.session,
						attachment: p.attachment,
						bytes: p.view.bytes,
						message: p.message as string,
						expiresAtMs: p.view.expiresAtMs,
						requestedFrom: p.grant === null ? "terminal" : "page",
						...(p.attempt === null
							? {}
							: {
									attempt: {
										attemptId: p.attempt.attemptId,
										taskId: p.attempt.taskId,
										taskRevision: p.attempt.taskRevision,
										preparedOnRevision: p.attempt.preparedOnRevision,
									},
								}),
					},
					p.abort.signal,
				);
			} catch {
				answer = null;
			}
		const runnerRefusal = (): "session-ended" | "runner-changed" | null => {
			if (
				this.#disposed ||
				this.#closing ||
				this.#ended ||
				!session.live ||
				session.piSessionId === null ||
				`endo.session.pi.${session.piSessionId}` !== p.session ||
				this.adapter.instanceId !== p.runner.instanceId
			)
				return "session-ended";
			return endoSameRunnerAuthorityV0(p.runner, this.#runner()) ? null : "runner-changed";
		};
		const lost = runnerRefusal();
		if (lost !== null) return settle(lost, p.proposedEventId);
		if (answer === null)
			return settle(p.abort.signal.aborted ? "not-authorized" : "approval-timed-out", p.proposedEventId);
		const decidedAt = new Date(this.#now()).toISOString();
		let authorized: EndoEventV0;
		try {
			authorized = session.recordWorkbench(
				"workbench.prompt-authorized",
				{
					schemaVersion: ENDO_WORKBENCH_SCHEMA_V0,
					proposalId: p.view.proposalId,
					proposalDigest: p.proposalDigest,
					runner: { ...p.runner },
					decision: answer === "deny" ? "deny" : "allow",
					// Recorded as what it was. A grant-authorised send is never recorded as typed.
					...(covered !== null
						? { confirmation: "session-authority", sessionAuthority: covered.authorityId }
						: { confirmation: answer === "allow-code" ? "terminal-code" : "terminal" }),
					decidedAt,
				},
				[p.proposedEventId],
			);
		} catch {
			return settle("session-ended", p.proposedEventId);
		}
		if (answer === "deny") return settle("authorization-denied", authorized.id);
		p.view = { ...p.view, approved: true, authorizedBy: covered !== null ? "session-grant" : "terminal" };
		// The gate is checked again at the moment of sending: what was true when it was proposed may not be.
		const approvedAtMs = this.#now();
		if (approvedAtMs >= p.view.expiresAtMs) return settle("authorization-expired", authorized.id);
		const gate = ():
			| "session-ended"
			| "runner-changed"
			| "not-authorized"
			| "run-active"
			| "stale-prompt-target"
			| null => {
			// Withdrawn (by the page before approval, or by closing): never sent, whatever else holds.
			if (p.abort.signal.aborted) return "not-authorized";
			const lost = runnerRefusal();
			if (lost !== null) return lost;
			// A page's request needs its grant still held; a request the operator made on the terminal needs none.
			if (p.grant !== null && !this.#granted(p.grant)) return "not-authorized";
			if (p.idleEpoch !== null && p.idleEpoch !== session.promptIdleEpoch) return "stale-prompt-target";
			if (session.runActive) return "run-active";
			return null;
		};
		const closed = gate();
		if (closed !== null) return settle(closed, authorized.id);
		// Verify the same dispatch through the harness-neutral operational adapter boundary before binding or sending.
		const adapterPromptCheck = () => {
			const promptRequest = { kind: "prompt" as const, message: p.message as string };
			return this.adapter.admitOperation(
				promptRequest,
				{
					authorizationId: authorized.id,
					operation: "prompt",
					source: "pi-live",
					sessionKey: `pi-live:persistent:${p.canonicalSession}`,
					attachmentId: p.attachment,
					launchId: this.launchId,
					instanceId: p.runner.instanceId,
					controlPath: "pi-workbench-broker",
					projectScope: this.#o.control?.workspaceRoot ?? null,
					payloadDigest: endoDevelopOperationPayloadDigestV0(promptRequest),
					mechanism:
						covered !== null
							? "session-authority"
							: answer === "allow-code"
								? "terminal-code"
								: "terminal-phrase",
					sessionGrantId: covered?.authorityId ?? null,
					authorizedAtMs: approvedAtMs,
					expiresAtMs: p.view.expiresAtMs,
				},
				{
					mode: "production",
					nowMs: approvedAtMs,
					...(this.#o.control?.protection === undefined ? {} : { protection: this.#o.control.protection }),
				},
			);
		};
		const initialAdapterGate = adapterPromptCheck();
		if (!initialAdapterGate.admitted) {
			return settle(
				initialAdapterGate.code === "run-active"
					? "run-active"
					: initialAdapterGate.code === "authority-expired"
						? "authorization-expired"
						: initialAdapterGate.code === "not-connected" || initialAdapterGate.code === "stale-attachment"
							? "session-ended"
							: "not-authorized",
				authorized.id,
			);
		}
		// For an attempt, the launch directory is observed now, before anything is bound or sent (docs/designs/develop-candidate-provenance.md).
		// It never decides whether the attempt is sent: a failure is recorded as such, or not at all. The observation takes time, so the gate
		// is checked again after it (not the approval's expiry: the approval was given in time, and the wait is this process's own).
		let before: DevelopTakenObservationV0 | null = null;
		if (p.attempt !== null && this.#o.provenance !== undefined) {
			before = await this.#o.provenance.take().catch(() => null);
			const still = gate();
			if (still !== null) return settle(still, authorized.id);
			const stillAdmitted = adapterPromptCheck();
			if (!stillAdmitted.admitted) {
				return settle(
					stillAdmitted.code === "run-active"
						? "run-active"
						: stillAdmitted.code === "not-connected" || stillAdmitted.code === "stale-attachment"
							? "session-ended"
							: "not-authorized",
					authorized.id,
				);
			}
		}
		// The proposal is authorized and past the initial gate: show `dispatching` immediately (including during any async
		// input-fence check) while keeping attempt binding, `workbench.prompt-dispatched`, and `#afterRun` strictly after
		// the fence succeeds.
		p.view = { ...p.view, state: "dispatching" };
		const promptTarget: PiControlTargetV0 = {
			runner: p.runner,
			runStartId: null,
			...(p.idleEpoch === null ? {} : { idleEpoch: p.idleEpoch }),
		};
		// Establish the native Pi input fence BEFORE binding any attempt, recording `workbench.prompt-dispatched`, or arming
		// `#afterRun`, so a deterministic fence refusal records refusal (never dispatch or unknown) and burns no attempt.
		if (session.preparePrompt !== undefined) {
			try {
				await session.preparePrompt(promptTarget);
			} catch (error) {
				if (error instanceof PiControlTargetChangedErrorV0) {
					return settle(
						error.reason === "run-changed"
							? p.idleEpoch === null
								? "run-active"
								: "stale-prompt-target"
							: error.reason,
						authorized.id,
					);
				}
				if (error instanceof PiNativeInputUnverifiedV0) return settle("capability-unavailable", authorized.id);
				return settle(runnerRefusal() ?? "session-ended", authorized.id);
			}
			// Re-verify standing session authority, expiry, runner/session identity, idle epoch, and adapter admission after
			// awaiting the asynchronous input fence: authority or attachment identity may have changed while the fence ran.
			if (this.#now() >= p.view.expiresAtMs) return settle("authorization-expired", authorized.id);
			// Observe the standing authority first so any runner/session/protection loss records `session-control-ended` now,
			// while reporting the most specific refusal reason (`session-ended`/`runner-changed` before generic `not-authorized`).
			const authorityPermits =
				covered === null ||
				(p.grant !== null && this.#authority.permitsAuthorizedDispatch(p.grant, covered.authorityId));
			const afterFence = gate();
			if (afterFence !== null) return settle(afterFence, authorized.id);
			if (!authorityPermits) return settle("not-authorized", authorized.id);
			const afterFenceAdmitted = adapterPromptCheck();
			if (!afterFenceAdmitted.admitted) {
				return settle(
					afterFenceAdmitted.code === "run-active"
						? "run-active"
						: afterFenceAdmitted.code === "authority-expired"
							? "authorization-expired"
							: afterFenceAdmitted.code === "not-connected" || afterFenceAdmitted.code === "stale-attachment"
								? "session-ended"
								: "not-authorized",
					authorized.id,
				);
			}
		}
		// An attempt is bound to this request now: after the approval and the gate, BEFORE the send is recorded. The attempt is checked again
		// (its task, project and brief may have changed while the operator read it), and its authorisation is written once. From here a send
		// may follow; the log, which records the send before it is made, says whether one was.
		if (p.attempt !== null) {
			let bound: ReturnType<DevelopAttemptDispatchV0["authorize"]>;
			try {
				bound = this.#o.attempts?.authorize(p.attempt, {
					session: p.session,
					attachment: p.attachment,
					launchId: this.launchId,
					proposalId: p.view.proposalId,
					proposalDigest: p.proposalDigest,
					authorizationEventId: authorized.id,
					message: p.ref,
				}) ?? { ok: false as const, code: "storage-failed" as const };
			} catch {
				// A failure here must settle the request (never leave it holding the one approval slot): nothing was sent.
				bound = { ok: false, code: "storage-failed" };
			}
			if (!bound.ok) {
				p.attemptRefusal = bound.code;
				p.view = {
					...p.view,
					attempt: { ...(p.view.attempt as NonNullable<WorkbenchCommandViewV0["attempt"]>), refusal: bound.code },
				};
				return settle(
					bound.code === "already-authorized"
						? "duplicate"
						: bound.code === "storage-failed" || bound.code === "unreadable"
							? "attempt-not-recorded"
							: "attempt-changed",
					authorized.id,
				);
			}
			p.attemptBound = true;
			p.view = {
				...p.view,
				attempt: { ...(p.view.attempt as NonNullable<WorkbenchCommandViewV0["attempt"]>), bound: true },
			};
			if (before !== null)
				this.#recordObservation(p.attempt.attemptId, "before-send", "send-approved", authorized.id, p, before);
		}
		let dispatched: EndoEventV0;
		try {
			dispatched = session.recordWorkbench(
				"workbench.prompt-dispatched",
				{ schemaVersion: ENDO_WORKBENCH_SCHEMA_V0, proposalId: p.view.proposalId },
				[authorized.id],
			);
		} catch {
			return settle("session-ended", authorized.id);
		}
		const text = p.message as string;
		p.message = null; // sent from here on: the broker keeps no copy
		// The run that follows this send is watched for its end, to observe the tree then (only the next run started after it). Every send
		// replaces the watch, an ordinary prompt included: a watch left by an earlier attempt's send must never credit this send's run to it.
		this.#afterRun =
			p.attempt !== null && p.attemptBound && this.#o.provenance !== undefined
				? {
						attemptId: p.attempt.attemptId,
						binding: { proposalId: p.view.proposalId, authorizationEventId: authorized.id },
						started: false,
					}
				: null;
		/** The answer is unknown: a run that has not started yet may never be this send's, so it is not watched (the reading says less). */
		const forgetUnstarted = (): void => {
			if (this.#afterRun?.binding.proposalId === p.view.proposalId && !this.#afterRun.started) this.#afterRun = null;
		};
		try {
			const disposition = await session.prompt(text, promptTarget);
			if (!(ENDO_WORKBENCH_DISPOSITIONS_V0 as readonly string[]).includes(disposition)) {
				// Pi answered, in a form this version does not know: not an acceptance, and not a refusal either.
				p.view = { ...p.view, state: "unknown" };
				forgetUnstarted();
				return;
			}
			p.view = { ...p.view, state: "accepted", disposition };
			try {
				session.recordWorkbench(
					"workbench.prompt-accepted",
					{ schemaVersion: ENDO_WORKBENCH_SCHEMA_V0, proposalId: p.view.proposalId, disposition },
					[dispatched.id],
				);
			} catch {
				// recorded acceptance is best effort once the runtime has answered; the view says what Pi replied
			}
		} catch (error) {
			// Only an explicit pre-dispatch fence/target refusal or Pi's own refusal is a refusal. A timeout, a lost connection or a
			// protocol fault rejected a request that was already written: the work may have started, so the outcome is unknown, never "not sent".
			if (error instanceof PiControlTargetChangedErrorV0) {
				if (this.#afterRun?.binding.proposalId === p.view.proposalId) this.#afterRun = null;
				settle(
					error.reason === "run-changed"
						? p.idleEpoch === null
							? "run-active"
							: "stale-prompt-target"
						: error.reason,
					dispatched.id,
				);
			} else if (error instanceof PiNativeInputUnverifiedV0) {
				// The native input fence refused before writing `prompt` to Pi: no run follows this send.
				if (this.#afterRun?.binding.proposalId === p.view.proposalId) this.#afterRun = null;
				settle("capability-unavailable", dispatched.id);
			} else if (error instanceof PiRpcRefusalV0) {
				// Pi refused it: no run follows this send.
				if (this.#afterRun?.binding.proposalId === p.view.proposalId) this.#afterRun = null;
				settle("runtime-refused", dispatched.id);
			} else {
				p.view = { ...p.view, state: "unknown" };
				forgetUnstarted();
			}
		}
	}

	// --- observations around an attempt's run ---------------------------------------------------------------------------------

	/** Record one observation for an attempt. Never throws, never blocks or changes the send: provenance is evidence, not a gate. */
	#recordObservation(
		attemptId: string,
		point: "before-send" | "after-run",
		trigger: "send-approved" | "run-settled" | "workbench-closing",
		authorizationEventId: string,
		p: { view: { proposalId: string } },
		taken: DevelopTakenObservationV0,
	): void {
		try {
			this.#o.provenance?.record(attemptId, {
				point,
				trigger,
				binding: { proposalId: p.view.proposalId, authorizationEventId },
				taken,
			});
		} catch {
			// not recorded: readers say no observation was made
		}
	}

	/**
	 * Pi's raw events, as they come (before they are recorded). The first run that starts after an attempt's send is that send's run (the
	 * broker sends only while idle); when it settles, the tree is observed once, a turn of the loop later, so the settle is recorded first.
	 */
	#watchRun(type: string): void {
		const watched = this.#afterRun;
		if (watched === null) return;
		if (type === "agent_start") watched.started = true;
		else if (type === "agent_settled" && watched.started) {
			this.#afterRun = null;
			this.#observeAfter(watched, "run-settled");
		}
	}

	#observeAfter(watched: WatchedRunV0, trigger: "run-settled" | "workbench-closing"): Promise<void> {
		const provenance = this.#o.provenance;
		if (provenance === undefined) return Promise.resolve();
		const task = (async () => {
			await new Promise((resolve) => setImmediate(resolve));
			const taken = await provenance.take();
			this.#recordObservation(
				watched.attemptId,
				"after-run",
				trigger,
				watched.binding.authorizationEventId,
				{ view: { proposalId: watched.binding.proposalId } },
				taken,
			);
		})().catch(() => {});
		this.#observing.add(task);
		void task.finally(() => this.#observing.delete(task));
		return task;
	}

	// --- disposal ------------------------------------------------------------------------------------------------------------

	/** Stop accepting anything, withdraw a waiting approval, revoke the grant and forget the transcript. Idempotent. */
	async dispose(): Promise<void> {
		if (this.#disposed) return;
		this.#authority.revoke("closing");
		this.#disposed = true;
		this.#pairing.clear();
		this.#interventionReceipts.clear();
		this.#ended = true;
		this.adapter.markDisconnected("The Pi workbench broker was disposed.");
		this.#command?.abort.abort();
		this.#interventions?.beginClose();
		await this.#command?.done.catch(() => {});
		// A run that followed an attempt's send and is still open: the tree is observed once more, as the workbench closes. Bounded, as is
		// any observation still being made.
		const open = this.#afterRun;
		this.#afterRun = null;
		if (open?.started === true) void this.#observeAfter(open, "workbench-closing");
		if (this.#observing.size > 0)
			await Promise.race([
				Promise.all([...this.#observing]),
				new Promise((resolve) => setTimeout(resolve, 35_000).unref?.()),
			]);
		// Bounded: a STOP Pi answers only once idle must not hold the process (the desk's `finish` has already waited for it).
		await this.#interventions?.settle(2_000);
		this.transcript.clear();
		this.#o.session.onLiveEvent = null;
	}
}
