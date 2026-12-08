# ACP-LIVE-REMEDIATION-004 — Targeted Echo-Eligibility Fix

**Status:** Implementation evidence complete; submitted for Sol 6.2 High's narrow independent closure check (PR #210 remains open and unmerged).  
**Repository:** `noctem-o/endophasia`  
**Pull Request:** https://github.com/noctem-o/endophasia/pull/210  
**Branch:** `feat/develop-acp-live-001`  
**Independently Audited Baseline (`ACP-LIVE-CLOSURE-003`):** `c34e7fce5db11599f4d6a368a53b33809d4466b2`  
**Probe Availability Disclosure:** `.closure-003-local/boundary-probe.mjs` was not present in this checkout; all five required boundary traces were reconstructed faithfully from the `ACP-LIVE-REMEDIATION-004` specification and verified through unit, wire, production JSON-RPC/broker, and real Chromium paths.  
**Runtime Verified Locally:** Node `v26.13.1` (`engines.node: ">=22.19.0"`), Chromium `158.0.8127.107 Arch Linux` (`ENDO_REQUIRE_BROWSER=1`).

---

## 1. Surgical Functional Fix

In `adapters/acp/live-transcript.ts` (`AcpLiveTranscriptV0.pushUserMessageChunk`), the oversized native `messageId` (`> 1024` UTF-8 bytes) degradation branch finalized any existing `#openUser` and emitted the chunk standalone without retiring `#pendingLocalUserPrompt` when `#openUser` was `null`. A subsequent distinct bounded-ID native message matching the local prompt could therefore be suppressed as an echo.

**Fix:** Cleared `this.#pendingLocalUserPrompt = null;` unconditionally inside the oversized-ID degradation branch immediately after `this.#finalizeOpenUser()` and before `if (chunk.length === 0) return;`.

- **Preserved untouched:** `user_message_identity_degraded` notice, standalone rendering, `1 KiB` single-ID cap, `32 KiB` display bound, privacy boundary, tool lifecycle, retention, permission, authority, wire schema, and zero added runtime dependencies.

---

## 2. Regression Coverage

- `tests/develop-acp-remediation.test.ts` (25/25 passed):
  - New dedicated test covering all 5 required cases through `readWorkbenchTranscript` + `reduceWorkbench` (incremental and fresh readers):
    1. Oversized-ID nonmatching message followed by distinct bounded-ID message matching local prompt → all 3 user rows survive (`retainedMessageIdBytes === 0`, 1 `user_message_identity_degraded`, zero wire leakage).
    2. Oversized-ID matching message followed by distinct bounded-ID matching message → all 3 user rows survive.
    3. Empty oversized-ID chunk followed by matching bounded-ID message → echo eligibility retired before early return; both user rows survive with no empty row fabricated.
    4. Ordinary bounded-ID nonmatching message followed by matching message → all 3 user rows survive with zero degradation notices.
    5. Ordinary eligible exact echo (split chunks) → deduplicated cleanly.
  - Extended production JSON-RPC → adapter → broker → wire → Studio integration test with Turn 5 (`"oversized-echo-boundary"` via `tests/fixtures/fake-acp-agent.ts`), verifying all 3 user rows survive and neither `"x".repeat(1025)` nor `"nat-bounded-match"` enters the durable store.
- `tests/develop-acp-studio-browser.test.ts` (6/6 real Chromium tests passed):
  - New real Chromium regression driving `"oversized-echo-boundary"` through live Studio UI and verifying all 3 `[data-testid=turn-user]` rows (`["oversized-echo-boundary", "oversized-other", "oversized-echo-boundary"]`), assistant reply, and `page.seen.problems === []`.

---

## 3. Exact Verification Commands & Results

| Command | Exit Code | Result |
| :--- | :---: | :--- |
| `npm run typecheck` | `0` | Passed (`tsconfig.json` + `studio-ui/tsconfig.json`) |
| `npm run lint` | `0` | Passed (`biome check .`, 0 errors) |
| `npm run test:inventory` | `0` | Passed (`370` test files) |
| `npm run build && npm run build:studio-ui` | `0` | Passed (bundled CLI + 12 Studio UI dist files) |
| `npx vitest --run tests/acp-adapter.test.ts tests/acp-boundary.test.ts tests/acp-schema.test.ts tests/acp-semantics.test.ts tests/acp-loss-accounting.test.ts tests/develop-adapter-contract.test.ts tests/develop-acp-live.test.ts tests/develop-acp-remediation.test.ts tests/endo-multi-attachment-acp-process.test.ts tests/endo-multi-attachment-process.test.ts tests/endo-workbench-tools.test.ts tests/endo-studio-workbench-model.test.ts tests/endo-studio-reasoning-model.test.ts tests/endo-studio-course-model.test.ts tests/codex-workbench-broker.test.ts tests/endo-studio-source.test.ts` | `0` | **16/16 test files passed, 340/340 tests passed** (`develop-acp-remediation.test.ts` 25/25) |
| `npx vitest --run tests/workbench-terminal-command.test.ts tests/endo-workbench-broker.test.ts tests/endo-workbench-http.test.ts tests/endo-workbench-reasoning.test.ts` | `0` | **4/4 supplementary suites passed, 86/86 tests passed** |
| `ENDO_REQUIRE_BROWSER=1 npx vitest --run tests/develop-acp-studio-browser.test.ts tests/develop-multi-attachment-studio-browser.test.ts` | `0` | **2/2 Chromium suites passed, 12/12 real Chromium tests passed** (6 ACP + 6 multi-attachment) |

---

## 4. Refreshed Source Digests (SHA-256)

Full 17-entry source manifest verified via `sha256sum -c` (all 4 manifests across `remediation.md`, `remediation-002.md`, `remediation-003.md`, and this report match identically):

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
254631794a0461a2d6689b0fb2566e0796699af936844e004923118688b0ed12  tests/fixtures/fake-acp-agent.ts
```
