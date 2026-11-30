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
