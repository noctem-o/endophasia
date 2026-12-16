# DEVELOP-CLAUDE-001R: integration decision and acceptance protocol

Written and committed on 2026-12-15, before any production change and before any live inference. The results are in
[develop-claude-001r.md](develop-claude-001r.md). If the protocol turns out to be wrong it is amended in a later commit
that says so; this version stays in history.

## 1. Baseline

| Item | Value |
| --- | --- |
| Endophasia | `8a819f3b5b` (`origin/main`, merge of #221), branch `feat/develop-claude-001r` |
| Endophasia's ACP SDK | `@agentclientprotocol/sdk` 1.7.0, bundled |
| Bridge | `claude-agent-acp` 0.117.1, tag commit `b8e62260816aa7dcc0840cc4b2cd2dedc758bb78` |
| Agent SDK inside the bridge | `@anthropic-ai/claude-agent-sdk` 0.3.341 |
| Claude Code | 2.1.347, the operator's own installation, unmodified |
| Predecessor | ENDO-81 (DEVELOP-CLAUDE-001): baseline `09aa47ee86`, bridge 0.116.0, Claude Code 2.1.335, offline only, **zero prompts**, BLOCKED on usage |

ENDO-81's claims were checked against its retained evidence and hold. Both runtime versions have moved since, so nothing
it measured is reused as a result here.

## 2. Four ways to attach Claude Code

| | 1. Bridge, ACP v1 | 2. Bridge, ACP v2 | 3. Agent SDK directly | 4. CLI `stream-json` directly |
| --- | --- | --- | --- | --- |
| Native semantic fidelity | Good for conversation, tools, permissions, mode and effort. Loses the detail listed in section 3 | Better: background work, child sessions, replay markers | Highest | High on the way out; control messages are only documented through the SDK |
| Lifecycle and reliability | One prompt, one terminal response. Cancellation has no target and no receipt | A prompt no longer owns its turn, so every Endophasia lifecycle rule needs re-deriving | Interrupt receipt (`interrupt_receipt_v1`) and result messages | As 3, with the process protocol reimplemented here |
| Fit with Endophasia | The admitted adapter runs unmodified against the genuine bridge (observed offline) | A study adapter exists and is not admitted | New adapter, new store mapping, new Studio projection | As 3 |
| Authority and permissions | One boundary: native requests reach the terminal, nowhere else | The same boundary with a different request shape | A second permission and session owner (`canUseTool`, hooks, settings) | Permission answers need an MCP tool or the SDK's host protocol |
| Observational completeness | Partial, and the gaps can be named | Better, still partial | Highest | High |
| Subscription sign-in | Claude Code's own login; nothing passes through Endophasia | Same | Same binary, but Endophasia would become an SDK product, for which Anthropic directs developers to API keys | Claude Code's own login; `--bare` refuses the subscription |
| Dependency and upkeep | None added. The bridge releases about weekly, and tracks SDK releases for us | None added | A pre-1.0 runtime dependency under Anthropic's terms, released almost daily | None added, but the protocol tracking becomes ours |
| Protocol stability | Stable | Preview since 2026-11-20 | Pre-1.0; the usage call is named `usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET` | Flags documented, control protocol not |
| Research potential | Comparable across harnesses | Highest comparable option once frozen | Highest for Claude alone | As 3 |

## 3. What the v1 translation keeps and loses

Read from the bridge's source at the pinned commit, the ACP specification on 2026-12-15, and the published types of Agent
SDK 0.3.341. "Survives" here is a statement about source and specification, not about a live run.

| Native information | On the ACP v1 wire | In Endophasia |
| --- | --- | --- |
| Messages, reasoning summaries, tool lifecycle | Stable updates | Admitted |
| Permission request | `session/request_permission` | Admitted, terminal only, one-shot only |
| Permission request **withdrawn by Claude** | `$/cancel_request`, stable | **Ignored: the terminal prompt stays answerable** |
| Permission mode, effort, model selection | `configOptions`, `modes`, stable | Parsed; **shown in Studio, missing from the terminal banner**; **a model value such as `claude-sonnet-4-6[1m]` is rejected** |
| Concrete model that answered | `_meta["_claude/model"]` on `usage_update`, vendor-specific | Not read |
| Context used and size, cumulative cost estimate | `usage_update`, stable | Admitted |
| Tokens per turn | `PromptResponse.usage`, unstable, **removed from ACP's unstable schema on 2026-12-14** in favour of per-call `token_usage` | Not read (existing loss rule `usage.ledger`) |
| Plan windows and resets | `quota/status`, `quota/status_update`, unstable | Not requested; notification ignored |
| Authentication state and account identity | `auth/status_update` | Not read. It can carry an email address, so that is the right default |
| Subagent identity | Child sessions, only for a client that opts in. Stable in the current v1 schema, unstable in the pinned SDK 1.7.0 | Ordinary tool calls |
| Interrupt receipt | Not forwarded | Cancellation is recorded as requested, then as what the agent reported |
| Checkpoints and rewind | Only for the JetBrains client (`air`) | Absent |
| Hook events | Only as raw SDK messages through a vendor option | Absent |
| Quota and sign-in refusals | Distinct codes (`-32003`, `-32000`); a 403 is a refusal, not a sign-out (since 0.117.1) | Code kept, meaning not explained |

`SDKUsageReport` itself is the answer to Claude Code's `/usage` command, exported by the SDK since 0.3.273 and marked
experimental. The bridge does not forward it. It serves the same figures through `quota/status`, from the SDK's
experimental usage call and Claude's own rate-limit events.

## 4. Decision

**RETAIN ACP-FIRST WITH TARGETED EXTENSIONS.**

The genuine bridge and Claude Code attach to the unmodified generic adapter today. The gaps worth closing now are in
Endophasia's own handling of *stable* ACP v1 messages, so closing them helps every ACP agent and adds no second session or
authority model. A direct SDK adapter would recover more, and would also make Endophasia the owner of a second permission
path, a fast-moving proprietary dependency and a product relationship Anthropic's terms treat differently. Nothing found
so far needs that.

Targeted changes, each requiring a failing regression test first:

1. **Withdrawn permission requests.** Honour `$/cancel_request` for `session/request_permission`: end the terminal prompt,
   answer `cancelled`, and never record an approval for a request the agent no longer holds.
2. **Model values with a context suffix.** Accept the characters providers use in identifiers, so that a valid model is
   not reported as unknown.
3. **Native mode and effort at the terminal.** Claude Code starts in mode `auto` by default, in which it settles
   permissions itself. The operator must see that where permissions are answered.
4. **Authentication refusals.** Say what `-32000` means when a prompt is refused.

Considered and **not** done:

- Per-turn tokens: the field was withdrawn upstream the day before this was written. Wait for `token_usage`.
- Quota and account state: unstable, account-wide rather than per-session, and partly personal.
- Subagents as child sessions: stable upstream, but needs an ACP SDK upgrade and a decision about representing parentage.
- ACP v2: stays experimental.

None of the four changes widens the assignment, so no operator stop is required at this gate.

## 5. Conditions before any live turn

All must hold. If any cannot be established, no prompt is sent and the live criteria are BLOCKED.

| | Condition | How it is established |
| --- | --- | --- |
| G1 | Claude Code is signed in with a subscription | `claude auth status --json`, reading only `loggedIn`, `authMethod`, `apiProvider`, `subscriptionType` and `apiKeySource` |
| G2 | No API billing path | `apiProvider` is `firstParty`, `apiKeySource` is empty, no `apiKeyHelper` in settings, and the child receives only `PATH`, `HOME`, `CLAUDE_CODE_EXECUTABLE` and `CLAUDE_AGENT_ACP_PROTOCOL` |
| G3 | Usage credits are not paying | The bridge's `quota/status` shows no pool in overage, asked without inference |
| G4 | Binaries are the recorded ones | SHA-256 checked immediately before launch |
| G5 | The workspace is disposable | Synthetic files only, created for the run. Local settings select manual permissions and a modest model and effort, and turn off hooks, connectors and automatic memory for that folder only |

Signing in is the operator's act, in their own terminal. Nothing here reads, copies or stores a credential.

## 6. Turns

At most eight prompts reach inference. Seven are planned and one is spare. No prompt is retried to turn a failure into a pass.

| Turn | Session | Prompt, in substance | Criteria |
| --- | --- | --- | --- |
| T1 | Everyday, from Studio | Remember a synthetic word and answer with a short paragraph | C01, C02, C05 |
| T2 | same | Read `notes.txt`; say what it contains and the word from T1 | C02, C03 |
| T3 | same | Create `result.txt`, then run `wc -l notes.txt` (both pre-allowed by workspace rules) | C03 |
| T4 | same | Run one command that no rule covers. The terminal answer is **deny** | C03 |
| T5 | same | A long answer, cancelled from the terminal while it streams | C04 |
| T6 | same | Repeat the word from T1 | C04 |
| T7 | Strict, from the terminal, through a local recorder of the raw protocol | One short answer, approved by phrase | C01, C05 |

ALLOW ONCE is left to the operator: an agent that approves its own sibling's permission request would be exercising the
authority this boundary exists to keep with a person.

## 7. Criteria

A criterion is **PASS** only if every listed observation was made in this run; **FAIL** if one was contradicted;
**BLOCKED** if a precondition prevented it; **NOT ESTABLISHED** if the run went ahead and the event did not occur.

| | PASS requires |
| --- | --- |
| C01 session | Process launched, protocol 1 negotiated, session identity and attachment distinct, project associated, capabilities read. Everyday sends without a terminal phrase; Strict refuses without one |
| C02 conversation | More than one increment before settlement; parts attributed to the assistant; T2 and T6 recall T1; one settlement per turn. Reasoning text is reported only if received, and is called a summary |
| C03 tools | For read, write and command: a start and a terminal state under one correlation id, and the file system agrees |
| C03 permission, deny | The request appears at the terminal, the page offers no answer to it, `deny` is delivered, and the command's effect is absent |
| C03 permission, allow once | A person answers ALLOW ONCE. Otherwise NOT ESTABLISHED |
| C04 cancel | Only the open turn ends; requested and observed states are recorded separately; no duplicate turn or tool; a sibling attachment is undisturbed; T6 succeeds. Studio Stop stays unavailable |
| C05 resources | Each of these gets its own line and standing: selected model, concrete model, effort, tokens per turn, cumulative tokens, context, cost estimate, plan windows, actual billing. A missing value reads as unavailable, not zero |
| D01 Studio | The built page in real Chromium: pairing, presentation, streaming, tools, permission notice, usage, reasons for unavailable controls, no console error |
| D02 coexistence | Claude beside two synthetic peers, labelled synthetic: separate processes, pairing and transcripts; disconnect of one leaves the others usable |
| D03 durability | No prompt, answer, path or file content in the durable store; the live transcript is gone after disconnect |

## 8. Evidence

Raw captures stay in the operator's local research directory, mode 0700, and are never committed: a signed-in
`auth/status_update` can name the account. The report carries hashes, counts, standings and sanitised excerpts.
