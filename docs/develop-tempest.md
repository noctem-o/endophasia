# Tempest — a weather study for DEVELOP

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
