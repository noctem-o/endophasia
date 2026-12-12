# Tempest — a weather study for DEVELOP

**Experimental, opt-in.** In Studio choose **DEVELOP → Field → Atmosphere → Tempest**. The selector stays on the request;
if it cannot run, the legend says that Storm is being shown instead. Choose another atmosphere and reselect to try a fresh
context. Reload resets the appearance and restores Contours as Field's default.

Working question: can a very slow, very large change in **light through depth** make the sky feel inhabited without turning it into an indicator? Try a blue-black shelf passing in front of a higher, silver-lit bank, showers receding into mist, occasional light buried in the bank. Leave space between things. No pointer camera, UI sampling, sound, persistence or relation to the work.

## Experiments and gates

1. Baseline: preserve Contours as Field's default, the separate Canvas 2D Rain and Storm, and the memory-only switch. Check the built Studio, not a mock. Field is also used by Coordinator; keep this experiment scoped to DEVELOP.
2. In a development-only lab compare displaced layers with volume integration at the **same** seed, time, rainfall and illumination. Look at motion, quiet frames and occlusion, not only the peak. Judge behind the actual UI as well as alone. A fixed camera lets us amortise density separately from fast changes in light.
3. Integrate only the winner, in a separate lazy chunk. Use the existing storm scheduler and stricter illumination bounds. On failure leave the instrument alone and switch the drawing to Storm; identify the fallback. Suspend, release and test.
4. Review synthetic arrival, live, Focus, attachments, narrow and large screens. Measure contrast, area of luminance changes, allocation bounds, main-thread submission and asynchronous GPU times separately. No inference experiment without a suitable authorised workload. Check source policy, model, browser lifecycle, package and regressions before calling it ready.

## Reading and decisions

- [Nubis](https://www.guerrilla-games.com/read/nubis-authoring-real-time-volumetric-cloudscapes-with-the-decima-engine) separates weather-scale shape and fine erosion. [Nubis³](https://www.guerrilla-games.com/read/nubis-cubed) adds detailed voxels and compressed distance fields for flying through clouds. We never enter a cloud; try procedural density in a bounded slab rather than a resident world or simulation.
- [Toft](https://arxiv.org/abs/1609.05344) compares jitter, analytical integration and temporal filtering. Try stable sub-step offsets and analytical transmittance; never feed the final illuminated colour into history. Test a cache of the **response** to a light, not its intensity.
- [WebGL best practices](https://developer.mozilla.org/en-US/docs/Web/API/WebGL_API/WebGL_best_practices), [query specification](https://registry.khronos.org/webgl/extensions/EXT_disjoint_timer_query_webgl2/), [context loss](https://developer.mozilla.org/en-US/docs/Web/API/WEBGL_lose_context): prefer native WebGL2, normalised 8-bit targets, fixed ceilings and explicit disposal. [WebGPU](https://developer.mozilla.org/en-US/docs/Web/API/WebGPU_API) offers compute, but less coverage and no essential operation here. A second Canvas 2D overlay would add another large surface to composite. No framework, new dependency, downloaded texture or shader.
- [Raindrop FX](https://github.com/SardineFish/raindrop-fx) (MIT) and [Codrops](https://tympanus.net/codrops/2015/11/04/rain-water-effect-experiments/) suggest tiny lenses. Evaluate only against the sky texture, not the page. Reject if they read as dirt on the screen. All references are conceptual; no third-party implementation or assets imported.

## Baseline

`fc7ced0e6`, Arch Linux, KDE Wayland, Ryzen 7 5800X3D, 31 GiB usable RAM, RTX 4090 (24,564 MiB, driver 620.85.02), 3840 × 2160 at 119.88 Hz, scale 1.5. EDID reports LG TV SSCR2; panel technology is owner-reported. Node 26.15.0, npm 12.2.3, Chromium 159.0.8154.58. `npm ci --offline --no-audit --no-fund`, `npm run build`, `npm test -- tests/endo-studio-{weather-model,ui-source,atmosphere-browser,atmosphere-shots}.test.ts`: 38 passed, five opt-in shots skipped. The standard browser harness disables hardware GPU; a separate headless ANGLE OpenGL run confirmed the 4090 and the WebGL2 timer extension.

## What survived the lab

`737c97db87` compared three displaced sheets and an integrated density field, first by themselves, then by replacing **only**
the drawing under a built, synthetic Arrival in Chromium. The sheets made fine wisps but read like cut-outs at a stroke.
The volume put one rolling front in silhouette against the next. An early view was too uniform; separating the ceiling and
the distant towers let a cooler light through. Fixed depth steps striped the ceiling, and regular jitter printed a pattern.
Stratifying the ray with a stable per-pixel offset and filtering the response removed most of both. A separate trial of
small refracting lenses on the sky made the glass more conspicuous than the weather. It was discarded, as was parallax.

`452657abae` integrated the volume. `d4c55ae5fb` moved the light lower so parts of a channel can appear below the ledger,
and opened the shoulders of the reading surface while protecting the text, header and phone controls. At 1440 with joined
attachments and the dock open there is very little sky; this is intentional. Focus or a wide arrival shows it best.

### An atlas of responses, not pictures of lightning

- `develop/tempest/sky.ts` walks at most 80 progressively longer steps, stopping in opaque cloud or below the deck. Warped
  octaves of one generated 64³ R8 texture erode the large shapes. Two short probes toward the opening approximate self-shadow.
  Each step contributes `transmittance × (1 − exp(−optical depth))`. The result stores sky brightness, a depth-weighted
  response to buried light, mist tint and remaining transmission in RGBA8. It is an approximation, not a full light simulation.
- `renderer.ts` blends two complete responses while computing vertical slices of a third for the next interval. These turn
  over 2.5 times per second; moving rain and light compose at roughly 30 fps, not 120. **No previous flash colour is sampled.**
  The strongest active stroke of the existing seeded scheduler lights this frame only. Secondary flicker is suppressed.
  Strong strokes sometimes reveal a short channel through a break. Rain is bounded to 4,600 instanced tapered traces with
  depth-dependent speed, wind, motion blur and reflected light. Slowly changing cover, advection and the scheduler share a
  clock; nothing in the scene depends on a conversation or work being done.
- `TempestCanvas.tsx` owns the clock, listeners and resize observer. No pointer input, text, page capture, storage, network,
  panel inspection or model metrics. The only inputs are pause and a failure callback. Hidden and forced-colours pages stop;
  pause and system reduced motion display a still sky without rain or lightning. A sustained accumulation of late frames
  (24 more intervals over 75 ms than good intervals) first drops resolution, then falls back to Storm if it persists. No
  repeated recovery loop: context loss retires the canvas and a new selection starts clean. The optional Field boundary
  isolates render errors. The original Rain and Storm remain a separate Canvas 2D chunk.

## Local review and reproduction

```sh
npm run build
node dist/cli/index.js studio --root "$(mktemp -d)"
```

Open the private loopback address printed on this terminal and use the selector above. Stop with Ctrl-C. For a deterministic
comparison without the UI, `node scripts/tempest-lab.mjs /tmp/tempest.html` then open that file in accelerated Chromium.
H hides the controls; Escape restores them. Edit seconds to hold time, try **3**, **5.114** and **275.114** at seed **13**,
or compare Volume and Layers at seed **44**. *Hold light* is a synthetic test source, not the scheduler. No lab controls or
profiling script ship in Studio.

The regular browser suite launches with the GPU off. For the optional measurements and shots on the Arch workstation,
use a temporary launcher, not a change to the shared driver or a personal browser profile:

```sh
work=$(mktemp -d)
printf '%s\n' '#!/usr/bin/bash' 'flags=()' \
  'for f in "$@"; do case "$f" in --disable-gpu|--no-sandbox) continue;; esac; flags+=("$f"); done' \
  'exec /usr/bin/chromium --enable-gpu --use-gl=angle --use-angle=gl --disable-background-networking "${flags[@]}"' > "$work/chrome"
chmod +x "$work/chrome"
CHROME_BIN="$work/chrome" node studio-ui/lab/performance.mjs
CHROME_BIN="$work/chrome" ENDO_TEMPEST_GPU=1 ENDO_SHOTS_DIR="$work/shots" npm test -- --maxWorkers=1 \
  tests/endo-studio-atmosphere-{browser,shots}.test.ts -t Tempest
CHROME_BIN="$work/chrome" ENDO_TEMPEST_GPU=1 ENDO_MULTI_ATTACHMENT_FIELD_STORM=1 ENDO_MULTI_ATTACHMENT_SHOTS_DIR="$work/joined" \
  npm test -- tests/develop-multi-attachment-studio-browser.test.ts -t 'joins real fixture processes'
```

## Measurements and limits

`15d08c7876`, synthetic read-only Arrival, 2560 × 1440 CSS at DPR 1.5 (4K output), seed 13. Discard the first 30 samples per
series. Times in milliseconds, **p50 / p95 / p99**. Cadence is time between drawing callbacks, not scanout.

| Renderer | JS callback, 302 samples | GPU, 301 samples | Cadence, 301 intervals |
| --- | --- | --- | --- |
| Storm | 0.1 / 3.2 / 3.8 | not measured (Canvas 2D) | 33.3 / 33.4 / 33.5 |
| Tempest | <0.1 / 0.1 / 0.2 | 1.702 / 2.728 / 3.632 | 33.3 / 33.4 / 33.4 |

The JS median rounded to zero at browser timer precision. The separate GPU figures use asynchronous
`EXT_disjoint_timer_query_webgl2` around the WebGL commands; zero disjoints. Neither measures the compositor or display.
The first integrated version cost 3.075 ms median on the GPU despite a much cheaper isolated lab run. Lowering the cloud
rate alone gave 2.207 ms. Capping cloud pixels separately kept two further medians at 1.707 and 1.706 ms. At this size
one 2666 × 1500 colour buffer, three 864 × 487 RGBA8 textures and the noise tile account for **20.32 MiB**. This counts
explicit images, not driver objects, browser swap buffers or other GPU processes. The output is bounded to four million
pixels, cloud images to about 420k each before rounding (170k in economy). Four tested remounts returned the tracked GL
object count to zero between selections. This is not an hours-long leak test.

The existing event limits still apply (≤3 stroke starts/s and ≤5 events/minute). SDR soft compression plus grain caps
the sky below 200/255. At 1600 × 900, seed 13 from 5.050 to 5.114 s, the lab's brightest channel was 195; the mean
weighted code-value rise was 8.92/255 and 5.26% of pixels gained ≥0.1 linear relative luminance. In unmodified built-page
captures at 3 and 5.114 s the corresponding areas were 0.543% (4K Arrival), 0.011% (4K conversation) and 0.139%
(390 × 844 conversation). These pairs also include moving rain and any UI changes; not a photosensitivity certification.
For the Tempest quiet ink `#aaa8a3`, alpha-compositing an adverse uniform 200/255 behind the text-bearing part of the
ledger, panel, dock and reading measure gives WCAG contrast estimates of 5.74, 6.54, 6.14 and 7.70:1 respectively.
These are calculations for those surfaces, not an audit of every control. The 7 s replay is 210 browser screenshots
stepped at 1/30 s from 1.114 s, encoded at 3840 × 2160/30; it shows motion, not real-time performance.

### Local inference check

On the same machine, with an already cached Qwen3-1.7B-Q8_0 and standalone CUDA `llama-bench` build 12977, run
`llama-bench -m "$MODEL" -ngl 99 -p 0 -n 256 -t 4 -r 3 -o json`. No server or real prompts involved. After a discarded
warm-up, measure the same 4K synthetic read-only Arrival in six blocks in orders NST, STN, TNS, TSN, NTS, SNT
(N=None, S=Storm, T=Tempest). Return to None before each selection, reset weather at seed 13, allow 45 animation
frames each to settle before and after selecting, then take the median `samples_ts` from that invocation.

| Median tokens/s in each block | NST | STN | TNS | TSN | NTS | SNT |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| None | 323.041 | 323.915 | 324.108 | 322.833 | 323.135 | 323.695 |
| Storm | 316.357 | 315.742 | 315.574 | 315.689 | 315.025 | 314.915 |
| Tempest | 315.260 | 317.542 | 319.133 | 317.412 | 317.969 | 316.935 |

Median within-block loss against None: **Tempest 1.82%**, Storm 2.52%. The Tempest range was 1.53–2.41%; the mean
was 1.88% (rough 95% t interval 1.53–2.23%, only six blocks). That straddles the 2% goal. Do not extrapolate to
other models, saturated VRAM, long contexts or a busy desktop. The renderer has no access to these measurements.
