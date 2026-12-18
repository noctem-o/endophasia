# Endophasia Web (currently `endo studio`)

> **Current surfaces (28 November 2026, `d2024ac51`).** Studio has Observe, Compare, Develop, Evolve and Coordinator workspaces.
> `endo studio` is read-only across all of them. The paired `endo workspace open` host adds operator task metadata and the
> [Coordinator Mission Board](#coordinator-mission-board-paired-workspace-read-only), and `endo develop` adds the live Pi or Codex
> workbench. The paragraph that follows is the earlier status text, kept as history; the sections below it describe what ships.

Status (earlier text): **implemented in the source tree, read-only, Observe, Compare and Develop workspaces.** This is the browser interface, proposed to be named **Endophasia Web**. The current UI and CLI still say Studio; Capabilities and Evolve workspaces (and WORK, DREAM, a project/worktree view and a model-internal OBSERVE view) remain future directions; **DEVELOP exists only as a read-only session desk over recorded sessions** (below). Source builds include a read-only
**Observe workspace**: an overview of the recorded window, the runtime a Pi attachment recorded, the capability state with its reasons
and limits, the session timeline in storage order with an evidence-first inspector, and the condition of each source, all as recorded and
none of it inferred. Compare discovers and compares recorded Pi/DSH trajectories through the existing read-only APIs. Capabilities and Evolve remain marked "later" and show no records. It does not start,
steer or attach to anything.

`endo studio` remains the actual command; `endo web` is a proposed alias and does not work yet. A separate future Rust/GPUI native application would use the **Endophasia** product name. The implementation keeps its development names: the observation bridge is `cockpit/`, the
server `cockpit-http/`, the frontend `studio-ui/` (see [cockpit.md](cockpit.md), [cockpit-ui.md](cockpit-ui.md) and
[studio-ui-architecture.md](studio-ui-architecture.md)).

> **The frontend.** `endo studio` serves a React/TypeScript frontend, bundled at build time into the package (`dist/studio-ui/`) and
> checked against its manifest before anything starts. It replaced the earlier page (`dist/cockpit-ui/`), which `0.1.0-alpha.2` carries.

## Run it

Once a release includes Studio, nothing else is needed (no Git checkout, TypeScript, build step, network, model provider or
running agent). **`endophasia@0.1.0-alpha.1` is CLI-only.** Published `0.1.0-alpha.2` is the first version that includes
`endo studio`, with the **earlier browser page** in `dist/cockpit-ui/`. The **newer React frontend described below** is in
the source tree, not yet a published npm release. To try that version, build a tarball from a checkout
([install.md](install.md#build-and-test-a-tarball-from-a-checkout-contributors)) and install it; `endo` below is then the installed CLI:

```sh
endo studio                                   # the default store
endo studio --root ./recordings               # a store you name (or: endo studio ./recordings)
endo studio --port 8085                       # a fixed loopback port (default 0: the system picks a free one)
endo studio --root ./recordings --port 0
endo studio --help
```

It prints one line on stdout, the access address, and keeps running until you stop it with Ctrl-C (SIGINT) or SIGTERM:

```text
Endophasia Studio (read-only, loopback only): http://127.0.0.1:<port>/<capability>/
```

Open that address in a browser on the same machine. Nothing opens a browser for you.

From a **checkout** (development), the same server and frontend start with the following; `node dist/cli/index.js` is the same
command after `npm run build`:

```sh
npm run cockpit -- <store-root> [--key-file <path>] [--port <n>]     # builds the frontend, then starts it (a thin development entry)
npm run build:studio-ui && node cli/index.ts studio [<root>] ...     # the command itself, over the frontend just built
node scripts/seed-cockpit-demo.ts <empty-directory>                  # a demo store from the committed Pi recordings
```

## Arguments

| Argument | Meaning |
| :--- | :--- |
| `<root>` or `--root dir` | The store to read. Naming it both ways is an error, as for every command that takes a store. Default: `$ENDO_STORE_ROOT`, else `$XDG_DATA_HOME/endophasia/store`, else `~/.local/share/endophasia/store`; when the default is used, one line on stderr says which. A relative root is made absolute at launch with any `..` collapsed as written, as every `endo` command reads its root; that path is what the server reads (a link in it is the reader's to report: a dangling link is *unopenable*, not absent) and what Studio checks the key against, after following its links. |
| `--port n` | The loopback port, `0` to `65535`, written without leading zeros. `0` (the default) lets the operating system choose, so the address is different on every launch. |
| `--key-file path` | The comparison key Studio reads under. Default: `cockpit-digest-key` beside the installation digest key. The installation key (under any name) and a path inside the store are refused. |
| `--help`, `-h` | Print the help and exit 0. Wins over everything else on the line. |

Anything else is an invalid invocation: an unknown or repeated option, a second positional argument, a missing or empty value, a port
that is not canonical or is out of range, a root named twice, a leading single-dash word (`-x` is a mistyped option, not a store; name
such a store `./-x`). There is no `--host`, no `--open` and no remote option, on purpose. Invalid invocations and `--help` are decided
before anything is created or started.

## What it reads, and what it may write

- **The store is never written** and never created. A store that does not exist is shown on the page as *absent* (not as empty);
  neither the store nor its parent directory is created. The reader opens what the observation bridge opens and nothing else.
- **The one thing Studio can write is its own key.** On the first launch it creates `cockpit-digest-key` (32 random bytes, mode `0600`,
  in a `0700` directory) beside the installation key: `$ENDO_DIGEST_KEY_FILE`'s directory if that is set, else
  `$XDG_DATA_HOME/endophasia/`, else `~/.local/share/endophasia/`. It says so on stderr. Later launches reuse it byte for byte, so a
  refresh never needs a new key. It is a different file from the installation key, which Studio never reads, creates or changes, so
  the two comparison domains stay separate. `--key-file` is refused (exit 1, before anything is created) when it names the
  installation key under any name: the same path spelled through `..` or a linked directory, even when that key does not exist yet,
  or a second hard link to the file when it does. It is refused too when it lies inside the store being read, since creating it
  would write into the store (and create a store that was absent). Both are decided by the canonical place of the path (the real
  path of its deepest existing part, with a link whose target is not there yet followed by name) and, for an existing file, by the
  file system's identity of it, at launch. A path whose place cannot be established (a symbolic link that loops) is refused rather
  than guessed at. These are checks against a mistaken flag, not against a hostile file system: a link changed after launch is not
  re-checked, and on a case-insensitive file system two spellings of one place that differ in case are not told apart. Whoever can read the key can confirm guesses against the digests shown, as for any Endophasia key.
- If the port is taken, startup fails (exit 1) *after* the key was created; the key stays, and stderr said it was created.
  A missing page file, an invalid argument or `--help` creates nothing.

## The access address is a secret

The path segment after the port is a random 256-bit capability generated for this launch. The server answers nothing outside it, and
it stops working when Studio stops. Anyone who can read the address can read what the store records: do not paste it into a chat,
an issue or a log. Studio prints it **once**, on stdout, and nowhere else: not on stderr, not in an error, not in a stack trace. A
failure to start is a fixed sentence (or this program's own validation message), never the raw error.

Everything else about the server is the unchanged cockpit server ([cockpit.md](cockpit.md#the-local-http-server-implemented)): it
binds `127.0.0.1` only; it refuses a request whose `Host` is not exactly its own, whose `Origin` or `Sec-Fetch-Site` is foreign, whose
method is not `GET`, or whose path or query is not exactly one it serves; the page runs under a restrictive content security policy
with Trusted Types and loads nothing from anywhere else; there is no CORS, no cookie, no browser storage and no telemetry.

## Output and exit status

Unlike the other `endo` commands, Studio does not print a canonical-JSON document: it prints the address as a human line on
stdout and its notes on stderr. This is a deliberate exception for a long-running, human-facing command.

| Status | Meaning |
| :--- | :--- |
| `0` | Stopped by SIGINT or SIGTERM (the server closed and released its port; the process ended by itself), or `--help`. |
| `1` | Studio could not start: a frontend file missing from or altered in the installation, an unusable key, the port in use. No address was printed. |
| `2` | The invocation was invalid. Nothing was created or started. (Other `endo` commands report their own argument errors with status 1; Studio separates the two so a script can tell them apart.) |

Shutdown: the first SIGINT or SIGTERM closes the server once (open connections end, the listening socket is released) and the command
returns; further signals while it closes, or after, are absorbed. Studio never calls `process.exit` on this path, so a leaked socket,
timer or promise would keep the process alive and show up in the tests.

## What is in the package

`npm run build` compiles the command's import closure to `dist/` and bundles the frontend into a flat `dist/studio-ui/` with the same
builder the development launcher uses (`scripts/build-studio-ui.mjs`), after emptying `dist/`:

```text
dist/cli/index.js, studio.js, ...         the endo command; studio.js is loaded only for `endo studio`
dist/cockpit-http/host.js, server.js      the shared launcher and the server
dist/cockpit/**                           the observation bridge (a library)
dist/studio-ui/index.html, main-<hash>.js, main-<hash>.css, chunk-*.js, <lazy>.js, three .woff2 fonts, icon.svg,
               studio-ui.manifest.json    the frontend: bundled React, content-hashed, no source maps, and the manifest of every file's size and sha256
dist/licenses/studio-ui-third-party.txt   the licence notices of the bundled React and the two typefaces (outside the directory the server reads)
dist/research/fixture-keys/*.json         the two public synthetic fixture keys (unchanged)
```

The command finds the frontend relative to its own module (`../studio-ui/` from `dist/cli/`), never the working directory or the
environment, reads it into memory once and checks it is **exactly its manifest**, file for file and byte for byte, and that every
reference its files make is to a listed file beside it, before it touches a key or a socket. The server serves exactly those files by
name from memory; it is not a file server. Nothing is built, compiled or downloaded when you run it, and the installed package holds no
React and no bundler.

## Compare workspace

Merged PRs #69–74 provide the authoritative comparison presentation, recorded DSH import evidence and the guarded
raw-coordinate Compare API. The React workspace consumes candidate discovery and opaque selected comparisons:

- `GET /<cap>/api/v0/compare/candidates` returns the versioned, validated candidate presentation. Follow its optional
  `page.nextCursor` as `?cursor=<token>` while `page.hasMore`; pages are bounded to 100 rows, with a 10,000-candidate ceiling.
- Each row has explicit `source`, a privacy-safe display `session`, fixed `label`, `eligibility`, and an opaque `selector`.
  Use only `selectable` rows. `ambiguous` means multiple Pi recording attachments; `insufficient` includes incomplete or
  degraded native import evidence. Unknown/non-recording producers are excluded. No runtime success is inferred.
- Compare two selections with `GET /<cap>/api/v0/compare/selected/<source-a>/<selector-a>/<source-b>/<selector-b>`.
  Display aliases are never selectable coordinates. The existing raw-coordinate comparison route remains available unchanged.
- Selectors bind source kind, original identity and the full verified store generation under Studio's dedicated key. They
  resolve only against current verified evidence. Any append or rewrite invalidates held cursors/selections: on fixed
  `409 continuation-invalid` or a 404 selection, rediscover. An unchanged generation permits idempotent page replay.
- Store absence, damage and unopenable evidence refuse discovery; a verified empty store returns a complete empty list.
  No original DSH file, private path, arbitrary attachment name, raw runtime ID, source text or unsanitized exception is exposed.

Both routes are read-only and use the existing capability/Host/Origin/no-body guards and read-time budget. DSH checkpoint
claims concern recorded imports, not the external file's current state; missing usage/timing and different digest domains
retain their existing limitations. See [the detailed discovery contract](cockpit.md#compare-candidate-discovery).
Open **Compare** to discover the first page automatically. Select **Recording A** and **Recording B** explicitly, then press
**Compare recordings**. Source labels distinguish Pi and DSH; ambiguous and insufficient candidates are disabled with their
qualification explained. Self-comparison is allowed and identified as the same recording, not independent observations.
**Load next candidate page** is explicit; the workspace states loaded and total counts and whether more remain. It never
combines pages from different verified generations.

Lifecycle, tool calls, tool results and outcome each show their own authoritative EXACT, DIVERGED or UNAVAILABLE verdict.
Divergence includes the first index, common prefix, side lengths and A/B entries; an absent slot is distinct from a reported
null. Expand withheld text, keyed tokens and evidence details in place. Qualifications, tool-calls-against-inputs ordering,
runtime-reported usage and observer timing are separate sections. Deltas mean B minus A; unavailable values are never zero.
There is no overall verdict, cross-layer first divergence, fabricated event pairing, controlled-equivalence claim or causal
explanation. DSH requests and recovery-written closers retain their qualified meanings.

A 404 selection or 409 continuation clears incompatible inventory, selections and results and offers **Rediscover recordings**;
that refusal alone does not prove a mutation. Malformed or unsupported responses are refused by the frontend wire gate.
Transient failures show fixed messages and clear the applicable result. A 429 disables read actions until the server's pause
ends, then permits explicit retry; it never retries automatically. Cancel a pending request explicitly, or leave Compare to
cancel it. Late responses cannot overwrite newer selections or generations. Completed state survives workspace navigation;
returning to Observe makes no additional snapshot request. The Observe Refresh/keyboard shortcut operates only in Observe.
Controls retain native keyboard behavior, labels and focus; the layout stacks at narrow widths and respects reduced motion.

This is a source-build and tested-tarball capability. Registry artifacts `0.1.0-alpha.1` and `0.1.0-alpha.2` do not contain this
React Compare workspace. No backend semantics, persistence, polling, runtime control or write API was added.

## Develop workspace (read-only session desk)

Open **Develop** to browse the recorded sessions in the store and read one: which recordings exist and which source (Pi or DSH) recorded
each, what the recorded events say it did, and where that stops. It reads through two new GET routes (`develop/sessions`,
`develop/session/<selector>`; contract in [cockpit.md](cockpit.md#develop-session-desk-projection-implemented)) and adds no write
path, no polling and no execution authority. Nothing here starts, attaches to, prompts or steers an agent; **an agent session and a
recording are not the same thing, and this page lists recordings.**

- **Sessions (left).** Grouped by source (Pi recordings, DSH recordings). A row shows the alias, the lifecycle state **as recorded**
  (`running · as recorded` means a run was open at the last recorded event; the page does not check that a process exists), event, run
  and last-outcome counts. Ambiguous and insufficient recordings are listed with their reason and cannot be selected. Filters (alias text,
  source, recorded state) apply to the loaded list only and say so; **Load next sessions** is explicit. *Project: unavailable* is shown
  once: the recorded evidence does not establish a project, so none is guessed.
  On a per-attachment store, **Reload list** refreshes the attachment picker as well as the selected stream's session list.
  It keeps a still-listed attachment selected. If discovery fails, Develop marks the inventory unavailable and keeps the last
  picker, if there is one, so you can reload in place.
  Nothing is read from such a store until you choose a recording, and the list says so. If the chosen recording holds sessions that
  are neither Pi nor DSH (ACP, for example), the list gives their number; their structure is in Observe.
- **Activity (centre).** The selected recording's counts and positions, the producer clock of its last event (labelled; it is not an
  order and not "now"), tool calls and results reported as errors, then its events in storage order with position, producer clock,
  category, kind, producer, how the presented fields are known (the OBS/REP/DER/N-A marks) and flags. Category chips and *Flagged only*
  filter the loaded events; **Load next 100 events** is explicit. Tool arguments, results, prompts and paths are withheld by design.
  *Open in Observe* sets Observe's session filter and reads from just before the session's first event (Observe shows its own window
  and may need paging). On a per-attachment store, a recorded handoff checks that the session still starts at the requested
  stream-local position; a live handoff looks for the broker-reported session within that attachment's verified recorded prefix.
  If Observe cannot locate that anchor, it says the handoff is unavailable rather than opening unrelated evidence. This does not
  retarget the live workbench. *Open in Compare as Recording A* switches to Compare and preselects the recording there only if
  Compare lists it as selectable; otherwise it says nothing was preselected.
- **Inspector (right).** For the session: identity (source, alias, attachment where grounded, project and process-now both shown as
  unavailable and why), the recorded lifecycle and its counts, the event-log condition and position it was read under (a degraded log is
  stated), per-run usage as the runtime reported it (never summed; a missing figure is "not reported", never zero), fields the runtime did
  not report, and evidence positions. Selecting an event shows Observe's event inspector for it.
- **States.** Loading, absent store, empty list, degraded log, filter with no match, failed read (last good read kept, marked *not
  current*), pacing (429, controls lifted at the server's time, never retried), and a selection the log no longer supports (404/409:
  the held inventory, selection and activity are discarded and **Refresh** rediscovers; that refusal alone does not prove a mutation).
- **Narrow screens (under 1024 px).** One stage at a time: sessions, then activity, then details, with a breadcrumb; Escape steps back;
  an event opens in a dialog. Between 1024 and 1360 px the navigator sits beside the activity with the inspector under it.
- **Keyboard.** Arrow keys, Home and End move between session rows and between event rows; Enter and Space select; every control keeps
  native focus. Reduced motion is respected (nothing here is animated).

Not in this slice: project or worktree association, Git changes, live process or attachment detection, live activity, steering, queueing,
stopping or launching anything. Those are separate, later changes.

## Live workbench (opt-in; the boundary that can request agent work)

> **Note (28 November 2026):** the heading once called this "the one writable boundary". The paired `endo workspace open` host also
> writes, but only operator task metadata, and it has no prompt, steer, stop or dispatch route. The workbench also serves Codex
> (`endo develop --harness codex`), and both hosts now show project worktree changes, so "project or worktree views" in the list below is out of date.

`endo studio` is read-only and stays so: its server has no command route. A live session is worked with through a **separate,
explicitly enabled** process, the one that owns the Pi child:

```sh
endo harness attach <root> --control --workbench      # needs a real terminal; prints a private address and a pairing code
```

It serves the same Studio page on its own loopback address. Open **Develop**: a **Connected** row appears for the live session,
with the state the broker reports (connected, run active or idle, disconnected, or *connection unknown* when it cannot be reached;
never inferred from recordings). The page can **read** the live conversation and **request** one new prompt; it cannot approve it.

- **Pairing.** The terminal shows a one-time code; type it into the page to get a grant (held in page memory only; one grant at a
  time; expires; a new pairing replaces it). Type `pair` in the terminal for a new code. The grant is never in a URL, cookie or storage.
- **Approval.** A requested prompt waits until you type its exact phrase (`APPROVE PROMPT <digest>`) **on the attached terminal**,
  where the whole prompt is shown. Anything else declines it. The page shows *Waiting for you to approve it in the attached terminal*,
  then *Approved. Sending*, then *Accepted by the runtime*: acceptance is Pi's reply, never completion; follow the run in the
  conversation. An ACP agent gives no such reply, so there the page says *Sent to the agent*. If Pi's reply is not seen (a timeout, a lost connection) the page says *Sent, but the runtime's reply was not seen* and
  asks you to check the conversation before sending another: only Pi's own refusal is shown as *Not sent*. A prompt is only sent when the session is connected and idle; the gate is checked again at the moment of sending.
- **The conversation** is a private, in-memory view of what the attached process has received: your prompts and the assistant's text
  (tagged *live · private, cleared at session end*), inspectable Pi-reported tool activity (three or more calls in a row fold), and run markers.
  Only [narrow projections of tool arguments and output](develop-workbench.md#inspecting-tool-reports) are shown. It is never written to the event store or served by any read route. Pi keeps
  its own session file; that is Pi's retention.
- **Records.** Each prompt leaves its own chain in the store, by keyed digest only: `workbench.prompt-proposed`, `-authorized`
  (allow or deny, confirmation `terminal`), `-dispatched`, `-accepted`, or `-refused` with a reason. It is not an intervention.
- **Not here.** a weaker approval mode, a shell, a PTY, raw RPC, attaching to a
  Pi another tool started, project or worktree views.

Design, threat model and slicing: [develop-workbench.md](develop-workbench.md).

## Evolve — Protected Experiment Inspector (read-only, opt-in)

Studio's **Evolve** workspace is a strictly read-only projection of completed protected experiments (`endo experiment protected-run`).
It is **opt-in only** and reads nothing unless the operator explicitly names a directory at launch:

```sh
endo studio --protected-runs /path/to/completed-runs
```

When `--protected-runs` is omitted, `/api/v0/evolve/experiments` returns a fixed absent constant (`available: false`), Studio never
scans `$HOME` or exposes historical research artifacts automatically, and Evolve explains how to configure a source.

- **Supported versions.** Reads `endo.protected-run.v0` through `v3` (offline fixed-path, model-connected fixed-path, offline
  staged-changeset, and model-connected staged-changeset runs), producing `endo.protected-report.v0` / `v1` parity via the shared
  independent reader (`adapters/sandbox/protected-report.ts`). Any unknown or malformed `schemaVersion` is reported explicitly as
  `unsupported-version` or `invalid` and refused on detail reads — never partially interpreted or treated as a pass.
- **What the inspector can establish.** Exact parity with `endo experiment protected-report`: run identity, spec SHA-256, seed,
  isolation and declared model-access declarations, the Task × Condition matrix (`planned`, `attempted`, `notAttempted`, `qualified`,
  `passed`, `failed`, `failedWithoutSubmission`, `failedBelowMinimumExchanges`, `retries`, `attrition`), and independently verified
  per-attempt provenance (trial schema version, `recordSha256`, preflight status, evaluator digests/cases, submission or
  staged-changeset verification digests, model-recording verification counts, and invalidating conditions). Evaluated candidate
  correctness and agent process completion remain separate fields (a candidate that passed evaluation while its agent timed out
  afterward is displayed as both).
- **What the inspector cannot establish.** Evolve cannot execute, rerun, reproduce, edit, or delete experiments. It does not prove
  authorship, does not prevent same-uid host modification between runs (tampering is detected on re-hashing, not prevented), and
  never treats model transcripts as proof of behaviour.
- **Refused, missing, or tampered evidence.** Missing `record.json` files, digest mismatches, coordinate mismatches, symlinked
  records, failed model-recording verification, or tampered staged change sets stay explicitly listed in the **Refused or invalid
  records** panel and count as `record-refused` attrition. Missing per-attempt fields display `UNAVAILABLE` rather than being
  inferred from aggregates.
- **Privacy & capability URL disclosure.** Anyone holding Studio's private loopback URL while `--protected-runs` is enabled can
  read the presented projection: run IDs, relative directory labels, spec/profile/evaluator/changeset digests, declared model
  upstream and model name, Task × Condition counts, refused-record relative paths/reasons, and per-attempt provenance metadata.
  Raw host filesystem paths (`agent.directory`, `evaluator.file`, absolute run paths), hidden evaluator cases, model digest keys,
  relay secrets, and private model transcripts are never served. Studio never writes to `--protected-runs` (and refuses to start if
  `--key-file` resolves inside it).

## Coordinator Mission Board (paired workspace, read-only)

Served only by the paired `endo workspace open --project <id>` host, for the project bound to that launch. `endo studio` and the live
workbench gain no Coordinator read grant. Every endpoint is `GET`, takes no query or project selector, re-checks the capability URL
and pairing grant after its asynchronous reads, and runs one read at a time per host within fixed size caps.

| View | Reads | Shows | Never |
| :--- | :--- | :--- | :--- |
| **List / Columns** | `endo.coordinator-status.v0` | Tasks by the operator's phase, latest verification and gaps, recorded sessions and their basis | Decides phase or verification meaning; shows check arguments, transcripts or command output |
| **Lanes / Graph** (E2) | `endo.coordinator-coordination.v0` | Participants and roles, execution standing, offline liveness, operator-declared dependency edges, worktree conflicts, candidates, advisory reviews | Infers edges, claims live state, or offers drag-to-dispatch or any mutation |
| **Attention** (F1) | Status, coordination and `endo.coordinator-studio-operations.v0` | Four tiers (hazard, blocker, verification, observation) from `endo.coordinator-attention-rules.v1`, each item split into Observed, Rule consequence and Not established | Calls a model; presents its ranking as an optimal plan |
| **Resources** (F1) | Recorded S1 observations (`liveProbed: false`) | Endpoint readiness as recorded, self-reported model names, allowance windows, freshness | Probes endpoints or wakes or loads a model; equates reachable with ready, or unknown with zero |
| **Schedules** (F1) | S1 ledger and this project's S2 schedules | Schedules, fires, lease, authorisation and budget standing | Executes a tick, acquires a lock or installs a timer (`executesSchedules: false`) |
| **Advisory** (F1) | This project's S2 briefings and proposals | Briefings, refusals, withholding, model provenance, token charges, proposal standing | Accepts, dismisses or executes a proposal (deferred to F2), or lets a failed briefing hide deterministic state |

Refresh is manual by default. An opt-in 30-second auto-refresh issues one read at a time, discards obsolete replies, pauses while
the tab is hidden and stops on grant loss. There are no WebSockets or server push. S2 history and per-project records are filtered to the launched project. Store-level S1 schedules and resources and whole-host counts
of unlisted sessions are shown on purpose, and foreign project ids and absolute paths in detail strings and briefing answers are redacted. Design and limits:
[Mission Board](designs/coordinator-board.md), [E2](designs/coordinator-assignment-e2-implementation.md) and [Studio F1](designs/coordinator-studio-f1-002.md).
To see it with synthetic data and no model, run `node scripts/demo-coordinator-studio-f1.mjs`.

![Coordinator Mission Board, Attention view at 768 px wide, synthetic fixture](images/coordinator-f1-attention-768.png)

## Limits

- Four workspaces — Observe, Compare, Develop, and Evolve — all read-only in `endo studio` (the Coordinator workspace is served only by the paired `endo workspace open` host, above) (Develop gains a live conversation and governed prompts only when served by `endo harness attach --control --workbench` or `endo develop`; Evolve reads only an explicitly configured `--protected-runs` directory). Research and Hardware are explicit placeholders; there is no Capabilities workspace any more. No steering, no attachment management, no push or live view: the frontend reads when it opens and
  on explicit Observe refresh, Compare discovery/comparison, or Evolve refresh actions. A read re-validates the whole history ([cockpit.md](cockpit.md): about 1.3 s at 50,000 events).
- Loopback only: it cannot be reached from another machine, and there is no option to change that.
- No daemon, service or auto-start; no browser launcher (a future `--open` is possible and not present).
- Verified on the CI platform (Ubuntu 24.04, Node 22.19.0 and the newest 22.x) by the installed-tarball smoke test
  (`npm run test:package`), which runs the installed `endo studio`, fetches its page, assets and API, refuses foreign origins and
  hosts, fails to start on a taken port or a damaged page, stops it with SIGINT and SIGTERM, survives SIGKILL with the store and key
  untouched, and checks the store is byte-for-byte unchanged; it also drives the installed frontend in Chromium over a populated, an absent
  and a torn-tail store, at desktop and narrow widths (required in CI, skipped locally when there is none). The evidence and its limits: [release-0.1.0-alpha.2.md](release-0.1.0-alpha.2.md).
