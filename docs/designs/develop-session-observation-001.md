# DEVELOP-SESSION-OBSERVATION-001 — paired session information

This change presents a live, paired attachment's configuration, resources and authority together without making them equivalent.
The Coordinator projection stays recorded-only and unchanged. [The preserved design](develop-session-config-001a.md) is the
unchanged input study, not a restatement of this implementation. The separate
[Coordinator live observation proposal](coordinator-live-observation-001.md) is **design only**.

This records the original implementation and its author verification. The independent audit of `46764ccd45` found three
gaps in SO-02, SO-07 and SO-08. See the [closure report](develop-session-observation-001-closure.md) for the subsequent
remediation and its separate red/green verification; neither author report is independent closure.

Evidence labels: **runtime-reported** means the harness supplied a value; **live** describes an admitted paired broker read,
not necessarily a newly collected sample or real provider inference; **recorded** describes existing scoped store evidence;
**independently verified** here means a directly inspected source or tool result, not independent acceptance of this change;
**inferred** means a derived presentation; **unavailable** is never zero or a default. All runs in this report are author
self-verification using synthetic runtimes unless explicitly stated otherwise.

## Defects corrected

- **Codex (source-verified at App Server 0.175.0):** `thread/tokenUsage/updated.tokenUsage.last` and `.total` are separate
  breakdowns with a nullable `modelContextWindow`. The original Studio rendered `total ?? last` under “session total.”
  A last-only report now has a last-turn value and an unavailable cumulative value; when both arrive, both scopes are
  shown. No context occupancy is inferred from either breakdown. Missing input subcategories remain unavailable;
  an explicitly reported zero remains zero. `input`, `cached input`, `cache-write input`, `output`, `reasoning output`,
  and `total` are native categories, not mutually exclusive quantities to add together. The App Server breakdown does
  not supply monetary cost, quota or entitlement. No such inference was added.
- **ACP (source-verified against installed SDK 1.7.0 schema and transport fixtures):** a `session/new` or optional
  `session/resume` reply can report full configuration; this live adapter opens via `session/new`. `config_option_update`
  is a full ordered replacement, not a patch. A valid empty list clears; omission is unavailable; removing a selector
  clears its derived value. The pre-existing startup update ordering stays intact. A recognized invalid update, including
  a mixed valid/unsupported-type list, fails the pinned schema as a whole on the raw update path; it cannot make a retained
  sample current. At the audited head, Session Information withheld the effective claims after rejection, but adapter
  `reportedModel`, the CLI consumers of that value, and the joined rail could still present the old alias (F-01).
  `current_mode_update` is independent of the option snapshot. `default`, `manual`, and `auto` mean no Endophasia grant.
  The pin supports `select` and `boolean` shapes; unknown categories on those shapes remain native identifiers (`speed`
  is not a named category in 1.7.0). No new client capability is advertised and no mutation method is called.

## Shared semantics and provenance

The existing adapter observations and workbench status remain the owners. The workbench can include a small, memory-only
`sessionInformation` detail on the existing `GET status?include=session-information` read, only to the connected attachment's
authorized pairing. Unqualified status is unchanged. Existing clients do not request the detail; a new client can use the
ordinary status of an older peer. The Studio reader validates the closed, harness-specific shape inside the existing status
wire gate. The existing reducer and paired DEVELOP presentation compose the three domains:

| Domain | Source and standing |
| --- | --- |
| D1 Configuration | Harness/observed executable or reported agent identity; Pi `get_state` and observed `thinking_level_changed`, Codex effective thread configuration, ACP `session/new` or replacement `config_option_update` plus the separate legacy mode. An ACP alias does not identify the underlying model; a reported Codex/Pi model identifier is not verified model version or inference placement. Effort is native vocabulary, not a comparable compute budget. |
| D2 Resources and lifecycle | Pi `message_end` assistant usage is per message, Codex `last`/`total` are last-turn/cumulative thread usage, ACP `usage_update` is the context sample with optional native cumulative cost and currency. Occupancy/capacity are distinct from spending, quota and scheduling. Utilization is **inferred** only from both numbers in the same sample with a nonzero denominator. Broker lifecycle and actual broker-visible pending decisions are kept separate. |
| D3 Authority | Existing broker effective mode and the existing authority route's read of session-grant standing, not native configuration. Controller prompt capability admission, ACP advertised session methods, native Codex approval policy, and broker control offers are shown separately. Neither capability admission, an idle session, an advertised method, nor observation pairing authorizes a prompt. |

Source receipt times are shown when available. A browser status read time only dates the read and never refreshes an older
source sample. The panel follows the **Viewed** attachment while the composer retains its independent **Controlling** selection.
Retirement, loss of connectivity or loss of pairing are not live private views. At the audited head the panel could
nevertheless claim a live observation before it had asked for the optional detail after a cookie resume (F-02).
Exact registry selectors, instance/target checks and the reducer generation fence late reads. Durable streams, E4 integrity
classifications, recorded S1 freshness, app authority and project admission are not changed.

ACP's bounded summary retains safe identifiers and current values, at most 32 options and 16 observed choice IDs per option.
It omits descriptions, extension metadata, and free-form option/choice labels; grouped choices are a flattened observation.
An observation that drops or changes information is partial, even when its native source was a full snapshot. Only a
fully representable projection (including explicit empty) is labelled complete. Existing durable ACP `session.config-observed`
is an identifier/count **summary**, not the new live detail or a complete catalog. Nothing is newly persisted for the panel.
At the audited head, resolving effective selectors from this projection could miss a filtered or truncated competitor (F-03).
The remediation resolves standing from the full validated snapshot before projecting it.

### Native coverage

| Harness | Runtime-reported / independently verified fixture coverage | Unavailable in this slice |
| --- | --- | --- |
| Pi | Launch/last already-read state, model ID and display name when supplied, thinking level, per-assistant-message usage and native USD when present. | Model and effort catalogs, context usage/capacity, last-turn total, cumulative token/cost readings, native permission policy. No additional `get_state` or `get_session_stats` requests. |
| Codex | Effective model and effort at open, native approval policy, reported context capacity, separately scoped usage and native pending approvals. | Model display name, model/effort catalog, occupancy, native monetary cost, account quota, and inference placement. No `model/list` or account reads added. |
| ACP v1 | Reported agent identity, model alias and native thought-level options when identifiable, distinct config and legacy modes, bounded configuration, context usage/capacity, optional native cost with its reported currency, and native pending decisions. | Resolved provider model identity, native permission mode when not separately reported, per-turn/cumulative token meters. The pin's unstable prompt-response usage is not consumed. No ACP v2. |
| Coordinator | Existing **recorded** sources inside authorized project and store bounds; current coverage and projection unchanged. | Live broker observation and foreign-store access. There is no new Coordinator presentation or persisted projection. |

## Acceptance

Independent review should concentrate on status opt-in compatibility, ACP raw validation and opening-window ordering,
privacy of native values and metadata, Viewed/Controlling and incarnation scope, and verification that no new route alters
terminal-only permission decisions, Everyday/Strict/protected behavior or Coordinator admission. Source-verified absence of a
new control path is not installed-runtime acceptance.

The local hermetic test environment runs on paired `archlinux` (Node 26.15.0, npm 12.2.3, Chromium 159.0.8154.58), in a fresh
worktree at `git rev-parse origin/main` → `09aa47ee8644b11676f8240aa7c50d9e1b0d130f`. All test runs use a private short
`TMPDIR=/tmp/o` created for this mission; long socket and Chromium paths had failed in the previous study. The first commit
contains only the preserved design (184 lines, SHA-256 `62f308a62785b937cba3535768a6c7d45e1a8feac9bc877f59aa1f0c7b0aec1e`).
Engineering uses `openai/gpt-6.2-sol` at high on George's connected ChatGPT/Codex subscription; the run-out setting is **Ask me**
(Captain-confirmed from George's settings check). No fallback or paid provider-backed test inference was authorized or run.

| Gate | Author self-verification |
| --- | --- |
| SO-01 Codex accounting | Real Chromium over the synthetic App Server: last only, both with unequal totals (120 and 240), and neither. Before the fix the last-only and neither fixtures hit the wrong heading; with both, the last value was not rendered. All three now pass. |
| SO-02 ACP completeness | Pinned schema and raw transport tests covered full/empty replacements, removal, opening order, rejection, unknown categories and bounds. The audit found stale identity and false uniqueness beyond the projection (F-01/F-03). |
| SO-03 Mode vs authority | Regression cases for `default`, `manual`, and `auto` with a separate legacy mode and Strict standing; no grant granted or inferred. |
| SO-04 Native fidelity | Real local fixture processes and browsers: Pi last-message usage differs from a last turn; Codex capacity is not occupancy; ACP occupancy/cost have a coherent sample and native scope. The separate-process joined test reads all three through the existing scoped listener. |
| SO-05 Invalid/absent | Negative and missing values, malformed private status, missing buckets, reported zero, and malformed ACP config have distinct results; malformed status cannot keep private data live. |
| SO-06 Attachment isolation | Browser switches Viewed from paired ACP to unpaired Pi while control stays on ACP; no ACP private facts follow. Scoped transport retires an in-flight observation and refuses its retired selector; reducer rejects a late status from a replaced target even when its session alias is unchanged. |
| SO-07 Freshness | The source/browser clocks and terminal lifecycle invalidation were covered. The audit found stale rail identity and a missing initial read after restored pairing, persistent with Follow off (F-01/F-02). |
| SO-08 Studio acceptance | The original Arch Chromium runs used synthetic runtimes; the Codex capture used the 0.171.0 fixture. The independent Chromium audit separately reproduced F-01 and F-02. See the closure report for new captures. |
| SO-09 Coordinator boundary | A paired Coordinator reading its own store does not call a foreign registered broker, does not include its canary or use a supplied foreign project, and its workspace grant cannot read the broker's private status detail. No Coordinator code or UI changed. |
| SO-10 No authority expansion | Verified against existing Everyday, Strict, protected and terminal permissions assertions in the covered fixtures. The only new selector is a fixed query on a status GET. Nothing reads session information to admit an operation. |
| SO-11 Privacy and bounds | Configuration labels and raw values outside the safe projection never reach it. The ACP durable read asserted zero matches for `SECRET-OPTION-NAME` and the existing private prompt/thought/plan/tool canaries. Unpaired and wrong-grant status omit private details. |
| SO-12 Regressions | See the exact execution and exceptions below; the hosted full acceptance and installed-runtime gates are not represented by this result. |

### Local commands and results

The following ran with `TMPDIR=/tmp/o` unless noted. Browser runs also set `ENDO_REQUIRE_BROWSER=1`; screenshot runs set
`ENDO_CAPTURE_SESSION_INFORMATION=/tmp/o/screens`. The opt-in installed inference variables were unset for process and
package suites. The Capy browser service cannot operate on a paired device; the Studio suites drove local Chromium through
its DevTools Protocol instead.

| Command | Observed result |
| --- | --- |
| `npm ci --no-audit --no-fund` | 73 packages installed from the root lockfile; npm reported a blocked esbuild postinstall, but typecheck, build and browser binaries worked. An additional `npm ci --prefix studio-ui --no-audit --no-fund` returned EUSAGE (no nested package or lockfile); root installation is the repository setup. |
| `npm run typecheck`; `npm run lint`; `npm run test:inventory` | All exited 0. Lint reported three warnings and 19 infos in unchanged files. Inventory matched 370 files across all partitions and verified the specialist job inventory. This is not execution of every hosted specialist job. |
| `node scripts/run-test-partition.mjs --class=fast --max-workers=4 --strict-accounting --json-out=/tmp/o/fast.json --diagnostics-out=/tmp/o/fast-diagnostics.json` | Exact 148/148 files reconciled: 3,240 passed, 47 skipped, six permitted whole-file skips. |
| `node scripts/run-test-partition.mjs --class=browser --max-workers=3 --strict-accounting --json-out=/tmp/o/browser.json --diagnostics-out=/tmp/o/browser-diagnostics.json` | Exact 32/32 files reconciled: 352 passed, 26 skipped, three permitted whole-file skips. Includes 6 multi-attachment, 6 joined ACP, 8 Codex, 6 Attention and both Coordinator browser suites. Focused Chromium reran after final source edits. |
| `npm run build`; `npm run test:package` | Both exited 0 on the final code. 118 reported `ok` checks, including Chromium on the installed package and an ACP v1 fixture round trip with TypeScript stripping disabled. |
| `./node_modules/.bin/vitest run --reporter=dot tests/develop-acp-live.test.ts -t 'privacy\|private\|canary'` | One selected ACP test passed (50 excluded); zero durable canary matches. |
| `./node_modules/.bin/vitest run --maxWorkers=2 --reporter=dot tests/codex-workbench-cli.test.ts tests/endo-studio-cli.test.ts tests/endo-event-store.test.ts tests/event-store-format.test.ts tests/event-store-read.test.ts tests/harness-overview-e4.test.ts tests/develop-adapter-contract.test.ts` | 7 files, 188 passed, including E4 and adapter conformance. |

Final focused verification (12 files, 182 passed; both joined process suites passed):

```bash
./node_modules/.bin/vitest run --reporter=dot \
  tests/develop-acp-live.test.ts tests/acp-schema.test.ts tests/acp-semantics.test.ts \
  tests/endo-multi-attachment-acp-process.test.ts tests/endo-multi-attachment-process.test.ts \
  tests/endo-studio-attention-browser.test.ts tests/develop-acp-studio-browser.test.ts \
  tests/endo-studio-codex-workbench-browser.test.ts tests/endo-studio-workbench-model.test.ts \
  tests/endo-studio-ui-source.test.ts tests/endo-cockpit-coordinator.test.ts \
  tests/endo-cockpit-live-attachments.test.ts
```

The process partition was rerun on the unchanged final sources with the hosted shard boundaries:

```bash
node scripts/run-test-partition.mjs --class=process --shard="${shard}/4" --max-workers=2 \
  --strict-accounting --json-out="/tmp/o/process-${shard}.json" \
  --diagnostics-out="/tmp/o/process-${shard}-diagnostics.json"
```

| Shard | Files | Tests | Result |
| --- | ---: | --- | --- |
| 1 | 46 | 1,351 passed, 55 skipped, 1 failed | One independently reproduced pre-existing workspace CLI check refusal. |
| 2 | 51 | 1,336 passed, 60 skipped | Strict accounting passed; six permitted whole-file skips. |
| 3 | 47 | 999 passed, 17 skipped | Strict accounting passed. |
| 4 | 46 | 1,138 passed, 20 skipped | Strict accounting passed. This shard has no joined socket suites and used `TMPDIR=/tmp` for the pre-existing non-private-directory fixture. |
| Total | 190 | 4,824 passed, 152 skipped, 1 failed | The full local process partition is not green. |

- **Pre-existing local failure:** `TMPDIR=/tmp/o ./node_modules/.bin/vitest run --maxWorkers=1 --reporter=dot
  tests/endo-workspace-cli.test.ts` produced two passes and the same failure on this branch and an isolated checkout of the
  exact `origin/main` baseline. The fixture's `attempt check` returns refusal code `2`, not the expected command-failed code `3`.
  A scratch baseline diagnostic surfaced `git-failed` before the command ran. The failing path is outside the diff; the underlying
  Git failure was not resolved here.
- **Environmental initial process run:** `node scripts/run-test-partition.mjs --class=process --max-workers=4
  --strict-accounting --json-out=/tmp/o/process.json --diagnostics-out=/tmp/o/process-diagnostics.json` produced 4,773 passes,
  194 skips and 10 failed assertions plus suite setup failures. Overlapping builds of different source revisions invalidated
  the checkout UI manifest expected by the older run. Both joined suites, the Studio publication tests, and the Pi terminal
  suites passed on the fixed-revision shard runs. Pi terminal serial retries also passed on both baseline and branch (15 passed,
  one opt-in skip). The early `path-sensitivity-study` fixture failure did not recur in shard 4; its cause is inconclusive.
- **Environmental fixture assumption:** the isolated Coordinator briefing test uses `os.tmpdir()` as a *non-private*
  runtime directory. It failed on the exact baseline with `TMPDIR=/tmp/o` (0700) and passed on the branch with
  `TMPDIR=/tmp` (1777). The permissions of both directories were observed. No repository fixture or system directory
  permissions were changed to suppress the result.

No live Claude, Codex-provider, Antigravity or installed Pi inference was run for this work. Claude live acceptance remains
blocked; the existing E4 installed-runtime acceptance and Antigravity limitations are unchanged. There is no claim of independent
audit closure or production support for an installed provider on the strength of these fixtures.
