# Everyday installed-harness acceptance is gated

**Preparation only. No provider calls are approved by this document.** The prior E4 and C4 results remain FAIL. Do not reuse their stores, prompts, endpoints, or evidence as a new result. The one-window two-live-attachment path is not implemented, so it is not part of the sequential procedure.

## Prepare before asking

Pin the reviewed runtime and Studio SHAs; build the combined head with `npm ci && npm run build`. Confirm `codex --version`, the installed Pi version, and both resolved binaries without altering them. Keep installed protocol evidence separate: `codex app-server generate-ts --out <private-scratch>` needs no inference; for 0.173.0, `TurnInterruptParams` is `{threadId, turnId}`, its return is empty, and native interruption requires a matching `turn/completed` with `status: "interrupted"`.

Create a private 0700 lab root, two disposable worktrees at the pinned revision, separate stores and harness homes. The operator chooses the providers, model identifiers, safe permission profile and any required private scratch authentication. Do not import saved sessions, write credentials to the repo, change global config, touch an operator service, or start a model server. Before authorising, validate scratch paths, executable locations and whether the harnesses can use independent private homes with their existing provider settings.

Rehearse first using deterministic fixtures. On the actual screen record one pairing, send, hold/release, finding a native approval, exact interruption receipt, refresh, page and terminal revoke, and close. Record action count, terminal actions, context switches, review height/viewport and time from appearance to finding the right control; an automated Chromium assertion is not a human timing sample. Verify that an old control does not target a replacement.

Run these zero-inference checks in a scratch HOME, without real provider credentials. Set `PI` to an installed Pi 1.7.0 and use a real Chromium:

```sh
ENDO_ACCEPT_PI_GUARD="$PI" ENDO_REQUIRE_BROWSER=1 npm run test:package
npx --no-install vitest run tests/codex-workbench-broker.test.ts tests/codex-workbench-cli.test.ts
ENDO_PI_EXECUTABLE="$PI" npx --no-install vitest run tests/pi-real-runtime.test.ts
ENDO_PI_EXECUTABLE="$PI" ENDO_REQUIRE_BROWSER=1 npx --no-install vitest run \
  tests/develop-ux-002-browser.test.ts tests/endo-studio-codex-workbench-browser.test.ts
```

Fail the rehearsal if any required case skips. In the packaged run, find the log for the loaded JavaScript guard and the three no-terminal refusals (direct Codex, routed Codex, and Pi). The Codex fixture must show a durable `workbench.session-control-granted` before any `authorityId` references, then `workbench.session-control-ended` with the same public ID, end reason and send count. An injected grant write failure must leave no standing authority or retention. The browser must show Codex's actual scope without queue and show terminal approval again after relinquishing. For Pi, require the installed suite to pass all three cases, including Stop during synthetic HTTP 429 backoff. Acknowledgement alone does not count: compare its exact live receipt with the canonical `agent.settled { aborted: true }` and `lifecycle.run-aborted { stopRequested: true }`, with `lifecycle.stop-requested` and `lifecycle.stop-accepted` recorded separately. A receipt of `accepted` alongside `run-failed` fails this gate.

## Sequential operator procedure, after separate approval

Run in direct controlling terminals, one owned harness at a time. Use the reviewed build of `endo` and the authorized scratch configuration. Command templates (placeholders are required, not defaults to production):

```sh
PI_CODING_AGENT_DIR="$LAB/pi-home" "$ENDO" develop --root "$LAB/pi-store" \
  --cwd "$LAB/pi-work" --pi "$PI" --provider "$PI_PROVIDER" --model "$PI_MODEL" --protection none
CODEX_HOME="$LAB/codex-home" "$ENDO" codex session --workbench --root "$LAB/codex-store" \
  --cwd "$LAB/codex-work" --executable "$CODEX" --model "$CODEX_MODEL" --sandbox read-only --ephemeral --protection none
```

1. Confirm the actual mode, attachment, model and protection. Pair once from the controlling terminal; send two small, distinct read-only fixture prompts. Hold the second and verify nothing dispatches until Release. Where the harness admits it, send one steer and one queue against observed work. Codex's Pi-style queue is unsupported and must be labelled so; don't substitute another action. A refusal is a result, not a reason to widen native permissions.
2. Observe any native approval from the approved harmless fixture command in Studio, then decide only in that harness's terminal. Do not change approval policy on the fly. For a genuinely active bounded task, record the displayed target and press Stop once; record request, acknowledgement and matching native terminal state separately. For Pi this requires the ordinary local Pi 1.7.0 launch with its owned guard ready. If no exact target is available, record not demonstrated; never substitute an unscoped abort or retry a submitted Stop.
3. Reload, verify the existing holder and budget without pairing again, revoke on the page and reload once more. The authority stays ended. Close the owned processes through the attached terminals. On a fresh Strict launch, verify that new work waits for a terminal phrase and the separately armed authority only covers guarded interruption. Check teardown of experiment-owned listeners/processes and verify the committed stream prefixes. Record only sanitised fields, hashes and timings; keep URLs, cookies, keys, raw transcripts and worktree paths private.

If the operator chooses a ceiling for a launch, add `--authority-lifetime 30m`, `--authority-max-sends 5`, or both to either command, replacing the example values as authorized. Check the values on the terminal's pairing scope and in the paired authority view; after the budget ends, the next ordinary send must wait for terminal approval rather than silently renewing.

Planned ceiling for this sequential pass: one live harness at a time, two Everyday launches and one Strict launch, two Everyday prompts per harness plus one Strict prompt, at most one steer and queue per supported harness, and at most one deliberate stop per launch. Use a separately agreed 15-minute operator window; cap fixture processes and private recording disk to an agreed limit before opening it. Actual tokens, latency, provider spend, RAM and VRAM are unmeasured; the authorisation must name provider/model and token or spend ceilings (including any permitted native retries). Do not start a local GPU worker as part of this plan. If a provider cannot be bounded and preflighted without changes to the operator's infrastructure, leave that leg NOT RUN.

**Exact authorization reply for a sequential run (fill every placeholder):** `I authorize DEVELOP-EVERYDAY-COMPLETION-001 sequential installed inference on <combined SHA>, using <Pi provider/model> and <Codex provider/model>, with <token/spend limits and retry policy> for one 15-minute disposable run. This does not authorize C4.`

## Separate C4 gate

Do not run a manual repeat or open Phase D. The research branch's `C4.md` and scorer require a separate mission and their frozen criteria. First meet the two-live-attachment synthetic gate in [the Studio design](designs/develop-studio-multi-attachment.md). A future authorised C4 attempt uses a fresh root and witness on one monotonic clock with one active exact Codex target, one independent Pi sibling, and no automatic redispatch. Score a verified exact STOP, matching native interrupted end, attributable sibling work whose conservative witness interval is **after** confirmation, and separate clean settlement and teardown. A normal end or overlapping evidence intervals do not pass. Keep the existing 450 s cap and Strict approval bounds (60/60/15 s) unless a new mission explicitly re-registers its own criteria. Neither the sequential authorization line nor any synthetic outcome opens that gate.
