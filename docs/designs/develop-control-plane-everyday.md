# DEVELOP-CONTROL-PLANE-EVERYDAY: the workbench surface Studio consumes

* **Status:** published by DEVELOP-EVERYDAY-FIRST-001 (`feat/develop-everyday-first-001`) for the Studio supervisory thread. This document is the contract; where it and the code disagree, the code is the bug.
* **Audience:** `studio-ui/` and the Studio supervisory experience. §0 says exactly what the runtime serves today; §1–§9 describe the surface as designed, and where the two differ §0 wins. Studio does need one change to render an Everyday launch truthfully (§0.3).
* **Unchanged:** the transport guards (Host exact, Origin exact and required on POST, Fetch Metadata, `application/json`, bounded body), the URL capability, the pairing code, the origin-scoped cookie rules, the record privacy rules, and the existing read routes.

Every field below is either **existing** (present before this change), **changed** (same name, wider or corrected meaning) or **new**. `status` is not additive (§0.3): its shape is gated exactly by `studio-ui/src/model/workbench-wire.ts`, so new information is served on its own route rather than added to it.

## 0. What the runtime serves today

### 0.1 Routes

Served: `GET status`, `POST pair`, `GET transcript`, `POST prompt/propose`, `POST prompt/discard`, `GET prompt/<id>`, `POST intervention/propose`, `GET intervention/<id>`, `POST intervention/discard`, `POST intervention/check`, `POST attempt/propose`, `POST session-control/revoke`, `GET workspace/…`, `GET project/…`, and **`GET authority`** on both brokers.

`POST interrupt/request` is served by both brokers (§7). `POST interrupt/<id>` (read) is `GET interrupt/<id>`.

Not yet served, and described below only as design: `status.live`, `status.approvals`, `status.offers.interrupt`, and the separate `POST session-control/grant`-style routes (no route issues, widens or extends an authority).

### 0.2 `GET authority` — the new information's own route

Schema `endo.workbench-authority.v0`. Body: `{ schemaVersion, launchId, harness, …view }`, where `view` is exactly §2's `mode` and `protection` plus §4's `authority`. It answers an unpaired, revoked or expired page too, and then reports what that page holds (`state: "none"`, `holder: false`) rather than `401`: a page asks what it holds, not only when it holds it. `armed` is `true` only for the controlling terminal itself and for the holder — a caller that holds nothing is never told a code is waiting.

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
`status.sessionControl` as the live authority will say "no control" while the page is sending without a phrase. That is the one Studio change
this runtime asks for, and only the authority panel needs it: the rest of the page keeps working unchanged.

## 1. Routes

All routes are under `<origin>/<capability>/workbench/v0/…`, `GET` for reads and `POST` for commands. `x-endo-grant` carries the pairing token when the page holds one. A request with no grant gets `401 grant-required` for everything below except `status`, which answers for an unpaired page with the grant-scoped members withheld.

| Route | Kind | Purpose |
| :-- | :-- | :-- |
| `GET status` | read | everything in §2 to §6 |
| `POST pair { code }` | command | redeem a code shown on the terminal |
| `GET transcript?after=<seq>` | read | the live transcript, by watermark |
| `POST prompt/propose { message, nonce? }` | command | propose and release one prompt |
| `POST prompt/discard { proposalId }` | command | withdraw a prompt still awaiting approval |
| `GET prompt/<proposalId>` | read | that prompt's view |
| `POST intervention/propose { operation, message?, nonce? }` | command | propose a steer or queue |
| `POST interrupt/request { targetTurnId?, nonce? }` | command | **new**: request a targeted interruption (§7) |
| `POST intervention/discard { proposalId }` | command | withdraw a steer or queue |
| `GET intervention/<proposalId>` | read | that intervention's view |
| `POST session-control/revoke {}` | command | **reduce only**: the holder gives its session authority up |
| `GET workspace/…`, `GET project/…` | read | tasks and project context (unchanged) |

An `intervention/propose` with `operation: "stop"` is still accepted as a **deprecated alias** for `interrupt/request`; it routes to the same machinery and returns the interrupt view. New work should use `interrupt/request`.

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

* `mode` is about **authority to send**. `effective` is `everyday` exactly when a standing session authority covers the ordinary operations; otherwise it is `strict` and `reason` says why, in a fixed sentence (for example `"No session authority is held; each prompt, steer, queue and interrupt is approved on the terminal."`). Under a launch that asked for Strict, `requested` is `strict` from the start and `reason` is `null`.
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
* `live.activeTurn.id` is stable for the whole turn and is the value `interrupt/request` must send to be exact. For Pi the id is `null` and `basis` is `broker-run`; the interrupt then targets the broker's observed run, and the request carries no `targetTurnId`.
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
2. **Release is `prompt/propose`** (or `intervention/propose`, or `interrupt/request`). That single call is the release: it records the proposal, binds it to the session, attachment, runner and turn as they are *now*, and either authorises it from the session authority or asks the terminal.
3. **Withdrawal is `prompt/discard`** while the state is `pending`. A request the operator already approved on the terminal cannot be withdrawn (`409 not-withdrawable`) — the broker does not undo a decision it has already acted on.

So a Studio build that shows a staged prompt in a review pane and only calls `prompt/propose` when the operator submits it is exactly right: the staged intent is the page's, the release is the one command, and there is no path by which a staged intent becomes an automatic dispatch.

## 6. What an approval does, per mode

| `authority` | What happens after `prompt/propose` |
| :-- | :-- |
| `session-authority` | authorised immediately from the standing authority; recorded as `confirmation: "session-authority"` with the authority's id; dispatched; the view moves `pending` → `dispatching` → `sent` → `accepted` without operator action |
| `terminal` | the request waits for the operator on the controlling terminal; the terminal shows the exact content and the phrase; the page may only `discard`. Nothing is dispatched until the operator types |

A request the authority does not cover (an attempt's brief; a message whose text is one of the terminal's own commands such as `revoke`) always takes the `terminal` path, whatever the mode.

## 7. Targeted interruption

`POST interrupt/request`

```jsonc
// request
{ "targetTurnId": "endo.event.…", "nonce": "act-7f3c1a…" }
// targetTurnId is the run the caller means to stop, as §0.2's status served it: for Codex the session's own active turn id, for Pi the
// broker's observed run id (`session.runStartId`). Omit it to interrupt the run that is open when the request is read. nonce is 16–64
// [A-Za-z0-9_-]: replayed, it returns the interrupt it already made and makes no second one.

// 202 response — the interrupt's own view; `GET interrupt/<requestId>` returns the same, current
{
  "schemaVersion": "endo.workbench-authority.v0",
  "requestId": "endo.evidence.intervention.proposal.…",  // null when there was nothing to interrupt
  "targetTurnId": "endo.event.…",                       // the run this request names; null when none was open
  "state": "accepted",              // "accepted" | "refused" | "unknown" | "confirmed-interrupted"
  "reason": null,                   // the closed reason, when there is one
  "authorizedBy": "session-authority", // "session-authority" when the standing authority covered it; null otherwise
  "runEnded": null                  // how that run ended, once it has: "aborted" is what confirms the interruption
}
```

Outcomes, and how they are established:

| `state` | Established by | Studio should show |
| :-- | :-- | :-- |
| `accepted` | the runtime took the request (the STOP's own accepted disposition) | "stop requested" — not "stopped" |
| `confirmed-interrupted` | the run itself was observed to end as `aborted` afterwards — the same run, by id | "interrupted" |
| `unknown` | `reason: "no-run"`: nothing was open to interrupt, and nothing was recorded | "nothing to interrupt" — never retried automatically |
| `refused` | `reason` is one of `supersedes-pending`, `superseded-by-stop`, `run-gone`, `not-authorized`, … (the intervention chain's own closed reasons) | "not interrupted" + the reason |

Refusal answers, as status codes:

* `409 stale-turn` — the `targetTurnId` named is not the run open now. The interrupt cannot touch its successor: re-read the target before
  retrying.
* `409 needs-terminal` — no session authority covers `interrupt` for this page (a Strict launch with a plain code, or no code at all). Nothing
  was dispatched; the operator's own STOP on the attached terminal (`intervention/propose { operation: "stop" }`) is the only other way in.
* `400 bad-request` — an unknown member, or a nonce or target outside its shape. Nothing is read out of a request that carries more than it may.

One interrupt per act is in flight; the same nonce returns the one already made, and an interruption covered by the session authority asks
the terminal nothing.

Both brokers honour this route, and the page can rely on the same facts from either:

* **Pi** takes the broker's observed run as the target (`session.runStartId`) and dispatches the STOP through the same desk the terminal's own
  stop goes through; confirmation is that run ending `aborted`.
* **Codex** takes the session's own `activeTurnId` and dispatches `turn/interrupt` for exactly that turn; confirmation is `turn/interrupted`
  or `turn/completed` reported for that same turn. The decision is taken on the controller's approval queue, so the POST waits a bounded
  moment for it (up to 2 s) rather than replying with the state before a decision was taken: a page that gets `accepted` gets it because the
  authority authorised the dispatch, not because time had not passed yet.
* `GET interrupt/<id>` is read **live** from the same ledger, so a page can ask again after the turn ends and see `confirmed-interrupted`
  without re-requesting anything.

A request that is still waiting on the terminal is reported `refused` with `reason: "needs-terminal"`: from the page's side nothing was
dispatched and the operator must act at the terminal, which is the honest answer even while the question is open there.

## 8. Interruption under Strict

Strict keeps per-action terminal approval for **sending new work**. Interruption is a different act, and it is scoped separately:

* A Strict launch has no session authority unless the operator creates one with the `control` terminal command.
* If one exists and covers `interrupt`, interruption is authorised by it: one operator action, no terminal round trip, even under Strict.
* If none exists, `interrupt/request` returns `403 authorization-required` (or 202 with `state: "refused"`, reason `authorization-required`, when it is raised after acceptance — see the wire tests), and the terminal remains the only path. This is the documented boundary, not a silent removal of it: a page cannot interrupt a Strict session that the operator never authorised it to interrupt.

## 9. State Studio should never have to guess

* **Which session is viewed vs which is controlled.** `status` describes exactly one attachment, and every command names its own target. `target` (a digest of launch, attachment, session and runner) is echoed in `status.target` and required by `x-endo-target` on POSTs: a control that belongs to a viewed Observe stream simply fails with `409 stale-target` rather than acting on it.
* **Whether a control is real.** Each `offers.<operation>.offered` is the runtime's own answer, and `reason` is a fixed sentence the runtime stands behind. A disabled control with a reason is a mechanism; an enabled control with no route is a lie.
* **Whether an approval crossed attachments.** `approvals[].scope` names the session and attachment, and approval never travels: there is no route that approves, or authorises, anything for another attachment.

## 10. Compatibility notes

| Change | Effect on an existing Studio build |
| :-- | :-- |
| `mode.requested` no longer takes `"protected"` | A page that rendered `protected` should read `protection.profile === "restricted"` instead. A launch with `--mode protected` still exists and still refuses to start; it reports `mode.requested: "everyday"`, `protection.profile: "restricted"` |
| `sessionControl` still present | Kept as an alias of `authority` for one release |
| `offers.stop` still present | Kept as an alias of `offers.interrupt` |
| `intervention/propose {operation:"stop"}` still accepted | Returns the interrupt view; deprecated |
| `GET authority`, `POST interrupt/request` | New routes: nothing a Studio build already calls changes behaviour. `authority.basis` and `protection.profile` are served only there (not in `status`, whose gate reads it exactly), and `status.sessionControl` no longer reports an ordinary authority (§0.3), so a build that rendered it as one must read `GET authority` instead |
| `status.live`, `status.approvals`, `status.offers.interrupt` | Designed (§2, §5) but **not served**: `status` is exact-shape gated, so they land with the Studio change that consumes them |
