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
| Response streaming | `session/update` (`agent_message_chunk`) | `admitted` (`tested`, `observed`) | `unverified` (`documented`) | Memory-only open snapshot finalized on turn settlement; unsupported block types render as bounded `[unsupported content: <type>]` placeholders. |
| Thought observation | `session/update` (`agent_thought_chunk`) | `admitted-partial` (`tested`, `observed`) | `unverified` (`documented`) | Relayed memory-only with `provenance: "reasoning-summary"` (runtime-provided; never claimed to be complete raw chain-of-thought). |
| Tool activity | `session/update` (`tool_call`, `tool_call_update`) | `admitted-partial` (`tested`, `observed`) | `unverified` (`documented`) | Correlated by `toolCallId` into `PrivateActivity` (`source: "acp-live"`). Argument/result previews remain `unavailable`. |
| Native permissions | `session/request_permission` | `admitted-partial` (`tested`, `observed`) | `unverified` (`documented`) | Terminal-only, one-shot only (`allow_once`, `reject_once`, `cancelled`). Persistent `allow_always`/`reject_always` withheld in tranche 1. Read-only summary in paired Studio; zero browser approval route. Never auto-approved by Everyday authority. |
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
| `agent_message_chunk` | Structural counts/activity only; **zero raw text** | Streamed bounded assistant text + placeholders for non-text blocks | Binary/media blocks (`image`, `audio`, `resource`, `resource_link`) replaced by bounded `[unsupported content: <type>]`. |
| `agent_thought_chunk` | Structural counts only; **zero raw text** | Bounded reasoning block (`provenance: "reasoning-summary"`) | Runtime-provided thoughts only; cannot verify completeness vs hidden reasoning. |
| `tool_call` / `tool_call_update` | Structural tool activity metadata only; **zero titles/content/args** | Correlated `PrivateActivity` (`kind: "tool"`, `source: "acp-live"`, sanitized name/path/status) | Raw inputs, raw outputs, and diffs omitted from durable store and bounded/withheld in live view. |
| `plan` | Structural counts only | Plan summary (`completed / total`, `inProgress`, `pending`) + `activity: plan` | Plan step text omitted from durable store. |
| `usage_update` | Structural observation only | Context window `used / size` + optional cumulative cost | No per-message input/output/reasoning token breakdown in ACP v1 `usage_update`. |
| `session/request_permission` | Decision/resolution structural record only; **zero labels/payloads** | Read-only bounded summary + offered options (withholding persistent flags) | Persistent `allow_always` / `reject_always` options are not selectable in tranche 1; terminal-only decisions. |
| `session/cancel` | `control.stop-requested` + `lifecycle.stop-requested` | `cancelState` progression (`notification-sent`, `agent-reported-cancelled`, `completed-despite-cancel`) | Unacknowledged session-wide notification; cannot prove causality if turn completes concurrently. |
| Unknown / unstable `session/update` variants | `lifecycle.unrecognized-runtime-event` | `evidence-gap: unrecognized-runtime-event` | Preserved honestly as unrecognized rather than silently coerced or dropped. |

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
- **Strict (`--mode strict`):** Every prompt requires explicit per-message confirmation on the controlling terminal (`APPROVE PROMPT <digest>` or 4-char `--confirm short` code).
- **Terminal commands (`acp>`):** `pair` | `control` | `revoke` | `cancel` | `status` | `view` | `prompt <text>` | `unjoin` | `quit`
- **Native permission prompt (`native-permission>`):** Type `ALLOW ONCE` to select an offered `allow_once` option, `CANCEL` to return `{ outcome: "cancelled" }`, or anything else to deny once (`reject_once` if offered, else `cancelled`).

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
