# DEVELOP-MULTI-ATTACHMENT-001 — Studio acceptance

This is the browser supplement to the [Layer 1 matrix](../docs/designs/develop-studio-multi-attachment-acceptance.md).
Baseline: `57f84faddd019c99cb02feca73fdea21fa26351c`. Tested Studio source revision:
`e4ce36572bb033099c18fbc67848aac5fee52908`, including Layer 1 `ccbaabdfdd9f1aeb7ff3c617152e1dd4ffd0de45`.
All rows refer to that Studio revision unless the Layer 1 matrix is explicitly cited. L4 means actual Chromium over provider-free
fixtures, not installed-provider evidence or a C4 pass.

| Witness | Test in `tests/develop-multi-attachment-studio-browser.test.ts` |
| --- | --- |
| LEGACY | “rehearses the viewport/DPR matrix and safe captures on the legacy single-attachment path” |
| ROUTED | “in-process brokers preserve separate read, control, draft and held idle targets” |
| JOINED | “joins real fixture processes, retains pairing per attachment, and captures the five mission states” |

| ID | Verdict | Evidence | Witness and residual limitation |
| --- | --- | --- | --- |
| MA01 | PASS | L4 | LEGACY pairs and routes a prompt, shows a recording without live controls and returns to the workbench. The opt-in installed harness is separate. |
| MA02 | PASS | L4 | ROUTED and JOINED render two independently sampled live registrations; recordings are separate entries. |
| MA03 | PASS | L4 | JOINED drives the browser over a Studio listener and independently launched Pi and Codex CLI fixture processes, and checks three distinct PIDs. |
| MA04 | PASS | L4 | JOINED observes both runs active, Pi's conversation and Codex's independent native approval. Ordering of discovery samples is not causality. |
| MA05 | PASS | L4 | ROUTED pairs each source separately and revokes only Pi; JOINED reloads after pairing Pi and still requires a code for Codex. |
| MA06 | PARTIAL | L4 + Layer 1 L3 | ROUTED verifies independent pairing and outcomes; Layer 1 HTTP-1/HTTP-3 exercise bearer substitution. This does not provide same-origin XSS containment. |
| MA07 | PASS | L4 | JOINED observes Everyday Pi and Strict Codex, with an ordinary Pi send and a separate Codex terminal phrase. Protection is distinct. |
| MA08 | PASS | L4 | ROUTED and JOINED switch the read target by click and shortcut without moving controls; a separate picker selects control. A recording exposes no mutation affordance. |
| MA09 | PASS | L4 | JOINED sends the Codex prompt while reading Pi, then sends a distinct Pi prompt. Asserts source-specific transcript and Codex wire. |
| MA10 | PARTIAL | L4 + Layer 1 L3 | **Stale admission PASS:** ROUTED pauses Pi's browser reads, replaces the active run in the harness, and sends through the composer with the previously observed pin. The real broker returns 409 `stale-run-target`; review attributes “Observed run changed” to Pi, keeps the draft, and records zero native steer writes and zero new Codex mutation calls. A fresh queue writes one native Pi `follow_up`; JOINED verifies a current Pi steer and disables queue on an active Codex turn. Layer 1 checks the post-approval fence; Chromium did not exercise that race or positive Codex steering. |
| MA11 | PARTIAL | L4 + Layer 1 L3 | ROUTED holds text against Pi's original idle generation, blocks release from Codex's controls and renders the real stale refusal after Pi starts another run. Layer 1 verifies replacement during approval; that second race is not reproduced in Chromium. |
| MA12 | PASS | L4 | JOINED renders the held Pi prompt beside Codex's pending native approval, with zero decision buttons for the native request. Its decision is typed only in the test-owned terminal. |
| MA13 | PASS | L4 | JOINED clicks Stop twice before the UI updates and observes one native request naming the displayed Codex turn and a confirmed interruption. |
| MA14 | PASS | L4 | JOINED first observes Codex's confirmed exact Stop, then requests a Pi steer through the shipped composer against Pi's still-active run and observes the Pi canary in Chromium. |
| MA15 | PARTIAL | L4 + Layer 1 L3 | LEGACY shows an acknowledged Stop without an interruption claim; Layer 1 CODEX checks normal completion racing Stop. That race is not reproduced in the Studio browser. |
| MA16 | PARTIAL | L4 + Layer 1 L3 | ROUTED holds one forwarded reply past the deadline, renders an attributed unknown outcome and asserts one dispatch after the late reply. Layer 1 IPC-4 covers reordered native transport replies. |
| MA17 | PASS | L4 + Layer 1 L3 | ROUTED replaces a broker under the same display label; viewing it selects no control and explicit selection requires new pairing. Held-epoch refusal and Layer 1 dispatch races verify separate lifetime checks. |
| MA18 | PARTIAL | L4 | ROUTED revokes Pi's authority while Codex retains its own. Joined browser expiry and budget-exhaustion races are not isolated. |
| MA19 | PASS | L4 | ROUTED deregisters one broker; JOINED terminates the test-owned Codex CLI process. Pi stays readable, and the retired registration is unavailable. |
| MA20 | NOT RUN | Layer 1 L3 | Studio browser restart against a restarted supervisor not run. Layer 1 IPC-2 verifies a new directory/registry cannot resolve an earlier selector. |
| MA21 | PASS | L4 | JOINED reload retains only the attachment previously paired; the draft and control selection do not survive; the other source needs its own terminal code. |
| MA22 | PARTIAL | L4 + Layer 1 L3 | ROUTED and JOINED check actual browser requests stay within the single origin; Layer 1 HTTP-3/IPC-1/4 cover host, origins, bodies and IPC validation. Browser path/origin confusion was not separately fault-injected. |
| MA23 | PARTIAL | L4 + Layer 1 L3 | LEGACY/JOINED inspect capture DOM for hidden capability path and pairing codes and capture only synthetic text. Layer 1 checks discovery and replay canaries, not every log or installed harness. |
| MA24 | PARTIAL | L4 + Layer 1 L3 | JOINED reads the Pi and Codex subjects separately; playback removes controls. The browser verifies no scoped request across a sampling period in playback and in Observe; returning to live Develop resumes discovery. Layer 1 observes source-local event streams on the shared root; the browser does not project remote recording roots or establish global causal order. |
| MA25 | PARTIAL | L4 | JOINED: five captures, seven viewport/DPR pairs, 35 rows with 0 CSS px horizontal overflow. At 1366×768 the held/native and Stop/progress scenes leave 146.8 and 146.5 CSS px of conversation. Capture manifest: `b1223315842c33b04d19587b04bb2152b460bba196116494029e5114e1aab40d`. Separately, the legacy phone fixture (`endo-studio-density-browser.test.ts`) reported one vertical strip-top failure (259.75 CSS px instead of 0) under full load at Studio `29e73fdd`. The failing sample recorded no viewport, DPR, or horizontal overflow. At 390×844 DPR 1 in isolation, Studio `29e73fdd` and pinned main `57f84faddd` each measured 0, 0, 0, 0, 0 CSS px for strip top and for both document and strip horizontal overflow. The full-load failure did not reproduce; the five captures and 35-row matrix still describe the unchanged product. |
| MA26 | PARTIAL | L4 + Layer 1 L3 | JOINED verifies the owned Studio and Pi CLI exit, join directory disappears, and the listener port is released. No exhaustive descendant audit after crashes. |
| MA27 | PASS | L4 | `coordinator-studio-f1-browser.test.ts` passed on the tested Studio revision (1 test), including read-only projections, degraded records and zero model wakes. Routed Compose adds no Coordinator mutation route. |
| MA28 | PASS | L1 | `git diff --exit-code 57f84faddd019c99cb02feca73fdea21fa26351c e4ce36572bb033099c18fbc67848aac5fee52908 -- research` is empty. Historical results were not rerun or rescored. |

Run the capture and layout witness without any provider:

```sh
npm ci
ENDO_REQUIRE_BROWSER=1 ENDO_MULTI_ATTACHMENT_SHOTS_DIR=<scratch> \
  npm test -- tests/develop-multi-attachment-studio-browser.test.ts
```

The test uses the repository’s DevTools Chromium driver, the existing local synthetic harnesses, and the CLI join transport.
It selects only capability-relative attachment paths. Pairing and held text are held per slot in memory; scoped retention is
issued by the broker, not by Studio. Same-origin script compromise can still act within that shared origin.

## Integrated remediation acceptance

**PARTIAL — SPECIFIED FINDINGS REMAIN.** The combined product tested here is Studio merge
`debb22f952380440522dce8e0a3fd7365067303f`, which includes runtime
`d3eeb142314f1c0b7d4e4123b6306f029f5cc8bf`. Every row below reports fresh evidence on that Studio revision
unless it explicitly cites the runtime revision. The original table is historical.

MA-F01 was pre-existing: Neon's three native Pi canaries entered Run 2's actual model requests on both main
`57f84faddd019c99cb02feca73fdea21fa26351c` and old runtime `ccbaabdfdd9f1aeb7ff3c617152e1dd4ffd0de45`.
On the corrected runtime, installed Pi 1.7.0 with a synthetic endpoint showed no Run 2 marker for those three cases and
still delivered an ordinary within-run steer. That is L5 at the runtime revision, not the L4 Studio browser test.
MA-F01 is **MITIGATED**, not closed; MA-F02 and MA-F03 pass their combined L4 remediation witnesses.

For a fresh run with possibly pending registered Pi input, the attachment waits for native replies, clears both queues,
and checks `pendingMessageCount === 0`, with at most three clear-and-check rounds. An unresolved write, failed clear
or verification, or a queue that will not drain blocks a fresh run until a new owned Pi process starts. Stop does not
wait on this fence, and it does not clear on ordinary within-run settlement. A direct native queue write by a Pi
extension escapes registration. A registered write can also complete after the last verified clear. The zero count is
a boundary observation, not an atomic guarantee through prompt admission. Closing both windows requires a Pi-side
run-targeted queue or an atomic queue-empty acknowledgement at prompt admission. Same-UID IPC and same-origin browser
credentials are not isolation boundaries.

The ordinary process shards classify the installed-Pi fence suite as opt-in because those shards do not install Pi.
The [runtime acceptance job](https://github.com/noctem-o/endophasia/actions/runs/47289808768/job/144895206609)
instead pins Pi 1.7.0 and requires exactly four passing cases with zero failures, skips or todos. Both parts matter:
if that dedicated step were removed or stopped enforcing zero skips, the ordinary shards could still report green
without running the only installed-Pi fence witness.

| ID | Standing | Evidence revision | Integrated witness and limit |
| --- | --- | --- | --- |
| MA01 | PASS | `debb22f952` | L4: standalone Studio, joined listener over a genuine legacy store, and clean tarball install preserved single-attachment/legacy reads. |
| MA02 | PASS | `debb22f952` | L4: Chromium observes two and three live registrations plus independently listed recordings; discovery samples are not atomic. |
| MA03 | PASS | `debb22f952` | L3/L4: v7 built-CLI and joined Chromium each drive three distinct Studio, Pi and Codex processes with synthetic harnesses. |
| MA04 | PASS | `debb22f952` | L4: both synthetic runs are concurrently active; no timing or installed-provider claim. |
| MA05 | PASS | `debb22f952` | L3/L4: v8 and Chromium show independent pairing, retention and revocation. Selecting a control target grants nothing. |
| MA06 | PASS | `debb22f952` | L3: v8 refuses cross-attachment credentials and wrong explicit grants; this does not isolate same-origin scripts. |
| MA07 | PASS | `debb22f952` | L4: Everyday Pi releases with authority and no extra terminal step; Strict Codex separately requires the terminal phrase. |
| MA08 | PASS | `debb22f952` | L4: reading Pi and controlling Codex stay separate across click, keyboard and recorded playback. |
| MA09 | PARTIAL | `debb22f952` (L5: `d3eeb14231`) | L4: distinct prompts reach the intended synthetic harnesses. The runtime L5 retest clears the three successor-input canaries; the native admission window still limits a universal clean-input claim. |
| MA10 | PARTIAL | `debb22f952` (L5: `d3eeb14231`) | L3/L4: pinned Pi steering and follow-up remain offered, stale Pi run pins are refused and Codex Queue stays unsupported. L5 on the runtime revision confirms the three canaries absent and ordinary steer delivered; atomic Pi run targeting is not established. |
| MA11 | PASS | `debb22f952` | L4 for held-prompt routing: stale held Pi epoch refuses, Release is gated by explicit Pi control, Discard sends zero writes, and pointer Release sends exactly one Pi prompt while Codex's approval stays pending. The runtime checks the fresh Pi run boundary; this does not remove MA-F01's native admission window. |
| MA12 | PASS | `debb22f952` | L4: the named Codex approval remains terminal-only and has zero browser decision buttons. The count and full accessible lifecycle remain available. |
| MA13 | PASS | `debb22f952` | L3/L4: v7 and Chromium confirm interruption on the selected Codex turn, with one dispatch from duplicate UI clicks. The Pi fence does not gate Stop. |
| MA14 | PASS | `debb22f952` | L3/L4: Pi continues and receives the synthetic steer after exact Codex Stop, with activity observed on Pi. |
| MA15 | PASS | `debb22f952` | L3: the Codex broker's concurrent Stop case does not report a normal completion as interruption. |
| MA16 | PARTIAL | `debb22f952` | L3/L4: v8 and Chromium show a lost forwarded reply as unknown with no automatic mutation replay. The Pi fence refuses a fresh run after an unresolved registered write; native completion outside the last verified clear/read is not an absence-of-delivery guarantee. |
| MA17 | PARTIAL | `debb22f952` (L5: `d3eeb14231`) | L3/L4: replaced registrations and stale observed epochs refuse independently. The new Pi fence bounds contamination before a successor prompt and passes the runtime L5 witness, but neither direct extension writes nor a registered write completing after the final check is atomically fenced. |
| MA18 | PASS | `debb22f952` | L3/L4: v8 verifies budget and expiry independently, and Chromium revokes Pi while leaving Codex's authority intact. |
| MA19 | PASS | `debb22f952` | L3/L4: v7 kills Pi without losing Codex; Chromium kills Codex without losing Pi. |
| MA20 | PASS | `debb22f952` | L3: v7 rejects takeover of the crashed supervisor's stale socket; v8 replacement refuses its retired credentials and target. |
| MA21 | PASS | `debb22f952` | L4: the browser reload retains only the pairing permitted by that attachment; the local draft and control target reset. |
| MA22 | PASS | `debb22f952` | L3/L4: v8 verifies bounded IPC, route and credential checks. Chromium stays on the listener's origin. |
| MA23 | PASS | `debb22f952` | L3/L4 within the tested surfaces: v7 canary scans, candidate capture checks, and clean-package secret checks passed. Queue cleanup records counts, not text. No exhaustive log or extension audit. |
| MA24 | PARTIAL | `debb22f952` | L3/L4: v7 and Chromium read distinct canonical streams after sibling failure. Separate-root attachments remain live-only here, and a sound event stream or clear-count record does not prove uncompromised native input or per-message consumption. |
| MA25 | PASS | `debb22f952` | L4 for the integrated joined matrix: 35 rows, zero horizontal document overflow, visible approval identity and both held controls reachable. Separate, historical single-attachment phone failure was not reproduced; this is not its root-cause finding. |
| MA26 | PASS | `debb22f952` | L3: v7 confirms the three owned CLI PIDs exit and the stale crash endpoint is refused. Abrupt death can intentionally leave the socket pathname. |
| MA27 | PASS | `debb22f952` | L4: Coordinator read-only Chromium keeps honest degraded and lost-authority states with zero model wakes. |
| MA28 | PASS | `debb22f952` | L1: no `research/` diff from pinned main. No historical experiment or C4 criterion rerun or changed. |

Chromium `158.0.8127.107`, Node `22.19.0`, test-owned synthetic harnesses. The recaptured Studio manifest is
`8b60d0d296c9ac8c8645ca6a926c4e0e4434e746078d10965c33c5954790c89a`. All seven held/native sizes showed
84.22 CSS px of Codex name and the full 21.25 CSS px of both buttons. At 1366×768 the dock stayed 168.2 CSS px
and conversation 146.8 CSS px, matching the old layout. The controls had previously exposed just 5.875 CSS px
and missed hit-testing. The split-control capture intentionally disables Release; a real pointer click is separately
tested after choosing Pi. Eight held items still scroll within 138 CSS px. The three-registration narrow fixture
keeps 103.64 CSS px name boxes and scrolls the rail, not the document.

For MA-F03, the fresh joined page makes zero unscoped Sessions requests. Chromium distinguishes no recording
selected, a complete inventory with none available, a selected unreadable source, and a selected readable source
with zero sessions. Inventory failure remains a warning and the genuine legacy route works. No recording or
mutation target is auto-selected, and no authority or CLI workflow changed in Studio.

Three earlier local observations remain **UNDETERMINED**: the A/A launcher refused before checking readiness,
the A/A dropped connection reported `identity-changed` instead of `network-failure`, and the phone run strip
measured 259.75 CSS px from the viewport top instead of zero. The last is a vertical measurement, not evidence of
horizontal overflow. An exact-head passing run does not establish the cause of any of these earlier samples.

## Remediation-002 checkpoint (MA2-F01–MA2-F04)

Restacked Studio source revision: `c7459c0ba2a9a307acc2c7eb119afb548830ff18`, merging Runtime `#208` at
`f58095694223887acf54eed68399d72764040fb3` with zero divergence and the unchanged 22-file Studio delta. Packaged
frontend `studio-ui.manifest.json` SHA-256 remains `8b60d0d296c9ac8c8645ca6a926c4e0e4434e746078d10965c33c5954790c89a`.

- **MA2-F01 (`adapters/pi/input-fence.ts`):** Re-checks `#uncertain` after `clearQueue()` and re-checks `#uncertain`,
  `#completed` and `#inFlight` after `pending()`, clearing `#clearing` synchronously inside `#establish()`'s `finally`
  block. Verified by 5 new deterministic regression tests in `tests/pi-native-input-fence.test.ts` (15/15 PASS) and
  re-execution of the audit's independent race reproduction (`BUG_REPRODUCED: false`). Does not eliminate the documented
  out-of-band Pi-native extension or post-check admission window.
- **MA2-F02 (`adapters/pi/attachment.ts`, `adapters/pi/workbench.ts`, `adapters/pi/develop-adapter.ts`):** Runs
  `session.preparePrompt()` before attempt binding, `workbench.prompt-dispatched`, and `#afterRun` provenance watching,
  re-validating standing session authority (`permitsAuthorizedDispatch`), expiry, runner/session identity, idle epoch
  and adapter admission after the async fence completes. A `PiNativeInputUnverifiedV0` refusal settles as `refused`
  (`capability-unavailable`, never `unknown`) with zero native `prompt()` writes, zero `workbench.prompt-dispatched`,
  unburned attempt authorization, zero successor-run provenance contamination, and an actionable `offers.prompt`
  reason when `nativeInputBlocked` is true. Verified by 4 new broker tests in `tests/endo-workbench-broker.test.ts`
  (30/30 PASS).
- **MA2-F03 (`tests/pi-native-input-fence-live.test.ts`):** Preserves strict `exact-guarded-stop` assertions on CI's
  pinned Pi `1.7.0` and uses `ordinary-session-stop` on other installed Pi versions (`1.8.0`), explicitly asserting
  `exactWorkbenchInterrupt === false` and `interruptTarget() === null` so Pi `1.8.0` exact Stop stays fail-closed
  without conformance. Verified locally on installed Pi `1.8.0` (4/4 PASS, 0 skips) against the loopback synthetic
  endpoint; Pi `1.7.0` exact-Stop coverage stays enforced by hosted CI.
- **MA2-F04 (Studio restack & metadata):** On Node `v22.19.0`, `npm run build`, `typecheck`, `lint`, `test:inventory`
  (366 files), 12 focused runtime/broker/authority suites (246/246 PASS), 3 integrated Chromium Studio suites
  (`develop-multi-attachment-studio-browser.test.ts` 6/6, `coordinator-studio-f1-browser.test.ts` 1/1,
  `endo-studio-ui-source.test.ts` 14/14 — 21/21 PASS), and `npm run test:package` all passed. No real provider
  inference was executed; E4 C4 remains FAILED and Gate D remains closed.
