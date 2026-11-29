import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
	closeSync,
	constants,
	existsSync,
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
	cudaBudgetFits,
	NATIVE_CAPTURE_SCHEMA,
	NATIVE_LIMITS,
	type NativePlan,
	nativeTokenSchedule,
	validateNativeCapture,
	validateNativeCudaBudget,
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

function preflight(plan: NativePlan, marginMiB: number) {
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
		cudaBudgetFits(512, freeCudaMiB, marginMiB),
		"BACKEND_BUDGET",
		`CUDA sizing bootstrap needs 512 MiB plus the ${marginMiB} MiB margin; NVML reports ${freeCudaMiB} MiB free`,
	);
	return { driver: match[2], freeCudaMiB };
}

export interface TrialInputs {
	binary: string;
	model: string;
	expectedSha256: string;
	out: string;
	timeoutMs: number;
	cudaMarginMiB?: number;
	cudaGraphDiagnostics?: boolean;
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
	const cudaMarginMiB = inputs.cudaMarginMiB ?? 256;
	check(
		Number.isInteger(cudaMarginMiB) && cudaMarginMiB >= 128 && cudaMarginMiB <= 8192,
		"INVALID_PLAN",
		"CUDA safety margin must be 128–8192 MiB",
	);
	const deadline = performance.now() + inputs.timeoutMs;
	const gguf = pinnedInput(resolve(inputs.model), (plan.backend === "cpu" ? 2 : 18) * 1024 ** 3);
	try {
		const { driver, freeCudaMiB } = preflight(plan, cudaMarginMiB);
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
				const cudaGraphDiagnostics = plan.backend === "cuda" && inputs.cudaGraphDiagnostics === true;
				const t0 = performance.now();
				const run = spawnSync("/proc/self/fd/4", ["--run"], {
					stdio: ["pipe", "pipe", "pipe", gguf.fd, executable.fd],
					cwd: directory,
					input: JSON.stringify(
						freeCudaMiB === null
							? plan
							: { ...plan, cudaMarginMiB, cudaFreeMiB: freeCudaMiB, cudaGraphDiagnostics },
					),
					encoding: "utf8",
					timeout: Math.max(Math.floor(deadline - t0), 1),
					killSignal: "SIGKILL",
					maxBuffer: 1024 * 1024,
					env: { LC_ALL: "C", ...(cudaGraphDiagnostics ? { GGML_CUDA_GRAPH_DEBUG: "1" } : {}) },
				});
				const wallMs = performance.now() - t0;
				let result = null;
				try {
					result = JSON.parse(run.stdout);
				} catch {
					if (run.status === 0) throw new RunFailure("PROCESS_PROTOCOL", "Expected native JSON output");
				}
				const lines = (run.stderr ?? "").trimEnd().split("\n");
				if (run.error || run.signal || run.status !== 0) {
					const code =
						(run.error as NodeJS.ErrnoException | undefined)?.code === "ETIMEDOUT"
							? "TIMEOUT"
							: typeof result?.error === "string" && /^[A-Z_]{1,40}$/.test(result.error)
								? result.error
								: "NATIVE_FAILURE";
					if (plan.backend === "cuda") {
						for (const name of ["logits.bin", "embeddings.bin", "tensors.bin"]) {
							rmSync(join(directory, name), { force: true });
						}
						const path = join(directory, "failure.json");
						const budgetLine = lines.find((line) => line.startsWith("CUDA_BUDGET "));
						writeFileSync(
							path,
							JSON.stringify(
								{
									basis: "UNAVAILABLE",
									capturedAt,
									code,
									plan,
									stage: lines.findLast((line) => line.startsWith("NATIVE_STAGE "))?.slice(13) ?? null,
									binarySha256,
									modelSha256,
									driver,
									freeCudaMiB,
									cudaMarginMiB,
									status: run.status,
									signal: run.signal,
									budget: budgetLine ? JSON.parse(budgetLine.slice(12)) : null,
									message: result?.message ?? null,
									stderr: run.stderr,
								},
								null,
								2,
							),
							{ flag: "wx", mode: 0o600 },
						);
						throw new RunFailure(code, `Native CUDA trial failed; diagnostic record: ${path}`);
					}
					throw new RunFailure(code, "Native capture refused the run");
				}
				const cudaBudget = plan.backend === "cuda" ? validateNativeCudaBudget(result.cudaBudget) : null;
				if (cudaBudget)
					check(
						cudaBudget.marginBytes === cudaMarginMiB * 1024 ** 2 &&
							cudaBudget.nvmlFreeBytes === (freeCudaMiB ?? 0) * 1024 ** 2,
						"PROCESS_PROTOCOL",
						"Native size plan differs from the admitted inputs",
					);
				const deviceFree = result.deviceFree as {
					beforeInferenceBytes: number;
					afterInferenceBytes: number;
				} | null;
				check(
					cudaBudget
						? deviceFree &&
								[deviceFree.beforeInferenceBytes, deviceFree.afterInferenceBytes].every(
									(x) => Number.isSafeInteger(x) && x >= 0 && x <= 1024 ** 4,
								)
						: deviceFree === null,
					"PROCESS_PROTOCOL",
					"Invalid shared device memory samples",
				);
				const graph = result.graph as { reused: number; reallocSame: number; reallocDiff: number };
				check(
					graph &&
						[graph.reused, graph.reallocSame, graph.reallocDiff].every((x) => Number.isInteger(x) && x >= 0),
					"PROCESS_PROTOCOL",
					"Invalid engine graph counters",
				);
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
				const schedule = nativeTokenSchedule(plan, result);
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
							schedule,
							...(cudaBudget ? { cudaBudget } : {}),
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
						scheduleId: schedule.id,
					},
					schedule,
					metrics: {
						wallMs,
						peakRssKiB: result.peakRssKiB as number,
						prefillMs: result.prefillMs as number,
						decodeMs: result.decodeMs as number,
						collectedTensors: result.collectedTensors as number,
						capturedBytes: result.capturedBytes as number,
						freeCudaMiB,
						cudaBudget,
						deviceFree,
						graph,
					},
					graphDiagnostics: cudaGraphDiagnostics
						? lines.filter((line) =>
								/sched_reserve: graph:|CUDA Graph id |CUDA graph warmup|disabling CUDA graphs|CUDA graph update failed/.test(
									line,
								),
							)
						: [],
				};
			} catch (e) {
				if (!existsSync(join(directory, "failure.json"))) rmSync(directory, { recursive: true, force: true });
				throw e;
			}
		} finally {
			closeSync(executable.fd);
		}
	} finally {
		closeSync(gguf.fd);
	}
}
