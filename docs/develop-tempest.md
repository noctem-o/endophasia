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

## Phase I: what survived the lab

`737c97db87` compared three displaced sheets and an integrated density field, first by themselves, then by replacing **only**
the drawing under a built, synthetic Arrival in Chromium. The sheets made fine wisps but read like cut-outs at a stroke.
The volume put one rolling front in silhouette against the next. An early view was too uniform; separating the ceiling and
the distant towers let a cooler light through. Fixed depth steps striped the ceiling, and regular jitter printed a pattern.
Stratifying the ray with a stable per-pixel offset and filtering the response removed most of both. A separate trial of
small refracting lenses on the sky made the glass more conspicuous than the weather. It was discarded, as was parallax.

`452657abae` integrated the volume. `d4c55ae5fb` moved the light lower so parts of a channel can appear below the ledger,
and opened the shoulders of the reading surface while protecting the text, header and phone controls. At 1440 with joined
attachments and the dock open there is very little sky; this is intentional. Focus or a wide arrival shows it best.

## An atlas of responses, not pictures of lightning

- `develop/tempest/sky.ts` walks at most 80 progressively longer steps, stopping in opaque cloud or below the deck. Warped
  octaves of one generated 64³ R8 texture erode the large shapes. Two short probes toward the opening approximate self-shadow.
  Each step contributes `transmittance × (1 − exp(−optical depth))`. The result stores sky brightness, a depth-weighted
  response to buried light, mist tint and remaining transmission in RGBA8. It is an approximation, not a full light simulation.
- `renderer.ts` blends two complete responses while computing vertical slices of a third for the next interval. These now turn
  over 1.875 times per second; moving rain and light compose at roughly 30 fps, not 120. **No previous flash colour is sampled.**
  The strongest active stroke of the existing seeded scheduler lights this frame only. Secondary flicker is suppressed.
  Strong strokes sometimes reveal a short channel through a break. Rain is bounded to 4,600 instanced tapered traces with
  depth-dependent speed, wind, motion blur and reflected light. Cover, advection and the slower storm clock derive from
  elapsed animation time; nothing in the scene depends on a conversation or work being done.
- `TempestCanvas.tsx` owns the clock, listeners and resize observer. No pointer input, text, page capture, storage, network,
  panel inspection or model metrics. The only inputs are pause and a failure callback. Hidden and forced-colours pages stop;
  pause and system reduced motion display a still sky without rain or lightning. A sustained accumulation of late frames
  (24 more intervals over 75 ms than good intervals) first drops resolution, then falls back to Storm if it persists. No
  repeated recovery loop: context loss retires the canvas and a new selection starts clean. The optional Field boundary
  isolates render errors. The original Rain and Storm remain a separate Canvas 2D chunk.

## Phase II: a softer edge without losing the illuminated banks

The bright sky made a real compositing edge more apparent. The conversation's transition was concentrated in 13 rem;
Arrival had a clipped 38 px lower fade **and** an inherited panel shadow. Dimming the light alone left both visible.

| Lab plate | What changed | What the built Studio showed |
| --- | --- | --- |
| A · Original | Phase I (`a8340f5662`) | Strong silver edges and depth; hard boundary under the ledger. |
| B · Moon | Exposure only | Calmer whites, same abrupt edges. |
| C · Falloff | Wider, nonlinear CSS only | Better continuity, but the banks still pulled attention from the text. |
| D · Both | B + C | Good separation; the widest fade hid too much of the sky near the reading measure. |
| E · Distance | Analytical distance to the surface, stronger compression of bright detail nearby | Lost local detail during the strike; would also require passing geometry into the shader. |
| F · Refined | Retuned D plus the weather changes below | Softer boundary, more room for the bank and no layout reads by the renderer. |

A–E use the same built Phase I synthetic fixtures, seed, clock, rain and clouds. The test browser substitutes only the
composition shader and/or CSS. F is a capture of the unmodified refined build at the same seed, layout and time, **not**
another single-variable comparison. These are visual judgements, not measurements of comfort on a physical panel.

- **Light.** The tested headless ANGLE path reported an sRGB drawing buffer, 8 bits per colour channel, LINEAR framebuffer
  attachment encoding (no automatic transfer) and no high dynamic range or P3. Desktop HDR being enabled does not prove
  HDR output. Decode the display-authored sky palette, reduce the persistent component by up to 20% in linear light
  (smoothly over relative luminance 0.008–0.092), then add the original flash's linear increment. Roll off luminance above
  0.165, reducing chroma only to fit the peak, encode once to sRGB and retain fine, stationary dither. The UI and rain
  still composite separately; this is not an end-to-end linear or HDR pipeline.
- **Surface.** Sample a smooth CSS ramp over 11.5–34 rem according to the available space beside the reading measure.
  Let the wide Arrival fade extend below the ledger and remove the panel shadow. Keep the narrow layout compact and
  give dim navigation labels more protection. All these rules are scoped to Tempest. No blur, readback or moving mask.
- **Motion.** Advect the bank and its distant rain curtains with the same wind; vary foreground slant and density with
  passing gusts. Slow internal deformation relative to travel. Rebase rain in 128 s epochs with speeds quantised to
  1/4096 to avoid losing sub-frame precision in long sessions. Stratifying adjacent depth offsets helped stippling only
  slightly (eight frames, 3 px high-pass RMS 0.830 → 0.818 code values); some texture remains. No extra ray samples.
- **Rhythm.** Keep the original seeded lightning reference through 16 s. Thereafter the storm clock runs at 0.6–1×,
  stretching both gaps and pulses, never compressing them. Six simulated two-hour runs stayed at or below 3 stroke
  starts/s and 5 events/minute; longest quiet gaps were 197–229 s. Sampling weather through 10,800 s tests evolution,
  not three continuous hours of comfort or resource stability.

## Local review and reproduction

```sh
npm run build
node dist/cli/index.js studio --root "$(mktemp -d)"
```

Open the private loopback address printed on this terminal and use the selector above. Stop with Ctrl-C. For a deterministic
comparison without the UI, `node scripts/tempest-lab.mjs /tmp/tempest.html` then open that file in accelerated Chromium.
H hides the controls; Escape restores them. Edit seconds to hold time, try **3**, **5.114**, **108** and **259** at seed **13**,
or compare Volume and Layers at seed **44**. *Hold light* is a synthetic test source, not the scheduler. No lab controls or
profiling script ship in Studio.

The offline review copy also contains six matched Studio views. To bundle a set, supply a second argument to the lab
builder: a directory of `<order>-<layout>-<seed>-<seconds>-<A..F>.webp` files, e.g. `01-focus-13-3-A.webp` through
`01-focus-13-3-F.webp`. In a still view, use A–F even with the controls hidden. **Live sky** returns to the moving renderer.
These compressed plates are comparison aids, not reference images for near-black gradients; use the native PNGs or Studio.

### OLED review

1. At the usual scale and room lighting, read the **Focus · 13 / 3s** page first. Alternate A and F. Does the boundary
   recede without losing the silver crest, blue-grey layers or the dark shelf? Use B and C to isolate what helped.
2. Check Arrival below the ledger and beside the panels, then Focus at 5.114 s. Can you keep reading through the strike?
   Look for rectangular shadows, a halo or a saturated blue patch. Check the dock in rain and the narrower cloud view.
3. In live Studio, watch the darkest gradients, rain and moving edges at normal speed. Check for banding, crawling
   stipple, boiling, judder or a distracting gust. Try pause/resume and switching away and back.
4. Leave it on during ordinary work. Do the quiet spells feel natural and the occasional flash local, or do your eyes
   still leave the text? Note the view and, in the lab, seed and time. Stills cannot decide this.

### Hardware checks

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

## Phase II measurements and limits

Seed 13, isolated 1920 × 1080 sky without rain, A → F. At 3 s the 95th and 99th percentiles of linear relative luminance
went from 0.0965 → 0.0782 and 0.1863 → 0.1583. Median weighted display code in the bottom tenth stayed 3.86/255.
From 5.050 to 5.114 s the peak channel was 195 → 194, mean weighted code rise 8.91 → 9.02, and the fraction gaining
≥0.1 linear luminance 5.26% → 5.02%. An opt-in GPU test checks peak, area and rise with rain in Studio, then zero
stroke level under reduced motion. This sample is not a photosensitivity assessment.

To isolate the CSS, substitute a uniform 200/255 sky and hide text ink, not the surfaces. On strips across the fade,
the largest weighted code change over 20 CSS px was 54.1 → 13.7 under Arrival, 12.6 → 8.9 in conversation, 11.7 → 7.7
in Focus and 24.9 → 21.2 on the laptop. Against the 98th-percentile background luminance inside sampled text boxes,
computed foreground contrast in F was 4.64:1 for the dimmest sampled topbar button, 5.42:1 for the Arrival kicker,
8.70:1 for conversation text, 8.73:1 in Focus, 8.48:1 on laptop and 4.80:1 on phone. These are spot checks, not an audit.

Same built-page harness and 4K setup as Phase I, `8d2a2532e6` (before final CSS adjustments). After 30 warm-up samples,
**p50 / p95 / p99**: 301 asynchronous GPU timings **1.399 / 1.596 / 2.952 ms** with zero disjoints; 302 JS callbacks
**<0.1 / 0.1 / 0.2 ms**; drawing intervals **33.3 / 33.4 / 33.4 ms**. No scanout or compositor timing. With the page
scrollbar, one 2659 × 1504 output, three 862 × 488 RGBA8 responses and the noise tile account for **20.32 MiB**.
Reducing turnover from 2.5 Hz and completing the pending strip on rotation avoided alternating empty and double work.
Mean / largest cloud pixels updated per measured draw fell from 35,054 / 70,272 to 26,289 / 26,840. In additional
strip-instrumented runs the three A medians ranged from 0.839–1.617 ms; two refined runs had medians 0.749–1.374 ms,
p95 1.269–2.440 and p99 1.398–3.796. Do not assume a fixed speedup.

### Paired inference check

Repeat the local CUDA workload below with `-r 4`, discarding the first sample of each invocation and taking the median
of the other three. Exclude an initial warm-up. Compare None, A and F in all six orders at seed 13, then reverse the
order of the six blocks at seed 44. Each condition gets a fresh 4K Arrival, 75 browser frames to settle, and a check
of the selected renderer and draw progress. Compute losses against None **within each block**, not from overall medians.

| 12 blocks | Median tokens/s | Median loss | Loss range | Blocks over 2% |
| --- | ---: | ---: | ---: | ---: |
| None | 308.50 | — | — | — |
| A · Original | 302.86 | 1.67% | 0.72–2.98% | 4 |
| F · Refined | 303.30 | 1.60% | 0.63–3.14% | 4 |

F's mean loss vs None was 1.71% (rough 95% t interval 1.26–2.17%); vs A it was 0.04% (−0.29–0.37%).
No reliable difference from A and **no guarantee of staying below 2%**, especially with other models or near-full VRAM.
No benchmark or model signal feeds the renderer.

## Phase I measurements (historical)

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
