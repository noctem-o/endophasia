# DEVELOP-EVERYDAY-FIRST-001: Everyday-first runtime authority

* **Status:** implemented on `feat/develop-everyday-first-001` (draft PR against `main` at `ec3ba6696`). Runtime half of the operator's product decision: Everyday is the primary and default operating mode, Strict is an optional secondary mode, and Protected is a protection profile.
* **Supersedes:** the eligibility and lifetime rules of [DEVELOP-UX-002](../../research/develop-ux/DEVELOP-UX-002.md) §4 and §5.3. It does not supersede its threat model, its record privacy rules, or its findings about containment (that no OS boundary around live Pi exists in this build).
* **Control-plane surface for Studio:** [develop-control-plane-everyday.md](develop-control-plane-everyday.md).
* **Historical evidence unchanged:** PR #202, GEO-61, the frozen E4 artifacts and the Phase D pilot keep their standing. C4 and E4 remain FAIL. Nothing here re-runs or re-scores them.

## 1. The decision

The operator's decision, as a runtime rule:

1. **Everyday is the default.** `endo develop` requests Everyday with no flag. Strict is chosen explicitly (`--mode strict`) and is never selected on the operator's behalf.
2. **Everyday authority comes from an authenticated local operator interaction, not from an observed OS boundary.** The enforcement that a page cannot send a prompt on its own is an *authority* property (who may ask, and how it is authenticated), not a *containment* property (what the agent can do once asked). DEVELOP-UX-002 conflated them by refusing Everyday without an enforced workspace boundary, which is why Everyday took effect on no host.
3. **Containment is reported, never implied.** The execution protection status is its own surface, at its own level, and is never labelled enforced unless a provider observed it.
4. **Interaction friction is not a security boundary.** A terminal phrase was doing two jobs: authenticating the operator's intent, and limiting what a compromised page could cause. The first job stays; the second moves to the boundary of the *session authority* (established once, revocable, bound to one session, attachment, runner and workspace) plus whatever containment the operator has actually established.
5. **No artificial ceilings on ordinary control.** The 30-minute lifetime and the 200-send budget are gone as defaults. They remain available as explicitly configured budgets, because an operator may want one; they are no longer what every Everyday session runs into.

## 2. What was reconciled (Phase A)

Audited in the checkout at `ec3ba6696`, not from the documents:

| Concern | Where it lives | State found |
| :-- | :-- | :-- |
| Interaction mode | `runtime/contracts/session-control.ts` (`ENDO_WORKBENCH_MODES_V0`), `cli/harness.ts --mode` | One enum of three values (`everyday`, `protected`, `strict`) mixing interaction policy with containment profile |
| Everyday eligibility | `EndoSessionControlV0.availability()` → `endoProtectionHoldsV0(…, "workspace", …)` | Everyday requires an observed enforced boundary. The production provider (`cli/execution-protection.ts`) never reports one, so Everyday is unreachable on a real host |
| Session-control ceilings | `ENDO_SESSION_CONTROL_MAX_LIFETIME_MS_V0` (1 h cap), default 30 min, default 200 sends | Hard ceilings; the grant also dies on reload, because the holder token lives only in page memory |
| Protected | `REQUIRED.protected = "restricted"`; `cli/harness.ts` refuses to start | Protected is a mode value, not a profile; its fail-closed behaviour is correct and is preserved |
| Pi Everyday | `adapters/pi/workbench.ts`, `adapters/pi/workbench-interventions.ts` | Implemented and tested, gated on protection |
| Codex Everyday | `adapters/codex/workbench.ts` (Strict-only), `protocol/develop-adapter.ts` `everydayGrantEligible` restricted to `pi-live`/`pi-workbench-broker`, `runtime/contracts/develop-adapter.ts` §11 | Refused structurally, in three places |
| Interruption | `adapters/pi/workbench-interventions.ts` (`stop` as one of the three interventions), `adapters/codex/controller.ts` `requestStop` | Same authority as a steer: under Strict it needs a phrase; under a grant it is one of four covered operations; accepted ≠ confirmed; Codex's TargetTurn binding is correct |
| Provenance | `protocol/workbench.ts` `confirmation`, `protocol/intervention.ts` `authority` | Distinguishes `terminal` / `terminal-code` / `session-grant`; nothing distinguishes an Everyday session-authorised send from a Strict per-action approval at the *interaction mode* level |
| Studio consumption | `studio-ui/src/api.ts` reads `status.mode`, `status.protection`, `status.sessionControl` | Reads `mode.effective` to decide whether to warn that Strict is in force |

Two facts the previous documents understated, both relevant here:

* The pairing grant is authority to **read and ask**. Under Everyday the session authority is authority to **send**. Both are established by the same class of act — a code typed on the controlling terminal, redeemed by a page — and both are revoked by the same class of act.
* No mechanism in this build constrains the agent's effects. Everyday therefore says what it is: ordinary operator control of a native harness under the native harness's own permission policy, with no claim of containment.

## 3. The separation this design protects

Seven concerns, seven answers, no substitution:

| Concern | Answered by | Never answered by |
| :-- | :-- | :-- |
| 1. Operator interaction policy | the interaction mode (`everyday` / `strict`) | a sandbox, a grant, a phrase |
| 2. Native harness execution permissions | the harness's own policy (Pi flags; Codex `approval_policy` + `sandbox_mode`, verified from `ThreadStartResponse`) | Endophasia's approval of a prompt |
| 3. Observed containment and isolation | the protection profile and its observation | interaction friction |
| 4. Runtime evidence and observability | the canonical store, per-attachment streams, `authorityBasis` on every send | anything the agent reports |
| 5. Research and experimental constraints | explicit Strict selection, attempts, gated procedures | the default operating mode |
| 6. Coordinator delegation authority | governed admission, operator-defined scopes | a human's session authority |
| 7. Authentication and attachment identity | pairing, origin guards, attachment binding, runner authority | a remembered preference |

## 4. The model

### 4.1 Two independent axes

**Interaction mode** — `everyday` | `strict`. Chosen on the command line of the attached process only. No request field, header, route or page state selects, raises or describes it.

**Protection profile** — `none` | `workspace` | `restricted`. Also chosen on the command line (`--protection`), and *observed* rather than assumed. `protected` survives as a name for `--mode everyday --protection restricted` and keeps its fail-closed launch refusal.

| Interaction mode | Who authorises a send | Requires |
| :-- | :-- | :-- |
| `everyday` | a standing session authority, for the operations it covers; the terminal for everything it does not (an attempt's brief, a message spelling a terminal command) | an authenticated local operator interaction that established the authority |
| `strict` | the controlling terminal, per request | a controlling terminal |

| Protection profile | What must be observed before the launch proceeds | If not observed |
| :-- | :-- | :-- |
| `none` (default) | nothing | — |
| `workspace` | an enforced boundary at level `workspace` or stronger, around this session and workspace | **the launch is refused** |
| `restricted` | enforced at level `restricted` | **the launch is refused** |

A profile is a property of the *launch*, not of the interaction: `--mode everyday --protection workspace` and `--mode strict --protection workspace` are both meaningful, and `--mode everyday --protection none` is the ordinary local default and says plainly that nothing is contained.

Unknown, malformed or unsupported values are refused at parse time. There is no default that turns an unrecognised policy into Everyday: an unknown `--mode` throws, an unknown `--protection` throws, a provider that answers `unknown` or throws is `not-enforced`, and a session authority is never issued for a launch whose mode was not explicitly understood.

### 4.2 The session authority

Replaces the "bounded session-control grant" (`runtime/contracts/session-authority.ts`; the class and its record kinds keep their historical names where changing the name would orphan evidence — see §7).

| Field | Meaning | Checked |
| :-- | :-- | :-- |
| `authorityId` | random, public (records and status) | — |
| holder | the pairing token of the page that redeemed the control-carrying code, and the retention cookie bound to it | every use, constant time |
| `launchId` | this broker's | every use |
| `session`, `attachment` | the exact `endo.session.<harness>.<id>` and attachment connected at issue | every use, against what is connected now |
| `runner` | connection instance and observed runtime fingerprint | every use; a replacement requires a new terminal act |
| `workspaceRoot` | the canonical (real) path of the launch directory | every use |
| `operations` | what the authority covers: `prompt`, `steer`, `queue`, `interrupt` | every use |
| `basis` | `trusted-local-operator`: how it was established | recorded, never re-interpreted |
| `grantedAtMs` | when the operator's act completed | recorded |
| `endsAtMs`, `maxSends` | **null unless the operator configured a budget** | every use, when present |
| protection at issue | profile, level, mechanism as observed then | re-observed at every use; a *change* is reported, and only narrows what the profile requires |

**Established.** Only by redeeming a pairing code the terminal armed with control: the first code of an Everyday launch, or the terminal command `control`. That code is displayed only on the process's controlling terminal, which the broker verifies is the terminal itself (`requireWorkbenchTerminalV0`: stdin and stderr are the controlling tty, checked through `/dev` device numbers, not `isatty`). The operator typing it into a page is the authenticated local operator interaction. Nothing a page sends can arm, issue, extend or widen authority.

**Retained.** For the life of the session, across page reload and reconnection, subject to the following. The authority is bound to the operator's browser in two ways: the pairing token, which the page keeps in memory only, and a *session retention cookie* (`HttpOnly`, `SameSite=Strict`, `Path=/<capability>/`, no `Max-Age` so it dies with the browser session) that the broker sets when it issues the authority. A reload loses the token but not the cookie, so the same browser re-attaches to the same authority without a new terminal ceremony. The cookie names no scope and carries no operation list; it is a re-authentication handle for one session, not a bearer capability in the sense the URL is — the URL capability is still required to reach the origin at all, and the origin, host and fetch-metadata guards are unchanged.

**Revoked.** Ends permanently, with one recorded reason:
`revoked-on-terminal` (`revoke` typed on the terminal), `revoked-by-page` (the holder gives it up: reduce-only), `re-paired` (a new pairing replaces the holder), `session-changed`, `runner-changed`, `workspace-changed`, `policy-changed` (the interaction mode or protection profile changed for this launch), `protection-lost` (only for a launch that required a profile), `budget-spent` and `expired` (only when a budget was configured), `closing`.

Nothing revives an ended authority. A reload, a reconnection, a returning boundary, or the clock moving does not. A new one needs a new terminal act, and has a new id.

**Withdrawing is not granting.** The page's `session-control/revoke` route can only reduce. It carries no parameters, cannot name a scope, and cannot create, extend or re-issue. This asymmetry is deliberate: a compromised page must be able to make the operator safe, never powerful.

### 4.3 Lifecycle coherence

| Event | Behaviour |
| :-- | :-- |
| Page reload | Authority survives through the retention cookie. `POST pair/resume` recovers the existing pairing and `GET authority` reports `holder: true`; configured budgets are unchanged. No new terminal act. |
| Reconnection after a lost reply | Same. A request whose reply was lost is never retried automatically; the page re-reads `status` and the proposal's own view. |
| New tab, same browser | Same authority (one authority per session, held by the browser). Both tabs see `holder: true`; a request from either is covered. |
| Second browser / second profile | No cookie: `holder: false`, and a covered send is not authorised from there. Pairing from it replaces the holder (`re-paired`). |
| Runner replacement | `runner-changed`: authority ends. A replaced runtime is a different principal. |
| Workspace change | `workspace-changed`: authority ends. |
| Policy change | A launch's mode and profile are constructor arguments; changing them is a new launch, so authority does not survive it. `policy-changed` is recorded when a broker is asked to change its own mode. |
| Session closure | `closing` / `session-changed`. |
| Stale client | A request under an ended authority takes the terminal path, and the page is told so (`authority.state: "none"`, `offered` reasons). A stale page cannot send anything by looking current. |
| Multiple attachments | Each broker is its own origin, its own capability, its own authority. Authority never crosses attachments: there is no route that names another attachment. |

### 4.4 Budgets, when asked for

`--authority-lifetime <minutes>` and `--authority-max-sends <n>` restore the ceilings *for that launch only*. They are constructor arguments, never page inputs, and neither renews on use. With neither given (the default) an authority ends only on the events in §4.3. This is what "unlimited" means here: no Endophasia interaction quota. Transport body limits, prompt byte limits, rate limits and the harness's own context and provider limits are untouched.

## 5. Interruption as its own operation class

Authorising execution and withdrawing it are not the same act, and the runtime now treats them as different classes:

* **Different authority.** Interrupt is its own covered operation and its own request shape. It is not a fourth kind of intervention message: it carries no text, and its target is a turn, not a conversation. A page that holds only an Observe stream has no path to it at all — read capability and the capability to interrupt remain separate, as the mission requires.
* **One bound operator action when the harness supports it.** `POST interrupt/request { targetTurnId, nonce }` uses standing Everyday or separately scoped Strict interruption authority, without asking again. Without that authority it refuses instead of falling back to a question.
* **Exact identity.** Codex binds session, attachment, runner instance, thread and native `turnId`. A local Pi 1.7.0 workbench loads an Endophasia-owned guard that issues an opaque epoch inside Pi. The bridge has to report ready before the broker can offer `interrupt` authority. The guard compares the epoch and calls Pi's synchronous abort entry in one native callback; neither the UI nor the broker guesses which operation to stop.

  Pi extensions share a process and are trusted as part of that runner. On Pi 1.7.0 a co-loaded extension receives the guard dialog title (including its nonce) via `ui_prompt_start`, and the outstanding dialog makes other prompts nested for that notification. The nonce prevents accidental protocol cross-talk; it does not isolate malicious JavaScript in Pi's process. The broker strips guard markers from canonical evidence and Studio. A native compare-and-abort RPC with a run ID, or a non-UI extension RPC hook, would remove the dialog requirement; neither is assumed available.
* **Stale rejection.** A different active target is refused as `stale-turn`. A matching target at the broker is not enough: Codex compares the native turn, and the Pi extension compares its current epoch. If the native run cannot be established, the guarded path can return unknown without sending an abort. No fallback sends an untargeted abort.
* **Anti-replay.** A nonce identifies one operator act; a repeated nonce returns the request already made and delivers nothing twice.
* **Honest outcomes.** `pending` (not yet acknowledged), `accepted` (native acknowledgement), `refused` (with a closed reason), `unknown` (written, no reply — never retried), `confirmed-interrupted` (the native terminal state for *that same target* was observed afterwards). Acceptance is never reported as confirmed interruption.
* **Availability.** Codex can address an active turn with a native approval pending; native approval never comes from the page. A pending interrupt does not block status, reads or sibling work. One interrupt in flight per target; a duplicate returns it.
* **Sibling isolation.** Nothing in the path touches another attachment, another session, or another process.

## 6. Strict, Protected, and what does not move

* **Strict still requires** an individual approval on the controlling terminal for every prompt, steer, queue and attempt. Ten prompts still take ten phrases. Codex and Pi with a ready native guard may separately arm interrupt-only authority. A Pi launch without a guard cannot arm an empty Strict authority.
* **Protected keeps its fail-closed containment.** It is now a protection profile, so it can be reasoned about independently of interaction mode, and it still refuses to start when its level is not observed as enforced. Its guarantees are not weakened by any part of this change — the profile requirement is strictly stronger than the previous `mode: protected`, because it is now also checked when the mode is Strict.
* **Unknown policy never becomes Everyday.** An unparseable `--mode`, an unparseable `--protection`, a protection observation that is `unknown`, a malformed provider answer, and a mode the broker does not recognise all fail closed with a named reason.
* **The terminal stays the authority in Strict.** No page route approves anything. The only new send path is the session authority, which only a terminal act can create.

## 7. Evidence and provenance

Every send records the authority basis it actually had. The distinctions are kept apart, and no record claims more than was done:

| Record | `confirmation` / mechanism | Meaning |
| :-- | :-- | :-- |
| `workbench.prompt-authorized` | `session-authority` + `sessionAuthority` id (new) | an Everyday session-authorised prompt: nobody typed for it |
| | `session-grant` (historical, still valid to read) | the same thing under this change's previous name |
| | `terminal` | the operator typed the phrase for this request |
| | `terminal-code` | the operator typed the short code for this request |
| `intervention.authorization` | `session-authority` / `session-grant` / `terminal-phrase` / `terminal-code` | as above, for steer, queue and interrupt |
| `workbench.session-authority-granted` / `workbench.session-control-granted` | scope, basis, protection observed, budgets (or their absence) | the authority itself, as issued |
| `workbench.session-authority-ended` / `workbench.session-control-ended` | one closed reason, the number of sends it covered | the authority as it ended |

The two historical record kinds keep their wire names — `workbench.session-control-granted` / `-ended` — so that stores written before this change still reduce and replay exactly as they did. New records are the same kinds with the new members (`basis`, nullable `expiresAt` / `maxSends`, a `protection.level` that may be `none`); readers accept both shapes and never infer the missing members of an old record.

No record holds prompt text, a path in clear, a pairing code, a token, a cookie value or a credential. The workspace root stays a keyed digest. The retention cookie is never recorded, never logged and never sent to a page.

An interruption is recorded on the intervention chain it shares with STOP, not in a record of its own: the same `intervention.proposal` →
`intervention.authorization` (`mechanism`/`confirmation` as above) → disposition. `interrupt/request` adds nothing to the ledger, so a store
written by either door reduces the same way; what it adds is an answer in interruption's own vocabulary (`accepted` / `refused` / `unknown` /
`confirmed-interrupted`) and a target that is compared rather than counted. A page grant that lapses is renewed for the browser that still
holds the launch's retention secret, and neither the renewal nor the secret is ever recorded.

`authorityBasis` also distinguishes, for the Coordinator (§9), *who* acted: a human submitting, a human authorising, a Coordinator proposing, a scheduler observing, and an adapter receiving authority are five different claims.

## 8. Pi and Codex

| | Pi | Codex (`codex-cli 0.171.0`) |
| :-- | :-- | :-- |
| Everyday `prompt` | session authority covers it (`prompt`) | session authority covers it; `turn/start` unchanged |
| Everyday `steer` | covered (`steer`), when the capability is admitted | covered (`steer`), only when `turn/steer` is admitted for this evidence; otherwise honestly refused |
| Everyday `queue` | covered (`queue`) | **unsupported**: App Server exposes no Pi-equivalent follow-up queue |
| Interrupt | safe Studio Stop with the owned guard on the verified local Pi 1.7.0 RPC launch; other launches stay fail-closed for exact Stop | covered (`interrupt`): `turn/interrupt` with the exact `turnId`; confirmed when `turn/completed` reports `interrupted` for that turn |
| Native approvals | extension dialogs cancelled (unchanged) | unchanged and **never** covered by the session authority: `item/commandExecution/requestApproval`, `item/fileChange/requestApproval` and the rest keep their one-time, per-`requestId`, exact-binding, fail-closed handling |
| Native sandbox | not placed in one (unchanged; reported as `not-enforced`) | `sandbox_mode = workspace-write` (or `read-only`), verified from `ThreadStartResponse`; never `danger-full-access`, never native approvals disabled, never a global config edit |
| Attempts | terminal, as before | unsupported in v0, as before |

Codex is admitted by **doing the work**, not by flipping a flag: the descriptor's Everyday field is validated against the harness family and its own control path, the admission gate admits a session authority for the runtime that declares it, the Codex workbench broker gains the authority lifecycle, and the Codex controller consults the authority before it asks the terminal. A rejection is never suppressed: where the native protocol does not offer something (`queue`, `resume`, native shell), the answer stays `unsupported` with a reason.

## 9. Coordinator

The Coordinator benefits without acquiring authority:

* A session authority is bound to one launch, one session, one attachment and one runner. It is not transferable and it names no attempt, task or project.
* Prepared-attempt and assignment dispatch keep their own rule: they never accept a session authority as their authorisation (`session-grant-not-permitted` stays, and now reads `session-authority-not-permitted` for the new mechanism). An assignment is authorised by the operator's own act, recorded as such.
* A human submitting, a human authorising delegated work, a Coordinator proposing, a scheduler observing readiness, and an execution adapter receiving authority remain five distinct records with five distinct bases.

## 10. What this change does not do

* It does not contain the agent. Pi still runs as the operator, unsandboxed, with the operator's credentials; Codex runs under its own verified sandbox profile, which is Codex's property, not Endophasia's. The protection profile reports exactly that and nothing more.
* It does not re-open Phase D, re-run E4, or re-score C4.
* It does not migrate any operator store, and does not change global Codex or Pi configuration.
* It does not extend the Coordinator's autonomy, and it does not add a second broker, listener or ledger.
* It does not touch Studio's supervisory experience (a parallel thread owns it); it publishes the control-plane surface that thread consumes.

## 11. Rejected alternatives

| Alternative | Why rejected |
| :-- | :-- |
| Keep the boundary requirement, and build the live sandbox first | That is DEVELOP-ISOLATE-001's job, and it blocks the operator's decision on a mechanism that does not exist yet. Authority and containment are separable, and the mission is explicit that friction is not a boundary |
| Remove the phrase for Strict too | It would erase the one mode an operator chooses *because* it asks every time, and with it the research procedure Strict exists to make reproducible |
| Make Everyday depend on a browser-held bearer token in `localStorage` | Readable by any script in the origin, survives the browser, and turns a page compromise into durable authority. The session cookie is HttpOnly, same-site, path-scoped and dies with the browser session |
| One authority covering both send and interrupt with no separate scope | Interrupt must remain available when a send is not, and its identity binding is different (a turn, not a message). Keeping it a distinct operation is what makes §5's outcomes honest |
| Generalise `everydayGrantEligible: true` for Codex | It would admit Codex to Everyday by assertion while the broker, controller and status surface still had no authority path — a UI affordance with no mechanism behind it |
| Rename the record kinds to match the new vocabulary | Old stores would stop reducing. The vocabulary changed; the wire did not |
