import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
	closeSync,
	constants,
	fstatSync,
	mkdtempSync,
	openSync,
	readFileSync,
	readSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { release } from "node:os";
import { join, resolve } from "node:path";
import { readNativeCapture, sha256 } from "../../adapters/observe-representation/native-capture.ts";
import { readBoundedCaptureFileV0 } from "../../adapters/observe-representation/observer.ts";
import {
	NATIVE_CAPTURE_SCHEMA,
	NATIVE_LIMITS,
	type NativePlan,
	validateNativeCapture,
	validateNativePlan,
} from "../../protocol/native-activation-capture.ts";

export class RunFailure extends Error {
	readonly code: string;
	constructor(code: string, message: string) {
		super(message);
		this.code = code;
	}
}

function check(condition: unknown, code: string, message: string): asserts condition {
	if (!condition) throw new RunFailure(code, message);
}

function digestFd(fd: number, length: number, deadline: number): string {
	const hash = createHash("sha256");
	const scratch = Buffer.allocUnsafe(1024 * 1024);
	for (let pos = 0; pos < length; ) {
		check(performance.now() < deadline, "TIMEOUT", "Digest calculation exceeded the preparation deadline");
		const n = readSync(fd, scratch, 0, Math.min(scratch.length, length - pos), pos);
		check(n > 0, "INPUT_CHANGED", "Input truncated while hashing");
		hash.update(scratch.subarray(0, n));
		pos += n;
	}
	return hash.digest("hex");
}

function pinnedInput(path: string, maxBytes: number) {
	const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
	try {
		const before = fstatSync(fd, { bigint: true });
		check(
			before.isFile() && before.size > 0n && before.size <= BigInt(maxBytes),
			"INPUT_BUDGET",
			"Input is not a regular file within the size limit",
		);
		const stable = () => {
			const after = fstatSync(fd, { bigint: true });
			check(
				after.size === before.size && after.mtimeNs === before.mtimeNs && after.ctimeNs === before.ctimeNs,
				"INPUT_CHANGED",
				"Input changed during the run",
			);
		};
		const bytes = Number(before.size);
		const digest = (deadline: number) => {
			const hash = digestFd(fd, bytes, deadline);
			stable();
			return hash;
		};
		return { fd, bytes, digest, stable };
	} catch (e) {
		closeSync(fd);
		throw e;
	}
}

function preflight(plan: NativePlan, modelBytes: number) {
	const mem = readFileSync("/proc/meminfo", "utf8");
	const availableKiB = Number(/^MemAvailable:\s+(\d+) kB$/m.exec(mem)?.[1]);
	check(
		availableKiB >= (plan.backend === "cpu" ? 3 : 6) * 1024 ** 2,
		"HOST_BUDGET",
		"Insufficient available host memory",
	);
	if (plan.backend === "cpu") return { driver: null, freeCudaMiB: null };
	const result = spawnSync("nvidia-smi", ["--query-gpu=memory.free,driver_version", "--format=csv,noheader,nounits"], {
		encoding: "utf8",
		timeout: 5000,
		killSignal: "SIGKILL",
		maxBuffer: 4096,
		env: { PATH: "/usr/bin:/bin", LC_ALL: "C" },
	});
	const match = /^(\d+), ([0-9.]+)$/.exec(result.stdout?.trim() ?? "");
	check(result.status === 0 && match, "BACKEND_UNAVAILABLE", "An isolated, single NVIDIA device is required");
	const freeCudaMiB = Number(match[1]);
	check(
		freeCudaMiB * 1024 ** 2 >= modelBytes + 4 * 1024 ** 3,
		"BACKEND_BUDGET",
		"CUDA requires the GGUF size plus 4 GiB free headroom",
	);
	return { driver: match[2], freeCudaMiB };
}

export interface TrialInputs {
	binary: string;
	model: string;
	expectedSha256: string;
	out: string;
	timeoutMs: number;
}

export function runTrial(inputs: TrialInputs, rawPlan: unknown) {
	const plan = validateNativePlan(rawPlan);
	check(
		/^[a-f0-9]{64}$/.test(inputs.expectedSha256) &&
			Number.isInteger(inputs.timeoutMs) &&
			inputs.timeoutMs >= 100 &&
			inputs.timeoutMs <= 300_000,
		"INVALID_PLAN",
		"An expected GGUF SHA-256 and a bounded timeout are required",
	);
	const binary = realpathSync(inputs.binary);
	const deadline = performance.now() + inputs.timeoutMs;
	const gguf = pinnedInput(resolve(inputs.model), (plan.backend === "cpu" ? 2 : 18) * 1024 ** 3);
	try {
		const { driver, freeCudaMiB } = preflight(plan, gguf.bytes);
		const modelSha256 = gguf.digest(deadline);
		check(
			modelSha256 === inputs.expectedSha256,
			"MODEL_DIGEST",
			"GGUF SHA-256 does not match the expected checkpoint",
		);
		const executable = pinnedInput(binary, 256 * 1024 ** 2);
		try {
			const binarySha256 = executable.digest(deadline);
			check(performance.now() < deadline, "TIMEOUT", "Preparation exceeded the run timeout");
			const directory = mkdtempSync(join(realpathSync(inputs.out), "endo-native-"));
			try {
				const capturedAt = new Date().toISOString();
				const t0 = performance.now();
				const run = spawnSync("/proc/self/fd/4", ["--run"], {
					stdio: ["pipe", "pipe", "pipe", gguf.fd, executable.fd],
					cwd: directory,
					input: JSON.stringify(plan),
					encoding: "utf8",
					timeout: Math.max(Math.floor(deadline - t0), 1),
					killSignal: "SIGKILL",
					maxBuffer: 1024 * 1024,
					env: { LC_ALL: "C" },
				});
				const wallMs = performance.now() - t0;
				check(
					!run.error,
					(run.error as NodeJS.ErrnoException | undefined)?.code === "ETIMEDOUT" ? "TIMEOUT" : "PROCESS_FAILURE",
					"Native process could not finish within its budget",
				);
				check(!run.signal, "PROCESS_FAILURE", "Native process terminated by signal");
				const result = JSON.parse(run.stdout);
				if (run.status !== 0) {
					const code =
						typeof result?.error === "string" && /^[A-Z_]{1,40}$/.test(result.error)
							? result.error
							: "NATIVE_FAILURE";
					throw new RunFailure(code, "Native capture refused the run");
				}
				gguf.stable();
				executable.stable();
				for (const key of ["peakRssKiB", "prefillMs", "decodeMs", "collectedTensors", "capturedBytes"] as const) {
					check(
						typeof result[key] === "number" && Number.isFinite(result[key]) && result[key] >= 0,
						"PROCESS_PROTOCOL",
						"Invalid native metrics",
					);
				}
				check(
					Number.isInteger(result.vocab) &&
						result.vocab > 0 &&
						result.vocab <= 262144 &&
						Number.isInteger(result.width) &&
						result.width > 0 &&
						result.width <= NATIVE_LIMITS.width,
					"PROCESS_PROTOCOL",
					"Invalid native output dimensions",
				);
				const readOutput = (name: string, length: number) => {
					const read = readBoundedCaptureFileV0(join(directory, name), length);
					check(read.ok && read.bytes.length === length, "PROCESS_PROTOCOL", `Unexpected ${name} length`);
					return read.bytes;
				};
				const logitBytes = (plan.tokens.length - plan.prefill + 1) * result.vocab * 4;
				check(logitBytes <= NATIVE_LIMITS.logits, "PROCESS_PROTOCOL", "Logit budget exceeded");
				const logits = readOutput("logits.bin", logitBytes);
				const embeddings =
					plan.condition === "D" ? readOutput("embeddings.bin", plan.tokens.length * result.width * 4) : null;
				if (plan.condition === "C") {
					check(
						Number.isInteger(result.capturedBytes) &&
							result.capturedBytes <= plan.maxBytes &&
							Array.isArray(result.observations),
						"PROCESS_PROTOCOL",
						"Invalid native capture metadata",
					);
					const payload = readOutput("tensors.bin", result.capturedBytes);
					const manifest = validateNativeCapture({
						schemaVersion: NATIVE_CAPTURE_SCHEMA,
						runId: randomUUID(),
						capturedAt,
						executionRole: "primary-observation",
						fixtureNotice: null,
						acquisition: "ggml-sched-two-phase-selected-rows",
						plan,
						model: {
							name: result.modelName,
							sha256: modelSha256,
							fileType: result.fileType,
							quantizationVersion: result.quantizationVersion,
							tokenizerModel: result.tokenizerModel,
							tokenizerPre: result.tokenizerPre,
							width: result.width,
							vocab: result.vocab,
							layers: result.layers,
							loop: result.loop,
						},
						engine: {
							revision: result.engine,
							binarySha256,
							build: result.build,
							runtime: result.runtime,
							device: result.device,
							driver,
						},
						execution: {
							kernelRelease: release(),
							effectiveContext: result.effectiveContext,
							nBatch: result.nBatch,
							nUbatch: result.nUbatch,
							timeoutMs: inputs.timeoutMs,
							flashAttention: false,
							allOutputRows: true,
						},
						payload: { bytes: payload.length, sha256: sha256(payload) },
						complete: result.observations.every((r: { basis: unknown }) => r.basis === "OBSERVED"),
						observations: result.observations,
					});
					const encoded = `${JSON.stringify(manifest)}\n`;
					check(
						Buffer.byteLength(encoded) <= NATIVE_LIMITS.manifest,
						"PROCESS_PROTOCOL",
						"Manifest budget exceeded",
					);
					writeFileSync(join(directory, "manifest.json"), encoded, { flag: "wx", mode: 0o600 });
				} else {
					check(
						result.capturedBytes === 0 &&
							result.collectedTensors === 0 &&
							Array.isArray(result.observations) &&
							result.observations.length === 0,
						"PROCESS_PROTOCOL",
						"An unobserved run returned capture data",
					);
				}
				return {
					directory,
					logits,
					embeddings,
					capture: plan.condition === "C" ? readNativeCapture(directory) : null,
					identity: {
						engine: result.engine as string,
						build: result.build as string,
						binarySha256,
						modelSha256,
						effectiveContext: result.effectiveContext as number,
						vocab: result.vocab as number,
						driver,
					},
					metrics: {
						wallMs,
						peakRssKiB: result.peakRssKiB as number,
						prefillMs: result.prefillMs as number,
						decodeMs: result.decodeMs as number,
						collectedTensors: result.collectedTensors as number,
						capturedBytes: result.capturedBytes as number,
						freeCudaMiB,
					},
				};
			} catch (e) {
				rmSync(directory, { recursive: true, force: true });
				throw e;
			}
		} finally {
			closeSync(executable.fd);
		}
	} finally {
		closeSync(gguf.fd);
	}
}
