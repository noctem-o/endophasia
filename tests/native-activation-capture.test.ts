import { linkSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
	readNativeCapture,
	readNativeVector,
	sha256,
	toObserveRepresentation,
} from "../adapters/observe-representation/native-capture.ts";
import { ObserveRepresentationObserverV0 } from "../adapters/observe-representation/observer.ts";
import {
	compareNativeSchedules,
	cudaBudgetFits,
	NATIVE_CAPTURE_SCHEMA,
	NATIVE_ENGINE_PIN,
	type NativeCaptureManifest,
	type NativeObservation,
	nativeCoordinate,
	nativeTokenSchedule,
	validateNativeCapture,
	validateNativeCudaBudget,
	validateNativePlan,
} from "../protocol/native-activation-capture.ts";
import { compareVectors } from "../research/native-activation-capture/calibrate.ts";
import { OTHER_KEY } from "./cockpit-keyed.ts";

const dirs: string[] = [];
afterEach(() => {
	for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function sandbox() {
	const dir = mkdtempSync(join(tmpdir(), "endo-native-fixture-"));
	dirs.push(dir);
	return dir;
}

function fixture() {
	const payload = Buffer.alloc(48);
	for (let i = 0; i < 12; i++) payload.writeFloatLE(i + 0.25, i * 4);
	const observations: NativeObservation[] = [6, 24, 18].flatMap((slot, selector) =>
		[1, 2].map((position, rowIndex) => ({
			selector,
			position,
			basis: "OBSERVED" as const,
			tensor: {
				name: `l_out-${slot}`,
				operation: "ADD" as const,
				dtype: "f32" as const,
				storage: "CPU" as const,
				shape: [2, position === 1 ? 2 : 1, 1, 1],
				strides: [4, 8, position === 1 ? 16 : 8, position === 1 ? 16 : 8],
				row: position === 1 ? 1 : 0,
			},
			offset: (selector * 2 + rowIndex) * 8,
			length: 8,
		})),
	);
	const manifest: NativeCaptureManifest = {
		schemaVersion: NATIVE_CAPTURE_SCHEMA,
		runId: "synthetic-inkling-row-map",
		capturedAt: "2026-11-29T20:00:00.000Z",
		executionRole: "test-fixture",
		fixtureNotice: "Synthetic coordinates and vectors; no model inference.",
		acquisition: "ggml-sched-two-phase-selected-rows",
		plan: {
			architecture: "inkling2_loop",
			backend: "cpu",
			condition: "C",
			context: 128,
			threads: 2,
			tokens: [10, 21, 12],
			prefill: 2,
			positions: [1, 2],
			maxRecords: 6,
			maxBytes: 64,
			selectors: [
				{ hook: "l_out", layer: 6, pass: 0 },
				{ hook: "l_out", layer: 6, pass: 1 },
				{ hook: "l_out", layer: 18, pass: null },
			],
		},
		model: {
			name: "fixture",
			sha256: "a".repeat(64),
			fileType: 15,
			quantizationVersion: 2,
			width: 2,
			tokenizerModel: "gpt2",
			tokenizerPre: "inkling2",
			vocab: 100,
			layers: 24,
			loop: { start: 6, end: 18, blockSize: 6, gateRank: 64, passes: 3, varying: false },
		},
		engine: {
			revision: NATIVE_ENGINE_PIN,
			binarySha256: "b".repeat(64),
			build: "fixture",
			runtime: "fixture",
			device: "CPU",
			driver: null,
		},
		execution: {
			kernelRelease: "fixture",
			effectiveContext: 256,
			nBatch: 64,
			nUbatch: 64,
			timeoutMs: 100,
			flashAttention: false,
			allOutputRows: true,
		},
		payload: { bytes: payload.length, sha256: sha256(payload) },
		complete: true,
		observations,
	};
	return { manifest, payload };
}

function writeFixture(dir: string, f = fixture()) {
	writeFileSync(join(dir, "manifest.json"), `${JSON.stringify(f.manifest)}\n`);
	writeFileSync(join(dir, "tensors.bin"), f.payload);
	return f;
}

describe("native capture contract (synthetic fixtures)", () => {
	it("matches schedule identity across runs but flags combined prefill and changed ubatch", () => {
		const { manifest } = fixture();
		manifest.execution.schedule = nativeTokenSchedule(manifest.plan, manifest.execution);
		expect(validateNativeCapture(manifest).execution.schedule).toMatchObject({
			id: "native-schedule.v0/c128-256/b64-64/p2/d1",
			steps: [
				{ phase: "prefill", firstPosition: 0, tokenCount: 2 },
				{ phase: "decode", firstPosition: 2, tokenCount: 1 },
			],
		});
		const legacy = fixture().manifest;
		expect(compareNativeSchedules(manifest, validateNativeCapture(legacy)).match).toBe(true);
		expect(nativeCoordinate(manifest, 0, 2)).toMatchObject({
			scheduleId: manifest.execution.schedule.id,
			scheduleStep: 1,
			phase: "decode",
		});
		const combined = fixture().manifest;
		combined.plan.prefill = 3;
		combined.execution.schedule = nativeTokenSchedule(combined.plan, combined.execution);
		for (const record of combined.observations) {
			if (record.basis !== "OBSERVED") continue;
			record.tensor.shape[1] = 3;
			record.tensor.strides[2] = record.tensor.strides[3] = 24;
			record.tensor.row = record.position;
		}
		expect(compareNativeSchedules(manifest, validateNativeCapture(combined))).toEqual({
			match: false,
			leftId: "native-schedule.v0/c128-256/b64-64/p2/d1",
			rightId: "native-schedule.v0/c128-256/b64-64/p3/d0",
		});
		legacy.execution.nUbatch = 32;
		expect(compareNativeSchedules(manifest, validateNativeCapture(legacy)).match).toBe(false);
	});

	it("rejects a forged schedule ID or call boundary", () => {
		const { manifest } = fixture();
		const schedule = nativeTokenSchedule(manifest.plan, manifest.execution);
		manifest.execution.schedule = { ...schedule, id: schedule.id.replace("p2", "p3") };
		expect(() => validateNativeCapture(manifest)).toThrow(/executed token plan/);
		manifest.execution.schedule = {
			...schedule,
			steps: [schedule.steps[0], { ...schedule.steps[1], tokenCount: 2 }],
		};
		expect(() => validateNativeCapture(manifest)).toThrow(/executed token plan/);
	});

	it("distinguishes physical layer, visit, slot, pass, phase, position and token", () => {
		const { manifest } = fixture();
		expect(validateNativeCapture(manifest)).toBe(manifest);
		expect(nativeCoordinate(manifest, 0, 1)).toMatchObject({
			physicalLayer: 6,
			executionLayer: 6,
			cacheSlot: 6,
			recurrentPass: 0,
			stage: "core",
			block: 1,
			phase: "prefill",
			position: 1,
			tokenId: 21,
			sequence: 0,
			head: null,
			expert: null,
		});
		expect(nativeCoordinate(manifest, 1, 2)).toMatchObject({
			physicalLayer: 6,
			executionLayer: 18,
			cacheSlot: 24,
			recurrentPass: 1,
			phase: "decode",
			position: 2,
			tokenId: 12,
			channel: "attention-residual-active-block",
		});
		expect(nativeCoordinate(manifest, 2, 2)).toMatchObject({
			physicalLayer: 18,
			executionLayer: 42,
			cacheSlot: 18,
			recurrentPass: null,
			stage: "coda",
			block: 3,
		});
	});

	it("derives recurrence from arbitrary supported metadata rather than the target model constants", () => {
		const { manifest } = fixture();
		manifest.model.layers = 10;
		manifest.model.loop = { start: 2, end: 8, blockSize: 2, gateRank: 8, passes: 4, varying: true };
		manifest.plan.selectors = [
			{ hook: "l_out", layer: 0, pass: null },
			{ hook: "l_out", layer: 3, pass: 2 },
			{ hook: "l_out", layer: 8, pass: null },
		];
		for (const record of manifest.observations) {
			if (record.basis === "OBSERVED") record.tensor.name = `l_out-${[0, 17, 8][record.selector]}`;
		}
		expect(validateNativeCapture(manifest)).toBe(manifest);
		expect(nativeCoordinate(manifest, 1, 2)).toMatchObject({ executionLayer: 15, cacheSlot: 17, recurrentPass: 2 });
		expect(nativeCoordinate(manifest, 2, 2)).toMatchObject({ executionLayer: 26, cacheSlot: 8, stage: "coda" });
	});

	it("refuses selections for disabled conditions, duplicate positions and oversized plans", () => {
		const { plan } = fixture().manifest;
		expect(() => validateNativePlan({ ...plan, condition: "A" })).toThrow(/selection/);
		expect(() => validateNativePlan({ ...plan, positions: [1, 1] })).toThrow(/positions/);
		expect(() => validateNativePlan({ ...plan, maxRecords: 5 })).toThrow(/budget/);
		expect(() => validateNativePlan({ ...plan, maxBytes: 20_000_000 })).toThrow(/budget/);
		expect(() => validateNativePlan({ ...plan, selectors: [plan.selectors[0], plan.selectors[0]] })).toThrow(
			/duplicate/,
		);
		expect(() => validateNativePlan({ ...plan, architecture: "anything" })).toThrow(/architecture/);
	});

	it.each([
		["offset", { offset: 1 }],
		["length", { length: 12 }],
		["position", { position: 2 }],
		["basis", { basis: "DERIVED" }],
	] as const)("rejects a malformed %s", (_name, patch) => {
		const { manifest } = fixture();
		Object.assign(manifest.observations[0], patch);
		expect(() => validateNativeCapture(manifest)).toThrow(TypeError);
	});

	it.each([
		["dtype", { dtype: "q4_0" }],
		["shape", { shape: [2, 2, 1] }],
		["strides", { strides: [4, 16, 32, 32] }],
		["row", { row: 0 }],
		["name", { name: "l_out-24" }],
		["operation", { operation: "MUL_MAT" }],
		["storage", { storage: "CUDA" }],
	] as const)("rejects a malformed tensor %s", (_name, patch) => {
		const { manifest } = fixture();
		const record = manifest.observations[0];
		if (record.basis !== "OBSERVED") throw new Error("fixture error");
		Object.assign(record.tensor, patch);
		expect(() => validateNativeCapture(manifest)).toThrow(TypeError);
	});

	it("requires exact coverage and exposes budget misses in the converted artifact", () => {
		const dir = sandbox();
		const f = fixture();
		f.payload = f.payload.subarray(0, 40);
		f.manifest.observations[5] = { selector: 2, position: 2, basis: "UNAVAILABLE", reason: "capture-budget" };
		f.manifest.payload = { bytes: 40, sha256: sha256(f.payload) };
		f.manifest.plan.maxBytes = 40;
		expect(() => validateNativeCapture(f.manifest)).toThrow(/completeness/);
		f.manifest.complete = false;
		expect(() => validateNativeCapture({ ...f.manifest, observations: f.manifest.observations.slice(0, 5) })).toThrow(
			/coverage/,
		);
		writeFixture(dir, f);
		const converted = toObserveRepresentation(readNativeCapture(dir), "l_out", null);
		expect(converted.points).toHaveLength(1);
		expect(converted.backendCapabilities.unavailableSignals).toContainEqual(
			expect.objectContaining({ signal: "missing-selected-rows", basis: "UNAVAILABLE" }),
		);
	});

	it("validates hashes and lengths and rejects ambiguous encodings or paths", () => {
		const dir = sandbox();
		const { manifest, payload } = writeFixture(dir);
		writeFileSync(join(dir, "tensors.bin"), Buffer.alloc(payload.length));
		expect(() => readNativeCapture(dir)).toThrow(/integrity/);
		writeFileSync(join(dir, "tensors.bin"), payload.subarray(0, 47));
		expect(() => readNativeCapture(dir)).toThrow(/integrity/);
		writeFileSync(join(dir, "tensors.bin"), Buffer.alloc(49));
		expect(() => readNativeCapture(dir)).toThrow(/entry/);
		writeFixture(dir);
		writeFileSync(join(dir, "manifest.json"), `{"runId":"shadow",${JSON.stringify(manifest).slice(1)}\n`);
		expect(() => readNativeCapture(dir)).toThrow(/compact/);
		writeFixture(dir);
		linkSync(join(dir, "tensors.bin"), join(dir, "extra.bin"));
		expect(() => readNativeCapture(dir)).toThrow(/regular/);
		rmSync(join(dir, "tensors.bin"));
		symlinkSync(join(dir, "extra.bin"), join(dir, "tensors.bin"));
		expect(() => readNativeCapture(dir)).toThrow(/regular/);
		const link = join(sandbox(), "capture");
		symlinkSync(dir, link);
		expect(() => readNativeCapture(link)).toThrow();
	});

	it("decodes f16 bit patterns without conflating them with f32", () => {
		const r = fixture().manifest.observations[0];
		if (r.basis !== "OBSERVED") throw new Error("fixture error");
		r.tensor.dtype = "f16";
		r.length = 4;
		expect(readNativeVector(Buffer.from([0x00, 0x3e, 0x01, 0x80]), r)).toEqual([1.5, -(2 ** -24)]);
	});

	it("converts one physical-layer/pass slice to the existing Observe reader and projection", () => {
		const dir = sandbox();
		writeFixture(dir);
		const loaded = readNativeCapture(dir);
		const rep = toObserveRepresentation(loaded, "l_out", 1);
		expect(rep.subject.executionRole).toBe("test-fixture");
		expect(rep.subject.model.weightDigestSha256).toBe(loaded.manifest.model.sha256);
		expect(rep.subject.captureLocation.hookPoint).toBe("native.inkling2_loop.l_out.pass-1");
		expect(rep.points.map((p) => [p.layer, p.tokenIndex, p.vector])).toEqual([
			[6, 1, [4.25, 5.25]],
			[6, 2, [6.25, 7.25]],
		]);
		expect(() => toObserveRepresentation(loaded, "l_out", 2)).toThrow(/nonempty/);
		const out = join(dir, "representations");
		mkdirSync(out);
		writeFileSync(join(out, "converted.json"), JSON.stringify(rep));
		const reader = new ObserveRepresentationObserverV0({ root: out, key: OTHER_KEY });
		const [entry] = reader.list().artifacts;
		expect(entry.state).toBe("readable");
		expect(reader.scene(entry.selector, { layer: 6 })?.points).toHaveLength(2);
	});

	it("leaves model-output observations unlayered in Observe", () => {
		const dir = sandbox();
		const f = fixture();
		f.manifest.plan.selectors[2] = { hook: "result_norm", layer: null, pass: null };
		for (const r of f.manifest.observations) {
			if (r.selector === 2 && r.basis === "OBSERVED") {
				r.tensor.name = "result_norm";
				r.tensor.operation = "MUL";
			}
		}
		writeFixture(dir, f);
		const rep = toObserveRepresentation(readNativeCapture(dir), "result_norm", null);
		expect(rep.dimensions.layers).toMatchObject({ supported: false, basis: "UNAVAILABLE" });
		expect(rep.points.map((p) => p.layer)).toEqual([null, null]);
		const out = join(dir, "representations");
		mkdirSync(out);
		writeFileSync(join(out, "output.json"), JSON.stringify(rep));
		const reader = new ObserveRepresentationObserverV0({ root: out, key: OTHER_KEY });
		expect(reader.scene(reader.list().artifacts[0].selector)?.points).toHaveLength(2);
	});
});

it("characterizes vector error, rejects invalid input and uses token ID to break ties", () => {
	expect(compareVectors([1, 1], [1, 1], true)).toMatchObject({ pass: true, topKOverlap: 2, argmax: true });
	expect(compareVectors([1, 1], [1, 1.000001], true)).toMatchObject({ pass: false, topKOverlap: 2, argmax: false });
	expect(compareVectors([0, 0], [0, 0], false)).toMatchObject({ pass: true, relativeL2: 0 });
	expect(compareVectors([0], [1], false)).toMatchObject({ pass: false, relativeL2: null });
	expect(() => compareVectors([0], [Number.NaN], true)).toThrow(/Non-finite/);
});

it("admits a sized CUDA run just under live headroom and refuses it one byte over", () => {
	const unit = 1024 ** 2;
	const budget = {
		ggufTensorCount: 57,
		ggufTensorBytes: 25_944_192,
		deviceModelBytes: 16_165_504,
		contextBytes: 1_769_472,
		computeBytes: 8_701_440,
		graphReserveBytes: 128 * unit,
		marginBytes: 256 * unit,
		nvmlFreeBytes: 1253 * unit,
		driverFreeBeforeSizingBytes: 902_627_328,
		driverFreeAfterSizingBytes: 902_627_328,
		driverDeltaBytes: 411_238_400,
		requiredBytes: 581_871_232,
		effectiveContext: 256,
		batch: 64,
		ubatch: 64,
		keyCache: "f16",
		valueCache: "f16",
	};
	const headroom = budget.nvmlFreeBytes - budget.marginBytes;
	expect(cudaBudgetFits(headroom - 1, budget.nvmlFreeBytes, budget.marginBytes)).toBe(true);
	expect(cudaBudgetFits(headroom + 1, budget.nvmlFreeBytes, budget.marginBytes)).toBe(false);
	expect(validateNativeCudaBudget(budget)).toBe(budget);
	expect(() => validateNativeCudaBudget({ ...budget, requiredBytes: budget.requiredBytes - 1 })).toThrow(/arithmetic/);
	const outside = {
		...budget,
		computeBytes: budget.computeBytes + headroom + 1 - budget.requiredBytes,
		requiredBytes: headroom + 1,
	};
	expect(() => validateNativeCudaBudget(outside)).toThrow(/headroom/);
});
