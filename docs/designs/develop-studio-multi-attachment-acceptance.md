# DEVELOP-MULTI-ATTACHMENT-001 runtime acceptance

Baseline: `57f84faddd019c99cb02feca73fdea21fa26351c`. Rows refer to runtime revision
`d1a361111fb37244b7a2d388436dd0c4223f9d28`, tested on Arch Linux with Node 22.19.0, and the compatibility recheck
below on `4e2713b02f516865257c2d460e6c42a17c1e90a3`. MA10 and MA17 include the active-run fence verified at
`e1a70ce5c57d7cb75189e55abc5b7de3c5965489`. The matrix commit adds documentation; it does not change the tested
runtime. The dependent Studio tranche owns the joined browser experience.

Evidence levels: L1 static review; L2 unit; L3 synthetic integration (including real process boundaries); L4 real browser
fixture; L5 installed harness with synthetic endpoint; L6 installed harness with real inference; L7 sustained operator
use. No L6/L7 work was attempted. L5 package smoke covers the existing installed Pi loop, not a two-harness acceptance.

| Test ID | Evidence source in `tests/` |
| :--- | :--- |
| PROC | `endo-multi-attachment-process.test.ts`: “joins independent Pi and Codex CLI processes to one Studio with isolated control and recordings” |
| HTTP-1 | `endo-cockpit-live-attachments.test.ts`: “routes independent live Pi and Codex workbench brokers, keeps credentials separate, and confirms only the targeted native Stop” |
| HTTP-2 | Same suite: “does not dispatch after replacement at admission, reuse identities, or guess the outcome after a lost reply” |
| HTTP-3 | Same suite: “keeps scoped routes behind the same loopback guards and refuses ambiguous credentials and generic forwarding” |
| IPC-1 | `endo-live-attachment-ipc.test.ts`: “refuses malformed, oversized and unsupported IPC and admits only the private endpoint” |
| IPC-2 | Same suite: “refuses takeover of a killed supervisor's socket and never routes a previous selector” |
| IPC-3 | Same suite: “marks a dropped response unknown after dispatch and does not disturb a peer or replay” |
| IPC-4 | Same suite: “correlates reordered replies and never returns a late mutation reply after terminal detach” |
| LEGACY | `endo-workbench-cli.test.ts`, `codex-workbench-cli.test.ts`, `endo-studio-source.test.ts`; `npm run test:package` |
| CODEX | `codex-workbench-broker.test.ts`, including “shares one Codex interrupt receipt for concurrent requests: normal completion” and “… interruption before dispatch” |
| COORD | `coordinator-event-streams.test.ts`: legacy projection fidelity, attachment-local continuation, conflict, partial suffix, read limits and barrier failure |

| ID | Standing | Evidence, result and limit |
| :--- | :--- | :--- |
| MA01 | PASS | L3/L4/L5, LEGACY and installed Pi package smoke: single Pi and Codex launch and plain packaged Studio still function. No real-provider regression run. |
| MA02 | PASS | L3, HTTP-1 and PROC: distinct opaque selectors and independent samples; no atomic snapshot assumed. |
| MA03 | PASS | L3, PROC: Studio and both `endo develop` launches have three distinct Node PIDs; both harnesses are synthetic. |
| MA04 | PASS | L3, HTTP-1 and PROC: both commands create simultaneous working runs; paired Codex shows its native pending approval while Pi remains active. No throughput measurement. |
| MA05 | PASS | L3, HTTP-1 and PROC: each terminal issues its own code and pairing; sibling retention cannot resume the other. |
| MA06 | PASS | L3, HTTP-1 and HTTP-3: swapped bearer, target and duplicate credential refusals. This is not a same-origin isolation claim. |
| MA07 | PASS | L3, HTTP-1 and PROC: Everyday Pi sends while Strict Codex asks for the terminal phrase and can separately authorize exact Stop. Pi's fixture seeds capability; installed simultaneous coexistence was not run. |
| MA08 | NOT RUN | Joined UI read/control selection is owned by the Studio tranche. Broker routing is covered under MA09 and MA17. |
| MA09 | PASS | L3, HTTP-1 and PROC: routed prompts start the intended runs; the in-process fixture checks sibling canaries did not cross. |
| MA10 | PASS | L3, HTTP-1/PROC/CODEX at the run-fence revision: pinned Pi steer succeeds, pinned Pi Queue produces one native `follow_up` acknowledgement, and Codex refuses Queue even with a fresh pin. Codex steer capability was explicitly admitted only in the synthetic broker test. Queue acceptance is not consumption; no installed-provider steer or Queue result is claimed. |
| MA11 | PARTIAL | L3, HTTP-1 verifies a stale idle epoch fails both before admission and after terminal approval. The held-draft UI and release after retarget are Studio-tranche tests. |
| MA12 | PASS | L3, PROC/LEGACY: the paired Codex target alone shows the native approval; joined native decision route is refused; standalone PTY exercises terminal decisions and pending independence. |
| MA13 | PASS | L3, HTTP-1 and PROC: target turn from Codex exact-stop route is the one confirmed interrupted; duplicate requests dispatch once in the broker fixture. |
| MA14 | PASS | L3, PROC and HTTP-1: for the sibling-progress witness, issue the pinned Pi steer after Codex reports confirmed interruption, then observe the Pi canary and idle. No wall-clock inference about event ordering. |
| MA15 | PASS | L3, CODEX: simulated normal completion while Stop is pending is not confirmed as interruption. This specific race was tested at the broker. |
| MA16 | PASS | L3, HTTP-2 and IPC-3/4: dropped or late mutation replies are unknown and never replayed; reordered replies remain correlated. |
| MA17 | PASS | L3, HTTP-1/2, PROC, CODEX and IPC-2: stale run/idle targets are refused; replaced or restarted brokers do not inherit selector, target or retention. At the run-fence revision, replace Pi's observed run in separate processes and refuse missing, old and mixed run pins without disturbing Codex's pending native approval. Both broker fixtures also replace the run during steer approval, then verify a refused receipt and no native steer. This is broker-observed fencing, not a new atomic Pi RPC. |
| MA18 | PARTIAL | L3, HTTP-1 and PROC show connection authority ends locally; LEGACY verifies broker-local revocation and Codex budget flags. Simultaneous joined expiry and budget-boundary cases were not isolated from the existing lifecycle regression coverage. |
| MA19 | PASS | L3, HTTP-2, PROC and IPC-3: a failed or retired target refuses its own requests while a sibling remains reachable. |
| MA20 | PASS | L3, IPC-2 and PROC: stale socket is not taken over; a fresh registry refuses the old selector; explicit replacement does not resume old pairing. |
| MA21 | NOT RUN | Joined browser reload and capability-specific retention belong to Studio. PROC covers scoped HTTP resume, not browser storage behavior. |
| MA22 | PASS | L3, HTTP-3 and IPC-1/4: loopback and origin guards, explicit route grammar, version/size/shape limits and response correlation. Linux pathname/owner trust only. |
| MA23 | PARTIAL | L1/L3, HTTP-1 and PROC: discovery and replay exclude credential and private-text canaries. Wire review verifies no key bytes are sent or operation credentials logged; no exhaustive audit of logs across installed harnesses. |
| MA24 | PARTIAL | L3, PROC/COORD: both shared-root streams are independently readable, separate root stays live-only here, projections retain stream boundaries. No sustained archive or integrity audit under abrupt process loss. |
| MA25 | NOT RUN | Joined viewport/DPR coverage and screenshots belong to the Studio tranche. Legacy browser smoke is not joined layout evidence. |
| MA26 | PARTIAL | L3, PROC/IPC-2: graceful exits free the listener and private rendezvous; SIGKILL leaves a stale pathname by design and it is refused. The fixture checks owned CLI exits, not an exhaustive descendant audit after every crash. |
| MA27 | PASS | L3, COORD: read-only projections preserve interpretation and fail closed on ambiguity and barrier loss. No Coordinator dispatch or simultaneous operator trial. |
| MA28 | PASS | L1, `git diff --exit-code 57f84faddd019c99cb02feca73fdea21fa26351c d1a361111fb37244b7a2d388436dd0c4223f9d28 -- research`: no tracked research changes; no historical trial or C4 rerun. |

## Reproduce without provider calls

```sh
npm ci
npm run build:studio-ui
npm test -- --no-file-parallelism tests/endo-multi-attachment-process.test.ts tests/endo-cockpit-live-attachments.test.ts tests/endo-live-attachment-ipc.test.ts tests/endo-studio-source.test.ts tests/codex-workbench-broker.test.ts tests/codex-workbench-cli.test.ts tests/endo-workbench-cli.test.ts tests/coordinator-event-streams.test.ts
```

The Node-floor run passed 81 tests in these eight files, with zero skips or failures. The test fixture launches separate
CLI programs, isolates their HOME, uses known synthetic harness executables, and verifies post-confirmation sibling
activity over separate IPC connections. It is neither a browser test nor an installed-provider run.

At the compatibility revision, the hosted attempt-label and transport source-boundary failures were reproduced and
fixed without changing the scoped wire contract. The post-fix Node-floor run passed 35 tests in three files (zero
skips or failures):

```sh
npm test -- --maxWorkers=2 tests/endo-cockpit-live-attachments.test.ts tests/endo-cockpit-http-lifecycle.test.ts tests/develop-attempt-execution.test.ts
```

Run-fence reproduction on the supported Node floor, with synthetic executables and real local process boundaries:

```sh
npm test -- --maxWorkers=2 tests/endo-cockpit-live-attachments.test.ts tests/endo-live-attachment-ipc.test.ts tests/endo-multi-attachment-process.test.ts tests/codex-workbench-broker.test.ts tests/develop-ux-002-session-control.test.ts tests/endo-workbench-interventions.test.ts tests/endo-workbench-interventions-live.test.ts tests/endo-cockpit-http-lifecycle.test.ts tests/develop-attempt-execution.test.ts
```
