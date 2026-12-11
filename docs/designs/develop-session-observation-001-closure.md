# DEVELOP-SESSION-OBSERVATION-CLOSURE-001 — author remediation

**Verdict: F-01, F-02 and F-03 — REMEDIATED — SELF-VERIFIED.** The scoped ACP rotation defect is also
self-verified. The independent audit was of the original head; independent verification of these fixes is still required.
This is not live installed-provider acceptance or merge approval.

## Revisions and provenance

**Independently observed:** [noctem-o/endophasia#214](https://github.com/noctem-o/endophasia/pull/214) is the
original draft targeting `main` from `develop-session-observation-001`. The audited revision was
`46764ccd452d3f0a959e31e79d9134d3ffdbcc67`, six commits after `09aa47ee8644b11676f8240aa7c50d9e1b0d130f`.
The final tested implementation revision is `ad03bde277bb6cfc94e1ba7b53470f7d4ef2ed5b`. This report's
documentation-only commit follows that revision; use the PR head for the documentation revision.
The original [design study](develop-session-config-001a.md) is byte-for-byte unchanged, SHA-256
`62f308a62785b937cba3535768a6c7d45e1a8feac9bc877f59aa1f0c7b0aec1e`. All 16 entries in Neon's original
manifest verified. The [implementation report](develop-session-observation-001.md) retains the distinction
between tests at the original head, audit findings, and these later changes.

**Evidence vocabulary:** *runtime-reported* describes what a fixture or native process supplied;
*independently observed* describes a tool result directly read by this implementer, not an independent audit;
*source-verified* describes checked code or pinned schemas; *inference* is interpretation; *unavailable* means
the fact was not established. These fixtures do not establish real provider configuration, performance or inference placement.

## Findings

### F-01 — invalidated ACP model — REMEDIATED — SELF-VERIFIED

**Independently observed, red:** `B-LIVEVIEW-LASTKNOWN-MODEL` saw the adapter return the previous alias after
invalidating configuration, while paired `status.acp.model` returned `null`. In the strengthened comparison,
the previously valid alias was `recovered-model`; after the same rejection the audited adapter still returned
it. Chromium's red capture shows `default` on the ACP rail, beside Session Information's unavailable alias.

**Source-verified:** [The adapter](../../adapters/acp/develop-adapter.ts) now owns the current alias rule:
only a current snapshot can supply it. The ACP broker and existing CLI startup/registration consumers use
that value. [Discovery](../../cockpit-http/live-attachments.ts) treats a connected ACP or Codex broker's
explicit `null` as a current observation, not permission to restore the registration alias. A missing model
field still allows old-broker compatibility; an unavailable or retired broker's registration row remains
historical, and the live rail does not promote that history to an active ACP/Codex model. Pi and recorded
attachment behavior were not changed.

**Independently observed, green:** the same comparator saw `null` after rejection and `recovered-model`
after a valid update. The Chromium capture shows no rail alias and an unavailable effective alias, with the
last-known snapshot separately labelled. `develop-acp-live.test.ts` covers startup invalidation, empty and
removed selectors; `endo-cockpit-live-attachments.test.ts` distinguishes explicit `null`, absence, unavailable
broker, retirement, new live strings and an unaffected attachment. Evidence: `red/comparator.log`,
`green/comparator.log`, `red/audit-acp-last-known.png`, `green/audit-acp-last-known.png`. The model aliases and
runtime updates in these tests are synthetic.

### F-02 — retained pairing and initial read — REMEDIATED — SELF-VERIFIED

**Independently observed, red:** `D-COOKIE-RESUME-MISSING-INFO` produced `standing: "live"` from ordinary
status plus a restored grant without a detail response. Real Chromium reported
`G-COOKIE-RESUME-IMMEDIATE … present=false`; the subsequent Follow tick repaired it.

**Source-verified:** [The workbench read](../../studio-ui/src/use-workbench.ts) may acquire detail once in the
initial read cycle, after the existing pairing restoration and without a Follow tick. A held pairing and
connected status are prerequisites. One unsupported or ordinary response settles acquisition as unsupported
for the observed attachment generation. A failed restoration does not start a detail read or immediately retry. The
[reducer](../../studio-ui/src/model/workbench.ts) distinguishes unrequested, acquiring, and unsupported from
a received response with a missing native field (field unavailable), and from attachment/pairing loss (view
unavailable). Target, epoch and selector fences still apply; archived/retired reads are not retargeted. Follow
off stops periodic idle workbench reads, not the initial read. The attachment directory still updates
independently from workbench Follow.

**Independently observed, green:** the comparison reducer no longer labels unrequested detail as live.
`G-COOKIE-RESUME-IMMEDIATE` returned `present=true`. Chromium regression cases in
`develop-acp-studio-browser.test.ts` barrier the resume and detail requests and hold 3-second timer callbacks:
fresh pairing, Everyday reload with Follow on, Follow switched off before acquisition, rejected query, ordinary
response without detail, refused resume, disconnect and retirement all exercise the real UI. The workbench
model and registry/process tests also fence replacement during an outstanding detail read and preserve
Viewed/Controlling independence. Evidence: `red/audit-chromium.log`, `green/chromium-comparator.log`,
`green/pi-cookie-resume-follow-off.png`, `green/pi-cookie-resume-follow-on.png`, browser diagnostics.

### F-03 — resolve before projection — REMEDIATED — SELF-VERIFIED

**Independently observed, red:** `B-DROPPED-OPTION-AMBIGUITY` promoted `fallback-model` and `high` when their
native evidence did not support them; `B-TRUNCATION-DUP-CATEGORY` promoted `model-A` despite the competing
model at index 32.

**Source-verified:** `@agentclientprotocol/sdk@1.7.0` `schema/schema.json` (SHA-256
`6449a87a3b3c42aa0abd30033fc9bd3236cd785078ad084ce3675766be09109e`) defines categories for UX and does
not enforce category uniqueness. Native order is not authority to prefer the first selector. Reducing
the quantity of evidence must not increase certainty. The ACP adapter resolves model, thought level and
config mode against the complete validated snapshot. Any explicit model category excludes the `model`
ID fallback; a competitor eliminated from presentation still prevents a unique result. A unique candidate
that cannot be represented is unavailable. The adapter does not retain this raw array. Three bounded
`resolved`/`ambiguous`/`unavailable` standings travel in the existing paired status detail; a resolved
entry references only an existing projected option index. This optional field extends the live projection
introduced by this PR, not any durable schema, version or route. The strict ACP wire gate validates the
shape and references, and the panel makes no effective ACP model, effort or mode claim if an older
broker omits the standings. It does not derive uniqueness from the bounded table.

**Independently observed, green:** both audit comparison IDs now return the conservative result.
`develop-acp-live.test.ts` exercises retained rivals, unsafe IDs, truncation for all three categories,
unique selectors outside the projection, ambiguous and legitimate fallback IDs, explicit empty, unknown
categories, booleans, malformed replacement and recovery. It verifies the actual adapter and paired
HTTP projection, the browser validator both with and without the optional member, a malformed index
refusal, and the presentation result. The bounds remain 32 options and 16 choices per option. The copied
canary check found zero occurrences of the synthetic ACP description, choice-label, and metadata canaries
in paired status or durable E4 events; repository tests also cover the private option-name canary.
Evidence: `red/comparator.log`, `green/comparator.log`, `green/f03-focused.log`.

### F-04 — durable Codex usage scope — DEFERRED — NON-BLOCKING

**Source-verified and independently observed:** the unchanged durable
`codex.token-usage-updated` and neutral `EndoAdapterUsageReportV0` path can select `last ?? total` without
labelling which bucket it used. The comparator observed `500`, `75` and `0` without a scope label.
**Follow-up:** version durable/neutral usage scope before a recorded consumer depends on it. Legacy
scope-ambiguous Codex observations must never be read by a future Coordinator as verified cumulative or
verified last-turn. There is no E4 migration in this PR. The pinned Codex 0.175.0 interface requires both
`last` and `total` in conformant updates; an incomplete fixture notification is not proof that restoring
an older bucket would be correct. The existing conservative live snapshot behavior is unchanged.

### F-05 — rotation alone — REMEDIATED — SELF-VERIFIED

**Independently observed, red:** a deterministic fingerprint barrier paused `open()` after a rejected
configuration notification. Rotating before the handshake snapshot was applied allowed the predecessor's
`session/new` configuration to reappear as `last-known` and its old legacy mode to reappear. The regression
failed at `25818eb0d7`, before the separate rotation fix.
**Source-verified:** post-open replacement handlers do not consult the opening flags, but startup
does; clearing only the flags would incorrectly promote the predecessor handshake. The rotation now resets
all three flags and fences application of handshake config and mode to the instance that began opening.
Valid native configuration and mode updates after rotation are still ingested.
**Independently observed, green:** the same barrier test passed, including new native configuration/mode
and a second, post-open rotation. Evidence: `red/f05-rotation.log`, `green/f05-rotation.log`.

**F-05 remaining — DEFERRED — NON-BLOCKING:** Pi `model.provider`, `runtimeVersion` control-character
sanitization, malformed ACP usage/mode standing, choice-catalog versus current value, harness-agnostic test
IDs, and cached **Session** presentation on retired attachments (distinct from **Session Information**).

## Invariants and regression matrix

**Source-verified:** D1 configuration, D2 resources/lifecycle and D3 authority remain distinct. No execution
or observation grant, trust-boundary expansion, configuration mutation, native provider probe, or new durable
event was added. Coordinator remains recorded-only; joining a broker does not establish workspace membership
or admission to observe. Everyday and Strict retain their meanings and native permissions stay terminal-only.
The paired field validators, collection limits, selector generation and independent Viewed/Controlling
selection remain effective.

| Gates | Author disposition and basis |
| --- | --- |
| SO-02 | **REMEDIATED — SELF-VERIFIED:** F-01/F-03 red/green comparator and ACP adapter-to-wire-to-presentation tests. |
| SO-07 | **REMEDIATED — SELF-VERIFIED:** F-01/F-02, lost connectivity and retired selector tests, same-session replacement fence, distinct sample/read clocks. |
| SO-08 | **REMEDIATED — SELF-VERIFIED:** real Chromium reproduced and then corrected F-01/F-02 using fixtures. No installed-provider finding is made. |
| SO-01, SO-03–SO-06 | Regression coverage retained: Codex separate scopes/zeros; Strict vs native mode; Pi per-message and ACP/Codex telemetry scopes; malformed wire and no private detail without pairing; multi-attachment isolation. |
| SO-09–SO-11 | Regression coverage retained: foreign-broker Coordinator refusal and no calls; native approval/authority tests; bounded projection, paired-only detail and zero canary matches. |
| SO-12 | Regression coverage reverified locally, including strict partition reconciliation; no hosted CI success is inferred from local runs. |

## Reproduction and evidence

**Independently observed:** command logs and the SHA-256 manifest are in the mission scratch area
`$HOME/.capy/work/develop-session-observation-closure-001/evidence/`, outside the repository and drive.
The relative red/green paths in this report also appear in the sanitized, manifest-covered `review/` subset.
Selected Chromium captures: `red/audit-acp-last-known.png` (stale `default` on the rail),
`green/audit-acp-last-known.png` (no rail alias, panel unavailable), `green/pi-cookie-resume-follow-off.png`
(detail with Follow unchecked), `green/audit-acp-strict-complete-mode-auto.png` (native mode and Strict
separate). These are synthetic screenshots, not provider runs.

**Independent verification for Neon:** verify the original manifest read-only at
`$HOME/.gemini/antigravity/brain/c500ecd6-2b0e-439f-b969-8f285628d77d/evidence/`; the audit report and
original scripts are one level up. Verify this mission's manifest with `sha256sum -c MANIFEST.sha256`
in the closure evidence directory. In fresh checkouts of the audited and repaired revisions, install
locked dependencies, use a short private `TMPDIR`, select native `/usr/bin/git`, then `npm run build`.
Run `node --experimental-strip-types "$SCRATCH/compare-regressions.ts"` and
`CLOSURE_SCREENSHOTS="$OUT" node --experimental-strip-types "$SCRATCH/compare-chromium.ts"` from each
checkout; set `CLOSURE_EXPECT_FIXED=1` on the repaired revision only. The preflight copies changed the
hardcoded checkout and screenshot directory and ran with native Node. Bun was unsuitable for these
copies: the synthetic Codex child disconnected during initialize. The later comparison copies add
directional assertions, a known-valid alias before rejection and after recovery, and direct rail and
immediate post-resume checks; the focused Chromium comparator does not send the unrelated Pi usage prompt.
No original script, screenshot, or audit worktree was modified.

## Local verification

**Independently observed:** Arch Linux x86-64 device; Node `v26.15.0`, npm `12.2.3`, Chromium
`159.0.8154.58`, `/usr/bin/git` `2.56.1`. Test shells used `PATH="/usr/bin:$PATH"` locally (the default
shell had a Git wrapper) and a private `TMPDIR=/tmp/ec01` except process shard 4, which uses ordinary
`/tmp` for fixtures that depend on it. No global PATH change. The known `endo-workspace-cli.test.ts:257`
failure did not reproduce with native Git: 3/3 on an isolated `09aa47ee86` archive and 3/3 in repaired
process shard 1. The exact cause in the earlier shell is an **inference**, not confirmed here; no fixture
change was made.

Verification results are per invocation; the focused/specialist runs overlap the partitions and must
not be summed as unique coverage.

| Command (at the final tested implementation revision unless noted) | Independently observed result |
| --- | --- |
| `npm ci` | Exit 0; 73 locked packages installed. npm blocked an `esbuild` install script; builds and tests ran. |
| `npm run typecheck`; `npm run lint`; `npm run test:inventory` | Exit 0 each; lint 1,076 files, 0 errors, 3 warnings and 19 infos; inventory 370 files (148 fast, 32 browser, 190 process), four specialist jobs accounted for. |
| `npm run build`; `npm run build:studio-ui`; `ENDO_REQUIRE_BROWSER=1 npm run test:package` | Exit 0 each; packaged CLI and Studio built, 118 smoke checks on Arch Node 26. |
| `node scripts/run-test-partition.mjs --class=fast --max-workers=4 --strict-accounting` | Exit 0; 148/148, 3,241 passed, 47 skipped, 0 failed, six optional whole-file skips. |
| `ENDO_REQUIRE_BROWSER=1 node scripts/run-test-partition.mjs --class=browser --max-workers=2 --strict-accounting` (first run) | Exit 1; 358 passed, 26 skipped, 1 failed (phone-scroll position timeout in `endo-studio-density-browser.test.ts`); all 13 ACP and 8 Codex browser tests passed. The exact phone case passed in isolation on both audited and repaired revisions, without edits. |
| Same browser command (rerun, no code or test change) | Exit 0; 32/32, 359 passed, 26 skipped, 0 failed, three optional whole-file skips. The reason the first run timed out was not established. |
| `node scripts/run-test-partition.mjs --class=process --shard=1/4 --max-workers=2 --strict-accounting` | Exit 0; 46/46, 1,352 passed, 55 skipped, 0 failed. |
| Same process command with `--shard=2/4` | Exit 0; 51/51, 1,340 passed, 60 skipped, 0 failed, six optional whole-file skips. |
| Same process command with `--shard=3/4` | Exit 0; 47/47, 999 passed, 17 skipped, 0 failed. |
| Same process command with `--shard=4/4`, `TMPDIR=/tmp` | Exit 0; 46/46, 1,138 passed, 20 skipped, 0 failed. |
| `python3 -m unittest discover -s research/numerical-execution-probe/tests -p 'test_*.py' -v`; `c++ -std=c++17 -O2 research/numerical-execution-probe/tests/core_test.cpp -o /tmp/ec01/e4eg-core-test && /tmp/ec01/e4eg-core-test` | Exit 0 each; Python 26 tests, compiled core test exit 0. |

Focused command, exit 0, 20 files / 461 passed / 0 skipped / 0 failed:

```bash
npm test -- --maxWorkers=2 tests/develop-acp-live.test.ts tests/acp-schema.test.ts \
  tests/acp-semantics.test.ts tests/acp-adapter.test.ts tests/develop-acp-remediation.test.ts \
  tests/develop-codex-live.test.ts tests/endo-cockpit-live-attachments.test.ts \
  tests/endo-multi-attachment-acp-process.test.ts tests/endo-multi-attachment-process.test.ts \
  tests/endo-studio-workbench-model.test.ts tests/endo-studio-supervisor-model.test.ts \
  tests/endo-cockpit-coordinator.test.ts tests/pi-attachment.test.ts \
  tests/pi-lifecycle{,-fixtures,-session,-surface}.test.ts tests/develop-adapter-contract.test.ts \
  tests/harness-overview-e4.test.ts tests/endo-runtime-adapters.test.ts
```

Additional **independently observed** CI-equivalent local checks:

- Node `22.19.0` from a scratch-only installation: `node scripts/build-cli.mjs` and
  `ENDO_REQUIRE_BROWSER=1 node scripts/package-smoke.mjs`, exit 0, 118 checks. An initial archive with
  symlinked dependencies omitted two notice groups; installing locked dependencies in the scratch
  checkout fixed the verification setup, not production.
- `ENDO_REQUIRE_TRUST_SANDBOX=1 npm test -- tests/develop-verify-trust-003-reader.test.ts`:
  25 passed, 1 skipped; guest archive reanalysis via `node "$D/guest/reanalyze.ts" "$D/guest-run" "$OUT"`
  and `diff` of `jq -S` normalized output matched. This local checkout was not the hosted shallow checkout.
  `TRUST004_FREEZE_CHECK=1 npm test -- tests/develop-verify-trust-004-freeze.test.ts`: 5 passed.
- `npm test -- tests/conformance-lab.test.ts tests/prime-097-conformance.test.ts tests/prime-097-review5.test.ts`:
  240 passed, 11 skipped, on local GNU coreutils `9.12`, not the particular Fedora hosted image.
- `ENDO_REAL_SCOPES=1 npm test -- tests/live-process-containment.test.ts`: 13 passed.
  `ENDO_REAL_SCOPES=1 npm test -- --no-file-parallelism tests/develop-tasks-cli.test.ts tests/develop-ux-001.test.ts tests/develop-ux-002-cli.test.ts tests/steer-cli.test.ts tests/prime-runtime-ingress.test.ts tests/endo-workbench-cli.test.ts tests/endo-workbench-attempts-cli.test.ts tests/endo-workbench-attempt-page.test.ts`:
  8 files, 126 passed, 4 skipped. The hosted manager enumeration and CI aggregate remain separate checks.
- `ENDO_REQUIRE_BROWSER=1 ENDO_ACCEPT_PI="$PI_100" ENDO_ACCEPT_PI_VERSION=1.0.0 npm run test:acceptance`:
  120 checks against a loopback fake model endpoint using pinned Pi installed in scratch. With
  `ENDO_PI_EXECUTABLE="$PI_170"`, `npm test -- tests/pi-real-runtime.test.ts` (3 passed, 0 skipped),
  `npm test -- tests/pi-native-input-fence-live.test.ts` (4 passed, 0 skipped), and
  `ENDO_REQUIRE_BROWSER=1 npm test -- tests/develop-ux-002-browser.test.ts -t 'stops an installed Pi run'`
  (1 passed, 10 filtered). These are installed CLI/runtime integration checks, not installed-provider inference.

The original audit manifest, author comparison runs, and hosted results are separate evidence sets.
Hosted CI on this remediation must be read on its own head; a tested local revision or earlier GitHub
check is not a substitute. Installed-provider and Claude live acceptance remain **UNVERIFIED**.
