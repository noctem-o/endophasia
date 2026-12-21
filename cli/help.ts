/**
 * `endo --help` and `endo --version`. Both are pure: they read the package manifest and print, creating no store, key
 * or configuration. The version is the package.json version, found by walking up from this module, so it is the same
 * file in a checkout (cli/) and in the built package (dist/cli/): it cannot drift from the manifest.
 */

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/** The version in the nearest enclosing package.json named "endophasia". */
export function endoVersionV0(from: string = dirname(fileURLToPath(import.meta.url))): string {
	for (let dir = from; ; dir = dirname(dir)) {
		try {
			const manifest = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as {
				name?: unknown;
				version?: unknown;
			};
			if (manifest.name === "endophasia" && typeof manifest.version === "string") return manifest.version;
		} catch {
			// no readable manifest here: keep walking
		}
		if (dirname(dir) === dir) throw new Error("cannot find the endophasia package.json to read the version from");
	}
}

export const ENDO_USAGE_LINE_V0 =
	"usage: endo <doctor|status|store|events|ingest|ledger|artifacts|harness|develop|codex|acp|dsh|trajectory|digest-key|studio|workspace|proxy|replay|experiment|steer|project|task|attempt|assign|dep|candidate|worktree|review|coordinator|schedule|scheduler|resource|advisory> ...";

export const ENDO_DEVELOP_USAGE_V0 =
	"usage: endo develop [<root> | --root dir] [--harness pi|codex|acp] [--cwd dir] [--project id] [--mode everyday|strict|protected] [--protection none|workspace|restricted] [--confirm phrase|short] [--join directory]\n" +
	"       Pi: [--pi path] [--provider p --model m] [--tools a,b|none]\n" +
	"       Codex: [--executable path] [--model id] [--effort level] [--sandbox mode] [--ephemeral]\n" +
	"       ACP: --agent-command <cmd> [--agent-arg <arg>]... [--env-pass <VAR>]... [--attachment id] [-- <agent-args...>]";

export const ENDO_CODEX_SESSION_USAGE_V0 =
	"usage: endo codex session [<root> | --root dir] --cwd <dir> [--attachment id] [--executable path] [--model id] [--effort level] [--sandbox mode] [--ephemeral]\n" +
	"       --workbench [--project id] [--mode everyday|strict|protected] [--protection none|workspace|restricted] [--confirm phrase|short] [--join directory] (defaults --cwd to the current directory)\n" +
	"       --reviewer (with --sandbox read-only: a session that refuses every native Codex escalation for its whole life; read-only assignments are dispatched only from one. With --workbench it is Strict: no page is given session authority, and --mode everyday or protected is refused)";

export const ENDO_ACP_SESSION_USAGE_V0 =
	"usage: endo acp session [<root> | --root dir] --agent-command <cmd> [--agent-arg <arg>]... [--env-pass <VAR>]... --cwd <dir> [--attachment id] [-- <agent-args...>]\n" +
	"       --workbench [--project id] [--mode everyday|strict|protected] [--protection none|workspace|restricted] [--confirm phrase|short] [--join directory] (defaults --cwd to the current directory)";

export function endoIsHelpV0(argv: readonly string[]): boolean {
	return argv.length === 1 && (argv[0] === "--help" || argv[0] === "-h");
}

export function endoHelpV0(): string {
	return `endo — Endophasia, an experimental research instrument (alpha; not a stable product).

Endophasia attaches to an existing agent harness and records what it observes. It does not replace the harness.
Pi is installed and managed separately: endo never installs, upgrades or patches it.

Usage: endo <command> [arguments]
       endo --help | --version

Read-only inspection (create no store, directory or key):
  doctor [--root dir] [--pi path] [--json]   first-run diagnosis: Node, Pi discovery, store/key locations, recorded evidence
  status <root>                      summarise a durable store
  events <root> [--stream legacy|attachment:<id>] [--limit n] [--after sequence]
                                     defaults to legacy; pages from a migrated root carry stream standing and coverage
  ledger <root>
  artifacts <root>
  harness status <root>              recorded runtime identity and capability state
  harness overview <root>            recorded sessions and their lifecycle
  trajectory show <store> <session>  project a recorded trajectory
  trajectory diff ...                compare recorded trajectories
  digest-key id                      show which comparison-domain key would be used
  dsh loss-accounting                static native DSH mapping/fidelity contract; no store or key needed

Interactive, read-only with respect to the store (long-running; stop it with Ctrl-C):
  studio [<root>] [--root dir] [--port n] [--key-file path]
                                     Endophasia Studio: a read-only browser interface on 127.0.0.1, behind a private address
                                     printed once. Writes nothing to the store; the first launch creates its own digest key.
                                     Prints a human line, not a JSON document. "endo studio --help" for details.

Interactive, writes only DEVELOP task metadata, and only from a paired page (long-running; stop it with Ctrl-C):
  workspace open [<root> | --root dir] --project <id> [--port n] [--key-file path]
                                     the project's tasks, attempts, receipts and attention overview in a browser on 127.0.0.1,
                                     with NO agent running: no Pi, model or provider. After pairing (a code printed here), the page
                                     can create and edit tasks and set statuses. It cannot prompt, steer or stop an agent, or run
                                     anything. "endo workspace open --help" for details (docs/designs/workspace-host.md).

Commands that write to a store:
  ingest <root> <file> [--attachment id]   append an event with producer endo.ingest to an existing store
  store status [--root dir]         inspect store format and legacy seal (read-only)
  store migrate --root dir --to per-attachment-v1 [--commit]
  store init --root dir --format per-attachment-v1
  store identity <inspect|adopt|recover|enroll> --root dir ...
                                     inspect or explicitly enroll post-sentinel E4 store identity (mutations default to dry-run)
  dsh import [<root> | --root dir] <session-directory> [--attachment id]
                                     cold-import one explicit DSH session directory; never starts or controls DSH
                                     Prints a canonical-JSON import report: imported/unchanged exit 0; refused exit 1.
                                     Operational/argument failures exit 1 on stderr with no report. Creates the installation
                                     key if absent; requires an existing store. One writer per stream (per root on legacy).
  harness identify|check <root> ...  observe a Pi executable (local protocol checks; no model call)
  project add [<root> | --root dir] --name <name> --path <directory>
                                     register a project (an explicit statement that this directory is this project) for DEVELOP;
                                     writes <root>/develop/tasks.json, never the event store. Nothing runs and nothing is opened.
  project list | task list|add|status|show ...
                                     the operator's project and task metadata (docs/develop-tasks.md)
  task link ... --source omp-saved --session <omp-id> --omp-sessions <dir>
                                     reference an Oh My Pi saved session from a task, after reading that directory read-only;
                                     a reference grants no control. task unlink removes one
  task upgrade [--apply]             show the task file's version; --apply rewrites a v0 file as endo.develop-tasks.v1
  attempt prepare ... --project <id> --task <id> --objective <text> [--constraints <text>] [--report-back <text>]
                                     record one work attempt on a task; it sends nothing (docs/designs/develop-work-attempts.md)
  attempt brief ... --attempt <id>   print the attempt's brief, plain text to copy into any coding agent yourself
  attempt handoff|report|abandon ... record, once each, your own statement: handed over, what was reported (not verified), stopped;
                                     the task's status is unchanged. attempt list|show read them
  attempt check ... --attempt <id> [--cwd <dir>] [--timeout <s>] [--keep-output] -- <executable> [args...]
                                     run YOUR command (no shell) at the top of a clean, committed working tree of the attempt's
                                     project and record what was observed as a receipt; exit 0 passed, 3 failed, 4 inconclusive,
                                     2 refused (nothing ran), 5 ran but not recorded. A receipt is not acceptance: no status moves
                                     (docs/designs/develop-verification-receipts.md). Standard output is hashed; --keep-output also
                                     stores its first 8 KiB, so a behavioural check can show where it differs
                                     (docs/designs/develop-behavioural-checks.md)
  attempt receipts ... --attempt <id> [--cwd <dir>] | attempt receipt ... --receipt <id> [--cwd <dir>]
                                     read receipts, each compared with HEAD of --cwd (default: the project's registered path)
  attempt evidence ... --attempt <id> [--cwd <dir>]
                                     read one attempt's records together: what was sent, what Pi reported, the latest check of each
                                     command and whether it still applies to --cwd, the task's status moves, and what is missing.
                                     Read-only; names no revision as the attempt's result (docs/designs/develop-attempt-evidence.md)
  attempt bridge ... --attempt <id> [--cwd <dir>] [--protected-run <dir> [--spec-pin <sha256>] [--trial <t>/<c>/<n>]]
                                     read-only end-to-end evidence bridge across task, attempt, authorisation, dispatch, run,
                                     working-tree provenance, optional protected-experiment candidate/evaluation, ordinary receipts
                                     and operator decision. Separates verified observations from advisory review suggestions, never
                                     fabricates missing cross-space links, and labels workstation H0 BLOCKED (docs/designs/develop-evidence-bridge.md)
  attempt observe ... --attempt <id> [--cwd <dir>]
                                     record what Git shows of the attempt's working tree now (HEAD and each changed path's blob id;
                                     no contents). The live workbench records one just before a send and one when the run ends.
                                     Not authorship (docs/designs/develop-candidate-provenance.md)
  attempt provenance ... --attempt <id> [--cwd <dir>]
                                     read the observations: what changed between them, whether the tree now and the commits checked
                                     hold the same content as the last one. Read-only
  attempt protected-run ... --attempt <id> --template <spec.json> --out <new dir>
                                     run ONE prepared attempt once through the protected runner (staged v2/v3 template, one task,
                                     one condition, one trial; the brief becomes /agent/prompt.txt). Shows the operation and its
                                     digest, runs only after its phrase is typed on the controlling terminal, then seals a
                                     controller binding when termination is confirmed and the candidate re-verifies. Never
                                     retried, never unprotected, applies nothing, changes no status; evaluation is experimental
                                     and non-authoritative, workstation H0 BLOCKED (docs/designs/protected-attempt-execution.md)
  coordinator status [<root> | --root dir] [--project <id>]... [--stale-after <seconds>] [--quiet]
                                     read-only Coordinator status: tasks by the operator's status, their latest verification
                                     and evidence gaps, sessions as active or last-observed with agent-reported vs
                                     controller-observed activity, explicit vs unknown session/task relationships, and the
                                     freshness of each. Writes nothing, grants nothing (docs/designs/coordinator-status.md)
  coordinator brief [<root> | --root dir] --project <id> [--pool <config.json> [--member <memberId>]] [--quiet]
                                     derive a local-model briefing from read-only status evidence for one project; with
                                     --pool, the model is the highest-priority eligible member of a local model pool, or
                                     exactly --member (never switched). Advisory only (docs/designs/coordinator-model-pool-m1-implementation.md)
  coordinator pool check [--pool <config.json>] [--quiet]
                                     zero-token health observations of the pool's local members (M0's endpoint without
                                     --pool) and the member a briefing would select now. Never requests a completion
  coordinator coordination [<root> | --root dir] --project <id>... [--quiet]
                                     read-only coordination projection (endo.coordinator-coordination.v0): assignments,
                                     dependency satisfaction and reasons, candidates (identity, current vs superseded, live
                                     workspace, candidate-bound receipts) and worktree conflicts. Liveness is never observed;
                                     readiness is not permission (docs/designs/coordinator-assignment-implementation.md)
  assign <create|supersede|revoke|close|bind|unbind|link|reconfirm|clear-hazard|list|show|observe|evidence> [<root> | --root dir] ...
                                     the operator's coordination intent in develop/coordination.json: which participant is
                                     intended to do a task, in which worktree, with which (operator-declared) session. Every
                                     change names a revision; create, supersede and reconfirm also need --task-revision, and
                                     clear-hazard also needs --evidence-digest from assign show. An assignment is not an authorisation: nothing is dispatched,
                                     prompted, approved, interrupted, checked out or stopped; ending one stops nothing
                                     observe --attempt records the authorised worktree's Git state once, after a governed
                                     dispatch's run (at the operator's command); evidence --attempt reads declared intent,
                                     controller observations, harness and agent reports and acceptance apart, with gaps.
                                     Read-only is never shown as enforced: no write boundary is observed
  dep <add|decide|withdraw-decision|remove|list> [<root> | --root dir] ...
                                     task dependencies within one project (operator-task-done, candidate-declared,
                                     candidate-has-passing-receipt, operator-decision), cycle-checked; satisfaction is
                                     computed when read, never stored, and grants nothing; decide needs --prerequisite-revision
  candidate <declare|declare-protected|select|list> [<root> | --root dir] ...
                                     immutable candidates: a full commit id resolved to its tree in the project's repository,
                                     or an established protected candidate; the current one is an explicit selection, never
                                     task acceptance
  worktree <register|unregister|list> [<root> | --root dir] ...
                                     explicit operator registration of eligible sibling Git worktrees (same repository,
                                     canonical path and pointer validated); never creates, checks out, or deletes worktrees
  review <record|list|show> [<root> | --root dir] ...
                                     project-scoped write-once structured advisory reviews bound to exact candidate identity;
                                     advisory agent evidence only, never promoted to host verification receipts or acceptance
  schedule <add|list|enable|disable|remove> [<root> | --root dir] ...
                                     operator-controlled durable schedule ledger (<root>/develop/automation/schedules.json);
                                     read-only observation actions only in S1; starts no background service
  scheduler tick [<root> | --root dir] [--pool <config.json>] [--lease-ttl <s>] [--budget <s>] [--quiet]
                                     run ONE bounded, zero-LLM deterministic observation pass with durable lease fencing;
                                     grants no execution authority, dispatches nothing, and never holds session-attachment.lock
  scheduler print-systemd-unit [<root> | --root dir] [--endo-bin <path>] [--pool <path>] [--cadence <spec>] [--json]
                                     print an opt-in example systemd --user service and timer to stdout only; never installs
                                     or activates units or modifies host configuration
  resource <declare-window|list> [<root> | --root dir] ...
                                     declare an operator-estimated provider allowance reset window or inspect recorded
                                     resource observations with live freshness; never touches provider credential stores
  advisory <add|enable|disable|remove|authorize|revoke|tick|list|fires|briefings|proposals|ack|dismiss> [<root> | --root dir] ...
                                     S2 scheduled advisory briefings: disabled by default, one explicit grant per schedule revision
                                     with turn, token and wall-clock ceilings; proposals are untrusted and grant nothing
  steer <propose|authorize|apply|status|close> <root> ...

Commands that run a prompted agent session or an experiment:
  develop [<root> | --root dir] [--harness pi|codex|acp] [--cwd dir] [--project id] [--pi path] ...
                                     the live workbench, in one word: "harness attach ... --control --workbench", without --prompt.
                                     Needs no registered project and no task. Pair the page with a code this terminal marks as carrying
                                     authority ("control") and it sends prompts, steers, queues and interruptions without asking here for the
                                     rest of the session; until then, and for everything else, each request is approved on this terminal.
                                     With --harness codex (or "codex session --workbench"), the same, on a live Codex App Server session: native
                                     Codex approvals stay one-time and are never covered by that authority.
                                     With --harness acp --agent-command <cmd> (or "acp session --workbench"), launches an explicit ACP v1 agent
                                     process directly (idle-only prompts; native ACP permission requests stay one-time on this terminal).
                                     [--mode everyday|strict|protected] the interaction mode (default everyday; "strict" approves every send here;
                                     "protected" is everyday with the restricted protection profile)
                                     [--protection none|workspace|restricted] what must bound the agent. A profile that is not observed as
                                     enforced starts nothing at all, rather than running with a weaker one
                                     [--authority-lifetime 30m] [--authority-max-sends 5] optional ceilings on paired session authority
                                     [--confirm phrase|short] short: a request may be approved by the four-character code this terminal
                                     shows for it (never for an attempt). See research/develop-ux/DEVELOP-UX-002.md
                                     On a Pi or Codex terminal, "dispatch <assignmentId> <attemptId>" sends an assignment's prepared attempt
                                     through the governed dispatcher: the plan and brief are shown whole and sent once only after its own
                                     APPROVE ATTEMPT phrase (new random code each time) is typed there; never by a session authority, never
                                     retried; "binding" prints this session's "endo assign bind" flags. ACP refuses dispatch
  harness attach <root> ...          start a Pi session
                                     with --control --workbench --project <id>, type "attempt <id>" on that terminal, or use the
                                     paired page's Task view, to ask to send a prepared attempt's brief to this Pi session as a new
                                     prompt: it is shown whole on that terminal and sent only after you type its APPROVE ATTEMPT
                                     phrase there, at most once per attempt, never retried (docs/designs/develop-attempt-execution.md,
                                     docs/designs/develop-attempt-workbench.md). "attempt show" then reads what the session recorded
  harness study <root> ...           a live study: requires --authorize-live-study
  experiment <run|report> ...
  experiment protected-run <spec> --out <dir> [--retry-interrupted] [--max-attempts n]
                                     a protected experiment: each attempt runs in a Bubblewrap sandbox checked from inside
                                     before it starts, and is judged by a separate evaluator sandbox; refuses rather than run
                                     unprotected (docs/protected-experiments.md). A version 1 spec is model-connected: one
                                     declared local model, reached only through a recording relay of the attempt's own
                                     (docs/protected-model-access.md §9)
  experiment protected-report <dir>  every planned trial, attempt and attrition of a protected run, read independently
  replay, proxy <record|replay> ...
  A prompted agent session can call the model provider Pi is configured with, and may incur cost. Live studies are
  explicit, authorised operations; nothing runs one implicitly.

Run a command family without arguments (for example "endo harness") to see its usage. Each command that succeeds
prints one canonical-JSON document on stdout (except "doctor", which prints a human report unless given --json); errors are one line on stderr with exit status 1. Exit status 2 means
the invocation itself was invalid (unknown or missing command; for "studio", also invalid arguments, which it refuses before
creating or starting anything, where other commands report their argument errors with status 1).

The store: every command that takes <root> also takes --root dir, or neither (the default store). Naming it both ways is an
error. Default store (reported by doctor): $ENDO_STORE_ROOT, else $XDG_DATA_HOME/endophasia/store, else
~/.local/share/endophasia/store. A command that uses the default says so on stderr.

The installed Pi loop (Pi installed separately; --pi path selects an executable, --cwd dir its working directory, which is
independent of the store):
  1. endo doctor                                  diagnose the installation
  2. endo harness check [--pi path]               fingerprint Pi and run the local checks (no model call)
  3. endo harness attach [--pi path] [--cwd dir] --prompt "..." [--provider p --model m]
                                                  record one session; the prompt may incur provider cost
  4. endo harness status | overview               recorded identity, capability evidence, session lifecycle
  5. endo trajectory show <pi-session-id>         project the recorded trajectory (attach prints the id and these commands)
Acceptance of a prompt is not completion: attach reports whether Pi accepted it and whether the run was seen to settle.

Requires Node >= 22.19.0.
`;
}

/** `endo studio --help`: pure, like `endo --help`. */
export function endoStudioHelpV0(): string {
	return `endo studio — Endophasia Studio: a read-only browser interface over a recorded store.

Usage: endo studio [<root>] [--root dir] [--port n] [--key-file path] [--omp-sessions dir] [--representations dir] [--join directory [--project id]]
       endo studio --help | -h

Starts a server on 127.0.0.1 only and prints one private access address for this launch; open it in a browser on this machine.
Without --join, Studio shows recorded runtime identity, capabilities and session timelines without any live control routes.
With --join, it can route to sessions that their controlling terminals explicitly join. Studio itself writes nothing to the store.
It starts no harness or model and calls no provider. Each joined terminal keeps its own pairing and approvals.

Arguments:
  <root> | --root dir    the store to read; naming it both ways is an error. Default: the default store ($ENDO_STORE_ROOT, else
                         $XDG_DATA_HOME/endophasia/store, else ~/.local/share/endophasia/store), reported on stderr. A store
                         that does not exist is shown as absent and is never created.
  --port n               the loopback port, 0 to 65535, written without leading zeros. Default 0: the operating system picks
                         a free port, so the address differs on every launch.
  --key-file path        the comparison key Studio reads under. Default: cockpit-digest-key beside the installation digest key
                         (see "endo digest-key id"). It may not be the installation key, under any name, nor lie inside the store.
  --join directory       Linux only. Create a new owner-only directory for independently launched terminals. Use the same
                         directory with "endo develop --join", and keep the default Studio digest key in all terminals.
  --project id           With an explicit store and --join, also start the independent loopback observation shell for an
                         enrolled E4 project. In a joined terminal with the same explicit project, use observe connect,
                         then follow both terminal prompts. Lifecycle access never authorizes control.
  --omp-sessions dir     also show Oh My Pi's saved sessions from this directory (OMP's default is ~/.omp/agent/sessions; a
                         profile or --session-dir moves it). Read-only and metadata only: counts, states, OMP's tool names, model names,
                         never a message, a title or a path. It is a snapshot of OMP's files each time the page asks, not a
                         connection: it cannot control OMP or tell whether OMP is running. Nothing is written there.
  --representations dir  read recorded representation capture artifacts (*.json, endo.observe-representation-capture.v0) from
                         this directory for Observe's Representation Explorer. Read-only; if omitted, Studio checks
                         <root>/representations when it already exists and creates nothing.
  --protected-runs dir   read completed protected experiment runs (endo.protected-run.v0..v3) from this directory for Evolve's
                         read-only Protected Experiment Inspector. Opt-in only: if omitted, Evolve reads nothing. Never runs,
                         reruns, or modifies experiments.

Side effects: Studio is read-only with respect to the observed store. The first launch creates its dedicated key file if it
does not exist (32 random bytes, mode 0600, in a 0700 directory) and says so on stderr. --join also creates its private socket
directory. Help,
invalid arguments and a page that is missing files create nothing.

The access address printed on stdout is a secret for this launch: anyone who can read it can read what the store records, and it
stops working when Studio stops. It is printed once, never logged and never part of an error. Share it with no one.

Output: unlike the other commands, Studio prints one human line on stdout (the address) and its notes on stderr, not a
canonical-JSON document. It runs until interrupted: SIGINT (Ctrl-C) or SIGTERM closes the server, releases the port and exits.
Exit status: 0 stopped that way (or help); 1 Studio could not start (page files missing, key unusable, port in use); 2 the
invocation was invalid (nothing was created or started).
`;
}

/** `endo workspace open --help`: pure. */
export function endoWorkspaceHelpV0(): string {
	return `endo workspace open — the DEVELOP workspace of one registered project, in a browser, with no agent running.

Usage: endo workspace open [<root> | --root dir] --project <id> [--port n] [--key-file path]
       endo workspace open --help | -h

Starts a server on 127.0.0.1 only, for the one project you name, and prints a private access address for this launch. Open it in a
browser on this machine and type the pairing code printed here into the page. The paired page shows the project's tasks, what needs
your attention (decisions in review, failed or inconclusive checks, evidence to recheck), each task's attempts, briefs and
verification receipts, and the worktree's changed files. It can create and edit tasks, set a task's status, and choose the task you
are working on, with the same rules and stale-revision protection as "endo task".

It needs no Pi, model, provider or harness, and starts none. It cannot send a prompt, steer, queue or stop an agent, link a session,
run a command or a check, or open a path the page names. The project and the store are fixed when you start it.

While it runs, type on this terminal:
  pair      print a new pairing code (one use, 10 minutes); pairing a page replaces any earlier page's grant
  revoke    end the current page's grant now (it can no longer read tasks or change anything)
A grant lasts at most an hour. Ctrl-C (or SIGTERM) revokes it, closes the server and exits.

Arguments:
  <root> | --root dir    the store whose develop/ records are used (as for "endo task"). Default: the default store.
  --project <id>         the registered project ("endo project list"). Its registered directory is where receipts are compared
                         with HEAD and whose changes are shown, read-only.
  --port n               the loopback port, 0 to 65535. Default 0: the operating system picks one.
  --key-file path        the cockpit comparison key, as for "endo studio".

Writes: task metadata in <root>/develop/tasks.json, only when a paired page asks; the cockpit key on its first creation. Never the
event store, an attempt, a receipt, or anything in the project's directory.
Exit status: 0 stopped (or help); 1 could not start (unknown project, unreadable task file, page files missing, port in use);
2 invalid arguments (nothing was created or started).
`;
}
