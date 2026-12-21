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
| `requests[].attribution` | `this-turn` when the request names the recorded outcome's turn id, was made by the authorised instance and names the session's own thread (001B-R); `session` otherwise | that a `session` request was this attempt's |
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

## 001B-R: remediation of Neon's audit of #232

Neon found the architecture sound and the implementation not ready (F01-F06). Each finding was first reproduced by a test that fails on
the merge commit and passes after the remediation; the before-results are in the PR.

### F01: the reviewer's stream is required, and its completeness is said

`endoNativeEscalationStreamOfV0` names the stream the evidence must come from: in a legacy-only store the legacy log; in a migrated or
mixed store the attachment's own stream (the sealed legacy log is still read, never in its place). The evidence's `stream` is `read`,
`incomplete`, `absent`, `unreadable` or `not-read`, with `streamReasons`: `discovery-incomplete`, `attachments-truncated`,
`commitment-inventory-not-verified`, `<kind>-stream-<completeness>` when a stream is not whole, `unverified-records-included`, and
`attachment-stream-absent` / `legacy-stream-absent`. A missing expected stream is `absent` only when discovery was complete and not
truncated; otherwise `incomplete`. A record past the stream's `evidenceLength` is listed with `record: "unverified"`. New gap:
`native-evidence-stream-absent`; `native-evidence-unreadable` covers `absent` too. An empty list from a stream that was not read whole
is never "no requests".

### F02: attribution is bound to instance, turn and thread

The turn ID comes only from an outcome whose transport is `recorded` (a misbound or conflicting outcome gives none). A request is
`this-turn` only when it names that turn, was made by the authorised instance, and names the session's own thread (`thread: owned`);
`other` and `missing` threads stay distinct and are `session`. Resolutions are matched by instance and request ID together, so a
request ID that a later instance reuses (its counter restarts with the process) shares no resolution. `server-resolved-only` needs a
`server-resolved` notice; otherwise `none-recorded`.

### F03: a manual after-run observation is not the end of the turn

The window ends at the after-run observation (`window.end: "after-run-observation"`) or at the read (`"read-time"`). A later request
bound to the dispatched instance and turn is still listed, `timing: "after-window"`, with the gap `native-escalation-after-window`; a
later request not bound to it is counted in `beyondWindow.notListed` (gap `native-records-beyond-window-not-listed`). Timing is kept.

### F04: revalidation after the Git read, and a grace inside the budget

After the pre-transport Git read and before the send, the dispatcher now also checks, aborting before transport on a definite change:

| Check | Rule | Abort state |
| :-- | :-- | :-- |
| Worktree identity | `endoDispatchWorktreeIdentityProblemV0`, the function the commitment now calls inside its lock: project path still the real, unsubstituted directory; sibling still registered with the planned identity, its live `.git` pointer still naming that registration | `worktree-changed` |
| The observed checkout | the observation's worktree and common directory against the authorisation | `worktree-changed` |
| Write overlap | `endoDispatchWriteOverlapProblemV0`, likewise shared with the lock: an unacknowledged overlap on a read-write assignment's worktree | `write-overlap` |
| Target candidate | for a target-pinned (non read-write) assignment: `other-repository`, `other-commit` or `at-candidate-with-changes` | `target-changed` |
| Read-only policy | the harness's read-only report, read again | `access-changed` |

Only a definite difference aborts: an unavailable or incomplete observation is still a gap, never a match. This changes three of
#231's tests (C2, C4 and its F06) from "observed and sent" to "observed and aborted"; their records are asserted as before.

The stop grace is now inside the budget. A non-cancellable observer is not waited for at all: on the timeout it is `not-confirmed`. A
cancellable one keeps `min(2 s, budget/4)` of the budget back, is asked to stop at `budget - reserve`, and is `stopped-and-reaped` only
if its take settled before the budget ended. Descendants of the direct Git child are still not claimed.

### F05: a reviewer workbench is Strict and gives no page authority

Everyday lets a paired page prompt, steer and stop without asking on the terminal; a governed review cannot allow that, so it is
refused rather than weakened: `--reviewer` with `--mode everyday` or `--mode protected` exits before anything starts; the default is
Strict; `control` is refused; the banners say every native request is refused and none is asked. A page's prompt in a reviewer session
is a governed approval on the terminal, and declined, sends nothing (PTY test). Ordinary sessions are unchanged. The
`native-escalation-open` hint names the real commands.

### F06: what was not sent, not stopped or not recorded is said

`reply: "not-sent"` is its own gap (`native-escalation-reply-not-sent`) and its own words in `endo assign evidence`, apart from the
policy refusal. Each observation point carries its `git` settlement; a usable point with `not-confirmed` adds `<point>-git-not-confirmed`
and the CLI says the read may have run alongside the send. A request that reaches a refused session whose connection is no longer
current is now recorded (requested, then resolved `declined` / `connection-not-current`), and a disconnect that cancels pending
approvals records each as `cancelled` / `stale-attachment` with its reply state. A request that reaches the adapter while it holds no
open store (before `open`, after `close`) cannot be recorded; it is still refused, and the evidence's `notEstablished` list says that
an empty list is never an observation that Codex asked for nothing.

### #231 compatibility (B1-B4)

*   **B1:** the grace above. **B2:** `endoExpectedCommonDirV0` has no remaining caller; the after-run path uses #231's
    `endoAdapterRecordReferenceV0`.
*   **B3:** a record that is `repository-unverified` or `assignment-unverified` is usable evidence about the *session*: its harness
    report (with its basis), its escalation mode, and the native requests are read exactly as for `matches`, and nothing is promoted.
    The repository claim stays unverified with its gap (`repository-identity-unavailable`, `assignment-unreadable`), F09's
    workspace-difference gaps are kept on every usable point, and turn attribution comes from the outcome, not the observation's
    binding. A test compares the evidence before and after the repository becomes unverifiable.
*   **B4:** `endo assign evidence` prints #231's binding annotations and #232's native, harness-basis and Git annotations on the same
    lines; both suites' CLI assertions pass.

### Phase 4: the real entrypoints (PTY)

`tests/review-pilot-001b-pty.test.ts` runs `endo codex session --workbench --reviewer --sandbox read-only` and `endo develop --harness
codex --reviewer --sandbox read-only` on a real terminal against the fake App Server, which sends a command, a file-change and a
permissions request on the dispatched turn. It checks that the mode is announced before the session is ready, all three are refused on
the wire (`decline`, `decline`, empty permissions), no `native-approval>` prompt appears, the governed read-only dispatch goes through,
`control` is refused and a page's prompt needs the terminal; and that the same assignment from an ordinary read-only session is refused
(`native-escalation-open`) before `dispatch-approval>`. Instance rotation and disconnection are covered at the adapter level against
the same fake process, not on the terminal; ordinary native approvals are covered by the existing workbench PTY tests.

### Residuals (unchanged by 001B-R)

*   A real Codex's compliance with `decline` is not verified (no live inference).
*   No operating-system write boundary; `osEnforced` stays `not-established`.
*   The sandbox report is Codex's thread-start policy, re-read; it is not a continuous reading.
*   Between the last revalidation and the send there is still a window; it is now short, not closed.
*   Git processes started by the direct Git child are not reaped or claimed.
*   A writer beside a read-only reviewer is advisory (`shared-mutable-worktree`), as in the commitment; the target check catches a
    resulting commit or dirty tree before the send, not after.

## 001B-R2: remediation of Astra's acceptance audit

Astra found five of Neon's six findings closed and F02 partially closed, and reproduced five more (A1-A5). Each was first reproduced
by a test committed before its fix; the remediation keeps the reviewer authority model as it is.

*   **A1 (P1), the request's own thread.** The adapter now records, on every request and resolution, the thread the request itself
    named (`requestThreadId`, `null` when it named none), apart from the session's own thread. A non-interactive request without a
    thread (permissions, unsupported methods) reached the normal path, which recorded only the session's thread, and the reader then
    used the session's thread in its place: such a request read as `owned`, `this-turn`. Now `owned` needs both threads known and
    equal; a record without `requestThreadId` is `unestablished`, never owned, with the gap `native-request-thread-unestablished`.
    *(Qualified in 001B-R3:)* the wrong-thread and stale-connection records already carried the field before this fix; only records
    lacking it (the normal path's, and the server-notice and disconnect resolutions, before R2) are unestablished. "Both threads equal"
    was not enough either: R3 compares them with the authorised session. The refusal itself is unchanged: it never depended on the
    thread.
*   **A2 (P1), contradictory transport records.** An outcome supplies the dispatched turn only when it names the authorisation's
    harness, source, session key and instance (otherwise `damaged` / `misbound`), and is consistent with itself as the one writer
    (unchanged since E2) writes it: accepted carries a disposition and no refusal code; refused carries a refusal code and no turn,
    disposition or receipt; unknown carries none of them (otherwise `damaged` / `inconsistent`), and only an `accepted` one names a
    turn. A damaged record is kept, with `transport-record-damaged`. *(Qualified in 001B-R3:)* its requests stay listed as
    session-level evidence inside the window; with no trustworthy turn, later requests cannot be bound to the turn, so they are counted
    as not listed, and (R2-4) later decisions that may be this attempt's are kept as unattributed. This is a check in the evidence
    reading, not in the record validator, so no historical record becomes unreadable. R3 completes the accepted-outcome contract.
*   **A3 (P2), late requests in the CLI.** `beyondWindow` counts the listed late rows by attribution (`listedThisTurn`,
    `listedSession`) beside `notListed`; `endo assign evidence` prints "N on this turn AFTER ..." and "M session-level (not this
    turn's) AFTER ..." separately, from those counts.
*   **A4 (P2), semantic completeness.** `stream` says the bytes were verified; the new `interpretation` says whether the native history
    they hold could all be interpreted: relevant request or resolution records without a request id or a readable time are counted,
    and a decision whose request is nowhere in the stream read is kept as found (`unmatchedDecisions`, attribution `none`), never
    turned into a request or given a turn. Requests are matched across the whole stream read first, so a decision on a request made
    before the window is not an orphan, and Codex's own `server-resolved` notice is never a decision. Gaps:
    `native-evidence-semantically-incomplete`, `native-decision-without-request`, and `native-escalation-accepted` for an orphan
    accept. The CLI prints HISTORY INCOMPLETE with the counts. Relevance: in the window, or later and possibly this instance's turn,
    or with no readable time.
*   **A5 (P3), inconclusive checkout.** At the candidate but with index entries Git hides (`at-candidate-incomplete`) is now
    `pre-transport-candidate-inconclusive`, not `pre-transport-not-at-candidate`; it still never aborts. #231's design now describes
    the 001B-R gating policy.
*   **Mutation controls.** Astra's two distinguishing tests are in the 001B suite: a short cancellable read inside its bound settles
    (an excessive reserve would cut it), and a refused session never consults an approval callback added to its retained options after
    construction (the intake guard's own disjunct). **Correction:** the rebuilt original mutant O7 suppresses canonical recording in
    the wrong-thread branch; it establishes that wrong-thread evidence is recorded, not independent coverage of the pre-callback
    refusal guard, which the second control now covers.

## 001B-R3: remediation of Astra's R2 acceptance audit

Astra closed A3 and A5 and found A1, A2 and A4 partial, with four findings (R2-1..R2-4), each reproduced by a test committed before its
fix. The reviewer authority model is unchanged; every change is in how records are read, plus the exact thread identity the adapter
keeps.

*   **R2-1 (P1), thread identity is checked against the authorisation.** A request is `owned` only when the thread it named, the session
    thread its record carries, and the event's own session coordinate all name the authorised persistent session, which comes from the
    authorisation's session key (`<source>:persistent:endo.session.codex.<thread>`), not from the record. No field is chosen because it
    agrees: a request that claims the authorised thread while the record or the event names another session, or a record of the
    authorised instance carrying another session, is `contradicted` (gap `native-request-thread-contradicted`, and the history is
    `incomplete`). With no persistent session in the authorisation, every request is `unbound` (gap `native-request-thread-unbound`).
    Identity is kept apart from display sanitising: the parser keeps a thread identifier exactly, and one that sanitising would change
    (padding, control or bidi characters, over 256 characters) is no identity: the request's thread is `null` and the records carry
    `requestThreadIdLossy: true`, read as `unestablished`. Such a request is refused as before; an interactive one now takes the
    wrong-thread path.
*   **R2-2 (P1), the accepted-outcome contract is the writer's.** `endoAdapterOutcomeContractV0` states it. Generic, from the one writer
    (unchanged since `2263b63067`): accepted carries a disposition, no refusal code and no reason; refused a refusal code and no turn,
    disposition or receipt; unknown none of them. Codex, from its adapter (unchanged since `b28292b6f3`): an accepted outcome is
    `turn-started` with a turn, `steered`, or `interrupt-accepted`, never with a receipt. Anything else is `damaged` / `inconsistent`.
    Only `turn-started` starts the turn the native evidence is attributed to; a writer-compatible steer or interrupt stays `recorded` /
    `accepted`, names no turn, and adds `transport-accepted-without-prompt-start`. Compatibility policy: every outcome these writers
    have produced fits, so no legitimate historical record is rejected; Pi is held to the generic rules only (its receipts and its own
    acknowledgements are untouched). *Qualified in 001B-R4 (R3-F04): a Codex steer or interrupt without a turn still read as accepted,
    and a legitimate Pi prompt got the Codex non-start gap.*
*   **R2-3 (P2), joins and missing decisions.** Cross-window lookup is kept, but a decision joins a request only when they share a
    known instance and request id, every coordinate both know agrees (turn, session thread, method, request thread and its lossy
    marker; a field an older record lacks is not a disagreement), and exactly one request qualifies. Otherwise a decision is kept, with
    no turn, and a `cause`: `no-request`, `identity-unusable` (no instance), `identity-conflict` or `ambiguous`. Gaps
    `native-decision-without-request` or `native-decision-contradicts-request`, plus `native-escalation-accepted` for an acceptance, so
    a contradictory join can no longer hide one. *Qualified in 001B-R4 (R3-F02): it still could. The first decision about a request won,
    and a decision whose event named another session still joined.* A decision without a resolution the adapter writes is `decision-unreadable` (never
    `cancelled`), counted as malformed, and the request's resolution is not recorded. Server notices still never count as decisions.
*   **R2-4 (P2), late relevance.** A later record is proven unrelated only by a known other instance, or by this instance with a known
    turn other than a known dispatched turn. A missing coordinate on either side, including a dispatched turn that is not known,
    proves nothing: the decision is kept as `uncertain-late`, with no turn (gap `native-decision-relevance-uncertain`). Matching ones
    are `matching-late`. This is intentionally broader than turn-level attribution: it can warn about a session-level decision that
    was not this attempt's, and says so. *Qualified in 001B-R4 (R3-F03): only for decisions joined to no request. A decision joined to
    a later request that was not listed was dropped with it, and a contradicted turn could prove a record unrelated.*
*   **Wording.** The CLI says "session-level (not attributable to this turn)", not "not this turn's", since an unestablished or unbound
    thread is unknown, not foreign.

## 001B-R4: evidence invariants, and Astra's R3 acceptance audit

Astra found the R2 findings partial again (R3-F01..F04). The four share a cause: each round fixed one path by which an acceptance claim
or a positive attribution could be manufactured or lost, while another path stayed open. This round first states the invariants the
evidence reader keeps, and then tests them together as well as case by case. They are local to the native escalation evidence
(`adapters/develop/native-escalation-evidence.ts`), the outcome contract (`adapters/develop/dispatch-observations.ts`) and the Codex
adapter's identity parsing. They are not a new architecture, and they grant nothing: evidence is read only to report.

*   **I1, positive attribution.** A request is attributed to this turn only when its identity is established independently (the
    authorisation, and a recorded transport outcome that started the turn) and every known identity coordinate agrees with it: the
    instance, the raw thread the request named, the raw session thread on the record, the event's session coordinate, the raw turn,
    and the event's run coordinate.
*   **I2, no manufactured agreement.** Display sanitising and canonical coordinates never make two opaque identifiers equal. Raw
    identifiers are compared exactly; a value sanitising would change is no identity; a canonical coordinate that more than one raw
    identifier maps to does not name one.
*   **I3, acceptance claims are accounted for.** Every decision record that may concern this dispatch stays accounted for through
    interpretation, joining, filtering and presentation: on a listed request, kept on its own, or excluded for a stated reason (recorded
    before the window, or proven to concern another instance or another known turn). Every resolution record falls into exactly one
    of these, and the counts are reported.
*   **I4, disputes stay disputed.** Decision records about one request that disagree leave the request disputed, whatever their order.
    No supersession rule is defined, so none resolves a dispute.
*   **I5, missing or contradictory evidence establishes nothing.** It may only lower a claim (to session level, uncertain, disputed or
    unreadable), never raise one.
*   **I6, completeness.** The history is `complete` only when no relevant contradiction, dispute, malformed record or record that could
    not be placed remains.
*   **I7, no authority.** The reader opens the store read-only and its results gate nothing they did not gate before.

Where each invariant is kept:

| Invariant | Location |
| --- | --- |
| I1 | `threadOf`, `turnOf`, the `attribution` rule (`native-escalation-evidence.ts`); `endoAdapterOutcomeContractV0` for the turn's source |
| I2 | `codexExactIdentityV0` (`native-approvals.ts`), used by the request parser, `thread/start` and `turn/start` (`develop-adapter.ts`); `authorisedThread` and exact raw comparison in `threadOf` |
| I3 | the decision loop and `decisionAccount`; `placementOf`; gaps `native-escalation-accepted`, `native-decision-of-unlisted-request`; the CLI's ACCEPTED |
| I4 | the row's decision set: `signature`, `disputed`, `disputedRequests`; gap `native-decision-disputed` |
| I5 | `knownTurnOf` (a contradicted turn proves nothing); `consistent` (a decision whose coordinates disagree joins nothing) |
| I6 | `interpretation.state`: malformed, contradicted, disputed and standalone records all leave it `incomplete` |
| I7 | `readEndoEventStoreV0` (read-only); the reader's results feed only `readEndoAdapterDispatchEvidenceV0` and the CLI |

*   **R3-F01 (P1), positive attribution.** Raw threads are compared exactly. A hash-form authorised coordinate
    (`endo.session.codex.sha256-<48 hex>`), which a literal thread of that name also has, names no thread exactly: every request under
    it is `unbound`, never owned. Each record's event coordinates must be the ones its writer derives from its payload: the session
    coordinate from the session thread, the run coordinate from the turn (both since `b28292b6f3`). Otherwise its `thread` or new `turn`
    is `contradicted`, the request is session-level, and the history is `incomplete` (gap `native-request-turn-contradicted`). Turn
    identifiers are kept exactly, as thread identifiers already were. A request's padded turn is null with `turnIdLossy: true`
    (`turn: "inexact"`, gap `native-request-turn-inexact`). A `turn/start` reply with an inexact turn id is an `unknown` outcome. A
    `thread/start` reply with an inexact thread id opens no session.
*   **R3-F02 (P1), decision sets.** Each listed request is read with every record joined to it. A record's shape is checked against its
    writers. Codex's notice is a `runtime-fact` cancellation with `server-resolved` and no reply. An adapter decision is an
    `authority-decision`: an acceptance without a code, or a decline or cancellation with one. Anything else is malformed: counted,
    kept, and never a notice. Notices aside, records that are not all one decision make the request `disputed`, in any order. The row
    then has no code, `disputedRequests` counts it, and gap `native-decision-disputed` is raised. `acceptanceClaimed` reports any record
    that says accepted, and raises `native-escalation-accepted` whatever the row's resolution. A decision joins only when its own event
    coordinates agree with its payload and with the request's.
*   **R3-F03 (P1), late decisions after joining.** A decision joined to a later request that is not listed is no longer dropped with
    it. It is kept (`cause: "request-not-listed"`, gap `native-decision-of-unlisted-request`) unless the decision or that request is
    proven unrelated. A contradicted turn never proves anything unrelated. Each record is counted exactly once in `decisionAccount`.
    The 001B-R2 A4 exclusion is kept: a decision answering a request recorded before the window is not this dispatch's, and is counted
    under `beforeWindow`.
*   **R3-F04 (P2), outcomes.** A Codex `steered` or `interrupt-accepted` outcome must name its turn, as its writer always does
    (`turn/steer`'s required reply, and the interrupt's target). `transport-accepted-without-prompt-start` is raised for Codex outcomes
    only, so a Pi prompt (`started`, no turn) gets no Codex gap.
*   **Historical compatibility.** Every check is a writer's contract from before native records existed (`b28292b6f3`, `7d01719597`)
    or a field's absence that older records always had. Older records lack `turnIdLossy` and read as exact. Records without `reply`
    are still decisions. A `requestThreadId`-less record is still `unestablished`. Two cases do read differently. A session whose
    real thread id is outside the coordinate alphabet now reads as `unbound`, since its coordinate is hash-form; real Codex thread ids
    are UUIDs. A session started with an inexact thread or turn id is now refused or unknown instead of trimmed.
*   **Verification.** Astra's reproductions are behavioural tests, committed failing before the fix. A bounded, deterministic property
    test (`tests/review-pilot-001b-invariants.test.ts`) adds the following. Three fixed seeds generate 700 scenarios each over
    bindings, dispatched turns, duplicate and cross-instance requests, decisions of ten kinds (including malformed, notice-coded and
    wrong-source ones), coordinates that agree, contradict or are absent, and window-boundary times. Each scenario is checked for I1, I3, I4 (by
    reversing the decisions' order), I6 and I7 (every tenth store is digested before and after the read). Four exhaustive grids follow.
    Every ordered pair of decision kinds is tried under each binding (300). Every combination of one request's identity coordinates
    is tried (7,776), each this turn's exactly when all agree. Every lone acceptance's coordinates and time are tried (1,944), each
    kept exactly when not proven unrelated. All 672 combinations of an outcome's fields are tried against the writers' table. It is
    evidence over those cases, not a proof. Not explored: unreadable event times, more than two requests or three decisions per
    scenario, other native methods, and legacy-only stores whose attachment stream is missing.
*   **Mutation.** 35 targeted mutants of the R4 mechanisms were run in a disposable checkout. 28 were detected at first; five survivors
    led to controls (a window decision answering a later proven-unrelated request; a decision from the notice's source; an accept with
    a code; request and decision event coordinates compared; the lossy marker compared). The last two compare claim or record
    threads by canonical coordinate instead of by raw identifier. They are **equivalent**: the comparison is reached only with an
    authorised coordinate in the exact alphabet, which the coordinate function maps one-to-one, and a hash-form authorisation is
    unbound before it. The raw comparison is kept because it states I2 directly.


## 001B-R5: exclusions need identity, and every acceptance claim has a witness

Astra's R4 audit (of `dc2b3424f5`, findings R4-1..R4-4) found the R4 account sound as arithmetic: every resolution record is counted
once. It is not semantic conservation. An exclusion could rest on an identifier no writer writes (an empty instance, a padded turn),
or on an earlier request whose own coordinates contradict it. Two decisions that each fit a request could contradict each other. A
writer-invalid acceptance could read as a complete operator decision. R5 states the invariant behind all four, and gives each acceptance
claim its own traceable disposition.

*   **I8, exclusions need identity.** An exclusion must rest on usable, internally consistent identity evidence that is sufficient
    to show the record is irrelevant. Missing, malformed, inexact or contradictory identity can't justify one. A negative relevance
    claim meets the same identity requirements as a positive attribution. An unknown identity is never a known different one.
*   **I3, strengthened: witnesses.** Each acceptance claim (each resolution record that says `accepted`) has a final disposition,
    in `interpretation.acceptanceWitnesses`:
    *   `established`: on a listed request whose resolution is `operator-accepted`;
    *   `disputed`: on a disputed listed request;
    *   `unreadable`: on a listed request whose decision no writer wrote;
    *   `uncertain`: kept on its own in `unmatchedDecisions`, which now carries the same `record`;
    *   `excluded`, with its reason.

    A witness names its record by its event id and its position among the resolution records read. Request ids are not unique
    across records, so they never identify one. `acceptanceAccount` counts the witnesses by disposition. The tests check that these
    counts agree with `decisionAccount`.

Terms, all from the writers (`adapters/codex/develop-adapter.ts` since `b28292b6f3`, `7d01719597`):

*   **Usable identifier.** A non-empty string that `codexExactIdentityV0` keeps exactly. An absent identifier is *unknown*. An empty,
    padded, over-long or marked-lossy one is *unusable*. Neither is a known different identifier.
*   **Internally consistent record.** Its event's session coordinate is the one its session thread gives, and its run coordinate is the
    one its turn gives.
*   **Writer-valid decision.** It has the R4 shapes. Under R5, an acceptance also carries a `scope` its writer can write (`once`,
    `session` or `policy-amendment`), and a `reply`, when present, is `sent` or `not-sent`. A reply can be absent, as on records
    written before replies were kept.
*   **Established exchange.** A request and a decision that are both writer-valid and internally consistent. Each has a usable
    instance and request id, and a turn that is usable or absent (not marked lossy). Every field the writer copies from one parsed
    request into both records is equal, presence included: instance, session thread, request thread and its marker, turn and its
    marker, item, request id, method and kind.

The exclusion reasons, and nothing else:

| Reason | When |
| --- | --- |
| `recorded-before-window` | The record's own time precedes the authorisation. It rests on time, not identity. |
| `proven-unrelated` | A later, writer-valid, internally consistent record with a usable instance other than the authorised one, or with the authorised instance and a usable turn other than a known dispatched turn |
| `earlier-exchange` | It answers a request recorded before the window, and the two make an established exchange (the 001B-R2 A4 policy) |

Under any other condition a claim stays: as `uncertain` with no turn when it cannot join a listed request. Its `cause` is
`exchange-unestablished` when it answers an earlier request, or a later one proven unrelated, without establishing the exchange.
R4's exclusion through a later unrelated request is gone. An established exchange copies the request's instance and turn into the
decision, so that decision proves itself unrelated; the old path only ever excluded decisions that could not.

*   **Mutual consistency (R4-3).** Every two records joined to one request must agree on each identity field both know: turn and
    its marker, session thread, request thread and its marker, item, method, kind, and the event coordinates. Otherwise the request is
    `disputed`, whatever their verdicts and order. A field one record lacks is no conflict on its own.


Where it is kept:

| Invariant | Location (`adapters/develop/native-escalation-evidence.ts` unless named) |
| --- | --- |
| I8 | `usableId` (the writer's `codexExactIdentityV0`); `placementOf` (proof needs a writer-valid, self-consistent record and a usable instance); `keyOfRecord` (joins need usable identifiers); `establishes` (the earlier-exchange exclusion) |
| I3 witnesses | `witness` in the decision loop; the row's witnesses; `acceptanceWitnesses`, `acceptanceAccount`; `record` on `unmatchedDecisions`; the CLI's excluded-acceptance count (`cli/develop-coordination.ts`) |
| R4-3 | `consistent` (item and kind too); `mutuallyInconsistent` over the row's joined records |
| R4-4 | `shapeOf` (`ACCEPTED_SCOPES`, a present reply) |

*   **R4-1 (P1), unusable identity.** A later record proves itself unrelated only if its writer could have written it, its event
    coordinates match its payload, and its instance is usable. A turn proves it only when the turn is also usable. Otherwise it is
    `uncertain-late` and kept. A request without a usable instance has instance `unknown`, not `other`. A turn that is no usable
    identifier is `inexact`. A relevant request with either is counted malformed, since every writer records a usable instance.
    Joins use only usable instance and request ids, so an empty or padded one is `identity-unusable`.
*   **R4-2 (P1), earlier requests.** A request recorded before the window excludes a decision only if the two establish one exchange.
    Otherwise the decision is kept, with cause `exchange-unestablished` and gap `native-decision-exchange-unestablished`. The 001B-R2 A4
    policy is unchanged for established exchanges. Excluded acceptances are counted apart: in `acceptanceAccount.excluded`, by reason
    in the witnesses, and in the CLI ("N acceptance record(s) EXCLUDED (...)"). The later-unrelated-request exclusion could no longer
    exclude anything on its own (see above), so it is removed. A decision it named is kept as `exchange-unestablished`.
*   **R4-3 (P2), mutually contradictory decisions.** A decision joins a request only if their items and kinds also agree. All the records
    joined to one request must agree with each other on every identity field both know, and on their event coordinates. Otherwise the
    request is `disputed`. The same record twice is still one decision, and order changes nothing.
*   **R4-4 (P2), acceptance metadata.** An acceptance is writer-valid only with a scope of `once`, `session` or `policy-amendment` and
    no code. Any present reply must be `sent` or `not-sent`, while a historical record without a reply is still valid. Anything
    else is malformed: on a listed request it is `decision-unreadable`, counted, incomplete, `acceptanceClaimed`, and ACCEPTED in the
    CLI summary.
*   **Historical compatibility.** Each new requirement is a writer contract that dates from `b28292b6f3` (instance, item, kind, scope
    and the copied fields) or `7d01719597` (sources and notices), or it is a field's absence, which stays legitimate (`reply`,
    `requestThreadId`). A historical exchange whose records were both written by those writers is still established. Some records
    now read differently, and each change fails closed:
    *   a record with an empty or padded instance or turn, which no writer writes;
    *   an earlier exchange whose copied fields differ, or whose turn was lossy;
    *   decisions about one request that disagree;
    *   an acceptance whose scope or reply its writer never wrote.

    These are retained, unreadable or disputed, never excluded. No private historical store was replayed.
*   **Oracle and property test.** The R5 oracle (`tests/review-pilot-001b-invariants.test.ts`) reads the written records against the
    writers' contracts, independently of the reader's helpers, and checks every claim by its own witness:
    *   an exclusion's reason must hold for that claim;
    *   an uncertain claim must be the very record kept;
    *   an established claim must be writer-valid and consistent, with a usable instance and request id, and never alongside a
        contradicting established claim on the same row;
    *   a dispute needs a differing record;
    *   an unreadable claim must be invalid;
    *   the counts must agree.

    It also runs over R4's generated domain. A new generator adds the following: empty and padded instances and turns, item
    disagreement, every scope and reply variant, a decision's identity varying field by field from its request, and up to three
    claims per history. Exhaustive grids check exclusion against full identity (1,440), mutual decision identity (81) and
    acceptance metadata (30).

*   **Equivalent mutants (R5).** Each of these survives the tests and is equivalent under the assumption stated. Each guard is kept
    as defence in depth.
    *   **R5-M11:** `establishes` ignores the decision's own coordinates. `establishes` is reached only for a join candidate, and
        `consistent` already requires the decision's session and run coordinates to agree with its payload.
    *   **R5-M15:** `establishes` ignores field presence. Records are JSON, so a present field is never `undefined`, and comparing
        values already tells an absent field from `null`.
    *   **R5-M16:** `establishes` allows an unusable request instance. Requests are indexed only under usable instance and request
        ids, and decisions look up only under usable ones.
    *   **R5-M20:** the mutual check ignores event coordinates. Every joined record has passed `consistent`, so its coordinates
        are derived from its `threadId` and `turnId`. Those are shared identity fields, so a coordinate difference is already
        a payload difference.
    *   **R5-M41:** R4's later-unrelated-request exclusion is restored for late decisions. An established exchange copies the
        request's instance and turn into the decision, which is then proven unrelated by `placementOf` before the path is
        reached.
    *   **Still equivalent from R4:** R4-M09 and R4-M10 (canonical-coordinate thread comparison).
    *   **Still equivalent from R3:** R2-M05′.

## 001B-R6: an exclusion rests on a written, sole, earlier request; a conflict of its own request keeps it

Astra's R5 audit (of `7e3b13ec9c`, findings F01-F04) reproduced two production CLI failures. An earlier request that no writer
could have written still excluded a later acceptance: a request with the wrong source, missing fields, or one appended after the
decision. A late acceptance that conflicted with its own request (same instance and request id, another turn) read as proven
unrelated, and the history read as complete. The audit also found that request ids were validated as if they were turns, and that
the operator could not tell individual claims apart. R6 corrects all four. The witness model is unchanged in shape, with no new
persistence: each witness and kept record gains its place in the read.

### F01 (P1): an earlier request establishes an exchange only if its writer wrote it, it is the only one, and it came first

A request recorded before the window excludes a decision (`earlier-exchange`) only when every one of these holds:

*   **Writer-written request.** Its source is `runtime-fact`. Every field its writer writes is present, with the writer's type: a
    usable instance, a request id in the writer's encoding (F03), `threadId` null or usable, `turnId` null or usable (null only
    with its lossy marker when it carries one), `itemId` null or usable, `nativeMethod` and `approvalKind` strings,
    `proposesBroadening` a boolean. Its event coordinates agree with its payload. The `requestThreadId` rules are R5's.
*   **Writer-written decision.** The R4/R5 shapes, and the same field rules, with `authority-decision` as its source. An acceptance
    is written only on the owned-thread path. So it also needs a usable session thread, no lossy request-thread marker, and a
    request thread, when kept, equal to its session thread.
*   **Established exchange (R5).** The turn is not marked lossy, and every copied field is equal, presence included.
*   **Sole.** It is the only request of its key (usable instance and request id). No request with the same request id has an
    unknown or unusable instance, since that may be this one.
*   **Verified.** Both records are within the verified prefix of their stream.
*   **Order.** The request was appended before the decision, and before the first native record whose time is in or after the
    window.
*   **Time.** The request's time precedes the window and is not after the decision's.

**Chronology.** Append order is trustworthy within a stream: the store appends in write order, under a lock. Across a migration,
the sealed legacy log precedes the attachment stream, because migration seals the legacy log before any attachment record is written.
`found.events` is read in that order, so each record's index in it is its append position. Nothing in the native stream records
the authorisation itself. So no ordering relation can place a record before the window; only a record's time can, and the
`recorded-before-window` exclusion stays time-based (I4: decision order changes nothing). Append order is used where it can only
**remove** certainty:

*   a request appended after any native record whose time is in or after the window has an earlier time that order contradicts;
*   a request appended after its decision cannot have been the decision's request.

In either case the decision is kept as `exchange-unestablished`. Timestamps alone never establish an exchange.

### F02 (P1): a late acceptance that conflicts with its own request is kept

A later decision is excluded as `proven-unrelated` only when:

*   it is writer-written, with every field, as in F01, including the acceptance thread rule;
*   it is self-consistent, with a usable instance (and a usable turn where the turn is the proof), as in R5;
*   **nothing recorded of its own request contradicts it**: no request of the same usable instance and request id that it could not
    answer, and no other decision of that key that names another turn, item, thread, method, kind or session.

Otherwise it is kept as `uncertain-late`, with cause `identity-conflict`. Its gaps are `native-escalation-accepted` and
`native-decision-contradicts-request`, and the history is incomplete. Two records of one request that disagree cannot both be right,
and either may be this dispatch's.

A well-formed, independent record stays excluded: another instance, or another turn of the authorised instance with no record of
the same key on this turn. Records under the same request id on another instance are another request (the key includes the
instance), so they conflict with nothing here. The check runs in both decision orders: the pre-pass collects every decision of a
key, wherever it is in the stream.

### F03 (P2): request ids by the writer's encoding

A request id is `codex-req:<type>:<raw>` followed by `:<sequence>`. Records written before `4328f4b7ee` (16 December 2026) have
no sequence. The RPC client admits:

*   a string id of 1-256 UTF-16 code units, with any content (newlines, controls and bidi included);
*   or a safe integer.

The sequence starts at 1. So a valid encoded id runs to 256 + 26 code units and can contain any character. The 256 limit is now
exported from the client (`CODEX_RPC_STRING_ID_MAX_V0`), and `codexRequestIdIdentityV0` (`adapters/codex/native-approvals.ts`)
accepts exactly these encodings:

*   `codex-req:string:<1-256 units>` or `codex-req:number:<safe integer, canonical, not -0>`;
*   then optionally `:<sequence>`, a positive safe integer with no leading zero.

Any other value without the prefix is held to the exact-identity rule, as before. Turns and instances keep `codexExactIdentityV0`
(at most 256, no controls, unpadded).

**Collision.** An unsequenced `codex-req:string:a:1` and `codex-req:string:a` with sequence 1 encode alike. Both are accepted, and two
such requests under one instance are `ambiguous`, never joined. Join keys are now `JSON.stringify([instance, requestId])`, so an
id containing the old separator joins nothing else.

### F04 (P2): every claim can be found, and the operator sees each one

*   **Occurrence.** Witnesses (`acceptanceWitnesses`) and kept records (`unmatchedDecisions`) carry `occurrence: { stream,
    position }`. `stream` is `legacy` or `attachment`, and `position` is the record's index in that stream's append order. The
    same event id can occur in the sealed legacy log and in the attachment stream. Such a store is not read as complete, but its
    claims are still witnessed, and the occurrence identifies a record where the id cannot. An uncertain witness and its kept record share one occurrence.
*   **The operator's reading** (`endo develop coordination evidence`, on stderr) adds a `[claims]` section whenever there is at least
    one acceptance claim:

    ```
      [claims]     3 acceptance claim(s): 0 established, 1 disputed, 0 unreadable, 1 uncertain, 1 excluded
                   claim 0 at legacy:18 (record endo.event..., request "e"): excluded (earlier-exchange)
                   claim 1 at legacy:20 (record endo.event..., request "s"): disputed, on request 0 (this-turn)
                   claim 3 at legacy:22 (record endo.event..., request "other"): uncertain (identity-unusable, uncertain-late)
                   every claim in full: evidence.nativeEscalation.interpretation.acceptanceWitnesses, in the JSON on stdout
    ```

    Request ids are shown escaped (JSON, with C1 controls, line and paragraph separators and bidi controls as `\u` escapes), so an id
    cannot forge a line. At most 50 claims are listed, followed by a count of the rest. The earlier phrases are unchanged, so
    an added or resolved claim always changes the reading.

### Revised exclusion algorithm

Records are read from the legacy stream and then the attachment stream, each in append order. Each record's index in that sequence
is its append position.

1.  Find `firstInWindow`: the index of the first native request or resolution record whose time is in or after the window.
2.  Index every request by key (usable instance, encoded request id), with its index and whether its writer wrote it (F01). Index
    every decision by key.
3.  Then, for each resolution record in order:
    1.  It is `valid` if its writer could have written it (shape, every field, the acceptance thread rule).
    2.  Its placement: `before-window` by time; `proven-unrelated` if late, `valid`, self-consistent, with a usable instance other
        than the authorised one or a usable turn other than the dispatched one; otherwise `window`, `matching-late`,
        `uncertain-late` or `time-unreadable`.
    3.  On a unique, listed request, it joins that request's row, which decides established, disputed or unreadable. Nothing on a
        row is excluded.
    4.  If it is Codex's notice, it is counted as a notice.
    5.  If it is `before-window`, it is excluded `recorded-before-window`.
    6.  If it is `proven-unrelated` and no request or other decision of its key contradicts it, it is excluded `proven-unrelated`.
        If one does, it is kept, `identity-conflict`, `uncertain-late`.
    7.  If it answers a unique, unlisted request, it is excluded `earlier-exchange` only if that request is `before-window` and
        sole, and the two establish the exchange (F01). Otherwise it is kept, as `exchange-unestablished` when the request is
        before the window or proven unrelated, and as `request-not-listed` when not.
    8.  Otherwise it is kept: `identity-unusable`, `no-request`, `identity-conflict` or `ambiguous`.

Every kept record raises its gaps, and a kept acceptance makes the history incomplete.

### Compatibility

*   **Historical records are still read as before.** Every field F01 requires has been written since `b28292b6f3` (25 November 2026):
    the request's instance, thread, turn, item, request id, method, kind and broadening flag; the decision's copied fields. Fields
    added later stay optional by their absence: `requestThreadId`, `turnIdLossy`, `reply`, and the request-id sequence. So a
    historical exchange written by those writers still establishes, and historical exclusions still hold. No private store was
    replayed.
*   **Records that now read differently:** each fails closed. They are retained, never excluded:
    *   an earlier request with another source, a missing or mistyped field, or one appended after its decision or after a record
        of the window;
    *   an earlier request with a twin of unknown instance;
    *   a late decision that conflicts with its own request;
    *   a late acceptance whose request thread is not its session thread.

    One change goes the other way. A request id over 256 characters, or with a newline or bidi character in its raw part, was
    unusable before. If the writer encoded it, it now joins its records, and such an exchange is read like any other.
*   **Type additions:** `occurrence` on witnesses and kept records (`EndoNativeRecordOccurrenceV0`), and `stream` and `position` on
    the read stream's events. `CODEX_RPC_STRING_ID_MAX_V0` and `codexRequestIdIdentityV0` are exported. Nothing is persisted
    differently.
*   **Earlier test expectations that changed** (all disclosed in the commits):
    *   R5's five-claim history now appends its earlier request first. Its expectations are unchanged: as first written, the
        earlier request was appended after a request of the window, which F01's order rule now refuses.
    *   The R4 property test's `normal()` comparison of two reads strips `occurrence`. Records are written in different orders, so
        positions legitimately differ.
    *   The R5 exclusion grid writes all its requests before its decisions.
    *   The oracle is strengthened (below).
*   **One expectation of Astra's that R6 does not meet.** Astra's extra BOUND probe expected a late acceptance on turn `u` to be
    excluded. That acceptance shares its key (`a`, `r`) with three decisions on turn `t` in the window. Under F02 it conflicts
    with its own request's records, so it is kept `identity-conflict` and the history is incomplete. This follows the
    assignment's F02 rule. Its test (`R6 F02`, "Astra's stricter probes") asserts the retention.

### Oracle and property coverage

The oracle in `tests/review-pilot-001b-invariants.test.ts` is rewritten for R6, independently of the reader's helpers:

*   it has its own usable-identifier and request-id grammars;
*   `fieldsWritten` covers both records, including the acceptance thread rule;
*   `earlierExchange` checks source, fields, sole and twin, time, order before the decision and before the first in-window record,
    lossy turn, and copied fields;
*   `provenUnrelated` includes the F02 same-request conflict check.

`checkWitnesses` now also:

*   binds each witness's record id to the id written at its position, and its occurrence to that position;
*   requires distinct occurrences;
*   matches each uncertain witness to exactly one kept record with the same occurrence;
*   binds rows by instance and attribution, and requires the uncertain count to equal the kept acceptances.

The R6 property test generates histories over these varying dimensions:

*   shuffled append orders;
*   flaws of source, fields and type;
*   twins;
*   writer-encoded request ids.

That is 1,500 cases on three seeds. Over them, the earlier request was rejected 117 times for its fields, 116 for chronology, 52 for
order, 20 for uniqueness and 9 for its source. 22 conflicts were kept.

Three exhaustive grids add:

*   96 exchange cases (variant × first record × interposed record × twin);
*   20 conflict cases (10 companions × 2 orders);
*   63 request ids, through the real parser.

The R4 and R5 property suites and grids still run, with the new binding. Non-vacuity is asserted, and `ENDO_R6_STATS` writes the
statistics.

### Mutations

These ran in disposable detached checkouts outside `/tmp`, at `a408dbcc30`, and the checkouts were removed afterwards. Each
mutant was applied, run and restored.

**R6, 43 new mutants**, aimed at each corrected property:
*   **F01:** the earlier request's source and fields; the request's source; the broadening flag; the item, thread, method and kind
    fields; append order; chronology (from the window's start, and none); the time comparison; twins of unknown instance; other
    requests of the key; verification; the decision's fields.
*   **F02:** the conflict check (removed, or only for requests, or only for decisions, or including the record itself); a conflicting
    decision excluded anyway; the acceptance thread rule (removed, lossy marker, differing thread); late request ids unchecked.
*   **F03:** join keys and proofs by the exact-identity rule; the raw limit one short, one long, and zero; sequence 0; leading zeros;
    `-0`; unsafe integers; sequenced and unsequenced ids refused; keys by concatenation.
*   **F04:** occurrence position and stream; a row witness's occurrence; the CLI section, its list, escaping, counts and reasons.

**Results.**
*   **36 detected** at `a408dbcc30`.
*   **Three survivors were not equivalent**, and are detected by the controls in `2b04a6b12e`:
    *   **R6-M05:** a record's thread field not required. The acceptance thread rule had hidden it, so a refusal is the control.
    *   **R6-M13:** verification not required.
    *   **R6-M35:** join keys by concatenation.
*   **Four are equivalent**, each guard kept as defence in depth:
    *   **R6-M07** (append order before the decision): a decision that reaches the exchange check has a time in or after the window
        (it is not before it, and stored times are validated ISO-8601 UTC, so finite). `firstInWindow` is therefore at or before
        its position, and `q.index < firstInWindow` implies `q.index < d.index`.
    *   **R6-M09** (request time not after the decision's): the request's time is before the window and the decision's is not.
    *   **R6-M18** (the conflict check includes the record itself): a record never contradicts itself.
    *   **R6-M21** (an acceptance may carry a lossy request thread): a lossy request thread is null, and never equals the usable
        session thread an acceptance must have.

**Earlier sets, re-run at `a408dbcc30`.** A mutant whose line R6 rewrote is re-aimed (⁗) at the R6 code.
*   **R5 (48):** 33 detected.
    *   **R5-M01** (a raw instance as proof) and **R5-M04** (contradicted coordinates as proof) are now equivalent: proof needs a
        writer-written record, and `fieldsWritten` requires a usable instance and agreeing coordinates.
    *   **13 re-aimed (⁗):** 8 detected. **R5-M11⁗, M15⁗ and M16⁗** stay equivalent, for R5's reasons. **R4-M16⁗ and
        R5-M41⁗** (a later request excluding) are now equivalent by chronology: a later request is itself a record at or after
        the window, so `q.index < firstInWindow` refuses it.
*   **R4 (35):** 25 detected. **R4-M09 and M10** stay equivalent. **R4-M15** (a contradicted turn proving unrelated) is now
    equivalent: `knownTurnOf` is reached only after writer validity, which requires an agreeing run coordinate and a null or
    usable turn. The 7 that no longer apply have re-aimed forms (′ in the R5 set, and ⁗).
*   **The R4-era re-aimed set (27):** 22 detected; its 5 rewritten ones (‴) are all detected.
*   **001B-R3:** 11/11 applied detected. **001B-R2:** 9/9 applied detected.
*   **R3's re-aimed set:** 5 detected. **R2-M05′ stays equivalent.** F02-M03′ is re-aimed (⁗) and detected.
*   **001B-R:** 18/18 applied detected. **#232's original set:** 7/7. **#231's set:** 11/11.

## 001B-R7: the reader follows the ratified semantic contract

Astra froze an independent acceptance instrument for the native evidence reader. Its parts are a ratified semantic contract
(ENDOPHASIA-EPISTEMIC-001B 1.0, with a later adjudication about acceptances that carry no turn), a corpus of literal histories, a
reference evaluator, a bridge that writes each history through the real store and calls this reader, and a frozen acceptance gate.
The R6 reader failed that gate. Read through the real store, it established claims and excluded claims that the contract does not
support, it kept recording a refusal as the outcome of a contested request, and it gave an unresolved claim its row's decision
attribution. R7 does not add more exceptions. It replaces the reader's interpretation with the contract's five stages, held apart,
and makes rows, witnesses, exclusions and unmatched decisions projections of one assessment of each record.

### The five stages

`adapters/develop/native-escalation-assessment.ts` assesses every native approval record in the stream that was read. It does not
read a store, choose a row or confer authority.

| Stage | Decides | Never decides |
| :-- | :-- | :-- |
| Provenance | Whether a record lies in its stream's verified prefix. Whether the read covered every stream it needed (`complete` only when the stream is `read`). | Whether the record is well formed. |
| Validity | Whether a Codex writer of that kind could have recorded it, field by field and on its own (writer shape). A record is valid when it is verified, writer-shaped and has its own usable event id and time. | Anything about its neighbours. |
| Consistency | Its support: every record that a known instance or request id cannot tell apart from it. An unusable instance or id tells nothing apart. Within the support it records identity conflicts, incomplete copies, outcome conflicts (Codex's notices included), loss markers, session conflicts, ambiguity and damaged neighbours. When none of those applies, it records append order, recorded time and the window boundary. | Which record is right. |
| Justification | Positive evidence. One request in scope establishes a decision. Otherwise only a named ground excludes it: recorded before the window, an earlier exchange, or proven unrelated. | That missing proof of one conclusion is proof of another. |
| Disposition | Codex's notice, excluded (with every ground that holds), established, or unresolved. Unresolved is `disputed` when there is a conflict, `unreadable` when the record is damaged and `uncertain` otherwise, in that priority. | Authority. |

A definitive conclusion, established or excluded, needs all five stages. Any reason from the consistency stage blocks both. A
null-turn acceptance of the old shape is `writer-undated` and is never definitive, because the store does not record which writer
revision wrote it (the adjudication). Order is evidence, and it only contradicts:

*   A request must be appended before every resolution of it, within a stream or from the sealed legacy log into the attachment
    stream.
*   A request's recorded time must not follow a resolution's.
*   A record dated before the window must have been appended before every record dated in or after it.

### The reader, as projections

*   **Rows.** A listed request's row is `disputed` when any of its records' assessments is disputed. It is `decision-unreadable`
    when a decision on it fails the validity stage, and `uncertain` (new) when its records agree but some stage leaves them
    unresolved. Only otherwise is it the settled decision. Validity is no longer folded into consistency. Before R7, a valid refusal
    beside a wrong-source copy of itself was disputed; it is now unreadable. The reader's own looser per-record shape check is
    gone, and with it the generic `session` and `policy-amendment` acceptance scopes, which no Codex writer records.
*   **Contested refusals.** A refusal in a contested or unresolved group is a recorded claim, never the settled outcome. This is the
    R6 `late` case: a refusal, then a conflicting late acceptance of the same request, used to read as `policy-refused`.
*   **Witnesses.** Only an established claim carries a decision attribution. An unresolved one carries `none`, with its reasons and
    its local associations (requests matching it on every copied field, both valid) listed separately. A claim kept off a row has
    the contract's label (disputed, unreadable or uncertain). Before R7 every such claim was uncertain.
*   **Exclusions.** A decision is excluded only as the assessment says. Take a decision with no request whose time or identity
    alone would once have excluded it. If a stage does not allow that, it is kept with cause `exclusion-unsupported` (relevance
    `before-window`, or `uncertain-late` for a later one), or `identity-conflict` where a record of its request conflicts with it.
    The cause raises `native-decision-exclusion-unsupported`.
*   **Completeness.** `unresolvedDecisions` counts decisions that their stages leave unresolved, and an unsettled row raises
    `native-decision-unsettled`. The CLI shows each claim's reasons and matching requests, and counts unresolved decision records on
    the `HISTORY INCOMPLETE` line.
*   **Shared definitions.** `CODEX_NATIVE_APPROVAL_METHOD_KINDS_V0` is the parser's method table, shared and checked against the
    parser. `codexRequestIdIdentityV0` takes `{sequenced: false}` for the encoding used before per-connection sequences.

### Changed earlier expectations

Every change is marked `001B-R7` in the tests. Each one follows from the contract, not from convenience:

*   A notice beside a refusal or an acceptance of the same request is an outcome conflict, so the row is disputed (R-F02, the R4
    pair grid).
*   An acceptance's only Codex scope is `once`; `session` and `policy-amendment` are unreadable (the R4-4 control and grid). An
    acceptance marked turn-lossy, or with a null turn in the current shape, is no record its writer writes (the R4-M31 control,
    the R2-4 late case and the R4-3 grid). In the R4-3 grid, acceptances that name a turn their request is silent on are now an
    incomplete copy, which is uncertain: at R5 a silent field was taken to agree with anything.
*   A lossy request's refusal is uncertain, not `policy-refused` (R2-1 padded thread, through the real adapter).
*   A refusal of the same exchange contests a later acceptance, and a request appended after its resolution contradicts the writer's
    order (the R6 F02 control and grid).
*   A record dated before the window and appended after a record of the window loses temporal support. The five-claim history and
    the R2-3 control were reordered so they keep their purpose. Order invariance (I4) is now asserted only where order is not
    evidence; elsewhere both orders are checked against the oracle.
*   An unusable request id contests every request of its instance, so the F03 grid writes each refused id in a store of its own.
*   The shared synthetic request fixture said `approvalKind: "command"`, which no writer writes. In `3fbcc04dad` it became
    `command-execution`, the parser's kind for that method, and every earlier test passed with it.

### Oracle

The invariant suite now restates the contract from its text (`r7Assess`, which shares no code with the reader) for the records
these tests write. It checks every generated claim's disposition exactly: the established request, the decision attribution, the
exclusion ground, and an unresolved claim's row or kept entry. It also checks every row's attribution. All three generated domains
(2,100, 1,800 and 1,500 histories), the grids, and a new before-window grid agree with it. The writer predicates the oracle shares
with R4 to R6 (`writerValid`, `provenUnrelated`) were corrected in the same way as the expectations above.

### Verification

*   **Tests first.** `3fbcc04dad` added the R7 tests before the fix. At the R6 reader, 29 of its 32 tests failed: 19 behaviourally
    and 10 only for the new `reasons` field. Every earlier test passed.
*   **Acceptance instrument.** The frozen candidate runner, unchanged and with its seal verified before and after, passes on this
    revision: every claim aligned with the reference label, no retained-label difference, and no history blocked. As its own
    output says, that establishes readiness for independent review, not engineering acceptance.
*   **Suites.** Focused, related and full runs, typecheck, lint at its baseline, the hidden-character scan and `git diff --check`.

### Mutations

These ran in disposable detached worktrees outside `/tmp`, one per mutant, and each worktree was removed afterwards. None ran in
the implementation worktree. Each mutant had to pass the typecheck, then the 001B, invariants and coordination CLI suites.

**R7, 28 new mutants**, one for each rule of the stages:
*   **Provenance and validity:** coverage, the verified prefix, writer shape, the scope rule, the null-turn shape and its
    unsequenced id, and the unique slot and event id.
*   **Consistency:** each reason (writer-undated, ambiguity, identity conflict, incomplete copy, outcome conflict, notices in
    the outcome, loss markers, session conflict), the unusable-identity wildcard, and the three order reasons, including the
    legacy-before-attachment order.
*   **Justification:** the request in scope, the earlier-exchange condition, the local null turn as unrelated, and proofs given
    despite reasons.
*   **Projection:** unreadable read as uncertain, a row settling an unresolved group, a row's dispute, a decision attribution on
    an unresolved claim, and the method table drifting from the parser's.

**Results.** The first run, four at a time, reported all 28 killed. Four of those kills were only the I1/I2 grid's 30-second
timeout under the parallel load. Run one at a time, R7-M04, M17, M19 and M27 survived; every other mutant fails at least one
assertion. The controls in `115bf9f1b0` kill all four:
*   **R7-M17:** a null-turn acceptance of the old shape whose request id carries a sequence. Through the reader, it is unreadable.
*   **R7-M04, M27 and M19:** each is masked through the reader by another stage. The store refuses a second record of an event
    id in one stream. A duplicate across streams, or an unverified record, makes the read incomplete. Only a record's first
    exclusion ground is counted, and `recorded-before-window` comes first. They are killed on the exported assessment, called
    directly.

No mutant is left as equivalent. The earlier rounds' mutation sets were not re-run. R7 replaced the reader code most of them
targeted (the per-record shape check, the pairwise contradiction helpers and the placement-based exclusions), so they would have to
be re-aimed first.

### Limitations

*   The store records no clock provenance, so the reader assumes the records' times are comparable. The contract's
    `incomparable-clock` reason is never raised here.
*   The legacy log is taken as sealed at the migration, so it precedes the attachment stream. Nothing else orders the two streams.
*   The assessment's `invalid-context` covers only the authorised instance and the window. The authorisation and the dispatched
    turn are verified upstream, from the recorded transport outcome, and the assessment does not re-verify them.
*   No writer revision is recorded, so every shape-valid null-turn acceptance is `writer-undated` and unresolved, even when its
    writer could in fact be dated. The acceptance instrument's controls for dated writers cannot be written through the real store
    for the same reason.
*   A claim kept off a row is labelled by the contract's priority. The gate accepts any unresolved label, and here every label
    matches the reference.
*   The I1/I2 grid takes about 13 s alone, against 11 s at R6 (the assessment weighs every pair of records). Under heavy
    parallel load it can exceed its 30-second timeout; that is time, not a failed assertion.
*   Nothing here is a live observation. Both live experiments remain blocked.

### R7 audit requirements

1.  Rerun the frozen candidate runner on the pushed revision, with the seal checked before and after, and confirm that no frozen
    file changed.
2.  Read `native-escalation-assessment.ts` against the contract stage by stage. Confirm that no conclusion is reached before every
    stage has run, and that the reader projects the assessment without overriding it.
3.  Check the changed earlier expectations above against the contract, one by one.
4.  Confirm that the oracle (`r7Assess`) is an independent restatement, not a copy of the reader.
5.  Rerun the mutations, and judge the survivors and their stated assumptions.
6.  Check the CLI wording for an unresolved claim: no decision attribution, and no refusal shown as a settled outcome.

## 001B-R8: Astra's R7 acceptance audit

Astra's R7 audit found two P1 defects and one P2 defect. Each let the reader reach a conclusion that one stage of the ratified
contract does not allow. The five-stage design and the ratified contract are unchanged, with no new exclusion and no second
interpretation layer: each fix makes one existing rule hold everywhere it was meant to.

### R7-1 (P1): one opaque identity rule

The validity stage rejected an identifier holding a lone surrogate, but the request-id and overlap checks used
`codexExactIdentityV0`, which accepted one. A malformed record therefore failed validity yet still joined, or else could not be told
apart. An earlier exchange with a malformed companion request was excluded, and a malformed pair in the window was established.

`codexExactIdentityV0` now requires well-formed UTF-16. Validity, overlap, request ids outside the RPC encoding and the reader's
join keys (`usableId`, `keyOfRecord`) all go through it, so the rule is the same wherever an identity is validated, joined on or
compared. Eligibility to establish and relevance to consistency stay apart:
*   A malformed record establishes nothing.
*   An unusable identity tells nothing apart, so the record stays in the support of every record it may be, where it blocks
    exclusion as `writer-shape` and `ambiguous-request`.

Inside `codex-req:string:` the body is the client's own id, and a lone surrogate there is still the id it sent. Supplementary
characters are well formed. An unrelated record with a usable, different id still does not overlap. The assessment's own
`wellFormed` helper is removed, now that the shared rule covers it.

### R7-2 (P1): the authorised session is validated before it is used

The assessment took the authorised thread as a given and checked only the instance and the window. A session key outside the session
grammar (a foreign persistent key, an empty launch suffix) still supported exclusions and establishments, at the reader and on the
direct path.

The assessment context now carries the session itself (`session: {source, sessionKey} | null`), not a thread derived from it. A new
export, `endoCodexAuthorisedSessionV0`, reads it as the contract does:
*   **`valid`:** the source is `codex-live`, and the key is kept exactly at 512 units and is either a persistent coordinate
    (`codex-live:persistent:endo.session.codex.<1-200 of [A-Za-z0-9._-]>`) or a launch key (`codex-live:launch:<any>`).
*   **`thread`:** the raw thread a persistent coordinate names exactly. It is null for a launch key and for a hash-form coordinate.

Only a valid session is a reference. An invalid one gives `invalid-context` to every record, so nothing is established or
excluded, and the transport outcome's turn is no turn of this dispatch's. Whether a record names another session is still read from
`thread`, as the contract reads it, whatever `valid` says. The dispatched turn must also be kept exactly (256 units).

The reader calls the same function, so the two cannot disagree:
*   Ownership comes only from a valid session's thread. Under an invalid session every request is `unbound`.
*   Under an invalid session no late request is bound to the dispatched turn, and none is placed by it.

A valid session that names no thread (a launch key, a hash-form coordinate) still supports conclusions, at session level.

There is one assessment entry point, the reader. Its only production caller is `readEndoAdapterDispatchEvidenceV0`, which passes
the authorisation's own source and key. It passes the outcome's turn only when the transport is recorded, accepted and bound to
that authorisation.

### R7-3 (P2): the words agree with the assessment

`endo assign evidence` said "REPLY NOT SENT (the decision was made, Codex was not told)" for every row whose reply field was
`not-sent`. That included disputed, uncertain and unreadable rows, where no decision is established.

The reader now exports `ENDO_NATIVE_SETTLED_RESOLUTIONS_V0`: `operator-accepted`, `policy-refused`, `operator-declined`,
`declined-other` and `cancelled`. The CLI keeps the old words for a settled row. For any other row it says "N request(s) whose
decision is UNSETTLED record a reply not sent (a recorded field: no decision is established)". The three cases the CLI now keeps
apart:
*   **A recorded claim:** a field of a record.
*   **A disputed decision:** an unresolved row, with every claim kept and said.
*   **A supported resolution:** a settled row.

The structured gap `native-escalation-reply-not-sent` is unchanged.

### Oracle

Astra corrupted witnesses the reader had produced correctly. The R7 oracle accepted a made-up reason, an erased conflict, a
fabricated association, and a cause on a kept record that it never checked. The oracle now checks each witness's meaning:
*   **Reasons:** exactly the contract's, all of them and no others.
*   **Associations:** exactly the requests of its support that match it in every copied field, both records valid, each at its own
    place.
*   **Kept causes:** each kept record's cause must be true of its records, restated by meaning without the reader's classification
    (`r8CauseHolds`):
    *   `identity-unusable`: the record has no usable key.
    *   `no-request`: it has no request of its key.
    *   `exclusion-unsupported`: it has none either, and its time alone lies outside the window.
    *   `ambiguous`: it has more than one request of its key.
    *   `identity-conflict`: it has requests of its key that do not join it, or a record it cannot be told apart from differs from it.
    *   `request-not-listed` and `exchange-unestablished`: it has a request of its key that no row lists.

Each of Astra's corruptions is a test that must be rejected, with its uncorrupted reading accepted: fake, swap, made-up reason, an
added reason, erased conflict, fabricated and removed associations, an association on an unresolved claim, false proof, wrong owner,
a balanced unsupported exclusion, and five fabricated causes. A malformed companion request is disputed, and the oracle agrees. A
null-turn exchange whose sequenced RPC string id has a body over 256 units is unreadable, and the oracle now agrees: its unsequenced
id holds the RPC string body to 256 units.

Strengthening the oracle found two errors in it, both now corrected:
*   It took a missing thread for another session.
*   Its first `identity-conflict` rule was too narrow.

With these corrections, the generated domains agree with R7 production on every reason, association and cause. That agreement was
checked before any production change.

The oracle's identifiers are now well-formed UTF-16. Its `r8ContextValid` gives `invalid-context` under an invalid session and no
dispatched turn. Two new exhaustive grids restate R7-1 (five malformed or supplementary ids, in four placements) and R7-2 (six
placements under an invalid session).

**Fixture change, disclosed.** The generated domains' `auth: "none"` was a null session. Under R7-2 that is an invalid context, so
it is now a valid launch key, a session naming no thread, which is what those tests meant. At R7 this change is behaviour-neutral
(the R7 assessment did not check the session), and the R4, R5 and R6 domains pass unchanged at `ae148beece` with it. A fourth value,
`invalid`, is used only by the R8 grid.

### Tests first

`1b70005b22` added the tests and the oracle changes before any production change. At `ae148beece` 30 tests fail:
*   **16 behavioural:** R7-1 4, R7-2 6, R7-3 3, and 3 oracle tests (the R7-1 and R7-2 grids, and a malformed companion request).
*   **14 on the new interface only:** the context's `session` and `endoCodexAuthorisedSessionV0`, in 11 new direct tests and 3
    existing ones.

Every other test passes.

One fixture error was found after that commit, and is disclosed in `9301ec0d0e`. `r8Accept` applied its overrides before
`nativeResolution` set the scope to `once`, so the "scope no writer writes" case did not write that scope. Overrides now apply last.
The corrected test fails at `ae148beece` on the operator's words and passes at the fix.

The direct-assessment tests now pass the session (the bound persistent key by default) where they passed the thread. No expectation
of an earlier round changed.

### Verification

*   **Astra's independent differential domain, replayed privately against the candidate:**
    *   Every history and every acceptance claim aligned with the frozen reference: at every stage, on the partial-prefix
        assessment, in the projection and claim by claim.
    *   Every unsupported exclusion and unsupported establishment R7 reached is now unresolved, with the reference's reasons. It is
        disputed where a malformed companion request contests the claim (`writer-shape`, `ambiguous-request`, `identity-conflict`),
        and unreadable where the exchange itself carries a malformed id (`writer-shape`). Under an invalid session key it is
        uncertain (`invalid-context`). Every claim whose R7 label differed from the reference
        now matches too.
    *   The probe needed one adaptation, for the changed interface: its direct-assessment context passes the authorised session
        where it passed the derived thread.
    *   The domain's size, its case groups and the replay outputs stay in the private audit package and the private replay.
*   **Astra's CLI cases, through the production CLI:** all aligned with the reference. "The decision was made" appears only for
    the established not-sent case. Her earlier CLI probes and regression checks pass.
*   **Astra's oracle probe:** every corruption is rejected for its own reason. The malformed-companion and long sequenced-id cases
    are accepted, and both readings are right.
*   **The frozen candidate runner:** run on the final revision, with the seal checked before and after (see the PR body).
*   **Suites at `fb4f4af860`:**
    *   Focused (001B, invariants, PTY, coordination CLI): 284/284.
    *   Related (12 files): 278/278.
    *   Full `npm test`, default `TMPDIR`: 371 files passed, 10 skipped; 8,929 tests passed, 208 skipped, 0 failed.
    *   Typecheck clean. Biome at its baseline (3 warnings, 19 infos). Hidden-character scan clean.

### Mutations

24 targeted mutants, one for each rule R8 corrected or added. Each ran on its own, in a disposable copy outside `/tmp` that was
removed afterwards, against the 001B and invariants suites:
*   **Identity:** P01, a lone surrogate admitted.
*   **Session and context:**
    *   P02: the session not part of context validity.
    *   P03, P04: the dispatched turn under an invalid session, and not kept exactly.
    *   P05-P10: no grammar, an unbounded coordinate, an empty launch suffix, any persistent key, no source check, a key not kept
        exactly.
    *   P11: session-conflict read only under a valid session.
*   **Reader:** P12 and P13, ownership and late binding under an invalid session. P14, the reader passing a session of its own.
*   **CLI and the settled set:** P15-P19, every not-sent reply called a decision made, the unsettled words dropped, disputed,
    uncertain or unreadable counted settled, an established acceptance not settled.
*   **Oracle:** O01-O05, reasons, associations or kept causes ignored, a lone surrogate admitted, every session taken as valid.

**Results.** 20 were killed. P04, P11, P12 and P13 survived, and the controls in `fb4f4af860` kill all four:
*   **P04:** the transport outcome's own check masks it through the reader, so it is checked on the assessment.
*   **P11:** the contract reads the bound thread from the key alone.
*   **P12, P13:** the R7-2 tests used keys that name no thread. The new controls read a session whose key names the fake thread and
    whose source is not Codex's live source.

No mutant is left as equivalent. The R7 set was not re-run as a whole.

### Correction to R7's mutation account

R7's section above says R7-M04 (no `metadata-or-provenance` reason) is masked through the reader because "a duplicate across
streams ... makes the read incomplete". That generalised from conflicting duplicates and is wrong. Astra showed it: the same
acceptance, with the same id and data, on each side of a migration leaves the stream `read`. M04 then establishes both copies.
R8 adds that path through the reader as a test: both copies are unreadable, and neither is established. Re-run against R7-M04 on
its own, that test fails, so R7-M04 is killed through the reader as well as directly. The R7 text is left as written, and this
corrects it.

### Limitations

*   R7's limitation on `invalid-context` is superseded. The assessment now validates the authorised session as well as the instance
    and the window, and takes the dispatched turn only under a valid session. It still trusts the caller to pass the turn only from
    a recorded transport outcome, bound to that authorisation; the reader's one production caller does so.
*   The R8 grids are bounded. The identity grid covers five ids in four placements, and the session grid six placements under one
    invalid key. Astra's independent domain is the wider check.
*   The replay used Astra's probe with one adaptation, the context's session. Its other simplifications are hers, unchanged.
*   The other R7 limitations stand: no clock provenance, the legacy log taken as sealed at migration, no writer revision for
    null-turn acceptances, the I1/I2 grid's time under load, and no live observation. Both live experiments remain blocked.

### R8 audit requirements

1.  Rerun the frozen candidate runner on the pushed revision, with the seal checked before and after.
2.  Check that `codexExactIdentityV0` is the one rule for every opaque identity the assessment and the reader validate, join or
    compare, and that the RPC string body is unchanged.
3.  Read `endoCodexAuthorisedSessionV0` against the contract's session grammar and bound thread, and check that the reader takes
    ownership and the dispatched turn only from a valid session.
4.  Check the CLI's not-sent wording against each row resolution.
5.  Replay the independent domain and the CLI cases, and judge the probe adaptation.
6.  Rerun the R8 mutants, and judge the controls for P04, P11, P12 and P13.

### Disclosure: private audit details in the first R8 revision

As first pushed, at `a2adcd1b20`, this section published details of Astra's private R7 audit package that belong there and not here:
*   the size of her independent differential domain;
*   the number of R7's unsupported exclusions, unsupported establishments and retained-label differences in it;
*   the labels of its case groups;
*   her probe's internal field names and fixed context values;
*   her regression suites' names and test counts.

This revision removes them and keeps each technical statement in general terms, with the contract reasons it rests on. `a2adcd1b20` was not rewritten, so the earlier
text remains in this branch's Git history, and in any clone, fetch or review of that revision.

Elsewhere on the branch, these remain and are not rewritten:
*   **Test titles** name the scenario each test restates from Astra's reproductions, as they have since 001B-R2.
*   **`1b70005b22`'s message** names two oracle probe cases.
*   **`a2adcd1b20`'s message** says the replay summary held no private data. That was not accurate.

**Assessment.** No genuinely sensitive evidence was exposed. What was published:
*   aggregate figures;
*   group labels;
*   names of internal fields and suites.

None of it is a history, payload, seed, generator, expected label, receipt, hash or path. Nothing of the frozen acceptance
instrument (its corpus, figures, receipts or seal), the adjudication, or the package locations was published.

The labels do show how the independent domain is partitioned around malformed identities and invalid session keys. That slightly
weakens the domain as an unseen check for those regions. The public findings and tests already describe the same regions, and the
frozen instrument is unaffected.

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
