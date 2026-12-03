# DEVELOP-CONTROL-PLANE-EVERYDAY: the workbench surface Studio consumes

* **Status:** published by DEVELOP-EVERYDAY-FIRST-001 (`feat/develop-everyday-first-001`) for the Studio supervisory thread. The served contract is recorded in §0 and §7. The other sections describe the proposed projection where marked.
* **Audience:** `studio-ui/` and the Studio supervisory experience. §0 says exactly what the runtime serves today; §1–§9 describe the surface as designed, and where the two differ §0 wins. Studio reads the separate authority and interruption routes (§0.3 and §7).
* **Unchanged:** the transport guards (Host exact, Origin exact and required on POST, Fetch Metadata, `application/json`, bounded body), the URL capability, the pairing code, the origin-scoped cookie rules, the record privacy rules, and the existing read routes.

Every field below is either **existing** (present before this change), **changed** (same name, wider or corrected meaning) or **new**. `status` is not additive (§0.3): its shape is gated exactly by `studio-ui/src/model/workbench-wire.ts`, so new information is served on its own route rather than added to it.

## 0. What the runtime serves today

### 0.1 Routes

Served: `GET status`, `POST pair`, `GET transcript`, `POST prompt/propose`, `POST prompt/discard`, `GET prompt/<id>`, `POST intervention/propose`, `GET intervention/<id>`, `POST intervention/discard`, `POST intervention/check`, `POST attempt/propose`, `POST session-control/revoke`, `GET workspace/…`, `GET project/…`, and **`GET authority`** on both brokers.

Both live brokers serve `POST pair/resume`, `GET interrupt/target`, `POST interrupt/request` and `GET interrupt/<id>`. The read-only Studio server does not serve these routes. A plain pairing is not retained across reload; an authority-bearing pairing sets the path-scoped HttpOnly browser-session cookie. `POST pair/resume {}` with that cookie and no grant header returns the **existing** pairing token to memory. It neither arms a code nor issues or extends session authority. An expired, exhausted or revoked authority stays ended; re-pairing replaces the prior pairing and invalidates its cookie.

Not yet served, and described below only as design: `status.live`, `status.approvals`, `status.offers.interrupt`, and the separate `POST session-control/grant`-style routes (no route issues, widens or extends an authority).

### 0.2 `GET authority` — the new information's own route

Schema `endo.workbench-authority.v0`. Body: `{ schemaVersion, launchId, harness, …view }`, where `view` is exactly §2's `mode` and `protection` plus §4's `authority`. It answers an unpaired, revoked or expired page too. `holder: false` with no ID or operations can mean the launch's authority is active for a different browser; an ended authority reports `state: "none"`. It does not answer `401`: a page asks what it holds, not only when it holds it. `armed` is `true` only for the controlling terminal itself and for the holder — a caller that holds nothing is never told a code is waiting.

### 0.3 What that means for Studio

`status` keeps **exactly** its pre-change shape, because the page's gate (`studio-ui/src/model/workbench-wire.ts`) reads it exactly and
refuses a body that carries one member more. Two consequences:

* `status.protection` does **not** carry `profile` — it is the observed boundary, as before, and the profile the operator *asked for* is on
  `GET authority`. A body with `profile` inside `status.protection` is refused whole by the page ("timed out waiting for …"), which is what
  `endo-studio-*-browser` tests catch.
* A view's `authorizedBy` stays `"terminal" | "session-grant"`: `session-grant` is the page's own word for "a standing session control
  covered this and nobody typed". The *record* of the same act says `confirmation: "session-authority"` with the authority's id, which is
  the precise form (ADR §7). Renaming the wire value would be a Studio change, not a runtime fact.

`status.sessionControl` still exists with its pre-change members, and it now describes a **bounded grant** that this change replaced. An
Everyday authority is not bounded, so that member says `state: "none"`, `grantId: null`, `expiresAtMs: null` while the page may hold a full
authority — its gate requires an active control to have an end and a send count (`sessionControlConsistent`), which an unbudgeted authority
does not have. Studio must therefore read `GET authority` for the mode, the protection profile and the authority state; a page that renders
`status.sessionControl` as the live authority will say "no control" while the page is sending without a phrase. The authority panel, attachment rail and review surface use it; the status wire shape is unchanged.

## 1. Routes

All routes are under `<origin>/<capability>/api/v0/workbench/…`, `GET` for reads and `POST` for commands. `x-endo-grant` carries the pairing token when the page holds one. A request with no grant gets `401 grant-required` on grant-gated routes. `status`, `authority` and initial `pair` accept an unpaired caller without disclosing private control scope; `pair/resume` authenticates with the cookie instead.

| Route | Kind | Purpose |
| :-- | :-- | :-- |
| `GET status` | read | everything in §2 to §6 |
| `POST pair { code }` | command | redeem a code shown on the terminal |
| `POST pair/resume {}` | authentication | resume an existing pairing with the corresponding HttpOnly cookie; otherwise `204` with no grant or cookie |
| `GET transcript?after=<seq>` | read | the live transcript, by watermark |
| `POST prompt/propose { message, nonce? }` | command | propose and release one prompt |
| `POST prompt/discard { proposalId }` | command | withdraw a prompt still awaiting approval |
| `GET prompt/<proposalId>` | read | that prompt's view |
| `POST intervention/propose { operation, message?, nonce? }` | command | propose a steer or queue |
| `GET interrupt/target` | read | exact active run and workbench target digest (§7) |
| `POST interrupt/request { targetTurnId, nonce }` | command | request a targeted interruption (§7) |
| `GET interrupt/<requestId>` | read | current receipt for that request, for the initiating pairing |
| `POST intervention/discard { proposalId }` | command | withdraw a steer or queue |
| `GET intervention/<proposalId>` | read | that intervention's view |
| `POST session-control/revoke {}` | command | **reduce only**: the holder gives its session authority up |
| `GET workspace/…`, `GET project/…` | read | tasks and project context (unchanged) |

The legacy `intervention/propose` with `operation: "stop"` still returns an intervention view and requires terminal approval; it cannot use standing authority to stop an unspecified run. Studio uses only the target-bound interruption route.

## 2. Effective interaction mode and protection status

```jsonc
{
  "mode": {
    "requested": "everyday",           // changed meaning: "everyday" | "strict" only. "protected" is now a protection profile
    "effective": "everyday",           // what governs the NEXT request
    "reason": null                     // never null when effective differs from requested, or when effective is strict under an everyday launch
  },
  // `status.protection` carries the four members below and NOT `profile`: the page's gate reads this body exactly. The profile the
  // operator asked for is `GET authority`'s `protection.profile` ("none" | "workspace" | "restricted").
  "protection": {
    "state": "not-enforced",           // existing: "enforced" | "not-enforced" | "unknown"
    "level": "none",                   // existing: "none" | "workspace" | "restricted" — what was OBSERVED
    "mechanism": null,                 // existing: the boundary's own versioned name, or null
    "limitations": ["No execution boundary is configured for this launch."]  // existing
  }
}
```

The two are independent, and Studio should render them independently:

* `mode` is about **authority to send**. In a page response, `effective` is `everyday` when that page holds a standing authority covering one or more send operations; `authority.operations` says exactly which. Otherwise it is `strict` and `reason` says why. Interrupt-only authority does not change how sends are approved. Under a launch that asked for Strict, `requested` is `strict` from the start and `reason` is `null`. The controlling terminal separately reports the mode the launch can offer, so an Everyday launch can invite pairing before any page holds authority.
* `protection` is about **what bounds the agent**. `state: "enforced"` is a claim a provider made from inside the boundary; `not-enforced` and `unknown` are the honest states and are never rendered as protection. A launch with `profile: "none"` says `"No execution boundary is configured for this launch."` — ordinary local development, stated plainly.

`mode.effective: "strict"` under `requested: "everyday"` is **not** a fallback that hides anything: it is the state before the operator's first authorising act, and it is said out loud. Studio should render it as "no session authority yet", not as a mode change.

## 3. Attachment live state and active-turn identity

```jsonc
{
  "launchId": "3f2a…",               // 16 hex, this broker's
  "harness": "pi",                    // "pi" | "codex"
  "attachment": "codex.trial",        // the attachment this broker owns
  "session": "endo.session.pi.…",     // the connected runtime session, or null
  "connection": "connected",          // existing: "connected" | "disconnected"
  "run": "active",                    // existing legacy enum: "active" | "idle" | "unknown"

  "live": {                           // new
    "state": "running",               // "running" | "idle" | "waiting-approval" | "interrupted" | "disconnected" | "uncertain"
    "since": "2026-12-01T12:30:00.000Z",
    "activeTurn": {                   // null when nothing is open
      "id": "01a211a4-1b32-7280-a170-99fe5f79b6c1",   // Codex turn id, or null for Pi
      "basis": "runtime-turn",        // "runtime-turn" (the runtime named it) | "broker-run" (the broker observed the run; Pi)
      "startedAt": "2026-12-01T12:29:41.000Z"
    },
    "lastRun": { "ending": "aborted", "endedAt": "2026-12-01T12:31:02.000Z" }   // or null
  }
}
```

Rules Studio can rely on:

* `live.state: "waiting-approval"` means a request is pending and the operator's decision is expected somewhere — `authority` says where (§4).
* `live.state: "interrupted"` is set only when the native terminal state for the interrupted target was **observed**; it is the same fact as `confirmed-interrupted` in §7. A run whose interruption was only accepted is `running` until the runtime settles.
* `live.state: "uncertain"` means the broker wrote a request and did not see the reply. Never render it as success or as failure.
* `live.activeTurn.id` is stable for the whole turn and is the value `interrupt/request` must send to be exact. An observed run with no native target can be displayed, but offers no exact interruption.
* `live` is present for unpaired pages too: it is connectivity and lifecycle state, never content.

## 4. Session authority

```jsonc
{
  "authority": {                       // new name; `sessionControl` is kept as an alias with the same members for one release
    "state": "active",                 // "active" | "none"
    "holder": true,                    // this request's client holds it (the browser, not the tab)
    "armed": false,                    // a control-carrying pairing code is waiting on the terminal, for a paired page only
    "authorityId": "endo.evidence.workbench-session-authority-…",  // null unless holder
    "operations": ["prompt","steer","queue","interrupt"],          // [] unless holder
    "basis": "trusted-local-operator", // how it was established. Never a page-supplied value
    "grantedAtMs": 1764591600000,
    "endsAtMs": null,                  // null = no configured budget
    "sendsLeft": null,                 // null = no configured budget
    "workspaceRoot": "/home/…",        // null unless holder
    "ended": null                      // one closed reason when there is none now: "revoked-on-terminal" | "revoked-by-page" | "re-paired" | "session-changed" | "runner-changed" | "workspace-changed" | "policy-changed" | "protection-lost" | "budget-spent" | "expired" | "closing"
  }
}
```

* `holder: true` survives a page reload and a second tab in the same browser. It does not survive a new pairing from another browser (`re-paired`), a runner replacement, a workspace change or an explicit revoke.
* `endsAtMs` / `sendsLeft` are `null` in the ordinary case: an authority with no configured budget ends only on the events in `ended`. Studio must not render a countdown when they are `null`.
* Only the holder is told `authorityId`, `operations` and `workspaceRoot`. An unpaired or non-holding client gets the state and nothing else.

## 5. Pending approvals, and staged-then-released

Two shapes, one for what may be proposed and one for what is pending.

```jsonc
{
  "offers": {                          // existing shape, extended
    "prompt":  { "offered": true,  "reason": null },
    "attempt": { "offered": false, "reason": "…" },
    "steer":   { "offered": false, "reason": "No run is open. …" },
    "queue":   { "offered": false, "reason": "…" },
    "interrupt": { "offered": true, "reason": null }   // new; `stop` is kept as an alias
  },

  "approvals": [                       // new: one list, every pending request, whatever its kind
    {
      "approvalId": "endo.evidence.workbench-prompt-…",  // or a Codex native requestId
      "kind": "prompt",                // "prompt" | "attempt" | "steer" | "queue" | "interrupt" | "native-approval"
      "authority": "terminal",         // where the decision is taken: "terminal" (the operator must type there) or "session-authority" (nobody needs to)
      "state": "pending",              // "pending" | "dispatching" | "sent" | "unknown"
      "scope": {                       // exactly what the decision covers
        "session": "endo.session.pi.…",
        "attachment": "pi.workbench",
        "target": "…",                 // the broker target digest (§3 of the wire): a change of session, attachment or runner changes it
        "turnId": null                 // the turn a steer or interrupt is bound to, when the runtime has one
      },
      "requestedAtMs": 1764591600000,
      "expiresAtMs": 1764591900000,
      "content": {                     // what the operator is being asked about — never the text
        "bytes": 812,
        "digestPrefix": "9c1e…",       // 16 hex: what the terminal phrase carries
        "preview": "Add a --json flag to …",   // bounded, sanitised, 160 chars; Codex-only members below when kind is native-approval
        "native": null
      },
      "decisions": ["withdraw"]        // what a page may do about it. `approve` is never listed: approval happens on the terminal
    }
  ]
}
```

**Staged, then released.** There is no runtime state between "the operator is drafting" and "the runtime may dispatch", and this document does not pretend otherwise:

1. **Staging is page-local.** Studio holds the draft (text, target, mode) in its own state. The runtime never sees a draft, so it can never dispatch one.
2. **Release is `prompt/propose`** (or `intervention/propose`, or `interrupt/request`). That single call is the release: it records the proposal, checks the pinned session/attachment/runner and the supplied exact run for interruption, and either authorises it from the session authority or asks the terminal.
3. **Withdrawal is `prompt/discard`** while the state is `pending`. A request the operator already approved on the terminal cannot be withdrawn (`409 not-withdrawable`) — the broker does not undo a decision it has already acted on.

So a Studio build that shows a staged prompt in a review pane and only calls `prompt/propose` when the operator submits it is exactly right: the staged intent is the page's, the release is the one command, and there is no path by which a staged intent becomes an automatic dispatch.

## 6. What an approval does, per mode

| `authority` | What happens after `prompt/propose` |
| :-- | :-- |
| `session-authority` | authorised immediately from the standing authority; recorded as `confirmation: "session-authority"` with the authority's id; dispatched; the view moves `pending` → `dispatching` → `sent` → `accepted` without operator action |
| `terminal` | the request waits for the operator on the controlling terminal; the terminal shows the exact content and the phrase; the page may only `discard`. Nothing is dispatched until the operator types |

A request the authority does not cover (an attempt's brief; a message whose text is one of the terminal's own commands such as `revoke`) always takes the `terminal` path, whatever the mode.

## 7. Targeted interruption

`GET interrupt/target` returns exactly `{ schemaVersion: "endo.workbench-interrupt-target.v0", target, targetTurnId }`. `target` is the current workbench identity digest and must agree with the status this page is controlling. `targetTurnId` is the native Codex turn ID or the Pi guard's own opaque run epoch, or null without an exact target. Studio disables Stop without an exact observed ID. It never substitutes a target fetched at click time.

`POST interrupt/request { targetTurnId, nonce }` requires a non-empty ID of at most 256 characters and a 16–64 character nonce drawn from `[A-Za-z0-9_-]`. It carries the `X-Endo-Target` digest like other browser commands. The broker compares the named run at admission; the runner adapter checks before dispatch. A mismatch cannot select a successor. The same nonce within the bounded receipt window returns the same act under the same pairing. Pending, acknowledged and uncertain stops coalesce while their exact run is still active. No UI code retries a stop POST. `GET interrupt/<requestId>` reads the live receipt under the initiating pairing without dispatching anything.

The interruption receipt uses `endo.workbench-authority.v0` and names `requestId`, `targetTurnId`, `state`, `reason`, `authorizedBy` (the historical wire value `session-grant`), and `runEnded`. The idle answer has no IDs and omits the last two fields. The status and authority schemas did not change.

| State | What was observed |
| :-- | :-- |
| `pending` (202) | The request has an identity but no conclusive reply yet. |
| `accepted` | The harness acknowledged the request. A later normal end stays normal. |
| `confirmed-interrupted` | The exact authorized run was observed to end interrupted. This is an observation, not a causal attribution. |
| `refused` | A gate or the native runtime refused the request. |
| `unknown` | No conclusive reply was received; do not retry automatically. `no-run` means no run was open; `target-unavailable` means Pi reported work but no stable guard target could be read. Both forms have no request ID and send nothing. |

An invalid shape returns `400 bad-request`, an unauthenticated request `401 grant-required`, a different broker target `409 stale-target`, another active run `409 stale-turn`, and absent interruption authority `409 needs-terminal`. A revoked or changed authority at dispatch does not fall back to an approval question. The Codex POST may wait up to two seconds for the live decision; that wait does not convert an unfinished decision into refusal.

In Codex 0.171.0, `turn/interrupt` addresses `{ threadId, turnId }` and returns an empty object on acknowledgement. Terminal confirmation comes from `turn/completed` with the same thread and turn and status `interrupted`. The receipt also compares the Endophasia instance and session.

Pi 1.7.0's native RPC `abort` is unscoped. A local workbench instead loads a pinned, Endophasia-owned extension with no command or tool registration. It opens one private, numbered RPC dialog before publishing an active run. The Endophasia child connection consumes these markers, not the transcript or Studio. When the named dialog is answered, the extension compares its captured epoch and active run synchronously, then calls `ctx.abort()` without yielding. Settlement, a new run, and session switch/shutdown invalidate the old dialog; an old reply cannot abort a successor. The abort acknowledgement from the extension is not termination evidence; Pi's own settlement is still required. Missing bridge support, lack of an exact epoch, and ambiguous delivery never fall back to the unscoped RPC. The explicitly untargeted legacy terminal-approved route remains separate; Studio never invokes it for Stop. The attested isolated lane does not load extensions and this change does not widen that policy.

No installed-provider claim follows from a loopback fixture. Native approvals remain separate; an interruption does not approve them.

## 8. Interruption under Strict

Strict keeps per-action terminal approval for **sending new work**. Interruption is a different act, and it is scoped separately:

* A Strict launch has no session authority unless the operator creates one with the `control` terminal command.
* If one exists and covers `interrupt`, interruption is authorised by it: one operator action, no terminal round trip, even under Strict.
* If none exists, `interrupt/request` returns `409 needs-terminal` for a paired client, and the terminal remains the only path. This is the documented boundary, not a silent removal of it: a page cannot interrupt a Strict session that the operator never authorised it to interrupt.

## 9. State Studio should never have to guess

* **Which session is viewed vs which is controlled.** `status` describes exactly one attachment, and every command names its own target. `target` (a digest of launch, attachment, session and runner) is echoed in `status.target` and required by `x-endo-target` on POSTs: a control that belongs to a viewed Observe stream simply fails with `409 stale-target` rather than acting on it.
* **Whether a control is real.** Each `offers.<operation>.offered` is the runtime's own answer, and `reason` is a fixed sentence the runtime stands behind. A disabled control with a reason is a mechanism; an enabled control with no route is a lie.
* **Whether an approval crossed attachments.** The current review surface reads `status.command`, `status.interventions` and `status.codex.pendingNativeApprovals` from the one controlling broker. The proposed `status.approvals` member is not served. There is no route that approves or authorises anything for another attachment.

## 10. Compatibility notes

| Change | Effect on an existing Studio build |
| :-- | :-- |
| `mode.requested` no longer takes `"protected"` | A page that rendered `protected` should read `protection.profile === "restricted"` instead. A launch with `--mode protected` still exists and still refuses to start; it reports `mode.requested: "everyday"`, `protection.profile: "restricted"` |
| `sessionControl` still present | A legacy bounded-grant view, not an alias for active Everyday authority |
| `offers.stop` still present | A legacy capability offer; Studio also requires holder authority and an exact active run |
| `intervention/propose {operation:"stop"}` still accepted | Returns the legacy intervention view and takes the terminal path |
| `GET authority`, `POST interrupt/request` | New routes: nothing a Studio build already calls changes behaviour. `authority.basis` and `protection.profile` are served only there (not in `status`, whose gate reads it exactly), and `status.sessionControl` no longer reports an ordinary authority (§0.3), so a build that rendered it as one must read `GET authority` instead |
| `status.live`, `status.approvals`, `status.offers.interrupt` | Designed (§2, §5) but **not served**: `status` is exact-shape gated, so serving them would require a separate versioned change |
