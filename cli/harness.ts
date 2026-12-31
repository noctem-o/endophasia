/**
 * The `endo harness` commands: attach Endophasia to a harness the user installed (Pi in v0), inspect what is known
 * about it, and run checks. Each command prints one canonical-JSON document to stdout; a runtime-change notification
 * is also printed to stderr as plain text, so an operator sees it without reading JSON.
 *
 *   endo harness status   [<root> | --root dir] [--attachment a]                       registry only, read-only; starts nothing;
 *                                                                        with the upstream assessment (stderr and JSON)
 *   endo harness overview [<root> | --root dir] [--attachment a]                       the session overview, replayed read-only
 *   endo harness identify [<root> | --root dir] [selection]                            fingerprint and compare; starts no session
 *   endo harness check    [<root> | --root dir] [selection] [--force]                  identify + automatic local checks
 *   endo harness study    [<root> | --root dir] [selection] --authorize-live-study      the live study (agent work, provider cost)
 *   endo harness attach   [<root> | --root dir] [selection] [--prompt text] [--wait ms] identify + local checks + record a session
 *                         [--control]                                    …and serve the intervention desk on the local
 *                                                                        control endpoint (cli/control.ts) until an
 *                                                                        `endo steer close` or a signal
 *
 * selection: [--attachment a] [--pi /path/to/pi] [--provider p --model m] [--tools a,b|none] [--cwd dir]
 *
 * None of these installs, updates, downgrades or replaces Pi.
 */

import { resolve } from "node:path";
import { piAssessmentV0, renderPiAssessmentV0 } from "../adapters/pi/assessment.ts";
import { type PiAttachmentOptionsV0, PiAttachmentV0 } from "../adapters/pi/attachment.ts";
import { PiLocalChecksCancelledV0 } from "../adapters/pi/checks.ts";
import { PiInterventionDeskV0 } from "../adapters/pi/intervention.ts";
import { piVersionStandingV0 } from "../adapters/pi/version.ts";
import { type EndoContainmentV0, liveScopeV0 } from "../adapters/sandbox/containment.ts";
import { ENDO_PROJECT_ID_PATTERN_V0 } from "../protocol/develop-tasks.ts";
import type { EndoHarnessNotificationV0 } from "../protocol/harness.ts";
import { isWellFormedKindV0 } from "../protocol/identity.ts";
import { canonicalEndoJsonV0 } from "../runtime/contracts/canonical-json.ts";
import { endoObserveProtectionV0, endoProtectionAtLeastV0 } from "../runtime/contracts/execution-protection.ts";
import {
	ENDO_INTERACTION_MODES_V0,
	ENDO_PROTECTION_PROFILES_V0,
	type EndoInteractionModeV0,
	type EndoProtectionProfileV0,
} from "../runtime/contracts/session-authority.ts";
import { reduceEndoSessionOverviewV0 } from "../runtime/contracts/session-overview.ts";
import { createEndoDurableEventStoreV0 } from "../storage/event-store.ts";
import { endoRouteAttemptEvidenceV0, readEndoEventStoreV0 } from "../storage/event-store-read.ts";
import { openEndoHarnessRegistryV0 } from "../storage/harness-registry.ts";
import { inspectEndoStoreBarrierV0 } from "../storage/store-format.ts";
import { type EndoControlServerV0, startEndoControlServerV0 } from "./control.ts";
import { prepareEverydayPiV0 } from "./everyday-pi.ts";
import { hostExecutionProtectionV0 } from "./execution-protection.ts";
import { ENDO_DEVELOP_USAGE_V0, endoIsHelpV0 } from "./help.ts";
import { attachSummaryV0, ENDO_PROMPT_COST_NOTICE_V0 } from "./loop-hints.ts";
import { describeProcessCleanupV0, liveContainmentV0 } from "./process-cleanup.ts";
import { announceEndoRootV0, takeEndoRootV0 } from "./root-args.ts";
import type { WorkbenchHandleV0 } from "./workbench.ts";

interface ParsedV0 {
	root: string;
	flags: Map<string, string>;
	switches: Set<string>;
}

const VALUE_FLAGS = new Set([
	"--attachment",
	"--pi",
	"--provider",
	"--model",
	"--tools",
	"--cwd",
	"--prompt",
	"--wait",
	"--project",
	"--mode",
	"--protection",
	"--confirm",
	"--authority-lifetime",
	"--authority-max-sends",
	"--join",
]);
const SWITCHES = new Set(["--force", "--authorize-live-study", "--control", "--workbench"]);

function parse(argv: readonly string[], usage: string, allowProject = false): ParsedV0 {
	const taken = takeEndoRootV0(argv, 0, VALUE_FLAGS);
	const { root, rest: args } = taken;
	const flags = new Map<string, string>();
	const switches = new Set<string>();
	while (args.length > 0) {
		const flag = args.shift()!;
		if (SWITCHES.has(flag)) {
			switches.add(flag);
			continue;
		}
		if (!flag.startsWith("--")) throw new TypeError(usage);
		if (!VALUE_FLAGS.has(flag) || ((flag === "--project" || flag === "--join") && !allowProject))
			throw new TypeError(`unknown flag ${flag}`);
		const value = args.shift();
		if (value === undefined) throw new TypeError(`the flag ${flag} needs a value`);
		if (flag === "--join" && (value === "" || value.startsWith("--") || flags.has(flag)))
			throw new TypeError("--join needs one directory");
		flags.set(flag, value);
	}
	announceEndoRootV0(taken);
	return { root, flags, switches };
}

function options(parsed: ParsedV0): PiAttachmentOptionsV0 {
	const tools = parsed.flags.get("--tools");
	if (parsed.flags.has("--provider") && !parsed.flags.has("--model"))
		throw new TypeError("--provider requires --model");
	return {
		root: parsed.root,
		...(parsed.flags.has("--attachment") ? { attachment: parsed.flags.get("--attachment")! } : {}),
		...(parsed.flags.has("--pi") ? { executable: parsed.flags.get("--pi")! } : {}),
		...(parsed.flags.has("--provider") ? { provider: parsed.flags.get("--provider")! } : {}),
		...(parsed.flags.has("--model") ? { model: parsed.flags.get("--model")! } : {}),
		...(parsed.flags.has("--cwd") ? { cwd: parsed.flags.get("--cwd")! } : {}),
		...(tools === undefined ? {} : { tools: tools === "none" ? "none" : tools.split(",") }),
	};
}

/** After the session closed: how each Pi it started, and what that Pi started, was cleaned up (never just "Pi exited"). */
async function reportCleanup(session: { processCleanup(): Promise<Parameters<typeof describeProcessCleanupV0>[0]> }) {
	for (const line of describeProcessCleanupV0(await session.processCleanup())) process.stderr.write(`${line}\n`);
}

/**
 * Two turns of the event loop. A signal that reached this process while it was running synchronously is delivered in the next poll, and
 * the first of these turns can end before that poll.
 */
async function deliverWaitingSignals(): Promise<void> {
	for (let turn = 0; turn < 2; turn += 1) await new Promise<void>((done) => setImmediate(done));
}

/** A repeated signal this soon after the first belongs to the same request to stop (a key held down, a wrapper that sends its own). */
const REPEATED_SIGNAL_MS = 2000;

/**
 * F-02: one SIGINT and SIGTERM listener for the whole of `attach`, from before Pi is first launched until everything is closed and
 * reported. It is never handed over: a signal that is waiting in the event loop when its listener is removed is lost. The first signal
 * abandons a start (`signal`) or ends a session (`requested`). A repeat within REPEATED_SIGNAL_MS is ignored, so it cannot end this
 * process while the recording is being closed. A later one ends this process at once, so a close that hangs can still be ended.
 */
function attachSignalsV0(): {
	signal: AbortSignal;
	requested: Promise<void>;
	readonly received: NodeJS.Signals | null;
	stop(): void;
} {
	const controller = new AbortController();
	let received: NodeJS.Signals | null = null;
	let since = 0;
	let done!: () => void;
	const requested = new Promise<void>((resolved) => {
		done = resolved;
	});
	const stop = () => {
		process.removeListener("SIGINT", take);
		process.removeListener("SIGTERM", take);
	};
	const take = (name: NodeJS.Signals) => {
		if (received === null) {
			received = name;
			since = performance.now();
			controller.abort();
			done();
		} else if (performance.now() - since > REPEATED_SIGNAL_MS) {
			stop();
			process.kill(process.pid, name);
		}
	};
	process.on("SIGINT", take);
	process.on("SIGTERM", take);
	return {
		signal: controller.signal,
		requested,
		get received() {
			return received;
		},
		stop,
	};
}

/** How long Pi has for the last read of a close once a signal has asked for the end; the read itself may take a minute. */
const LAST_READ_AFTER_SIGNAL_MS = 5000;

/** An orderly close. After a signal, also one that comes during the close, a Pi that does not answer the last read in time is stopped. */
async function closeSessionV0(
	session: Awaited<ReturnType<PiAttachmentV0["openSession"]>>,
	signals: ReturnType<typeof attachSignalsV0>,
): Promise<void> {
	const giveUp = new AbortController();
	let limit: ReturnType<typeof setTimeout> | undefined;
	let closed = false;
	void signals.requested.then(() => {
		if (!closed) limit = setTimeout(() => giveUp.abort(), LAST_READ_AFTER_SIGNAL_MS);
	});
	try {
		await session.close(giveUp.signal);
	} finally {
		closed = true;
		clearTimeout(limit);
	}
}

/** The error an interrupted start ends with (a non-zero exit); a failure other than the cancellation itself is kept in it. */
function startInterruptedV0(signal: NodeJS.Signals, launched: boolean, error: unknown): Error {
	const cancelled =
		error === null ||
		error instanceof PiLocalChecksCancelledV0 ||
		(error instanceof Error && error.message === "Pi session startup cancelled");
	return new Error(
		`${signal} while Pi was starting: the session was not opened, and nothing was served.${launched ? "" : " No Pi session process had been started."}${cancelled ? "" : ` The start also failed: ${error instanceof Error ? error.message : String(error)}`}`,
		{ cause: error },
	);
}

/** Print a notification to stderr as text. */
export function printNotificationV0(
	notification: EndoHarnessNotificationV0 | null,
	write = (text: string) => process.stderr.write(text),
): void {
	if (notification === null) return;
	write(`\n${notification.title}\n\n${notification.lines.map((line) => `  ${line}`).join("\n")}\n\n`);
}

function print(value: unknown): void {
	console.log(canonicalEndoJsonV0(JSON.parse(JSON.stringify(value))));
}

/**
 * `harness status [<root> | --root dir] [--attachment a]` — the recorded identity, change, notice and capability state, and the
 * upstream assessment derived from them (runtime/contracts/harness-assessment.ts). The registry is opened read-only:
 * status creates no directory (an unknown attachment reports nothing recorded), cuts nothing, and examines no executable.
 */
export async function harnessStatusCommand(argv: readonly string[]): Promise<void> {
	const parsed = parse(argv, "usage: endo harness status [<root> | --root dir] [--attachment a]");
	const registry = openEndoHarnessRegistryV0(parsed.root, parsed.flags.get("--attachment") ?? "pi.default", {
		readOnly: true,
	});
	const fingerprints = registry.list("fingerprint");
	const current = fingerprints.at(-1) ?? null;
	const previous =
		[...fingerprints].reverse().find((print) => print.identity.digest !== current?.identity.digest) ?? null;
	const assessment = piAssessmentV0(registry);
	process.stderr.write(`\n${renderPiAssessmentV0(assessment).join("\n")}\n\n`);
	print({
		attachment: registry.attachment,
		assessment,
		recovery: registry.recovery(),
		current,
		versionStanding: current === null ? null : piVersionStandingV0(current.reported.version),
		previousDifferent: previous,
		lastChange: registry.last("change"),
		lastNotification: registry.last("notification"),
		capabilityState: registry.last("state"),
		evidenceRecords: registry.list("evidence").length,
	});
}

/**
 * `harness overview [<root> | --root dir] [--attachment a]` — the session overview (protocol/session-overview.ts), reduced from one
 * attachment's recorded lifecycle events. The event store is opened read-only; nothing is started or written.
 */
export async function harnessOverviewCommand(argv: readonly string[]): Promise<void> {
	const parsed = parse(argv, "usage: endo harness overview [<root> | --root dir] [--attachment a]");
	const attachment = parsed.flags.get("--attachment") ?? "pi.default";
	if (!isWellFormedKindV0(attachment)) throw new TypeError("attachment must be a well-formed dotted kind");
	const producer = `pi-lifecycle:${attachment}`;
	const format = inspectEndoStoreBarrierV0(parsed.root);
	if (format.state === "legacy-only" || format.state === "absent" || format.state === "legacy-uninitialised") {
		const store = createEndoDurableEventStoreV0(parsed.root, { readOnly: true });
		const events = [];
		let after = 0;
		for (;;) {
			const page = store.page({ afterSequence: after, limit: 10_000 });
			if (page.events.length === 0) break;
			events.push(...page.events.filter((event) => event.producer === producer));
			after = page.nextAfterSequence;
		}
		const recovery = store.recovery();
		store.close();
		print({ overview: reduceEndoSessionOverviewV0(events), recovery });
		return;
	}
	const key = `attachment:${attachment}` as const;
	const read = readEndoEventStoreV0(parsed.root, { priority: ["legacy", key], maxBytes: 16 * 1024 * 1024 });
	if (!read.evidence) {
		print({
			overview: null,
			unavailable: { reason: read.reason, barrierFinding: read.barrierFinding },
			coverage: read.coverage,
		});
		return;
	}
	const route = endoRouteAttemptEvidenceV0(read, attachment);
	const streams = read.streams.filter(({ standing }) => standing.key === "legacy" || standing.key === key);
	const proven =
		route.ok &&
		read.coverage.verification === "global" &&
		read.legacySealVerified === true &&
		route.streams.every(({ standing }) => standing.completeness === "complete");
	print({
		...(proven
			? {
					overview: reduceEndoSessionOverviewV0(
						route.streams.flatMap(({ events, evidenceLength }) =>
							events.slice(0, evidenceLength).filter((event) => event.producer === producer),
						),
					),
				}
			: {
					overview: null,
					unavailable: { reason: "insufficient-verified-lifecycle" },
					localObservation: {
						verification: "local",
						streams: streams.map(({ standing, events, localLength }) => {
							const observed = events
								.slice(0, localLength)
								.filter((event) => event.producer === producer && event.kind.startsWith("lifecycle."));
							const last = observed.at(-1);
							return {
								key: standing.key,
								observedLifecycleRecords: observed.length,
								lastObserved: last === undefined ? null : { eventId: last.id, kind: last.kind, at: last.at },
							};
						}),
					},
				}),
		recovery: streams.find((stream) => stream.standing.key === "legacy")?.standing.recovery ?? null,
		eventStreams: streams.map((stream) => stream.standing),
		coverage: read.coverage,
	});
}

/** `harness identify [<root> | --root dir] [selection]` — fingerprint the selected Pi and compare. */
export async function harnessIdentifyCommand(argv: readonly string[]): Promise<void> {
	const parsed = parse(argv, "usage: endo harness identify [<root> | --root dir] [--pi path] [--attachment a]");
	const pi = new PiAttachmentV0(options(parsed));
	const identified = await pi.identify();
	printNotificationV0(identified.notification);
	print({ ...identified, state: pi.state() });
}

/** `harness check [<root> | --root dir] [selection] [--force]` — identify and run the automatic local checks. */
export async function harnessCheckCommand(argv: readonly string[]): Promise<void> {
	const parsed = parse(argv, "usage: endo harness check [<root> | --root dir] [--pi path] [--attachment a] [--force]");
	const pi = new PiAttachmentV0(options(parsed));
	const identified = await pi.identify();
	printNotificationV0(identified.notification);
	const checked = await pi.checkLocal({ force: parsed.switches.has("--force") });
	for (const line of checked.inconclusive) process.stderr.write(`inconclusive (nothing recorded): ${line}\n`);
	print({ change: identified.change, ran: checked.ran, inconclusive: checked.inconclusive, state: checked.state });
}

/** `harness study [<root> | --root dir] [selection] --authorize-live-study` — the live study, only with the explicit switch. */
export async function harnessStudyCommand(argv: readonly string[]): Promise<void> {
	const parsed = parse(
		argv,
		"usage: endo harness study [<root> | --root dir] --authorize-live-study [--pi path] [--provider p --model m]",
	);
	if (!parsed.switches.has("--authorize-live-study")) {
		throw new TypeError(
			"the live study sends prompts, runs a read-only tool and calls the configured model provider, which may cost money; rerun with --authorize-live-study to authorize it",
		);
	}
	const pi = new PiAttachmentV0(options(parsed));
	const identified = await pi.identify();
	printNotificationV0(identified.notification);
	await pi.checkLocal();
	const studied = await pi.studyLive({ authorized: true });
	print({ change: identified.change, inconclusive: studied.inconclusive, state: studied.state });
}

/** The attach summary and next commands, on stderr. */
function summarize(
	parsed: ParsedV0,
	piSessionId: string | null,
	prompt: { disposition: string | null; settled: boolean | null } | null,
	waitMs: number,
): void {
	for (const line of attachSummaryV0({
		root: parsed.root,
		attachment: parsed.flags.get("--attachment"),
		piSessionId,
		prompt,
		waitMs,
		control: parsed.switches.has("--control"),
	}))
		process.stderr.write(`${line}\n`);
}

/** `harness attach [<root> | --root dir] [selection] [--prompt text] [--wait ms]` — record a session; optionally send one prompt. */
export function harnessAttachCommand(argv: readonly string[]): Promise<void> {
	return attach(argv, false);
}

/**
 * `everyday` is `endo develop`: the two switches are added to what was PARSED, never to the argument list, so a value that happens to
 * spell a switch, or a value flag left without its value, cannot stand in for one (DEVELOP-UX-001, review finding 1).
 */
async function attach(argv: readonly string[], everyday: boolean): Promise<void> {
	const parsed = parse(
		argv,
		everyday
			? ENDO_DEVELOP_USAGE_V0
			: "usage: endo harness attach [<root> | --root dir] [--pi path] [--prompt text] [--wait ms] [--control [--workbench [--project id] [--mode m] [--protection p] [--confirm c]]]",
		true,
	);
	if (everyday) {
		// A prompt given at launch is sent on the strength of the command line, with no phrase. That stays `harness attach --prompt`:
		// under this name every prompt is one the terminal was asked to approve.
		if (parsed.flags.has("--prompt"))
			throw new TypeError(
				"endo develop takes no --prompt: ask from the paired page and approve it here (or use `endo harness attach --prompt`)",
			);
		parsed.switches.add("--control");
		parsed.switches.add("--workbench");
	}
	const wait = parsed.flags.has("--wait") ? Number(parsed.flags.get("--wait")) : 120_000;
	if (!Number.isSafeInteger(wait) || wait < 0) throw new TypeError("--wait must be a non-negative integer");
	// The workbench is checked before anything runs: not even Pi is identified without a terminal to approve on.
	if (parsed.switches.has("--workbench") && !parsed.switches.has("--control"))
		throw new TypeError("--workbench is part of the control path: use it with --control");
	// A project is named, never inferred: --project selects one the operator registered (`endo project add`) for this workbench. It sets no
	// directory (that stays --cwd or the process's own) and grants nothing; it only says which tasks the page may show.
	const project = parsed.flags.get("--project");
	const joinDirectory = parsed.flags.get("--join");
	if (joinDirectory !== undefined && (!parsed.switches.has("--workbench") || parsed.flags.has("--prompt")))
		throw new TypeError("--join requires a workbench and does not take a launch prompt");
	if (project !== undefined && !parsed.switches.has("--workbench"))
		throw new TypeError("--project belongs to the workbench: use it with --control --workbench");
	if (project !== undefined && !ENDO_PROJECT_ID_PATTERN_V0.test(project))
		throw new TypeError("--project is a project id (endo.project.…) from `endo project add` or `endo project list`");
	// The interaction mode and the protection profile are chosen HERE, on the attached process's own command line, and nowhere else
	// (docs/designs/develop-everyday-first-001.md §4.1). `endo develop` asks for Everyday; the long spelling stays Strict unless told.
	// They are independent: the mode decides who authorises a send, the profile decides what bounds the agent, and a launch refuses to
	// start rather than quietly serving a weaker one than was asked for.
	const modeFlag = parsed.flags.get("--mode");
	const profileFlag = parsed.flags.get("--protection");
	const confirmFlag = parsed.flags.get("--confirm");
	const workbenchCli = await import("./workbench.ts");
	const budget = workbenchCli.workbenchAuthorityBudgetV0(parsed.flags);
	if (
		(modeFlag !== undefined ||
			profileFlag !== undefined ||
			confirmFlag !== undefined ||
			budget.lifetimeMs !== undefined ||
			budget.maxSends !== undefined) &&
		!parsed.switches.has("--workbench")
	)
		throw new TypeError(
			"--mode, --protection, --confirm and authority budgets belong to the workbench: use them with --control --workbench",
		);
	if (
		modeFlag !== undefined &&
		!(ENDO_INTERACTION_MODES_V0 as readonly string[]).includes(modeFlag) &&
		modeFlag !== "protected"
	)
		throw new TypeError(
			"--mode is everyday, strict or protected (protected is everyday with the restricted profile)",
		);
	if (profileFlag !== undefined && !(ENDO_PROTECTION_PROFILES_V0 as readonly string[]).includes(profileFlag))
		throw new TypeError("--protection is none, workspace or restricted");
	if (confirmFlag !== undefined && confirmFlag !== "phrase" && confirmFlag !== "short")
		throw new TypeError("--confirm is phrase or short");
	// `--mode protected` keeps its name and its guarantee: Everyday interaction under the `restricted` profile, refused before anything
	// starts where that profile is not observed as enforced.
	const mode = (
		modeFlag === "protected" ? "everyday" : (modeFlag ?? (everyday ? "everyday" : "strict"))
	) as EndoInteractionModeV0;
	const profile = (modeFlag === "protected" ? "restricted" : (profileFlag ?? "none")) as EndoProtectionProfileV0;
	let protection = hostExecutionProtectionV0();
	if (parsed.switches.has("--workbench")) workbenchCli.requireWorkbenchTerminalV0();
	if (joinDirectory !== undefined) (await import("./studio-join.ts")).checkEndoWorkbenchJoinV0(joinDirectory);
	// LIVE-PROCESS-CONTAINMENT-001: Pi, and whatever it starts, runs in a scope of its own where the host can give one.
	const selected = options(parsed);
	const isolated =
		profile !== "restricted" && mode === "everyday" && project === undefined && !parsed.flags.has("--prompt")
			? prepareEverydayPiV0(selected)
			: null;
	// F-02: listening starts before Pi is first launched, and ends when everything is closed and reported.
	const signals = attachSignalsV0();
	try {
		if (profile !== "none" && isolated === null) {
			const seen = endoObserveProtectionV0(protection);
			if (seen.state !== "enforced" || !endoProtectionAtLeastV0(seen.level, profile))
				throw new TypeError(
					`--protection ${profile} cannot be observed as enforced on this host, so nothing was started. ${seen.limitations.join(" ")} Use --protection none (the default: the agent is not restricted) if that is acceptable.`,
				);
		}
		let identified!: Awaited<ReturnType<PiAttachmentV0["identify"]>>;
		let checked!: Awaited<ReturnType<PiAttachmentV0["checkLocal"]>>;
		let session: Awaited<ReturnType<PiAttachmentV0["openSession"]>>;
		let pi: PiAttachmentV0 | null = null;
		try {
			const live = isolated === null ? await liveContainmentV0() : null;
			for (const note of live?.notes ?? []) process.stderr.write(`${note}\n`);
			const attachment = new PiAttachmentV0({
				...(isolated?.options ?? selected),
				...(parsed.switches.has("--workbench") ? { workbenchRunGuard: true } : {}),
				...(live?.containment == null
					? {}
					: { processScope: () => liveScopeV0(live.containment as EndoContainmentV0) }),
			});
			pi = attachment;
			session = await attachment.openSession(signals.signal, async () => {
				identified = await attachment.identify();
				printNotificationV0(identified.notification);
				checked = await attachment.checkLocal({ signal: signals.signal });
				if (parsed.flags.has("--prompt")) process.stderr.write(`note: ${ENDO_PROMPT_COST_NOTICE_V0}\n`);
			});
		} catch (error) {
			// A start that failed after launching Pi still reports what it left (Codex, #133), then fails as before.
			const failed = pi?.failedStartCleanup() ?? null;
			if (failed !== null) await reportCleanup({ processCleanup: () => failed });
			if (signals.received !== null) throw startInterruptedV0(signals.received, failed !== null, error);
			throw error;
		}
		// The end of an open is one synchronous stretch: a signal that came during it is seen here, before anything is served or sent.
		await deliverWaitingSignals();
		if (signals.received !== null) {
			// The signal came as the open completed: Pi is stopped and reported like in an interrupted start, without a last read.
			await session.terminate();
			await reportCleanup(session);
			throw startInterruptedV0(signals.received, true, null);
		}
		if (isolated !== null) {
			try {
				protection = isolated.protection(() => session.piSessionId);
				if (profile === "workspace") {
					const seen = endoObserveProtectionV0(protection);
					if (seen.state !== "enforced" || !endoProtectionAtLeastV0(seen.level, "workspace"))
						throw new TypeError(
							`--protection workspace was not observed as enforced in this launch, so it was closed. ${seen.limitations.join(" ")}`,
						);
				}
			} catch (error) {
				await session.close();
				await reportCleanup(session);
				throw error;
			}
		}
		if (parsed.switches.has("--control"))
			return await attachWithControl(parsed, identified.change, checked.state, session, signals, {
				mode,
				profile,
				protection,
				...budget,
				...(isolated === null ? {} : { isolatedWorkspace: isolated.root }),
				...(confirmFlag === undefined ? {} : { confirm: confirmFlag as "phrase" | "short" }),
			});
		let disposition: string | null = null;
		let settled: boolean | null = null;
		try {
			const prompt = parsed.flags.get("--prompt");
			if (prompt !== undefined && signals.received === null) {
				const interrupted = signals.requested.then(() => {
					throw new Error(`${signals.received} while waiting for Pi: the session was closed.`);
				});
				const answer = (async () => {
					disposition = await session.prompt(prompt);
					settled = await session.waitForSettled(wait, signals.signal);
				})();
				answer.catch(() => {});
				await Promise.race([answer, interrupted]);
			}
		} finally {
			await closeSessionV0(session, signals);
			await reportCleanup(session);
		}
		print({
			change: identified.change,
			piSessionId: session.piSessionId,
			prompt: disposition === null ? null : { disposition, settled },
			counters: session.counters,
			state: checked.state,
		});
		summarize(parsed, session.piSessionId, disposition === null ? null : { disposition, settled }, wait);
	} finally {
		try {
			await isolated?.dispose();
		} finally {
			signals.stop();
		}
	}
}

/**
 * `attach --control`: the session stays open and the intervention desk is served on the control endpoint. A prompt, if
 * given, is sent without waiting, so a run can be steered. Ends on a `close` control message, SIGINT or SIGTERM: the
 * desk records consumption and consequences, then the session closes.
 */
async function attachWithControl(
	parsed: ParsedV0,
	change: unknown,
	state: unknown,
	session: Awaited<ReturnType<PiAttachmentV0["openSession"]>>,
	signals: ReturnType<typeof attachSignalsV0>,
	control: {
		mode: EndoInteractionModeV0;
		profile: EndoProtectionProfileV0;
		protection: ReturnType<typeof hostExecutionProtectionV0>;
		isolatedWorkspace?: string;
		confirm?: "phrase" | "short";
		lifetimeMs?: number;
		maxSends?: number;
	},
): Promise<void> {
	const key = session.owner.digestKey();
	const desk = new PiInterventionDeskV0(session, key);
	let server: EndoControlServerV0 | null = null;
	let workbench: WorkbenchHandleV0 | null = null;
	// "unanswered": the prompt was sent and the session was ended before Pi answered it. Null: none was sent.
	let disposition: string | null = null;
	try {
		server = await startEndoControlServerV0(parsed.root, desk, session.owner.attachment);
		if (parsed.switches.has("--workbench"))
			workbench = await (await import("./workbench.ts")).startWorkbenchV0(session, desk, {
				// The directory Pi was actually started in: one source, the attachment's own.
				cwd: control.isolatedWorkspace ?? resolve(session.owner.options.cwd ?? process.cwd()),
				...(control.isolatedWorkspace === undefined ? {} : { isolated: true }),
				...(parsed.flags.has("--project") ? { projectId: parsed.flags.get("--project") as string } : {}),
				...(parsed.flags.has("--join") ? { joinDirectory: parsed.flags.get("--join")! } : {}),
				mode: control.mode,
				...(control.profile === "none" ? {} : { profile: control.profile }),
				protection: control.protection,
				...(control.lifetimeMs === undefined ? {} : { lifetimeMs: control.lifetimeMs }),
				...(control.maxSends === undefined ? {} : { maxSends: control.maxSends }),
				...(control.confirm === undefined ? {} : { confirm: control.confirm }),
			});
		// Starting to serve does not let a waiting signal in: one that came meanwhile is seen here, before the prompt is sent.
		await deliverWaitingSignals();
		if (signals.received !== null) {
			await session.terminate();
			throw startInterruptedV0(signals.received, true, null);
		}
		process.stderr.write(`serving control at ${server.path} (endo steer … ${parsed.root})\n`);
		const prompt = parsed.flags.get("--prompt");
		const ended = Promise.race([server.closeRequested, signals.requested]);
		if (prompt !== undefined && signals.received === null) {
			const answer = session.prompt(prompt);
			// Closing the session fails a prompt Pi has not answered; by then nothing waits for it.
			answer.catch(() => {});
			disposition = await Promise.race([answer, ended.then(() => "unanswered")]);
		}
		await ended;
		await desk.finish({ final: true });
	} finally {
		await workbench?.stop();
		await server?.close();
		await closeSessionV0(session, signals);
		await reportCleanup(session);
	}
	print({
		change,
		piSessionId: session.piSessionId,
		prompt: disposition,
		interventions: desk.status(),
		counters: session.counters,
		state,
	});
	// The control path does not wait for the run to settle: acceptance is all it can report.
	summarize(
		parsed,
		session.piSessionId,
		disposition === null ? null : { disposition: disposition === "unanswered" ? null : disposition, settled: null },
		0,
	);
}

const DEVELOP_VALUE_FLAGS = new Set([
	...VALUE_FLAGS,
	"--root",
	"--harness",
	"--executable",
	"--effort",
	"--sandbox",
	"--agent-command",
	"--agent-arg",
	"--env-pass",
]);
const DEVELOP_CODEX_DISALLOWED_FLAGS = new Set([
	"--pi",
	"--provider",
	"--tools",
	"--prompt",
	"--wait",
	"--agent-command",
	"--agent-arg",
	"--env-pass",
]);
const DEVELOP_ACP_DISALLOWED_FLAGS = new Set([
	"--pi",
	"--provider",
	"--model",
	"--tools",
	"--prompt",
	"--wait",
	"--executable",
	"--effort",
	"--sandbox",
	"--ephemeral",
]);

function extractDevelopHarness(argv: readonly string[]): { harness: "pi" | "codex" | "acp"; rest: string[] } {
	let harness: "pi" | "codex" | "acp" = "pi";
	const rest: string[] = [];
	for (let i = 0; i < argv.length; i += 1) {
		const token = argv[i]!;
		if (token === "--") {
			rest.push(...argv.slice(i));
			break;
		}
		if (token === "--harness") {
			const val = argv[i + 1];
			if (val === undefined) throw new TypeError("the flag --harness needs a value (pi, codex or acp)");
			if (val !== "pi" && val !== "codex" && val !== "acp")
				throw new TypeError(`unknown --harness value "${val}" (expected pi, codex or acp)`);
			harness = val;
			i += 1;
			continue;
		}
		rest.push(token);
		if (DEVELOP_VALUE_FLAGS.has(token) && i + 1 < argv.length) {
			rest.push(argv[i + 1]!);
			i += 1;
		}
	}
	return { harness, rest };
}

/**
 * `endo develop [...]`: the everyday spelling of `endo harness attach [...] --control --workbench` (DEVELOP-UX-001) for Pi,
 * with `--harness codex` a live Codex workbench (`endo codex session --workbench`), or with `--harness acp` a live ACP v1
 * workbench (`endo acp session --workbench`). One-word `endo develop` remains Pi unchanged.
 */
export async function developCommand(argv: readonly string[]): Promise<void> {
	if (endoIsHelpV0(argv)) {
		process.stdout.write(`${ENDO_DEVELOP_USAGE_V0}\n`);
		return;
	}
	const { harness, rest } = extractDevelopHarness(argv);
	if (harness === "codex") {
		for (let i = 0; i < rest.length; i += 1) {
			const token = rest[i]!;
			if (token === "--") break;
			if (DEVELOP_CODEX_DISALLOWED_FLAGS.has(token)) {
				throw new TypeError(`flag ${token} is not supported with \`endo develop --harness codex\``);
			}
			if (DEVELOP_VALUE_FLAGS.has(token)) i += 1;
		}
		const { codexSessionCommand } = await import("./codex.ts");
		return codexSessionCommand([...rest, "--workbench"]);
	}
	if (harness === "acp") {
		let passthroughIdx = -1;
		for (let i = 0; i < rest.length; i += 1) {
			const token = rest[i]!;
			if (token === "--") {
				passthroughIdx = i;
				break;
			}
			if (DEVELOP_ACP_DISALLOWED_FLAGS.has(token)) {
				throw new TypeError(`flag ${token} is not supported with \`endo develop --harness acp\``);
			}
			if (DEVELOP_VALUE_FLAGS.has(token)) i += 1;
		}
		const { acpSessionCommand } = await import("./acp.ts");
		const withWorkbench =
			passthroughIdx === -1
				? [...rest, "--workbench"]
				: [...rest.slice(0, passthroughIdx), "--workbench", ...rest.slice(passthroughIdx)];
		return acpSessionCommand(withWorkbench);
	}
	return attach(rest, true);
}

export const HARNESS_COMMANDS_V0: Readonly<Record<string, (argv: readonly string[]) => Promise<void>>> = {
	status: harnessStatusCommand,
	overview: harnessOverviewCommand,
	identify: harnessIdentifyCommand,
	check: harnessCheckCommand,
	study: harnessStudyCommand,
	attach: harnessAttachCommand,
};
