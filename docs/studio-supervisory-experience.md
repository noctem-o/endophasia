# The Studio supervisory experience

Status: **implemented on `feat/develop-studio-supervisor-001`** (draft). This page describes what the operator sees in Studio's
DEVELOP workspace, what each state word rests on, and how to start it locally. It is the Studio half of DEVELOP-EVERYDAY-FIRST-001;
the runtime half (Everyday authority, Pi and Codex admission, targeted interruption, evidence) is described by its own control-plane
document and is not restated here.

The experience was designed from the operator's own account of the E4 pilot, kept verbatim in
`research/heterogeneous-collaboration/heterogeneous-collaboration-001/DEFICIENCIES.md` on PR #202's branch:

> "there's not enough space on the screen for everything, and i have to find the specific prompts etc again, scrolling etc — this
> would be automated in endophasia anyway."

Three complaints, three answers: the surface must say what state the work is in without scrolling (**the attachment rail**), a
request waiting on a person must be a state of the session rather than a message that scrolls away (**the review surface**), and a
prompt must be reviewable before anything happens (**holding and releasing**).

## 1. The attachment rail

One line, above the conversation, that says which attachments this window holds, what each is doing, which one is being read, and
which one the operator's controls act on.

| Shown | Where it comes from | What it never claims |
| :--- | :--- | :--- |
| Attachment name | The broker's recorded attachment (`pi.default`) | — |
| Harness, model, mode in effect | The broker's `GET authority`: `harness`, `mode.effective` (the status route's `mode` is the fallback for a broker that serves no authority route) | The mode *asked for* is never shown as the mode in effect; a Strict fallback is visible as Strict, with the broker's own reason |
| Boundary | The same route's `protection`: `profile` (what the launch asked for) and `state` (what the attached process observed) | An unobserved boundary is never drawn as one; nothing is called enforced unless it was observed as enforced |
| State word | See the table in §2 | "uncertain" is never reported as evidence of an ending |
| Turn | Codex's `activeTurnId`, where the runtime names one | Pi names no turn, so none is invented |
| Pending count | The broker's awaiting-approval items and native approvals | A count is never inferred from the conversation |
| *Viewed* and *Controlling* marks | This page's own view, and the broker that serves it | Selecting a recording never moves the controlling mark |

The rail is drawn only when it says something the run strip beside the conversation does not: when the window holds more than one
attachment, or when something is waiting on a person. A single attachment with nothing waiting costs no vertical space.

### Several attachments in one window, today

A Studio page is served by **one** workbench broker, and that broker holds **one** live attachment. The rail therefore shows:

- the live attachment the controls act on (harness, model, mode, boundary, run state, turn, pending work), and
- every **recording** the store holds (`attachment:<name>` streams), described as what it holds — how many verified events, when its
  newest event was written, and whether it is verified globally or only locally.

Reading a recording is read-only by construction: the recorded views have no composer, no stop and no approval. Selecting one
changes what is read and nothing else, and the rail keeps saying which attachment the controls act on, with one click back.

**What this does not do, yet.** Controlling several *live* attachments from one window needs the runtime contract
(`docs/designs/develop-control-plane-everyday.md`, published by the runtime thread): the pages and routes that address one
attachment among several, and the authority that binds a control to it. The rail, the review surface, the staging model and the
keyboard model are written against an attachment list, so N live attachments are a change of source rather than of surface. The
Studio thread did not invent that interface and does not claim it.

## 2. State words, and what each rests on

Every word below is a fact the broker reported, or the absence of one.

| Word | The fact |
| :--- | :--- |
| `running` | `run: "active"` |
| `waiting on you` | at least one awaiting-approval request, intervention or native approval |
| `interrupting` | an interruption was **accepted** by the runtime and the end of the run has not been reported yet |
| `idle` | `run: "idle"` |
| `disconnected` | `connection: "disconnected"` |
| `uncertain` | the broker did not answer, or did not say whether a run is open |
| `recorded` | a closed event stream; its word states events, newest event time and standing |

A recording is never called "stale". The operator read an earlier "Stale" label on complete, closed evidence as "outdated" and
avoided it, so Observe now states recency ("newest event 09:45:48 (78 min before this read)") and says plainly that selecting a
stream steers nothing.

## 3. The review surface

Everything that is waiting on a person, in one place, above the conversation rather than in it.

- **Folded**, it is one line: `2 waiting on you: a prompt, a native approval · 1 held`. It stands above the transcript, so it does not
  scroll away, and it opens itself once when something arrives.
- **Open**, each item states, in this order and in the fewest words that stay exact:
  - what would happen (`send a prompt to Pi`, `interrupt the turn that is open in Codex`),
  - to which attachment and session (`pi.default · pi.fake-session-1`),
  - how far it reaches and until when (`21 bytes · single use · expires 12:51:03`),
  - who decides, on the summary line: *Terminal approval required*, *Codex decides in the attached terminal*, *Session authority sends
    this*, *Held here, not sent*,
  - and, one disclosure down, the consequence and the exact authority sentence, plus the digest, attempt, request, turn and item
    identifiers the item binds to.
- The only acts the surface offers are the ones the page actually has: **Withdraw** (a request still waiting for approval),
  **Release** / **Discard** (a held prompt). There is no control anywhere that approves anything. A button whose label matched
  `/^(approve|allow|authorize|confirm)\b/` is asserted to be absent at every width.

The list is capped at `min(34vh, 300px)` and scrolls inside itself, so opening it takes a bounded slice of the window rather than
the conversation.

### Where the terminal is still the terminal

- A policy that requires independent terminal approval says so, in the same surface, in the same words: *"This policy requires
  independent terminal approval. Studio shows the request; it cannot approve it."*
- A **native** Codex approval (`item/commandExecution/requestApproval` and its siblings) is listed with its method, scope
  (`one-time`), request, turn and item identity, and the surface says *"Codex decides this in the attached terminal, by its own
  protocol. Studio cannot answer it and does not pretend to."* It carries no control at all.
- Where the page holds a session authority that covers the operation, the item says *"This page holds the session authority for this
  operation: releasing it sends at once and is recorded as authorised by the session authority, not by a terminal approval."* An
  authority never covers an attempt brief, and the item says *Terminal approval required* for that.

### Interruption is its own request class

A stop is not a message and not an intervention with text: it is one operator act against the run that is open
(`POST interrupt/request`, or the terminal's own `STOP`). Studio shows what the runtime answered, and only what it answered:

| The runtime said | What the strip beside the run says |
| :--- | :--- |
| `accepted` | *Stop requested · the runtime accepted it · not yet confirmed interrupted* |
| `confirmed-interrupted` | *Interrupted · the run was observed to end as aborted* |
| `unknown` | *Nothing to interrupt · no run was open when the request was read* |
| `refused` | *Not interrupted ·* and the closed reason, in words |

The word "stopped" appears nowhere until the run itself was seen to end, and the control is offered only where the page may make
one: the authority's `interrupt` operation, reported by `GET authority`. Where no authority covers it — including a Strict launch
with a plain pairing code, and Codex while its own terminal is holding a question — the control is disabled and the clause beside
it says the attached terminal is the way. Nothing on this page can approve an interruption, and no request is ever made without
the page showing the outcome it got.

## 4. Holding a prompt, and releasing it

`Hold` in the composer takes the draft out of the field and into the review surface, whole and unedited, and sends nothing.

- A held prompt is bound to the attachment the controls act on. It is dropped — never sent — when that attachment changes (a new
  launch, a re-paired workbench, a closed session).
- Nothing dispatches it: not a timer, not a poll, not a reconnection, not a change of attachment. Only **Release** asks for it to be
  sent, and asking is all it does: the mode's own authority decides next, exactly as for a typed prompt.
- It is memory only, in the page's own state: a reload drops it, like the pairing grant and the draft.

## 5. Keyboard, without a mouse

| Key | What it does |
| :--- | :--- |
| `Alt`+`1`…`9` | Read that attachment (the live one is always first) |
| `Alt`+`R` | Show or hide the review surface |
| `Ctrl`/`Cmd`+`Enter` | Ask for the prompt in the composer |
| `Enter` | A newline: nothing sends on Enter |
| `j` / `k`, `]` / `[` | Read the next / previous changed file in the Changes view |
| `Escape` | One stage back, closes the drawer, or leaves the Changes view for the conversation |
| `r` | Read again (Observe) |

Alt-combinations are ignored while a text field has focus, so they never steal a keystroke from a draft. The rail's items are
buttons with `aria-current` on the one being read; the surface's head is a button with `aria-expanded`; the summary line is polite
live text, so a request that appears is announced once and no transcript row is announced at all.

## 6. Space, measured

Measured in a real browser (headless Chromium through the repository's own DevTools driver) against the built front end, with the
fixture in §7: one live attachment and two recordings, a waiting prompt and a held prompt, at each viewport. `overflowX` is the
document's horizontal overflow.

| Viewport | device pixel ratio | conversation column | conversation scroller (review surface open) | rail height | dock height | overflowX |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| 1366×768 | 1 | 739×654 | 143 px | 25 px | 291 px | no |
| 1366×768 | 2 | 739×654 | 143 px | 25 px | 291 px | no |
| 1440×900 | 1 | 782×786 | 271 px | 25 px | 295 px | no |
| 1440×900 | 1.5 | 782×786 | 271 px | 25 px | 295 px | no |
| 1920×1080 | 1 | 1067×966 | 451 px | 25 px | 295 px | no |
| 1920×1080 | 2 | 1067×966 | 451 px | 25 px | 295 px | no |
| 3840×2160 | 1 | 1598×2046 | 1523 px | 25 px | 297 px | no |

The rail is 25 px tall and replaces the recorded-attachment band that used to stand above the workspace, so the conversation
column **gains** height even with three attachments on the line: 427 → 438 px of scroller at 1366×768 and 559 → 570 px at 1440×900,
measured against the same fixture on the commit this branch starts from. Folding the review surface returns its slice to the
conversation; it is one click or `Alt`+`R` away.

Screenshots (`docs/studio/supervisor/`, captured at CSS size): `1366x768.png`, `1366x768@2x.png`, `1440x900.png`,
`1440x900@1.5x.png`, `1920x1080.png`, `1920x1080@2x.png`, `3840x2160.png`.

## 7. Starting it locally

Nothing here needs a model, a provider or a network. The two commands below are the operator's path; both print a private address
that is the access capability for that launch.

```sh
# 1. The live workbench: one attached harness, one window.
npm run build:studio-ui                     # in a checkout; the installed package ships the built page
endo develop --root <store> --cwd <project-dir>
# prints:  workbench: http://127.0.0.1:<port>/<capability>/
```

Open that address. DEVELOP is the workspace the page opens on when the server says so. At the terminal the workbench prints:

- `pair` — a code that lets the page **read and ask**; every prompt, steer and queue is still approved by typing the phrase
  printed here, and an interruption is the operator's `STOP` on this terminal;
- `control` — a code that additionally carries a **session authority**: the operations it names are sent without a phrase and recorded
  as authorised by the authority. It has **no time limit and no send limit** unless this launch was configured with one, and the page
  shows the configured budget, or says "no configured budget";
- `revoke` — ends the authority now.

```sh
# 2. The read-only Studio: recordings, Observe and Compare, no agent.
endo studio --root <store>
# or, in a checkout:
npm run cockpit -- <store>
```

Anything else worth knowing:

- `endo develop --harness codex` starts the Codex workbench; its native approvals appear in the review surface and are answered in
  that terminal.
- `--mode everyday|protected|strict` asks for a mode. The rail shows the mode **in effect**, and says so when the one asked for is
  not the one running.
- Nothing is written to browser storage; a reload drops the pairing and any held prompt.

## 8. What is deliberately not here

- No modal for an ordinary action. The review surface is a disclosure, not a dialog.
- No badge wall. The rail carries one state word and one count per attachment; the governance detail (boundary mechanism, mode
  reason, session-control scope) stays in Context and behind disclosures.
- No colour without a word or a shape, and no hue for selection: the viewed attachment is marked in ivory and in words.
- No control without a mechanism. Every button in this surface calls a broker route that exists today (`prompt/propose`,
  `intervention/propose`, `prompt/discard`, `intervention/discard`, `session-control/revoke`, and the authority's own
  `authority` read and `interrupt/request`). No control is drawn from a field a runtime does not serve.
- No claim of containment. The rail shows a boundary only when the attached process observed one as enforced.
