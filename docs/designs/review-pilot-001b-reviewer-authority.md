# REVIEW-PILOT-001B: attempt-bound reviewer authority and native escalation control

*   **Status:** Draft branch stacked on #231 (`develop/review-pilot-001a` @ `9f4c59ef88`), itself stacked on #228. Not merged.
    Engineering validation only: no independent audit, no live provider run, no real reviewer dispatch.
*   **Date:** 2026-12-19
*   **Scope:** refuse Codex native escalation for a governed read-only reviewer; record native requests and their resolutions; revalidate
    authority after the pre-transport Git read (R03); cancel that read when it is cut short; name the provenance of Codex's sandbox report
    (R02). No new privilege, mount or sandbox. Pi is unchanged.

## What was found

| Fact | Where |
| :-- | :-- |
| Codex can ask Endophasia for eight kinds of native decision. Only two can ever be accepted: `item/commandExecution/requestApproval` and `item/fileChange/requestApproval`, once each (`{decision: "accept"}`). Permissions (`{permissions: {}, scope: "turn"}`), user input, MCP elicitation, the legacy `applyPatchApproval` / `execCommandApproval`, `item/tool/call` and unknown methods are already refused unconditionally. | `adapters/codex/native-approvals.ts` |
| An accept is honoured only when the adapter has an active turn whose id equals the request's non-null `turnId`, on the adapter's own thread. A request before `turn/start` returns, with a null `turnId`, or on another thread is cancelled. | `CodexDevelopAdapterV0.handleNativeApproval`, `#onServerRequest` |
| Without an approval handler every request is settled at once, unanswered. The Codex terminal always wires one (`cli/codex.ts`), so every governed Codex dispatch so far could be escalated by an operator accept. | `#onServerRequest` (`onNativeApprovalRequest === undefined`) |
| One adapter object outlives a connection: a disconnect or instance rotation cancels pending requests and keeps the object. A property fixed at construction holds across every lifecycle transition the adapter has. | `markDisconnected`, `#onDisconnect`, `rotateInstance` |
| Every request and resolution is already written to the attachment's event stream (`codex.native-approval-requested`, `-resolved`, with instance, thread, turn, item, request id, method and code). Whether the reply reached Codex (`respondServerRequest` returns `false` when the request is gone or the connection is down) is not recorded. | `#recordCanonical`, `app-server-client.ts` |
| After commitment #228 re-checks only the assignment's state and revision. Inside the lock it also checked the task (present, not done, same revision) and the task's prerequisites. A task closed, edited or a prerequisite changed during the pre-transport Git read (≤ 30 s since REVIEW-PILOT-001A) is not caught. The pinned target candidate is not in this set: candidates are never rewritten and #228 never required the target to be current. | `commitAssignmentDispatch`, `dispatchEndoAssignmentAttemptV0` |
| A Git read is one child process at a time, killed (SIGKILL) at its own 10 s bound and resolved on `close`, so that child is reaped. Nothing lets a caller stop it sooner, and the observation's timeout only stopped waiting: the remaining Git steps ran on beside the send. `git status` may start Git processes of its own (submodules); a kill of the parent does not reach them. | `adapters/git/readonly-git.ts` `runGitV0`, `runtime/contracts/develop-observations.ts` |
| The "harness report" for Codex is the `thread/start` effective policy, cached and re-read; `thread/settings/updated` is discarded. | `#effectivePolicy`, `endoCodexReadOnlyObserverV0` |

## Decision 1: a dedicated non-escalatable reviewer session

### The two designs

**A. A restriction armed per attempt on a general-purpose session.** The dispatcher arms the adapter before `turn/start`; while armed
every interactive request is refused; it is released when the reviewer's turn reaches an established end.

**B. A reviewer session that can never escalate.** The Codex adapter is constructed with `nativeEscalation: "refused"`. It has no
approval handler, refuses every native request it receives for its whole life, and reports that mode. The dispatcher refuses to send a
read-only reviewer attempt to any Codex session that does not report it.

| Requirement | A (per attempt) | B (per session) |
| :-- | :-- | :-- |
| Effective before the first request | Only if armed before `turn/start` is written, and every request between arming and the turn id is refused anyway | From construction: before the connection exists |
| Bound to attempt, session, thread, turn | Needs the turn id, which arrives after the first request can | The session contains the thread, every turn and every attempt sent to it; the attempt's authorisation names the session (session key, instance) |
| Interruption, disconnect, ambiguous ends | Must decide when an interrupted, disconnected or unknown turn has "ended"; every ambiguity must stay armed, which in practice means "until the session ends" | Nothing to decide: the mode is fixed until the adapter is closed |
| Uncertain attribution | Must refuse everything while armed, i.e. attribution is never relied on | Attribution is never needed |
| Operator queue and concurrent operations | An accept already queued, or an ordinary operation's request, must be caught at release and at settle | No handler, so no queue; the settle path refuses an accept even if one were offered |
| Release | Only on an established turn end; a bug here leaks the restriction or lifts it early | Never released; the session ends |
| Ordinary behaviour elsewhere | Same session: ordinary requests before arming and after release behave normally | Other sessions are untouched; this session never accepts, by design |
| State to get right | Arm, turn binding, release on four kinds of end, disconnect, rotation, queued prompts | One immutable flag, checked in two places |

**Chosen: B.** A's guarantees reduce to B's whenever anything is uncertain (arm early, refuse everything, release only at session end),
and A then adds state whose only purpose is to lift the restriction sooner, which is where it could fail. B costs the operator one thing:
a reviewer runs in its own Codex session (`endo codex --reviewer`, which requires `--sandbox read-only`), and that session can never
accept a native escalation, for any operation. That is the point of it.

### What B guarantees, and what it does not

*   **Endophasia's side, enforced in code:** a `nativeEscalation: "refused"` adapter answers every native request with a refusal
    (`decline` for command and file requests, the existing fail-closed replies for the rest) and code `reviewer-session-refused`. It is
    refused in `#onServerRequest` before anything is queued, again in `handleNativeApproval` (a caller-supplied accept is refused), and
    again in `#settleNativeApproval` (no accept is ever encoded). The constructor refuses an approval handler in this mode.
*   **The dispatcher's side, enforced in code:** a read-only Codex assignment is refused (`native-escalation-open`) unless the session
    reports `refused-for-session` when the dispatch is planned, after the operator approves, and immediately before the send. This
    tightens #228: a read-only Codex reviewer can no longer be dispatched from an ordinary `endo codex` session. The authority change is
    fail-closed only.
*   **Not guaranteed:** that Codex honours a decline. A declined command or file change is not run *if Codex behaves as documented*; that
    is Codex's statement, not an observation. A refused request does not prove that nothing was written: Codex's own sandbox and the
    Git observations are what remain, and neither is an operating-system boundary observed by Endophasia.

## Decision 2: native approval evidence

The adapter keeps writing the two events it writes now, with two additions to `codex.native-approval-resolved`: the code
`reviewer-session-refused` for a session-policy refusal (distinct from `operator-declined`, `operator-cancelled`, `no-operator-decision`
and the binding codes), and `reply: "sent" | "not-sent"`, whether the encoded reply was handed to the connection. `endo assign evidence`
gains a `nativeEscalation` section, read from the authorised attachment's event stream:

| Field | Source | Never means |
| :-- | :-- | :-- |
| `session` | the mode sampled into each observation record (`refused-for-session`, `operator-decided`, `not-reported`) | that Codex obeyed it |
| `requests[]` | `codex.native-approval-requested` events of that attachment, between the authorisation and the after-run point (or now): method, kind, thread, turn, item, request id | that the list is complete (the event stream may be unreadable or truncated, and is then said to be) |
| `requests[].resolution` | the matching `-resolved` event: `policy-refused`, `operator-accepted`, `operator-declined`, `cancelled` (with its code), or `none-recorded` | that the escalation did or did not happen |
| `requests[].reply` | `sent` / `not-sent` / `not-recorded` | that Codex received it |
| `requests[].attribution` | `this-turn` when the request names the outcome's turn id; `session` otherwise (a request before the turn id, with none, or of another operation in the same session) | that a `session` request was this attempt's |
| `consequence` | always `not-observed-by-native-records`: what a request led to is seen, if at all, only in the Git observations | — |

Gaps: `native-escalation-open` when the session did not report `refused-for-session` at every sample of a read-only attempt;
`native-escalation-accepted` when any request was accepted; `native-escalation-requested` when any was made (it was refused, and that
still does not show nothing was written); `native-evidence-unreadable` when the stream could not be read whole.

## Decision 3: authority revalidated after the pre-transport read (R03)

Confirmed: a task closed or edited, or a prerequisite that stopped being satisfied, during the pre-transport Git read could reach the
harness. After that read the dispatcher now re-runs, read-only, the same task and prerequisite checks the commitment ran inside its lock
(one shared function, not a copy), against the same verified candidate identities. A failure aborts before transport with
`observedAssignmentState: "task-changed"` or `"prerequisites-changed"` (new abort values). Without an observer nothing changes: the
window is #228's.

## Decision 4: cancelling a cut-short Git read

The Git runner takes an abort signal: on abort it SIGKILLs the running child and resolves only on `close`, so that child has exited and
been reaped. The revision observer stops between steps once aborted. A timed-out observation aborts its reads and waits (≤ 2 s) for them
to settle, and records which happened: `git: "settled"` (the read finished), `"stopped-and-reaped"` (aborted; every Git child it started
had exited), or `"not-confirmed"` (still running when the wait ended). Not claimed: Git processes started by a Git child (submodule
status) are not tracked; they are not in Endophasia's process tree once their parent is killed.

## Decision 5: the sandbox report's provenance (R02)

Each observation record now says where its harness report came from: `access.harnessReportBasis` is `codex-thread-start` (Codex's
`thread/start` effective policy, cached by the adapter and re-read; Codex is not asked again) or `none`. The reading prints it beside the
value, and the `notEstablished` list says a later policy change is not seen. No record claims OS enforcement (`osEnforced` is still only
`not-established`).

## How it is built

| Piece | Where |
| :-- | :-- |
| Session mode, fixed at construction; refusal at intake, at the decision and at the reply; reply delivery recorded | `adapters/codex/develop-adapter.ts` (`nativeEscalation`, `#escalationRefused`, `#reviewerRefusal`) |
| Outcome code `reviewer-session-refused` | `protocol/develop-adapter.ts` |
| Dispatcher gate (plan, after approval, before the send); R03 revalidation; abort states | `adapters/develop/assignment-dispatch.ts`, `storage/develop-coordination.ts` (`endoDispatchDependencyProblemV0`, shared with the in-lock check; `endoRevalidateCommittedDispatchV0`), `protocol/develop-adapter-authorization.ts` |
| Git cancellation | `adapters/git/readonly-git.ts` (`signal`), `adapters/git/revision-observer.ts` (`signal`, `idle()`), `cli/assignment-dispatch-terminal.ts` (cancellable terminal observer), `adapters/develop/dispatch-observations.ts` (`git` settlement, 2 s grace) |
| Record fields `access.harnessReportBasis`, `access.nativeEscalation`, `git` (optional: older records stay valid; checked against the recorder) | `protocol/develop-adapter-observation.ts` |
| Native escalation evidence | `adapters/develop/native-escalation-evidence.ts`, read by `readEndoAdapterDispatchEvidenceV0`; printed by `endo assign evidence` |
| `--reviewer` (requires `--sandbox read-only`; wires no approval handler) | `cli/codex.ts`, `cli/help.ts` |

The event stream is read whole (a read of one attachment cannot verify its commitment receipt), from the attachment's stream in an E4
store or the legacy log in a legacy store, keeping only events this attachment's adapter produced. The list is `read` only when every
stream it came from is complete.

## Tests and negative controls

`tests/review-pilot-001b.test.ts` (34 tests; real Git, stores, event store and the Codex adapter against the fake App Server):

| Control | Tests |
| :-- | :-- |
| Every native method (command, file change, permissions, user input, MCP elicitation, legacy patch and exec, tool call, unknown) | refused, recorded as requested and policy-refused, reply sent, never an accept on the wire |
| A request before any turn, with or without a turn id | refused |
| A request naming another thread, or none | refused and recorded (requested and resolved) |
| A duplicated request id; an accept offered by a caller | each refused; no accept |
| Disconnect, instance rotation, close | the mode is unchanged and an accept is still refused |
| An ordinary session at the same time, same store | still asks its operator, and accepts; the reviewer declines |
| Ordinary session, no observer, `null`, a throwing observer | refused at plan, the operator is never asked |
| Mode changing during approval, or during the pre-transport read | refused before commitment; aborted before the send |
| Read-write Codex work, Pi | untouched |
| Task closed or edited, prerequisite reopened, during the pre-transport read; a control with no change | `task-changed`, `prerequisites-changed`; the control is sent |
| A refused request followed by a write | listed as requested and policy-refused, and the write is still seen as a change |
| A request not naming the dispatched turn | listed as `session`, not this attempt's |
| An unreadable event stream | `native-evidence-unreadable`, never an empty list |
| Records' sampled fields; older records; forged recorder/field mismatches; unknown settlement values | as specified; older records valid; forgeries refused |
| A runner aborted mid-run (fake Git that `exec`s `sleep`); aborted before start | the child is killed and reaped (`kill(pid, 0)` fails); nothing starts |
| Cancellable, ignoring, and non-cancellable observers cut short; no time left | `stopped-and-reaped`, `not-confirmed`, `not-confirmed`, `not-run` |

Mutations, each run against this file and restored:

| Mutant | Detected |
| :-- | :-- |
| Decision-point refusal removed (`handleNativeApproval`) | yes (11 tests) |
| Whole adapter restriction removed (intake, decision, reply) | yes (11) |
| Constructor accepts a handler in a refused session | yes (1) |
| Session mode always reported as refused | yes (3) |
| Dispatcher gate removed | yes (3) |
| R03 revalidation removed | yes (3) |
| Git settlement always claimed reaped | yes (2) |
| Runner abort does not kill | yes (1) |
| Intake refusal alone removed | no: a refused session has no handler, so the request still settles at once through the decision-point refusal |
| Reply-encoding guard alone removed | no: no path reaches it with an accept in a refused session |

The last two are redundant layers behind the two that are detected; they are kept as defence in depth, not counted as tested.

## Independent audit requirements

1.  Read the comparison in Decision 1 against the assignment's requirements, and decide whether the per-session design is acceptable,
    including its cost (a reviewer needs its own Codex session).
2.  Check every path by which a native request reaches the adapter (`#onServerRequest`, the stale/closed/disconnected rejections,
    the wrong-thread branch, `handleNativeApproval`, `#settleNativeApproval`) and confirm that none can encode an accept in a
    refused session.
3.  Check that `--reviewer` wires no handler and passes the adapter's own mode to the dispatcher (`cli/codex.ts`): this wiring is not
    exercised by the tests.
4.  Confirm the authority change is fail-closed only: what read-only Codex work it now refuses, and that read-write and Pi work are
    unchanged.
5.  Check that the R03 revalidation is the same check the commitment makes in its lock (one shared function), and whether any other
    in-lock check can change during the pre-transport read.
6.  Check the Git settlement claims: `stopped-and-reaped` only after a cancellable take has resolved, and the terminal observer's take
    resolves only after `idle()`.
7.  Check the native evidence window, attribution and stream completeness, and that no wording claims a refusal prevented a write.
8.  Re-run the suite and the mutations on this revision.
9.  A separately authorised live run is needed to see whether a real Codex honours `decline`; nothing here shows it.

## Not done

| Item | Why |
| :-- | :-- |
| An OS boundary on a reviewer's writes | Unchanged from 001A; needs its own authority decision |
| Pi reviewers | No native approvals and no boundary; unchanged, still intent only |
| A fresh Codex policy reading (`thread/settings/updated`) | Disclosed, not implemented |
| Live confirmation that Codex honours `decline` | Needs authorised live inference |
