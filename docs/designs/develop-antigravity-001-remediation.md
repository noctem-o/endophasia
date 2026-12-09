# DEVELOP-ANTIGRAVITY-REMEDIATION-001 — Implementation Report

**Repository:** `noctem-o/endophasia`  
**PR:** `https://github.com/noctem-o/endophasia/pull/213` (OPEN, unmerged)  
**Branch:** `feat/develop-antigravity-001`  
**Status:** Implementation evidence prepared for independent closure verification by Sol (`DEVELOP-ANTIGRAVITY-AUDIT-001` follow-up). Independent closure is **not** claimed here.

---

## 1. Exact Implementation Baseline and Provenance

* **Base (`origin/main`):** `4fdbcbdad9195198d08bf21dbf94feca096fcf47`
* **Independently Audited Head (`DEVELOP-ANTIGRAVITY-AUDIT-001`):** `c2c15d33335981f767a93f15e4c97f5bcbb82fa8`
* **Starting Working-Tree State:** Clean on `feat/develop-antigravity-001` at `c2c15d33335981f767a93f15e4c97f5bcbb82fa8` (`HEAD === origin/feat/develop-antigravity-001`; no intervening commits).
* **Non-Circular Replacement-Head Provenance:** Rather than embedding a self-referential commit SHA inside the commit this report belongs to, the replacement tree is bound to the exact verified SHA-256 source digests in Section 7 (`sha256sum -c`), and the pushed replacement head SHA + hosted CI run URL are reported externally alongside the commit.
* **Audit Fixture Disclosure:** Sol's independent audit fixtures from `DEVELOP-ANTIGRAVITY-AUDIT-001` were not present inside this repository checkout; the exact A01 and startup-usage input traces were reconstructed from the audit report and exercised through the production `AcpDevelopAdapterV0` and schema-validated ACP v1 update path.

---

## 2. A01 Root Cause and Functional Correction

### Root Cause (`adapters/acp/develop-adapter.ts` at `c2c15d3333`)

Two coupled defects violated startup configuration precedence and model provenance:

1. **Empty replacement mistaken for unobserved update (line 630):** `open()` checked `if (initialConfig !== null && this.#configOptions.length === 0)` before applying `client.initialConfigOptions`. Under the pinned `@agentclientprotocol/sdk@1.7.0` JSON Schema (`ConfigOptionUpdate`, `schema.json:5705–5726`), `configOptions` is required, represents the full configuration option set, and has no `minItems` constraint. An explicitly observed `config_option_update` with `configOptions: []` is therefore an authoritative replacement, not an absent update. When `[newer-model]` followed by `[]` arrived before the handshake snapshot check, `this.#configOptions.length === 0` evaluated `true` and restored the superseded `initial-model` configuration.
2. **Stale `reportedModel` retention (line 1383):** `#applySessionMetadataUpdate()` updated `#reportedModel` only via `if (parsed.reportedModel !== null) this.#reportedModel = parsed.reportedModel;`. Consequently, any authoritative `config_option_update` that cleared options (`[]`) or omitted the `model` selector left `#reportedModel` stuck on the superseded value (`"newer-model"` or `"initial-model"`), both during startup and after connection.

### Functional Correction (`adapters/acp/develop-adapter.ts`)

* Added explicit update-presence indicators independent of array contents: `#receivedConfigUpdate = false` and `#receivedModeUpdate = false`.
* Applied the older handshake snapshots (`client.initialConfigOptions` and `client.initialModes`) **only** when `!this.#receivedConfigUpdate` / `!this.#receivedModeUpdate`, evaluated right after `await (this.#o.fingerprintRuntime ?? fingerprintAcpRuntimeV0)(...)` and before `this.#opening = false; this.#connected = true;` and `session-attached` emission.
* Updated `#applySessionMetadataUpdate()`:
  * `"config_option_update"`: when `Array.isArray(u.configOptions)` (already schema-validated by `AcpClientV0` via `translateAcpUpdateV0`), sets `this.#receivedConfigUpdate = true`, `this.#configOptions = parsed.options`, and `this.#reportedModel = parsed.reportedModel` (clearing `#reportedModel` to `null` when the model selector is removed).
  * `"current_mode_update"`: when `modeId !== null`, sets `this.#receivedModeUpdate = true` and `this.#currentModeId = modeId`.
  * `"usage_update"`: preserved unchanged.
* Updated `open()` error handling (`catch`): sets `this.#opening = false; this.#connected = false;` immediately before `await this.#client.close()` (blocking any straggler callback during error teardown), and resets `#receivedConfigUpdate`, `#receivedModeUpdate`, `#contextUsage`, `#configOptions`, `#reportedModel`, and `#currentModeId`.
* Added an optional `fingerprintRuntime?: typeof fingerprintAcpRuntimeV0` option on `AcpDevelopAdapterOptionsV0` (defaulting to `fingerprintAcpRuntimeV0`, zero production behavior change) to allow deterministic opening-window tests without sleeps, polling, or executable-size assumptions.
* **Post-`session/new` wire-order preservation (`adapters/acp/client.ts`):** Hosted CI exposed a real OS pipe-coalescing race in `withRawSessionUpdates` when a `session/new` response and immediate post-open `session/update` notifications arrive in the same `read()` buffer: `TransformStream.transform` delivered the `session/update` synchronously before `#openSession()` finished recording `#sessionId`, falsely dropping the first startup update as `session-id-mismatch`. Added a narrow `#sessionOpenGate` in `AcpClientV0` so updates following the `session/new` (or `session/resume`) response await `#openSession()` settlement in FIFO stream order (verified 5/5 on single-chunk coalesced writes), while unsolicited updates preceding the open response still fail closed immediately with `session-id-mismatch`.

---

## 3. Configuration Precedence and Model-Provenance Rules

| Rule | Implemented Behavior |
| :--- | :--- |
| **Authoritative full replacement** | Any schema-valid `config_option_update` (including `configOptions: []`) sets `#receivedConfigUpdate = true` and replaces `#configOptions` and `#reportedModel` in native arrival order. |
| **Handshake fallback precedence** | `session/new` `initialConfigOptions` (and `initialModes`) are applied only if `!#receivedConfigUpdate` (resp. `!#receivedModeUpdate`). Older handshake snapshots can never restore superseded configuration. |
| **Invalid / rejected updates** | Malformed `config_option_update` payloads fail pinned schema validation in `AcpClientV0.#onUpdate()` (`runtime.malformed-event`), never reach `#onAcpLiveUpdate()`, and never set `#receivedConfigUpdate`. |
| **`reportedModel` provenance** | `AcpDevelopAdapterV0` derives `#reportedModel` exclusively from the `category === "model" \|\| id === "model"` selector in the latest authoritative `configOptions`. If a replacement clears `configOptions` (`[]`) or omits the `model` selector, `#reportedModel` becomes `null` — representing the absence of a reported configurable model selector, **not** proof that no model is running. |
| **Failed open & successor isolation** | Failed `open()` immediately clears `#opening`, `#receivedConfigUpdate`, `#receivedModeUpdate`, `#configOptions`, `#reportedModel`, `#currentModeId`, and `#contextUsage`. Every fresh adapter instance starts with clean state. |

---

## 4. Timing-Controlled Before/After Regression Evidence

### Deterministic Opening-Window Mechanism

`tests/develop-acp-live.test.ts` wraps `writer.store.ingest` on the `EndoEventStoreWriterV0` passed to `adapter.open(writer)` and blocks `fingerprintRuntime` until the expected durable `session.config-observed` / `session.update-observed` / `runtime.malformed-event` events are ingested, then releases via `queueMicrotask`. Because `AcpClientV0.#onUpdate()` invokes `onLiveUpdate` synchronously right after durable recording, releasing on the next microtask guarantees `#onAcpLiveUpdate` has completed inside the `#opening` window before `open()` finishes — with zero `sleep()`, zero post-open `pollUntil()`, and zero executable-size assumptions.

### Empirical Before/After Comparison

Executed against temporary detached worktrees of unmodified `4fdbcbdad9` (pre-Antigravity baseline) and unmodified `c2c15d3333` (audited head), plus the remediated working tree:

| Case | `4fdbcbdad9` (pre-Antigravity) | `c2c15d3333` (audited pre-A01) | Remediated Working Tree |
| :--- | :--- | :--- | :--- |
| **Startup `usage_update`** | **FAIL:** `contextUsage: null` | PASS: `{ used: 0, size: 1048576, cost: null }` | **PASS:** `{ used: 0, size: 1048576, cost: null }` (immediate on `open()`, no `pollUntil`) |
| **A01: `initial-model` → `newer-model` → `[]`** | **FAIL:** `configIds: [["model","initial-model"]]`, `reportedModel: "initial-model"` | **FAIL:** `reportedModel: "newer-model"` (and restores `[["model","initial-model"]]` when evaluated at the `length === 0` fallback) | **PASS:** `configOptions: []`, `reportedModel: null` |
| **A01: `initial-model` → startup `[]`** | **FAIL:** `configIds: [["model","initial-model"]]`, `reportedModel: "initial-model"` | **FAIL:** `configIds: []`, `reportedModel: "initial-model"` | **PASS:** `configOptions: []`, `reportedModel: null` |
| **A01: startup removal of model selector (`[thinking]`)** | **FAIL:** `configIds: [["model","initial-model"],["thinking","low"]]`, `reportedModel: "initial-model"` | **FAIL:** `configIds: [["thinking","high"]]`, `reportedModel: "initial-model"` | **PASS:** `configOptions: [["thinking","high"]]`, `reportedModel: null` |
| **A01: post-connect `[]`** | **FAIL:** `configIds: []`, `reportedModel: "initial-model"` | **FAIL:** `configIds: []`, `reportedModel: "initial-model"` | **PASS:** `configOptions: []`, `reportedModel: null` |

Additionally, reverting only the A01 guard (`!this.#receivedConfigUpdate` → `this.#configOptions.length === 0` and `if (parsed.reportedModel !== null)`) in a temporary detached copy causes the new deterministic `reproduces A01` Vitest regression to fail immediately (exit `1`):

```text
FAIL tests/develop-acp-live.test.ts > DEVELOP-ANTIGRAVITY-REMEDIATION-001 (A01) — Startup configuration precedence and model provenance > reproduces A01: nonempty startup replacement followed by empty replacement retains [] and clears reportedModel (never restores initial-model)
AssertionError: expected [ { id: 'model', …(3) } ] to deeply equal []
```

### Full Regression Matrix (`tests/develop-acp-live.test.ts`, 40/40 passed)

1. Initial snapshot, no replacement → initial `configOptions` + `reportedModel: "initial-model"` + `currentModeId: "initial-mode"` retained.
2. Nonempty startup replacement → `newer-model` + `newer-mode` retained over handshake snapshot.
3. Empty startup replacement (`[]`) → `configOptions: []`, `reportedModel: null`.
4. Nonempty (`newer-model`) followed by empty (`[]`) → `configOptions: []`, `reportedModel: null`, `session-attached` detail omits superseded models.
5. Empty (`[]`) followed by nonempty (`restored-model`) → `configOptions: [restored-model]`, `reportedModel: "restored-model"`.
6. Empty replacement (`[]`) after connection → `configOptions: []`, `reportedModel: null`.
7. Replacement removing model selector (`[thinking]`) both during startup and after connection → `[thinking]` retained, `reportedModel: null`.
8. Invalid/malformed startup `config_option_update` (`configOptions: "not-an-array"`) → rejected via pinned schema (`runtime.malformed-event`), does not establish replacement standing, `initial-model` retained.
9. Failed opening after metadata receipt (`config_option_update`, `current_mode_update`, `usage_update`, then injected `fingerprintRuntime` failure) → `open()` rejects and `liveView()` has empty `configOptions`, `reportedModel: null`, `currentModeId: null`, `contextUsage: null`.
10. Fresh successor attachment → clean initial state (`successor-model`, `currentModeId: null`, `contextUsage: null`).
11. Immediate startup `usage_update` notification → `contextUsage: { used: 0, size: 1048576, cost: null }` available immediately when `open()` resolves (zero `pollUntil`).

---

## 5. Original Startup Usage Preservation Results

* The independently verified `DEVELOP-ANTIGRAVITY-001` startup `usage_update` fix (`#opening` + `#applySessionMetadataUpdate("usage_update", ...)`) is preserved intact.
* The previously `pollUntil`-based `startup-usage` test in `tests/develop-acp-live.test.ts` has been replaced by a deterministic fingerprinting-barrier regression that asserts `fx.adapter.liveView().contextUsage` equals `{ used: 0, size: 1048576, cost: null }` synchronously upon `open()` resolution.
* No additional provider inference or account-backed `agy acp` session was invoked during this remediation tranche (per Section 7 scope discipline).

---

## 6. Acceptance Artifact Availability and Sanitized Evidence Index

All four original local artifacts from the authorized `DEVELOP-ANTIGRAVITY-001` Phase B–E run remain preserved intact on the operator's workstation under an access-restricted local directory (`0700`); private result and screenshot files are mode `0600` and are **not** committed to git (no credentials, session identifiers, private prompts, or account data are committed).

* **Original Endophasia Revision During Phase B–E Run:** `4fdbcbdad9195198d08bf21dbf94feca096fcf47` (Phase B baseline) and `c2c15d33335981f767a93f15e4c97f5bcbb82fa8` (post-startup-usage-fix re-verification and Phases C–E).
* **Installed Executable Identity:** `/home/noctem/.local/bin/agy`, version `1.5.26`, stripped 64-bit ELF PIE (`320,197,608` bytes), SHA-256 `e3750a6a1ff2fe9270e1ba85fecb3299e425aea6c372b8cc3ae4781803c83d82`, Endophasia fingerprint digest `5e1455e0f3fac3f7a2de3f31371e2b96157d79850fcc090b7a835594cc287189` (`reduced`).
* **Local Artifact Directory:** `/home/noctem/.gemini/antigravity/brain/1703101f-8e82-4f56-93b1-0e5c005d3053/scratch/` (mode `0700`, owned by local workstation user `noctem`; not inside the git checkout and not readable from an isolated sandbox without explicit operator handoff).

| Artifact | Size / Mode | SHA-256 Digest | Experimental Scope & Evidence Class | Availability & Privacy Standing |
| :--- | :---: | :--- | :--- | :--- |
| `phase-b-probe.ts` | `9,174` B (`0644` inside `0700` dir) | `9a4b07bf0f79969c88767d5e2cacb591f00b876c55750f2bfe83910ef06c3fe8` | Phase B provider-free (zero-prompt, account-backed `session/new`) handshake & teardown harness against `/home/noctem/.local/bin/agy acp` | Preserved locally; runnable by operator via `node phase-b-probe.ts` (note: `session/new` is account-backed) |
| `phase-cde-run.ts` | `20,533` B (`0644` inside `0700` dir) | `3780e20e778cd44f363368d8c38e08480d340101af735044c74a6594464a3cf4` | Operator-authorized 6-turn Phase C inference + Phase D Chromium Studio + Phase E multi-attachment (`1 real agy 1.5.26 + 2 synthetic Pi/Codex`) driver | Preserved locally; do **not** rerun without fresh operator inference authorization |
| `phase-cde-report.json` | `24,241` B (`0600`) | `b4a807aca2067ffcfbfe100e0bfb85467bfaec8b1e3583912cce52eaa9c875f9` | Structured JSON results of the authorized 6-turn Phase C–E run (PID/session continuity, disposable file checks, cancel/recovery timings, privacy canary check, Chromium assertions) | Preserved locally, restricted `0600`; **not committed** (contains experimental session metadata / tool outputs); Phase C–E claims therefore remain **implementation-reported** unless operator grants local read access during audit |
| `antigravity-studio-phase-d.png` | `246,302` B (`0600`) | `9bba3db5e5c5420db0955cfb4728c43a526b9681f6627725dd78a91b301f75c1` | Real headless Chromium screenshot of Studio UI attached to live `agy acp 1.5.26` during Phase D | Preserved locally, restricted `0600`; **not committed** (contains rendered experimental session transcript) |

* **Missing / Unavailable Artifacts:** The disposable `/tmp/endo-agy-accept-*` workspace and its raw E4 store created during the 8 December 2026 run were cleaned up on exit as designed; only the structured `phase-cde-report.json` summary, driver scripts, and Phase D screenshot were retained locally. No replacement historical evidence has been manufactured.

### Epistemic Wording Corrections Applied (`docs/designs/develop-antigravity-001.md`)

* Observation 2 updated to state that the reduction from `14,597` to `14,506` reported context tokens is **observed**, and context rollback is a *possible explanation*, not an independently established internal mechanism.
* Observation 3 updated to state that first-turn context usage of `13,551` tokens is **observed**, and precise attribution to system prompts, tool declarations, skills/commands, or other harness overhead remains **unmeasured**.
* Native permissions (`session/request_permission`) and `plan` emission remain explicitly marked **`unverified`** for `agy 1.5.26`.

---

## 7. Verification Commands, Results, Environment, and Source Digests

* **Host Environment:** Arch Linux x86-64, Node `v26.13.1` (`engines.node: ">=22.19.0"`), `/usr/bin/chromium` (`ENDO_REQUIRE_BROWSER=1`), short private `TMPDIR` under `/tmp`.

| Command | Exit | Result |
| :--- | :---: | :--- |
| `npm run typecheck` | `0` | Passed (`tsconfig.json` + `studio-ui/tsconfig.json`) |
| `npm run lint` | `0` | Passed (`biome check .`, 0 errors) |
| `npm run test:inventory` | `0` | Passed (`370` test files accounted for) |
| `npm run build && npm run build:studio-ui` | `0` | Passed (bundled CLI + 12 Studio UI dist files) |
| `npx vitest --run tests/acp-adapter.test.ts tests/acp-boundary.test.ts tests/acp-schema.test.ts tests/acp-semantics.test.ts tests/acp-loss-accounting.test.ts tests/develop-adapter-contract.test.ts tests/develop-acp-live.test.ts tests/develop-acp-remediation.test.ts tests/endo-multi-attachment-acp-process.test.ts tests/endo-multi-attachment-process.test.ts tests/endo-workbench-tools.test.ts tests/endo-studio-workbench-model.test.ts tests/endo-studio-reasoning-model.test.ts tests/endo-studio-course-model.test.ts tests/codex-workbench-broker.test.ts tests/endo-studio-source.test.ts` | `0` | **16/16 test files passed, 349/349 tests passed** (`develop-acp-live.test.ts` 40/40, `develop-acp-remediation.test.ts` 25/25) |
| `npx vitest --run tests/workbench-terminal-command.test.ts tests/endo-workbench-broker.test.ts tests/endo-workbench-http.test.ts tests/endo-workbench-reasoning.test.ts` | `0` | **4/4 supplementary suites passed, 86/86 tests passed** |
| `ENDO_REQUIRE_BROWSER=1 npx vitest --run tests/develop-acp-studio-browser.test.ts tests/develop-multi-attachment-studio-browser.test.ts` | `0` | **2/2 Chromium suites passed, 12/12 real Chromium tests passed** (6 ACP + 6 multi-attachment) |

### Verified Source Manifest (SHA-256, verified via `sha256sum -c`)

```text
b0cf364b7bab517c7736f8d0bc989d533418c7fcd040c82870d41280ee1c2cd1  adapters/acp/client.ts
c939d46d60883bd53bf666a50ed99fc7a524166a1a4a1075084f4b4affb83a5e  adapters/acp/develop-adapter.ts
b8818de7ebd651ea8ed351450e72e36d28819dc3840cc09298035f4e25ee7831  tests/fixtures/fake-acp-agent.ts
34de2bf53091c7314efa9d89ef11fd0234dc0efaa98a20ed46fccd69ed6ff557  tests/develop-acp-live.test.ts
```

---

## 8. Hosted CI Status

Hosted GitHub Actions CI is triggered upon pushing the replacement head to PR #213 (`feat/develop-antigravity-001`). The exact replacement commit SHA and complete hosted CI status are reported alongside the push (avoiding circular self-reference inside this file).

---

## 9. Remaining Limitations

1. **Independent audit closure pending:** `A01` is implementation-verified here and awaits Sol's independent closure verification on the pushed replacement head.
2. **No new provider inference performed:** Per tranche constraints, the 6-turn `agy acp 1.5.26` run was not repeated; native `session/request_permission` and `plan` emission remain **`unverified`** for `agy 1.5.26`, and overall real installed-agent standing remains **`PARTIAL`**.
3. **Private artifact access boundary:** Local Phase B–E artifacts (`phase-cde-report.json`, `antigravity-studio-phase-d.png`) remain access-restricted (`0700`/`0600`) outside git to uphold Endophasia's privacy boundary; Phase C–E claims accordingly retain **implementation-reported** standing unless inspected directly by an authorized local reviewer.
4. **No alternative native model source in ACP v1 stable schema:** `reportedModel` reflects only the current configurable `model` selector in `configOptions`; clearing or omitting that selector sets `reportedModel: null` rather than inferring model identity from unstable extensions.
