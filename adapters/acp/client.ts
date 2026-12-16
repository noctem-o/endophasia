// An ACP v1 client attachment: launch one agent command, negotiate ACP v1 over stdio with the official SDK, open one
// session, run prompt turns, cancel, and shut the child down. ACP framing, request correlation and message
// validation belong to @agentclientprotocol/sdk; this module adds only process ownership and evidence.
//
// - The agent runs in a process group this attachment owns (adapters/rpc-jsonl/process-group.ts: the runtime-neutral
//   group primitive, not the JSONL RPC connection). Teardown ends the whole group, so no child outlives close().
// - The agent's environment is exactly `launch.env`: nothing is inherited from this process. stderr is never read.
// - Permissions fail closed. Without an explicit handler every `session/request_permission` is answered with the
//   agent's own `reject_once` option when it offered one, else `cancelled`. A handler's answer is honored only if it
//   selects an option the agent offered; anything else becomes `cancelled`.
// - fs/* and terminal/* are not advertised and not served.
// - Only ACP protocolVersion 1 is accepted. Anything else closes the child and fails the connection.
// - Evidence goes to `onEvent` as endo.event.v0 events (translate.ts). Whatever the agent reports is recorded as
//   reported; a successful `session/prompt` response is the agent's report of a stop reason, nothing more.

import { randomBytes } from "node:crypto";
import { isAbsolute } from "node:path";
import { Readable, Writable } from "node:stream";
import type { EndoEventV0 } from "../../protocol/event.ts";
import type { JsonValueV0 } from "../../protocol/primitives.ts";
import { canonicalEndoJsonV0, sha256HexV0 } from "../../runtime/contracts/canonical-json.ts";
import { checkTimeout } from "../rpc-jsonl/limits.ts";
import {
	type ProcessCleanupV0,
	type ProcessExitV0,
	ProcessGroupV0,
	type ProcessScopeV0,
} from "../rpc-jsonl/process-group.ts";
import { validateAcpDefinitionV0 } from "./schema.ts";
import {
	ACP_LIFECYCLE_UNAVAILABLE_V0,
	ACP_MAPPING_VERSION,
	AcpRecorderV0,
	type AcpStopReasonV0,
	acpSessionRefV0,
	isAcpStopReasonV0,
	isRecord,
	lifecycleEndForStopReasonV0,
	opaqueIdRefV0,
	shortText,
	summarizeConfigOptionsV0,
	summarizeModesV0,
	translateAcpUpdateV0,
} from "./translate.ts";
import { acp } from "./vendor.ts";

/** The one ACP protocol version this adapter speaks. Literal, not the SDK's constant, so an SDK change cannot move it. */
export const ACP_SUPPORTED_PROTOCOL_VERSION_V0 = 1;

/** How the agent is started. `env` is the child's complete environment. */
export interface AcpLaunchV0 {
	readonly command: string;
	readonly args: readonly string[];
	/** The child's working directory; absolute. */
	readonly cwd: string;
	readonly env: Readonly<Record<string, string>>;
	/** Optional live containment scope (`LIVE-PROCESS-CONTAINMENT-001`). */
	readonly scope?: ProcessScopeV0;
}

/**
 * A handler's answer. `decidedBy: "adapter-default"` marks an answer that nobody chose (there was no operator, or what
 * the operator chose was refused), so that the record does not say a person did. It is never sent to the agent.
 */
export type AcpPermissionHandlerAnswerV0 = acp.RequestPermissionResponse & {
	readonly decidedBy?: "adapter-default";
};
export type AcpPermissionHandlerV0 = (
	request: acp.RequestPermissionRequest,
	signal?: AbortSignal,
) => AcpPermissionHandlerAnswerV0 | Promise<AcpPermissionHandlerAnswerV0>;

/** Default concurrent pending `session/request_permission` admission limit per ACP session (strictly below Studio's 20-item display bound). */
export const ACP_DEFAULT_MAX_PENDING_PERMISSIONS_V0 = 8;
/** Hard upper ceiling for configurable `maxPendingPermissions` (never exceeds Studio's 20-item presentation ceiling). */
export const ACP_MAX_PENDING_PERMISSIONS_CEILING_V0 = 20;
/** How long `close()` waits for the answers to requests the agent has open to be written. They need no one's input. */
const ACP_LAST_ANSWERS_MS = 250;
/** Maximum offered options accepted on one `session/request_permission` request before failing closed as overflow. */
export const ACP_MAX_PERMISSION_OPTIONS_V0 = 12;
/** The abort reason a permission handler's signal carries when the agent itself took the request back. */
export const ACP_PERMISSION_WITHDRAWN_V0 = "withdrawn-by-agent";
/** The abort reason when the agent used the request's JSON-RPC id again before it was answered: an answer could be for either. */
export const ACP_PERMISSION_ID_REUSED_V0 = "request-id-reused";
/** Why the agent itself ended a request that was waiting for an answer; undefined for every other reason a signal aborts. */
export const acpPermissionEndedByAgentV0 = (
	signal: AbortSignal | undefined,
): typeof ACP_PERMISSION_WITHDRAWN_V0 | typeof ACP_PERMISSION_ID_REUSED_V0 | undefined =>
	signal?.reason === ACP_PERMISSION_WITHDRAWN_V0 || signal?.reason === ACP_PERMISSION_ID_REUSED_V0
		? signal.reason
		: undefined;

export interface AcpPermissionOverflowInfoV0 {
	readonly reason: "pending-limit" | "option-limit";
	readonly pendingCount: number;
	readonly limit: number;
	readonly optionCount: number;
}

/**
 * Memory-only live `session/update` projection. Invalid configuration reports carry no payload.
 * Foreign-session and late updates never reach this callback.
 */
export type AcpLiveUpdateEventV0 =
	| {
			readonly kind: "stable";
			readonly variant: string;
			readonly update: Readonly<Record<string, unknown>>;
			readonly runOpen: boolean;
	  }
	| { readonly kind: "invalid-configuration" }
	| {
			readonly kind: "unrecognized";
			readonly variant: string;
			readonly schemaStatus: "unstable" | "unknown";
			readonly runOpen: boolean;
	  };

/** Settlement of an open prompt turn, reported even if the caller's promptTimeoutMs already expired. */
export type AcpTurnSettlementV0 =
	| { readonly kind: "responded"; readonly stopReason: AcpStopReasonV0; readonly stopRequested: boolean }
	| { readonly kind: "refused"; readonly code: number; readonly stopRequested: boolean }
	| { readonly kind: "fault"; readonly reason: string; readonly stopRequested: boolean }
	| { readonly kind: "interrupted"; readonly exit: ProcessExitV0; readonly stopRequested: boolean };

/** Default maximum NDJSON line length accepted from an ACP child stdout (4 MiB). */
export const ACP_DEFAULT_MAX_LINE_BYTES_V0 = 4 * 1024 * 1024;

export interface AcpClientOptionsV0 {
	readonly launch: AcpLaunchV0;
	/** Names this attachment in producers, e.g. "omp.default". */
	readonly attachment: string;
	readonly onEvent: (event: EndoEventV0) => void;
	/** Optional memory-only live observation callback. Throws are isolated. */
	readonly onLiveUpdate?: (event: AcpLiveUpdateEventV0) => void;
	/** Optional callback invoked when an open prompt turn settles (including after promptTimeoutMs). */
	readonly onTurnSettled?: (outcome: AcpTurnSettlementV0) => void;
	/** Optional callback invoked when the ACP stream closes unexpectedly. */
	readonly onConnectionClosed?: () => void;
	/** Optional callback invoked when the child process exits. */
	readonly onProcessExit?: (exit: ProcessExitV0) => void;
	/** Absent: every permission request is rejected or cancelled. Present: it decides, still bounded to offered options. */
	readonly permissionHandler?: AcpPermissionHandlerV0;
	/** Maximum concurrently pending permission requests before failing closed as cancelled. Default 8 (range 1..20). */
	readonly maxPendingPermissions?: number;
	/** Optional memory-only callback invoked when a permission request is rejected at the admission/option bound. Throws are isolated. */
	readonly onPermissionOverflow?: (info: AcpPermissionOverflowInfoV0) => void;
	/** initialize and session/new each. Default 30 s. */
	readonly requestTimeoutMs?: number;
	/** A prompt turn. Default 10 min. On expiry the turn is left open; cancel() or close() ends it. */
	readonly promptTimeoutMs?: number;
	/** How long close() waits for the agent to exit after its stdin closed, and again after SIGTERM. Default 2 s each. */
	readonly closeGraceMs?: number;
	/** Maximum single NDJSON line length accepted from stdout before failing closed. Default 4 MiB. */
	readonly maxLineBytes?: number;
	readonly now?: () => string;
}

/** What the agent reported at initialize, as reported. `agentInfo` is the agent's claim, not a verified identity. */
export interface AcpInitializeEvidenceV0 {
	readonly protocolVersion: number;
	readonly agentInfo: unknown;
	readonly agentCapabilities: unknown;
	readonly authMethods: unknown;
}

/** The optional session methods an agent advertised at initialize (`agentCapabilities.sessionCapabilities`). */
export interface AcpSessionCapabilitiesV0 {
	readonly list: boolean;
	readonly resume: boolean;
	readonly close: boolean;
}

/** One session as `session/list` reported it, as reported. Ids are agent-local and opaque. */
export interface AcpListedSessionV0 {
	readonly sessionId: string;
	readonly cwd: string;
	readonly title: string | null;
	readonly updatedAt: string | null;
	/** The complete ordered additional-root list the agent reported; empty when it reported none (the schema equates the two). */
	readonly additionalDirectories: readonly string[];
}

export interface AcpSessionListV0 {
	readonly sessions: readonly AcpListedSessionV0[];
	readonly nextCursor: string | null;
}

/** How to open the attachment's session. Default: `session/new`. `resume`: `session/resume` of an agent-local id. */
export interface AcpSessionOpenV0 {
	readonly cwd: string;
	readonly resume?: { readonly sessionId: string };
}

export interface AcpPromptResultV0 {
	/** The agent's reported stop reason. */
	readonly stopReason: AcpStopReasonV0;
	/** Observed session/update counts during this turn, by variant. */
	readonly updates: Readonly<Record<string, number>>;
}

export class AcpProtocolErrorV0 extends Error {
	constructor(message: string) {
		super(message);
		this.name = "AcpProtocolErrorV0";
	}
}
export class AcpProcessExitedErrorV0 extends Error {
	readonly exit: ProcessExitV0;
	constructor(message: string, exit: ProcessExitV0) {
		super(message);
		this.name = "AcpProcessExitedErrorV0";
		this.exit = exit;
	}
}
export class AcpTimeoutErrorV0 extends Error {
	constructor(what: string, ms: number) {
		super(`${what} did not complete within ${ms} ms`);
		this.name = "AcpTimeoutErrorV0";
	}
}
/** The attachment was closed while a request was in flight. The agent is not blamed for it. */
export class AcpClosedErrorV0 extends Error {
	constructor(what: string) {
		super(`the ACP attachment was closed during ${what}`);
		this.name = "AcpClosedErrorV0";
	}
}
/** An optional ACP method the agent did not advertise at initialize: nothing was sent. Absence is UNAVAILABLE, not "probably". */
export class AcpUnavailableErrorV0 extends Error {
	readonly capability: string;
	constructor(capability: string) {
		super(`the agent did not advertise sessionCapabilities.${capability}; the method was not called`);
		this.name = "AcpUnavailableErrorV0";
		this.capability = capability;
	}
}
/**
 * The caller's `onEvent` threw while a control transition was being recorded. The transition itself completed (the
 * runtime was told, pending permissions were answered); only the observation failed. `cause` is the observer's error.
 */
export class AcpObserverErrorV0 extends Error {
	constructor(cause: unknown) {
		super("the event observer threw while a control transition was recorded; the transition completed", { cause });
		this.name = "AcpObserverErrorV0";
	}
}
/** The agent answered a request with a JSON-RPC error. */
export class AcpRefusedErrorV0 extends Error {
	readonly code: number;
	constructor(what: string, code: number) {
		super(`${what} was refused by the agent (JSON-RPC error ${code})`);
		this.name = "AcpRefusedErrorV0";
		this.code = code;
	}
}

interface OpenRun {
	/** session/prompt has been sent: only then can it be cancelled. */
	sent: boolean;
	stopRequested: boolean;
	updates: Record<string, number>;
	/** Whether the whole request was written to the agent's input. Settles once: false if the turn ended before it was. */
	readonly written: PromiseWithResolvers<boolean>;
}

/** Always a fresh object: a response handed to the SDK must not be shared or mutable from elsewhere. */
const cancelledResponse = (): acp.RequestPermissionResponse => ({ outcome: { outcome: "cancelled" } });
/** What the cancellation race resolves with when the adapter, not the handler, ended the wait. */
const ADAPTER_CANCEL = Symbol("adapter-cancel");
/** JSON-RPC "Request cancelled": what a request's signal carries after `$/cancel_request`, but not after a lost connection. */
const REQUEST_CANCELLED_CODE = -32800;

function delay(ms: number): Promise<"timeout"> {
	return new Promise((resolve) => {
		const timer = setTimeout(() => resolve("timeout"), ms);
		timer.unref();
	});
}

async function bounded<T>(work: Promise<T>, ms: number, what: string): Promise<T> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	try {
		return await Promise.race([
			work,
			new Promise<never>((_, reject) => {
				timer = setTimeout(() => reject(new AcpTimeoutErrorV0(what, ms)), ms);
			}),
		]);
	} finally {
		clearTimeout(timer);
	}
}

/**
 * Bound the length of any single NDJSON line read from child stdout so an adversarial child sending unbounded input
 * without newlines cannot exhaust memory. Exceeding `maxLineBytes` errors the stream so `#onConnectionClosed` marks
 * the attachment unusable, records a protocol fault, and tears down the owned process group.
 */
function withBoundedLines(readable: ReadableStream<Uint8Array>, maxLineBytes: number): ReadableStream<Uint8Array> {
	let lineBytes = 0;
	return readable.pipeThrough(
		new TransformStream<Uint8Array, Uint8Array>({
			transform(chunk, controller) {
				for (let i = 0; i < chunk.length; i += 1) {
					if (chunk[i] === 0x0a) {
						lineBytes = 0;
					} else {
						lineBytes += 1;
						if (lineBytes > maxLineBytes) {
							controller.error(new AcpProtocolErrorV0(`ACP stdout line exceeded ${maxLineBytes} bytes`));
							return;
						}
					}
				}
				controller.enqueue(chunk);
			},
		}),
	);
}

type RequestIdV0 = string | number | null;

/**
 * The JSON-RPC ids of the agent's requests that this client has not answered yet. The SDK keeps one entry per id, so a second open
 * request of ANY method under an id takes the entry over: `$/cancel_request` then reaches only the newer one, and nothing once that
 * one is answered. An id stays `reused` until every request under it was answered.
 */
class OpenRequestIdsV0 {
	readonly #open = new Map<RequestIdV0, { count: number; reused: boolean }>();
	readonly #onReused: (id: RequestIdV0) => void;
	readonly #onNoneOpen: (() => void)[] = [];

	constructor(onReused: (id: RequestIdV0) => void) {
		this.#onReused = onReused;
	}

	static #id(message: unknown): RequestIdV0 | undefined {
		if (!isRecord(message) || message.jsonrpc !== "2.0") return undefined;
		const { id } = message;
		return typeof id === "string" || typeof id === "number" || id === null ? id : undefined;
	}

	received(message: unknown): void {
		const id = OpenRequestIdsV0.#id(message);
		if (id === undefined || !("method" in (message as object))) return;
		const open = this.#open.get(id);
		if (open === undefined) {
			this.#open.set(id, { count: 1, reused: false });
			return;
		}
		open.count += 1;
		open.reused = true;
		this.#onReused(id);
	}

	sent(message: unknown): void {
		const id = OpenRequestIdsV0.#id(message);
		if (id === undefined || "method" in (message as object)) return;
		const open = this.#open.get(id);
		if (open === undefined) return;
		open.count -= 1;
		if (open.count === 0) this.#open.delete(id);
		if (this.#open.size === 0) for (const tell of this.#onNoneOpen.splice(0)) tell();
	}

	get anyOpen(): boolean {
		return this.#open.size > 0;
	}

	/** Resolves when the last request the agent has open is given its answer. */
	noneOpen(): Promise<void> {
		return new Promise((resolve) => this.#onNoneOpen.push(resolve));
	}

	reused(id: RequestIdV0 | undefined): boolean {
		return id !== undefined && this.#open.get(id)?.reused === true;
	}
}

/**
 * The SDK's client app installs its own session-update router, which parses every `session/update` with a closed
 * union and throws on a variant it does not know: the update is logged to the console and dropped before any
 * registered handler runs. A client that must not lose an unknown update therefore takes `session/update`
 * notifications off the stream first, as raw values, and hands the SDK everything else (framing, correlation and
 * validation of every other message stay the SDK's).
 */
function withRawSessionUpdates(
	stream: acp.Stream,
	onUpdate: (params: unknown) => void,
	waitForSessionOpen: () => Promise<void> | null,
	requestIds: OpenRequestIdsV0,
	onPromptWrite: (write: Promise<void>) => void,
): acp.Stream {
	// Only a well-formed JSON-RPC 2.0 notification is taken as an update. Anything else naming the method is left to the
	// SDK, which rejects a malformed envelope; it is never counted as activity.
	const isUpdate = (message: unknown): boolean =>
		isRecord(message) &&
		message.jsonrpc === "2.0" &&
		message.method === acp.methods.client.session.update &&
		!("id" in message);
	const isOpenMethod = (method: unknown): boolean =>
		method === acp.methods.agent.session.new || method === acp.methods.agent.session.resume;
	const take = (message: unknown): void => {
		try {
			onUpdate((message as { params?: unknown }).params);
		} catch {
			// An update that could not be recorded must not take the connection down.
		}
	};
	// Correlate the session-open ordering gate to the exact outbound `session/new` or `session/resume` request `id`.
	// If the OS pipe coalesces that matching reply and immediate post-open `session/update` notifications into one read,
	// preserve wire order by letting `#openSession()` finish recording `#sessionId` before delivering updates that
	// followed the matching reply. Unmatched, duplicate, or malformed responses never arm the gate, so unsolicited
	// updates preceding the genuine reply still fail closed immediately without blocking delivery of the real reply.
	let pendingOpenRequestId: string | number | null = null;
	let sawOpenResponse = false;
	const trackOutbound = (message: unknown): void => {
		const inspect = (entry: unknown): void => {
			requestIds.sent(entry);
			if (
				isRecord(entry) &&
				entry.jsonrpc === "2.0" &&
				isOpenMethod(entry.method) &&
				(typeof entry.id === "string" || typeof entry.id === "number")
			) {
				pendingOpenRequestId = entry.id;
				sawOpenResponse = false;
			}
		};
		if (Array.isArray(message)) {
			for (const entry of message) inspect(entry);
		} else {
			inspect(message);
		}
	};
	const matchOpenResponse = (message: unknown): boolean => {
		if (
			pendingOpenRequestId !== null &&
			waitForSessionOpen() !== null &&
			isRecord(message) &&
			message.jsonrpc === "2.0" &&
			!("method" in message) &&
			("result" in message || "error" in message) &&
			message.id === pendingOpenRequestId
		) {
			pendingOpenRequestId = null;
			sawOpenResponse = true;
			return true;
		}
		return false;
	};
	const innerWriter = stream.writable.getWriter();
	const writable = new WritableStream<acp.AnyMessage>({
		write(message) {
			trackOutbound(message);
			const write = innerWriter.write(message);
			if ("method" in message && message.method === acp.methods.agent.session.prompt) onPromptWrite(write);
			return write;
		},
		close() {
			return innerWriter.close();
		},
		abort(reason) {
			return innerWriter.abort(reason);
		},
	});
	return {
		writable,
		readable: stream.readable.pipeThrough(
			new TransformStream<acp.AnyMessage, acp.AnyMessage>({
				async transform(message, controller) {
					if (Array.isArray(message)) {
						const rest: unknown[] = [];
						const deferredUpdates: unknown[] = [];
						for (const entry of message as unknown[]) {
							if (isUpdate(entry)) {
								if (sawOpenResponse && waitForSessionOpen() !== null) deferredUpdates.push(entry);
								else take(entry);
							} else {
								matchOpenResponse(entry);
								requestIds.received(entry);
								rest.push(entry);
							}
						}
						if (rest.length > 0) controller.enqueue(rest as unknown as acp.AnyMessage);
						if (deferredUpdates.length > 0) {
							const gate = waitForSessionOpen();
							if (gate !== null) await gate;
							for (const entry of deferredUpdates) take(entry);
						}
					} else if (isUpdate(message)) {
						if (sawOpenResponse) {
							const gate = waitForSessionOpen();
							if (gate !== null) await gate;
						}
						take(message);
					} else {
						matchOpenResponse(message);
						requestIds.received(message);
						controller.enqueue(message);
					}
				},
			}),
		),
	};
}

/** Advertised means a non-null object at `sessionCapabilities.<name>` (`{}` is support). Absent or null is not. */
function advertisedSessionCapabilities(agentCapabilities: unknown): AcpSessionCapabilitiesV0 {
	const session =
		isRecord(agentCapabilities) && isRecord(agentCapabilities.sessionCapabilities)
			? agentCapabilities.sessionCapabilities
			: {};
	return { list: isRecord(session.list), resume: isRecord(session.resume), close: isRecord(session.close) };
}

export class AcpClientV0 {
	readonly #options: AcpClientOptionsV0;
	readonly #group: ProcessGroupV0;
	readonly #recorder: AcpRecorderV0;
	readonly #connection: acp.ClientConnection;
	readonly #requestTimeoutMs: number;
	readonly #promptTimeoutMs: number;
	readonly #closeGraceMs: number;
	readonly #maxPendingPermissions: number;
	readonly #pendingPermissions = new Set<() => void>();
	/** What ends the permission request waiting under a JSON-RPC id, when the agent uses that id again. */
	readonly #endOnReusedId = new Map<RequestIdV0, () => void>();
	readonly #requestIds = new OpenRequestIdsV0((id) => this.#endOnReusedId.get(id)?.());
	#permissionOverflowCount = 0;
	// Null-prototype: a variant named `constructor` or `__proto__` must count as itself, not as an inherited property.
	readonly #updates: Record<string, number> = Object.create(null);
	#initialize: AcpInitializeEvidenceV0 | null = null;
	#sessionId: string | null = null;
	#run: OpenRun | null = null;
	#exit: ProcessExitV0 | null = null;
	#closing: Promise<ProcessExitV0> | undefined;
	#closed = false;
	/** The ACP stream ended under a living agent: nothing more can be asked or approved. */
	#unusable = false;
	#sessionCapabilities: AcpSessionCapabilitiesV0 = { list: false, resume: false, close: false };
	#initialConfigOptions: readonly unknown[] | null = null;
	#initialModes: unknown | null = null;
	#sessionOpenGate: Promise<void> | null = null;
	#releaseSessionOpenGate: (() => void) | null = null;
	#cleanup: ProcessCleanupV0 | null = null;
	/** The agent accepted session/close: the session is over, and later traffic for it is not activity. */
	#sessionClosed = false;
	/** session/close was sent and not yet answered: nothing new is started, traffic is still the agent's. */
	#sessionClosing = false;

	private constructor(options: AcpClientOptionsV0) {
		this.#options = options;
		this.#requestTimeoutMs = options.requestTimeoutMs ?? 30_000;
		this.#promptTimeoutMs = options.promptTimeoutMs ?? 600_000;
		this.#closeGraceMs = options.closeGraceMs ?? 2_000;
		this.#maxPendingPermissions = options.maxPendingPermissions ?? ACP_DEFAULT_MAX_PENDING_PERMISSIONS_V0;
		const maxLineBytes = options.maxLineBytes ?? ACP_DEFAULT_MAX_LINE_BYTES_V0;
		this.#recorder = new AcpRecorderV0({
			attachment: options.attachment,
			instance: randomBytes(6).toString("hex"),
			now: options.now ?? (() => new Date().toISOString().replace(/\.\d+Z$/, "Z")),
			onEvent: options.onEvent,
		});
		const { launch } = options;
		this.#group = new ProcessGroupV0(launch.command, launch.args, {
			cwd: launch.cwd,
			env: launch.env,
			stderr: "ignore",
			...(launch.scope === undefined ? {} : { scope: launch.scope }),
		});
		// A dead child makes writes fail with EPIPE; the exit is what gets recorded, not these.
		this.#group.stdin?.on("error", () => {});
		this.#group.stdout?.on("error", () => {});
		void this.#group.exited.then((exit) => this.#onExit(exit));

		const stream = withRawSessionUpdates(
			acp.ndJsonStream(
				Writable.toWeb(this.#group.stdin as Writable) as WritableStream<Uint8Array>,
				withBoundedLines(
					Readable.toWeb(this.#group.stdout as Readable) as ReadableStream<Uint8Array>,
					maxLineBytes,
				),
			),
			(params) => this.#onUpdate(params),
			() => this.#sessionOpenGate,
			this.#requestIds,
			(write) => {
				// The one open run is the one being written: prompt() allows no second while it is open.
				const written = this.#run?.written;
				write.then(
					() => written?.resolve(true),
					() => written?.resolve(false),
				);
			},
		);
		this.#connection = acp
			.client({ name: "endophasia-acp" })
			.onRequest(acp.methods.client.session.requestPermission, (ctx) =>
				this.#onPermission(ctx.params, ctx.signal, ctx.requestId),
			)
			.connect(stream);
		void this.#connection.closed.catch(() => {}).then(() => this.#onConnectionClosed());
	}

	/**
	 * Launch the agent, negotiate ACP v1, and open one session in `cwd` (absolute). Any failure tears the child down
	 * before it propagates.
	 */
	static async connect(options: AcpClientOptionsV0, request: AcpSessionOpenV0): Promise<AcpClientV0> {
		// A private snapshot: what is validated here is what is sent later, whatever the caller does with its object.
		const resumeId = request.resume === undefined ? undefined : request.resume.sessionId;
		const session: AcpSessionOpenV0 = Object.freeze({
			cwd: request.cwd,
			...(resumeId === undefined ? {} : { resume: Object.freeze({ sessionId: resumeId }) }),
		});
		if (!isAbsolute(options.launch.cwd)) throw new TypeError("launch.cwd must be an absolute path");
		if (typeof session.cwd !== "string" || !isAbsolute(session.cwd))
			throw new TypeError("session.cwd must be an absolute path");
		if (
			session.resume !== undefined &&
			(typeof session.resume.sessionId !== "string" || session.resume.sessionId === "")
		)
			throw new TypeError("resume.sessionId must be a non-empty string");
		for (const [name, value] of [
			["requestTimeoutMs", options.requestTimeoutMs ?? 0],
			["promptTimeoutMs", options.promptTimeoutMs ?? 0],
			["closeGraceMs", options.closeGraceMs ?? 0],
		] as const)
			checkTimeout(name, value);
		if (
			options.maxPendingPermissions !== undefined &&
			(!Number.isInteger(options.maxPendingPermissions) ||
				options.maxPendingPermissions < 1 ||
				options.maxPendingPermissions > ACP_MAX_PENDING_PERMISSIONS_CEILING_V0)
		) {
			throw new RangeError(
				`maxPendingPermissions must be an integer between 1 and ${ACP_MAX_PENDING_PERMISSIONS_CEILING_V0}`,
			);
		}
		const client = new AcpClientV0(options);
		try {
			await client.#negotiate();
			await client.#openSession(session);
			// The keeper's exit channel is independent of stdout: an agent that answered and died may have been seen dead
			// first. Not an attachment.
			if (client.#exit !== null)
				throw new AcpProcessExitedErrorV0("the agent process ended during attach", client.#exit);
			if (client.#unusable || client.#closed)
				throw new AcpProtocolErrorV0("the ACP connection closed during attach");
			return client;
		} catch (error) {
			await client.close();
			throw error;
		}
	}

	/** The optional session methods the agent advertised. Fixed at initialize. */
	get sessionCapabilities(): AcpSessionCapabilitiesV0 {
		return { ...this.#sessionCapabilities };
	}

	/** What the agent reported at initialize. */
	get initialize(): AcpInitializeEvidenceV0 {
		if (this.#initialize === null) throw new TypeError("not initialized");
		return this.#initialize;
	}

	get sessionId(): string {
		if (this.#sessionId === null) throw new TypeError("no session is open");
		return this.#sessionId;
	}

	/** Process-instance id assigned to this client attachment. */
	get instanceId(): string {
		return this.#recorder.instance;
	}

	/** Whether this client currently has an active usable connection to its open session. */
	get connected(): boolean {
		return !this.#closed && !this.#unusable && this.#exit === null && !this.#sessionClosed && !this.#sessionClosing;
	}

	/** Whether a prompt turn is currently open (including after promptTimeoutMs until settled or closed). */
	get runOpen(): boolean {
		return this.#run !== null;
	}

	/** Whether `cancel()` (or `closeSession()`) was already requested for the currently open turn. */
	get stopRequested(): boolean {
		return this.#run?.stopRequested ?? false;
	}

	/** Current number of concurrently admitted pending permission requests held by this client. */
	get pendingPermissionCount(): number {
		return this.#pendingPermissions.size;
	}

	/** Configured concurrent pending permission admission limit for this client. */
	get maxPendingPermissions(): number {
		return this.#maxPendingPermissions;
	}

	/** Bounded integer count of permission requests rejected fail-closed at the admission/option limit. */
	get permissionOverflowCount(): number {
		return this.#permissionOverflowCount;
	}

	/** Verified process cleanup result recorded by `close()`, or null before `close()` completes. */
	get cleanup(): ProcessCleanupV0 | null {
		return this.#cleanup;
	}

	/** Initial `configOptions` reported by `session/new` or `session/resume`, if any (private memory copy). */
	get initialConfigOptions(): readonly unknown[] | null {
		return this.#initialConfigOptions === null ? null : structuredClone(this.#initialConfigOptions);
	}

	/** Initial `modes` reported by `session/new` or `session/resume`, if any (private memory copy). */
	get initialModes(): unknown | null {
		return this.#initialModes === null ? null : structuredClone(this.#initialModes);
	}

	/** session/update counts observed since the session opened, by variant. */
	get updateCounts(): Readonly<Record<string, number>> {
		return { ...this.#updates };
	}

	/** Whether a member of the owned process group other than its keeper still runs (/proc; undefined when unknowable). */
	liveProcessMembers(): boolean | undefined {
		return this.#group.liveMembers();
	}

	async #negotiate(): Promise<void> {
		const response: unknown = await this.#request(
			"initialize",
			this.#connection.agent.request(acp.methods.agent.initialize, {
				protocolVersion: ACP_SUPPORTED_PROTOCOL_VERSION_V0,
				// Nothing is served: no file system, no terminal.
				clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
				clientInfo: { name: "endophasia", version: "0" },
			}),
		);
		if (!isRecord(response) || typeof response.protocolVersion !== "number") {
			this.#recorder.record("harness.protocol-fault", { fault: "initialize-response-malformed" });
			throw new AcpProtocolErrorV0("the agent's initialize response carries no numeric protocolVersion");
		}
		const info = isRecord(response.agentInfo) ? response.agentInfo : {};
		const capabilities = JSON.parse(JSON.stringify(response.agentCapabilities ?? null)) as JsonValueV0;
		const canonical = canonicalEndoJsonV0(capabilities);
		// What the agent reported, as reported: its own claim, not a verified identity of the executable.
		const reportedByAgent: Record<string, JsonValueV0> = {
			protocolVersion: response.protocolVersion,
			agentInfo: { name: opaqueIdRefV0(info.name) ?? null, version: opaqueIdRefV0(info.version) ?? null },
			capabilitiesDigest: sha256HexV0(canonical),
			capabilities: canonical.length <= 8192 ? capabilities : null,
			authMethodIds: Array.isArray(response.authMethods)
				? response.authMethods.map((method) => (isRecord(method) ? (opaqueIdRefV0(method.id) ?? null) : null))
				: null,
		};
		if (response.protocolVersion !== ACP_SUPPORTED_PROTOCOL_VERSION_V0) {
			this.#recorder.record("harness.protocol-fault", {
				fault: "unsupported-protocol-version",
				supported: ACP_SUPPORTED_PROTOCOL_VERSION_V0,
				...reportedByAgent,
			});
			throw new AcpProtocolErrorV0(
				`the agent negotiated ACP protocol version ${String(response.protocolVersion)}; only ${ACP_SUPPORTED_PROTOCOL_VERSION_V0} is supported`,
			);
		}
		// Version 1 is negotiated: the response must now be a valid v1 InitializeResponse, which the SDK does not check.
		if (!validateAcpDefinitionV0("InitializeResponse", response)) {
			this.#recorder.record("harness.protocol-fault", { fault: "initialize-response-schema-invalid" });
			throw new AcpProtocolErrorV0("the agent's initialize response is not a valid ACP v1 InitializeResponse");
		}
		this.#sessionCapabilities = Object.freeze(advertisedSessionCapabilities(response.agentCapabilities));
		this.#initialize = {
			protocolVersion: response.protocolVersion,
			agentInfo: response.agentInfo,
			agentCapabilities: response.agentCapabilities,
			authMethods: response.authMethods,
		};
		this.#recorder.record("harness.acp-initialized", {
			mapping: ACP_MAPPING_VERSION,
			...reportedByAgent,
			// Which optional session methods this adapter will call: exactly the ones advertised.
			sessionMethodsAdvertised: { ...this.#sessionCapabilities },
		});
	}

	#clearSessionOpenGate(): void {
		const release = this.#releaseSessionOpenGate;
		this.#sessionOpenGate = null;
		this.#releaseSessionOpenGate = null;
		release?.();
	}

	async #openSession(open: AcpSessionOpenV0): Promise<void> {
		const resumeId = open.resume?.sessionId;
		if (resumeId !== undefined && !this.#sessionCapabilities.resume)
			throw this.#unavailable("resume", "session.resume");
		const method = resumeId !== undefined ? "session/resume" : "session/new";
		// Only session/resume is optional; a refusal of the baseline session/new is an ordinary request failure.
		const send = resumeId !== undefined ? this.#requestOptional.bind(this) : this.#request.bind(this);
		this.#sessionOpenGate = new Promise<void>((resolve) => {
			this.#releaseSessionOpenGate = resolve;
		});
		try {
			const response: unknown = await send(
				method,
				resumeId !== undefined
					? this.#connection.agent.request(acp.methods.agent.session.resume, {
							sessionId: resumeId,
							cwd: open.cwd,
							mcpServers: [],
						})
					: this.#connection.agent.request(acp.methods.agent.session.new, { cwd: open.cwd, mcpServers: [] }),
			);
			// session/resume answers without a session id: the session is the one that was asked for, nothing more.
			const sessionId = resumeId ?? (isRecord(response) ? response.sessionId : undefined);
			if (
				!isRecord(response) ||
				typeof sessionId !== "string" ||
				sessionId.length === 0 ||
				!validateAcpDefinitionV0(resumeId !== undefined ? "ResumeSessionResponse" : "NewSessionResponse", response)
			) {
				this.#recorder.record("harness.protocol-fault", {
					fault: resumeId !== undefined ? "session-resume-response-malformed" : "session-new-response-malformed",
				});
				throw new AcpProtocolErrorV0(`the agent's ${method} response is not a valid ACP v1 response`);
			}
			if (this.#exit !== null) {
				throw new AcpProcessExitedErrorV0(`the agent process ended during ${method}`, this.#exit);
			}
			this.#sessionId = sessionId;
			this.#recorder.setSession(sessionId);
			const attached = this.#recorder.record("harness.attached", {
				mapping: ACP_MAPPING_VERSION,
				instance: this.#recorder.instance,
				acpSessionId: acpSessionRefV0(sessionId),
				openedBy: method,
				// session/resume reattaches without replaying history to the client (that is session/load): none is claimed.
				...(resumeId !== undefined ? { historyReplay: "not-requested" } : {}),
			});
			this.#recorder.derive(
				"lifecycle.session-started",
				{
					runtime: "acp",
					runtimeSessionId: acpSessionRefV0(sessionId),
					instance: this.#recorder.instance,
					openedBy: method,
					unavailable: ACP_LIFECYCLE_UNAVAILABLE_V0.map((field) => ({ ...field })),
				},
				attached,
			);
			// What the agent advertised at open, as it reported it: configuration is the agent's claim, not verified identity.
			const configOptions = Array.isArray(response.configOptions) ? response.configOptions : undefined;
			const modes = summarizeModesV0(response.modes);
			this.#initialConfigOptions = configOptions === undefined ? null : structuredClone(configOptions);
			this.#initialModes = isRecord(response.modes) ? structuredClone(response.modes) : null;
			if (configOptions !== undefined || modes !== undefined) {
				this.#recorder.record("session.config-observed", {
					origin: method,
					...(configOptions !== undefined ? summarizeConfigOptionsV0(configOptions) : {}),
					...(modes !== undefined ? { modes } : {}),
				});
			}
		} finally {
			this.#clearSessionOpenGate();
		}
	}

	/** An optional method's request: a JSON-RPC refusal is recorded (by code) before it propagates. */
	async #requestOptional<T>(what: string, work: Promise<T>, onRefused?: () => void): Promise<T> {
		try {
			return await this.#request(what, work);
		} catch (error) {
			if (error instanceof AcpRefusedErrorV0) {
				// The refusal shows nothing changed: live state is restored before it is announced, so an observer reacting to
				// control.refused sees the state the refusal established.
				onRefused?.();
				this.#recorder.record("control.refused", { capability: what.replace("/", "."), code: error.code });
			}
			throw error;
		}
	}

	/**
	 * Notes whether the observer failed on one of a control transition's *own* emissions, by event identity. Only these
	 * count: traffic the agent sends while an async transition is pending, or an emission an observer causes by re-entering
	 * the client, is not this transition's failure. (Such failures stay visible in `observerErrors`.)
	 */
	#own(own: { failed: boolean; error?: unknown }, event: EndoEventV0): EndoEventV0 {
		if (!own.failed && this.#recorder.deliveryFailed(event)) {
			own.failed = true;
			own.error = this.#recorder.lastObserverError;
		}
		return event;
	}

	/** Reports an observer failure on a control transition's own emissions, once the transition is complete. */
	#reportObserverFailure(own: { failed: boolean; error?: unknown }): void {
		if (own.failed) throw new AcpObserverErrorV0(own.error);
	}

	/** Errors thrown by `onEvent` so far (the first 16). They never stop a transition; see AcpObserverErrorV0. */
	get observerErrors(): readonly unknown[] {
		return [...this.#recorder.observerErrors];
	}

	/** An optional method the agent did not advertise: said so in the record, nothing sent. */
	#unavailable(capability: keyof AcpSessionCapabilitiesV0, name: string): AcpUnavailableErrorV0 {
		this.#recorder.record("control.unavailable", { capability: name, reason: "not-advertised" });
		return new AcpUnavailableErrorV0(capability);
	}

	#assertUsable(what: string): void {
		if (this.#closed || this.#unusable || this.#exit !== null || this.#sessionClosed || this.#sessionClosing)
			throw new TypeError(`the ACP attachment is closed (${what})`);
	}

	/**
	 * `session/list`, only if the agent advertised it. Ids, working directories and titles are returned to the caller as
	 * reported; the record keeps only how many sessions and whether more pages exist.
	 */
	async listSessions(params: { readonly cwd?: string; readonly cursor?: string } = {}): Promise<AcpSessionListV0> {
		this.#assertUsable("session/list");
		if (!this.#sessionCapabilities.list) throw this.#unavailable("list", "session.list");
		// Read once: what is validated is what is sent.
		const { cwd, cursor } = params;
		if (cwd !== undefined && (typeof cwd !== "string" || !isAbsolute(cwd)))
			throw new TypeError("cwd must be an absolute path");
		const response: unknown = await this.#requestOptional(
			"session/list",
			this.#connection.agent.request(acp.methods.agent.session.list, {
				...(cwd !== undefined ? { cwd } : {}),
				...(cursor !== undefined ? { cursor } : {}),
			}),
		);
		if (!isRecord(response) || !validateAcpDefinitionV0("ListSessionsResponse", response)) {
			this.#recorder.record("harness.protocol-fault", { fault: "session-list-response-malformed" });
			throw new AcpProtocolErrorV0("the agent's session/list response is not a valid ACP v1 response");
		}
		const sessions = (Array.isArray(response.sessions) ? response.sessions : []) as Array<Record<string, unknown>>;
		const nextCursor = typeof response.nextCursor === "string" ? response.nextCursor : null;
		this.#recorder.record("session.listed", { count: sessions.length, hasNextCursor: nextCursor !== null });
		return {
			sessions: sessions.map((entry) => ({
				sessionId: String(entry.sessionId),
				cwd: String(entry.cwd),
				title: typeof entry.title === "string" ? entry.title : null,
				updatedAt: typeof entry.updatedAt === "string" ? entry.updatedAt : null,
				additionalDirectories: Array.isArray(entry.additionalDirectories)
					? entry.additionalDirectories.map((directory) => String(directory))
					: [],
			})),
			nextCursor,
		};
	}

	/**
	 * `session/close`, only if the agent advertised it: the agent must cancel the session's work and free its resources.
	 * A response is the agent's acceptance, not proof that anything was freed. The process is not ended; close() does that.
	 */
	async closeSession(): Promise<void> {
		this.#assertUsable("session/close");
		if (!this.#sessionCapabilities.close) throw this.#unavailable("close", "session.close");
		// From the moment it is asked nothing new starts. Traffic that arrives meanwhile is still the live agent's and is
		// recorded normally: only a refusal shows the session stayed open. State first, then evidence: `onEvent` is caller
		// code and can re-enter this client from inside record().
		const own = { failed: false } as { failed: boolean; error?: unknown };
		this.#sessionClosing = true;
		// A turn whose prompt has not been sent yet is aborted by prompt() itself (it sees the closing state).
		const run = this.#run?.sent ? this.#run : null;
		const hadStopRequested = run?.stopRequested ?? false;
		if (run !== null) run.stopRequested = true; // Closing a session cancels its work.
		// A refusal (or a recording failure before anything was sent) proves the session stays live: restored once, so a
		// re-entrant operation started by an observer in between is not undone by a second restore.
		let restored = false;
		const restoreLive = (): void => {
			if (restored) return;
			restored = true;
			this.#sessionClosing = false;
			if (run !== null && this.#run === run) run.stopRequested = hadStopRequested;
		};
		try {
			const requested = this.#own(
				own,
				this.#recorder.record("control.requested", { capability: "session.close", action: "close" }),
			);
			if (run !== null)
				this.#own(own, this.#recorder.derive("lifecycle.stop-requested", { runOpen: true }, requested));
		} catch (error) {
			// Not an observer failure (those are isolated): the clock or event validation failed, nothing was sent.
			restoreLive();
			throw error;
		}
		// Pending permission requests are answered `cancelled` whether or not a turn is still open.
		for (const cancel of [...this.#pendingPermissions]) cancel();
		let response: unknown;
		try {
			response = await this.#requestOptional(
				"session/close",
				this.#connection.agent.request(acp.methods.agent.session.close, { sessionId: this.sessionId }),
				restoreLive,
			);
		} catch (error) {
			// Only an explicit refusal shows the session was not closed; a timeout or transport failure is indeterminate, and
			// an answer that arrives later still means the agent closed it.
			if (error instanceof AcpRefusedErrorV0) restoreLive();
			else this.#sessionClosed = true;
			throw error;
		}
		this.#sessionClosed = true;
		if (!isRecord(response) || !validateAcpDefinitionV0("CloseSessionResponse", response)) {
			this.#recorder.record("harness.protocol-fault", { fault: "session-close-response-malformed" });
			throw new AcpProtocolErrorV0("the agent's session/close response is not a valid ACP v1 response");
		}
		this.#own(own, this.#recorder.record("session.close-accepted", { basis: "jsonrpc-response" }));
		this.#reportObserverFailure(own);
	}

	/** One bounded request, with refusals and a vanished agent classified. */
	async #request<T>(what: string, work: Promise<T>): Promise<T> {
		work.catch(() => {});
		try {
			return await bounded(Promise.race([work, this.#exitedEarly(what)]), this.#requestTimeoutMs, what);
		} catch (error) {
			// close() ended the connection under the request. The agent did nothing wrong: no fault is recorded.
			if (this.#closed && !(error instanceof acp.RequestError)) throw new AcpClosedErrorV0(what);
			throw await this.#classify(what, error);
		}
	}

	/**
	 * Rejects when the agent process exits. A request is raced against it: a descendant can keep the agent's stdout open
	 * after the agent itself ended, and the ACP stream then never reports the end.
	 */
	#exitedEarly(what: string): Promise<never> {
		const early = this.#group.exited.then((exit): never => {
			throw new AcpProcessExitedErrorV0(`the agent process ended during ${what}`, exit);
		});
		early.catch(() => {});
		return early;
	}

	async #classify(what: string, error: unknown): Promise<unknown> {
		if (
			error instanceof AcpTimeoutErrorV0 ||
			error instanceof AcpProtocolErrorV0 ||
			error instanceof AcpProcessExitedErrorV0
		)
			return error;
		if (error instanceof acp.RequestError) return new AcpRefusedErrorV0(what, error.code);
		// The connection ended under the request. Give the keeper's exit report a moment to arrive first.
		await Promise.race([this.#group.exited, delay(500)]);
		if (this.#exit !== null) {
			return new AcpProcessExitedErrorV0(`the agent process ended during ${what}`, this.#exit);
		}
		this.#recorder.record("harness.protocol-fault", { fault: "transport-closed" });
		return new AcpProtocolErrorV0(`the ACP connection failed during ${what}`);
	}

	/**
	 * Send one text prompt and wait for the agent's answer. Resolves only with a stop reason the agent reported from
	 * ACP's closed set; an exit, a JSON-RPC error, a malformed answer or a timeout rejects.
	 */
	async prompt(text: string): Promise<AcpPromptResultV0> {
		const sessionId = this.sessionId;
		if (this.#closed || this.#unusable || this.#exit !== null || this.#sessionClosed || this.#sessionClosing)
			throw new TypeError("the ACP attachment is closed");
		if (this.#run !== null) throw new TypeError("a prompt turn is already open");
		// State first, then evidence: `onEvent` is caller code and can re-enter this client from inside record().
		const run: OpenRun = {
			sent: false,
			stopRequested: false,
			updates: Object.create(null),
			written: Promise.withResolvers(),
		};
		this.#run = run;
		let requested: EndoEventV0;
		try {
			requested = this.#recorder.record("control.requested", { capability: "session.prompt", action: "prompt" });
		} catch (error) {
			if (this.#run === run) this.#run = null;
			throw error;
		}
		// onEvent may have closed the attachment or the session while the request was being recorded: nothing is sent then.
		if (this.#run !== run || this.#closed || this.#unusable || this.#sessionClosing || this.#sessionClosed) {
			if (this.#run === run) this.#run = null;
			throw new TypeError("the ACP attachment was closed while the prompt was being recorded");
		}
		// The turn settles on its own path, whenever the agent answers. A timeout only stops this caller waiting: the
		// answer, if it comes later (after a cancel(), say), is still recorded as the agent's report.
		const settled = this.#settle(
			run,
			this.#connection.agent.request(acp.methods.agent.session.prompt, {
				sessionId,
				prompt: [{ type: "text", text }],
			}),
		);
		run.sent = true;
		// The run start is the client's own request, said so: ACP v1 sends no run-start notification. Derived only once the
		// request was actually sent, so a prompt that was never sent leaves no run behind.
		try {
			this.#recorder.derive(
				"lifecycle.run-started",
				{ instance: this.#recorder.instance, basis: "client-sent-session-prompt" },
				requested,
			);
		} catch (error) {
			settled.catch(() => {});
			throw error;
		}
		settled.catch(() => {});
		try {
			return await bounded(settled, this.#promptTimeoutMs, "session/prompt");
		} catch (error) {
			// Not an observed end: the turn stays open until the agent answers, cancel() or close().
			if (error instanceof AcpTimeoutErrorV0) {
				this.#recorder.record("harness.prompt-timeout", { timeoutMs: this.#promptTimeoutMs });
			}
			throw error;
		}
	}

	async #settle(run: OpenRun, request: Promise<unknown>): Promise<AcpPromptResultV0> {
		let response: unknown;
		try {
			request.catch(() => {});
			response = await Promise.race([request, this.#exitedEarly("session/prompt")]);
		} catch (error) {
			throw await this.#promptFailed(run, error);
		} finally {
			run.written.resolve(false);
		}
		if (this.#run !== run) {
			// The exit handler already closed this run as interrupted; a late answer is not a completion.
			throw new AcpProcessExitedErrorV0("the agent process ended during session/prompt", this.#exitReport());
		}
		const stopReason = isRecord(response) ? response.stopReason : undefined;
		if (!isAcpStopReasonV0(stopReason) || !validateAcpDefinitionV0("PromptResponse", response)) {
			const fault = this.#recorder.record("harness.protocol-fault", { fault: "stop-reason-malformed" });
			this.#recorder.derive("lifecycle.run-unclassified", { reason: "stop-reason-malformed" }, fault);
			this.#run = null;
			this.#cancelPendingPermissions();
			this.#notifyTurnSettled({ kind: "fault", reason: "stop-reason-malformed", stopRequested: run.stopRequested });
			throw new AcpProtocolErrorV0("the agent's session/prompt response carries no ACP v1 stopReason");
		}
		const responded = this.#recorder.record("agent.prompt-responded", { stopReason, updates: { ...run.updates } });
		const end = lifecycleEndForStopReasonV0(stopReason, run.stopRequested);
		this.#recorder.derive(end.kind, end.payload, responded);
		this.#run = null;
		this.#cancelPendingPermissions();
		this.#notifyTurnSettled({ kind: "responded", stopReason, stopRequested: run.stopRequested });
		return { stopReason, updates: { ...run.updates } };
	}

	/** The exit report; only read after the exit handler ran. */
	#exitReport(): ProcessExitV0 {
		return (this.#exit as ProcessExitV0 | null) ?? { code: null, signal: null, spawnFailed: false };
	}

	async #promptFailed(run: OpenRun, error: unknown): Promise<unknown> {
		// close() ended the connection under the request. The agent did nothing wrong: no fault is recorded, and the
		// open run is left to the exit handler, which records the interruption when the process actually ends.
		if (this.#closed && !(error instanceof acp.RequestError)) return new AcpClosedErrorV0("session/prompt");
		const classified = await this.#classify("session/prompt", error);
		if (this.#run !== run) return classified; // The exit handler already closed the run as interrupted.
		if (classified instanceof AcpRefusedErrorV0) {
			const failed = this.#recorder.record("agent.prompt-failed", { code: classified.code });
			// Deviation from EndoReportedCauseV0: ACP's cause is a JSON-RPC error code, not an assistant message or a
			// retry loop. The message text is not kept.
			this.#recorder.derive(
				"lifecycle.run-failed",
				{ cause: { source: "jsonrpc-error", code: classified.code } },
				failed,
			);
			this.#run = null;
			this.#cancelPendingPermissions();
			this.#notifyTurnSettled({ kind: "refused", code: classified.code, stopRequested: run.stopRequested });
		} else {
			const fault = this.#recorder.record("harness.protocol-fault", { fault: "prompt-transport-failed" });
			this.#recorder.derive("lifecycle.run-unclassified", { reason: "prompt-transport-failed" }, fault);
			this.#run = null;
			this.#cancelPendingPermissions();
			this.#notifyTurnSettled({
				kind: "fault",
				reason: "prompt-transport-failed",
				stopRequested: run.stopRequested,
			});
		}
		return classified;
	}

	/**
	 * Whether the open turn's `session/prompt` was written to the agent's input: resolves when it was, or when the turn ended
	 * first. Written is all ACP lets a client know before the answer; it does not say that the agent read it.
	 */
	promptWritten(): Promise<boolean> {
		return this.#run?.written.promise ?? Promise.resolve(false);
	}

	/**
	 * Ask the agent to cancel the open prompt turn (`session/cancel`, a notification: ACP gives no acknowledgement).
	 * Returns false when no turn is open. The turn's end is whatever `prompt()` then resolves with.
	 */
	async cancel(): Promise<boolean> {
		const run = this.#run;
		if (run === null || !run.sent || run.stopRequested) return false;
		if (this.#closed || this.#unusable || this.#sessionClosed || this.#sessionClosing) return false;
		// State first (a re-entrant cancel() from onEvent is then "already requested"), then evidence. The recorder isolates
		// observer failures, so the cleanup and the notification below always happen; a failure is reported afterwards.
		const own = { failed: false } as { failed: boolean; error?: unknown };
		run.stopRequested = true;
		const requested = this.#own(
			own,
			this.#recorder.record("control.requested", { capability: "session.cancel", action: "cancel" }),
		);
		this.#own(own, this.#recorder.derive("lifecycle.stop-requested", { runOpen: true }, requested));
		// A client must answer pending permission requests with `cancelled` once it cancels the turn.
		this.#cancelPendingPermissions();
		await this.#connection.agent.notify(acp.methods.agent.session.cancel, { sessionId: this.sessionId });
		this.#reportObserverFailure(own);
		return true;
	}

	#onUpdate(params: unknown): void {
		// After the agent was declared gone (or the stream closed, or close() began) a straggler, typically from a
		// descendant that kept stdout open, is not the agent's activity: recorded as ignored, never counted.
		if (this.#exit !== null || this.#unusable || this.#closed || this.#sessionClosed) {
			const after =
				this.#exit !== null ? "exit" : this.#unusable ? "stream-closed" : this.#closed ? "close" : "session-close";
			this.#recorder.record("harness.late-message", { method: "session/update", after });
			return;
		}
		const update = isRecord(params) ? params.update : undefined;
		if (!isRecord(params) || params.sessionId !== this.#sessionId || this.#sessionId === null) {
			this.#recorder.record("runtime.malformed-event", {
				runtimeEvent: "session/update",
				problem: "session-id-mismatch",
			});
			return;
		}
		const translated = translateAcpUpdateV0(update);
		if (translated.kind === "malformed") {
			// Recorded, never counted: malformed traffic is not update activity.
			this.#recorder.record("runtime.malformed-event", translated.payload);
			if (translated.variant === "config_option_update") this.#notifyLiveUpdate({ kind: "invalid-configuration" });
			return;
		}
		this.#updates[translated.variant] = (this.#updates[translated.variant] ?? 0) + 1;
		if (this.#run !== null) this.#run.updates[translated.variant] = (this.#run.updates[translated.variant] ?? 0) + 1;
		if (translated.kind === "delta") {
			this.#notifyLiveUpdate({
				kind: "stable",
				variant: translated.variant,
				update: structuredClone(update as Record<string, unknown>),
				runOpen: this.#run !== null,
			});
			return;
		}
		const event = this.#recorder.record(translated.eventKind, translated.payload);
		if (translated.eventKind === "runtime.unrecognized-event") {
			this.#recorder.derive("lifecycle.unrecognized-runtime-event", { runtimeEvent: translated.variant }, event);
			this.#notifyLiveUpdate({
				kind: "unrecognized",
				variant: translated.variant,
				schemaStatus: translated.payload.schemaStatus === "unstable" ? "unstable" : "unknown",
				runOpen: this.#run !== null,
			});
		} else {
			this.#notifyLiveUpdate({
				kind: "stable",
				variant: translated.variant,
				update: structuredClone(update as Record<string, unknown>),
				runOpen: this.#run !== null,
			});
		}
	}

	#notifyLiveUpdate(event: AcpLiveUpdateEventV0): void {
		try {
			this.#options.onLiveUpdate?.(event);
		} catch {
			// Live presentation is isolated from transport and durable recording.
		}
	}

	#notifyTurnSettled(outcome: AcpTurnSettlementV0): void {
		try {
			this.#options.onTurnSettled?.(outcome);
		} catch {
			// Isolated from transport and durable recording.
		}
	}

	/**
	 * The one condition under which a permission request may be approved, used before the handler is asked and again after
	 * it answered: the turn the request belongs to is still the open one, nobody asked to stop it, the attachment is up,
	 * and the session is neither closing nor closed. A request is still recorded when this is false; it is never approved.
	 */
	#canApprove(run: OpenRun | null): boolean {
		return (
			run !== null &&
			this.#run === run &&
			!run.stopRequested &&
			!this.#closed &&
			!this.#unusable &&
			this.#exit === null &&
			!this.#sessionClosing &&
			!this.#sessionClosed
		);
	}

	/** `withdrawal` aborts when the agent takes this request back (`$/cancel_request`), and when the connection ends. */
	async #onPermission(
		request: acp.RequestPermissionRequest,
		withdrawal: AbortSignal,
		requestId: RequestIdV0 | undefined,
	): Promise<acp.RequestPermissionResponse> {
		// After the agent was declared gone (or the stream closed, or close() began) a request, typically from a descendant
		// that kept stdout open, is not the agent's: no authority event is recorded for it, the handler is not consulted,
		// and nothing is approved. Same rule as a late session/update.
		if (this.#exit !== null || this.#unusable || this.#closed || this.#sessionClosed) {
			const after =
				this.#exit !== null ? "exit" : this.#unusable ? "stream-closed" : this.#closed ? "close" : "session-close";
			this.#recorder.record("harness.late-message", { method: acp.methods.client.session.requestPermission, after });
			return cancelledResponse();
		}
		// What was offered, snapshotted before any user code sees the request: bounded to ACP_MAX_PERMISSION_OPTIONS_V0
		// so an oversized option list fails closed before allocating unbounded state.
		const rawOptions = Array.isArray(request.options) ? request.options : [];
		const optionLimitExceeded = rawOptions.length > ACP_MAX_PERMISSION_OPTIONS_V0;
		const offered: ReadonlyArray<{ readonly optionId: string; readonly kind: string }> = rawOptions
			.slice(0, ACP_MAX_PERMISSION_OPTIONS_V0)
			.map((option) => ({ optionId: String(option?.optionId), kind: String(option?.kind) }));
		// Two options sharing an id cannot be told apart by the agent from the answer: nothing is selected.
		const duplicateIds =
			!optionLimitExceeded && new Set(offered.map((option) => option.optionId)).size !== offered.length;
		// The agent could not tell which of two open requests under one id an approval was for: neither is approved.
		let requestIdReused = this.#requestIds.reused(requestId);
		const pendingLimitExceeded = this.#pendingPermissions.size >= this.#maxPendingPermissions;
		const requested = this.#recorder.record("permission.requested", {
			toolCallId: opaqueIdRefV0(request.toolCall?.toolCallId) ?? null,
			optionKinds: offered.map((option) => shortText(option.kind, 32) ?? null),
			runOpen: this.#run !== null,
			sessionMatches: request.sessionId === this.#sessionId,
			...(duplicateIds ? { duplicateOptionIds: true } : {}),
			...(optionLimitExceeded ? { optionLimitExceeded: true, optionCount: rawOptions.length } : {}),
			...(pendingLimitExceeded ? { pendingLimitExceeded: true } : {}),
			...(requestIdReused ? { requestIdReused: true } : {}),
		});
		const run = this.#run;
		let response: acp.RequestPermissionResponse = cancelledResponse();
		// "handler" only when the handler's own valid answer is what is returned; a consulted handler whose answer was
		// refused, threw, or lost a race to cancel/close did not decide.
		let decidedBy: "adapter-default" | "handler" = "adapter-default";
		let handlerConsulted = false;
		const withdrawn = () =>
			withdrawal.aborted && (withdrawal.reason as { code?: unknown } | undefined)?.code === REQUEST_CANCELLED_CODE;
		let withdrawnByAgent = withdrawn();
		if (
			!this.#canApprove(run) ||
			requestIdReused ||
			duplicateIds ||
			optionLimitExceeded ||
			pendingLimitExceeded ||
			request.sessionId !== this.#sessionId
		) {
			// No open turn, a turn being cancelled, a closing attachment, an id used twice, ambiguous/excessive options, admission limit
			// saturation, or another session's id: nothing here can be approved, and the handler is not consulted.
			if (
				this.#canApprove(run) &&
				request.sessionId === this.#sessionId &&
				(pendingLimitExceeded || optionLimitExceeded)
			) {
				this.#permissionOverflowCount += 1;
				try {
					this.#options.onPermissionOverflow?.({
						reason: pendingLimitExceeded ? "pending-limit" : "option-limit",
						pendingCount: this.#pendingPermissions.size,
						limit: this.#maxPendingPermissions,
						optionCount: rawOptions.length,
					});
				} catch {}
			}
		} else if (this.#options.permissionHandler === undefined) {
			// Nobody waits for the answer to a request already withdrawn: it is cancelled, not declined.
			const reject = withdrawnByAgent ? undefined : offered.find((option) => option.kind === "reject_once");
			if (reject !== undefined) response = { outcome: { outcome: "selected", optionId: reject.optionId } };
		} else {
			handlerConsulted = true;
			const handlerAbort = new AbortController();
			let cancel!: () => void;
			const cancelled = new Promise<typeof ADAPTER_CANCEL>((resolve) => {
				cancel = () => {
					handlerAbort.abort("cancelled");
					resolve(ADAPTER_CANCEL);
				};
			});
			// The turn may well go on without this request, so `canApprove` cannot tell: nobody is waiting for the answer.
			const onWithdrawn = () => {
				if (!withdrawn()) return;
				withdrawnByAgent = true;
				handlerAbort.abort(ACP_PERMISSION_WITHDRAWN_V0);
				cancel();
			};
			const onReusedId = () => {
				requestIdReused = true;
				handlerAbort.abort(ACP_PERMISSION_ID_REUSED_V0);
				cancel();
			};
			this.#pendingPermissions.add(cancel);
			if (requestId !== undefined) this.#endOnReusedId.set(requestId, onReusedId);
			withdrawal.addEventListener("abort", onWithdrawn, { once: true });
			if (withdrawal.aborted) onWithdrawn();
			try {
				const answer = await Promise.race([
					Promise.resolve().then(() =>
						(this.#options.permissionHandler as AcpPermissionHandlerV0)(
							structuredClone(request),
							handlerAbort.signal,
						),
					),
					cancelled,
				]);
				const outcome =
					answer === ADAPTER_CANCEL || withdrawnByAgent || requestIdReused ? undefined : answer?.outcome;
				const answeredBy =
					answer !== ADAPTER_CANCEL && answer?.decidedBy === "adapter-default" ? "adapter-default" : "handler";
				// Fail closed: only an option the agent actually offered can be selected, and only while the turn the request
				// belongs to is still the open one, not being cancelled, and the attachment is still open (the agent may have
				// finished the turn without waiting for its own request).
				const stillOpen = this.#canApprove(run);
				if (stillOpen && outcome?.outcome === "cancelled") {
					// The handler's own explicit cancellation is its decision, and is attributed to it.
					decidedBy = answeredBy;
				} else if (
					stillOpen &&
					outcome?.outcome === "selected" &&
					offered.some((option) => option.optionId === outcome.optionId)
				) {
					// Rebuilt from the validated id: the handler's own object (which it may still hold) is never returned.
					response = { outcome: { outcome: "selected", optionId: outcome.optionId } };
					decidedBy = answeredBy;
				}
			} catch {
				// A handler that throws decided nothing: cancelled.
			} finally {
				withdrawal.removeEventListener("abort", onWithdrawn);
				handlerAbort.abort("settled");
				this.#pendingPermissions.delete(cancel);
				if (requestId !== undefined) this.#endOnReusedId.delete(requestId);
			}
		}
		const chosen = response.outcome.outcome === "selected" ? response.outcome.optionId : undefined;
		const selected = chosen === undefined ? undefined : offered.find((option) => option.optionId === chosen);
		this.#recorder.record(
			"permission.decided",
			{
				decidedBy,
				handlerConsulted,
				decision: selected === undefined ? "cancelled" : "selected",
				optionKind: selected === undefined ? null : (shortText(selected.kind, 32) ?? null),
				...(withdrawnByAgent ? { withdrawnByAgent: true } : {}),
				...(requestIdReused ? { requestIdReused: true } : {}),
			},
			"authority-decision",
			[requested.id],
		);
		return response;
	}

	#cancelPendingPermissions(): void {
		for (const cancel of [...this.#pendingPermissions]) cancel();
	}

	/**
	 * The ACP stream ended. If the agent process is ending too, its exit is what gets recorded. If it is not (stdout
	 * closed, the child lives on), the attachment is unusable: record the fault and end the owned group.
	 */
	async #onConnectionClosed(): Promise<void> {
		if (this.#closed) return;
		// Unusable at once, before the diagnostic wait: no prompt, cancel or approval gets through in the meantime.
		this.#unusable = true;
		this.#clearSessionOpenGate();
		this.#cancelPendingPermissions();
		try {
			this.#options.onConnectionClosed?.();
		} catch {}
		await Promise.race([this.#group.exited, delay(500)]);
		if (this.#closed || this.#exit !== null) return;
		this.#recorder.record("harness.protocol-fault", { fault: "connection-closed" });
		await this.close();
	}

	#onExit(exit: ProcessExitV0): void {
		this.#exit = exit;
		this.#clearSessionOpenGate();
		this.#cancelPendingPermissions();
		const recorded = this.#recorder.record("harness.process-exited", {
			code: exit.code,
			signal: exit.signal,
			spawnFailed: exit.spawnFailed,
			expected: this.#closed,
		});
		const run = this.#run;
		if (run === null) {
			// A process that ended before any session opened has nothing to detach from: the exit is recorded above, and no
			// lifecycle event names a session that never started.
			if (this.#sessionId === null) {
				try {
					this.#options.onProcessExit?.(exit);
				} catch {}
				return;
			}
			this.#recorder.derive(
				"lifecycle.detached",
				{
					instance: this.#recorder.instance,
					expected: this.#closed,
					exit: { code: exit.code, signal: exit.signal },
				},
				recorded,
			);
		} else {
			// The agent ended with a turn open: an interruption, with no agent-reported outcome.
			this.#recorder.derive(
				"lifecycle.interrupted",
				{
					cause: "runtime-exited",
					instance: this.#recorder.instance,
					runOpen: true,
					stopRequested: run.stopRequested,
					exit: { code: exit.code, signal: exit.signal },
				},
				recorded,
			);
			this.#run = null;
			this.#notifyTurnSettled({ kind: "interrupted", exit, stopRequested: run.stopRequested });
		}
		try {
			this.#options.onProcessExit?.(exit);
		} catch {}
	}

	/**
	 * End the attachment and the whole owned process group. Idempotent and bounded: stdin closes, the agent gets a
	 * grace period, then SIGTERM and a second grace, then the group is SIGKILLed whatever is left (release()).
	 */
	close(): Promise<ProcessExitV0> {
		this.#closing ??= (async () => {
			this.#closed = true;
			this.#clearSessionOpenGate();
			this.#cancelPendingPermissions();
			// The agent is told that its open requests were cancelled before the connection goes, if it still takes answers.
			if (this.#requestIds.anyOpen)
				await Promise.race([this.#requestIds.noneOpen(), this.#group.exited, delay(ACP_LAST_ANSWERS_MS)]);
			try {
				this.#connection.close();
			} catch {
				// Already closed.
			}
			this.#group.stdin?.end();
			if ((await Promise.race([this.#group.exited, delay(this.#closeGraceMs)])) === "timeout") {
				this.#group.signalGroup("SIGTERM");
				await Promise.race([this.#group.exited, delay(this.#closeGraceMs)]);
			}
			// Always: a command that exited by itself can leave descendants in its group.
			this.#cleanup = await this.#group.release();
			return this.#group.exited;
		})();
		return this.#closing;
	}
}
