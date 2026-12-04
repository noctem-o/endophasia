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

## MA-F02 / MA-F03 remediation checkpoint

Studio candidate `17e9f2f4a1c35cfd616ffbde78bc9f5ca6389d64` still carries runtime
`ccbaabdfdd9f1aeb7ff3c617152e1dd4ffd0de45`. This is Studio-side evidence, not a declaration that native Pi queue leakage
(MA-F01) has been corrected. The original table above remains bound to its stated revisions.

| ID | New witness at the Studio candidate | Scope |
| --- | --- | --- |
| MA11 | Release and Discard both pass painted hit-testing at 1366×768. After explicit Pi control, Chromium pointer clicks discard with zero native prompt writes and release a fresh held prompt with exactly one Pi write. The original held-epoch refusal still runs on separate synthetic brokers. | L4; the Codex native approval remains pending through both clicks. |
| MA12 | The named Codex rail pill keeps 84.22 CSS px of visible identity, an untruncated “Approval” label, a pending count, and the full state in its accessible name. The native approval exposes zero decision buttons. | L4; approval is still terminal-only. |
| MA25 | The joined 35-row Chromium matrix has 0 CSS px document overflow, a 24.5 CSS px rail, and full-height, hit-testable held actions in all seven held/native viewport/DPR pairs. Eight held items still scroll inside a 138 CSS px Review list. Two and three registrations with long labels keep at least 103.64 CSS px name boxes; the 390×844 fixture scrolls its rail without scrolling the document horizontally. | Joined L4 witness passes on this revision. The historical single-attachment, full-load phone sample remains separate and unreproduced; a local passing replay does not explain it. |
| MA25 (MA-F03) | Chromium distinguishes no selection, no available recordings after complete inventory, a selected unreadable recording, and a selected verified source with zero sessions. A failed inventory remains a warning; a truly legacy joined store still reads the legacy route. The fresh joined per-attachment page makes zero unscoped Sessions requests. | L4; no automatic read or mutation target selection and no authority change. |

Chromium `158.0.8127.107`, Node `22.19.0`, provider-free synthetic fixtures. Capture manifest:
`8b60d0d296c9ac8c8645ca6a926c4e0e4434e746078d10965c33c5954790c89a`.
At 1366×768, the paired held/native scene retains the baseline 168.2 CSS px Review and 146.8 CSS px conversation heights,
and now shows all 21.25 CSS px of each action instead of 5.875 CSS px. In the split-control capture Release is fully visible
but disabled as intended; the click witness explicitly selects Pi.
