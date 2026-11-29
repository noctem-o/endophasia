import { createHash } from "node:crypto";
import { closeSync, constants, lstatSync, openSync } from "node:fs";
import { resolve } from "node:path";
import {
	NATIVE_LIMITS,
	type NativeCaptureManifest,
	type NativeObservation,
	type NativeSelector,
	nativeCoordinate,
	validateNativeCapture,
} from "../../protocol/native-activation-capture.ts";
import {
	ENDO_OBSERVE_IDENTIFIER_PATTERN_V0,
	ENDO_OBSERVE_REPRESENTATION_CAPTURE_SCHEMA_V0,
	type EndoObserveRepresentationCaptureV0,
	validateEndoObserveRepresentationCaptureV0,
} from "../../protocol/observe-representation.ts";
import { readBoundedCaptureFileV0 } from "./observer.ts";

export function sha256(bytes: Buffer): string {
	return createHash("sha256").update(bytes).digest("hex");
}

export interface LoadedNativeCapture {
	manifest: NativeCaptureManifest;
	manifestSha256: string;
	payload: Buffer;
}

export function readNativeCapture(directory: string): LoadedNativeCapture {
	const fd = openSync(resolve(directory), constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
	try {
		const read = (file: "manifest.json" | "tensors.bin", max: number) => {
			const path = `/proc/self/fd/${fd}/${file}`;
			const entry = lstatSync(path, { bigint: true });
			if (!entry.isFile() || entry.nlink !== 1n)
				throw new TypeError(`Not a single-link regular capture entry: ${file}`);
			const result = readBoundedCaptureFileV0(path, max, entry);
			if (!result.ok) throw new TypeError(`Cannot read capture entry: ${file}`);
			return result.bytes;
		};
		const bytes = read("manifest.json", NATIVE_LIMITS.manifest);
		const parsed: unknown = JSON.parse(bytes.toString("utf8"));
		if (!bytes.equals(Buffer.from(`${JSON.stringify(parsed)}\n`))) {
			throw new TypeError("Capture manifest is not in compact writer form");
		}
		const manifest = validateNativeCapture(parsed);
		const payload = read("tensors.bin", manifest.payload.bytes);
		if (payload.length !== manifest.payload.bytes || sha256(payload) !== manifest.payload.sha256) {
			throw new TypeError("Native tensor payload integrity failure");
		}
		return { manifest, manifestSha256: sha256(bytes), payload };
	} finally {
		closeSync(fd);
	}
}

export function readNativeVector(payload: Buffer, record: Extract<NativeObservation, { basis: "OBSERVED" }>): number[] {
	const width = record.tensor.shape[0];
	if (record.tensor.dtype === "f32") {
		return Array.from({ length: width }, (_, i) => payload.readFloatLE(record.offset + i * 4));
	}
	return Array.from({ length: width }, (_, i) => {
		const bits = payload.readUInt16LE(record.offset + i * 2);
		const sign = bits & 0x8000 ? -1 : 1;
		const exp = (bits >>> 10) & 31;
		const fraction = bits & 1023;
		if (exp === 31) return fraction ? Number.NaN : sign * Number.POSITIVE_INFINITY;
		return exp ? sign * 2 ** (exp - 15) * (1 + fraction / 1024) : sign * 2 ** -24 * fraction;
	});
}

export function toObserveRepresentation(
	{ manifest, manifestSha256, payload }: LoadedNativeCapture,
	hook: NativeSelector["hook"],
	pass: number | null,
): EndoObserveRepresentationCaptureV0 {
	const scope = manifest.observations.filter((r) => {
		const selector = manifest.plan.selectors[r.selector];
		return selector.hook === hook && selector.pass === pass;
	});
	const records = scope.filter((r) => r.basis === "OBSERVED");
	if (!records.length || records.length * manifest.model.width > 400_000) {
		throw new TypeError("Observe conversion requires a nonempty slice of at most 400,000 scalars");
	}
	const dtype = records[0].tensor.dtype;
	if (records.some((r) => r.tensor.dtype !== dtype)) throw new TypeError("Observe slice mixes activation dtypes");
	const hookPoint = `native.${manifest.plan.architecture}.${hook}${pass === null ? "" : `.pass-${pass}`}`;
	const modelId = manifest.model.name;
	const quantization = manifest.model.fileType === 7 ? "Q8_0" : manifest.model.fileType === 14 ? "Q4_K_S" : "Q4_K_M";
	const points = records.map((r, sourceIndex) => {
		const coord = nativeCoordinate(manifest, r.selector, r.position);
		return {
			pointId: `native-${r.selector}-${r.position}`,
			sourceIndex,
			layer: coord.physicalLayer,
			tokenIndex: coord.position,
			tokenId: coord.tokenId,
			tokenText: null,
			eventRef: null,
			hookPoint,
			vector: readNativeVector(payload, r),
			topNextToken: null,
		};
	});
	const layers = [...new Set(points.flatMap((p) => (p.layer === null ? [] : [p.layer])))].sort((a, b) => a - b);
	return validateEndoObserveRepresentationCaptureV0({
		schemaVersion: ENDO_OBSERVE_REPRESENTATION_CAPTURE_SCHEMA_V0,
		artifact: {
			artifactId: `native-${manifestSha256}-${hook}-${pass ?? "none"}`,
			capturedAt: manifest.capturedAt,
			promptId: null,
			sequenceLength: manifest.plan.tokens.length,
		},
		subject: {
			executionRole: manifest.executionRole,
			replayOf: null,
			fixtureNotice: manifest.fixtureNotice,
			model: {
				family: manifest.plan.architecture,
				modelId:
					modelId && ENDO_OBSERVE_IDENTIFIER_PATTERN_V0.test(modelId) ? modelId : `gguf-${manifest.model.sha256}`,
				revision: null,
				weightDigestSha256: manifest.model.sha256,
				weightDtype: quantization,
				quantization: { method: quantization, revision: String(manifest.model.quantizationVersion) },
			},
			backend: {
				framework: "llama.cpp",
				frameworkVersion: manifest.engine.revision,
				driver: manifest.engine.driver ?? "not-applicable",
				computeDtype: "unknown",
				device: manifest.plan.backend,
				attentionKernel: null,
			},
			weightProcessing: {
				mode: "native-quantized",
				foldLn: null,
				centerWritingWeights: null,
				centerUnembed: null,
				foldValueBiases: null,
			},
			captureLocation: {
				hookPoint,
				tensorShape: [manifest.model.width],
				dModel: manifest.model.width,
				headSemantics: {
					queryHeads: null,
					kvHeads: null,
					layout: manifest.plan.architecture === "llama" && hook === "l_out" ? "residual-stream" : "unavailable",
				},
			},
		},
		backendCapabilities: {
			supportedHookPoints: [hookPoint],
			supportedHookPointsCount: 1,
			nonFireableHookPoints: [],
			nonFireableHookPointsCount: 0,
			providesSequenceLogits: false,
			supportedFeatures: ["native-selected-row", dtype],
			unavailableSignals: [
				{ signal: "attention-heads", basis: "UNAVAILABLE", reason: "These sites do not expose a head axis." },
				{ signal: "expert-routing", basis: "UNAVAILABLE", reason: "This slice does not capture routing." },
				...(scope.length === records.length
					? []
					: [
							{
								signal: "missing-selected-rows",
								basis: "UNAVAILABLE",
								reason: `${scope.length - records.length} requested rows were unavailable; see the native manifest.`,
							},
						]),
			],
		},
		dimensions: {
			layers:
				layers.length > 0
					? { supported: true, availableLayers: layers, defaultLayer: layers[0] }
					: { supported: false, basis: "UNAVAILABLE", reason: "Model output is not assigned a physical layer." },
			tokens: { supported: true, tokenCount: manifest.plan.tokens.length },
		},
		points,
		interpretations: [],
	});
}
