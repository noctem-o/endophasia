import { existsSync } from "node:fs";
import { basename, join } from "node:path";
import { readNativeVector, sha256 } from "../../adapters/observe-representation/native-capture.ts";
import { compareNativeSchedules, type NativePlan } from "../../protocol/native-activation-capture.ts";
import { runTrial, type TrialInputs } from "./runner.ts";

export const CHECKPOINT_SHA256 = "2eda49203f2f044f3dddf29a7dd7cc861ef5a0340f518a19613d73ba6d9c06b6";
export const TOLERANCES = { maxAbs: 0.0001, rmse: 0.00002, relativeL2: 0.00001, k: 10 } as const;
export const ORDER = ["ABCD", "BDAC", "CADB", "DCBA", "ABCD", "BDAC", "CADB", "DCBA"] as const;

export const CALIBRATION_PLAN: NativePlan = {
	architecture: "llama",
	backend: "cpu",
	condition: "C",
	context: 128,
	threads: 2,
	tokens: [1, 306, 4658, 263, 931, 29892, 727, 471, 263, 2217, 2501, 29889],
	prefill: 8,
	positions: [0, 3, 7, 8, 11],
	selectors: [
		{ hook: "l_out", layer: 0, pass: null },
		{ hook: "l_out", layer: 5, pass: null },
		{ hook: "result_norm", layer: null, pass: null },
	],
	maxRecords: 32,
	maxBytes: 1024 * 1024,
};

export function compareVectors(base: readonly number[], current: readonly number[], ranked: boolean) {
	if (!base.length || base.length !== current.length) throw new TypeError("Vector lengths differ or are empty");
	let maxAbs = 0;
	let deltaSquared = 0;
	let normSquared = 0;
	for (const [i, a] of base.entries()) {
		const b = current[i];
		if (!Number.isFinite(a) || !Number.isFinite(b)) throw new TypeError("Non-finite measured value");
		const delta = Math.abs(a - b);
		maxAbs = Math.max(maxAbs, delta);
		deltaSquared += delta * delta;
		normSquared += a * a;
	}
	const rmse = Math.sqrt(deltaSquared / base.length);
	const relativeL2 = normSquared ? Math.sqrt(deltaSquared / normSquared) : deltaSquared === 0 ? 0 : null;
	const top = (v: readonly number[]) => {
		const indices: number[] = [];
		for (const [index, x] of v.entries()) {
			const pos = indices.findIndex((i) => v[i] < x);
			if (pos !== -1) indices.splice(pos, 0, index);
			else if (indices.length < TOLERANCES.k) indices.push(index);
			if (indices.length > TOLERANCES.k) indices.pop();
		}
		return indices;
	};
	const lhs = ranked ? top(base) : [];
	const rhs = ranked ? top(current) : [];
	const argmax = ranked ? lhs[0] === rhs[0] : null;
	const topKOverlap = ranked ? lhs.filter((i) => rhs.includes(i)).length : null;
	return {
		maxAbs,
		rmse,
		relativeL2,
		argmax,
		topKOverlap,
		pass:
			(argmax ?? true) &&
			(topKOverlap === null || topKOverlap === lhs.length) &&
			maxAbs <= TOLERANCES.maxAbs &&
			rmse <= TOLERANCES.rmse &&
			relativeL2 !== null &&
			relativeL2 <= TOLERANCES.relativeL2,
	};
}

function f32Row(data: Buffer, row: number, width: number) {
	return Array.from({ length: width }, (_, i) => data.readFloatLE((row * width + i) * 4));
}

function describe(values: number[]) {
	const sorted = [...values].sort((a, b) => a - b);
	const i = Math.floor(sorted.length / 2);
	return {
		min: sorted[0],
		median: sorted.length % 2 ? sorted[i] : (sorted[i - 1] + sorted[i]) / 2,
		max: sorted.at(-1),
	};
}

type Condition = NativePlan["condition"];
type Trial = ReturnType<typeof runTrial>;

export function calibrate(inputs: Omit<TrialInputs, "expectedSha256">, backend: NativePlan["backend"]) {
	const config = { ...inputs, expectedSha256: CHECKPOINT_SHA256 };
	const trials: Record<Condition, Trial[]> = { A: [], B: [], C: [], D: [] };
	const comparisons: Record<string, ReturnType<typeof compareVectors>[]> = {};
	let matchedLogitsBitwise = true;
	let publicEmbeddingsBitwise: boolean | null = true;
	const compare = (label: string, a: readonly number[], b: readonly number[], ranked: boolean) => {
		comparisons[label] ??= [];
		const metric = compareVectors(a, b, ranked);
		comparisons[label].push(metric);
		return metric;
	};
	const logits = (label: string, a: Trial, b: Trial) => {
		if (a.identity.scheduleId !== b.identity.scheduleId) throw new TypeError("Logit schedules differ");
		const width = a.identity.vocab;
		if (b.identity.vocab !== width || b.logits.length !== a.logits.length) throw new TypeError("Logit shape changed");
		matchedLogitsBitwise &&= a.logits.equals(b.logits);
		for (let row = 0; row < a.logits.length / (4 * width); row++) {
			compare(label, f32Row(a.logits, row, width), f32Row(b.logits, row, width), true);
		}
	};
	const conditions: Condition[] = ["A", "B", "C", "D"];
	for (const order of ORDER) {
		for (const condition of order as Iterable<Condition>) {
			const plan = {
				...CALIBRATION_PLAN,
				condition,
				backend,
				positions: condition === "C" ? CALIBRATION_PLAN.positions : [],
				selectors: condition === "C" ? CALIBRATION_PLAN.selectors : [],
			};
			const trial = runTrial(config, plan);
			if (condition === "C") {
				if (!trial.capture?.manifest.complete) throw new Error("Real calibration capture is incomplete");
			} else if (
				existsSync(join(trial.directory, "tensors.bin")) ||
				existsSync(join(trial.directory, "manifest.json"))
			) {
				throw new Error("Non-collecting run wrote a capture");
			}
			if (trials[condition].length) logits(`${condition}-within`, trials[condition][0], trial);
			trials[condition].push(trial);
		}
		const [a, b, c, d] = conditions.map((condition) => trials[condition].at(-1) as Trial);
		if ([b, c, d].some((t) => JSON.stringify(t.identity) !== JSON.stringify(a.identity))) {
			throw new Error("Trial identity changed between conditions");
		}
		logits("B-vs-A", a, b);
		logits("C-vs-A", a, c);
		logits("C-vs-B", b, c);
		logits("D-vs-A", a, d);
		if (!c.capture || !d.embeddings) throw new TypeError("Missing witness rows");
		for (const r of c.capture.manifest.observations) {
			if (r.basis === "OBSERVED" && r.tensor.name === "result_norm") {
				if (r.tensor.dtype === "f32") {
					const start = r.position * r.length;
					if (
						!d.embeddings
							.subarray(start, start + r.length)
							.equals(c.capture.payload.subarray(r.offset, r.offset + r.length))
					) {
						publicEmbeddingsBitwise = false;
					}
				} else if (publicEmbeddingsBitwise !== false) {
					publicEmbeddingsBitwise = null;
				}
				compare(
					"public-embedding-witness",
					f32Row(d.embeddings, r.position, r.tensor.shape[0]),
					readNativeVector(c.capture.payload, r),
					false,
				);
			}
		}
	}
	const reference = trials.C[0].capture;
	if (!reference) throw new TypeError("Missing C reference capture");
	const prefixChecks = CALIBRATION_PLAN.positions.map((position) => {
		const prefixPlan = {
			...CALIBRATION_PLAN,
			backend,
			tokens: CALIBRATION_PLAN.tokens.slice(0, position + 1),
			prefill: position + 1,
			positions: [position],
		};
		const prefixTrial = runTrial(config, prefixPlan);
		const prefix = prefixTrial.capture;
		if (!prefix?.manifest.complete) throw new TypeError("Prefix witness is incomplete");
		const rows = prefix.manifest.observations.map((row) => {
			const base = reference.manifest.observations.find(
				(r) => r.selector === row.selector && r.position === position,
			);
			if (row.basis !== "OBSERVED" || base?.basis !== "OBSERVED") throw new TypeError("Missing prefix witness row");
			return {
				name: row.tensor.name,
				...compare(
					"prefix-row-witness",
					readNativeVector(reference.payload, base),
					readNativeVector(prefix.payload, row),
					false,
				),
			};
		});
		let postHoc = null;
		if (backend === "cuda" && rows.some((r) => !r.pass)) {
			const d = runTrial(config, { ...prefixPlan, condition: "D", positions: [], selectors: [] });
			const a = runTrial(config, { ...prefixPlan, condition: "A", positions: [], selectors: [] });
			const dFull = trials.D[0].embeddings;
			const norm = prefix.manifest.observations.find(
				(r) => r.basis === "OBSERVED" && r.tensor.name === "result_norm",
			);
			if (!dFull || !d.embeddings || norm?.basis !== "OBSERVED")
				throw new TypeError("Missing post-hoc control rows");
			const hiddenWidth = norm.tensor.shape[0];
			const vocab = a.identity.vocab;
			const publicPrefix = f32Row(d.embeddings, position, hiddenWidth);
			postHoc = {
				callbackOffTrialId: basename(a.directory),
				publicEmbeddingTrialId: basename(d.directory),
				samePrefixLogitsAvsC: compareVectors(
					f32Row(a.logits, 0, vocab),
					f32Row(prefixTrial.logits, 0, vocab),
					true,
				),
				samePrefixPublicVsCapturedNorm: compareVectors(publicPrefix, readNativeVector(prefix.payload, norm), false),
				crossSchedulePublicNorm: compareVectors(f32Row(dFull, position, hiddenWidth), publicPrefix, false),
			};
		}
		return {
			position,
			trialId: basename(prefixTrial.directory),
			schedules: compareNativeSchedules(reference.manifest, prefix.manifest),
			rows,
			postHoc,
		};
	});
	const results = Object.fromEntries(
		Object.entries(comparisons).map(([label, values]) => [
			label,
			{
				count: values.length,
				failed: values.filter((r) => !r.pass).length,
				maxAbs: Math.max(...values.map((r) => r.maxAbs)),
				maxRmse: Math.max(...values.map((r) => r.rmse)),
				maxRelativeL2: values.some((r) => r.relativeL2 === null)
					? null
					: Math.max(...values.map((r) => r.relativeL2 ?? 0)),
				argmaxDisagreements: values.filter((r) => r.argmax === false).length,
				minTopKOverlap: values[0].topKOverlap === null ? null : Math.min(...values.map((r) => r.topKOverlap ?? 0)),
			},
		]),
	);
	const performanceByCondition = Object.fromEntries(
		conditions.map((key) => {
			const ms = trials[key].map((t) => t.metrics);
			return [
				key,
				{
					n: ms.length,
					prefillTokensPerSecond: describe(ms.map((m) => (1000 * CALIBRATION_PLAN.prefill) / m.prefillMs)),
					decodeTokensPerSecond: describe(
						ms.map((m) => (1000 * (CALIBRATION_PLAN.tokens.length - CALIBRATION_PLAN.prefill)) / m.decodeMs),
					),
					wallMs: describe(ms.map((m) => m.wallMs)),
					peakRssKiB: describe(ms.map((m) => m.peakRssKiB)),
					capturedBytes: describe(ms.map((m) => m.capturedBytes)),
					collectedTensors: describe(ms.map((m) => m.collectedTensors)),
					copiedRows: describe(
						trials[key].map(
							(t) => t.capture?.manifest.observations.filter((r) => r.basis === "OBSERVED").length ?? 0,
						),
					),
				},
			];
		}),
	);
	const graphDiagnostics =
		backend === "cuda"
			? (["A", "B", "C"] as const).map((condition) => {
					const trial = runTrial(
						{ ...config, cudaGraphDiagnostics: true },
						{
							...CALIBRATION_PLAN,
							backend,
							condition,
							positions: condition === "C" ? CALIBRATION_PLAN.positions : [],
							selectors: condition === "C" ? CALIBRATION_PLAN.selectors : [],
						},
					);
					return {
						condition,
						trialId: basename(trial.directory),
						counters: trial.metrics.graph,
						lines: trial.graphDiagnostics,
						cudaBudget: trial.metrics.cudaBudget,
					};
				})
			: [];
	return {
		backend,
		identity: trials.A[0].identity,
		schedule: trials.A[0].schedule,
		order: ORDER,
		tolerances: TOLERANCES,
		result: Object.values(results).every((r) => r.failed === 0) ? "within-tolerance" : "outside-tolerance",
		matchedSchedule: {
			pass: Object.entries(results).every(([label, r]) => label === "prefix-row-witness" || r.failed === 0),
			logitsBitwiseEqual: matchedLogitsBitwise,
			publicEmbeddingsBitwiseEqual: publicEmbeddingsBitwise,
		},
		crossSchedule: { prefixWitnessPass: results["prefix-row-witness"].failed === 0 },
		comparisons: results,
		prefixChecks,
		performanceByCondition,
		graphDiagnostics,
		trials: Object.fromEntries(
			conditions.map((condition) => [
				condition,
				trials[condition].map((trial) => ({
					...trial.metrics,
					trialId: basename(trial.directory),
					logitsSha256: sha256(trial.logits),
					captureManifestSha256: trial.capture?.manifestSha256 ?? null,
				})),
			]),
		),
		peakDeviceMemory: {
			basis: "UNAVAILABLE",
			reason: "No process-attributed peak device-memory telemetry was collected.",
		},
	};
}
