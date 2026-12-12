/**
 * `endo studio`: Endophasia Studio, a read-only browser interface over a recorded store. A thin command: it validates its arguments,
 * finds the page packaged beside it, and hands both to the shared host (cockpit-http/host.ts), which starts the unchanged cockpit
 * server on the loopback interface. The explicit --project/--join composition can also own a separate observation listener.
 *
 *   endo studio [<root>] [--root dir] [--port n] [--key-file path]     serve until interrupted
 *   endo studio --help | -h
 *
 * Order, and what each step may do: (1) the arguments are parsed and refused, if wrong, before anything exists (exit 2); (2) the
 * page's files are found and checked whole; (3) the dedicated cockpit key is loaded, or created on the first launch (the one write
 * Studio can cause; never the installation key, never the store); (4) the server starts; (5) the stop handlers are attached; (6) the
 * access address is printed, once, on stdout. A failure at 2 to 4 is exit 1 with a fixed sentence that never carries the address.
 * SIGINT or SIGTERM closes the server and the command returns, so the process ends by itself with exit 0.
 *
 * Studio's stdout is a human line, an explicit exception to the canonical-JSON documents the other commands print. The host module
 * (and with it HTTP and the cockpit library) is imported only after the arguments are valid, so `endo status` and the rest never load
 * them, and this module is itself imported only when the command is `studio` (cli/index.ts).
 */

import { existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { endoStudioHelpV0 } from "./help.ts";
import { takeEndoRootV0 } from "./root-args.ts";

export const ENDO_STUDIO_USAGE_V0 =
	"usage: endo studio [<root>] [--root dir] [--port n] [--key-file path] [--omp-sessions dir] [--representations dir] [--protected-runs dir] [--join directory [--project id]]";

export interface EndoStudioArgsV0 {
	readonly root: string;
	/** Set when the default store was chosen: the one line that says which and why, for stderr. */
	readonly defaultNote: string | null;
	readonly port: number;
	/** The key file named with `--key-file`, or null for the dedicated default. */
	readonly keyFile: string | null;
	/** The Oh My Pi sessions directory named with `--omp-sessions`, or null: OMP is observed only when the operator names one. */
	readonly ompSessions: string | null;
	/** Optional directory of recorded representation captures named with `--representations`, or null. */
	readonly representations: string | null;
	/** Optional directory of completed protected experiments named with `--protected-runs`, or null (explicit opt-in only). */
	readonly protectedRuns: string | null;
	readonly joinDirectory?: string;
	readonly observationProject?: string;
}

/** A port as written without leading zeros, 0 to 65535: the range the server accepts, enforced before a key is created. */
const PORT = /^(0|[1-9][0-9]{0,4})$/;

/**
 * Parse the arguments of `endo studio`, or return "help". Pure: reads no file, creates nothing. Any problem is a `TypeError` naming
 * it. `--help` (or `-h`) anywhere wins, since no value this command accepts begins with a dash.
 */
export function parseEndoStudioArgsV0(
	argv: readonly string[],
	env: Readonly<Record<string, string | undefined>> = process.env,
): EndoStudioArgsV0 | "help" {
	if (argv.some((arg) => arg === "--help" || arg === "-h")) return "help";
	// Every option here is spelled with two dashes, so a leading argument with one is a mistyped option, not a store named "-x"
	// (which takes `./-x`): reading it as the root would start Studio, and create its key, on the wrong thing.
	const leading = argv[0];
	if (leading?.startsWith("-") && !leading.startsWith("--")) throw new TypeError(`unknown option: ${leading}`);
	const taken = takeEndoRootV0(
		argv,
		0,
		new Set([
			"--port",
			"--key-file",
			"--omp-sessions",
			"--representations",
			"--protected-runs",
			"--join",
			"--project",
		]),
		env,
	);
	let port: number | undefined;
	let keyFile: string | undefined;
	let ompSessions: string | undefined;
	let representations: string | undefined;
	let protectedRuns: string | undefined;
	let joinDirectory: string | undefined;
	let observationProject: string | undefined;
	const value = (rest: readonly string[], index: number, flag: string): string => {
		const given = rest[index + 1];
		if (given === undefined || given.startsWith("--")) throw new TypeError(`the flag ${flag} needs a value`);
		return given;
	};
	for (let index = 0; index < taken.rest.length; index += 1) {
		const arg = taken.rest[index]!;
		if (arg === "--port") {
			if (port !== undefined) throw new TypeError("--port was given more than once");
			const given = value(taken.rest, index, "--port");
			if (!PORT.test(given) || Number(given) > 65535)
				throw new TypeError("--port must be a whole number from 0 to 65535, written without leading zeros");
			port = Number(given);
			index += 1;
		} else if (arg === "--key-file") {
			if (keyFile !== undefined) throw new TypeError("--key-file was given more than once");
			keyFile = value(taken.rest, index, "--key-file");
			if (keyFile.length === 0) throw new TypeError("the key file is empty");
			index += 1;
		} else if (arg === "--omp-sessions") {
			if (ompSessions !== undefined) throw new TypeError("--omp-sessions was given more than once");
			ompSessions = value(taken.rest, index, "--omp-sessions");
			if (ompSessions.length === 0) throw new TypeError("the OMP sessions directory is empty");
			index += 1;
		} else if (arg === "--representations") {
			if (representations !== undefined) throw new TypeError("--representations was given more than once");
			representations = value(taken.rest, index, "--representations");
			if (representations.length === 0) throw new TypeError("the representations directory is empty");
			index += 1;
		} else if (arg === "--protected-runs") {
			if (protectedRuns !== undefined) throw new TypeError("--protected-runs was given more than once");
			protectedRuns = value(taken.rest, index, "--protected-runs");
			if (protectedRuns.length === 0) throw new TypeError("the protected runs directory is empty");
			index += 1;
		} else if (arg === "--join") {
			if (joinDirectory !== undefined) throw new TypeError("--join was given more than once");
			joinDirectory = value(taken.rest, index, "--join");
			if (joinDirectory.length === 0) throw new TypeError("--join needs a new directory");
			index += 1;
		} else if (arg === "--project") {
			if (observationProject !== undefined) throw new TypeError("--project was given more than once");
			observationProject = value(taken.rest, index, "--project");
			if (observationProject.length === 0) throw new TypeError("--project needs a project ID");
			index += 1;
		} else if (arg.startsWith("-")) throw new TypeError(`unknown option: ${arg}`);
		else throw new TypeError(`unexpected argument: ${arg} (a store is named first, or with --root)`);
	}
	if (joinDirectory !== undefined && keyFile !== undefined)
		throw new TypeError("--join uses the default Studio digest key, shared by the joining terminals");
	if (observationProject !== undefined && (joinDirectory === undefined || taken.defaultNote !== null))
		throw new TypeError("Studio --project needs an explicit store root and --join");
	return {
		root: taken.root,
		defaultNote: taken.defaultNote,
		port: port ?? 0,
		keyFile: keyFile ?? null,
		ompSessions: ompSessions ?? null,
		representations: representations ?? null,
		protectedRuns: protectedRuns ?? null,
		...(joinDirectory === undefined ? {} : { joinDirectory }),
		...(observationProject === undefined ? {} : { observationProject }),
	};
}

/**
 * The directory holding the Studio frontend built for this command, found relative to this module and nowhere else (not the working
 * directory, not the environment): `dist/studio-ui/` beside `dist/cli/` in an installed package, `studio-ui/dist/` after
 * `npm run build:studio-ui` in a checkout. A directory counts only if it holds the build's manifest, which the checkout's source
 * directory (`studio-ui/`, which holds the page template) does not. Null when there is none. What the directory holds is checked
 * whole, against that manifest, by the host before anything starts.
 */
export function endoStudioUiDirectoryV0(moduleUrl: string = import.meta.url): string | null {
	for (const relative of ["../studio-ui/", "../studio-ui/dist/"]) {
		const directory = fileURLToPath(new URL(relative, moduleUrl));
		if (existsSync(join(directory, "studio-ui.manifest.json"))) return directory;
	}
	return null;
}

/** What to say when starting failed. Fixed sentences or this program's own validation messages: never the address, never raw. */
function startupFailure(error: unknown, port: number): string {
	if (error instanceof TypeError) return `studio: ${error.message}`;
	const code = (error as { code?: unknown } | null)?.code;
	if (code === "EADDRINUSE") return `studio: port ${port} is already in use`;
	if (code === "EACCES") return `studio: not permitted to listen on port ${port}`;
	return "studio: Studio could not start";
}

export async function studioCommand(argv: readonly string[]): Promise<void> {
	let args: EndoStudioArgsV0 | "help";
	try {
		args = parseEndoStudioArgsV0(argv);
	} catch (error) {
		if (!(error instanceof TypeError)) throw error;
		// An invalid invocation: refused before anything is created or started, and told apart from a failed start by status 2.
		process.stderr.write(`${error.message}\n${ENDO_STUDIO_USAGE_V0}\n`);
		process.exitCode = 2;
		return;
	}
	if (args === "help") {
		process.stdout.write(endoStudioHelpV0());
		return;
	}
	if (args.defaultNote !== null) process.stderr.write(`${args.defaultNote}\n`);
	const uiDirectory = endoStudioUiDirectoryV0();
	if (uiDirectory === null)
		throw new Error(
			"studio: the Studio frontend's files were not found next to this command. An installed package carries them in dist/studio-ui (reinstall it); in a checkout run `npm run build:studio-ui` first",
		);
	const { launchEndoCockpitV0, serveUntilSignalV0 } = await import("../cockpit-http/host.ts");
	// OMP's saved sessions, only from the directory the operator named: read when the page asks, never written, never run.
	let omp: Parameters<typeof launchEndoCockpitV0>[0]["omp"];
	if (args.ompSessions !== null) {
		const { OmpSavedSessionObserverV0, resolveOmpRootV0 } = await import("../adapters/omp/observer.ts");
		let root: string;
		try {
			root = resolveOmpRootV0(args.ompSessions);
		} catch (error) {
			throw new Error(startupFailure(error, args.port));
		}
		omp = { root, open: (key) => new OmpSavedSessionObserverV0({ root, key }) };
	}
	// Representation captures: explicit `--representations <dir>`, else `<store>/representations` only when it already exists.
	let representations: Parameters<typeof launchEndoCockpitV0>[0]["representations"];
	if (args.representations !== null || existsSync(join(args.root, "representations"))) {
		const { findStoreRepresentationsRootV0, ObserveRepresentationObserverV0, resolveObserveRepresentationsRootV0 } =
			await import("../adapters/observe-representation/observer.ts");
		if (args.representations !== null) {
			let root: string;
			try {
				root = resolveObserveRepresentationsRootV0(args.representations);
			} catch (error) {
				throw new Error(startupFailure(error, args.port));
			}
			representations = { root, open: (key) => new ObserveRepresentationObserverV0({ root, key }) };
		} else {
			const found = findStoreRepresentationsRootV0(args.root);
			if (found !== null) {
				representations = { root: found, open: (key) => new ObserveRepresentationObserverV0({ root: found, key }) };
			}
		}
	}
	// Completed protected experiments: strictly opt-in via `--protected-runs <dir>`; read-only, never scans HOME or historical roots.
	let protectedRuns: Parameters<typeof launchEndoCockpitV0>[0]["protectedRuns"];
	if (args.protectedRuns !== null) {
		const { ProtectedExperimentObserverV0, resolveProtectedRunsRootV0 } = await import(
			"../adapters/protected-experiment/observer.ts"
		);
		let root: string;
		try {
			root = resolveProtectedRunsRootV0(args.protectedRuns);
		} catch (error) {
			throw new Error(startupFailure(error, args.port));
		}
		protectedRuns = { root, open: (key) => new ProtectedExperimentObserverV0({ root, key }) };
	}
	const joining =
		args.joinDirectory === undefined
			? undefined
			: (await import("./studio-join.ts")).createEndoStudioJoinV0(args.joinDirectory, args.root);
	let launched: Awaited<ReturnType<typeof launchEndoCockpitV0>> | undefined;
	let relay: Awaited<ReturnType<NonNullable<typeof joining>["start"]>> | undefined;
	try {
		launched = await launchEndoCockpitV0({
			root: args.root,
			port: args.port,
			...(args.keyFile === null ? {} : { keyFile: args.keyFile }),
			...(omp === undefined ? {} : { omp }),
			...(representations === undefined ? {} : { representations }),
			...(protectedRuns === undefined ? {} : { protectedRuns }),
			uiDirectory,
			...(joining === undefined ? {} : { liveAttachments: joining.registry, start: "develop" as const }),
			onKey: (key) => {
				if (key.created) process.stderr.write(`studio: created Studio's own digest key ${key.path}\n`);
			},
			onError: () => process.stderr.write("studio: an internal error occurred (the request was refused)\n"),
		});
		relay = await joining?.start(launched.key.path);
	} catch (error) {
		await launched?.server.close();
		throw new Error(startupFailure(error, args.port));
	}
	const { server } = launched;
	let observation:
		| Awaited<ReturnType<typeof import("../runtime/observation/studio.ts").startStudioObservationV0>>
		| undefined;
	if (args.observationProject !== undefined) {
		try {
			const { startStudioObservationV0 } = await import("../runtime/observation/studio.ts");
			observation = await startStudioObservationV0(args.root, args.observationProject);
		} catch {
			process.stderr.write(
				"studio: observation unavailable; could not verify or start the selected observation mount\n",
			);
		}
	}
	// Stop handling is attached before the address is shown, so the address is never visible while Ctrl-C cannot stop Studio cleanly.
	const stopped = serveUntilSignalV0(
		relay === undefined && observation === undefined
			? server
			: {
					close: async () => {
						await Promise.all([server.close(), relay?.close(), observation?.close()]);
					},
				},
	);
	// The notes come first and the address last: it is the line to find and copy, and a reader that has seen it has seen the notes.
	process.stderr.write(
		"studio: the address below is private to this launch; anyone who can read it can read what this store records. Ctrl-C stops Studio\n",
	);
	if (omp !== undefined)
		process.stderr.write(
			"studio: observing Oh My Pi's saved sessions in the directory you named: read-only, metadata only, a snapshot each time the page asks. It cannot control OMP or tell whether OMP is running\n",
		);
	if (protectedRuns !== undefined)
		process.stderr.write(
			"studio: inspecting completed protected experiments in the directory you named: read-only, independently verified on each read. It cannot run, rerun, or modify experiments\n",
		);
	if (relay !== undefined)
		process.stderr.write("studio: terminals may explicitly join this window using the same --join directory\n");
	if (observation !== undefined)
		process.stderr.write(
			`studio: independent Coordinator observation (no production transport): ${observation.origin}/\n`,
		);
	const modeWord = relay === undefined ? "read-only" : "joined attachments";
	process.stdout.write(`Endophasia Studio (${modeWord}, loopback only): ${server.baseUrl}/\n`);
	await stopped;
	process.stderr.write("studio: stopped\n");
	// The signal listeners stay attached until the end, but Node removes them while it tears the process down after the event loop has
	// drained, and a Ctrl-C landing in that last instant would then kill the process by the default action (status: signal SIGINT). So the
	// process exits at the very moment the loop drains: `beforeExit` is emitted only when nothing is left holding the loop, so a leaked
	// socket, timer or promise still shows as a Studio that does not end, exactly as before; it is not hidden by this exit.
	process.once("beforeExit", () => process.exit(0));
}
