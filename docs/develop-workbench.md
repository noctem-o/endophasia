# DEVELOP workbench: design for a governed live Pi session

Status: **slices A and B are implemented; later slices are design.** This document fixes the authority boundary, the privacy rules and the
slicing of the live DEVELOP workbench. Implemented in slice A (see section 8): the opt-in broker, pairing and the grant, terminal
approval, the live status, the memory-only transcript, the **prompt** command and its record chain, and the workbench interface.
Implemented in slice B (section 13): **STEER / QUEUE / STOP** through the broker onto the existing intervention chain, behind the same
terminal approval for every one. Not implemented: the OMP adapter, streaming, Git changes, any terminal surface, any weaker approval
mode. *Later (DEVELOP-UX-002, section 15):* modes and a bounded session-control grant are implemented in the broker; the grant is not in
effect on any host yet, because no execution boundary around Pi is built. Read [studio.md](studio.md) (the read-only Studio and today's recorded-session DEVELOP), [steering.md](steering.md)
(the intervention chain) and [pi-attach-inventory.md](pi-attach-inventory.md) first.

Product split this design keeps explicit:

| Workspace | Is for | Authority |
| :--- | :--- | :--- |
| **DEVELOP** | working with an agent: read its conversation, follow its run, give it an authorised instruction, review what it did | read, plus a **separate, opt-in** command boundary (below) |
| **OBSERVE** | the forensic instrument: recorded events, evidence, provenance and limits | read only |
| **COMPARE** | differences across recordings | read only |

## 1. What exists today, and what that rules out

- `endo studio` is a **read-only** server (`cockpit-http/`): loopback, per-launch capability, GET only, no CORS, a CSP with
  `connect-src 'self'`. Its recorded-session DEVELOP lists **recordings**, never live sessions.
- Canonical events **withhold message text, tool arguments and results** (`adapters/pi/mapping.ts`): only keyed digests. The
  mapping returns runtime-written failure text beside the event for the caller to keep *outside* evidence. So a recorded session can
  show a *structural* transcript (turns, tool names, outcomes, usage) but not what was said.
- Message text first exists in **live Pi events** received by the attached process (`PiSessionAttachmentV0.#onEvent`,
  `adapters/pi/attachment.ts`). That process already owns the Pi child, the store's single writer lock and, with
  `endo harness attach <root> --control`, the intervention desk served on a `0700`/`0600` Unix socket (`cli/control.ts`).
- Control today is `propose → authorize → apply` for **STEER / QUEUE / STOP** (`docs/steering.md`); the local authority "allows
  a proposal only when given its exact digest" and the audit states plainly that this confirmation is **not authentication**. There is
  no control message for a new **prompt**: `--prompt` sends one at attach time, and `RpcClient.prompt` exists.
- "Currently attached" has **no recorded source**. A recorded `running` is never evidence of a live process.

Consequences: (a) live control and live text can only come from the attached process; (b) the existing read-only Studio must not
become the thing that holds that authority; (c) the existing digest-confirmation is not safe to expose to a browser unchanged.

## 2. The smallest auditable boundary: a workbench broker in the attached process

```
endo harness attach <root> --control --workbench        (explicit opt-in; absent by default)
        |
        |  owns: Pi child, store writer lock, intervention desk, live Pi events
        v
 workbench broker  ── its own loopback listener, its own per-launch capabilities
        ├─ GET  page + assets          (the same closed frontend bundle, served from memory)
        ├─ GET  read API               (the same cockpit read routes, over the same store, read-only)
        └─ POST command routes         (a closed list; see section 4)

endo studio <root>     unchanged: read-only, no command route exists in that server, ever.
```

**Decision (recommended, for the operator to confirm): the broker serves the workbench page itself.** The frontend's CSP is
`connect-src 'self'`, so a page served by Studio cannot call a second origin, and Studio forwarding commands would make the
read-only server hold execution authority. With the broker serving the page, Studio keeps zero command surface and the broker is
the only writable boundary, small enough to audit on its own. The broker reuses the existing server module through one optional,
host-supplied route provider (absent for Studio; tests pin that Studio's behaviour is byte-identical without it).

What the broker refuses to be: a shell, a PTY, a raw Pi RPC passthrough, a generic job runner, or a way to attach to a Pi that
**another tool** started. It controls only the Pi child *this* attach process launched, so nothing is silently taken over.

## 3. Browser-to-operator authorisation contract

Threats and how the contract answers each:

| Threat | Control |
| :--- | :--- |
| Loopback request attack, DNS rebinding | Host must be exactly the broker's loopback authority; Origin **required and equal** on every POST (not merely "not foreign"); `Sec-Fetch-Site: same-origin`; no CORS, ever. |
| Cross-origin / CSRF | POST only; `Content-Type: application/json` exactly; a custom header carrying the grant (so a cross-origin form cannot send it and a cross-origin fetch needs a preflight the broker never allows); no cookies, no ambient credentials. |
| The read capability is not authority | The page URL capability only **reads**. Commands need a separate **operator grant** that is never in a URL. |
| Pairing / session fixation | The grant is obtained by typing a one-time pairing code shown **only on the attached process's controlling terminal**; the code is single use, expires in 5 minutes, is rate-limited, and is bound to the Origin and to this launch. A grant is held **in page memory only** (CSP forbids storage), expires with the session, and is revoked on disconnect. |
| Browser compromise / script confirming its own request | **The browser can request but cannot authorise.** Each command is a *proposal* whose exact digest the operator confirms by typing a phrase on the **controlling terminal** of the attached process (the model of the terminal-governed A/A operator). A page script cannot type there. A later, explicitly weaker "browser-confirmed" mode is out of scope and must be separately designed. |
| Stale attachment, substitution | Authorisation binds the exact payload digest, session, attachment, and the live runner's connection instance and verified fingerprint observation. The broker also binds pairing and bounded control grants to that runner; re-identification or replacement requires a fresh terminal pairing. STEER, QUEUE and STOP also bind the observed run, checked at transport. |
| Replay | Proposal ids are derived from the digest; an authorisation is consumed once; `apply` is idempotent (the existing desk returns the recorded request and sends nothing). |
| Concurrent or duplicate actions | One command in flight per kind; duplicates return the recorded outcome; a second prompt while a run is open is refused (not queued silently). |
| Operator disconnect during an action | The action's record chain continues in the attached process regardless of the browser; reconnect shows the recorded state, never "failed" by inference. |
| Disposal | On close, SIGINT or SIGTERM the broker stops accepting commands, waits (bounded) for in-flight applies as `close` does today, clears the transcript, revokes grants and closes the listener. |
| Accidental disclosure | The grant, pairing code, access capability and transcript text never appear in logs, errors, canonical evidence, the read API or exported records. Responses are `no-store`. |

If any of this proves too large for one reviewable change, the first slice ships the broker **read-only for the live view**
(connection state and conversation) and adds the single command afterwards; the contract above does not change.

## 4. Commands: a closed list, with different semantics kept apart

| Command | Kind | Semantics | Record chain |
| :--- | :--- | :--- | :--- |
| `prompt` | **new user message** (not an intervention) | accepted only when the session is idle; Pi's disposition is *acceptance*, never completion | new broker chain: requested → authorised → dispatched → accepted/refused; the existing `control.requested/accepted` events remain the runtime-fact record of the send |
| `steer` | intervention | after the current turn's tool calls, before the next model call | the **existing** chain (proposal → authorization → request → acceptance → consumption → consequence) |
| `queue` | intervention | only when the agent has no more tool calls or steering | existing chain |
| `stop` | intervention | `abort`; Pi answers once idle | existing chain |
| `status` | read | live connection and run state | none |

Five states are never merged in the UI or the API: **requested**, **authorised**, **dispatched**, **runtime-accepted**,
**observed-consumed/completed**. HTTP acceptance of a request means *requested* only. Disabled commands say why (no admitted
capability, session ended, no active run, authorisation expired, operator has not approved).

Slice A implemented `prompt` and the read-only live view. Slice B implements STEER, QUEUE and STOP on the existing chain behind the same
terminal approval (section 13).

## 5. Presence and state (never inferred from recordings)

Live state comes from the attached process, not the log. The broker reports a closed set: **connected / run active / waiting
(idle) / disconnected / unknown**, plus per-command **pending / failed**. A page that cannot reach the broker says
*unreachable*, which is **not** "ended" (an unreachable broker could be a network or process failure). Recorded sessions keep their
"as recorded" wording and are labelled recorded-only.

## 6. Transcript privacy

- A live transcript is built from live Pi events **inside the attached process**, held **in memory only**, bounded (messages and
  bytes), and served only to a grant holder over the broker. It is **cleared when the session ends**, on close and on crash
  (nothing is written to disk by this feature).
- It is **never** written into canonical evidence, the runtime-text side store, logs, errors, exports, or the read-only Studio API.
- Missing text is never reconstructed from digests or tool names. A recorded-only session shows the structural transcript with text
  marked *withheld by design*; a live session shows text only for messages the live events actually carried, and says when a message
  arrived before the broker started and so has no text.
- Tool arguments and results are folded and are shown, if at all, only in the live view under an explicit reveal; they are not
  copied anywhere.
- Model-provided reasoning, where the runtime supplies it in structured form, is part of the same private transcript and follows every
  rule above ([develop-reasoning.md](develop-reasoning.md)). It is shown folded and labelled as what the model emitted, never as an
  account of how it computed its answer.

## 7. Updates and performance

No streaming transport in the first slice. The page polls **only on explicit action or a bounded, operator-enabled interval** the
broker itself serves from memory: a cursor over the in-memory transcript (watermark = message sequence number), size-capped, with no
whole-store read per update. The existing cockpit reader remains explicit-refresh only. Streaming (SSE) is deferred until
ownership, backpressure, reconnection and its security semantics can be implemented and tested.

## 8. Slicing

| Change | Contents |
| :--- | :--- |
| **A (implemented)** | broker boundary (`--workbench`), pairing and grant, terminal approval, live status, in-memory transcript, the **prompt** command with its record chain, the workbench UI (conversation, composer gated by capability and grant, run state), security and integration tests: unit, HTTP, a real fake-Pi process, a real pseudo-terminal, and a real browser. |
| **B (implemented)** | STEER / QUEUE / STOP through the broker onto the existing chain; accepted-versus-consumed display. See section 13. |
| **C** | OMP adapter behind the same typed command/event boundary; richer transcript; Git changes; optional terminal surface. |

## 9. OMP compatibility assessment (from the public RPC page; nothing was installed or run)

Source: <https://omp.sh/docs/rpc>. This is a documentation review, not an execution result.

| Concern | OMP `--mode rpc` as documented | Fit for the Endophasia boundary |
| :--- | :--- | :--- |
| Transport | NDJSON over stdin/stdout; stdout is protocol only, diagnostics on stderr | Same shape as Pi (`adapters/rpc-jsonl`); stderr must not be merged |
| Startup | wait for `ready` (`protocolVersion`, `supportedProtocolVersions`, `maxFrameBytes`, `maxReassembledFrameBytes`) | a typed ready negotiation; the page does not say `ready` is always first |
| Frame limits | v1: one object per line, ≤ `maxFrameBytes` (currently 1 MiB); v2 (opt-in via `negotiate_protocol`): `rpc_chunk` frames with `chunkId`, `index`, `count`, `byteLength`, base64 `data`, reassembled ≤ 64 MiB, strict UTF-8 | adapter must enforce both limits and the chunk rules; v1 oversize becomes an error or `rpc_frame_error`; an oversized `agent_end` may omit messages |
| Version negotiation | `negotiate_protocol` → still a v1 response, then v2 framing | failure behaviour is **not documented**: treat any non-success as v1 |
| Prompt | `prompt` acknowledges *scheduling*, not completion; run complete at `agent_end` (`isTerminal` not `false`); `agentInvoked: false` for local-only handling | maps cleanly to requested → accepted → observed-completed; correlate by `id` (responses and events may interleave) |
| Steering / queue / cancel | `steer`, `follow_up`, `abort`, `abort_and_prompt`; behaviour of `steer`/`follow_up` with no active run **not documented** | capability must be admitted by evidence, as for Pi; never assumed |
| Message / tool events | `agent_start/end`, `turn_*`, `message_*` (`assistantMessageEvent`: `text_*`, `thinking_*`, `toolcall_*`), `tool_execution_*` | transcript source; thinking text is sensitive and must stay out of evidence |
| Usage | `usage` on assistant messages (`input`, `output`, `cacheRead`, `cacheWrite`, `totalTokens`, `cost`); `get_session_stats` | maps to existing usage vocabulary, reported never summed |
| Sessions | persisted in OMP's normal store unless `--no-session`; `get_state` exposes `sessionId`/`sessionFile`; `switch_session`, `new_session`, `branch` | discovery and location **not documented** on this page; adapter must not guess paths |
| Subagents | `set_subagent_subscription` (`off`/`progress`/`events`), `subagent_lifecycle`, `subagent_progress`, `subagent_event`, `get_subagent_messages` (`fromByte`, `reset`) | needs a nested-activity notion the Pi adapter lacks; default `off` |
| Extension UI | `extension_ui_request` (`select`, `confirm`, `input`, `editor`, `notify`, …); host must reply to the first four; a host that ignores callbacks **can deadlock** the run | same policy as Pi today: answer `cancelled`, record it; never forward to the browser in the first slice |
| Host tools / URIs | `set_host_tools`, `set_host_uri_schemes` (the host executes tools and URI I/O) | **refused**: would let the host expose execution; not admitted |
| Shell | `bash`, `abort_bash` | **refused**: generic shell, outside the closed command list |
| Unknown events | ignore or log; new optional fields and events can appear without a version change | unknown must be recorded as unrecognised, never dropped or interpreted |
| Shutdown | close stdin: pending callbacks rejected, accepted commands drained, exit 0; broken stdout = transport failure with unknown completion | map to the same disconnect/unknown states; never claim completion |
| Authentication, sandboxing | **not described** | assume none: the boundary is the broker, not OMP |

**Recommended adapter boundary.** A harness-neutral `LiveHarnessV0` interface in the attached process with: an event source that
yields typed, size-bounded frames; a closed command set (`prompt`, `steer`, `queue`, `stop`, `status`); a declared capability set
each command must be admitted against; and a transcript sink that is memory-only. The browser, the broker routes and the UI depend
only on this interface and the shared presentation records, never on Pi or OMP frame names. OMP-specific facts (chunking, `ready`,
`agentInvoked`, subagent frames) live in its adapter. Not built in this change.

## 10. Tern and terminal strategy (recommendation only)

Source: <https://docs.stencil.so/tern/protocol/>. The Tern Surface Protocol (TSP) lets a program running in a Tern terminal pane
describe its UI as a semantic tree sent **in-band in the pane's pty output**; Tern lays it out, draws and animates it, and events
flow back (`ack`, `change`, `action`, `gone`, `toggle`). It is a **rendering protocol between a program and Tern**, not a control
API for agents or harnesses, and the page says nothing about web embedding, licensing or package names.

Recommendation: keep the browser conversation **React-native and semantic**; keep control through **typed adapters**; keep evidence
in Endophasia's validated substrate. Do **not** emulate TSP, depend on Tern, or add a generic PTY server or multiplexer. If a
terminal surface is wanted later, add it as a **separate, optional, explicitly authorised read-mostly surface** over a PTY the
broker itself launched (never one it did not), with its own threat model (a PTY is arbitrary execution), and treat a Tern companion
as a possible *native* presentation of the same typed conversation model rather than a transport for it.

## 11. Workbench interface (Opus design advisory, initial pass)

Accepted into the design, with the reconciliations below. The workbench is where one *works*; Observe stays the instrument.

**Critique of today's DEVELOP.** The centre is the canonical event table, the inspector is evidence tables, there is no conversation
shape (user, assistant, tool and notice rows are not told apart; turns and tools exist only as counts), the withheld/position/clock
caveats repeat in three panels, and the top bar's "Read-only" chip would become false beside a composer. The narrow-screen Escape handler
pops the stage without checking focus, so inside a composer it would leave the stage mid-draft (to fix with the same input guard the
`r` shortcut has).

**Composition.** Left *Sessions* (groups **Connected**, from the broker's current admission, and **Recorded**, from the store; one alias
may appear in both and is linked by text). Centre *Conversation*: a **run strip** directly above a structured transcript, the
**composer** docked below it only when an admitted input path exists. Right *Context*: concise runtime identity, capabilities, usage
per run, notices, interventions and a link to Observe, at most six facts per block. At 1024-1359 px Context becomes an inset drawer
opened from the run strip; at 768 px and below one stage at a time with a sticky run strip and composer. STOP lives in the run strip
(a control on the run, not a message). The top-bar chip changes from "Read-only" to the real state ("Controls: off" or "on for 1
session").

**Transcript rows.** One row per item: role gutter, body, right-aligned meta (outcome, usage, an *Evidence ›* link into Observe, a small
basis mark). Tool calls are named from the reported `toolName` field and always folded; runs of three or more collapse to "5 tool calls
(1 error)"; errors, refusals and interventions are never folded. A **recorded-only** session draws its structure with a hatched
"text not recorded · structure only" body (fixed width, no shimmer, never a skeleton). **Live text** carries the tag "live · private,
cleared at session end" and is rendered as plain `textContent` with `white-space: pre-wrap` (no markdown or HTML, so the CSP and
Trusted Types are untouched). Live and recorded material are never mixed in one row without the tag. A settled turn has a solid left
rule, the open turn a dashed one with "turn open (as of last read)"; no row spinner.

**Wording by state (never implying more than known).**

| State | Wording |
| :--- | :--- |
| connected row | "connected · admitted by the broker at HH:MM (browser clock)" |
| unreachable | "connection unknown: the broker did not answer" (never "ended") |
| disconnected | "disconnected: no admitted connection now" |
| recorded-only / unknown | no composer, no controls: "No input path: this session has no admitted connection. Recorded sessions can be read, not driven." |
| connected, capability not admitted | disabled control with the reason ("steering.steer is not admitted by conformance evidence for this runtime") |
| run state | "run active · turn k", "idle", "run ended: completed / aborted / failed (reported by Pi)"; "waiting" only when the runtime reports it |
| action failed | "Failed: reason. Nothing was sent." or "Failed after dispatch: the runtime's reply is unknown." |

**Reconciliations with the authority design (this section governs).**
- The advisory sketched an in-browser **[Authorise]** button. **Rejected for the first slice**: authorisation is typed on the
  controlling terminal (section 3). The browser shows the proposal, its short digest and "Waiting for operator approval in the attached
  terminal. Expires by HH:MM. Single use. A local confirmation, not proof of identity." There is no browser button that grants authority.
- The advisory listed Steer/Queue/Stop in the composer. In slice A only **Prompt** existed. Slice B adds Steer and Queue as modes of the
  composer (a mode is never switched for the operator) and puts **Stop in the run strip**, since it is a control on the run and not a
  message; all three are behind the same terminal approval.
- "Start Studio with control authority" is wrong: control authority is the broker's `--workbench`, never Studio.
- The earlier read-only advisory's rejection of attach/resume/stop affordances still holds for recorded-only, disconnected and unknown
  sessions; it lifts only for a session currently admitted by the broker, per admitted capability.
- Liveness has its own mark family (notched pentagons: solid connected, hollow disconnected, dashed unknown) and never borrows the
  recorded-lifecycle squares or the provenance hues. Mode labels and capabilities come from the broker's advertised capabilities, not
  from hard-coded Pi verbs, so OMP and Codex map onto the same slots or show "not offered by this harness".

**Components.** `DevelopShell`, `SessionRail`, `RunStrip`, `Transcript` (`TurnRow`, `ToolRow`, `NoticeRow`, `InterventionCard`,
`WithheldBody`), `Composer`, `ContextPanel`. Reuse `Panel`, `.btn`, `.chip`, `.note`, `FactsView`, `.caprow`, the dialog pattern and
small `ProvGlyph` marks. Do **not** reuse `EventView`, the `.events` table, the position/coverage lines, the category chips or a
`ConditionTag` headline in the main column.

**Accessibility.** The transcript is an `<ol aria-label="Conversation">` of articles, **not** `role="log"` (it would announce every
row). One polite live line in the run strip, throttled to one announcement per 5 s, carries state changes only; chain steps use a second
throttled region. The composer is a `<form>` with a mode `<fieldset>`, a `<textarea>` described by the delivery-semantics hint and any
disabled reason, **Ctrl/Cmd+Enter** to send (ignored while composing; plain Enter is a newline; nothing sends under a default mode).
Escape inside the composer stays in the composer. Shortcuts (`j`/`k`, `o`, `.`, `r`) never fire inside inputs or an open dialog. Focus
stays in the composer after a send. No drafts or live text are persisted (no storage).

**Stays exclusive to Observe:** the canonical event table, `EventView` and record JSON, the swimlane overview, full source-condition and
watermark facts, flags and anomaly lists, capability conformance detail, raw digests beyond a short prefix, the category and flag
filters. DEVELOP links to them and never re-renders them.

**Rejected:** a terminal or PTY, colour-only status dots, PWA/push notifications, any raw-RPC "advanced" field, streaming through
unbounded buffers, new dependencies (virtual lists, markdown renderers), and persisted drafts. Auto-following by default was rejected here too; the operator reversed that on
2026-11-14 (Follow is on when the page opens; it stays bounded and can be switched off).

## 12. Decisions taken, and what slice A actually does

The operator approved (1) the broker serves the workbench page itself, (2) terminal-only approval for the first slice, (3) a separate
`prompt` record chain, and (4) slice A as scoped. Facts that came out of building it:

- **Pi retains the conversation itself.** A persistent Pi session writes its own session file under the store root
  (`<root>/pi-sessions/`), as it always has. That is **Pi's** retention, outside Endophasia's evidence, and the workbench cannot
  remove it. What Endophasia writes (events, registries, runtime-text and artifact stores) never holds the prompt or reply text; a
  test scans for it. The workbench's own transcript is separate, in memory, bounded (400 items and 2 MiB in all; 32 KiB of text and
  96 KiB of reasoning per message) and cleared when the session ends or the broker is disposed.
- **Tools:** only a [bounded projection](#inspecting-tool-reports) of Pi’s reports is kept in private transcript memory.
- **Model-provided reasoning** is kept in that same transcript, under the same rules, when Pi supplies it as structured `thinking`
  blocks; a redacted block is kept as withheld, with no text. It never reaches evidence, logs or the read-only Studio; a test scans the
  store for it. See [develop-reasoning.md](develop-reasoning.md).
- **The prompt text is shown in full on the operator's terminal** for approval (it is their own terminal and they must see exactly what
  they authorise); control characters are refused so a prompt cannot drive the terminal. Terminal scrollback is the operator's.
- **Unreachable is not ended.** If the page cannot reach the broker it says *connection unknown*; the broker closing with the process
  is indistinguishable from a network failure to the page.
- **One constant answer on the read-only server.** `endo studio` has no workbench; so the page can ask quietly (a 404 would be logged by
  every browser as a failed request), the read-only server answers `GET api/v0/workbench/status` with the constant
  `{"available":false,…}` and nothing else under that prefix exists there. Every POST is still refused (405).
- **Follow is on by default and bounded** (the operator's decision of 2026-11-14, reversing "opt-in": a conversation that does not
  move reads as broken). The page reads the broker's memory every 3 s while Follow is on, which it is when the page opens, and every
  1.5 s only while a prompt waits for approval; never while the tab is hidden, never both in flight. The cockpit store reader remains
  explicit-refresh only.
- **A real model run is not part of the automated tests.** They use the fake Pi (a real child process speaking Pi's RPC) and a stand-in
  model endpoint. A run against a real Pi and model needs the operator's explicit approval and may cost money.

**The everyday start (DEVELOP-UX-001).** `endo develop [...]` is `endo harness attach [...] --control --workbench`: the same command under
a shorter name, with one thing removed: it takes no `--prompt`, so under this name no prompt is sent without its typed phrase. The workbench's page opens on Develop. Neither changes anything in sections 2 to
4: the broker, the pairing, the grant and the typed approval are as described. What that approval costs in a real session, and the
options that were rejected because they would weaken it, are in
[research/develop-ux/DEVELOP-UX-001.md](../research/develop-ux/DEVELOP-UX-001.md).

**Attempts (DEVELOP Slices I and J).** A prepared work attempt's brief can be sent as a prompt on this same chain. The operator asks on the
attached terminal (`attempt <id>`) or from the paired page (Task → the attempt → **Request sending**, `POST attempt/propose {attemptId}`:
the attempt's id only, never its text), and approves it on the terminal, with its own phrase (`APPROVE ATTEMPT <16 hex>`). The grant only
lets the page ask. The broker writes the attempt's authorisation record after the approval and before it records the send. See
[designs/develop-attempt-execution.md](designs/develop-attempt-execution.md) and
[designs/develop-attempt-workbench.md](designs/develop-attempt-workbench.md).

## 13. Slice B: STEER, QUEUE and STOP through the broker

Implemented in `adapters/pi/workbench-interventions.ts`. It adds **no competing control path**: the broker drives the existing
`PiInterventionDeskV0` and its chain (`proposal → authorization → request → acceptance | refusal → consumption → consequence`, see
[steering.md](steering.md)), with the existing gate, authority provider, capability admission and idempotent `apply`. A new prompt keeps its
own chain; the two never share a record.

**Authority is unchanged.** The page may *request*; the operator approves by typing a phrase on the attached process's controlling terminal.
The phrase names the operation and the proposal's digest (`APPROVE STEER <16 hex>`, `APPROVE QUEUE …`, `APPROVE STOP …`), so another
operation's phrase, or another request's, declines. The approval is recorded as the desk's authorization, bound to the proposal digest, the
session and the attachment, with the new confirmation value `terminal-phrase` (a shorter act than `endo steer authorize`, which carries the
whole digest, and recorded as such). Proposals gain the origin `operator-workbench`, and the launch id is part of the nonce the digest
covers. There is no browser route to authorise or apply, no raw RPC and no browser-supplied proposal id that reaches the desk: the broker
applies only the requests it made in this launch.

| Route (under `api/v0/workbench/`) | Meaning |
| :--- | :--- |
| `POST intervention/propose {operation, message?}` | request a STEER, QUEUE or STOP; `202` means requested, nothing sent |
| `GET intervention/<id>` | the request's state |
| `POST intervention/discard {proposalId}` | withdraw it before it is approved |
| `POST intervention/check {proposalId}` | an explicit operator action: read the recording proxy's capture for consumption |
| `GET project`, `GET project/diff?snapshot=&file=` | **read only**, behind the grant: the launch directory's Git worktree and one file's diff. They change nothing, take no path from the page and send nothing to Pi. See [docs/develop-project-review.md](develop-project-review.md). |
| `GET workspace`, `POST workspace/tasks/{create,update,status,select,link-session,unlink-session}` | **metadata only**, behind the grant: the operator's registered project and its tasks, kept in `<root>/develop/tasks.json`. None of them sends a command, starts or selects a session, or approves anything; the terminal approval and the grant are unchanged. Without `--project` the `GET` answers one constant and the `POST`s are not found. The routes translate requests for the shared workspace service the CLI also uses ([develop-workspace-service.md](develop-workspace-service.md)). See [docs/develop-tasks.md](develop-tasks.md). |

Status gains `offers.{steer,queue,stop}` (each `{offered, reason}`) and `interventions` (the last 40 requests, memory only).

**What is offered.** Only for the live session this broker serves, only while a run is open, only for a capability admitted for the observed
runtime identity (`steering.steer`, `steering.follow-up`, `steering.stop`), and only when the terminal is free. A recording's last known
`running` state never offers a live control (the recorded views have none, and a test pins it). Otherwise the reason is shown.

**Concurrency.** The terminal is one readline, so **one approval waits at a time** across the prompt and the interventions; a second
request is refused (409) before the desk records anything. A request that was approved and is waiting for Pi does not hold that slot. At
most one STOP is in flight; a duplicate returns it, and steer and queue are withheld while it is pending. Pending Pi replies are held by the
broker, so a late reply is recorded and shown after the page went away, and status reads are never held behind an `abort` Pi answers only
once idle. A STOP is the exception to "a second request is refused": it supersedes a steer or queue that is still awaiting approval (§14).

**Teardown.** The desk's closing `finish({ final: true })` records consequences, so the desk first tells the broker (`onFinishing`, which also
covers the control socket's `close`): it refuses new requests and withdraws what waits for the terminal. A mid-session `finish` (the control
socket's `finish` message) does not: the workbench keeps working. A request cannot be approved after the chains close.
`dispose()` waits at most two seconds for a request still waiting for Pi.

**States, never merged.** requested, approved, sent, runtime-accepted, observed-consumed, run-ended:

| State | Page wording | Evidence |
| :--- | :--- | :--- |
| `awaiting-approval` | Requested. Waiting for you to approve it in the attached terminal | the proposal record |
| `dispatching` / `sent` | Approved in the terminal. Being sent / Sent to Pi. Waiting for its reply | the request record exists |
| `accepted` | Pi accepted it. That is a reply, not proof the message was used (STOP: Pi acknowledged the stop request) | `intervention.accepted` |
| `refused` | Not sent (with the reason), or Pi refused it | the gate's or Pi's refusal |
| `unknown` | Outcome unknown: the request may have reached Pi, but no conclusive reply was seen | `intervention.unknown` for STOP if recording is still available; otherwise the request without a usable reply |

A timeout or lost connection after the request was written is **unknown**, not refused. Older records, and the steer/queue path, may carry `runtime-failed` instead; that reason is not a native refusal.

**Consumption** is the established rule (`endoFindConsumptionV0`): a later captured model request carries the message **one more time**.
It reads the capture, so it is checked only when the operator presses *Check evidence* (or when the session closes), never per poll. Since
§14 the explicit check is a bounded, resumable scan that returns at once and yields between slices; it is *not established* when the store
holds no proxy capture, and *incomplete* (establishing nothing) when it could not finish. Text appearing in the conversation, or a successful RPC reply, is never
treated as consumption. **The run's end** on a card is what Pi reported (`aborted`, `failed` or `completed`, from the last assistant
message at `agent_settled`) and is never presented as caused by the request; a STOP that races a natural completion reads *completed*.
The desk's **consequence** record is written at session close, and the card says so.

**Privacy.** The message of a STEER or QUEUE is written to the desk's keyed blob store (`<root>/interventions/`) **before approval**, exactly
as `endo steer` does, because the gate re-verifies it at the moment of sending. It is therefore retained even when the operator declines or
withdraws it, unlike a prompt. It never enters canonical evidence; the composer says so beside Steer and Queue. The page keeps the text it
sent in memory only, to show it on the card.

**Not covered.** The operator exercised slice A (prompts) by hand against a real Pi. STEER, QUEUE and STOP were tested only against the fake Pi
and a real pseudo-terminal; no real Pi or model run was made for them, and `npm run test:acceptance` (`--real-pi`) was not run.

## 14. STOP priority and bounded evidence checks

Two limitations of §13 are remediated here. Neither changes who may authorise anything.

### 14.1 Root causes

1. **STOP waited behind an unrelated question.** The terminal has one readline, and the broker refused every new request while any approval
   waited, STOP included. A time-sensitive abort therefore depended on first cancelling a steer the operator might not be looking at.
2. **The evidence check ran inside the request.** `intervention/check` called the desk synchronously, and the desk read *every* captured
   request with its body (`readEndoCaptureEventsV0`, one verified blob per request, each body parsed and every user message digested) before
   comparing anything. Nothing bounded the work, nothing stopped a repeat, and an unreadable body was skipped as if it were absent.

### 14.2 The plan the change follows

The mechanisms it had to work with: the manager's `#drive` per request awaits one `approver` promise; `cli/workbench.ts` implements it with
`readline.question({ signal })`; the desk's `consumption()` is synchronous and records `intervention.consumed` through `#record`, which indexes
the event it writes (so a second reader sees it). Each fix is built on those, without a second path:

- STOP: record its proposal, mark the pending request superseded, abort its question, make the STOP wait for that request to settle, then ask.
- Check: an index-plus-body-reader over the same capture, the same rule applied in slices, a place kept per request, and every limit in the
  manager (the owner of responsiveness), with the desk owning the evidence rules.

### 14.3 STOP supersedes an unapproved request

Order, each step a precondition of the next (`WorkbenchInterventionsV0.propose` and `#drive`):

1. The STOP is validated and admitted exactly as before (`offer`: connected, a run open, the capability admitted, no STOP in flight, no
   *prompt* approval waiting). If any of that fails, **nothing else is touched**.
2. The desk records the STOP's proposal. If that throws, the pending request is untouched (503 `not-recording`).
3. Only then is the pending steer or queue marked `superseded`, and its question aborted with the reason `superseded-by-stop`.
4. The STOP's drive awaits the superseded request's `done` promise: its approver has returned, its refusal is recorded. Only then does the
   STOP ask its own question, so **the terminal never holds two**. `cli/workbench.ts` adds a second, independent guard: questions are
   queued so one starts only after the previous one settled.
5. Whatever the superseded request's question answered (even the exact phrase, typed in the same instant) is **discarded**: after the await,
   a superseded request is settled as refused, never authorised. Nothing is recorded as an approval it was not.
6. The STOP needs its own approval: `APPROVE STOP <16 hex>`. The steer's phrase, typed into the STOP's question, **declines** it (the phrase
   carries its operation and digest). Then every gate the desk always checks runs at dispatch.

What is recorded. The cancelled request keeps its chain: proposal, then `intervention.refused` with reason `not-authorized` and the detail
*"superseded by a stop request before its approval was acted on"* (the existing schema; no new canonical reason). The page's view carries the
distinct reason `superseded-by-stop`, so a supersession reads differently from a withdrawal or a timeout, and the card stays in the
conversation. No authorization is recorded for it, and no request.

What it does not do. It does not touch a request that was **approved** and is waiting for Pi (that one keeps its slot-free state). It does
not supersede a **prompt** awaiting approval: a prompt needs an idle session and STOP needs an open run, so the two only meet if a run opens
while a prompt waits; STOP then stays unavailable, with that reason, until the prompt is withdrawn or declined. It does not make a STOP
automatic, and a cancellation is not undone if the STOP is then declined, expires or is refused because the run ended meanwhile.

Terminal behaviour. The cancelled question prints *"that request was cancelled, unapproved, because a stop was requested. It was not
sent."*, and the STOP's banner says which request it replaced. An abort rejects the question asynchronously, which is why the STOP waits for
the settlement rather than trusting the signal; a cancelled question also discards the half-typed line (a readline `ctrl+u`).

### 14.4 The evidence check

`POST intervention/check` now starts a scan and answers at once with the request's view (`consumption.status = "checking"`); the page reads the
view back while it runs. The scan:

- opens the capture's **index** (event metadata, no bodies) and reads bodies one at a time, verified, through the existing blob store;
- applies **the same rule as `endoFindConsumptionV0`** (a baseline from the last request before the delivery point, then the first request
  with one more occurrence of the message's keyed digest) in slices, and keeps its place per request, so a stopped check resumes. The
  baseline is the request just before the delivery point **in the snapshot being read**: if the capture has grown since, because its writes had
  not caught up at the first look, and a newer request now precedes that point, the baseline is read again and what was judged against the old
  one is judged again, so a message already in the history can never be recorded as consumed on a stale baseline. A body that was lost
  (unreadable, or over its limit) is **tried again first** at the start of the next check, in order, and the scan then goes on from where it
  had got to: a long capture is not read from the start each time because one body stays lost, and an earlier body that has become readable
  still wins if it shows the earliest increase. A request the capture **records late**, below the place the scan had reached (concurrent
  connections can finish out of exchange order), is not skipped for good: the scan remembers which exchanges it examined, and any other
  exchange from the delivery point on that appears in a later snapshot joins the same retry queue, so the earliest increase is found
  whatever order the capture was written in. Only exchanges from the delivery point on can be the answer: a body that failed while it was
  an earlier baseline, since replaced by a newer one, is forgotten, so it is neither retried as a finding nor held against the answer;
- is bounded: a slice reads at most 64 requests or about 1 MiB of bodies; a body over 32 MiB is not read; a check may use 256 MiB, 20 000
  requests and 10 s of the broker's clock; one check runs at a time per request, two at once overall (a third is refused as busy, nothing
  read); within 5 s of a finished check the same answer is returned and nothing is read; the capture index is not opened above 16 MiB of
  event log (the closing record has no such limit, below);
- yields to the event loop between slices (and before the first), so status, the transcript, a withdrawal and a STOP are served meanwhile;
- stops at the next slice when the session begins to close, and `dispose()` waits for it.

What it can say, and what each means:

| Status | Meaning |
| :--- | :--- |
| `observed` | The capture shows the message one more time. Final; `intervention.consumed` is recorded once, by the desk, here or at close |
| `not-observed` | The whole capture was read, every body, and none shows an increase (or there is no capture). Not proof of non-delivery beyond the capture |
| `incomplete` | The check could not finish: a limit was reached, a body could not be read or was over its limit, the capture could not be indexed, the session was closing. **Establishes nothing**, and in particular not that the model did not receive the message |
| `checking` | Under way; progress only |

`intervention.consumed` is written only when consumption is observed, only by the desk, and only once: every path that records it first
checks whether it is already recorded, and the scan, the explicit check and the closing `finish` all pass through that check. If the store is
closed when a finding is reached, the finding is reported incomplete, not recorded.

**Close time and offline verification are unchanged in meaning.** `finish()` still reads the whole capture, unbudgeted and synchronously (the
process is closing and there is nothing to keep responsive), through the same scan with no limits, so a long session's capture is still read
whole. The one difference: a body it cannot read is no longer silently skipped. It is recorded as `not-observed` with the reason
*"not established: N captured requests could not be inspected…"*. The canonical consumption schema is unchanged (three statuses). `scripts/verify-consumption.ts` and the steering
analysis call `endoFindConsumptionV0`, which is unchanged.

### 14.5 Measurements (one machine, indicative only)

On a real on-disk capture of 1 000 requests of about 100 kB (100 MB), with the 1 MiB slice limit: opening the index 33 ms; the scan 91 slices,
longest 8.9 ms, mean 2.5 ms, 225 ms in all; the previous whole-capture read of the same capture 250 ms in one block (before any comparison).
The capture's event log was 0.84 MB for those 1 000 request events, so the 16 MiB index limit is about 19 000 request events (a real
proxy also records response events, which this did not measure). Not measured: a single body near the 32 MiB limit, an index open near the
limit, and a slow disk. The tests assert structure (slice limits, interleaving through a controlled yield) rather than timings, plus one coarse
bound on the longest slice.

### 14.6 Remaining risks

- A pending **prompt** approval still blocks STOP (above).
- A superseded steer's text stays in `<root>/interventions/` (unchanged from §13: it is written before approval).
- A cancelled request is not restored if the STOP is then not approved.
- A body below 32 MiB is read whole in one slice; one such body is the longest the loop can be held, and it was not measured.
- A check that hits its work limit establishes nothing; a very large capture needs several checks (each resumes).
- The terminal's half-typed-line clearing is not exercised under the pseudo-terminal test.
- Real Pi: STOP preemption and the checks were exercised against the fake Pi and a real pseudo-terminal only; `npm run test:acceptance`
  (`--real-pi`) was not run.

How a session from any source (this broker, a recording, or one another host owns) is presented, and why a described capability is not an authorisation: [develop-session-surface.md](develop-session-surface.md).

## 15. Modes and bounded session control (DEVELOP-UX-002)

The full account (audit, threat model, specification, what is proven and what is not) is
[research/develop-ux/DEVELOP-UX-002.md](../research/develop-ux/DEVELOP-UX-002.md). This section is what an operator needs.

**Sections 2 to 14 describe Strict.** That mode still requires terminal approval for every request.

| Mode | Start | A prompt, steer, queue or stop is authorised by | In effect when |
| :-- | :-- | :-- | :-- |
| **Strict** | `endo develop --mode strict`, or `endo harness attach --control --workbench` | its phrase, typed on the terminal | always |
| **Everyday** | `endo develop` (the default request) | a session-control grant, for what it covers; otherwise the terminal | a `workspace` boundary is **observed as enforced** for the exact session and workspace. The guarded local-model profile is described below; otherwise authority stays Strict. |
| **Protected** | `endo develop --mode protected` | as Everyday | a stronger boundary is observed. Otherwise **nothing starts** |

The mode is chosen on the command line. No request from a page selects or raises it.

The guarded Everyday profile is opt-in through the existing model selection: `endo develop --root <store> --cwd <workspace> --provider relay --model Ornith-1.5-9B-Q8_0 --tools none`. It requires the pinned Pi 1.5.2 installation and an admitted standalone Git workspace on a supported Linux filesystem. It uses only the existing local loopback model endpoint, with at most one completion exchange per launch. The workspace is a read-only snapshot; tools, extensions, MCP, host Git inspection and attempt provenance are not available on this path. No credential route or Protected mode is enabled. See [DEVELOP-ISOLATE-003](../research/develop-isolate-003/README.md) for the verification and limits.

**What a session-control grant is.** One terminal act (the first pairing code of an Everyday launch whose boundary is enforced, or the
terminal command `control`) marks a pairing code as carrying control, and says what it grants. The page that types that code may then
send prompt, steer, queue and stop to this session without asking the terminal, for 30 minutes or 200 sends, in the launch directory.
Each such send is recorded as authorised by the grant, with the grant's id; the grant has its own two records.

**What ends it, for good.** Its time or its count; `revoke` on the terminal; *Give up session control* on the page; any new pairing
(so a reload, which loses the page's memory, ends it); another session or workspace; the boundary no longer observed. After that every
request waits for the terminal again. A new grant needs `control` on the terminal and its code typed into the page.

**What it never covers.** Sending an attempt's brief: `APPROVE ATTEMPT …` on the terminal, as before.

**What it is not.** A sandbox. A grant decides who may *send*; only the execution boundary limits what the agent then *does*. That is why
the grant is refused where no boundary is observed, and why this build, which builds none, never issues one outside tests.

**Terminal commands** at the `>` prompt: `pair` (a code that lets a page read and ask), `control` (a code that also grants session
control, or the reason it cannot), `revoke` (end session control now), `attempt <id>`.

**Typing less in Strict: `--confirm short`.** The terminal shows the request as before, then a four-character code made for that one
question. Typing the code, or the whole phrase, approves; anything else declines. The code is never sent to the page. It is recorded as
`terminal-code`, not as the phrase. A shorter answer is easier to give without reading: that is the cost, and why it is opt-in.

| Route (under `api/v0/workbench/`) | Change |
| :-- | :-- |
| `GET status` | gains `mode` (`requested`, `effective`, `reason`), `protection` (as observed) and `sessionControl`. Only the grant's holder is told its scope |
| `POST prompt/propose`, `POST intervention/propose` | accept an optional `nonce`: a repeated one returns the request already made. Any other added member refuses the request |
| `POST session-control/revoke {}` | the holder gives the grant up. No route issues, extends or widens one |
| request views | gain `authorizedBy`: `terminal` or `session-grant` |

### Inspecting tool reports

A tool row opens with Enter, Space or a click. For example, `bash · git status --short · completed` is labelled **Pi-reported**. The command is the argument on Pi’s execution-start event, not a reconstruction of the assistant’s tool-call block. A request with no such event has no row. “Completed” means Pi sent an end event with boolean `isError: false`; neither that nor a displayed output line verifies an OS process, an exit code, or a correct result. An end without a boolean outcome says so.

The attachment’s private live callback projects fields *before* the grant-gated transcript response. The canonical mapper still records keyed comparison digests, never the projected text. The adapter assigns an occurrence before pagination. The client folds a later report into that occurrence without moving the first row; an end without its start cannot reconstruct arguments. Missing or malformed IDs do not correlate. The page clears its transcript after known grant loss or reported disconnection, not merely a network error. See [private activity](private-activity.md) for correlation limits, stale replies and compatibility.

| Tool | Start fields | End fields |
| --- | --- | --- |
| bash | Exact common commands from a fixed vocabulary; directory and timeout only if supplied. Shell literals, compound commands and private paths are withheld. | A bounded single text block only for a fixed diagnostic or short-status lines made of admitted filenames. Other output and errors are withheld. |
| read | Admitted path; numeric offset and limit when supplied. | File contents are withheld. |
| edit / write | Admitted path; number of entries observed in an edit list, never replacement text or a write body. | Results and diffs are withheld. |
| Other | Name; arguments withheld when present. | Result contents withheld. |

Exit code is shown only for a safe integer in `result.details.exitCode`. No parsing shell output or inferring zero. A missing field is unavailable; a present value outside the projection is withheld. The public path vocabulary in `live-tool-fields.ts` is deliberately small: most real project filenames and commands will not be shown. The projection does not try to recognise every kind of secret. Accepted tool identifiers and numeric metadata are runtime assertions, not a confidentiality boundary against a malicious provider encoding data in permitted values. Model-provided messages and reasoning have their own unchanged rules.

At most three fields per boundary event. The largest is 512 UTF-8 bytes of ASCII output; validate the entire input first, withhold over 65,536 input characters rather than inspecting an unbounded result. Projected tool items count toward the existing transcript and page budgets. No argument or result object is retained. This does not alter Pi’s own session files or a separately configured recording proxy.


## 16. Density (DEVELOP-UI-DENSITY-001)

A refinement of the live workbench'\''s layout, not a redesign: no route, record, request, grant, approval or read changed, and no file
outside `studio-ui/`, `tests/`, `docs/` and `research/` was touched.

- **The head of the work** is the tabs line and one `session-head`: the run line (session, its state, STOP last) and the worktree line
  (project and task, repository, branch, per-area counts, its own currency mark and **Refresh**). They are two elements, side by side behind
  a hairline where the column is wide enough and one under the other where it is not; below 1024 px the wrapper is `display: contents`
  so the run line is still the sticky child of the column. The times of the last reads (status, browser clock; worktree, broker clock)
  and the short commit moved to Context. A stale or unconfirmed worktree keeps its chip and its dashed amber rule; an unreachable broker
  keeps its words in the run line.
- **STOP** is one graphite control in both appearances: `#1d2027` ground, `#8b8880` border, `#d4d0c6` text (10.6:1), a 7 px stop
  mark, a restrained hover and press, the page'\''s 2 px ivory focus ring. Field'\''s filled near-white pill (`#efebe3`, relative luminance
  0.83) is gone. Wording, disabled and unavailable states, `aria-describedby` and the stop path are unchanged.
- **The composer** is the field (two lines, growing with what is typed up to 14 em) over one row: the modes, the hint (two lines; whole
  while the composer has focus; still the field'\''s description) and the request button. The legend "Send as" is now read by assistive
  technology (it was `display: none`).
- **Context** opens with **Worktree**: the path, HEAD, the time of the read, the basis, and one line per comparison (staged HEAD → index,
  unstaged index → working tree, untracked not in Git; conflicted only above zero), never a total. The change list is one line a file
  (the name first, its folder cut to what is left, whole in the title), and the chosen file is named under it with its comparison. Its
  **Show in Changes** only switches the view, as the tab does.
- **Hide context** (Instrument, 1024 px and wider) closes the Context column from the end of the conversation'\''s header, so focus is never
  left in a column that is no longer drawn. It is the same memory-only state as Field'\''s dock. The column stays mounted: what was chosen
  and opened in it is there when it comes back, its scroll position is restored, and nothing is read again. With a rail the column'\''s
  width goes to the conversation; where the sessions are a drawer (1024–1359 px) the course is the right column'\''s only content and stays.
  Below 1024 px Context is its own stage and the control is not drawn.

Measured in headless Chromium on the synthetic fixtures (`tests/endo-studio-density-shots.test.ts`), Instrument, a run open:

| Viewport | Head above the conversation | Composer and mode line below it | Conversation scroller |
| :-- | :-- | :-- | :-- |
| 1440×900, before | 137 px | 153 px | 765×533 |
| 1440×900, after | 112 px | 136 px | 765×575; 1112×605 with Context hidden |
| 1366×768, before | 137 px | 153 px | 722×401 |
| 1366×768, after | 112 px | 136 px | 722×443; 1051×443 with Context hidden |
