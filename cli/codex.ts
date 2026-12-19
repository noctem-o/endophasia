/**
 * CLI entrypoints for the governed live Codex App Server integration (`DEVELOP-CODEX-LIVE-001`):
 *
 *   endo codex check [<root> | --root dir] [--attachment <id>] [--executable <path>] [--cwd <dir>]
 *     Runs the offline local-protocol check (initialize, config/read, ephemeral thread/start, effective-policy
 *     verification, thread/unsubscribe — ZERO model turns) and records evidence in `<root>/harness/<attachment>/records.log`.
 *
 *   endo codex session [<root> | --root dir] --cwd <dir> [--attachment <id>] [--executable <path>] [--model <id>] [--effort <level>] [--ephemeral]
 *     Starts a Strict-only controlling-terminal governed live Codex session. Requires a verified controlling terminal
 *     (`requireWorkbenchTerminalV0`): approvals are never read from a pipe or file.
 */

import { realpathSync } from "node:fs";
import { resolve } from "node:path";
import { createInterface, type Interface } from "node:readline/promises";
import { runCodexLocalProtocolCheckV0 } from "../adapters/codex/checks.ts";
import {
	buildCodexNativeApprovalDecisionV0,
	CodexLiveControllerV0,
	type CodexOperationApproverV0,
} from "../adapters/codex/controller.ts";
import {
	CODEX_APPROVAL_ID_REUSED_V0,
	CodexDevelopAdapterV0,
	type CodexNativeApprovalHandlerV0,
} from "../adapters/codex/develop-adapter.ts";
import { validateCodexSandboxModeV0 } from "../adapters/codex/isolated-home.ts";
import { CODEX_MAX_APPROVAL_SUMMARY_CHARS_V0 } from "../adapters/codex/native-approvals.ts";
import { type EndoContainmentV0, liveScopeV0 } from "../adapters/sandbox/containment.ts";
import type { EndoJoinedAttachmentV0 } from "../cockpit-http/live-attachment-ipc.ts";
import { ENDO_PROJECT_ID_PATTERN_V0 } from "../protocol/develop-tasks.ts";
import { canonicalEndoJsonV0 } from "../runtime/contracts/canonical-json.ts";
import {
	type EndoExecutionProtectionV0,
	endoObserveProtectionV0,
	endoProtectionAtLeastV0,
} from "../runtime/contracts/execution-protection.ts";
import { attachEndoEventStoreWriterV0, type EndoEventStoreWriterV0 } from "../storage/store-format-write.ts";
import {
	ENDO_TERMINAL_DISPATCH_USAGE_V0,
	endoCodexReadOnlyObserverV0,
	endoTerminalBindingWordsV0,
	endoTerminalDispatchObserverV0,
	endoTerminalDispatchReportV0,
	parseEndoTerminalDispatchLineV0,
	runEndoTerminalDispatchV0,
} from "./assignment-dispatch-terminal.ts";
import { hostExecutionProtectionV0 } from "./execution-protection.ts";
import { ENDO_CODEX_SESSION_USAGE_V0, endoIsHelpV0, endoVersionV0 } from "./help.ts";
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
	"--executable",
	"--cwd",
	"--model",
	"--effort",
	"--sandbox",
	"--project",
	"--confirm",
	"--mode",
	"--protection",
	"--authority-lifetime",
	"--authority-max-sends",
	"--join",
]);
const BOOL_FLAGS = new Set(["--ephemeral", "--workbench", "--reviewer"]);
const VALID_EFFORTS = new Set(["low", "medium", "high", "xhigh", "max", "ultra"]);
type CodexReasoningEffortV0 = "low" | "medium" | "high" | "xhigh" | "max" | "ultra";
const sanitizeTerminalField = (value: string, max = 256): string =>
	value
		.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g, " ")
		.trim()
		.slice(0, max);

const TERMINAL_MULTILINE_UNSAFE = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g;

/** Escape terminal control sequences (CSI/OSC/ESC/BEL/C0/C1/DEL/bidi) in multiline output while preserving `\n` and `\t`. */
export function sanitizeCodexTerminalMultilineV0(value: string): string {
	return value.replace(/\r\n/g, "\n").replace(TERMINAL_MULTILINE_UNSAFE, (ch) => {
		const code = ch.charCodeAt(0);
		return code <= 0xff ? `\\x${code.toString(16).padStart(2, "0")}` : `\\u${code.toString(16).padStart(4, "0")}`;
	});
}

const hhmmss = (ms: number): string => new Date(ms).toTimeString().slice(0, 8);

function parseReasoningEffort(raw: string | undefined): CodexReasoningEffortV0 | undefined {
	if (raw === undefined) return undefined;
	if (!VALID_EFFORTS.has(raw)) {
		throw new TypeError(`invalid --effort value "${raw}"; expected one of: ${[...VALID_EFFORTS].join(", ")}`);
	}
	return raw as CodexReasoningEffortV0;
}

function parseFlags(args: readonly string[]): { flags: Map<string, string>; booleans: Set<string> } {
	const flags = new Map<string, string>();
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
			if (token === "--join" && (val === "" || val.startsWith("--") || flags.has(token)))
				throw new TypeError("--join needs one directory");
			flags.set(token, val);
			i += 1;
			continue;
		}
		throw new TypeError(`unknown flag: ${token}`);
	}
	return { flags, booleans };
}

/** `endo codex check [<root> | --root dir] [--attachment codex.default] [--executable /usr/bin/codex] [--cwd dir]` */
export async function codexCheckCommand(argv: readonly string[]): Promise<void> {
	const taken = takeEndoRootV0(argv, 0, VALUE_FLAGS);
	const { flags, booleans } = parseFlags(taken.rest);
	if (flags.has("--join")) throw new TypeError("--join requires a Codex workbench session");
	if (booleans.has("--workbench") || flags.has("--project") || flags.has("--confirm") || flags.has("--mode")) {
		throw new TypeError("--workbench, --project, --confirm and --mode belong to `endo codex session --workbench`");
	}
	announceEndoRootV0(taken);
	const attachment = flags.get("--attachment") ?? "codex.default";
	const executable = flags.get("--executable");
	const checkCwd = flags.get("--cwd");
	const effort = parseReasoningEffort(flags.get("--effort"));
	const sandboxMode = flags.has("--sandbox") ? validateCodexSandboxModeV0(flags.get("--sandbox")) : undefined;
	const live = await liveContainmentV0();
	for (const note of live.notes) process.stderr.write(`${note}\n`);

	const result = await runCodexLocalProtocolCheckV0({
		root: taken.root,
		attachment,
		...(executable === undefined ? {} : { executable }),
		...(checkCwd === undefined ? {} : { checkCwd: realpathSync(checkCwd) }),
		...(sandboxMode === undefined ? {} : { sandboxMode }),
		...(effort === undefined ? {} : { extraConfigOverrides: [`model_reasoning_effort="${effort}"`] }),
		...(live.containment === null ? {} : { scope: liveScopeV0(live.containment as EndoContainmentV0) }),
	});

	console.log(
		canonicalEndoJsonV0({
			fingerprint: result.fingerprint,
			change: result.change,
			initialize: result.initialize,
			effectivePolicy: result.effectivePolicy,
			configurationDigest: result.configurationDigest,
			capabilityState: result.capabilityState,
			cleanup: result.cleanup,
		} as never),
	);
}

/**
 * `endo codex session [<root> | --root dir] --cwd <dir> [--attachment codex.default] [--executable <path>] [--model <id>] [--effort low] [--sandbox read-only|workspace-write] [--ephemeral] [--workbench [--project <id>] [--confirm phrase|short]]`
 */
export async function codexSessionCommand(argv: readonly string[]): Promise<void> {
	if (endoIsHelpV0(argv)) {
		process.stdout.write(`${ENDO_CODEX_SESSION_USAGE_V0}\n`);
		return;
	}
	const taken = takeEndoRootV0(argv, 0, VALUE_FLAGS);
	const { flags, booleans } = parseFlags(taken.rest);
	const workbench = booleans.has("--workbench");
	const joinDirectory = flags.get("--join");
	if (joinDirectory !== undefined && !workbench) throw new TypeError("--join requires --workbench");
	const projectId = flags.get("--project");
	const confirmFlag = flags.get("--confirm");
	const modeFlag = flags.get("--mode");
	const profileFlag = flags.get("--protection");
	const budget = workbenchAuthorityBudgetV0(flags);
	// REVIEW-PILOT-001B: a reviewer session refuses every native escalation, so it is only ever a read-only one.
	const reviewer = booleans.has("--reviewer");
	if (reviewer && flags.get("--sandbox") !== "read-only")
		throw new TypeError("--reviewer requires --sandbox read-only");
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
	// The interaction mode decides who authorises a send; the protection profile decides what bounds the agent. They are independent
	// (docs/designs/develop-everyday-first-001.md §4.1), and `protected` remains a name for everyday-under-restricted.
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
	// 001B-R (F05): a reviewer session is Strict. Everyday (and Protected, which is Everyday) would let a paired page prompt, steer or stop
	// the governed reviewer turn without asking here, which a governed review cannot allow: it is refused, never weakened.
	if (reviewer && (modeFlag === "everyday" || modeFlag === "protected"))
		throw new TypeError(
			`--reviewer is strict: a reviewer session grants no page session authority, so --mode ${modeFlag} is refused`,
		);
	const interactionMode =
		modeFlag === undefined
			? workbench && !reviewer
				? "everyday"
				: "strict"
			: modeFlag === "protected"
				? "everyday"
				: modeFlag;
	const protectionProfile = modeFlag === "protected" ? "restricted" : (profileFlag ?? "none");
	if (confirmFlag !== undefined && confirmFlag !== "phrase" && confirmFlag !== "short") {
		throw new TypeError("--confirm is phrase or short");
	}
	// A protection profile is a promise about the agent: where it is not observed as enforced, nothing starts at all.
	if (protectionProfile !== "none") {
		const seen = endoObserveProtectionV0(hostExecutionProtectionV0());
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
	const cwdRaw = flags.get("--cwd") ?? (workbench ? process.cwd() : undefined);
	if (cwdRaw === undefined || cwdRaw.length === 0) {
		throw new TypeError(ENDO_CODEX_SESSION_USAGE_V0);
	}
	requireWorkbenchTerminalV0();
	if (joinDirectory !== undefined) (await import("./studio-join.ts")).checkEndoWorkbenchJoinV0(joinDirectory);
	const projectScope = realpathSync(resolve(cwdRaw));
	const attachmentId = flags.get("--attachment") ?? "codex.default";
	const executable = flags.get("--executable");
	const model = flags.get("--model");
	const effort = parseReasoningEffort(flags.get("--effort"));
	const sandboxMode = flags.has("--sandbox") ? validateCodexSandboxModeV0(flags.get("--sandbox")) : undefined;
	const ephemeral = booleans.has("--ephemeral");
	announceEndoRootV0(taken);

	const args: CodexSessionLaunchArgsV0 = {
		root: taken.root,
		projectScope,
		attachmentId,
		...(executable === undefined ? {} : { executable }),
		...(model === undefined ? {} : { model }),
		...(effort === undefined ? {} : { effort }),
		...(sandboxMode === undefined ? {} : { sandboxMode }),
		ephemeral,
		reviewer,
	};
	if (workbench) {
		return runCodexWorkbenchSession({
			...args,
			...(projectId === undefined ? {} : { projectId }),
			...(joinDirectory === undefined ? {} : { joinDirectory }),
			confirm: (confirmFlag as "phrase" | "short" | undefined) ?? "phrase",
			mode: interactionMode as "everyday" | "strict",
			profile: protectionProfile as "none" | "workspace" | "restricted",
			...budget,
		});
	}
	return withCodexWriter(args, (writer) => runCodexTerminalSession(args, writer));
}

/** A native approval prompt ended without an answer: drop what was typed for it, and say so if Codex's reuse of its ID ended it. */
function endNativeApprovalPrompt(rl: Interface, signal: AbortSignal, write: (text: string) => void): void {
	rl.write(null, { ctrl: true, name: "u" });
	if (signal.reason === CODEX_APPROVAL_ID_REUSED_V0)
		write("\nCodex used this request's ID again, so an answer could be for either. Nothing was allowed.\n");
}

async function runCodexTerminalSession(args: CodexSessionLaunchArgsV0, writer: EndoEventStoreWriterV0): Promise<void> {
	const { root, projectScope, attachmentId, executable, model, effort, sandboxMode, ephemeral, reviewer } = args;
	const live = await liveContainmentV0();
	for (const note of live.notes) process.stderr.write(`${note}\n`);

	const check = await runCodexLocalProtocolCheckV0({
		root,
		attachment: attachmentId,
		...(executable === undefined ? {} : { executable }),
		checkCwd: projectScope,
		...(sandboxMode === undefined ? {} : { sandboxMode }),
		...(live.containment === null ? {} : { scope: liveScopeV0(live.containment as EndoContainmentV0) }),
	});
	if (!check.effectivePolicy.ok) {
		throw new Error(`Codex offline policy check failed: ${check.effectivePolicy.reasons.join("; ")}`);
	}
	const resolvedExecutable = check.fingerprint.local.resolvedPath ?? check.fingerprint.local.realPath;
	if (resolvedExecutable === null) {
		throw new Error("Codex executable path could not be resolved.");
	}

	const rl = createInterface({ input: process.stdin, output: process.stderr, terminal: true });
	const write = (text: string) => process.stderr.write(text);

	// Serialize EVERY terminal readline prompt through a single queue so REPL `codex>`, `approval>`, and async
	// `native-approval>` never overlap on stdin. Urgent prompts preempt an idle REPL prompt cleanly, including
	// when an urgent prompt arrives in the microtask window before the REPL prompt begins awaiting stdin.
	let promptQueue: Promise<unknown> = Promise.resolve();
	let replPromptAbort: AbortController | null = null;
	let pendingUrgentPrompts = 0;
	let shuttingDown = false;
	const shutdownAbort = new AbortController();
	const onSignal = (): void => {
		shuttingDown = true;
		shutdownAbort.abort();
		replPromptAbort?.abort();
		rl.close();
	};
	process.on("SIGINT", onSignal);
	process.on("SIGTERM", onSignal);

	const enqueuePrompt = <T>(fn: () => Promise<T>, preemptRepl: boolean): Promise<T> => {
		if (preemptRepl) {
			pendingUrgentPrompts += 1;
			replPromptAbort?.abort();
		}
		const run = async (): Promise<T> => {
			try {
				return await fn();
			} finally {
				if (preemptRepl) pendingUrgentPrompts = Math.max(0, pendingUrgentPrompts - 1);
			}
		};
		const task = promptQueue.then(run);
		promptQueue = task.catch(() => {});
		return task;
	};

	const approveOperation: CodexOperationApproverV0 = (prompt, signal) =>
		enqueuePrompt(async () => {
			const combinedSignal = AbortSignal.any([signal, shutdownAbort.signal]);
			if (shuttingDown || combinedSignal.aborted) return { approved: false, reason: "aborted" };
			write(
				`\n[GOVERNED APPROVAL REQUIRED]\n` +
					`  Operation: ${prompt.operation}\n` +
					`  Thread:    ${prompt.threadId} (instance ${prompt.instanceId})\n` +
					`  Workspace: ${prompt.projectScope}\n` +
					`  Preview:   ${prompt.preview}\n` +
					`  Type exact phrase to approve: ${prompt.requiredPhrase}\n`,
			);
			try {
				const answer = (await rl.question("approval> ", { signal: combinedSignal })).trim();
				if (answer === prompt.requiredPhrase) {
					return { approved: true, mechanism: "terminal-phrase" };
				}
				return { approved: false, reason: "Approval phrase did not match." };
			} catch {
				return { approved: false, reason: "aborted" };
			}
		}, true);

	const confirmations = new TerminalPermissionConfirmationsV0();
	const handleNativeApproval: CodexNativeApprovalHandlerV0 = (request, signal) =>
		enqueuePrompt(async () => {
			const combinedSignal = AbortSignal.any([signal, shutdownAbort.signal]);
			if (shuttingDown || combinedSignal.aborted) return null;
			for (;;) {
				const confirmation = confirmations.issue();
				write(
					`\n[NATIVE CODEX APPROVAL REQUEST]\n` +
						`  Request: ${sanitizeTerminalField(request.requestId, 128)}\n` +
						`  Kind:    ${sanitizeTerminalField(request.approvalKind, 64)} (${sanitizeTerminalField(request.nativeMethod, 128)})\n` +
						`  Scope:   ${sanitizeTerminalField(request.requestedScope, 32)} (Endophasia v0 permits one-time only)\n` +
						`  Turn:    ${request.turnId === null ? "(none)" : sanitizeTerminalField(request.turnId, 128)} | Item: ${request.itemId === null ? "(none)" : sanitizeTerminalField(request.itemId, 128)}\n` +
						`  Summary: ${sanitizeTerminalField(request.summary, CODEX_MAX_APPROVAL_SUMMARY_CHARS_V0)}\n` +
						`  Type "${confirmation.phrase}" to accept this request once, "CANCEL" to cancel, or anything else to decline:\n`,
				);
				try {
					const answer = await rl.question("native-approval> ", { signal: combinedSignal });
					const decision = confirmation.read(answer);
					if (decision !== "unbound") return buildCodexNativeApprovalDecisionV0({ request, decision });
					write(TERMINAL_PERMISSION_UNBOUND_V0);
				} catch {
					if (!shuttingDown && combinedSignal.aborted) endNativeApprovalPrompt(rl, combinedSignal, write);
					return null;
				} finally {
					confirmation.end();
				}
			}
		}, true);

	const adapter = new CodexDevelopAdapterV0({
		root,
		attachmentId,
		projectScope,
		executable: resolvedExecutable,
		fingerprint: check.fingerprint,
		capabilityState: check.capabilityState,
		...(model === undefined ? {} : { model }),
		...(effort === undefined ? {} : { reasoningEffort: effort }),
		...(sandboxMode === undefined ? {} : { sandboxMode }),
		ephemeral,
		...(live.containment === null ? {} : { scope: liveScopeV0(live.containment as EndoContainmentV0) }),
		...(reviewer === true
			? { nativeEscalation: "refused" as const }
			: { onNativeApprovalRequest: handleNativeApproval }),
	});
	if (reviewer === true)
		process.stderr.write(
			"Reviewer session: every native Codex escalation is refused for the life of this session.\n",
		);

	const stopSub = adapter.subscribeObservations((obs) => {
		if (obs.body.kind === "transcript" && obs.body.role === "assistant") {
			const label =
				obs.body.contentKind === "reasoning" ? `[${obs.body.reasoningKind ?? "reasoning"}]` : "[assistant]";
			write(`\n${label} ${sanitizeCodexTerminalMultilineV0(obs.body.text ?? "")}\n`);
		} else if (obs.body.kind === "tool-activity") {
			write(
				`\n[activity:${obs.body.activityKind}] ${sanitizeTerminalField(obs.body.name, 160)} -> ${obs.body.phase}${obs.body.exitCode !== null ? ` (exit=${obs.body.exitCode})` : ""}\n`,
			);
		} else if (obs.body.kind === "lifecycle") {
			const safeDetail = obs.body.detail ? sanitizeTerminalField(obs.body.detail, 256) : "";
			write(`\n[lifecycle] ${obs.body.event}${safeDetail ? `: ${safeDetail}` : ""}\n`);
		} else if (obs.body.kind === "usage" && obs.body.usage.status === "reported") {
			const u = obs.body.usage.value;
			write(
				`\n[usage] in=${u.inputTokens} out=${u.outputTokens} total=${u.totalTokens} reasoning=${String(u.reasoningTokens)} costUsd=unavailable\n`,
			);
		}
	});

	const controller = new CodexLiveControllerV0({ adapter, approveOperation });
	try {
		const opened = await adapter.open(writer);
		write(
			`Codex live session ready (thread=${opened.threadId}, model=${opened.effectivePolicy.model ?? "default"}, ` +
				`approvalPolicy=${JSON.stringify(opened.effectivePolicy.approvalPolicy)}, reviewer=${String(opened.effectivePolicy.approvalsReviewer)})\n` +
				`Commands: prompt <text> | stop | status | view | quit\n`,
		);
		while (!shuttingDown) {
			const result = await enqueuePrompt(
				async (): Promise<{ kind: "line"; line: string } | { kind: "preempted" } | { kind: "eof" }> => {
					if (shuttingDown) return { kind: "eof" };
					if (pendingUrgentPrompts > 0) return { kind: "preempted" };
					const ac = new AbortController();
					replPromptAbort = ac;
					try {
						const raw = await rl.question("codex> ", { signal: ac.signal });
						return { kind: "line", line: raw.trim() };
					} catch {
						if (ac.signal.aborted && !shuttingDown) return { kind: "preempted" };
						return { kind: "eof" };
					} finally {
						if (replPromptAbort === ac) replPromptAbort = null;
					}
				},
				false,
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
			if (line === "stop") {
				const turnId = adapter.activeTurnId;
				if (turnId === null) {
					write("No active turn to interrupt.\n");
					continue;
				}
				const out = await controller.requestStop(turnId, shutdownAbort.signal);
				write(`${JSON.stringify(out)}\n`);
				continue;
			}
			if (line.startsWith("prompt ")) {
				const msg = line.slice("prompt ".length).trim();
				const out = await controller.requestPrompt(msg, shutdownAbort.signal);
				write(`${JSON.stringify(out)}\n`);
				continue;
			}
			write("Unknown command. Use: prompt <text> | stop | status | view | quit\n");
		}
	} finally {
		process.off("SIGINT", onSignal);
		process.off("SIGTERM", onSignal);
		stopSub();
		rl.close();
		const closed = await adapter.close();
		write(`Closed Codex session (cleanup=${closed.cleanup.boundary}/${closed.cleanup.result})\n`);
	}
}

interface CodexSessionLaunchArgsV0 {
	readonly root: string;
	readonly projectScope: string;
	readonly attachmentId: string;
	readonly executable?: string;
	readonly model?: string;
	readonly effort?: CodexReasoningEffortV0;
	readonly sandboxMode?: "read-only" | "workspace-write";
	readonly ephemeral: boolean;
	/** REVIEW-PILOT-001B: the adapter refuses every native escalation for its whole life, and no approval handler is wired. */
	readonly reviewer?: boolean;
}

export interface CodexWorkbenchLaunchArgsV0 extends CodexSessionLaunchArgsV0 {
	readonly projectId?: string;
	readonly joinDirectory?: string;
	readonly confirm: "phrase" | "short";
	/** The interaction mode and protection profile the command line chose (never inferred here). */
	readonly mode: "everyday" | "strict";
	readonly profile: "none" | "workspace" | "restricted";
	readonly lifetimeMs?: number;
	readonly maxSends?: number;
}

async function withCodexWriter(
	args: CodexSessionLaunchArgsV0,
	run: (writer: EndoEventStoreWriterV0) => Promise<void>,
): Promise<void> {
	const writer = attachEndoEventStoreWriterV0(args.root, args.attachmentId);
	try {
		await run(writer);
	} finally {
		writer.close();
	}
}

/**
 * Launch a Strict-only live Codex session wired into Endophasia Studio's DEVELOP browser workbench.
 * Used by both `endo codex session --workbench` and `endo develop --harness codex`.
 */
export async function runCodexWorkbenchSession(args: CodexWorkbenchLaunchArgsV0): Promise<void> {
	// 001B-R (F05): whoever calls this, a reviewer workbench is Strict.
	if (args.reviewer === true && args.mode !== "strict")
		throw new TypeError("--reviewer is strict: a reviewer session grants no page session authority");
	const { endoStudioUiDirectoryV0 } = await import("./studio.ts");
	const uiDirectory = args.joinDirectory === undefined ? endoStudioUiDirectoryV0() : null;
	if (args.joinDirectory === undefined && uiDirectory === null) {
		throw new Error(
			"the Studio page has not been built for this installation (run `npm run build:studio-ui` in a checkout)",
		);
	}
	return withCodexWriter(args, (writer) => runCodexWorkbenchWithWriter(args, uiDirectory, writer));
}

async function runCodexWorkbenchWithWriter(
	args: CodexWorkbenchLaunchArgsV0,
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
		{ CodexWorkbenchBrokerV0 },
	] = await Promise.all([
		import("../cockpit-http/host.ts"),
		import("../cockpit/index.ts"),
		import("../storage/digest-key.ts"),
		import("../adapters/git/project-inspector.ts"),
		import("./develop-service.ts"),
		import("../adapters/codex/workbench.ts"),
	]);

	const live = await liveContainmentV0();
	for (const note of live.notes) write(`${note}\n`);

	const check = await runCodexLocalProtocolCheckV0({
		root: args.root,
		attachment: args.attachmentId,
		...(args.executable === undefined ? {} : { executable: args.executable }),
		checkCwd: args.projectScope,
		...(args.sandboxMode === undefined ? {} : { sandboxMode: args.sandboxMode }),
		...(live.containment === null ? {} : { scope: liveScopeV0(live.containment as EndoContainmentV0) }),
	});
	if (!check.effectivePolicy.ok) {
		throw new Error(`Codex offline policy check failed: ${check.effectivePolicy.reasons.join("; ")}`);
	}
	const resolvedExecutable = check.fingerprint.local.resolvedPath ?? check.fingerprint.local.realPath;
	if (resolvedExecutable === null) {
		throw new Error("Codex executable path could not be resolved.");
	}

	const rl = createInterface({ input: process.stdin, output: process.stderr, terminal: true });
	let promptQueue: Promise<unknown> = Promise.resolve();
	let replPromptAbort: AbortController | null = null;
	let nativePromptAbort: AbortController | null = null;
	let dispatchPromptAbort: AbortController | null = null;
	let pendingUrgentPrompts = 0;
	let shuttingDown = false;
	let rlClosed = false;
	const shutdownAbort = new AbortController();
	const onSignal = (): void => {
		shuttingDown = true;
		shutdownAbort.abort();
		replPromptAbort?.abort();
		nativePromptAbort?.abort();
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
	});

	let adapter: CodexDevelopAdapterV0 | null = null;
	let broker: InstanceType<typeof CodexWorkbenchBrokerV0> | null = null;
	let launched: Awaited<ReturnType<typeof launchEndoCockpitV0>> | null = null;
	let joined: EndoJoinedAttachmentV0 | undefined;
	let joinActive = false;
	let stopSub: (() => void) | null = null;
	const revokeControl = () => {
		if (broker === null) return;
		const had = broker.revokeSessionControl();
		broker.revokePairing();
		write(
			`workbench: ${had ? "session authority ended" : "no session authority was in effect"}; the page is no longer paired. Type \x60pair\x60 for a new code.\n`,
		);
	};

	try {
		const enqueuePrompt = <T>(fn: () => Promise<T>, preemptRepl: boolean, preemptNative = false): Promise<T> => {
			if (preemptRepl) {
				pendingUrgentPrompts += 1;
				replPromptAbort?.abort();
			}
			if (preemptNative) {
				nativePromptAbort?.abort("preempted-by-stop");
				// A STOP never waits behind a dispatch question: the question ends, declined, and nothing is sent.
				dispatchPromptAbort?.abort("preempted-by-stop");
			}
			const run = async (): Promise<T> => {
				try {
					return await fn();
				} finally {
					if (preemptRepl) pendingUrgentPrompts = Math.max(0, pendingUrgentPrompts - 1);
				}
			};
			const task = promptQueue.then(run);
			promptQueue = task.catch(() => {});
			return task;
		};

		const confirmations = new TerminalPermissionConfirmationsV0();
		const handleNativeApproval: CodexNativeApprovalHandlerV0 = async (request, signal) => {
			const combinedSignal = AbortSignal.any([signal, shutdownAbort.signal]);
			while (!shuttingDown && !rlClosed && !combinedSignal.aborted) {
				const attempt = await enqueuePrompt(async () => {
					for (;;) {
						if (shuttingDown || rlClosed || combinedSignal.aborted) return { kind: "aborted" as const };
						const localAbort = new AbortController();
						nativePromptAbort = localAbort;
						const confirmation = confirmations.issue();
						write(
							`\n[NATIVE CODEX APPROVAL REQUEST]\n` +
								`  Request: ${sanitizeTerminalField(request.requestId, 128)}\n` +
								`  Kind:    ${sanitizeTerminalField(request.approvalKind, 64)} (${sanitizeTerminalField(request.nativeMethod, 128)})\n` +
								`  Scope:   ${sanitizeTerminalField(request.requestedScope, 32)} (Endophasia v0 permits one-time only)\n` +
								`  Turn:    ${request.turnId === null ? "(none)" : sanitizeTerminalField(request.turnId, 128)} | Item: ${request.itemId === null ? "(none)" : sanitizeTerminalField(request.itemId, 128)}\n` +
								`  Summary: ${sanitizeTerminalField(request.summary, CODEX_MAX_APPROVAL_SUMMARY_CHARS_V0)}\n` +
								`  Note:    Native Codex approvals are authorized ONLY here on the terminal (never from the browser).\n` +
								`  Type "${confirmation.phrase}" to accept this request once, "CANCEL" to cancel, or anything else to decline:\n`,
						);
						try {
							const answer = (
								await rl.question("native-approval> ", {
									signal: AbortSignal.any([combinedSignal, localAbort.signal]),
								})
							).trim();
							if (answer === "revoke") {
								revokeControl();
								return { kind: "preempted" as const };
							}
							if (answer === "unjoin" && joinActive) {
								await joined?.close();
								return { kind: "preempted" as const };
							}
							const decision = confirmation.read(answer);
							if (decision === "unbound") {
								write(TERMINAL_PERMISSION_UNBOUND_V0);
								continue;
							}
							return {
								kind: "decided" as const,
								decision: buildCodexNativeApprovalDecisionV0({ request, decision }),
							};
						} catch {
							if (!shuttingDown && !rlClosed) endNativeApprovalPrompt(rl, combinedSignal, write);
							if (localAbort.signal.aborted && !combinedSignal.aborted) {
								return { kind: "preempted" as const };
							}
							return { kind: "aborted" as const };
						} finally {
							confirmation.end();
							if (nativePromptAbort === localAbort) nativePromptAbort = null;
						}
					}
				}, true);
				if (attempt.kind === "decided") return attempt.decision;
				if (attempt.kind === "aborted") return null;
				// Yield so the preempting STOP prompt runs ahead of re-showing native-approval>.
				await Promise.resolve();
			}
			return null;
		};

		adapter = new CodexDevelopAdapterV0({
			root: args.root,
			attachmentId: args.attachmentId,
			projectScope: args.projectScope,
			executable: resolvedExecutable,
			fingerprint: check.fingerprint,
			capabilityState: check.capabilityState,
			...(args.model === undefined ? {} : { model: args.model }),
			...(args.effort === undefined ? {} : { reasoningEffort: args.effort }),
			...(args.sandboxMode === undefined ? {} : { sandboxMode: args.sandboxMode }),
			ephemeral: args.ephemeral,
			...(live.containment === null ? {} : { scope: liveScopeV0(live.containment as EndoContainmentV0) }),
			...(args.reviewer === true
				? { nativeEscalation: "refused" as const }
				: { onNativeApprovalRequest: handleNativeApproval }),
		});
		if (args.reviewer === true)
			write(
				"Reviewer session: every native Codex escalation is refused for the life of this session, and no page can be given session authority.\n",
			);

		let aliasOf = (id: string): string => id;
		const protection: EndoExecutionProtectionV0 = hostExecutionProtectionV0();
		broker = new CodexWorkbenchBrokerV0({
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
						`\nworkbench: SESSION AUTHORITY is now held by the page that typed that code: ${event.authority.operations.join(", ")} without asking here, in ${event.authority.workspaceRoot}. ${budgetWords(event.authority)} Type \`revoke\` to end it now.\n`,
					);
				else if (event.reason !== "closing")
					write(
						`\nworkbench: session authority ENDED (${event.reason}) after ${event.sends} send${event.sends === 1 ? "" : "s"}. Every request is approved here again. Type \`control\` for a new authority.\n`,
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
			approver: (ctx, signal) =>
				enqueuePrompt(
					async () => {
						const combinedSignal = AbortSignal.any([signal, shutdownAbort.signal]);
						if (shuttingDown || rlClosed || combinedSignal.aborted) return { approved: false, reason: "aborted" };
						const code = args.confirm === "short" ? terminalShortCodeV0() : null;
						const fullBody =
							ctx.fullMessage !== null
								? `\n--- exact ${ctx.prompt.operation} ---\n${sanitizeCodexTerminalMultilineV0(ctx.fullMessage)}\n--- end ---\n`
								: "";
						write(
							`\n[GOVERNED APPROVAL REQUIRED — STRICT CODEX WORKBENCH]\n` +
								`  Origin:    ${ctx.requestedFrom === "page" ? "paired browser page" : "attached terminal"}\n` +
								`  Operation: ${ctx.prompt.operation}${ctx.prompt.targetTurnId ? ` (target turn ${ctx.prompt.targetTurnId})` : ""}\n` +
								`  Thread:    ${ctx.prompt.threadId} (instance ${ctx.prompt.instanceId})\n` +
								`  Workspace: ${ctx.prompt.projectScope}\n` +
								`  Digest:    ${ctx.digestPrefix} (expires ${hhmmss(ctx.expiresAtMs)})\n` +
								(fullBody.length > 0 ? fullBody : `  Preview:   ${ctx.prompt.preview}\n`) +
								`  Type ${code === null ? ctx.prompt.requiredPhrase : `${code} (or ${ctx.prompt.requiredPhrase})`} to approve; anything else declines:\n`,
						);
						try {
							const answer = (await rl.question("approval> ", { signal: combinedSignal })).trim();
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
								write(
									signal.reason === "superseded-by-stop"
										? "\nworkbench: that request was cancelled, unapproved, because a stop was requested.\n"
										: "\nworkbench: that approval prompt ended without confirmation.\n",
								);
							}
							return { approved: false, reason: "aborted" };
						}
					},
					true,
					ctx.prompt.operation === "stop",
				),
		});

		stopSub = adapter.subscribeObservations((obs) => {
			if (obs.body.kind === "lifecycle" && obs.body.event === "connection-lost") {
				const detail = obs.body.detail ? sanitizeTerminalField(obs.body.detail, 256) : "connection lost";
				write(`\nworkbench: Codex connection lost (${detail}). Private transcript cleared.\n`);
				void joined?.close("unavailable");
			}
		});

		const opened = await adapter.open(writer);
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
					harness: "codex",
					model: opened.effectivePolicy.model,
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
						`  The page that types it may send ${issued.authority.operations.join(", ")} to this Codex thread WITHOUT asking here,`,
						`  in ${issued.authority.workspaceRoot}. ${budgetWords(issued.authority)}`,
						"  Native Codex approvals are NOT covered by it: each stays one-time and is answered here.",
						"",
					].join("\n"),
				);
			else
				write(
					`workbench: pairing code ${issued.code}  (one use; expires ${hhmmss(issued.expiresAtMs)}). ` +
						`Type it into the page to read the live Codex transcript and request prompts or turn interruption.${issued.refused === null ? "" : ` It carries NO session authority: ${issued.refused}`}\n`,
				);
		};

		write(
			`workbench: Codex live session ready (thread=${opened.threadId}, model=${opened.effectivePolicy.model ?? "default"}, ` +
				`sandbox=${JSON.stringify(opened.effectivePolicy.sandbox)}, approvalPolicy=${JSON.stringify(opened.effectivePolicy.approvalPolicy)}, ` +
				`reviewer=${String(opened.effectivePolicy.approvalsReviewer)})\n`,
		);
		if (launched !== null) {
			write(
				args.reviewer === true
					? "workbench: the address below is private to this launch; anyone who can read it can read what this store records. " +
							"It lets a page READ and ask; you, here, approve every send. Every native Codex request is refused by this reviewer " +
							"session; none is asked here.\n"
					: "workbench: the address below is private to this launch; anyone who can read it can read what this store records. " +
							"It lets a page READ and ask; you, here, approve every send unless this terminal has granted that page session authority, " +
							"and always approve every native Codex request.\n",
			);
			write(`workbench: ${launched.server.baseUrl}/\n`);
		} else {
			write(`workbench: joined Studio as ${args.attachmentId}; type unjoin to detach\n`);
		}
		if (args.confirm === "short") {
			write(
				"workbench: --confirm short: prompts and stops may be approved by their 4-character code here (a native Codex approval still needs the whole line it shows).\n",
			);
		}
		const control = broker.sessionControl();
		write(
			args.mode === "everyday"
				? `workbench: mode EVERYDAY. Type \`control\` for a code that also grants session authority; until then every request is approved here.\n${protectionWords(control.protection, args.profile)}\n`
				: `workbench: mode STRICT: every prompt, steer and interruption is approved here.\n${protectionWords(control.protection, args.profile)}\n`,
		);
		showCode(args.mode === "everyday" && args.reviewer !== true);
		write(
			args.reviewer === true
				? "workbench: commands: pair | status | view | stop | prompt <text> | binding | dispatch <assignmentId> <attemptId> | quit\n"
				: "workbench: commands: pair | control | revoke | status | view | stop | prompt <text> | binding | dispatch <assignmentId> <attemptId> | quit\n",
		);

		while (!shuttingDown && !rlClosed) {
			const result = await enqueuePrompt(
				async (): Promise<{ kind: "line"; line: string } | { kind: "preempted" } | { kind: "eof" }> => {
					if (shuttingDown || rlClosed) return { kind: "eof" };
					if (pendingUrgentPrompts > 0) return { kind: "preempted" };
					const ac = new AbortController();
					replPromptAbort = ac;
					try {
						const raw = await rl.question("codex> ", { signal: ac.signal });
						return { kind: "line", line: raw.trim() };
					} catch {
						if (ac.signal.aborted && !shuttingDown && !rlClosed) return { kind: "preempted" };
						return { kind: "eof" };
					} finally {
						if (replPromptAbort === ac) replPromptAbort = null;
					}
				},
				false,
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
				// 001B-R (F05): a reviewer session never hands a page session authority. A code carries authority only when this terminal
				// arms it (`control`, or Everyday's first code, which a reviewer session cannot have); the page itself can never arm one.
				if (args.reviewer === true) {
					write(
						"workbench: refused: a reviewer session grants no page session authority; every prompt, steer and stop is approved here.\n",
					);
					continue;
				}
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
			if (line === "status") {
				write(`${JSON.stringify(broker.controller.status(), null, 2)}\n`);
				continue;
			}
			if (line === "view") {
				write(`${JSON.stringify(adapter.liveView(), null, 2)}\n`);
				continue;
			}
			if (line === "stop") {
				const turnId = adapter.activeTurnId;
				if (turnId === null) {
					write("No active turn to interrupt.\n");
					continue;
				}
				const out = await broker.controller.requestStop(turnId, shutdownAbort.signal);
				write(`${JSON.stringify(out)}\n`);
				continue;
			}
			if (line.startsWith("prompt ")) {
				const msg = line.slice("prompt ".length).trim();
				const out = await broker.controller.requestPrompt(msg, shutdownAbort.signal);
				write(`${JSON.stringify(out)}\n`);
				continue;
			}
			if (line === "binding") {
				write(`${endoTerminalBindingWordsV0(adapter)}\n`);
				continue;
			}
			const dispatchLine = parseEndoTerminalDispatchLineV0(line);
			if (dispatchLine !== null) {
				if (dispatchLine.kind === "usage") {
					write(`${ENDO_TERMINAL_DISPATCH_USAGE_V0}\n`);
					continue;
				}
				// ENDOPHASIA-DISPATCH-001: the governed assignment dispatcher with this terminal's own adapter; its phrase is asked
				// here, through the same one-question-at-a-time queue as every other approval on this terminal.
				const liveAdapter = adapter;
				const outcome = await runEndoTerminalDispatchV0({
					root: args.root,
					adapter: liveAdapter,
					assignmentId: dispatchLine.assignmentId,
					attemptId: dispatchLine.attemptId,
					via: "controlling-terminal",
					signal: shutdownAbort.signal,
					// Codex's effective sandbox, as Codex itself reported it when the thread started: what a read-only reviewer needs.
					observeReadOnly: endoCodexReadOnlyObserverV0(() => liveAdapter.liveView()),
					// R02: that answer is the thread/start report, re-read; Codex is not asked again.
					harnessReportBasis: "codex-thread-start",
					// REVIEW-PILOT-001B: a read-only assignment is sent only from a session that refuses native escalation for its life.
					observeNativeEscalation: () => liveAdapter.nativeEscalation,
					// REVIEW-PILOT-001A: the worktree's Git state, recorded before and after the harness write.
					observe: endoTerminalDispatchObserverV0(endoVersionV0()),
					ask: (text, signal) =>
						enqueuePrompt(async () => {
							const localAbort = new AbortController();
							dispatchPromptAbort = localAbort;
							const combined = AbortSignal.any([signal, shutdownAbort.signal, localAbort.signal]);
							try {
								if (shuttingDown || rlClosed || combined.aborted) return null;
								write(text);
								const answer = await rl.question("dispatch-approval> ", { signal: combined });
								// `revoke` and `unjoin` typed while this question is open are read by it, not by the command loop. They still
								// mean what they say, as at every other question here; the dispatch is declined.
								if (answer.trim() === "revoke") {
									revokeControl();
									return null;
								}
								if (answer.trim() === "unjoin" && joinActive) {
									await joined?.close();
									return null;
								}
								return answer;
							} catch {
								if (!shuttingDown && !rlClosed) {
									rl.write(null, { ctrl: true, name: "u" });
									write(
										localAbort.signal.aborted
											? "\nworkbench: that dispatch question was cancelled, unapproved, because a stop was requested. Nothing was sent.\n"
											: "\nworkbench: that dispatch question ended without confirmation.\n",
									);
								}
								return null;
							} finally {
								if (dispatchPromptAbort === localAbort) dispatchPromptAbort = null;
							}
						}, true),
				});
				const report = endoTerminalDispatchReportV0(outcome, dispatchLine);
				write(`${report.words}\n${report.json}\n`);
				continue;
			}
			write(
				"Unknown command. Use: pair | revoke | status | view | stop | prompt <text> | binding | dispatch <assignmentId> <attemptId> | quit\n",
			);
		}
	} finally {
		process.off("SIGINT", onSignal);
		process.off("SIGTERM", onSignal);
		stopSub?.();
		broker?.beginClose();
		if (!rlClosed) rl.close();
		await joined?.close();
		await launched?.server.close().catch(() => {});
		await broker?.dispose();
		if (adapter !== null) {
			const closed = await adapter.close();
			write(`Closed Codex workbench (cleanup=${closed.cleanup.boundary}/${closed.cleanup.result})\n`);
		}
	}
}

export const CODEX_COMMANDS_V0: Record<string, (argv: readonly string[]) => void | Promise<void>> = {
	check: codexCheckCommand,
	session: codexSessionCommand,
};
