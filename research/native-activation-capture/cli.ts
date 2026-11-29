import { closeSync, constants, openSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { readNativeCapture, toObserveRepresentation } from "../../adapters/observe-representation/native-capture.ts";
import { readBoundedCaptureFileV0 } from "../../adapters/observe-representation/observer.ts";
import { ENDO_OBSERVE_REPRESENTATION_LIMITS_V0 } from "../../protocol/observe-representation.ts";
import { calibrate } from "./calibrate.ts";
import { RunFailure, runTrial } from "./runner.ts";

function main(args: string[]) {
	const [command, ...rest] = args;
	if (command === "capture" && (rest.length === 6 || rest.length === 7)) {
		const [binary, model, expectedSha256, planFile, out, timeoutMs, margin] = rest;
		const read = readBoundedCaptureFileV0(resolve(planFile), 16 * 1024);
		if (!read.ok) throw new RunFailure("INVALID_PLAN", "Capture plan must be a bounded regular file");
		const plan = JSON.parse(read.bytes.toString("utf8"));
		if (plan?.condition !== "C") throw new RunFailure("INVALID_PLAN", "Capture requires condition C");
		const trial = runTrial(
			{
				binary,
				model,
				expectedSha256,
				out,
				timeoutMs: Number(timeoutMs),
				cudaMarginMiB: margin === undefined ? undefined : Number(margin),
			},
			plan,
		);
		console.log(
			JSON.stringify({
				directory: trial.directory,
				manifestSha256: trial.capture?.manifestSha256,
				complete: trial.capture?.manifest.complete,
				metrics: trial.metrics,
			}),
		);
		if (!trial.capture?.manifest.complete) process.exitCode = 3;
		return;
	}
	if (command === "calibrate" && (rest.length === 5 || rest.length === 6)) {
		const [binary, model, out, backend, timeoutMs, margin] = rest;
		if (backend !== "cpu" && backend !== "cuda") throw new TypeError("Expected cpu or cuda");
		const result = calibrate(
			{
				binary,
				model,
				out,
				timeoutMs: Number(timeoutMs),
				cudaMarginMiB: margin === undefined ? undefined : Number(margin),
			},
			backend,
		);
		console.log(JSON.stringify(result, null, 2));
		if (result.result !== "within-tolerance") process.exitCode = 3;
		return;
	}
	if (command === "convert" && rest.length === 4) {
		const [captureDirectory, hook, passArg, out] = rest;
		if (hook !== "l_out" && hook !== "result_norm") throw new TypeError("Expected l_out or result_norm");
		if (passArg !== "none" && !/^(0|[1-9][0-9]?)$/.test(passArg))
			throw new TypeError("Expected zero-based pass or none");
		const pass = passArg === "none" ? null : Number(passArg);
		const capture = readNativeCapture(captureDirectory);
		const converted = toObserveRepresentation(capture, hook, pass);
		const body = `${JSON.stringify(converted)}\n`;
		if (Buffer.byteLength(body) > ENDO_OBSERVE_REPRESENTATION_LIMITS_V0.maxFileBytes) {
			throw new TypeError("Converted Observe artifact exceeds its byte limit");
		}
		const fd = openSync(resolve(out), constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
		try {
			const filename = `${converted.artifact.artifactId}.json`;
			writeFileSync(`/proc/self/fd/${fd}/${filename}`, body, { flag: "wx", mode: 0o600 });
			console.log(filename);
		} finally {
			closeSync(fd);
		}
		return;
	}
	throw new RunFailure(
		"OPT_IN_REQUIRED",
		[
			"capture BINARY GGUF GGUF_SHA256 PLAN_JSON EXISTING_OUTPUT_DIR TIMEOUT_MS [CUDA_MARGIN_MIB]",
			"calibrate BINARY STORIES15M_GGUF EXISTING_OUTPUT_DIR (cpu|cuda) TIMEOUT_MS [CUDA_MARGIN_MIB]",
			"convert CAPTURE_DIR (l_out|result_norm) (PASS|none) EXISTING_REPRESENTATIONS_DIR",
		].join("\n"),
	);
}

try {
	main(process.argv.slice(2));
} catch (error) {
	console.error(
		JSON.stringify({
			error: error instanceof RunFailure ? error.code : "INVALID_CAPTURE_OR_IO",
			message: error instanceof Error ? error.message : "Capture failed",
		}),
	);
	process.exitCode = 1;
}
