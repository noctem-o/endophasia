# COORDINATOR-LIVE-OBSERVATION-001 — proposal only

**No live Coordinator observation was implemented.** Coordinator continues to read project-scoped recordings from its mounted
store. A registration in Studio's joined broker registry establishes reachability of a broker, not project membership, ownership
of a store, admission to observe, or the right to send. A broker can join from a store Coordinator has never mounted.

## Three independent capabilities

| Capability | What it admits | What it does not admit |
| --- | --- | --- |
| Recorded observation | A verified, bounded projection of records in a specific mounted store and project. Every row carries stream/coverage and receipt or record time. | Live status, provider checks, outside-store access, or execution. |
| Live observation | A bounded, read-only view of observations already collected by an explicitly admitted attachment, scoped to one observer and approved fields. | Transcript, native identifiers, paired Studio cookies, prompts, stop, native approvals, earlier or replacement attachments, or other projects unless separately admitted. |
| Execution authority | The separately governed, existing request path and its grants, operator decision, and policy. | Recorded or live observation merely by possession of an execution grant. |

An observer with only live observation can monitor an admitted session without being able to send a single prompt. Consumers reuse
the DEVELOP field vocabulary and validation, never Studio pairing, controller proof, storage handles, or freshness labels.

## Recommended design

1. **Project and store binding.** The Coordinator host resolves its authenticated observer principal and authorized project
   against its current, verified store mount. Bind both a stable store identity (not a filesystem path) and the project identity
   attested inside that store. Include mount generation and project scope revision. Do not use names, Git remotes, claimed
   working directories, or the broker-advertised project as proof. Begin with the same store mounted by Coordinator; a foreign
   store is unavailable, even if it has a similarly named project. Do not silently mount a store or inherit access from membership.
2. **Attachment and incarnation.** Bind an opaque attachment identifier to the launch/incarnation, registration generation,
   native-session relationship as verified by the owning controller, and project/store association. A registration supplies
   routing information after admission, not authorization. On close, disconnect, unregister, replacement, or session change,
   invalidate the old binding and refuse a replacement until it is independently re-admitted. Do not transfer admission by
   attachment ID, session alias, or reconnect alone.
3. **Explicit observer admission.** Require an operator-approved, revocable association between the observer principal and that
   project/store/attachment incarnation, restricted to an enumerated field set and expiry. Bind the capability to the
   observation service audience and a read-only operation, with short-lived leases and a revocation generation. Present approval
   with the fields and expiry; begin with lifecycle and freshness, then coarse configuration or context only when explicitly
   admitted. Disallow wildcards, grants from discovery, grant translation, or implicit reuse of terminal or Studio authority.
4. **Broker projection, not proxy.** An observation-specific reader returns only bounded, approved fields from existing broker
   memory through a read-only port or capability, not a generic workbench dispatcher. No caller-controlled path, native method,
   additional adapter call, provider probe, arbitrary subscription fan-out, or store open. Native permissions can at most be an
   approved coarse pending count; never include a request handle, options, approval strings, or an action endpoint. Enforce caps
   on fields, string/array lengths, response size, read rate, concurrent work, and retention; strip arbitrary text, raw account
   and entitlement metadata, working paths, and credentials before scope projection.
5. **Admission at both ends of each read.** Validate caller, approved scope, revocation/expiry, mount and incarnation on request,
   then repeat on delivery. Correlate the response to a bounded deadline and exact registration generation. Reject late results
   from replaced, revoked or expired sessions, including replies that succeeded before the revocation became visible. Return
   deterministic failures without revealing whether an inadmissible project, attachment or field exists.
6. **Freshness and coverage.** Give each returned group a source, basis, scope, source receipt time, validity, and distinct
   projection-read time. “Read just now” never refreshes an old sample. Unknown, unsupported, expired, last-known, invalid, retired
   and missing stay distinct where the observer is entitled to know the difference. Recorded fallback, if permitted separately,
   remains explicitly recorded with its own source time and stream coverage. Never substitute it for a live unknown. A partial
   result names which admitted sources are unavailable without enumerating unadmitted ones; it cannot be promoted to complete.

## Failure and acceptance

| Event | Deterministic result |
| --- | --- |
| Unknown observer, unmounted store, wrong project, or absent field admission | No facts from the source. Uniform refusal or field unavailable within the authorized view; no probe or side effect. |
| Admission revoked or expired, broker removed, or launch replaced while a read is in flight | Discard the payload, zero the live view for that source, and never retry against a successor without new admission. |
| Deadline, saturation, corrupt or oversized report, or broken broker | Bounded unavailable result; no toggling authority and no inference call, account query or transparent fallback. |
| Recording missing, truncated, stale, corrupt, or unrelated | Expose only admitted recorded coverage with its limits, not a live status and not zero usage. |

First acceptance should prove the three capability domains against intentionally conflicting grants, including a live-only
observer refused by every execution/permission route, an execution-only holder refused by observation, and a recorded-only
observer refused by a foreign joined broker. Exercise revocation races, restart/mount changes, replacement, delayed replies,
clock skew, incomplete coverage, malformed and oversized inputs, and bounded fan-out. Audit what can be inferred from refusal,
redaction, logs and timings. Treat everything here as **proposed** until separately designed, authorized, implemented and tested;
no installed-runtime, E4 or Claude gate is closed by this handoff.
