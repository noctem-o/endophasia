#!/usr/bin/env node

/**
 * The `endo` command. Runs directly on Node ≥ 22.19 (native TypeScript):
 *
 *   node cli/index.ts --help | --version
 *   node cli/index.ts <status|events|ingest|ledger|artifacts> <root> ...
 *   node cli/index.ts harness <status|overview|identify|check|study|attach> <root> ...
 *   node cli/index.ts trajectory <show|diff> <store> <session> ...
 *   node cli/index.ts project <add|list> ...   task <list|add|status|show|link|unlink|upgrade> ...   (DEVELOP's project and task metadata; docs/develop-tasks.md)
 *   node cli/index.ts attempt <prepare|brief|...|check|receipts|receipt> ...   (work attempts, handoff briefs and verification receipts; docs/designs/develop-work-attempts.md, develop-verification-receipts.md)
 *   node cli/index.ts coordinator status [<root>] [--project <id>]...   (read-only Coordinator status; docs/designs/coordinator-status.md)
 *   node cli/index.ts assign|dep|candidate ...   (coordination intent metadata; docs/designs/coordinator-assignment-implementation.md)
 *   node cli/index.ts digest-key id
 *   node cli/index.ts dsh <import|loss-accounting> ...
 *   node cli/index.ts studio [<root>] [--root dir] [--port n] [--key-file path] [--omp-sessions dir] [--representations dir]
 *   node cli/index.ts workspace open [<root>] [--root dir] --project <id> [--port n]   (the workspace host: no agent; docs/designs/workspace-host.md)
 *   node cli/index.ts proxy <record|replay> ...
 *   node cli/index.ts experiment <run|report|protected-run|protected-report> ...
 *   node cli/index.ts replay <store> <session> --pi <path> --timing <as-recorded|immediate> ...
 *
 * The command functions print one canonical-JSON document on success; any throw becomes a one-line error on stderr
 * and exit code 1. The exception is `studio` (cli/studio.ts): a long-running command that prints one human line (the access
 * address) and returns, with status 0, when interrupted; it is loaded only when it is asked for. The store commands (cli/commands.ts) touch only the host storage layer; the harness commands
 * (cli/harness.ts) attach to a user-installed runtime through its adapter. The trajectory commands
 * (cli/trajectory.ts) read stores only.
 */

import { ADVISORY_COMMANDS_V0, ADVISORY_USAGE_V0 } from "./advisory.ts";
import { artifactsCommand, eventsCommand, ingestCommand, ledgerCommand, statusCommand } from "./commands.ts";
import { COORDINATOR_COMMANDS_V0 } from "./coordinator.ts";
import { ATTEMPT_COMMANDS_V0 } from "./develop-attempts.ts";
import {
	ASSIGN_COMMANDS_V0,
	ASSIGN_USAGE_V0,
	CANDIDATE_COMMANDS_V0,
	DEP_COMMANDS_V0,
	REVIEW_COMMANDS_V0,
	WORKTREE_COMMANDS_V0,
} from "./develop-coordination.ts";
import { PROJECT_COMMANDS_V0, TASK_COMMANDS_V0 } from "./develop-tasks.ts";
import { digestKeyCommand } from "./digest-key.ts";
import { doctorCommand } from "./doctor.ts";
import { DSH_COMMANDS_V0 } from "./dsh.ts";
import { EXPERIMENT_COMMANDS_V0 } from "./experiment.ts";
import { experimentProtectedReportCommand, experimentProtectedRunCommand } from "./experiment-protected.ts";
import { developCommand, HARNESS_COMMANDS_V0 } from "./harness.ts";
import { ENDO_USAGE_LINE_V0, endoHelpV0, endoIsHelpV0, endoVersionV0 } from "./help.ts";
import { PROXY_COMMANDS_V0, replayCommand } from "./replay.ts";
import {
	RESOURCE_COMMANDS_V0,
	RESOURCE_USAGE_V0,
	SCHEDULE_COMMANDS_V0,
	SCHEDULE_USAGE_V0,
	SCHEDULER_COMMANDS_V0,
	SCHEDULER_USAGE_V0,
} from "./scheduler.ts";
import { STEER_COMMANDS_V0 } from "./steer.ts";
import { STORE_FORMAT_COMMANDS_V0, STORE_FORMAT_USAGE_V0 } from "./store-format.ts";
import { TRAJECTORY_COMMANDS_V0 } from "./trajectory.ts";

/** A command family: its subcommand table is read by own property only, so inherited names ("constructor") are usage errors. */
function family(
	table: Record<string, (argv: readonly string[]) => void | Promise<void>>,
	usage: string,
	ownHelp?: string,
): (argv: readonly string[]) => void | Promise<void> {
	return (argv) => {
		const [sub, ...rest] = argv;
		const dispatch = typeof sub === "string" && Object.hasOwn(table, sub) ? table[sub] : undefined;
		if (endoIsHelpV0(argv) || (dispatch !== undefined && sub !== ownHelp && endoIsHelpV0(rest))) {
			process.stdout.write(`${usage}\n`);
			return;
		}
		if (dispatch === undefined) throw new TypeError(usage);
		return dispatch(rest);
	};
}

/** The closed command table: name to command function. */
const COMMANDS_V0: Record<string, (argv: readonly string[]) => void | Promise<void>> = {
	store: family(STORE_FORMAT_COMMANDS_V0, STORE_FORMAT_USAGE_V0, "identity"),
	status: statusCommand,
	events: eventsCommand,
	ingest: ingestCommand,
	ledger: ledgerCommand,
	artifacts: artifactsCommand,
	harness: family(HARNESS_COMMANDS_V0, "usage: endo harness <status|overview|identify|check|study|attach> <root> ..."),
	codex: (argv) =>
		import("./codex.ts").then((module) =>
			family(
				module.CODEX_COMMANDS_V0,
				"usage: endo codex <check|session> [<root> | --root dir] ...",
				"session",
			)(argv),
		),
	acp: (argv) =>
		import("./acp.ts").then((module) =>
			family(module.ACP_COMMANDS_V0, "usage: endo acp <session> [<root> | --root dir] ...", "session")(argv),
		),
	// The live workbench in one word: `harness attach --control --workbench`, unchanged (cli/harness.ts).
	develop: developCommand,
	"digest-key": digestKeyCommand,
	dsh: family(DSH_COMMANDS_V0, "usage: endo dsh <import|loss-accounting> ..."),
	studio: (argv) => import("./studio.ts").then((module) => module.studioCommand(argv)),
	// Long-running like studio, and likewise loaded only when asked for.
	workspace: (argv) =>
		import("./workspace.ts").then((module) =>
			family(
				module.WORKSPACE_COMMANDS_V0,
				"usage: endo workspace open [<root> | --root dir] --project <id> ...",
				"open",
			)(argv),
		),
	doctor: doctorCommand,
	proxy: family(PROXY_COMMANDS_V0, "usage: endo proxy <record|replay> ..."),
	replay: replayCommand,
	project: family(PROJECT_COMMANDS_V0, "usage: endo project <add|list> ..."),
	task: family(TASK_COMMANDS_V0, "usage: endo task <list|add|status|show|link|unlink|upgrade> ..."),
	attempt: family(
		ATTEMPT_COMMANDS_V0,
		"usage: endo attempt <prepare|brief|handoff|report|abandon|list|show|check|receipts|receipt|evidence|bridge|observe|provenance|protected-run> ...",
	),
	assign: family(ASSIGN_COMMANDS_V0, ASSIGN_USAGE_V0),
	dep: family(DEP_COMMANDS_V0, "usage: endo dep <add|decide|withdraw-decision|remove|list> [<root> | --root dir] ..."),
	candidate: family(
		CANDIDATE_COMMANDS_V0,
		"usage: endo candidate <declare|declare-protected|select|list> [<root> | --root dir] ...",
	),
	worktree: family(WORKTREE_COMMANDS_V0, "usage: endo worktree <register|unregister|list> [<root> | --root dir] ..."),
	review: family(REVIEW_COMMANDS_V0, "usage: endo review <record|list|show> [<root> | --root dir] ..."),
	coordinator: family(COORDINATOR_COMMANDS_V0, "usage: endo coordinator <status|brief|coordination|pool> ..."),
	schedule: family(SCHEDULE_COMMANDS_V0, SCHEDULE_USAGE_V0),
	scheduler: family(SCHEDULER_COMMANDS_V0, SCHEDULER_USAGE_V0),
	resource: family(RESOURCE_COMMANDS_V0, RESOURCE_USAGE_V0),
	advisory: family(ADVISORY_COMMANDS_V0, ADVISORY_USAGE_V0),
	steer: family(STEER_COMMANDS_V0, "usage: endo steer <propose|authorize|apply|status|close> <root> ..."),
	experiment: family(
		{
			...EXPERIMENT_COMMANDS_V0,
			"protected-run": experimentProtectedRunCommand,
			"protected-report": experimentProtectedReportCommand,
		},
		"usage: endo experiment <run|report|protected-run|protected-report> ...",
	),
	trajectory: family(TRAJECTORY_COMMANDS_V0, "usage: endo trajectory <show|diff> <store> <session> ..."),
};

const [, , command, ...argv] = process.argv;
if (command === "--help" || command === "-h" || command === "help") {
	process.stdout.write(endoHelpV0());
	process.exit(0);
}
if (command === "--version" || command === "-V") {
	process.stdout.write(`${endoVersionV0()}\n`);
	process.exit(0);
}
const dispatch = typeof command === "string" && Object.hasOwn(COMMANDS_V0, command) ? COMMANDS_V0[command] : undefined;
if (dispatch === undefined) {
	console.error(
		`${command === undefined ? "missing command" : `unknown command: ${command}`}\n${ENDO_USAGE_LINE_V0}\nrun "endo --help" for details`,
	);
	process.exit(2);
}
try {
	await dispatch(argv);
} catch (error) {
	console.error(error instanceof Error ? error.message : String(error));
	process.exit(1);
}
