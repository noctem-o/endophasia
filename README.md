<a id="endophasia"></a>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/logo-dark.svg">
    <source media="(prefers-color-scheme: light)" srcset="docs/images/logo-light.svg">
    <img src="docs/images/logo-light.svg" width="280" alt="Endophasia — a neural network inside a square frame">
  </picture>
</p>

<p align="center">
<strong>A local-first, evidence-aware studio for coding agents.</strong><br>
<sub>Develop with them · coordinate them · observe and compare them · experiment alongside them.</sub>
</p>

<p align="center">
  <a href="#what-works-today"><img src="https://img.shields.io/badge/status-experimental-637d69?style=flat-square" alt="Status: experimental"></a>
  <a href="https://github.com/noctem-o/endophasia/actions/workflows/ci.yml?query=branch%3Amain"><img src="https://img.shields.io/github/actions/workflow/status/noctem-o/endophasia/ci.yml?branch=main&amp;label=ci&amp;style=flat-square" alt="CI status of the main branch"></a>
  <a href="#develop"><img src="https://img.shields.io/badge/live%20harnesses-Pi%20%C2%B7%20Codex%20%C2%B7%20ACP%20v1-536c85?style=flat-square" alt="Live harnesses: Pi, Codex and ACP v1"></a>
  <a href="docs/attach-claude-code.md"><img src="https://img.shields.io/badge/ACP%20agents%20tested-Claude%20Code%20%C2%B7%20Antigravity-7a6a86?style=flat-square" alt="ACP agents tested live: Claude Code and Antigravity"></a>
  <a href="#quick-start"><img src="https://img.shields.io/badge/node-%E2%89%A522.19-4c5966?style=flat-square" alt="Node 22.19 or later"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-Apache%202.0-94765e?style=flat-square" alt="License: Apache 2.0"></a>
</p>

<p align="center">
  <a href="#why-it-exists">Why</a> &nbsp;·&nbsp;
  <a href="#four-ways-of-working">Capabilities</a> &nbsp;·&nbsp;
  <a href="#quick-start">Quick start</a> &nbsp;·&nbsp;
  <a href="#what-works-today">Status</a> &nbsp;·&nbsp;
  <a href="#architecture">Architecture</a> &nbsp;·&nbsp;
  <a href="#research-direction">Research</a> &nbsp;·&nbsp;
  <a href="#roadmap">Roadmap</a> &nbsp;·&nbsp;
  <a href="#documentation">Docs</a>
</p>

---

*Endophasia* is an old word for inner speech. Coding agents produce a lot of it: plans, reasoning, progress notes, and the
confident closing line that says the tests pass. Endophasia is a workbench for working alongside those agents, and an instrument
for finding out what they actually did. It shows the reasoning and reports a runtime supplies, labelled by source and marked
where they were redacted or truncated, and it never treats them as evidence. What counts is what was observed, what was checked
at which commit, and what a person explicitly allowed.

> **A coding agent says the work is done and the tests exit `0`.**
> Is the program right? Is the code you are reading the code that was checked?
> Endophasia answers from records, never from the agent's report.

```console
$ node calc.mjs '2+3*4'
20                      # wrong: should be 14, and the exit status is still 0

$ endo attempt check --attempt <id> --keep-output -- node calc.mjs '2+3*4'
recorded: Observed check passed, at 6712eae5bcc3…

$ endo attempt evidence --attempt <id>
  planned   [observed] precedence ["node","calc.mjs","2+3*4"]:
            Failed at HEAD (6712eae5bcc3, latest failed)
  behaviour [plan: expected; observed] expected exit 0 and 3 byte(s) of output;
            observed exit 0, 3 byte(s), output different;
            first difference at line 1: expected "14", observed "20"
  criterion [plan: precedence] 1. 2+3*4 is 14: A planned check failed at HEAD
```

<p align="center"><sub>Real output from the <a href="docs/quickstart.md#take-the-five-minute-tour">five-minute tour</a>, abridged and re-wrapped. The comment on the second line is added.</sub></p>

The command exited `0`, so its receipt records what ran. The plan said what it should *print*, so the ledger marks the
criterion failed and shows the first line that differs. The task stays open until you decide otherwise.

---

**Choose your starting point:** [Develop](#develop) with one or more live harnesses, [coordinate agents](#coordinator) through
shared records, or [research agents and models](#research-direction) through replay and controlled activation capture.
The [five-minute tour](docs/quickstart.md#take-the-five-minute-tour) needs no model, account or GPU.

## Why it exists

Agents are getting more capable faster than our ability to tell what they did. A harness reports that a prompt was accepted,
a model reports that it reasoned, a test suite exits zero, a reviewer agent approves. Each of those is a claim from
someone. Endophasia is built on the view that a useful agent environment keeps those claims apart and labels each one,
and that it has to stay useful when every model is switched off.

These are the working rules. Each one is enforced somewhere in the code, not only stated here:

| Rule | What it means in practice |
| :--- | :--- |
| **Intelligence is not authority.** | Model output can't create a schedule, a grant or a dispatch. Coordinator proposals carry `authority: none`. |
| **Observation is not interpretation.** | Every record names its basis: controller-observed, agent-reported, derived, or interpreted by a model. |
| **A passing check is not acceptance.** | A receipt records what *your* command did at one commit. It never moves a task. Only you do. |
| **A model's report is not independent evidence.** | An agent-written review stays `advisory-agent-review` and can never become a host check receipt. |
| **Missing stays missing.** | An unrun check reads *not run*, withheld reasoning reads *withheld*, and an unreadable source is named as unavailable or unreadable. None is ever rounded to zero or passed silently. |
| **Accepted is not executed.** | A runtime accepting a request, consuming it, and the effect that followed are three separate records. |
| **Capability is measured.** | Harness capabilities are admitted from conformance evidence. Changing the runtime invalidates the evidence that depended on it. |
| **Harnesses stay themselves.** | Pi, Codex and ACP v1 agents sit behind one adapter contract without being flattened. Each keeps its own loop, tools, native approvals and control set. |
| **Useful with every model off.** | The Coordinator's operational views make zero model calls. Neural advice is an optional layer on top. |
| **Change is promoted by evidence.** | A candidate can win an evaluation and still lack permission to replace anything. Nothing promotes itself. |

### Autonomy is not authority

Endophasia can do some things without you watching, and it is worth being exact about which ones. Endophasia installs no
timer or service itself (`endo scheduler print-systemd-unit` prints an example and writes nothing). If *you* run its ticks from
a timer, an S1 tick can observe local model health with zero-token `GET` requests and record what it saw. An S2 tick, for a
schedule you have enabled and explicitly granted, can ask one local model for a briefing within fixed turn, token and time
ceilings, if its wake gate admits a turn. Neither tick dispatches an agent, claims an attempt, moves a task, applies a change
or merges anything, and nothing the model writes can change that.

Authority comes from explicit operator acts, and interaction policy is separate from containment:

- **Standing session authority (Everyday mode, default).** `endo develop` defaults to **Everyday** across Pi, Codex and ACP v1.
  Redeeming a control-armed pairing code printed on the controlling terminal establishes one standing `trusted-local-operator`
  session authority for that attachment, covering the operations that harness offers (prompts, and where supported, steer, queue
  and exact interruption). Authority survives browser reloads via a path-scoped `HttpOnly` session cookie, accepts optional
  `--authority-lifetime` and `--authority-max-sends` budgets, and can be revoked at any time from the terminal or the page.
  Native Codex/ACP approvals and prepared-attempt briefs are **never** covered by Everyday authority.
- **Per-send terminal confirmation (Strict mode).** Passing `--mode strict` requires confirmation on the controlling terminal
  for each request (a phrase, or a short code where `--confirm short` is enabled). Each prepared attempt and each protected
  attempt run always needs its own terminal phrase.
- **Observed containment is a separate axis.** `--protection none|workspace|restricted` (default `none`) is chosen and observed
  independently of interaction mode. A protection profile that is not observed as enforced refuses to start (`--mode protected`
  aliases `--mode everyday --protection restricted`).
- **An explicit command.** Running `endo harness attach --prompt …` or `endo task status …` is itself the operator's act. A
  paired workspace page can edit task metadata, but cannot prompt, steer or stop an agent.

---

## Four ways of working

These are four ways of working with the same local records, not four products. Every screenshot is the real Studio rendering
data from the repository's browser tests, with no model running. Session and run data are **synthetic fixtures**; the
Representation Explorer shows a real offline capture of a small model, committed to the repository. Provenance and reproduction
commands for every image are recorded in [docs/images/README.md](docs/images/README.md). Select a Develop or Coordinator
image to read its fine text at full size.

### Develop

Work with one or more coding agents through the harnesses you already use. Frame a task and an attempt with a verification
plan, supervise live sessions from a single Studio window with independent per-attachment authority, run your own checks, and
read one ledger of what holds at `HEAD`.

<a href="docs/images/readme-hero-field-tempest-2560.png"><img src="docs/images/readme-hero-field-tempest-2560.png" width="100%" alt="Develop workbench in Field appearance with Tempest clouds and rain behind a Pi conversation. Folded model-provided reasoning and a group of four tool calls sit above the Strict mode composer, alongside Course gauges and Git changes."></a>
<p><sub><strong>Pi live workbench, Field appearance, Tempest atmosphere</strong> (synthetic fixture, Strict mode). Course gauges, folded model-provided reasoning, inspectable tool calls and Git changes. The weather renderer receives no session state.</sub></p>

- **Three live harnesses behind `endo.develop-adapter.v0`.** [Pi](https://github.com/earendil-works/pi) (reference runtime),
  Codex (local App Server) and **ACP v1** (`--harness acp --agent-command <cmd>`, zero runtime npm dependencies with the pinned
  `@agentclientprotocol/sdk` bundled at build time) all run with Everyday as the default and `--mode strict` as an explicit
  choice. Native Codex approvals and native ACP `session/request_permission` requests are always decided one-time on the
  controlling terminal (`allow_once`, `reject_once`, `cancel`; `allow_always` withheld; shown read-only in Studio with zero
  browser buttons). ACP v1 is validated over synthetic fixtures, real Chromium and packaged CLI smoke, with partial real
  installed-agent acceptance established against Google Antigravity CLI (`agy acp 1.5.26`, [report](docs/designs/develop-antigravity-001.md);
  native permission prompts and plans remain unverified). Claude Code attaches through `claude-agent-acp` 0.117.1
  ([guide](docs/attach-claude-code.md), [report](docs/designs/develop-claude-001r.md)); replies, tools, native permissions and cancellation are verified live.
- **One Studio window, independent live attachments (`--join`).** On Linux, `endo studio --join <dir>` composes independently
  launched Pi, Codex and ACP v1 terminals (`endo develop --join <dir>`) behind one loopback listener. The **supervisory rail**
  keeps *Viewed* and *Controlling* attachments separate; the **review surface** collects pending requests, held prompts and
  read-only native approvals above the conversation; **hold and release** stages a prompt before sending; and exact targeted
  **Stop** binds to an observed run (Pi 1.7.0 run guard, Codex `turn/interrupt`; ACP v1 cancellation stays terminal-only). Each
  broker keeps its own process, pairing code, path-scoped retention cookie and session authority.
- **Tasks, attempts, verification and protected runs.** Plans, operator-run checks at clean commits, receipts, behavioural
  diffs, an acceptance ledger, working-tree provenance, and `endo attempt protected-run` (one prepared attempt through the
  Bubblewrap protected runner after a terminal phrase, sealing a candidate binding without applying anything).

> [!WARNING]
> Session authority and terminal approval govern **dispatch**, not containment. They do not sandbox the tools Pi, Codex or an
> ACP agent runs. Codex's `--sandbox` is native to Codex, `--protection none` explicitly reports no enforced boundary, and
> `endo attempt check` runs your command with your permissions.

<a href="docs/images/develop-multi-attachment-stop-field-tempest-2560.png"><img src="docs/images/develop-multi-attachment-stop-field-tempest-2560.png" width="100%" alt="Joined Studio in Field with Tempest. The rail shows Pi idle and Codex interrupted. The review surface shows a Targeted interruption observed Stop receipt for Codex. The Pi steer records an accepted reply with use unconfirmed, and the composer shows Everyday session authority."></a>
<p><sub><strong>Joined multi-attachment Studio, Everyday authority &amp; exact Stop</strong> (Field appearance, Tempest atmosphere with synthetic Pi + Codex CLI processes). Independent attachment states, a targeted Stop receipt for Codex, and revocable Everyday session authority. Pi acknowledged the steer, and its use remains unconfirmed.</sub></p>

<a href="docs/images/develop-multi-attachment-review-field-tempest-2560.png"><img src="docs/images/develop-multi-attachment-review-field-tempest-2560.png" width="100%" alt="Joined Studio in Field with Tempest. The rail shows Reading pi.default while controls act on codex.default. The open review surface shows a held Pi prompt with Release disabled and a read-only native Codex command-execution approval with no decision buttons."></a>
<p><sub><strong>Supervisory review and separate read and control targets</strong> (Field appearance, Tempest atmosphere with synthetic joined Pi + Codex). While reading <code>pi.default</code> and controlling <code>codex.default</code>, the review surface shows the held Pi prompt beside a native Codex approval that can only be decided in the terminal.</sub></p>

<a href="docs/images/develop-acp-permission-field-tempest-2560.png"><img src="docs/images/develop-acp-permission-field-tempest-2560.png" width="100%" alt="Joined Studio in Field with Tempest, attached to a scripted ACP agent. The review surface shows a request to run npm test -- retry with the note resolve in attached terminal and no decision buttons. Below it are two short turns with tool rows, a reported plan and reasoning summaries, and a card reading Sent to the agent, not yet answered."></a>
<p><sub><strong>An ACP agent waiting for permission</strong> (Field appearance, Tempest atmosphere with a scripted agent that calls no model). The agent wants to run a command. Studio shows the request, and only the attached terminal can answer it. The prompt is marked as sent, because ACP has no reply that accepts one.</sub></p>

<a id="coordinator"></a>
### Coordinate

Organise tasks, participants, assignments, dependencies, worktrees, resources and schedules across agents. The Coordinator is
built as a **deterministic operational environment first**. It ranks recorded facts with a published ruleset and shows what it
does not know. **Advisory intelligence second**: optionally, a local model can read a bounded view and produce a briefing (on
demand, printed to stdout) or, under an S2 schedule, a stored briefing and at most one proposal, kept as untrusted
interpretation that grants nothing.

<a href="docs/images/coordinator-f1-attention-2560.png"><img src="docs/images/coordinator-f1-attention-2560.png" width="100%" alt="Coordinator Mission Board, Attention view, synthetic fixture. The endo.coordinator-attention-rules.v1 banner reports deterministic ranking with zero language models. Hazards include unverified session termination and unverified worktree liveness. Each item shows Observed, Rule consequence and Not established lines. The overview marks live sessions as unavailable and recorded sources as degraded."></a>
<p><sub><strong>Mission Board → Attention</strong> (Studio F1, synthetic multi-agent fixture). Hazards, blockers, verification gaps and observations, each split into <em>Observed</em>, <em>Rule consequence</em> and <em>Not established</em>. Read-only, with zero inference calls.</sub></p>

| Layer | What it does | Runs when | Model | Authority |
| :--- | :--- | :--- | :--- | :--- |
| **Status & Mission Board** | Tasks, verification standing and recorded sessions with freshness: across projects in the CLI, for the launched project on the board | On read | None | None |
| **Coordination intent** (E1, E2) | Assignments, dependencies, candidates, registered sibling worktrees, agent-reported reviews, worktree conflicts and hazards; Lanes and Graph views | Operator CLI | None | Records intent only |
| **Studio F1** | Deterministic Attention, Resources, Schedules and Advisory views in the paired workspace | On read or opt-in 30 s refresh | **Zero calls, zero wakes** | Read-only |
| **S1 scheduler** | Durable schedule ledger, zero-token local health observations, operator-declared allowance windows | `endo scheduler tick`, run by you or a timer you own | Health `GET` only, 0 tokens | None |
| **M1 model pool** | Chooses one eligible *local* member for a briefing. Fallback happens only before inference | Per briefing | Local only | None |
| **Briefing** | One sandboxed OpenClaw turn with one read-only status tool; the answer goes to stdout and nothing is stored | `endo coordinator brief` | One local model | Advisory |
| **S2 advisory schedules** | Wake-gated briefings and at most one untrusted proposal per turn, with budgets and crash-honest accounting | `endo advisory tick`, only for an enabled schedule with a current grant | One local model, bounded | Proposals grant nothing |

**Disabled by default.** An S2 schedule is created disabled and unauthorised. A grant binds that exact revision, pool digest,
budget and validity window, and any change voids it. **Assignment is not authorisation and readiness is not permission.** E2's
governed dispatcher for assignment-linked attempts exists as a library with a full test matrix, but no CLI or Studio command
reaches it yet. **F2** (guided operator actions such as acknowledging a proposal from the page) is the next product milestone
and is not delivered.

<details>
  <summary>Studio views for Resources, Schedules and Advisory</summary>
  <p><a href="docs/images/coordinator-f1-resources-2560.png"><img src="docs/images/coordinator-f1-resources-2560.png" width="100%" alt="Resources view, synthetic fixture: recorded S1 observations with liveProbed false, a stale local endpoint marked capacity-unknown with a self-reported, unauthenticated model name and free capacity not established."></a><br><sub><strong>Resources.</strong> Recorded S1 observations show an endpoint whose capacity is unknown.</sub></p>
  <p><a href="docs/images/coordinator-f1-schedules-2560.png"><img src="docs/images/coordinator-f1-schedules-2560.png" width="100%" alt="Schedules view, synthetic fixture: read-only ledger with executesSchedules false, an enabled S1 observe-health schedule, one claimed-incomplete and one completed zero-token fire."></a><br><sub><strong>Schedules.</strong> The read-only ledger keeps claimed, dispatched, completed and published states separate.</sub></p>
  <p><a href="docs/images/coordinator-f1-advisory-2560.png"><img src="docs/images/coordinator-f1-advisory-2560.png" width="100%" alt="Advisory view, synthetic fixture: banner reading Untrusted model interpretation, advisory only, authority none; one recorded briefing refused with generation-limit, its model provenance and a full-reservation token charge because usage was incomplete."></a><br><sub><strong>Advisory.</strong> <code>authority: none</code>. Incomplete usage is recorded as a charge for the full reservation.</sub></p>
</details>

#### Independent agents, shared evidence

E4 ([design](docs/designs/event-store-concurrent.md)) allows Pi, Codex and ACP v1 attachments to write independent event streams
in one local store. Each has its own writer lock, committed prefix and identity; shared task, assignment and attempt-route
records remain in one governance domain. Selecting a recording in Observe never changes the runner controlled by a live
workbench. If one attachment's commitment is missing, a healthy sibling's locally verified history remains browsable, with
global uncertainty shown explicitly. There is no invented total event order or merged positional cursor.

```mermaid
flowchart TB
    P["Pi attachment<br/>own process and provider"] --> A["Stream A<br/>writer lock · committed prefix"]
    C["Codex / ACP v1 attachment<br/>own process and provider"] --> B["Stream B<br/>writer lock · committed prefix"]
    A --> V["Stream-aware readers<br/>local standing · global coverage"]
    B --> V
    G["Shared governance records<br/>tasks · assignments · reservations"] --> V
    V --> O["Observe · Coordinator · Replay"]
```

This is a record-flow diagram, not an authority map or a security boundary. Distinct attachments can coexist on an E4 root;
legacy roots remain single-writer until explicitly migrated. The [E4 results](research/event-store-concurrent/event-store-concurrent-001/RESULTS.md)
include simultaneous fake providers and real OS process tests; the separate
[installed-provider study](https://github.com/noctem-o/endophasia/pull/202) (Pi + Codex) demonstrated bounded active overlap,
but full installed-provider acceptance and the collaboration pilot remain gated. Autonomous collaboration, agent messaging and
automatic task redistribution are not implemented.

### Observe & compare

Inspect what agents did after the fact, with every source labelled for what it is. Live Pi, Codex and ACP v1 sessions are
**recorded**. Saved DeepSeek Harness sessions are **cold-imported** with explicit mapping losses. Oh My Pi's saved files are
**read in place** as metadata only. Pi trajectories are compared layer by layer (`EXACT`, `DIVERGED`, `UNAVAILABLE`); Studio's
Compare workspace accepts Pi and DSH recordings. Per-attachment stores expose independent histories and distinguish local from
global verification.

| Harness | Live workbench | Authority & native approvals | Interventions & attempts | Joined Studio | Historical inspection | Verification standing |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **Pi** | Yes (`develop`) | Everyday (default) & Strict | Prompt, Steer, Queue, Exact Stop (Pi 1.7.0 run guard), prepared attempts | Yes (`--join`) | Recorded sessions, trajectory diff, replay | Synthetic + installed Pi 1.0–1.7 studies & CI acceptance |
| **Codex** | Yes (`--harness codex`) | Everyday (default) & Strict; native approvals one-time on terminal only | Prompt, Exact Stop (`turn/interrupt`); no Queue / attempts | Yes (`--join`) | Recorded sessions | Synthetic + Chromium + Codex CLI trials; concurrent installed acceptance pending |
| **ACP v1** | Yes (`--harness acp`) | Everyday (default) & Strict; native `request_permission` one-time on terminal only | Idle-only Prompt, terminal-only Cancel; no Steer / Queue / attempts | Yes (`--join`) | Recorded sessions | Synthetic + Chromium + packaged smoke; partial real installed-agent acceptance on Antigravity `agy 1.5.26` (`permissions`/`plan` unverified); Claude Code 2.1.347 and 2.1.348 live, native permissions included |
| **DeepSeek Harness** | No | — | — | No | Cold import with explicit loss accounting | Pinned `dsh-v0.2.1-rc.2` captures |
| **Oh My Pi** | No | — | — | No | Saved-session metadata, read in place | Local OMP 18.x format-3 verification |

<img src="docs/images/observe-representation-explorer-1440.png" width="100%" alt="Observe Representation Explorer showing a 2D PCA projection of a SmolLM2 residual stream with Observed, Derived, Interpreted and Unavailable badges.">
<p><sub><strong>Observe → Representation Explorer.</strong> Offline TransformerLens <code>TransformerBridge</code> captures (<code>endo studio --representations &lt;dir&gt;</code>) with strict <code>OBSERVED</code> / <code>DERIVED</code> / <code>INTERPRETED</code> / <code>UNAVAILABLE</code> separation. Offline captures, not live inspection of a serving model.</sub></p>

Model-provided reasoning is relayed as emitted and labelled by provenance (for example Codex's *Reasoning summary* or ACP
runtime-provided thoughts against raw thinking). It is never presented as a verified trace of internal computation.

#### Mechanistic interpretability

Two observation paths complement one another: the harness reports behaviour, while controlled inference can acquire selected
internal activations. MECH-INTERP-001 adds a bounded native GGUF acquisition tool using a
[pinned llama.cpp fork](https://github.com/noctem-o/llama.cpp-endophasia). It records selected named tensor rows during fixed
single-sequence inference on CPU or CUDA, validates a closed manifest before import, keeps unavailable rows explicit, and
converts selected slices for the Representation Explorer. Studio never starts inference or inspects a serving worker.

- [Acquisition and conversion](research/native-activation-capture/README.md) · [CPU calibration](research/native-activation-capture/CPU-RESULT.md) · [CUDA calibration](research/native-activation-capture/CUDA-RESULT.md) · [Research design](docs/designs/mechanistic-interpretability.md).

Fixed-schedule CUDA comparisons on TinyStories 15M Q8_0 found bit-identical logits and public embedding witnesses, while
collection affected timing/graph behaviour and cross-schedule prefix witnesses did not all match. Recurrent Inkling acquisition
remains unvalidated; this is neither general-model conformance nor serving-time instrumentation.

### Experiment & evolve

Run untrusted agents inside a Bubblewrap sandbox that is verified from the inside before execution. Collect staged multi-file
change sets only after the agent's processes are confirmed ended, and grade them with hidden cases in a separate evaluator
sandbox. Replay recorded sessions against fixed model cassettes to separate what the model did from what the harness and the
environment did.

<img src="docs/images/evolve-protected-inspector-1440.png" width="100%" alt="Evolve, Protected Experiment Inspector, synthetic fixture: four runs including one with refusals and one unsupported schema version; a refused-records panel listing an unfinalised attempt and a digest mismatch; a task-by-condition matrix; and per-trial evaluated outcomes shown separately from agent process completion.">
<p><sub><strong>Evolve → Protected Experiment Inspector</strong> (synthetic runs). Refused and tampered records are counted as attrition, never as passes. Evaluated correctness and agent process completion are shown separately.</sub></p>

The wider loop of observing, proposing, isolating, evaluating, comparing, admitting and promoting is a design direction
([vision](docs/vision.md), [Evolve](docs/evolve.md)). No self-improvement loop runs, and a measured improvement never promotes
or deploys itself.

---

## Quick start

**Prerequisites:** **Node.js ≥ 22.19.0** and Git with a configured identity (checks run only at a clean commit). Live
workbenches and `--join` require Linux with `/proc` and a controlling terminal; protected runs also require Bubblewrap. The
built CLI has **zero runtime npm dependencies** (`@agentclientprotocol/sdk` is bundled at build time). Build from source —
`main` is well ahead of the npm releases:

```sh
git clone https://github.com/noctem-o/endophasia.git
cd endophasia
npm ci
npm run build
alias endo="node $PWD/dist/cli/index.js"
```

<a id="take-the-five-minute-tour"></a>
**Take the five-minute tour.** No agent, no model, no cost: you play the agent in a throwaway repository, and one bug, one
plan, one receipt and one ledger show the difference between *ran* and *right*. See
[docs/quickstart.md](docs/quickstart.md#take-the-five-minute-tour).

<a id="work-with-a-live-agent"></a>
**Work with a single live agent.** Install and configure [Pi](https://github.com/earendil-works/pi), Codex or an ACP v1 agent
separately (Endophasia never installs, updates or patches them). Everyday is the default; add `--mode strict` for per-send
terminal confirmation or `--authority-lifetime 30m --authority-max-sends 5` for explicit session ceilings.

```sh
endo doctor
cd /path/to/project
endo develop                                                       # Pi live workbench (Everyday default)
endo develop --harness codex                                       # Codex App Server workbench (Everyday default)
endo develop --harness acp --agent-command <agent> -- <agent-args> # ACP v1 workbench (Everyday default)
```

<a id="claude-code"></a>
**Attach Claude Code.** It joins as an ACP agent through the
[`claude-agent-acp`](https://github.com/agentclientprotocol/claude-agent-acp) bridge, which runs your own installed Claude Code:

```sh
CLAUDE_CODE_EXECUTABLE="$(command -v claude)" CLAUDE_AGENT_ACP_PROTOCOL=v1 \
  endo develop --harness acp --agent-command /path/to/claude-agent-acp \
  --env-pass CLAUDE_CODE_EXECUTABLE --env-pass CLAUDE_AGENT_ACP_PROTOCOL
```

> [!NOTE]
> **Using Claude Code?** We recommend API billing for now: sign in with `claude auth login --console`. Anthropic's public
> guidance prefers API keys for third-party tools, and doesn't clearly say how personal subscriptions apply to local tools
> like this one. We've asked for clarification. Our own live tests used the maintainer's subscription; API billing hasn't been
> tested here yet. Either way, Claude Code handles the sign-in, and Endophasia never sees your credentials.
> The [Claude Code guide](docs/attach-claude-code.md) has the details.

**Supervise multiple live agents in one Studio window (Linux).** Start one joined Studio listener over a shared concurrent
store, then join independent terminal sessions into it. Each terminal keeps its own pairing code, authority and native
approvals:

```sh
STORE=/path/to/new-store
JOIN=/tmp/endo-join-session
endo store init --root "$STORE" --format per-attachment-v1
endo studio --root "$STORE" --join "$JOIN"                         # terminal 1: prints one loopback URL

# join any combination of independent terminals:
endo develop --root "$STORE" --cwd /path/to/repo --join "$JOIN"
endo develop --harness codex --root "$STORE" --cwd /path/to/repo --join "$JOIN"
endo develop --harness acp --root "$STORE" --cwd /path/to/repo --join "$JOIN" --agent-command <agent>
```

Open the private loopback URL Studio prints and pair each attachment with the one-time code shown in its own terminal. Approved
dispatches do real agent work and may cost money. Every other entry point (CLI recording, Coordinator commands, DSH import,
Oh My Pi, representation captures, protected experiments, store migration) is in
[docs/quickstart.md](docs/quickstart.md#more-ways-in), [docs/develop-workbench.md](docs/develop-workbench.md) and
[docs/designs/develop-studio-multi-attachment.md](docs/designs/develop-studio-multi-attachment.md).

**Browse the Coordinator with no agent and no model.** `node scripts/demo-coordinator-studio-f1.mjs` builds a synthetic
multi-agent store in a temporary directory, serves the paired workspace and prints the URL and pairing code. A sentinel
endpoint stands in for a model, and the script exits non-zero if anything contacts it.

> [!NOTE]
> **npm lags far behind.** As checked on 16 December 2026, npm's `latest` tag is the CLI-only `0.1.0-alpha.1` and `alpha` is
> `0.1.0-alpha.2` (22 October 2026), with an early read-only browser page. Everyday-first authority, Codex, ACP v1, joined
> multi-attachment Studio, the Coordinator and the newer Studio workspaces all need a source build. The source manifest still
> reads `0.1.0-alpha.2`, so the version string does not distinguish a source build. See [docs/install.md](docs/install.md).

---

<a id="how-develop-works"></a>
## How a piece of work is recorded

You stay the operator throughout. Endophasia keeps the records. It doesn't decide.

```mermaid
flowchart TB
    subgraph ask["1 · You ask"]
        direction LR
        T["Task<br/>what you want done"] --> A["Attempt<br/>objective and plan"] --> B["Brief<br/>plain text for the agent"]
    end
    subgraph work["2 · The agent works"]
        direction LR
        G["Coding agent"] --> W["Working tree"]
    end
    subgraph check["3 · You check and decide"]
        direction LR
        R["Receipt<br/>what your command did"] --> L["Ledger<br/>each criterion, read from receipts"] --> D{"You decide"}
        P["Provenance<br/>what Git showed"] --> D
    end
    ask -->|"paste the brief, or approve its send"| work
    work -->|"endo attempt check, and Git observed around the run"| check
```

| Record | What it says | What it never says |
| :--- | :--- | :--- |
| **Task** | What you intend to get done, with a status only you move | That any work satisfies it |
| **Attempt & brief** | One frozen request: objective, constraints and verification plan | That anything was sent (preparing sends nothing) |
| **Plan** | Your checks, what each should show, and optionally the expected exit code and exact stdout | That the checks are sufficient |
| **Receipt** | What Endophasia observed when *you* ran a command at a clean commit: commit, exit status, stdout SHA-256 if the stream was read completely | Acceptance (no status moves) |
| **Ledger** | Each planned check at `HEAD` (`passed`, `failed`, `inconclusive`, `mixed`, `stale`, `not run`), with history | That a passing check proves the criterion |
| **Provenance** | Git blob ids and modes before the send, at run end and now, never file contents | Authorship: a diff between two states doesn't say who wrote it |

<a href="docs/images/readme-instrument-ledger-2560.png"><img src="docs/images/readme-instrument-ledger-2560.png" width="100%" alt="Develop workbench in Instrument appearance showing the six-stage Course rail, the acceptance ledger against HEAD with passed, inconclusive, not shown and operator judgment states, the Strict mode bar and Git context."></a>
<p><sub><strong>Instrument appearance and acceptance ledger</strong> (synthetic fixture). Six record-backed stages (<code>Brief · Assent · Send · Run · Check · Judge</code>) and a per-criterion ledger against <code>HEAD</code>. Checks are observed; acceptance stays yours.</sub></p>

Design records: [work attempts](docs/designs/develop-work-attempts.md) · [receipts](docs/designs/develop-verification-receipts.md) · [plans and ledger](docs/designs/develop-verification-plans.md) · [behavioural checks](docs/designs/develop-behavioural-checks.md) · [provenance](docs/designs/develop-candidate-provenance.md) · [attempt execution](docs/designs/develop-attempt-execution.md) · [evidence bridge](docs/designs/develop-evidence-bridge.md).

---

<a id="studio"></a>
<a id="endophasia-web"></a>
<a id="current-state"></a>
## What works today

Baseline: `main` at `2712826c17` (16 December 2026). Maturity labels are not interchangeable: **Implemented** (on `main` with
operator surface and deterministic tests), **Library** (implemented and tested, no CLI/Studio command yet), **Experimental**
(works, explicitly non-authoritative or opt-in), **Design only** (specification without implementation). Row-by-row evidence
and limits live in [docs/status.md](docs/status.md).

| Area | Capability | Maturity | Entry point |
| :--- | :--- | :--- | :--- |
| **Develop** | Projects, tasks, attempts, briefs, checks, receipts, plans, ledger, provenance, attention overview | Implemented | `project`, `task`, `attempt …` |
| | Agent-free project workspace in a browser | Implemented | `workspace open --project <id>` |
| | Everyday-first standing session authority, Strict mode & independent `--protection` profile | Implemented | `develop [--mode everyday\|strict\|protected] [--protection …]` |
| | Live Pi workbench (prompt, steer, queue, Pi 1.7.0 exact Stop guard, prepared-attempt dispatch) | Implemented | `develop` |
| | Live Codex App Server (offline check, terminal session, Everyday/Strict workbench, exact `turn/interrupt`, terminal-only native approvals) | Implemented | `codex check\|session`, `develop --harness codex` |
| | Live ACP v1 operational adapter & workbench (idle-only prompt, terminal-only native permissions, bounded tool/message lifecycles) | Implemented (synthetic/Chromium/packaged verified; live with Claude Code 2.1.347–2.1.348, native permissions included; partial on Antigravity `agy 1.5.26`) | `acp session`, `develop --harness acp` |
| | Joined multi-attachment Studio & supervisory rail / review surface (Pi, Codex, ACP v1) | Implemented (Linux; installed-provider acceptance pending) | `studio --join`, `develop --join` |
| | Session information: a live attachment's configuration, resources and authority, each labelled by source | Implemented ([record](docs/designs/develop-session-observation-001.md)) | Context panel in `develop` |
| | Concurrent attachments in one E4 `per-attachment-v1` store | Implemented (installed-provider acceptance pending) | `store init\|migrate\|status` |
| | Governed protected execution of a prepared attempt | Implemented (offline v2 template) | `attempt protected-run` |
| **Coordinate** | Status projection, Mission Board, OpenClaw status plugin, Studio F1 deterministic views | Implemented (read-only; zero model calls) | `coordinator status`, `workspace open` |
| | Live observation of joined workbenches, granted at both terminals and expiring | Experimental (Linux, opt-in, shows active, idle or unknown only; independent acceptance open) | `studio --join <dir> --project <id>` ([record](docs/designs/coordinator-live-observation-001c.md)) |
| | Coordination intent: assignments, dependencies, candidates, worktrees, advisory reviews | Implemented (records only) | `assign`, `dep`, `candidate`, `worktree`, `review` |
| | Governed dispatch of assignment-linked attempts (E2) | Library | None yet |
| | S1 schedule ledger, zero-token health observations & M1 local model pool | Implemented (no timer installed; local endpoints only) | `schedule`, `scheduler tick`, `resource`, `coordinator pool` |
| | On-demand Coordinator briefing & S2 scheduled advisory briefings/proposals | Experimental (advisory; S2 disabled by default) | `coordinator brief`, `advisory …` |
| | S0 persistent automation architecture | Design only | [design](docs/designs/coordinator-automation.md) |
| **Observe** | Pi identity/recording/capabilities, trajectory diff, read-only Studio & stream-aware sibling browsing | Implemented | `doctor`, `harness …`, `trajectory …`, `studio` |
| | DSH cold import (with loss accounting) & Oh My Pi saved-session metadata | Implemented (pinned DSH; OMP 18.x format 3) | `dsh import`, `studio --omp-sessions` |
| | Offline Representation Explorer & bounded native GGUF activation capture | Implemented (Explorer) / Experimental (GGUF capture, TinyStories 15M calibrated) | `studio --representations`, [research CLI](research/native-activation-capture/README.md) |
| **Experiment** | Model-boundary capture, cassette replay & controlled Pi experiments | Implemented | `proxy record\|replay`, `replay`, `experiment run\|report` |
| | Bubblewrap protected experiments (`v0`–`v3`) and read-only Protected Experiment Inspector | Implemented (Linux); evaluation experimental | `experiment protected-run\|protected-report`, `studio --protected-runs` |
| | Scratch copies, governed continuation, A/A workflow | Library and research scripts | Source-tree APIs |

**Not shipped:** full real installed-agent ACP acceptance (Antigravity native permission and plan probes; several real agents side by side), Studio F2 operator actions,
operator-facing assignment-linked dispatch, autonomous agent collaboration, ordinary serving-time activation capture, governed
experiment execution from Evolve, an `endo web` command and a native desktop app. Push event delivery remains deferred.
Studio's **Research** and **Hardware** tabs are explicit placeholders.

### What Endophasia does not claim

| Distinction | Meaning |
| :--- | :--- |
| **Observation / interpretation** | An observation names its source, a report names its reporter, and a derivation names its method. |
| **Acceptance / completion** | A runtime accepting a request doesn't prove it executed it, obeyed a steer or produced correct code. |
| **Evidence / authority** | A passing check, a matching comparison, a capability descriptor or a model proposal grants no permission. |
| **Approval / containment** | Session authority and terminal approval govern what is dispatched. Neither sandboxes an agent's tools. |
| **Reasoning / cognition** | Model-provided reasoning is relayed as emitted, within size bounds and with redaction marked, never as a verified trace of internal computation. |
| **Captured / live** | Native acquisition observes selected tensors during controlled inference; imported artifacts are read-only, not a live view into an ordinary serving session. |
| **Local / global** | A locally verified prefix need not establish complete store-wide history. Independent streams have no shared positional order; missing or conflicting evidence stays visible as uncertainty. |
| **Mechanism / competence** | That a Coordinator mechanism works end to end doesn't show that its model output is reliable or useful. |
| **Local / trusted** | Records are unsigned local files. Re-hashing detects self-inconsistency, not a same-UID writer who rewrites records and recomputes digests. Workstation H0 remains blocked. |

---

## Architecture

The diagram below is an **authority map**, drawn from the implementation and simplified. Read the arrows literally. A solid
arrow means records or requests travel along it. A **thick arrow** means authority is exercised or delegated along it, and
every chain of thick arrows begins with the operator. A dotted arrow means advisory output, shown to a person and read by
nothing that acts.

```mermaid
flowchart TB
    OP(["Operator"])

    subgraph PAGES["Browser pages on 127.0.0.1"]
        direction LR
        BOARD["Studio and paired workspace<br/>read-only views · task metadata · Mission Board<br/>optional --join relay (zero authority of its own)"]
        WBP["Live workbench view<br/>per-attachment pairing · drafts and requests only"]
    end

    subgraph EXE["Execution"]
        direction LR
        GATE{"Per-broker dispatch gate<br/>controlling terminal · optional Everyday session authority"}
        PI["Pi<br/>own loop, tools, provider"]
        CX["Codex<br/>own loop, tools, provider<br/>terminal-only native approvals"]
        ACP["ACP v1 agent<br/>own loop, tools, provider<br/>terminal-only native permissions"]
        PROT["Protected runner<br/>Bubblewrap + evaluator"]
    end

    subgraph DET["Deterministic environment · no model required"]
        direction LR
        TICK["S1 tick<br/>zero-token health GETs"]
        REC[("Local records<br/>independent E4 streams · shared develop/ · automation/")]
        PROJ["Projections<br/>status · coordination · attention"]
    end

    subgraph ADV["Advisory intelligence · optional"]
        direction LR
        BRIEF["coordinator brief<br/>on demand · answer to stdout"]
        TURN["S2 advisory turn<br/>only under a current grant"]
        PROP[("S2 briefings · proposals<br/>authority: none")]
    end

    LM[("Local model endpoint")]

    OP ==>|"arms Everyday authority or approves per send"| GATE
    GATE ==>|"approved send · Pi runner"| PI
    GATE ==>|"approved send · Codex runner"| CX
    GATE ==>|"approved send · ACP v1 runner"| ACP
    GATE ==>|"approved run"| PROT
    OP ==>|"enables and grants"| TURN
    OP -->|"CLI: commands · intent · schedules"| REC
    WBP -->|"requests (direct or via --join)"| GATE
    PI -->|"own recorded stream on E4"| REC
    CX -->|"own recorded stream on E4"| REC
    ACP -->|"own recorded stream on E4"| REC
    PROT -->|"sealed run records"| REC
    TICK -->|"observations"| REC
    TICK -->|"health GET"| LM
    REC --> PROJ
    PROJ --> BOARD
    PROJ -->|"bounded view"| BRIEF
    PROJ -->|"bounded view"| TURN
    BRIEF -->|"one route, two exchanges"| LM
    TURN -->|"one route, two exchanges"| LM
    TURN --> PROP
    PROP -.->|"shown as untrusted"| BOARD
```

Advisory output has no automatic path to execution or authorisation. S2 briefings and proposals are shown on the read-only
board, which has no prompt or dispatch route. In live workbenches (standalone or composed via `endo studio --join`), the
listener holds no authority of its own: each attached broker independently issues and verifies its pairing, path-scoped
retention cookie, standing Everyday authority or Strict confirmation, and terminal-only native approvals. Live harnesses call
their own configured model providers directly, while Endophasia records what it observes. Full pipeline, Coordinator layering
and storage details are in [docs/architecture.md](docs/architecture.md).

---

## Research direction

The research programme separates how the **model**, the **harness**, the **tools** and the **environment** each contribute to
agent behaviour, then tests changes under declared, independently verified conditions. Negative results stay on the record.
Headline findings that directly shaped the architecture:

| Study | Finding | Scope |
| :--- | :--- | :--- |
| [Cassette replay](research/README.md#cassette-replays) & [pinned environment](research/README.md#pinned-environment-study-e3) | 40/40 exact cassette replays; pinning environment, sampling and prompt cache matched all judged layers across 20/20 trials | Pi 1.0.1, small fixed tasks; not a universal determinism claim |
| [Path sensitivity](research/README.md#path-sensitivity-study) & [completion cap](research/README.md#completion-cap-study) | Working-directory path changed whether `STEER` was obeyed; raising Pi's cap from 16,384 to 32,768 lifted passes from 10/24 to 19/23 | Small discriminating tasks; acceptance, consumption and obedience measured separately |
| [Isolated acceptance & trust](research/develop-acceptance-001/README.md) | Real Pi 1.5.2 + local Ornith in a verified Bubblewrap sandbox scored 5/5 on a hidden evaluator; tamper and timeout fixtures failed closed | Linux host; same-UID writer remains outside reader authority |
| [Coordinator consolidation](docs/designs/coordinator-consolidation-001.md) | Advisory machinery worked end to end on real hardware, but Inkling 2 Mini published 0/6 turns under `grounded-v1` even at 16,384 tokens — **why the Coordinator is deterministic-first** | One local model; archived in research PRs #192–#194; `grounded-v1` not promoted |
| [E4 concurrency](research/event-store-concurrent/event-store-concurrent-001/RESULTS.md) & [healthy sibling](https://github.com/noctem-o/endophasia/pull/203) | 50/50 first-write admission cases; Pi's visible timeline recovered 0 → 44 positions under controlled Codex log loss while global count stayed explicitly unavailable | Arch Linux; installed-provider overlap study ([PR #202](https://github.com/noctem-o/endophasia/pull/202)) remains open research with replacement acceptance pending |
| [Native activation calibration](research/native-activation-capture/CUDA-RESULT.md) | 300 matched-schedule CUDA logit comparisons and 40 public embedding witnesses bit-identical; 6/15 cross-schedule prefix witnesses differed | TinyStories 15M Q8_0; pinned binary and schedule; no serving-time claim |

All 14+ studies (including matched A/A continuation, CPU numerical probes, MEM-000 evidence eligibility, DEVELOP work cycles
and counterfactual replay) are catalogued in [research/README.md](research/README.md),
[docs/research-index.md](docs/research-index.md), [docs/thread-results-summary.md](docs/thread-results-summary.md) and
[research/DATA.md](research/DATA.md).

<a id="roadmap"></a>
## Roadmap

Three independent tracks, set by the [November 2026 Coordinator roadmap](docs/designs/coordinator-roadmap-2026-11.md). The
product track does not wait on neural cognition research succeeding.

| Product | Intelligence research | Execution and platform |
| :--- | :--- | :--- |
| **F1** deterministic operational visibility (*implemented*) | Grounding-failure diagnostics (*contract on `main`, instrumentation under research*) | **E4** concurrent storage, **Everyday-first**, **joined multi-attachment Studio** & **ACP v1** (*implemented; installed-agent acceptance next*) |
| **F2** guided operator actions (*next product milestone*) | Candidate model and cognition-contract evaluation (*under research*) | **G1/G2** execution governance and workspace lifecycle safety (*planned*) |
| | Showing advisory value beyond deterministic rules (*unproven*) | Continued trust-boundary hardening (*ongoing*) |

**Next execution gates:** the remaining installed-agent acceptance for ACP v1 (Antigravity permissions and plans) and installed-provider
multi-attachment acceptance, followed by operator-mediated heterogeneous collaboration with exact-candidate handoffs and
independent host verification. An operator-facing E2 dispatch command remains planned.

**Separately gated, not promoted:** experimental `grounded-v1` cognition, unattended extended-resource leases, hosted model
pool M2, the 24-hour naturalistic Coordinator trial and S3 higher-authority scheduling. **Exploratory, not commitments:**
persistent agents with richer cognition (WORK/DREAM profiles), controlled communication, live serving-time activation capture,
a dedicated Research workspace, hardware/robotics workflows and a native client. None confers execution authority. See
[docs/roadmap.md](docs/roadmap.md) and [docs/vision.md](docs/vision.md).

---

<a id="try-it"></a>
## Documentation

| Need | Start here |
| :--- | :--- |
| Get going | [Quick start and tour](docs/quickstart.md) · [Installation](docs/install.md) · [Studio guide](docs/studio.md) · [Changelog](CHANGELOG.md) |
| Develop & live harnesses | [Live workbench](docs/develop-workbench.md) · [Everyday-first authority](docs/designs/develop-everyday-first-001.md) · [Studio supervisory experience](docs/studio-supervisory-experience.md) · [Joined multi-attachment Studio](docs/designs/develop-studio-multi-attachment.md) · [Adapter contract](docs/designs/develop-adapter-contract.md) · [Codex live](docs/designs/develop-codex-live.md) · [ACP v1 live](docs/designs/develop-acp-live-001.md) ([acceptance](docs/designs/develop-acp-live-001-acceptance.md), [Antigravity 1.5.26 report](docs/designs/develop-antigravity-001.md), [Claude Code report](docs/designs/develop-claude-001r.md)) · [Attach Claude Code](docs/attach-claude-code.md) · [Projects & tasks](docs/develop-tasks.md) · [Protected attempts](docs/designs/protected-attempt-execution.md) |
| Coordinate | [Roadmap (Nov 2026)](docs/designs/coordinator-roadmap-2026-11.md) · [Status](docs/designs/coordinator-status.md) · [Mission Board](docs/designs/coordinator-board.md) · [Studio F1](docs/designs/coordinator-studio-f1-002.md) · [E1](docs/designs/coordinator-assignment-implementation.md) · [E2](docs/designs/coordinator-assignment-e2-implementation.md) · [M1](docs/designs/coordinator-model-pool-m1-implementation.md) · [S1](docs/designs/coordinator-automation-s1-implementation.md) · [S2](docs/designs/coordinator-automation-s2-implementation.md) · [Consolidation](docs/designs/coordinator-consolidation-001.md) |
| Observe & compare | [Attachment](docs/attachment.md) · [Trajectories](docs/trajectory.md) · [Replay](docs/replay.md) · [Representation Explorer](docs/designs/observe-representation-explorer.md) · [Native GGUF capture](research/native-activation-capture/README.md) · [DSH importer](docs/dsh-native-importer.md) · [OMP observer](docs/develop-omp-observer.md) · [Private activity](docs/private-activity.md) · [Reasoning](docs/develop-reasoning.md) |
| Experiment & evolve | [Experiments](docs/experiments.md) · [Protected experiments](docs/protected-experiments.md) · [Protected model access](docs/protected-model-access.md) · [Staged change sets](docs/designs/protected-staged-changeset.md) · [Evolve](docs/evolve.md) |
| Architecture & status | [Architecture](docs/architecture.md) · [Concurrent event streams](docs/designs/event-store-concurrent.md) · [Store migration](research/event-store-concurrent/event-store-concurrent-001/MIGRATION.md) · [Frontend architecture](docs/studio-ui-architecture.md) · [Schema compatibility](docs/schema-compatibility.md) · [Detailed status](docs/status.md) · [Roadmap](docs/roadmap.md) · [Vision](docs/vision.md) · [Research index](docs/research-index.md) |

Neighbouring projects keep separate authorities: [Magpie](https://github.com/noctem-o/magpie) (claims, evidence and derived
standing), [Deadbolt](https://github.com/noctem-o/deadbolt) (authorising consequential actions),
[Cogitator](https://github.com/noctem-o/cogitator) (sealed run records) and [Buzz](https://github.com/noctem-o/buzz-prime) (a
shared workspace for people and agents). A record in one never grants authority in another. The earlier Pi-fork codebase is
archived at [endophasia-pi-legacy-deprecated](https://github.com/noctem-o/endophasia-pi-legacy-deprecated).

---

## Development

```sh
npm ci
npm run typecheck
npm run lint
npm run test:inventory
npm run test:fast        # sub-minute unit feedback loop
npm test                 # full suite (fast + browser + process)
npm run build
npm run test:package
```

The deterministic suite needs only Node and Git: no API keys and no model calls. Browser tests use Chromium (set `CHROME_BIN`
to choose it, or `ENDO_REQUIRE_BROWSER=1` to fail instead of skip). Host-capability suites (`ENDO_REAL_SCOPES=1`,
`ENDO_REQUIRE_ISOLATION=1`) are opt-in, one suite at a time. See [docs/testing.md](docs/testing.md).

## License

Apache License 2.0 ([LICENSE](LICENSE)). Copyright 2026 George Gallagher. Upstream components such as Pi keep their own
licences. The theme-aware logo (`docs/images/logo-*.svg`) and the earlier README title-plate artwork
(`docs/images/endophasia-plate-*.svg`, generated by [docs/images/source/plate.mjs](docs/images/source/plate.mjs)) are original
to this repository and covered by the same licence.

Published `0.1.0-alpha.1` and `0.1.0-alpha.2` were released under MIT, and that grant remains with those versions. The Apache
License applies to the source from the license-change commit onward.
