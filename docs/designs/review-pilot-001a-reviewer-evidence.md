# REVIEW-PILOT-001A: governed reviewer isolation and controller-observed evidence

*   **Status:** Implemented on a draft branch stacked on #228 (`develop/endo-dispatch-001`). Not merged. Engineering validation only:
    no independent review, no live provider run.
*   **Date:** 2026-12-19
*   **Scope:** controller-observed Git evidence around governed adapter dispatch; a reading that keeps six kinds of statement apart.
    No new privilege, mount, sandbox or authority. No change to who may dispatch, approve or accept.

## The question

> When a reviewer is sent an immutable candidate, can Endophasia say what workspace and commit it was given, whether read-only access
> was enforced, what Git state existed before and after, whether a write or an isolation failure was detected, and what stays
> unverified?

**Partly.** After this slice Endophasia records, once per point and bound to the dispatch's authorisation, what Git showed of the
authorised worktree at three points, and reads them back against the declared intent, the pinned candidate and the harness's own
report. It still cannot say that the reviewer *could not* write: no operating-system boundary on a reviewer's writes is observed for
either harness, and the reading says so on every call.

## Decision

### A. Enforcement: none is claimed, and none is added

| Harness | What exists | What it is | What it is not |
| :-- | :-- | :-- | :-- |
| Codex | `--sandbox read-only`; `thread/start` reports the effective sandbox, and `adapters/codex/checks.ts` refuses a session whose report differs from what was asked. #228 refuses a read-only dispatch unless that report says `readOnly` (`access-not-enforced`), before asking and again after approval. | **Harness-reported** restriction, enforced (if at all) by Codex's own sandbox inside the Codex process tree. | Observed by Endophasia. And conditional: Codex runs `approvalPolicy: on-request`, and Endophasia forwards `item/fileChange/requestApproval` and `item/commandExecution/requestApproval` to the operator with a one-time `accept` (`adapters/codex/native-approvals.ts`). An accepted approval is Codex's documented way to act outside the sandbox. Not exercised live here. |
| Pi | No read-only report and no read-only boundary for a workbench session. #228 sends a read-only Pi reviewer with `read-only INTENDED, NOT ENFORCED` in the question. | **Operator-declared intent** only. | Anything else. |
| Pi (attested Everyday) | `cli/attested-pi.ts` runs Pi under bubblewrap in its own user scope, with a read-only *snapshot* of an admitted workspace at `/work`, `--no-tools`, no extensions, and only the fixed local relay model (128 completion tokens). | A real OS boundary, attested from `/proc`. | A reviewer: it has no tools to read the candidate, no provider route, and is used only for Everyday launches without `--project` or `--prompt`. |

**Decision: do not build a Pi reviewer sandbox in this slice.** A useful one needs read tools (`--tools read,grep,find,ls`), a provider
route and its credential inside the boundary, and a read-only bind of the candidate. The provider route and credential are a new
privilege inside a boundary whose present guarantee rests on having neither; the read-only snapshot would also have to be bound to
the candidate's tree rather than to a copy made at launch. That is a design of its own (see [Remaining work](#remaining-work)).
Building half of it would produce exactly the confusion this assignment forbids: a mount that looks like enforcement while the agent
keeps a shell, a provider and the home directory.

So the records carry `access.osEnforced`, whose only v0 value is `not-established`. The validator refuses any other value, so no
record and no reading can claim enforcement until a later schema adds one together with the code that observes it.

### B. Observation: three points, bound to the authorisation, written once

`protocol/develop-adapter-observation.ts`, `storage/develop-adapter-observations.ts`,
`<root>/develop/adapter-observations/<attemptId>.<point>.json`:

| Point | When | Recorder | Trigger |
| :-- | :-- | :-- | :-- |
| `pre-transport` | after the dispatch is committed (route claimed, authorisation written, coordination lock released), before the pre-transport revocation check and the harness write | the dispatching terminal (`controller`) | `dispatch-committed` |
| `post-transport` | after the harness write returned or threw, and after the outcome record is written. The turn may already be running. | `controller` | `transport-returned` / `transport-threw` |
| `after-run` | when the operator runs `endo assign observe --attempt <id>` | `operator-cli` | `operator-command` |

Each record holds: an `endo.obs.<hex>` id; the attempt, `authorizationId`, `proposalDigest`, assignment id and the **approved**
assignment revision (the authorisation's, not the revision commitment advances to); the directory Git was asked about (the authorised
canonical worktree path); the repository it was verified to be in (`expectedCommonDir`: a registered sibling's common directory,
else the pinned Git candidate's); the pinned candidate as the coordination file names it (commit, tree, common directory); the declared
access intent; the harness's own sandbox report as sampled by the recorder (`read-only`, `writable`, `not-reported`, or `not-sampled`
for `endo assign observe`, which holds no harness); `osEnforced: "not-established"`; and the observed state itself.

The observed state is exactly the existing workbench observation's (`EndoObservationResultV0`, `adapters/git/state-observer.ts`):
HEAD's commit, tree and branch; worktree and common directory as Git resolved them (real paths); every staged, unstaged, untracked or
conflicted path with its blob id and mode; flags for index entries Git hides and submodules; `complete` and `digest` re-derived by the
validator. Its validator is now exported and shared, not copied.

**Why a separate record, not `before-send`/`after-run` in `develop/observations/`:** those are bound by validation to a workbench
send's `proposalId` and its `events.log` authorisation event id. An adapter dispatch has neither (E2 §5 item 1). Writing one would
mean inventing an event id. A separate directory also keeps every existing reader of `develop/observations/` and
`develop/adapter-authorizations/` unchanged: none of them sees a record it does not know.

**Why the observations never gate the dispatch.** A gate after commitment needs an abort record, and the abort record's vocabulary is
about the assignment's state (`revoked`, `revision-changed`, ...), not the worktree's. Recording a worktree refusal there would
misstate why. #228 already refuses a reviewer whose worktree is not clean at the candidate, at planning and again after approval; the
pre-transport observation covers the remaining window and reports it. Gating on it is listed below as a possible follow-up.

**Why `after-run` is the operator's.** The dispatcher returns when the harness accepts the prompt; the turn's end arrives later, through
the harness's own events, on the terminal. v0 wires no automatic run-end point, and the protocol admits no run-end trigger, so no record
can claim one. The reading always adds `after-run-timing-not-established` for an operator-command observation.

### C. The reading: six statements kept apart

`endo assign evidence --attempt <id>` (`readEndoAdapterDispatchEvidenceV0`, read-only, runs no Git) prints
`endo.develop-adapter-dispatch-evidence.v0`:

| # | Section | Source | Never means |
| :-- | :-- | :-- | :-- |
| 1 | `operatorDeclared` | the coordination file, now | that it held |
| 2 | `controllerObserved` | the three records, each checked against the authorisation (`binding: matches / mismatch / unchecked`) | authorship; that nothing happened between two points |
| 3 | `osEnforced` | nothing: always `not-established` | — |
| 4 | `harnessReported` | the records' samples of the harness's own report | enforcement observed by Endophasia |
| 5 | `agentReported` | advisory reviews naming this attempt, with their fixed `advisory-agent-review` / `agent-reported` standing | a receipt, a check, acceptance |
| 6 | `operatorAcceptance` | the task's status, now | anything a review or observation did |

Derived per point: `workspace` (`matches`, `differs`: Git resolved the directory to another worktree or repository, which is how a
path swapped for a symlink shows; `unknown`), `target` (`at-candidate-clean`, `at-candidate-with-changes`, `at-candidate-incomplete`,
`other-commit`, `other-repository`, `not-a-git-candidate`, `no-target`, `unknown`). Between points: `changed`, `no-difference-observed`,
`different-worktree`, `not-comparable-incomplete`, `not-comparable-missing`. A moved HEAD, a different set of status entries, different
areas at a path or different content read at a path is a change; an unread path, a truncated list or hidden index entries leave it
`not-comparable-incomplete`, never `no-difference-observed`. A missing, damaged, unavailable or misbound record is never compared.

`gaps[]` lists, in a fixed order, what is missing or contrary. `notEstablished[]` is always printed and says what no record here shows:
that the reviewer could not write; that nothing was written between two identical snapshots (a file written and removed, a commit made
and reset, a write outside the worktree); who wrote any byte; that the run had ended at an operator-command point; that any review
finding is true; that each record was written only by its named writer; acceptance.

`endo review record --attempt <id>` now fills the review's long-standing `checkout.preObservationId` / `postObservationId` with the
dispatch's `pre-transport` and `after-run` ids, when each is present and bound to that attempt's authorisation. A reference only: the
review's standing is unchanged.

## Guarantees demonstrated (engineering validation, this host)

| Claim | Shown by |
| :-- | :-- |
| The pre/post-transport records exist for every dispatch that reaches transport, from both real terminals | `tests/develop-dispatch-e2e.test.ts` (Codex builder and Pi reviewer on PTYs) |
| A read-only Pi reviewer is recorded as intent only: no harness report, `osEnforced: not-established`, and both gaps listed | `tests/develop-dispatch-e2e.test.ts` (`endo assign observe`, `endo assign evidence` on the real CLI) |
| A real write by the harness process into a worktree it reported as read-only is detected by the next observation | `review-pilot-001a.test.ts` C1/C2 (fake Codex process reports `readOnly`, writes) |
| A harness report turning writable is recorded as such | C2 |
| A HEAD moved, or a dirty tree, after approval and before the send is reported | C4 (two cases) |
| A worktree path swapped for a symlink to another repository is reported as another worktree | C6 |
| A superseded candidate is reported, and the records keep the one the reviewer was given | C5 |
| Writes made and undone inside the run are NOT detected, and the reading does not say "unchanged" | C7 (negative control: the harness logs its writes outside the tree) |
| Interrupted transport, a controller killed before the first point, a timed-out Git, an unwritable store: each stays unknown/damaged, never success | C8 (four cases) |
| A record claiming OS enforcement, a misnamed record and a misbound record are refused or set apart | C9 |
| An advisory review claiming host-verified passing tests stays agent-reported; neither a review nor an observation placed in `develop/receipts/` reads as a receipt | C10 |

Nothing here is operating-system enforcement, and no test treats it as such.

## Compatibility with #228

*   **Stacked.** This branch starts at #228's head `0289e5d510`. It depends on #228's `cli/assignment-dispatch-terminal.ts`, its
    `observeReadOnly`/`accessEnforcement` plan fields and its `builder-commit` fake scenario; it changes none of #228's refusals.
*   **Dispatcher:** one optional option (`observe`) and one new member on the `transport` and `aborted-before-transport` outcomes
    (`observations`). Without `observe`, behaviour and records are #228's exactly. Planning, approval, commitment, abort and outcome
    records are untouched; the pre-transport observation sits between #228's `beforeTransportWrite` hook and its revocation check, which
    widens window W2 by one bounded Git read (≤ 30 s).
*   **Terminals:** Pi (`cli/workbench.ts`) and Codex (`cli/codex.ts`) pass the hardened Git observer. The JSON summary line gains
    `observations`; the accepted/unknown sentence gains one sentence.
*   **Merge order:** #228 first. If #228 changes before merging, this branch must be rebased on it, not the other way round.

## Remaining work

| Item | Status |
| :-- | :-- |
| An OS-enforced read-only reviewer (Pi or Codex) | **Not implemented.** Needs its own design: a bubblewrap profile with the candidate's tree bound read-only, read-only tools, and a provider route and credential admitted into the boundary under a new, explicit authority decision. |
| Codex escalation through native approvals during a read-only review | **Not handled.** Options: refuse `fileChange`/`commandExecution` approvals in a session dispatched as a read-only reviewer, or record accepted native approvals in the evidence. |
| An automatic `after-run` point when the harness reports the turn ended | **Deferred.** Needs the terminal to match the turn to the dispatch's `turnId` (Codex) or run (Pi). A new trigger is added to the protocol only with that code. |
| Transient-write detection (inotify/fanotify during the run) | **Deferred.** A watcher could report events, but its silence would prove nothing (overflow, setup races, writes outside the tree); it would need the same "detector, not boundary" wording. |
| Gating the send on the pre-transport observation | **Deferred.** Needs an abort reason about the worktree, not the assignment. |
| Same-uid forgery of any record | **Unchanged.** All these files are writable by the account the agent runs as (H0 BLOCKED). |
