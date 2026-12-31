// The Pi attachment service: attach Endophasia to a Pi the user installed and manages.
//
//   identify()     resolve and fingerprint the selected Pi; compare with the last observation of this attachment;
//                  record the fingerprint, the change and (when something changed) a neutral notification.
//   checkLocal()   the automatic local protocol checks and, for a tested version, the static-surface
//                  classification; skipped when current evidence already covers them (evidence.ts rules).
//   studyLive()    the live study; refuses without explicit authorization.
//   state()        the capability state current evidence supports; recorded on every derivation.
//   openSession()  run Pi in RPC mode on a persistent session and record what it does into the event store:
//                  durable entries by catch-up from the last recorded opaque cursor (deduplicated by entry id), live
//                  events as observations of one process, process exits and reconnects explicitly. Controls are
//                  offered only for capabilities the current evidence admits. Every recorded event is folded into
//                  the canonical session lifecycle (lifecycle.ts), and the lifecycle events are stored beside it.
//
// It never installs, updates, downgrades, patches or rebuilds Pi, and never edits Pi's configuration.

import { randomBytes } from "node:crypto";
import { accessSync, constants, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { EndoEventV0 } from "../../protocol/event.ts";
import {
	type EndoCapabilityEvidenceV0,
	type EndoCapabilityStateV0,
	type EndoHarnessChangeRecordV0,
	type EndoHarnessFingerprintRecordV0,
	type EndoHarnessNotificationV0,
	endoHarnessIdentityBasisNameV0,
} from "../../protocol/harness.ts";
import type { EndoInterventionKindV0 } from "../../protocol/intervention.ts";
import type { JsonValueV0 } from "../../protocol/primitives.ts";
import { type EndoRunnerAuthorityV0, endoSameRunnerAuthorityV0 } from "../../protocol/runner-authority.ts";
import type { EndoWorkbenchKindV0 } from "../../protocol/workbench.ts";
import type { EndoWorkbenchSessionInformationV0 } from "../../protocol/workbench-http.ts";
import { canonicalEndoJsonV0, sha256HexV0 } from "../../runtime/contracts/canonical-json.ts";
import type { EndoDigestKeyV0 } from "../../runtime/contracts/keyed-digest.ts";
import { createEndoArtifactStoreV0 } from "../../storage/artifacts.ts";
import { endoDigestKeyFromEnvironmentV0 } from "../../storage/digest-key.ts";
import type { EndoDurableEventStoreV0 } from "../../storage/event-store.ts";
import { readEndoAttachmentResumeV0 } from "../../storage/event-store-read.ts";
import { type EndoHarnessRegistryV0, openEndoHarnessRegistryV0 } from "../../storage/harness-registry.ts";
import {
	attachEndoEventStoreWriterV0,
	type EndoEventStoreWriterV0,
	prepareEndoEventStoreFormatV0,
} from "../../storage/store-format-write.ts";
import { EndoStoreLockedErrorV0 } from "../../storage/writer-lock.ts";
import type { ProcessCleanupV0, ProcessScopeV0 } from "../rpc-jsonl/process-group.ts";
import {
	type RpcDiagnosticV0,
	type RpcEventV0,
	RpcExitErrorV0,
	type RpcExitV0,
	RpcInputFailedErrorV0,
} from "../rpc-jsonl/rpc-connection.ts";
import { piCapabilityV0 } from "./capabilities.ts";
import {
	PI_CHECK_DEFINITIONS_V0,
	PI_SURFACE_REVIEWED_VERSIONS,
	type PiCheckRunV0,
	PiLocalChecksCancelledV0,
	piStaticSurfaceV0,
	runPiLiveStudyV0,
	runPiLocalChecksV0,
} from "./checks.ts";
import { piProjectConfigurationDigestV0, piUserConfigurationDigestV0 } from "./configuration.ts";
import {
	derivePiCapabilityStateV0,
	piChangeV0,
	piConfigurationDigestV0,
	piDependenciesV0,
	piEvidenceV0,
	piNotificationV0,
} from "./evidence.ts";
import {
	fingerprintPiRuntimeV0,
	PiFingerprintErrorV0,
	type PiFingerprintOptionsV0,
	piIdentityEnvironmentV0,
} from "./identity.ts";
import { PiNativeInputFenceV0 } from "./input-fence.ts";
import { type PiLifecycleStateV0, piLifecycleInitialStateV0, piLifecycleStepV0 } from "./lifecycle.ts";
import {
	mapAttachmentEventV0,
	mapInterventionEventV0,
	mapPiEntryV0,
	mapPiLiveEventV0,
	mapWorkbenchEventV0,
	type PiMappingContextV0,
	type PiRuntimeTextV0,
	piEntryEventIdV0,
} from "./mapping.ts";
import {
	PiRpcClientV0,
	PiRpcProtocolErrorV0,
	PiRpcRefusalV0,
	type PiSessionEntryV0,
	type PiSessionStateV0,
	parsePiMessageUsageV0,
} from "./rpc.ts";
import { PI_GUARDED_STOP_CAPABILITY_V0 } from "./run-guard.ts";
import { PI_MAPPING_VERSION } from "./version.ts";

export interface PiAttachmentOptionsV0 {
	/** The Endophasia store root (event store, artifacts, harness registry). */
	readonly root: string;
	/** The configured attachment identity. Default `pi.default`. */
	readonly attachment?: string;
	/** An explicit Pi executable; otherwise `command` (default "pi") is searched on `path` (default PATH). */
	readonly executable?: string;
	readonly command?: string;
	readonly path?: string;
	/** Where Pi runs for the operator's session, and where a relative executable resolves. Default: process.cwd(). */
	readonly cwd?: string;
	/** Pi's environment for the operator's session and the live study. Default: a copy of this process's environment. */
	readonly env?: Readonly<Record<string, string>>;
	readonly provider?: string;
	readonly model?: string;
	readonly tools?: "default" | "none" | readonly string[];
	readonly governedToolFree?: boolean;
	readonly workbenchRunGuard?: boolean;
	/** Where the attachment's persistent Pi session is stored. Default: `<root>/pi-sessions/<attachment>`. */
	readonly sessionDir?: string;
	readonly replaySessionId?: string;
	readonly now?: () => Date;
	/** Bounds on, and a test seam in, the runtime-content walk of each identification (adapters/pi/runtime-content.ts). */
	readonly runtimeContent?: PiFingerprintOptionsV0["runtimeContent"];
	readonly requestTimeoutMs?: number;
	readonly maxRpcOutputBytes?: number;
	/**
	 * The comparison-domain key tool arguments are digested under (runtime/contracts/keyed-digest.ts). Default: the key
	 * this process's environment selects (storage/digest-key.ts), created on first use; never Pi's environment.
	 */
	readonly digestKey?: EndoDigestKeyV0;
	/**
	 * "private" (default): a normal session under the installation key; a public fixture key is refused. "fixture": the
	 * fixture recorder, recording a synthetic scenario; `digestKey` must be the committed public fixture key
	 * (storage/digest-key.ts), and the installation key is refused. Keeps the two digest domains from mixing.
	 */
	readonly digestDomain?: "private" | "fixture";
	/**
	 * A new scope for each Pi of the operator's session, which runs in it with everything it starts (LIVE-PROCESS-CONTAINMENT-001,
	 * docs/live-process-containment.md; the CLI gives adapters/sandbox/containment.ts liveScopeV0). Without it, the session's
	 * processCleanup() reports `unverified`, never `confirmed`.
	 */
	readonly processScope?: () => ProcessScopeV0;
	readonly isolatedSession?: (
		onDiagnostic: (diagnostic: RpcDiagnosticV0) => void,
	) => Promise<{ client: PiRpcClientV0; initialState: Awaited<ReturnType<PiRpcClientV0["getState"]>> }>;
}

export interface PiIdentificationV0 {
	readonly fingerprint: EndoHarnessFingerprintRecordV0 | null;
	readonly change: EndoHarnessChangeRecordV0;
	readonly notification: EndoHarnessNotificationV0 | null;
}

/** The copy of this process's environment Pi gets by default: string values only. */
export function piSessionEnvironmentV0(): Record<string, string> {
	const env: Record<string, string> = {};
	for (const [key, value] of Object.entries(process.env)) if (typeof value === "string") env[key] = value;
	return env;
}

/** Thrown when a control is requested for a capability the current evidence does not admit. */
export class PiCapabilityNotAdmittedErrorV0 extends Error {
	readonly capability: string;
	constructor(capability: string, reason: string) {
		super(`${capability} is not admitted: ${reason}`);
		this.name = "PiCapabilityNotAdmittedErrorV0";
		this.capability = capability;
	}
}

export class PiControlTargetChangedErrorV0 extends Error {
	readonly reason: "runner-changed" | "run-changed";
	constructor(reason: "runner-changed" | "run-changed") {
		super(reason === "runner-changed" ? "the identified Pi runner changed" : "the observed Pi run changed");
		this.name = "PiControlTargetChangedErrorV0";
		this.reason = reason;
	}
}

export interface PiControlTargetV0 {
	readonly runner: EndoRunnerAuthorityV0;
	readonly runStartId: string | null;
	readonly idleEpoch?: string;
	readonly runEpoch?: string;
}

export class PiAttachmentV0 {
	readonly options: PiAttachmentOptionsV0;
	readonly attachment: string;
	#registry: EndoHarnessRegistryV0 | undefined;
	#fingerprint: EndoHarnessFingerprintRecordV0 | null = null;
	#identified = false;
	#identification = 0;
	#opened = false;

	constructor(options: PiAttachmentOptionsV0) {
		this.options = options;
		this.attachment = options.attachment ?? "pi.default";
	}

	get registry(): EndoHarnessRegistryV0 {
		this.#registry ??= openEndoHarnessRegistryV0(this.options.root, this.attachment);
		return this.#registry;
	}

	#now(): string {
		return (this.options.now ?? (() => new Date()))().toISOString();
	}

	#env(): Readonly<Record<string, string>> {
		return this.options.env ?? piSessionEnvironmentV0();
	}

	/** The fingerprint taken by identify() in this process, or null (not yet identified, or collection failed). */
	get fingerprint(): EndoHarnessFingerprintRecordV0 | null {
		return this.#fingerprint;
	}

	/** Take one fingerprint of the selected Pi without recording it. Throws when nothing identifies the runtime. */
	#takeFingerprint(): Promise<EndoHarnessFingerprintRecordV0> {
		return fingerprintPiRuntimeV0({
			attachment: this.attachment,
			...(this.options.executable === undefined ? {} : { executable: this.options.executable }),
			...(this.options.command === undefined ? {} : { command: this.options.command }),
			...(this.options.path === undefined ? {} : { path: this.options.path }),
			...(this.options.cwd === undefined ? {} : { cwd: this.options.cwd }),
			env:
				this.options.isolatedSession === undefined
					? { ...piIdentityEnvironmentV0(), PATH: this.#env().PATH ?? process.env.PATH ?? "" }
					: this.#env(),
			...(this.options.now === undefined ? {} : { now: this.options.now }),
			...(this.options.runtimeContent === undefined ? {} : { runtimeContent: this.options.runtimeContent }),
		});
	}

	/** Fingerprint the selected Pi, compare with the last observation, and record the result. Never throws on failure. */
	async identify(): Promise<PiIdentificationV0> {
		const identification = ++this.#identification;
		this.#fingerprint = null;
		prepareEndoEventStoreFormatV0(this.options.root);
		let current: EndoHarnessFingerprintRecordV0 | null = null;
		let failure: string | undefined;
		try {
			current = await this.#takeFingerprint();
		} catch (error) {
			failure =
				error instanceof PiFingerprintErrorV0 ? error.message : `fingerprint collection failed: ${String(error)}`;
		}
		const previous = openEndoHarnessRegistryV0(this.options.root, this.attachment, { readOnly: true }).last(
			"fingerprint",
		);
		const change = piChangeV0({
			attachment: this.attachment,
			previous,
			current,
			...(failure === undefined ? {} : { failure }),
			at: current?.observedAt ?? this.#now(),
		});
		// Every observation is its own fingerprint record, unchanged or not: evidence recorded under a reduced identity
		// applies only to the observation it was recorded against, so observations must stay distinguishable.
		if (current !== null) this.registry.appendIfMissing("fingerprint", current);
		this.registry.appendIfMissing("change", change);
		const notification = piNotificationV0(change);
		if (notification !== null) this.registry.appendIfMissing("notification", notification);
		if (identification === this.#identification) {
			this.#fingerprint = current;
			this.#identified = true;
		}
		return { fingerprint: current, change, notification };
	}

	/**
	 * The current configuration digest per check kind. Every kind includes Pi's behaviour-relevant user configuration
	 * under the environment Pi runs with; the live study adds provider and model and the fixed tool set it uses.
	 */
	#configurationDigest = (kind: "static-surface" | "local-protocol" | "live-study"): string =>
		piConfigurationDigestV0(kind, {
			piConfiguration: piUserConfigurationDigestV0(this.#env()),
			...(this.options.provider === undefined ? {} : { provider: this.options.provider }),
			...(this.options.model === undefined ? {} : { model: this.options.model }),
			tools: ["read"],
		});

	/** The path Pi is launched by: the real path the fingerprint hashed when it is executable, else the resolved path. */
	launchPath(fingerprint: EndoHarnessFingerprintRecordV0): string {
		const real = fingerprint.local.realPath;
		if (real !== null) {
			try {
				accessSync(real, constants.X_OK);
				return real;
			} catch {
				// A non-executable real path (e.g. a script run through its symlinked launcher) falls back below.
			}
		}
		return fingerprint.local.resolvedPath ?? fingerprint.local.requested;
	}

	/**
	 * Re-fingerprint after a check and compare with the fingerprint the check ran against. When the runtime changed
	 * while the check ran, the check's results describe an unknown mix of two runtimes: nothing is recorded, and the
	 * change itself is identified and recorded instead. Returns whether the runtime is still the one checked.
	 */
	async #stillSame(fingerprint: EndoHarnessFingerprintRecordV0): Promise<boolean> {
		let after: EndoHarnessFingerprintRecordV0 | null = null;
		try {
			after = await this.#takeFingerprint();
		} catch {
			after = null;
		}
		if (after !== null && after.identity.digest === fingerprint.identity.digest) return true;
		await this.identify();
		return false;
	}

	/** The capability state current evidence supports. Recorded in the registry. */
	state(): EndoCapabilityStateV0 {
		if (!this.#identified) throw new TypeError("identify() must run before the capability state is derived");
		const state = derivePiCapabilityStateV0({
			attachment: this.attachment,
			at: this.#now(),
			fingerprint: this.#fingerprint,
			fingerprints: this.registry.list("fingerprint"),
			evidence: this.registry.list("evidence"),
			definitions: PI_CHECK_DEFINITIONS_V0,
			configurationDigest: this.#configurationDigest,
		});
		this.registry.appendIfMissing("state", state);
		return state;
	}

	#record(run: PiCheckRunV0, fingerprint: EndoHarnessFingerprintRecordV0): EndoCapabilityEvidenceV0[] {
		const artifacts = createEndoArtifactStoreV0(this.options.root);
		const bytes = new TextEncoder().encode(
			// One compact record per line (JSON Lines); keys in canonical order, so equal transcripts hash equally.
			`${run.transcript.map((record) => JSON.stringify(JSON.parse(canonicalEndoJsonV0(JSON.parse(JSON.stringify(record)))))).join("\n")}\n`,
		);
		const digest = sha256HexV0(bytes);
		artifacts.put(digest, bytes);
		const recorded: EndoCapabilityEvidenceV0[] = [];
		for (const result of run.results) {
			if (result.classification === "inconclusive") continue;
			const evidence = piEvidenceV0({
				attachment: this.attachment,
				capability: result.capability,
				definition: run.definition,
				dependencies: piDependenciesV0(fingerprint, this.#configurationDigest(run.definition.kind)),
				inputs: run.inputs,
				expected: result.expected,
				observed: result.observed,
				classification: result.classification,
				evidence: [digest],
				limitations: [...result.limitations],
				at: this.#now(),
			});
			this.registry.appendIfMissing("evidence", evidence);
			recorded.push(evidence);
		}
		return recorded;
	}

	/**
	 * Run the automatic checks that current evidence does not already cover: the static-surface classification (only
	 * for a tested version) and the local protocol checks. Returns the recorded evidence and the resulting state.
	 */
	async checkLocal(options: { force?: boolean; signal?: AbortSignal } = {}): Promise<{
		ran: boolean;
		/** False when the runtime changed while the checks ran: their results were discarded. */
		recorded: boolean;
		evidence: EndoCapabilityEvidenceV0[];
		/** Results the checks could not decide (`capability: what was observed`). They are not recorded as evidence. */
		inconclusive: string[];
		state: EndoCapabilityStateV0;
	}> {
		if (!this.#identified) await this.identify();
		const fingerprint = this.#fingerprint;
		if (fingerprint === null)
			return { ran: false, recorded: false, evidence: [], inconclusive: [], state: this.state() };
		const before = this.state();
		const needs = (kind: string) =>
			before.capabilities.some((entry) => entry.status === "unverified" && entry.requires === kind);
		const runs: PiCheckRunV0[] = [];
		// The documented-surface review is evidence about one release's documentation: it applies only to a reviewed
		// release. Other releases establish the same capabilities from the live study's observations.
		const reviewed =
			fingerprint.reported.version !== null && PI_SURFACE_REVIEWED_VERSIONS.includes(fingerprint.reported.version);
		if ((options.force === true || needs("static-surface")) && reviewed) runs.push(piStaticSurfaceV0());
		if (options.force === true || needs("local-protocol")) {
			runs.push(
				...(await runPiLocalChecksV0({
					executable: this.launchPath(fingerprint),
					env: { ...this.#env(), PI_OFFLINE: "1", PI_SKIP_VERSION_CHECK: "1" },
					...(options.signal === undefined ? {} : { signal: options.signal }),
					...(this.options.requestTimeoutMs === undefined
						? {}
						: { requestTimeoutMs: this.options.requestTimeoutMs }),
				})),
			);
		}
		if (runs.length === 0)
			return { ran: false, recorded: false, evidence: [], inconclusive: [], state: this.state() };
		const inconclusive = runs.flatMap((run) =>
			run.results
				.filter((result) => result.classification === "inconclusive")
				.map((result) => `${result.capability}: ${result.observed}`),
		);
		if (!(await this.#stillSame(fingerprint))) {
			return { ran: true, recorded: false, evidence: [], inconclusive, state: this.state() };
		}
		const evidence = runs.flatMap((run) => this.#record(run, fingerprint));
		return { ran: true, recorded: true, evidence, inconclusive, state: this.state() };
	}

	/** Run the live study. `authorized` must be exactly true: it runs agent work and may cost provider usage. */
	async studyLive(options: { authorized: true; stepTimeoutMs?: number }): Promise<{
		/** False when the runtime changed while the study ran: its results were discarded. */
		recorded: boolean;
		evidence: EndoCapabilityEvidenceV0[];
		inconclusive: string[];
		state: EndoCapabilityStateV0;
	}> {
		if (options?.authorized !== true) throw new TypeError("the Pi live study needs explicit operator authorization");
		if (!this.#identified) await this.identify();
		const fingerprint = this.#fingerprint;
		if (fingerprint === null) throw new TypeError("the live study needs an identified Pi runtime");
		const run = await runPiLiveStudyV0({
			authorized: true,
			executable: this.launchPath(fingerprint),
			env: this.#env(),
			...(this.options.provider === undefined ? {} : { provider: this.options.provider }),
			...(this.options.model === undefined ? {} : { model: this.options.model }),
			...(options.stepTimeoutMs === undefined ? {} : { stepTimeoutMs: options.stepTimeoutMs }),
		});
		const inconclusive = run.results
			.filter((result) => result.classification === "inconclusive")
			.map((result) => `${result.capability}: ${result.observed}`);
		if (!(await this.#stillSame(fingerprint))) {
			return { recorded: false, evidence: [], inconclusive, state: this.state() };
		}
		const evidence = this.#record(run, fingerprint);
		return { recorded: true, evidence, inconclusive, state: this.state() };
	}

	/** Open the operator's persistent Pi session and record it. identify() runs first when it has not. */
	#failedStartCleanup: Promise<ProcessCleanupV0[]> | null = null;

	/**
	 * After openSession() threw: how each Pi process the failed start launched was cleaned up (settles once released), or null when the
	 * last start did not fail after launching one. A failed start's processes are reported like a closed session's, never assumed gone.
	 */
	failedStartCleanup(): Promise<ProcessCleanupV0[]> | null {
		return this.#failedStartCleanup;
	}

	async openSession(signal?: AbortSignal, beforeConnect?: () => Promise<void>): Promise<PiSessionAttachmentV0> {
		this.#failedStartCleanup = null;
		if (signal?.aborted) throw new Error("Pi session startup cancelled");
		const writer = attachPiWriter(this.options.root, this.attachment);
		let session: PiSessionAttachmentV0;
		try {
			const before = this.#identification;
			await beforeConnect?.();
			if (!this.#identified || (this.#opened && before === this.#identification)) await this.identify();
			if (signal?.aborted) throw new Error("Pi session startup cancelled");
			const fingerprint = this.#fingerprint;
			if (fingerprint === null) throw new TypeError("the Pi runtime could not be identified; no session is opened");
			session = new PiSessionAttachmentV0(this, fingerprint, this.state(), writer);
			this.#opened = true;
		} catch (error) {
			writer.close();
			// F-02: local checks abandoned before the session's Pi was started; how the check's Pi was ended is reported like a failed start.
			if (error instanceof PiLocalChecksCancelledV0 && error.cleanup.length > 0)
				this.#failedStartCleanup = Promise.resolve([...error.cleanup]);
			throw error;
		}
		let stopping: Promise<void> | null = null;
		const abort = () => {
			stopping ??= session.terminate();
			void stopping.catch(() => {}); // The startup owner awaits and propagates cleanup failure below.
		};
		signal?.addEventListener("abort", abort, { once: true });
		try {
			if (signal?.aborted) abort();
			await session.connect();
			if (signal?.aborted) throw new Error("Pi session startup cancelled");
		} catch (error) {
			// What the failed start left is reported like any session's (LIVE-PROCESS-CONTAINMENT-001; Codex, #133): kept for the caller.
			this.#failedStartCleanup = session.processCleanup();
			try {
				stopping ??= session.terminate();
				await stopping;
			} catch (cleanupError) {
				throw new AggregateError([error, cleanupError], "Pi startup failed and owned session cleanup failed");
			}
			if (signal?.aborted) throw new Error("Pi session startup cancelled");
			throw error;
		} finally {
			signal?.removeEventListener("abort", abort);
		}
		return session;
	}

	/** @internal */
	sessionConfig(): { sessionDir: string; sessionId: string } {
		const directory = join(this.options.root, "harness", this.attachment);
		const file = join(directory, "pi-session.json");
		if (existsSync(file)) {
			const parsed = JSON.parse(readFileSync(file, "utf8")) as { sessionDir?: unknown; sessionId?: unknown };
			if (typeof parsed.sessionDir === "string" && typeof parsed.sessionId === "string") {
				if (this.options.replaySessionId !== undefined && parsed.sessionId !== this.options.replaySessionId)
					throw new TypeError("replay destination is bound to another Pi session");
				return { sessionDir: parsed.sessionDir, sessionId: parsed.sessionId };
			}
			throw new TypeError(`${file} is not a valid Pi session configuration`);
		}
		const config = {
			sessionDir: this.options.sessionDir ?? join(this.options.root, "pi-sessions", this.attachment),
			sessionId:
				this.options.replaySessionId ??
				`endo-${this.attachment.replace(/[^A-Za-z0-9]/g, "-")}-${randomBytes(6).toString("hex")}`,
		};
		mkdirSync(directory, { recursive: true });
		writeFileSync(`${file}.tmp`, `${JSON.stringify(config, null, 2)}\n`);
		renameSync(`${file}.tmp`, file);
		return config;
	}

	/** @internal */
	launchEnv(): Readonly<Record<string, string>> {
		return this.#env();
	}

	#digestKey: EndoDigestKeyV0 | null = null;

	/** @internal The comparison-domain key, resolved once per attachment and checked against the digest domain. */
	digestKey(): EndoDigestKeyV0 {
		if (this.#digestKey !== null) return this.#digestKey;
		const fixture = this.options.digestDomain === "fixture";
		if (fixture && this.options.digestKey === undefined)
			throw new TypeError("a fixture recording needs a committed public fixture key (digestKey); none was given");
		const key = this.options.digestKey ?? endoDigestKeyFromEnvironmentV0();
		if (!fixture && key.public)
			throw new TypeError(
				`refusing to record a normal session under the public fixture key ${key.keyId}: its digests offer no secrecy`,
			);
		if (fixture && !key.public)
			throw new TypeError(
				`refusing to record a fixture under the installation key ${key.keyId}: fixtures are committed, so they use the public fixture key`,
			);
		this.#digestKey = key;
		return key;
	}

	/** @internal Re-identify for a reconnect: the recorded identification and the capability state it supports. */
	async reidentify(): Promise<{ fingerprint: EndoHarnessFingerprintRecordV0 | null; state: EndoCapabilityStateV0 }> {
		const { fingerprint } = await this.identify();
		return { fingerprint, state: this.state() };
	}
}

/** What the session attachment has done so far; for the CLI and tests. */
export interface PiSessionCountersV0 {
	ingested: number;
	duplicatesSkipped: number;
	deltasDropped: number;
	protocolFaults: number;
	reconnects: number;
	/** Lifecycle events derived from recorded events (lifecycle.ts). */
	lifecycleDerived: number;
	/** Lifecycle events re-derived on open because a crash kept them from being stored. */
	lifecycleRepaired: number;
	/** Runtime failure texts that could not be written to the side store (their digests are still recorded). */
	runtimeTextsNotKept: number;
}

/** The directory under the store root that keeps runtime-written failure texts, outside canonical evidence. */
export const PI_RUNTIME_TEXT_DIRECTORY_V0 = "runtime-text";

/** Thrown when another live session attachment already writes the same store root. */
export class PiStoreLockedErrorV0 extends EndoStoreLockedErrorV0 {
	constructor(path: string, holder: string, recoveryHint: string | null = null) {
		super(path, holder, recoveryHint);
		this.name = "PiStoreLockedErrorV0";
	}
}

function attachPiWriter(root: string, attachment: string): EndoEventStoreWriterV0 {
	try {
		return attachEndoEventStoreWriterV0(root, attachment);
	} catch (error) {
		if (error instanceof EndoStoreLockedErrorV0) {
			throw new PiStoreLockedErrorV0(error.path, error.holder, error.recoveryHint);
		}
		throw error;
	}
}

/** One recorded Pi session: a persistent Pi session id that survives process restarts. */
/** How long a read that failed on Pi's closed input waits for Pi's exit to be reported before the failure stands. */
const EXIT_AFTER_INPUT_FAILURE_MS = 2000;

/**
 * Whether a failed read failed only because Pi ended: it exited before answering, or its input failed (EPIPE) and its exit
 * follows within a short bound. A process that closed its input but keeps running is not "ended": that failure stands.
 */
async function exitedMeanwhile(client: PiRpcClientV0, error: unknown): Promise<boolean> {
	if (error instanceof RpcExitErrorV0) return true;
	if (!(error instanceof RpcInputFailedErrorV0)) return false;
	let timer: ReturnType<typeof setTimeout> | undefined;
	const exited = await Promise.race([
		client.connection.exited.then(() => true),
		new Promise<false>((resolve) => {
			timer = setTimeout(() => resolve(false), EXIT_AFTER_INPUT_FAILURE_MS);
		}),
	]);
	clearTimeout(timer);
	return exited;
}

const sessionDisplay = (value: unknown, limit: number): string | null =>
	typeof value === "string" && value.length <= limit && /^[^\p{C}\p{Zl}\p{Zp}]+$/u.test(value) && value.trim()
		? value
		: null;

export class PiSessionAttachmentV0 {
	readonly owner: PiAttachmentV0;
	readonly store: EndoDurableEventStoreV0;
	#fingerprint: EndoHarnessFingerprintRecordV0;
	#capabilityState: EndoCapabilityStateV0;
	readonly #writer: EndoEventStoreWriterV0;
	readonly counters: PiSessionCountersV0 = {
		ingested: 0,
		duplicatesSkipped: 0,
		deltasDropped: 0,
		protocolFaults: 0,
		reconnects: 0,
		lifecycleDerived: 0,
		lifecycleRepaired: 0,
		runtimeTextsNotKept: 0,
	};
	readonly #producer: string;
	#lifecycle: PiLifecycleStateV0;
	#storeOpenRecorded = false;
	readonly #seen = new Set<string>();
	/** Per Pi session id: the last recorded entry id (the catch-up cursor) and the last recorded leaf id. */
	readonly #cursor = new Map<string, string>();
	readonly #leaf = new Map<string, string | null>();
	#sequence = 0;
	#client: PiRpcClientV0 | null = null;
	#readyClient: PiRpcClientV0 | null = null;
	#observedState: EndoWorkbenchSessionInformationV0["configuration"]["piState"] = null;
	#lastMessageUsage: EndoWorkbenchSessionInformationV0["resources"]["lastMessage"] = null;
	#promptWrites = 0;
	#runTransitions = 0;
	#promptPending: PiRpcClientV0 | null = null;
	/**
	 * What stops an accepted steer or queue of one run from reaching a later, unrelated run: no prompt opens a run while input accepted
	 * earlier on this attachment may still be pending in Pi's own queues (input-fence.ts). Attachment-local; consulted at a prompt's
	 * boundary only, never across an inference and never on Pi's settle.
	 */
	readonly #input = new PiNativeInputFenceV0(
		{
			clearQueue: async () => {
				const client = this.#client;
				if (client === null) throw new TypeError("Pi is not running; reconnect first");
				this.#attachmentEvent("control.requested", { capability: "steering.clear-queue", action: "clear_queue" });
				try {
					return await client.clearQueue();
				} catch (error) {
					this.#attachmentEvent("control.refused", {
						capability: "steering.clear-queue",
						action: "clear_queue",
						reason: "failed",
					});
					throw error;
				}
			},
			pending: async () => {
				const client = this.#client;
				if (client === null) throw new TypeError("Pi is not running; reconnect first");
				return (await client.getState()).pendingMessageCount;
			},
		},
		(event) => {
			// Counts only: a queued message is user content, and it never enters a record.
			if (event.kind === "cleared")
				this.#attachmentEvent("control.accepted", {
					capability: "steering.clear-queue",
					action: "clear_queue",
					disposition: `cleared:${event.steering}:${event.followUp}`,
				});
			else
				this.#attachmentEvent("control.unknown", {
					capability: "steering.clear-queue",
					action: "clear_queue",
					reason: "native-input-unverified",
				});
		},
	);
	#starting: Promise<void> | null = null;
	// Retain shutdown ownership after the leader exits: its stdout and owned descendants may still be draining.
	#ownedClient: PiRpcClientV0 | null = null;
	#context: PiMappingContextV0 | null = null;
	#piSessionId: string | null = null;
	#work: Promise<void> = Promise.resolve();
	#closed = false;
	#closing: Promise<void> | null = null;
	#storeClosed = false;
	#outputLimitExceeded = false;
	#lastExit: RpcExitV0 | null = null;
	/** One per Pi process this session started, settled when that process's group (and scope) was released. */
	readonly #cleanups: Promise<ProcessCleanupV0>[] = [];
	readonly #exitWaiters = new Set<() => void>();

	constructor(
		owner: PiAttachmentV0,
		fingerprint: EndoHarnessFingerprintRecordV0,
		state: EndoCapabilityStateV0,
		writer: EndoEventStoreWriterV0 = attachPiWriter(owner.options.root, owner.attachment),
	) {
		this.owner = owner;
		this.#fingerprint = fingerprint;
		this.#capabilityState = state;
		this.#writer = writer;
		this.store = writer.store;
		this.#producer = `pi-rpc-adapter:${owner.attachment}`;
		this.#lifecycle = piLifecycleInitialStateV0(owner.attachment);
		// Rebuild the dedupe set, the cursors, the producer sequence and the lifecycle state from what the store already
		// holds. A lifecycle event the fold implies but the store lacks (the process died between storing a recorded
		// event and storing what it implies) is stored now: its id is deterministic, so this never duplicates one.
		const missing: EndoEventV0[] = [];
		const seed = readEndoAttachmentResumeV0(
			owner.options.root,
			writer,
			(event) => event.producer === this.#producer || event.producer === `pi-lifecycle:${owner.attachment}`,
		);
		for (const event of [...seed.legacy, ...seed.own]) {
			this.#index(event);
			const step = piLifecycleStepV0(this.#lifecycle, event);
			this.#lifecycle = step.state;
			missing.push(...step.events);
		}
		for (const id of seed.legacySeenIds) this.#seen.add(id);
		// A sealed store refuses every write; the attachment's first write reports that, as before.
		if (!this.store.recovery().sealed) {
			for (const event of missing) {
				if (this.#seen.has(event.id)) continue;
				this.#store(event);
				this.counters.lifecycleRepaired += 1;
			}
		}
	}

	#index(event: EndoEventV0): void {
		this.#seen.add(event.id);
		if (event.producer === this.#producer) this.#sequence = Math.max(this.#sequence, event.sequence);
		const payload = event.payload as Record<string, unknown>;
		const source = payload?.source as { sessionId?: unknown; entryId?: unknown } | undefined;
		if (
			event.kind === "session.entry-observed" &&
			typeof source?.sessionId === "string" &&
			typeof source.entryId === "string"
		) {
			this.#cursor.set(source.sessionId, source.entryId);
		}
		if (event.kind === "session.leaf-observed" && typeof payload.piSessionId === "string") {
			this.#leaf.set(payload.piSessionId, typeof payload.leafId === "string" ? payload.leafId : null);
		}
	}

	get piSessionId(): string | null {
		return this.#piSessionId;
	}

	/** Sticky even after process shutdown: discarded stdout prevents a complete observation. */
	get outputLimitExceeded(): boolean {
		return this.#outputLimitExceeded;
	}

	/** Cumulative RPC stdout bytes observed from this owned process. */
	get outputBytes(): number {
		return this.#ownedClient?.connection.outputBytes ?? 0;
	}

	/** Live state used for a governed startup check before dispatch. */
	async rpcState() {
		const client = this.#client;
		if (client === null) throw new TypeError("Pi is not running");
		const state = await client.getState();
		if (this.#client === client && this.#piSessionId === state.sessionId) this.#observeState(state);
		return state;
	}

	get sessionInformation(): EndoWorkbenchSessionInformationV0 {
		return {
			configuration: { piState: this.live ? (this.#observedState ?? null) : null },
			resources: { lastMessage: this.live ? (this.#lastMessageUsage ?? null) : null },
		};
	}

	#observeState(state: PiSessionStateV0): void {
		const at = (this.owner.options.now?.() ?? new Date()).getTime();
		this.#observedState = {
			reportedAtMs: at,
			modelId: sessionDisplay(state.model?.id, 128),
			displayName: sessionDisplay(state.model?.name, 128),
			effort: sessionDisplay(state.thinkingLevel, 32),
			effortReportedAtMs: at,
		};
	}

	/** The fingerprint of the runtime the current (or last) process was launched from. */
	get fingerprint(): EndoHarnessFingerprintRecordV0 {
		return this.#fingerprint;
	}

	/** The capability state controls are gated on; re-derived whenever the runtime is re-identified. */
	get capabilityState(): EndoCapabilityStateV0 {
		return this.#capabilityState;
	}

	/** Whether a run is open, by the recorded lifecycle (agent_start seen, its end not yet). */
	get runActive(): boolean {
		return this.#lifecycle.run !== null;
	}

	get runStartId(): string | null {
		return this.#lifecycle.run?.observedStartId ?? null;
	}

	get promptIdleEpoch(): string | null {
		return this.live && !this.runActive && this.#promptPending !== this.#client
			? `${this.#lifecycle.emitted}:${this.#promptWrites}`
			: null;
	}

	get runEpoch(): string | null {
		return this.live ? `${this.#runTransitions}:${this.#promptWrites}` : null;
	}

	get exactWorkbenchInterrupt(): boolean {
		return this.live && this.#client?.runGuard?.ready === true;
	}

	/** True when the native input fence could not verify Pi's queues empty and refuses new runs until a new Pi process starts. */
	get nativeInputBlocked(): boolean {
		return this.#input.blocked !== null;
	}

	get guardedRunTarget(): string | null {
		return this.exactWorkbenchInterrupt && this.runStartId !== null ? (this.#client?.runGuard?.target ?? null) : null;
	}

	get controlRunner(): EndoRunnerAuthorityV0 | null {
		const instanceId = this.connectionInstance;
		if (
			!this.live ||
			this.#closing !== null ||
			this.#readyClient !== this.#client ||
			instanceId === null ||
			this.#fingerprint !== this.owner.fingerprint ||
			this.#capabilityState.fingerprintId !== this.#fingerprint.id
		)
			return null;
		return { instanceId, fingerprintId: this.#fingerprint.id };
	}

	/** Whether this attachment is open and its Pi process is running: something can receive a control. */
	get live(): boolean {
		return !this.#closed && this.#client !== null && this.#client.connection.state === "running";
	}

	/** Whether current evidence admits a control capability, and if not, why (the same rule controls are gated on). */
	admission(capability: string): { admitted: true } | { admitted: false; reason: string } {
		try {
			this.#admit(capability);
			return { admitted: true };
		} catch (error) {
			return { admitted: false, reason: (error as Error).message };
		}
	}

	/** Record that a control message was refused before it reached any intervention (unknown type, malformed). */
	recordControlRefusal(type: string, reason: string): void {
		this.#attachmentEvent("control.message-refused", { type: type.slice(0, 64), reason: reason.slice(0, 500) });
	}

	/**
	 * Record an intervention step (protocol/intervention.ts) in this session's store. Returns the stored event. The
	 * payload is validated by its kind; the event carries the step's source class and the ids it derives from.
	 */
	recordIntervention(
		kind: EndoInterventionKindV0,
		payload: Record<string, JsonValueV0>,
		derivedFrom: readonly string[] = [],
	): EndoEventV0 {
		if (this.#context === null || this.#storeClosed) throw new TypeError("the session attachment is not recording");
		const event = mapInterventionEventV0(this.#context, kind, payload, derivedFrom);
		this.#ingest(event);
		return event;
	}

	/**
	 * Record a workbench prompt-chain step (protocol/workbench.ts) in this session's store. Returns the stored event. The payload is
	 * validated by its kind; the prompt text is never part of it.
	 */
	recordWorkbench(
		kind: EndoWorkbenchKindV0,
		payload: Record<string, JsonValueV0>,
		derivedFrom: readonly string[] = [],
	): EndoEventV0 {
		if (this.#context === null || this.#storeClosed) throw new TypeError("the session attachment is not recording");
		const event = mapWorkbenchEventV0(this.#context, kind, payload, derivedFrom);
		this.#ingest(event);
		return event;
	}

	/**
	 * An in-process observer of every live runtime event, before it is mapped. It is how a private, memory-only view (the workbench
	 * transcript) sees text that canonical evidence withholds. It must not write anywhere; a failure in it is swallowed so it can never
	 * change what is recorded.
	 */
	onLiveEvent: ((event: RpcEventV0) => void) | null = null;

	/** Optional in-process observer notified only after an unattended Pi extension dialog cancellation write succeeds. */
	onExtensionDialogCancelled: ((event: { id: string; method: string; instanceId: string }) => void) | null = null;

	/** The current Pi process id, while one runs. */
	get pid(): number | undefined {
		return this.#client?.connection.pid;
	}

	/** The connection state of the current process, or "disconnected". */
	get connection(): string {
		return this.#client === null ? "disconnected" : this.#client.connection.state;
	}

	/** The current process-connection instance identifier (rotates on every connect/reconnect), or null. */
	get connectionInstance(): string | null {
		return this.#context?.instance ?? null;
	}

	#store(event: EndoEventV0): void {
		const stored = this.store.ingest(event);
		this.#index(stored);
		this.counters.ingested += 1;
	}

	#ingest(event: EndoEventV0): void {
		if (this.#storeClosed) return;
		if (this.#seen.has(event.id)) {
			this.counters.duplicatesSkipped += 1;
			return;
		}
		this.#store(event);
		const step = piLifecycleStepV0(this.#lifecycle, event);
		if (this.#lifecycle.run?.observedStartId !== step.state.run?.observedStartId) this.#runTransitions += 1;
		this.#lifecycle = step.state;
		for (const derived of step.events) {
			if (this.#seen.has(derived.id)) continue;
			this.#store(derived);
			this.counters.lifecycleDerived += 1;
		}
	}

	#attachmentEvent(kind: string, payload: Record<string, JsonValueV0>): void {
		if (this.#context === null || this.#storeClosed) return;
		this.#ingest(mapAttachmentEventV0(this.#context, kind, payload));
	}

	/** Start (or re-identify and restart) Pi on the attachment's persistent session and catch up. */
	connect(): Promise<void> {
		if (this.#closed || this.#closing !== null)
			return Promise.reject(new TypeError("the session attachment is closed"));
		if (this.#starting !== null) return this.#starting;
		if (this.live) return Promise.resolve();
		this.#starting = (this.#context === null ? this.#connect() : this.#reconnect()).finally(() => {
			this.#starting = null;
		});
		return this.#starting;
	}

	async #connect(): Promise<void> {
		if (this.#closed || this.#closing !== null) throw new TypeError("the session attachment is closed");
		const options = this.owner.options;
		const persistent = options.isolatedSession === undefined ? this.owner.sessionConfig() : null;
		if (persistent !== null) mkdirSync(persistent.sessionDir, { recursive: true });
		// Events and diagnostics are accepted only from the process this attachment currently owns: a superseded
		// process may still flush buffered records after a reconnect, and those belong to no current instance.
		let owned: PiRpcClientV0 | null = null;
		const instance = randomBytes(8).toString("hex");
		const onDiagnostic = (diagnostic: RpcDiagnosticV0) => {
			if (owned !== null && this.#context?.instance === instance) this.#diagnostic(diagnostic);
		};
		const opened = options.isolatedSession === undefined ? null : await options.isolatedSession(onDiagnostic);
		const client =
			opened?.client ??
			new PiRpcClientV0({
				executable: this.owner.launchPath(this.#fingerprint),
				cwd: options.cwd ?? process.cwd(),
				env: this.owner.launchEnv(),
				session: { kind: "persistent", ...persistent! },
				...(options.provider === undefined ? {} : { provider: options.provider }),
				...(options.model === undefined ? {} : { model: options.model }),
				...(options.tools === undefined ? {} : { tools: options.tools }),
				...(options.governedToolFree === undefined ? {} : { governedToolFree: options.governedToolFree }),
				...(options.governedToolFree === true ? { offline: true } : {}),
				...(options.workbenchRunGuard === true && this.#fingerprint.reported.version === "1.7.0"
					? { guardedWorkbenchStop: true }
					: {}),
				...(options.requestTimeoutMs === undefined ? {} : { requestTimeoutMs: options.requestTimeoutMs }),
				...(options.maxRpcOutputBytes === undefined ? {} : { maxOutputBytes: options.maxRpcOutputBytes }),
				...(options.processScope === undefined ? {} : { scope: options.processScope() }),
				onDiagnostic,
			});
		this.#cleanups.push(client.connection.cleanup());
		if (this.#closed) {
			await client.close();
			throw new TypeError("the session attachment is closed");
		}
		owned = client;
		let live = 0;
		const self = this;
		const context: PiMappingContextV0 = {
			attachment: this.owner.attachment,
			get piSessionId() {
				return self.#piSessionId;
			},
			instance,
			producer: this.#producer,
			nextSequence: () => {
				this.#sequence += 1;
				return this.#sequence;
			},
			nextLive: () => {
				live += 1;
				return live;
			},
			now: () => (options.now ?? (() => new Date()))().toISOString(),
			digestKey: this.owner.digestKey(),
		};
		this.#client = client;
		this.#ownedClient = client;
		this.#context = context;
		this.#observedState = null;
		this.#lastMessageUsage = null;
		this.#input.reset();
		client.subscribe((event) => {
			if (this.#client === client) this.#onEvent(event);
		});
		void client.connection.exited.then((exit) => this.#onExit(client, exit));
		let state: Awaited<ReturnType<PiRpcClientV0["getState"]>>;
		try {
			state = opened?.initialState ?? (await client.getState());
		} catch (error) {
			await client.close();
			this.#client = null;
			throw error;
		}
		this.#piSessionId = state.sessionId;
		this.#observeState(state);
		if (!this.#storeOpenRecorded) {
			// How this attachment's open found the store (storage/log.ts): what a torn tail lost is evidence for the
			// interruption the lifecycle records when the previous observation ended without recording an exit.
			this.#storeOpenRecorded = true;
			const recovery = this.store.recovery();
			this.#attachmentEvent("harness.store-opened", {
				recovery: {
					truncated: recovery.truncated,
					recovered: recovery.recovered,
					discarded:
						recovery.discarded === null
							? null
							: { bytes: recovery.discarded.bytes, sha256: recovery.discarded.sha256 },
					sealed: recovery.sealed,
				},
				lifecycleRepaired: this.counters.lifecycleRepaired,
			});
		}
		this.#attachmentEvent("harness.attached", {
			fingerprintId: this.#fingerprint.id,
			identityDigest: this.#fingerprint.identity.digest,
			// The basis the digest was computed under: digests on different bases are not comparable.
			identityBasis: endoHarnessIdentityBasisNameV0(this.#fingerprint),
			version: this.#fingerprint.reported.version,
			mapping: PI_MAPPING_VERSION,
			// The digest domain tool-argument digests are made in: the key's id and label, never the key.
			digestKey: { keyId: this.owner.digestKey().keyId, domain: this.owner.digestKey().domain },
			// Evidence never covers project configuration (checks run in scratch directories); it is recorded here.
			userConfigurationDigest: piUserConfigurationDigestV0(this.owner.launchEnv()),
			projectConfigurationDigest:
				opened === null ? piProjectConfigurationDigestV0(options.cwd ?? process.cwd()) : null,
			instance,
			piSessionId: state.sessionId,
			requestedSessionId: persistent?.sessionId ?? null,
			args: [...client.args],
		});
		if (persistent !== null && state.sessionId !== persistent.sessionId) {
			this.#attachmentEvent("harness.session-mismatch", {
				requestedSessionId: persistent.sessionId,
				piSessionId: state.sessionId,
			});
		}
		await this.catchUp();
		if (this.#client === client) this.#readyClient = client;
	}

	/**
	 * Restart Pi after its process ended, then catch up from the last recorded cursor. The runtime is identified again
	 * first: if it changed while disconnected, the change is recorded, the capability state is re-derived (so controls
	 * admitted for the old runtime are not offered for the new one), and observation continues on the new runtime. An
	 * unidentifiable runtime is not launched.
	 */
	reconnect(): Promise<void> {
		return this.connect();
	}

	async #reconnect(): Promise<void> {
		this.counters.reconnects += 1;
		this.#client = null;
		const { fingerprint, state } = await this.owner.reidentify();
		if (fingerprint === null) {
			this.#capabilityState = state;
			throw new TypeError("the Pi runtime could not be identified; not reconnecting");
		}
		if (fingerprint.identity.digest !== this.#fingerprint.identity.digest) {
			this.#attachmentEvent("harness.runtime-changed", {
				previousFingerprintId: this.#fingerprint.id,
				currentFingerprintId: fingerprint.id,
				previousIdentityBasis: endoHarnessIdentityBasisNameV0(this.#fingerprint),
				currentIdentityBasis: endoHarnessIdentityBasisNameV0(fingerprint),
				previousVersion: this.#fingerprint.reported.version,
				currentVersion: fingerprint.reported.version,
			});
		}
		this.#fingerprint = fingerprint;
		this.#capabilityState = state;
		await this.#connect();
	}

	/**
	 * How every Pi process this session started was cleaned up, in start order, once each was released. A Pi's exit is not its cleanup:
	 * only a `confirmed` scope says nothing it started is still running (LIVE-PROCESS-CONTAINMENT-001). Call after close() or
	 * terminate(); before that, it waits for them.
	 */
	processCleanup(): Promise<ProcessCleanupV0[]> {
		return Promise.all(this.#cleanups);
	}

	/** Resolves when the current Pi process has exited (immediately if it already has). */
	exited(): Promise<RpcExitV0 | null> {
		if (
			this.#client === null ||
			this.#client.connection.state === "exited" ||
			this.#client.connection.state === "terminated"
		)
			return Promise.resolve(this.#lastExit);
		return new Promise((resolve) => this.#exitWaiters.add(() => resolve(this.#lastExit)));
	}

	#onExit(client: PiRpcClientV0, exit: RpcExitV0): void {
		if (this.#client !== client) return;
		this.#lastExit = exit;
		this.#attachmentEvent("harness.process-exited", {
			code: exit.code,
			signal: exit.signal,
			spawnFailed: exit.spawnFailed,
			expected: this.#closed,
		});
		this.#client = null;
		// A new process has its own empty queues: nothing the ended one held carries over, and nothing it left uncertain can be
		// established from a process that is gone.
		this.#input.reset();
		for (const resolve of [...this.#exitWaiters]) resolve();
		this.#exitWaiters.clear();
	}

	#diagnostic(diagnostic: RpcDiagnosticV0): void {
		if (diagnostic.kind === "output-limit-exceeded") {
			this.#outputLimitExceeded = true;
			this.#attachmentEvent("harness.output-limit-exceeded", { bytes: diagnostic.bytes });
			return;
		}
		if (diagnostic.kind !== "protocol-fault") return;
		this.counters.protocolFaults += 1;
		this.#attachmentEvent("harness.protocol-fault", { fault: diagnostic.fault });
	}

	#onEvent(event: RpcEventV0): void {
		const context = this.#context;
		if (context === null) return;
		if (event.type === "thinking_level_changed" && this.#observedState != null) {
			this.#observedState = {
				...this.#observedState,
				effort: sessionDisplay(event.record.level, 32),
				effortReportedAtMs: (this.owner.options.now?.() ?? new Date()).getTime(),
			};
		}
		if (event.type === "message_end") {
			const message = event.record.message;
			if (message !== null && typeof message === "object" && !Array.isArray(message)) {
				const msg = message as Record<string, unknown>;
				if (msg.role === "assistant") {
					const usage = parsePiMessageUsageV0(msg);
					this.#lastMessageUsage =
						usage === null ? null : { usage, reportedAtMs: (this.owner.options.now?.() ?? new Date()).getTime() };
				}
			}
		}
		try {
			this.onLiveEvent?.(event);
		} catch {
			// an observer never changes what is recorded
		}
		if (event.type === "extension_ui_request") this.#answerDialog(event);
		const mapped = mapPiLiveEventV0(context, event.type, event.record);
		if (mapped.kind === "delta") {
			this.counters.deltasDropped += 1;
			return;
		}
		if (mapped.kind === "entry") {
			if (this.#piSessionId !== null) this.#ingestEntries([mapped.entry]);
			return;
		}
		// A failure's own text is kept beside the store, outside canonical evidence: the event carries only its digest.
		for (const runtimeText of mapped.runtimeTexts) this.#keepRuntimeText(runtimeText);
		this.#ingest(mapped.event);
		if (event.type === "agent_start" || event.type === "agent_settled") this.#promptPending = null;
		// Durable entries are written by Pi as a run proceeds; they are read back at run and compaction boundaries.
		if (event.type === "agent_settled" || event.type === "turn_end" || event.type === "compaction_end") {
			void this.catchUp().catch(() => {});
		}
	}

	/**
	 * Keep a runtime-written failure text at `<root>/runtime-text/artifacts/<sha256>` (content-addressed, verified on
	 * read). It is not part of the event log, its record digests or any fixture; a failure to keep it is counted, and
	 * the event still records the digest.
	 */
	#keepRuntimeText(runtimeText: PiRuntimeTextV0): void {
		try {
			createEndoArtifactStoreV0(join(this.owner.options.root, PI_RUNTIME_TEXT_DIRECTORY_V0)).put(
				runtimeText.sha256,
				Buffer.from(runtimeText.text, "utf8"),
			);
		} catch {
			this.counters.runtimeTextsNotKept += 1;
		}
	}

	/** Pi blocks on select/confirm/input/editor dialogs until answered; with no operator UI they are cancelled. */
	#answerDialog(event: RpcEventV0): void {
		const { id, method } = event.record;
		if (typeof id !== "string" || !["select", "confirm", "input", "editor"].includes(String(method))) return;
		const instanceId = this.#context?.instance ?? null;
		const methodName = String(method);
		void this.#client?.connection.answerExtensionUi(id, { cancelled: true }).then(
			() => {
				this.#attachmentEvent("extension.dialog-cancelled", { method: methodName });
				if (instanceId !== null) {
					try {
						this.onExtensionDialogCancelled?.({ id, method: methodName, instanceId });
					} catch {
						// an observer never changes what is recorded
					}
				}
			},
			() => {},
		);
	}

	#ingestEntries(entries: readonly PiSessionEntryV0[]): number {
		const context = this.#context;
		if (context === null || this.#piSessionId === null) return 0;
		let added = 0;
		for (const entry of entries) {
			if (this.#seen.has(piEntryEventIdV0(this.#piSessionId, entry.id))) {
				this.counters.duplicatesSkipped += 1;
				continue;
			}
			this.#ingest(mapPiEntryV0(context, entry));
			added += 1;
		}
		return added;
	}

	/**
	 * Read the entries after the last recorded cursor and record them. An unknown cursor (Pi refuses it: the session
	 * file was replaced or rewritten) falls back to a full read, deduplicated by entry id. Serialized.
	 */
	catchUp(): Promise<void> {
		const run = async (): Promise<void> => {
			const client = this.#client;
			const piSessionId = this.#piSessionId;
			if (client === null || piSessionId === null || client.connection.state !== "running") return;
			const cursor = this.#cursor.get(piSessionId);
			let mode: "full" | "since" | "full-after-refusal" = cursor === undefined ? "full" : "since";
			let page: Awaited<ReturnType<PiRpcClientV0["getEntries"]>>;
			try {
				page = await client.getEntries(cursor);
			} catch (error) {
				if (error instanceof PiRpcRefusalV0 && cursor !== undefined) {
					mode = "full-after-refusal";
					page = await client.getEntries();
				} else if (error instanceof PiRpcProtocolErrorV0) {
					this.counters.protocolFaults += 1;
					this.#attachmentEvent("harness.protocol-fault", { fault: "malformed-entries" });
					return;
				} else if (await exitedMeanwhile(client, error)) {
					// Pi ended while this read was being sent: the same as finding it already gone (above). Which the controller
					// notices first, its exit or its closed input (EPIPE), is scheduling, and must not change what is recorded.
					return;
				} else throw error;
			}
			const added = this.#ingestEntries(page.entries);
			if (mode !== "since" || added > 0) {
				this.#attachmentEvent("harness.catch-up", {
					mode,
					piSessionId,
					received: page.entries.length,
					added,
				});
			}
			if (this.#leaf.get(piSessionId) !== page.leafId) {
				this.#attachmentEvent("session.leaf-observed", { piSessionId, leafId: page.leafId });
			}
		};
		const next = this.#work.then(run, run);
		this.#work = next.catch(() => {});
		return next;
	}

	#admit(capability: string): void {
		if (capability === PI_GUARDED_STOP_CAPABILITY_V0) {
			if (!this.exactWorkbenchInterrupt) throw new PiCapabilityNotAdmittedErrorV0(capability, "no native run guard");
			return;
		}
		const entry = this.#capabilityState.capabilities.find((candidate) => candidate.capability === capability);
		if (entry === undefined || (entry.status !== "admitted" && entry.status !== "admitted-partial")) {
			throw new PiCapabilityNotAdmittedErrorV0(capability, entry?.reason ?? "unknown capability");
		}
		if (!piCapabilityV0(capability).control) throw new PiCapabilityNotAdmittedErrorV0(capability, "not a control");
	}

	#requireControlTarget(client: PiRpcClientV0, target: PiControlTargetV0 | undefined): void {
		if (target === undefined) return;
		if (client !== this.#client || !endoSameRunnerAuthorityV0(target.runner, this.controlRunner))
			throw new PiControlTargetChangedErrorV0("runner-changed");
		if (target.runStartId !== this.runStartId) throw new PiControlTargetChangedErrorV0("run-changed");
		if (
			(target.idleEpoch !== undefined && target.idleEpoch !== this.promptIdleEpoch) ||
			(target.runEpoch !== undefined && target.runEpoch !== this.runEpoch)
		)
			throw new PiControlTargetChangedErrorV0("run-changed");
	}

	async #control<T>(
		capability: string,
		action: string,
		run: (client: PiRpcClientV0) => Promise<T>,
		target?: PiControlTargetV0,
	): Promise<T> {
		this.#admit(capability);
		const client = this.#client;
		if (client === null) throw new TypeError("Pi is not running; reconnect first");
		this.#requireControlTarget(client, target);
		this.#attachmentEvent("control.requested", { capability, action });
		try {
			this.#requireControlTarget(client, target);
			const value = await run(client);
			// Acceptance only: whatever effect follows is recorded from Pi's later events and entries, not inferred here.
			this.#attachmentEvent("control.accepted", {
				capability,
				action,
				...(typeof value === "string" ? { disposition: value } : {}),
			});
			return value;
		} catch (error) {
			const unknown =
				(action === "abort" || action === "guarded-abort") &&
				!(error instanceof PiRpcRefusalV0 || error instanceof PiControlTargetChangedErrorV0);
			this.#attachmentEvent(unknown ? "control.unknown" : "control.refused", {
				capability,
				action,
				reason: error instanceof PiRpcRefusalV0 ? "refused" : "failed",
			});
			throw error;
		}
	}

	/**
	 * Establish the native input fence before a prompt is bound or recorded as dispatched.
	 * With no run open, nothing accepted for an earlier run may still be waiting in Pi's queues, or this run would receive it:
	 * the fence establishes that first, or refuses and opens no run. While a run is open the queued input is that run's own,
	 * so nothing is cleared here.
	 */
	async preparePrompt(target?: PiControlTargetV0): Promise<void> {
		const client = this.#client;
		if (client === null) throw new TypeError("Pi is not running; reconnect first");
		this.#requireControlTarget(client, target);
		if (!this.runActive) {
			try {
				await this.#input.beforeRun();
			} catch (error) {
				this.#attachmentEvent("control.refused", {
					capability: "session.prompt",
					action: "prompt",
					reason: "failed",
				});
				throw error;
			}
			if (this.#client !== client) throw new TypeError("Pi is not running; reconnect first");
		}
		this.#requireControlTarget(client, target);
	}

	/** Send a prompt. This starts agent work; it is the operator's explicit action, not a capability check. */
	async prompt(message: string, target?: PiControlTargetV0): Promise<string> {
		await this.preparePrompt(target);
		const client = this.#client;
		if (client === null) throw new TypeError("Pi is not running; reconnect first");
		this.#requireControlTarget(client, target);
		this.#attachmentEvent("control.requested", { capability: "session.prompt", action: "prompt" });
		this.#requireControlTarget(client, target);
		this.#promptWrites += 1;
		this.#promptPending = client;
		let disposition: string;
		try {
			disposition = await client.prompt(message);
		} catch (error) {
			if (error instanceof PiRpcRefusalV0 && this.#promptPending === client) this.#promptPending = null;
			throw error;
		}
		if (disposition === "handled" && this.#promptPending === client) this.#promptPending = null;
		this.#attachmentEvent("control.accepted", { capability: "session.prompt", action: "prompt", disposition });
		return disposition;
	}

	/**
	 * A steer or queue the gate or Pi answered with a refusal before anything was accepted queued nothing: the fence does not have to
	 * account for it. Anything else (a protocol fault, a reply that never came, a closed input) leaves the message's fate unknown.
	 */
	#nothingQueued(error: unknown): boolean {
		return (
			error instanceof PiControlTargetChangedErrorV0 ||
			error instanceof PiCapabilityNotAdmittedErrorV0 ||
			error instanceof PiRpcRefusalV0
		);
	}

	steer(message: string, target?: PiControlTargetV0): Promise<string> {
		return this.#input.send(
			"steering.steer",
			() => this.#control("steering.steer", "steer", (client) => client.steer(message), target),
			(error) => this.#nothingQueued(error),
		);
	}

	followUp(message: string, target?: PiControlTargetV0): Promise<string> {
		return this.#input.send(
			"steering.follow-up",
			() => this.#control("steering.follow-up", "follow_up", (client) => client.followUp(message), target),
			(error) => this.#nothingQueued(error),
		);
	}

	/** Untargeted: Pi aborts whatever is current (steering.stop is at most PARTIAL for this reason). */
	stop(target?: PiControlTargetV0): Promise<void> {
		return this.#control("steering.stop", "abort", (client) => client.abort(), target);
	}

	stopGuarded(target: PiControlTargetV0, expectedTarget: string): Promise<void> {
		if (this.guardedRunTarget !== expectedTarget || target.runStartId === null)
			return Promise.reject(new Error("Cannot establish the exact native Pi run"));
		return this.#control(
			PI_GUARDED_STOP_CAPABILITY_V0,
			"guarded-abort",
			(client) => client.runGuard!.stop(expectedTarget),
			target,
		);
	}

	setModel(provider: string, modelId: string) {
		return this.#control("control.model", "set_model", (client) => client.setModel(provider, modelId));
	}

	setThinkingLevel(level: string): Promise<void> {
		return this.#control("control.thinking", "set_thinking_level", (client) => client.setThinkingLevel(level));
	}

	/** Wait until Pi reports agent_settled (or the timeout), then catch up. */
	async waitForSettled(timeoutMs: number, signal?: AbortSignal): Promise<boolean> {
		const client = this.#client;
		if (client === null) return false;
		const settled = await new Promise<boolean>((resolve) => {
			let finished = false;
			const finish = (value: boolean) => {
				if (finished) return;
				finished = true;
				clearTimeout(timer);
				stop();
				signal?.removeEventListener("abort", aborted);
				resolve(value);
			};
			const aborted = () => finish(false);
			const timer = setTimeout(() => finish(false), timeoutMs);
			const stop = client.subscribe((event) => {
				if (event.type === "agent_settled") finish(true);
			});
			signal?.addEventListener("abort", aborted, { once: true });
			if (signal?.aborted) aborted();
		});
		if (settled) await this.catchUp();
		return settled;
	}

	/**
	 * Catch up once more, end Pi's input (orderly shutdown) and close the store. When `giveUp` aborts while Pi has not answered that
	 * last read, Pi is stopped instead of waited for; once it has answered, the shutdown takes its usual course.
	 */
	close(giveUp?: AbortSignal): Promise<void> {
		this.#closing ??= this.#close(false, giveUp);
		return this.#closing;
	}

	/** Stop the owned process now, including during an ordinary close blocked on a final RPC read. */
	terminate(): Promise<void> {
		this.#closed = true;
		const stopped = this.#ownedClient?.terminate() ?? Promise.resolve();
		this.#closing ??= this.#close(true);
		return Promise.all([stopped, this.#closing]).then(() => {});
	}

	async #close(skipCatchUp: boolean, giveUp?: AbortSignal): Promise<void> {
		if (!skipCatchUp) {
			// This end is ours, so it is recorded as expected. Whether Pi could be stopped is waited for, and reported, by the close below.
			const stop = () => {
				this.#closed = true;
				void this.#ownedClient?.terminate().catch(() => {});
			};
			giveUp?.addEventListener("abort", stop, { once: true });
			try {
				await this.catchUp();
			} catch {
				// A failing final read is recorded by the exit event; closing proceeds.
			} finally {
				giveUp?.removeEventListener("abort", stop);
			}
		}
		this.#closed = true;
		const client = this.#ownedClient;
		try {
			if (client !== null) {
				await client.close();
				await this.#work;
			}
		} finally {
			this.#storeClosed = true;
			this.#writer.close();
		}
	}
}
