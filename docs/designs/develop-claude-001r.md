# DEVELOP-CLAUDE-001R: Claude Code acceptance report

**Verdict: PARTIAL ACCEPTANCE.** The installed Claude Code attaches, stays isolated and fails truthfully. Everything that
needs Claude to answer is **BLOCKED**: Claude Code was signed out on this machine, so no live prompt was sent.

| | |
| --- | --- |
| Date | 2026-12-15 |
| Branch and base | `feat/develop-claude-001r` from `8a819f3b5b` |
| Code under test | `7384e433c6` |
| Decision | Retain ACP-first with targeted extensions ([protocol and reasons](develop-claude-001r-protocol.md), committed before any change or run) |
| Inference used | **0 of 8 turns** |
| Operator guide | [Attach Claude Code](../attach-claude-code.md) |

Terms used for evidence: **Documented** (the vendor says so), **Source** (read in the pinned source), **Observed** (seen
from the genuine runtime here), **Tested** (a deterministic test against the fake agent), **Admitted** (Endophasia offers
it). A synthetic result is never counted as a Claude result.

## 1. What ran

| Item | Identity |
| --- | --- |
| Claude Code | 2.1.347, operator's installation, SHA-256 `4e4eea994ca6eb684ac161b897e1871aa286d900b57cd7a0a813c96cdc394fb9`, matches Anthropic's manifest |
| Bridge | `claude-agent-acp` 0.117.1 (Linux x64 release), commit `b8e62260816aa7dcc0840cc4b2cd2dedc758bb78`, SHA-256 `c09678c36bb4417f9777c23f377066bcf06f04f8676c745d3878a33e97046523`. No build attestation is published, so the link between commit and binary is the release page's word |
| Agent SDK in the bridge | `@anthropic-ai/claude-agent-sdk` 0.3.341 (Source) |
| ACP SDK | 2.14.0 in the bridge, 1.7.0 in Endophasia; protocol **1** negotiated (Observed) |
| Host | Arch Linux 7.3.8, Node 26.15.0, system Chromium |
| Authentication | Signed out: `loggedIn` false, method `none`, provider `firstParty`. Checked again before every step that could have used it; only those fields and the plan type were read |
| Model and effort | Selected `sonnet` and `low` through workspace settings; the bridge reported the same two values (Observed). **Which model would answer is not established** |
| Native permission mode | `auto` unless configured; `default` (Manual) when the workspace asks for it (Observed) |

Capabilities the bridge advertises are claims until used: image prompts, session list, load, resume, fork and delete, MCP
over HTTP and SSE, quota, account status and steering. None of these is admitted.

**Account conditions.** Anthropic's legal page was read on 2026-12-15. It directs developers of products to API keys, and
bars collecting or intermediating subscription credentials. It also says an end user may sign in to the unmodified Claude
Code binary with their own subscription. This integration does only the second: Endophasia never sees a credential. That is
our reading, not legal advice, and it would need a new look if Endophasia ever hosted Claude Code for other people.

## 2. Acceptance matrix

| Criterion | Standing | Basis |
| --- | --- | --- |
| C01 session | **PASS**, offline | Genuine runtime: process launched, protocol 1, separate session and attachment identities, registered project, capabilities read. Everyday sent a prompt without a terminal phrase; Strict refused one without it |
| C02 conversation and recall | **BLOCKED** | Needs sign-in |
| C03 read, write, command | **BLOCKED** | Needs sign-in |
| C03 permission, deny | **BLOCKED** | Needs sign-in. Synthetic path Tested |
| C03 permission, allow once | **NOT ESTABLISHED** | Never triggered, and reserved for a person |
| C04 cancel and recover | **BLOCKED** | Needs sign-in. Synthetic path Tested. Studio Stop correctly unavailable (Observed) |
| C05 resources | **BLOCKED** | Before any turn, usage read as absent rather than zero (Observed) |
| D01 Studio in Chromium | **PARTIAL** | Genuine runtime: pairing, model, mode, reasons for unavailable controls, refused prompt, no console error. Streaming, tools, permission notice and usage: synthetic only |
| D02 coexistence | **PASS** | Genuine Claude Code beside two **synthetic** peers (a Pi and an ACP agent): separate processes and transcripts. After Claude left, the ACP peer answered a new prompt and the Pi peer was still attached |
| D03 durability | **PARTIAL** | The prompt text is absent from the durable store. Answers, paths and file content could not be checked |

Signed-out prompts were sent only with the agent in a network namespace that had no route out. Claude Code refused each
one before any inference (`-32000`).

| Resource | Standing |
| --- | --- |
| Selected model, effort | Observed |
| Concrete model that answered | Unavailable; on the wire only as a vendor `_meta` field |
| Tokens per turn, cumulative tokens | Unavailable; the ACP field was withdrawn upstream on 2026-12-14 and its replacement is unstable |
| Context used, cost estimate | Admitted, never observed from Claude |
| Plan windows | Unavailable; offered by the bridge, not requested |
| Actual billing | Unavailable. An estimate is not a bill |

## 3. Defects found and fixed

All are in Endophasia's generic handling, so each fix helps every ACP agent. Every one has a regression test that failed
first for the stated reason.

| Defect | Consequence | Now |
| --- | --- | --- |
| A permission request the agent had withdrawn stayed answerable | **An "allow" could be sent and recorded for a request that no longer existed** | The prompt ends, the answer is `cancelled`, and the record says the agent withdrew it. A lost connection is not recorded as a withdrawal |
| Studio kept showing "connected · run active" after an attachment had closed (Pi and Codex too) | A dead session looked live indefinitely | Shown as unknown, with the last reported state named as such |
| Studio said "Accepted by the runtime" once a prompt was written | ACP has no such reply, and the claim stood even when Claude had refused | "Sent to the agent" |
| A model name such as `claude-sonnet-4-6[1m]` was rejected | A valid model read as unknown | Accepted; unsafe values are still refused |
| The terminal did not name the agent's permission mode or effort | An operator could expect to be asked while Claude decided alone | Both are named, with a line on who owns the mode |
| A sign-in refusal was a bare error | No way to tell what to do | The terminal says what the code means and where to sign in |
| Reasons read "aCP v1 exposes…" | Cosmetic | Fixed |

## 4. What is lost on the way, and the smallest fix

| Claude Code capability | Bridge, ACP v1 | Bridge, ACP v2 | Endophasia | Smallest defensible step |
| --- | --- | --- | --- | --- |
| Conversation, reasoning summaries | Source | Source | Admitted, Tested | Run the live turns |
| Tool lifecycle | Source | Source | Admitted, Tested. Raw input and output withheld on purpose | Run the live turns |
| Permission requests | Source | Source, typed subject | Admitted: terminal, once only | None. "Always allow" stays withheld |
| Permission mode, effort, model | Observed, changeable | Source | Read only | Generic ACP: an operator-approved setting change |
| Interruption | Source, no target or receipt | Source, idle state after cancel | Terminal cancel admitted; Stop unsupported | Upstream contribution: forward Claude's interrupt receipt, which the bridge already uses internally. Until then Stop stays unavailable |
| Subagents | Source: plain tool calls unless the client opts in | Source: child sessions | Not established as subagents | Generic ACP: SDK upgrade, then read-only child sessions |
| Causal order | Arrival order only | Child ids help | Arrival order | Same as subagents. No order between concurrent children should be inferred |
| Compaction | Source: shown as a tool call unless the client opts in | Source | Shown as a tool call | Generic ACP, with the SDK upgrade |
| Session branching | Advertised | Source, with cursors | Unsupported | Hold for a designed experiment; a fork copies the conversation, **not** the files |
| Resume and reattachment | Advertised | Source, marks replay | Unsupported | Generic ACP, once replayed and live text can be told apart |
| Checkpoints and rewind | Source: one vendor's client only | Same | Unavailable | None. Rewind misses shell and subagent edits; Git is the stronger record |
| Hooks | Raw vendor messages only | Same | Unavailable | None now |
| Context and cost estimate | Source | Source | Admitted, Tested | Run the live turns |
| Tokens per call | Unstable | Unstable | Unavailable | Wait for ACP `token_usage` to stabilise |
| Plan windows | Unstable `quota/status` | Same | Unavailable | Later, read-only and account-scoped |

Nothing here needs a native Claude adapter today. Reconsider if live turns show a loss that ACP cannot carry and that an
experiment depends on.

## 5. Verification

| Check | Result |
| --- | --- |
| Full suite with Chromium required, at `7384e433c6` | 357 files and 8,491 tests passed, 0 failed; 15 files and 221 tests skipped |
| Typecheck, lint | Clean |
| Built Studio and CLI with the genuine bridge, offline | 2 Studio runs and 1 Strict terminal run complete, 0 browser console errors, agent exit 0, no agent process left |

Negative controls: an unsafe model value is still rejected; a permission request cut off by a lost connection is not called
withdrawn; a Strict prompt with the wrong phrase is refused; a sibling stays connected when its neighbour closes.

The run scripts and raw captures stay in the operator's private research directory. The live script refuses to start unless
Claude Code reports a subscription sign-in with no API key, checks both hashes, and stops at eight turns in total.

## 6. Limits

- No statement here covers the quality, speed, cost or behaviour of a Claude reply.
- Process cleanup is reported as *unverified* on this host: the process group ended, containment was not proven.
- The bridge releases about weekly. These results hold for the two hashes in section 1 only.

## 7. To finish

1. The operator signs in with `claude auth login --claudeai`.
2. Run the seven planned turns. If usage credits or an API key are in play, the run stops before the first.
3. A person answers one native request with `ALLOW ONCE`.

## 8. Beyond this assignment

Opinions, not requirements, and nothing here was built.

- **Subagents** are the most valuable thing Claude Code could add to Endophasia as an instrument. They fit the observation
  model as child sessions with a *reported* parent, never as Coordinator assignments: Claude delegated the work, not the
  operator.
- **Branching** would suit EVOLVE if a branch meant a conversation fork *and* a Git worktree made together. Either one alone
  gives a comparison with a hidden difference.
- **Resources** would serve a model-agnostic Coordinator better as separate facts (selected model, answering model, context,
  estimate, allowance), each with a source and an age, than as one "usage" number.
- **Unnecessary restriction:** a prompt can only be sent when the agent is idle. That is right for ACP v1 and wrong as a
  general rule, since Claude Code accepts queued and steering messages. It should stay a property of the protocol.
- **From first principles** I would keep the split between observing and controlling and the single terminal authority. I
  would change one thing: give every displayed fact an expiry. Two of the defects above were old facts shown as current.
