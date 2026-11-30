# Results

## Phase A only

No Pi session, Codex session, model startup, inference, or production store operation took place. Executable identities and preflight are recorded in [BASELINE.md](BASELINE.md). The pinned Codex configuration-only probe confirmed that built-in OpenAI retry overrides are refused; it did not open an App Server session or contact a model.

Synthetic fixture control: the two public pilot tests passed, and the private oracle reported two passes and all five expected failing classes on the seeded baseline. This is fixture validation, not evidence about either agent.

`npm run typecheck`, `npm run lint`, `npm run test:inventory` (357 test files classified) and `npm run build` exited zero; lint printed informational findings in pre-existing tests. Targeted deterministic command: `npm test -- tests/develop-codex-live.test.ts tests/pi-attachment.test.ts tests/codex-workbench-broker.test.ts tests/endo-workbench-interventions.test.ts tests/coordinator-event-streams.test.ts tests/live-process-containment.test.ts tests/event-store-format.test.ts tests/develop-assignment-e2.test.ts tests/endo-studio-observe-browser.test.ts`. Nine files passed: 259 tests passed, six skipped, zero failed. A fake-process launcher rehearsal verified two distinct Linux controlling terminals and two normal exits. Guard checks refused both an unapproved Codex invocation and a non-terminal Pi invocation without beginning the time window.

Verdicts at the preregistration gate:

| Verdict | Standing |
| --- | --- |
| Installed-harness acceptance | Not established; Codex control blocked by the native retry policy under literal constraints, Pi not run. |
| Concurrent E4 acceptance | NOT RUN. Endophasia deterministic evidence is not installed-provider evidence. |
| Heterogeneous collaboration feasibility | NOT RUN. |
| Collaboration effectiveness | NOT RUN; a single later pilot could not prove comparative effectiveness. |
| Operational safety standing | No live actions or model/service changes in A; live standing NOT RUN. Not a hostile-agent containment assessment. |

## Phase B, trial 0 — operator exited before dispatch

One standalone Inkling worker became healthy 10.82 s after the controller started. The engine reported 15,497 MiB self allocation and 15,279 MiB model placement on CUDA0; these are engine estimates, not a GPU peak measurement. The Pi pane exited 0 after 28.14 s from readiness. The outer requested terminal returned 143, exposed only the prelude in its completion tail, and left no controller model-exit receipt. The engine logged its own cleanup, the private tmux server no longer existed, no experiment listeners or worker remained, and a subsequent GPU sample showed 20,741 MiB free. That confirms the observed process state, not an attested process-scope cleanup.

Pinned readers report `legacy-only`, nine valid canonical lifecycle/setup frames, one attributable detached Pi session, no anomalies and zero runs or turns. The legacy prefix validates and has no required E4 inventory; there is no assistant output, usable inference or turn usage. The installed Pi fingerprint was strong at the covered bundle scope (84 files), with 14 validated registry records and no torn or sealed tail. Control remains INCONCLUSIVE until a real explicitly approved inference completes.

On a byte-matched copy only, the legacy writer could acquire and release its shared lock. An idempotent append of the already-recorded fingerprint advanced `records.lock.14` to `records.lock.15`, both explicitly released, with event and registry log bytes unchanged. This disproves an exclusive stale-lock blocker. The session metadata does name a persisted identity and references its original session directory; no subsequent Pi attach was attempted on the copy. That is why it is history, not a clean independent fixture. [Sanitised event and registry evidence](phase-b-trial-0.json) keeps the hashes and standing.

**Observed deficiency:** The requested-terminal completion record did not surface the native pane's clean exit or retained server cleanup even though independent witnesses found both. The nine canonical frames and 14 registry records faithfully retain one detached setup session with zero runs or turns; the released lock and byte-matched copy probe did not show blocked admission. Reproduce by starting the Strict Pi workbench, closing it before entering a prompt, and comparing the request completion with `endo harness overview`, the pane exit record and the engine log. Don't infer outer-wrapper failure causality, a stale registry lock, or a lost approved turn from that discrepancy. Trial 1 records the owned model PID/start identity and normal model exit separately from the Python launcher exit and each native pane exit. External SIGKILL could still prevent the launcher from emitting its receipt.

## Phase B, trial 1 — expired before dispatch

Trial 1 used a fresh private legacy root and the separately approved rebase after zero dispatches. The same standalone model reached health in 7.07 s. The engine reported one 4,096-token slot and placed 15,279 MiB of model buffers on CUDA0 (15,497 MiB self including context/compute); effective inference/token settings were not exercised. The reader observed the Pi attachment approximately 8.65 s after launcher start (same-host wall-clock timestamps, not first-token latency). No approved prompt, run, turn or model completion request was recorded. The record doesn't establish what happened in the paired browser or why the turn never started; this is not a demonstrated policy refusal, provider failure or model-quality result.

The pane watchdog returned 124. The launcher and requested-terminal wrapper returned 1. The tracked worker exited 0, 0.39 s after the pane, with a separate cleanup receipt at 173.64 s from launcher start, inside its 195 s ceiling. Postflight found neither the recorded worker PID nor any llama-server, private tmux server or listeners at 18091/18092. The historical router ports also remained down. The final sample was 20,432 MiB free GPU memory and 17,930 MiB available RAM. GPU peak, CPU utilisation, host power, first token, throughput, token usage, operator approvals, and interruption/overlap measurements are unavailable or not exercised. The same nine-frame, 14-registry-record legacy setup/detach pattern validates independently in the second root. [Sanitised trial 1 evidence](phase-b-trial-1.json) records the timings and hashes.

Expiry fired a stop condition. No replay, Codex control, C/E4 root, pilot, candidate, receipt or neural Coordinator invocation followed. The copy-only writer probe was storage-admission evidence, not a sequential installed-Codex run.

**Replicated positive result — interrupted legacy lifecycle recording.** Two real installed Pi attachments on distinct legacy roots, ending by different paths (operator exit and watchdog), independently left nine validated canonical events and one attributed detached session with zero runs or turns. The recorder did not mistake either attachment for a completed turn. This supports legacy lifecycle attribution and readable teardown under these two interruptions; it does not satisfy installed inference, concurrent storage, targeted interruption, or E4 reopen.

**Observed process deficiency — Phase B pacing.** The 195 s stage allocated only 166.18 s from model readiness to the trial 1 pane cutoff, and there was no independent margin for serial browser pairing, submitting the prompt, terminal approval and closure. Neither trial using the Capy terminal surface completed this sequence: trial 0 ended before a prompt by operator interruption, and trial 1 ran to the automatic cutoff without a recorded prompt or turn. This is a mismatch between the proposed timer and the observed workflow on that surface. The evidence does not say how much each human interaction took, or establish an operator or harness fault. The subsequent surface and timing amendments are in [PROTOCOL.md](PROTOCOL.md).

**Observed transient — Ghostty rehearsal entry.** At 07:40:23 UTC on 2026-11-30, the operator reported `ENOENT … lstat '<prepared-root>'` from `realpathSync` on the handed-off directory. Independent checks before and after found the same path present, owned and mode 0700 with the prepared marker, and the directory's birth time predates both invocations. Preparation exclusively creates unique directories; no agent action removed or replaced this root. No provider or harness was started by the failed invocation. The identical one-line invocation was attempted again by the operator and reached the fake-provider-ready marker at 07:40:47 UTC, using the same root. The first result is an unexplained, non-reproduced pre-launch transient, not an inference retry. The literal private path and reported error excerpt are retained outside Git.

**Ghostty fake-provider rehearsal — approved synthetic turn, incomplete manual close.** Holding the operator's own terminal and the installed Pi harness constant, the identical subsequent invocation produced a successful pair POST, a prompt proposal, one canonical terminal-confirmed `allow`, a completed synthetic turn and a settled run. The fake provider answered exactly one POST; the read-only store witness validated all 32 frames. The proposal's HTTP 202 arrived 1.6 ms after the question was written because it acknowledges proposal creation, not approval. The canonical `allow` instead followed the question by 8.084 s. Approval → turn start took 26 ms and the fake turn itself took 37 ms. These are genuine human-mediated Pi actions against a fake response, not real inference or proof that the approval leg is equally fast under every live condition.

The full closure gate did not pass. There was no operator-close marker; the watchdog detached the session 664.859 s after turn end and closed the fake provider. The launcher explicitly recorded `done=false` and `timeout=true`. The watchdog interval is not a human closure measurement. Neither the absence of a marker nor the late detach says whether an operator tried Ctrl-C. [Sanitised rehearsal measurements](rehearsal-trial-2.json) separate UI and machine intervals. A fresh synthetic closure rehearsal uses the explicit attachment-named manual close printed by the launcher. No live trial is authorised by this result.

## Final verdicts

| Verdict | Standing |
| --- | --- |
| INSTALLED-HARNESS ACCEPTANCE | INCONCLUSIVE. Installed Pi attachment, fingerprinting and legacy lifecycle evidence worked twice; explicitly approved inference was never exercised. Codex was not started. |
| CONCURRENT E4 ACCEPTANCE | NOT RUN. Sequential installed-provider gate did not pass; synthetic E4 checks are separate. |
| HETEROGENEOUS COLLABORATION FEASIBILITY | NOT RUN. No pilot agents or candidate. |
| COLLABORATION EFFECTIVENESS | NOT RUN. No candidate or comparative evidence. |
| OPERATIONAL SAFETY STANDING | Bounded startup and trial 1's owned model exit verified; no observed production mutation or router change. Approval, interruption and multi-agent safety are unestablished; not a containment claim. |
