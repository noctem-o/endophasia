# TinyStories CPU capture: selected rows, unchanged logits

**CPU CAPTURE DEMONSTRATED** for one native quantized checkpoint and fixed schedule on 2026-11-29. This is primary observation of the GGUF execution, not a synthetic fixture or a reference replay. CUDA and recurrent capture remain **UNAVAILABLE** as measurements. Independent replication is still outstanding.

| Identity | Value |
| --- | --- |
| Subject | TinyStories 15M Q8_0, `2eda49203f2f044f3dddf29a7dd7cc861ef5a0340f518a19613d73ba6d9c06b6` |
| Engine source | `fa9f928f25a5fc765c7d0d1c7deb64e8f1a762a4` |
| Native binary | `7d046b7fab0e58ab2ed228d1b747c9ce43791fe87900864e06bf93530e16bb8c` |
| Platform | Ryzen 7 5800X3D, Linux 7.3.5-arch1-1, GNU 16.2.1 release, AVX2/FMA/F16C, CPU repack on, native tuning/OpenMP/CUDA off |
| Run | 8 prefill tokens and 4 forced decode tokens, 2 threads, 128 requested / 256 effective context, batch/ubatch 64, no Flash Attention |

We ran the [predeclared A/B/C/D protocol](CALIBRATION.md) 8 times per condition, plus 5 fixed-prefix witnesses. Across 300 comparisons of complete 32,000-element logit vectors, maximum absolute difference, RMSE and relative L2 were all zero; argmax and top-10 set always agreed. An independent file digest also found one SHA-256 across all 32 balanced-trial logit payloads: `88cab62e67fb7d0cda52e39d5b70da2f5b3714f26c3a00c2b2fb9db579ec83a9`. These comparisons do not estimate sensitivity for other token sequences, tensor cuts or hardware.

C observed 9 named node occurrences and 15 selected rows per trial, 17,280 bytes of F32, with no missing records. A, B and D saved no activation artifacts. The public embedding API in D matched all 40 C `result_norm` rows compared; 15 fixed-prefix checks across both `l_out` layers and `result_norm` also matched. Both witnesses had zero error at all measured coordinates. The public embedding readback verifies the normalized output hook through another retrieval path. Prefix replay supports causal token-row identity but does not independently reconstruct the intermediate operator. The existing Observe reader projected real C conversions: 10 layered `l_out` points and 5 unlayered `result_norm` points, retaining the primary-observation role.

| Condition | Prefill tok/s, median [range] | Decode tok/s, median [range] | Process wall ms, median [range] | Native peak RSS KiB, median [range] |
| --- | ---: | ---: | ---: | ---: |
| A: no callback | 2,322 [2,131–2,414] | 1,679 [1,297–1,786] | 37.96 [35.32–40.96] | 49,122 [47,804–49,516] |
| B: no collection | 2,292 [2,092–2,395] | 1,688 [1,584–1,791] | 37.51 [35.29–40.07] | 49,108 [48,892–49,200] |
| C: selected collection | 2,213 [2,089–2,320] | 1,615 [1,361–1,666] | 38.45 [35.33–39.92] | 49,072 [49,012–49,516] |
| D: public embedding readback | 2,334 [2,160–2,411] | 1,646 [1,370–1,755] | 36.80 [35.49–38.22] | 49,156 [47,440–49,520] |

Median capture throughput was about 3.5% lower for prefill and 4.3% lower for decode than callback-only in this run. The ranges overlap and the host was shared, with an existing llama-server and a low-priority CUDA compilation running. These are descriptive timings, not isolated latency or kernel costs. Wall time includes model load and native binary writes, not the wrapper's checkpoint hashing. RSS is Linux native-process `VmHWM`, not Node's RSS or device memory.

The scheduler source establishes an extra split-end synchronization in B's callback path and selected observation boundaries in C. The instrument counted the selected node read phases, not backend split count, timing per barrier, graph launches, or kernel fusion. Device peak memory was not measured. The CUDA preflight refused before inference at the available VRAM; the Inkling checkpoint was hashed and inspected, not executed. Use [the workstation procedure](README.md#prepare-the-operator-cuda-and-inkling-experiment) before making any recurrent or CUDA evidence claim.

The calibration command, checkpoint download bound and tests are in [the operator procedures](README.md). Trial logit and capture digests are emitted in the machine-readable summary; the local summary of this run has SHA-256 `93a6551e774f9598d58edaafd2014e072ac26e905a6f30b3be738826e1fd11e5`. Raw tensors, logits and manifests remain local and are not committed.
