# DEVELOP-MULTI-ATTACHMENT-001 — Studio acceptance

Planning revision: `f22a700f6dce31a0799f2f3a40559fb135a75d68`, forked from
`57f84faddd019c99cb02feca73fdea21fa26351c`. This is a Studio supplement to the Layer 1 matrix.
Every row below is NOT RUN for the integrated revision. The level column names the evidence required, not achieved.
Replace the planning reference row by row with the tested commit and an actual test identifier before claiming a verdict.
L4 means real Chromium over provider-free fixtures; it does not establish installed-provider acceptance or C4.

| ID | Verdict | Required level | Planned witness | Required evidence and residual limit |
| --- | --- | --- | --- | --- |
| MA01 | NOT RUN | L4 | `legacy-single-attachment` | Start the existing single-broker page, pair and send, read and return from a recording. Existing regression baseline is not evidence for the integrated head. |
| MA02 | NOT RUN | L4 | `two-live-rail` | Render both independently active fixture brokers as live and their recordings separately. An in-process harness proves composition, not MA03. |
| MA03 | NOT RUN | L3 + L4 | `separate-process-studio` | Runtime records separate owned process identities and registrations; actual Studio renders and follows both through one listener. Fake providers only. |
| MA04 | NOT RUN | L4 | `concurrent-progress` | Observe distinct progress barriers and attributable transcripts from both sources, including the non-viewed source. Sampling order is not causal order. |
| MA05 | NOT RUN | L4 | `pair-independence` | Pair Pi in the browser; Codex remains unpaired until its own explicit action. Giving up one authority does not affect the other. |
| MA06 | NOT RUN | L3 + L4 | `cross-attachment-auth` | Layer 1 rejects a substituted credential at the wrong routed endpoint. Studio never sends the wrong grant and displays only the addressed refusal. Same-origin XSS containment is not claimed. |
| MA07 | NOT RUN | L4 | `everyday-and-strict` | Show/operate one Everyday and one Strict fixture with mode and authority messages scoped to the control target. Mode, execution protection and authority are separate. |
| MA08 | NOT RUN | L4 | `read-control-split` | Mouse and keyboard change read target without changing control. An explicit chooser changes control; a recording exposes no mutation controls. |
| MA09 | NOT RUN | L4 | `exact-recipient` | Compose while reading the other agent, submit, and assert exact text appears only at the explicitly selected broker. |
| MA10 | NOT RUN | L4 | `steer-and-queue-capabilities` | Pi offers only admitted operations; unsupported Codex queue cannot send. Accepted steering is not evidence that the agent consumed it. |
| MA11 | NOT RUN | L4 | `held-exact-target` | Hold while viewing another source, reselect controls, then replace the held target's native run/idle generation between page observation and admission. No reassignment; verify the named broker refusal and no dispatch. |
| MA12 | NOT RUN | L4 | `native-terminal-only` | Hold a Pi prompt while a fake Codex native approval is pending. Attribute both; neither read/review nor any browser control can answer the native request. |
| MA13 | NOT RUN | L4 | `exact-stop` | Start both, request Stop against the selected run and observe the exact target and confirmed interruption. Simultaneous clicks cannot target a successor. |
| MA14 | NOT RUN | L4 | `sibling-after-stop` | Release the sibling's progress barrier after the first run's confirmed interruption, then observe progress from the sibling alone. |
| MA15 | NOT RUN | L4 | `normal-end-not-stop` | Hold Stop acknowledgement apart from the run-end result; completed/unknown must not render as confirmed interruption. |
| MA16 | NOT RUN | L4 | `lost-and-reordered-reply` | Drop one reply after dispatch and delay an older status. Confirm no mutation replay, no stale state replacing newer evidence, and an attributed unknown outcome. |
| MA17 | NOT RUN | L4 | `replacement-without-retarget` | Replace a broker under the same label, and replace a run without replacing the broker. No inherited control selection, draft, hold or incident receipt. |
| MA18 | NOT RUN | L4 | `revocation-is-local` | Revoke/expire/exhaust authority during a pending operation. Runtime witness confirms no stale authorization used and the sibling remains operable. |
| MA19 | NOT RUN | L4 | `degraded-sibling` | Fail, close or disconnect one broker without blanking the healthy sibling or labelling a stale status current. |
| MA20 | NOT RUN | L3 + L4 | `supervisor-restart` | Runtime restarts the listener without minting authority; browser reload reports actual independent retention, not a new grant. |
| MA21 | NOT RUN | L4 | `reload-retention` | Reload a profile paired to only one attachment. That attachment may resume only existing valid authority; no draft, held text or selected mutation target persists. |
| MA22 | NOT RUN | L3 + L4 | `route-browser-boundary` | Verify HTTP guards in Layer 1 and verify Studio's actual paths/requests stay capability-relative and attachment-bound, with no arbitrary forwarding or implicit mutation target. |
| MA23 | NOT RUN | L3 + L4 | `sanitised-studio-evidence` | Layer 1 checks logs and discovery; Studio verifies browser-visible artifacts contain no capability URL, pairing code, grant, private file or real-provider content. Shared-origin trust remains. |
| MA24 | NOT RUN | L3 + L4 | `source-local-replay` | Verify authoritative stored events separately from UI read timing. Attribute each transcript/review and replay recordings without exposing controls; no global causal ordering inference. |
| MA25 | NOT RUN | L4 | `studio-layout-matrix` | At all seven #205 viewport/DPR pairs, measure visible conversation and review-dock height, keyboard reachability, and horizontal overflow; capture the five mission states from real fixtures. A legacy rehearsal is not a multi-live pass. |
| MA26 | NOT RUN | L3 | `owned-fixture-teardown` | Layer 1 verifies subprocess/listener/socket teardown; Studio closes its browser and test-owned resources. Browser cleanup alone does not prove IPC teardown. |
| MA27 | NOT RUN | L4 | `coordinator-read-only` | Re-run Coordinator's real-browser projections on the integrated revision; assert common Studio routing adds no mutation to Coordinator. |
| MA28 | NOT RUN | L1 | `frozen-results-diff` | Review the exact layered diff and confirm no changes to frozen C4 criteria or historical evidence. This is not a rerun of any historical result. |
