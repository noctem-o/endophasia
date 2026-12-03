# One Studio window, independent live attachments

**Design tranche; not implemented.** Today a Studio window is served by one live broker. Recordings can sit in its rail and remain readable even if another stream is unavailable, but they cannot receive controls. This design does not change the frozen E4 or C4 result.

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
Writes also need an explicit same-origin JSON request with a bounded body; responses retain CORP, and the page has a local
CSP. The URL allows store reads and access to the broker protocol, not actions. Terminal-minted one-use pairing codes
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
