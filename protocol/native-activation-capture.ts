import { isIso8601UtcV0, isPlainJsonObjectV0 } from "./primitives.ts";

export const NATIVE_CAPTURE_SCHEMA = "endo.native-activation-capture.v0";
export const NATIVE_ENGINE_PIN = "fa9f928f25a5fc765c7d0d1c7deb64e8f1a762a4";
export const NATIVE_LIMITS = {
	manifest: 1024 * 1024,
	payload: 16 * 1024 * 1024,
	logits: 32 * 1024 * 1024,
	tokens: 64,
	selectors: 32,
	records: 512,
	width: 8192,
} as const;

export interface NativeSelector {
	hook: "l_out" | "result_norm";
	layer: number | null;
	pass: number | null;
}

export interface NativePlan {
	architecture: "llama" | "inkling2_loop";
	backend: "cpu" | "cuda";
	condition: "A" | "B" | "C" | "D";
	context: number;
	threads: number;
	tokens: number[];
	prefill: number;
	positions: number[];
	selectors: NativeSelector[];
	maxRecords: number;
	maxBytes: number;
}

export interface NativeLoop {
	start: number;
	end: number;
	passes: number;
	blockSize: number;
	gateRank: number;
	varying: boolean;
}

export interface NativeTokenSchedule {
	id: string;
	requestedContext: number;
	effectiveContext: number;
	batch: number;
	ubatch: number;
	steps: { phase: "prefill" | "decode"; firstPosition: number; tokenCount: number }[];
}

export function nativeTokenSchedule(
	plan: Pick<NativePlan, "context" | "prefill" | "tokens">,
	execution: { effectiveContext: number; nBatch: number; nUbatch: number },
): NativeTokenSchedule {
	const { context, prefill, tokens } = plan;
	const { effectiveContext, nBatch, nUbatch } = execution;
	const decode = tokens.length - prefill;
	return {
		id: `native-schedule.v0/c${context}-${effectiveContext}/b${nBatch}-${nUbatch}/p${prefill}/d${decode}`,
		requestedContext: context,
		effectiveContext,
		batch: nBatch,
		ubatch: nUbatch,
		steps: [
			{ phase: "prefill", firstPosition: 0, tokenCount: prefill },
			...Array.from({ length: decode }, (_, i) => ({
				phase: "decode" as const,
				firstPosition: prefill + i,
				tokenCount: 1,
			})),
		],
	};
}

export function compareNativeSchedules(
	left: Pick<NativeCaptureManifest, "plan" | "execution">,
	right: Pick<NativeCaptureManifest, "plan" | "execution">,
) {
	const leftId = left.execution.schedule?.id ?? nativeTokenSchedule(left.plan, left.execution).id;
	const rightId = right.execution.schedule?.id ?? nativeTokenSchedule(right.plan, right.execution).id;
	return { match: leftId === rightId, leftId, rightId };
}

export function cudaBudgetFits(requiredBytes: number, freeBytes: number, marginBytes: number) {
	return freeBytes >= marginBytes && requiredBytes <= freeBytes - marginBytes;
}

export interface NativeCudaBudget {
	ggufTensorCount: number;
	ggufTensorBytes: number;
	deviceModelBytes: number;
	contextBytes: number;
	computeBytes: number;
	graphReserveBytes: number;
	marginBytes: number;
	nvmlFreeBytes: number;
	driverFreeBeforeSizingBytes: number;
	driverFreeAfterSizingBytes: number;
	driverDeltaBytes: number;
	requiredBytes: number;
	effectiveContext: number;
	batch: number;
	ubatch: number;
	keyCache: "f16";
	valueCache: "f16";
}

const unavailable = [
	"not-observed",
	"ambiguous-name",
	"unsupported-operation",
	"unsupported-dtype",
	"unsupported-layout",
	"unsupported-storage",
	"capture-budget",
] as const;

interface NativeTensor {
	name: string;
	operation: "ADD" | "MUL" | "RMS_NORM" | "GET_ROWS";
	dtype: "f32" | "f16";
	shape: number[];
	strides: number[];
	row: number;
	storage: "CPU" | "CUDA";
}

export type NativeObservation = { selector: number; position: number } & (
	| { basis: "UNAVAILABLE"; reason: (typeof unavailable)[number] }
	| { basis: "OBSERVED"; tensor: NativeTensor; offset: number; length: number }
);

export interface NativeCaptureManifest {
	schemaVersion: typeof NATIVE_CAPTURE_SCHEMA;
	runId: string;
	capturedAt: string;
	executionRole: "primary-observation" | "test-fixture";
	fixtureNotice: string | null;
	acquisition: "ggml-sched-two-phase-selected-rows";
	plan: NativePlan & { condition: "C" };
	model: {
		name: string | null;
		sha256: string;
		fileType: number;
		quantizationVersion: number;
		tokenizerModel: string;
		tokenizerPre: string | null;
		width: number;
		vocab: number;
		layers: number;
		loop: NativeLoop | null;
	};
	engine: {
		revision: typeof NATIVE_ENGINE_PIN;
		binarySha256: string;
		build: string;
		runtime: string;
		device: string;
		driver: string | null;
	};
	execution: {
		kernelRelease: string;
		effectiveContext: number;
		nBatch: number;
		nUbatch: number;
		timeoutMs: number;
		flashAttention: false;
		allOutputRows: true;
		cudaBudget?: NativeCudaBudget;
		schedule?: NativeTokenSchedule;
	};
	payload: { bytes: number; sha256: string };
	complete: boolean;
	observations: NativeObservation[];
}

type Obj = Record<string, unknown>;

function requireNative(ok: unknown, field: string): asserts ok {
	if (!ok) throw new TypeError(`Invalid native capture: ${field}`);
}

function exact(value: unknown, keys: string) {
	const members = keys.split(" ");
	return (
		typeof value === "object" &&
		value !== null &&
		isPlainJsonObjectV0(value) &&
		Object.keys(value).length === members.length &&
		members.every((key) => Object.hasOwn(value, key))
	);
}

function n(value: unknown, min: number, max: number): value is number {
	return typeof value === "number" && Number.isSafeInteger(value) && value >= min && value <= max;
}

function text(value: unknown, max = 256): value is string {
	return typeof value === "string" && value.length > 0 && value.length <= max && !/[\u0000-\u001f\u007f]/.test(value);
}

function sha(value: unknown): value is string {
	return typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
}

export function validateNativeCudaBudget(raw: unknown): NativeCudaBudget {
	requireNative(
		exact(
			raw,
			"ggufTensorCount ggufTensorBytes deviceModelBytes contextBytes computeBytes graphReserveBytes marginBytes nvmlFreeBytes driverFreeBeforeSizingBytes driverFreeAfterSizingBytes driverDeltaBytes requiredBytes effectiveContext batch ubatch keyCache valueCache",
		),
		"CUDA budget fields",
	);
	const q = raw as Obj;
	const gib = 1024 ** 3;
	requireNative(
		n(q.ggufTensorCount, 1, 100000) &&
			n(q.ggufTensorBytes, 1, 18 * gib) &&
			n(q.deviceModelBytes, 1, 64 * gib) &&
			n(q.contextBytes, 0, 64 * gib) &&
			n(q.computeBytes, 1, 64 * gib) &&
			q.graphReserveBytes === 128 * 1024 ** 2 &&
			n(q.marginBytes, 128 * 1024 ** 2, 8 * gib) &&
			n(q.nvmlFreeBytes, 1, 1024 * gib) &&
			n(q.driverFreeBeforeSizingBytes, 0, 1024 * gib) &&
			n(q.driverFreeAfterSizingBytes, 0, 1024 * gib) &&
			n(q.effectiveContext, 32, 256) &&
			n(q.batch, 1, 64) &&
			n(q.ubatch, 1, q.batch) &&
			q.keyCache === "f16" &&
			q.valueCache === "f16",
		"CUDA budget inputs",
	);
	const delta =
		q.nvmlFreeBytes - Math.min(q.nvmlFreeBytes, q.driverFreeBeforeSizingBytes, q.driverFreeAfterSizingBytes);
	const required =
		Math.max(q.ggufTensorBytes, q.deviceModelBytes) + q.contextBytes + q.computeBytes + q.graphReserveBytes + delta;
	requireNative(
		q.driverDeltaBytes === delta &&
			q.requiredBytes === required &&
			cudaBudgetFits(required, q.nvmlFreeBytes, q.marginBytes),
		"CUDA budget arithmetic or headroom",
	);
	return raw as NativeCudaBudget;
}

function intList(value: unknown, min: number, max: number, limit: number): value is number[] {
	return Array.isArray(value) && value.length <= limit && value.every((i) => n(i, min, max));
}

export function validateNativePlan(raw: unknown): NativePlan {
	requireNative(
		exact(
			raw,
			"architecture backend condition context threads tokens prefill positions selectors maxRecords maxBytes",
		),
		"plan fields",
	);
	const p = raw as Obj;
	requireNative(p.architecture === "llama" || p.architecture === "inkling2_loop", "architecture");
	requireNative(p.backend === "cpu" || p.backend === "cuda", "backend");
	requireNative(p.condition === "A" || p.condition === "B" || p.condition === "C" || p.condition === "D", "condition");
	requireNative(n(p.context, 32, 256) && n(p.threads, 1, 4), "context or threads");
	requireNative(
		intList(p.tokens, 0, 262143, NATIVE_LIMITS.tokens) &&
			p.tokens.length > 0 &&
			p.tokens.length <= p.context &&
			n(p.prefill, 1, p.tokens.length),
		"token schedule",
	);
	requireNative(
		intList(p.positions, 0, p.tokens.length - 1, NATIVE_LIMITS.tokens) &&
			p.positions.every((x, i, xs) => i === 0 || xs[i - 1] < x),
		"sorted unique token positions",
	);
	requireNative(Array.isArray(p.selectors) && p.selectors.length <= NATIVE_LIMITS.selectors, "selectors");
	requireNative(
		n(p.maxRecords, 1, NATIVE_LIMITS.records) && n(p.maxBytes, 1, NATIVE_LIMITS.payload),
		"capture budget",
	);
	requireNative(
		p.condition === "C"
			? p.positions.length > 0 && p.selectors.length > 0 && p.positions.length * p.selectors.length <= p.maxRecords
			: p.positions.length === 0 && p.selectors.length === 0,
		"selection does not fit condition or record budget",
	);
	const keys = new Set<string>();
	for (const selector of p.selectors) {
		requireNative(exact(selector, "hook layer pass"), "selector fields");
		const s = selector as Obj;
		requireNative(
			(s.hook === "result_norm" && s.layer === null && s.pass === null) ||
				(s.hook === "l_out" &&
					n(s.layer, 0, 255) &&
					(s.pass === null || (p.architecture === "inkling2_loop" && n(s.pass, 0, 63)))),
			"selector coordinate",
		);
		const key = `${s.hook}/${s.layer}/${s.pass}`;
		requireNative(!keys.has(key), "duplicate selector");
		keys.add(key);
	}
	return raw as NativePlan;
}

export function nativeCoordinate(manifest: NativeCaptureManifest, selector: number, position: number) {
	const { layer, pass, hook } = manifest.plan.selectors[selector];
	const loop = manifest.model.loop;
	const span = loop ? loop.end - loop.start : 0;
	const schedule = manifest.execution.schedule ?? nativeTokenSchedule(manifest.plan, manifest.execution);
	const scheduleStep = position < manifest.plan.prefill ? 0 : position - manifest.plan.prefill + 1;
	const stage =
		layer === null
			? "model-output"
			: !loop
				? "transformer"
				: layer < loop.start
					? "prelude"
					: layer < loop.end
						? "core"
						: "coda";
	return {
		runId: manifest.runId,
		sequence: 0,
		position,
		tokenId: manifest.plan.tokens[position],
		scheduleId: schedule.id,
		scheduleStep,
		phase: schedule.steps[scheduleStep].phase,
		physicalLayer: layer,
		executionLayer: layer === null ? null : layer + (pass ?? (stage === "coda" && loop ? loop.passes - 1 : 0)) * span,
		cacheSlot:
			layer === null
				? null
				: loop && pass !== null && pass > 0
					? manifest.model.layers + (pass - 1) * span + layer - loop.start
					: layer,
		recurrentPass: pass,
		stage,
		block: layer !== null && loop ? Math.floor(layer / loop.blockSize) : null,
		channel:
			hook === "result_norm"
				? "normalized-model-output"
				: loop
					? "attention-residual-active-block"
					: "residual-after-layer",
		expert: null,
		head: null,
	} as const;
}

export function validateNativeCapture(raw: unknown): NativeCaptureManifest {
	requireNative(
		exact(
			raw,
			"schemaVersion runId capturedAt executionRole fixtureNotice acquisition plan model engine execution payload complete observations",
		),
		"manifest fields",
	);
	const m = raw as Obj;
	requireNative(
		m.schemaVersion === NATIVE_CAPTURE_SCHEMA && m.acquisition === "ggml-sched-two-phase-selected-rows",
		"schema or acquisition",
	);
	requireNative(
		typeof m.runId === "string" &&
			/^[a-z0-9][a-z0-9-]{0,63}$/.test(m.runId) &&
			typeof m.capturedAt === "string" &&
			isIso8601UtcV0(m.capturedAt),
		"run identity",
	);
	requireNative(
		(m.executionRole === "primary-observation" && m.fixtureNotice === null) ||
			(m.executionRole === "test-fixture" && text(m.fixtureNotice)),
		"execution role",
	);
	const p = validateNativePlan(m.plan);
	requireNative(p.condition === "C", "capture requires condition C");

	requireNative(
		exact(m.model, "name sha256 fileType quantizationVersion tokenizerModel tokenizerPre width vocab layers loop"),
		"model fields",
	);
	const model = m.model as Obj;
	requireNative(
		(model.name === null || text(model.name)) &&
			sha(model.sha256) &&
			(model.fileType === 7 || model.fileType === 14 || model.fileType === 15) &&
			n(model.quantizationVersion, 0, 65535) &&
			text(model.tokenizerModel) &&
			(model.tokenizerPre === null || text(model.tokenizerPre)) &&
			n(model.width, 1, NATIVE_LIMITS.width) &&
			n(model.vocab, 1, 262144) &&
			n(model.layers, 1, 256),
		"model identity",
	);
	const { width, vocab, layers } = model;
	requireNative(
		p.tokens.every((t) => t < vocab),
		"token ID exceeds vocabulary",
	);
	let loop: NativeLoop | null = null;
	if (p.architecture === "inkling2_loop") {
		requireNative(exact(model.loop, "start end passes blockSize gateRank varying"), "loop fields");
		const info = model.loop as Obj;
		requireNative(
			n(info.start, 1, layers - 1) &&
				n(info.end, info.start + 1, layers) &&
				typeof info.varying === "boolean" &&
				n(info.passes, info.varying ? 1 : 2, 64) &&
				n(info.blockSize, 1, layers) &&
				n(info.gateRank, 1, NATIVE_LIMITS.width) &&
				info.start % info.blockSize === 0 &&
				info.end % info.blockSize === 0 &&
				layers + (info.end - info.start) * (info.passes - 1) <= 256,
			"loop geometry",
		);
		loop = info as unknown as NativeLoop;
	} else {
		requireNative(model.loop === null, "unexpected loop metadata");
	}
	for (const s of p.selectors) {
		if (s.layer === null) continue;
		requireNative(s.layer < layers, "physical layer");
		const core = loop && s.layer >= loop.start && s.layer < loop.end;
		requireNative(core && loop ? n(s.pass, 0, loop.passes - 1) : s.pass === null, "recurrent pass");
	}
	requireNative(exact(m.engine, "revision binarySha256 build runtime device driver"), "engine fields");
	const e = m.engine as Obj;
	requireNative(
		e.revision === NATIVE_ENGINE_PIN &&
			sha(e.binarySha256) &&
			text(e.build, 4096) &&
			text(e.runtime, 4096) &&
			text(e.device) &&
			(p.backend === "cpu" ? e.device === "CPU" && e.driver === null : text(e.driver)),
		"engine provenance",
	);
	requireNative(isPlainJsonObjectV0(m.execution), "execution fields");
	const ex = m.execution as Obj;
	const hasCudaBudget = Object.hasOwn(ex, "cudaBudget");
	const hasSchedule = Object.hasOwn(ex, "schedule");
	requireNative(
		(!hasCudaBudget || p.backend === "cuda") &&
			exact(
				ex,
				`kernelRelease effectiveContext nBatch nUbatch timeoutMs flashAttention allOutputRows${hasCudaBudget ? " cudaBudget" : ""}${hasSchedule ? " schedule" : ""}`,
			),
		"execution fields",
	);
	requireNative(
		text(ex.kernelRelease) &&
			n(ex.effectiveContext, p.context, 256) &&
			n(ex.nBatch, p.prefill, NATIVE_LIMITS.tokens) &&
			n(ex.nUbatch, p.prefill, ex.nBatch) &&
			n(ex.timeoutMs, 100, 300000) &&
			ex.flashAttention === false &&
			ex.allOutputRows === true,
		"execution settings",
	);
	if (hasCudaBudget) {
		const budget = validateNativeCudaBudget(ex.cudaBudget);
		requireNative(
			budget.effectiveContext === ex.effectiveContext && budget.batch === ex.nBatch && budget.ubatch === ex.nUbatch,
			"CUDA budget execution configuration",
		);
	}
	if (hasSchedule) {
		requireNative(exact(ex.schedule, "id requestedContext effectiveContext batch ubatch steps"), "schedule fields");
		const s = ex.schedule as Obj;
		const expected = nativeTokenSchedule(p, {
			effectiveContext: ex.effectiveContext,
			nBatch: ex.nBatch,
			nUbatch: ex.nUbatch,
		});
		requireNative(
			s.id === expected.id &&
				s.requestedContext === expected.requestedContext &&
				s.effectiveContext === expected.effectiveContext &&
				s.batch === expected.batch &&
				s.ubatch === expected.ubatch &&
				Array.isArray(s.steps) &&
				s.steps.length === expected.steps.length &&
				s.steps.every(
					(step, i) =>
						exact(step, "phase firstPosition tokenCount") &&
						step.phase === expected.steps[i].phase &&
						step.firstPosition === expected.steps[i].firstPosition &&
						step.tokenCount === expected.steps[i].tokenCount,
				),
			"schedule does not match the executed token plan",
		);
	}
	requireNative(exact(m.payload, "bytes sha256"), "payload fields");
	const payload = m.payload as Obj;
	requireNative(n(payload.bytes, 0, p.maxBytes) && sha(payload.sha256), "payload identity");
	requireNative(
		Array.isArray(m.observations) && m.observations.length === p.selectors.length * p.positions.length,
		"observation coverage",
	);
	let offset = 0;
	let complete = true;
	for (const [index, rawObs] of m.observations.entries()) {
		const r = rawObs as Obj;
		requireNative(
			isPlainJsonObjectV0(r) &&
				r.selector === Math.floor(index / p.positions.length) &&
				r.position === p.positions[index % p.positions.length],
			"observation order or coordinate",
		);
		if (r.basis === "UNAVAILABLE") {
			requireNative(
				exact(r, "selector position basis reason") && unavailable.some((reason) => r.reason === reason),
				"unavailable record",
			);
			complete = false;
			continue;
		}
		requireNative(
			r.basis === "OBSERVED" && exact(r, "selector position basis tensor offset length"),
			"observed record",
		);
		requireNative(exact(r.tensor, "name operation dtype shape strides row storage"), "tensor fields");
		const t = r.tensor as Obj;
		const position = r.position as number;
		const coord = nativeCoordinate(raw as NativeCaptureManifest, r.selector as number, position);
		const output = coord.cacheSlot === null;
		requireNative(
			t.name === (output ? "result_norm" : `l_out-${coord.cacheSlot}`) &&
				(output
					? t.operation === "MUL" || t.operation === "RMS_NORM" || t.operation === "GET_ROWS"
					: t.operation === "ADD") &&
				(t.storage === "CPU" || (p.backend === "cuda" && t.storage === "CUDA")),
			"graph site or storage",
		);
		requireNative(t.dtype === "f32" || t.dtype === "f16", "dtype");
		const element = t.dtype === "f32" ? 4 : 2;
		const rowBytes = element * width;
		const rows = position < p.prefill ? p.prefill : 1;
		requireNative(
			intList(t.shape, 1, NATIVE_LIMITS.width, 4) &&
				t.shape.length === 4 &&
				t.shape[0] === width &&
				t.shape[1] === rows &&
				t.shape[2] === 1 &&
				t.shape[3] === 1 &&
				t.row === (position < p.prefill ? position : 0),
			"shape or token row",
		);
		requireNative(
			intList(t.strides, 1, NATIVE_LIMITS.payload, 4) &&
				t.strides.length === 4 &&
				t.strides[0] === element &&
				t.strides[1] === rowBytes &&
				t.strides[2] === rowBytes * rows &&
				t.strides[3] === rowBytes * rows,
			"strides",
		);
		requireNative(r.offset === offset && r.length === rowBytes, "payload offset or length");
		offset += rowBytes;
	}
	requireNative(payload.bytes === offset && m.complete === complete, "payload length or completeness");
	return raw as NativeCaptureManifest;
}
