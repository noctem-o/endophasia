/**
 * Deterministic remediation and property/sequence verification suite for `ACP-LIVE-REMEDIATION-001` (D01–D06).
 *
 * Covers:
 * - D01: Native vs. projected tool identity namespace separation (alias reproduction `call/1` vs `acp-ref:<hash>`
 *        and `acp-t1-1`, same-name control, independent settlement, unchanged native permission targeting).
 * - D02: Valid ACP v1 partial metadata updates (omitted/null status, name/kind/title/locations updates, `locations: []`
 *        clear, repeated running metadata patches, post-settlement metadata patches without reopening, raw withholding).
 * - D03: Idempotent lifecycle reports, regressive/contradictory transition handling, bounded native/projected storage,
 *        honest capacity degradation, turn-end settlement of open rows, fresh-turn reset without stale identity leakage,
 *        plus deterministic seeded generated transition sequences verifying all invariants across full/incremental/paginated reads.
 * - D04: Open-message truncation visibility (`truncated`, `partsDropped`, 35 alternating parts against 32-part limit,
 *        same-part chunk stability, open-to-settled agreement without duplication, incremental/paginated validity).
 * - D05: Bounded native permission admission (`limit + 1`, multiple overflows, excessive options, byte limits,
 *        `CancellableTerminalPromptQueueV0` immediate eviction, held/queued cancellation, disconnect/dispose cleanup,
 *        next-turn recovery, independent Pi/Codex operation during ACP saturation, durable privacy).
 * - D06: Generic and classified CLI startup diagnostic sanitisation exercised through the actual `cli/index.ts` output path
 *        (missing executable, oversized executable, generic startup error, ANSI/CSI/OSC controls, bidi/Unicode controls,
 *        auth refusal, protocol handshake failure, normal startup).
 */

import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
	ACP_DEFAULT_MAX_PENDING_PERMISSIONS_V0,
	ACP_MAX_PERMISSION_OPTIONS_V0,
	AcpClientV0,
} from "../adapters/acp/client.ts";
import { AcpLiveControllerV0 } from "../adapters/acp/controller.ts";
import { AcpDevelopAdapterV0, type AcpNativePermissionHandlerV0 } from "../adapters/acp/develop-adapter.ts";
import { AcpLiveTranscriptV0, LIVE_TRANSCRIPT_SCHEMA_V3 } from "../adapters/acp/live-transcript.ts";
import {
	ACP_MAX_PENDING_PERMISSION_BYTES_V0,
	buildAcpNativePermissionDecisionV0,
	parseAcpPermissionRequestV0,
} from "../adapters/acp/native-permissions.ts";
import {
	ACP_TOOL_MAX_ACTIVE_V0,
	ACP_TOOL_MAX_NATIVE_ID_BYTES_V0,
	ACP_TOOL_MAX_SETTLED_V0,
	ACP_TOOL_MAX_SINGLE_NATIVE_ID_BYTES_V0,
	AcpToolLifecycleReducerV0,
} from "../adapters/acp/tool-lifecycle.ts";
import { AcpWorkbenchBrokerV0 } from "../adapters/acp/workbench.ts";
import { PiRpcClientV0 } from "../adapters/pi/rpc.ts";
import { CancellableTerminalPromptQueueV0, formatAcpOpenErrorV0, sanitizeAcpTerminalDiagnosticV0 } from "../cli/acp.ts";
import { readEndoEventStoreV0 } from "../storage/event-store-read.ts";
import { initEndoEventStoreV0 } from "../storage/store-format-write.ts";
import { initialWorkbench, MAX_ITEMS, reduceWorkbench, type WorkbenchState } from "../studio-ui/src/model/workbench.ts";
import { readWorkbenchTranscript, type WorkbenchStatus } from "../studio-ui/src/model/workbench-wire.ts";
import { fakePiEnv, installFakePi } from "./fixtures/fake-pi/install.ts";

const FAKE_ACP_AGENT = fileURLToPath(new URL("./fixtures/fake-acp-agent.ts", import.meta.url));
const CLI = fileURLToPath(new URL("../cli/index.ts", import.meta.url));

const tempDirs: string[] = [];
const cleanups: Array<() => Promise<void> | void> = [];

function makeTempDir(prefix: string): string {
	// Keep temp paths short so Unix sockets and child processes stay well within OS path limits.
	const dir = mkdtempSync(join(tmpdir(), prefix));
	tempDirs.push(dir);
	return realpathSync(dir);
}

afterEach(async () => {
	while (cleanups.length > 0) {
		const fn = cleanups.pop()!;
		try {
			await fn();
		} catch {}
	}
	while (tempDirs.length > 0) {
		const dir = tempDirs.pop()!;
		try {
			rmSync(dir, { recursive: true, force: true });
		} catch {}
	}
});

const LAUNCH = "0123456789abcdef";
const AT = new Date("2026-12-07T18:00:00.000Z");

function makePairedAcpState(launchId = LAUNCH): WorkbenchState {
	const status: WorkbenchStatus = {
		schemaVersion: "endo.workbench-status.v0",
		launchId,
		harness: "acp",
		connection: "connected",
		run: "active",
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
		transcript: { watermark: 0, firstSeq: 1 },
		acp: {
			protocolVersion: 1,
			agentName: "fake-acp-agent",
			agentTitle: "Fake",
			agentVersion: "9.9.9",
			fingerprintConfidence: "reduced",
			model: null,
			currentModeId: null,
			sessionId: "sess-1",
			connectionReason: null,
			cancelState: "none",
			lastStopReason: null,
			contextUsage: null,
			plan: null,
			pendingNativePermissions: [],
			recentNativePermissions: [],
		},
	};
	return {
		...reduceWorkbench(initialWorkbench(), { type: "reply", reply: { kind: "status", record: status }, at: AT }),
		grant: "g".repeat(43),
	};
}

function readAndReduceAll(tx: AcpLiveTranscriptV0, launchId = LAUNCH): WorkbenchState {
	let state = makePairedAcpState(launchId);
	let after = 0;
	for (let guard = 0; guard < 100; guard += 1) {
		const page = tx.view(after);
		const wire = readWorkbenchTranscript({ schemaVersion: LIVE_TRANSCRIPT_SCHEMA_V3, launchId, ...page });
		expect(wire).not.toBeNull();
		state = reduceWorkbench(state, { type: "reply", reply: { kind: "transcript", record: wire! }, at: AT });
		if (!wire!.more) break;
		after = wire!.items.at(-1)?.seq ?? wire!.watermark;
	}
	return state;
}

function stepIncrementalRead(tx: AcpLiveTranscriptV0, state: WorkbenchState, launchId = LAUNCH): WorkbenchState {
	let next = state;
	for (let guard = 0; guard < 50; guard += 1) {
		const page = tx.view(next.watermark);
		const wire = readWorkbenchTranscript({ schemaVersion: LIVE_TRANSCRIPT_SCHEMA_V3, launchId, ...page });
		expect(wire).not.toBeNull();
		next = reduceWorkbench(next, { type: "reply", reply: { kind: "transcript", record: wire! }, at: AT });
		if (!wire!.more) break;
	}
	return next;
}

async function pollUntil<T>(
	fn: () => T,
	predicate: (v: T) => boolean,
	timeoutMs = 15_000,
	intervalMs = 15,
): Promise<T> {
	const deadline = Date.now() + timeoutMs;
	while (true) {
		const v = fn();
		if (predicate(v)) return v;
		if (Date.now() >= deadline) throw new Error(`pollUntil timed out after ${timeoutMs}ms`);
		await new Promise((r) => setTimeout(r, intervalMs));
	}
}

function fakeAcpEnv(extra: Record<string, string> = {}): Record<string, string> {
	return {
		PATH: process.env.PATH ?? "",
		HOME: process.env.HOME ?? "",
		...extra,
	};
}

// ===============================================================================================================
// D01 — Native vs. projected tool identity namespace separation (alias attack + same-name control)
// ===============================================================================================================

describe("D01 — Native/projected tool identity namespace separation", () => {
	it("prevents aliasing between opaque native IDs, legacy acp-ref hash collisions, and allocator-shaped IDs", () => {
		const tx = new AcpLiveTranscriptV0();
		const opaqueId = "call/1";
		const legacyHashAlias = `acp-ref:${createHash("sha256").update(opaqueId).digest("hex").slice(0, 48)}`;
		const allocatorLookalike = "acp-t1-1";
		const ctrlA = "read_ctrl_a";
		const ctrlB = "read_ctrl_b";

		let inc = makePairedAcpState();
		tx.pushRunStarted();
		inc = stepIncrementalRead(tx, inc);

		// Start opaque ID, legacy-hash alias, allocator-shaped native ID, and two same-name controls interleaved.
		tx.pushToolUpdate("tool_call", {
			toolCallId: opaqueId,
			name: "fs_read",
			kind: "read",
			title: "Read alpha",
			status: "pending",
			locations: [{ path: "/repo/alpha.ts" }],
		});
		inc = stepIncrementalRead(tx, inc);

		tx.pushToolUpdate("tool_call", {
			toolCallId: legacyHashAlias,
			name: "shell_exec",
			kind: "execute",
			title: "npm run beta",
			status: "pending",
		});
		inc = stepIncrementalRead(tx, inc);

		tx.pushToolUpdate("tool_call", {
			toolCallId: allocatorLookalike,
			name: "fs_edit",
			kind: "edit",
			title: "Edit gamma",
			status: "pending",
			locations: [{ path: "/repo/gamma.ts" }],
		});
		inc = stepIncrementalRead(tx, inc);

		tx.pushToolUpdate("tool_call", {
			toolCallId: ctrlA,
			name: "read",
			kind: "read",
			title: "Control A",
			status: "pending",
			locations: [{ path: "/repo/ctrl-a.ts" }],
		});
		tx.pushToolUpdate("tool_call", {
			toolCallId: ctrlB,
			name: "read",
			kind: "read",
			title: "Control B",
			status: "pending",
			locations: [{ path: "/repo/ctrl-b.ts" }],
		});
		inc = stepIncrementalRead(tx, inc);

		// Settle in reverse order with distinct outcomes (failed vs completed) and verify zero cross-settlement.
		tx.pushToolUpdate("tool_call_update", { toolCallId: ctrlB, status: "failed" });
		tx.pushToolUpdate("tool_call_update", { toolCallId: ctrlA, status: "completed" });
		tx.pushToolUpdate("tool_call_update", { toolCallId: allocatorLookalike, status: "completed" });
		tx.pushToolUpdate("tool_call_update", { toolCallId: legacyHashAlias, status: "failed" });
		inc = stepIncrementalRead(tx, inc);

		// Before opaqueId settles, opaqueId must STILL be requested while legacyHashAlias is already failed!
		const midTools = inc.items.filter((i) => i.kind === "tool");
		expect(midTools).toHaveLength(5);
		expect(midTools.find((t) => t.name === "fs_read")?.status).toBe("requested");
		expect(midTools.find((t) => t.name === "shell_exec")?.status).toBe("failed");

		tx.pushToolUpdate("tool_call_update", { toolCallId: opaqueId, status: "completed" });
		tx.pushRunEnded("end_turn");
		inc = stepIncrementalRead(tx, inc);

		const full = readAndReduceAll(tx);
		for (const state of [inc, full]) {
			const tools = state.items.filter((i) => i.kind === "tool");
			expect(tools).toHaveLength(5);
			// All 5 projected callIds must be distinct, wire-safe, and non-null.
			const callIds = tools.map((t) => t.callId);
			expect(new Set(callIds).size).toBe(5);
			for (const cid of callIds) expect(cid).toMatch(/^acp-t1-\d+$/);

			const alpha = tools.find((t) => t.name === "fs_read")!;
			const beta = tools.find((t) => t.name === "shell_exec")!;
			const gamma = tools.find((t) => t.name === "fs_edit")!;
			const controls = tools.filter((t) => t.name === "read");

			expect(alpha.status).toBe("completed");
			expect(alpha.fields).toEqual([{ label: "Path", state: "reported", text: "/repo/alpha.ts" }]);
			expect(beta.status).toBe("failed");
			expect(beta.fields).toEqual([{ label: "Command", state: "reported", text: "npm run beta" }]);
			expect(gamma.status).toBe("completed");
			expect(gamma.fields).toEqual([{ label: "Path", state: "reported", text: "/repo/gamma.ts" }]);

			expect(controls).toHaveLength(2);
			expect(controls.map((c) => c.status).sort()).toEqual(["completed", "failed"]);
			expect(controls.map((c) => (c.fields[0] && "text" in c.fields[0] ? c.fields[0].text : "")).sort()).toEqual([
				"/repo/ctrl-a.ts",
				"/repo/ctrl-b.ts",
			]);
		}

		// Native permission targeting retains the EXACT native toolCallId verbatim (unchanged by projection).
		const permA = parseAcpPermissionRequestV0({
			requestId: "acp-perm:1",
			request: {
				sessionId: "sess-1",
				toolCall: { toolCallId: opaqueId, title: "Read alpha", kind: "read" },
				options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }],
			},
			source: "acp-live",
			sessionKey: "acp-live:sess-1",
			instanceId: "inst-1",
		});
		const permB = parseAcpPermissionRequestV0({
			requestId: "acp-perm:2",
			request: {
				sessionId: "sess-1",
				toolCall: { toolCallId: legacyHashAlias, title: "Run beta", kind: "execute" },
				options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }],
			},
			source: "acp-live",
			sessionKey: "acp-live:sess-1",
			instanceId: "inst-1",
		});
		expect(permA.toolCallId).toBe(opaqueId);
		expect(permB.toolCallId).toBe(legacyHashAlias);
		expect(permA.toolCallId).not.toBe(permB.toolCallId);
	});
});

// ===============================================================================================================
// D02 — Valid ACP v1 partial metadata updates
// ===============================================================================================================

describe("D02 — Valid partial metadata updates", () => {
	it("applies partial name, kind, title, and location patches while preserving status and withholding raw fields", () => {
		const tx = new AcpLiveTranscriptV0();
		let inc = makePairedAcpState();
		tx.pushRunStarted();

		// 1. Initial tool_call with minimal metadata and raw secret payload (must be withheld).
		tx.pushToolUpdate("tool_call", {
			toolCallId: "patch_call_1",
			title: "Initial step",
			status: "pending",
			rawInput: { secret: "SECRET_RAW_INPUT_DO_NOT_LEAK" },
			content: [{ type: "content", content: { type: "text", text: "SECRET_CONTENT_DO_NOT_LEAK" } }],
		});
		inc = stepIncrementalRead(tx, inc);
		expect(inc.items.filter((i) => i.kind === "tool")).toMatchObject([
			{ name: "Initial_step", category: "other", status: "requested", fields: [] },
		]);

		// 2. Partial update with omitted status: sets programmatic name, kind, and locations -> stays `requested`!
		tx.pushToolUpdate("tool_call_update", {
			toolCallId: "patch_call_1",
			name: "fs_read",
			kind: "read",
			locations: [{ path: "/repo/first.ts" }],
		});
		inc = stepIncrementalRead(tx, inc);
		expect(inc.items.filter((i) => i.kind === "tool")).toMatchObject([
			{
				name: "fs_read",
				category: "file-read",
				status: "requested",
				fields: [{ label: "Path", state: "reported", text: "/repo/first.ts" }],
			},
		]);

		// 3. Transition to in_progress with null name/locations (per ACP v1, null leaves name & locations unchanged!).
		tx.pushToolUpdate("tool_call_update", {
			toolCallId: "patch_call_1",
			status: "in_progress",
			name: null,
			locations: null,
		});
		inc = stepIncrementalRead(tx, inc);
		expect(inc.items.filter((i) => i.kind === "tool")).toMatchObject([
			{
				name: "fs_read",
				category: "file-read",
				status: "running",
				fields: [{ label: "Path", state: "reported", text: "/repo/first.ts" }],
			},
		]);

		// 4. Repeated in_progress carrying category + title + locations replacement (`locations: []` clears Path!).
		tx.pushToolUpdate("tool_call_update", {
			toolCallId: "patch_call_1",
			status: "in_progress",
			kind: "execute",
			title: "npm run lint",
			locations: [],
		});
		inc = stepIncrementalRead(tx, inc);
		expect(inc.items.filter((i) => i.kind === "tool")).toMatchObject([
			{
				name: "fs_read",
				category: "command",
				status: "running",
				fields: [{ label: "Command", state: "reported", text: "npm run lint" }],
			},
		]);

		// 5. Settlement with rawOutput (must stay withheld).
		tx.pushToolUpdate("tool_call_update", {
			toolCallId: "patch_call_1",
			status: "completed",
			rawOutput: { secret: "SECRET_RAW_OUTPUT_DO_NOT_LEAK" },
		});
		inc = stepIncrementalRead(tx, inc);
		expect(inc.items.filter((i) => i.kind === "tool")).toMatchObject([
			{
				name: "fs_read",
				category: "command",
				status: "completed",
				fields: [{ label: "Command", state: "reported", text: "npm run lint" }],
			},
		]);

		// 6. Post-settlement metadata-only patch (omitted status): updates location WITHOUT reopening settled tool!
		tx.pushToolUpdate("tool_call_update", {
			toolCallId: "patch_call_1",
			locations: [{ path: "/repo/summary.log" }],
		});
		tx.pushRunEnded("end_turn");
		inc = stepIncrementalRead(tx, inc);

		const full = readAndReduceAll(tx);
		for (const state of [inc, full]) {
			const tools = state.items.filter((i) => i.kind === "tool");
			expect(tools).toHaveLength(1);
			expect(tools[0]).toMatchObject({
				name: "fs_read",
				category: "command",
				status: "completed",
				fields: [
					{ label: "Path", state: "reported", text: "/repo/summary.log" },
					{ label: "Command", state: "reported", text: "npm run lint" },
				],
			});
		}

		// Raw inputs/outputs/content must NEVER appear in the wire projection.
		const serialized = JSON.stringify(tx.view(0));
		expect(serialized).not.toContain("SECRET_RAW_INPUT_DO_NOT_LEAK");
		expect(serialized).not.toContain("SECRET_RAW_OUTPUT_DO_NOT_LEAK");
		expect(serialized).not.toContain("SECRET_CONTENT_DO_NOT_LEAK");
	});
});

// ===============================================================================================================
// D03 — Idempotent lifecycle, contradictions, capacity degradation, turn reset & generated sequence tests
// ===============================================================================================================

describe("D03 — Idempotent lifecycle, contradictions, capacity bounds, and generated sequences", () => {
	it("handles idempotent repeats, regressive reopen attempts, and contradictory terminal outcomes honestly", () => {
		const tx = new AcpLiveTranscriptV0();
		tx.pushRunStarted();

		// 1. Idempotent repeated pending / running / completed produces zero duplicate rows.
		tx.pushToolUpdate("tool_call", { toolCallId: "idem_1", kind: "read", title: "r", status: "pending" });
		tx.pushToolUpdate("tool_call", { toolCallId: "idem_1", kind: "read", title: "r", status: "pending" });
		tx.pushToolUpdate("tool_call_update", { toolCallId: "idem_1", status: "in_progress" });
		tx.pushToolUpdate("tool_call_update", { toolCallId: "idem_1", status: "in_progress" });
		tx.pushToolUpdate("tool_call_update", { toolCallId: "idem_1", status: "completed" });
		tx.pushToolUpdate("tool_call_update", { toolCallId: "idem_1", status: "completed" });

		// 2. First-observed terminal report (no prior pending/running) emits honestly without inventing a start.
		tx.pushToolUpdate("tool_call_update", {
			toolCallId: "late_terminal",
			kind: "execute",
			title: "already_done",
			status: "completed",
		});

		// 3. Regressive reopen attempt (`completed -> in_progress`) must NEVER reopen and emits anomaly notice.
		tx.pushToolUpdate("tool_call_update", { toolCallId: "idem_1", status: "in_progress", title: "hijack" });

		// 4. Contradictory terminal report (`completed -> failed`) degrades to `unknown` (`outcome unavailable`) + anomaly.
		tx.pushToolUpdate("tool_call", { toolCallId: "contra_1", kind: "execute", title: "deploy", status: "pending" });
		tx.pushToolUpdate("tool_call_update", { toolCallId: "contra_1", status: "completed" });
		tx.pushToolUpdate("tool_call_update", { toolCallId: "contra_1", status: "failed" });
		// Subsequent attempt to re-claim completed stays `unknown`.
		tx.pushToolUpdate("tool_call_update", { toolCallId: "contra_1", status: "completed" });

		// 5. Still-open tool at turn end is honestly closed as `unknown` (never stuck `running`).
		tx.pushToolUpdate("tool_call", {
			toolCallId: "abandoned_1",
			kind: "read",
			title: "hanging",
			status: "in_progress",
		});

		tx.pushRunEnded("end_turn");

		const state = readAndReduceAll(tx);
		const tools = state.items.filter((i) => i.kind === "tool");
		expect(tools).toHaveLength(4);
		expect(tools.map((t) => [t.name, t.status])).toEqual([
			["read", "completed"], // idem_1 stayed completed despite reopen attempt
			["execute", "completed"], // late_terminal admitted honestly
			["execute", "unknown"], // contra_1 degraded to unknown on completed -> failed contradiction
			["read", "unknown"], // abandoned_1 closed honestly at turn end
		]);
		const anomalies = state.items.filter((i) => i.kind === "activity" && i.name === "tool_lifecycle_anomaly");
		expect(anomalies.length).toBeGreaterThanOrEqual(2);
	});

	it("bounds retained state at capacity, signals degradation explicitly, and restores cleanly on a fresh turn", () => {
		const tx = new AcpLiveTranscriptV0(undefined, {
			maxActive: 3,
			maxSettled: 4,
			maxNativeIdBytes: 128,
			maxSingleNativeIdBytes: 32,
		});

		tx.pushRunStarted();
		// Admit 3 active calls (fills maxActive = 3).
		for (let i = 0; i < 3; i += 1) {
			tx.pushToolUpdate("tool_call", { toolCallId: `act_${i}`, kind: "read", title: `r${i}`, status: "pending" });
		}
		// 4th open call exceeds active capacity -> triggers degradation, emits `unknown` with callId=null (never stuck running),
		// and does NOT evict act_0..act_2!
		tx.pushToolUpdate("tool_call", {
			toolCallId: "overflow_open",
			kind: "execute",
			title: "ovf",
			status: "in_progress",
		});
		// Oversized single native ID (> 32 bytes) is never retained in exact ID storage.
		tx.pushToolUpdate("tool_call", { toolCallId: "z".repeat(80), kind: "read", title: "huge", status: "pending" });

		const statsMid = tx.toolTrackingStats();
		expect(statsMid.activeCount).toBe(3);
		expect(statsMid.retainedNativeIdBytes).toBeLessThanOrEqual(128);
		expect(statsMid.degraded).toBe(true);
		expect(tx.view(0).descriptor.observation.stableCallIdentity).toBe("unknown");
		expect(tx.view(0).descriptor.observation.toolBoundaries).toBe("unknown");

		// Original 3 active calls must still settle independently and cleanly!
		tx.pushToolUpdate("tool_call_update", { toolCallId: "act_0", status: "completed" });
		tx.pushToolUpdate("tool_call_update", { toolCallId: "act_1", status: "failed" });
		tx.pushToolUpdate("tool_call_update", { toolCallId: "act_2", status: "completed" });
		tx.pushRunEnded("end_turn");

		const turn1State = readAndReduceAll(tx);
		expect(turn1State.items.filter((i) => i.kind === "activity" && i.name === "tool_tracking_degraded")).toHaveLength(
			1,
		);
		const t1Tools = turn1State.items.filter((i) => i.kind === "tool");
		// No row left stuck `running` or `requested`!
		expect(t1Tools.every((t) => t.status !== "running" && t.status !== "requested")).toBe(true);
		expect(t1Tools.filter((t) => t.callId === null).every((t) => t.status === "unknown")).toBe(true);

		// Turn 2: fresh turn restores normal non-degraded correlation with disjoint `acp-t2-*` refs and zero stale leakage!
		tx.pushRunStarted();
		expect(tx.toolTrackingStats().degraded).toBe(false);
		tx.pushToolUpdate("tool_call", { toolCallId: "act_0", kind: "read", title: "fresh", status: "pending" });
		tx.pushToolUpdate("tool_call_update", { toolCallId: "act_0", status: "completed" });
		tx.pushRunEnded("end_turn");

		expect(tx.toolTrackingStats().degraded).toBe(false);
		expect(tx.view(0).descriptor.observation.stableCallIdentity).toBe("observed");
		expect(tx.view(0).descriptor.observation.toolBoundaries).toBe("observed");
		const allTools = readAndReduceAll(tx).items.filter((i) => i.kind === "tool");
		const turn2Tool = allTools.find((t) => t.turn === 2)!;
		expect(turn2Tool.status).toBe("completed");
		expect(turn2Tool.callId).toBe("acp-t2-1");
	});

	it("folds ACP tool updates into one completed row even when the original first occurrence was evicted from the 400-item ring buffer", () => {
		const tx = new AcpLiveTranscriptV0();
		tx.pushRunStarted();
		tx.pushToolUpdate("tool_call", {
			toolCallId: "evicted_origin_call",
			name: "shell_exec",
			kind: "execute",
			title: "long build",
			status: "pending",
		});
		// Push 400 plan reports so the initial pending tool item leaves the broker's 400-item ring buffer.
		for (let i = 0; i < 400; i += 1) {
			tx.pushPlanUpdate({ entries: [{ content: `step-${i}`, priority: "medium", status: "in_progress" }] });
		}
		tx.pushToolUpdate("tool_call_update", {
			toolCallId: "evicted_origin_call",
			status: "in_progress",
			title: "long build (50%)",
		});
		tx.pushToolUpdate("tool_call_update", {
			toolCallId: "evicted_origin_call",
			status: "completed",
			title: "long build (done)",
		});
		tx.pushRunEnded("end_turn");

		expect(tx.view(0).evicted).toBeGreaterThan(0);
		const reduced = readAndReduceAll(tx);
		const tools = reduced.items.filter((i) => i.kind === "tool");
		expect(tools).toHaveLength(1);
		expect(tools[0]).toMatchObject({
			name: "shell_exec",
			category: "command",
			status: "completed",
			fields: [{ label: "Command", state: "reported", text: "long build (done)" }],
		});
	});

	it("preserves all lifecycle, identity, bound, and incremental/full agreement invariants across 20 seeded generated sequences", () => {
		// Mulberry32 deterministic PRNG so any failure is 100% reproducible by seed.
		const mulberry32 = (seed: number) => {
			let a = seed >>> 0;
			return () => {
				a = (a + 0x6d2b79f5) >>> 0;
				let t = Math.imul(a ^ (a >>> 15), 1 | a);
				t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
				return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
			};
		};

		const nativePool = [
			"call/1",
			`acp-ref:${createHash("sha256").update("call/1").digest("hex").slice(0, 48)}`,
			"acp-t1-1",
			"acp-t2-1",
			"read_a",
			"read_b",
			"tool with spaces & emoji 🚀",
			"x".repeat(90), // exceeds test maxSingleNativeIdBytes=64
			"c_alpha",
			"c_beta",
			"c_gamma",
			"c_delta",
		];
		const statuses = ["pending", "in_progress", "completed", "failed", null, undefined] as const;
		const kinds = ["read", "edit", "execute", "search", "other", null, undefined] as const;
		const names = ["fs_read", "shell", "search_code", null, undefined] as const;
		const titles = ["Run check", "Read 漢語 file", "Build step", null, undefined] as const;

		for (const seed of Array.from({ length: 20 }, (_, i) => 101 + i)) {
			const rand = mulberry32(seed);
			const pick = <T>(arr: readonly T[]): T => arr[Math.floor(rand() * arr.length)]!;
			const limits = { maxActive: 6, maxSettled: 8, maxNativeIdBytes: 512, maxSingleNativeIdBytes: 64 };
			const tx = new AcpLiveTranscriptV0(undefined, limits);
			let incState = makePairedAcpState();

			for (let turn = 1; turn <= 3; turn += 1) {
				tx.pushRunStarted();
				incState = stepIncrementalRead(tx, incState);

				const projectedPerNative = new Map<string, string>();
				const nativePerProjected = new Map<string, string>();

				const steps = 40 + Math.floor(rand() * 35);
				for (let step = 0; step < steps; step += 1) {
					const variant = rand() < 0.35 ? "tool_call" : "tool_call_update";
					const nativeId = pick(nativePool);
					const status = pick(statuses);
					const kind = pick(kinds);
					const name = pick(names);
					const title = pick(titles);
					const locChoice = rand();
					const locations =
						locChoice < 0.25
							? [{ path: `/ws/file_${Math.floor(rand() * 5)}.ts` }]
							: locChoice < 0.4
								? []
								: locChoice < 0.55
									? null
									: undefined;

					const update: Record<string, unknown> = { toolCallId: nativeId };
					if (status !== undefined) update.status = status;
					if (kind !== undefined) update.kind = kind;
					if (name !== undefined) update.name = name;
					if (title !== undefined) update.title = title;
					else if (variant === "tool_call") update.title = "default title";
					if (locations !== undefined) update.locations = locations;

					const beforeSeq = tx.watermark;
					tx.pushToolUpdate(variant, update);

					// Invariant: bounds always respected!
					const stats = tx.toolTrackingStats();
					expect(stats.activeCount, `seed=${seed} turn=${turn} step=${step}`).toBeLessThanOrEqual(
						limits.maxActive,
					);
					expect(stats.settledCount, `seed=${seed} turn=${turn} step=${step}`).toBeLessThanOrEqual(
						limits.maxSettled,
					);
					expect(stats.retainedNativeIdBytes, `seed=${seed} turn=${turn} step=${step}`).toBeLessThanOrEqual(
						limits.maxNativeIdBytes,
					);

					// Invariant: distinct native IDs never share an admitted projected callId!
					const newlyAdded = tx.view(beforeSeq).items.filter((i) => i.kind === "tool");
					for (const item of newlyAdded) {
						if (item.callId !== null) {
							const existingNative = nativePerProjected.get(item.callId);
							if (existingNative !== undefined) {
								expect(existingNative, `seed=${seed} projected alias`).toBe(nativeId);
							} else {
								nativePerProjected.set(item.callId, nativeId);
							}
							const existingProj = projectedPerNative.get(nativeId);
							if (existingProj !== undefined) {
								// If not evicted from settled cache, same native ID keeps same projected ref.
								if (!stats.settledEvicted) {
									expect(item.callId, `seed=${seed} native identity drift`).toBe(existingProj);
								}
							} else {
								projectedPerNative.set(nativeId, item.callId);
							}
						}
					}

					if (step % 3 === 0) {
						incState = stepIncrementalRead(tx, incState);
					}
				}

				tx.pushRunEnded("end_turn");
				incState = stepIncrementalRead(tx, incState);

				// Invariant: after turn end, NO tool row from this turn remains stuck `running` or `requested`!
				const turnTools = incState.items.filter((i) => i.kind === "tool").filter((i) => i.turn === turn);
				for (const t of turnTools) {
					expect(
						t.status === "completed" || t.status === "failed" || t.status === "unknown",
						`seed=${seed} turn=${turn} stuck open status=${t.status}`,
					).toBe(true);
				}

				// Invariant: no two reduced tool rows share the same non-null projected callId!
				const seenCallIds = new Set<string>();
				for (const t of incState.items.filter((i) => i.kind === "tool")) {
					if (t.callId !== null) {
						expect(seenCallIds.has(t.callId), `seed=${seed} duplicate row for ${t.callId}`).toBe(false);
						seenCallIds.add(t.callId);
					}
				}
			}

			// Invariant: when no broker eviction occurred, incremental reduction matches full reduction identically!
			if (tx.view(0).evicted === 0) {
				const fullState = readAndReduceAll(tx);
				expect(incState.items, `seed=${seed} inc vs full mismatch`).toEqual(fullState.items);
			}
		}

		// Sanity-check default exported bounds directly on AcpToolLifecycleReducerV0.
		const defaultReducer = new AcpToolLifecycleReducerV0();
		expect(ACP_TOOL_MAX_ACTIVE_V0).toBe(128);
		expect(ACP_TOOL_MAX_SETTLED_V0).toBe(256);
		expect(ACP_TOOL_MAX_NATIVE_ID_BYTES_V0).toBe(16 * 1024);
		expect(ACP_TOOL_MAX_SINGLE_NATIVE_ID_BYTES_V0).toBe(1024);
		expect(defaultReducer.stats().activeCount).toBe(0);
	});
});

// ===============================================================================================================
// C01 / D03 — Settled identity eviction and explicit correlation uncertainty (ACP-LIVE-REMEDIATION-002)
// ===============================================================================================================

describe("C01 / D03 — Settled identity eviction and explicit correlation uncertainty", () => {
	it("refuses definite terminal outcomes after settled count-budget eviction (256 settled cap) while preserving reported outcomes explicitly", () => {
		// Default production budgets: maxActive=128, maxSettled=256, maxNativeIdBytes=16KiB, maxSingleNativeIdBytes=1KiB.
		const tx = new AcpLiveTranscriptV0();
		tx.pushRunStarted();

		// 1. Establish target completed tool, target failed tool, one active tool, and one first-observed terminal BEFORE eviction.
		tx.pushToolUpdate("tool_call", {
			toolCallId: "count_target_ok",
			name: "fs_read",
			kind: "read",
			title: "Read alpha",
			status: "pending",
			locations: [{ path: "/repo/alpha.ts" }],
		});
		tx.pushToolUpdate("tool_call_update", { toolCallId: "count_target_ok", status: "completed" });

		tx.pushToolUpdate("tool_call", {
			toolCallId: "count_target_fail",
			name: "shell_exec",
			kind: "execute",
			title: "npm test",
			status: "pending",
		});
		tx.pushToolUpdate("tool_call_update", { toolCallId: "count_target_fail", status: "failed" });

		tx.pushToolUpdate("tool_call", {
			toolCallId: "count_active_keep",
			name: "fs_edit",
			kind: "edit",
			title: "Long edit",
			status: "in_progress",
			locations: [{ path: "/repo/live.ts" }],
		});

		// First-observed terminal report BEFORE any identity loss: must be admitted honestly without inventing a start.
		tx.pushToolUpdate("tool_call_update", {
			toolCallId: "first_obs_before_eviction",
			name: "search_code",
			kind: "search",
			title: "rg token",
			status: "completed",
		});

		// 2. Evict `count_target_ok` and `count_target_fail` from `#settled` via 256 legitimate settled fillers
		//    (first 253 single-step terminal fills reach 256 settled with 0 eviction; final 3 open->completed fillers
		//    legitimately evict the oldest 3 settled IDs while total transcript items stay ~275 < 400 so original
		//    rows remain visible in the transcript!).
		for (let i = 0; i < ACP_TOOL_MAX_SETTLED_V0 - 3; i += 1) {
			tx.pushToolUpdate("tool_call", {
				toolCallId: `filler_${i}`,
				kind: "read",
				title: `f${i}`,
				status: "completed",
			});
		}
		for (let i = ACP_TOOL_MAX_SETTLED_V0 - 3; i < ACP_TOOL_MAX_SETTLED_V0; i += 1) {
			tx.pushToolUpdate("tool_call", {
				toolCallId: `filler_${i}`,
				kind: "read",
				title: `f${i}`,
				status: "pending",
			});
			tx.pushToolUpdate("tool_call_update", { toolCallId: `filler_${i}`, status: "completed" });
		}

		const preLateStats = tx.toolTrackingStats();
		expect(preLateStats.activeCount).toBe(1);
		expect(preLateStats.settledCount).toBe(ACP_TOOL_MAX_SETTLED_V0);
		expect(preLateStats.retainedNativeIdBytes).toBeLessThanOrEqual(ACP_TOOL_MAX_NATIVE_ID_BYTES_V0);
		expect(preLateStats.settledEvicted).toBe(true);
		expect(preLateStats.degraded).toBe(false);
		expect(tx.view(0).evicted).toBe(0);

		// 3. Submit late ambiguous reports for evicted IDs:
		//    - late duplicate completion
		//    - late contradictory failure (with Path)
		//    - late duplicate failure
		//    - late metadata-only updates (omitted status + null status)
		//    - late regressive pending & running updates
		tx.pushToolUpdate("tool_call_update", { toolCallId: "count_target_ok", status: "completed" });
		tx.pushToolUpdate("tool_call_update", {
			toolCallId: "count_target_ok",
			kind: "read",
			status: "failed",
			locations: [{ path: "/repo/late-fail.ts" }],
		});
		tx.pushToolUpdate("tool_call_update", { toolCallId: "count_target_fail", status: "failed" });
		tx.pushToolUpdate("tool_call_update", {
			toolCallId: "count_target_ok",
			title: "should not rewrite",
			locations: [{ path: "/repo/meta-patch.ts" }],
		});
		tx.pushToolUpdate("tool_call_update", {
			toolCallId: "count_target_ok",
			status: null,
			locations: [{ path: "/repo/meta-null.ts" }],
		});
		tx.pushToolUpdate("tool_call_update", { toolCallId: "count_target_ok", status: "pending" });
		tx.pushToolUpdate("tool_call_update", { toolCallId: "count_target_ok", status: "in_progress" });

		// 4. Genuinely new tool creation following history eviction + settling the known active tool!
		tx.pushToolUpdate("tool_call", {
			toolCallId: "new_after_eviction",
			name: "fs_edit",
			kind: "edit",
			title: "New edit",
			status: "pending",
			locations: [{ path: "/repo/new.ts" }],
		});
		tx.pushToolUpdate("tool_call_update", { toolCallId: "new_after_eviction", status: "completed" });
		tx.pushToolUpdate("tool_call_update", { toolCallId: "count_active_keep", status: "completed" });

		const postLateStats = tx.toolTrackingStats();
		expect(postLateStats.activeCount).toBe(0);
		expect(postLateStats.settledCount).toBeLessThanOrEqual(ACP_TOOL_MAX_SETTLED_V0);
		expect(postLateStats.retainedNativeIdBytes).toBeLessThanOrEqual(ACP_TOOL_MAX_NATIVE_ID_BYTES_V0);
		expect(postLateStats.degraded).toBe(true);
		expect(postLateStats.degradedReason).toBe("settled-history-evicted");

		// Descriptor honesty during degraded Turn 1:
		const degradedDesc = tx.view(0).descriptor;
		expect(degradedDesc.observation.stableCallIdentity).toBe("unknown");
		expect(degradedDesc.observation.toolBoundaries).toBe("unknown");

		tx.pushRunEnded("end_turn");

		// Verify through production wire reader AND Studio reducer against INDEPENDENT expected outcomes!
		const state = readAndReduceAll(tx);
		const tools = state.items.filter((i) => i.kind === "tool");
		const activities = state.items.filter((i) => i.kind === "activity");

		// Independent expected tool count: 4 initial + 256 fillers + 1 genuinely new tool = 261 (ZERO manufactured tool rows!).
		expect(tools).toHaveLength(261);

		// Historical outcomes must NOT be silently rewritten:
		expect(tools[0]).toMatchObject({
			callId: "acp-t1-1",
			name: "fs_read",
			category: "file-read",
			status: "completed",
			fields: [{ label: "Path", state: "reported", text: "/repo/alpha.ts" }],
		});
		expect(tools[1]).toMatchObject({
			callId: "acp-t1-2",
			name: "shell_exec",
			category: "command",
			status: "failed",
			fields: [{ label: "Command", state: "reported", text: "npm test" }],
		});
		// Known active tool settled cleanly on its original identity:
		expect(tools[2]).toMatchObject({
			callId: "acp-t1-3",
			name: "fs_edit",
			category: "file-change",
			status: "completed",
			fields: [{ label: "Path", state: "reported", text: "/repo/live.ts" }],
		});
		// First-observed terminal BEFORE eviction admitted cleanly as definite completed:
		expect(tools[3]).toMatchObject({
			callId: "acp-t1-4",
			name: "search_code",
			category: "retrieval",
			status: "completed",
		});
		// Genuinely new tool created after eviction admitted cleanly and settled:
		expect(tools[260]).toMatchObject({
			callId: "acp-t1-261",
			name: "fs_edit",
			category: "file-change",
			status: "completed",
			fields: [{ label: "Path", state: "reported", text: "/repo/new.ts" }],
		});

		// Late ambiguous reports preserved explicitly as uncorrelated activities (never definite tool occurrences!):
		expect(activities.map((a) => [a.name, a.status, a.nativeRef, a.fields])).toEqual([
			["tool_tracking_degraded", "reported", null, []],
			["uncorrelated_tool_completed", "unknown", null, []],
			[
				"uncorrelated_tool_failed",
				"unknown",
				null,
				[{ label: "Path", state: "reported", text: "/repo/late-fail.ts" }],
			],
			["uncorrelated_tool_failed", "unknown", null, []],
			[
				"uncorrelated_tool_update",
				"reported",
				null,
				[{ label: "Path", state: "reported", text: "/repo/meta-patch.ts" }],
			],
			[
				"uncorrelated_tool_update",
				"reported",
				null,
				[{ label: "Path", state: "reported", text: "/repo/meta-null.ts" }],
			],
			["uncorrelated_tool_update", "unknown", null, []],
			["uncorrelated_tool_update", "unknown", null, []],
		]);

		// 5. Fresh-turn recovery restores normal correlation and descriptor confidence!
		tx.pushRunStarted();
		expect(tx.toolTrackingStats().degraded).toBe(false);
		expect(tx.toolTrackingStats().settledEvicted).toBe(false);
		tx.pushToolUpdate("tool_call", {
			toolCallId: "count_target_ok",
			name: "fs_read",
			kind: "read",
			status: "pending",
		});
		tx.pushToolUpdate("tool_call_update", { toolCallId: "count_target_ok", status: "completed" });
		tx.pushRunEnded("end_turn");

		expect(tx.view(0).descriptor.observation.stableCallIdentity).toBe("observed");
		expect(tx.view(0).descriptor.observation.toolBoundaries).toBe("observed");
		const turn2Tools = readAndReduceAll(tx)
			.items.filter((i) => i.kind === "tool")
			.filter((t) => t.turn === 2);
		expect(turn2Tools).toHaveLength(1);
		expect(turn2Tools[0]).toMatchObject({ callId: "acp-t2-1", name: "fs_read", status: "completed" });
	});

	it("refuses definite terminal outcomes after settled native-ID byte-budget eviction (1,024-byte IDs vs 16 KiB budget) and preserves exact native permission IDs", () => {
		const tx = new AcpLiveTranscriptV0();
		tx.pushRunStarted();

		const make1KiBId = (prefix: string): string => {
			const padLen = ACP_TOOL_MAX_SINGLE_NATIVE_ID_BYTES_V0 - Buffer.byteLength(prefix, "utf8");
			const id = `${prefix}${"k".repeat(padLen)}`;
			expect(Buffer.byteLength(id, "utf8")).toBe(ACP_TOOL_MAX_SINGLE_NATIVE_ID_BYTES_V0);
			return id;
		};

		const targetOkId = make1KiBId("byte_target_ok_");
		const targetFailId = make1KiBId("byte_target_fail_");
		const activeId = make1KiBId("byte_active_keep_");

		tx.pushToolUpdate("tool_call", {
			toolCallId: targetOkId,
			name: "fs_read",
			kind: "read",
			status: "pending",
			locations: [{ path: "/repo/byte-ok.ts" }],
		});
		tx.pushToolUpdate("tool_call_update", { toolCallId: targetOkId, status: "completed" });

		tx.pushToolUpdate("tool_call", {
			toolCallId: targetFailId,
			name: "shell_exec",
			kind: "execute",
			title: "byte-fail-cmd",
			status: "pending",
		});
		tx.pushToolUpdate("tool_call_update", { toolCallId: targetFailId, status: "failed" });

		tx.pushToolUpdate("tool_call", {
			toolCallId: activeId,
			name: "fs_edit",
			kind: "edit",
			status: "in_progress",
			locations: [{ path: "/repo/byte-active.ts" }],
		});

		// 16 distinct 1,024-byte open->completed tools = 16 KiB -> evicts `targetOkId` & `targetFailId` via byte budget
		// while settledCount stays <= 15 (far below 256 count cap!) and transcript stays ~45 items << 400.
		for (let i = 0; i < 16; i += 1) {
			const fillerId = make1KiBId(`byte_filler_${i}_`);
			tx.pushToolUpdate("tool_call", {
				toolCallId: fillerId,
				kind: "read",
				status: "pending",
			});
			tx.pushToolUpdate("tool_call_update", { toolCallId: fillerId, status: "completed" });
		}

		const stats = tx.toolTrackingStats();
		expect(stats.activeCount).toBe(1);
		expect(stats.settledCount).toBeLessThan(20);
		expect(stats.retainedNativeIdBytes).toBeLessThanOrEqual(ACP_TOOL_MAX_NATIVE_ID_BYTES_V0);
		expect(stats.settledEvicted).toBe(true);
		expect(stats.degraded).toBe(false);
		expect(tx.view(0).evicted).toBe(0);

		// Late duplicate completion, contradictory failure, duplicate failure, metadata-only, and regressive updates:
		tx.pushToolUpdate("tool_call_update", { toolCallId: targetOkId, status: "completed" });
		tx.pushToolUpdate("tool_call_update", { toolCallId: targetOkId, status: "failed" });
		tx.pushToolUpdate("tool_call_update", { toolCallId: targetFailId, status: "failed" });
		tx.pushToolUpdate("tool_call_update", {
			toolCallId: targetOkId,
			locations: [{ path: "/repo/byte-late-meta.ts" }],
		});
		tx.pushToolUpdate("tool_call_update", { toolCallId: targetOkId, status: "pending" });
		tx.pushToolUpdate("tool_call_update", { toolCallId: targetOkId, status: "in_progress" });

		// Genuinely new 1 KiB tool creation + settling active 1 KiB tool:
		const freshAfterByteEviction = make1KiBId("byte_fresh_");
		tx.pushToolUpdate("tool_call", {
			toolCallId: freshAfterByteEviction,
			name: "fs_read",
			kind: "read",
			status: "pending",
		});
		tx.pushToolUpdate("tool_call_update", { toolCallId: freshAfterByteEviction, status: "completed" });
		tx.pushToolUpdate("tool_call_update", { toolCallId: activeId, status: "completed" });
		tx.pushRunEnded("end_turn");

		const state = readAndReduceAll(tx);
		const tools = state.items.filter((i) => i.kind === "tool");
		const activities = state.items.filter((i) => i.kind === "activity");

		// Independent expected count: 3 initial + 16 fillers + 1 fresh = 20 tools (ZERO fabricated tool rows!).
		expect(tools).toHaveLength(20);
		expect(tools[0]).toMatchObject({
			callId: "acp-t1-1",
			name: "fs_read",
			status: "completed",
			fields: [{ label: "Path", state: "reported", text: "/repo/byte-ok.ts" }],
		});
		expect(tools[1]).toMatchObject({
			callId: "acp-t1-2",
			name: "shell_exec",
			status: "failed",
			fields: [{ label: "Command", state: "reported", text: "byte-fail-cmd" }],
		});
		expect(tools[2]).toMatchObject({
			callId: "acp-t1-3",
			name: "fs_edit",
			status: "completed",
			fields: [{ label: "Path", state: "reported", text: "/repo/byte-active.ts" }],
		});
		expect(tools[19]).toMatchObject({ callId: "acp-t1-20", name: "fs_read", status: "completed" });

		expect(activities.map((a) => [a.name, a.status, a.nativeRef])).toEqual([
			["tool_tracking_degraded", "reported", null],
			["uncorrelated_tool_completed", "unknown", null],
			["uncorrelated_tool_failed", "unknown", null],
			["uncorrelated_tool_failed", "unknown", null],
			["uncorrelated_tool_update", "reported", null],
			["uncorrelated_tool_update", "unknown", null],
			["uncorrelated_tool_update", "unknown", null],
		]);

		// Native permission targeting stays independent of projected `acp-t1-*` identity (and remains display-bounded at 256 chars):
		const permCount = parseAcpPermissionRequestV0({
			requestId: "acp-perm:count-1",
			request: {
				sessionId: "sess-1",
				toolCall: { toolCallId: "count_target_ok", title: "Read alpha", kind: "read" },
				options: [{ optionId: "allow", name: "Allow once", kind: "allow_once" }],
			},
			source: "acp-live",
			sessionKey: "acp-live:sess-1",
			instanceId: "inst-1",
		});
		expect(permCount.toolCallId).toBe("count_target_ok");
		expect(permCount.toolCallId).not.toBe("acp-t1-1");

		const perm = parseAcpPermissionRequestV0({
			requestId: "acp-perm:byte-1",
			request: {
				sessionId: "sess-1",
				toolCall: { toolCallId: targetOkId, title: "Read byte-ok", kind: "read" },
				options: [{ optionId: "allow", name: "Allow once", kind: "allow_once" }],
			},
			source: "acp-live",
			sessionKey: "acp-live:sess-1",
			instanceId: "inst-1",
		});
		expect(perm.toolCallId).toBe(targetOkId.slice(0, 256));
		expect(perm.toolCallId).not.toBe("acp-t1-1");
	});
});

// ===============================================================================================================
// C04 — Retention consistency across Studio readers (ACP-LIVE-REMEDIATION-002)
// ===============================================================================================================

describe("C04 — Studio folded-row retention consistency across reader schedules", () => {
	it("retains both refreshed tool rows consistently across early, mid, late-joining, and fresh readers at watermark 412", () => {
		// Exact Sol reproduction:
		//   seq 1:       run started
		//   seq 2:       Tool A (same-name `fs_read`, pending, Path `/repo/a.ts`, occ 2, callId `acp-t1-1`)
		//   seq 3:       Tool B (same-name `fs_read`, pending, Path `/repo/b.ts`, occ 3, callId `acp-t1-2`)
		//   seq 4..405:  402 plan updates (evicts seq 1..5 from 400-item producer ring -> both initial tools evicted!)
		//   seq 406:     Tool A in_progress, locations: [] (Path cleared!)
		//   seq 407:     Tool B in_progress, locations: [{ path: "/repo/b-updated.ts" }] (metadata replaced!)
		//   seq 408:     Tool B completed (reverse-order settlement!)
		//   seq 409:     Tool A failed
		//   seq 410:     tool_lifecycle_anomaly (from contradictory Tool B failed)
		//   seq 411:     Tool B unknown (degraded from completed -> failed)
		//   seq 412:     run ended
		const tx = new AcpLiveTranscriptV0();
		tx.pushRunStarted(); // seq 1
		tx.pushToolUpdate("tool_call", {
			toolCallId: "same_a",
			name: "fs_read",
			kind: "read",
			status: "pending",
			locations: [{ path: "/repo/a.ts" }],
		}); // seq 2
		tx.pushToolUpdate("tool_call", {
			toolCallId: "same_b",
			name: "fs_read",
			kind: "read",
			status: "pending",
			locations: [{ path: "/repo/b.ts" }],
		}); // seq 3

		// Push first 4 plans (seq 4..7) so Early Reader holds 7 items before producer eviction:
		// Page 1 (+200) -> 207 items, Page 2 (+195 new entries + 5 folded updates) -> 402 items -> trims 2 items!
		// Under the old array-index trimmer (`items.slice(2)`), `run(1)` and refreshed `toolA(2)` were evicted, leaving
		// only `toolB(3)`! Under evidence-recency trimming, `run(1)` and `plan(4)` are evicted while BOTH refreshed tools stay!
		for (let i = 0; i < 4; i += 1) {
			tx.pushPlanUpdate({ entries: [{ content: `plan-${i}`, priority: "medium", status: "in_progress" }] });
		}
		let earlyReader = stepIncrementalRead(tx, makePairedAcpState());
		expect(earlyReader.watermark).toBe(7);
		expect(earlyReader.items).toHaveLength(7);

		// Push remaining 398 plans -> 402 plans total (seq 4..405); both initial tool snapshots evicted from producer ring!
		for (let i = 4; i < 402; i += 1) {
			tx.pushPlanUpdate({ entries: [{ content: `plan-${i}`, priority: "medium", status: "in_progress" }] });
		}
		expect(tx.watermark).toBe(405);
		expect(tx.view(0).firstSeq).toBe(6);

		// Late-joining reader connects AFTER initial tool occurrence eviction (at seq 405, 2 cursor pages).
		let lateReader = stepIncrementalRead(tx, makePairedAcpState());
		expect(lateReader.watermark).toBe(405);
		expect(lateReader.items.filter((i) => i.kind === "tool")).toHaveLength(0);

		// Mid-trace incremental reader that also read at seq 5 and now catches up at seq 405:
		let earlyMidReader = stepIncrementalRead(tx, earlyReader);
		expect(earlyMidReader.watermark).toBe(405);

		// Now emit path-clear, metadata replacement, reverse settlement, contradictory terminal report, and run end!
		tx.pushToolUpdate("tool_call_update", { toolCallId: "same_a", status: "in_progress", locations: [] }); // seq 406
		tx.pushToolUpdate("tool_call_update", {
			toolCallId: "same_b",
			status: "in_progress",
			locations: [{ path: "/repo/b-updated.ts" }],
		}); // seq 407
		tx.pushToolUpdate("tool_call_update", { toolCallId: "same_b", status: "completed" }); // seq 408
		tx.pushToolUpdate("tool_call_update", { toolCallId: "same_a", status: "failed" }); // seq 409
		tx.pushToolUpdate("tool_call_update", { toolCallId: "same_b", status: "failed" }); // seq 410 (anomaly) + seq 411 (unknown)
		tx.pushRunEnded("end_turn"); // seq 412

		expect(tx.watermark).toBe(412);
		expect(tx.view(0).evicted).toBe(12);
		expect(tx.view(0).firstSeq).toBe(13);

		// Advance Early Reader across TWO explicit cursor pages (Page 1: seq 13..212 with more=true, Page 2: seq 213..412).
		const earlyPage1Raw = tx.view(earlyReader.watermark);
		expect(earlyPage1Raw.more).toBe(true);
		expect(earlyPage1Raw.items).toHaveLength(200);
		const earlyPage1Wire = readWorkbenchTranscript({
			schemaVersion: LIVE_TRANSCRIPT_SCHEMA_V3,
			launchId: LAUNCH,
			...earlyPage1Raw,
		})!;
		earlyReader = reduceWorkbench(earlyReader, {
			type: "reply",
			reply: { kind: "transcript", record: earlyPage1Wire },
			at: AT,
		});
		expect(earlyReader.watermark).toBe(212);

		const earlyPage2Raw = tx.view(earlyReader.watermark);
		expect(earlyPage2Raw.more).toBe(false);
		expect(earlyPage2Raw.items).toHaveLength(200);
		const earlyPage2Wire = readWorkbenchTranscript({
			schemaVersion: LIVE_TRANSCRIPT_SCHEMA_V3,
			launchId: LAUNCH,
			...earlyPage2Raw,
		})!;
		earlyReader = reduceWorkbench(earlyReader, {
			type: "reply",
			reply: { kind: "transcript", record: earlyPage2Wire },
			at: AT,
		});

		// Advance earlyMidReader and lateReader to watermark 412, plus build a Fresh reader from scratch at watermark 412!
		earlyMidReader = stepIncrementalRead(tx, earlyMidReader);
		lateReader = stepIncrementalRead(tx, lateReader);
		const freshReader = readAndReduceAll(tx);

		// Independent expected tool rows (NOT derived from production reducer!):
		const expectedTools = [
			{
				occurrence: 2,
				callId: "acp-t1-1",
				turn: 1,
				name: "fs_read",
				category: "file-read",
				status: "failed",
				fields: [],
			},
			{
				occurrence: 3,
				callId: "acp-t1-2",
				turn: 1,
				name: "fs_read",
				category: "file-read",
				status: "unknown",
				fields: [{ label: "Path", state: "reported", text: "/repo/b-updated.ts" }],
			},
		];

		for (const [label, reader] of [
			["early-two-page", earlyReader],
			["early-mid-catchup", earlyMidReader],
			["late-joining", lateReader],
			["fresh-final", freshReader],
		] as const) {
			expect(reader.watermark, label).toBe(412);
			expect(reader.items.length, label).toBeLessThanOrEqual(MAX_ITEMS);
			expect(Object.keys(reader.itemEvidenceSeq).length, label).toBeLessThanOrEqual(MAX_ITEMS);

			const tools = reader.items.filter((i) => i.kind === "tool");
			expect(tools, `${label} tool count`).toHaveLength(2);
			expect(
				tools.map((t) => ({
					occurrence: t.occurrence,
					callId: t.callId,
					turn: t.turn,
					name: t.name,
					category: t.category,
					status: t.status,
					fields: t.fields,
				})),
				`${label} tool projection`,
			).toEqual(expectedTools);

			// Anomaly notice preserved on every reader:
			const anomalies = reader.items.filter((i) => i.kind === "activity" && i.name === "tool_lifecycle_anomaly");
			expect(anomalies, `${label} anomaly`).toHaveLength(1);
			expect(anomalies[0]!.seq, `${label} anomaly seq`).toBe(410);
		}

		// Early two-page reader specifically exercised Studio-local trimming (trimmed > 0) while preserving BOTH refreshed
		// tool rows in their original chronological display order (seq 2, seq 3 BEFORE surviving plan rows)!
		expect(earlyReader.trimmed).toBeGreaterThan(0);
		expect(earlyReader.items).toHaveLength(MAX_ITEMS);
		expect(earlyReader.items[0]).toMatchObject({ kind: "tool", seq: 2, occurrence: 2, status: "failed" });
		expect(earlyReader.items[1]).toMatchObject({ kind: "tool", seq: 3, occurrence: 3, status: "unknown" });
		expect(earlyReader.itemEvidenceSeq[2]).toBe(409);
		expect(earlyReader.itemEvidenceSeq[3]).toBe(411);
	});

	it("negative control: evicts genuinely old unrefreshed tool rows while retaining refreshed ones under local bounds", () => {
		const tx = new AcpLiveTranscriptV0();
		tx.pushRunStarted(); // seq 1
		tx.pushToolUpdate("tool_call", {
			toolCallId: "stale_tool",
			name: "fs_read",
			kind: "read",
			status: "completed",
			locations: [{ path: "/repo/stale.ts" }],
		}); // seq 2 (never refreshed again!)
		tx.pushToolUpdate("tool_call", {
			toolCallId: "refreshed_tool",
			name: "shell_exec",
			kind: "execute",
			title: "long task",
			status: "pending",
		}); // seq 3

		let reader = stepIncrementalRead(tx, makePairedAcpState());
		expect(reader.items).toHaveLength(3);

		// Push 404 plans (seq 4..407) + settle `refreshed_tool` at seq 408.
		for (let i = 0; i < 404; i += 1) {
			tx.pushPlanUpdate({ entries: [{ content: `p-${i}`, priority: "low", status: "completed" }] });
		}
		tx.pushToolUpdate("tool_call_update", {
			toolCallId: "refreshed_tool",
			status: "completed",
			title: "long task done",
		}); // seq 408
		tx.pushRunEnded("end_turn"); // seq 409

		reader = stepIncrementalRead(tx, reader);
		expect(reader.items).toHaveLength(MAX_ITEMS);
		expect(reader.trimmed).toBeGreaterThan(0);

		// `stale_tool` (evidence seq 2, never refreshed) MUST be evicted; `refreshed_tool` (evidence seq 408) MUST stay!
		const tools = reader.items.filter((i) => i.kind === "tool");
		expect(tools).toHaveLength(1);
		expect(tools[0]).toMatchObject({
			seq: 3,
			occurrence: 3,
			callId: "acp-t1-2",
			name: "shell_exec",
			status: "completed",
			fields: [{ label: "Command", state: "reported", text: "long task done" }],
		});
		expect(reader.itemEvidenceSeq[2]).toBeUndefined();
		expect(reader.itemEvidenceSeq[3]).toBe(408);
	});

	it("verifies combined settled-eviction, contradiction, and multi-reader retention invariants against an independent reference model across 10 reproducible seeds (201..210)", () => {
		const mulberry32 = (seed: number) => {
			let a = seed >>> 0;
			return () => {
				a = (a + 0x6d2b79f5) >>> 0;
				let t = Math.imul(a ^ (a >>> 15), 1 | a);
				t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
				return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
			};
		};

		for (const seed of Array.from({ length: 10 }, (_, i) => 201 + i)) {
			const rand = mulberry32(seed);
			const limits = { maxActive: 4, maxSettled: 5, maxNativeIdBytes: 256, maxSingleNativeIdBytes: 48 };
			const tx = new AcpLiveTranscriptV0(undefined, limits);

			// Independent reference tracker (does NOT call AcpToolLifecycleReducerV0 or reduceWorkbench):
			// tracks only the ground-truth native IDs that completed early and were guaranteed evicted from `maxSettled=5`.
			const earlySettledIds = new Set<string>();
			let settledEvictionTriggered = false;
			let settledTotal = 0;

			tx.pushRunStarted();
			let earlyReader = stepIncrementalRead(tx, makePairedAcpState());

			// Establish 2 long-lived active tools that will stay open across a 402-plan ring-eviction burst!
			tx.pushToolUpdate("tool_call", {
				toolCallId: "long_a",
				name: "fs_read",
				kind: "read",
				status: "pending",
				locations: [{ path: "/repo/long-a.ts" }],
			});
			tx.pushToolUpdate("tool_call", {
				toolCallId: "long_b",
				name: "fs_read",
				kind: "read",
				status: "pending",
				locations: [{ path: "/repo/long-b.ts" }],
			});

			// Establish 8 short-lived settled tools -> guarantees settled eviction (`8 > maxSettled = 5`)!
			for (let i = 0; i < 8; i += 1) {
				const id = `short_${i}`;
				tx.pushToolUpdate("tool_call", { toolCallId: id, kind: "read", status: "pending" });
				tx.pushToolUpdate("tool_call_update", {
					toolCallId: id,
					status: rand() < 0.5 ? "completed" : "failed",
				});
				settledTotal += 1;
				if (i < 3) earlySettledIds.add(id);
				if (settledTotal > limits.maxSettled) settledEvictionTriggered = true;
			}
			expect(settledEvictionTriggered, `seed=${seed}`).toBe(true);
			earlyReader = stepIncrementalRead(tx, earlyReader);

			// Burst 402 plans so the producer ring evicts the initial `long_a`/`long_b` occurrences!
			for (let i = 0; i < 402; i += 1) {
				tx.pushPlanUpdate({ entries: [{ content: `s${seed}-${i}`, priority: "medium", status: "in_progress" }] });
			}

			// Late-joining reader connects right after the plan burst (after initial occurrences left the producer ring).
			let lateReader = stepIncrementalRead(tx, makePairedAcpState());

			// Submit seeded late ambiguous reports for evicted `short_0..short_2` (MUST NEVER create definite tool rows!).
			const beforeLateSeq = tx.watermark;
			let expectedUncorrelatedTerminalCount = 0;
			for (const evictedId of earlySettledIds) {
				const st = rand() < 0.5 ? "completed" : "failed";
				tx.pushToolUpdate("tool_call_update", { toolCallId: evictedId, status: st });
				expectedUncorrelatedTerminalCount += 1;
			}
			const lateEmittedItems = tx.view(beforeLateSeq).items;
			// Independent invariant: ZERO `kind: "tool"` items emitted by post-eviction late terminal reports!
			expect(
				lateEmittedItems.filter((i) => i.kind === "tool"),
				`seed=${seed} fabricated tool after settled eviction`,
			).toHaveLength(0);
			expect(
				lateEmittedItems.filter(
					(i) =>
						i.kind === "activity" &&
						(i.name === "uncorrelated_tool_completed" || i.name === "uncorrelated_tool_failed") &&
						i.status === "unknown" &&
						i.nativeRef === null,
				),
				`seed=${seed} explicit uncorrelated outcomes`,
			).toHaveLength(expectedUncorrelatedTerminalCount);

			// Now refresh & settle `long_a` and `long_b` (including seeded path clear + contradiction on `long_b`)!
			const clearPathA = rand() < 0.5;
			const contradictB = rand() < 0.5;
			const finalStatusA = rand() < 0.5 ? "completed" : "failed";
			const initialTerminalB = rand() < 0.5 ? "completed" : "failed";
			const expectedStatusB = contradictB ? "unknown" : initialTerminalB;

			tx.pushToolUpdate("tool_call_update", {
				toolCallId: "long_a",
				status: "in_progress",
				...(clearPathA ? { locations: [] } : { locations: [{ path: `/repo/a-${seed}.ts` }] }),
			});
			tx.pushToolUpdate("tool_call_update", { toolCallId: "long_a", status: finalStatusA });

			tx.pushToolUpdate("tool_call_update", { toolCallId: "long_b", status: initialTerminalB });
			if (contradictB) {
				tx.pushToolUpdate("tool_call_update", {
					toolCallId: "long_b",
					status: initialTerminalB === "completed" ? "failed" : "completed",
				});
			}
			tx.pushRunEnded("end_turn");

			earlyReader = stepIncrementalRead(tx, earlyReader);
			lateReader = stepIncrementalRead(tx, lateReader);
			const freshReader = readAndReduceAll(tx);

			// Independent expected projections for `long_a` (`acp-t1-1`) and `long_b` (`acp-t1-2`):
			const expectedLongA = {
				callId: "acp-t1-1",
				status: finalStatusA,
				fields: clearPathA ? [] : [{ label: "Path", state: "reported", text: `/repo/a-${seed}.ts` }],
			};
			const expectedLongB = {
				callId: "acp-t1-2",
				status: expectedStatusB,
				fields: [{ label: "Path", state: "reported", text: "/repo/long-b.ts" }],
			};

			for (const [label, reader] of [
				["early", earlyReader],
				["late", lateReader],
				["fresh", freshReader],
			] as const) {
				expect(reader.watermark, `seed=${seed} ${label} watermark`).toBe(tx.watermark);
				expect(reader.items.length, `seed=${seed} ${label} items bound`).toBeLessThanOrEqual(MAX_ITEMS);
				expect(
					Object.keys(reader.itemEvidenceSeq).length,
					`seed=${seed} ${label} evidence bound`,
				).toBeLessThanOrEqual(MAX_ITEMS);

				const tools = reader.items.filter((i) => i.kind === "tool");
				const rowA = tools.find((t) => t.callId === "acp-t1-1");
				const rowB = tools.find((t) => t.callId === "acp-t1-2");
				expect(rowA, `seed=${seed} ${label} missing long_a`).toMatchObject(expectedLongA);
				expect(rowB, `seed=${seed} ${label} missing long_b`).toMatchObject(expectedLongB);
				// Zero duplicate rows for either callId:
				expect(tools.filter((t) => t.callId === "acp-t1-1")).toHaveLength(1);
				expect(tools.filter((t) => t.callId === "acp-t1-2")).toHaveLength(1);
			}
		}
	});
});

// ===============================================================================================================
// D04 — Open-message truncation visibility
// ===============================================================================================================

describe("D04 — Open-message truncation visibility", () => {
	it("exposes truncated and partsDropped on open messages for 35 alternating parts and agrees with settled accounting", () => {
		const tx = new AcpLiveTranscriptV0();
		let inc = makePairedAcpState();
		tx.pushRunStarted();
		inc = stepIncrementalRead(tx, inc);

		// Send 35 alternating parts: 17 (reasoning, text) pairs = 34 parts, plus 35th reasoning split across 3 chunks.
		for (let i = 0; i < 17; i += 1) {
			tx.pushAgentThoughtChunk({ type: "text", text: `r-${i}` });
			tx.pushAgentMessageChunk({ type: "text", text: `t-${i}` });
		}
		tx.pushAgentThoughtChunk({ type: "text", text: "dropped-35-chunk-1" });
		tx.pushAgentThoughtChunk({ type: "text", text: "dropped-35-chunk-2" });
		tx.pushAgentThoughtChunk({ type: "text", text: "dropped-35-chunk-3" });

		// While the turn is still OPEN:
		const openPage = tx.view(inc.watermark);
		const openWire = readWorkbenchTranscript({
			schemaVersion: LIVE_TRANSCRIPT_SCHEMA_V3,
			launchId: LAUNCH,
			...openPage,
		});
		expect(openWire).not.toBeNull();
		expect(openWire!.open).not.toBeNull();
		expect(openWire!.open!.parts).toHaveLength(32);
		expect(openWire!.open!.truncated).toBe(true);
		expect(openWire!.open!.partsDropped).toBe(3);

		// Wire gate must reject inconsistent open truncation metadata (`truncated: false` with `partsDropped > 0`).
		expect(
			readWorkbenchTranscript({
				schemaVersion: LIVE_TRANSCRIPT_SCHEMA_V3,
				launchId: LAUNCH,
				...openPage,
				open: { ...openPage.open!, truncated: false, partsDropped: 3 },
			}),
		).toBeNull();

		inc = reduceWorkbench(inc, { type: "reply", reply: { kind: "transcript", record: openWire! }, at: AT });
		expect(inc.open).not.toBeNull();
		expect(inc.open!.parts).toHaveLength(32);
		expect(inc.open!.truncated).toBe(true);
		expect(inc.open!.partsDropped).toBe(3);

		// Additional chunks within the SAME dropped 35th part must NOT increment partsDropped!
		tx.pushAgentThoughtChunk({ type: "text", text: "dropped-35-chunk-4" });
		const openPage2 = tx.view(inc.watermark);
		expect(openPage2.open!.partsDropped).toBe(3);

		// Settle the turn: settled accounting agrees with open accounting, open clears, zero duplication!
		tx.pushRunEnded("end_turn");
		inc = stepIncrementalRead(tx, inc);
		const full = readAndReduceAll(tx);

		for (const state of [inc, full]) {
			expect(state.open).toBeNull();
			const assistantMsgs = state.items.filter((i) => i.kind === "message" && i.role === "assistant");
			expect(assistantMsgs).toHaveLength(1);
			const msg = assistantMsgs[0]!;
			if (msg.kind === "message") {
				expect(msg.parts).toHaveLength(32);
				expect(msg.truncated).toBe(true);
				expect(msg.partsDropped).toBe(3);
				expect(msg.from).toBe(openWire!.open!.id);
			}
		}
	});
});

// ===============================================================================================================
// D05 — Bound native permission admission, option limits, cancellable terminal queue & isolation
// ===============================================================================================================

describe("D05 — Bound native permission admission and queued work", () => {
	it("bounds concurrent client/adapter/handler pending permissions at limit+1 and 24-request saturation, rejects excessive options, recovers next turn, and keeps durable store private", async () => {
		const root = makeTempDir("endo-d05-store-");
		const cwd = makeTempDir("endo-d05-ws-");
		const outFile = join(cwd, "fake-out.jsonl");
		initEndoEventStoreV0(root);

		const limit = ACP_DEFAULT_MAX_PENDING_PERMISSIONS_V0;
		expect(limit).toBe(8);

		const heldResolvers: Array<{
			requestId: string;
			normalized: Parameters<typeof buildAcpNativePermissionDecisionV0>[0]["request"];
			resolve: (v: ReturnType<typeof buildAcpNativePermissionDecisionV0> | null) => void;
		}> = [];
		let maxConcurrentHandlers = 0;
		let currentHandlers = 0;
		let totalHandlerCalls = 0;

		const handler: AcpNativePermissionHandlerV0 = async (req, signal) => {
			totalHandlerCalls += 1;
			currentHandlers += 1;
			maxConcurrentHandlers = Math.max(maxConcurrentHandlers, currentHandlers);
			try {
				return await new Promise((resolve) => {
					const onAbort = () => resolve(null);
					if (signal.aborted) {
						resolve(null);
						return;
					}
					signal.addEventListener("abort", onAbort, { once: true });
					heldResolvers.push({
						requestId: req.requestId,
						normalized: req.normalized,
						resolve: (val) => {
							signal.removeEventListener("abort", onAbort);
							resolve(val);
						},
					});
				});
			} finally {
				currentHandlers -= 1;
			}
		};

		const adapter = new AcpDevelopAdapterV0({
			root,
			attachmentId: "acp.d05",
			projectScope: cwd,
			command: process.execPath,
			args: [FAKE_ACP_AGENT],
			env: fakeAcpEnv({ FAKE_ACP_MODE: "live-permission-flood", FAKE_ACP_FLOOD_COUNT: "24", FAKE_ACP_OUT: outFile }),
			onNativePermissionRequest: handler,
		});
		cleanups.push(() => adapter.close().then(() => {}));
		await adapter.open();

		const broker = new AcpWorkbenchBrokerV0({
			adapter,
			control: { mode: "everyday", workspaceRoot: cwd },
			approver: async () => ({ approved: true, mechanism: "terminal-phrase" }),
		});
		cleanups.push(() => broker.dispose());

		const ctrl = new AcpLiveControllerV0({
			adapter,
			approveOperation: async () => ({ approved: true, mechanism: "terminal-phrase" }),
		});

		// Launch an independent Pi RPC process in parallel to verify Pi continues operating normally during ACP saturation!
		const fakePi = installFakePi("1.0.0");
		cleanups.push(() => fakePi.remove());
		const piClient = new PiRpcClientV0({
			executable: fakePi.bin,
			cwd,
			env: fakePiEnv(),
			session: { kind: "ephemeral" },
		});
		cleanups.push(() => piClient.close().then(() => {}));

		// Trigger 24 simultaneous ACP native permission requests against the 8-item admission limit.
		const d1 = await ctrl.requestPrompt("flood 24 permissions");
		expect(d1.status).toBe("accepted");

		// Wait until all 8 admitted slots are held AND all 16 overflow requests have been rejected fail-closed.
		await pollUntil(
			() => adapter.liveView(),
			(lv) => lv.pendingPermissions.length === limit && lv.permissionOverflowCount === 24 - limit,
		);

		const lvSaturated = adapter.liveView();
		expect(lvSaturated.pendingPermissions).toHaveLength(limit);
		expect(adapter.clientPendingPermissionCount).toBe(limit);
		expect(maxConcurrentHandlers).toBe(limit);
		expect(totalHandlerCalls).toBe(limit);
		expect(lvSaturated.pendingPermissionBytes).toBeLessThanOrEqual(ACP_MAX_PENDING_PERMISSION_BYTES_V0);
		expect(lvSaturated.permissionOverflowCount).toBe(16);
		expect(lvSaturated.lastPermissionOverflowReason).toBe("pending-limit");
		expect(lvSaturated.recentPermissions.length).toBeLessThanOrEqual(20);
		expect(lvSaturated.recentPermissions.some((r) => r.code === "permission-limit-exceeded")).toBe(true);

		// While ACP is completely saturated at its permission ceiling, independent Pi RPC still answers promptly!
		const piState = await piClient.getState();
		expect(piState).toBeDefined();

		// Resolve all 8 admitted requests independently (alternating accept/decline) and verify turn completes cleanly.
		for (let i = 0; i < heldResolvers.length; i += 1) {
			const h = heldResolvers[i]!;
			h.resolve(
				buildAcpNativePermissionDecisionV0({ request: h.normalized, decision: i % 2 === 0 ? "accept" : "decline" }),
			);
		}
		await pollUntil(
			() => !adapter.runActive,
			(idle) => idle,
		);
		expect(adapter.clientPendingPermissionCount).toBe(0);
		expect(adapter.liveView().pendingPermissions).toHaveLength(0);
		expect(adapter.liveView().pendingPermissionBytes).toBe(0);

		const notes = readFileSync(outFile, "utf8")
			.trim()
			.split("\n")
			.map((l) => JSON.parse(l) as Record<string, unknown>);
		const floodNote = notes.find((n) => Array.isArray(n.floodOutcomes)) as
			| { floodOutcomes: Array<{ index: number; outcome: { outcome: string; optionId?: string } }> }
			| undefined;
		expect(floodNote).toBeDefined();
		expect(floodNote!.floodOutcomes).toHaveLength(24);
		// Every overflow request (>8) MUST have resolved cancelled without acquiring execution authority!
		const cancelledCount = floodNote!.floodOutcomes.filter((o) => o.outcome.outcome === "cancelled").length;
		const selectedCount = floodNote!.floodOutcomes.filter((o) => o.outcome.outcome === "selected").length;
		expect(cancelledCount).toBe(16);
		expect(selectedCount).toBe(8);

		// Turn 2: recovery on next eligible turn admits a fresh permission cleanly!
		heldResolvers.length = 0;
		const d2 = await ctrl.requestPrompt("turn 2 recovery");
		expect(d2.status).toBe("accepted");
		await pollUntil(
			() => heldResolvers.length === 1,
			(ok) => ok,
		);
		heldResolvers[0]!.resolve(
			buildAcpNativePermissionDecisionV0({ request: heldResolvers[0]!.normalized, decision: "accept" }),
		);
		await pollUntil(
			() => !adapter.runActive,
			(idle) => idle,
		);
		expect(adapter.clientPendingPermissionCount).toBe(0);

		// Privacy invariant: zero private permission labels in durable event store!
		const stored = readEndoEventStoreV0(root);
		expect(JSON.stringify(stored)).not.toContain("SECRET_PERM_LABEL_");

		// Excessive option counts (>12) fail closed immediately without consulting handler.
		const rootOpt = makeTempDir("endo-d05-opt-store-");
		const outOpt = join(cwd, "fake-opt.jsonl");
		initEndoEventStoreV0(rootOpt);
		let optHandlerCalls = 0;
		const adapterOpt = new AcpDevelopAdapterV0({
			root: rootOpt,
			attachmentId: "acp.d05.opt",
			projectScope: cwd,
			command: process.execPath,
			args: [FAKE_ACP_AGENT],
			env: fakeAcpEnv({ FAKE_ACP_MODE: "live-permission-excessive-options", FAKE_ACP_OUT: outOpt }),
			onNativePermissionRequest: async () => {
				optHandlerCalls += 1;
				return null;
			},
		});
		cleanups.push(() => adapterOpt.close().then(() => {}));
		await adapterOpt.open();
		const ctrlOpt = new AcpLiveControllerV0({
			adapter: adapterOpt,
			approveOperation: async () => ({ approved: true, mechanism: "terminal-phrase" }),
		});
		await ctrlOpt.requestPrompt("excessive options");
		await pollUntil(
			() => !adapterOpt.runActive,
			(idle) => idle,
		);
		expect(optHandlerCalls).toBe(0);
		expect(ACP_MAX_PERMISSION_OPTIONS_V0).toBe(12);
		expect(adapterOpt.liveView().permissionOverflowCount).toBe(1);
		expect(adapterOpt.liveView().lastPermissionOverflowReason).toBe("option-limit");
		const optNotes = readFileSync(outOpt, "utf8")
			.trim()
			.split("\n")
			.map((l) => JSON.parse(l) as Record<string, unknown>);
		expect(optNotes.find((n) => "excessiveOptionsOutcome" in n)?.excessiveOptionsOutcome).toEqual({
			outcome: "cancelled",
		});
		const storedOpt = JSON.stringify(readEndoEventStoreV0(rootOpt));
		expect(storedOpt).not.toContain("SECRET_EXCESSIVE_TOOL");
		expect(storedOpt).not.toContain("SECRET_OPT_");
	}, 30_000);

	it("immediately evicts cancelled queued prompts and bounds queue length in CancellableTerminalPromptQueueV0", async () => {
		const queue = new CancellableTerminalPromptQueueV0({ maxQueued: 3 });
		let releaseFirst!: () => void;
		const executed: string[] = [];

		// 1. Active held terminal prompt.
		const ac1 = new AbortController();
		const p1 = queue.enqueue(
			async () => {
				executed.push("first");
				await new Promise<void>((r) => {
					releaseFirst = r;
				});
				return "done-1";
			},
			{ preemptRepl: true, signal: ac1.signal, onCancelled: () => "cancelled-1" },
		);

		// 2. Queued prompts 2, 3, 4 (fills maxQueued = 3).
		const ac2 = new AbortController();
		const ac3 = new AbortController();
		const ac4 = new AbortController();
		const p2 = queue.enqueue(
			async () => {
				executed.push("second");
				return "done-2";
			},
			{ preemptRepl: true, signal: ac2.signal, onCancelled: () => "cancelled-2" },
		);
		const p3 = queue.enqueue(
			async () => {
				executed.push("third");
				return "done-3";
			},
			{ preemptRepl: true, signal: ac3.signal, onCancelled: () => "cancelled-3" },
		);
		const p4 = queue.enqueue(
			async () => {
				executed.push("fourth");
				return "done-4";
			},
			{ preemptRepl: true, signal: ac4.signal, onCancelled: () => "cancelled-4" },
		);

		// 3. 5th prompt past maxQueued fails closed immediately without growing queue!
		const pOverflow = queue.enqueue(
			async () => {
				executed.push("overflow");
				return "done-ovf";
			},
			{ preemptRepl: true, onCancelled: () => "cancelled-ovf" },
		);
		expect(await pOverflow).toBe("cancelled-ovf");
		expect(queue.queuedCount).toBe(3);

		// 4. Cancel queued #3 BEFORE #1 releases -> immediately evicted from queue and resolved as cancelled!
		ac3.abort("turn-cancelled");
		expect(await p3).toBe("cancelled-3");
		expect(queue.queuedCount).toBe(2);

		// 5. Release #1 -> #2 and #4 run, #3 and overflow NEVER reach the terminal!
		releaseFirst();
		expect(await p1).toBe("done-1");
		expect(await p2).toBe("done-2");
		expect(await p4).toBe("done-4");
		expect(executed).toEqual(["first", "second", "fourth"]);
		expect(queue.queuedCount).toBe(0);
		expect(queue.urgentCount).toBe(0);

		// 6. cancelAll() immediately drains all queued entries on shutdown/disconnect.
		let releaseHeld!: () => void;
		const held = queue.enqueue(
			async () => {
				await new Promise<void>((r) => {
					releaseHeld = r;
				});
				return "held";
			},
			{ preemptRepl: true, onCancelled: () => "c" },
		);
		const qA = queue.enqueue(async () => "a", { preemptRepl: true, onCancelled: () => "ca" });
		const qB = queue.enqueue(async () => "b", { preemptRepl: true, onCancelled: () => "cb" });
		expect(queue.queuedCount).toBe(2);
		queue.cancelAll();
		expect(queue.queuedCount).toBe(0);
		expect(await qA).toBe("ca");
		expect(await qB).toBe("cb");
		releaseHeld();
		await held;
		expect(queue.urgentCount).toBe(0);
	});

	it("aborts and releases pending permissions cleanly on cancel and disconnect/dispose", async () => {
		const root = makeTempDir("endo-d05-cancel-store-");
		const cwd = makeTempDir("endo-d05-cancel-ws-");
		initEndoEventStoreV0(root);

		let abortedCount = 0;
		const adapter = new AcpDevelopAdapterV0({
			root,
			attachmentId: "acp.d05.cancel",
			projectScope: cwd,
			command: process.execPath,
			args: [FAKE_ACP_AGENT],
			env: fakeAcpEnv({ FAKE_ACP_MODE: "live-permission-flood", FAKE_ACP_FLOOD_COUNT: "4" }),
			onNativePermissionRequest: async (_req, signal) =>
				new Promise((resolve) => {
					if (signal.aborted) {
						abortedCount += 1;
						resolve(null);
						return;
					}
					signal.addEventListener(
						"abort",
						() => {
							abortedCount += 1;
							resolve(null);
						},
						{ once: true },
					);
				}),
		});
		cleanups.push(() => adapter.close().then(() => {}));
		await adapter.open();

		const ctrl = new AcpLiveControllerV0({
			adapter,
			approveOperation: async () => ({ approved: true, mechanism: "terminal-phrase" }),
		});
		await ctrl.requestPrompt("cancel while 4 pending");
		await pollUntil(
			() => adapter.liveView().pendingPermissions.length === 4,
			(ok) => ok,
		);

		// Terminal cancel aborts all 4 pending handlers immediately and releases client + adapter state!
		await ctrl.requestTerminalCancel();
		await pollUntil(
			() => abortedCount === 4 && adapter.liveView().pendingPermissions.length === 0,
			(ok) => ok,
		);
		expect(adapter.clientPendingPermissionCount).toBe(0);
		expect(adapter.liveView().pendingPermissionBytes).toBe(0);

		// Also verify direct AcpClientV0 limit validation and overflow at limit+1 (limit=2, 3 requests).
		const clientEvents: unknown[] = [];
		const client = await AcpClientV0.connect(
			{
				launch: {
					command: process.execPath,
					args: [FAKE_ACP_AGENT],
					cwd,
					env: fakeAcpEnv({ FAKE_ACP_MODE: "live-permission-flood", FAKE_ACP_FLOOD_COUNT: "3" }),
				},
				attachment: "acp.client.bound",
				maxPendingPermissions: 2,
				onEvent: (e) => clientEvents.push(e),
				permissionHandler: async (_req, signal) =>
					new Promise((resolve) => {
						signal?.addEventListener("abort", () => resolve({ outcome: { outcome: "cancelled" } }), {
							once: true,
						});
					}),
			},
			{ cwd },
		);
		cleanups.push(() => client.close().then(() => {}));
		void client.prompt("3 concurrent").catch(() => {});
		await pollUntil(
			() => client.pendingPermissionCount === 2 && client.permissionOverflowCount === 1,
			(ok) => ok,
		);
		await client.close();
		expect(client.pendingPermissionCount).toBe(0);
	}, 20_000);
});

// ===============================================================================================================
// D06 — Generic startup diagnostic sanitisation (actual CLI output path + formatter)
// ===============================================================================================================

describe("D06 — Generic startup diagnostic sanitisation", () => {
	function runCliInPty(
		argv: readonly string[],
		env: Record<string, string> = fakeAcpEnv(),
	): Promise<{
		code: number | null;
		output: string;
	}> {
		const sq = (s: string) => `'${s.replace(/'/g, "'\\''")}'`;
		const cmd = [process.execPath, CLI, ...argv];
		return new Promise((resolve) => {
			const proc = spawn("script", ["-qefc", `stty cols 250; exec ${cmd.map(sq).join(" ")}`, "/dev/null"], { env });
			let raw = "";
			proc.stdout.on("data", (d: Buffer) => {
				raw += d.toString("utf8");
			});
			proc.stderr.on("data", (d: Buffer) => {
				raw += d.toString("utf8");
			});
			proc.once("close", (code) => resolve({ code, output: raw }));
		});
	}

	it("sanitizes generic, oversized, ANSI/OSC, bidi, auth, and protocol errors in formatAcpOpenErrorV0 while preserving cause", () => {
		const rawGeneric = new Error(`generic boom \x1b[2J\x1b]0;spoof\x07\u202e${"A".repeat(1200)}`);
		const formattedGeneric = formatAcpOpenErrorV0(rawGeneric, "bad\x1b[31mcmd\u202e");
		expect(formattedGeneric).not.toBe(rawGeneric);
		expect(formattedGeneric.cause).toBe(rawGeneric);
		expect(formattedGeneric.message.length).toBeLessThanOrEqual(700);
		expect(formattedGeneric.message).not.toMatch(
			/[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/,
		);
		expect(formattedGeneric.message).not.toContain("spoof");

		const formattedAuth = formatAcpOpenErrorV0(new Error("401 unauthorized \x1b[2Jtoken expired"), "agy");
		expect(formattedAuth.message).toContain("authentication");
		expect(formattedAuth.message).not.toMatch(/\x1b/);

		const formattedProto = formatAcpOpenErrorV0(new Error("unsupported protocolVersion 2\u202e"), "agy");
		expect(formattedProto.message).toContain("ACP v1 protocol handshake");
		expect(formattedProto.message).not.toMatch(/\u202e/);

		expect(sanitizeAcpTerminalDiagnosticV0("ok\x1b[31m red\x1b[0m \u202ebidi")).toBe("ok red  bidi");
	});

	it("exercises the actual CLI stderr path for missing, oversized, control/bidi, auth refusal, protocol failure, and generic startup errors", async () => {
		const root = makeTempDir("endo-d06-store-");
		const cwd = makeTempDir("endo-d06-ws-");
		initEndoEventStoreV0(root);

		const stripOuterPtyNewlines = (s: string) => s.replace(/\r\n/g, "\n").trim();
		const hasUnsafeControls = (s: string) =>
			/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/.test(s);

		// 1. Ordinary missing executable.
		const rMissing = await runCliInPty([
			"acp",
			"session",
			"--root",
			root,
			"--cwd",
			cwd,
			"--agent-command",
			"definitely-missing-acp-binary-xyz",
		]);
		expect(rMissing.code).toBe(1);
		expect(rMissing.output).toContain("definitely-missing-acp-binary-xyz");
		expect(hasUnsafeControls(stripOuterPtyNewlines(rMissing.output))).toBe(false);

		// 2. Oversized executable name (>1500 chars) + ANSI + bidi controls.
		const hostileCmd = `bad\x1b[2J\x1b]0;SPOOFED_TITLE\x07\u202e${"Q".repeat(1600)}`;
		const rOversized = await runCliInPty([
			"acp",
			"session",
			"--root",
			root,
			"--cwd",
			cwd,
			"--agent-command",
			hostileCmd,
		]);
		expect(rOversized.code).toBe(1);
		const cleanOversized = stripOuterPtyNewlines(rOversized.output);
		expect(cleanOversized.length).toBeLessThanOrEqual(600);
		expect(hasUnsafeControls(cleanOversized)).toBe(false);
		expect(cleanOversized).not.toContain("SPOOFED_TITLE");

		// 3. Authentication refusal through actual CLI + fake agent.
		const rAuth = await runCliInPty(
			[
				"acp",
				"session",
				"--root",
				root,
				"--cwd",
				cwd,
				"--agent-command",
				process.execPath,
				"--agent-arg",
				FAKE_ACP_AGENT,
				"--env-pass",
				"FAKE_ACP_MODE",
			],
			fakeAcpEnv({ FAKE_ACP_MODE: "auth-refuse" }),
		);
		expect(rAuth.code).toBe(1);
		const cleanAuth = stripOuterPtyNewlines(rAuth.output);
		expect(cleanAuth).toContain("authentication");
		expect(hasUnsafeControls(cleanAuth)).toBe(false);

		// 4. Protocol negotiation failure (protocolVersion 2) through actual CLI + fake agent.
		const rProto = await runCliInPty(
			[
				"acp",
				"session",
				"--root",
				root,
				"--cwd",
				cwd,
				"--agent-command",
				process.execPath,
				"--agent-arg",
				FAKE_ACP_AGENT,
				"--env-pass",
				"FAKE_ACP_MODE",
			],
			fakeAcpEnv({ FAKE_ACP_MODE: "version-2" }),
		);
		expect(rProto.code).toBe(1);
		const cleanProto = stripOuterPtyNewlines(rProto.output);
		expect(cleanProto).toContain("ACP v1 protocol handshake");
		expect(hasUnsafeControls(cleanProto)).toBe(false);

		// 5. Generic startup failure (child exits immediately after init) through actual CLI.
		const rGeneric = await runCliInPty(
			[
				"acp",
				"session",
				"--root",
				root,
				"--cwd",
				cwd,
				"--agent-command",
				process.execPath,
				"--agent-arg",
				FAKE_ACP_AGENT,
				"--env-pass",
				"FAKE_ACP_MODE",
			],
			fakeAcpEnv({ FAKE_ACP_MODE: "exit-after-init" }),
		);
		expect(rGeneric.code).toBe(1);
		const cleanGeneric = stripOuterPtyNewlines(rGeneric.output);
		expect(cleanGeneric).toContain("failed to start");
		expect(cleanGeneric.length).toBeLessThanOrEqual(600);
		expect(hasUnsafeControls(cleanGeneric)).toBe(false);
	}, 30_000);
});
