/**
 * Deterministic verification and conformance suite for `DEVELOP-ACP-LIVE-001` (Native ACP v1 Live Attachment).
 *
 * Covers:
 * - Reusable `runDevelopAdapterConformanceSuiteV0` directly against production `AcpDevelopAdapterV0` (`mode: "production"`).
 * - ACP-L01: Explicit launch, ACP v1 negotiation, honest reduced fingerprint confidence, fail-closed handshake rejections.
 * - ACP-L02: Idle prompt, streaming assistant text, runtime-provided thoughts (`reasoning-summary`), tool activity,
 *            plan updates, context usage, honest unsupported content placeholders, terminal settlement.
 * - ACP-L03: Multiple sequential prompt turns within the same native session and same OS process PID.
 * - ACP-L04: Everyday-first standing authority vs Strict per-prompt terminal confirmation; cross-harness authority isolation.
 * - ACP-L05: Async admission-window and concurrency barriers (stale idle generation, concurrent admission, revocation,
 *            instance rotation during prep, no implicit queuing while active).
 * - ACP-L06: Native `session/request_permission` handling (`allow_once`, `reject_once`, `cancel`, persistent option
 *            withholding, empty/duplicate option IDs, missing handler, Everyday non-auto-approval, no browser route).
 * - ACP-L07: Terminal-only cancellation (`requestTerminalCancel`), cancel vs normal completion race, prompt timeout
 *            uncertainty blocking (no automatic retry), transport loss, bounded process-group teardown.
 * - ACP-L10: Evidence integrity, source attribution, capability standing, privacy boundary (zero raw private text in
 *            durable event store), and neutral DEVELOP presentation (`presentLiveAcp` / `presentLiveWorkbenchSession`).
 * - ACP-L11: Memory-only transcript cleared on disconnect/detach/dispose; stale grants rejected; recording stays readable.
 * - ACP-L12: Malformed frames, unknown update variants, foreign-session update rejection, excessive stdout line guard,
 *            unexpected child exit.
 */

import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { AcpLiveControllerV0 } from "../adapters/acp/controller.ts";
import {
	ACP_LIVE_CONTROL_PATH_V0,
	AcpDevelopAdapterV0,
	type AcpNativePermissionHandlerV0,
} from "../adapters/acp/develop-adapter.ts";
import { fingerprintAcpRuntimeV0 } from "../adapters/acp/identity.ts";
import {
	AcpLiveTranscriptV0,
	LIVE_TRANSCRIPT_MAX_ITEMS_V0,
	LIVE_TRANSCRIPT_SCHEMA_V3,
} from "../adapters/acp/live-transcript.ts";
import { buildAcpNativePermissionDecisionV0 } from "../adapters/acp/native-permissions.ts";
import { AcpWorkbenchBrokerV0 } from "../adapters/acp/workbench.ts";
import { buildAcpChildEnvV0, formatAcpStartupBannerV0 } from "../cli/acp.ts";
import { endoDevelopSessionProblemV0 } from "../protocol/develop-session.ts";
import type { EndoEventV0 } from "../protocol/event.ts";
import { ENDO_WORKBENCH_SESSION_INFORMATION_QUERY_V0 } from "../protocol/workbench-http.ts";
import { readEndoEventStoreV0 } from "../storage/event-store-read.ts";
import { openEndoHarnessRegistryV0 } from "../storage/harness-registry.ts";
import { attachEndoEventStoreWriterV0, initEndoEventStoreV0 } from "../storage/store-format-write.ts";
import { runsOf } from "../studio-ui/src/model/course.ts";
import {
	presentLiveAcp,
	presentLiveWorkbenchSession,
	presentPairedSessionInformation,
} from "../studio-ui/src/model/develop-session.ts";
import { initialWorkbench, reduceWorkbench } from "../studio-ui/src/model/workbench.ts";
import { readWorkbenchStatus, readWorkbenchTranscript } from "../studio-ui/src/model/workbench-wire.ts";
import { buildOperatorProofV0, runDevelopAdapterConformanceSuiteV0 } from "./helpers/develop-adapter-conformance.ts";
import { readEventLogBytesV0 } from "./helpers/event-log-bytes.ts";
import { recordedPayloads } from "./helpers/recorded-payloads.ts";

const CLI = fileURLToPath(new URL("../cli/index.ts", import.meta.url));
const FAKE_ACP_AGENT = fileURLToPath(new URL("./fixtures/fake-acp-agent.ts", import.meta.url));

const tempDirs: string[] = [];
const cleanups: (() => Promise<void> | void)[] = [];

function makeTempDir(prefix = "endo-acp-live-"): string {
	const dir = mkdtempSync(join(tmpdir(), prefix));
	tempDirs.push(dir);
	return dir;
}

afterEach(async () => {
	while (cleanups.length > 0) {
		await cleanups.pop()!();
	}
	while (tempDirs.length > 0) {
		rmSync(tempDirs.pop()!, { recursive: true, force: true });
	}
});

function fakeAcpEnv(extra: Record<string, string> = {}): Record<string, string> {
	return {
		PATH: process.env.PATH ?? "",
		HOME: process.env.HOME ?? "",
		...extra,
	};
}

function brokerReq(
	broker: AcpWorkbenchBrokerV0,
	method: "GET" | "POST",
	route: readonly string[],
	options: {
		query?: string;
		grant?: string | null;
		body?: unknown;
		target?: string;
		promptTarget?: string;
	} = {},
) {
	return broker.handle({
		method,
		route: [...route],
		query: options.query ?? "",
		grant: options.grant ?? null,
		body: options.body ?? null,
		...(options.target === undefined ? {} : { target: options.target }),
		...(options.promptTarget === undefined ? {} : { promptTarget: options.promptTarget }),
	});
}

function createAdapterFixture(
	options: {
		mode?: string;
		attachmentId?: string;
		extraEnv?: Record<string, string>;
		onNativePermissionRequest?: AcpNativePermissionHandlerV0;
		promptTimeoutMs?: number;
		requestTimeoutMs?: number;
		maxLineBytes?: number;
		now?: () => number;
		staleEvidenceReason?: () => string | null;
		fingerprintRuntime?: typeof fingerprintAcpRuntimeV0;
	} = {},
) {
	const root = makeTempDir("endo-acp-store-");
	const projectScope = makeTempDir("endo-acp-ws-");
	const outFile = join(makeTempDir("endo-acp-out-"), "agent.jsonl");
	initEndoEventStoreV0(root);
	const attachmentId = options.attachmentId ?? "acp.test";
	const adapter = new AcpDevelopAdapterV0({
		root,
		attachmentId,
		projectScope,
		command: process.execPath,
		args: [FAKE_ACP_AGENT],
		env: fakeAcpEnv({
			FAKE_ACP_MODE: options.mode ?? "live-multi",
			FAKE_ACP_CONFIG: "1",
			FAKE_ACP_OUT: outFile,
			...(options.extraEnv ?? {}),
		}),
		...(options.onNativePermissionRequest === undefined
			? {}
			: { onNativePermissionRequest: options.onNativePermissionRequest }),
		...(options.promptTimeoutMs === undefined ? {} : { promptTimeoutMs: options.promptTimeoutMs }),
		...(options.requestTimeoutMs === undefined ? {} : { requestTimeoutMs: options.requestTimeoutMs }),
		...(options.maxLineBytes === undefined ? {} : { maxLineBytes: options.maxLineBytes }),
		...(options.now === undefined ? {} : { now: options.now }),
		...(options.staleEvidenceReason === undefined ? {} : { staleEvidenceReason: options.staleEvidenceReason }),
		...(options.fingerprintRuntime === undefined ? {} : { fingerprintRuntime: options.fingerprintRuntime }),
	});
	const readNotes = (): Record<string, unknown>[] =>
		existsSync(outFile)
			? readFileSync(outFile, "utf8")
					.trim()
					.split("\n")
					.filter(Boolean)
					.map((line) => JSON.parse(line) as Record<string, unknown>)
			: [];
	return { root, projectScope, attachmentId, outFile, adapter, readNotes };
}

async function pollUntil<T>(fn: () => T | Promise<T>, predicate: (value: T) => boolean, timeoutMs = 8_000): Promise<T> {
	const deadline = Date.now() + timeoutMs;
	let last: T;
	for (;;) {
		last = await fn();
		if (predicate(last)) return last;
		if (Date.now() >= deadline) {
			throw new Error(`pollUntil timed out after ${timeoutMs}ms; last=${JSON.stringify(last)}`);
		}
		await new Promise((r) => setTimeout(r, 20));
	}
}

async function waitForIdle(adapter: AcpDevelopAdapterV0, timeoutMs = 8_000): Promise<void> {
	await pollUntil(
		() => !adapter.runActive,
		(idle) => idle,
		timeoutMs,
	);
}

function eventPayloadString(ev: EndoEventV0, key: string): string | null {
	if (typeof ev.payload !== "object" || ev.payload === null || Array.isArray(ev.payload)) return null;
	const value = (ev.payload as Record<string, unknown>)[key];
	return typeof value === "string" ? value : null;
}

// ---------------------------------------------------------------------------------------------------------------
// 1. Reusable operational adapter conformance suite against production AcpDevelopAdapterV0 (`mode: "production"`)
// ---------------------------------------------------------------------------------------------------------------

runDevelopAdapterConformanceSuiteV0({
	name: "AcpDevelopAdapterV0 (production adapter + deterministic fake ACP v1 agent)",
	mode: "production",
	dispatchAnswer: "sent",
	async createReady() {
		const nowMs = Date.parse("2026-12-06T12:00:00.000Z");
		const fx = createAdapterFixture({
			mode: "live-multi",
			now: () => nowMs,
		});
		await fx.adapter.open();
		return {
			adapter: fx.adapter,
			nowMs: () => nowMs,
			authorize(request, overrides) {
				return buildOperatorProofV0({ adapter: fx.adapter, request, nowMs, overrides });
			},
			rotateInstance() {
				return fx.adapter.rotateInstance();
			},
			disconnect(reason?: string) {
				fx.adapter.markDisconnected(reason ?? "simulated disconnect");
			},
			invalidateEvidence(reason: string) {
				fx.adapter.invalidateEvidence(reason);
			},
			injectObservation(obs) {
				fx.adapter.injectGuardedObservation(obs);
			},
			async cleanup() {
				await fx.adapter.close();
			},
		};
	},
});

// ---------------------------------------------------------------------------------------------------------------
// ACP-L01: Launch, ACP v1 protocol negotiation, reduced fingerprint, fail-closed handshakes
// ---------------------------------------------------------------------------------------------------------------

describe("ACP-L01 — Launch, protocol negotiation, and fail-closed handshakes", () => {
	it("negotiates ACP v1, records reduced-confidence fingerprint and capability evidence, and preserves explicit env", async () => {
		const fx = createAdapterFixture({ mode: "live-multi" });
		cleanups.push(() => fx.adapter.close().then(() => {}));
		const opened = await fx.adapter.open();

		expect(opened.initialize.protocolVersion).toBe(1);
		expect(opened.sessionId).toBe("fake-session-1");
		expect(opened.fingerprint.identity.confidence).toBe("reduced");
		const d = fx.adapter.describe();
		expect(d.harness.family).toBe("acp");
		expect(d.session.source).toBe("acp-live");
		expect(d.controlPath).toBe(ACP_LIVE_CONTROL_PATH_V0);
		expect(d.everydayAuthority).toEqual({ controlPath: ACP_LIVE_CONTROL_PATH_V0, source: "acp-live" });
		expect(d.operations.prompt.capability.standing).toBe("admitted");
		expect(d.operations.prompt.delivery).toBe("idle-only");
		expect(d.operations.steer.capability.standing).toBe("unsupported");
		expect(d.operations.queue.capability.standing).toBe("unsupported");
		expect(d.operations.stop.capability.standing).toBe("unavailable");
		expect(d.operations.resume.capability.standing).toBe("unsupported");

		// Explicit env boundary: no leaked unrelated variables.
		const notes = fx.readNotes();
		expect(notes.some((n) => n.leakProbe === null)).toBe(true);
		const childEnv = buildAcpChildEnvV0(["CUSTOM_VAR"], {
			PATH: "/usr/bin",
			HOME: "/tmp/h",
			CUSTOM_VAR: "ok",
			SECRET_KEY: "must-not-pass",
		});
		expect(childEnv).toEqual({ PATH: "/usr/bin", HOME: "/tmp/h", CUSTOM_VAR: "ok" });

		// Registry recorded fingerprint and capability state.
		const reg = openEndoHarnessRegistryV0(fx.root, fx.attachmentId, { readOnly: true });
		expect(reg.list("fingerprint").length).toBeGreaterThanOrEqual(1);
		expect(reg.last("state")?.capabilities.find((c) => c.capability === "acp.session.prompt")?.status).toBe(
			"admitted",
		);
	});

	it("fails closed when agent negotiates unsupported protocolVersion 2, omits sessionId, or refuses session/new", async () => {
		for (const mode of ["version-2", "init-missing-session-id", "new-refuse", "exit-after-init"]) {
			const fx = createAdapterFixture({ mode, requestTimeoutMs: 5_000 });
			cleanups.push(() => fx.adapter.close().then(() => {}));
			await expect(fx.adapter.open()).rejects.toThrow();
			expect(fx.adapter.snapshot().connection.state).toBe("disconnected");
		}
	});
});

// ---------------------------------------------------------------------------------------------------------------
// ACP-L02 & ACP-L03: Streaming observation, thoughts, tools, plan, usage, and sequential turns on same PID/session
// ---------------------------------------------------------------------------------------------------------------

describe("ACP-L02 & ACP-L03 — Streaming observation, unsupported content, and sequential turns", () => {
	it("streams assistant text, runtime-provided thoughts, correlated tools, plan, usage, and supports multiple sequential turns on the same session and PID", async () => {
		const fx = createAdapterFixture({ mode: "live-multi" });
		const broker = new AcpWorkbenchBrokerV0({
			adapter: fx.adapter,
			control: { mode: "everyday", workspaceRoot: fx.projectScope },
			approver: async () => ({ approved: true, mechanism: "terminal-phrase" }),
		});
		cleanups.push(async () => {
			await broker.dispose();
			await fx.adapter.close();
		});

		await fx.adapter.open();
		const generation = broker.observation.observe();
		expect(generation).not.toBeNull();
		expect(broker.observation.capture(generation!, 1)).toEqual({
			sequence: 1,
			lifecycle: "idle",
			transitionAgeMs: null,
		});
		const issued = broker.issuePairingCode({ control: true });
		const paired = await brokerReq(broker, "POST", ["pair"], { body: { code: issued.code } });
		expect(paired.status).toBe(200);
		const grant = (paired.body as { grant: string }).grant;

		// Run 3 sequential prompt turns on the same ACP session.
		for (const [idx, msg] of [
			[1, "First turn prompt"],
			[2, "Second turn prompt"],
			[3, "Third turn prompt"],
		] as const) {
			const epochBefore = fx.adapter.promptIdleEpoch;
			const pt = await brokerReq(broker, "GET", ["prompt", "target"], { grant });
			const promptTarget = (pt.body as { idleGeneration: string }).idleGeneration;
			const target = (pt.body as { target: string }).target;

			const res = await brokerReq(broker, "POST", ["prompt", "propose"], {
				grant,
				target,
				promptTarget,
				body: { message: msg, nonce: `seq_turn_nonce_0000${idx}` },
			});
			expect(res.status).toBe(202);
			const proposalId = (res.body as { proposalId: string }).proposalId;

			const finalCmd = await pollUntil(
				async () =>
					(await brokerReq(broker, "GET", ["prompt", proposalId], { grant })).body as {
						state: string;
						authorizedBy: string | null;
					},
				(v) => v.state === "answered" || v.state === "refused",
			);
			expect(finalCmd.state).toBe("answered");
			expect(finalCmd.authorizedBy).toBe("session-grant");
			await waitForIdle(fx.adapter);
			expect(fx.adapter.promptIdleEpoch).toBeGreaterThan(epochBefore ?? -1);
		}

		// Verify all 3 turns ran in the SAME process PID and SAME native sessionId.
		const turns = fx.readNotes().filter((n) => typeof n.liveTurn === "number");
		expect(turns).toHaveLength(3);
		expect(new Set(turns.map((t) => t.pid)).size).toBe(1);
		expect(new Set(turns.map((t) => t.sessionId))).toEqual(new Set(["fake-session-1"]));

		// Verify validated wire status and transcript shapes.
		const stRes = await brokerReq(broker, "GET", ["status"], { grant });
		const st = readWorkbenchStatus(stRes.body, true);
		expect(st).not.toBeNull();
		expect(st?.harness).toBe("acp");
		expect(st?.acp?.protocolVersion).toBe(1);
		expect(st?.acp?.agentName).toBe("fake-acp-agent");
		expect(st?.acp?.model).toBe("m1");
		expect(st?.acp?.currentModeId).toBe("code");
		expect(st?.acp?.contextUsage).toEqual({ used: 3600, size: 128000, cost: { amount: 0.06, currency: "USD" } });
		expect(st?.acp?.plan).toEqual({ total: 2, pending: 0, inProgress: 1, completed: 1 });
		expect(st?.offers.steer.offered).toBe(false);
		expect(st?.offers.queue.offered).toBe(false);
		expect(st?.offers.stop.offered).toBe(false);
		expect(st).not.toHaveProperty("sessionInformation");
		const query = ENDO_WORKBENCH_SESSION_INFORMATION_QUERY_V0;
		const unpaired = await brokerReq(broker, "GET", ["status"], { query });
		expect(unpaired.body).not.toHaveProperty("sessionInformation");
		const privateStatus = await brokerReq(broker, "GET", ["status"], { query, grant });
		expect(readWorkbenchStatus(privateStatus.body, true)?.sessionInformation).toMatchObject({
			configuration: {
				native: {
					coverage: "partial",
					optionCount: 3,
					options: [
						{ category: "model", currentValue: "m1", choices: ["m1", "m2"] },
						{ category: "thought_level", currentValue: "low", choices: ["low", "high"] },
						{ type: "boolean", currentValue: false },
					],
				},
			},
			authority: { promptAdmitted: true },
			resources: { contextReportedAtMs: expect.any(Number) },
		});
		expect(JSON.stringify(privateStatus.body)).not.toContain("SECRET-OPTION-NAME");

		const txRes = await brokerReq(broker, "GET", ["transcript"], { query: "after=0", grant });
		const tx = readWorkbenchTranscript(txRes.body);
		expect(tx).not.toBeNull();
		const assistantMsgs = tx!.items.filter((i) => i.kind === "message" && i.role === "assistant");
		expect(assistantMsgs).toHaveLength(3);
		// Thought chunks are explicitly labelled `reasoning-summary` (runtime-provided).
		const reasoningParts = assistantMsgs.flatMap((m) =>
			m.kind === "message" ? m.parts.filter((p) => p.kind === "reasoning") : [],
		);
		expect(reasoningParts).toHaveLength(3);
		expect(reasoningParts.every((p) => p.kind === "reasoning" && p.provenance === "reasoning-summary")).toBe(true);
		// Correlated tool calls appear with `source: "acp-live"`.
		const toolItems = tx!.items.filter((i) => i.kind === "tool");
		expect(toolItems.length).toBeGreaterThanOrEqual(6);
		expect(toolItems.every((t) => t.kind === "tool" && t.source === "acp-live")).toBe(true);
	});

	it("renders unsupported content blocks as honest bounded placeholders", async () => {
		const fx = createAdapterFixture({ mode: "unsupported-content" });
		const broker = new AcpWorkbenchBrokerV0({
			adapter: fx.adapter,
			control: { mode: "everyday", workspaceRoot: fx.projectScope },
			approver: async () => ({ approved: true, mechanism: "terminal-phrase" }),
		});
		cleanups.push(async () => {
			await broker.dispose();
			await fx.adapter.close();
		});
		await fx.adapter.open();
		const issued = broker.issuePairingCode({ control: true });
		const paired = await brokerReq(broker, "POST", ["pair"], { body: { code: issued.code } });
		const grant = (paired.body as { grant: string }).grant;
		const out = await broker.controller.requestPrompt("check unsupported blocks");
		expect(out.status).toBe("sent");
		await waitForIdle(fx.adapter);
		const tx = readWorkbenchTranscript(
			(await brokerReq(broker, "GET", ["transcript"], { query: "after=0", grant })).body,
		);
		expect(tx).not.toBeNull();
		const serialized = JSON.stringify(tx!.items);
		expect(serialized).toContain("[unsupported content: image]");
		expect(serialized).toContain("[unsupported content: resource_link]");
	});
});

// ---------------------------------------------------------------------------------------------------------------
// ACP-L04: Everyday vs Strict authority, cross-harness isolation, explicit refusal of unsupported routes
// ---------------------------------------------------------------------------------------------------------------

describe("ACP-L04 — Everyday vs Strict authority and cross-harness isolation", () => {
	it("enforces Strict terminal confirmation and refuses unsupported steer/queue/stop/attempt/native-permission routes", async () => {
		const fx = createAdapterFixture({ mode: "live-multi" });
		let terminalCalls = 0;
		const broker = new AcpWorkbenchBrokerV0({
			adapter: fx.adapter,
			control: { mode: "strict", workspaceRoot: fx.projectScope },
			approver: async () => {
				terminalCalls += 1;
				return { approved: true, mechanism: "terminal-phrase" };
			},
		});
		cleanups.push(async () => {
			await broker.dispose();
			await fx.adapter.close();
		});
		await fx.adapter.open();

		// Strict mode refuses granting standing session authority.
		const issued = broker.issuePairingCode({ control: true });
		expect(issued.authority).toBeNull();
		const paired = await brokerReq(broker, "POST", ["pair"], { body: { code: issued.code } });
		const grant = (paired.body as { grant: string }).grant;

		// Prompt must ask the terminal approver.
		const res = await brokerReq(broker, "POST", ["prompt", "propose"], {
			grant,
			body: { message: "Strict mode prompt", nonce: "strict_nonce_00001" },
		});
		expect(res.status).toBe(202);
		const proposalId = (res.body as { proposalId: string }).proposalId;
		const done = await pollUntil(
			async () =>
				(await brokerReq(broker, "GET", ["prompt", proposalId], { grant })).body as {
					state: string;
					authorizedBy: string | null;
				},
			(v) => v.state === "answered",
		);
		expect(done.authorizedBy).toBe("terminal");
		expect(terminalCalls).toBe(1);
		await waitForIdle(fx.adapter);

		// Unsupported routes fail closed explicitly.
		for (const [route, body] of [
			[["intervention", "propose"], { operation: "steer", message: "x", nonce: "nonce_steer_0000001" }],
			[["interrupt", "request"], { targetTurnId: "t1", nonce: "nonce_stop_00000001" }],
			[["attempt", "propose"], { attemptId: "endo.attempt.00000000000000000000000000000000" }],
		] as const) {
			const r = await brokerReq(broker, "POST", route, { grant, body });
			expect(r.status).toBe(409);
			expect(r.body).toMatchObject({ error: "not-offered" });
		}
		// No browser route to approve native ACP permissions exists.
		const permRoute = await brokerReq(broker, "POST", ["native-permission", "decide"], {
			grant,
			body: { decision: "accept" },
		});
		expect(permRoute.status).toBe(404);

		// Cross-harness authority proof (e.g. Pi or Codex controlPath/source) is rejected by ACP adapter.
		const req = { kind: "prompt" as const, message: "forged" };
		const piForged = buildOperatorProofV0({
			adapter: fx.adapter,
			request: req,
			nowMs: Date.now(),
			overrides: { controlPath: "pi-workbench-broker", source: "pi-live" },
		});
		expect(fx.adapter.admitOperation(req, piForged, { mode: "production" })).toMatchObject({
			admitted: false,
		});
		const codexForged = buildOperatorProofV0({
			adapter: fx.adapter,
			request: req,
			nowMs: Date.now(),
			overrides: { controlPath: "codex-live-controller", source: "codex-live" },
		});
		expect(fx.adapter.admitOperation(req, codexForged, { mode: "production" })).toMatchObject({
			admitted: false,
		});
	});
});

// ---------------------------------------------------------------------------------------------------------------
// ACP-L05: Async admission-window and concurrency barriers
// ---------------------------------------------------------------------------------------------------------------

describe("ACP-L05 — Async admission-window, stale idle generation, revocation, and concurrency barriers", () => {
	it("rejects stale idleGeneration, concurrent active prompts, revoked authority, and instance replacement during prep", async () => {
		const triggerDir = makeTempDir("endo-acp-trig-");
		const triggerFile = join(triggerDir, "release");
		const fx = createAdapterFixture({
			mode: "live-hold",
			extraEnv: { FAKE_ACP_TRIGGER_FILE: triggerFile },
		});
		const broker = new AcpWorkbenchBrokerV0({
			adapter: fx.adapter,
			control: { mode: "everyday", workspaceRoot: fx.projectScope },
			approver: async () => ({ approved: true, mechanism: "terminal-phrase" }),
		});
		cleanups.push(async () => {
			writeFileSync(triggerFile, "1");
			await broker.dispose();
			await fx.adapter.close();
		});
		await fx.adapter.open();

		const issued = broker.issuePairingCode({ control: true });
		const paired = await brokerReq(broker, "POST", ["pair"], { body: { code: issued.code } });
		const grant = (paired.body as { grant: string }).grant;
		const pt1 = (await brokerReq(broker, "GET", ["prompt", "target"], { grant })).body as {
			target: string;
			idleGeneration: string;
		};

		// 1. Start first prompt (holds active until triggerFile exists).
		const p1 = await brokerReq(broker, "POST", ["prompt", "propose"], {
			grant,
			target: pt1.target,
			promptTarget: pt1.idleGeneration,
			body: { message: "Hold turn 1", nonce: "hold_nonce_00000001" },
		});
		expect(p1.status).toBe(202);
		await pollUntil(
			() => fx.readNotes().some((n) => n.liveHoldStarted === 1),
			(v) => v,
		);

		// 2. While active: a second prompt is rejected (idle-only, no implicit queuing).
		const p2 = await brokerReq(broker, "POST", ["prompt", "propose"], {
			grant,
			target: pt1.target,
			promptTarget: pt1.idleGeneration,
			body: { message: "Must not queue", nonce: "hold_nonce_00000002" },
		});
		expect(p2.status).toBe(409);

		// Release turn 1 and wait for settlement.
		writeFileSync(triggerFile, "1");
		await waitForIdle(fx.adapter);

		// 3. Reusing the OLD idleGeneration from before turn 1 must fail closed as stale-prompt-target!
		const pStale = await brokerReq(broker, "POST", ["prompt", "propose"], {
			grant,
			target: pt1.target,
			promptTarget: pt1.idleGeneration,
			body: { message: "Stale generation", nonce: "hold_nonce_00000003" },
		});
		expect(pStale.status).toBe(409);
		expect(pStale.body).toMatchObject({ error: "stale-prompt-target" });

		// 4. Revoke authority before dispatch -> controller refuses cleanly.
		let releaseApproval!: () => void;
		const approvalBarrier = new Promise<void>((r) => {
			releaseApproval = r;
		});
		let permitFlag = true;
		const ctrl = new AcpLiveControllerV0({
			adapter: fx.adapter,
			approveOperation: async () => {
				await approvalBarrier;
				return {
					approved: true,
					mechanism: "session-authority",
					authorityId: "endo.evidence.workbench-session-authority-00000000000000000000000000000001",
					permitsDispatch: () => permitFlag,
				};
			},
		});
		const epochBeforeRevoke = fx.adapter.promptIdleEpoch;
		const pendingRevoked = ctrl.requestPrompt(
			"After revocation",
			undefined,
			undefined,
			epochBeforeRevoke ?? undefined,
		);
		permitFlag = false; // Revoked while awaiting approval!
		releaseApproval();
		const revokedOut = await pendingRevoked;
		expect(revokedOut).toMatchObject({ status: "refused", code: "missing-authority" });

		// 5. Instance rotation during async approval prep -> fails closed as stale-instance!
		let releaseRotate!: () => void;
		const rotateBarrier = new Promise<void>((r) => {
			releaseRotate = r;
		});
		const ctrl2 = new AcpLiveControllerV0({
			adapter: fx.adapter,
			approveOperation: async () => {
				await rotateBarrier;
				return { approved: true, mechanism: "terminal-phrase" };
			},
		});
		const pendingRotated = ctrl2.requestPrompt("Across instance swap");
		await new Promise((r) => setTimeout(r, 15));
		fx.adapter.rotateInstance();
		releaseRotate();
		const rotatedOut = await pendingRotated;
		expect(rotatedOut).toMatchObject({ status: "refused", code: "stale-attachment" });
	});
});

// ---------------------------------------------------------------------------------------------------------------
// ACP-L06: Native ACP `session/request_permission` handling
// ---------------------------------------------------------------------------------------------------------------

describe("ACP-L06 — Native ACP permission request handling", () => {
	it("supports allow_once, reject_once, and cancel; withholds persistent options; Everyday never auto-approves", async () => {
		for (const [decision, expectedOutcome] of [
			["accept", { outcome: "selected", optionId: "opt_allow_once" }],
			["decline", { outcome: "selected", optionId: "opt_reject_once" }],
			["cancel", { outcome: "cancelled" }],
		] as const) {
			let handlerCalled = 0;
			let sawPersistentFlag = false;
			const fx = createAdapterFixture({
				mode: "live-permission",
				onNativePermissionRequest: async (req) => {
					handlerCalled += 1;
					sawPersistentFlag = req.offersPersistentPolicy;
					return buildAcpNativePermissionDecisionV0({ request: req.normalized, decision });
				},
			});
			const broker = new AcpWorkbenchBrokerV0({
				adapter: fx.adapter,
				control: { mode: "everyday", workspaceRoot: fx.projectScope },
				approver: async () => ({ approved: true, mechanism: "terminal-phrase" }),
			});
			cleanups.push(async () => {
				await broker.dispose();
				await fx.adapter.close();
			});
			await fx.adapter.open();

			// Grant Everyday standing authority — must NEVER auto-approve native ACP permissions.
			const issued = broker.issuePairingCode({ control: true });
			const paired = await brokerReq(broker, "POST", ["pair"], { body: { code: issued.code } });
			const grant = (paired.body as { grant: string }).grant;
			const pt = (await brokerReq(broker, "GET", ["prompt", "target"], { grant })).body as {
				target: string;
				idleGeneration: string;
			};
			const p = await brokerReq(broker, "POST", ["prompt", "propose"], {
				grant,
				target: pt.target,
				promptTarget: pt.idleGeneration,
				body: { message: `test ${decision}`, nonce: `perm_nonce_${decision}_001` },
			});
			expect(p.status).toBe(202);
			const proposalId = (p.body as { proposalId: string }).proposalId;
			await pollUntil(
				async () => (await brokerReq(broker, "GET", ["prompt", proposalId], { grant })).body as { state: string },
				(v) => v.state === "answered",
			);
			await waitForIdle(fx.adapter);

			expect(handlerCalled).toBe(1);
			expect(sawPersistentFlag).toBe(true);
			const outcomeNote = fx.readNotes().find((n) => "permissionOutcome" in n);
			expect(outcomeNote?.permissionOutcome).toEqual(expectedOutcome);
		}
	});

	it("fails closed on allow_always-only, empty options, duplicate optionIds, and omitted handler", async () => {
		for (const mode of ["live-permission-only-always", "live-permission-empty", "permission-duplicate-ids"]) {
			const fx = createAdapterFixture({
				mode,
				onNativePermissionRequest: async (req) =>
					buildAcpNativePermissionDecisionV0({ request: req.normalized, decision: "accept" }),
			});
			cleanups.push(() => fx.adapter.close().then(() => {}));
			await fx.adapter.open();
			const ctrl = new AcpLiveControllerV0({
				adapter: fx.adapter,
				approveOperation: async () => ({ approved: true, mechanism: "terminal-phrase" }),
			});
			const out = await ctrl.requestPrompt("check fail closed");
			expect(out.status).toBe("sent");
			await waitForIdle(fx.adapter);
			const outcomeNote = fx.readNotes().find((n) => "permissionOutcome" in n);
			expect(outcomeNote?.permissionOutcome).toEqual({ outcome: "cancelled" });
		}

		// Missing handler also fails closed without approving (explicit reject_once when offered).
		const fxNoHandler = createAdapterFixture({ mode: "live-permission" });
		cleanups.push(() => fxNoHandler.adapter.close().then(() => {}));
		await fxNoHandler.adapter.open();
		const ctrlNoHandler = new AcpLiveControllerV0({
			adapter: fxNoHandler.adapter,
			approveOperation: async () => ({ approved: true, mechanism: "terminal-phrase" }),
		});
		await ctrlNoHandler.requestPrompt("no handler");
		await waitForIdle(fxNoHandler.adapter);
		expect(fxNoHandler.readNotes().find((n) => "permissionOutcome" in n)?.permissionOutcome).toEqual({
			outcome: "selected",
			optionId: "opt_reject_once",
		});
		await fxNoHandler.adapter.close();
		expect(recordedPayloads(fxNoHandler.root, "permission.decided")).toEqual([
			expect.objectContaining({ decidedBy: "adapter-default", decision: "selected", optionKind: "reject_once" }),
		]);
	});

	it.each([
		["returned nothing, as a closed terminal does", async (): Promise<null> => null],
		[
			"threw",
			async () => {
				throw new Error("the terminal is gone");
			},
		],
	] as const)(
		"cancels a request whose handler %s, and records that nobody decided it",
		async (_name, onNativePermissionRequest) => {
			const fx = createAdapterFixture({ mode: "live-permission", onNativePermissionRequest });
			cleanups.push(() => fx.adapter.close().then(() => {}));
			await fx.adapter.open();
			const ctrl = new AcpLiveControllerV0({
				adapter: fx.adapter,
				approveOperation: async () => ({ approved: true, mechanism: "terminal-phrase" }),
			});
			await ctrl.requestPrompt("nobody answers");
			await waitForIdle(fx.adapter);
			expect(fx.readNotes().find((n) => "permissionOutcome" in n)?.permissionOutcome).toEqual({
				outcome: "cancelled",
			});
			expect(fx.adapter.liveView().recentPermissions).toEqual([
				expect.objectContaining({ resolution: "cancelled", code: "no-operator-decision" }),
			]);
			await fx.adapter.close();
			expect(recordedPayloads(fx.root, "permission.decided")).toEqual([
				{ decidedBy: "adapter-default", handlerConsulted: true, decision: "cancelled", optionKind: null },
			]);
		},
	);

	it.each([
		["decline", { decision: "selected", optionKind: "reject_once" }],
		["cancel", { decision: "cancelled", optionKind: null }],
	] as const)("records that a person decided it when they answered %s", async (decision, recorded) => {
		const fx = createAdapterFixture({
			mode: "live-permission",
			onNativePermissionRequest: async (req) =>
				buildAcpNativePermissionDecisionV0({ request: req.normalized, decision }),
		});
		cleanups.push(() => fx.adapter.close().then(() => {}));
		await fx.adapter.open();
		const ctrl = new AcpLiveControllerV0({
			adapter: fx.adapter,
			approveOperation: async () => ({ approved: true, mechanism: "terminal-phrase" }),
		});
		await ctrl.requestPrompt("somebody answers");
		await waitForIdle(fx.adapter);
		await fx.adapter.close();
		expect(recordedPayloads(fx.root, "permission.decided")).toEqual([
			{ decidedBy: "handler", handlerConsulted: true, ...recorded },
		]);
	});

	it("does not settle a declined page prompt with the answer to a later turn it did not open", async () => {
		const fx = createAdapterFixture({ mode: "live-multi" });
		const broker = new AcpWorkbenchBrokerV0({
			adapter: fx.adapter,
			control: { mode: "strict", workspaceRoot: fx.projectScope },
			approver: async () => ({ approved: false, reason: "declined" }),
		});
		cleanups.push(async () => {
			await broker.dispose();
			await fx.adapter.close();
		});
		await fx.adapter.open();
		const paired = await brokerReq(broker, "POST", ["pair"], { body: { code: broker.issuePairingCode().code } });
		const grant = (paired.body as { grant: string }).grant;
		const pt = (await brokerReq(broker, "GET", ["prompt", "target"], { grant })).body as {
			target: string;
			idleGeneration: string;
		};
		const p = await brokerReq(broker, "POST", ["prompt", "propose"], {
			grant,
			target: pt.target,
			promptTarget: pt.idleGeneration,
			body: { message: "declined at the terminal", nonce: "declined_page_prompt_01" },
		});
		const { proposalId } = p.body as { proposalId: string };
		const state = async () =>
			(await brokerReq(broker, "GET", ["prompt", proposalId], { grant })).body as { state: string };
		await pollUntil(state, (v) => v.state === "refused");
		// A turn that did not go through the broker's own approval.
		const request = { kind: "prompt", message: "another way in" } as const;
		const nowMs = Date.now();
		const proof = buildOperatorProofV0({ adapter: fx.adapter, request, nowMs });
		expect(await fx.adapter.dispatch(request, proof, { mode: "production", nowMs })).toMatchObject({
			status: "sent",
		});
		await waitForIdle(fx.adapter);
		expect(await state()).toMatchObject({ state: "refused", reason: "authorization-denied" });
	});

	it("does not say a person decided it when the adapter refused what they chose", async () => {
		const fx = createAdapterFixture({
			mode: "live-permission-only-always",
			onNativePermissionRequest: async (req) =>
				buildAcpNativePermissionDecisionV0({ request: req.normalized, decision: "accept" }),
		});
		cleanups.push(() => fx.adapter.close().then(() => {}));
		await fx.adapter.open();
		const ctrl = new AcpLiveControllerV0({
			adapter: fx.adapter,
			approveOperation: async () => ({ approved: true, mechanism: "terminal-phrase" }),
		});
		await ctrl.requestPrompt("only a standing allowance is offered");
		await waitForIdle(fx.adapter);
		await fx.adapter.close();
		expect(recordedPayloads(fx.root, "permission.decided")).toEqual([
			{ decidedBy: "adapter-default", handlerConsulted: true, decision: "cancelled", optionKind: null },
		]);
	});
});

// ---------------------------------------------------------------------------------------------------------------
// ACP-L07: Terminal cancel, cancel-vs-completion race, timeout blocking, bounded teardown
// ---------------------------------------------------------------------------------------------------------------

describe("ACP-L07 — Cancellation, timeout uncertainty, and bounded teardown", () => {
	it("distinguishes agent-reported-cancelled vs completed-despite-cancel and keeps exact Studio Stop unavailable", async () => {
		// 1. Cancellable turn settles as agent-reported-cancelled.
		const fxCancel = createAdapterFixture({ mode: "live-hold" });
		cleanups.push(() => fxCancel.adapter.close().then(() => {}));
		await fxCancel.adapter.open();
		expect(fxCancel.adapter.describe().operations.stop.capability.standing).toBe("unavailable");
		const ctrl1 = new AcpLiveControllerV0({
			adapter: fxCancel.adapter,
			approveOperation: async () => ({ approved: true, mechanism: "terminal-phrase" }),
		});
		const out1 = await ctrl1.requestPrompt("cancel me");
		expect(out1.status).toBe("sent");
		await pollUntil(
			() => fxCancel.readNotes().some((n) => n.liveHoldStarted === 1),
			(v) => v,
		);
		const cancelRes = await ctrl1.requestTerminalCancel();
		expect(cancelRes.notificationSent).toBe(true);
		await waitForIdle(fxCancel.adapter);
		expect(fxCancel.adapter.liveView().cancelState).toBe("agent-reported-cancelled");
		expect(fxCancel.adapter.liveView().lastStopReason).toBe("cancelled");

		// 2. Cancel racing normal completion settles honestly as completed-despite-cancel.
		const fxRace = createAdapterFixture({
			mode: "live-hold",
			extraEnv: { FAKE_ACP_IGNORE_CANCEL: "1" },
		});
		cleanups.push(() => fxRace.adapter.close().then(() => {}));
		await fxRace.adapter.open();
		const ctrl2 = new AcpLiveControllerV0({
			adapter: fxRace.adapter,
			approveOperation: async () => ({ approved: true, mechanism: "terminal-phrase" }),
		});
		const out2 = await ctrl2.requestPrompt("race cancel");
		expect(out2.status).toBe("sent");
		await pollUntil(
			() => fxRace.readNotes().some((n) => n.liveHoldStarted === 1),
			(v) => v,
		);
		await ctrl2.requestTerminalCancel();
		await waitForIdle(fxRace.adapter);
		expect(fxRace.adapter.liveView().cancelState).toBe("completed-despite-cancel");
		expect(fxRace.adapter.liveView().lastStopReason).toBe("end_turn");
	});

	it("marks prompt timeout as uncertain evidence-gap, blocks follow-up prompts while uncertain, and cleans up grandchildren on close", async () => {
		const fx = createAdapterFixture({ mode: "grandchild", promptTimeoutMs: 250 });
		cleanups.push(() => fx.adapter.close().then(() => {}));
		const gaps: string[] = [];
		fx.adapter.subscribeObservations((o) => {
			if (o.body.kind === "evidence-gap") gaps.push(o.body.gap);
		});
		await fx.adapter.open();
		const ctrl = new AcpLiveControllerV0({
			adapter: fx.adapter,
			approveOperation: async () => ({ approved: true, mechanism: "terminal-phrase" }),
		});
		const dispatched = await ctrl.requestPrompt("hang forever");
		expect(dispatched.status).toBe("sent");

		// Wait for timeout uncertainty gap to fire.
		await pollUntil(
			() => gaps.includes("partial-operation-result"),
			(seen) => seen,
		);

		// Subsequent prompt must stay blocked while previous turn is unsettled/uncertain.
		const blocked = await ctrl.requestPrompt("must not retry");
		expect(blocked).toMatchObject({ status: "refused", code: "run-active" });

		const closed = await fx.adapter.close();
		expect(closed.cleanup.boundary).toBe("process-group");
		expect(["clean", "unverified"]).toContain(closed.cleanup.result);
		const grandchildPid = fx.readNotes().find((n) => typeof n.grandchildPid === "number")?.grandchildPid as
			| number
			| undefined;
		expect(grandchildPid).toBeTypeOf("number");
		// Verify grandchild process was terminated by bounded process-group teardown.
		await pollUntil(
			() => {
				try {
					process.kill(grandchildPid!, 0);
					return false;
				} catch {
					return true;
				}
			},
			(dead) => dead,
		);
	});
});

// ---------------------------------------------------------------------------------------------------------------
// ACP-L10 & ACP-L11: Evidence integrity, privacy boundary, neutral presentation, detach/recording boundary
// ---------------------------------------------------------------------------------------------------------------

describe("ACP-L10 & ACP-L11 — Evidence integrity, privacy boundary, and detach lifecycle", () => {
	it("never writes raw prompt/thought/assistant/tool/plan text to durable event store, clears memory transcript on close, and projects valid EndoDevelopSessionV0", async () => {
		const fx = createAdapterFixture({ mode: "live-multi" });
		const broker = new AcpWorkbenchBrokerV0({
			adapter: fx.adapter,
			control: { mode: "everyday", workspaceRoot: fx.projectScope },
			approver: async () => ({ approved: true, mechanism: "terminal-phrase" }),
		});
		cleanups.push(async () => {
			await broker.dispose();
			await fx.adapter.close();
		});
		await fx.adapter.open();

		const issued = broker.issuePairingCode({ control: true });
		const paired = await brokerReq(broker, "POST", ["pair"], { body: { code: issued.code } });
		const grant = (paired.body as { grant: string }).grant;
		const secretPrompt = "PRIVATE-CANARY-PROMPT-94721";
		const out = await broker.controller.requestPrompt(secretPrompt);
		expect(out.status).toBe("sent");
		await waitForIdle(fx.adapter);

		// Neutral DEVELOP presentation validates cleanly against closed protocol schema.
		const status = readWorkbenchStatus((await brokerReq(broker, "GET", ["status"], { grant })).body, true);
		expect(status).not.toBeNull();
		const presented = presentLiveWorkbenchSession(status, false);
		expect(endoDevelopSessionProblemV0(presented)).toBeNull();
		expect(presented.identity.source).toBe("acp-live");
		expect(presented.capabilities.control.steer.status).toBe("unsupported");
		expect(presented.capabilities.control.queue.status).toBe("unsupported");
		expect(presented.capabilities.control.stop.status).toBe("unavailable");
		expect(endoDevelopSessionProblemV0(presentLiveAcp(null, true))).toBeNull();

		// Unpaired requests never receive private transcript or native session details.
		const unpairedTx = await brokerReq(broker, "GET", ["transcript"], { query: "after=0" });
		expect(unpairedTx.status).toBe(401);
		const unpairedStatus = readWorkbenchStatus((await brokerReq(broker, "GET", ["status"])).body, true);
		expect(unpairedStatus?.acp?.sessionId).toBeNull();
		expect(unpairedStatus?.acp?.contextUsage).toBeNull();

		// Detach/dispose clears private transcript and invalidates stale grant.
		broker.revokeStudioJoin();
		const afterRevoke = await brokerReq(broker, "GET", ["transcript"], { query: "after=0", grant });
		expect(afterRevoke.status).toBe(401);
		await broker.dispose();
		await fx.adapter.close();
		expect(broker.transcript.view(0).items).toHaveLength(0);

		// Durable event store exists, is readable read-only, and contains ZERO private text canaries!
		const logBytes = readEventLogBytesV0(fx.root, "session").toString("utf8");
		expect(logBytes.length).toBeGreaterThan(0);
		for (const canary of [
			secretPrompt,
			"Runtime thought for turn",
			"ACP turn 1 reply",
			"Step 1A",
			"read_workspace",
			"SECRET-OPTION-NAME",
		]) {
			expect(logBytes).not.toContain(canary);
		}
		const read = readEndoEventStoreV0(fx.root, { priority: [`attachment:${fx.attachmentId}`] });
		expect(read.evidence).toBe(true);
		if (!read.evidence) throw new Error("expected verified event store evidence");
		const events = read.streams.flatMap((s) => s.events);
		expect(events.some((e) => e.kind === "lifecycle.session-started")).toBe(true);
		expect(events.some((e) => e.kind === "lifecycle.run-completed")).toBe(true);
		expect(events.some((e) => e.kind === "lifecycle.detached")).toBe(true);
	});
});

// ---------------------------------------------------------------------------------------------------------------
// ACP-L12: Malformed frames, foreign-session updates, excessive stdout lines, unexpected child exit
// ---------------------------------------------------------------------------------------------------------------

describe("ACP-L12 — Malformed frames, foreign-session updates, excessive lines, and unexpected exit", () => {
	it("rejects foreign-session updates without leaking them into live transcript", async () => {
		const fx = createAdapterFixture({ mode: "foreign-session-update" });
		const broker = new AcpWorkbenchBrokerV0({
			adapter: fx.adapter,
			control: { mode: "everyday", workspaceRoot: fx.projectScope },
			approver: async () => ({ approved: true, mechanism: "terminal-phrase" }),
		});
		cleanups.push(async () => {
			await broker.dispose();
			await fx.adapter.close();
		});
		await fx.adapter.open();
		const issued = broker.issuePairingCode({ control: true });
		const grant = (
			(await brokerReq(broker, "POST", ["pair"], { body: { code: issued.code } })).body as { grant: string }
		).grant;
		const out = await broker.controller.requestPrompt("check foreign");
		expect(out.status).toBe("sent");
		await waitForIdle(fx.adapter);
		const txJson = JSON.stringify((await brokerReq(broker, "GET", ["transcript"], { query: "after=0", grant })).body);
		expect(txJson).toContain("OWN-SESSION-REPLY");
		expect(txJson).not.toContain("FOREIGN-LEAK-CANARY");
	});

	it("handles unknown update variants safely without crashing and fails closed on excessive stdout line or child crash", async () => {
		// 1. Unknown update variants produce evidence-gap observation and complete cleanly.
		const fxUnknown = createAdapterFixture({ mode: "unknown-update" });
		cleanups.push(() => fxUnknown.adapter.close().then(() => {}));
		const gaps: string[] = [];
		fxUnknown.adapter.subscribeObservations((o) => {
			if (o.body.kind === "evidence-gap") gaps.push(o.body.gap);
		});
		await fxUnknown.adapter.open();
		const ctrl1 = new AcpLiveControllerV0({
			adapter: fxUnknown.adapter,
			approveOperation: async () => ({ approved: true, mechanism: "terminal-phrase" }),
		});
		const out1 = await ctrl1.requestPrompt("trigger unknown variant");
		expect(out1.status).toBe("sent");
		await waitForIdle(fxUnknown.adapter);
		expect(gaps).toContain("unrecognized-runtime-event");

		// 2. Excessive stdout line triggers bounded stdout guard and fails closed.
		const fxBigLine = createAdapterFixture({
			mode: "excessive-line",
			maxLineBytes: 4096,
			extraEnv: { FAKE_ACP_LINE_BYTES: "16384" },
		});
		cleanups.push(() => fxBigLine.adapter.close().then(() => {}));
		await fxBigLine.adapter.open();
		const ctrl2 = new AcpLiveControllerV0({
			adapter: fxBigLine.adapter,
			approveOperation: async () => ({ approved: true, mechanism: "terminal-phrase" }),
		});
		await ctrl2.requestPrompt("trigger huge line");
		await pollUntil(
			() => fxBigLine.adapter.snapshot().connection.state === "disconnected",
			(disconnected) => disconnected,
		);
		expect(fxBigLine.adapter.snapshot().connection.state).toBe("disconnected");

		// 3. Unexpected child exit during prompt transitions to disconnected cleanly.
		const fxCrash = createAdapterFixture({ mode: "exit-during-prompt" });
		cleanups.push(() => fxCrash.adapter.close().then(() => {}));
		await fxCrash.adapter.open();
		const ctrl3 = new AcpLiveControllerV0({
			adapter: fxCrash.adapter,
			approveOperation: async () => ({ approved: true, mechanism: "terminal-phrase" }),
		});
		await ctrl3.requestPrompt("crash now");
		await pollUntil(
			() => fxCrash.adapter.snapshot().connection.state === "disconnected",
			(disconnected) => disconnected,
		);
		expect(fxCrash.adapter.snapshot().connection.state).toBe("disconnected");
	});
});

// ---------------------------------------------------------------------------------------------------------------
// Codex PR #210 review regressions: terminal streaming, tool occurrence folding, and bounded tool metadata cache
// ---------------------------------------------------------------------------------------------------------------

describe("ACP live transcript and terminal session regressions", () => {
	it("folds pending -> in_progress -> in_progress -> completed tool updates into one completed Studio row", () => {
		const tx = new AcpLiveTranscriptV0();
		tx.pushRunStarted();
		tx.pushToolUpdate("tool_call", {
			toolCallId: "call_fold_1",
			title: "read_readme",
			kind: "read",
			status: "pending",
		});
		tx.pushToolUpdate("tool_call_update", {
			toolCallId: "call_fold_1",
			status: "in_progress",
		});
		// Redundant progress update while already running must not spawn an orphaned row.
		tx.pushToolUpdate("tool_call_update", {
			toolCallId: "call_fold_1",
			status: "in_progress",
		});
		tx.pushToolUpdate("tool_call_update", {
			toolCallId: "call_fold_1",
			status: "completed",
		});
		tx.pushRunEnded("end_turn");

		const launchId = "0123456789abcdef";
		const wire = readWorkbenchTranscript({
			schemaVersion: LIVE_TRANSCRIPT_SCHEMA_V3,
			launchId,
			...tx.view(0),
		});
		expect(wire).not.toBeNull();
		const toolWireItems = wire!.items.filter((i) => i.kind === "tool");
		expect(toolWireItems).toHaveLength(3);
		expect(new Set(toolWireItems.map((i) => i.occurrence)).size).toBe(1);

		const at = new Date("2026-12-06T14:00:00.000Z");
		let state = initialWorkbench();
		state = {
			...state,
			availability: "available",
			launchId,
			grant: "test_grant_token_000000000000000000000000000",
			status: {
				schemaVersion: "endo.workbench-status.v0",
				launchId,
				harness: "acp",
				connection: "connected",
				run: "idle",
				session: "endo.session.acp.test",
				attachment: "acp.test",
				offers: {
					prompt: { offered: true, reason: null },
					attempt: { offered: false, reason: "no" },
					steer: { offered: false, reason: "no" },
					queue: { offered: false, reason: "no" },
					stop: { offered: false, reason: "no" },
				},
				paired: true,
				mode: { requested: "everyday", effective: "everyday", reason: null },
				protection: { state: "not-enforced", level: "none", mechanism: null, limitations: [] },
				sessionControl: {
					state: "none",
					holder: false,
					armed: false,
					grantId: null,
					operations: [],
					expiresAtMs: null,
					sendsLeft: null,
					workspaceRoot: null,
					ended: null,
				},
				command: null,
				interventions: [],
				transcript: { watermark: wire!.watermark, firstSeq: wire!.firstSeq },
			},
		};
		state = reduceWorkbench(state, { type: "reply", reply: { kind: "transcript", record: wire! }, at });
		const reducedTools = state.items.filter((i) => i.kind === "tool");
		expect(reducedTools).toHaveLength(1);
		expect(reducedTools[0]?.status).toBe("completed");
	});

	it("bounds auxiliary #toolInfo cache on completed and open tool calls within a single long turn", () => {
		const tx = new AcpLiveTranscriptV0();
		tx.pushRunStarted();
		// 2,000 distinct completed calls must not retain entries in #toolInfo.
		for (let i = 0; i < 2_000; i += 1) {
			const id = `done_call_${i}`;
			tx.pushToolUpdate("tool_call", { toolCallId: id, title: "read_file", kind: "read", status: "pending" });
			tx.pushToolUpdate("tool_call_update", { toolCallId: id, status: "completed" });
		}
		expect(tx.toolInfoCacheSize).toBe(0);

		// 2,000 distinct open calls without completion must still cap #toolInfo to LIVE_TRANSCRIPT_MAX_ITEMS_V0.
		for (let i = 0; i < 2_000; i += 1) {
			tx.pushToolUpdate("tool_call", {
				toolCallId: `open_call_${i}`,
				title: "read_file",
				kind: "read",
				status: "pending",
			});
		}
		expect(tx.toolInfoCacheSize).toBeLessThanOrEqual(LIVE_TRANSCRIPT_MAX_ITEMS_V0);
		tx.pushRunEnded("end_turn");
		expect(tx.toolInfoCacheSize).toBe(0);
	});

	/** `endo acp session` against the fake agent under a real pseudo-terminal (the command refuses a pipe). */
	function openAcpTerminal(env: Record<string, string>, flags: readonly string[] = []) {
		const root = makeTempDir("endo-acp-tty-store-");
		const cwd = makeTempDir("endo-acp-tty-ws-");
		initEndoEventStoreV0(root);
		const sq = (s: string) => `'${s.replace(/'/g, "'\\''")}'`;
		const cmd = [
			process.execPath,
			CLI,
			"acp",
			"session",
			...flags,
			"--root",
			root,
			"--cwd",
			cwd,
			"--agent-command",
			process.execPath,
			"--agent-arg",
			FAKE_ACP_AGENT,
			...Object.keys(env).flatMap((name) => ["--env-pass", name]),
		];
		const proc = spawn("script", ["-qefc", `stty cols 250; exec ${cmd.map(sq).join(" ")}`, "/dev/null"], {
			env: fakeAcpEnv(env),
		});
		let output = "";
		let cursor = 0;
		const collect = (chunk: Buffer) => {
			output += chunk.toString("utf8").replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "");
		};
		proc.stdout.on("data", collect);
		proc.stderr.on("data", collect);
		cleanups.push(async () => {
			if (proc.exitCode === null && proc.signalCode === null) {
				proc.kill("SIGTERM");
				await new Promise<void>((r) => proc.once("close", () => r()));
			}
		});
		const waitOut = async (pattern: RegExp, timeoutMs = 15_000): Promise<RegExpExecArray> => {
			const deadline = Date.now() + timeoutMs;
			while (Date.now() < deadline && proc.exitCode === null && proc.signalCode === null) {
				const m = pattern.exec(output.slice(cursor));
				if (m !== null) {
					cursor += m.index + m[0].length;
					return m;
				}
				await new Promise((r) => setTimeout(r, 15));
			}
			throw new Error(`terminal output did not match ${pattern}; tail=${output.slice(-800)}`);
		};
		return { type: (text: string) => proc.stdin.write(text), waitOut };
	}

	it("streams assistant and runtime-thought chunks on terminal-only `endo acp session` (without --workbench)", async () => {
		const { type, waitOut } = openAcpTerminal({ FAKE_ACP_MODE: "live-multi", FAKE_ACP_CONFIG: "1" });
		await waitOut(/ACP live session ready/);
		type("prompt TERMINAL_STREAM_CANARY\r");
		const phrase = (await waitOut(/(APPROVE PROMPT [a-f0-9]{6})/))[1]!;
		type(`${phrase}\r`);
		await waitOut(/\[thought:runtime\] Runtime thought for turn 1/);
		await waitOut(/\[assistant\] ACP turn 1 reply: TERMINAL_STREAM_CANARY/);
		type("quit\r");
		await waitOut(/Closed ACP session/);
	}, 30_000);

	it("names the agent's own permission mode and effort where its permissions are answered", async () => {
		const select = (id: string, category: string, currentValue: string) => ({
			id,
			name: id,
			category,
			type: "select",
			currentValue,
			options: [{ value: currentValue, name: currentValue }],
		});
		const { type, waitOut } = openAcpTerminal({
			FAKE_ACP_MODE: "live-multi",
			FAKE_ACP_INITIAL_CONFIG: JSON.stringify([
				select("model", "model", "opus"),
				select("effort", "thought_level", "high"),
			]),
			FAKE_ACP_INITIAL_MODES: JSON.stringify({
				currentModeId: "auto",
				availableModes: [{ id: "auto", name: "Auto" }],
			}),
		});
		await waitOut(/ACP live session ready \(.*model=opus, effort=high, native mode=auto\)/);
		await waitOut(/Native permission mode "auto" belongs to the agent/);
		type("quit\r");
		await waitOut(/Closed ACP session/);
	}, 30_000);

	it("does not name another harness in what it says about this agent's processes and permissions", async () => {
		const { type, waitOut } = openAcpTerminal({ FAKE_ACP_MODE: "live-multi" }, ["--workbench"]);
		await waitOut(/note: The agent's processes are not contained here .*A process the agent starts outside/);
		await waitOut(/protection: none is enforced .*The agent runs as your account/);
		await waitOut(/acp> /);
		type("quit\r");
		await waitOut(/Closed ACP workbench/);
	}, 30_000);

	it("says what an authentication refusal means, without relaying the agent's own error text", async () => {
		const fx = createAdapterFixture({ mode: "live-multi" });
		const details: string[] = [];
		fx.adapter.subscribeObservations((obs) => {
			if (obs.body.kind === "lifecycle" && obs.body.event === "turn-failed") details.push(obs.body.detail ?? "");
		});
		await fx.adapter.open();
		const controller = new AcpLiveControllerV0({
			adapter: fx.adapter,
			approveOperation: async () => ({ approved: true, mechanism: "terminal-phrase" }),
		});
		await controller.requestPrompt("FAIL_AFTER_PARTIAL");
		for (let waited = 0; details.length === 0 && waited < 300; waited++) await new Promise((r) => setTimeout(r, 10));
		expect(details).toEqual([
			"Agent refused session/prompt (JSON-RPC error -32000, ACP's code for authentication required). Sign in with the agent's own tool, outside Endophasia.",
		]);
		await fx.adapter.close();
	});

	it("says at the workbench terminal why the agent refused a prompt", async () => {
		const { type, waitOut } = openAcpTerminal({ FAKE_ACP_MODE: "live-multi" }, ["--workbench"]);
		await waitOut(/workbench: commands:/);
		type("prompt FAIL_AFTER_PARTIAL\r");
		type(`${(await waitOut(/(APPROVE PROMPT [a-f0-9]{6})/))[1]!}\r`);
		await waitOut(
			/workbench: Agent refused session\/prompt .*authentication required\)\. Sign in with the agent's own tool/,
		);
		type("quit\r");
		await waitOut(/Closed ACP workbench/);
	}, 30_000);

	it("says at the terminal that a permission request was withdrawn, and drops a half-typed answer to it", async () => {
		const trigger = join(makeTempDir("endo-acp-trigger-"), "finish");
		const { type, waitOut } = openAcpTerminal({
			FAKE_ACP_MODE: "live-permission-withdrawn",
			FAKE_ACP_WITHDRAW_AFTER_MS: "1500",
			FAKE_ACP_TRIGGER_FILE: trigger,
		});
		await waitOut(/ACP live session ready/);
		type("prompt go\r");
		type(`${(await waitOut(/(APPROVE PROMPT [a-f0-9]{6})/))[1]!}\r`);
		await waitOut(/native-permission> /);
		type("ALLOW ON");
		await waitOut(/The agent withdrew this permission request\. Nothing was allowed\./);
		// The next line is a command of its own: what was typed for the withdrawn request must not be glued to it.
		type("status\r");
		await waitOut(/"connection"/);
		writeFileSync(trigger, "");
		type("quit\r");
		await waitOut(/Closed ACP session/);
	}, 30_000);

	it("says at the terminal that a request's id was used again, and drops a half-typed answer to it", async () => {
		const { type, waitOut } = openAcpTerminal({
			FAKE_ACP_MODE: "permission-id-reused",
			FAKE_ACP_SECOND_AFTER_MS: "1500",
		});
		await waitOut(/ACP live session ready/);
		type("prompt go\r");
		type(`${(await waitOut(/(APPROVE PROMPT [a-f0-9]{6})/))[1]!}\r`);
		await waitOut(/native-permission> /);
		type("ALLOW ON");
		await waitOut(/The agent used this request's ID again, so an answer could be for either\. Nothing was allowed\./);
		type("status\r");
		await waitOut(/"connection"/);
		type("quit\r");
		await waitOut(/Closed ACP session/);
	}, 30_000);

	it("bounds non-ASCII tool Path and Command fields by UTF-8 bytes so Studio wire gate accepts the page", () => {
		const tx = new AcpLiveTranscriptV0();
		const cjkPath = `/${"漢".repeat(200)}/file.ts`; // > 600 UTF-8 bytes, < 256 UTF-16 code units
		const cjkCmd = `${"語".repeat(120)}${"🚀".repeat(50)}`; // > 560 UTF-8 bytes with 3-byte & 4-byte chars
		tx.pushRunStarted();
		tx.pushToolUpdate("tool_call", {
			toolCallId: "call_utf8_path",
			title: "read_file",
			kind: "read",
			status: "pending",
			locations: [{ path: cjkPath }],
		});
		tx.pushToolUpdate("tool_call_update", {
			toolCallId: "call_utf8_path",
			status: "completed",
		});
		tx.pushToolUpdate("tool_call", {
			toolCallId: "call_utf8_cmd",
			title: cjkCmd,
			kind: "execute",
			status: "pending",
		});
		tx.pushToolUpdate("tool_call_update", {
			toolCallId: "call_utf8_cmd",
			status: "completed",
		});
		tx.pushRunEnded("end_turn");

		const wire = readWorkbenchTranscript({
			schemaVersion: LIVE_TRANSCRIPT_SCHEMA_V3,
			launchId: "0123456789abcdef",
			...tx.view(0),
		});
		expect(wire).not.toBeNull();
		const tools = wire!.items.filter((i) => i.kind === "tool");
		expect(tools.length).toBeGreaterThanOrEqual(2);
		for (const tool of tools) {
			expect(tool.fields.length).toBe(1);
			const f = tool.fields[0]!;
			expect(f.state).toBe("reported");
			if (f.state === "reported") {
				expect(f.text.length).toBeLessThanOrEqual(512);
				expect(Buffer.byteLength(f.text, "utf8")).toBeLessThanOrEqual(512);
				expect(f.text).not.toContain("\uFFFD");
			}
		}
	});

	it("records accepted terminal-originated prompts in the workbench transcript without recording declined requests", async () => {
		const fx = createAdapterFixture({ mode: "live-multi" });
		cleanups.push(() => fx.adapter.close().then(() => {}));
		await fx.adapter.open();

		let approveNext = false;
		const broker = new AcpWorkbenchBrokerV0({
			adapter: fx.adapter,
			control: { mode: "strict", workspaceRoot: fx.projectScope },
			approver: async () =>
				approveNext
					? { approved: true, mechanism: "terminal-phrase" }
					: { approved: false, reason: "operator declined on terminal" },
		});
		cleanups.push(() => broker.dispose());

		// 1. Declined terminal prompt must NEVER enter the workbench transcript.
		const declined = await broker.controller.requestPrompt("DECLINED_TERMINAL_PROMPT");
		expect(declined.status).toBe("refused");
		expect(broker.transcript.view(0).items).toHaveLength(0);

		// 2. Accepted terminal prompt must appear as a user message before run:started alongside the assistant reply.
		approveNext = true;
		const accepted = await broker.controller.requestPrompt("ACCEPTED_TERMINAL_PROMPT");
		expect(accepted.status).toBe("sent");
		await pollUntil(
			() => !fx.adapter.runActive,
			(idle) => idle,
		);

		const wire = readWorkbenchTranscript({
			schemaVersion: LIVE_TRANSCRIPT_SCHEMA_V3,
			launchId: broker.launchId,
			...broker.transcript.view(0),
		});
		expect(wire).not.toBeNull();
		const items = wire!.items;
		const userIndex = items.findIndex((i) => i.kind === "message" && i.role === "user");
		const runStartIndex = items.findIndex((i) => i.kind === "run" && i.state === "started");
		const assistantIndex = items.findIndex((i) => i.kind === "message" && i.role === "assistant");
		expect(userIndex).toBeGreaterThanOrEqual(0);
		expect(runStartIndex).toBeGreaterThan(userIndex);
		expect(assistantIndex).toBeGreaterThan(runStartIndex);
		const userItem = items[userIndex]!;
		expect(userItem.kind === "message" && userItem.parts[0]?.kind === "text" ? userItem.parts[0].text : "").toBe(
			"ACCEPTED_TERMINAL_PROMPT",
		);
		const assistantItem = items[assistantIndex]!;
		expect(
			assistantItem.kind === "message" &&
				assistantItem.parts.some(
					(p) => p.kind === "text" && p.text.includes("ACP turn 1 reply: ACCEPTED_TERMINAL_PROMPT"),
				),
		).toBe(true);
		expect(JSON.stringify(items)).not.toContain("DECLINED_TERMINAL_PROMPT");

		// 3. Echoed user_message_chunk after run:started must not duplicate the locally recorded user prompt
		//    (both single-chunk and multi-chunk echoes, plus oversized >64 KiB truncated echoes).
		const tx = new AcpLiveTranscriptV0();
		tx.pushUserPrompt("ECHOED_ONCE");
		tx.pushRunStarted();
		tx.pushUserMessageChunk({ type: "text", text: "ECHOED_ONCE" });
		tx.pushRunEnded("end_turn");
		expect(tx.view(0).items.filter((i) => i.kind === "message" && i.role === "user")).toHaveLength(1);

		// Multi-chunk echo matching local prompt: "hello " + "world" must deduplicate cleanly to 1 user message.
		const txChunked = new AcpLiveTranscriptV0();
		txChunked.pushUserPrompt("hello world");
		txChunked.pushRunStarted();
		txChunked.pushUserMessageChunk({ type: "text", text: "hello " });
		txChunked.pushUserMessageChunk({ type: "text", text: "world" });
		txChunked.pushAgentMessageChunk({ type: "text", text: "reply" });
		txChunked.pushRunEnded("end_turn");
		const chunkedUsers = txChunked.view(0).items.filter((i) => i.kind === "message" && i.role === "user");
		expect(chunkedUsers).toHaveLength(1);
		expect(chunkedUsers[0]!.kind === "message" && chunkedUsers[0]!.parts[0]!.text).toBe("hello world");

		// Multi-chunk user message with NO local prompt must assemble into 1 complete user message (not fragments).
		const txNoLocal = new AcpLiveTranscriptV0();
		txNoLocal.pushRunStarted();
		txNoLocal.pushUserMessageChunk({ type: "text", text: "hello " });
		txNoLocal.pushUserMessageChunk({ type: "text", text: "world" });
		txNoLocal.pushAgentMessageChunk({ type: "text", text: "answer" });
		txNoLocal.pushRunEnded("end_turn");
		const assembledUsers = txNoLocal.view(0).items.filter((i) => i.kind === "message" && i.role === "user");
		expect(assembledUsers).toHaveLength(1);
		expect(assembledUsers[0]!.kind === "message" && assembledUsers[0]!.parts[0]!.text).toBe("hello world");

		// Oversized (>64 KiB) truncated prompt echoed across 3 chunks must deduplicate cleanly with zero trailing fragment.
		const bigPrompt = "u".repeat(70 * 1024);
		const txBig = new AcpLiveTranscriptV0();
		txBig.pushUserPrompt(bigPrompt);
		txBig.pushRunStarted();
		txBig.pushUserMessageChunk({ type: "text", text: bigPrompt.slice(0, 30 * 1024) });
		txBig.pushUserMessageChunk({ type: "text", text: bigPrompt.slice(30 * 1024, 66 * 1024) });
		txBig.pushUserMessageChunk({ type: "text", text: bigPrompt.slice(66 * 1024) });
		txBig.pushAgentMessageChunk({ type: "text", text: "ok" });
		txBig.pushRunEnded("end_turn");
		expect(txBig.view(0).items.filter((i) => i.kind === "message" && i.role === "user")).toHaveLength(1);
	});

	it("preserves tool identity across title-only updates and opaque toolCallIds so Studio folds into one completed row", () => {
		const reduceFrom = (tx: AcpLiveTranscriptV0) => {
			const launchId = "0123456789abcdef";
			const wire = readWorkbenchTranscript({
				schemaVersion: LIVE_TRANSCRIPT_SCHEMA_V3,
				launchId,
				...tx.view(0),
			});
			expect(wire).not.toBeNull();
			let state = initialWorkbench();
			state = {
				...state,
				availability: "available",
				launchId,
				grant: "test_grant_token_000000000000000000000000000",
				status: {
					schemaVersion: "endo.workbench-status.v0",
					launchId,
					harness: "acp",
					connection: "connected",
					run: "idle",
					session: "endo.session.acp.test",
					attachment: "acp.test",
					offers: {
						prompt: { offered: true, reason: null },
						attempt: { offered: false, reason: "no" },
						steer: { offered: false, reason: "no" },
						queue: { offered: false, reason: "no" },
						stop: { offered: false, reason: "no" },
					},
					paired: true,
					mode: { requested: "everyday", effective: "everyday", reason: null },
					protection: { state: "not-enforced", level: "none", mechanism: null, limitations: [] },
					sessionControl: {
						state: "none",
						holder: false,
						armed: false,
						grantId: null,
						operations: [],
						expiresAtMs: null,
						sendsLeft: null,
						workspaceRoot: null,
						ended: null,
					},
					command: null,
					interventions: [],
					transcript: { watermark: wire!.watermark, firstSeq: wire!.firstSeq },
				},
			};
			state = reduceWorkbench(state, {
				type: "reply",
				reply: { kind: "transcript", record: wire! },
				at: new Date("2026-12-07T16:00:00.000Z"),
			});
			return { wire: wire!, tools: state.items.filter((i) => i.kind === "tool") };
		};

		// 1. Title-only tool_call_update (without repeating `kind`) preserves name/category and folds into 1 completed row.
		const txTitle = new AcpLiveTranscriptV0();
		txTitle.pushRunStarted();
		txTitle.pushToolUpdate("tool_call", {
			toolCallId: "exec_title_1",
			kind: "execute",
			title: "npm test",
			status: "pending",
		});
		txTitle.pushToolUpdate("tool_call_update", {
			toolCallId: "exec_title_1",
			title: "npm test (done)",
			status: "completed",
		});
		txTitle.pushRunEnded("end_turn");
		const titleRes = reduceFrom(txTitle);
		expect(titleRes.tools).toHaveLength(1);
		expect(titleRes.tools[0]?.status).toBe("completed");
		expect(titleRes.tools[0]?.name).toBe("execute");
		expect(titleRes.tools[0]?.category).toBe("command");
		expect(
			titleRes.tools[0]?.fields.some(
				(f) => f.label === "Command" && f.state === "reported" && f.text === "npm test (done)",
			),
		).toBe(true);

		// 2. Opaque toolCallId outside SAFE_REF (e.g. `call/1`) encodes into a stable wire-safe ref and folds into 1 row.
		const txOpaque = new AcpLiveTranscriptV0();
		txOpaque.pushRunStarted();
		txOpaque.pushToolUpdate("tool_call", {
			toolCallId: "call/1",
			kind: "execute",
			title: "git status",
			status: "pending",
		});
		txOpaque.pushToolUpdate("tool_call_update", {
			toolCallId: "call/1",
			status: "completed",
		});
		txOpaque.pushRunEnded("end_turn");
		const opaqueRes = reduceFrom(txOpaque);
		expect(opaqueRes.tools).toHaveLength(1);
		expect(opaqueRes.tools[0]?.status).toBe("completed");
		expect(opaqueRes.tools[0]?.callId).toMatch(/^acp-t1-\d+$/);

		// 3. Status-less tool_call_update patches after completion/failure must NOT fabricate a new `running` row.
		const txPostSettled = new AcpLiveTranscriptV0();
		txPostSettled.pushRunStarted();
		txPostSettled.pushToolUpdate("tool_call", {
			toolCallId: "call_settled_1",
			kind: "read",
			title: "read README.md",
			status: "pending",
		});
		txPostSettled.pushToolUpdate("tool_call_update", {
			toolCallId: "call_settled_1",
			status: "completed",
		});
		txPostSettled.pushToolUpdate("tool_call_update", {
			toolCallId: "call_settled_1",
			title: "late title-only patch",
			locations: [{ path: "README.md" }],
		});
		txPostSettled.pushToolUpdate("tool_call_update", {
			toolCallId: "call_settled_1",
			status: null,
			title: "late null-status patch",
		});
		txPostSettled.pushToolUpdate("tool_call", {
			toolCallId: "call_failed_1",
			kind: "execute",
			title: "false",
			status: "pending",
		});
		txPostSettled.pushToolUpdate("tool_call_update", {
			toolCallId: "call_failed_1",
			status: "failed",
		});
		txPostSettled.pushToolUpdate("tool_call_update", {
			toolCallId: "call_failed_1",
			title: "late patch after failure",
		});
		txPostSettled.pushRunEnded("end_turn");
		const settledRes = reduceFrom(txPostSettled);
		expect(settledRes.tools).toHaveLength(2);
		expect(settledRes.tools.map((t) => t.status)).toEqual(["completed", "failed"]);
	});

	it("sanitizes terminal control and bidi sequences in ACP startup banners", () => {
		const rawSessionId = "sess\x1b[2J\x1b[H\x1b]0;spoof\x07\r\n\u202e123";
		for (const prefix of ["", "workbench: "]) {
			const banner = formatAcpStartupBannerV0({
				prefix,
				sessionId: rawSessionId,
				protocolVersion: 1,
				agentName: "agent\x1b[31m-evil",
				agentVersion: "1.0\x07",
				reportedModel: "model\u202e-test",
				reportedEffort: "high\x1b[2J",
				nativeMode: "auto\u2028mode",
			});
			expect(banner.startsWith(`${prefix}ACP live session ready (`)).toBe(true);
			expect(banner.endsWith("\n")).toBe(true);
			const body = banner.slice(0, -1);
			// No raw control characters (C0/C1/DEL/ESC/BEL/CR/LF) or bidi overrides may appear in the banner line.
			expect(body).not.toMatch(/[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/);
		}
	});

	it("marks assistant messages truncated and counts partsDropped when alternating blocks exceed the part limit", () => {
		const tx = new AcpLiveTranscriptV0();
		tx.pushRunStarted();
		// 16 alternating (reasoning, text) pairs fill all 32 kept parts (ending on text).
		for (let i = 0; i < 16; i += 1) {
			tx.pushAgentThoughtChunk({ type: "text", text: `thought-${i}` });
			tx.pushAgentMessageChunk({ type: "text", text: `text-${i}` });
		}
		// 33rd part (reasoning, 2 chunks) and 34th part (text, 2 chunks) must be counted as 2 dropped parts,
		// and the 34th text part must NOT be appended onto the 32nd kept text part.
		tx.pushAgentThoughtChunk({ type: "text", text: "dropped-thought-a" });
		tx.pushAgentThoughtChunk({ type: "text", text: "dropped-thought-b" });
		tx.pushAgentMessageChunk({ type: "text", text: "dropped-final-" });
		tx.pushAgentMessageChunk({ type: "text", text: "answer" });
		tx.pushRunEnded("end_turn");

		const wire = readWorkbenchTranscript({
			schemaVersion: LIVE_TRANSCRIPT_SCHEMA_V3,
			launchId: "0123456789abcdef",
			...tx.view(0),
		});
		expect(wire).not.toBeNull();
		const msg = wire!.items.find((i) => i.kind === "message" && i.role === "assistant");
		expect(msg).toBeDefined();
		if (msg?.kind === "message") {
			expect(msg.parts).toHaveLength(32);
			expect(msg.truncated).toBe(true);
			expect(msg.partsDropped).toBe(2);
			const lastKept = msg.parts[31]!;
			expect(lastKept.kind === "text" ? lastKept.text : "").toBe("text-15");
		}
	});

	it("finalizes failed turns with stopReason error and clears stale lastStopReason instead of reusing prior end_turn or cancelled", async () => {
		const fx = createAdapterFixture({ mode: "live-multi" });
		const broker = new AcpWorkbenchBrokerV0({
			adapter: fx.adapter,
			control: { mode: "everyday", workspaceRoot: fx.projectScope },
			approver: async () => ({ approved: true, mechanism: "terminal-phrase" }),
		});
		cleanups.push(async () => {
			await broker.dispose();
			await fx.adapter.close();
		});

		await fx.adapter.open();
		const pairCode = broker.issuePairingCode({ control: true }).code;
		const pairRes = await brokerReq(broker, "POST", ["pair"], { body: { code: pairCode } });
		expect(pairRes.status).toBe(200);
		const { grant } = pairRes.body as { grant: string };

		let nonceIdx = 0;
		const sendAndWait = async (message: string, expected: "answered" | "refused" = "answered") => {
			nonceIdx += 1;
			const epochBefore = fx.adapter.promptIdleEpoch ?? -1;
			const pt = await brokerReq(broker, "GET", ["prompt", "target"], { grant });
			expect(pt.status).toBe(200);
			const { idleGeneration, target } = pt.body as { idleGeneration: string; target: string };
			const sendRes = await brokerReq(broker, "POST", ["prompt", "propose"], {
				grant,
				target,
				promptTarget: idleGeneration,
				body: { message, nonce: `fail_turn_nonce_000${nonceIdx}` },
			});
			expect(sendRes.status).toBe(202);
			const proposalId = (sendRes.body as { proposalId: string }).proposalId;
			const cmd = await pollUntil(
				async () => (await brokerReq(broker, "GET", ["prompt", proposalId], { grant })).body as { state: string },
				(v) => v.state === "answered" || v.state === "refused",
				10_000,
			);
			expect(cmd.state).toBe(expected);
			await pollUntil(
				() => !fx.adapter.runActive && (fx.adapter.promptIdleEpoch ?? -1) > epochBefore,
				(done) => done,
				10_000,
			);
		};

		// Turn 1: normal completion (`end_turn`).
		await sendAndWait("turn one ok");
		expect(fx.adapter.liveView().lastStopReason).toBe("end_turn");

		// Turn 2: streams partial answer, then rejects `session/prompt` with JSON-RPC error -> must NOT reuse `end_turn`!
		await sendAndWait("FAIL_AFTER_PARTIAL turn two", "refused");
		expect(fx.adapter.liveView().lastStopReason).toBeNull();

		// Turn 3: streams partial answer, then returns `cancelled`.
		await sendAndWait("CANCEL_AFTER_PARTIAL turn three");
		expect(fx.adapter.liveView().lastStopReason).toBe("cancelled");

		// Turn 4: streams partial answer, then rejects `session/prompt` with JSON-RPC error -> must NOT reuse `cancelled`!
		await sendAndWait("FAIL_AFTER_PARTIAL turn four", "refused");
		expect(fx.adapter.liveView().lastStopReason).toBeNull();

		const wire = readWorkbenchTranscript({
			schemaVersion: LIVE_TRANSCRIPT_SCHEMA_V3,
			launchId: broker.launchId,
			...broker.transcript.view(0),
		});
		expect(wire).not.toBeNull();
		const assistantMessages = wire!.items.filter((i) => i.kind === "message" && i.role === "assistant");
		expect(assistantMessages.map((m) => (m.kind === "message" ? m.stopReason : null))).toEqual([
			"end_turn",
			"error",
			"cancelled",
			"error",
		]);
		expect(JSON.stringify(wire)).not.toContain("SECRET-PROMPT-ERROR");

		const runs = runsOf(wire!.items, []);
		expect(runs.map((r) => [r.reportedError, r.reportedCancelled])).toEqual([
			[false, false],
			[true, false],
			[false, true],
			[true, false],
		]);
	});

	it("captures immediate post-session/new usage_update deterministically before open() resolves (DEVELOP-ANTIGRAVITY-001)", async () => {
		let releaseFingerprint!: () => void;
		const startupReady = new Promise<void>((resolve) => {
			releaseFingerprint = resolve;
		});
		const fx = createAdapterFixture({
			mode: "startup-usage",
			fingerprintRuntime: async (args) => {
				await Promise.race([
					startupReady,
					new Promise<never>((_, reject) =>
						setTimeout(
							() => reject(new Error("Timed out waiting for startup usage_update during open()")),
							5_000,
						),
					),
				]);
				return fingerprintAcpRuntimeV0(args);
			},
		});
		const writer = attachEndoEventStoreWriterV0(fx.root, fx.attachmentId);
		const origIngest = writer.store.ingest.bind(writer.store);
		writer.store.ingest = (input) => {
			const result = origIngest(input);
			const events: readonly EndoEventV0[] = Array.isArray(input) ? input : [input];
			for (const ev of events) {
				if (ev.kind === "session.update-observed" && eventPayloadString(ev, "update") === "usage_update") {
					// `AcpClientV0.#onUpdate()` invokes `onLiveUpdate` synchronously right after recording the durable
					// event; releasing on the next microtask guarantees `#onAcpLiveUpdate` has already completed.
					queueMicrotask(releaseFingerprint);
				}
			}
			return result;
		};
		cleanups.push(async () => {
			await fx.adapter.close();
			writer.close();
		});

		await fx.adapter.open(writer);
		// Available immediately when open() resolves — no post-open polling required.
		const lv = fx.adapter.liveView();
		expect(lv.reportedModel).toBe("m1");
		expect(lv.contextUsage).toEqual({ used: 0, size: 1048576, cost: null });
	});
});

// ---------------------------------------------------------------------------------------------------------------
// DEVELOP-ANTIGRAVITY-REMEDIATION-001 (A01): Deterministic startup configuration precedence and model provenance
// ---------------------------------------------------------------------------------------------------------------

describe("DEVELOP-ANTIGRAVITY-REMEDIATION-001 (A01) — Startup configuration precedence and model provenance", () => {
	const modelOption = (value: string) => ({
		id: "model",
		name: "Model",
		category: "model",
		type: "select",
		currentValue: value,
		options: [{ value, name: value }],
	});
	const thinkingOption = (value: string) => ({
		id: "thinking",
		name: "Thinking",
		category: "thought_level",
		type: "select",
		currentValue: value,
		options: [
			{ value: "low", name: "Low" },
			{ value: "high", name: "High" },
		],
	});

	async function openWithStartupBarrier(options: {
		initialConfig?: unknown[];
		initialModes?: Record<string, unknown>;
		startupUpdates?: Record<string, unknown>[];
		waitForDurableCount?: (ev: EndoEventV0) => boolean;
		expectedDurableCount?: number;
		failFingerprint?: boolean;
		rotateDuringFingerprint?: boolean;
		attachmentId?: string;
		mode?: string;
	}) {
		const expectedCount = options.expectedDurableCount ?? 0;
		let seen = 0;
		let releaseFingerprint!: () => void;
		const startupReady = new Promise<void>((resolve) => {
			releaseFingerprint = resolve;
		});
		if (expectedCount === 0) releaseFingerprint();

		const extraEnv: Record<string, string> = {};
		if (options.initialConfig !== undefined) {
			extraEnv.FAKE_ACP_INITIAL_CONFIG = JSON.stringify(options.initialConfig);
		}
		if (options.initialModes !== undefined) {
			extraEnv.FAKE_ACP_INITIAL_MODES = JSON.stringify(options.initialModes);
		}
		if (options.startupUpdates !== undefined) {
			extraEnv.FAKE_ACP_STARTUP_UPDATES = JSON.stringify(options.startupUpdates);
		}

		const fx = createAdapterFixture({
			mode: options.mode ?? "live-multi",
			...(options.attachmentId === undefined ? {} : { attachmentId: options.attachmentId }),
			extraEnv,
			fingerprintRuntime: async (args) => {
				await Promise.race([
					startupReady,
					new Promise<never>((_, reject) =>
						setTimeout(
							() =>
								reject(
									new Error(
										`Timed out waiting for ${expectedCount} startup durable event(s); observed ${seen}`,
									),
								),
							5_000,
						),
					),
				]);
				if (options.failFingerprint) {
					throw new Error("Injected runtime fingerprint failure after startup metadata receipt");
				}
				if (options.rotateDuringFingerprint) fx.adapter.rotateInstance();
				return fingerprintAcpRuntimeV0(args);
			},
		});
		const writer = attachEndoEventStoreWriterV0(fx.root, fx.attachmentId);
		const origIngest = writer.store.ingest.bind(writer.store);
		writer.store.ingest = (input) => {
			const result = origIngest(input);
			const events: readonly EndoEventV0[] = Array.isArray(input) ? input : [input];
			for (const ev of events) {
				if (options.waitForDurableCount?.(ev)) {
					seen += 1;
					if (seen >= expectedCount) queueMicrotask(releaseFingerprint);
				}
			}
			return result;
		};
		cleanups.push(async () => {
			await fx.adapter.close();
			writer.close();
		});
		return { fx, writer };
	}

	it("retains initial handshake configuration when no startup replacement arrives", async () => {
		const { fx, writer } = await openWithStartupBarrier({
			initialConfig: [modelOption("initial-model"), thinkingOption("low")],
			initialModes: {
				currentModeId: "initial-mode",
				availableModes: [{ id: "initial-mode", name: "Initial" }],
			},
		});
		await fx.adapter.open(writer);
		const lv = fx.adapter.liveView();
		expect(lv.reportedModel).toBe("initial-model");
		expect(lv.currentModeId).toBe("initial-mode");
		expect(lv.configuration).toMatchObject({ source: "session/new", coverage: "partial", validity: "current" });
		expect(lv.configuration?.options.map((c) => [c.id, c.currentValue])).toEqual([
			["model", "initial-model"],
			["thinking", "low"],
		]);
	});

	it("resolves effective selectors before filtering or truncating ACP configuration", async () => {
		const option = (id: string, category: string | null, currentValue: string) => ({
			id,
			name: id,
			category,
			type: "select",
			currentValue,
			options: [{ value: currentValue, name: currentValue }],
		});
		const model = option("model", "model", "first");
		const effort = option("effort", "thought_level", "low");
		const mode = option("mode", "mode", "plan");
		const fallback = option("model", null, "fallback");
		const padding = Array.from({ length: 32 }, (_, i) => ({
			id: `other-${i}`,
			name: `other-${i}`,
			category: "_unknown",
			type: "boolean",
			currentValue: true,
		}));
		const cases = [
			{
				input: [model, effort, mode, padding[0]],
				standing: ["resolved", "resolved", "resolved"],
				reportedModel: "first",
			},
			{
				input: [model, effort, mode, option("other-model", "model", "second")],
				standing: ["ambiguous", "resolved", "resolved"],
				reportedModel: null,
			},
			{
				input: [
					fallback,
					effort,
					mode,
					{ ...option("SECRET-unsafe id", "model", "hidden"), description: "SECRET-description" },
					option("unsafe effort", "thought_level", "high"),
					option("unsafe mode", "mode", "auto"),
				],
				standing: ["unavailable", "ambiguous", "ambiguous"],
				reportedModel: null,
			},
			{
				input: [
					model,
					effort,
					mode,
					...padding.slice(0, 29),
					option("second-model", "model", "second"),
					option("second-effort", "thought_level", "high"),
					option("second-mode", "mode", "auto"),
				],
				standing: ["ambiguous", "ambiguous", "ambiguous"],
				reportedModel: null,
			},
			{
				input: [...padding, model, effort, mode],
				standing: ["unavailable", "unavailable", "unavailable"],
				reportedModel: null,
			},
			{ input: [fallback], standing: ["resolved", "unavailable", "unavailable"], reportedModel: "fallback" },
			{
				input: [fallback, { ...fallback, category: "_unknown" }],
				standing: ["ambiguous", "unavailable", "unavailable"],
				reportedModel: null,
			},
			{ input: [fallback, fallback], standing: ["ambiguous", "unavailable", "unavailable"], reportedModel: null },
			{ input: [], standing: ["unavailable", "unavailable", "unavailable"], reportedModel: null },
			// What claude-agent-acp 0.117.1 reports for a 1M-context model, and a dated identifier of the same kind.
			{
				input: [option("model", "model", "claude-sonnet-4-6[1m]"), effort, mode],
				standing: ["resolved", "resolved", "resolved"],
				reportedModel: "claude-sonnet-4-6[1m]",
			},
			{
				input: [option("model", "model", "claude-opus-4-8@20260101"), effort, mode],
				standing: ["resolved", "resolved", "resolved"],
				reportedModel: "claude-opus-4-8@20260101",
			},
			{
				input: [option("model", "model", "opus <b>[1m]"), effort, mode],
				standing: ["unavailable", "resolved", "resolved"],
				reportedModel: null,
			},
		];
		for (const sample of cases) {
			const { fx, writer } = await openWithStartupBarrier({ initialConfig: sample.input });
			await fx.adapter.open(writer);
			const { configuration, reportedModel } = fx.adapter.liveView();
			expect(reportedModel).toBe(sample.reportedModel);
			expect(Object.values(configuration!.selectors).map((selector) => selector.standing)).toEqual(sample.standing);
			expect(configuration?.optionCount).toBe(sample.input.length);
			expect(configuration?.options.length).toBeLessThanOrEqual(32);
			expect(JSON.stringify(configuration)).not.toContain("SECRET-");
			const broker = new AcpWorkbenchBrokerV0({
				adapter: fx.adapter,
				control: { mode: "strict", workspaceRoot: fx.projectScope },
				approver: async () => ({ approved: false, reason: "fixture only observes authority" }),
			});
			cleanups.push(() => broker.dispose());
			const { code } = broker.issuePairingCode({ control: true });
			const pairing = await brokerReq(broker, "POST", ["pair"], { body: { code } });
			expect(pairing.status).toBe(200);
			const grant = (pairing.body as { grant: string }).grant;
			const query = ENDO_WORKBENCH_SESSION_INFORMATION_QUERY_V0;
			const wire = await brokerReq(broker, "GET", ["status"], { grant, query });
			const present = (body: unknown) => {
				const record = readWorkbenchStatus(body, true);
				expect(record).not.toBeNull();
				const state = reduceWorkbench(
					{ ...initialWorkbench(), grant },
					{
						type: "reply",
						at: new Date(),
						reply: { kind: "status", record: record! },
						informationRead: true,
					},
				);
				return presentPairedSessionInformation(state, true);
			};
			expect(present(wire.body)).toMatchObject({
				standing: "live",
				configuration: {
					model: sample.reportedModel,
					effort: sample.standing[1] === "resolved" ? "low" : null,
					configMode: sample.standing[2] === "resolved" ? "plan" : null,
				},
			});
			const old = structuredClone(readWorkbenchStatus(wire.body, true)!);
			const native = old.sessionInformation!.configuration.native!;
			const { selectors, ...legacy } = native;
			expect(
				present({ ...old, sessionInformation: { ...old.sessionInformation, configuration: { native: legacy } } }),
			).toMatchObject({ standing: "live", configuration: { model: null, effort: null, configMode: null } });
			expect(
				readWorkbenchStatus(
					{
						...old,
						sessionInformation: {
							...old.sessionInformation,
							configuration: {
								native: { ...legacy, selectors: { ...selectors, model: { standing: "resolved", option: 32 } } },
							},
						},
					},
					true,
				),
			).toBeNull();
			await broker.dispose();
			await fx.adapter.close();
		}
	});

	it.each(["default", "manual", "auto"])(
		"keeps a complete native %s mode snapshot separate from Strict authority",
		async (mode) => {
			const { fx, writer } = await openWithStartupBarrier({
				initialConfig: [
					{
						id: "mode",
						name: "mode",
						category: "mode",
						type: "select",
						currentValue: mode,
						options: [{ value: mode, name: mode }],
					},
					{ id: "speed", name: "speed", category: "speed", type: "boolean", currentValue: false },
				],
				initialModes: { currentModeId: "legacy", availableModes: [{ id: "legacy", name: "Legacy" }] },
			});
			const broker = new AcpWorkbenchBrokerV0({
				adapter: fx.adapter,
				control: { mode: "strict", workspaceRoot: fx.projectScope },
				approver: async () => ({ approved: false, reason: "fixture only observes authority" }),
			});
			cleanups.push(() => broker.dispose());
			await fx.adapter.open(writer);
			expect(fx.adapter.liveView()).toMatchObject({
				reportedModel: null,
				currentModeId: "legacy",
				configuration: {
					coverage: "complete",
					options: [
						{ id: "mode", category: "mode", currentValue: mode, choices: [mode] },
						{ id: "speed", category: "speed", currentValue: false, choices: null },
					],
				},
			});
			const { code, authority } = broker.issuePairingCode({ control: true });
			expect(authority).toBeNull();
			const pairing = await brokerReq(broker, "POST", ["pair"], { body: { code } });
			expect(pairing.status).toBe(200);
			const grant = (pairing.body as { grant: string }).grant;
			const status = readWorkbenchStatus((await brokerReq(broker, "GET", ["status"], { grant })).body, true);
			expect(status?.mode.effective).toBe("strict");
			expect(status?.sessionControl).toMatchObject({ state: "none", holder: false });
		},
	);

	it("marks clipped and filtered configuration partial and bounds offered identifiers", async () => {
		const { fx, writer } = await openWithStartupBarrier({
			initialConfig: [
				{
					id: "thinking",
					name: "PRIVATE-CONFIG-LABEL",
					category: "thought_level",
					type: "select",
					currentValue: "value0",
					options: [
						{
							group: "g",
							name: "Private group name",
							options: Array.from({ length: 20 }, (_, n) => ({
								value: `value${n}`,
								name: "Private choice name",
							})),
						},
					],
				},
				...Array.from({ length: 35 }, (_, n) => ({
					id: `switch${n}`,
					name: `switch${n}`,
					type: "boolean",
					currentValue: false,
				})),
			],
		});
		await fx.adapter.open(writer);
		const config = fx.adapter.liveView().configuration;
		expect(config).toMatchObject({ coverage: "partial", optionCount: 36, validity: "current" });
		expect(config?.options).toHaveLength(32);
		expect(config?.options[0]?.choices).toEqual(Array.from({ length: 16 }, (_, n) => `value${n}`));
		expect(JSON.stringify(config)).not.toMatch(/private/i);
	});

	it("applies nonempty startup replacement over the older handshake snapshot", async () => {
		const { fx, writer } = await openWithStartupBarrier({
			initialConfig: [modelOption("initial-model")],
			initialModes: {
				currentModeId: "initial-mode",
				availableModes: [
					{ id: "initial-mode", name: "Initial" },
					{ id: "newer-mode", name: "Newer" },
				],
			},
			startupUpdates: [
				{ sessionUpdate: "config_option_update", configOptions: [modelOption("newer-model")] },
				{ sessionUpdate: "current_mode_update", currentModeId: "newer-mode" },
			],
			waitForDurableCount: (ev) =>
				(ev.kind === "session.config-observed" && eventPayloadString(ev, "origin") === "config_option_update") ||
				(ev.kind === "session.update-observed" && eventPayloadString(ev, "update") === "current_mode_update"),
			expectedDurableCount: 2,
		});
		await fx.adapter.open(writer);
		const lv = fx.adapter.liveView();
		expect(lv.reportedModel).toBe("newer-model");
		expect(lv.currentModeId).toBe("newer-mode");
		expect(lv.configuration).toMatchObject({ source: "config_option_update", validity: "current" });
		expect(lv.configuration?.options.map((c) => [c.id, c.currentValue])).toEqual([["model", "newer-model"]]);
	});

	it("treats an empty startup config_option_update ([]) as an authoritative replacement and clears reportedModel", async () => {
		const isConfigOptionUpdate = (ev: EndoEventV0): boolean =>
			ev.kind === "session.config-observed" && eventPayloadString(ev, "origin") === "config_option_update";
		const { fx, writer } = await openWithStartupBarrier({
			initialConfig: [modelOption("initial-model")],
			startupUpdates: [{ sessionUpdate: "config_option_update", configOptions: [] }],
			waitForDurableCount: isConfigOptionUpdate,
			expectedDurableCount: 1,
		});
		await fx.adapter.open(writer);
		const lv = fx.adapter.liveView();
		expect(lv.configuration).toMatchObject({ coverage: "complete", optionCount: 0, options: [] });
		expect(lv.reportedModel).toBeNull();
	});

	it("reproduces A01: nonempty startup replacement followed by empty replacement retains [] and clears reportedModel (never restores initial-model)", async () => {
		const observations: string[] = [];
		const { fx, writer } = await openWithStartupBarrier({
			initialConfig: [modelOption("initial-model")],
			startupUpdates: [
				{ sessionUpdate: "config_option_update", configOptions: [modelOption("newer-model")] },
				{ sessionUpdate: "config_option_update", configOptions: [] },
			],
			waitForDurableCount: (ev) =>
				ev.kind === "session.config-observed" && eventPayloadString(ev, "origin") === "config_option_update",
			expectedDurableCount: 2,
		});
		fx.adapter.subscribeObservations((obs) => {
			if (obs.body.kind === "lifecycle" && obs.body.event === "session-attached") {
				observations.push(obs.body.detail ?? "");
			}
		});
		await fx.adapter.open(writer);
		const lv = fx.adapter.liveView();
		expect(lv.configuration?.options).toEqual([]);
		expect(lv.reportedModel).toBeNull();
		// Attached lifecycle summary must also not assert the superseded initial or newer model.
		expect(observations).toHaveLength(1);
		expect(observations[0]).not.toContain("initial-model");
		expect(observations[0]).not.toContain("newer-model");
	});

	it("applies empty startup replacement followed by nonempty startup replacement in native update order", async () => {
		const { fx, writer } = await openWithStartupBarrier({
			initialConfig: [modelOption("initial-model")],
			startupUpdates: [
				{ sessionUpdate: "config_option_update", configOptions: [] },
				{ sessionUpdate: "config_option_update", configOptions: [modelOption("restored-model")] },
			],
			waitForDurableCount: (ev) =>
				ev.kind === "session.config-observed" && eventPayloadString(ev, "origin") === "config_option_update",
			expectedDurableCount: 2,
		});
		await fx.adapter.open(writer);
		const lv = fx.adapter.liveView();
		expect(lv.reportedModel).toBe("restored-model");
		expect(lv.configuration?.options.map((c) => [c.id, c.currentValue])).toEqual([["model", "restored-model"]]);
	});

	it("clears reportedModel truthfully when a startup or post-connect replacement removes the model selector", async () => {
		// 1. Startup replacement retaining only a non-model selector (`thinking`) clears `reportedModel` to null.
		const startup = await openWithStartupBarrier({
			initialConfig: [modelOption("initial-model"), thinkingOption("low")],
			startupUpdates: [{ sessionUpdate: "config_option_update", configOptions: [thinkingOption("high")] }],
			waitForDurableCount: (ev) =>
				ev.kind === "session.config-observed" && eventPayloadString(ev, "origin") === "config_option_update",
			expectedDurableCount: 1,
		});
		await startup.fx.adapter.open(startup.writer);
		expect(startup.fx.adapter.liveView().reportedModel).toBeNull();
		expect(startup.fx.adapter.liveView().configuration?.options.map((c) => [c.id, c.currentValue])).toEqual([
			["thinking", "high"],
		]);

		// 2. Post-connect empty replacement (`[]`) and post-connect model-selector removal both clear `reportedModel`.
		const post = await openWithStartupBarrier({
			initialConfig: [modelOption("initial-model"), thinkingOption("low")],
		});
		await post.fx.adapter.open(post.writer);
		expect(post.fx.adapter.liveView().reportedModel).toBe("initial-model");
		const ctrl = new AcpLiveControllerV0({
			adapter: post.fx.adapter,
			approveOperation: async () => ({ approved: true, mechanism: "terminal-phrase" }),
		});

		const dropRes = await ctrl.requestPrompt("DROP_MODEL_POST_CONNECT");
		expect(dropRes.status).toBe("sent");
		await waitForIdle(post.fx.adapter);
		expect(post.fx.adapter.liveView().reportedModel).toBeNull();
		expect(post.fx.adapter.liveView().configuration?.options.map((c) => [c.id, c.currentValue])).toEqual([
			["thinking", "high"],
		]);

		const clearRes = await ctrl.requestPrompt("CLEAR_CONFIG_POST_CONNECT");
		expect(clearRes.status).toBe("sent");
		await waitForIdle(post.fx.adapter);
		expect(post.fx.adapter.liveView().configuration?.options).toEqual([]);
		expect(post.fx.adapter.liveView().reportedModel).toBeNull();
	});

	it("rejects malformed startup config_option_update via pinned schema without establishing replacement standing", async () => {
		const { fx, writer } = await openWithStartupBarrier({
			initialConfig: [modelOption("initial-model")],
			startupUpdates: [
				{
					sessionUpdate: "config_option_update",
					configOptions: [modelOption("must-not-apply"), { id: "future", name: "Future", type: "slider" }],
				},
			],
			waitForDurableCount: (ev) => ev.kind === "runtime.malformed-event",
			expectedDurableCount: 1,
		});
		await fx.adapter.open(writer);
		const lv = fx.adapter.liveView();
		expect(lv.reportedModel).toBeNull();
		expect(lv.configuration).toMatchObject({ source: "session/new", validity: "last-known" });
		expect(lv.configuration?.options.map((c) => [c.id, c.currentValue])).toEqual([["model", "initial-model"]]);
	});

	it("does not republish an earlier instance's startup configuration after rotation", async () => {
		const { fx, writer } = await openWithStartupBarrier({
			initialConfig: [modelOption("before-rotation")],
			initialModes: { currentModeId: "before-rotation", availableModes: [] },
			startupUpdates: [{ sessionUpdate: "config_option_update", configOptions: "malformed" }],
			waitForDurableCount: (event) => event.kind === "runtime.malformed-event",
			expectedDurableCount: 1,
			rotateDuringFingerprint: true,
		});
		await fx.adapter.open(writer);
		expect(fx.adapter.liveView()).toMatchObject({ configuration: null, reportedModel: null, currentModeId: null });
		const ctrl = new AcpLiveControllerV0({
			adapter: fx.adapter,
			approveOperation: async () => ({ approved: true, mechanism: "terminal-phrase" }),
		});
		expect((await ctrl.requestPrompt("DROP_MODEL_POST_CONNECT")).status).toBe("sent");
		await waitForIdle(fx.adapter);
		expect(fx.adapter.liveView().configuration).toMatchObject({
			validity: "current",
			source: "config_option_update",
			options: [{ id: "thinking", currentValue: "high" }],
		});
		expect((await ctrl.requestPrompt("Report current mode")).status).toBe("sent");
		await waitForIdle(fx.adapter);
		expect(fx.adapter.liveView().currentModeId).toBe("code");
		fx.adapter.rotateInstance();
		expect(fx.adapter.liveView()).toMatchObject({
			configuration: null,
			reportedModel: null,
			currentModeId: null,
			contextUsage: null,
		});
		expect((await ctrl.requestPrompt("CLEAR_CONFIG_POST_CONNECT")).status).toBe("sent");
		await waitForIdle(fx.adapter);
		expect(fx.adapter.liveView().configuration).toMatchObject({ validity: "current", options: [] });
	});

	it("clears startup metadata and update-presence state on failed open() and starts fresh successor attachments clean", async () => {
		const failed = await openWithStartupBarrier({
			initialConfig: [modelOption("initial-model")],
			startupUpdates: [
				{ sessionUpdate: "config_option_update", configOptions: [modelOption("newer-model")] },
				{ sessionUpdate: "current_mode_update", currentModeId: "newer-mode" },
				{ sessionUpdate: "usage_update", used: 42, size: 1048576 },
			],
			waitForDurableCount: (ev) =>
				(ev.kind === "session.config-observed" && eventPayloadString(ev, "origin") === "config_option_update") ||
				(ev.kind === "session.update-observed" &&
					(eventPayloadString(ev, "update") === "current_mode_update" ||
						eventPayloadString(ev, "update") === "usage_update")),
			expectedDurableCount: 3,
			failFingerprint: true,
		});
		await expect(failed.fx.adapter.open(failed.writer)).rejects.toThrow("Injected runtime fingerprint failure");
		const failedView = failed.fx.adapter.liveView();
		expect(failedView.configuration).toBeNull();
		expect(failedView.reportedModel).toBeNull();
		expect(failedView.currentModeId).toBeNull();
		expect(failedView.contextUsage).toBeNull();

		// Fresh successor attachment starts with completely clean state and applies its own handshake snapshot.
		const successor = await openWithStartupBarrier({
			initialConfig: [modelOption("successor-model")],
			attachmentId: "acp.successor",
		});
		await successor.fx.adapter.open(successor.writer);
		const successorView = successor.fx.adapter.liveView();
		expect(successorView.reportedModel).toBe("successor-model");
		expect(successorView.currentModeId).toBeNull();
		expect(successorView.contextUsage).toBeNull();
		expect(successorView.configuration?.options.map((c) => [c.id, c.currentValue])).toEqual([
			["model", "successor-model"],
		]);
	});
});

// ---------------------------------------------------------------------------------------------------------------
// DEVELOP-ANTIGRAVITY-CLOSURE-001 (A02): Request-correlated session-open gate and coalesced wire ordering
// ---------------------------------------------------------------------------------------------------------------

describe("DEVELOP-ANTIGRAVITY-CLOSURE-001 (A02) — Request-correlated session-open ordering gate", () => {
	function writeRawOrderingAgent(): string {
		const dir = makeTempDir("endo-acp-a02-agent-");
		const agentPath = join(dir, "raw-ordering-agent.mjs");
		writeFileSync(
			agentPath,
			`import readline from "node:readline";
const mode = process.env.RAW_A02_MODE ?? "coalesced-fifo";
const rl = readline.createInterface({ input: process.stdin });
const modelOpt = (v) => ({
	id: "model",
	name: "Model",
	category: "model",
	type: "select",
	currentValue: v,
	options: [{ value: v, name: v }],
});
const upd = (sid, update) => ({ jsonrpc: "2.0", method: "session/update", params: { sessionId: sid, update } });
let initId = null;
rl.on("line", (line) => {
	if (!line.trim()) return;
	const msg = JSON.parse(line);
	if (msg.method === "initialize") {
		initId = msg.id;
		process.stdout.write(
			JSON.stringify({
				jsonrpc: "2.0",
				id: msg.id,
				result: { protocolVersion: 1, agentInfo: { name: "raw-a02", version: "1.0.0" }, agentCapabilities: {}, authMethods: [] },
			}) + "\\n",
		);
		return;
	}
	if (msg.method === "session/new") {
		const sid = "a02-session";
		const ok = { jsonrpc: "2.0", id: msg.id, result: { sessionId: sid, configOptions: [modelOpt("initial-model")] } };
		if (mode === "coalesced-fifo") {
			process.stdout.write(
				JSON.stringify(ok) + "\\n" +
				JSON.stringify(upd(sid, { sessionUpdate: "config_option_update", configOptions: [modelOpt("first")] })) + "\\n" +
				JSON.stringify(upd(sid, { sessionUpdate: "config_option_update", configOptions: [modelOpt("second")] })) + "\\n" +
				JSON.stringify(upd(sid, { sessionUpdate: "config_option_update", configOptions: [] })) + "\\n" +
				JSON.stringify(upd(sid, { sessionUpdate: "usage_update", used: 0, size: 1048576 })) + "\\n",
			);
		} else if (mode === "preopen-and-foreign") {
			process.stdout.write(
				JSON.stringify(upd(sid, { sessionUpdate: "usage_update", used: 999, size: 1048576 })) + "\\n" +
				JSON.stringify(ok) + "\\n" +
				JSON.stringify(upd("foreign-session", { sessionUpdate: "usage_update", used: 777, size: 1048576 })) + "\\n" +
				JSON.stringify(upd(sid, { sessionUpdate: "usage_update", used: 0, size: 1048576 })) + "\\n",
			);
		} else if (mode === "stray-response-id") {
			process.stdout.write(
				JSON.stringify({ jsonrpc: "2.0", id: 999999, result: {} }) + "\\n" +
				JSON.stringify(upd(sid, { sessionUpdate: "usage_update", used: 888, size: 1048576 })) + "\\n" +
				JSON.stringify(ok) + "\\n" +
				JSON.stringify(upd(sid, { sessionUpdate: "usage_update", used: 0, size: 1048576 })) + "\\n",
			);
		} else if (mode === "dup-init-response") {
			process.stdout.write(
				JSON.stringify({
					jsonrpc: "2.0",
					id: initId,
					result: { protocolVersion: 1, agentInfo: { name: "dup-init", version: "1.0.0" }, agentCapabilities: {}, authMethods: [] },
				}) + "\\n" +
				JSON.stringify(upd(sid, { sessionUpdate: "config_option_update", configOptions: [] })) + "\\n" +
				JSON.stringify(ok) + "\\n" +
				JSON.stringify(upd(sid, { sessionUpdate: "usage_update", used: 0, size: 1048576 })) + "\\n",
			);
		} else if (mode === "stray-error-response") {
			process.stdout.write(
				JSON.stringify({ jsonrpc: "2.0", id: 888888, error: { code: -32000, message: "stray" } }) + "\\n" +
				JSON.stringify(upd(sid, { sessionUpdate: "usage_update", used: 555, size: 1048576 })) + "\\n" +
				JSON.stringify(ok) + "\\n" +
				JSON.stringify(upd(sid, { sessionUpdate: "usage_update", used: 0, size: 1048576 })) + "\\n",
			);
		} else if (mode === "malformed-bare-unmatched-id") {
			// Malformed bare envelope with unmatched id (neither result nor error) — must not arm the gate.
			process.stdout.write(
				JSON.stringify({ jsonrpc: "2.0", id: 777777 }) + "\\n" +
				JSON.stringify(upd(sid, { sessionUpdate: "usage_update", used: 444, size: 1048576 })) + "\\n" +
				JSON.stringify(ok) + "\\n" +
				JSON.stringify(upd(sid, { sessionUpdate: "usage_update", used: 0, size: 1048576 })) + "\\n",
			);
		} else if (mode === "malformed-bare-matching-id") {
			// Malformed bare envelope carrying the open request's own id — SDK rejects it (-32600); must fail closed without hanging.
			process.stdout.write(
				JSON.stringify({ jsonrpc: "2.0", id: msg.id }) + "\\n" +
				JSON.stringify(upd(sid, { sessionUpdate: "usage_update", used: 444, size: 1048576 })) + "\\n",
			);
		}
	}
});
`,
		);
		return agentPath;
	}

	async function runRawOrderingCase(
		mode: string,
		expectedDurableCount: number,
		matchEvent: (ev: EndoEventV0) => boolean,
	) {
		const agentPath = writeRawOrderingAgent();
		const root = makeTempDir("endo-acp-a02-store-");
		const projectScope = makeTempDir("endo-acp-a02-ws-");
		initEndoEventStoreV0(root);
		const attachmentId = "acp.a02";
		let seen = 0;
		let releaseFp!: () => void;
		const ready = new Promise<void>((resolve) => {
			releaseFp = resolve;
		});
		if (expectedDurableCount === 0) releaseFp();

		const adapter = new AcpDevelopAdapterV0({
			root,
			attachmentId,
			projectScope,
			command: process.execPath,
			args: [agentPath],
			env: fakeAcpEnv({ RAW_A02_MODE: mode }),
			requestTimeoutMs: 2_500,
			fingerprintRuntime: async (args) => {
				await Promise.race([
					ready,
					new Promise<never>((_, reject) =>
						setTimeout(() => reject(new Error(`A02 barrier timed out (${seen}/${expectedDurableCount})`)), 4_000),
					),
				]);
				return fingerprintAcpRuntimeV0(args);
			},
		});
		const writer = attachEndoEventStoreWriterV0(root, attachmentId);
		const observedEvents: EndoEventV0[] = [];
		const origIngest = writer.store.ingest.bind(writer.store);
		writer.store.ingest = (input) => {
			const res = origIngest(input);
			const list: readonly EndoEventV0[] = Array.isArray(input) ? input : [input];
			for (const ev of list) {
				observedEvents.push(ev);
				if (matchEvent(ev)) {
					seen += 1;
					if (seen >= expectedDurableCount) queueMicrotask(releaseFp);
				}
			}
			return res;
		};
		cleanups.push(async () => {
			await adapter.close();
			writer.close();
		});
		await adapter.open(writer);
		return { adapter, observedEvents };
	}

	it("preserves exact FIFO wire order for single-chunk coalesced session/new + multiple updates", async () => {
		const { adapter, observedEvents } = await runRawOrderingCase(
			"coalesced-fifo",
			4,
			(ev) =>
				(ev.kind === "session.config-observed" && eventPayloadString(ev, "origin") === "config_option_update") ||
				(ev.kind === "session.update-observed" && eventPayloadString(ev, "update") === "usage_update"),
		);
		const lv = adapter.liveView();
		expect(lv.configuration?.options).toEqual([]);
		expect(lv.reportedModel).toBeNull();
		expect(lv.contextUsage).toEqual({ used: 0, size: 1048576, cost: null });
		expect(observedEvents.filter((e) => e.kind === "runtime.malformed-event")).toHaveLength(0);
		expect(
			observedEvents.filter(
				(e) => e.kind === "session.config-observed" && eventPayloadString(e, "origin") === "config_option_update",
			),
		).toHaveLength(3);
	});

	it("still rejects unsolicited pre-open and foreign-session updates in a coalesced burst while delivering valid post-open updates", async () => {
		const { adapter, observedEvents } = await runRawOrderingCase(
			"preopen-and-foreign",
			1,
			(ev) => ev.kind === "session.update-observed" && eventPayloadString(ev, "update") === "usage_update",
		);
		const lv = adapter.liveView();
		expect(lv.reportedModel).toBe("initial-model");
		expect(lv.contextUsage).toEqual({ used: 0, size: 1048576, cost: null });
		const mismatches = observedEvents.filter(
			(e) => e.kind === "runtime.malformed-event" && eventPayloadString(e, "problem") === "session-id-mismatch",
		);
		expect(mismatches).toHaveLength(2);
	});

	it.each([
		["stray-response-id"],
		["dup-init-response"],
		["stray-error-response"],
		["malformed-bare-unmatched-id"],
	] as const)(
		"does not arm the open gate or stall session/new on %s before the genuine matching reply (A02)",
		async (mode) => {
			const { adapter, observedEvents } = await runRawOrderingCase(
				mode,
				1,
				(ev) => ev.kind === "session.update-observed" && eventPayloadString(ev, "update") === "usage_update",
			);
			const lv = adapter.liveView();
			// The unsolicited pre-reply update must fail closed (`session-id-mismatch`) instead of stalling or mutating state.
			expect(lv.reportedModel).toBe("initial-model");
			expect(lv.configuration?.options.map((c) => [c.id, c.currentValue])).toEqual([["model", "initial-model"]]);
			expect(lv.contextUsage).toEqual({ used: 0, size: 1048576, cost: null });
			const mismatches = observedEvents.filter(
				(e) => e.kind === "runtime.malformed-event" && eventPayloadString(e, "problem") === "session-id-mismatch",
			);
			expect(mismatches).toHaveLength(1);
		},
	);

	it("fails closed without hanging when a malformed bare envelope carries the open request id (A02)", async () => {
		const startedAt = Date.now();
		await expect(runRawOrderingCase("malformed-bare-matching-id", 0, () => false)).rejects.toThrow(/-32600|refused/i);
		expect(Date.now() - startedAt).toBeLessThan(2_000);
	});
});

describe("a native permission request the agent withdraws", () => {
	it("leaves the pending list while its turn is still open, and is recorded as withdrawn rather than decided", async () => {
		const trigger = join(makeTempDir("endo-acp-trigger-"), "finish");
		let reason: unknown;
		const fx = createAdapterFixture({
			mode: "live-permission-withdrawn",
			extraEnv: { FAKE_ACP_TRIGGER_FILE: trigger },
			onNativePermissionRequest: (_request, signal) =>
				new Promise((resolve) => {
					signal.addEventListener("abort", () => {
						reason = signal.reason;
						resolve(null);
					});
				}),
		});
		await fx.adapter.open();
		const controller = new AcpLiveControllerV0({
			adapter: fx.adapter,
			approveOperation: async () => ({ approved: true, mechanism: "terminal-phrase" }),
		});
		expect((await controller.requestPrompt("go")).status).toBe("sent");
		for (let waited = 0; fx.adapter.liveView().recentPermissions.length === 0 && waited < 300; waited++)
			await new Promise((resolve) => setTimeout(resolve, 10));

		const view = fx.adapter.liveView();
		expect(view.localRunRef).not.toBeNull();
		expect(view.pendingPermissions).toEqual([]);
		expect(view.recentPermissions.map((r) => [r.resolution, r.chosenOptionKind, r.code])).toEqual([
			["cancelled", null, "withdrawn-by-agent"],
		]);
		expect(reason).toBe("withdrawn-by-agent");
		writeFileSync(trigger, "");
		await fx.adapter.close();
	});
});

it("records a native permission request whose id the agent used again under that reason, and shows no second one", async () => {
	const shown: (string | null)[] = [];
	let reason: unknown;
	const fx = createAdapterFixture({
		mode: "permission-id-reused",
		onNativePermissionRequest: (request, signal) =>
			new Promise((resolve) => {
				shown.push(request.toolCallId);
				signal.addEventListener("abort", () => {
					reason = signal.reason;
					resolve(null);
				});
			}),
	});
	await fx.adapter.open();
	const controller = new AcpLiveControllerV0({
		adapter: fx.adapter,
		approveOperation: async () => ({ approved: true, mechanism: "terminal-phrase" }),
	});
	expect((await controller.requestPrompt("go")).status).toBe("sent");
	for (let waited = 0; fx.adapter.liveView().recentPermissions.length === 0 && waited < 300; waited++)
		await new Promise((resolve) => setTimeout(resolve, 10));
	const view = fx.adapter.liveView();
	expect(view.pendingPermissions).toEqual([]);
	expect(view.recentPermissions.map((r) => [r.resolution, r.chosenOptionKind, r.code])).toEqual([
		["cancelled", null, "request-id-reused"],
	]);
	expect(reason).toBe("request-id-reused");
	expect(shown).toHaveLength(1);
	await fx.adapter.close();
});
