# REVIEW-PILOT-001A: governed reviewer isolation and controller-observed evidence

*   **Status:** Implemented on a draft branch stacked on #228 (`develop/endo-dispatch-001`). Not merged. Independently audited once
    (findings RP001A-F01 to F07 remediated, R02 to R04 disclosed below); the remediation itself has not been re-audited. No live
    provider run.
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
| `pre-transport` | after the dispatch is committed (route claimed, authorisation written, coordination lock released) and the pre-transport revocation check passed, before that check runs again and the harness write | the dispatching terminal (`controller`) | `dispatch-committed` |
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

**Why the observations did not gate the dispatch (as built in #231), and what gates now.** A gate after commitment needs an abort
record, and the abort record's vocabulary was about the assignment's state (`revoked`, `revision-changed`, ...), not the worktree's.
Recording a worktree refusal there would have misstated why. #228 already refuses a reviewer whose worktree is not clean at the
candidate, at planning and again after approval; in #231 the pre-transport observation covered the remaining window and only reported
it.

*Superseded by REVIEW-PILOT-001B-R (F04), a deliberate extension of the authority policy:* the abort vocabulary gained
`worktree-changed`, `write-overlap`, `target-changed` and `access-changed`, and the pre-transport observation now gates the send on a
**positive contradictory fact** only: the observed worktree or repository is not the authorised one, or (for a target-pinned
assignment) the checkout is at another repository or commit, or at the candidate with changes. The in-memory sample is a trusted input
to that decision; it is not a second independent Git read. Nothing absent or inconclusive aborts: a throwing observer, a missing
result, a stored record, or a sample that could not see everything (`at-candidate-incomplete`, gap
`pre-transport-candidate-inconclusive`, 001B-R2 A5) is reported and the send goes ahead. See
[the 001B design](review-pilot-001b-reviewer-authority.md#f04-revalidation-after-the-git-read-and-a-grace-inside-the-budget).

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
| 4 | `harnessReported` | the records' samples of the harness's own report. For Codex that is the effective policy Codex reported at `thread/start`, re-read at each point: Codex is not asked again, and a later `thread/settings/updated` is not seen | enforcement observed by Endophasia; a fresh reading of Codex's policy |
| 5 | `agentReported` | advisory reviews naming this attempt, with their fixed `advisory-agent-review` / `agent-reported` standing | a receipt, a check, acceptance |
| 6 | `operatorAcceptance` | the task's status, now | anything a review or observation did |

Derived per point: `workspace` (`matches`, `differs`: Git resolved the directory to another worktree or repository, which is how a
path swapped for a symlink shows; `unknown`), `target` (`at-candidate-clean`, `at-candidate-with-changes`, `at-candidate-incomplete`,
`other-commit`, `other-repository`, `not-a-git-candidate`, `no-target`, `unknown`), both against the assignment's fixed target and
repository in the coordination file when it is readable, not the record's own copies. Between points, three intervals (`duringRun`:
pre-transport to after-run; `duringTransport`: pre- to post-transport; `afterTransport`: post-transport to after-run, so a write after the
send is still seen when pre-transport is unusable): `changed`, `no-difference-observed`, `different-worktree`,
`not-comparable-incomplete`, `not-comparable-missing`.

Every definite difference is looked for first: a moved HEAD (commit, tree or branch); a path listed on one side and absent from the other
side's *whole* list; different areas at a path on two whole lists; different content read at a path listed on both. Any one is `changed`,
whatever else is incomplete, so a submodule, hidden index entries or a flood of new files (a list cut at 1,000 paths) cannot hide a write
that the lists do show. A truncated list is a subset of what Git showed, so a path missing from it proves nothing. Only when no difference
is found do a truncated list, hidden index entries, a submodule or an unread path leave the interval `not-comparable-incomplete`; never
`no-difference-observed`.

A record is this dispatch's evidence (`binding: matches`) only when it names the authorisation (attempt, id, proposal, assignment and
approved revision, worktree path) and, when the coordination file is readable, agrees with the assignment's fixed fields there (target
candidate with its commit, tree and repository; expected repository; access intent). Anything else is `mismatch`, listed with
`target-binding-inconsistent` when the coordination fields disagree, and never compared or counted. A missing, damaged or unavailable
record is never compared either.

The transport's end is one abort record or one outcome record naming the authorisation. An unreadable file at either name, both present,
or either naming another authorisation reads as `transport: damaged` (`unreadable`, `conflicting`, `misbound`) with
`transport-record-damaged`, never as a clean state. When the coordination file is unreadable, the read-only gaps still follow from the
records' declared intent, and reviews and the task are found through the authorisation's project and task; with no authorisation at all,
reviews are `not-read` (`reviews-not-read`), never an empty list.

`gaps[]` lists, in a fixed order, what is missing or contrary. `notEstablished[]` is always printed and says what no record here shows:
that the reviewer could not write; that nothing was written between two identical snapshots (a file written and removed, a commit made
and reset, a write outside the worktree, a write to a path Git ignores or to the ignore rules); who wrote any byte; that the run had ended at an operator-command point; that any review
finding is true; that each record was written only by its named writer; acceptance.

`endo review record --attempt <id>` now fills the review's long-standing `checkout.preObservationId` / `postObservationId` with the
dispatch's `pre-transport` and `after-run` ids, only when the attempt's authorisation is this project's and agrees with what the review
names (`--assignment`, `--worktree`), and only an observation bound to that authorisation (the same check as the reading) whose target is
the reviewed candidate. Otherwise nothing is referenced and stderr says why. A reference only: the review's standing is unchanged.

### D. One binding check, and a repository that may no longer be knowable (second-pass audit, R2)

**One contract.** `endoCheckAdapterObservationBindingV0(record, authorisation, reference)` is the only binding check. The dispatcher
(which writes the records), `endo assign observe` (after-run), the evidence reading and `endo review record --attempt` all take their
reference from `endoAdapterRecordReferenceV0(coordination file, assignment, authorisation)`. A record is checked for:

* its binding to the authorisation: attempt, authorisation id, proposal digest, assignment id and revision, directory = the authorised
  worktree;
* the authorisation against the assignment: the same assignment, project and worktree;
* the assignment's target candidate (kind, task, candidate and, for a Git candidate, repository, commit and tree);
* its declared access intent;
* the repository the worktree had to be in.

The record's own copies of these are claims, never the reference. Before R2, the review linkage checked only the first point and the
candidate ids. A record with a forged commit, tree and repository (A1), or a builder's record retargeted at a protected reviewer
candidate (A2), was linked into an advisory review even though the reading set it apart.

**Binding states.** `matches` is the only fully verified state, and the only one a review references.
* `repository-unverified`: everything else verified, but the repository has no independent reference (below).
* `assignment-unverified`: the coordination file is unreadable, so only the authorisation was checked.
* `mismatch`: not this dispatch's evidence.
* `unchecked`: no authorisation.

Each point also reports `repository`: `verified`, `not-applicable` (none was expected), `unavailable`, `mismatch` or `unchecked`.

**The repository after a sibling is unregistered (F08).** A registered sibling's repository lives only in its registration.
`unregisterWorktree` deletes that registration, no tombstone remains, and once the assignment has ended nothing prevents it.
Before R2 the reading then fell back to the candidate's repository (or none), so every valid historical record became a `mismatch`.

We looked for a durable dispatch-time record of the repository and found none:
* the authorisation record has no repository field;
* the proposal digest covers the worktree path but not the repository or the registration;
* the assignment keeps only `registration: "registered-sibling"` and the path.

The re-audit proposed falling back to the record's own `expectedCommonDir`. That is the record vouching for itself, so it is not used
as the reference. Instead:

* **Unavailable.** With no registration, or only one made after the authorisation (`registeredAtMs > recordedAtMs`: the path was
  unregistered and registered again), the repository is `unavailable`. The point is `repository-unverified`, the reading adds the gap
  `repository-identity-unavailable`, and the workspace relation is `path-only` (the repository is not compared).
* **Still strict.** The target, declared access, directory and authorisation binding are checked as strictly as before. Those
  references are immutable or write-once.
* **Records must agree.** Every record bound to the authorisation that makes a repository claim must make the same claim. A
  disagreement sets all of them apart (`mismatch`, gap `target-binding-inconsistent`), because which one is wrong cannot be told. An
  after-run point recorded once the repository is unavailable makes no claim (`expectedCommonDir: null`).
* **Disclosed limit.** A consistent rewrite of every record's repository claim is not detectable. It stays `repository-unverified`,
  never `matches`, and no review references it.
* **Reviews.** Reviews recorded while the registration stood keep their references (reviews are write-once). A review recorded
  afterwards references nothing, and stderr gives the reason.
* **Compatibility.** Existing records need no migration. A record written before R2 for a sibling whose registration was already
  gone claimed the candidate's repository; it now reads `repository-unverified`, not `mismatch`.

**Proposed future schema change (not made here).** Record the registered sibling's identity at dispatch time, inside the operator's
approval. Two candidate forms:
* a new authorisation-record field `workspace: { registration, worktreeId, commonDir, gitDir }`, included in the proposal digest;
* a write-once registration history (tombstones) in the coordination file.

Either would make the historical repository independently verifiable. Both change a record the operator approves, which needs its own
design and review, so R2 does not make that change.

**Abort records.** A transport abort record is `misbound` (transport `damaged`) when its `authorizationId` *or* its `assignmentId`
differs from the authorisation's. Before R2 only the first was compared.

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
| A write in a repository with a submodule or hidden index entries, or 1,005 new files (a truncated list), is a change; a branch switch at the same commit is a change | audit F01, F05 (real Git for the flood and the branch) |
| A write after the send is reported when pre-transport timed out, without a false not-at-candidate gap; an incomplete transport interval is a gap | audit F05 |
| A record with the right ids but another candidate commit, repository or expected repository is set apart | audit F03 |
| Unreadable, conflicting or misbound abort/outcome records read as damaged; an unreadable coordination file keeps the read-only gaps and still finds reviews and the task | audit F06 |
| A revoked assignment aborts without running Git; a revocation during the Git read still aborts; a slow Git read does not expire the committed dispatch | audit F04 |
| `endo review record --attempt` references only bound observations of the reviewed candidate (another candidate, a tampered directory: none) | audit F02 (real CLI) |
| A review never references a record whose target commit/tree/repository is forged (A1), nor a builder's record retargeted at a protected candidate (A2), nor one whose declared access differs | re-audit F02-A1, F02-A2, T01 (real CLI) |
| Closing a sibling assignment and unregistering (or re-registering) its worktree leaves its evidence usable and labelled `repository-unverified`, never `matches` or `mismatch` | re-audit F08 (real Git worktree) |
| After unregistering, a tampered target, declared access or a disagreeing repository claim is still set apart; a consistent repository rewrite stays unverified | re-audit F08 |
| A positive observation bound races the observer: called once, wait bounded, late rejection harmless; through the dispatcher a slow read is cut and the dispatch still sent; a spent bound never starts the observer | re-audit T01 |
| An abort record naming another assignment is misbound | re-audit item 4 |
| A workspace difference stays a gap on every usable observation (`matches`, `repository-unverified`, `assignment-unverified`), and never on a misbound, damaged or set-apart one | R2 acceptance audit F09 |

Each audit test was run against the unremediated source (`aec5e1c733`) first: 14 of the 15 failed there. The one that passed (a revocation
during the Git read) was already caught by the old order and now guards the new one. The audit's surviving mutation (dropping the binding
check in `review record`) now fails the F02 test.

The R2 tests were run against `9f4c59ef88` first: F02-A1, F02-A2, the declared-access test, both F08 lifecycle tests and the abort
test failed there. The timeout tests and the post-unregister tampering test passed there and guard the new code. The timeout tests
pass because the race was already correct and only untested. The tampering test passes because the old code set everything apart. R2
mutation round, against `tests/review-pilot-001a.test.ts`: all 11 mutants detected. The four Neon mutants are reconstructed from the
assignment text, because the re-audit report was not available:
* N-M1: the authorisation binding check removed;
* N-M2: the positive timeout race removed;
* N-M3: the declared-access comparison removed;
* N-M4: the spent-bound short-circuit removed.

The seven R2 mutants:
* the target comparison removed;
* the repository comparison removed;
* the record's own repository taken as verified (self-attestation);
* a later re-registration accepted as historical;
* the cross-record repository check removed;
* the review linkage accepting `repository-unverified`;
* the abort assignment comparison removed.

Nothing here is operating-system enforcement, and no test treats it as such.

## Compatibility with #228

*   **Stacked.** This branch starts at #228's head `0289e5d510`. It depends on #228's `cli/assignment-dispatch-terminal.ts`, its
    `observeReadOnly`/`accessEnforcement` plan fields and its `builder-commit` fake scenario; it changes none of #228's refusals.
*   **Dispatcher:** one optional option (`observe`) and one new member on the `transport` and `aborted-before-transport` outcomes
    (`observations`). Without `observe`, behaviour and records are #228's exactly. Planning, approval, commitment, abort and outcome
    records are untouched. #228's pre-transport revocation check now runs before the pre-transport observation (a revoked, changed or
    unreadable assignment aborts without running Git: `observations.preTransport: "not-reached"`) and again after it, before the harness
    write. The observation is built from the coordination file that check just read, and its wait is bounded by what is left of the
    authority window less a 5 s margin for the send (`ENDO_PRE_TRANSPORT_SEND_MARGIN_MS_V0`), so a slow Git read is recorded as
    `timed-out` instead of expiring a committed dispatch. W2 is still widened by that one bounded read (≤ 30 s).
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
| Re-checking the task, prerequisite candidates and the harness's report after the pre-transport read | **Not done.** The second check is #228's: the assignment's state and revision only. A task marked done or a prerequisite superseded during the (≤ 30 s) read is not caught before the send. |
| Cancelling a timed-out Git read | **Not done.** The observation stops waiting, but the observer's Git subprocesses (each bounded at 10 s) are not killed and may run on during the send. Needs an abort signal through the revision observer. |
| A fresh Codex policy reading | **Not done.** The Codex "harness report" is the `thread/start` effective policy re-read; `thread/settings/updated` is discarded. |
| Same-uid forgery of any record | **Unchanged.** All these files are writable by the account the agent runs as (H0 BLOCKED). |
| The historical repository of an unregistered sibling | **Not reconstructable.** Reported as `repository-unverified` with a gap; a dispatch-time record of it is the proposed schema change in D. |
