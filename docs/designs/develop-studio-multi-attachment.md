# One Studio window, independent live attachments

**Design tranche; not implemented.** Today a Studio window is served by one live broker. Recordings can sit in its rail and remain readable even if another stream is unavailable, but they cannot receive controls. This design does not change the frozen E4 or C4 result.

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
