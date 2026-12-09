# DEVELOP-ANTIGRAVITY-001 — Real Installed-Agent Acceptance Report

**Final Standing:** **`REAL INSTALLED-AGENT ACCEPTANCE PARTIAL`**  
**Provider Inference Acceptance (Reported Separately):** **PASSED (bounded 6-turn authorized run on `agy acp 1.5.26` / `gemini-4-neon`, excluding unexercised native permission prompt & plan emission)**  
**Repository:** `noctem-o/endophasia`  
**Branch:** `feat/develop-antigravity-001`  
**Status:** Submitted as reviewable PR (unmerged); raw private experimental traces kept local (`0700`) and excluded from repository commits.

> **Standing Discipline:** This report keeps evidence classes strictly separated: synthetic protocol conformance (`fake-acp-agent.ts`), real installed-agent handshake (`agy acp 1.5.26`), real Studio Chromium attachment, multi-attachment coexistence (`1 real installed Antigravity ACP + 2 synthetic Pi/Codex peers`), and operator-authorized live provider inference (6 bounded turns). Natural `session/request_permission` and `plan` updates were not triggered during the authorized run and remain **`unverified`** for `agy acp 1.5.26`; accordingly, overall standing is **PARTIAL**, not full **PASSED**.

---

## 1. Exact Endophasia Revision

* **Starting `origin/main` Baseline:** `4fdbcbdad9195198d08bf21dbf94feca096fcf47` (includes PR #210 native ACP v1 merge `3e91cfceb2`, independently verified ACP head `939ac203ab`, and subsequent README/docs PRs `#211` and `#212`).
* **Historical Audit Disclosure:** `ACP-LIVE-CLOSURE-004` was not stored inside this repository checkout; the verified ACP v1 foundation head (`939ac203ab`) and merged baseline (`4fdbcbdad9`) were inspected directly from `adapters/acp/`, `cli/acp.ts`, `docs/designs/develop-acp-live-001.md`, and `docs/designs/develop-acp-live-001-acceptance.md`.
* **Host Environment:** Arch Linux x86-64, Node `v26.13.1` (`engines.node: ">=22.19.0"`), headless Chromium (`ENDO_REQUIRE_BROWSER=1`).

---

## 2. Installed Antigravity Version and Fingerprint

### Observed Installations on Workstation

1. **Antigravity CLI (`agy`) — Target ACP v1 Binary:**
   * **Resolved Path & Realpath:** `/home/noctem/.local/bin/agy` (installed by operator via `curl -fsSL https://antigravity.google/cli/install.sh | bash`)
   * **Packaging Format:** Standalone stripped 64-bit ELF PIE executable (`320,197,608` bytes, GNU/Linux 3.2.0, `BuildID=8d497ba5f578d2102a8f25cd5b36124e`), independent of the Antigravity Desktop App.
   * **Executable SHA-256:** `e3750a6a1ff2fe9270e1ba85fecb3299e425aea6c372b8cc3ae4781803c83d82`
   * **Version:** `1.5.26` (`agy --version` matches `initialize.agentInfo.version`)
   * **Endophasia Fingerprint (`endo.harness-fingerprint.v1`):**
     * `methods`: `["explicit-path", "realpath", "entrypoint-sha256"]`
     * `identity.basis`: `"runtime-content.v1"`
     * `identity.digest`: `5e1455e0f3fac3f7a2de3f31371e2b96157d79850fcc090b7a835594cc287189`
     * `identity.confidence`: `"reduced"` (honest: standalone binary exposes no verified package-scoped runtime-content tree; entrypoint digest covers the binary alone).
2. **Antigravity Desktop App (Separate, Untouched):**
   * Observed read-only at `/home/noctem/Antigravity/Antigravity-x64/antigravity` (`SHA-256: 3ba9114b7fbaafaf548f72c5d1bc86b7dc81098a85361784359c2c1199625bfc`, Electron `version` file `44.9.1`). Does **not** ship a standalone `agy` CLI binary; kept strictly isolated from all experimental runs.

---

## 3. Verified Launch Procedure

Confirmed directly via `agy acp --help` and exercised through Endophasia's `AcpDevelopAdapterV0` and `AcpWorkbenchBrokerV0` without shell interpolation:

### Standalone Everyday Workbench (Default)
```sh
endo develop --harness acp \
  --agent-command /home/noctem/.local/bin/agy \
  --agent-arg acp \
  --cwd /path/to/workspace
```

### Strict Per-Prompt Terminal Confirmation
```sh
endo develop --harness acp --mode strict \
  --agent-command /home/noctem/.local/bin/agy \
  --agent-arg acp \
  --cwd /path/to/workspace
```

### Joined Multi-Attachment Studio (Linux)
```sh
STORE=/path/to/store
JOIN=/tmp/endo-join
endo store init --root "$STORE" --format per-attachment-v1
endo studio --root "$STORE" --join "$JOIN"
endo develop --harness acp --root "$STORE" --cwd /path/to/workspace \
  --agent-command /home/noctem/.local/bin/agy --agent-arg acp --join "$JOIN"
```

* **Environment requirement:** Endophasia's default minimal child environment (`PATH` + `HOME` only, zero `--env-pass` needed) was sufficient for `agy acp 1.5.26`.
* **Documented optional `agy acp` flags (verified present in `agy acp --help`):** `--sandbox`, `--process-per-session`, `--add-dir`, `--agent`, `--disable-telemetry`, `--log-file`, `--login` (`--dangerously-skip-permissions` exists in `agy` but was **not** used and is discouraged outside verified isolation).

---

## 4. Authentication Prerequisites

* **Official documentation (`https://antigravity.google/docs/install.md`, `https://antigravity.google/docs/ide/extensions/acp.md`):** Antigravity App and Antigravity CLI share a unified local authentication layer (Linux Secret Service/keyring). Supported native methods advertised in `initialize.authMethods`: `oauth-personal`, `oauth-business`, `gemini-api-key` (requires `modelProvider: "gemini"` in `~/.gemini/antigravity-cli/settings.json` + `GEMINI_API_KEY`), and `agent-platform` (Google Cloud ADC).
* **Observed workstation behavior:** With the operator already signed into Antigravity on the workstation, `agy acp 1.5.26` authenticated silently under Endophasia's minimal `PATH`+`HOME` environment (including even when tested with a temporary empty `HOME` directory, indicating OS keyring / UID-scoped session lookup). No credentials, keyrings, or session tokens were inspected, extracted, or automated.
* **Operator-driven login when unauthenticated:** Run interactive `agy` or `agy acp --login` once outside Endophasia, then retry `endo develop --harness acp`.

---

## 5. Native Handshake Results (Phase B — Zero Prompts Sent)

Executed in an isolated `0700` `/tmp` workspace against unmodified `origin/main` (`4fdbcbdad9`) and re-verified after the startup-metadata fix:

| Handshake Property | Observed Value |
| :--- | :--- |
| **Framing & stdout/stderr** | Clean NDJSON on `stdout`; `0` lines on `stderr` during `initialize` and `session/new`. |
| **`protocolVersion`** | `1` (exact ACP v1 negotiation; passed `@agentclientprotocol/sdk@1.7.0` schema validation). |
| **`agentInfo`** | `{ "name": "Antigravity ACP Server", "version": "1.5.26" }`. |
| **`agentCapabilities`** | `loadSession: true`, `promptCapabilities: { image: true, audio: false, embeddedContext: true }`, `sessionCapabilities: { resume, close, load, list, additionalDirectories, fork }`, `mcpCapabilities: { http: true }`, `auth: { logout: {} }`, `_meta.antigravity: { tier: true, systemPrompt: { append: true }, autoReview: true }` (emitted with both camelCase and snake_case keys; accepted cleanly by pinned validator). |
| **`authMethods`** | `["oauth-personal", "oauth-business", "gemini-api-key", "agent-platform"]`. |
| **`session/new`** | Returned UUID `sessionId` in `1,946–2,215 ms`. **Important honesty disclosure:** `session/new` performs an authenticated account-backed bootstrap (returning `_meta.antigravity.tier: { name: "Google AI Pro", id: "g1-pro-tier" }` and `19` account-eligible `models.availableModels`), while invoking **zero model inference** (`used: 0` tokens). `session/new` is therefore **inference-free, not network/account-free**. |
| **Reported models & config** | `configOptions`: `model` (`gemini-4-neon`, 8 choices), `thought_level` (`high`, 4 choices: `low`/`medium`/`high`/`xhigh`), `mode` (`default`, 4 choices: `default`/`accept-edits`/`auto`/`plan`). `models.currentModelId: "gemini-4-neon-high"`. |
| **Immediate post-open updates** | `available_commands_update` (56 commands) and `usage_update` (`used: 0, size: 1,048,576`). |
| **Graceful teardown** | `adapter.close()` completed in `197 ms`, `exitCode: 0`, `signal: null`, `pidAliveAfterClose: false`. Durable E4 stream `completeness: "complete"`, `verification: "global"`, 8 structural events. |

---

## 6. Version-Specific Antigravity Capability Matrix (`agy 1.5.26`)

| Capability | Documented | Advertised | Observed | Endophasia support | Evidence | Standing |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **Native ACP handshake** | Yes (`agy acp`) | `protocolVersion: 1` | Yes (clean NDJSON, 0 stderr) | Full (`AcpClientV0` + `AcpDevelopAdapterV0`) | Real `agy 1.5.26` Phase B + synthetic conformance | **`admitted`** (`observed`, `tested`) |
| **Session creation** | Yes (`session/new`) | Implicit ACP v1 | Yes (UUID `sessionId`, account-backed, 0 inference) | Full (fresh owned session) | Real `agy 1.5.26` Phase B/C + durable stream | **`admitted`** (`observed`, `tested`) |
| **Sequential prompts** | Yes (`session/prompt`) | `promptCapabilities` (`image`, `embeddedContext`) | Yes (6 sequential turns on identical PID & `sessionId`, Turn 2 recalled Turn 1) | Full (idle-only text prompts, Everyday/Strict) | Real `agy 1.5.26` Phase C Turns 1–6 | **`admitted`** (`observed`, `tested`) |
| **Model identification** | Yes (`configOptions` / `models`) | `model: gemini-4-neon`, `currentModelId: gemini-4-neon-high` | Yes (displayed in Studio rail, mode bar, Context panel) | Read-only display (`reportedModel`, `configOptions`) | Real `agy 1.5.26` Phase B/C/D | **`admitted-partial`** (`observed`, read-only) |
| **Model selection** | Yes (`session/set_config_option`) | `configOptions[id=model]` (8 choices) | Not exercised (no Endophasia mutation UI) | Unsupported in Tranche 1 (read-only) | Inspected in `session/new` | **`unsupported`** (Endophasia Tranche 1) |
| **Assistant streaming** | Yes (`agent_message_chunk`) | Implicit ACP v1 | Yes (streamed & finalized across Turns 1–6) | Full (bounded 32 KiB / 32 parts, live open truncation) | Real `agy 1.5.26` Phase C/D Chromium | **`admitted`** (`observed`, `tested`) |
| **Reasoning updates** | Yes (`thought_level` / `agent_thought_chunk`) | `configOptions[id=thought_level]` | Yes on non-trivial Turn 5 (`291` chars `Reasoning summary`); absent on trivial Turns 1–4, 6 | Relayed memory-only as `provenance: "reasoning-summary"` | Real `agy 1.5.26` Phase C Turn 5 + Phase D Chromium | **`admitted-partial`** (`observed`, runtime-selective) |
| **Tool lifecycle** | Yes (`tool_call`, `tool_call_update`) | Implicit ACP v1 | Yes: Turn 3 `read_file` (`file-read`) & Turn 4 `write_file` (`file-change`), both `running` → `completed` with `Path`, folded cleanly to 1 row each | Bounded `AcpToolLifecycleReducerV0` (disjoint `acp-t<turn>-<n>` refs, partial metadata) | Real `agy 1.5.26` Phase C Turns 3–4 + Phase D Chromium | **`admitted-partial`** (`observed`, args/results withheld) |
| **Plans** | Yes (`plan`) | Not separately advertised | Not observed during bounded 1-tool tasks | Supported (`plan` summary + `activity: plan`) | Synthetic only; not emitted by `agy` in Phase C | **`unverified`** (`documented`, not observed on `agy 1.5.26`) |
| **Context usage** | Yes (`usage_update`) | Emitted post-`session/new` & per turn | Yes: `0 → 13,551 → 13,676 → 14,013 → 14,302 → 14,597 → 14,506 / 1,048,576` (`cost: null`) | Context window `used / size` (fixed startup drop during `open()`) | Real `agy 1.5.26` Phase B (post-fix) + Phase C/D | **`admitted-partial`** (`observed`, no per-turn token split/cost) |
| **Native permissions** | Yes (`session/request_permission`) | `mode: default` advertised | **Not triggered naturally** (workspace `write_file` in `cwd` was auto-permitted by `agy` under `default` mode) | Terminal-only one-shot bridge (`allow_once`/`reject_once`/`cancelled`, read-only in Studio) | Synthetic only; not triggered on `agy 1.5.26` in Phase C | **`unverified`** (`documented`, not naturally observed) |
| **Terminal cancellation** | Yes (`session/cancel`) | Implicit ACP v1 | Yes: Turn 5 mid-stream cancel settled `cancelState: "agent-reported-cancelled"`, `stopReason: "cancelled"`, followed by clean Turn 6 recovery | Terminal-only `requestTerminalCancel()` | Real `agy 1.5.26` Phase C Turns 5–6 + Phase D Chromium | **`admitted-partial`** (`observed`, unacknowledged notification) |
| **Exact Studio Stop** | No (ACP v1 has no turn-targeted cancel) | None | Unavailable (Studio Stop disabled / `not-offered`) | Intentionally refused (`409 not-offered`) | Real `agy 1.5.26` Phase D Chromium + contract tests | **`unavailable`** (ACP v1 protocol limit) |
| **Steer** | No (not in ACP v1) | None | Unavailable | Refused (`409 not-offered`) | Contract + Studio tests | **`unsupported`** |
| **Queue** | No (not in ACP v1) | None | Unavailable | Refused (`409 not-offered`) | Contract + Studio tests | **`unsupported`** |
| **Session loading/resume** | Yes (`session/load`, `session/resume`, `session/list`, `session/fork`) | `loadSession: true`, `sessionCapabilities.{load,resume,list,fork,close}` | Not exercised | Unsupported in Tranche 1 (fresh owned sessions only) | Advertised in Phase B `initialize` | **`unsupported`** (Endophasia Tranche 1) |
| **Multi-attachment coexistence** | N/A (Endophasia `--join`) | N/A | Yes: real `agy 1.5.26` + synthetic Pi + synthetic Codex in one Studio window | Full (`EndoLiveAttachmentRegistryV0` / `studio --join`) | Phase E Chromium (**1 real + 2 synthetic peers**) | **`admitted-partial`** (`observed` with synthetic peers; 3-real-agent run not performed) |
| **Process teardown** | Yes (`session/close` + stdio EOF) | `sessionCapabilities.close: {}` | Yes: `close()` exited code `0`, `signal: null`, `pidAliveAfterClose: false`, transcript cleared | Process-group teardown + memory wipe | Real `agy 1.5.26` Phase B & Phase E | **`admitted`** (`observed`, `tested`) |

---

## 7. Studio Integration Results (Phase D — Real Chromium)

Real headless Chromium drove the built Studio UI over the live `agy acp 1.5.26` session:

* **Rail & identity:** Rendered `acp.antigravity`, `ACP · gemini-4-neon`, Everyday authority bar (`ACP v1 · Antigravity ACP Server · gemini-4-neon · mode default`), and Context panel (`harness: ACP`, `protocol: ACP v1`, `reported agent: Antigravity ACP Server 1.5.26`, `reported model: gemini-4-neon`, `mode: default`, `native session: <uuid>`). At the preserved Phase D screenshot capture (`14:19:39`, while Turn 6 was `run open`), the Context panel showed `last stop reason: cancelled` and `context window: 14,597 / 1,048,576`; upon Turn 6 settlement (`phase-cde-report.json`), `lastStopReason` settled to `end_turn` and `contextUsage` settled to `14,506 / 1,048,576`.
* **Transcript fidelity:** All 6 user prompts rendered exactly once (`users.length === 6`, zero echo duplication), 2 folded tool rows (`read_file` and `write_file`, both `completed reported by acp-live` with reported `Path`), Turn 5 `Reasoning summary` (`36 words`, `291` chars, folded by default) with explicit `cancelled (reported): what is shown may be incomplete`, and Turn 6 clean `RECOVERED` recovery recorded in `phase-cde-report.json`.
* **Controls:** Studio Stop stayed disabled (`stopDisabled: true`); Everyday standing authority covered idle-only `prompt` without covering native permissions.
* **Memory-only privacy boundary:** `broker.transcript.cleared === true` and `view(0).items.length === 0` immediately on retire; durable E4 stream (`55` events, `34,416` bytes, `verification: "global"`, `completeness: "complete"`) contained **0 leaked privacy canaries** (`["alpha\nbeta", "RECOVERED", "prime numbers", "hello.txt", "note.txt", "verified"]`).
* **Browser errors:** Zero JS console/exception problems across all 6 turns (only two expected `HTTP 410 Gone` poll responses right at the moment `acp.antigravity` was retired during Phase E).

---

## 8. Multi-Attachment Results (Phase E — 1 Real Antigravity ACP + 2 Synthetic Peers)

* **Evidence class label:** **1 real installed Antigravity ACP (`acp.antigravity`, `agy 1.5.26`) + 2 synthetic peers (`pi.default`, `codex.default`)** sharing one E4 `per-attachment-v1` store and one Studio listener in real Chromium. (This is **not** a three-real-installed-agent acceptance run.)
* **Verified behaviors:**
  * All 3 live attachments + 3 independent recorded streams appeared cleanly in the attachment rail with distinct runtime/model badges (`Pi · fake-pi`, `Codex · gpt-6.2-sol`, `ACP · gemini-4-neon`).
  * Switching **Viewed** to `pi.default` kept **Controlling** on `acp.antigravity` (`"Reading pi.default · controls act on acp.antigravity"`).
  * Independently pairing `pi.default` and dispatching a synthetic Pi prompt left `acp.antigravity`'s transcript watermark unchanged (`agySeqUnchangedDuringPiPrompt: true`, zero cross-attachment delivery).
  * Retiring `acp.antigravity` (`broker.dispose()` + `adapter.close()` + `deregister("closed")`) killed its child process (`agyPidAliveAfterClose: false`), wiped its memory-only transcript, and marked it `unavailable` in the rail while `pi.default` (`working`) and `codex.default` (`idle`) continued unaffected.

---

## 9. Authorized Live Inference Results (Phase C — Reported Separately)

Explicitly authorized by George on 8 December 2026 in an isolated `0700` `/tmp/endo-agy-accept-*` workspace (`mode: default`, `gemini-4-neon`, `thought_level: high`, 6 turns, 60 s per-turn timeout, workspace deleted on exit):

| Turn | Prompt Goal | Elapsed | Stop Reason | Tools Observed | Thought Summary | Context Window (`used / size`) | Outcome |
| :---: | :--- | :---: | :--- | :--- | :---: | :---: | :--- |
| **1** | Text-only (`"Reply with exactly the word OK..."`) | `3.5 s` | `end_turn` | None | None | `13,551 / 1,048,576` | Replied `"OK"` |
| **2** | Session continuity (recall Turn 1 word) | `3.7 s` | `end_turn` | None | None | `13,676 / 1,048,576` | Replied `"OK"` (same PID & `sessionId`) |
| **3** | Read-only task (`hello.txt`: 2 lines `alpha\nbeta`) | `15.7 s` | `end_turn` | `read_file` (`file-read`, `acp-t3-1`, `running → completed`) | None | `14,013 / 1,048,576` | Accurately reported 2 lines + exact contents |
| **4** | Disposable file creation (`note.txt`: `"verified"`) | `25.0 s` | `end_turn` | `write_file` (`file-change`, `acp-t4-1`, `running → completed`) | None | `14,302 / 1,048,576` | `note.txt` verified on disk (`"verified\n"`); no `session/request_permission` emitted |
| **5** | Terminal cancel mid-stream (80 prime facts) | `9.4 s` | `cancelled` | None | `291` chars (`reasoning-summary`) | `14,597 / 1,048,576` | `cancelState: "agent-reported-cancelled"`, `lifecycle.run-aborted` |
| **6** | Successor-turn recovery (`"Reply ... RECOVERED"`) | `3.5 s` | `end_turn` | None | None | `14,506 / 1,048,576` | Replied `"RECOVERED"`, `cancelState: "none"` |

---

## 10. Compatibility Defects and Implemented Corrections

No Antigravity-specific adapter or protocol-validation weakening was required. One genuine generic ACP v1 timing bug surfaced during Phase B and was fixed cleanly in the generic adapter:

1. **Defect — Startup `usage_update` dropped during `open()` executable fingerprinting (`adapters/acp/develop-adapter.ts`):**
   * **Reproducible trace:** `agy acp 1.5.26` sends `session/update` (`available_commands_update` + `usage_update { used: 0, size: 1048576 }`) immediately upon `session/new`, while `AcpDevelopAdapterV0.open()` is still `await`-ing `fingerprintAcpRuntimeV0()` (hashing the 306 MB `agy` binary). Because `#onAcpLiveUpdate()` returned early whenever `!this.#connected`, `usage_update` was recorded durably (`sequence: 5`) while `liveView().contextUsage` stayed `null` until Turn 1 completed.
   * **Classification:** Endophasia generic ACP v1 defect (valid ACP v1 timing per spec; not Antigravity-specific).
   * **Correction:** Added `#opening` tracking and `#applySessionMetadataUpdate()` in `adapters/acp/develop-adapter.ts` so valid `"stable"` session-metadata updates (`usage_update`, `config_option_update`, `current_mode_update`) arriving between `session/new` and `session-attached` populate `liveView()` immediately without emitting premature observations (and reset cleanly if `open()` throws).
   * **Re-verification on real `agy acp 1.5.26` (zero inference):** Immediately after `open()`, `adapter.liveView().contextUsage` now equals `{ used: 0, size: 1048576, cost: null }`.
2. **Minor doc correction:** Fixed `acp check|session` → `acp session` in `README.md` and `docs/status.md` (`cli/acp.ts` implements `endo acp session`, not `check`).

---

## 11. Regression Evidence

* **Deterministic opening-window regressions (`tests/fixtures/fake-acp-agent.ts` + `tests/develop-acp-live.test.ts`):** Verifies immediate post-`session/new` `usage_update { used: 0, size: 1048576 }` populates `adapter.liveView().contextUsage` immediately when `open()` resolves (deterministic fingerprinting barrier, zero post-open polling), plus full startup configuration-precedence and model-provenance coverage (`DEVELOP-ANTIGRAVITY-REMEDIATION-001`, see `docs/designs/develop-antigravity-001-remediation.md`).
* **Measured local verification on `feat/develop-antigravity-001` (refreshed after `A01` + `A02` remediations):**
  * `npm run typecheck` — exit `0` (`tsconfig.json` + `studio-ui/tsconfig.json`).
  * `npm run lint` — exit `0` (`biome check .`, 0 errors).
  * `npm run test:inventory` — exit `0` (`370` test files).
  * `npm run build && npm run build:studio-ui` — exit `0` (bundled CLI + 12 Studio UI dist files).
  * 16 primary ACP / Studio / multi-attachment suites — **16/16 files, 356/356 passed** (`develop-acp-live.test.ts` 47/47, `develop-acp-remediation.test.ts` 25/25).
  * 4 supplementary workbench suites — **4/4 files, 86/86 passed**.
  * 2 real Chromium suites (`ENDO_REQUIRE_BROWSER=1`) — **2/2 files, 12/12 passed** (`develop-acp-studio-browser.test.ts` 6/6, `develop-multi-attachment-studio-browser.test.ts` 6/6).
  * Installed package smoke (`ENDO_REQUIRE_BROWSER=1 npm run test:package`, verified at `c2c15d3333`) — exit `0`, **118 `ok` checks**, `--no-strip-types`, real Chromium.
* **Modified source digests (SHA-256, refreshed after `A01` + `A02` remediations, verified via `sha256sum -c`):**

```text
b44a689f313a5921e4dc4540f8c15b2d5bc8558642b9c16fd999c91acfe5dd73  adapters/acp/client.ts
c939d46d60883bd53bf666a50ed99fc7a524166a1a4a1075084f4b4affb83a5e  adapters/acp/develop-adapter.ts
b8818de7ebd651ea8ed351450e72e36d28819dc3840cc09298035f4e25ee7831  tests/fixtures/fake-acp-agent.ts
3bb9a333b40d7c7e7f4aec47641b2cd36097e5d4392e5b347a7390e95a84ab43  tests/develop-acp-live.test.ts
```

---

## 12. Exploratory Research Observations

1. **Selective cognitive visibility (`agent_thought_chunk`):** Even at `thought_level: "high"`, `agy acp 1.5.26` emitted `agent_thought_chunk` summaries only on the substantive Turn 5 task (`291` chars before cancel) and emitted zero thought updates on short trivial turns (Turns 1–4, 6). Absence of thought updates therefore cannot be interpreted as absence of model thinking.
2. **Context-window decrease after cancellation (observed):** `usage_update.used` rose monotonically across completed Turns 1–4 (`13,551 → 13,676 → 14,013 → 14,302`), rose to `14,597` during cancelled Turn 5, and **dropped** to `14,506` on Turn 6. Context rollback of Turn 5's aborted fragment is a *possible explanation* for this observed reduction, not an independently established internal mechanism.
3. **First-turn context usage (observed):** A fresh session in an empty `/tmp` workspace reported `13,551 / 1,048,576` tokens (`~1.3%` of window) on Turn 1. Precise attribution of this observed token count to system prompts, tool declarations, skills/commands (`56` entries in `available_commands_update`), or other harness overhead remains **unmeasured**.
4. **Protocol cleanliness (`session_info_update` & tool consistency):** `agy acp` emitted a schema-valid `session_info_update` right after Turn 1 (title/metadata update), emitted consistent `tool_call` (`running`) → `tool_call_update` (`completed`) pairs with clean `Path` locations for `read_file` and `write_file`, and never duplicated user prompts via `user_message_chunk` echoes.
5. **Native permission threshold under `default` mode:** Creating a file inside the session's `cwd` (`write_file`) did not trigger `session/request_permission` under `mode: "default"`; shell execution (`run_command`) or out-of-workspace operations are likely where `agy acp` requests explicit client permission.
6. **Coordinator usefulness vs. gaps:** `usage_update` gives a future read-only Coordinator clean context-window pressure (`used / size`) and clean tool lifecycle counts, while per-turn token/cost splits (`cost: null`), hidden thinking, and unverified tool execution outcomes remain unavailable via ACP v1.

---

## 13. Remaining Limitations and Blockers

1. **Native permissions (`session/request_permission`) remain `unverified` on `agy 1.5.26`:** Not triggered naturally during workspace `write_file` in `default` mode.
2. **Plans (`plan` updates) remain `unverified` on `agy 1.5.26`:** Not emitted during trivial single-tool tasks.
3. **Multi-attachment used synthetic Pi/Codex peers:** Coexistence of 3 simultaneously running *real* installed agents (real Pi + real Codex + real `agy acp`) has not yet been executed.
4. **ACP v1 protocol limits (by design):** No exact Studio Stop (session-wide `session/cancel` only, terminal-owned), no Steer, no Queue, no per-turn token/cost breakdown, no model/mode mutation UI in Tranche 1.
5. **Desktop App separation:** Antigravity Desktop App does not bundle `agy`; operators must install Antigravity CLI (`~/.local/bin/agy`) separately.
6. **Redundant `cancelled` badge UX nit:** On a cancelled turn that produced partial output (Turn 5), both the finalized assistant message and the following `run ended` marker show `cancelled (reported): what is shown may be incomplete`. Benign, noted for optional future Studio polish.

---

## 14. Recommended Next Steps

1. **Narrow follow-up permission & plan probe (operator-authorized, 2 turns):** Run one bounded benign shell-command task (e.g. `echo hello` inside a disposable `/tmp` directory) to observe whether `agy acp 1.5.26` triggers `session/request_permission` through Endophasia's terminal-only one-shot bridge, and one multi-step read-only task to observe whether `plan` updates emit cleanly.
2. **Three-real-agent multi-attachment smoke (optional):** Once authorized, join real installed Pi + real installed Codex + real `agy acp` via `endo studio --join` on disposable workspaces.
3. **Optional future Tranche 2 UX enhancements (out of scope here):** Read/write `session/set_config_option` picker for `model` / `thought_level` / `mode`, and deduplicating the `run ended` cancelled badge when the immediately preceding finalized assistant message already displays the same `stopReason`.
