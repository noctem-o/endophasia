# Native GGUF activation capture

MECH-INTERP-001 is a local, opt-in research tool, not a Studio or serving-time feature. It runs fixed single-sequence inference, copies selected named nodes while they're live, and emits binary rows with a closed manifest. Start with [the calibration protocol](CALIBRATION.md), [the CPU result](CPU-RESULT.md) and [the programme design](../../docs/designs/mechanistic-interpretability.md). A CPU result applies only to the tested binary, checkpoint and schedule.

## Build and calibrate on CPU

From the Endophasia root on Linux, use CMake, Ninja, a C++17 toolchain and Node 22.19+. The source must be an unchanged checkout of the exact fork snapshot below. Build and data directories must be outside the source trees.

```bash
PIN=fa9f928f25a5fc765c7d0d1c7deb64e8f1a762a4
FORK="$(cd ../llama.cpp-endophasia && pwd -P)"
test "$(git -C "$FORK" rev-parse HEAD)" = "$PIN"
WORK="$(mktemp -d)"
cmake -S research/native-activation-capture -B "$WORK/cpu" -G Ninja \
  -DLLAMA_SOURCE="$FORK" -DCMAKE_BUILD_TYPE=Release -DGGML_CUDA=OFF
cmake --build "$WORK/cpu" -j 2
ctest --test-dir "$WORK/cpu" --output-on-failure

curl --fail --location --max-filesize 28000000 --max-time 180 \
  --output "$WORK/stories15M-q8_0.gguf" \
  https://huggingface.co/ggml-org/tiny-llamas/resolve/main/stories15M-q8_0.gguf
printf '%s  %s\n' 2eda49203f2f044f3dddf29a7dd7cc861ef5a0340f518a19613d73ba6d9c06b6 \
  "$WORK/stories15M-q8_0.gguf" | sha256sum -c
mkdir -m 700 "$WORK/results"
node research/native-activation-capture/cli.ts calibrate "$WORK/cpu/endo-native-capture" \
  "$WORK/stories15M-q8_0.gguf" "$WORK/results" cpu 30000 > "$WORK/cpu-summary.json"
```

The fetch is explicit and capped at 28 MB; the runner never downloads weights. Calibration retains 37 private trial directories, with raw full-vocabulary final prefill/decode logits and, for C, activation rows. Only D produces public-API embedding readback. No activation file is created in A, B, or D. A summary includes per-trial hash anchors and timing for each condition. Exit 3 means a measured comparison failed a predeclared tolerance; exit 1 is refusal or a failed run. No raw files belong in git.

## Evidence format and limits

An acquisition directory contains:

- **`manifest.json`**: a compact writer-form JSON object (ECMAScript `JSON.stringify` plus a trailing newline), maximum 1 MiB. Closed fields include run identity, GGUF hash/file type/tokenizer-family metadata, physical and loop geometry, engine revision/hash/build, device/driver/kernel, explicit token and output-row schedule, selected sites and caps. The GGUF hash also binds the embedded tokenizer contents. Every requested selector-position pair has exactly one record in selector-major order. An unavailable row has a typed reason and no payload reference; `complete` must agree with the records.
- **`tensors.bin`**: concatenated, individually bounded exact rows, little-endian F32 or F16. The manifest gives original 4-axis GGML extents and byte strides, the local row, operation, name, storage backend and offset/length. Offset ranges must be consecutive from zero, without gaps, overlap or trailing data. The whole payload SHA-256 must match; readers also hash the manifest. Anchor the manifest digest separately for independent verification: the pair's own digest doesn't authenticate its producer.
- **`logits.bin`**, and **`embeddings.bin`** only in D: research-run diagnostics, not part of the capture contract. The calibration verifier checks lengths and attaches logit digests to the summary. The Observe adapter never imports these files.

The contract supports only Q8_0 and Q4_K S/M files for the pinned `llama` and `inkling2_loop` graphs. `l_out` has an explicit physical layer and, for Inkling core layers, an explicit zero-based pass. `result_norm` is model-global with null layer/pass. Accept only supported materialized 2-D rows in CPU or CUDA storage; no arbitrary names, tensor views, non-contiguous layouts, weights, attention axes, expert IDs or derivatives. Duplicates or missing sites are unavailable, never silently substituted. Row identity uses the provided batch tokens and positions, not the count of callbacks.

Hard ceilings are 64 total tokens, 32 selectors, 512 requested rows, 8,192 channels per row, 16 MiB capture payload, 32 MiB logits, four threads and 256 context slots. Requested byte and row caps can be lower. A plan whose row count already exceeds its cap is refused before inference; a byte budget hit can produce a partial artifact and exit 3. Use a 100–300,000 ms trial deadline. The Linux process address-space limit is 4 GiB on CPU; CPU GGUF size is bounded to 2 GiB, CUDA GGUF size to 18 GiB. CUDA requires one visible device, no unified-memory override, at least 6 GiB available host memory and free VRAM of at least file size plus 4 GiB. This is a conservative point-in-time admission check, not a hard allocator cap or a VRAM reservation. An abstract local socket admits only one active native run per user/network namespace. The runner retains only a bounded copy while inference is in progress.

Use only trusted native binaries and local GGUF files. The runner hashes open descriptors, executes that same binary descriptor and supplies the same model descriptor to llama.cpp; it checks for concurrent changes. It doesn't enforce a system sandbox. New trial output is private and names are fixed; artifact reading pins the directory descriptor, disallows symlinks and linked or nonregular entries, validates sizes before allocating, and never follows paths from evidence. A soft failure can publish complete **accounting** with unavailable rows, but a failed or timed-out process does not publish a valid manifest.

## Convert to Observe

Choose one hook and one pass, or `none` for conventional, prelude/coda or model-output sites. Projection uses physical layers and retains the chosen pass in the hook identity. It refuses mixed dtypes, non-finite vectors, oversized slices and empty selections; partial slices carry an unavailable signal. Use the native pair for any analysis requiring full coordinates or comparisons across passes.

```bash
mkdir -m 700 "$WORK/representations"
CAPTURE="$(find "$WORK/results" -mindepth 2 -maxdepth 2 -name manifest.json -printf '%h\n' | sort | head -n 1)"
node research/native-activation-capture/cli.ts convert "$CAPTURE" l_out none "$WORK/representations"
npm run build:studio-ui
node cli/index.ts studio "$WORK/studio-store" --representations "$WORK/representations"
```

The resulting `endo.observe-representation-capture.v0` file is accepted by the existing observer; there is no new visualisation or server-side execution path.

## Prepare the operator CUDA and Inkling experiment

Do not stop or reconfigure serving processes to run this. Use a time or workstation where sufficient memory is already free. Record driver, GPU free memory and `MemAvailable` before running. Keep CPU and CUDA evidence separate. Compiling CUDA or detecting the driver is not CUDA validation.

```bash
nvidia-smi --query-gpu=name,driver_version,memory.free --format=csv
grep '^MemAvailable:' /proc/meminfo
cmake -S research/native-activation-capture -B "$WORK/cuda" -G Ninja \
  -DLLAMA_SOURCE="$FORK" -DCMAKE_BUILD_TYPE=Release -DGGML_CUDA=ON \
  -DCMAKE_CUDA_COMPILER=/opt/cuda/bin/nvcc -DCMAKE_CUDA_ARCHITECTURES=89
cmake --build "$WORK/cuda" -j 2
mkdir -m 700 "$WORK/cuda-calibration" "$WORK/inkling"
node research/native-activation-capture/cli.ts calibrate "$WORK/cuda/endo-native-capture" \
  "$WORK/stories15M-q8_0.gguf" "$WORK/cuda-calibration" cuda 30000 > "$WORK/cuda-summary.json"
```

The target Inkling 2 Mini Q4_K has 16,525,559,776 bytes and SHA-256 `36e99f1f56ca33cb356f19d7e3822938f65af1cde978ad13170238928d4c955f`. Metadata inspection found 24 physical layers, core `[6,18)`, 3 fixed passes, block size 6, gate rank 64, width 2,304 and vocabulary 201,024. The free-device threshold is **19,857 MiB** (round up file size + 4 GiB) for this file. Abort if the GPU doesn't meet it, if the GGUF hash differs, or if the CUDA calibration wasn't completed. Keep the default F16 cache and flash attention disabled for this specific procedure; it's not a reproduction of the long-context server. Initial measurements use only the existing three passes.

```bash
INKLING="$HOME/models/inkling-2-mini/atomicchat/Inkling-2-Mini-Uncensored-AD-Q4_K.gguf"
INKLING_SHA=36e99f1f56ca33cb356f19d7e3822938f65af1cde978ad13170238928d4c955f
printf '%s  %s\n' "$INKLING_SHA" "$INKLING" | sha256sum -c
cat > "$WORK/inkling-plan.json" <<'JSON'
{
  "architecture": "inkling2_loop", "backend": "cuda", "condition": "C",
  "context": 128, "threads": 2, "tokens": [1, 12, 42, 73, 9, 123], "prefill": 4,
  "positions": [0, 3, 4, 5], "maxRecords": 40, "maxBytes": 1048576,
  "selectors": [
    {"hook": "l_out", "layer": 5, "pass": null},
    {"hook": "l_out", "layer": 6, "pass": 0},
    {"hook": "l_out", "layer": 6, "pass": 1},
    {"hook": "l_out", "layer": 6, "pass": 2},
    {"hook": "l_out", "layer": 17, "pass": 0},
    {"hook": "l_out", "layer": 17, "pass": 1},
    {"hook": "l_out", "layer": 17, "pass": 2},
    {"hook": "l_out", "layer": 18, "pass": null},
    {"hook": "l_out", "layer": 23, "pass": null},
    {"hook": "result_norm", "layer": null, "pass": null}
  ]
}
JSON
for run in 1 2 3; do
  node research/native-activation-capture/cli.ts capture "$WORK/cuda/endo-native-capture" \
    "$INKLING" "$INKLING_SHA" "$WORK/inkling-plan.json" "$WORK/inkling" 180000 \
    > "$WORK/inkling-run-$run.json" || break
done
```

For physical layer 6, verify that passes 0, 1 and 2 map to visits 6, 18 and 30, and cache slots 6, 24 and 36. At physical layer 17 expect visits 17, 29 and 41 and slots 17, 35 and 47. The first coda output is physical layer/slot 18 at visit 42. Prelude output is `l_out-5`; the final core sum entering coda is `l_out-47`, not the complete coda input bank. From each run, validate all requested rows, compare matching coordinates across repeats first, then compare the same physical layer and token across consecutive passes. Report both repeat and cross-pass RMSE, max absolute difference and relative L2; a cross-pass difference alone does not establish a mechanism.

```bash
node --input-type=module - "$WORK" <<'JS'
import { readFileSync } from "node:fs";
import { readNativeCapture, readNativeVector } from "./adapters/observe-representation/native-capture.ts";
import { nativeCoordinate } from "./protocol/native-activation-capture.ts";
import { compareVectors } from "./research/native-activation-capture/calibrate.ts";
const runs = [1, 2, 3].map((i) => {
  const summary = JSON.parse(readFileSync(`${process.argv[2]}/inkling-run-${i}.json`, "utf8"));
  const capture = readNativeCapture(summary.directory);
  if (!capture.manifest.complete || capture.manifestSha256 !== summary.manifestSha256) throw Error("Invalid evidence");
  return capture;
});
const [ref, ...repeats] = runs;
const identity = (m) => JSON.stringify([m.plan, m.model, m.engine, m.execution]);
if (repeats.some((r) => identity(r.manifest) !== identity(ref.manifest))) throw Error("Run identity changed");
const row = (capture, i) => {
  const obs = capture.manifest.observations[i];
  if (!obs || obs.basis !== "OBSERVED") throw Error("Witness row unavailable");
  return readNativeVector(capture.payload, obs);
};
for (const [i, obs] of ref.manifest.observations.entries()) {
  const c = nativeCoordinate(ref.manifest, obs.selector, obs.position);
  const repeat = repeats.map((run) => compareVectors(row(ref, i), row(run, i), false));
  const next = c.recurrentPass === null ? -1 : ref.manifest.observations.findIndex((r) => {
    const v = nativeCoordinate(ref.manifest, r.selector, r.position);
    return v.physicalLayer === c.physicalLayer && v.recurrentPass === c.recurrentPass + 1 && v.position === c.position;
  });
  const delta = next === -1 ? null : compareVectors(row(ref, i), row(ref, next), false);
  const crossPass = delta && { maxAbs: delta.maxAbs, rmse: delta.rmse, relativeL2: delta.relativeL2 };
  console.log(JSON.stringify({ coordinate: c, repeat, crossPass }));
}
JS
```

The repeat tolerance is the predeclared calibration witness tolerance, not an expectation of equivalence across passes. For stronger target-specific validation, repeat the single-prefix witness around a known position and independently inspect the pinned graph identities. To characterize CUDA graph effects, use a separate diagnostic build or a profiler that traces the native child; the timing runner clears inherited environment overrides and filters debug logs. Gate/message banks, head routing and expert routing remain **UNAVAILABLE** in this contract. No fitted lens transfers automatically from a reference model to this GGUF.
