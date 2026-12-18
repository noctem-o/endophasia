# DEVELOP-ACP-LIVE-001 — Native ACP v1 Live Attachment

Status: **Implemented (Tranche 1 — Reusable ACP v1 Foundation)**  
Baseline: `ef79f3263bc8ed2203c515a6bf035b12bc18def9` (`origin/main`, including PRs #208 and #209)  
Pinned ACP transport dependency: `@agentclientprotocol/sdk@1.7.0`, schema SHA-256 `6449a87a3b3c42aa0abd30033fc9bd3236cd785078ad084ce3675766be09109e`

## 1. Architecture and Boundary

Endophasia keeps `endo.develop-adapter.v0` as the harness-neutral operational boundary. ACP v1 is one supported transport beneath that boundary alongside Pi RPC and Codex App Server; ACP is **not** promoted to Endophasia's internal protocol.

```
endo develop --harness acp --agent-command <cmd> [--agent-arg ...] [--join <dir>]
  └─ cli/acp.ts                         (controlling-terminal REPL, explicit argv + minimal env)
       └─ adapters/acp/workbench.ts     (AcpWorkbenchBrokerV0 — EndoCockpitWorkbenchV0, Everyday-first)
            └─ adapters/acp/controller.ts    (AcpLiveControllerV0 — acp-live-controller authority binding)
                 └─ adapters/acp/develop-adapter.ts (AcpDevelopAdapterV0 — EndoDevelopLiveAdapterV0)
                      └─ adapters/acp/client.ts     (existing AcpClientV0 stdio JSON-RPC 2.0 transport)
                           └─ adapters/acp/vendor.ts (sole boundary to @agentclientprotocol/sdk + ajv)
```

Key architectural invariants preserved:

- **Transport & SDK isolation:** `@agentclientprotocol/sdk` and `ajv` are imported exclusively through `adapters/acp/vendor.ts` (enforced by `tests/acp-boundary.test.ts`). `protocol/`, `runtime/`, `cockpit-http/`, and `studio-ui/` stay completely free of ACP SDK types.
- **Zero runtime npm dependencies in the published package:** `scripts/build-cli.mjs` bundles `adapters/acp/vendor.ts` into `dist/adapters/acp/vendor.js` with the exact pinned `@agentclientprotocol/sdk/schema/schema.json` bytes embedded (still verified at runtime by `assertAcpSchemaDigestV0`), and emits third-party notices into `dist/licenses/acp-vendor-third-party.txt`. `package.json` keeps zero `dependencies`.
- **Independent ownership and lifecycle:** Each ACP attachment launches its own process directly via `execFile`-style `spawn(command, args)` without shell interpolation, passes only minimal `PATH` and `HOME` plus explicitly requested `--env-pass <VAR>` variables, creates one fresh native session (`session/new`), records into its own E4 per-attachment stream (`events/attachments/<attachmentId>/`), and joins `endo studio --join <dir>` independently of Pi and Codex.
- **Honest identity and reduced-confidence fingerprinting:** Executable path/symlink/SHA-256 are observed without inferring agent identity or capabilities from the executable name. Because generic ACP executables lack a verified runtime content tree, fingerprints carry `confidence: "reduced"` and never carry capability standing silently across observations. `initialize.agentInfo` is clearly presented as runtime-reported.
- **Synchronous zero-await prompt admission boundary:** `AcpLiveControllerV0` and `AcpDevelopAdapterV0` bind every prompt to `(source: "acp-live", sessionKey, attachmentId, launchId, instanceId, controlPath: "acp-live-controller", projectScope, operation: "prompt", payloadDigest)` plus `expectedIdleEpoch` / `X-Endo-Prompt-Target`. Final admission, single-use proof consumption, and `session/prompt` dispatch run synchronously with zero `await` between check and write.
- **Privacy boundary:** Durable ACP events (`adapters/acp/client.ts` + `translate.ts`) never store conversational text, thought text, tool titles/content, plan text, or permission labels. Live presentation (`AcpLiveTranscriptV0`, `endo.workbench-transcript.v3`) is strictly memory-only, paired-only, bounded, and cleared on disconnect, detach, or dispose.
- **No coordinator mutation authority:** Coordinator remains strictly read-only; no governance standing (`research/`, E4 C4, Gate D, workstation H0) is modified.

## 2. Revision-Bound Capability Matrix (ACP v1 Foundation — Deterministic Fixture Specimen)

> **Important standing note:** A deterministic fixture (`tests/fixtures/fake-acp-agent.ts`) passing conformance establishes **synthetic transport / separate-process synthetic / real-browser-over-synthetic** evidence for the Endophasia ACP v1 adapter. It does **not** admit any real installed ACP agent (such as Antigravity `agy acp` or Claude Code `claude-agent-acp`). Every real installed agent must be fingerprinted and verified separately.

| Capability | ACP v1 Wire Primitive | Fixture Standing | Real Installed Agent Standing | Notes / Boundary |
| :--- | :--- | :--- | :--- | :--- |
| Session creation | `initialize` (v1) + `session/new` | `admitted` (`tested`, `observed`) | `unverified` (`documented`) | Fails closed on non-v1 `protocolVersion`, malformed `initialize`, missing `sessionId`, or refused `session/new`. |
| Idle prompt | `session/prompt` (text content block) | `admitted` (`tested`, `observed`) | `unverified` (`documented`) | `delivery: "idle-only"`, `yieldsTurnId: false`. Scoped to `X-Endo-Target` + `X-Endo-Prompt-Target` (`idleGeneration`). |
| Sequential turns | Repeated `session/prompt` on same `sessionId` | `admitted` (`tested`, `observed`) | `unverified` (`documented`) | Verified on identical OS PID and native `sessionId`; `promptIdleEpoch` advances per turn. |
| Response streaming | `session/update` (`agent_message_chunk`) | `admitted` (`tested`, `observed`) | `unverified` (`documented`) | Memory-only open snapshot finalized on turn settlement, exposing `truncated` and `partsDropped` both while streaming (`open`) and once settled; unsupported block types render as bounded `[unsupported content: <type>]` placeholders. |
| Thought observation | `session/update` (`agent_thought_chunk`) | `admitted-partial` (`tested`, `observed`) | `unverified` (`documented`) | Relayed memory-only with `provenance: "reasoning-summary"` (runtime-provided; never claimed to be complete raw chain-of-thought). |
| Tool activity | `session/update` (`tool_call`, `tool_call_update`) | `admitted-partial` (`tested`, `observed`) | `unverified` (`documented`) | Reduced via bounded `AcpToolLifecycleReducerV0` with disjoint projected IDs (`acp-t<turn>-<ordinal>`), partial metadata updates, idempotent/contradiction handling, and honest capacity degradation (`source: "acp-live"`). Argument/result previews remain `unavailable`. |
| Native permissions | `session/request_permission` | `admitted-partial` (`tested`, `observed`) | `unverified` (`documented`) | Terminal-only, one-shot only (`allow_once`, `reject_once`, `cancelled`). Bounded at the client/adapter/queue admission ceiling (default 8 concurrent pending, ceiling 20, max 12 options/request, 64 KiB retained metadata). Persistent `allow_always`/`reject_always` withheld in tranche 1. Read-only summary in paired Studio; zero browser approval route. Never auto-approved by Everyday authority. |
| Cancellation (terminal-owned) | `session/cancel` notification | `admitted-partial` (`tested`, `observed`) | `unverified` (`documented`) | Exposed only via terminal `cancel` (`requestTerminalCancel`). Tracks `requested` → `notification-sent` → `agent-reported-cancelled` vs `completed-despite-cancel` vs `transport-lost`. |
| Exact run interruption (Studio Stop) | None in ACP v1 | `unavailable` | `unavailable` | ACP v1 `session/cancel` has no turn target and no JSON-RPC acknowledgement. Exact Studio `stop` is refused as `not-offered` (`409`). |
| Steering | None in ACP v1 | `unsupported` | `unsupported` | Refused as `operation-unsupported` / `409 not-offered`. |
| Follow-up queue | None in ACP v1 | `unsupported` | `unsupported` | Refused as `operation-unsupported` / `409 not-offered`. Active prompts never implicitly queue. |
| Resume | `session/resume` / `session/load` | `unsupported` | `unsupported` | Tranche 1 opens fresh owned sessions only; no automatic restoration or history replay. |
| Model & configuration discovery | `session/new` `configOptions` + `config_option_update` + `current_mode_update` | `observed` (`tested`, read-only) | `unverified` (`documented`) | Read-only display of runtime-reported model and mode; no programmatic mutation UI in tranche 1. |
| Context & usage metrics | `session/update` (`usage_update`) | `admitted-partial` (`tested`, `observed`) | `unverified` (`documented`) | Displayed as runtime-reported context window occupancy (`used / size`) and optional cumulative session cost — never conflated with a per-message token ledger. |

## 3. Semantic-Loss Matrix

| ACP v1 Fact / Event | Durable Store (`events.log`) | Live Studio View (Memory-Only, Paired) | Semantic Loss / Transformation |
| :--- | :--- | :--- | :--- |
| `initialize` (`protocolVersion`, `agentInfo`, `agentCapabilities`) | Structural handshake & capability evidence only | Protocol version, runtime-reported agent name/title/version, model/mode | Non-ASCII/long names digested in durable store; `agentInfo` labelled runtime-reported. |
| `session/prompt` user text | Keyed digest / authority decision only; **zero raw text** | Bounded user message item | Raw prompt text never persisted to durable store. |
| `agent_message_chunk` | Structural counts/activity only; **zero raw text** | Streamed bounded assistant text + live `open.truncated`/`open.partsDropped` notice + placeholders for non-text blocks | Binary/media blocks (`image`, `audio`, `resource`, `resource_link`) replaced by bounded `[unsupported content: <type>]`; alternating blocks past 32 parts drop cleanly with explicit open and settled `partsDropped` counts. |
| `agent_thought_chunk` | Structural counts only; **zero raw text** | Bounded reasoning block (`provenance: "reasoning-summary"`) | Runtime-provided thoughts only; cannot verify completeness vs hidden reasoning. |
| `tool_call` / `tool_call_update` | Structural tool activity metadata only; **zero titles/content/args** | Correlated `PrivateActivity` (`kind: "tool"`, `source: "acp-live"`, disjoint projected ref `acp-t<turn>-<ordinal>`, partial metadata patches for `name`, `kind`/category, `title`, `locations`) | Raw `content`, `rawInput`, `rawOutput`, and `_meta` remain omitted from durable store and withheld in live view. Native `toolCallId` is retained only inside bounded memory maps and unchanged for ACP protocol ops. |
| `plan` | Structural counts only | Plan summary (`completed / total`, `inProgress`, `pending`) + `activity: plan` | Plan step text omitted from durable store. |
| `usage_update` | Structural observation only | Context window `used / size` + optional cumulative cost | No per-message input/output/reasoning token breakdown in ACP v1 `usage_update`. |
| `session/request_permission` | Decision/resolution structural record only; **zero labels/payloads** | Read-only bounded summary + offered options (withholding persistent flags); overflow rejections surface bounded `recentPermissions` codes (`permission-limit-exceeded`, `option-limit-exceeded`, `byte-limit-exceeded`) | Persistent `allow_always` / `reject_always` options are not selectable in tranche 1; terminal-only decisions; requests exceeding admission/option/byte bounds fail closed as `cancelled` without invoking handlers or evicting admitted requests. |
| `session/cancel` | `control.stop-requested` + `lifecycle.stop-requested` | `cancelState` progression (`notification-sent`, `agent-reported-cancelled`, `completed-despite-cancel`) | Unacknowledged session-wide notification; cannot prove causality if turn completes concurrently. |
| Unknown / unstable `session/update` variants | `lifecycle.unrecognized-runtime-event` | `evidence-gap: unrecognized-runtime-event` | Preserved honestly as unrecognized rather than silently coerced or dropped. |

## 3.1 Tool Lifecycle, Resource Bounds, Open Truncation, and Permission Admission Semantics (`ACP-LIVE-REMEDIATION-001`)

### Native vs. Projected Tool Identity (`adapters/acp/tool-lifecycle.ts`)
- **Exact native identity:** Native `toolCallId` values are retained strictly in memory inside `AcpToolLifecycleReducerV0` and remain unchanged for ACP protocol operations and native `session/request_permission` targeting.
- **Disjoint projected identity:** Every admitted native `toolCallId` is assigned a fresh monotonic, wire-safe projected reference `acp-t<turn>-<ordinal>` (matching `SAFE_REF`). Because the projected namespace is allocator-assigned rather than mixed with verbatim native strings, no native ID (opaque, hash-shaped, or `acp-t*`-shaped) can alias another call's projected reference.
- **Identity separation:** Mutable presentation (`name`, `kind`/category, `title`, `locations`) never participates in identity lookup or correlation keys.

### Supported Partial Metadata Updates (Pinned ACP v1 `ToolCallUpdate`)
- **Projected & mutable:** `name` (programmatic tool name; omitted or `null` preserves existing), `kind` → `category` (omitted or `null` preserves existing), `title` (projected into `Command` for command tools and fallback display name when no `name`/specific `kind` is set; omitted or `null` preserves existing; bounded to 256 UTF-8 bytes), `locations` (first sanitized `path` projected into `Path`, bounded to 256 UTF-8 bytes; omitted or `null` preserves existing; `[]` clears `Path`).
- **Withheld / unsupported:** `content`, `rawInput`, `rawOutput`, and `_meta` are neither retained in memory nor emitted to Studio or durable evidence.

### Lifecycle Transition, Idempotency, and Contradiction Rules
- **Supported progression:** `pending` (`requested`) → `in_progress` (`running`) → `completed` | `failed`; `pending` → `completed` | `failed`; first-observed `running`, `completed`, or `failed` **before** any identity loss without inventing an unobserved start.
- **Omitted/`null` status:** Preserves established lifecycle state; when turn identity history is complete, a status-less `tool_call_update` for an unseen call is ignored (never fabricates `running`). When turn identity history is incomplete (after settled eviction or active-capacity overflow), a status-less `tool_call_update` for an untracked ID emits an explicit uncorrelated update (`kind: "activity"`, `name: "uncorrelated_tool_update"`, `nativeRef: null`, `status: "reported"`) without creating a tool row or mutating any historical row.
- **Idempotency:** Identical repeated reports (same status and unchanged projected presentation) are no-ops; repeated status reports carrying changed metadata update the existing occurrence in place.
- **Regressive / contradictory transitions:** `running → pending` and `settled → pending|in_progress` never regress or reopen the row and emit one `activity: tool_lifecycle_anomaly` notice per call. Opposite terminal outcomes (`completed ↔ failed`) degrade the settled row honestly to `status: "unknown"` (`outcome unavailable`) and emit `tool_lifecycle_anomaly`, never presenting contradictory evidence as ordinary success.

### Identity & Correlation Resource Budgets, Uncorrelated Reports, and Studio Retention Policy
- **Declared budgets:** `ACP_TOOL_MAX_ACTIVE_V0 = 128`, `ACP_TOOL_MAX_SETTLED_V0 = 256`, `ACP_TOOL_MAX_NATIVE_ID_BYTES_V0 = 16 KiB` (total retained native ID UTF-8 bytes across active + settled maps), `ACP_TOOL_MAX_SINGLE_NATIVE_ID_BYTES_V0 = 1 KiB`.
- **Eviction & degradation:** Settled entries evict FIFO before active capacity is constrained (on either settled count or total native-ID byte pressure); active calls are never evicted to make room for new calls. If an open `tool_call` cannot be admitted (oversized native ID, missing ID, or active capacity reached), tracking enters explicit degraded mode: one `activity: tool_tracking_degraded` notice is emitted per turn, `ActivityDescriptor.observation.stableCallIdentity` and `toolBoundaries` report `"unknown"`, and unadmitted open calls emit `status: "unknown"` (`callId: null`) rather than sitting permanently `running`.
- **Reported outcome vs. established lifecycle outcome after identity loss (`C01`):** Once settled identity history has been evicted or an earlier open call was unadmitted in the current turn, an untracked `tool_call_update` (open, terminal, or metadata-only) or an untracked terminal `tool_call` cannot be correlated to historical state. The reducer therefore refuses to manufacture a new definite `kind: "tool"` occurrence or overwrite any historical row. Instead, it marks tracking degraded (`tool_tracking_degraded` once per turn, descriptor `stableCallIdentity` / `toolBoundaries` → `"unknown"`) and emits an explicit uncorrelated activity report (`kind: "activity"`, `nativeRef: null`, preserving `category` and safe `Path`):
  - `uncorrelated_tool_completed` (`status: "unknown"` / `outcome unavailable`) when the agent reported `completed`.
  - `uncorrelated_tool_failed` (`status: "unknown"` / `outcome unavailable`) when the agent reported `failed`.
  - `uncorrelated_tool_update` (`status: "unknown"` for regressive `pending`/`in_progress`/`unknown`; `status: "reported"` for metadata-only updates).
  - Genuinely new `tool_call` creations with open status (`pending` / `in_progress` / omitted) still admit cleanly into `#active` with a new disjoint `acp-t<turn>-<ordinal>` ref while known active and retained settled identities remain unaffected.
- **Studio folded-row retention policy (`C04`):** Studio separates chronological display position (`item.seq` / first-seen order) from retention recency (`itemEvidenceSeq[row.seq]`, the latest incorporated evidence `seq` for folded rows, bounded to `<= MAX_ITEMS = 400`).
  - **Producer ring (`LIVE_TRANSCRIPT_MAX_ITEMS_V0 = 400`, `2 MiB`):** Retains the newest 400 emitted transcript items; paginated in cursor-safe 200-item pages (`LIVE_TRANSCRIPT_PAGE_V0 = 200`).
  - **Studio local rows (`MAX_ITEMS = 400`, `MAX_TEXT = 2 MiB`):** Valid folded updates refresh the target row in place (`name`, `category`, `status`, `fields`) AND advance `itemEvidenceSeq[existing.seq]` to the update's `seq`. Local trimming ranks retained rows by latest incorporated evidence descending (keeping at least the single newest-evidence item) while outputting kept rows in their original chronological display order.
  - **Consistency & local vs. source eviction:** Because `AcpToolLifecycleReducerV0` emits complete projected snapshots on every update and Studio folds by stable `(occurrence, callId, turn)`, early readers (connected before producer-ring eviction), late-joining readers (connected after producer eviction), and fresh readers (consuming the final producer ring) all retain equivalent latest tool outcomes whenever equivalent evidence remains in the producer ring, while genuinely old unrefreshed rows remain eligible for eviction.
- **Turn-end and fresh-turn reset:** On `pushRunEnded()`, any still-open tracked tools emit a folding `status: "unknown"` (`outcome unavailable`) update before per-turn correlation maps clear. On the next `pushRunStarted()`, the monotonic turn ordinal advances (`acp-t2-*`) and normal correlation restores with zero stale identity leakage.
- **Bounded-history residual limitations:** Because Endophasia intentionally keeps zero unbounded tombstone maps, an agent that re-sends a fresh open `tool_call` reusing an evicted settled native ID within the same turn is admitted as a new active call rather than recognised as a regressive reopen; similarly, history already evicted from the 400-item producer ring before any reader observes it cannot be reconstructed.

### Open-Message Truncation, Native User-Message Identity (`R04`), and Run-Boundary Stop Reasons (`R03`) (`endo.workbench-transcript.v3`)
- **Open-message truncation (`D04`):** `AcpTranscriptOpenV1` (`OpenMessage`) carries additive closed-validated `truncated: boolean` and `partsDropped: number` while a turn is active, matching settled message accounting (`LIVE_TRANSCRIPT_MAX_PARTS_V1 = 32`). Additional chunks within an already-dropped part do not increment `partsDropped`, and Studio's `OpenTurn` renders the cutoff notice live before the settled message replaces it cleanly with zero duplication.
- **Native user-message assembly & echo deduplication (`R04`):** `AcpWorkbenchBrokerV0` forwards optional native `messageId` from validated ACP v1 `user_message_chunk` (`ContentChunk`) updates into `AcpLiveTranscriptV0` internally (never exposed on the wire or stored durably).
  - Exact native `messageId`s (never normalized or aliased, bounded at `ACP_USER_MESSAGE_MAX_SINGLE_ID_BYTES_V0 = 1 KiB` and `ACP_USER_MESSAGE_MAX_OPEN_V0 = 1`) group chunks across intervening assistant/thought/tool/plan activity; a change of `messageId` (or transition between identified and unidentified chunks) finalizes the prior message and opens a new group.
  - Oversized `messageId`s (`> 1 KiB`) are never retained, merged, or silently suppressed: the prior group closes, one `activity: user_message_identity_degraded` notice is emitted per turn, and the chunk emits standalone.
  - Omitted/`null` `messageId` chunks assemble consecutively and close conservatively on any intervening non-user activity, explicit `messageId` transition, or turn boundary.
  - Eligible local-prompt echo deduplication executes **only upon message completion** (never prematurely on a matching prefix), comparing complete-content SHA-256 over UTF-16LE code units + exact code-unit length (partition-invariant across arbitrary chunk boundaries including split surrogate pairs, and continuing past the `32 KiB` display cutoff so distinct messages sharing a `32 KiB` display prefix are never conflated). Because pinned ACP v1 `PromptRequest` carries no `messageId`, content-based deduplication is explicitly documented as a complete-content equality heuristic (suppressing at most one eligible text-only echo per turn), never a protocol-established identity match.
- **Historical stop reasons (`R03`):** Both finalized assistant messages and `{ kind: "run", state: "ended", stopReason? }` markers preserve native non-ordinary stop reasons (`cancelled`, `max_tokens`, `max_turn_requests`, `refusal`, `error`, `aborted`) distinct from Endophasia display truncation, without fabricating empty assistant messages on no-output turns.

### Native Permission Admission Bounds and Cancellable Terminal Queue
- **Admission ceiling:** `AcpClientV0` enforces `maxPendingPermissions` (default `ACP_DEFAULT_MAX_PENDING_PERMISSIONS_V0 = 8`, validated range `1..20`, strictly within Studio's 20-item presentation ceiling) and `ACP_MAX_PERMISSION_OPTIONS_V0 = 12` before cloning or invoking downstream handlers. `AcpDevelopAdapterV0` enforces matching defense-in-depth count, option, and retained private-byte (`ACP_MAX_PENDING_PERMISSION_BYTES_V0 = 64 KiB`) bounds.
- **Overflow semantics:** Overflow requests fail closed immediately as `{ outcome: { outcome: "cancelled" } }` without invoking handlers, scheduling terminal work, evicting admitted requests, acquiring authority, or allocating an unbounded overflow buffer. Overflow surfaces through bounded integer accounting (`permissionOverflowCount`, `lastPermissionOverflowReason`), bounded `recentPermissions` (`permission-limit-exceeded` / `option-limit-exceeded` / `byte-limit-exceeded`), and `evidence-gap: partial-operation-result`.
- **Cancellable terminal queue & cleanup:** `CancellableTerminalPromptQueueV0` in `cli/acp.ts` bounds queued terminal work (`maxQueued = 12`) and immediately evicts aborted waiting entries so cancelled requests drop private references immediately and never surface later at the terminal. `AcpClientV0` passes an `AbortSignal` into `permissionHandler` and cancels all pending permissions on `cancel()`, turn settlement (`#settle()` / `#promptFailed()`), `#onConnectionClosed()`, `#onExit()`, and `close()`.
- **Startup diagnostics:** All ACP CLI startup errors (missing/oversized executable, ANSI/CSI/OSC/bidi sequences, auth `-32000`/401/403 refusals, protocol handshake failures, and generic startup failures) pass through `sanitizeAcpTerminalDiagnosticV0` / `formatAcpOpenErrorV0` (bounded single-line sanitized messages preserving `{ cause: error }`).

## 4. Operator Launch Instructions

### Standalone ACP v1 Workbench
```bash
endo develop --harness acp \
  --agent-command /path/to/acp-agent \
  --agent-arg --some-flag \
  --env-pass REQUIRED_AGENT_ENV_VAR \
  --cwd /path/to/workspace
```
Trailing agent arguments can also be passed after `--` without shell interpolation:
```bash
endo develop --harness acp --agent-command /path/to/acp-agent --cwd /path/to/workspace -- --flag value
```

### Multi-Attachment Studio (Pi + Codex + ACP)
1. Start the shared Studio host:
   ```bash
   endo studio --root /path/to/store --join /tmp/endo-join
   ```
2. Launch independent attachments in separate controlling terminals:
   ```bash
   endo develop --root /path/to/store --cwd /path/to/ws --join /tmp/endo-join
   endo develop --harness codex --root /path/to/store --cwd /path/to/ws --join /tmp/endo-join
   endo develop --harness acp --root /path/to/store --cwd /path/to/ws \
     --agent-command /path/to/acp-agent --join /tmp/endo-join
   ```

### Modes and Controlling-Terminal Commands
- **Default (`--mode everyday`):** Prints a one-time pairing code carrying standing session authority for idle-only `prompt` on this ACP attachment (no arbitrary send/time ceilings unless `--authority-lifetime` or `--authority-max-sends` is set). Native ACP `session/request_permission` requests are **never** covered by Everyday authority.
- **Strict (`--mode strict`):** Every prompt requires explicit per-message confirmation on the controlling terminal (`APPROVE PROMPT <code>`, with a new code for every request, or 4-char `--confirm short` code).
- **Terminal commands (`acp>`):** `pair` | `control` | `revoke` | `cancel` | `status` | `view` | `prompt <text>` | `unjoin` | `quit`
- **Native permission prompt (`native-permission>`):** Type the `ALLOW ONCE <code>` line shown (a new single-use code each time a request is shown) to select an offered `allow_once` option, `CANCEL` to return `{ outcome: "cancelled" }`, or anything else to deny once (`reject_once` if offered, else `cancelled`).

## 5. Explicit Limitations and Non-Goals (Tranche 1)

- ACP v1 only (no ACP v2 negotiation or experimental v2 SDK entry).
- No dedicated Antigravity adapter and no dedicated Claude Agent SDK adapter.
- No active-run steering, no follow-up queue, no exact Studio Stop, no session resume/replay, no prepared-attempt dispatch.
- No client-provided ACP `fs/*`, `terminal/*`, or MCP services (advertised disabled during `initialize`).
- No persistent `allow_always` / `reject_always` permission grants in tranche 1, and no browser native-permission approval controls.
- Native ACP permissions are harness-owned prompts, **not** an OS execution sandbox.
- No automatic installation, credential extraction, or unofficial authentication flows.

## 6. Follow-On Preparation

### 6.1 `DEVELOP-ANTIGRAVITY-001` (Google Antigravity via Official `agy acp`)

**What `DEVELOP-ACP-LIVE-001` already provides:**
- Direct non-shell subprocess launch (`--agent-command agy --agent-arg acp`), explicit minimal environment + `--env-pass`, bounded stdout framing, and process-group / systemd-scope teardown.
- ACP v1 `initialize` + `session/new` handshake, idle-only sequential `session/prompt`, streaming assistant text + runtime-provided thought chunks + tool activity + plan + context usage presentation, Everyday-first authority, terminal-only one-shot `session/request_permission`, and full multi-attachment Studio coexistence alongside Pi and Codex.

**What remains specifically for `DEVELOP-ANTIGRAVITY-001`:**
1. **Binary discovery & fingerprinting:** Inspect installed `agy` CLI path/version/packaging (not present on this development host during `DEVELOP-ACP-LIVE-001`), verify whether a stronger fingerprint basis exists or keep honest `reduced` confidence.
2. **Offline / provider-free handshake verification:** Run `agy acp` against `initialize` and `session/new` (when authorized on a host with `agy` installed) to verify exact `protocolVersion`, `agentInfo`, `agentCapabilities`, `authMethods`, and `configOptions` returned by real `agy acp`.
3. **Authentication & failure-mode UX:** Document and verify clean, actionable refusal messages when `agy` is unauthenticated or requires native login outside Endophasia (never extracting credentials or automating login).
4. **Native permission & tool payload survey:** Inspect real `agy acp` `session/request_permission` option shapes, tool kinds, thought chunk behavior, and `session/cancel` settlement semantics before promoting any capability from `unverified` to `observed`/`admitted` for a specific `agy` version.
5. **Authorized live inference acceptance:** Separate operator-authorized acceptance run verifying sequential turns, cancellation, and teardown against real `agy acp` without touching or taking over existing Antigravity desktop conversations.

### 6.2 Claude Code Path (Deferred Assessment to `DEVELOP-CLAUDE-STUDY-001`)

- The maintained `claude-agent-acp` adapter exposes Claude Code over ACP v1 and can be launched through this reusable ACP v1 attachment (`--agent-command claude-agent-acp`) once installed and authenticated natively by the operator.
- Production suitability of `claude-agent-acp` vs the official `@anthropic-ai/claude-agent-sdk`, authentication/credential policy, session persistence/resume semantics, native hook/permission fidelity, and licensing/terms assessment are explicitly deferred to **`DEVELOP-CLAUDE-STUDY-001`** and are not claimed or admitted by this tranche.
