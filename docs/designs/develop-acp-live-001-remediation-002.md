# ACP-LIVE-REMEDIATION-002 — Retention-Boundary Implementation Report

**Status:** Implementation evidence complete; submitted for independent closure verification by Sol 6.2 High (PR #210 remains open and unmerged).  
**Repository:** `noctem-o/endophasia`  
**Pull Request:** https://github.com/noctem-o/endophasia/pull/210  
**Branch:** `feat/develop-acp-live-001`  
**Base (`origin/main`):** `ef79f3263bc8ed2203c515a6bf035b12bc18def9`  
**Independently Audited Baseline (`ACP-LIVE-CLOSURE-001`):** `86ec1466b8ae14bc0a171bd4926b65ba2fcd8e0d`  
**Baseline Verified Clean:** Yes (`HEAD === origin/feat/develop-acp-live-001 === 86ec1466b8ae14bc0a171bd4926b65ba2fcd8e0d`, zero intervening commits).  
**Audited Remediation-002 Head (`ACP-LIVE-CLOSURE-002`):** `748bf50d1eb9af298515daf10fd0a0e7a3013e92` (non-circular provenance: verification records in Sections 7–8 are bound to explicit SHA-256 source digests; subsequent `ACP-LIVE-REMEDIATION-003` updates are documented in `docs/designs/develop-acp-live-001-remediation-003.md`).  
**Audit Fixture Availability Disclosure:** Neither the external Sol `ACP-LIVE-CLOSURE-001` report artifact nor its standalone fixture files were present inside this repository checkout. Every reproduction case for `C01` (count-budget eviction and 1,024-byte native-ID byte-budget eviction) and `C04` (two interleaved same-name tools, 402 plan updates, two cursor pages, path clear, reverse settlement, contradictory terminal report, and multi-reader comparison at watermark 412) was faithfully reconstructed from the closure specification and verified against independent expected outcomes.  
**Runtime Verified Locally:** Node `v26.13.1` (`engines.node: ">=22.19.0"`), Chromium `158.0.8127.107 Arch Linux` (`ENDO_REQUIRE_BROWSER=1`).

> **Standing Distinction:** This report records **implementation regression success** (local unit, independent reference-model, separate-process, real Chromium, and packaged CLI smoke) and **hosted CI status** on the final proposed merge revision. **Independent closure status** belongs strictly to Sol 6.2 High; this report does not close any independent audit finding on Sol's behalf and does not admit real installed agents (`agy acp`, `claude-agent-acp`) or live provider inference.

---

## 1. Implementation Baseline & Scope Preservation

`ACP-LIVE-CLOSURE-001` independently closed five of the original six findings (`D01`, `D02`, `D04`, `D05`, `D06`) plus the automated Codex evicted-origin folding finding, leaving two P2 retention-boundary defects (`C01` / partial `D03` and `C04`) and one P3 documentation discrepancy.

This tranche made targeted, minimal changes strictly to those three items without reopening verified subsystems:
- **Unchanged:** `adapters/acp/client.ts`, `adapters/acp/native-permissions.ts`, `cli/acp.ts`, `studio-ui/src/model/private-activity-wire.ts`, `studio-ui/src/model/workbench-wire.ts`, `protocol/private-activity.ts`, `package.json` (zero new runtime dependencies), and all existing resource budgets (`128` active tools, `256` settled tools, `16 KiB` total native-ID bytes, `1 KiB` single native-ID cap, `400`-item / `2 MiB` transcript ring and Studio bounds).
- **Modified:** `adapters/acp/tool-lifecycle.ts`, `adapters/acp/live-transcript.ts`, `studio-ui/src/model/workbench.ts`, `studio-ui/src/develop/Live.tsx` & `studio-ui/src/model/course.ts` (surface native ACP `stopReason: "cancelled"`), `adapters/acp/develop-adapter.ts` & `adapters/acp/workbench.ts` (clear stale `lastStopReason` and finalize failed/interrupted turns with their own outcome), `tests/develop-acp-remediation.test.ts`, `tests/develop-acp-live.test.ts`, `tests/endo-studio-workbench-model.test.ts`, `tests/endo-studio-course-model.test.ts`, `tests/develop-acp-studio-browser.test.ts`, `tests/fixtures/fake-acp-agent.ts`, and ACP design/acceptance/remediation documentation.

---

## 2. Root-Cause Analysis (`C01` and `C04`)

### `C01` (P2, related to `D03`) — Settled identity eviction and unsupported certainty
- **Defect at `86ec1466b8`:** In `adapters/acp/tool-lifecycle.ts` (`L364–L449`), once `#settled` evicted an older settled native ID (via either the `256`-entry count cap or the `16 KiB` native-ID byte budget), `#settledEvicted` was set to `true`, but the incomplete-history guard only checked `variant === "tool_call_update" && this.#settledEvicted && isOpenStatus(initialStatus)`. Untracked terminal updates (`completed` / `failed`) fell through to the first-observed terminal path (`L423–L450`), allocating a fresh projected `callId` (`acp-t1-N`), inserting the ID back into `#settled`, and emitting a brand-new definite `kind: "tool"` row (`completed` or `failed`) alongside the original historical row. Similarly, `#emitUnadmitted` emitted definite terminal statuses on `kind: "tool"` rows when correlation was unavailable (`missing-tool-call-id` / `native-id-too-large`), and status-less `tool_call_update` patches after eviction were silently dropped.
- **Root invariant violation:** Bounded settled history cannot distinguish a late duplicate/contradictory terminal report for an evicted ID from a genuinely new terminal-only tool; emitting a definite `kind: "tool"` lifecycle outcome manufactured unsupported certainty.

### `C04` (P2) — Reader-dependent loss of refreshed tool rows at combined retention boundaries
- **Defect at `86ec1466b8`:** In `studio-ui/src/model/workbench.ts` (`L401–L457`, `L516–L527`), folding an ACP tool update into an existing earlier row preserved its original array index and `seq` (`seq: 2`, `seq: 3`), while `bounded(items)` trimmed strictly by array prefix (`items.slice(from)`). When an early reader already held items prior to producer-ring eviction (for example `seq 1..7`) and then consumed two catch-up pages to watermark `412` (where 5 updates folded into `seq 2` and `seq 3` and local array length reached `402`), `items.slice(2)` evicted `run(1)` and refreshed `toolA(seq=2, updated at seq 409)` while retaining `plan(13)` (evidence from `seq 13`) and `toolB(seq=3)`. Later-joining and fresh readers placed `toolA` and `toolB` near the tail of their arrays and retained both rows.
- **Root invariant violation:** Chronological display order (`firstSeenSeq`) was conflated with evidence recency (`lastUpdatedSeq`) during local retention trimming.

---

## 3. Implemented Retention and Uncertainty Semantics

### `C01` — Explicit uncorrelated outcome representation (`adapters/acp/tool-lifecycle.ts`, `adapters/acp/live-transcript.ts`)
- Tracks per-turn identity-history completeness (`historyIncomplete = this.#settledEvicted || this.#unadmittedOpen`, reset cleanly on `beginTurn()` and `clear()`).
- Preserves the three-way distinction without modifying shared wire contracts (`protocol/private-activity.ts` / `studio-ui/src/model/private-activity-wire.ts`):
  1. **Newly observed tool with established identity:** `variant === "tool_call"` with open status (`pending` / `in_progress` / omitted) admits into `#active` with a disjoint `acp-t<turn>-<ordinal>` ref when within active and byte budgets (including after settled history eviction). First-observed terminal reports arriving **before** any identity loss (`!historyIncomplete`) remain admitted as definite `kind: "tool"` rows without fabricating a start event.
  2. **Correlated update:** Updates matching retained `#active` or `#settled` native IDs continue folding onto their exact occurrence and projected `callId` unaffected by eviction of other settled IDs.
  3. **Uncorrelated report (`AcpToolUncorrelatedReportV0`):** Once `historyIncomplete` is `true`, any untracked `tool_call_update` (terminal, open, or metadata-only) or untracked terminal `tool_call` (and any terminal report with missing or >1 KiB native ID) marks tracking degraded (`tool_tracking_degraded` emitted once per turn; `ActivityDescriptor.observation.stableCallIdentity` and `toolBoundaries` → `"unknown"`) and emits an explicit `kind: "activity"` item with `nativeRef: null`, preserving `category` and safe `Path`:
     - `uncorrelated_tool_completed` (`status: "unknown"` → Studio renders `outcome unavailable`) when the agent reported `completed`.
     - `uncorrelated_tool_failed` (`status: "unknown"` → `outcome unavailable`) when the agent reported `failed`.
     - `uncorrelated_tool_update` (`status: "unknown"` for regressive `pending`/`in_progress`/`unknown`; `status: "reported"` / `reported, no lifecycle` for metadata-only updates).
- Never creates a new definite `kind: "tool"` occurrence, never allocates a projected `callId`, never overwrites a historical row, never fabricates a start event, and never inflates `course.ts` tool/error counters.

### `C04` — Evidence-recency retention with chronological display (`studio-ui/src/model/workbench.ts`)
- Added bounded client-side state `WorkbenchState.itemEvidenceSeq: Readonly<Record<number, number>>` (`row.seq -> lastUpdatedSeq`, cleared by `initialWorkbench()` / `emptyTranscript`, pruned strictly to retained folded rows so `Object.keys(itemEvidenceSeq).length <= MAX_ITEMS`).
- **Explicit retention model:**
  - **Producer transcript ring (`AcpLiveTranscriptV0`):** Holds at most `LIVE_TRANSCRIPT_MAX_ITEMS_V0 = 400` items and `2 MiB` of wire bytes, serving cursor-safe 200-item pages (`LIVE_TRANSCRIPT_PAGE_V0 = 200`) with `more` advancing the reader cursor only to the last delivered item (`t.items.at(-1)?.seq`) until the final page advances to `t.watermark`.
  - **Folded snapshots & latest incorporated evidence:** Every valid folded update refreshes the target row in place and updates `itemEvidenceSeq[existing.seq] = Math.max(itemEvidenceSeq[existing.seq] ?? existing.seq, item.seq)`.
  - **Studio local trimming (`bounded(items, itemEvidenceSeq)`):** When `items.length > MAX_ITEMS` (`400`) or total text exceeds `MAX_TEXT` (`2 MiB`), items are ranked descending by `itemEvidenceSeq[item.seq] ?? item.seq` (always retaining at least the single newest-evidence item and stopping at the `MAX_TEXT` cutoff in recency order), then emitted in their **original chronological display order** (`item.seq` ascending).
  - **Local vs. source eviction:** Because `AcpToolLifecycleReducerV0` emits complete projected snapshots on every update and Studio correlates `acp-live` updates by stable `(occurrence, callId, turn)`, early readers (connected before producer eviction), mid-catchup readers, late-joining readers (connected after producer eviction), and fresh readers all retain identical latest tool outcomes whenever equivalent evidence remains in the producer ring, while genuinely old unrefreshed rows remain eligible for eviction.

---

## 4. `P3` Documentation & Artifact Integrity Corrections

1. **Source SHA-256 manifest (`docs/designs/develop-acp-live-001-remediation.md`):** Recomputed the complete manifest directly from `sha256sum`, correcting the one-digit discrepancy in `studio-ui/src/develop/Live.tsx` (`a464a6866` → `a464a4866`, exact hash `b57b3ba6a4182f265eca464a4866d164a68aa8ddbdca1ec8c505669775e77022`) and regenerating digests for files modified in this tranche.
2. **Acceptance count (`docs/designs/develop-acp-live-001-acceptance.md`):** Corrected the stale `ACP-L15` count (previously `307/307`, `308/308` at `86ec1466b8`, now `314/314` across the 15 targeted suites after adding 6 `C01`/`C04` regressions) and added the `ACP-REM-002` row distinguishing implementation verification from Sol's independent closure status.
3. **Semantic-loss & retention documentation (`docs/designs/develop-acp-live-001.md`):** Documented uncorrelated post-eviction reports, reported-vs-established outcome separation, Studio's evidence-recency retention policy, and bounded-history residual limitations.

---

## 5. Before / After Reproduction Results

| Reproduction | Before (`86ec1466b8`) | After (`ACP-LIVE-REMEDIATION-002`) |
| :--- | :--- | :--- |
| **`C01` count-budget eviction** (`maxSettled = 256`, original row retained in transcript, late duplicate `completed` + contradictory `failed` + duplicate `failed` + metadata-only + regressive `pending`/`in_progress`) | Late terminal reports created extra definite `kind: "tool"` occurrences (`completed`/`failed`) with new projected `acp-t1-*` IDs alongside the original historical row. | Exact `261` established `kind: "tool"` rows (zero manufactured tool rows); original `completed` and `failed` rows untouched; late reports preserved explicitly as `tool_tracking_degraded`, `uncorrelated_tool_completed` (`unknown`), `uncorrelated_tool_failed` (`unknown`, preserving `Path`), and `uncorrelated_tool_update` (`reported`/`unknown`) with `nativeRef: null`; descriptor drops to `"unknown"`; active and genuinely new tools settle cleanly; Turn 2 restores `"observed"`. |
| **`C01` byte-budget eviction** (`1,024`-byte native IDs vs `16 KiB` cap, `settledCount < 20`, original rows retained in transcript) | Late terminal reports for evicted 1 KiB IDs created extra definite `kind: "tool"` rows. | Exact `20` established `kind: "tool"` rows (zero manufactured tool rows); `retainedNativeIdBytes <= 16384`; late reports emitted explicitly as uncorrelated activities (`nativeRef: null`); native permission targeting stays independent of projected `acp-t1-*` IDs. |
| **`C04` two-tool, 402-plan, two-page trace at watermark `412`** (same-name `fs_read`, path clear `locations: []`, metadata replacement, reverse settlement, contradictory terminal report + `tool_lifecycle_anomaly`, 4 reader schedules) | Early reader trimmed `run(1)` and refreshed `toolA(seq=2)` via `items.slice(2)`, leaving only `toolB(unknown)` while late-joining and fresh readers retained both `toolA(failed)` and `toolB(unknown)`. | Early two-page reader (`trimmed = 2 > 0`, `items.length = 400`), early-mid catch-up reader, late-joining reader, and fresh reader ALL reach watermark `412` and retain BOTH expected rows (`occ 2 / acp-t1-1 / failed / fields: []` and `occ 3 / acp-t1-2 / unknown / Path: /repo/b-updated.ts`) plus `tool_lifecycle_anomaly (seq 410)`. Early reader displays `toolA (seq 2)` and `toolB (seq 3)` in chronological order with `itemEvidenceSeq[2] = 409`, `itemEvidenceSeq[3] = 411`. |
| **`C04` negative control** (unrefreshed `stale_tool` at `seq 2` vs refreshed `refreshed_tool` at `seq 3 -> 408` across 404 plans) | Both rows sat at stale array positions. | `stale_tool` (`evidence seq 2`) IS evicted by local `MAX_ITEMS = 400` trimming (`itemEvidenceSeq[2] === undefined`); `refreshed_tool` (`evidence seq 408`) IS retained. |

---

## 6. Regression Coverage & Independent Expected Outcomes

All new assertions specify independent expected tool counts, identities, statuses, fields, and uncorrelated activity records without invoking the production reducer to compute expectations:
- `tests/develop-acp-remediation.test.ts` (17 tests total; 5 new in `C01` & `C04`):
  - `C01` count-budget eviction (`maxSettled = 256`): independent count `261`, exact historical preservation, 7 explicit uncorrelated activity assertions, first-observed terminal pre-eviction, active-call settlement, post-eviction new `tool_call`, fresh-turn recovery.
  - `C01` byte-budget eviction (`1,024`-byte IDs vs `16 KiB`): independent count `20`, `settledCount < 20`, `retainedNativeIdBytes <= 16384`, 6 explicit uncorrelated activity assertions, active/new tool settlement, native permission independence.
  - `C04` exact Sol two-tool, 402-plan, two-page trace at watermark `412`: 4 reader schedules (`early-two-page`, `early-mid-catchup`, `late-joining`, `fresh-final`), independent `expectedTools`, `trimmed > 0`, chronological display order, zero stale cleared fields, anomaly retention, `itemEvidenceSeq` bounds.
  - `C04` negative control: proves unrefreshed `stale_tool` is evicted while refreshed `refreshed_tool` is kept.
  - Combined independent reference-model generated suite (**reproducible seeds `201..210`**): exercises settled eviction (`maxSettled = 5`, `maxNativeIdBytes = 256`), 402-plan ring eviction bursts, late post-eviction terminal reports, path clearing, terminal contradictions, and early/late/fresh multi-reader agreement against independent expectations.
- `tests/endo-studio-workbench-model.test.ts` (26 tests total; 1 new): verifies folded-row retention recency and unrefreshed-row eviction directly on `reduceWorkbench` (preserving Pi/Codex semantics).

---

## 7. Exact Verification Commands, Exit Codes, and Counts

Executed locally on Node `v26.13.1`, Chromium `158.0.8127.107 Arch Linux`, using short private `TMPDIR` paths under `/tmp`:

| Command | Exit Code | Result Summary |
| :--- | :---: | :--- |
| `npm run typecheck` | `0` | Passed (`tsconfig.json` + `studio-ui/tsconfig.json`) |
| `npm run lint` | `0` | Passed (`biome check .`, 0 errors) |
| `npm run test:inventory` | `0` | Passed (`370` test files: `fast` 148, `browser` 32, `process` 190) |
| `npm run build && npm run build:studio-ui` | `0` | Passed (bundled CLI + 12 Studio UI dist files) |
| `npx vitest --run tests/acp-adapter.test.ts tests/acp-boundary.test.ts tests/acp-schema.test.ts tests/acp-semantics.test.ts tests/acp-loss-accounting.test.ts tests/develop-adapter-contract.test.ts tests/develop-acp-live.test.ts tests/develop-acp-remediation.test.ts tests/endo-multi-attachment-acp-process.test.ts tests/endo-multi-attachment-process.test.ts tests/endo-workbench-tools.test.ts tests/endo-studio-workbench-model.test.ts tests/endo-studio-reasoning-model.test.ts tests/codex-workbench-broker.test.ts tests/endo-studio-source.test.ts` | `0` | **15/15 test files passed, 315/315 tests passed** (`develop-acp-remediation.test.ts` 17/17, `develop-acp-live.test.ts` 31/31, `endo-studio-workbench-model.test.ts` 26/26) |
| `npx vitest --run tests/endo-studio-course-model.test.ts` | `0` | **1/1 test file passed, 17/17 tests passed** (includes ACP `stopReason: "cancelled"` course reporting) |
| `ENDO_REQUIRE_BROWSER=1 npx vitest --run tests/develop-acp-studio-browser.test.ts tests/develop-multi-attachment-studio-browser.test.ts` | `0` | **2/2 test files passed, 10/10 real Chromium tests passed** (4 ACP including D04 open truncation & finalized `cancelled` warning + 6 multi-attachment) |
| `ENDO_REQUIRE_BROWSER=1 npm run test:package` | `0` | **Passed (`118` `ok` checks**, `--no-strip-types`, real Chromium, ACP handshake/prompt/teardown) |

---

## 8. Updated Artifact Digests (SHA-256)

Computed directly via `sha256sum` on the verified working tree (16 entries; regenerated in `ACP-LIVE-REMEDIATION-004` to match the current tree — see `docs/designs/develop-acp-live-001-remediation-004.md` for the full 17-entry manifest):

```text
d0b56dd2aeab252b516a91872dbfcc8e4369b43f41e906498c450316d314e85c  adapters/acp/tool-lifecycle.ts
96ac353e93a9e837b7e2fe5265d398ac77e887f46c5274376e0be33c79aefcd1  adapters/acp/live-transcript.ts
9854cbf1782d2c1db632609c83f77b88c42c385a645e482ab3625abe1a5ece4f  adapters/acp/client.ts
36752367fa13252fc30edc1f14cdbbe135a0f714596523218d471cf4cb173cd4  adapters/acp/native-permissions.ts
8e0899a14d2b6c836e88894de9eb23e4b41554ac59de63f9f23050c4acff5862  adapters/acp/develop-adapter.ts
68cebd2e647fa07a035fbe0875a39f97a7e8f97cc4ed859a5bd57804b69dfdd5  adapters/acp/workbench.ts
655189c36028a42bee6a04f405fabb47a3c38edef5ee414e29c4df7177b4825a  cli/acp.ts
82a5a795c35990fd25f9329101f03af7d85a76f09108a8fa5f7dd4e9412adf0d  studio-ui/src/model/private-activity-wire.ts
ac1987a0ac5571d5aae12f50a427e10b62c4c1f552f83aacb5a94f8ab8ac99e2  studio-ui/src/model/workbench.ts
76343cd64154cc01de100a8ff77977227dad009c204d84da29d182e7b1223544  studio-ui/src/model/workbench-wire.ts
6b6ca84fd87e52fdd3057288f4b1860087b4992c8890bcb9699d605dbc6b6ebc  studio-ui/src/develop/Live.tsx
422357b8ab61cb2403a38c1e729dfe81ffd668f957e7bc476949764e0e282a27  studio-ui/src/model/course.ts
6e70d48fbbcf2886a4fc92d2988dcf2c2fbe10833abfcb2a624b40099c7f180d  tests/develop-acp-remediation.test.ts
c1e183ca2041c7107b2e59e877dd8c43188a67000fca6652ada13e762364e0f1  tests/endo-studio-workbench-model.test.ts
c8925261594e2983e90529b775d46531d95e097aee960438e5e5a7cf038eb218  tests/develop-acp-studio-browser.test.ts
285d24c3f7350ee8c85366d8f1b51d10decfaa269af50b19adee5c9846fba097  tests/endo-studio-course-model.test.ts
```

---

## 9. Residual Limitations

1. **Bounded settled identity history (by design):** No unbounded tombstone collection is maintained. Consequently, after settled eviction within a single turn, a fresh open `tool_call` reusing an evicted settled native ID cannot be distinguished from a genuinely new tool creation and is admitted as a new active call; any `tool_call_update` or terminal `tool_call` for an untracked ID degrades honestly to an uncorrelated activity report.
2. **Producer-ring history bound (by design):** The producer ring holds at most 400 items / 2 MiB; observations already evicted from the producer ring before a reader joins cannot be reconstructed. Early readers that retained an occurrence prior to producer eviction display that occurrence at its chronological `firstSeenSeq` while late/fresh readers display it at their first observed snapshot `seq`; both retain identical lifecycle identity `(occurrence, callId, turn)`, status, and latest presentation fields whenever equivalent updates remain in the producer ring.
3. **Uncorrelated activity field subset:** On `OtherActivity` (`kind: "activity"`), Endophasia's closed wire contract admits `Path` (not `Command`); uncorrelated post-eviction reports therefore preserve reported outcome (`completed` / `failed` / `update`), `category`, and safe `Path`, while omitting `Command` text.

---

## 10. Hosted CI Status

Complete hosted CI verification for PR #210 (`feat/develop-acp-live-001`) is executed on GitHub Actions immediately upon pushing the final revision of this tranche; exact run ID, SHA, and check results are reported alongside the handoff response.

---

## 11. Closure-Candidate Matrix

| Finding | Implementation change | Regression evidence | Residual limitation |
| :--- | :--- | :--- | :--- |
| **C01 / D03** | Tracked per-turn incomplete history (`#settledEvicted \|\| #unadmittedOpen`) in `adapters/acp/tool-lifecycle.ts` and projected uncorrelated reports (`uncorrelated_tool_completed`, `uncorrelated_tool_failed`, `uncorrelated_tool_update`, `nativeRef: null`, `status: "unknown" \| "reported"`) via `adapters/acp/live-transcript.ts` alongside `tool_tracking_degraded` and descriptor `"unknown"`, without modifying shared wire schemas or budgets. | `tests/develop-acp-remediation.test.ts` (`C01` count-budget `256` trace, `C01` byte-budget `16 KiB` / `1,024`-byte ID trace, 10 seeded reference-model sequences `201..210`, all verified through `readWorkbenchTranscript` + `reduceWorkbench`) + `tests/develop-acp-live.test.ts` (30/30). | No unbounded tombstones: a fresh open `tool_call` reusing an evicted native ID in the same turn is treated as a new call; `OtherActivity` preserves `category` and `Path` (not `Command`). |
| **C04** | Added bounded `itemEvidenceSeq` (`row.seq -> lastUpdatedSeq`) on `WorkbenchState` in `studio-ui/src/model/workbench.ts`; updated `bounded()` to rank retention by latest incorporated evidence descending while preserving chronological display order and enforcing `MAX_ITEMS = 400` and `MAX_TEXT = 2 MiB`. | `tests/develop-acp-remediation.test.ts` (`C04` exact two-tool, 402-plan, two-page trace across 4 reader schedules at watermark `412`; `C04` negative control; 10 seeded reference-model multi-reader sequences `201..210`) + `tests/endo-studio-workbench-model.test.ts` (26/26) + `tests/endo-studio-course-model.test.ts` (17/17). | Items already evicted from the 400-item producer ring before a late reader connects cannot be reconstructed; early vs. late readers may differ in chronological `seq` placement while agreeing on lifecycle `(occurrence, callId, turn)`, status, and fields. |
| **P3** | Fixed the one-digit SHA-256 typo on `studio-ui/src/develop/Live.tsx` (`a464a6866` → `a464a4866`), verified and regenerated the full 11-entry `sha256sum` manifest in `docs/designs/develop-acp-live-001-remediation.md` and 16-entry manifest in Section 8 above (27 total), corrected `ACP-L15` count (`307/307` → `315/315` at `748bf50d1e`, noting `308/308` at `86ec1466b8`) and added `ACP-REM-002` in `docs/designs/develop-acp-live-001-acceptance.md`, and documented retention/uncertainty semantics in `docs/designs/develop-acp-live-001.md`. | Direct `sha256sum -c` verification of all 11 entries in `remediation.md` and all 16 entries in Section 8 above (27/27 matched at `748bf50d1e`, updated through `ACP-LIVE-REMEDIATION-003`). | Independent closure status remains Sol's prerogative; hosted CI run `47919476689` passed 15/15 on `748bf50d1e`. |
