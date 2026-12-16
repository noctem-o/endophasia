# DEVELOP-CLAUDE-001R: Claude Code acceptance report

**Verdict: AUDITED, with the three findings due in this pull request fixed** (section 4). Claude Code works through
Endophasia on a subscription sign-in: it converses, remembers, uses its tools, asks for permission and obeys both answers, is
cancelled and recovers. Every criterion passed in eight live turns. Section 7 says what that does not show.

| | |
| --- | --- |
| Date | 2026-12-15 |
| Branch and base | `feat/develop-claude-001r` from `8a819f3b5b` |
| Code under test | `7384e433c6` for T1 to T6, `49c3ad8859` for T7 and T8. Two naming fixes, `c5ae616984` and `4c91179f2d`, came after them, then the audit fixes, up to `f76a04fe53` |
| Decision | Retain ACP-first with targeted extensions ([protocol and reasons](develop-claude-001r-protocol.md), committed before any change or run) |
| Inference used | **8 of 8 turns** |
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
| Authentication | Subscription sign-in made by the operator with Claude Code itself: method `claude.ai`, provider `firstParty`, no API key. Paid extra usage was reported unavailable before the first turn. Only those fields, the plan type and the plan windows were read |
| Model and effort | Selected `sonnet` and `low` through workspace settings; the bridge reported the same two values. `claude-sonnet-5-5` answered every turn. The first turn of each session also made a small `claude-haiku-5-5` call. Both names were read from the private recording, **not** through Endophasia |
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
| C01 session | **PASS** | Genuine runtime: process launched, protocol 1, separate session and attachment identities, registered project, capabilities read. Everyday sent a prompt without a terminal phrase; Strict refused one without it |
| C02 conversation and recall | **PASS** | T1 arrived in 49 pieces before it settled, as one message. T2 and T6 recalled the word given in T1 |
| C03 read, write, command | **PASS** | T2 read the file. T3 created `result.txt` with the exact line and ran `wc -l`, answering 3. Each call had one identity, a start and a completion. Claude wrote the file with a shell command, so its file-writing tool was not exercised |
| C03 permission, deny | **PASS** | T4: Claude asked, the terminal refused once, the tool ended as failed, the file was never created, and Claude said so |
| C03 permission, allow once | **PASS** | T8: Claude asked to run `touch allowed.txt`. The operator typed `ALLOW ONCE` in the terminal 28 minutes later. The command ran once, the file appeared only then, and the notice left the page |
| C04 cancel and recover | **PASS** | T5 was cancelled from the terminal in mid-answer; Claude reported `cancelled`, nothing arrived afterwards, and the partial text was marked as incomplete. T6 then worked in the same session. Studio Stop stayed unavailable |
| C05 resources | **PASS**, with stated gaps | Absent rather than zero before the first turn; context used and a cost estimate after each. What is unavailable is listed below |
| D01 Studio in Chromium | **PASS** | Genuine runtime: streaming, tool states, cancelled text, unavailable controls with reasons, a permission notice with no button to approve it, and context and cost with their source and time. Values Claude did not give read "not reported". No console error |
| D02 coexistence | **PASS** | Genuine Claude Code beside two **synthetic** peers (a Pi and an ACP agent): separate processes and transcripts, and Claude's text never appeared under a peer. After Claude left, the ACP peer answered a new prompt and the Pi peer was still attached |
| D03 durability | **PASS** | Prompts, answers, file names, commands and file content were searched for in the durable store after T6: none found |

T7 repeated one turn in Strict: a wrong phrase sent nothing to Claude, and the right phrase sent exactly one prompt.

No turn was repeated to improve a result. Claude sent no reasoning text in any turn, so how its reasoning would be shown is
**NOT ESTABLISHED**.

| Resource | Standing |
| --- | --- |
| Selected model, effort | Observed |
| Concrete model that answered | Unavailable in Endophasia; on the wire only as a vendor `_meta` field |
| Tokens per turn, cumulative tokens | Unavailable in Endophasia; sent on the wire, but the ACP field was withdrawn upstream on 2026-12-14 and its replacement is unstable. **The cancelled turn reported zero tokens there although a vendor field beside it counted 32,055**, so reading that field would have shown a false zero |
| Context used, cost estimate | Observed. The estimate is cumulative for the session (USD 0.16 over T1 to T6), in API prices |
| Plan windows | Unavailable in Endophasia; offered by the bridge, not requested by it |
| Actual billing | Unavailable. An estimate is not a bill |

## 3. Defects found and fixed

All are in Endophasia's generic handling, so each fix helps every ACP agent. Every one has a regression test that failed
first for the stated reason.

| Defect | Consequence | Now |
| --- | --- | --- |
| A permission request the agent had withdrawn stayed answerable | **An "allow" could be sent and recorded for a request that no longer existed** | The prompt ends, the answer is `cancelled`, and the record says the agent withdrew it. A lost connection is not recorded as a withdrawal |
| Studio kept showing "connected · run active" after an attachment had closed (Pi and Codex too) | A dead session looked live indefinitely | Shown as closed (first as unknown, see section 4) |
| Studio said "Accepted by the runtime" once a prompt was written | ACP has no such reply, and the claim stood even when Claude had refused | "Sent to the agent" |
| A model name such as `claude-sonnet-4-6[1m]` was rejected | A valid model read as unknown | Accepted; unsafe values are still refused |
| The terminal did not name the agent's permission mode or effort | An operator could expect to be asked while Claude decided alone | Both are named, with a line on who owns the mode |
| A sign-in refusal was a bare error | No way to tell what to do | The terminal says what the code means and where to sign in |
| Studio kept a closed session's whole conversation on the page (**found live**) | It broke the page's own promise that live text is cleared when the session ends | Cleared when the attachment closes. A session that is only unreachable keeps its text |
| The permission notice said "Codex decides", the terminal said "Pi runs as your account", and the page spoke of "Pi's launch directory" (**found live**) | The wrong agent was named, twice at the moment of decision | "You decide in the attached terminal", "The agent runs as your account", "the launch directory" |
| Reasons read "aCP v1 exposes…" | Cosmetic | Fixed |

## 4. Independent audit

DEVELOP-CLAUDE-AUDIT-001 was made by another model at `c50e0c903b`, at the operator's request. It asked for three fixes in this
pull request. Each was reproduced with a failing test before it was changed.

| Finding | What was wrong | Now |
| --- | --- | --- |
| F-222-1, blocking | When a Pi or Codex attachment closed, the text of a steer or queue stayed on the page, beside the words that say it is cleared | Closing is final and drops everything private: messages, steer and queue text, the unsent draft, requests, and tool summaries. A broker that only cannot be reached still keeps its text |
| F-222-2 | Two open permission requests under one JSON-RPC ID could not be told apart. One approval could answer both, and a withdrawal reached only the newer | Both are cancelled and the second is never shown. The terminal and the record say why. The ID may be used again once its request was answered |
| F-222-4 | A closed attachment was described as a broker that did not answer | Every place says closed, and nothing is offered. It does not say that the session ended, because typing `unjoin` at the terminal closes an attachment too |

F-222-2 needed more than the audit proposed. A request for *any* method under the same ID hides the first one from a
withdrawal, so IDs are tracked on the stream and not only among permission requests.

These fixes were tested against synthetic agents only. The audit's other findings are in section 8.

## 5. What is lost on the way, and the smallest fix

| Claude Code capability | Bridge, ACP v1 | Bridge, ACP v2 | Endophasia | Smallest defensible step |
| --- | --- | --- | --- | --- |
| Conversation, reasoning summaries | Observed; no reasoning was sent | Source | Conversation Observed. Reasoning Tested only | None |
| Tool lifecycle | Observed | Source | Observed. Raw input and output withheld on purpose | None |
| Permission requests | Observed | Source, typed subject | Request, refusal and one-time allow Observed: terminal only | None. "Always allow" stays withheld |
| Permission mode, effort, model | Observed, changeable | Source | Read only | Generic ACP: an operator-approved setting change |
| Interruption | Cancel Observed; no target or receipt | Source, idle state after cancel | Terminal cancel Observed; Stop unsupported | Upstream contribution: forward Claude's interrupt receipt, which the bridge already uses internally. Until then Stop stays unavailable |
| Subagents | Source: plain tool calls unless the client opts in | Source: child sessions | Not established as subagents | Generic ACP: SDK upgrade, then read-only child sessions |
| Causal order | Arrival order only | Child ids help | Arrival order | Same as subagents. No order between concurrent children should be inferred |
| Compaction | Source: shown as a tool call unless the client opts in | Source | Shown as a tool call | Generic ACP, with the SDK upgrade |
| Session branching | Advertised | Source, with cursors | Unsupported | Hold for a designed experiment; a fork copies the conversation, **not** the files |
| Resume and reattachment | Advertised | Source, marks replay | Unsupported | Generic ACP, once replayed and live text can be told apart |
| Checkpoints and rewind | Source: one vendor's client only | Same | Unavailable | None. Rewind misses shell and subagent edits; Git is the stronger record |
| Hooks | Raw vendor messages only | Same | Unavailable | None now |
| Context and cost estimate | Observed | Source | Observed | None |
| Tokens per call | Observed, unstable, wrong for a cancelled turn | Unstable | Unavailable | Wait for ACP `token_usage` to stabilise |
| Plan windows | Unstable `quota/status` | Same | Unavailable | Later, read-only and account-scoped |

Nothing here needs a native Claude adapter today. The live turns showed no loss that
ACP cannot carry and that an experiment depends on.

## 6. Verification

| Check | Result |
| --- | --- |
| Full suite with Chromium required, at `7384e433c6` | Clean: 8,491 tests passed, 221 skipped |
| The same at `4c91179f2d`, the code that was audited | **Not clean:** 8,489 passed, 3 failed, 221 skipped. All 3 are A/A operator tests |
| Were those failures from this branch? | No. The A/A scan stopped when any process on the host ended while `/proc` was being listed. `main` had the same fault, and #223 fixed it there |
| The same at `f76a04fe53`, with the audit fixes and `main` merged in: the final code | Clean: 8,507 tests passed, none failed, 221 skipped |
| Typecheck, lint | Clean |
| Built Studio and CLI with the genuine bridge | Offline: 2 Studio runs and 1 Strict run. Live: T1 to T6 and T8 in Studio, T7 in Strict. No browser console error, agent exit 0 |

Negative controls: an unsafe model value is still rejected; a permission request cut off by a lost connection is not called
withdrawn; a Strict prompt with the wrong phrase is refused; a sibling stays connected when its neighbour closes; an
unreachable attachment keeps its text and is not called closed; a request ID may be used again once its request was answered.

The run scripts and raw captures stay in the operator's private research directory. The live script refuses to start unless
Claude Code reports a subscription sign-in with no API key, checks both hashes, and stops at eight turns in total.

## 7. Limits

- Eight short turns show that the path works. They say nothing about the quality, speed or reliability of Claude's replies.
- The defects found live, and those found by the audit, are fixed and tested against synthetic agents. They were not checked
  again with Claude, because the eight turns were spent.
- Process cleanup is reported as *unverified* on this host: the process group ended, containment was not proven.
- One layout test failed once in an earlier full run and has passed in every run since. Its cause is not established.
- In a single-terminal launch, the sidebar calls the store's recorded sessions "unopenable" although the recording is
  complete. This predates the branch, affects every agent, and is left as separate work.
- The bridge releases about weekly. These results hold for the two hashes in section 1 only.

## 8. Next

The audit's other findings are not fixed here:

- **F-222-3:** an `ALLOW ONCE` typed just as one request ends can land on the next one in the queue. Older than this branch.
- **F-222-5:** a prompt the agent refused still reads as accepted in the broker's record, and Studio does not show the detail.
- **F-222-6:** two more live turns with the current Claude Code. They need the operator's approval.
- **F-222-7 and F-INT-1:** small points, among them that the attachment list is not refreshed while a recording is open.

## 9. Beyond this assignment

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
  would change one thing: give every displayed fact an expiry. Three of the defects above were old facts shown as current.
