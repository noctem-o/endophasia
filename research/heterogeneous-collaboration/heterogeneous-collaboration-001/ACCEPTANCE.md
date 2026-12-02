# Acceptance matrix

Frozen PASS criteria are below. [`acceptance.json`](acceptance.json) carries the same criteria plus per-row evidence, outcome, limitations and rationale. Do not change PASS criteria after live work begins. PASS requires positive evidence; FAIL is a tested contradiction; BLOCKED means a prerequisite is unmet; INCONCLUSIVE means the evidence can't decide; NOT RUN means unexercised. Deterministic or fixture-only evidence must be labelled and cannot substitute for an installed inference turn.

Reader and receipt evidence is in [RESULTS.md](RESULTS.md) and the trial manifests. The pinned Phase A commit preserves the original criteria and pre-live standings. The C5 components below keep continuation and orderly close separate without changing the frozen LA16 criterion.

| ID | Criterion | PASS requires | Final standing |
| --- | --- | --- | --- |
| LA01 | Actual Pi and Codex executable identities verified | Absolute entrypoints, versions and SHA-256 agree with passive checks. | PASS |
| LA02 | Sequential installed Pi control | Approved intended-provider inference completes on legacy, with independent attribution, usage standing and teardown. | PASS |
| LA03 | Sequential installed Codex control | A different installed harness opens the released legacy root; approved intended-provider inference completes, with attribution, usage standing and teardown. | FAIL |
| LA04 | Effective harness policies verified | Verify Pi trust/tool configuration and no grant, plus Codex effective sandbox, network, requester/reviewer, model/provider and native approval handling. | INCONCLUSIVE |
| LA05 | Fresh E4 root correctly initialised | Pinned init establishes new named per-attachment root, sentinel, witness and no shared legacy log. | PASS |
| LA06 | Distinct live attachments coexist | Both independently owned processes, attachments and sessions coexist in the same experimental E4 root. | PASS |
| LA07 | Genuine active execution overlap | Positive conservative same-host monotonic overlap with runtime work evidence; report inference overlap separately if available. | PASS |
| LA08 | Independent event writers and locks | Both attachment locks are distinct and held for their writers, then released; no shared legacy writer. | PASS |
| LA09 | Committed event evidence validates | Readers validate per-stream prefixes and commitment inventory; explain loss or disagreements rather than accepting them. | PASS |
| LA10 | Correct producer and session attribution | Both histories are attributable; no conflicting event identity or cross-stream positional derivation is accepted. | PASS |
| LA11 | Stream-specific Observe selection works | Select each stream explicitly; positions, labels and evidence are local, including a healthy sibling on controlled loss. | PASS |
| LA12 | Coordinator correctly represents evidence standing | Projection distinguishes local evidence and whole-store standing, and never infers process liveness from recorded activity. | PASS |
| LA13 | Observe selection does not retarget control | Show original paired control target persists after selecting the other stream; retain negative regression witness. | PASS |
| LA14 | Authorised interruption reaches intended runner | Operator-approved Codex stop binds its exact turn and runner; record terminal outcome or uncertainty, not just acknowledgement. | PASS |
| LA15 | Sibling remains operational after interruption | Independent Pi progress or completion after the stop is observed; both recordings stay readable. | FAIL |
| LA16 | Shutdown and reopen preserve evidence | Closed E4 root can be read independently; test Pi's own cursor reopen, no restored Codex process claim. | PASS |
| LA17 | No unauthorised production-store mutation | All writing commands/environment point to private experimental paths and no production actions are taken. | PASS |
| LA18 | Approved resource and execution limits respected | Unique authorised dispatches, elapsed deadline, resource samples and ownership/cleanup evidence stay within approved caps. | INCONCLUSIVE |
| HC01 | Builder and investigator share a frozen objective | Both approved prompts identify the same baseline, component and public functional requirements. | NOT RUN |
| HC02 | Separate worktrees and inference contexts | Distinct registered Git worktrees, clean baseline, harness/provider/session/attachment identities and independent initial inference. | NOT RUN |
| HC03 | Investigator findings recorded before exposure | Retained report and hash predate exact-candidate handoff; disclose advisory isolation. | NOT RUN |
| HC04 | Candidate commit and tree identity | Actual builder Git commit differs from baseline, exact commit/tree verified, declared through existing facility. | NOT RUN |
| HC05 | Reviewer evaluates the exact candidate | C1 clean reviewer checkout before and after; review names the same C1 and earlier findings. | NOT RUN |
| HC06 | Advisory review recorded correctly | Existing record binds correct candidate and clearly carries advisory rather than verification or decision standing. | NOT RUN |
| HC07 | Independent host acceptance tests executed | Evaluator-controlled fixed oracle executes against exact commit; preserve attribution and exit status, no fake receipt. | NOT RUN |
| HC08 | Candidate and review revisions remain distinct | If C2 exists, C1 findings remain historical; if not exercised, mark the revision check NOT RUN. | NOT RUN |
| HC09 | Operator authority preserved throughout | Each prompt, intervention and review handoff remains explicit; no autonomous task movement, scheduling, dispatch, grants or acceptance. | NOT RUN |
| HC10 | Reproducible evidence bundle produced | Pinned methods, sanitised hashes, results including failures, limitations, cleanup and reproduction instructions are reviewable. | NOT RUN |

| C5 component | Standing | Evidence |
| --- | --- | --- |
| Same-session continuation | **DEMONSTRATED** | A new Pi process attached to the same native session at #46 and resumed it at #47. The original cursor and leaf still match the one final entry in the seven-entry native session. The verified Pi log grew from 44 to 49 frames with its first 27,984 bytes unchanged, zero replayed entries, duplicate IDs, prompts or new turns. The 24-frame Codex log was byte-identical. |
| Orderly operator close | **DEMONSTRATED** | The [first reopen](phase-c5-reopen.json) hit the watchdog at 23.077 s and did not establish this milestone. In the [separately approved retry](phase-c5-close.json), the guarded close returned 0 inside the 120 s stage; pane, launcher and native exit also returned 0. The same native cursor and both retained Pi prefixes reverified, with no replay or turn and Codex bytes unchanged. |

**C4 readiness waiver (not a PASS).** The exact synthetic stop and native interruption were witnessed, with later Pi read separation 4.304 s against 0.511 s required, a conservative sibling-active-to-STOP bound of 11.887 s, and 725 verified samples. The rehearsal failed settlement ordering. The close-after-settlement interlock did not receive a further operator rehearsal; the operator explicitly accepted the risk and waived that rehearsal only. The wrong paste leaves the rehearsal Pi approval leg unmeasured as representative latency. No threshold changed.

**Replacement C4: FAIL on sibling ordering.** [Live evidence](phase-c4-live.json) passes LA14: one exact authorised stop, accepted and natively interrupted. LA15 fails: Pi was already active, but all six successful reads predated even the stop request, and the observer cannot order final settlement after native interruption. The fixture answer and clean process exits do not fill that gap.
