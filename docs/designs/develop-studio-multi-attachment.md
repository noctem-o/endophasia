# One Studio window, independent live attachments

**The runtime feature branch supports independent local terminal joins.** The Studio rail is delivered by layer 2.
Recordings remain read-only. This design does not change the frozen E4 or C4 results.

## Baseline topology

This describes main at `57f84faddd019c99cb02feca73fdea21fa26351c` (Studio #205, including runtime #206). The storage and
read-side foundations predate it (#199, #200); the later DEVELOP and authority changes (#203–206) did not add a broker rendezvous.

- **Pi:** `endo develop` is the Pi `harness attach --control --workbench` path. Its terminal Node process owns the Pi child,
  attachment writer, session, Pi workbench broker and that broker's cockpit listener. The exact Stop guard in the owned Pi
  run compares the observed run again where the stop is delivered; a generic signal or a finished run is not a replacement
  for that contract. The workbench and the writable attachment end with the launch.
- **Codex:** `endo develop --harness codex` delegates to `codex session --workbench`. Its terminal Node process owns the
  adapter, its stdio App Server child, native thread/turn state, attachment writer, broker and a different cockpit
  listener. Native approvals are App Server requests tied to the actual thread/turn/item; the terminal decides them.
  A page sees a paired projection, not a native approval endpoint. Stop compares the active turn, and only a native
  outcome for that turn can turn an acknowledgement into confirmed interruption.
- **Other hosts:** `endo studio` serves the compiled assets and a read-only recording API. `endo workspace open` supplies a
  workspace workbench with task metadata and read-only Coordinator projections, but owns no agent. Neither discovers
  running terminal brokers today. The browser never attaches directly to the harness children.

An attachment's stable public name is the harness registry's dotted kind (for example, `pi.default`); it is also the suffix
in `attachment:<name>` for per-attachment stores. Registry references retain their source coordinates and use
`registryRefV0` and the cockpit digest key's aliasing for private IDs. Those aliases are for correlation, not permission.
A new broker has a new launch ID even if it reuses this attachment name or its recording. The workbench's existing target
binds the current launch/session/runner; the native run/turn ID and nonce further bind an exact interrupt. The new routing
selector must identify a registration lifetime, not a session, a writer or a user-chosen label.

In `storage/store-format-write.ts`, per-attachment-v1 stores admit one writer per attachment with distinct locks and log
commitments. Format/bootstrap admission is brief; it is not a global lock over live writes. Legacy stores retain the
single legacy writer constraint and are never silently migrated to make a second session fit. Independent roots remain
valid. A shared-root recording reader can prove local stream order from each source's witness, not a causal order across
streams; neither render order nor a native approval expiry can supply the missing order. The existing digest key and
Coordinator projections remain separate from the writable broker.

The loopback listener validates Host, Origin, Fetch Metadata, the secret capability path and canonical route/query shapes.
Writes also need an explicit same-origin JSON request with a bounded body; the page and assets retain CORP, and the page
has a local CSP. The URL allows store reads and access to the broker protocol, not actions. Terminal-minted one-use pairing codes
give only that broker's browser grant. `runtime/contracts/session-authority.ts` ties standing Everyday operations and
optional budgets to the exact live subject; Strict keeps terminal confirmation and protection is a separate axis.
Neither the URL, a selector nor an observed capability can mint authority. Replaying a recording never starts a broker.

The smallest next step is an in-memory registration table alongside the existing server, with a discovery route separate
from the exact legacy `status` wire and a selector prefix on the existing workbench request classes. Sample and route one
broker at a time, preserving the broker's own target and native decision checks. Prove isolation with actual independent
fake-harness sessions in one listener first. Only then add one explicitly joined local IPC relay; do not build a daemon,
replicate the event store, or add a second execution surface.

## Transport and trust

Compose live brokers behind one loopback cockpit listener and one Studio asset bundle. The listener resolves a versioned, opaque attachment selector to a registered broker endpoint. The selector and the window's URL capability permit routing/read discovery, not commands. Keep the listener's existing Host, Origin, Fetch Metadata, body and Cross-Origin-Resource-Policy checks. Don't make the browser talk cross-origin to independent cockpit listeners.

Each broker remains the sole issuer and verifier of its pairing, retained browser session, standing authority and native decisions. Initially compose registrations only inside the owning local host; before adding a separate runner process, specify an owner-only Unix transport with explicit setup and revocation in its controlling terminal. Bind registration to the live broker identity and process lifetime, and refuse stale registration or replacement without new proof. Don't build arbitrary URL or socket forwarding. The listener has no command credential of its own and no authorization fallback. If it forwards an attachment bearer, it is trusted to run installed code and not to retain or replay it; document that trust boundary before implementation. A client or relay restart must not mint new authority. Do not expose private broker sockets or cookies through discovery, diagnostics or evidence.

Give the browser separate path-scoped HttpOnly retention per attachment and keep pairing tokens in memory. One terminal operator act per attachment is still required to acquire authority; one window is not one authority. A broker checks the addressed attachment/launch/runner, its own holder, the exact operation and, where relevant, current run identity. The routing layer's checks are supplemental, not a substitute. Keep native approvals broker-local and terminal-only.

## Discovery and scoped workbench v0

`GET /<capability>/api/v0/attachments` returns `EndoLiveAttachmentsV0`
on a composed listener. That listener serves `data-attachments="v0"` on the page's HTML root; the same registry mounts discovery.
The marker is absent on legacy launches and confers no authority.

The response declares `endo.live-attachments.v0` and `sampling: "independent"`. Each `EndoLiveAttachmentV0` has
`attachmentId`, `selector`, `harness`, `displayLabel`, `model`, `broker`, `lifecycle`, `recording`,
`capabilities`, `sampledAt`, and `evidence`. The selector syntax is `a1-[a-f0-9]{32}-[a-f0-9]{8}`; the browser
treats it as opaque. Rows say what the broker reported independently. `broker-observed` means an unauthenticated
workbench sample, not verified recording integrity, durable evidence, or a statement about who is authorised. An
unavailable sample carries no old lifecycle or capabilities as current. `capabilities` are current unpaired offers
(`prompt`, `attempt`, `steer`, `queue`, `stop`), not unconditional harness features. A private approval isn't
inferred from an unavailable or unpaired field. Paired status can say more. Registration metadata about a recording
doesn't grant permission to read it; the existing read-only stream paths and their evidence checks remain separate.

Each registration has one selector and one existing launch ID. Duplicate active public IDs and launch IDs are refused;
retired launch IDs cannot register again during that supervisor's life. Orderly close and loss retire the route; a
bounded rail history distinguishes them and an evicted selector becomes unknown. Replacement is a new registration
with a new launch ID, even if the same attachment label and store return. Supervisor restart creates a new HTTP
capability and fresh selectors, and does not restore them from disk. Unknown HTTP versions return 404, not a fallback.

Scoped broker requests are `/<capability>/api/v0/attachments/<selector>/workbench/<route>`. The v0 route table in
`protocol/live-attachments.ts` names the only admitted method/path/query classes. Responses use the existing
workbench shapes, including the exact `status` shape. A composed Studio without a deliberately attached legacy
workbench has no unscoped default control target. Scoped pairing and resume use their usual bodies. The broker's
retention value is set only on that broker's successful pairing response as `endo_live_wa`, HttpOnly, SameSite=Strict,
session-only, scoped to the selected workbench path. Duplicate or malformed credentials are refused; the old cookie name
is not read on the new routes. Path scoping partitions routine browser traffic. Malicious same-origin JavaScript can
still make requests to any path that browser can reach. This is not XSS containment.

All other scoped POSTs require `X-Endo-Target`, from the selected broker's `status.target`. Exact Stop additionally
requires the native run identifier from `interrupt/target` plus a nonce; the older unpinned Stop proposal is refused on
scoped routes. A prompt proposal (including release of held text) also requires `X-Endo-Prompt-Target`: the
`idleGeneration` from that broker's paired `GET prompt/target` (`EndoWorkbenchPromptTargetV0`,
`endo.workbench-prompt-target.v0`). A null generation means no admissible idle fact, not an instruction to poll and
silently send later. A held prompt keeps the originally observed generation. A browser or router cannot mint or refresh
that precondition on the text's behalf. The broker compares it at admission and again at the native request boundary,
after any approval wait. Going idle again after an intervening run or an uncertain send does not restore the old
generation. A refusal is `stale-prompt-target` (409 before proposal, the same named reason on a refused scoped receipt
if the fact changed after the proposal). Durable Pi prompt evidence retains the existing `runtime-refused` reason
so historical work-attempt projection contracts stay exact. A read or precondition is never an authority grant.

Steer and Queue target the **observed active run**, never “the next run.” These scoped routes add an independent
read fence without adding a member to `status`:

| Scoped workbench route | Run fence and result |
| :--- | :--- |
| `GET intervention/target` | Paired only. Returns `EndoWorkbenchRunTargetV0` (`endo.workbench-run-target.v0`): `{schemaVersion,target,runId,idleGeneration}`. The last two members are opaque 64-character lowercase hexadecimal strings, or both null if there is no established active run. `idleGeneration` witnesses the active run's idle/start/settlement generation, not its progress within the run and not the pin used to start a prompt. |
| `POST intervention/propose` with `steer` or `queue` | Keep the existing JSON body. Send `X-Endo-Target: <target>` and `X-Endo-Run-Target: <runId>.<idleGeneration>` from the control recipient's observation. Missing or superseded pins return 409 `stale-run-target`; malformed or duplicate header syntax returns 400 `bad-request`. The broker rechecks both observed values at admission and the exact run and local generation again before the native request, including after approval. A pending request invalidated by the run change reports `stale-run-target` on its scoped receipt; the status summary and persisted refusal vocabulary stay compatible. |
| `POST interrupt/request` | Unchanged: uses the separate native `interrupt/target` identifier and nonce, not `X-Endo-Run-Target`. Generic scoped Stop remains `exact-interrupt-required`. |

The page must keep the run pin with the operation aimed at that recipient. It must not fetch a new pin on behalf of a
stale operation, or reuse a pin from another attachment even if the same label is displayed. An explicit new action
against the newly observed run may use its new pin.

Pi Queue is its native `follow_up` submitted to the observed active run. Pi decides when to consume it after the current
work and steering drain; its acknowledgement is not consumption or proof of a native effect. The Pi fence is checked at
the owning broker's RPC-write boundary; it is not a new native atomic steer/queue primitive. Studio never stages work
for an idle or future run, never replays it, and carries no queue or authority to a replacement process. Codex has no
equivalent queue, so a current, well-formed Queue request is still `not-offered`; a current run pin never grants a
capability or bypasses a terminal question.

Router refusals are `invalid-selector` (400), `attachment-not-found` (404), `attachment-gone` (410),
`attachment-unavailable` (503), `attachment-busy` (429), `attachment-outcome-unknown` (504), `stale-target` (409),
`stale-prompt-target` (409), `stale-run-target` (409), and `exact-interrupt-required` (409). Existing transport and broker refusals remain
distinct. A late or lost reply after forwarding a POST is unknown; the router never retries it. Each attachment has its
own request deadline and limited concurrent work, and the HTTP body and reply are bounded.

## Local process transport decision (before implementation)

- **Ownership and consent:** A dedicated `endo studio --join <directory>` process owns the sole HTTP listener and an
  IPC listener inside a newly created private directory. An independently launched terminal explicitly opts in with the
  same `--join <directory>`; there is no scan or automatic fallback. It runs its own broker and adapter. The ordinary
  one-word `endo develop` still owns its own Studio listener.
- **Admission and identity:** The rendezvous is one filesystem Unix socket and one random invitation file, both owner
  only. The connector checks ownership, types and modes without following a final symlink, and demonstrates knowledge
  of that supervisor's invitation over the local connection. Registration names the existing attachment and exact
  launch. A successful proof attaches one broker to that connection; an uncredentialed broker status probe must match
  before dispatch. Duplicate or stale identities are refused. A replacement proves a new launch and gets a new selector.
  The invitation permits registration only; it is neither a workbench grant, a pairing code, nor an authority proof.
- **Linux peer credentials:** Linux has `SO_PEERCRED` for connected Unix sockets
  ([unix(7)](https://man7.org/linux/man-pages/man7/unix.7.html)). The supported
  [Node 22.19 public net API](https://nodejs.org/download/release/v22.19.0/docs/api/net.html) describes filesystem IPC
  and peer address properties, not an API to read that socket option. On the Arch device, neither Node 22.19.0 nor
  Node 26.13.1 has `Socket.prototype.getPeerCredentials`. We will not use Node private handles or claim PID/UID attestation. Owner-only
  filesystem access plus possession of the private invitation is the admission mechanism; all same-UID processes that
  can inspect that directory, its processes or their memory are inside the trust boundary. This does not isolate an
  adversarial process under the same UID or a privileged process.
- **Filesystem boundary:** Require Linux pathname sockets, a canonical safe parent and a fresh 0700 directory (never
  take over a name already on disk). The directory excludes other users before bind; verify the owned socket and restrict
  it to 0600 before publishing the invitation. Reject symlinks, unexpected ownership/types/modes, writable untrusted
  parents and paths above Linux's 107-byte limit instead of letting Node truncate. On orderly close, clean up only the
  objects this process created in that directory. Node owns unlink of its bound pathname on close; this relies on the
  private directory and the stated same-user trust, not a promise of race-proof unlink against that UID. After a crash,
  leave any abandoned directory for explicit operator cleanup and use a new empty name. Never discover or unlink an
  arbitrary old socket on startup.
- **Operation and bearer flow:** HTTP runs its existing guards before a listener can consult a registration. The listener
  resolves the opaque selector, passes just the enumerated workbench request class in a versioned, length-bounded frame,
  and returns the paired response to that request only. No arbitrary URL, socket pathname, filesystem read or command is
  in the relay grammar. The installed supervisor is trusted to transiently handle the attachment's browser bearer and
  to neither log nor retain it. Its invitation, registration identity and possession of the connected socket don't give
  it independent command authority. The terminal broker still verifies grants, session targets, idle and run
  preconditions, and records its own operations. Authorization, native approvals and evidence are not delegated to IPC.
- **Revocation and failure:** The registration is bounded to the connected terminal's lifetime, not its label or store.
  A terminal can detach or end that connection and revoke the browser pairing. On either endpoint's loss, stop admitting
  this target, invalidate that connection and end retained browser authority; no automatic reconnect or request replay.
  Before dispatch the broker can refuse; after a lost reply the result is unknown. Other broker sockets, authority and
  streams don't close with it. A new supervisor has a new invitation, URL and registry and cannot resurrect a prior
  browser hold. Restart or rejoin requires an explicit terminal act and new pairing.

### What the implementation serves

IPC v1 uses a four-byte unsigned big-endian length followed by one UTF-8 JSON record. The version and kind are required
on every frame. Registration, retirement, refusal, request and reply records have closed member sets. Registration and
requests are limited to 64 KiB; the authenticated connection allows replies up to 16 MiB, including framing metadata.
Requests carry increasing connection-local IDs and one of `read`, `pair` or `mutation`; the terminal checks the class
against the enumerated HTTP method, route and query. Outstanding responses are correlated by ID, not arrival order.
The HTTP body limit remains 40 KiB. Late or lost replies are not retried. A terminal checks the current launch and target
again before handing a mutation to its own broker. It keeps the original authority owner and records any native effect
there. The router does not store an authority token, a raw provider request or a replay queue.

The supervisor refuses existing rendezvous names (`ipc-endpoint-exists`); a valid pathname with a dead listener is
`ipc-endpoint-stale`. Unsafe owner/mode/type checks are `ipc-endpoint-unsafe`. Wrong invitations are
`ipc-registration-refused`; an incompatible alias-key fingerprint is `ipc-key-mismatch`. Unsupported, malformed and
oversized frames are `ipc-version-unsupported`, `ipc-frame-invalid` and `ipc-frame-too-large` respectively.
A dead or unjoined broker retires its selector; an in-flight mutation whose reply was lost returns
`attachment-outcome-unknown`. A previous supervisor's selector at a new listener is `attachment-not-found`
(its old HTTP capability is also invalid). None of these conditions is a reason to redispatch.

The terminal and Studio reuse the normal, private cockpit digest key selected by their local environment. They compare
its fingerprint during join, so aliases already used by this Studio's recording reads stay consistent. Key bytes are not
sent over IPC. Composed CLI mode does not take `--key-file`: run the terminals with the same default digest-key
environment. A joined recording is available via the shared Studio only if that broker writes to its configured
per-attachment store. An independent root may join live, but the router never opens or forwards arbitrary recording paths.
Read that root separately with plain Studio. Exact order is per stream; discovery timestamps are supervisor observations,
not a proven causal ordering of the recordings. Existing Coordinator projections stay read-only and project-scoped.

### Local quick-start

Use one checkout or installed build for all three terminals. From a source checkout, run `npm ci` and
`npm run build:studio-ui` and use `node cli/index.ts` instead of `endo` if the installed command points elsewhere.
First choose a new store and rendezvous (do not point this at a busy legacy store):

```sh
scratch="$(mktemp -d)"
export STORE="$scratch/store" JOIN="$scratch/studio"
printf 'STORE=%s\nJOIN=%s\n' "$STORE" "$JOIN"
endo store init --root "$STORE" --format per-attachment-v1
endo studio --root "$STORE" --join "$JOIN"
```

Open the single address that Studio prints. Set the same `STORE` and `JOIN` values in each terminal (and use the same
digest-key environment), then launch the harnesses separately in their intended worktrees:

```sh
# Terminal A, from the Pi worktree:
endo develop --root "$STORE" --join "$JOIN"

# Terminal B, from the Codex worktree:
endo develop --harness codex --mode strict --root "$STORE" --join "$JOIN"
```

The rail requires the dependent Studio tranche. On the runtime branch alone, use the scoped HTTP API or run the
[provider-free fixture](develop-studio-multi-attachment-acceptance.md) to verify the joined workflow.

With both tranches installed, pair each rail entry with the code from its own terminal. In Strict, a terminal can grant exact Stop with `control`
without granting prompt authority. All native approval decisions still use the attached terminal. Type `unjoin` in one
terminal to detach that workbench and end its browser pairing without interrupting its sibling. Ctrl-C ends the single
terminal launch. Ctrl-C on Studio retires its connections; there is no automatic rejoin. Leave a crashed rendezvous
alone and choose a new pathname for the restart. Omit `--join` for the previous one-terminal, one-window workflow.

These commands can run installed harnesses. The automated acceptance uses only synthetic endpoints. For a separately
approved installed-provider session, follow the [operator runbook](../develop-multi-attachment-installed-acceptance.md).

## Delivery sequence

1. Define a versioned discovery response by reusing the existing recorded-stream/target identities and the existing authority, workbench and receipt contracts. Discovery says whether a broker is observable; it does not declare anyone authorised. Prove no mixed projections can be mistaken for one atomic snapshot. Keep legacy `status` exact and continue serving the single-broker path during migration.
2. Build a two-broker fixture under one listener, with explicit registration, identity comparison and close handling. Route exact existing request classes, including targeted interruption. Have a missing broker fail its own requests only. Only after the in-process fixture is sound, implement the separately specified local process transport if needed.
3. Extend the rail's source to include live brokers. Keep read selection and control selection as different state, with an explicit control-target selection action. Pin held text, pending decisions, and in-flight receipts to the original target and identity; don't redispatch on re-selection or replacement. Consolidate source-attributed pending decisions without granting the browser a new approval operation.
4. Run provider-free acceptance on the actual screen at the existing viewport/DPR matrix. Evaluate bounded review height, keyboard navigation, and whether two genuinely live fixtures can be supervised without scrolling back for prompts or switching terminal windows except when a real terminal approval is needed.

## Acceptance and stop conditions

- Pair each attachment separately. Mix Everyday Pi, Strict/interrupt-only Codex and unauthenticated or read-only clients. Show that command/expiry/revocation/re-pairing in one leaves the other unchanged; a captured grant/receipt/nonce submitted at the wrong endpoint must authorize nothing.
- Change read selection while editing, holding, releasing and interrupting; assert control identity never changes implicitly. Explicitly select control B while A is held; stale A releases are refused or discarded, never sent to B. Require independent native approval attribution and no browser approval affordance.
- Use barriers to replace the broker and the exact run at admission and dispatch. Drop one response and stop one broker while the sibling continues; verify no retry, no cross-dispatch and healthy sibling evidence remains visible. Confirm that normal completion does not become interruption evidence.
- Assert unchanged transport headers and negative origin/host/metadata tests on the composed listener. Reject any design needing a global mutation bearer, command-by-discovery or an unpartitioned browser credential. If the trust or process boundary cannot be made explicit, leave the work in its draft tranche instead of weakening either broker.

This synthetic acceptance is independent of the separately gated installed interruption experiment. Two live fixtures or an exact local stop do not establish later installed sibling progress.

See the [runtime acceptance matrix](develop-studio-multi-attachment-acceptance.md) for revision-bound evidence and uncovered cases.
