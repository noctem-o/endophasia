# Changelog

## Unreleased

### Added
- **REVIEW-PILOT-001A: controller-observed reviewer evidence** (stacked on ENDOPHASIA-DISPATCH-001, #228). A governed `dispatch`
  from a Pi or Codex terminal now records, once each and bound to its authorisation, what Git showed of the authorised worktree
  after commitment (`pre-transport`) and after the harness write (`post-transport`); `endo assign observe --attempt <id>` records
  it once more after the run, at the operator's command. `endo assign evidence --attempt <id>` reads declared intent, controller
  observations, enforcement (always `not-established`: no write boundary is observed for either harness), the harness's own sandbox
  report, advisory reviews and the task's status apart, with gaps and what is not established. `endo review record --attempt`
  references the dispatch's observations when they are bound to its authorisation and name the reviewed candidate. Records live in
  `develop/adapter-observations/`; no existing record changed. After an independent audit: writes are no longer hidden by a submodule,
  hidden index entries or a truncated list, a branch switch is a change, a write after the send is seen when pre-transport is unusable,
  records are checked against the assignment's fixed fields, conflicting transport records read as damaged, and a revoked assignment
  aborts before any Git read, whose wait is bounded by the authority window. After a second-pass audit (R2), one binding check is
  shared by the dispatcher, `endo assign observe`, the reading and `endo review record --attempt`. A review now references only fully
  verified records (target commit/tree/repository, declared access and the authorisation's assignment, project and worktree included).
  A sibling's evidence stays usable after its worktree is unregistered, labelled `repository-unverified` with the gap
  `repository-identity-unavailable` rather than `mismatch`. An abort record naming another assignment reads as damaged.
  [Design](docs/designs/review-pilot-001a-reviewer-evidence.md).
- **REVIEW-PILOT-001B: a reviewer session that can never escalate** (stacked on REVIEW-PILOT-001A, #231). `endo codex session
  --reviewer --sandbox read-only` starts a Codex session that refuses every native escalation request (command, file change,
  permissions, user input, MCP elicitation, legacy approvals, tool calls, unknown methods) for its whole life, before anything is
  queued or any operator is asked; the mode is fixed when the adapter is built and survives disconnects and instance rotation. A
  read-only assignment on Codex is now dispatched only from such a session (`native-escalation-open` otherwise), checked when
  planning, after approval and immediately before the send. This is a fail-closed tightening of #228: read-only Codex work can no
  longer be sent from an ordinary session. After the pre-transport Git read, the task and its prerequisites are checked again
  (`task-changed`, `prerequisites-changed`). A cut-short Git read is now stopped, not just abandoned: the runner kills and reaps its
  child, and each observation records `git: settled | stopped-and-reaped | not-confirmed | not-run`. Observation records name the
  basis of the harness's sandbox report (`codex-thread-start`: Codex's thread-start policy, re-read, never a fresh reading) and the
  session's escalation mode. `endo assign evidence` lists the native requests in the dispatch's window with their resolution,
  attribution and reply delivery, and says that a refusal does not show nothing was written.
  [Design](docs/designs/review-pilot-001b-reviewer-authority.md).
  **001B-R (audit remediation, with #231 merged in):** the native evidence requires the reviewer's own stream in a migrated store
  and says why a stream is incomplete, absent or unverified; a request is this turn's only when it names the recorded outcome's turn,
  the authorised instance and the session's own thread, and a reused request ID shares no resolution; requests on the turn after a
  manual after-run observation are still listed. After the pre-transport Git read the dispatcher also checks the worktree's identity,
  write overlaps, the target candidate and the read-only report (`worktree-changed`, `write-overlap`, `target-changed`,
  `access-changed`), with the commitment's own rules; the Git stop grace now fits inside the authority budget and is not spent on a
  non-cancellable observer. A reviewer workbench is Strict (`--mode everyday|protected` refused, `control` refused). Unsent replies,
  unconfirmed Git stops, and requests on a dead connection or cancelled by a disconnect are recorded and printed.
  **001B-R2 (Astra's acceptance audit):** every native request records the thread it named itself, so a threadless permissions or
  unsupported request is never read as this turn's, and older records are `unestablished`; an outcome supplies a turn only when it
  matches its authorisation's harness, source, session and instance and is self-consistent; late requests are counted and printed by
  attribution; malformed native records and decisions with no request make the history `incomplete` (gaps, CLI HISTORY INCOMPLETE);
  an incomplete clean-looking checkout is inconclusive (`pre-transport-candidate-inconclusive`), not a mismatch.
  **001B-R3 (Astra's R2 acceptance audit):** a request's thread is owned only when it, its record and its event agree with the
  authorised session (else `contradicted` or `unbound`), and lossy thread identifiers are never identities; an accepted outcome must
  match its writer's contract (Codex: prompt start, steer or interrupt, no receipt; no reason), and only a prompt start names the turn;
  decisions join only a consistent request, and a missing resolution is unreadable, not cancelled; a late decision on the authorised
  instance is kept as uncertain when it cannot be proven unrelated.
  **001B-R4 (Astra's R3 acceptance audit):** seven evidence invariants are stated and tested together (a bounded deterministic property
  test over fixed seeds, and exhaustive grids); raw thread and turn identifiers are compared exactly, a hash-form authorised coordinate
  owns nothing, and an event coordinate that contradicts its record makes the request session-level and the history incomplete;
  inexact turn and thread ids from Codex are never identities; every decision about a request is read, and differing ones are
  `disputed` in any order, with any acceptance said; notice-coded records that are not Codex's notice are malformed; a decision whose
  request is not listed is kept unless proven unrelated, and every resolution record is accounted for once; Codex steers and interrupts
  must name their turn, and the non-start gap is Codex's only.
  **001B-R5 (Astra's R4 acceptance audit):** exclusions need identity (I8). A late record proves itself unrelated only if it is
  writer-valid and self-consistent and has a usable instance (and a usable turn where the turn is the proof). An earlier request
  excludes a decision only if the two establish one exchange: both writer-valid and consistent, with usable identity and equal
  copied fields. Anything else is kept (`exchange-unestablished`). Decisions about one request must agree with each other, so
  different turns or items are disputed. An acceptance needs a writer scope, and a present reply must be one a writer writes. Every
  acceptance claim has a witness (`acceptanceWitnesses`, `acceptanceAccount`), and the CLI counts excluded acceptances apart. A
  request without a usable instance is of an `unknown` instance. The R5 property test checks each claim individually.
  **001B-R6 (Astra's R5 acceptance audit):** an earlier request excludes a decision only if its writer wrote it (a runtime fact
  with every field it writes), it is the only request of its id that could be the decision's, both are verified, and it was
  appended before the decision and before any record of the window. Order can contradict a time, never confirm one, so
  recorded-before-window stays time-based. A late decision proves itself unrelated only if it is writer-valid in every field
  (an acceptance on its owned thread) and no request or other decision of its own request contradicts it; otherwise it is kept as
  `identity-conflict`. Request ids are checked against the writer's encoding (raw string ids up to the RPC client's 256 code units,
  any content; safe integers; an optional sequence), not the turn rule. Witnesses and kept records carry their stream and
  position, and `coordination evidence` lists every acceptance claim with its disposition under `[claims]`.
  **001B-R7 (the ratified semantic contract):** the native evidence reader assesses each approval record in five stages held
  apart: provenance, validity, consistency (every record a known instance or request id cannot tell apart), justification, and
  disposition. Rows, witnesses, exclusions and kept decisions are projections of that assessment, and a definitive conclusion
  needs every stage. Notices count in an outcome conflict. Order is evidence: append order, recorded time and the window boundary.
  A Codex acceptance's only scope is `once`, and a null-turn acceptance of the old shape is never definitive. A refusal in a
  contested group is a recorded claim, not the outcome (new row resolution `uncertain`, gaps `native-decision-unsettled` and
  `native-decision-exclusion-unsupported`). Unresolved claims carry no decision attribution. Claims kept apart are labelled
  disputed, unreadable or uncertain.
  **001B-R8 (Astra's R7 audit):** one opaque identity rule. An identifier holding a lone surrogate names nothing, wherever it is
  validated, joined on or compared, so a malformed record neither joins nor lets an exchange be excluded or established. The
  authorised session is validated before it supports a conclusion (new `endoCodexAuthorisedSessionV0`). An invalid session gives
  `invalid-context`, owns nothing and names no dispatched turn. `endo assign evidence` says a reply not sent is "the decision was
  made" only for a settled row. On any other row it is a recorded field of an unsettled decision.

### Documentation
- **README and Claude Code guide refresh (16 December 2026).** The README, [docs/status.md](docs/status.md) and
  [docs/quickstart.md](docs/quickstart.md) now cover `main` through `2712826c17`: Claude Code over ACP, session information and opt-in
  Coordinator live observation. The quickstart no longer says that Codex is Strict-only. The
  [Claude Code guide](docs/attach-claude-code.md) recommends API billing for now and says why. All README Studio images are
  re-rendered, with a new one of an ACP agent waiting for permission, and the README shows the CI status of `main`.
- **README, status and visual refresh (December 2026).** Reconciled [README.md](README.md), [docs/status.md](docs/status.md) and
  [docs/images/README.md](docs/images/README.md) with `main` through `3e91cfceb2` (Everyday-first default authority across Pi, Codex
  and ACP v1; Studio supervisory rail, review surface and targeted Stop; joined multi-attachment Studio `--join`; and ACP v1 live
  operational support). Consolidated the five-harness capability matrix, added multi-attachment quick-start commands, tightened the
  status and research summaries, and added Field/Storm Chromium captures of the joined multi-attachment Studio.
- **ENDO-DOCUMENTATION-002: identity, documentation and artistic renewal.** A new README organised around four ways of working
  (Develop, Coordinate, Observe & compare, Experiment & evolve), with an authority map, maturity labels, an original conceptual
  title plate (`docs/images/source/plate.mjs`) and model-free screenshots of Studio F1, the Codex workbench and the Protected
  Experiment Inspector ([provenance](docs/images/README.md)). The tour and entry points moved to [docs/quickstart.md](docs/quickstart.md),
  and the earlier evidence-pipeline diagram to [docs/architecture.md](docs/architecture.md). The claim-to-evidence record is
  [docs/audits/documentation-reconciliation-2026-11.md](docs/audits/documentation-reconciliation-2026-11.md). `status.md`, `roadmap.md`,
  `studio.md` and `vision.md` were reconciled with E1, E2, M1, S1, S2, F1 and the November roadmap, and merged design records were
  given dated merge annotations. The `package.json` description was updated; the version, files, scripts and dependencies are unchanged.
- **Historical note.** The DEVELOP-UX-002 entry below was later superseded first by narrow attested Everyday Pi (`7384d1c02`) and
  then by Everyday-first standing session authority (`DEVELOP-EVERYDAY-FIRST-001`, `#206`), which is now the default across Pi, Codex
  and ACP v1.

### Fixed
- **Permission requests and approvals: follow-up to the DEVELOP-CLAUDE-001R audit** (ACP and Codex). None of these let anything
  be allowed that the operator had not allowed.
  - Closing the terminal on an open native permission request cancels it. It used to be answered, and recorded, as if the
    operator had refused it. The record of an ACP request names the operator only for what the operator chose.
  - An ACP agent is told that its open permission request was cancelled before the connection closes.
  - `APPROVE PROMPT`, `APPROVE STEER` and `APPROVE STOP` carry a new code every time they are asked for. The same text sent
    again, or at another attachment, used to have the same phrase.
  - Codex may use a request ID again after that request was settled: the new request is now answered. It used to be shown and
    then never answered. Two open requests under one ID are both refused, as they are for ACP.
  - In a Codex terminal session, what was half typed for a request that ended no longer stays on the next line.
  - Model names with `[`, `]`, `@` or `+`, such as `claude-sonnet-4-6[1m]`, are shown in Studio's attachment list and can join it.
  - Studio no longer keeps the session or thread ID, usage and plan of an attachment that closed.
- **Tool rows in Field use the whole reading column on very wide screens.** Above 2200 px their text was squeezed into a narrow
  column and wrapped every word or two.
- **DEVELOP-CLAUDE-001R: what an ACP agent reports is shown as it is** ([report](docs/designs/develop-claude-001r.md),
  [attach Claude Code](docs/attach-claude-code.md)). Found by attaching the installed Claude Code and running it live.
  - A native permission request the agent has withdrawn can no longer be allowed at the terminal.
  - Two open permission requests under one JSON-RPC ID are both cancelled: an answer could have been for either.
  - Studio says that a closed attachment is closed, not connected and not unreachable (Pi, Codex and ACP), and no longer says
    that an ACP agent accepted a prompt.
  - Studio clears a closed attachment's live text, steer and queue text included, as the page says it does (Pi, Codex and ACP).
  - A native permission notice and the terminal no longer name Codex or Pi in an ACP session.
  - The terminal names the agent's permission mode and effort, and says when a refusal means the agent is signed out.
  - Model names with a context suffix, such as `claude-sonnet-4-6[1m]`, are accepted.
  - **Allowing a native permission request now takes the line shown with it**, `ALLOW ONCE` and a single-use code (ACP and Codex).
    A line typed for one request can no longer allow the next.
  - A prompt to an ACP agent is recorded as sent, and then answered, refused (with the agent's JSON-RPC error code) or unknown,
    never as accepted.
  - Studio notices that a joined attachment closed, and clears its private text, while a recording is open.
- **An early Ctrl-C on `endo harness attach --control` closes the session properly** (Pi; `endo develop` uses the same path). The command said
  it was ready before it listened for signals, and with `--prompt` it did not listen until Pi had answered, for up to a minute. Ctrl-C in
  that time left the session recorded as `idle` and printed no cleanup report. It now listens first, and a prompt Pi had not answered is
  reported as `unanswered`.

### Added
- **ENDOPHASIA-DISPATCH-001: governed assignment dispatch from the operator's terminal.** `dispatch <assignmentId> <attemptId>`
  on an `endo develop` Pi or Codex terminal calls the existing E2 dispatcher (`dispatchEndoAssignmentAttemptV0`) with that
  terminal's own live adapter: the plan and the exact brief are shown, and it is sent once only after the plan's own
  `APPROVE ATTEMPT <code>` phrase is typed there. The outcome is reported as `accepted`, `refused`, `unknown`, `declined` or
  `aborted-before-transport`, as the dispatcher records it; `unknown` is never retried, and dispatching an attempt whose route is
  already claimed is refused before the operator is asked. `binding` prints the session's `endo assign bind` flags (read-only).
  ACP terminals refuse `dispatch` with a typed `harness-unsupported` refusal. Two dispatcher changes: the attempt phrase is now a
  random per-plan code (it was the first 8 hex digits of the proposal digest, which could be computed in advance), and a read-only
  assignment that targets a candidate is dispatched only into a clean worktree whose HEAD is that candidate's commit
  (`target-candidate-mismatch`, checked before the question and again after approval; an observation, not an enforcement).
  An assignment is sent only by a session of the harness it names (`harness-mismatch`, bound or not). A read-only assignment
  on Codex is sent only into a sandbox Codex reports as read-only (`access-not-enforced` otherwise); Pi has no read-only boundary,
  so on Pi the question says read-only is intended but not enforced. `revoke` and `unjoin` typed into an open dispatch question
  still do what they say; a STOP from the page, the workbench stopping, or the terminal closing ends the question declined.
  A provider-free end-to-end test (`tests/develop-dispatch-e2e.test.ts`) runs a Codex builder and a Pi reviewer through real CLI
  processes and keeps dispatch, candidate, receipt, review and status separate.

- **DEVELOP Field: Tempest** (experimental, opt-in). A separate lazy WebGL2 sky, rain and distant intracloud lightning, with a
  labelled fallback to Canvas 2D Storm. Contours remains the default; Rain and Storm keep their renderer. See
  [the rendering study and review procedure](docs/develop-tempest.md).
- **DEVELOP-ACP-LIVE-001 (#210): live ACP v1 operational adapter, CLI and Studio workbench**
  ([design](docs/designs/develop-acp-live-001.md), [acceptance](docs/designs/develop-acp-live-001-acceptance.md)).
  - Added `endo acp session` and `endo develop --harness acp --agent-command <cmd>`, implementing `endo.develop-adapter.v0`
    over pinned `@agentclientprotocol/sdk@1.7.0` bundled at build time (zero runtime npm dependencies).
  - Supports Everyday-first standing session authority (idle-only `prompt`) and `--mode strict`, terminal-only one-time native
    `session/request_permission` handling (`allow_once` / `reject_once` / `cancel`; `allow_always` withheld; bounded admission,
    options, bytes and cancellable terminal queue), a bounded tool-lifecycle reducer with uncorrelated post-eviction reporting,
    native `messageId`-aware user-message assembly with full-content digest echo deduplication, historical no-output stop reasons,
    and joined multi-attachment Studio (`--join`) participation. Verified over synthetic fixtures, real Chromium and packaged CLI
    smoke; real installed-agent acceptance (`agy acp`, `claude-agent-acp`) remains pending.
- **DEVELOP-MULTI-ATTACHMENT-001 (#208, #209) & Studio supervisory experience (#205): one Studio window over independent live attachments**
  ([multi-attachment design](docs/designs/develop-studio-multi-attachment.md), [supervisory UX](docs/studio-supervisory-experience.md)).
  - `endo studio --join <dir>` and `endo develop --join <dir>` compose independently launched Pi, Codex and ACP v1 terminal brokers
    behind one loopback Studio listener on Linux via owner-only IPC, while each broker retains its own process, pairing code,
    path-scoped `HttpOnly` retention cookie, session authority and terminal-only native approvals.
  - Studio adds the attachment rail (separating *Viewed* from *Controlling* targets), consolidated review surface (pending
    requests, held prompts, read-only native approvals with zero browser decision buttons), hold-and-release prompt staging, and
    run-pinned interventions and targeted Stop.
- **DEVELOP-EVERYDAY-FIRST-001: Everyday as the default interaction mode, with the operator's act as its authority basis**
  ([design and limits](docs/designs/develop-everyday-first-001.md), [Studio contract](docs/designs/develop-control-plane-everyday.md)).
  - `runtime/contracts/session-authority.ts` replaces the bounded session-control grant with a standing **session authority**: it is
    established only by an authenticated local operator act (a pairing code the controlling terminal armed), names its `basis`
    (`trusted-local-operator`), and has **no time limit and no send limit** unless the operator configured one (opt-in
    `--authority-lifetime` minutes / `--authority-max-sends`, capped at one hour). It covers `prompt`, `steer`, `queue` and `interrupt`
    and ends on a closed reason (`revoked-on-terminal`, `revoked-by-page`, `re-paired`, `session-changed`, `runner-changed`,
    `workspace-changed`, `policy-changed`, `protection-lost`, `budget-spent`, `expired`, `closing`).
  - **Everyday is the default** in `endo develop` and `endo codex session --workbench` (`--mode everyday|strict|protected`, plus
    `--protection none|workspace|restricted`). Strict is unchanged and never silently selected; `--mode protected` is kept as an alias for
    Everyday with the `restricted` protection profile, and a profile that is not observed as enforced starts nothing.
  - **Pi and Codex have Everyday parity**: one code on the attached terminal carries the authority for the launch, and prompts, steers,
    queues and interruptions are dispatched without a phrase, recorded as `confirmation: "session-authority"` with the authority's id,
    never as a typed approval.
  - **Interruption is its own request class**: `POST interrupt/request { targetTurnId?, nonce? }` on both brokers, one operator act with no
    text and no phrase, targeting a run (compared, never counted) and answering `accepted`, `refused`, `unknown` or
    `confirmed-interrupted` — the last only after the runtime reports that same run as aborted/interrupted. Acceptance is never dressed up
    as confirmation, and where no authority covers it the page is told `needs-terminal` and nothing is dispatched.
  - **`GET authority`** (`endo.workbench-authority.v0`) serves the mode in force, the protection observed, and what the caller's token
    holds; it answers an unpaired page with what that page has. A browser that keeps the launch's retention cookie keeps its page past the
    token's own expiry, so no artificial re-pairing timer sits inside an Everyday session.
  - **Not changed:** no route issues, widens or extends authority; a page holds only what it redeemed; an attempt's brief is never covered;
    the record kinds stay `workbench.session-control-granted` / `-ended` so older stores reduce as before; no provider is inferred and
    containment is still reported as observed, never implied.
- **COORDINATOR-MODEL-POOL-001 (M1): a local Coordinator Model Pool** ([design, evidence and limits](docs/designs/coordinator-model-pool-m1-implementation.md)).
  - `endo coordinator brief ... --pool <config.json> [--member <memberId>]`: the briefing's model is the highest-priority eligible member
    of an operator-written `endo.coordinator-model-pool.v0` file (local `http://127.0.0.1:<port>` OpenAI-compatible endpoints only), or
    exactly `--member`, never switched. Fallback happens only before inference; a refusal or failure after dispatch is final.
  - `endo coordinator pool check [--pool <config.json>]`: zero-token GET-only health observations and the member a briefing would use.
    It never sends `/slots`, `/metrics` or a router catalog request, which llama.cpp can turn into a model wake, load or unload, so
    capacity is reported unknown rather than guessed.
  - Results carry `modelPool` provenance (selected member and model, readiness, fallback, skipped members, measurements).
  - **Not changed:** without `--pool` the M0 path is unchanged; no hosted inference, credentials, scheduling or authority of any kind.
- **DEVELOP-PROTECTED-ATTEMPT-001: run a prepared attempt through the protected runner, and bind it to its candidate** ([design, authority, threat model and limits](docs/designs/protected-attempt-execution.md)).
  - `endo attempt protected-run --attempt <id> --template <spec.json> --out <new dir>`: one prepared attempt, one staged-changeset task, one
    condition, one trial, offline (v2) only. The brief becomes `/agent/prompt.txt`. The whole operation is shown with its digest and runs only after
    `APPROVE PROTECTED ATTEMPT <16 hex>` is typed on the controlling terminal; it runs once, is never retried and has no unprotected fallback.
  - Two write-once records in `develop/protected-attempts/`: a launch record (after approval, before the run) and the
    `endo.develop-attempt-candidate-binding.v0` record, sealed by the controller only when the agent's scope is confirmed ended, the
    agent copy and prompt re-hash, and the candidate re-verifies from its bytes.
  - `endo attempt bridge` (now `endo.develop-evidence-bridge.v1`) reads the association as one of `not-supplied`, `unestablished`,
    `established`, `operator-declared`, `invalid`, `incomplete-execution`, `candidate-integrity-failure`, with 15 named checks
    re-verified on every read. Still strictly read-only; attempts without these records read as before.
  - **Not changed:** workstation H0 stays BLOCKED; protected evaluation stays experimental and non-authoritative; no task status change,
    candidate application, merge or acceptance; operator acceptance is not bound to a candidate (documented, not implemented).
- **DEVELOP-UX-002: bounded session control, and modes** ([architecture, threat model, specification and results](research/develop-ux/DEVELOP-UX-002.md)).
  - `endo develop --mode everyday|protected|strict`. `endo develop` asks for Everyday; `endo harness attach --workbench` stays Strict.
  - A **session-control grant** in the broker, separate from the pairing grant: issued only when a pairing code the terminal marked is
    redeemed; bound to the launch, the session and attachment, the workspace, a closed set of operations (prompt, steer, queue, stop),
    30 minutes and 200 sends. A covered request is dispatched without a terminal phrase and recorded as authorised by the grant
    (`confirmation: "session-grant"`), never as typed. Attempts keep their phrase. `control` and `revoke` on the terminal.
  - **It is issued and used only while an execution boundary around the agent is observed as enforced. No provider in this build
    reports one, so on every host today Everyday is not in effect, Strict runs, and the terminal and the page say why.** Protected
    refuses to start. Nothing here sandboxes Pi.
  - `--confirm short` (opt-in): a request may be approved by a four-character code the terminal shows for that one question. Recorded
    as `terminal-code`. Never for an attempt.
  - The page shows the mode, why a requested mode is not in effect, and session control (scope, expiry, a control to give it up).
  - Records: `workbench.session-control-granted` and `-ended`; `workbench.prompt-authorized` and `intervention.authorization` say how
    each send was authorised. `prompt/propose` and `intervention/propose` accept an optional replay `nonce`.
- **Field atmospheres: night rain and a distant storm** ([what they are, their limits and their cost](docs/develop-atmospheres.md)).
  - Field's legend gains **Atmosphere**: None, Contours (the default, unchanged), Rain or Storm. Memory only, like the appearance.
    Choosing changes the drawing and nothing else.
  - Rain and Storm draw a night sky behind the work: three cloud layers with parallax (by drift, and gently against the pointer),
    sparse rain under a slowly changing wind, and in Storm irregular distant lightning that glows inside the clouds and lights the
    panel edges facing it. Now and then a drop lands on a panel's edge.
  - Weather is scenery: its renderer is given no state of the session. The legend says so and still says what is known; the horizon
    under the run strip keeps the state's colours.
  - Canvas 2D, loaded on demand, at most 30 frames a second on bounded canvases and pools; nothing is drawn while the tab is
    hidden, motion is paused or the system asks for reduced motion (one still frame, never lightning).
  - Under Rain and Storm the panels' veil and the top bar are a little more open; the reading measure is not.
  - **Not changed:** the contours' renderer, Instrument, pairing, approval, the broker, the protocol and storage.
- **The Living Instrument: the course, and DEVELOP as one ruled sheet** ([what it is](docs/develop-course.md), [design record and reviews](research/develop-living-instrument/DESIGN.md)).
  - **Course**, a new region above the sessions: where the selected session stands, drawn as two gauges (Run, Request) with the state in
    words and how it is known; a prepared attempt's six stages (Brief, Assent, Send, Run, Check, Judge), each read from its own record;
    a recording's loaded events as a strip tied to the activity table. It has three heights set by a keyboard-operable separator, and a
    larger chart with the runs the page holds. It is a picture of state the page already holds: it sends nothing, governs nothing,
    stores nothing and verifies nothing, and there is no workflow engine behind it.
  - Where the sessions are a drawer (a laptop's width, and Field), the course stays in view above the context.
  - Instrument: sessions, work and context are columns of one sheet where DEVELOP fills the window; session rows are three short lines;
    headings are set as text (capitals and tracking stay on the wordmark and provenance codes); the composer is held to the measure of
    the text. Field keeps its own drawing and gains the course.
  - **Follow is on when the page opens** (the operator's decision; it was opt-in). It is still bounded, never runs on a hidden page, and
    can be switched off. The worktree is still read only when asked.
  - **Fixed, from #148:** a request's stations inside a task were drawn as tall empty ovals.
  - **Not changed:** pairing, approval, the broker, the protocol, storage and every record format.
- **DEVELOP-UX-001: an everyday start, and a redrawn interface** ([audit, model, boundaries and review](research/develop-ux/DEVELOP-UX-001.md)).
  - `endo develop [...]` is `endo harness attach [...] --control --workbench` in one word, with the same controlling-terminal
    check, pairing and typed approvals, and without `--prompt` (which sends at launch with no phrase). A session needs no registered project and no task.
  - The workbench's page opens on Develop. When the launch directory is a registered project and `--project` was not given, the
    terminal says so once, with the flag to use; it selects nothing.
  - The interface is redrawn: an ink ground with one hueless glow, soft-cornered plates, mono labels, the operator's turns on a wash,
    a request waiting for the terminal as a lifted plate with its chain as stations, and eased hover and focus. Every label, mark,
    sentence and behaviour is unchanged, the colour grammar is unchanged, and nothing animates by itself. Field is kept.
  - **Not changed:** every prompt, steer, queue, stop and attempt is still approved by its phrase on the controlling terminal. The
    document measures that cost and leaves what to do about it as the operator's decision.

### Fixed
- **Develop no longer calls a healthy per-attachment store "unopenable" (December 2026).** With one terminal (`endo develop` without
  `--join`) the page read the legacy session list on a store that has none. It now lists the recordings and reads the one you choose,
  as the joined Studio does. A recording that cannot be read still says so, and the legacy reader is unchanged.
- **A/A host inspection no longer fails when an unrelated process exits during its scan.** The visible-owner scan listed `/proc` with
  `opendir`, which throws when a process exits while the kernel is listing it, so a launch or readiness check could be refused
  (`PROCESS_OR_FILE_UNAVAILABLE`, `identity-changed`) on a busy host. It now lists names only. A process that exits before its
  descriptors are read still leaves sole ownership `UNAVAILABLE`, and no admission rule changed.
- **Workbench polish, from the first real-task session (2026-11-11).**
  - Model-provided reasoning and the message still being written now appear as they grow, instead of in three-second blocks. While a
    message is being written, Follow reads every second, and each newly read block is revealed over about a second. Display only: nothing
    unread is shown, the labels still say "as of the last read", and reduced motion draws text at once.
  - `endo attempt check` refused on an uncommitted tree now lists what is not committed (read-only `git status --short`, at most ten
    paths) and the commands that would commit it.
  - When Pi has changed since Stop, Steer or Queue were verified, the page says so in a sentence (and how to end a run meanwhile)
    instead of a truncated technical reason; an unavailable reason now wraps to three lines.
  - The Changes list is read when you open the Changes tab (if older than ten seconds) and once when a run ends, so it no longer shows
    the tree from before the run. It still never polls.
  - The request steps use ✓ and ○ instead of filled and empty squares, which were easy to misread at that size.
  - The overview names an attempt by the same short id as the rest of the page (its last eight characters).
- **DEVELOP-ATTENTION-002: the attention overview reads a planned check as its attempt's ledger does** (U1, B1 and F1 of
  [DEVELOP-VALIDATION-001](research/develop-validation/DEVELOP-VALIDATION-001.md); follow-up result in
  [DEVELOP-VALIDATION-002](research/develop-validation/DEVELOP-VALIDATION-002.md)).
  - Before, the overview read every receipt by its exit status. A planned behavioural check that exited 0 with the wrong output needed
    no attention, one that exited with its declared non-zero code was "Check failed", and disagreeing results at HEAD were hidden behind
    the latest one.
  - Now each attempt with a plan is read by its own acceptance ledger (`endo.develop-attention-view.v1`, `planned`), the same function
    the Task view and `endo attempt evidence` use, in the Task view's words. A failure, an inconclusive result or a disagreement at HEAD
    needs attention. A recorded failure stays there when the tree has changed since, when it was recorded at an older commit, or when it was recorded in another working tree (even beside a pass here). A check
    with no current result is said, never called a pass. Receipts no plan reads keep the exit-status reading, and say so where the task
    also has plans. The browser's gate refuses a planned entry that its receipt, counts or HEAD do not allow.
  - `endo attempt check` adds a labelled line for a planned behavioural check: whether this run matches the declaration. Its exit code
    is still the exit status. `endo attempt receipts` and `receipt` add `outcomeIs` and, per receipt, how the plan reads it (`planned`).
  - `endo attempt evidence` and the Task view now say that a check's environment (variables such as `NODE_OPTIONS`) was inherited and
    not recorded, and that `requestedBy` is not who ran the check. Nothing in this change isolates or attests the environment.
- At one column, the docked run strip had no background, so scrolled Task content showed through it.
- **EVIDENCE-INTEGRITY-001: a damaged authorisation record no longer reads as "never authorised".**
  - Before: `endo attempt evidence` read a malformed, invalid, misnamed, oversized, linked or unreadable `<id>.authorized.json` as no
    authorisation (`not-authorized`).
  - Now it says `authorizationRecord: "damaged"`, gives the gap `authorization-record-damaged` and the text `[unknown]`, and attributes
    no send or run. It counts the workbench sends in the log that no readable authorisation accounts for, and joins none of them.
  - The schema is now `endo.develop-attempt-evidence.v1`.
  - A damaged handoff or outcome is reported as damaged, not absent.
  - A damaged prepared record makes `attempt show/evidence` refuse as unreadable instead of saying "no such attempt".
  - `endo attempt show` carries the same record states. Damaged files are left as found.

### Added
- **DEVELOP-BEHAVIOUR-001: behavioural checks** ([design](docs/designs/develop-behavioural-checks.md)).
  - A planned check may declare what its command should DO: `"expect": {"exitCode": 0, "stdout": "14\n"}` in the plan file. The brief
    states it; the ledger then reads each receipt of that command by its exit code and its output's SHA-256 against the declaration, so
    a command that exits 0 with the wrong output **fails** the check, and one expected to exit 2 can pass it.
  - Receipts are now `endo.develop-receipt.v1`: every check records its standard output's SHA-256; `endo attempt check --keep-output`
    also stores its first 8 KiB, so the page and `endo attempt evidence` can show the first line where it differs. v0 receipts are still
    read (their output reads "not recorded").
  - `endo.develop-attempts-view.v5` and `endo.develop-attempt-evidence.v3` carry the expectation and what was observed. Execution is
    unchanged: a check still runs only from the argv typed after `--`.
- **DEVELOP-PROVENANCE-001: what the working tree was around an attempt** ([design](docs/designs/develop-candidate-provenance.md)).
  - Observations (`endo.develop-observation.v0`, `develop/observations/`) record HEAD and, for each changed path, the Git blob id and
    mode the working tree held, never contents. The live workbench records one just before it sends an approved attempt and one when
    the run that followed settles; `endo attempt observe` records one whenever you ask.
  - Each read compares them by content: what changed between them, whether the tree now holds the same content as the last one, and
    whether each commit a check ran at holds exactly what was observed. `endo attempt provenance` reads it; the Task view shows "Working
    tree around this attempt". It never says who changed anything.
  - `endo.develop-attempts-view.v4` names the HEAD (and its read time) every relation in it was compared with, and the page's gate
    checks every receipt's relation against it. The Context panel's changes are a separate read; the page now says so.

- **DEVELOP-VERIFY-001: verification plans and the acceptance ledger** ([design](docs/designs/develop-verification-plans.md)).
  - `endo attempt prepare --plan-file plan.json` writes the plan into the attempt (`endo.develop-attempt.v1`). The plan names checks (an
    exact argv and what the operator says it shows) and the criteria each addresses, or none ("your judgment"). The brief (`v1`) tells
    the agent how its work will be checked. Attempts without a plan are unchanged (`v0`).
  - The acceptance ledger is derived from the receipts already recorded, never stored. Per planned check it gives the result at the
    current HEAD: passed, failed, inconclusive, `mixed` (runs at this commit disagree), tree changed since, stale, elsewhere, not run, or
    not compared. Per criterion it follows one rule, and never says "met".
  - The Task view opens an attempt on its acceptance ledger and planned checks, each with the exact command that would run it, and
    folds the brief once there is evidence. `endo.develop-attempts-view.v3`; the page's gate re-derives the ledger.
  - `endo attempt evidence` (`endo.develop-attempt-evidence.v2`) carries the ledger and one new gap,
    `planned-check-not-passed-at-current-head`.
  - Nothing new runs anything: checks are still run only from the argv typed after `endo attempt check … --`.

- **EVAL-ISO-002: model access for a protected sandbox, through a narrow recording relay** (mechanism; not yet in
  `endo experiment protected-run`).
  - A sandbox's only way out is one Unix socket, bind-mounted alone (`socket` mount kind, `network: "model-relay"`). Behind it, the
    recording proxy's governed admission admits only `POST /v1/chat/completions`, measured from Pi 1.5.0, for the declared model, within
    size, transfer and connection bounds. It refuses the model server's administration endpoints and everything else before any upstream
    connection. Every admitted exchange is recorded as a verifiable cassette.
  - Optional `MemoryMax`/`CPUQuota` limits on a sandbox's scope, with an OOM kill reported as `oom-kill`.
  - Real Pi ran inside the sandbox against a fake and a real local model. A research driver
    (`research/protected-eval/model-connected/trial.ts`) keeps a sealed trial record and verifies it independently.
  - Fixed: a refused request in a governed recording no longer leaves a gap in exchange numbers. Before, one refused GET made the recording
    unreadable as a cassette.
  - See [docs/protected-model-access.md](docs/protected-model-access.md).
- **LIVE-PROCESS-CONTAINMENT-001: a live Pi session's processes are owned, and their cleanup is reported, never assumed.**
  - `endo harness attach` (and the workbench) runs Pi in a transient systemd user scope of its own where a user manager is reachable,
    reusing EVAL-ISO-001's containment. A process Pi's bash tool starts detached is in the scope too.
  - When the session ends, the scope is stopped and its cgroup confirmed empty, and stderr says so. Otherwise it says `CLEANUP INCOMPLETE`
    (with what is left and the command that ends it), or `UNVERIFIED` where there is no user manager (with a note before the session).
  - If `endo` is killed, Pi's keeper has the scope stopped. If both are killed, the next attach names the orphaned scope.
  - A deliberate background process started from Pi now ends with the session. No event, record or schema changed.
  - The work-cycle driver passes `XDG_RUNTIME_DIR` and `DBUS_SESSION_BUS_ADDRESS` to the attach (`DRIVER_VERSION` `review-pilot-001.2`).
  - See [docs/live-process-containment.md](docs/live-process-containment.md).
- **`endo attempt evidence --attempt <id> [--cwd <dir>]` (WORK-CYCLE-001B).** One attempt's records, read together and read-only. It
  shows what was sent and what Pi reported, the latest check of each command with its relation to the working tree now, the operator's
  status moves, a fixed list of gaps (missing, unconfirmed, stale or undecided), and what no record establishes. Every section names its
  source: observed, operator-declared, or none. It never names a revision as the attempt's result, because no record does. No record,
  event, schema or page changed. Real-Pi negative runs (lost model connection, Pi killed mid-tool) found that a tool process Pi started can
  outlive the workbench; this is documented, not fixed. The first human-governed run was executed:
  - the operator approved on the workbench terminal, after one recorded decline;
  - one dispatch was recorded, and the run completed;
  - the check passed at the operator's commit;
  - after the operator's `done`, the reading reports no gaps.

  That run found two bugs, both fixed:
  - the work-cycle driver now refuses a run directory too deep for the workbench's control socket;
  - `endo harness attach --control` no longer says "no prompt was sent" after a workbench send.

  See
  [docs/designs/develop-attempt-evidence.md](docs/designs/develop-attempt-evidence.md) and
  [research/work-cycle/WORK-CYCLE-001B.md](research/work-cycle/WORK-CYCLE-001B.md).
- **WORK-CYCLE-001A: one DEVELOP work cycle, reconstructed from the stored evidence.** `research/work-cycle/driver.ts` drives one
  small coding task through the existing public commands: register, task, attempt, a failing baseline check, the live workbench (the
  operator approves on its terminal), the candidate diff, a commit the operator chooses to make, `endo attempt check`, and a report a
  new process rebuilds with no agent running. The report keeps Pi's run, the check and the operator's decision apart, and lists what it
  cannot establish. It ran against Pi 1.5.0, with its own tools, against a scripted endpoint (which pins 1.5.0's tool-argument
  validation), and twice with Muse Glimmer 30B under a test-substitute approval. The Ponytail mode is read from the child's actual
  model requests, with a positive control. The operator-governed run itself is not tested. See
  [research/work-cycle/README.md](research/work-cycle/README.md).
- `endo task show` also prints the task's description, acceptance criteria and status history, so a terminal reader can see when and
  how the operator moved the status.
- **EVAL-ISO-001: protected experiment execution and an independent evaluator (offline).** `endo experiment protected-run <spec>
  --out <dir>` plans trials with the same blocked randomization as `endo experiment run`. Each attempt runs as an untrusted process in a
  Bubblewrap sandbox: new user, mount, PID, network, IPC, UTS and cgroup namespaces; an empty read-only root holding only the declared
  runtime files (each root-owned and digested), a read-only agent directory and the attempt's own workspace; private tmpfs; a cleared
  environment; no network. Before each attempt a probe checks from inside that the host's home, the repository, the archives, other trials,
  the evaluator, host sockets, loopback services and the network are unreachable, and the agent starts only if every probe passes. The
  submission is collected after the sandbox's PID namespace is confirmed empty: declared regular files only, with links, hard links, special
  files, traversal, oversize and changes during reading refused. It is judged in a second sandbox by a trusted driver from the cases'
  inputs, while the expected results stay with the controller; the evaluator is qualified first against a reference and a negative. Each
  attempt leaves a sealed `endo.protected-trial.v0` record with a strict, digest-checked reader. Interrupted attempts stay visible, a retry
  names the attempt it retries, and a resume with a changed spec, isolation, agent or evaluator is refused. `endo experiment
  protected-report <dir>` accounts for every planned trial. Missing isolation is a refusal, never an unprotected fallback. Model-connected
  studies (a narrow relay to the capture proxy, Pi in the sandbox) are EVAL-ISO-002. See
  [docs/protected-experiments.md](docs/protected-experiments.md).
- **MEM-000: what the recorded evidence permits us to learn, before any memory selector is built.** `node
  research/evidence-eligibility/report.ts --out <dir>` reads every experiment run and an optional DEVELOP store, read-only, through the
  existing version-directed readers. It reports, per decision, which learning objectives (descriptive, symptom, lesson, causal policy)
  the record may serve, with closed reasons for each it may not. The reasons include duplicates, interrupted executions, missing outcomes
  (never failures), unverified or digest-only content, study exclusions and invalid arms (cited from the studies' committed analyses),
  operator-only assignment, and receipts' limits. It checks a small hand-written set of lesson candidates against those examples, and
  judges MEM-001's evidence, lesson and evaluator readiness separately. The output is deterministic and holds no absolute path, prompt or
  tool text. Over the local archives: 143 examples are usable for causal policy (one study). Reasoning on, there are 11 specific failures,
  10 of them one rule of one task. One candidate is usable. MEM-001 is NOT READY, and the recommendation is to reconsider the objective.
  Research-only; no production contract changes. See [research/evidence-eligibility/RESULTS.md](research/evidence-eligibility/RESULTS.md).
- **Request a prepared attempt from the paired workbench page, and see where it stands from any view.** In the live workbench (`endo
  harness attach --control --workbench --project <id>`), Task → an attempt → **Request sending ‹id› to Pi** asks the attached terminal to
  approve sending that attempt's brief. It uses a new grant-gated route, `POST attempt/propose {attemptId}`, which names the attempt and
  nothing else: the broker reads the brief from the attempt's record, runs Slice I's checks, and the terminal shows the whole brief,
  marked "requested from the paired page". It is sent only after the attempt's own `APPROVE ATTEMPT` phrase is typed there. The pairing
  grant lets the page ask, never approve, and it must still be held when the brief is sent. A withdrawn, declined or refused-before-binding
  request leaves the attempt sendable. A bound attempt is never sent again, and a lost reply is shown as unknown, not failure. The
  request card in the conversation now names its attempt and the steps it reached (approved, authorisation recorded, sent, Pi replied).
  A one-line **next step** under the run strip, in every view, reads the request and the selected task's records: waiting for terminal
  approval, run open, run ended with no check recorded, checks recorded and the decision is yours. Status gains `offers.attempt`, the
  prompt view gains `attempt`, and the terminal question gains `requestedFrom`. Studio and `endo workspace open` are unchanged and cannot
  ask. Tested in a real browser over a real attachment to the fake Pi; end to end under a pseudo-terminal with the real CLI and browser;
  and opt-in against an installed Pi (1.5.0) with a fake model endpoint. See
  [docs/designs/develop-attempt-workbench.md](docs/designs/develop-attempt-workbench.md).
- **Send a prepared work attempt to Pi from the live workbench, and read later what happened.** In `endo harness attach --control
  --workbench --project <id>`, type `attempt <id>` on the attached terminal. The brief is rendered from the attempt's own record, shown
  whole, and sent as a new prompt on the existing prompt chain only after you type its own phrase (`APPROVE ATTEMPT <16 hex>`). After the
  approval and the final checks (same project, Pi launched in its registered directory, task words unchanged, not done, no outcome, not
  sent before), the broker writes one write-once record, `develop/attempts/<id>.authorized.json` (`endo.develop-attempt-authorization.v0`),
  **before** it records the send. An attempt is sent at most once and never retried. `endo attempt show`, the workbench page and `endo
  workspace open` join that record to the session's event log by exact ids. They show whether the brief was sent, Pi's reply, and how the
  run after it ended as Pi reported it, with an outcome-unknown state for a send with no recorded reply. None of this is verification or
  acceptance: the attempt's own state and the task's status do not move. The page cannot request a send, and Studio and the workspace host
  cannot write one. The attempts view is now `endo.develop-attempts-view.v2`, and the prompt chain gains two refusal reasons
  (`attempt-changed`, `attempt-not-recorded`). A build that predates this lists the new file as an unknown file and still shows the
  attempt. Tested against the fake Pi under a real pseudo-terminal, and opt-in against an installed Pi (1.5.0) with a fake model endpoint.
  See [docs/designs/develop-attempt-execution.md](docs/designs/develop-attempt-execution.md).
- **`endo workspace open --project <id>`: DEVELOP without a running agent.** A foreground host on 127.0.0.1 serves the same page and the
  same task routes as the live workbench, behind its own pairing code, with **no harness**: no Pi, model or provider is needed or started.
  A paired page sees the attention overview, each task's attempts, briefs and verification receipts, and the worktree's changes. It
  creates and edits tasks and sets statuses by the store's own rules and revisions. It cannot prompt, steer, queue or stop an agent, link
  a session, run a command, or choose a path, store or project. The terminal issues codes (`pair`), ends the grant (`revoke`) and stops
  it (Ctrl-C). The page shows a **Workspace** desk instead of a live session, and nothing on it says "disconnected". Returning from a task
  to the overview now focuses the row you came from and keeps "Show all" and "Done" as you left them. Pairing and the task and project
  routes moved to `cockpit-http/` (`pairing.ts`, `workspace-routes.ts`) and are shared with the Pi workbench unchanged; the broker's
  worktree reads now also re-check the grant after reading Git. See [docs/designs/workspace-host.md](docs/designs/workspace-host.md).

### Fixed
- **A late "no worktree" answer no longer moves the operator out of the view they chose.** On a workbench with no Git context, the page's
  project read reset the whole project state, including the Conversation, Changes or Task view, so someone reading Task could be moved
  back to the conversation. The view is now kept (Changes, which is not offered then, falls back to the conversation).
- **A browser test's stand-in servers close their keep-alive connections first.** `close()` alone waited for Chromium's idle connections,
  which on a loaded CI runner outlasted the 10 s hook limit (`tests/endo-studio-observe-browser.test.ts`).
- **A Ctrl-C at the very end of Studio's shutdown no longer kills it by the default signal action.** Studio keeps its SIGINT and SIGTERM
  listeners until the end, but Node removes them while it tears the process down after the event loop drains, so a signal landing in that
  instant ended the process with `signal: SIGINT` instead of status 0 (a slow CI runner hit this with the repeated-signal test). Studio
  now exits at the moment the loop drains (`beforeExit`), which still never happens while something leaked holds the loop, so a leak
  remains visible as a Studio that does not end.

### Changed
- **`endo doctor` labels a recorded capability list that describes another identity.** When the installed Pi's identity differs
  from the recorded one, or is on another identity basis and so cannot be compared, the listed capabilities are headed "as
  RECORDED for the earlier identity above, not established for the installed Pi" and a next step says to run `endo harness check`.
  Previously the list appeared under a plain heading, and the next step was missing after a basis change. New
  `evidence.capabilitiesDescribeOtherIdentity` in the JSON report.
- **Live-study `run.identity` no longer mistakes Pi's documented `agent_settled.aborted` for an unreviewed key.** Since Pi 1.1.0
  `agent_settled` carries `aborted: boolean`; the version-2 check classified Pi 1.4.0 as a `run.identity` MISMATCH. Version 3 of
  `pi.live.study` accepts exactly that field (a Boolean, on `agent_settled`), still reports any other key and any mistyped flag, treats
  an unsettled study as inconclusive, and records UNAVAILABLE (Pi still supplies no run or turn identifier) with an observation that
  names the flag as a termination flag. The definition digest changes, so evidence recorded under version 2 stops applying for all
  nine capabilities the check covers; run `endo harness study --authorize-live-study` again. Adapter, mapping and suite versions are
  unchanged; Pi 1.4.0 is not added to the verified baseline. See [docs/pi-1.4.0-upgrade.md](docs/pi-1.4.0-upgrade.md#correction-agent_settledaborted-check-version-3).
- **Pi runtime identity now covers the runtime's own files, not only the launcher.** Pi's npm entrypoint
  `dist/bundle/cli.js` is a ~160-byte launcher that is byte-identical across 1.0.1, 1.0.4 and 1.4.0, so the old identity could not see
  a same-version change to the code behind it. New fingerprints (`endo.harness-fingerprint.v1`, basis `runtime-content.v1`) add a
  deterministic digest over every regular file in the directory the entrypoint sits in (`dist/bundle`): path, size and SHA-256,
  sorted, domain-separated, bounded, never following symbolic links, and recorded as a gap, never as a partial digest, when
  coverage is incomplete (unsupported layout, unreadable file, link out of scope, limit exceeded, or a change while reading). An
  identity without that digest is `reduced`. Old `v0` records are not rewritten and keep their meaning; digests on different bases
  are never compared, so the first identification after upgrading records an `identityBasis` change (`endo.harness-change.v1`), and
  capabilities qualified on the old basis are unverified until `endo harness check` records evidence for the new identity. `endo
  doctor`, `endo harness status` and the assessment say which basis each identity is on and what it covers. This verifies local
  content; it does not authenticate the publisher, and Node, imported packages and user configuration remain outside it. See
  [docs/attachment.md](docs/attachment.md#what-the-fingerprint-covers) and
  [docs/harness-upgrades.md](docs/harness-upgrades.md#changing-the-identity-basis).

### Added
- **DEVELOP attention overview.** The workbench's **Task** tab now opens on an overview of the project. It answers "what needs me,
  and why?" from your statuses and from the checks Endophasia observed, with no model or score. **Needs your attention** lists tasks in
  review (a decision is yours) and tasks where the latest observed run of a command failed or was inconclusive. Each row says why, and
  says where each check was recorded relative to HEAD now, in that relation's own words. Then come **In progress or blocked**, **Open**,
  and **Done** (folded away; finished work is never urgent). A line in the bar ("3 need attention") leads there. Opening a row chooses
  the task, as the picker does, and opens the receipt it is about; it changes no status and sends nothing.

  The overview reads one new route, `GET workspace/attention` (`endo.develop-attention-view.v0`), behind the grant. It is a bounded,
  read-only projection of the existing attempt and receipt stores: one Git observation per read, at most 1,000 receipt files (8 MiB), and done
  tasks not read. `endo studio` does not serve it. The broker now re-checks the grant after a read that waited, so a pairing revoked
  during the read gets a refusal, not data. This also applies to `GET workspace/attempts`. See
  [docs/designs/develop-attention.md](docs/designs/develop-attention.md).
- **DEVELOP verification receipts** (`endo attempt check|receipts|receipt`). `check` runs the command you give after `--` (no shell, in a
  process group Endophasia owns, bounded in time and output). It runs at the top of a clean, committed working tree of the attempt's
  project. Endophasia observes the tree with read-only Git before and after, and records what it saw once, under
  `develop/receipts/<attempt>/`:
  - which command and commit;
  - how the process ended;
  - whether HEAD, the tree, the reflog and the ignore rules held still;
  - an outcome derived from those facts: **Observed check passed**, **Observed check failed** or **Inconclusive**;
  - the limitations (ignored files and the environment are not examined).

  A receipt is not acceptance: no task status moves. Receipts are never carried forward, and read **Stale** once HEAD moves. The paired
  workbench shows them read-only under each attempt (`endo.develop-attempts-view.v1`). There is no route to run a check, and `endo
  studio` serves none of it. See [docs/designs/develop-verification-receipts.md](docs/designs/develop-verification-receipts.md).
- **DEVELOP work attempts and handoff briefs** (`endo attempt prepare|brief|handoff|report|abandon|list|show`). An attempt is one
  request you prepare on a task. It records an objective, constraints, what to report back, and the task's words as they were. Its brief is
  harness-neutral plain text for you to paste into any coding agent. Preparing, printing or copying a brief sends nothing and starts no
  process. Handoffs and outcomes are your own statements, recorded once each and labelled as such ("Result reported, not verified"). No
  attempt operation writes `develop/tasks.json` or changes a task's status. Attempts are write-once files in `develop/attempts/`
  (`endo.develop-attempt.v0`, `-handoff.v0`, `-outcome.v0`), so there is no lock and no migration; the task file's versions are unchanged.
  The paired workbench's Task view lists the selected task's attempts read-only, with **Copy brief** (`GET workspace/attempts`, behind
  the grant), and `endo studio` has no route to them. Design and its Elephant–Goldfish review:
  [docs/designs/develop-work-attempts.md](docs/designs/develop-work-attempts.md).
- **Source-aware task links: a task can reference an Oh My Pi saved session** (`endo task link --source omp-saved --session <omp-id>
  --omp-sessions <dir>`). The command reads the named directory with the existing read-only observer and links only when exactly one
  readable format-3 file there carries that id and every file there was read; a duplicate, an unread file, a Studio selector or a bare
  id is refused. The reference records OMP's own session id, a scope (a digest of the resolved directory, never the path), the format
  observed and the operator's attribution (`via: "cli"`). It has no launch, attachment or connection, is shown as **OMP · saved
  reference** and never as current, and grants no control; OMP is not run and its files are only read. `endo task show
  [--omp-sessions <dir>]` lists a task's references and, with the directory, whether each OMP session is still found there;
  `endo task unlink` removes one. Live Pi references are unchanged and are still made only by the workbench that serves the session.
  See [docs/develop-tasks.md](docs/develop-tasks.md#session-references).
- **`endo.develop-tasks.v1`, with an explicit upgrade.** v1 is v0 with one change: a session reference is a closed union of `pi-live`
  (byte for byte the v0 record) and `omp-saved`. This build reads both; a v0 file is never rewritten by a read and keeps being written as
  v0 for every change v0 can record, so existing workbench and CLI workflows are unaffected. `endo task upgrade` is a dry run that
  reports the file's version and contents; `endo task upgrade --apply` rewrites it once, atomically, as v1 (task revisions kept, file
  revision +1). Linking an OMP session on a v0 file answers `upgrade-required`. A new store is created as v1. Builds from before v1 refuse a
  v1 file as `unsupported-version` and never write over it; keep a copy of `develop/tasks.json` if you may go back to one. The workbench's
  read model is now `endo.develop-workspace.v1` (source-aware references; the page refuses a v0 body). `endo project list` prints the
  file's `format`. See [docs/develop-tasks.md](docs/develop-tasks.md#versions-and-the-upgrade).
- **Oh My Pi saved sessions in DEVELOP** (`endo studio --omp-sessions <dir>`). This is the first real non-Pi session source. Studio reads
  OMP's saved JSONL sessions (format 3, title slot v1, checked against the local files of the installed OMP 18.14.1, which record 18.13.3 and 18.14.1) from the directory the operator names,
  and shows them in DEVELOP as the neutral surface's `omp-saved` source. Every entry is externally owned and recorded, with no control
  action and no claim that OMP is running.
  - **Allowlist, not blocklist.** Shown: counts, entry kinds, OMP's built-in tool names, plain model names (never a path or a model file), OMP's own exit records and recorded lineage. Never
    shown: any text, title, path, prompt or digest.
  - **No tail offset.** Every read is a whole fresh read of a stable file, so a rewrite or replacement can never splice generations.
  - **Fails visibly.** Unknown formats, partial lines, links, FIFOs and duplicate ids each get their own state.
  - **No writes.** Nothing is written to OMP's directory, verified by a full manifest.
  - **No new authority.** The task store and the session contract are unchanged, and an OMP host cannot link a session to a task.

  See [docs/develop-omp-observer.md](docs/develop-omp-observer.md).
- **One workspace service for DEVELOP projects and tasks** (`runtime/contracts/develop-workspace.ts`). The `endo project`/`endo task` commands and
  the workbench's task routes now call one implementation. The service owns registration, the read model, the writable gate and session
  references. It has an operator scope (the CLI) and a launch scope for one project and one launch (the workbench). The broker is given
  only the launch scope, never the store. A session reference is built from the host's own facts and is current only for the same launch,
  the same source and the connected session; a host of a source the file does not know can link nothing. The file format, the read model,
  the CLI output and the routes are unchanged. The service is usable as a library without Pi, a server or a browser, which a non-Pi consumer
  test process demonstrates. It is not a daemon, a network service or a coordinator. See
  [docs/develop-workspace-service.md](docs/develop-workspace-service.md).
- **DEVELOP projects and tasks: a persistent workspace beside the live conversation.** The operator registers a project (`endo project add
  --name <n> --path <dir>`: an explicit statement that this directory is this project; nothing is opened or run), names it for a launch
  (`endo harness attach … --control --workbench --project <id>`), and writes **tasks** under it: a title, an optional description and
  acceptance criteria, and a status the operator alone moves (`open → in-progress → review → done`, with `blocked` and an explicit
  reopening; an agent finishing a run never changes it). The workbench gains a project/task cluster in the worktree bar, a task picker
  (`T`), and a **Task** view beside Conversation and Changes with the run strip, STOP and the unsent draft docked under all three.
  `endo task list|add|status` read and change tasks without a workbench. Tasks live in `<root>/develop/tasks.json` (`endo.develop-tasks.v0`),
  separate from the evidence: written atomically under a lock with per-task revisions (a stale edit is refused, never merged), bounded,
  owner-only, and unreadable (reported, never overwritten) when malformed or reached through a link. A **session reference** is explicit,
  built by the broker from its own state, scoped to its launch, and historical after a restart. The routes are inside the existing broker
  behind the pairing grant (`GET workspace`, `POST workspace/tasks/…`), add no command, and are absent from `endo studio`. A launch in a directory
  other than the registered one shows the tasks read-only. See [docs/develop-tasks.md](docs/develop-tasks.md). Tested against the fake Pi and fake session
  fixtures, plus one local smoke with the installed Pi 1.4.0 (a task created and the session linked; no prompt, no model, no approval); not a conformance claim.
- **Upstream-change assessment in `endo harness status`:** after a harness changes, status explains it from the recorded
  registry, read-only and without examining the executable: the previous and current runtime, which identity facts differ,
  each capability's standing before and now with every dependency that changed (identity, confidence, adapter, mapping,
  suite, check definition, configuration), what re-establishes it (offline check, authorised live study, or a release
  review), and a ladder of claims that keeps "protocol checked" and "capability qualified" apart from "behaviour compared"
  and "reproducibility established", which no check reaches. A standing is never reported stronger than recorded; evidence
  this Endophasia build no longer accepts is shown as unverified, and `endo doctor` now marks such capabilities stale. The
  logic is runtime-neutral (`runtime/contracts/harness-assessment.ts`); no record type was added. `harness check` now
  reports inconclusive local results instead of leaving them silent. See [docs/harness-upgrades.md](docs/harness-upgrades.md),
  the [Pi 1.0.4 → 1.4.0 case study](docs/pi-1.4.0-upgrade.md) and [docs/upstream-boundaries.md](docs/upstream-boundaries.md).
- **Model-provided reasoning in the DEVELOP live workbench:** where Pi supplies reasoning as structured `thinking` blocks (for a local
  model behind llama.cpp, its `reasoning_content`), the conversation shows it in the runtime's order, labelled *Model-provided
  reasoning*, folded by default, with a **Folded | Shown** display preference (memory only; it never changes the model's thinking
  setting) and per-trace opening. The message being written is shown as of the last read and replaced by the completed message.
  Redacted reasoning is shown as withheld; `<think>` tags in ordinary text are never treated as reasoning. Memory only, bounded per
  block, message, page and in all, served only to the paired page, cleared with the session, never in evidence or logs (a test scans
  the store with a real Pi). Wire: `endo.workbench-transcript.v1`; the session surface gains a harness-neutral `live-reasoning`
  action. See [docs/develop-reasoning.md](docs/develop-reasoning.md).
- **Field, second iteration (the night survey):** a near-black ground for OLED screens, the contour field in phosphor-like ink (the
  reported hue only while a reported run is re-read, amber high ground while the terminal is waited on), a dark clearing for the
  conversation, a horizon line under the run strip carrying the field's state, sessions in a drawer and a closable changes/context
  dock (**Focus**) during a live session, and a wider measure on large screens. See [docs/develop-field.md](docs/develop-field.md).
- **Field, an optional appearance for DEVELOP:** an **Instrument | Field** switch in the top bar (DEVELOP only; Instrument stays the
  default). Field draws the same workspace, state and controls as a survey sheet: a slow contour field in text behind the work (Canvas 2D,
  loaded on demand, GPU not needed), a reading surface with a measure, and, where there is nothing to read yet, a ledger of what is
  **known**, **not known**, **possible here** and **yours**, each line with its provenance mark. The field's motion comes from typed state
  only (`model/field.ts`): a run Pi reports open flows only while the page is re-reading it; a recording never moves; an unreachable broker is
  drawn broken, not ended; a request awaiting terminal approval holds the field and shows a text beacon that names the terminal; reading
  changes stills it. A legend says what the field shows; it pauses on request, under reduced motion, and while the page is hidden. Nothing is
  persisted (the page has no storage), no route, hook or dependency was added, and the one animation-frame loop is confined to the renderer
  by a source test. See [docs/develop-field.md](docs/develop-field.md).
- **Project and worktree context, and a read-only Changes review, in the DEVELOP live workbench:** a worktree bar (repository, branch or
  detached/unborn HEAD, short commit, per-area counts) above the run strip; a Conversation | Changes switch in the centre with unified
  diffs of staged (HEAD → index), unstaged (index → working tree) and untracked files, previous/next file, and `j`/`k`/`Esc`; the changed-file
  inventory and the repository's other worktrees (places, not sessions) in the context column. The directory is the one Pi was launched in
  (configured, then read with Git): a recorded Pi or DSH session still has no project, and nothing says who changed a file. Two GET routes
  behind the workbench grant (`project`, `project/diff`) with a fixed query shape and no browser-supplied path; Git is run with a fixed list
  of reads that run no program a repository names (fsmonitor, filters, textconv, external diff, hooks, pagers), take no lock and write nothing
  (plumbing, not `git diff`, which rewrites the index), under timeouts and output caps, with symlink and scope checks, display-safe names, and
  a revalidation that refuses a diff once the working tree has moved on. Nothing is polled; the last confirmed facts stay, marked out of
  date or unconfirmed. The live view now fills the window (the conversation scrolls between a pinned header and a docked composer), the composer stays
  editable during a run, the sessions list is a drawer at laptop widths, and the privacy of live text is stated once instead of under every
  message. See [docs/develop-project-review.md](docs/develop-project-review.md).
- **Neutral DEVELOP session surface (`endo.develop-session-surface.v0`):** one presentation contract for a session whatever produced it, with a
  source-qualified key and its scope kept apart from the display alias, ownership, observed/reported/recorded status claims that are never
  merged, live/recorded/unavailable observation, separate observe/control/coordinate capabilities (every action present, a reason for each
  that is not supported) and independently qualified parent/child edges. The live Pi workbench, recorded Pi and recorded DSH sessions are
  projected into it in the browser, with no change to any server response, and DEVELOP now shows a live-or-recorded tag per row and a
  source, ownership and offers block per session. Offers are descriptions: the composer and STOP still follow the broker's own offers and
  its admission. Two test-only shapes (an externally owned session; a meta-harness job with two children) show external and hierarchical
  sessions can be represented without inventing observations or authority. See [docs/develop-session-surface.md](docs/develop-session-surface.md).
- **STEER, QUEUE and STOP from the DEVELOP workbench:** the composer gains Steer and Queue modes (never switched for the operator,
  each showing its delivery semantics) and STOP sits in the run strip. They drive the existing intervention desk and chain, behind the
  same terminal approval for every one: the page only requests, the operator types `APPROVE STEER|QUEUE|STOP <digest prefix>` on the
  attached terminal (recorded as `confirmation: "terminal-phrase"`, origin `operator-workbench`). Offered only for an open run on the
  live session and an admitted capability, with the reason when not. Cards in the conversation keep requested, approved, sent, Pi's reply,
  consumption and the run's end apart: acceptance is not consumption, consumption is checked only on request against the proxy capture
  (and is not established without one), and a run's end is what Pi reported, never attributed to the request. A lost reply is "outcome
  unknown", not refused. One approval waits at a time; a duplicate STOP returns the pending one; the desk tells the broker before it
  records consequences, so nothing is approved after they are written. Steer and queue text is kept in `<root>/interventions/` before
  approval, as `endo steer` does. See [docs/develop-workbench.md](docs/develop-workbench.md#13-slice-b-steer-queue-and-stop-through-the-broker).
- **DEVELOP live workbench for one governed Pi session (opt-in):** `endo harness attach <root> --control --workbench` serves the Studio
  page on its own loopback address behind a small command broker. The page shows the live connection and run state the broker
  reports, a private in-memory conversation (never written to evidence or any read route; Pi keeps its own session file), and can
  request one new prompt, which is sent only after the operator types its exact phrase on the attached terminal. The prompt has its own
  record chain (`workbench.prompt-*`, by keyed digest only). Pairing by a one-time terminal code, a single in-memory grant, exact
  same-origin guards, closed routes, no shell, no PTY, no raw RPC. `endo studio` remains read-only (its server gains only a constant
  "no workbench" status answer). OMP and streaming are not built. See
  [docs/develop-workbench.md](docs/develop-workbench.md).
- **Develop workspace (read-only session desk) in Endophasia Web:** browse the recorded Pi and DSH sessions in a store, group them by
  source, select one and read its recorded lifecycle state (as recorded, never as a live process), counts, positions, per-run usage as
  reported, and its events in storage order with provenance marks, with explicit paging, client-side filters that say they cover only
  what is loaded, and hand-offs to Observe and Compare. Two new GET routes (`develop/sessions`, `develop/session/<selector>`) with
  versioned, validated presentations (`endo.cockpit-develop-sessions.v0`, `endo.cockpit-develop-session.v0`), selectors and cursors bound to
  their own purpose and to the verified log generation, and the timeline's own withholding of arguments, results, prompts and paths. No
  write path, polling, project inference or execution authority. See [docs/studio.md](docs/studio.md#develop-workspace-read-only-session-desk).
- **AA-LIVE-001 result (research):** the first real matched two-turn A/A ran once against the pinned llama.cpp build and
  model: `COMPLETE-UNDER-DECLARED-ASSUMPTIONS`, 4 of 4 slots, 8 of 8 requests bound, server binary `MATCH`, cleanup
  confirmed. Redacted summary and limits in
  [research/governed-initial-continuation/aa/RESULTS.md](research/governed-initial-continuation/aa/RESULTS.md). Harness
  validation only: not model parity, not attestation, no noise floor.

### Fixed
- **DEVELOP: a STOP no longer waits behind an unapproved steer or queue, and the evidence check no longer holds the workbench:** requesting a
  STOP while a STEER or QUEUE awaits terminal approval now supersedes it. The STOP's proposal is recorded first (if that fails nothing is
  disturbed), the pending request is cancelled with a recorded `not-authorized` refusal whose detail says it was superseded, its terminal
  question is released before the STOP asks its own, and anything typed for the cancelled request is discarded. The STOP still needs its own
  exact `APPROVE STOP` phrase, and every gate is checked at dispatch; a request already approved and waiting for Pi is never touched.
  *Check evidence* now returns at once and runs as a bounded, resumable scan in slices that yield to the event loop, with limits per slice,
  per check, per request (one at a time, a cooldown) and overall; an incomplete check (a limit, an unreadable body, a closing session)
  establishes nothing, and `intervention.consumed` is still written only when the capture shows the message one more time, once. The close-time
  check still reads the whole capture; a body it cannot read is now reported rather than skipped. A pending prompt approval still blocks STOP,
  and a cancelled steer's text stays in `<root>/interventions/`. See
  [docs/develop-workbench.md](docs/develop-workbench.md#14-stop-priority-and-bounded-evidence-checks).
- **Task-owned launcher now waits for the model mapping (research):** a real llama.cpp server listens before it loads its
  model, but the launcher inspected the process the moment the listener appeared and required the model to be mapped, so
  it refused a real server. It now waits, inside its startup deadline and under the same cancellation, for the first
  model mapping and then runs the unchanged inspection; a server that exits, never maps, or times out is ended. Found by
  the first real launch attempt (refused before any request). AA-LIVE-001 revision 3 records it.

### Added
- **AA-LIVE-001 preflight (research; read-only):** pre-registration, local environment qualification, recovery and
  dependency identity of the historical pinned llama.cpp build (build 11518, commit `1f8fa5231`), `--fit off` profile
  assessment and go/no-go for the first real matched A/A, in
  [research/governed-initial-continuation/aa/LIVE-PREFLIGHT-001.md](research/governed-initial-continuation/aa/LIVE-PREFLIGHT-001.md).
  The operator's printed outcome now states the server-binary status, so a study with an unpinned executable is not
  presented as a pinned one. No server or inference was run.
- **Terminal-governed A/A operator (research; fakes only):** `research/governed-initial-continuation/aa/operate.ts --inspect|--run <config>` (a research script, not an `endo` subcommand) connects the
  task-owned server lifecycle, a bounded read-only `GET /health` readiness gate, the governed two-turn A/A study with real
  procfs admission, and fresh-process verification behind typed terminal approvals (one for the server, one per turn). `--run`
  refuses unless stdin and stdout are the controlling terminal; there is no approval flag, environment variable or unattended
  path. SIGINT/SIGTERM/SIGHUP, EOF and every failure path stop the owned server exactly once and report `cleanup-unconfirmed`
  rather than success when that cannot be confirmed. Exercised only with a fake relay, Pi and endpoint through a real
  pseudo-terminal; no llama.cpp server or real inference. See
  [research/governed-initial-continuation/aa/OPERATOR.md](research/governed-initial-continuation/aa/OPERATOR.md).
- **Task-owned server provenance v0 (research; plumbing only):** a keyed `endo.research.aa.task-owned-provenance.0` record,
  an approval-gated launch/stop lifecycle function for a loopback server the launcher owns, a real-observation continuation
  admission hook with per-turn sidecars bound to the request-body digest and dispatch marker, and an offline fresh-process
  reader that reports record validity, observed process consistency, declared trust assumptions, unavailable host facts and
  study admission separately. `OWNERSHIP_UNVERIFIED` is never upgraded. Tested with fake executables, Pi and endpoint only:
  no real server or inference, no operator command. See
  [research/governed-initial-continuation/aa/TASK-OWNED-PROVENANCE.md](research/governed-initial-continuation/aa/TASK-OWNED-PROVENANCE.md).
- **React Compare workspace (source builds and tested tarballs):** discover eligible Pi/DSH recordings, explicitly select
  A/B through opaque generation-bound selectors, load bounded candidate pages, and inspect authoritative per-layer verdicts,
  divergent entries, qualifications, ordering assessment and B-minus-A deltas. Unknown/malformed responses, invalid selections,
  cancellation, pacing and stale request completions fail closed. Observe state and its single initial snapshot request are
  preserved; navigation triggers no extra Observe read. Native keyboard controls, evidence disclosures and narrow layouts
  retain the Studio security and accessibility model. No new comparator, backend API or runtime control is added.
- **Merged Compare presentation and APIs (PRs #69 and #73):** `endo.cockpit-trajectory-comparison.v0`
  (`protocol/cockpit-comparison.ts`) and `projectEndoCockpitTrajectoryComparisonV0` preserve the existing comparator's
  `EXACT` / `DIVERGED` / `UNAVAILABLE` verdicts per layer, keep tool calls apart from tool results, avoid cross-layer
  divergence or event pairing, leave unavailable deltas unset, and withhold store paths and content-committing digests as
  keyed tokens. The projection is registered and served through guarded read-only comparison APIs. See
  [docs/cockpit.md](docs/cockpit.md#the-trajectory-comparison-presentation-implemented-and-served).
- **Merged Compare candidate discovery (PR #74):** a validated, bounded and paginated candidate presentation reports eligibility
  and supplies generation-bound opaque selectors for selected comparisons. Selectors become invalid when the verified
  store generation changes; candidate rows use privacy-safe display identities. The React Compare workspace consumes this contract.
  See [docs/cockpit.md](docs/cockpit.md#compare-candidate-discovery) and
  [docs/studio.md](docs/studio.md#compare-workspace).
- **Merged DSH study, importer and CLI (PRs #70–72):** the version-pinned native conformance study covers a fidelity matrix over
  all 62 persisted event types and five retained sanitised captures from DSH `dsh-v0.2.1-rc.2`. This is version-pinned
  evidence, not general-version conformance. `adapters/dsh-native/` reads one persisted Session format-4 directory into
  the event store with verified append-only re-import, keyed digests, qualified lifecycle/tool mapping, an
  `endo.trajectory.v1` projection and `endo.dsh-native-loss-accounting.v0`. PR #72 exposes this offline, read-only path as
  `endo dsh import` and `endo dsh loss-accounting`. It does not drive, resume, attach to or sync DSH;
  DSH tool requests do not establish execution, and DSH-written crash closers are not `lifecycle.interrupted`.
  See [docs/dsh-native-attachment.md](docs/dsh-native-attachment.md) and
  [docs/dsh-native-importer.md](docs/dsh-native-importer.md).
- These source-tree additions, along with the newer React Observe frontend, are absent from the npm registry artifacts
  for `endophasia@0.1.0-alpha.1` and `endophasia@0.1.0-alpha.2`; alpha.2 contains the earlier browser page.
- The Studio frontend: a React/TypeScript application bundled by `esbuild` into `dist/studio-ui/` (content-hashed files and a manifest
  that the host checks, file for file and byte for byte, before anything starts), served through the same hardened server. Its
  **Observe workspace** reads the one recorded snapshot and shows an overview of the recorded window, the runtime, the capability state
  with its limits, the timeline in storage order with an evidence-first inspector, and the condition of each source, each on its own;
  loading, empty, absent, degraded, unopenable, withheld, unsupported-version, failed and paced reads are each said differently, and a
  window is never presented as the whole log. It makes one read at open and one per explicit action, and polls nothing. Responsive, with a
  modal inspector below 1024 px that carries the source warnings with it. Capabilities and Evolve remain marked as unavailable and show nothing. See [docs/studio-ui-architecture.md](docs/studio-ui-architecture.md) and
  [docs/cockpit-ui.md](docs/cockpit-ui.md).
- `@fontsource/ibm-plex-sans` and `@fontsource/ibm-plex-mono` (build-time only; their licence notices are packed in `dist/licenses/`).

### Changed
- Studio, Observe: a selection bar above the table with **Show in table** (reveals the open event's row in the table's own scroller, with no
  read) and, when filters hide the open event, **Clear filters that hide it** (clears only the filters that exclude it); the pager says why a
  move is not available; the inspector is a short invitation with the reference as collapsible sections (a closed *Reading guide* beside a
  selected event); long identifiers open in place and displayed identifiers can be copied; the left rail and right panel are more readable
  and the three-column layout starts at 1360 px.
- The licence is now the **Apache License 2.0** (it was MIT). `0.1.0-alpha.1` and `0.1.0-alpha.2` were published under MIT and remain available under it; the
  Apache License applies from this change onward.
- `endo studio` now serves the Studio frontend. The earlier page (`cockpit-ui/`, `dist/cockpit-ui/`) is retired in the same change, with
  its browser, source and model tests moved onto the new frontend and not dropped. The command's arguments, address line, exit codes
  and key handling are unchanged. `npm run cockpit` serves the same frontend; `build:cockpit-ui` is replaced by `build:studio-ui`.
- The page policy gains `font-src 'self'` and the server can serve `.woff2` files, so a bundled typeface can load; no remote or
  `data:` font is admitted.
- The host reads one kind of frontend and checks it against its manifest; names are held to the server's 64-character limit and sizes
  are checked before a file is read.

## 0.1.0-alpha.2

The **Studio alpha**. It adds a read-only browser interface, `endo studio`, to the operator alpha, together with the observation
bridge and local server beneath it. `0.1.0-alpha.1` does not contain Studio. Scope, evidence, limits and the publication procedure:
[docs/release-0.1.0-alpha.2.md](docs/release-0.1.0-alpha.2.md) in the repository.

### Added
- `endo studio [<root>] [--root dir] [--port n] [--key-file path]`: Endophasia Studio, a read-only browser interface over a recorded
  store, served by the installed package on `127.0.0.1` only behind a private per-launch address printed once. Today it shows one
  observation page: the recorded runtime identity and its changes, the capability states with their reasons and limits, the event
  timeline in storage order, and the condition and provenance of each source, with filtering, paging and an explicit refresh. It
  writes nothing to the store, starts and steers nothing, does not poll, and reads no private model reasoning. The page is built into
  the package (`dist/cockpit-ui/`), so no checkout, build step or network is needed. The first launch creates its own digest key
  (`cockpit-digest-key`, mode 0600, beside the installation key) and says so. Stop it with Ctrl-C (SIGINT) or SIGTERM: exit 0. Exit 1
  means it could not start; exit 2 an invalid invocation, which it refuses before creating or starting anything. See
  [docs/studio.md](docs/studio.md).
- The observation bridge (`cockpit/`): read-only contracts and deterministic projections over the recorded evidence, a library
  with no command of its own ([docs/cockpit.md](docs/cockpit.md)).
- The package smoke test (`npm run test:package`) can be pointed at an exact artifact, `--package <tarball|name@version>`, with
  `--expect-integrity <sha512>`, so the file an owner publishes is the file that was tested. It now also runs the installed Studio
  (page, assets, API, refusals, shutdown, a taken port, SIGKILL, the store unchanged), the installed `trajectory diff`, loads
  `replay` and `proxy`, packs twice to compare, and scans the installed files for private keys and builder paths.
  `ENDO_REQUIRE_BROWSER=1` makes a missing Chromium a failure; CI sets it.

### Changed
- **A log file that exists but cannot be read now raises an error** (`EndoLogUnreadableErrorV0`) instead of being read as empty. An
  inaccessible store was previously indistinguishable from a valid empty one (`0.1.0-alpha.1` printed `endo status` and `harness
  overview` for it as an empty store, exit 0), and a writer could append to a log it had never seen. Studio shows such a store as
  *unopenable*; the commands that read the event log (`endo status`, `harness overview`, ...) fail with "the log cannot be read
  (EACCES)" and exit 1. A log that does not exist is unchanged.
- The keyed-digest shape rules and the public fixture-key table moved to `protocol/keyed-digest-shape` so the bridge's validators
  can share them. The values are unchanged and both modules re-export them.
- `package.json` publishes under the `alpha` dist-tag by default (`publishConfig.tag`), so a prerelease cannot move `latest` by
  omission.
- CI: the `package` and `acceptance` jobs fail rather than skip when Chromium is missing, and a `package-floor` job builds, packs and
  installs on the lowest supported Node (22.19.0).

### Documentation
- The README is now an introduction (what Endophasia is, Studio, a quick start, what works today with the evidence behind each row,
  one architecture diagram, the research direction and an index). The long design and research material it carried moved,
  unchanged except for relative links, heading levels, a status banner and the corrections each page states (`docs/status.md` lists its own), to [docs/vision.md](docs/vision.md), [docs/attachment.md](docs/attachment.md),
  [docs/observe.md](docs/observe.md), [docs/evolve.md](docs/evolve.md), [docs/roadmap.md](docs/roadmap.md) and
  [research/epistemic-alignment-experiment.md](research/epistemic-alignment-experiment.md).
- Corrected: the install instructions no longer imply that the published `0.1.0-alpha.1` contains `endo studio`. It does not; the
  source tree carried the same version string until this version was prepared.

### Verified
- On the CI image (Ubuntu 24.04), as an installed npm tarball: the packaged CLI and Studio under plain Node with TypeScript stripping
  disabled, on the newest Node 22.x and on the 22.19.0 floor, against a fake Pi; the operator loop against a real Pi 1.0.0 with a
  local fake model endpoint (no provider, no credentials) on the newest Node 22.x; and the installed page loaded in Chromium over
  each recorded store.

### Not claimed
- Any Pi version other than 1.0.0, any other runtime (ACP agents, OMP, OpenClaw) or platform; behaviour against a live model
  provider; model-internal observation; any Studio mode other than the one observation page; live updates; forkable checkpoints. A
  full `endo replay` round trip from the installed package is covered from source only.

## [0.1.0-alpha.1](https://github.com/noctem-o/endophasia/releases/tag/v0.1.0-alpha.1) (released 2026-10-08)

The first alpha of Endophasia: an **experimental research instrument**, not a stable product. It attaches to a
user-installed agent harness (Pi) and records what it observes in a durable store. It does not install, upgrade or patch
Pi. See [docs/install.md](docs/install.md) and [docs/release-alpha.md](docs/release-alpha.md).

### Added
- A distributable `endo` CLI: compiled JavaScript, no runtime npm dependencies, `--help` and `--version`.
- `endo doctor [--root dir] [--pi path] [--attachment a] [--json]`: a read-only first-run diagnosis (Node, Pi
  discovery, store and key locations, recorded identity and capability evidence copied as recorded). It installs
  nothing, starts no session, calls no provider and writes nothing.
- A default store root (`ENDO_STORE_ROOT`, else `$XDG_DATA_HOME/endophasia/store`, else
  `~/.local/share/endophasia/store`), accepted as `--root dir`, the positional `<root>`, or neither by `status`,
  `events`, `ingest`, `ledger`, `artifacts`, `harness *`, `steer *` and `trajectory show`. `trajectory diff`, `replay`,
  `proxy` and `experiment` still take explicit stores.
- The installed Pi loop: `doctor` → `harness check` → `harness attach` → `harness status`/`overview` →
  `trajectory show`. `attach` reports whether Pi accepted a prompt and whether the run was seen to settle, the Pi
  session id as reported, and the next read-only commands.
- Acceptance from the installed tarball: against a fake Pi and fake model endpoint (CI `package`), and against a real
  Pi 1.0.0 with a fake model endpoint (CI `acceptance`). No credentials and no provider are involved.

### Verified
- Pi 1.0.0 (the verified baseline) on the CI image (Ubuntu, Node 22).

### Not claimed
- Any other Pi version, runtime or platform; stable multi-runtime support; behaviour against a live model provider
  (live studies need `--authorize-live-study` and may incur cost); model-internal observation; a cockpit.

### Changed
- `endo status`, `events`, `ledger`, `artifacts`, `harness *`, `steer *` and `trajectory show` use the default store
  when given no root. Naming the root twice is a usage error. A single argument to `trajectory show` is a session id.
