# TinyStories CUDA capture: fixed-schedule logits agree

**CUDA CAPTURE DEMONSTRATED.** On one fixed schedule, all 300 full-vocabulary logit comparisons and 40 public embedding witnesses were bit-identical. Across schedules, the prefix witness could not discriminate instrumentation effects: callback-off controls reproduced the measured normalized-output differences. For this engine, checkpoint and build, the tested single-token decode positions were not numerically invariant when replayed in a combined prefill. Recurrent Inkling capture remains **BLOCKED**; no production maintenance window was opened.

| Identity | Value |
| --- | --- |
| Subject | TinyStories 15M Q8_0, `2eda49203f2f044f3dddf29a7dd7cc861ef5a0340f518a19613d73ba6d9c06b6` |
| Engine | `fa9f928f25a5fc765c7d0d1c7deb64e8f1a762a4` |
| Native executable | `07fe98a2911b5e047635ac50334317a81802e9b77d2e8fb60a9aba4564704b74` |
| Platform | RTX 4090 (SM 89), CUDA 13.5.37, driver 620.73.04, CUDA graphs enabled |
| Execution | Same [CPU calibration](CALIBRATION.md) tokens, selected hooks, order and tolerances; 128 requested / 256 effective context, batch/ubatch 64, F16 K/V, Flash Attention disabled |

## Why the run fit

A trial's 57 GGUF tensor entries totaled 25,944,192 bytes. The pinned `no_alloc` simulation assigned 16,165,504 bytes of model weight buffers, 1,769,472 bytes of KV and 8,701,440 bytes of compute to CUDA. The guard used the larger tensor-table weight number. NVML reported 1,315,962,880 bytes (1,255 MiB) free; the driver reported 904,855,552 free before and after sizing. The 411,107,328-byte difference accounts conservatively for runtime initialization, reporting and shared load, not solely a measured CUDA context. The policy additionally allowed 134,217,728 bytes for graph/library allocations. These inputs yield **581,740,160 bytes required** against **1,047,527,424 bytes available after a caller-selected 256 MiB margin**. No smaller batch was needed.

Driver free-memory samples were 875,495,424 bytes before and 829,358,080 after inference. These are global snapshots, not a process-attributed peak, which is unavailable. The full calibration, controls and diagnostics ran in 17.941 seconds alongside the serving worker. The same worker returned `{"status":"ok"}` before and after; no process was signalled or reconfigured.

A deliberate admission-only check raised the caller margin to 720 MiB: the same 581,740,160-byte requirement exceeded the 560,988,160-byte headroom. The runner returned `BACKEND_BUDGET` at `cuda-size-plan`, wrote a failure record, and produced no binary tensors or logits. No driver allocation failure was observed or induced.

## What the comparisons established

- Across 300 complete 32,000-logit comparisons, every same-schedule arm and repeat had zero max absolute error, RMSE and relative L2, unchanged argmax and top-10 sets. The 32 balanced trials recorded one logit SHA-256, `ccfe2995264c9e06368ae0a48f3d4309de590f11858f10ea62ffaa80942c27b5`. Per C trial, 9 observed nodes yielded 15 selected F32 rows (17,280 bytes), all from CUDA buffers. The 40 C-versus-D public normalization rows also matched byte for byte. The eight C tensor payloads in the schedule-provenance rerun shared SHA-256 `58dfdb16c798f51fea4e8802e0e3185ee330897996a86312eaff6557eb9bfeba`.
- Of 15 prefix row witnesses, 9 passed and 6 failed. Failures were at positions 8 and 11, where the reference uses single-token decode but the replay uses multi-token prefill, at both `l_out` layers and `result_norm`. Maximum absolute error 1.0946579, maximum RMSE 0.2218137, maximum relative L2 0.0301301. The thresholds were not changed.
- The negative control accounted for the normalized-output mismatch: A and C logits matched exactly on each failing prefix, and C's prefix `result_norm` matched D's callback-off public embedding. With the callback off in **both** schedules, D reproduced the same maximum differences: 0.2761497 at position 8 and 1.0946579 at position 11. No added error was detected in the matched-schedule comparisons. This control doesn't independently reconstruct either intermediate `l_out` operator or identify the responsible kernels. The original prefix gate still exits 3 for auditability; it cannot establish instrumentation integrity across those schedules.

## What scheduling telemetry showed

In three separate diagnostic runs, the engine reported 225 nodes, two reserve splits, three high-level graph reuses and zero same/different-size reallocations in each arm. Driver graph messages differed, even with no tensor collection:

| Condition | Nonzero CUDA graph ID reuse messages | Warmup completions | Warmup resets |
| --- | ---: | ---: | ---: |
| A: callback off | 3 | 1 | 0 |
| B: callback only | 0 | 1 | 0 |
| C: selected collection | 0 | 4 | 1 |

B still warmed up a CUDA graph; it lost the nonzero-UID shortcut reported by A. C's selected boundaries changed the reported warmup behavior. This supports the pinned scheduler/graph-view source analysis. It does not count kernel fusions, kernel launches, per-split synchronizations or GPU peak memory. The graph debug runs are excluded from the timing table.

| Condition | Prefill tok/s, median [range] | Decode tok/s, median [range] | Process wall ms, median [range] | Native peak RSS KiB, median [range] |
| --- | ---: | ---: | ---: | ---: |
| A | 194 [189–203] | 1,827 [1,764–1,933] | 283.55 [278.19–300.18] | 505,138 [504,564–505,536] |
| B | 195 [189–203] | 1,853 [1,758–1,889] | 282.42 [275.98–286.62] | 505,202 [504,664–507,652] |
| C | 196 [189–200] | 1,337 [1,244–1,375] | 285.92 [282.01–291.10] | 505,794 [505,196–507,700] |
| D | 196 [189–203] | 1,828 [1,708–1,881] | 282.03 [277.64–293.48] | 505,554 [504,136–506,452] |

In this shared-host run, C's median decode throughput was about 28% below B's. This is the net effect of selected collection under this schedule, not a standalone copy-cost estimate. Prefill includes the cold first inference; process wall includes CUDA admission and initialization, so don't use it as a CPU/CUDA kernel-speed comparison.

The timing and sizing summary has SHA-256 `2021a4ded028e5c7f54f5d24f6da093dc3e4fa6450b06fa66a04cb314925768c`. A rerun with first-class schedule IDs and byte-comparison flags reproduced the findings (CUDA summary SHA-256 `fd274141dcafab5414510c649aa593e8a391562574a9cf617ff42b7973146f59`). The CPU rerun with binary `8cf08e8e7a96565f8ef591c8a7262fd8881ada80abffe8a55f15508adf497036` passed every predeclared comparison and witness (summary SHA-256 `96c9be4301cc967f12bc22ae1117c9e25367d2cc2b3b72f271255d2d6b52230d`). Raw evidence remains local. The next step is independent fixed-schedule replication and, separately, an operator-owned Inkling window; the absence of an Inkling run is not evidence of correctness there.
