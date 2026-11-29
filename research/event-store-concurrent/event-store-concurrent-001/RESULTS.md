# E4 writer and reader adoption

The storage tests exercise the format barrier, per-attachment exclusion, bounded discovery and commitment verification on isolated local roots. Process tests with fake Pi and Codex hold separate streams concurrently, verify the combined inventory, and refuse a second writer to the same attachment. Fake Pi also migrates and reopens twice, resumes its own cursor despite a sibling using the same session ID, and leaves the sealed legacy bytes unchanged. The capture and registry tests cover different lock scopes: the capture writer is root-wide, while short registry writes for one attachment serialize duplicate detection.

All 50 cases in the C31 preload matrix passed on Arch Linux. It records filesystem mutations for Pi attach and identify; Codex check, terminal session and workbench; ingest; DSH; cassette fixture materialisation; capture; and project add. It distinguishes absent, legacy-only, legacy-uninitialised, mixed and barrier-broken roots. The Codex PTYs stop at an intentionally failed offline policy check after admission. Format-refusal checks demand no writes, not merely the absence of a new event log. The matrix does not execute every flag combination.

DEVELOP refuses to infer sequential execution from independent stream positions. Coordinator v1 exposes per-stream standing and an uncertain or unavailable count when the basis cannot support an exact total. Studio uses a stream key and a prefix-bound cursor; selection is read-only and cannot retarget the attached host's workbench. No view exposes a merged timeline.

## Synthetic read measurement

Arch Linux, Node 26.13.1, one committed E4 stream and one registry. Each route had a fresh server, warm OS cache, and 10 warm requests after its first request. Read-budget throttling was disabled; the other checks were enabled. Timings are milliseconds, shown as first request / warm median / warm maximum.

| Events | Event log | Snapshot | Timeline (100 rows) |
| ---: | ---: | ---: | ---: |
| 100 | 0.04 MB | 71.2 / 14.5 / 21.5 | 35.8 / 13.4 / 18.0 |
| 500 | 0.18 MB | 76.8 / 37.0 / 59.1 | 57.4 / 29.2 / 38.5 |

Reproduce with `node scripts/bench-cockpit-http.ts --work <new-scratch-directory> --sizes 100,500 --repeat 10`. These figures describe this synthetic read path, not write throughput, multi-stream load or durability. Keep bounded reads for this tranche: selection and refresh in Observe, existing polling in live views. SSE changes the notification transport, not the need to verify durable evidence on reconnect or reload.

Installed Pi and Codex, real-model inference, and operational acceptance were not exercised by these results. Keep the sequential installed-provider run as step zero of the separate concurrent acceptance.
