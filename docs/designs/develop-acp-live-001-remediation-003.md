# ACP-LIVE-REMEDIATION-003 — Native Message Fidelity Implementation Report

**Status:** Implementation evidence complete; submitted for targeted independent closure verification by Sol 6.2 High (PR #210 remains open and unmerged).  
**Repository:** `noctem-o/endophasia`  
**Pull Request:** https://github.com/noctem-o/endophasia/pull/210  
**Branch:** `feat/develop-acp-live-001`  
**Base (`origin/main`):** `ef79f3263bc8ed2203c515a6bf035b12bc18def9`  
**Independently Audited Baseline (`ACP-LIVE-CLOSURE-002`):** `748bf50d1eb9af298515daf10fd0a0e7a3013e92`  
**Baseline Verified Clean:** Yes (`HEAD === origin/feat/develop-acp-live-001 === 748bf50d1eb9af298515daf10fd0a0e7a3013e92`, zero intervening commits).  
**Pinned ACP SDK Schema Authority:** `@agentclientprotocol/sdk@1.7.0` (`node_modules/@agentclientprotocol/sdk/schema/schema.json`).  
**Audit Fixture Availability Disclosure:** Neither the external Sol `ACP-LIVE-CLOSURE-002` report artifact nor its standalone fixture files were present inside this repository checkout. Every reproduction case for `R04` (Manifestations A–D, explicit/opaque/oversized IDs, missing-ID fallback, Unicode/split surrogate pairs, 32 KiB display-cutoff divergence, and full production integration) and `R03` (no-output native stop reasons) was faithfully reconstructed from the closure specification and verified against independent expected outcomes.  
**Runtime Verified Locally:** Node `v26.13.1` (`engines.node: ">=22.19.0"`), Chromium `158.0.8127.107 Arch Linux` (`ENDO_REQUIRE_BROWSER=1`).

> **Standing Distinction:** This report records **implementation regression success** (local unit, production JSON-RPC/broker/wire/Studio integration, real Chromium, and installed packaged CLI smoke) and non-circular source-tree SHA-256 provenance. **Independent closure status** belongs strictly to Sol 6.2 High; this report does not close any independent audit finding on Sol's behalf and does not admit real installed agents (`agy acp`, `claude-agent-acp`) or live provider inference.

---

## 1. Exact Implementation Baseline & Preserved Architecture

`ACP-LIVE-CLOSURE-002` independently closed `D01`, `D02`, `D03`/`C01`, `D04`, `D05`, `D06`, `C04`, `R01`, `R02`, and the original artifact-integrity finding, leaving one merge-blocking P2 (`R04`) and two nonblocking P3s (`R03` no-output stop-reason history and the manifest-prose discrepancy).

This tranche preserved every closed subsystem untouched:
- **Untouched:** `adapters/acp/tool-lifecycle.ts`, `adapters/acp/client.ts`, `adapters/acp/native-permissions.ts`, `adapters/acp/develop-adapter.ts`, `cli/acp.ts`, `studio-ui/src/model/private-activity-wire.ts`, `protocol/private-activity.ts`, `package.json` (zero new runtime dependencies), and all existing resource budgets (`128` active tools, `256` settled tools, `16 KiB` tool native-ID bytes, `1 KiB` single tool ID cap, `32 KiB` user-message display cap, `400`-item / `2 MiB` transcript bounds).
- **Modified:** `adapters/acp/workbench.ts` (forward `u.messageId`), `adapters/acp/live-transcript.ts` (R04 user-message identity/assembly/digest dedup + R03 run-ended `stopReason`), `studio-ui/src/model/workbench-wire.ts`, `studio-ui/src/model/workbench.ts`, `studio-ui/src/model/course.ts`, `studio-ui/src/develop/Live.tsx` (R03 additive run-boundary stop-reason presentation), test fixtures/suites, and ACP docs.

---

## 2. `R04` Root-Cause Analysis

Inspecting the pinned `@agentclientprotocol/sdk@1.7.0` schema confirmed:
- `ContentChunk.properties.messageId`: optional/nullable `MessageId` (`string`), defined as: *"All chunks belonging to the same message share the same `messageId`. A change in `messageId` indicates a new message has started."*
- `PromptRequest.properties`: `["sessionId", "prompt", "_meta"]` — no `messageId` field, so ACP v1 does **not** bind a native `messageId` to the locally submitted prompt.

At `748bf50d1e`, `adapters/acp/workbench.ts:526` discarded `u.messageId` before calling `this.transcript.pushUserMessageChunk(u.content)`, and `adapters/acp/live-transcript.ts:256–281` compared partial accumulated display text (`#openUser.text === #pendingLocalUserPrompt.text && #openUser.truncated === #pendingLocalUserPrompt.truncated`) on every chunk and flushed on every non-user update. That single underlying flaw produced all four independent audit manifestations:
- **Manifestation A (premature prefix suppression):** Local `"hello"` + native chunks `"hello"` and `" world"` (same `messageId`) suppressed `"hello"` mid-message and emitted `" world"`.
- **Manifestation B (distinct messages merged):** Two native chunks with distinct explicit `messageId`s (`"first"`, `"second"`) merged into `"firstsecond"`.
- **Manifestation C (fragmentation across intervening activity):** Chunks sharing one explicit `messageId` separated by assistant/thought/tool/plan updates split into separate user rows.
- **Manifestation D (truncated-prefix equality):** Distinct >32 KiB messages sharing an identical 32 KiB display prefix were conflated as equal.

---

## 3. Native Message Identity and Grouping Semantics

- **Exact internal identity:** `AcpWorkbenchBrokerV0` forwards `u.messageId` verbatim to `AcpLiveTranscriptV0.pushUserMessageChunk(u.content, u.messageId)`. Native `messageId`s remain strictly memory-only inside `AcpLiveTranscriptV0` (never exposed on the wire or stored durably) and are compared by exact JS string equality without normalization, trimming, or sanitization.
- **Explicit grouping:**
  - Chunks carrying the same valid explicit `messageId` (`1..1024` UTF-8 bytes) assemble into one `OpenUserMessage` even across intervening `agent_message_chunk`, `agent_thought_chunk`, `tool_call`, `tool_call_update`, and `plan` updates.
  - A change in `messageId` (or a transition between an explicitly identified chunk and an unidentified chunk) finalizes the open message and opens a fresh group.
  - Interleaved/reused IDs (`m1 → m2 → m1`) follow pinned ACP v1 boundary semantics ("a change in `messageId` indicates a new message has started"): `m1` finalizes when `m2` starts, `m2` finalizes when `m1` reappears, producing three clean distinct messages without merging unrelated content or maintaining an unbounded multi-open map (`ACP_USER_MESSAGE_MAX_OPEN_V0 = 1`).
- **Oversized ID degradation (`> 1024` UTF-8 bytes):** Any open group is finalized first; the oversized ID is never retained (`retainedMessageIdBytes === 0`), one `activity: user_message_identity_degraded` notice is emitted per turn (`userMessageStats().degraded === true`), and the chunk is emitted standalone without merging or echo suppression.

---

## 4. Message Boundary and Echo Eligibility Rules

- **No premature suppression:** `pushUserMessageChunk()` never suppresses content while a message is still open.
- **Boundary triggers:** An explicitly identified open user message finalizes only on: (a) a different `messageId`, (b) a transition to an unidentified chunk, (c) an oversized-ID chunk, (d) `pushUserPrompt()` / `pushRunStarted()` / `pushRunEnded()` (covering normal completion, cancellation, JSON-RPC failure, and process exit).
- **At-most-one eligible exact echo:** `pushUserPrompt(message)` records the local user row immediately at its committed position and retains only a bounded complete-content fingerprint (`{ sha256, totalCodeUnits }`). Upon completion of the first native user message in that turn:
  - If `!hasNonTextBlock && sha256 === pending.sha256 && totalCodeUnits === pending.totalCodeUnits`, that single echo is suppressed and `#pendingLocalUserPrompt` is cleared.
  - Otherwise, the complete bounded native user message is emitted and `#pendingLocalUserPrompt` is cleared so later distinct native messages carrying identical text are never suppressed.
  - Native messages containing non-text content blocks (e.g. `image`) are never eligible for plain-text echo deduplication.
- **Provenance honesty:** Because ACP v1 `PromptRequest` has no `messageId`, echo deduplication is explicitly documented as a complete-content equality heuristic over the first completed native user message, not a protocol-established identity match.

---

## 5. Full-Content Equality Mechanism (`StreamingUserTextAccumulator`)

- **Display retention:** Strictly capped at `LIVE_TRANSCRIPT_MAX_MESSAGE_BYTES_V0 = 32 KiB` of valid UTF-8. A 1-code-unit `#pendingHighSurrogate` buffer recombines UTF-16 surrogate pairs split across JS chunk boundaries before UTF-8 display encoding and cuts strictly on valid UTF-8 codepoint boundaries (preventing `U+FFFD` corruption or mid-codepoint slicing at the 32 KiB cutoff).
- **Complete-content digest:** Updates a streaming `SHA-256` hash over `Buffer.from(chunk, "utf16le")` alongside exact `#totalCodeUnits`, continuing past the 32 KiB display limit without retaining full streamed text.
- **Mathematical properties:**
  - **Injective:** `utf16le` is a bijection on JS strings — no normalization of distinct strings (`"\uD83D"` vs `"\uFFFD"`, NFC vs NFD).
  - **Partition-invariant:** Arbitrary chunk splits — including splitting a 4-byte emoji surrogate pair (`"\uD83D"` + `"\uDE80"`) — produce the exact same SHA-256 digest and `totalCodeUnits` as the unsplit string.
  - **Constant memory:** Bounded strictly to `<= 32 KiB` display buffer + fixed SHA-256 context regardless of total streamed bytes.

---

## 6. Missing-Identity Fallback

When `messageId` is omitted, `null`, or `""`:
- Consecutive unidentified `user_message_chunk` updates assemble into one bounded unidentified group (`messageId: null`).
- An unidentified chunk never appends to an explicitly identified open message (it finalizes the identified message first).
- Any intervening non-user update (`agent_message_chunk`, `agent_thought_chunk`, `tool_call`, `tool_call_update`, `plan`), explicit `messageId`, or turn boundary conservatively finalizes the unidentified group.
- Echo deduplication still runs only upon finalization (never prematurely on a prefix).

---

## 7. Resource and Privacy Bounds

- `ACP_USER_MESSAGE_MAX_OPEN_V0 = 1` (at most 1 open user assembly at any time).
- `ACP_USER_MESSAGE_MAX_SINGLE_ID_BYTES_V0 = 1024` (at most 1 KiB retained native `messageId` bytes).
- `LIVE_TRANSCRIPT_MAX_MESSAGE_BYTES_V0 = 32 KiB` per displayed user message; transcript ring remains bounded at `400` items / `2 MiB`.
- `AcpLiveTranscriptV0.clear()` immediately wipes `#openUser`, `#pendingLocalUserPrompt`, `#items`, and `#open` on disconnect/detach/retirement.
- Verified end-to-end that neither raw user text nor native `messageId`s enter the durable `endo.event.v0` store.

---

## 8. Before / After Independent Reproduction Results

| Reproduction | Before (`748bf50d1e`) | After (`ACP-LIVE-REMEDIATION-003`) |
| :--- | :--- | :--- |
| **R04-A (Premature prefix suppression):** Local `"hello"`, native `"hello"` + `" world"` (`messageId: "m-a"`) | Emitted local `"hello"` and corrupted fragment `" world"`. | Emits local `"hello"` and complete native `"hello world"` (incremental, full, and Chromium verified). |
| **R04-B (Distinct IDs merged):** `"first"` (`"msg-a"`) + `"second"` (`"msg-b"`) | Merged into `"firstsecond"`. | Emits two distinct user rows: `"first"`, `"second"`. |
| **R04-C (Fragmented across intervening activity):** `"part1-"` / thought+tool / `"part2-"` / plan+assistant / `"part3"` (`"msg-split"`) | Split into 3 separate user rows. | Assembles into one complete `"part1-part2-part3"` row preceding the finalized assistant message (incremental & full verified). |
| **R04-D (Truncated-prefix equality):** Distinct 33 KiB messages sharing identical 32 KiB display prefix & length (`...A` vs `...B`) | Incorrectly deduplicated because retained 32 KiB prefixes matched. | Full-content SHA-256 differs; both truncated bounded messages preserved honestly (`truncated: true`). |
| **Split surrogate pairs & 32 KiB cutoff:** `"hello \uD83D"` + `"\uDE80 world"` & 4-byte emoji at 32,766-byte boundary | Could corrupt surrogate pairs or diverge across partitions. | Exact partition-invariant echo match and zero `U+FFFD` corruption; valid UTF-8 display cut `<= 32,768` bytes. |
| **R03 (No-output native stop reason):** Turn returns `stopReason: "refusal"` with zero assistant output, followed by `end_turn` | Historical transcript showed unqualified `"run ended"` and Course showed plain `"ended"`. | Zero empty assistant messages fabricated; `run: ended` carries `stopReason: "refusal"`, Studio renders `run ended · refusal (reported): the runtime declined to complete this turn` (`[data-stop-reason="refusal"]`) persistently across turns, and `runWords()` reports `"ended · 0 tool calls · run ended: refusal (reported)"`. |

---

## 9. `R03` No-Output Historical Stop-Reason Remediation (Nonblocking P3 — Implemented)

Implemented cleanly as an additive, closed-validated optional field `stopReason?: string | null` on `{ kind: "run", state: "ended" }` (Pi and Codex 3-field run markers remain unchanged; `state: "started"` with `stopReason` is rejected by `readWorkbenchTranscript()`):
- `adapters/acp/live-transcript.ts`: attaches sanitized `stopReason` to `{ kind: "run", state: "ended" }`.
- `studio-ui/src/model/workbench-wire.ts` & `workbench.ts`: closed validation and byte accounting for optional `stopReason` on `ended` run markers.
- `studio-ui/src/model/course.ts`: records `CourseRun.stopReason` and emits explicit run-boundary wording in `runWords()` for no-output `refusal`, `cancelled`, `max_tokens`, `max_turn_requests`, `error`, and `aborted` runs while keeping ordinary `end_turn` plain `"ended"`.
- `studio-ui/src/develop/Live.tsx`: renders non-ordinary `STOP_REASON_FLAGS` on `run-marker` (`state: "ended"`) with `data-stop-reason`, verified in real Chromium across subsequent turns with zero fabricated empty assistant messages.

---

## 10. `P3` Documentation & Provenance Corrections

- Corrected the stale manifest count prose in `docs/designs/develop-acp-live-001-remediation-002.md` (`"all 12 manifest files"` → explicit `11` entries in `remediation.md` + `16` entries in `remediation-002.md` = `27` total; updated `314/314` → `315/315` and `16/16` → `17/17` to match Section 7 at `748bf50d1e`).
- Replaced the indirect `"Final Commit Revision"` pointer in `remediation-002.md` with explicit non-circular provenance (`748bf50d1eb9af298515daf10fd0a0e7a3013e92` + `sha256sum`-verified source manifests).
- Regenerated and verified all source manifests across `remediation.md` (11 entries), `remediation-002.md` (16 entries), and Section 12 below (17 entries) using `sha256sum -c`.
- Updated `docs/designs/develop-acp-live-001-acceptance.md` (`ACP-L13`, `ACP-L15`, `ACP-REM-003`) and `docs/designs/develop-acp-live-001.md` with exact observed counts and R04/R03 semantics.

---

## 11. Exact Verification Commands, Exit Codes, and Counts

Executed locally on Node `v26.13.1`, Chromium `158.0.8127.107 Arch Linux`, using short private `TMPDIR` directories under `/tmp`:

| Command | Exit Code | Result Summary |
| :--- | :---: | :--- |
| `npm run typecheck` | `0` | Passed (`tsconfig.json` + `studio-ui/tsconfig.json`) |
| `npm run lint` | `0` | Passed (`biome check .`, 0 errors) |
| `npm run test:inventory` | `0` | Passed (`370` test files: `fast` 148, `browser` 32, `process` 190) |
| `npm run build && npm run build:studio-ui` | `0` | Passed (bundled CLI + 12 Studio UI dist files) |
| `npx vitest --run tests/acp-adapter.test.ts tests/acp-boundary.test.ts tests/acp-schema.test.ts tests/acp-semantics.test.ts tests/acp-loss-accounting.test.ts tests/develop-adapter-contract.test.ts tests/develop-acp-live.test.ts tests/develop-acp-remediation.test.ts tests/endo-multi-attachment-acp-process.test.ts tests/endo-multi-attachment-process.test.ts tests/endo-workbench-tools.test.ts tests/endo-studio-workbench-model.test.ts tests/endo-studio-reasoning-model.test.ts tests/endo-studio-course-model.test.ts tests/codex-workbench-broker.test.ts tests/endo-studio-source.test.ts` | `0` | **16/16 test files passed, 339/339 tests passed** (`develop-acp-remediation.test.ts` 24/24, `develop-acp-live.test.ts` 31/31, `endo-studio-course-model.test.ts` 17/17) |
| `npx vitest --run tests/workbench-terminal-command.test.ts tests/endo-workbench-broker.test.ts tests/endo-workbench-http.test.ts tests/endo-workbench-reasoning.test.ts` | `0` | **4/4 supplementary test files passed, 86/86 tests passed** |
| `ENDO_REQUIRE_BROWSER=1 npx vitest --run tests/develop-acp-studio-browser.test.ts tests/develop-multi-attachment-studio-browser.test.ts` | `0` | **2/2 test files passed, 11/11 real Chromium tests passed** (5 ACP including R04 native user-message fidelity & R03 no-output refusal + 6 multi-attachment) |
| `ENDO_REQUIRE_BROWSER=1 npm run test:package` | `0` | **Passed (`118` `ok` checks**, `--no-strip-types`, real Chromium, ACP handshake/prompt/teardown) |

---

## 12. Artifact Digests (SHA-256) & Non-Circular Provenance

Bound directly to the verified source tree via `sha256sum` (17 entries; refreshed in `ACP-LIVE-REMEDIATION-004` to match the current tree — see `docs/designs/develop-acp-live-001-remediation-004.md` for the targeted oversized-ID echo-retirement fix and verification record):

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

---

## 13. Residual Limitations

1. **Content-based echo provenance (ACP v1 protocol limit):** Pinned ACP v1 `PromptRequest` carries no `messageId`, so matching the first completed text-only native user message in a turn against the locally committed prompt's full-content SHA-256 + length is a documented equality heuristic, not a protocol-established identity binding. If an agent sends an unrelated native user message with byte-for-byte identical text as its first user message before echoing anything else, it would satisfy that single-echo window (while any subsequent identical native message is always preserved).
2. **Single open user-message assembly (`ACP_USER_MESSAGE_MAX_OPEN_V0 = 1`):** Follows pinned ACP v1 `ContentChunk` semantics ("a change in `messageId` indicates a new message has started"). Truly interleaved out-of-order reuse of an earlier ID (`m1 → m2 → m1`) closes `m1` on `m2` and opens a fresh message when `m1` recurs rather than retaining unbounded concurrent open user assemblies.
3. **Unidentified `user_message_chunk` grouping:** Without an explicit `messageId`, Endophasia conservatively treats intervening non-user activity as a message boundary so unrelated activity does not silently merge distinct unidentified messages.
4. **Deferred-finalization sequence placement:** To preserve strictly increasing transcript `seq` numbers for incremental/paginated cursors, an explicitly identified native user message that completes after intervening tool/plan activity is emitted at its completion `seq` (always preceding the finalized assistant message at `pushRunEnded`).

---

## 14. Hosted CI Status

Complete hosted CI for PR #210 (`feat/develop-acp-live-001`) executes on GitHub Actions upon pushing this tranche's commits; the exact pushed head SHA and 15-check hosted CI run ID/result are reported in the handoff summary alongside PR #210.

---

## 15. Closure-Candidate Matrix

| Finding | Implementation | Regression evidence | Residual limitation |
| :--- | :--- | :--- | :--- |
| **R04 — Native message fidelity** | Forwarded optional native `messageId` in `adapters/acp/workbench.ts`; implemented exact-ID bounded assembly (`<= 1` open, `<= 1 KiB` ID, explicit `user_message_identity_degraded` on oversized IDs), grouping across intervening non-user activity, conservative missing-ID fallback, and post-completion full-content UTF-16LE SHA-256 + code-unit length echo deduplication with split-surrogate display recombination in `adapters/acp/live-transcript.ts`. | `tests/develop-acp-remediation.test.ts` (`R04`: 6 comprehensive tests covering exact/partitioned/>32 KiB echoes, Manifestations A–D, opaque/oversized IDs, missing-ID fallback, Unicode/split surrogates/32 KiB cutoff, full JSON-RPC/broker/wire/Studio integration + durable privacy) + `tests/develop-acp-studio-browser.test.ts` (Chromium R04 test, 5/5). | ACP v1 `PromptRequest` has no `messageId` (content-based echo dedup is a documented heuristic for at most 1 text-only echo/turn); single open assembly closes prior ID on ID change; unidentified chunks close conservatively on intervening non-user activity. |
| **R03 — No-output stop history** | Attached additive closed-validated `stopReason?: string \| null` to `{ kind: "run", state: "ended" }` in `adapters/acp/live-transcript.ts` & `studio-ui/src/model/workbench-wire.ts`; surfaced non-ordinary stop reasons on `run-marker` in `studio-ui/src/develop/Live.tsx` and on `CourseRun` / `runWords()` in `studio-ui/src/model/course.ts` without fabricating empty assistant messages. | `tests/develop-acp-remediation.test.ts` (`R03`: no-output `refusal`, `cancelled`, `max_tokens`, `max_turn_requests`, `error`, `aborted`, `end_turn` + wire rejection on `started`) + `tests/endo-studio-course-model.test.ts` (17/17) + `tests/develop-acp-studio-browser.test.ts` (Chromium no-output `refusal` persisting across Turn 2, 5/5). | Pi and Codex continue emitting 3-field `run` markers unchanged; history remains subject to the 400-item / 2 MiB transcript ring bound. |
| **P3 — Manifest prose** | Corrected `12` → `11` (`remediation.md`) + `16` (`remediation-002.md`) manifest counts, updated stale `314/314` / `16/16` prose in `remediation-002.md`, replaced indirect final-commit pointer with non-circular provenance (`748bf50d1e` + verified digests), and updated `develop-acp-live-001.md` & `develop-acp-live-001-acceptance.md`. | Programmatic `sha256sum -c` verification across all three manifests (`11/11` + `16/16` + `17/17` `OK`) + exact observed local and hosted CI records. | Independent closure status remains Sol's prerogative. |
