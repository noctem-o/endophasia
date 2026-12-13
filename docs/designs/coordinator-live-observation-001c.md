# COORDINATOR-LIVE-OBSERVATION-001C

Draft implementation based on PR #220, `7a17cf050a17371e9f0b73b24697869d886ebeb9`. Independent acceptance remains open. See the [transport decision](coordinator-live-observation-001a-transport.md), [gate definitions](coordinator-live-observation-001a-review.md) and [host substrate](coordinator-live-observation-001b-2.md).

## Operator contract

Use an enrolled E4 root with a registered Git project. Run `endo studio --root <store> --join <new-private-directory> --project <id>`. A workbench must explicitly name the same project and join directory and launch from the primary or a registered sibling. Ordinary join continues to work without observation. The attachment terminal prints a separate observation description if supported.

* For a host request, type `observe connect` at the attachment. This establishes a short consent window. At the Studio terminal enter the displayed `observe request <registration>`. Compare the project, checkout, host, attachment, runtime, lifecycle scope and duration, then enter `observe allow <admission>` at the attachment.
* Alternatively enter the displayed `observe request <registration>` directly at the attachment. That terminal action authorizes a single offer on the authenticated link. Studio still verifies O1 and installs O2 independently.
* Use `observe revoke` at the attachment or `observe revoke <admission>` at Studio. The next grant needs another ceremony. No ticket, slot, sample or permission survives restart. A failed side link does not detach the workbench.
* A separate observation-origin view needs its own host-terminal approval. Presentation defaults to 60 minutes and caps at eight hours, shortened by admission standing. This broker ceremony requests one hour. No view grant extends it. The shell can request one row and confirms receipt only for broker samples. Fleet display, Follow and browser liveness belong to 001D.

Observation has no path to a prompt, Stop, pairing, model metadata, an approval or a durable append. Idle describes held lifecycle only. It carries no readiness judgment.

## Remediation before integration

**B2-F1.** On the merge the independent 16-admission fixture succeeded for 1 simultaneous reader and 0 of 15 healthy peers during repeated failure on both engines. Sequential success was 16 in 26.18–26.56 ms. With final dispatch and delivery verification the same fixture succeeds for 16 simultaneous, 15 healthy and 16 sequential in 373–375 ms. Each admission holds at most one demand. A host cursor rotates over ready slots with 10 ms staggering. Only one bounded worker runs. An outstanding IPC read releases that lane. Repeated presentation requests cannot multiply reads. Successful dispatches are spaced by at least three seconds per slot. Verification failures and timeouts impose ten seconds of backoff. A busy lane can still refuse work, including setup. There is no automatic replay.

**B2-F2.** Timeout marks abandonment and explicitly closes late successful mounts. Acquisition still unwinds partially owned descriptors and the worker in its own finally path. An early timer regression exercises the losing startup. A kernel operation already in progress can finish after the deadline.

**B2-F3.** Live identity inspection keeps both the named and pinned E4 format checks. It drops a redundant adjacent pinned scan, leaving 16,384 entries shared across directories, roughly 8,180 stream entries with a small root. Offline enrollment remains unchanged. The mount owns primary/common pins and admissions pin only additional sibling directories. Terminal revoke and close-view now report outcomes. Subset selection in the terminal is deferred to 001D.

## Dedicated link and grant

On Linux the join directory must remain canonical, owned, private (0700) and unchanged. D′ uses a distinct 0600 socket, at most 107 bytes including the directory. Bind through a pinned private staging directory and publish by non-overwriting hard link. Remove staging while retaining the directory descriptor so libuv cleanup cannot unlink a successor at the public name. Normal shutdown checks parent and endpoint identity. Refuse stale entries, unsupported filesystems or missing procfs. Use a fresh private directory after abnormal termination.

R1-F2 uses the ordinary invitation before allocating a pending ticket. At most 16 pending tickets last two seconds each. Lookup burns the ticket even when attachment, launch or key fingerprint differs. The ordinary invitation remains independent. A ticket attempt can fall back once only on explicit registration refusal before successful join, after checking the original directory and socket. Other errors terminate the attempt. The v1 dialect and request accounting are unchanged.

The registered entry owns a separate volatile proof. A fresh nonce and connection generation bind an HMAC to host, registration, connection and launch evidence. Registration loss retires its exact link. Association evidence includes a project, canonical checkout and descriptor identities for checkout and root. These setup facts never enter lifecycle replies. The mount verifier checks the actual project and registered sibling pointer, Git and registry evidence through the existing worker. Local trust assumes an owner-controlled machine and stable POSIX identities. No hostile same-user or distributed trust claim.

The host creates an offer, consumes exact approval and remaining duration, then verifies association before installation and again before activating the matching acknowledgement. The broker binds connection, admission, epoch, registration and runtime. It samples its own suspend-inclusive boot clock and awake clock. Host deadline starts before approval, broker deadline at approval. No transmitted absolute owner time extends a lease. Existing five-second divergence and strict upper-bound checks apply. Setup lasts at most 30 seconds. Closing either end retires the link. A broker invalidation carries the installed tuple or falls back to EOF.

## Sampling and publication

Dedicated version byte, unsigned big-endian two-byte length, canonical UTF-8 flat string arrays. Fixed storage fits 1 KiB host requests or 4 KiB broker replies, plus header. No allocation from a declared length. One lockstep frame, up to 18 strings, 12 complete frames per second per connection, two-second assembly and handshake limits, no queued writes on congestion. A second coalesced frame fails closed. Listener cap 20 including handshakes, at most 16 live relationships. No native RPC is made by the observation reader.

1. The host checks scope, association, phase and link before dispatch. The broker verifies installation, sequence, runtime and expiry before copying held state.
2. The broker checks standing again before enqueue. The lifecycle tuple contains admission, epoch, sequence, broker-held basis, active/idle/unknown and nullable transition age. Runtime generation changes on observed loss or replacement. First state has no inferred transition time. Age refers to when the broker observed the change.
3. The host accepts a matching outstanding response on that exact link, validates the closed shape and records receipt. Expired and obsolete results cannot satisfy a new request.
4. Publication reacquires the verification lane, rechecks O1/O2 and the two-second awake and boot bounds, and assembles one value with sequence, connection standing, receipt, assembly and dispatch-based sample age upper bound.
5. The final view and admission checks and delivery callback run synchronously. There is no reusable live cache. Local retirement removes the admission and cancels outstanding demand before closing the link. An in-flight result may arrive before a remote retirement notice. Previously sent bytes cannot be recalled.
6. The current consumer is a single-response reader. Persistent rendering, display validity and browser resume are unaccepted until 001D.

## Production pressure

Run `node scripts/observation-pressure.mjs` with a short private TMPDIR. Per engine, three ordered 11-second phases use 16 independent synthetic processes, real v1 registry dispatch, status probes, exact 16 MiB encoded transcript replies once per second, alternating interrupt/request and prompt/propose every 50 ms per peer, then 16 ordinary admissions or four silent sample responders and 12 healthy peers. Each consumer requests at 3.2 s intervals. Controls measure attempt to synthetic handler entry. No native interruption, installed inference or actual permission change is exercised. The fixture checks returned control identity, an unchanged synthetic permission marker, link loss and active count. Existing authority regressions cover real policy.

Predeclared limits are zero lost controls and observation-induced v1 disconnects, added p99 at most 25 ms per operation and healthy publication gaps at most 6 s including phase edges. Values below are count / p50 / p95 / p99 / maximum in milliseconds. CPU seconds are host / sum of children. Final RSS MiB and open descriptors are host / largest child.

| Node | Phase | Stop | Prompt | Read to delivery | Gap ms | CPU s | RSS MiB | FDs |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| v22.19.0 | baseline | 1765 / 0.46 / 1.10 / 3.30 / 109.75 | 1765 / 0.46 / 1.10 / 3.49 / 97.53 | — | — | 1.02 / 2.03 | 177.2 / 145.4 | 55 / 24 |
| v22.19.0 | ordinary | 1757 / 0.39 / 0.85 / 3.51 / 107.87 | 1760 / 0.38 / 0.81 / 3.31 / 95.57 | 63 / 278.19 / 362.91 / 388.73 / 388.73 | 4211.7 | 1.07 / 2.02 | 220.4 / 144.9 | 82 / 28 |
| v22.19.0 | saturated | 1760 / 0.39 / 0.81 / 1.71 / 65.97 | 1763 / 0.39 / 0.80 / 1.70 / 97.81 | 48 / 224.96 / 292.73 / 313.93 / 313.93 | 3225.5 | 0.91 / 1.99 | 222.3 / 147.2 | 82 / 28 |
| v26.15.0 | baseline | 1769 / 0.41 / 0.82 / 1.86 / 65.72 | 1769 / 0.41 / 0.83 / 1.83 / 61.43 | — | — | 0.85 / 1.88 | 180.6 / 129.4 | 55 / 24 |
| v26.15.0 | ordinary | 1771 / 0.38 / 0.77 / 1.73 / 75.85 | 1771 / 0.38 / 0.77 / 1.49 / 62.70 | 64 / 277.66 / 362.12 / 377.63 / 377.63 | 3214.0 | 0.96 / 1.89 | 220.3 / 130.2 | 82 / 28 |
| v26.15.0 | saturated | 1771 / 0.32 / 0.65 / 1.45 / 63.02 | 1772 / 0.32 / 0.64 / 1.41 / 60.29 | 48 / 223.26 / 291.78 / 314.76 / 314.76 | 3218.3 | 0.80 / 1.71 | 239.5 / 130.3 | 82 / 28 |

Node 22 missed the last ordinary read on one peer (63 of 64 delivered). The exact refusal cause was not instrumented. Its phase-edge gap was 4.212 s. Both saturated phases delivered all 48 healthy reads and each silent peer dropped one reply before backoff. All phases completed with zero lost controls or v1 disconnects. A preliminary run before final fencing also met the thresholds. Shared event-loop and allocator stalls remain visible in maxima. Single-host runs with concurrent test activity do not establish hard real-time performance. The pressure harness uses synthetic v1 handlers and real transport, admission and publication code. Separate terminal fixtures exercise real broker adapters.

## Acceptance and audit handoff

| CLO | Evidence and limits |
| --- | --- |
| 02, 03 | Mounted-store, primary and sibling regressions, host-confirmed PTY and terminal-push child, one-sided and expired install checks. Sibling substitution is tested at the substrate. |
| 05, 06, 13, 14 | Three actual workbenches with synthetic runtimes, exact delivered keys, unchanged native logs, unapproved and revoked reads, isolated view scope. Further independent wire mutation and system-level credential/network tracing remain open. |
| 07, 08, 09 | Independent child holds a sample across revocation, then re-admits and rotates runtime. Registration retirement, host restart, mount replacement and injected clock tests complement it. Private dual-runtime fixtures also covered 14 process schedules, including revoke after receipt, view closure, remote notice, duplicate and obsolete replies, independent clock jumps and broker death. Exhaustive ordering and actual suspend remain unverified. |
| 10 | Initial unknown age, observed Pi transition, separate receipt/assembly and fresh sample semantics. Browser elapsed-time policy remains open. |
| 12 | Fixed buffers and bounded state, descriptor replacement, pressure measurements. Kernel buffers and sustained hostile-load behavior are unmeasured. |
| 15 | Four pairings with the archived merge on both runtimes, ticket mismatch and fallback fixtures, storage and adjacent regressions. Hosted results tracked on the PR. |
| 18 | Paired production transport exercise above. Installed-provider Stop remains separately gated. |

Reproduce with repository typecheck, lint, test inventory, build, package smoke, focused coordinator-live-observation, endo-live-attachment-ipc and codex-workbench-cli tests, and the pressure script on each runtime. Private raw logs and manifests are handed off separately. Prioritize independent publication-order schedules, runtime replacement, exact refusal handling and loaded controls. No acceptance claim for all nineteen gates, Claude live, E4 installed-runtime acceptance or 001D.
