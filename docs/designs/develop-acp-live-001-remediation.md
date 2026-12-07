# ACP-LIVE-REMEDIATION-001 — Implementation and Verification Report

**Status:** Implementation evidence complete; submitted for independent closure verification by Sol 6.2 High (PR #210 remains unmerged).  
**Repository:** `noctem-o/endophasia`  
**Pull Request:** https://github.com/noctem-o/endophasia/pull/210  
**Branch:** `feat/develop-acp-live-001`  
**Audited Base (`origin/main`):** `ef79f3263bc8ed2203c515a6bf035b12bc18def9`  
**Audited Head (`ACP-LIVE-AUDIT-001`):** `aec8ea708b6407882c9d1728d5480f659be116f6`  
**Implementation Baseline Verified Clean:** Yes (`HEAD === origin/feat/develop-acp-live-001 === aec8ea708b6407882c9d1728d5480f659be116f6`, zero intervening commits).  
**Audit Fixture Availability Note:** The external Sol `ACP-LIVE-AUDIT-001` report/fixture files were not stored inside this repository checkout; every reproduction case for `D01`–`D06` was faithfully reconstructed from the audit specification and codified as deterministic automated tests.  
**Runtime Verified Locally:** Node `v26.13.1` (`engines.node: ">=22.19.0"`), Chromium `158.0.8127.107 Arch Linux` (`ENDO_REQUIRE_BROWSER=1`).

> **Standing & Scope Note:** This report documents implementation evidence for `ACP-LIVE-REMEDIATION-001` over deterministic synthetic fixtures, actual CLI PTY output, and real headless Chromium. It does **not** claim independent audit closure (which belongs to Sol) and does **not** admit any real installed ACP agent (such as Antigravity `agy acp` or Claude Code `claude-agent-acp`) or real provider inference.

---

## 1. Architectural Summary

Rather than patching individual review symptoms, this tranche addressed the root invariants behind all six audit findings:

1. **Unified ACP Tool-Lifecycle Reducer (`D01`–`D03`, `adapters/acp/tool-lifecycle.ts`):** Introduced `AcpToolLifecycleReducerV0`, explicitly separating (a) exact native `toolCallId` storage under bounded count and UTF-8 byte budgets, (b) disjoint allocator-assigned public wire identity (`acp-t<turn>-<ordinal>`), (c) explicit non-regressive lifecycle state transitions with idempotent repeats and honest contradiction/capacity degradation, and (d) mutable bounded presentation (`name`, `kind` → `category`, `title`, `locations`) matching pinned ACP v1 `ToolCallUpdate` semantics while continuing to withhold raw `content`, `rawInput`, `rawOutput`, and `_meta`.
2. **Minimal Additive Wire & Studio Folding (`D02`–`D04`):** Updated `studio-ui/src/model/private-activity-wire.ts` and `studio-ui/src/model/workbench.ts` so `acp-live` tool updates with disjoint `callId` fold mutable presentation and valid non-regressive/same-status/degraded transitions cleanly across full, incremental, and paginated reads while preserving Pi and Codex semantics bit-for-bit. Extended `OpenMessage` (`studio-ui/src/model/workbench-wire.ts`, `studio-ui/src/develop/Live.tsx`) additively with closed-validated `truncated` and `partsDropped` so Studio displays live part truncation during streaming before settled replacement.
3. **Bounded Native Permission Admission & Cancellable Terminal Queue (`D05`):** Enforced concurrent pending-permission admission (`default 8`, configurable ceiling `20`, strictly within Studio's 20-item presentation bound) and per-request option limits (`12`) at the earliest `AcpClientV0` boundary before cloning or invoking downstream handlers, backed by defense-in-depth count/option/retained-byte (`64 KiB`) enforcement in `AcpDevelopAdapterV0` and an explicit, immediately abort-evicting `CancellableTerminalPromptQueueV0` in `cli/acp.ts` replacing the naive `.then()` promise chain.
4. **Uniform Startup Diagnostic Sanitisation (`D06`):** Closed the raw-`Error` bypass in `formatAcpOpenErrorV0`, added ACP `-32000` (`auth_required`) and `"protocol version"` classification, stripped ANSI CSI/OSC/ESC/C0/C1/DEL/bidi controls in `sanitizeAcpTerminalDiagnosticV0`, and wrapped `acpSessionCommand` with a top-level bounded sanitization boundary preserving `{ cause: error }`.

---

## 2. Closure Matrix (`D01`–`D06`)

| ID | Severity | Original Failure | Root Cause | Implementation Change | Primary Files & Lines | Regression Coverage | Residual Limitations |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **D01** | P2 | Native ID equal to `acp-ref:<sha256("call/1").slice(0,48)>` aliased with opaque native ID `"call/1"`, corrupting rows and cross-settling calls. | `safeRef` mixed verbatim `SAFE_REF` native IDs and hashed `acp-ref:` IDs in one overlapping namespace. | Replaced `safeRef` with disjoint monotonic allocator `acp-t<turn>-<ordinal>` inside `AcpToolLifecycleReducerV0`, keyed internally by exact native `toolCallId` under explicit entry & UTF-8 byte budgets; native IDs remain untouched for ACP protocol ops and native permissions. | `adapters/acp/tool-lifecycle.ts` (`L1–L456`), `adapters/acp/live-transcript.ts` (`L156–L300`) | `tests/develop-acp-remediation.test.ts` (`D01`: `call/1` vs legacy `acp-ref:` alias vs `acp-t1-1` vs same-name control, reverse settlement, native permission targeting) + 20 seeded generated sequences | Projected `callId` is opaque to the browser (`acp-t<turn>-<ordinal>`); raw native `toolCallId` is intentionally not exposed on the tool wire. |
| **D02** | P2 | Omitted/`null` status `tool_call_update` patches were dropped and repeated `in_progress` updates suppressed metadata changes. | `pushToolUpdate` returned early on omitted/`null` status, `#correlate` dropped repeated `running` updates, and Studio's reducer required immutable `name`/`category` and only folded open→terminal. | Implemented full ACP v1 partial-update semantics in `AcpToolLifecycleReducerV0` (`name`, `kind`→`category`, `title`, `locations`, `locations: []` clear, omitted/`null` preserve, raw fields withheld) and enabled disjoint-`callId` metadata folding for `acp-live` in `private-activity-wire.ts` and `workbench.ts`. | `adapters/acp/tool-lifecycle.ts` (`L174–L218`, `L305–L405`), `studio-ui/src/model/private-activity-wire.ts` (`L90–L97`), `studio-ui/src/model/workbench.ts` (`L399–L451`) | `tests/develop-acp-remediation.test.ts` (`D02`: partial `name`/`kind`/`title`/`locations`, `locations: []`, `null` preservation, repeated `running`, post-settlement patch without reopening, raw withholding) + 20 seeded sequences | Raw `content`, `rawInput`, `rawOutput`, and `_meta` remain withheld by design under Endophasia's privacy contract. |
| **D03** | P2 | Repeated pending/terminal reports could create duplicates; capacity overflow silently dropped correlation without honest status degradation. | Unbounded/ad-hoc `#pending` cleared silently on overflow; settled state was discarded immediately; open rows remained `running` when untrackable or after turn end. | Explicit lifecycle state machine with idempotent no-op detection, `tool_lifecycle_anomaly` notices on regressive/contradictory reports, `completed ↔ failed` degradation to `unknown`, explicit budgets (`128` active, `256` settled, `16 KiB` native ID bytes, `1 KiB`/ID), FIFO settled eviction before active pressure, `tool_tracking_degraded` notice + descriptor honesty + `status: "unknown"` for unadmitted open rows and turn-end unsettled rows, and clean fresh-turn reset. | `adapters/acp/tool-lifecycle.ts` (`L15–L20`, `L219–L456`), `adapters/acp/live-transcript.ts` (`L198–L225`, `L383–L401`) | `tests/develop-acp-remediation.test.ts` (`D03`: idempotency, contradictions, capacity degradation, fresh turn, and 20 seeded generated multi-turn sequences verifying all 9 invariants across full/incremental/paginated reads) | After settled-cache eviction (>256 settled calls in one turn), a bare `tool_call_update` with open status for an untracked ID degrades honestly to `unknown` rather than guessing whether it is new or regressive. |
| **D04** | P2 | Open streaming messages omitted part-loss accounting while settled messages reported `truncated` / `partsDropped`. | `AcpTranscriptOpenV1` (`OpenMessage`) only sent `{ id, afterSeq, parts }` and `OpenTurn` had no truncation indicator. | Added `truncated` and `partsDropped` to `AcpTranscriptOpenV1` / `#openView()`, additive closed validation in `readWorkbenchTranscript()` (rejecting `{ truncated: false, partsDropped > 0 }` while keeping 3-field Pi/Codex `open` valid), and live cutoff rendering (`[data-testid="turn-open-truncated"]`) in `OpenTurn`. | `adapters/acp/live-transcript.ts` (`L75–L82`, `L365–L379`), `studio-ui/src/model/workbench-wire.ts` (`L304–L311`, `L664–L679`), `studio-ui/src/develop/Live.tsx` (`L415–L455`) | `tests/develop-acp-remediation.test.ts` (`D04`: 35 alternating parts, same-part chunk stability, open/settled parity, inconsistent-wire rejection) + `tests/develop-acp-studio-browser.test.ts` (real Chromium streaming + settled verification) | Pi and Codex adapters continue emitting 3-field `open` snapshots unchanged. |
| **D05** | P2 | 24 concurrent permission requests created 24 active handlers while Studio displayed 20; naive `.then()` queue retained cancelled terminal work. | No pending permission cap or option cap in `AcpClientV0`; no byte bound in `AcpDevelopAdapterV0`; `.then()` promise chain in `cli/acp.ts` could not evict cancelled queued prompts. | Enforced `maxPendingPermissions` (default `8`, ceiling `20`) and `ACP_MAX_PERMISSION_OPTIONS_V0 = 12` in `AcpClientV0` with `AbortSignal` propagation and cleanup on `cancel()`, `#settle()`, `#promptFailed()`, `#onConnectionClosed()`, `#onExit()`, and `close()`; added defense-in-depth count/option/byte (`64 KiB`) bounds and bounded overflow accounting in `AcpDevelopAdapterV0`; replaced `.then()` queue in `cli/acp.ts` with bounded, immediately abort-evicting `CancellableTerminalPromptQueueV0`. | `adapters/acp/client.ts` (`L61–L79`, `L439–L450`, `L503–L518`, `L935–L985`, `L1110–L1245`), `adapters/acp/native-permissions.ts` (`L20–L25`, `L99–L104`, `L184–L200`), `adapters/acp/develop-adapter.ts` (`L176–L182`, `L393–L402`, `L1531–L1745`), `cli/acp.ts` (`L85–L202`, `L530–L1125`) | `tests/develop-acp-remediation.test.ts` (`D05`: 24-request flood vs limit 8, client limit+1=3 vs limit 2, 20 excessive options, `CancellableTerminalPromptQueueV0` eviction & overflow, cancel/disconnect cleanup, Turn 2 recovery, concurrent Pi RPC liveness, durable privacy) | `maxPendingPermissions` is configurable up to `20` (matching Studio's 20-item display bound); default `8` keeps terminal approval serial work tightly bounded. |
| **D06** | P3 | Generic startup error branch computed sanitized `msg` but returned the original raw `Error`, allowing unbounded/ANSI messages onto stderr. | `formatOpenError` ended with `return error instanceof Error ? error : new Error(msg);` and missing-executable / CLI flag errors interpolated raw user/runtime strings. | Stripped ANSI CSI/OSC/ESC + C0/C1/DEL/bidi controls and bounded output in `sanitizeAcpTerminalDiagnosticV0`; updated `formatAcpOpenErrorV0` to always return a new bounded sanitized `Error` (`{ cause: error }`) with `-32000` auth and `"protocol version"` matching; wrapped `acpSessionCommand` with a top-level sanitization boundary. | `cli/acp.ts` (`L64–L82`, `L289–L365`, `L440–L510`) | `tests/develop-acp-remediation.test.ts` (`D06`: formatter unit checks + real PTY `node cli/index.ts acp session ...` executions for missing, oversized/ANSI/bidi, auth `-32000`, protocol v2, and generic startup failures) + existing terminal streaming test in `tests/develop-acp-live.test.ts` | Internal error provenance is retained via `Error.cause` for programmatic debugging while never reaching stderr raw. |

---

## 3. Exact Verification Commands, Exit Codes, and Counts

All commands below were executed on this branch immediately prior to commit/push (Node `v26.13.1`, Chromium `158.0.8127.107`):

| Command | Exit Code | Result Summary |
| :--- | :---: | :--- |
| `npm run typecheck` | `0` | Passed (`tsconfig.json` + `studio-ui/tsconfig.json`) |
| `npm run lint` | `0` | Passed (`biome check .`, 0 errors) |
| `npm run test:inventory` | `0` | Passed (`370` test files accounted across `fast` 148, `browser` 32, `process` 190) |
| `npm run build && npm run build:studio-ui` | `0` | Passed (bundled CLI + 12 Studio UI dist files) |
| `npx vitest --run tests/acp-adapter.test.ts tests/acp-boundary.test.ts tests/acp-schema.test.ts tests/acp-semantics.test.ts tests/acp-loss-accounting.test.ts tests/develop-adapter-contract.test.ts tests/develop-acp-live.test.ts tests/develop-acp-remediation.test.ts tests/endo-multi-attachment-acp-process.test.ts tests/endo-multi-attachment-process.test.ts tests/endo-workbench-tools.test.ts tests/endo-studio-workbench-model.test.ts tests/endo-studio-reasoning-model.test.ts tests/codex-workbench-broker.test.ts tests/endo-studio-source.test.ts` | `0` | **15/15 test files passed, 308/308 tests passed** (`develop-acp-remediation.test.ts` 12/12 including 400-plan evicted-origin folding) |
| `ENDO_REQUIRE_BROWSER=1 npx vitest --run tests/develop-acp-studio-browser.test.ts tests/develop-multi-attachment-studio-browser.test.ts` | `0` | **2/2 test files passed, 9/9 real Chromium tests passed** (3 ACP including D04 open truncation + 6 multi-attachment) |
| `ENDO_REQUIRE_BROWSER=1 npm run test:package` | `0` | **Passed (`118` `ok` checks**, including `--no-strip-types` ACP handshake/prompt/teardown and real Chromium Studio checks) |

---

## 4. Artifact Digests (SHA-256)

> **Manifest Update (`ACP-LIVE-REMEDIATION-002`, P3 + ACP cancellation presentation):** Corrected the one-digit transcription error on `studio-ui/src/develop/Live.tsx` at `86ec1466b8` (`a464a6866` → `a464a4866`, verified `b57b3ba6a4182f265eca464a4866d164a68aa8ddbdca1ec8c505669775e77022`) and regenerated hashes for files updated in `ACP-LIVE-REMEDIATION-002` (including `Live.tsx` after surfacing ACP `stopReason: "cancelled"` in `TurnMeta`). See `docs/designs/develop-acp-live-001-remediation-002.md` for the follow-up implementation and verification report.

```text
d0b56dd2aeab252b516a91872dbfcc8e4369b43f41e906498c450316d314e85c  adapters/acp/tool-lifecycle.ts
70d6f8a08b391105dd3521e91ba902824755beb9f5341705a5613610f728c505  adapters/acp/live-transcript.ts
9854cbf1782d2c1db632609c83f77b88c42c385a645e482ab3625abe1a5ece4f  adapters/acp/client.ts
36752367fa13252fc30edc1f14cdbbe135a0f714596523218d471cf4cb173cd4  adapters/acp/native-permissions.ts
8e0899a14d2b6c836e88894de9eb23e4b41554ac59de63f9f23050c4acff5862  adapters/acp/develop-adapter.ts
655189c36028a42bee6a04f405fabb47a3c38edef5ee414e29c4df7177b4825a  cli/acp.ts
82a5a795c35990fd25f9329101f03af7d85a76f09108a8fa5f7dd4e9412adf0d  studio-ui/src/model/private-activity-wire.ts
a99d5eff2efb85d73e6e8da7d6f325fd62773967eb5402d948404918303c2b8c  studio-ui/src/model/workbench.ts
bb1722987171c38b9c7a2ac80248c8d3e9e988b54ecc362fbfa2cb2658d39bde  studio-ui/src/model/workbench-wire.ts
5dd67b107a202c422af5fcfd33671968173fd0011032f0802179c0e80adba92c  studio-ui/src/develop/Live.tsx
d4f5cb75e72e976e59627c166ff5641624f1a4c491872c1a43be81fc503249b4  tests/develop-acp-remediation.test.ts
```

---

## 5. Reproducing Verified Behaviour

To reproduce all D01–D06 remediations locally (with a short temp directory if the host sets a long `TMPDIR`):

```bash
# 1. D01–D06 deterministic unit, generated-lifecycle (20 seeds), permission flood, and CLI PTY regressions
npx vitest --run tests/develop-acp-remediation.test.ts

# 2. Real Chromium Studio verification (multi-attachment + D04 open-message truncation during streaming)
npm run build:studio-ui
ENDO_REQUIRE_BROWSER=1 npx vitest --run tests/develop-acp-studio-browser.test.ts tests/develop-multi-attachment-studio-browser.test.ts

# 3. Installed package smoke with TypeScript stripping disabled
ENDO_REQUIRE_BROWSER=1 npm run test:package
```
