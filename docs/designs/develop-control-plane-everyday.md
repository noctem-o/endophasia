# DEVELOP-CONTROL-PLANE-EVERYDAY: the workbench surface Studio consumes

* **Status:** published by DEVELOP-EVERYDAY-FIRST-001 (`feat/develop-everyday-first-001`) for the Studio supervisory thread. This document is the contract; where it and the code disagree, the code is the bug.
* **Audience:** `studio-ui/` and the Studio supervisory experience. Everything here is read-only description of a runtime surface that already exists or that this change adds — no Studio change is required to make it true.
* **Unchanged:** the transport guards (Host exact, Origin exact and required on POST, Fetch Metadata, `application/json`, bounded body), the URL capability, the pairing code, the origin-scoped cookie rules, the record privacy rules, and the existing read routes.

Every field below is either **existing** (present before this change), **changed** (same name, wider or corrected meaning) or **new**. Fields are additive: a Studio build that ignores the new ones keeps working with the old ones.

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
  "protection": {
    "profile": "none",                 // new: "none" | "workspace" | "restricted" — what the operator asked for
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
{ "targetTurnId": "01a211a4-1b32-7280-a170-99fe5f79b6c1", "nonce": "act-7f3c1a…" }
// required when live.activeTurn.basis === "runtime-turn"; omit for "broker-run"; nonce is 16–64 [A-Za-z0-9._-]

// 202 response — the interrupt's own view
{
  "requestId": "endo.evidence.interrupt-…",
  "state": "accepted",              // "accepted" | "refused" | "unknown" | "confirmed-interrupted"
  "target": {
    "session": "endo.session.pi.…",
    "attachment": "pi.workbench",
    "launchId": "3f2a…",
    "runnerInstanceId": "e0cc8fea1c25cdcc",
    "turnId": null,                 // the runtime's turn id, when it has one
    "runStartId": "endo.event.…"    // the broker's observed run, for Pi
  },
  "requestedAtMs": 1764591600000,
  "acceptedAtMs": 1764591600042,    // null until the runtime acknowledged
  "confirmedAtMs": null,            // set only when the native terminal state was observed
  "disposition": "interrupt-accepted",   // the runtime's own word, when it gave one
  "refused": null                   // { code, detail } when state is "refused"
}
```

Outcomes, and how they are established:

| `state` | Established by | Studio should show |
| :-- | :-- | :-- |
| `accepted` | the native acknowledgement (`turn/interrupt` response; Pi's stop disposition) | "stop requested" — not "stopped" |
| `confirmed-interrupted` | the runtime's own terminal state for the **same target**: Codex `turn/completed` with `interrupted`, Pi's run ending `aborted` | "interrupted" |
| `unknown` | the request was written and no reply was seen | "outcome unknown" — never retried automatically |
| `refused` | a closed reason: `stale-turn`, `no-active-turn`, `session-ended`, `runner-changed`, `capability-unavailable`, `authorization-required`, `duplicate-target`, `runtime-refused` | "not interrupted" + the reason |

Refusals that matter to a supervisory UI:

* `stale-turn` — the turn named is no longer the active one. The interrupt cannot touch its successor. Re-read `live.activeTurn` before retrying.
* `runner-changed` / `session-ended` — the target is gone; nothing was sent, and nothing was redirected to whatever replaced it.
* `authorization-required` — a Strict launch with no session authority: the interrupt waits for the terminal (see §8).

A request may be made while a prompt awaits approval, while a native approval is pending, and while another attachment is busy. One interrupt per target is in flight; a duplicate (same nonce, or same target while one is open) returns the one already made.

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
| `approvals`, `live`, `protection.profile`, `authority.basis` | New and additive: a build that ignores them behaves exactly as before |
