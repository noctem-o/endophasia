/**
 * CLI entrypoints for the governed live ACP v1 integration (`DEVELOP-ACP-LIVE-001`):
 *
 *   endo acp session [<root> | --root dir] --agent-command <cmd> [--agent-arg <arg>]... [--env-pass <VAR>]...
 *     --cwd <dir> [--attachment <id>] [--workbench [--project <id>] [--mode everyday|strict|protected]
 *     [--protection none|workspace|restricted] [--confirm phrase|short] [--join <dir>]] [-- <agent-args...>]
 *
 * Also invoked via:
 *   endo develop --harness acp --agent-command <cmd> [--agent-arg <arg>]... [-- <agent-args...>]
 *
 * Always launches an independently owned ACP v1 process directly via argv (never via a shell), with an explicit
 * minimal child environment (`PATH`, `HOME`, plus any `--env-pass <VAR>` explicitly requested). Requires a verified
 * controlling terminal (`requireWorkbenchTerminalV0`): operator authority and native ACP permission decisions are
 * never read from a pipe or file.
 */

import { realpathSync } from "node:fs";
import { resolve } from "node:path";
import { createInterface, type Interface } from "node:readline/promises";
import { ACP_PERMISSION_WITHDRAWN_V0, acpPermissionEndedByAgentV0 } from "../adapters/acp/client.ts";
import { AcpLiveControllerV0, type AcpOperationApproverV0 } from "../adapters/acp/controller.ts";
import {
	AcpDevelopAdapterV0,
	type AcpNativePermissionHandlerV0,
	acpReportedSelectorV0,
} from "../adapters/acp/develop-adapter.ts";
import { resolveAcpExecutableV0 } from "../adapters/acp/identity.ts";
import {
	ACP_MAX_PENDING_PERMISSIONS_V0,
	ACP_MAX_PERMISSION_SUMMARY_CHARS_V0,
	buildAcpNativePermissionDecisionV0,
} from "../adapters/acp/native-permissions.ts";
import { type EndoContainmentV0, liveScopeV0 } from "../adapters/sandbox/containment.ts";
import type { EndoJoinedAttachmentV0 } from "../cockpit-http/live-attachment-ipc.ts";
import { ENDO_PROJECT_ID_PATTERN_V0 } from "../protocol/develop-tasks.ts";
import { isWellFormedKindV0 } from "../protocol/identity.ts";
import {
	type EndoExecutionProtectionV0,
	endoObserveProtectionV0,
	endoProtectionAtLeastV0,
} from "../runtime/contracts/execution-protection.ts";
import { attachEndoEventStoreWriterV0, type EndoEventStoreWriterV0 } from "../storage/store-format-write.ts";
import {
	ENDO_TERMINAL_DISPATCH_ACP_REFUSAL_V0,
	endoTerminalDispatchReportV0,
	parseEndoTerminalDispatchLineV0,
} from "./assignment-dispatch-terminal.ts";
import { hostExecutionProtectionV0 } from "./execution-protection.ts";
import { ENDO_ACP_SESSION_USAGE_V0, endoIsHelpV0 } from "./help.ts";
import { liveContainmentV0 } from "./process-cleanup.ts";
import { announceEndoRootV0, takeEndoRootV0 } from "./root-args.ts";
import {
	TERMINAL_PERMISSION_UNBOUND_V0,
	TerminalPermissionConfirmationsV0,
	terminalShortCodeV0,
} from "./terminal-permission.ts";
import { budgetWords, protectionWords, requireWorkbenchTerminalV0, workbenchAuthorityBudgetV0 } from "./workbench.ts";

const VALUE_FLAGS = new Set([
	"--attachment",
	"--agent-command",
	"--agent-arg",
	"--env-pass",
	"--cwd",
	"--project",
	"--confirm",
	"--mode",
	"--protection",
	"--authority-lifetime",
	"--authority-max-sends",
	"--join",
]);
const REPEATABLE_FLAGS = new Set(["--agent-arg", "--env-pass"]);
const BOOL_FLAGS = new Set(["--workbench"]);
const ENV_NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;

const ANSI_ESCAPE_SEQUENCES = /\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)|[@-Z\\-_])/g;
const UNSAFE_TERMINAL_CHARS = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g;

const sanitizeTerminalField = (value: string, max = 256): string => {
	const cleaned = value.replace(ANSI_ESCAPE_SEQUENCES, "").replace(UNSAFE_TERMINAL_CHARS, " ").trim();
	if (cleaned.length <= max) return cleaned;
	return max > 3 ? `${cleaned.slice(0, max - 3)}...` : cleaned.slice(0, max);
};

/** Bounded, control-sequence-free single-line terminal diagnostic sanitizer (D06). */
export function sanitizeAcpTerminalDiagnosticV0(value: string, max = 512): string {
	return sanitizeTerminalField(value, max);
}

/**
 * Bounded, immediately cancellable FIFO terminal prompt queue (D05).
 *
 * Unlike a naive `.then()` promise chain:
 * - Queued entries whose `AbortSignal` fires while waiting are IMMEDIATELY evicted from the queue, release their
 *   callbacks/references, remove abort listeners, and resolve with `onCancelled()` — never reaching the terminal later.
 * - Enqueuing past `maxQueued` fails closed immediately with `onCancelled()` without growing retained state.
 * - `cancelAll()` immediately drains and cancels all queued entries on disconnect, close, or shutdown.
 */
interface QueuedTerminalPromptEntry {
	readonly fn: () => Promise<unknown>;
	readonly urgent: boolean;
	readonly signal: AbortSignal | undefined;
	readonly resolve: (value: unknown) => void;
	readonly reject: (reason: unknown) => void;
	readonly onCancelled: () => unknown;
	onAbort: (() => void) | undefined;
}

export class CancellableTerminalPromptQueueV0 {
	readonly #maxQueued: number;
	readonly #onPreemptRepl: (() => void) | undefined;
	readonly #queue: QueuedTerminalPromptEntry[] = [];
	#running = false;
	#urgentCount = 0;

	constructor(options?: { readonly maxQueued?: number; readonly onPreemptRepl?: () => void }) {
		this.#maxQueued = options?.maxQueued ?? ACP_MAX_PENDING_PERMISSIONS_V0 + 4;
		this.#onPreemptRepl = options?.onPreemptRepl;
	}

	get queuedCount(): number {
		return this.#queue.length;
	}

	get urgentCount(): number {
		return this.#urgentCount;
	}

	get active(): boolean {
		return this.#running;
	}

	enqueue<T>(
		fn: () => Promise<T>,
		options: { readonly preemptRepl: boolean; readonly signal?: AbortSignal; readonly onCancelled: () => T },
	): Promise<T> {
		const { preemptRepl, signal, onCancelled } = options;
		if (signal?.aborted) {
			return Promise.resolve(onCancelled());
		}
		if (this.#queue.length >= this.#maxQueued) {
			return Promise.resolve(onCancelled());
		}
		return new Promise<T>((resolve, reject) => {
			if (preemptRepl) {
				this.#urgentCount += 1;
				this.#onPreemptRepl?.();
			}
			const entry: QueuedTerminalPromptEntry = {
				fn,
				urgent: preemptRepl,
				signal,
				resolve: resolve as (value: unknown) => void,
				reject,
				onCancelled,
				onAbort: undefined,
			};
			if (signal !== undefined) {
				const onAbort = () => {
					const idx = this.#queue.indexOf(entry);
					if (idx !== -1) {
						this.#queue.splice(idx, 1);
						if (entry.urgent) this.#urgentCount = Math.max(0, this.#urgentCount - 1);
						entry.resolve(entry.onCancelled());
					}
				};
				entry.onAbort = onAbort;
				signal.addEventListener("abort", onAbort, { once: true });
			}
			this.#queue.push(entry);
			void this.#drain();
		});
	}

	/** Immediately evict and resolve all waiting entries as cancelled (active item is cancelled via its AbortSignal). */
	cancelAll(): void {
		while (this.#queue.length > 0) {
			const entry = this.#queue.shift()!;
			if (entry.onAbort !== undefined) entry.signal?.removeEventListener("abort", entry.onAbort);
			if (entry.urgent) this.#urgentCount = Math.max(0, this.#urgentCount - 1);
			entry.resolve(entry.onCancelled());
		}
	}

	async #drain(): Promise<void> {
		if (this.#running) return;
		this.#running = true;
		try {
			while (this.#queue.length > 0) {
				const entry = this.#queue.shift()!;
				if (entry.onAbort !== undefined) entry.signal?.removeEventListener("abort", entry.onAbort);
				if (entry.signal?.aborted) {
					if (entry.urgent) this.#urgentCount = Math.max(0, this.#urgentCount - 1);
					entry.resolve(entry.onCancelled());
					continue;
				}
				try {
					const value = await entry.fn();
					entry.resolve(value);
				} catch (error) {
					entry.reject(error);
				} finally {
					if (entry.urgent) this.#urgentCount = Math.max(0, this.#urgentCount - 1);
				}
			}
		} finally {
			this.#running = false;
		}
	}
}

const TERMINAL_MULTILINE_UNSAFE = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g;

/** Escape terminal control sequences (CSI/OSC/ESC/BEL/C0/C1/DEL/bidi) in multiline output while preserving `\n` and `\t`. */
export function sanitizeAcpTerminalMultilineV0(value: string): string {
	return value.replace(/\r\n/g, "\n").replace(TERMINAL_MULTILINE_UNSAFE, (ch) => {
		const code = ch.charCodeAt(0);
		return code <= 0xff ? `\\x${code.toString(16).padStart(2, "0")}` : `\\u${code.toString(16).padStart(4, "0")}`;
	});
}

/** Format the ACP startup banner for stderr, sanitizing all runtime-reported strings without mutating protocol IDs. */
export function formatAcpStartupBannerV0(input: {
	readonly prefix: string;
	readonly sessionId: string;
	readonly protocolVersion: number;
	readonly agentName: string | null;
	readonly agentVersion: string | null;
	readonly reportedModel: string | null;
	readonly reportedEffort: string | null;
	readonly nativeMode: string | null;
}): string {
	const safeSession = sanitizeTerminalField(input.sessionId, 160) || "unknown";
	const safeAgent = sanitizeTerminalField(input.agentName ?? "unknown", 128) || "unknown";
	const safeVersion = input.agentVersion ? sanitizeTerminalField(input.agentVersion, 64) : "";
	const safeModel = sanitizeTerminalField(input.reportedModel ?? "unknown", 128) || "unknown";
	const safeEffort = input.reportedEffort ? sanitizeTerminalField(input.reportedEffort, 64) : "";
	const safeMode = input.nativeMode ? sanitizeTerminalField(input.nativeMode, 128) : "";
	return (
		`${input.prefix}ACP live session ready (session=${safeSession}, protocol=v${input.protocolVersion}, ` +
		`agent=${safeAgent}${safeVersion ? `@${safeVersion}` : ""}, model=${safeModel}` +
		`${safeEffort ? `, effort=${safeEffort}` : ""}${safeMode ? `, native mode=${safeMode}` : ""})\n`
	);
}

/**
 * Said beside the banner when the agent reports a permission mode: the agent alone decides which tool calls it asks
 * about, so a quiet terminal does not mean that nothing ran.
 */
function formatAcpNativeModeNote(prefix: string, nativeMode: string | null): string {
	const mode = nativeMode === null ? "" : sanitizeTerminalField(nativeMode, 128);
	return mode === ""
		? ""
		: `${prefix}Native permission mode "${mode}" belongs to the agent: it decides which tool calls it asks about here. Endophasia neither sets nor overrides it.\n`;
}

function formatAcpLiveChunkForTerminal(content: unknown): string | null {
	if (content === null || typeof content !== "object") return null;
	const rec = content as Record<string, unknown>;
	if (rec.type === "text" && typeof rec.text === "string") {
		return rec.text.length > 0 ? sanitizeAcpTerminalMultilineV0(rec.text) : null;
	}
	if (typeof rec.type === "string" && rec.type.length > 0) {
		return `[unsupported content: ${sanitizeTerminalField(rec.type, 32)}]`;
	}
	return "[unsupported content]";
}

const hhmmss = (ms: number): string => new Date(ms).toTimeString().slice(0, 8);

/** Split CLI args before and after the first standalone `--` separator (respecting value flags before `--`). */
function splitPassthroughArgs(argv: readonly string[]): { head: string[]; passthrough: string[] } {
	const valueFlagsWithRoot = new Set([...VALUE_FLAGS, "--root"]);
	for (let i = 0; i < argv.length; i += 1) {
		const token = argv[i]!;
		if (token === "--") {
			return { head: argv.slice(0, i), passthrough: argv.slice(i + 1) };
		}
		if (valueFlagsWithRoot.has(token)) {
			i += 1;
		}
	}
	return { head: [...argv], passthrough: [] };
}

function parseFlags(args: readonly string[]): {
	flags: Map<string, string>;
	agentArgs: string[];
	envPass: string[];
	booleans: Set<string>;
} {
	const flags = new Map<string, string>();
	const agentArgs: string[] = [];
	const envPass: string[] = [];
	const booleans = new Set<string>();
	for (let i = 0; i < args.length; i += 1) {
		const token = args[i]!;
		if (BOOL_FLAGS.has(token)) {
			booleans.add(token);
			continue;
		}
		if (VALUE_FLAGS.has(token)) {
			const val = args[i + 1];
			if (val === undefined) throw new TypeError(`flag ${token} requires a value`);
			if (token === "--join" && (val === "" || val.startsWith("--") || flags.has(token))) {
				throw new TypeError("--join needs one directory");
			}
			if (REPEATABLE_FLAGS.has(token)) {
				if (token === "--agent-arg") {
					agentArgs.push(val);
				} else if (token === "--env-pass") {
					if (!ENV_NAME_PATTERN.test(val)) {
						throw new TypeError(`invalid --env-pass variable name "${sanitizeTerminalField(val, 64)}"`);
					}
					envPass.push(val);
				}
			} else {
				if (flags.has(token))
					throw new TypeError(`flag ${sanitizeTerminalField(token, 64)} was given more than once`);
				flags.set(token, val);
			}
			i += 1;
			continue;
		}
		throw new TypeError(`unknown flag: ${sanitizeTerminalField(token, 64)}`);
	}
	return { flags, agentArgs, envPass, booleans };
}

/** Build the explicit child environment: minimal PATH + HOME plus explicitly requested `--env-pass` variables. */
export function buildAcpChildEnvV0(
	envPass: readonly string[],
	sourceEnv: Readonly<Record<string, string | undefined>> = process.env,
): Record<string, string> {
	const env: Record<string, string> = {};
	if (typeof sourceEnv.PATH === "string") env.PATH = sourceEnv.PATH;
	if (typeof sourceEnv.HOME === "string") env.HOME = sourceEnv.HOME;
	for (const name of envPass) {
		if (!ENV_NAME_PATTERN.test(name)) {
			throw new TypeError(`invalid --env-pass variable name "${sanitizeTerminalField(name, 64)}"`);
		}
		const val = sourceEnv[name];
		if (typeof val === "string") env[name] = val;
	}
	return env;
}

export interface AcpSessionLaunchArgsV0 {
	readonly root: string;
	readonly projectScope: string;
	readonly attachmentId: string;
	readonly agentCommand: string;
	readonly agentArgs: readonly string[];
	readonly env: Readonly<Record<string, string>>;
}

export interface AcpWorkbenchLaunchArgsV0 extends AcpSessionLaunchArgsV0 {
	readonly projectId?: string;
	readonly joinDirectory?: string;
	readonly confirm: "phrase" | "short";
	readonly mode: "everyday" | "strict";
	readonly profile: "none" | "workspace" | "restricted";
	readonly lifetimeMs?: number;
	readonly maxSends?: number;
}

/**
 * `endo acp session [<root> | --root dir] --agent-command <cmd> [--agent-arg <arg>]... [--env-pass <VAR>]... --cwd <dir> [--attachment acp.default] [--workbench ...]`
 */
export async function acpSessionCommand(argv: readonly string[]): Promise<void> {
	if (endoIsHelpV0(argv)) {
		process.stdout.write(`${ENDO_ACP_SESSION_USAGE_V0}\n`);
		return;
	}
	try {
		await runAcpSessionCommand(argv);
	} catch (error) {
		// Deliberate terminal display sanitization boundary (D06): preserve intentional usage text, but ensure every
		// startup diagnostic thrown to `cli/index.ts` is bounded and stripped of terminal/bidi control sequences.
		if (error instanceof TypeError && error.message.includes(ENDO_ACP_SESSION_USAGE_V0)) {
			throw error;
		}
		const raw = error instanceof Error ? error.message : String(error);
		const safe = sanitizeAcpTerminalDiagnosticV0(raw, 512) || "ACP session failed to start.";
		if (error instanceof TypeError) {
			throw new TypeError(safe, { cause: error });
		}
		throw new Error(safe, { cause: error });
	}
}

async function runAcpSessionCommand(argv: readonly string[]): Promise<void> {
	const { head, passthrough } = splitPassthroughArgs(argv);
	const taken = takeEndoRootV0(head, 0, VALUE_FLAGS);
	const { flags, agentArgs, envPass, booleans } = parseFlags(taken.rest);
	const workbench = booleans.has("--workbench");
	const joinDirectory = flags.get("--join");
	if (joinDirectory !== undefined && !workbench) throw new TypeError("--join requires --workbench");

	const projectId = flags.get("--project");
	const confirmFlag = flags.get("--confirm");
	const modeFlag = flags.get("--mode");
	const profileFlag = flags.get("--protection");
	const budget = workbenchAuthorityBudgetV0(flags);
	if (
		!workbench &&
		(projectId !== undefined ||
			confirmFlag !== undefined ||
			modeFlag !== undefined ||
			profileFlag !== undefined ||
			budget.lifetimeMs !== undefined ||
			budget.maxSends !== undefined)
	) {
		throw new TypeError("--project, --confirm, --mode, --protection and authority budgets require --workbench");
	}
	if (modeFlag !== undefined && modeFlag !== "everyday" && modeFlag !== "strict" && modeFlag !== "protected") {
		throw new TypeError("--mode is everyday, strict or protected");
	}
	if (
		profileFlag !== undefined &&
		profileFlag !== "none" &&
		profileFlag !== "workspace" &&
		profileFlag !== "restricted"
	) {
		throw new TypeError("--protection is none, workspace or restricted");
	}
	const interactionMode =
		modeFlag === undefined ? (workbench ? "everyday" : "strict") : modeFlag === "protected" ? "everyday" : modeFlag;
	const protectionProfile = modeFlag === "protected" ? "restricted" : (profileFlag ?? "none");
	if (confirmFlag !== undefined && confirmFlag !== "phrase" && confirmFlag !== "short") {
		throw new TypeError("--confirm is phrase or short");
	}
	if (protectionProfile !== "none") {
		const seen = endoObserveProtectionV0(hostExecutionProtectionV0(undefined, "The agent"));
		const need = protectionProfile === "restricted" ? "restricted" : "workspace";
		if (seen.state !== "enforced" || !endoProtectionAtLeastV0(seen.level, need)) {
			throw new TypeError(
				`--protection ${protectionProfile} cannot be observed as enforced on this host, so nothing was started. ${seen.limitations.join(" ")} Use --protection none (the default: the agent is not restricted) if that is acceptable.`,
			);
		}
	}
	if (projectId !== undefined && !ENDO_PROJECT_ID_PATTERN_V0.test(projectId)) {
		throw new TypeError("--project is a project id (endo.project.…) from `endo project add` or `endo project list`");
	}
	const agentCommand = flags.get("--agent-command");
	if (agentCommand === undefined || agentCommand.trim().length === 0) {
		throw new TypeError(
			`--agent-command <cmd> is required to launch an ACP v1 agent explicitly.\n${ENDO_ACP_SESSION_USAGE_V0}`,
		);
	}
	const attachmentId = flags.get("--attachment") ?? "acp.default";
	if (!isWellFormedKindV0(attachmentId)) {
		throw new TypeError("--attachment must be a well-formed dotted identifier (e.g. acp.default)");
	}
	const cwdRaw = flags.get("--cwd") ?? (workbench ? process.cwd() : undefined);
	if (cwdRaw === undefined || cwdRaw.length === 0) {
		throw new TypeError(ENDO_ACP_SESSION_USAGE_V0);
	}

	requireWorkbenchTerminalV0();
	if (joinDirectory !== undefined) (await import("./studio-join.ts")).checkEndoWorkbenchJoinV0(joinDirectory);

	const projectScope = realpathSync(resolve(cwdRaw));
	const env = buildAcpChildEnvV0(envPass);
	const resolved = await resolveAcpExecutableV0({ command: agentCommand, ...(env.PATH ? { path: env.PATH } : {}) });
	if (resolved.resolvedPath === null) {
		throw new Error(
			`ACP agent executable "${sanitizeTerminalField(agentCommand, 128)}" could not be resolved on PATH or as an explicit executable file. Check --agent-command and PATH; Endophasia never installs or invokes a shell to locate agents.`,
		);
	}
	announceEndoRootV0(taken);

	const launchArgs: AcpSessionLaunchArgsV0 = {
		root: taken.root,
		projectScope,
		attachmentId,
		agentCommand: resolved.resolvedPath,
		agentArgs: [...agentArgs, ...passthrough],
		env,
	};
	if (workbench) {
		return runAcpWorkbenchSession({
			...launchArgs,
			...(projectId === undefined ? {} : { projectId }),
			...(joinDirectory === undefined ? {} : { joinDirectory }),
			confirm: (confirmFlag as "phrase" | "short" | undefined) ?? "phrase",
			mode: interactionMode as "everyday" | "strict",
			profile: protectionProfile as "none" | "workspace" | "restricted",
			...budget,
		});
	}
	return withAcpWriter(launchArgs, (writer) => runAcpTerminalSession(launchArgs, writer));
}

async function withAcpWriter(
	args: AcpSessionLaunchArgsV0,
	run: (writer: EndoEventStoreWriterV0) => Promise<void>,
): Promise<void> {
	const writer = attachEndoEventStoreWriterV0(args.root, args.attachmentId);
	try {
		await run(writer);
	} finally {
		writer.close();
	}
}

/** Format an ACP startup error with bounded terminal sanitization across all branches (auth, handshake, and generic). */
export function formatAcpOpenErrorV0(error: unknown, agentCommand: string): Error {
	const msg = sanitizeAcpTerminalDiagnosticV0(error instanceof Error ? error.message : String(error), 512);
	const safeCmd = sanitizeTerminalField(agentCommand, 128) || "(unknown)";
	const safeDetail = msg.length > 0 ? msg : "unknown startup failure";
	if (/auth|unauthenticated|credential|login|401|403|-32000/i.test(safeDetail)) {
		return new Error(
			`ACP agent "${safeCmd}" rejected session startup due to authentication (${safeDetail}). Authenticate the agent natively outside Endophasia, then retry.`,
			{ cause: error },
		);
	}
	if (
		/protocol ?version|unsupported|invalid.*initialize|missing.*sessionId|no numeric protocolVersion/i.test(
			safeDetail,
		)
	) {
		return new Error(`ACP agent "${safeCmd}" failed ACP v1 protocol handshake (${safeDetail}).`, { cause: error });
	}
	return new Error(`ACP agent "${safeCmd}" failed to start (${safeDetail}).`, { cause: error });
}

function formatPermissionPrompt(request: Parameters<AcpNativePermissionHandlerV0>[0], allowPhrase: string): string {
	const optionsText = request.options
		.map(
			(opt, i) =>
				`    [${i + 1}] ${sanitizeTerminalField(opt.name, 96)} (${opt.kind}${opt.oneShot ? "" : " — persistent policy withheld in tranche 1"})`,
		)
		.join("\n");
	const persistentNote = request.offersPersistentPolicy
		? "  Policy:  Agent offered persistent allow/reject options; Endophasia tranche 1 permits one-shot decisions only.\n"
		: "";
	return (
		`\n[NATIVE ACP PERMISSION REQUEST]\n` +
		`  Request: ${sanitizeTerminalField(request.requestId, 128)}\n` +
		`  Tool:    ${request.toolTitle ? sanitizeTerminalField(request.toolTitle, 120) : "(unnamed)"}${request.toolKind ? ` (${sanitizeTerminalField(request.toolKind, 48)})` : ""}${request.toolCallId ? ` [${sanitizeTerminalField(request.toolCallId, 64)}]` : ""}\n` +
		`  Summary: ${sanitizeTerminalField(request.summary, ACP_MAX_PERMISSION_SUMMARY_CHARS_V0)}\n` +
		`  Options:\n${optionsText}\n` +
		persistentNote +
		`  Note:    Native ACP permissions are authorized ONLY here on the terminal (never from the browser).\n` +
		`  Type "${allowPhrase}" to allow this request once, "CANCEL" to cancel, or anything else to deny once:\n`
	);
}

/** A permission prompt ended because of something the agent did: say what, and drop whatever was typed as its answer. */
function endPermissionPromptEndedByAgent(rl: Interface, signal: AbortSignal, write: (text: string) => void): void {
	const ended = acpPermissionEndedByAgentV0(signal);
	if (ended === undefined) return;
	rl.write(null, { ctrl: true, name: "u" });
	write(
		ended === ACP_PERMISSION_WITHDRAWN_V0
			? "\nThe agent withdrew this permission request. Nothing was allowed.\n"
			: "\nThe agent used this request's ID again, so an answer could be for either. Nothing was allowed.\n",
	);
}

async function runAcpTerminalSession(args: AcpSessionLaunchArgsV0, writer: EndoEventStoreWriterV0): Promise<void> {
	const live = await liveContainmentV0(undefined, undefined, "The agent");
	for (const note of live.notes) process.stderr.write(`${note}\n`);

	const rl = createInterface({ input: process.stdin, output: process.stderr, terminal: true });
	const write = (text: string) => process.stderr.write(text);

	let replPromptAbort: AbortController | null = null;
	let shuttingDown = false;
	const shutdownAbort = new AbortController();
	const promptQueue = new CancellableTerminalPromptQueueV0({
		onPreemptRepl: () => replPromptAbort?.abort(),
	});
	const onSignal = (): void => {
		shuttingDown = true;
		shutdownAbort.abort();
		replPromptAbort?.abort();
		promptQueue.cancelAll();
		rl.close();
	};
	process.on("SIGINT", onSignal);
	process.on("SIGTERM", onSignal);

	const approveOperation: AcpOperationApproverV0 = (prompt, signal) => {
		const combinedSignal = AbortSignal.any([signal, shutdownAbort.signal]);
		return promptQueue.enqueue(
			async () => {
				if (shuttingDown || combinedSignal.aborted) return { approved: false, reason: "aborted" };
				write(
					`\n[GOVERNED APPROVAL REQUIRED — ACP]\n` +
						`  Operation: ${prompt.operation}\n` +
						`  Session:   ${sanitizeTerminalField(prompt.sessionId, 160)} (instance ${prompt.instanceId})\n` +
						`  Workspace: ${prompt.projectScope}\n` +
						`  Preview:   ${prompt.preview}\n` +
						`  Type exact phrase to approve: ${prompt.requiredPhrase}\n`,
				);
				try {
					const answer = (await rl.question("approval> ", { signal: combinedSignal })).trim();
					if (shuttingDown || combinedSignal.aborted) return { approved: false, reason: "aborted" };
					if (answer === prompt.requiredPhrase) {
						return { approved: true, mechanism: "terminal-phrase" };
					}
					return { approved: false, reason: "Approval phrase did not match." };
				} catch {
					return { approved: false, reason: "aborted" };
				}
			},
			{ preemptRepl: true, signal: combinedSignal, onCancelled: () => ({ approved: false, reason: "aborted" }) },
		);
	};

	const confirmations = new TerminalPermissionConfirmationsV0();
	const handleNativePermission: AcpNativePermissionHandlerV0 = (request, signal) => {
		const combinedSignal = AbortSignal.any([signal, shutdownAbort.signal]);
		return promptQueue.enqueue(
			async () => {
				if (shuttingDown || combinedSignal.aborted) return null;
				for (;;) {
					const confirmation = confirmations.issue();
					write(formatPermissionPrompt(request, confirmation.phrase));
					try {
						const answer = await rl.question("native-permission> ", { signal: combinedSignal });
						if (shuttingDown || combinedSignal.aborted || adapter.snapshot().connection.state !== "connected") {
							return null;
						}
						const decision = confirmation.read(answer);
						if (decision !== "unbound") {
							return buildAcpNativePermissionDecisionV0({ request: request.normalized, decision });
						}
						write(TERMINAL_PERMISSION_UNBOUND_V0);
					} catch {
						endPermissionPromptEndedByAgent(rl, combinedSignal, write);
						return null;
					} finally {
						confirmation.end();
					}
				}
			},
			{ preemptRepl: true, signal: combinedSignal, onCancelled: () => null },
		);
	};

	const adapter = new AcpDevelopAdapterV0({
		root: args.root,
		attachmentId: args.attachmentId,
		projectScope: args.projectScope,
		command: args.agentCommand,
		args: args.agentArgs,
		env: args.env,
		...(live.containment === null ? {} : { scope: liveScopeV0(live.containment as EndoContainmentV0) }),
		onNativePermissionRequest: handleNativePermission,
	});

	let streamingKind: "assistant" | "thought" | null = null;
	const flushStreamLine = (): void => {
		if (streamingKind !== null) {
			write("\n");
			streamingKind = null;
		}
	};

	const stopLiveSub = adapter.subscribeLiveUpdates((event) => {
		if (event.kind !== "stable") return;
		if (event.variant === "agent_message_chunk" || event.variant === "agent_thought_chunk") {
			const text = formatAcpLiveChunkForTerminal(event.update.content);
			if (text === null) return;
			const nextKind = event.variant === "agent_thought_chunk" ? "thought" : "assistant";
			if (streamingKind !== nextKind) {
				flushStreamLine();
				write(nextKind === "thought" ? "\n[thought:runtime] " : "\n[assistant] ");
				streamingKind = nextKind;
			}
			write(text);
		}
	});

	const stopSub = adapter.subscribeObservations((obs) => {
		if (obs.body.kind === "tool-activity") {
			flushStreamLine();
			write(
				`\n[activity:${obs.body.activityKind}] ${sanitizeTerminalField(obs.body.name, 160)} -> ${obs.body.phase}\n`,
			);
		} else if (obs.body.kind === "lifecycle") {
			flushStreamLine();
			const safeDetail = obs.body.detail ? sanitizeTerminalField(obs.body.detail, 256) : "";
			write(`\n[lifecycle] ${obs.body.event}${safeDetail ? `: ${safeDetail}` : ""}\n`);
		}
	});

	const controller = new AcpLiveControllerV0({ adapter, approveOperation });
	try {
		let opened: Awaited<ReturnType<AcpDevelopAdapterV0["open"]>>;
		try {
			opened = await adapter.open(writer);
		} catch (error) {
			throw formatAcpOpenErrorV0(error, args.agentCommand);
		}
		const view = adapter.liveView();
		write(
			`${formatAcpStartupBannerV0({
				prefix: "",
				sessionId: opened.sessionId,
				protocolVersion: opened.initialize.protocolVersion,
				agentName: view.agentInfo.name,
				agentVersion: view.agentInfo.version,
				reportedModel: view.reportedModel,
				reportedEffort: acpReportedSelectorV0(view.configuration, "effort"),
				nativeMode: view.currentModeId,
			})}${formatAcpNativeModeNote("", view.currentModeId)}Commands: prompt <text> | cancel | status | view | quit\n`,
		);
		while (!shuttingDown) {
			const result = await promptQueue.enqueue(
				async (): Promise<{ kind: "line"; line: string } | { kind: "preempted" } | { kind: "eof" }> => {
					if (shuttingDown) return { kind: "eof" };
					if (promptQueue.urgentCount > 0) return { kind: "preempted" };
					const ac = new AbortController();
					replPromptAbort = ac;
					try {
						const raw = await rl.question("acp> ", { signal: ac.signal });
						return { kind: "line", line: raw.trim() };
					} catch {
						if (ac.signal.aborted && !shuttingDown) return { kind: "preempted" };
						return { kind: "eof" };
					} finally {
						if (replPromptAbort === ac) replPromptAbort = null;
					}
				},
				{ preemptRepl: false, signal: shutdownAbort.signal, onCancelled: () => ({ kind: "eof" as const }) },
			);
			if (result.kind === "eof") break;
			if (result.kind === "preempted") continue;
			const line = result.line;
			if (line === "quit" || line === "exit") break;
			if (line === "") continue;
			if (line === "status") {
				write(`${JSON.stringify(controller.status(), null, 2)}\n`);
				continue;
			}
			if (line === "view") {
				write(`${JSON.stringify(adapter.liveView(), null, 2)}\n`);
				continue;
			}
			if (line === "cancel") {
				const out = await controller.requestTerminalCancel();
				write(`${JSON.stringify(out)}\n`);
				continue;
			}
			if (line.startsWith("prompt ")) {
				const msg = line.slice("prompt ".length).trim();
				const out = await controller.requestPrompt(msg, shutdownAbort.signal);
				write(`${JSON.stringify(out)}\n`);
				continue;
			}
			write("Unknown command. Use: prompt <text> | cancel | status | view | quit\n");
		}
	} finally {
		process.off("SIGINT", onSignal);
		process.off("SIGTERM", onSignal);
		promptQueue.cancelAll();
		stopLiveSub();
		stopSub();
		flushStreamLine();
		rl.close();
		const closed = await adapter.close();
		write(`Closed ACP session (cleanup=${closed.cleanup.boundary}/${closed.cleanup.result})\n`);
	}
}

/**
 * Launch a governed live ACP v1 session wired into Endophasia Studio's DEVELOP browser workbench.
 * Used by both `endo acp session --workbench` and `endo develop --harness acp`.
 */
export async function runAcpWorkbenchSession(args: AcpWorkbenchLaunchArgsV0): Promise<void> {
	const { endoStudioUiDirectoryV0 } = await import("./studio.ts");
	const uiDirectory = args.joinDirectory === undefined ? endoStudioUiDirectoryV0() : null;
	if (args.joinDirectory === undefined && uiDirectory === null) {
		throw new Error(
			"the Studio page has not been built for this installation (run `npm run build:studio-ui` in a checkout)",
		);
	}
	return withAcpWriter(args, (writer) => runAcpWorkbenchWithWriter(args, uiDirectory, writer));
}

async function runAcpWorkbenchWithWriter(
	args: AcpWorkbenchLaunchArgsV0,
	uiDirectory: string | null,
	writer: EndoEventStoreWriterV0,
): Promise<void> {
	const write = (text: string) => process.stderr.write(text);
	const [
		{ launchEndoCockpitV0 },
		{ cockpitAliasesV0 },
		{ loadOrCreateEndoDigestKeyV0 },
		{ GitProjectInspectorV0 },
		{ endoDevelopServiceV0 },
		{ AcpWorkbenchBrokerV0 },
	] = await Promise.all([
		import("../cockpit-http/host.ts"),
		import("../cockpit/index.ts"),
		import("../storage/digest-key.ts"),
		import("../adapters/git/project-inspector.ts"),
		import("./develop-service.ts"),
		import("../adapters/acp/workbench.ts"),
	]);

	const live = await liveContainmentV0(undefined, undefined, "The agent");
	for (const note of live.notes) write(`${note}\n`);

	const rl = createInterface({ input: process.stdin, output: process.stderr, terminal: true });
	let replPromptAbort: AbortController | null = null;
	let nativePromptAbort: AbortController | null = null;
	let shuttingDown = false;
	let rlClosed = false;
	const shutdownAbort = new AbortController();
	const promptQueue = new CancellableTerminalPromptQueueV0({
		onPreemptRepl: () => replPromptAbort?.abort(),
	});
	const onSignal = (): void => {
		shuttingDown = true;
		shutdownAbort.abort();
		replPromptAbort?.abort();
		nativePromptAbort?.abort();
		promptQueue.cancelAll();
		if (!rlClosed) rl.close();
	};
	process.on("SIGINT", onSignal);
	process.on("SIGTERM", onSignal);
	rl.on("SIGINT", onSignal);
	rl.on("close", () => {
		rlClosed = true;
		shuttingDown = true;
		shutdownAbort.abort();
		replPromptAbort?.abort();
		nativePromptAbort?.abort();
		promptQueue.cancelAll();
	});

	let adapter: AcpDevelopAdapterV0 | null = null;
	let broker: InstanceType<typeof AcpWorkbenchBrokerV0> | null = null;
	let launched: Awaited<ReturnType<typeof launchEndoCockpitV0>> | null = null;
	let joined: EndoJoinedAttachmentV0 | undefined;
	let joinActive = false;
	let stopSub: (() => void) | null = null;
	const revokeControl = () => {
		if (broker === null) return;
		const had = broker.revokeSessionControl();
		broker.revokePairing();
		write(
			`workbench: ${had ? "session authority ended" : "no session authority was in effect"}; the page is no longer paired. Type \`pair\` for a new code.\n`,
		);
	};

	try {
		const confirmations = new TerminalPermissionConfirmationsV0();
		const handleNativePermission: AcpNativePermissionHandlerV0 = async (request, signal) => {
			const combinedSignal = AbortSignal.any([signal, shutdownAbort.signal]);
			while (!shuttingDown && !rlClosed && !combinedSignal.aborted) {
				const attempt = await promptQueue.enqueue(
					async () => {
						for (;;) {
							if (shuttingDown || rlClosed || combinedSignal.aborted) return { kind: "aborted" as const };
							const localAbort = new AbortController();
							nativePromptAbort = localAbort;
							const confirmation = confirmations.issue();
							write(formatPermissionPrompt(request, confirmation.phrase));
							try {
								const answer = (
									await rl.question("native-permission> ", {
										signal: AbortSignal.any([combinedSignal, localAbort.signal]),
									})
								).trim();
								if (shuttingDown || rlClosed || combinedSignal.aborted) return { kind: "aborted" as const };
								if (answer === "revoke") {
									revokeControl();
									return { kind: "preempted" as const };
								}
								if (answer === "unjoin" && joinActive) {
									await joined?.close();
									return { kind: "preempted" as const };
								}
								if (adapter === null || adapter.snapshot().connection.state !== "connected") {
									return { kind: "aborted" as const };
								}
								const decision = confirmation.read(answer);
								if (decision === "unbound") {
									write(TERMINAL_PERMISSION_UNBOUND_V0);
									continue;
								}
								return {
									kind: "decided" as const,
									decision: buildAcpNativePermissionDecisionV0({ request: request.normalized, decision }),
								};
							} catch {
								if (!shuttingDown && !rlClosed) {
									rl.write(null, { ctrl: true, name: "u" });
								}
								if (localAbort.signal.aborted && !combinedSignal.aborted) {
									return { kind: "preempted" as const };
								}
								endPermissionPromptEndedByAgent(rl, combinedSignal, write);
								return { kind: "aborted" as const };
							} finally {
								confirmation.end();
								if (nativePromptAbort === localAbort) nativePromptAbort = null;
							}
						}
					},
					{ preemptRepl: true, signal: combinedSignal, onCancelled: () => ({ kind: "aborted" as const }) },
				);
				if (attempt.kind === "decided") return attempt.decision;
				if (attempt.kind === "aborted") return null;
				await Promise.resolve();
			}
			return null;
		};

		adapter = new AcpDevelopAdapterV0({
			root: args.root,
			attachmentId: args.attachmentId,
			projectScope: args.projectScope,
			command: args.agentCommand,
			args: args.agentArgs,
			env: args.env,
			...(live.containment === null ? {} : { scope: liveScopeV0(live.containment as EndoContainmentV0) }),
			onNativePermissionRequest: handleNativePermission,
		});

		let aliasOf = (id: string): string => id;
		const protection: EndoExecutionProtectionV0 = hostExecutionProtectionV0(undefined, "The agent");
		broker = new AcpWorkbenchBrokerV0({
			adapter,
			project: new GitProjectInspectorV0({ cwd: args.projectScope }),
			protection,
			aliasOf: (id) => aliasOf(id),
			control: {
				mode: args.mode,
				...(args.profile === "none" ? {} : { profile: args.profile }),
				workspaceRoot: args.projectScope,
				...(args.lifetimeMs === undefined ? {} : { lifetimeMs: args.lifetimeMs }),
				...(args.maxSends === undefined ? {} : { maxSends: args.maxSends }),
			},
			onSessionControl: (event) => {
				if (event.type === "granted")
					write(
						`\nworkbench: SESSION AUTHORITY is now held by the page that typed that code: ${event.authority.operations.join(", ")} (idle-only) without asking here, in ${event.authority.workspaceRoot}. ${budgetWords(event.authority)} Type \`revoke\` to end it now.\n`,
					);
				else if (event.reason !== "closing")
					write(
						`\nworkbench: session authority ENDED (${event.reason}) after ${event.sends} send${event.sends === 1 ? "" : "s"}. Every prompt is approved here again. Type \`control\` for a new authority.\n`,
					);
			},
			...(args.projectId === undefined
				? {}
				: {
						tasks: {
							open: (host) =>
								endoDevelopServiceV0(args.root).forLaunch(
									{ projectId: args.projectId as string, launchDirectory: args.projectScope },
									host,
								),
						},
					}),
			approver: (ctx, signal) => {
				const combinedSignal = AbortSignal.any([signal, shutdownAbort.signal]);
				return promptQueue.enqueue(
					async () => {
						if (shuttingDown || rlClosed || combinedSignal.aborted) return { approved: false, reason: "aborted" };
						const code = args.confirm === "short" ? terminalShortCodeV0() : null;
						const fullBody =
							ctx.fullMessage !== null
								? `\n--- exact ${ctx.prompt.operation} ---\n${sanitizeAcpTerminalMultilineV0(ctx.fullMessage)}\n--- end ---\n`
								: "";
						write(
							`\n[GOVERNED APPROVAL REQUIRED — STRICT ACP WORKBENCH]\n` +
								`  Origin:    ${ctx.requestedFrom === "page" ? "paired browser page" : "attached terminal"}\n` +
								`  Operation: ${ctx.prompt.operation} (idle-only)\n` +
								`  Session:   ${sanitizeTerminalField(ctx.prompt.sessionId, 160)} (instance ${ctx.prompt.instanceId})\n` +
								`  Workspace: ${ctx.prompt.projectScope}\n` +
								`  Digest:    ${ctx.digestPrefix} (expires ${hhmmss(ctx.expiresAtMs)})\n` +
								(fullBody.length > 0 ? fullBody : `  Preview:   ${ctx.prompt.preview}\n`) +
								`  Type ${code === null ? ctx.prompt.requiredPhrase : `${code} (or ${ctx.prompt.requiredPhrase})`} to approve; anything else declines:\n`,
						);
						try {
							const answer = (await rl.question("approval> ", { signal: combinedSignal })).trim();
							if (shuttingDown || rlClosed || combinedSignal.aborted)
								return { approved: false, reason: "aborted" };
							if (answer === "revoke") {
								revokeControl();
								return { approved: false, reason: "not-authorized" };
							}
							if (answer === "unjoin" && joinActive) {
								await joined?.close();
								return { approved: false, reason: "not-authorized" };
							}
							if (answer === ctx.prompt.requiredPhrase) {
								return { approved: true, mechanism: "terminal-phrase" };
							}
							if (code !== null && answer === code) {
								return { approved: true, mechanism: "terminal-code" };
							}
							return { approved: false, reason: "Approval phrase did not match." };
						} catch {
							if (!shuttingDown && !rlClosed) {
								rl.write(null, { ctrl: true, name: "u" });
								write("\nworkbench: that approval prompt ended without confirmation.\n");
							}
							return { approved: false, reason: "aborted" };
						}
					},
					{
						preemptRepl: true,
						signal: combinedSignal,
						onCancelled: () => ({ approved: false, reason: "aborted" }),
					},
				);
			},
		});

		stopSub = adapter.subscribeObservations((obs) => {
			if (obs.body.kind === "lifecycle" && obs.body.event === "connection-lost") {
				const detail = obs.body.detail ? sanitizeTerminalField(obs.body.detail, 256) : "connection lost";
				write(`\nworkbench: ACP connection lost (${detail}). Private transcript cleared.\n`);
				void joined?.close("unavailable");
			} else if (obs.body.kind === "lifecycle" && obs.body.event === "turn-failed" && obs.body.detail) {
				write(`\nworkbench: ${sanitizeTerminalField(obs.body.detail, 256)}\n`);
			}
		});

		let opened: Awaited<ReturnType<AcpDevelopAdapterV0["open"]>>;
		try {
			opened = await adapter.open(writer);
		} catch (error) {
			throw formatAcpOpenErrorV0(error, args.agentCommand);
		}
		const view = adapter.liveView();

		if (args.joinDirectory !== undefined) {
			const { joinEndoWorkbenchStudioV0 } = await import("./studio-join.ts");
			joined = await joinEndoWorkbenchStudioV0({
				...(process.stdin.isTTY && args.projectId
					? {
							observation: {
								project: args.projectId,
								checkout: args.projectScope,
								source: broker.observation,
								write,
							},
						}
					: {}),
				directory: args.joinDirectory,
				identity: {
					attachmentId: args.attachmentId,
					launchId: broker.launchId,
					harness: "acp",
					model: view.reportedModel,
					root: args.root,
				},
				broker,
				onAlias: (alias) => {
					aliasOf = alias;
				},
				onDetach: () => {
					joinActive = false;
					broker?.revokeStudioJoin();
					write("workbench: detached from Studio; browser pairing ended. No automatic rejoin.\n");
				},
			});
			joinActive = true;
		} else {
			launched = await launchEndoCockpitV0({
				root: args.root,
				uiDirectory: uiDirectory!,
				workbench: broker,
				start: "develop",
				onKey: (key) => {
					if (key.created) write(`workbench: created the cockpit's own digest key ${key.path}\n`);
				},
				onError: () => write("workbench: an internal error occurred (the request was refused)\n"),
			});
			const aliases = cockpitAliasesV0(loadOrCreateEndoDigestKeyV0(launched.key.path));
			aliasOf = (id) => aliases.id(id);
		}

		const showCode = (control = false): void => {
			if (args.joinDirectory !== undefined && !joinActive) {
				write("workbench: not joined; relaunch with --join to pair again\n");
				return;
			}
			const issued = broker!.issuePairingCode({ control });
			if (issued.authority !== null)
				write(
					[
						`workbench: pairing code ${issued.code}  (one use; expires ${hhmmss(issued.expiresAtMs)}). THIS CODE ALSO GRANTS SESSION AUTHORITY.`,
						`  The page that types it may send ${issued.authority.operations.join(", ")} (idle-only) to this ACP session WITHOUT asking here,`,
						`  in ${issued.authority.workspaceRoot}. ${budgetWords(issued.authority)}`,
						"  Native ACP permissions are NOT covered by it: each stays one-time and is answered here.",
						"",
					].join("\n"),
				);
			else
				write(
					`workbench: pairing code ${issued.code}  (one use; expires ${hhmmss(issued.expiresAtMs)}). ` +
						`Type it into the page to read the live ACP transcript and request idle prompts.${issued.refused === null ? "" : ` It carries NO session authority: ${issued.refused}`}\n`,
				);
		};

		write(
			formatAcpStartupBannerV0({
				prefix: "workbench: ",
				sessionId: opened.sessionId,
				protocolVersion: opened.initialize.protocolVersion,
				agentName: view.agentInfo.name,
				agentVersion: view.agentInfo.version,
				reportedModel: view.reportedModel,
				reportedEffort: acpReportedSelectorV0(view.configuration, "effort"),
				nativeMode: view.currentModeId,
			}) + formatAcpNativeModeNote("workbench: ", view.currentModeId),
		);
		if (launched !== null) {
			write(
				"workbench: the address below is private to this launch; anyone who can read it can read what this store records. " +
					"It lets a page READ and ask; you, here, approve every prompt unless this terminal has granted that page session authority, " +
					"and always approve every native ACP permission request.\n",
			);
			write(`workbench: ${launched.server.baseUrl}/\n`);
		} else {
			write(`workbench: joined Studio as ${args.attachmentId}; type unjoin to detach\n`);
		}
		if (args.confirm === "short") {
			write(
				"workbench: --confirm short: prompts may be approved by their 4-character code here (a native ACP permission still needs the whole line it shows).\n",
			);
		}
		const control = broker.sessionControl();
		write(
			args.mode === "everyday"
				? `workbench: mode EVERYDAY. Type \`control\` for a code that also grants session authority for idle prompts; until then every prompt is approved here.\n${protectionWords(control.protection, args.profile)}\n`
				: `workbench: mode STRICT: every prompt is approved here on the terminal.\n${protectionWords(control.protection, args.profile)}\n`,
		);
		showCode(args.mode === "everyday");
		write("workbench: commands: pair | control | revoke | cancel | status | view | prompt <text> | quit\n");

		while (!shuttingDown && !rlClosed) {
			const result = await promptQueue.enqueue(
				async (): Promise<{ kind: "line"; line: string } | { kind: "preempted" } | { kind: "eof" }> => {
					if (shuttingDown || rlClosed) return { kind: "eof" };
					if (promptQueue.urgentCount > 0) return { kind: "preempted" };
					const ac = new AbortController();
					replPromptAbort = ac;
					try {
						const raw = await rl.question("acp> ", { signal: ac.signal });
						return { kind: "line", line: raw.trim() };
					} catch {
						if (ac.signal.aborted && !shuttingDown && !rlClosed) return { kind: "preempted" };
						return { kind: "eof" };
					} finally {
						if (replPromptAbort === ac) replPromptAbort = null;
					}
				},
				{ preemptRepl: false, signal: shutdownAbort.signal, onCancelled: () => ({ kind: "eof" as const }) },
			);
			if (result.kind === "eof") break;
			if (result.kind === "preempted") continue;
			const line = result.line;
			if (line === "quit" || line === "exit") break;
			if (line === "") continue;
			if (line === "pair") {
				showCode();
				continue;
			}
			if (line === "control") {
				showCode(true);
				continue;
			}
			if (line === "revoke") {
				revokeControl();
				continue;
			}
			if (line.startsWith("observe ") && joinActive) {
				joined?.observationCommand?.(line);
				continue;
			}
			if (line === "unjoin" && joinActive) {
				await joined?.close();
				continue;
			}
			if (line === "cancel") {
				const out = await broker.controller.requestTerminalCancel();
				write(`${JSON.stringify(out)}\n`);
				continue;
			}
			if (line === "status") {
				write(`${JSON.stringify(broker.controller.status(), null, 2)}\n`);
				continue;
			}
			if (line === "view") {
				write(`${JSON.stringify(adapter.liveView(), null, 2)}\n`);
				continue;
			}
			if (line.startsWith("prompt ")) {
				const msg = line.slice("prompt ".length).trim();
				const out = await broker.controller.requestPrompt(msg, shutdownAbort.signal);
				write(`${JSON.stringify(out)}\n`);
				continue;
			}
			if (line === "dispatch" || line.startsWith("dispatch ")) {
				// ENDOPHASIA-DISPATCH-001: not offered for ACP. Refused here, typed, before anything is read, recorded or sent.
				const parsed = parseEndoTerminalDispatchLineV0(line);
				const ids =
					parsed !== null && parsed.kind === "dispatch"
						? { assignmentId: parsed.assignmentId, attemptId: parsed.attemptId }
						: { assignmentId: "", attemptId: "" };
				const report = endoTerminalDispatchReportV0(ENDO_TERMINAL_DISPATCH_ACP_REFUSAL_V0, ids);
				write(`${report.words}\n${report.json}\n`);
				continue;
			}
			write("Unknown command. Use: pair | control | revoke | cancel | status | view | prompt <text> | quit\n");
		}
	} finally {
		process.off("SIGINT", onSignal);
		process.off("SIGTERM", onSignal);
		promptQueue.cancelAll();
		stopSub?.();
		broker?.beginClose();
		if (!rlClosed) rl.close();
		await joined?.close();
		await launched?.server.close().catch(() => {});
		await broker?.dispose();
		if (adapter !== null) {
			const closed = await adapter.close();
			write(`Closed ACP workbench (cleanup=${closed.cleanup.boundary}/${closed.cleanup.result})\n`);
		}
	}
}

export const ACP_COMMANDS_V0: Record<string, (argv: readonly string[]) => void | Promise<void>> = {
	session: acpSessionCommand,
};
