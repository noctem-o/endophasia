# The Endophasia-native cockpit

Status: **the observation bridge, a local read-only HTTP server, a first browser page and the `endo studio` command are
implemented** (`endo studio` is in published `0.1.0-alpha.2` with the earlier page and in the source tree with the newer React page; it is not in `0.1.0-alpha.1`) (a library, a transport, one screen and a launcher: [below](#the-observation-bridge-implemented),
[the server](#the-local-http-server-implemented), [the frontend](cockpit-ui.md), [Studio](studio.md)). The fork-era browser cockpit was removed with the vendored Pi fork: it was a client of Pi's private
Session-worker services over a fork-only listener and cannot run against a user-installed Pi
([pi-attach-inventory.md](pi-attach-inventory.md) §5). Its replacement is not a port. It is a cockpit over
Endophasia's own records, for any attached harness.

## What it is

A read-mostly operator view served by Endophasia, whose only sources are Endophasia's durable records:

| Panel | Source |
| :--- | :--- |
| Runtime identity and changes | harness registry: current and previous fingerprint, last change, notification |
| Capability state | latest `endo.capability-state.v0`, each capability with its classification, limits and the evidence it rests on |
| Session timeline | `endo.event.v0` stream: lifecycle, tool activity, queue counts, compaction, process exits and reconnects |
| Durable entries | `session.entry-observed` with opaque source references; leaf moves |
| Usage and metrics | per-entry usage and session totals, as reported |
| Evidence | evidence records and their content-addressed transcripts |

## Rules it must keep

- **A projection, never an authority.** It renders recorded state. It holds no runtime connection and no truth of its
  own; reloading it from the store must give the same view.
- **Gaps stay visible.** A capability that is unverified, partial or unavailable is shown as such with its reason; a
  live-event gap between process instances is shown as a gap.
- **Controls only through the attachment.** Steer, follow-up, stop and configuration controls are offered only for
  capabilities the current state admits, and they go through the same attachment service the CLI uses. The cockpit
  shows acceptance and, separately, whatever effects later records show.
- **No harness management.** It never offers to install or update a harness. A runtime change appears as the same
  neutral notice the CLI prints.
- **The live study stays explicit.** Starting one is a deliberate, confirmed action that says it may cost money.
- **Local by default.** Loopback only, an unguessable per-launch URL, a strict content-security policy (the
  properties the removed cockpit host had, which are worth keeping).

## First slice (acceptance)

The bridge, the server and the frontend exist (below, and [cockpit-ui.md](cockpit-ui.md)); the frontend's refresh is explicit, as the
server's cost requires (item 2).

1. `endo studio [<root>]` serves a static page and a read-only JSON API over the store and registry ([studio.md](studio.md)). (From a
   checkout, `npm run cockpit -- <root>` serves the same page and API through the same host module.)
2. The page shows identity, the last change notice, capability state with reasons, and a session timeline. It updates when
   the operator asks (Refresh, a page of the timeline), not as events are appended: every read re-validates the whole log
   (see the measured cost below), so there is no polling, and a push channel is a separate design.
3. A test replays a recorded store (`research/pi-conformance/1.0.0` can seed one) and checks that the API output equals
   a projection computed directly from the records.
4. No import of any harness package; the boundary guards cover the new directory.

Controls and multi-attachment views come after the read-only slice has survived real use.

## The observation bridge (implemented)

A harness-neutral, read-only layer that turns existing durable records into deterministic, validated, versioned
presentation data. It is a library; it serves nothing and renders nothing.

```text
canonical records (event log, harness registry)
  -> cockpit/reader.ts            read-only store access, source conditions and watermarks
  -> cockpit/projections/*.ts     pure functions: validated records in, contracts out
  -> protocol/cockpit.ts          versioned contracts and their validators
  -> cockpit/snapshot.ts          the API a transport calls (re-exported by cockpit/index.ts)
```

**Contract ownership.** `protocol/cockpit.ts` owns the wire shapes and imports only the protocol. Projections are derived
data, not evidence: they are never written back, are not in the durable-schema catalogue, and still follow its rule
(`docs/schema-compatibility.md`): a closed record rejects unknown fields and an unknown version is `unsupported-version`,
never partially read.

| Output | From | Contains |
| :--- | :--- | :--- |
| `endo.cockpit-runtime-identity.v0` | one attachment's registry | latest fingerprint, the latest different one, last change, last notice, notes on records that disagree |
| `endo.cockpit-capability-state.v0` | the same registry | the latest recorded state verbatim, the evidence each entry cites, its limitations, derived `limits` where records disagree |
| `endo.cockpit-session-timeline.v0` | the event log | a bounded window in storage order, flags for interruptions, discontinuities, anomalies and unrecognized records |
| `endo.cockpit-snapshot.v0` | all of the above | the timeline window and one runtime view per attachment, `consistency: "independent-sources"` |

Every top-level record names its `source` (domain, condition, watermark) and carries a `projectionVersion`. The same
validated inputs under the same projection version give byte-identical canonical JSON: no clock, random id, root path or
host detail enters a result.

**Read-only guarantees.** The reader opens the event store and each registry only with `{ readOnly: true }`: it creates
no directory, cuts no torn tail, writes nothing, and never reparses a frame file itself. It probes the path first,
because the stores' own read-only open reads an absent or unreadable log as empty. A source is exactly one of:

| Condition | Meaning |
| :--- | :--- |
| `absent` | nothing there (a registry may legitimately not exist; reading never creates it) |
| `empty` | the log exists with no frames |
| `readable` | every frame verified and validated |
| `degraded` | the verified prefix is served; a torn tail (length and a keyed token of its bytes reported) or a frame that failed verification (`sealedAt`) follows |
| `unopenable` | it exists but cannot be opened (invalid record, unknown version, unreadable or dangling path); the bounded error is reported and nothing is projected |

A torn tail is also what a live writer's append in flight looks like to a reader. It is reported as `degraded`, not
guessed to be a crash, and a later read may find it complete. Every read reopens and validates the whole log, so cost is
proportional to the log; the page bounds what is returned.

**Independent histories.** The event log (storage-order sequence), each attachment's registry (an append-only record
history with no cursor) and the cognition graph (its own revisions; not read by this bridge) share no sequence and no
atomic boundary. Sources are read one after another: the event log first, then registries in code-unit order. A snapshot
says so (`consistency`) and carries each source's own watermark:

- event log: `{ length, lastEventId, prefixDigest, keyId }`. The digest binds the **complete contents** of the events read,
  in storage order. Internally a chain is computed (the sha256 over one line per event, each line the lowercase hex sha256
  of the event's canonical JSON followed by `"\n"`); the chain commits to content the timeline withholds, so it is never
  published. What is published is `HMAC-SHA256(key, canonical JSON of { purpose: "endo.cockpit.event-prefix.v0", length,
  chain })`; an event replaced under the same id with another kind, coordinates, payload or time changes the chain and so
  the token. `storageSequence` is the 1-based append position and the only ordering of the timeline; producer `sequence`
  and recorded `at` are shown and order nothing.
- registry: per-kind counts, last ids and a `contentDigest` of the records, plus `keyId`. There is no incremental cursor,
  so any difference means re-reading that attachment. A registry with records is committed to by `HMAC(key,
  { purpose: "endo.cockpit.registry-content.v0", content })`; a registry with none commits to nothing, so its digest is
  the fixed unkeyed constant (below).

**The digest key (a contract of this version).** A plain hash of data the cockpit withholds is a confirmation oracle: a
reader who knows the surrounding envelope can enumerate guesses for a low-entropy hidden value until the hash matches, and
a second unkeyed hash or a public salt does not change that. So every value the bridge publishes that is derived from
withheld bytes is a keyed token under a key the **caller supplies explicitly**: `digestKey` on every read, a second
argument on every projector and on the freshness check. The library creates no key, loads none, reads no environment and
writes nothing (`loadOrCreateEndoDigestKeyV0` and `endoDigestKeyFromEnvironmentV0` are not reachable from `cockpit/`; a
test pins that); a host loads an existing key at its own boundary and should use one dedicated to the cockpit, not the
evidence-comparison key (tokens are domain-separated by `purpose`, but a dedicated key keeps the two apart). A public
fixture key may be supplied for synthetic data, but only a PINNED one (a committed fixture key, or the synthetic `cockpit-fixture`
key: round 29); it offers no secrecy, and its id is its name, so a reader of any source sees that. Key material is never serialized: sources record only `keyId`. The
keyed tokens are: the event prefix digest, the registry content digest (when it has records), a torn tail's `digest`
(`purpose: "endo.cockpit.torn-tail.v0"`, over its length and plain hash), identifier and kind aliases
(`endo.cockpit.id-alias.v0`, `endo.cockpit.kind-alias.v0`), and the stored identity digest (which covers the real path),
configuration digest (the user's configuration) and supporting transcript digests where they are presented
(`endo.cockpit.identity-digest.v0`, `-configuration-digest.v0`, `-supporting-digest.v0`); equal stored digests give equal
tokens under one key, so every comparison between views holds, and the stored evidence is unchanged. Digests of data that
is itself shown or public stay as they are (the entrypoint file's sha256, an ACP session reference, keyed tool-argument
digests that are already HMACs). Determinism: the same source data, projection versions and key give byte-identical
output; another key gives other tokens and aliases. A read without a usable key throws a `TypeError` before touching the
disk (it is a usage error, not a source condition); a projection under a key other than the one in the source's
watermark is refused. `checkEndoCockpitSourceFreshnessV0` checks the key first, before the source is opened: no key, or another admitted key
(round 29), yields `digest-context-differs` and never `unchanged`, `shrunk` or `diverged`, while a supplied key a cockpit read does
not admit is a `TypeError`, as for every read (round 30). A snapshot's sources share one `keyId`.
Residuals, stated rather than claimed away: an empty registry commits to nothing, so its digest is an unkeyed constant; a
key holder can still confirm a guess (the key is the secret); a public key's id is its name, so the cockpit admits a public key only when its name is pinned to the fingerprint of its bytes (round 29), and a
forged key object, which can claim any id and fingerprint, is outside the trusted-key contract; tool-argument
digests under a public fixture key are confirmable (producer policy keeps public keys to fixtures, and the `keyId`
shows it); the entrypoint file's sha256 is kept (it hashes a public artifact whose size is shown beside it).

**What changed in `.2`.** `watermark.keyId` is new on both source kinds; `tornTail.sha256` is `tornTail.digest` (keyed);
`prefixDigest`, `contentDigest` (with records), identifier and kind aliases and the stored identity, configuration and
supporting digests are keyed tokens; `digestKey` is required on every read (`readEndoCockpitEventLogV0`,
`readEndoCockpitRegistryV0`, the timeline, runtime and snapshot reads) and is a required argument of the three projectors
and of `checkEndoCockpitSourceFreshnessV0`, which gains the outcome `digest-context-differs`; every projection version is
`cockpit-*.2`, so a held `.1` record fails the exact match. These are changes to a contract not yet released.

**What changed in `.3`.** A content-addressed evidence id (`endo.evidence.<name>.<64 hex>`: a runtime fingerprint, a change, a
notification, a capability check, an intervention) is the sha256 of a body that can contain withheld facts (a fingerprint's
real path, the identity and configuration digests, a check's expected and observed values), so it is a commitment to them
and, like the identity digest, a confirmation oracle for a guessed body. It is therefore never presented as it is: wherever
it occurs (a reference, a watermark's last id, a state's fingerprint, an evidence dependency, a change observation, a
`derivedFrom`, a `harness.attached` or `harness.runtime-changed` field) it is presented as its keyed alias
`endo.evidence.withheld-<32 hex>`, the same value for the same id everywhere under one key. `harness.attached.identityDigest`
is presented as the same keyed `identity` token the registry views carry (a malformed value is withheld, not shown). The
public-id grammar of the wire refuses a raw content-addressed id, so a serialized page carrying one is rejected; as with
every keyed value, the wire cannot prove a token was made under a particular key, only that no raw commitment is present.
Event ids (a hash of the runtime's own session and entry identifiers, themselves runtime-chosen opaque values) are not in this family: ids the runtime chose (event, entry, tool-call ids) are admitted by shape and content only, which is a stated residual, not a guarantee.
Every projection version is now `cockpit-*.3`; a held `.2` value or watermark fails the exact match, and its fingerprint ids
would read as changed, which is the safe direction. Also tightened in `.3`: ids are unique across all five record kinds,
a timeline window's first consumed position is always presented, a `foreign-attachment-record` or `duplicate-record-id` note
names exactly one record, and `usage` on an ineligible message counts as withheld.

Three more relationships between public values are decided by the wire (no output changes, so no version change):
`withheldFields` is at least what the presented fields prove was left out (a field read from a nested payload path, or a
value replaced by the withheld text, leaves its top-level key unpresented; distinct keys only; it is a lower bound, since an
absent `usage` or a payload key the entry never mentions proves nothing); a registry watermark names no id as the last of
two kinds (ids are unique across kinds, and keyed presentation keeps equal ids equal); and a `foreign-attachment-record` or
`duplicate-record-id` note never names, by its complete reference, a record the same projection presents as a view (the
current fingerprint, previous different fingerprint, last change, last notice, the state, or a cited evidence record). The
wire does not decide whether a discarded record was really foreign or repeated; that needs the records. A direct projector
given records whose watermark repeats one id as the last of two kinds (a source no registry can produce) throws a
`TypeError` rather than return a projection its own validator refuses; no replacement id is invented. A repeat that is not
the last record of its kind still yields the note.

Four more relationships the presented values decide, again with no output change and so no version change (validators only).
A notice with `counts.change === 0` requires exactly one `notification-change-missing` note (with changes recorded, whether
the named one is among them is not decidable from the view, and the note is not demanded). An admitted capability whose
state names a fingerprint, with `counts.fingerprint === 0`, requires `state-fingerprint-not-recorded` (in a nonempty history
an older record may exist, so it is not demanded). The latest record of a kind is the latest *kept*: the highest position
the foreign/duplicate notes do not name (none, when all are named), and, when that is the watermark's last position, it
carries the last id; a discarded tail relaxes only that. Capabilities citing one evidence record show the same evidence view
and the same limitations; their `limits` agree where the record or the state decides them and may differ where the entry does (round 17). None of this verifies the records.

Five more, validators and one projector input (no output change, so still `.3`): an entry observation whose usage claim
is anything but "no entry details" proves its `details` object and so counts it in `withheldFields`; two presented records
of different references never carry one id (and no cited evidence id equals a fingerprint id the state names; one evidence
reference shown by several capabilities is one appearance); a cleaning note names each discarded position once, under one
code; a timeline page whose cursor lies before a known tail must advance (the direct projector throws on a window that
consumes nothing there, rather than invent progress); and a recorded runtime family in the reserved `withheld-` namespace is
presented as its keyed kind alias, like any other kind (the value changes only for a source that wrote that namespace, which
no producer does, so the projection version is not bumped: `.3` already reserved that namespace, so passing such a source value through was never valid). A lifecycle `runtime` field in that namespace is likewise withheld whole, and the snapshot validator applies the distinct-ids rule across an attachment's identity and capability views.

Four more, validators only (no producer or wire change, so still `.3`): a `harness.attached` runtime session reference replaced by the fixed withheld text proves at least one omitted `piSessionId`/`acpSessionId` key (counted once; a conflict between the two proves both omitted); the identity and capability views of one snapshot attachment must set aside the same fingerprint records for the same reasons (complete reference plus code, order-insensitive; other diagnostics are each view's own), and a capability state's `latestFingerprintId` must be the identity's current fingerprint id (null with none), while `fingerprintId` stays a possibly historical reference that is not compared; a state with any admitted capability must name a `fingerprintId`; a `runtime-disagreement` note cites at least two records at distinct positions; and one position of one kind carries one id wherever a view or snapshot names it (so a position cannot be both presented and discarded under two ids) (that their runtime families differ remains the source's to show).

Seven more (still `.3`: no producer output or wire shape changes; the projector now refuses an input its source does not describe, which is a precondition, not an output): a message's malformed `usage` counts its top-level key in `withheldFields`; with exactly one change kept a notice naming another change requires `notification-change-missing`, and with exactly one fingerprint kept a state naming another id requires `state-fingerprint-not-recorded` (several kept leave both undecidable unless a presented record of another kind owns the id, see round 16; "kept" is the watermark count less the positions the cleaning notes discard); a `duplicate-record-id` note follows the cleaner's id ledger (round 16) and `duplicate-capability` cannot appear with no capability presented; and when a snapshot's state names a fingerprint its identity view embeds (current, or the latest with another identity), the evidence limits `evidence-identity-differs`, `evidence-confidence-differs` and `evidence-reduced-identity` are required or refused by the same predicate the projector uses (a historical fingerprint the snapshot does not embed is never reasoned about); likewise `state-fingerprint-not-recorded` is refused when the state names an embedded fingerprint and required when every kept fingerprint is embedded and none is named. Both registry projectors now admit their input through one check (`admitRegistryInputV0`): the supplied records of ALL five kinds must be those the source's watermark advertises (counts, last ids, content digest, built by the reader's own `registryWatermarkV0`) under a condition that can hold them, or the projector throws `TypeError`; foreign and repeated records stay admissible and are cleaned and noted. A direct caller builds the advertised position with the exported `registryWatermarkV0`, the same construction the reader uses.

Round 16, validators only (`.3`: nothing a projector emits changes; five older tests asserted input no projector can produce and were rewritten). Ids are unique across all kinds of a registry, and the cleaner keeps one id ledger over the kinds in `ENDO_COCKPIT_REGISTRY_KINDS_V0` order, to which only KEPT records of an earlier kind (or earlier in their own kind) belong: foreign records and repeats never enter it, a state has no id. So: a notice naming the id of the presented current or previous-different fingerprint, or of the notice itself, names no change and requires `notification-change-missing` however many changes are kept (in a snapshot also an id cited as evidence); a state naming the id of a cited evidence record names no fingerprint and every admitted capability requires `state-fingerprint-not-recorded` (in a snapshot also the id of the presented last change or notice); a `duplicate-record-id` note is impossible when no earlier kept record can exist, must carry one of the earlier ids when every earlier kept id is exposed by the projection (presented views, the latest kept fingerprint a state names, the watermark tail of a kind the view cleans, and from round 19 every kept reference, presented or not), and cannot carry the id of a kept record presented after it; in a snapshot the two views' notes are checked together as the full ledger. A shown `details.*` field refutes the usage reason "the event records no entry details". An absent or unopenable registry carries only `source-not-projectable`: failing to observe records is not observing their absence. A `runtime-disagreement` note cites no discarded position and always the current fingerprint (the last kept fingerprint is its family's representative). Not decided from the wire, by design: ids of kept records the projection does not present, whether families actually differ, whether a historical fingerprint exists, and whether a notice's change is among several kept changes when no presented record owns its id.

Round 17, validators only (`.3`: nothing a projector emits changes; three test helpers that removed a state-level limit from a single capability were made uniform, since that is exactly the mutation now refused). Registry ids are unique across all kinds, so within a projection, and across both views of a snapshot attachment, one non-null id is one position: every reference outside the cleaning notes points at a kept record, and the latest kept fingerprint and the kept tails of the cleaned kinds are pinned (a disagreement note citing one id at two positions, or a limit citing the latest fingerprint at another position, is refused). Limits come from three places. Those of the state and its retained fingerprint history alone (`state-fingerprint-not-recorded`, the fingerprint references of `runtime-differs`, and the currency limits) are the same for every admitted capability, and a state whose named fingerprint is unrecorded cannot also cite it. Those of an evidence record and the state (`evidence-identity-differs`, `evidence-confidence-differs`, `evidence-reduced-identity`, `runtime-differs`) are the same for the admitted capabilities citing one record. Those of the entry (status, `requires`, classification, `evidence-record-missing`, `evidence-capability-differs`) may differ: the evidence view does not say which capability the record names, so at most one capability citing it may omit `evidence-capability-differs`, and any number may carry it. Unverified entries carry no limits and are not counted. Not decided from the wire: which capability a shared record names, whether runtime families differ, whether a historical fingerprint exists, and where an unexposed older kept fingerprint sits.

Round 18, validators and the source boundary (`.3`: nothing a projector emits changes; the one observable change is that the reader refuses to read, and no longer lists, an attachment whose name contains a reserved `withheld-` segment, a namespace `.3` already reserved for generated aliases, so such a name was never a valid output). Three notions are kept apart: a position a cleaning note discards, a record a kept reference establishes (existence and kind, never attributes), and a fact only the canonical source holds. No reference outside the cleaning notes may name a discarded position (this subsumes the earlier rules for presented views and disagreement notes, and covers the limit references of a capability). A kept reference of kind K with id X establishes that a kept K record owns X and that no other kind does, from either view in a snapshot: a notice naming an id a kept non-change record owns requires `notification-change-missing` (one a kept change owns forbids it); a state naming an id a non-fingerprint record owns requires `state-fingerprint-not-recorded` on every admitted capability; and a state naming an id a kept fingerprint owns (a limit or, in a snapshot, a disagreement note cites it by complete reference) forbids that limit and requires `evidence-reduced-identity` for every admitted capability whose cited evidence is carried from another fingerprint and reduced, because that is decided by the evidence side alone. The named fingerprint's own digest, confidence and runtime remain unknown unless its view is embedded. Inferences from a validated claim only add obligations or refusals, never discharge one. Attachment names are never aliased: the reader (reads and discovery), `admitRegistryInputV0` and the wire validator all refuse a name with a reserved segment. Not decided from the wire: a named fingerprint's attributes when it is not embedded, the kind of a duplicate note's owner when its candidates span kinds (round 19 decides it when they share one), which capability a shared record names, and whether runtime families differ. Deferred: the producer name admitted after a colon may itself begin `withheld-`.

Round 19. A runtime family, a capability name and an event kind are dotted kinds in the protocol's kind grammar (lowercase segments, at most 128 characters), and `fingerprintId`, `previousFingerprintId` and `currentFingerprintId` of a timeline entry are evidence identifiers (`endo.evidence.*`): the registry validators of `protocol/harness.ts` already require both (`isWellFormedKindV0` for a record's runtime, an evidence id for a fingerprint), every producer writes them (`pi`, `acp`; `endo.evidence.pi-fingerprint.*`), and the timeline policy now says so. The projector now withholds (or, for a kind, aliases) a source value outside that contract instead of presenting it, and the validator applies the same field policy; the durable event store validates the envelope, not the kind-specific payload, so such values could be stored. `.3` is kept as a judgment call: a conforming source's output is byte-identical, and what changes is the output for a stored payload outside that existing contract (a lifecycle runtime that is not a kind, a fingerprint reference of another namespace), which is now withheld, as with the reserved runtime family of round 13. Direct projector input also changes in one way: an event kind, capability name or runtime outside the grammar is presented as its keyed alias where it used to be presented raw and refused by the projector's own validator (a TypeError); the durable store's envelope check keeps such a kind off the durable path. Duplicate notes: a valid `duplicate-record-id` note says an earlier KEPT record owns its id; when every record that could be that owner (by the cleaner's kind order, with discarded positions removed, and every position of a kind the view does not clean) has the same kind, that kind owns the id, which feeds the same cross-kind rules as a kept reference (a state naming it is a recorded fingerprint, or not one; a notice naming it names a change, or not). No position and no attribute is inferred, and a note that fails the ledger scan contributes nothing. Kept references at unpresented positions now also count as evidence for the ledger rule, so a duplicate cannot be contradicted by a kept record of another kind that carries its id. Not decided from the wire: the owner's position, and its kind when the candidates span kinds.

Round 20 (`.3` kept, as a judgment call: a conforming reader's output is byte-identical; what changes is which direct projector input is accepted and, in the snapshot validator, which already-unproducible snapshots are refused). Source commitment: when the timeline projector is given the whole prefix of the log (it begins at the start and reaches the source's declared length) it recomputes the prefix digest from the ORIGINAL stored events under the caller's key and refuses input whose source advertises another (a `TypeError`, as every other input contradiction). The construction is the reader's own and is shared (`eventLogPrefixDigestV0`, exported from `cockpit/`): one line per event in storage order, every event of the window framed, a repeated id included (the lowercase hex sha256 of its canonical JSON and a newline), the sha256 of the lines, and the keyed token of `{ length, chain }` under the event-prefix purpose; the reader streams the same lines into one hash. A window that begins later, or stops short of the declared length, lacks events the digest covers, cannot be checked and is not refused; the serialized timeline and snapshot contracts hold only privacy-reduced entries and stay shape-only on the digest. A caller that supplied a complete window with a made-up digest was accepted and is now refused (the one observable change; the test fixtures that did so now model a reader), and so is a complete window holding an event canonical JSON cannot serialize, which the reader could not have digested. Duplicate owners: the candidates for the owner of a `duplicate-record-id` note are the earlier kept positions (the cleaner's kind order, discarded positions removed, every position of a kind the view does not clean) whose id is not shown to be another; the validity of a note is unchanged, and the candidate kinds can only shrink, so a kind-only owner is established more often and only ever adds obligations or refusals (the owner's position, and its kind when candidates still span kinds, stay open). Runtime families: the state and its evidence present no runtime, so the snapshot decides only a relation between the fingerprint the state names (H) and the latest one (L), from the identity's `runtime-disagreement` note, which cites one fingerprint per distinct family (the latest kept of each; no note means one family). The note citing both H and L says their families differ, so the state's single runtime differs from at least one of them and every admitted capability carries a `runtime-differs` citing a fingerprint, H or L, which one is not on the wire, and a limit citing only the evidence record does not count. H a kept fingerprint the note does not cite, with no cited fingerprint besides L possibly after it, has L's family (its representative is a later cited fingerprint): the limit cites H and L together or neither. Anything else establishes nothing, and two different ids never do. No raw family is inferred. Not enforced: that relation when no kept reference shows H (nothing then shows it exists or where it sits), and when a cited fingerprint other than L may come after an uncited H; the models show the note's reference order, which records the order in which families first appear, would decide some of those cells. Not decided from the wire: the facts listed in earlier rounds. These are checked by bounded exhaustive models (`tests/endo-cockpit-twentieth-model.test.ts`): histories against mutations of content, order, key and token; small registries against the owner kinds the wire leaves open; and every assignment of hidden runtime families to small registries, where each snapshot the real projectors produce is accepted and what no assignment produces is refused except in declared cells.

Round 21, validators and one producer rule (`.3` kept, as a judgment call: nothing a conforming source produces changes, with the one exception below). Cost: a validator's work is bounded by the representation it is given, never by the cardinalities that representation declares. A watermark's record counts are untrusted (a few bytes can state a count near `Number.MAX_SAFE_INTEGER`), so no validator walks, allocates or names a position that is not itself supplied. The duplicate-record scan is therefore sparse (`protocol/cockpit-ledger.ts`, internal and not re-exported): per call it sorts the supplied discarded positions and the supplied shown positions of each kind and records, per id and kind, the lowest non-discarded and highest shown position carrying it; per note it visits the four kinds that carry an id in the cleaner's order, up to the note's own, and counts the candidate predecessors of a kind by subtraction, `upto - discarded below - shown below` (two disjoint subsets of `[0, upto)`, so nothing is subtracted twice and every term stays a safe integer), plus the positions shown with the repeated id. Time is O((D + E) log (D + E)) to build and O(kinds log (D + E)) per note, space O(D + E), for D discarded and E shown positions; nothing depends on a count. The old enumerating scan is kept in the tests as the specification and agrees with it exhaustively for small counts, on seeded random registries with defensive entries, and at any larger count. The same audit found three paths that were quadratic in the number of supplied items (every pair of presented views compared with the full reference grammar re-run for each pair, a scan of the earlier capabilities for each cited evidence record, and a pairwise check of the references of one disagreement note); they are now linear (2000 capabilities took 37 s and take 0.15 s). Checked and linear: the timeline's session summaries (10,000 entries in 10,000 sessions take 0.13 s; 200,000 summaries beside one entry, 0.54 s), the freshness check (it digests at most the events of the real store), and validators fed deeply nested or very long replacement values at every path of a canonical view (no exception, no stall). Deliberately not changed, with the measurement: the URL-scheme pattern of the shared text policy is quadratic in the length of ONE string, and every caller bounds the string first (256 characters for a presentable label, 128 for a kind, the identifier grammar for an id, all ASCII). Its worst case is a label of 256 compatibility characters such as U+2167, which fold under NFKC to 1,024 scheme characters: 0.83 ms (0.11 ms for 256 ASCII letters), so about 3 s for a megabyte of such labels, linear in what is supplied. Producer rule: the two members of a tool event's keyed digest are shown together or not at all, and not only when the parent is a well-formed digest but when both members are presentable text, so a key id the text policy flags (a public key's name is any lowercase slug, and `sk-` followed by sixteen characters is one) omits the pair where it used to show the digest beside an unavailable key id. The shared field policy then refuses an unavailable form for any member of a keyed digest, so a validated entry cannot hide the comparison domain of a digest it shows; this is the one observable change in producer output, and only for such key ids. Three changes to what is accepted or produced, for the owner to weigh against keeping `.3`: the producer omits a keyed-digest pair whose key id the text policy flags (it showed the digest beside an unavailable key id); the validator refuses an unavailable member of a keyed digest; and direct projector input whose fingerprint confidence contradicts its facts is refused by the projector's own validation (a `TypeError`), where a registry cannot hold such a record. A fingerprint view's confidence must agree with the facts it shows: `strong` exactly when the entrypoint and the reported version are both recorded (the durable rule), where a claim unavailable for the recorded-gap reason is a missing fact and a version withheld by the privacy policy is a recorded one; a change observation's confidence is not tied to its version by the protocol and is not checked. Not decided from the wire: the facts listed in earlier rounds.

Round 22, source discovery (`.3` kept: no field, source condition, note code or wire shape is added or changed, and a root whose entries can all be classified gives byte-identical output; the default set of runtimes in a snapshot grows only by runtimes whose conditions `.3` already defines and an explicit selection already emits). Failing to inspect a listed source is not evidence that it does not exist. Discovery (`listEndoCockpitAttachmentsV0`, which a snapshot uses when no attachments are named) lists a name the harness directory holds when it is a well-formed dotted kind, is admitted for presentation, and is not proven not to be a directory by one `stat`. A name whose metadata cannot be read (a dangling or looping link, a directory that can be listed but not searched) is kept, and discovery classifies nothing: the registry reader's own read does, with the classification it always had (`path-dangling-symlink` for a dangling link, `path-unreadable` for the rest), and the runtime carries `source-not-projectable` and no watermark. Only a file or a link to a file is left out, as before, and name admission still comes first, so an inadmissible name is left out whatever it is. Listing and reading are two observations of a store that can change between them, and are not presented as one: a listed name that is gone when read is `absent`, one that has become a file is `path-unreadable`, one that has become a registry is read, and the next snapshot lists again. Cost: one `stat` per listed name, as before; no `readlink`, `lstat` or other call is added. Not covered: a `harness` directory that is itself a dangling link is reported by the operating system as not found, exactly as an absent one is, so nothing is listed and no attachment exists to carry a condition; reporting it would need a source condition for discovery itself, which `.3` does not define.

Round 23, the reserved namespace on the wire (`.3` kept: no producer changes, a conforming source's output is byte-identical, and the branch is unreleased, so no persisted `.3` output exists to break; what changes is which serialized input the validators accept). A segment beginning `withheld-` belongs to the presentation layer: a source value in it is never presented as written. A wire value is therefore an admitted source value or exactly what the generator emits in its place, and nothing else in the namespace. The generated forms are three, one per context, and are checked apart: an identifier alias is `endo.<namespace>.withheld-<32 lowercase hex>` with the local part that one segment and no other (`isEndoCockpitGeneratedIdAliasV0`, the namespace the source identifier's own, `evidence` for a value that was not an identifier); a bare kind alias, the form of a runtime family or a capability name, is `withheld-<32 lowercase hex>` (`isEndoCockpitPublicKindV0`); a timeline event kind carries it wrapped as `other.withheld-<32 lowercase hex>` and never bare (`isEndoCockpitPublicEventKindV0`). `isEndoCockpitPublicIdV0` is the source-admitted identifier or the generated one, and `isEndoCockpitSourceIdAdmittedV0` (what the generator calls) is defined first and excludes the reserved namespace, so the two sets cannot overlap. An attachment is never aliased and is checked as a source name alone, in a source and in a reference. Refused: a reserved segment with another token (`withheld-not-a-token`), a token of 31, 33 or 64 digits, uppercase or non-hex digits, an alias beside another segment or beside a second alias, `foo.withheld-…` as a label, the event form as a bare label and the bare form as an event kind; accepted as before: `xwithheld-a`, `withheld` and every other string outside the namespace. This is shape, not authentication: `withheld-` and 32 hex digits that no key made cannot be told from ones it did, and nothing here reconstructs the withheld value or the HMAC input; the wire proves the shape, not the origin. Not implemented, with the reason: a request to refuse an unavailable claim for an identifier field (`fingerprintId`, `previousFingerprintId`, `currentFingerprintId`). The premise, that a valid identifier is always shown or aliased and a malformed one omitted, does not hold: these fields admit an evidence identifier only, so an identifier of another namespace, or an evidence identifier too long to present, is withheld whole, and the durable store accepts such payloads (an event payload is not validated per kind). The wire cannot tell that claim from a replaced one, since the value it hides is not on it, so refusing it would refuse canonical output (a timeline read would throw); the claim stays confined to the fixed withheld text and the counter must account for the key. Tests pin this against a real store.

Round 24, the order of a `runtime-disagreement` note (`.3` kept: validator only, the projector is untouched and a conforming source's output is byte-identical). The projector's families are one map in insertion order: every kept fingerprint first, a repeated family keeping its first position and citing its latest fingerprint, then each kept change whose family is new, in index order and never overwritten. So the note's references are the fingerprints' and then the changes', and the changes' indices strictly rise; a fingerprint after a change, or changes out of order, is no projection's and is refused. The order within the fingerprints is the first appearance of each family and its indices need not rise (fingerprints A, B, A cite `[2, 1]`), so no index rule is placed on them: it is only partly decidable from the wire (a fingerprint reference at position `p` among the fingerprints has an index of at least `p`), and round 25 enforces that bound. Checked exhaustively at small sizes rather than argued: every pattern of equal and distinct families across up to three fingerprints and three changes, in every split, is projected (the projector checks its own output), compared with the note restated from the rule, and every adjacent swap of a fingerprint with a change after it, or of two changes, is refused.

Round 25, the order of the fingerprint references (`.3` kept: validator only, the projector is untouched and output is byte-identical). The j-th fingerprint reference of a `runtime-disagreement` note, counting from zero, has a registry index of at least j. Why it is true of every projection: the family inserted j-th is first seen at the j-th kept fingerprint or later; the note cites its latest kept record, which is no earlier; and a kept record's index is at least its position among the kept, since the kept indices are strictly rising non-negative integers and a set-aside record only widens the gap. A repeat of a family moves its cited record later, never earlier, and does not move the family, because replacing a map value keeps its insertion position. It is checked in the existing pass over the note's references, so its cost is the number of references supplied. It assumes nothing about the order of the indices: fingerprints A, B, A, A cite `[3, 1]`, and A, B, C, B, A cite `[4, 3, 2]`, and both are accepted. It is necessary, not sufficient, and does not authenticate a note: it cannot tell `[3, 2]` (a family seen at 0 and 3, another at 1 and 2, which a registry produces) from an impossible order, and it does not reconstruct which family a reference belongs to. With set-aside fingerprints the exact bound is the j-th *kept* index, which round 26 enforces (a set-aside fingerprint at 0 and then A, B give `[1, 2]`, and `[2, 1]` passed the ordinal bound, 1 >= 1, though no registry produces it). Checked against the projector over every history of up to five fingerprints, every subset of them set aside, and every pattern of equal and distinct families (278), and every adjacent swap that breaks the bound is refused.

Round 26, the kept ordinal (`.3` kept: validator only, the projector is untouched and output is byte-identical). The j-th fingerprint reference of a `runtime-disagreement` note, counting from zero, is a kept record of rank at least j: its registry index less the number of discarded fingerprints below it is at least j; equivalently its index is at least the j-th kept index. Why it is true of every projection: the family inserted j-th is first seen at the j-th kept fingerprint or later; the note cites its latest kept record, which is no earlier; and the kept indices rise strictly, so the cited index is at least the j-th kept one. A foreign record or a repeated id only changes which positions are kept, a repeat of a family moves its cited record later and never moves the family, and a note that cites more families than there are kept records is refused because the j-th kept index then lies at or past the declared count. The rank is a binary search over the discards the cleaning notes name (`endoCockpitBelowV0`, the helper the duplicate-record scan already uses), after a numeric sort of them: O((D + R) log (D + R)) for D discards and R references, nothing walked between positions and nothing sized by the declared count, so a count of `Number.MAX_SAFE_INTEGER` costs what 3 does; the cleaning notes are first checked to name distinct positions below the declared count, and the one subtraction is of safe integers (an index less a number of discards no larger than it). It does not rank the references by anything else: descending indices remain accepted (a set-aside fingerprint, then A, B, A cites `[3, 2]`). Checked against an independent oracle of the notes a registry can produce, over every history of up to five fingerprints, every subset set aside and every family pattern (278): no order a registry produces is refused, and every order whose j-th reference is below the j-th kept index is. The bound is necessary, not sufficient, and does not authenticate a note: it cannot tell `[3, 2]` from an impossible order and does not reconstruct which family a reference belongs to. **Deferred for the owner (not enforced):** the exact condition on the cited kept ranks `Q_0 … Q_{m-1}` of a registry with `n` kept fingerprints. A note is one a registry can produce exactly when (1) the ranks are distinct, (2) `n - 1` is among them (the latest kept fingerprint is cited), (3) the greedy first occurrences exist, `p_0 = 0` and `p_j` the least position above `p_{j-1}` that is not another family's `Q_k`, with `p_j <= Q_j`, and (4) every position of `[0, n - 1]` outside the `p`'s and `Q`'s lies strictly inside some `(p_j, Q_j)`. It was confirmed against an enumeration of every registry of up to nine kept fingerprints (no mismatch) and is checkable with the same sparse ranks in O((D + R) log (D + R)); the rank bound alone still accepts about 1.7 times the producible orders at eight kept fingerprints (2,047 against 1,190), and the first order it wrongly accepts is `[f1 f3 f2]` with four kept and nothing set aside (positions 0 and 1 are one family, so the next families first appear at 2 and 3 or later, yet the last is cited at 2). The earlier wording, that every kept position must lie inside some family's span, omitted the first-occurrence constraint and was not exact. It is not implemented here: whether to implement it or to accept the documented residual is the owner's decision.

Round 27, the text policy and an address with no scheme (`.3` kept: a judgment call, and **output changes**: a value holding these forms is now withheld where it was presented, and a value an earlier build presented that holds one is now refused by the validators; no wire field or shape changes). The policy flagged `scheme://host` only, so `failed connecting to 10.0.0.5:8080` and `host db.internal:5432` were presented whole in a capability reason, a notice title, a version or a timeline string. The evidence that text is an address is a port or an IP-literal shape, never a dot alone, because the same predicate gates kinds, producers, identifiers, versions and names, whose grammars are dotted. Withheld whole, by the fixed text and never partly rewritten: (1) an IPv4 address, four octets of 0 to 255 in canonical decimal, with or without a port, not part of a longer number or name (a dot or letter or digit before it, or a letter, digit or dot and digit after it, makes it a five-part version or a dotted id; `10.0.0.256` and `01.02.03.04` are not addresses); (2) `localhost`, or a dotted name of letters, digits, hyphens and underscores whose last label starts with a letter, then `:` and a port of 1 to 65535 without a leading zero (so a model tag such as `llama3.1:8b` is not an endpoint, and neither is a model id ending in `:0` such as `meta.llama3-70b-instruct-v1:0`, because port 0 is not evidence; an IPv4 address is withheld whatever follows it); (3) an IPv6 literal, bare or bracketed, with a port or zone or without, found by a small parser over each run of letters, digits and colons (eight groups of one to four hex digits, or fewer around one `::`, at most 39 characters, so `std::vector`, a clock time and a MAC address are not matched; a run with no decimal digit needs at least three groups, see round 28). Tested on the text as written and on its NFKC form, so fullwidth and mathematical digits are seen. **Fails closed on purpose, with no exception list:** a four-part dotted number of octets up to 255 (`1.2.3.4`, which may be a version) and a source reference such as `server.ts:42` or `config.yaml:3:7`, which has the shape of a dotted host and a port, and a dotted model id ending in `:1` or `:2` (`anthropic.claude-v2:1`). **Not detected, and pinned by a test so a change is deliberate:** a single-label host and port (`db:5432`, the shape of `key:value` and of the admitted `prefix:name` producer), a dotted name with no port (the shape of a kind or a package), an IPv6 literal glued to a word by a colon, a MAC address, shortened (`127.1`), integer, hexadecimal, octal and dashed IPv4 spellings, a name with a trailing dot or a port with a leading zero (`db.internal.:5432`, `db.internal:08080`), `:::8080`, decimal digits outside ASCII (NFKC does not fold them), obfuscated forms such as `10[.]0[.]0[.]5`, a character NFKC does not fold to ASCII (an ideographic full stop), Unicode hostnames, and an address inside a longer dotted identifier. It is a heuristic for free text an author wrote, not a secret scanner, and a pass certifies nothing. Cost: the two new patterns start once per token (a lookbehind excludes a start inside one) and the IPv6 pass is one scan with constant work per run, so the predicate is linear in the text. A worst case found on the way and already present: the scheme pattern `[A-Za-z][A-Za-z0-9+.-]*://` rescanned a long token from every letter, so its cost was the square of the token's length (measured on one token of letters: 55 ms at 8,192 characters, 0.22 s at 16,384 and 0.86 s at 32,768, and a 262,144-character one did not finish in 25 s). It was **not reachable from the cockpit's own callers**, each of which bounds a string before the policy sees it (a presented text 256 characters, a label 256, a kind or runtime family 128, a name 100, an identifier's local part 256; round 21 recorded it as bounded per string and deferred the rewrite), but the predicate is exported and a caller that passes unbounded text reached it; this is hardening of that function, and the round-21 deferral is superseded. It is now anchored at the start of the run of scheme characters and matches exactly the same strings (compared on every string of up to six characters of its alphabet). Measured on 24 hostile shapes (long digit and dot runs, near-miss octets, 63-character labels, underscore labels, colons, unclosed brackets, near-IPv6, clock times, scheme characters) at 262,144 and 1,048,576 characters: four times the text costs four times the time (ratios 3.7 to 4.3), at most about 120 ms for a megabyte (repeated clock times, the slowest, which reach the IPv6 parser's split on every run).


Round 28, two provenance bounds, a letter-only IPv6 literal, and a finding not implemented (`.3` kept: findings 1 and 2 are validator-only and the projectors are untouched; finding 3 changes the text policy, so **output changes** for a value holding a letter-only IPv6 literal of three groups or more: it was presented and is now withheld, and a value an earlier build presented that holds one is now refused by the validators; no wire field or shape changes). One small local helper, `exposedKeptPositions`, serves the first two: the kept positions of a kind that the references of a view show, each with the id its reference carries. Only a reference outside the cleaning notes, below the declared count and not at a discarded position counts, so a forged reference cannot enlarge the set; it holds only kept positions, so as many as the retained count means it IS every kept position of the kind, and the ids those references carry are then every kept record's id. One pass over the references and the discards, nothing sized by the declared count. A reference proves that a kept record of that id exists at that position, never which family it has or any of its attributes. Whether a kept record has an id is decided by the ids the references carry, not by an owner inferred from a duplicate note: what is inferred only ever adds an obligation and never discharges one. (1) **A notice's change.** The projector emits `notification-change-missing` exactly when no KEPT change carries the notice's change id. When the references the identity view shows (the last change, and the changes a `runtime-disagreement` note cites) are every kept change and none carries that id, the note is required; this replaces, and contains, the earlier rule for exactly one kept change. With a kept change shown by nothing, it may be the notice's, and the wire cannot tell (pinned). (2) **A state's fingerprint.** The capability projector emits `state-fingerprint-not-recorded` exactly when no kept fingerprint carries the state's id. The two views of a snapshot read one registry (the same source, the same fingerprint cleaning), so the references of both, including those of a `runtime-disagreement` note, are positions of the same records; when they are every kept fingerprint and none carries the id, the limit is required of every admitted capability. A state naming a fingerprint the note cites but no view embeds is recorded and the limit is forbidden, which is why the decision rests on the ids the references carry and not on the embedded views alone. (3) **IPv6 of letters only.** A run of hex groups with no decimal digit is withheld only when it has at least three groups, which every complete eight-group literal does (`dead:beef:cafe:babe:dead:beef:cafe:face`, `dead:beef::cafe`), or when it stands in brackets before a port (`[dead::beef]:443`: the port is the evidence, as for a host name; a bracket with no port is a slice, `x[a::b]`). A two-group form with neither (`dead::beef`, `a::b`, `abc::def`) is code notation as often as an address and is presented, a documented residual. Fail-closed with the existing digit rule: a Python slice such as `x[1::2]` is a valid IPv6 literal and is withheld, as is an eight-group hex run such as an EUI-64. (4) **`previousDifferent` is not implemented.** Codex proposed that a cited fingerprint of another runtime family bounds `previousDifferent` from below, because the identity digest includes the runtime family. That is a convention of the one producer (`adapters/pi/identity.ts` writes the basis with runtime `pi`), not something the record validator or the store enforces: two kept fingerprints with different `runtime` strings and equal facts have equal digests, the note cites both, `previousDifferent` is null, and the durable store accepts them. The rule would refuse that canonical output and the projector, which checks its own result, would throw on a store the registry opened (shown by adding the rule and reading such a store; pinned by a test). The same standard settled the round-23 identifier finding. If the owner wants the bound, the sound way is to enforce "the digest is computed over the record's runtime" in the fingerprint validator, a durable-store change outside PR A, after which the lower bound (never an equality: a newer fingerprint of the current family may differ for another reason) is provable. Checked by enumeration against oracles computed from the history alone, never from the validator: every history of up to three changes over two families and set-aside records, with a notice naming each change or none (the note is refused when stripped exactly when every kept change is shown), and every history of up to four fingerprints over three families, up to renaming of the families, and set-aside records (the limit is refused when stripped exactly when every kept fingerprint is shown; a state naming a kept fingerprint always validates). A notice may also name a set-aside change: its id is on a cleaning note and is no kept change's id, so the note is emitted for it, and the enumeration includes those targets. One older test, `a discarded fingerprint owns nothing` (round 18), accepted the stripped note for a fixture whose two kept changes are both shown and whose notice names a set-aside fingerprint's id: coverage of the kept changes was not decided then and is now, so it asserts the refusal and keeps its purpose (a discarded record establishes no owner) with a kept change shown by nothing, where the note stays optional. It was the only test the full run turned red.


Round 29, the context a read is made under, relative paths, and the order of the notes (`.3` kept; see the end of the entry for what changes). **(A, B) The key.** A private key's id is derived from its own bytes (`endo.digest-key.<fingerprint>`); a public key's id is its LABEL, and nothing outside the loader ties a label to bytes, so two public keys can share a label and differ in bytes. Reproduced: with one label and two byte sequences the key ids are equal and the fingerprints differ; freshness under the other key answered `unchanged` for an absent log and an absent or empty registry, `diverged` for a nonempty log and `changed` for a nonempty registry (not `digest-context-differs`); an empty registry read under one key was projected under the other; and a snapshot with its timeline under one key and its runtimes under the other validated, because the views' key ids are equal. A credential-shaped but grammar-valid label (`sk-abcdefghijklmnop`) was published verbatim as every watermark's `keyId`. **Decision: admit a key only if its id names its bytes.** The cockpit admits a private key whose id equals `endo.digest-key.` and its own fingerprint, or a public key whose label is pinned to exactly its fingerprint: the committed fixture keys (`storage/digest-key.ts` already checks their bytes against the pin, and the table now lives in `protocol/keyed-digest-shape.ts`, re-exported unchanged) and the synthetic `cockpit-fixture` key the tests read under (32 bytes of `0x5a`; it protects nothing, by design). For an admitted key an equal key id means equal bytes, so every existing comparison of ids is a comparison of contexts (freshness on an absent, empty or nonempty source, the check that a projection runs under the key a source was read under, the key ids a snapshot's views name) and no wire field is added. An unpinned label names no bytes and is refused, so a credential-shaped label never reaches a watermark: the readers refuse it before any file is read, the three projectors refuse it even for an empty source they could once project, `registryWatermarkV0` refuses it, and the wire validators accept a key id only as a private key's or a pinned label (so a snapshot carrying `sk-...`, or `fixture-same`, is refused). All are a `TypeError` that does not name the label. `checkEndoCockpitSourceFreshnessV0` first compared the context and then admitted the key (round 30 reversed that, below): no key beside a held position is `digest-context-differs`, a same-label key of other bytes was a usage error and never `unchanged`, but an unadmitted key of another label was answered `digest-context-differs` without being admitted. The fingerprint is not published: it identifies a private key's bytes only as the id already does, and a public key's bytes are public, so there is no new confirmation oracle. **Trade-off, for the owner:** an arbitrary public key, even with a safe label, can no longer be used for a cockpit read; use a private key or a committed fixture key. If arbitrary public labels are wanted, the fallback is a `keyFingerprint` field in both watermarks (a wire change). `endoDigestKeyV0` and the loader are unchanged. **Not provable:** a forged key object can claim a pinned label and fingerprint and compute its HMACs under other bytes; that is outside the trusted-key-object contract under any design. **(C) Relative paths.** A maximal run of path characters (`/` or `\\` between segments; trailing dots dropped so a sentence's full stop does not hide one) with two non-empty segments is withheld whole when a segment is hidden or a traversal (`.env`, `.github`, `..`) or the last segment has a file extension: a dot, then one to eight lowercase letters and digits, or capitals and digits, starting with a letter (`.json`, `.ts`, `.yaml`, `.JPG`). A slash alone is not the evidence, so `application/json`, `image/svg+xml`, `application/vnd.api+json`, `yes/no`, `1/2`, `TCP/IP`, `owner/repo`, `@scope/pkg`, `node:fs/promises`, dates, `api/v1.2`, `releases/1.2.3` and model ids such as `Qwen/Qwen2.5-7B`, `meta-llama/Llama-3.1-8B` and `Salesforce/blip2-opt-2.7b` are presented (an extension must start with a letter and keep one case). The committed specimen's own wording `pi.getActiveTools/pi.setActiveTools` is presented for the same reason (a camelCase method name is not an extension); the first version of the rule, with up to sixteen mixed-case characters, withheld it, and the full run showed it. A scan of every string of at most 256 characters in the committed fixtures and the Pi conformance records (22,249 strings in 146 files) found 36 newly withheld: all are relative paths (`acp/cancel-stream.json`, `rpc/simple.json`, `docs/models.md`, `bin/run.sh`) or recorder scratch directories, and none is a MIME type, a model id or a version. Both forms are judged on the NFKC text, so fullwidth `／` and `＼` fold. **Withheld on purpose, with no exception list:** a dotted last segment is an extension whatever it names, and a segment that starts with a dot and a letter is hidden whatever it names (`Node.js/Express.js`, `Java/.NET`, `application/vnd.apple.mpegurl`, `docs/cockpit.md`, `e.g/i.e`). A run's trailing dots are dropped (a sentence's full stop) unless they follow a separator, so `src/..` is still a traversal. **Not recognised, documented:** a directory path with no extension and no hidden segment (`packages/core`, `docker/Dockerfile`), a bare file name (`secrets.json`: a dotted kind, which this predicate admits for kinds), a path with a space in it, an extension that starts with a digit (`.7z`), non-ASCII segments, and the lookalike slashes U+2215 and U+2044, which NFKC does not fold. The scan is one pass with no split and no backtracking regex: linear (eleven hostile shapes at 32,768 and 524,288 characters stay under 64 times the time for 16 times the text). **(D) The order of the notes.** The validator now enforces the order the projectors emit, not an alphabetical or a code order. The cleaner runs once per kind, in `policy.cleaned` order, and notes a discarded record at its position, so foreign and repeated-id notes of one kind interleave by rising index; the derived notes follow in the projector's order. Runtime identity: cleaning of fingerprints, changes, notifications; then `no-fingerprint-recorded`; then `latest-change-is-collection-failure` or `latest-change-not-for-latest-fingerprint` (exclusive); then `notification-change-missing`; then `runtime-disagreement`. Capability state: cleaning of fingerprints, evidence, state; then `no-capability-state-recorded` or `state-without-fingerprint` (exclusive: the first returns early); then `duplicate-capability`, once per repeat. `source-not-projectable` is the one note of an unreadable source and outside the order. So the rank of a note never decreases, and within one kind's cleaning its index rises strictly. A rank table in `NOTE_POLICY`, checked in the existing pass: O(notes), nothing sized by the declared count (verified at a declared count of `Number.MAX_SAFE_INTEGER`). Checked by an enumeration of every registry of up to three fingerprints over two families with foreign and repeated-id records, five change histories and three notice histories (the cleaning order restated from the registry alone, by code, kind and index, including that a repeat of a FOREIGN record's id is no repeat), and every swap of two distinct notes refused. Only the order is checked: that a note could have been emitted is another question (membership and order are separate). **What changes, per round-29 item.** Key admission: no shape or byte change for an admitted key; a watermark whose `keyId` is neither a private key's nor a pinned label is newly refused, and before this round only an ad-hoc public key could produce one. Relative paths: **output changes**: values that were presented are now withheld, and values an earlier build presented that hold such a path are refused by the validators. Note order: validator only. No schema changes. Three kinds of previously accepted value are now refused: a value whose watermark `keyId` is an unpinned public label (any ad-hoc `endoDigestKeyV0(..., { public: true })` key); a value presenting a relative path the rule now flags; and a hand-built value whose notes are in another order (conforming output never was: the projector is deterministic). A value made before this round under a same-label impostor key carries a pinned id it does not deserve, and the wire cannot tell; that is negligible while PR A is unreleased. `.3` is kept: PR A is unreleased, nothing is cached or persisted, and no byte ever carries two meanings. One older test (round 14, `is not sensitive to the order of the notes`) asserted that a reversed note list validates, to show that the two views' dispositions are compared as a set; it now asserts the refusal and keeps its purpose. It and the specimen-wording tests were the only tests the full run turned red.


Round 30, the freshness key (`.3` kept: no shape, byte or version change; the only change is that invalid input throws where it returned). `checkEndoCockpitSourceFreshnessV0` compared the held source's `keyId` before admitting the key, so an unadmitted public key of another label (for example `endoDigestKeyV0(..., "fixture-same", { public: true })`) was answered `digest-context-differs` while the same key under the held label threw: an inconsistent boundary for caller input. The order is now: (1) **no key** (`null` or `undefined`) beside a held position is `digest-context-differs`, deliberately, because there is no context to compare in and the held source was read under another; with no held position it throws as before; (2) every **supplied** key is admitted through the one boundary every read uses, before anything else, so an unpinned label (credential-shaped or not), a pinned label with other bytes and a malformed object (a non-object, a missing `digest`, a missing fingerprint) are a `TypeError`, never a different context; (3) an **admitted** key whose id differs from the held one is `digest-context-differs`; (4) otherwise the source is read as before. The key is checked before any file is read, and the error does not name the label. Behaviour changes only for supplied-but-invalid keys beside a held position that returned `digest-context-differs` and now throw (an unadmitted key of another label, a non-object, and an object with no working `digest` or another id; an object with the held id and a `digest` but a bad fingerprint already threw); a missing key, an admitted key of another context and every matching case are unchanged. No new key setup: a host loads one private key once, at its own boundary (`loadOrCreateEndoDigestKeyV0` with a dedicated cockpit key file, or `endoDigestKeyFromEnvironmentV0`), and passes the same key to reads, snapshots and freshness checks; a caller that wants a stable key under its own label for tests can use `endoDigestKeyV0(fixedBytes, "any-domain")` without `public`, which is admitted and has stable ids (only the visible "public, offers no secrecy" marker is lost). If arbitrary public labels are wanted, the `keyFingerprint` watermark field of round 29 remains a separate owner decision.

Two facts the wire alone decides are enforced by the validators. `sealedAt` is the first frame that failed verification,
so it is exactly the one after the verified prefix: `watermark.length + 1` for an event log, the sum of the registry
counts `+ 1` for a registry (a torn tail is a different condition and carries no position). A registry with no records
has fully known content, so its `contentDigest` is fixed: the sha256 of the canonical JSON `{}` when it is absent, and
of the five empty record lists when it was opened (empty, or degraded before any verified record). A capability has a
classification exactly when its status is not `unverified`; its limitations are the cited evidence's own, so there are
none without evidence; a notification view has at least one line (`lineCount >= 1`). A reported or unavailable wrapper
carrying a member beside `status` and `value`/`reason` still shows the value or reason, but its key counts as withheld; so does a declared gap (`unavailable`) with a member beside `field` and `reason`, or whose reason was withheld. A log is never both torn and sealed (the reader stops at the first corrupt frame), and a torn tail is at least one byte.

The runtime's session reference is admitted by shape (UUID, `sha256-` digest, Endophasia's generated id) wherever it is
recorded, including `lifecycle.session-started` and `-resumed`; any other value is withheld whole. An `unavailable` field
is valid only where the projection produces one: for a runtime-reported field (the reason the runtime gave, as text that
passes the text policy) and a declared gap likewise, for a string the boundary withheld (the fixed text), and for the
conflicting references of `harness.attached`; never for a derived or observed number or boolean. The `discontinuity` flag
of `harness.store-opened` is set exactly when a shown recovery value is true: a flag with none shown true has no cause and is refused, and all three shown
false forbids it (a value not shown is not read as false, so an entry showing none is unflagged). A usage-unavailable reason is one the kind can produce (`the event records no entry
details` only for `session.entry-observed`). A timeline page spans at most `ENDO_COCKPIT_PAGE_MAX_LIMIT_V0` positions, and
the note of an unopenable timeline cites nothing. A runtime identity's withheld family needs a current fingerprint or last
change to have named it, its previous different observation is another record (another id) than the current one, and a
capability whose state names the latest fingerprint, citing evidence recorded against another fingerprint on a reduced
identity, carries `evidence-reduced-identity`. The 256-character rule is unchanged: the Pi specimen's 283-character
reason stays withheld (its limitations are recorded separately in evidence).

`checkEndoCockpitSourceFreshnessV0(root, heldSource, digestKey)` tells a consumer, per source, `unchanged`, `advanced` (event log:
more events and the events it held are still the first ones, by complete contents and order, so page on from
`afterSequence = old length`), `changed` (re-read), `diverged` or `shrunk` (event log rewritten, repaired with different
events, or shorter: discard and take a fresh snapshot), or `unavailable` (the source cannot be opened now, or the held source had no position, such as an earlier `unopenable` read: take a fresh read as the new baseline). The event log is opened once per check, so the
length, the held prefix and the condition are one observation, and the log is traversed once. Frame integrity is the
log's own digest check, reported as `degraded`.
A registry update never moves the event log's watermark, and an event append never moves a registry's.

**Pagination.** The timeline `window` is `{ afterSequence, nextAfterSequence, hasMore }`. Entries satisfy
`afterSequence < storageSequence <= nextAfterSequence`, ascending and never beyond `watermark.length`. `hasMore` is
`watermark.length > nextAfterSequence` and is `null` exactly when the source has no position (`unopenable`, `watermark:
null`, which also has no entries). A cursor past the end of the log is a valid empty window, as the event store answers
it: `nextAfterSequence` stays at `afterSequence` and `hasMore` is `false`. Without ignored duplicates the cursor is
exactly the last entry's position; an ignored duplicate is read but not presented, so it may move the cursor past it
(`duplicatesIgnored > 0`). `sessions` is exactly what the presented entries give, in first-appearance order, and a zero-length watermark must agree with the condition (`empty` or `absent`, or `degraded`; never `readable`), as must a registry with no records. A snapshot's identity and capabilities for one attachment must carry identical sources. Every position in the window is either a presented entry or an ignored duplicate (`entries + duplicatesIgnored == nextAfterSequence - afterSequence`), so a window has no silent gap; a duplicate is unreachable through the canonical store, which refuses a repeated event id on open, and exists only for input that did not come from it. A window that ends at the end of the log ends at the event the watermark names last. An entry's `category` is defined by its `kind`, and its flags are listed once each in the vocabulary's order. A snapshot lists its runtime views in code-unit order of attachment. The validator rejects metadata that contradicts the watermark.

**Wire validation is not store verification.** `validateEndoCockpit*V0` and `readEndoCockpitRecordV0` prove that a
serialized record is well formed and consistent with itself: each view's `ref` is a registry reference of the right kind
with the view's own id, for the projection's attachment, inside the record count the source's watermark states (the last
position naming the watermark's last id); capability references equal the state's; limit and note references have the
kinds their code allows and name the fingerprints and evidence the state names; an event reference is never a registry
reference; `projectionVersion` equals the version declared for the record in `ENDO_COCKPIT_PROJECTION_VERSIONS_V0`
(exact match, nested projections included; `schemaVersion` stays the record's own, separate version). They do **not**
open the store: that the referenced record exists and says what the view says is only established by re-reading the
source through the reader. Usage is present exactly where the projection gives it, decided from the entry's presented fields: a `message.completed` that is not a user message, and a `session.entry-observed` of type message (not a user message), compaction, branch summary or usage; a value that is unavailable or withheld is never the word `user`. An unverified capability carries no evidence, no limits and no classification. A transport that must prove it re-reads; a consumer must not read "validated" as "verified on
disk".

**Provenance.** Presented values are claims with a basis: `observed` (collected by Endophasia from the local
installation or process), `reported` (stated by the runtime), `derived` (computed by Endophasia from recorded facts,
including derivations the record declares), `unavailable` (with a reason). `inferred` is in the vocabulary and reserved:
no v0 projection infers missing evidence. An event's own source class (`runtime-fact`, `interpretation`, ...) is carried
verbatim next to these, not mapped into them. Every claim and record carries a reference (`event-log` storage sequence
and id, or `harness-registry` attachment, kind, index and id) to what it was read from. The projections do not recompute
capability admission: the recorded status is carried as written, and `limits` only name disagreements between records
(a state for an older fingerprint than the latest recorded, or for one nobody recorded; a cited evidence record that is
missing, names another capability or classifies differently; evidence recorded under a different runtime identity than
the one the state names; the state, its cited evidence, the fingerprint it names or the latest fingerprint recording
a cheaper kind of check than the capability requires (`evidence-check-insufficient`; evidence from a costlier kind, such as a live study standing for a local check, is legitimate and raises nothing), different runtime families (`runtime-differs`, with those records as references: each record is valid alone, the
registry checks attachment, not family); evidence whose confidence differs from the identity record it names (`evidence-confidence-differs`, also when it names the same fingerprint id); evidence carried across observations on a reduced-confidence identity; a status that does not
follow from its classification). Limits are listed once each in one canonical order. Those whose precondition the wire itself decides (a stale state, no cited evidence, a classification that differs, a status that does not follow its classification, evidence from a cheaper check kind) appear exactly when it holds; the others can only be checked for a possible precondition and their exact references, because deciding them needs the registry: a forged limit of that kind with correct references is not detectable from the wire, which is the store-verification boundary and not a gap in the validator. Evidence legitimately outlives the observation it was recorded against while the
identity digest is unchanged, so the observation id is not compared, only the identity. A state recorded for an older
observation (for example, after `identify` but before the next check) is reported `stale`, as `endo doctor` does.

**Sensitive-data boundary.** Projections copy an allowlist, not records. Opaque ids and digests (event, evidence and
entry ids, identity and keyed argument/result digests) are kept. Withheld, and counted or named as withheld: local paths
in fingerprints and changes, the version command's raw output, a collection failure's text, a notification's lines (they
embed paths and failure text), evidence `expected`/`observed` text, `harness.attached` arguments, failure and recovery
details, tool arguments and results, permission and configuration contents, and every payload field the projection does
not list. Two tables decide what a timeline entry shows: the set of **recognised** kinds (every kind the Pi and ACP
producers, the lifecycle and intervention vocabularies record in the event log; a kind outside it is flagged
`unrecognized`) and, separately, the **allowlist of fields** per kind (a recognised kind with none appears by its envelope
alone, unflagged, its payload counted as withheld). The `harness.attached` runtime session reference is presented as
`runtimeSessionId` whether the producer recorded it as `piSessionId` or `acpSessionId`; if both are recorded and differ,
neither is chosen: the field is `unavailable`, the entry is flagged `anomaly`, and both keys count as withheld. It is
never the canonical session id. A `{ status: "reported" }` wrapper is read only for a field whose basis is `reported`; around an observed or derived field it is malformed and the field is omitted (counted as withheld), so a payload cannot change what a field claims to be. The reference is the runtime's own opaque string, so it is admitted only as a UUID, the `sha256-` digest form the ACP recorder writes, or the `endo-<attachment>-<12 hex>` id Endophasia generates for Pi; any other value is withheld whole (`unavailable`, counted as withheld) rather than judged by a content filter. The same applies to the event `producer` name: it is presented only in the shape Endophasia's producers use (a lowercase prefix, optionally `:` and an attachment-like name), else as the fixed withheld text. Free text a record author wrote (a capability reason, an evidence limitation, a notice
title, a fingerprint's package name and version, a reported version, the versions in a change's observations, an evidence record's check and dependency labels, and every presented string of a timeline entry) is bounded and passes a deterministic filter: text that looks like
it embeds a local path, a network address (with a scheme, or an IP address, `localhost` or a dotted name with a port, or an IPv6 literal: see round 27 for what is not detected) or a credential is replaced whole by a fixed withheld text
(`ENDO_COCKPIT_WITHHELD_TEXT_V0`; for a timeline field the field becomes `unavailable` with that text and its key counts
as withheld). The filter is a heuristic: it withholds, it does not certify what it passes, so a free-text value is also bounded and is **withheld whole when longer than 256 characters, never cut** (this includes a capability's recorded reason and an evidence record's limitations: the committed Pi specimen has one 283-character reason, which is therefore withheld) (a cut can split a secret so that neither half is recognised), judged on the whole value, after Unicode normalisation (NFKC) and with zero-width, bidirectional and control characters treated as unsafe. Values whose shape is known are admitted by shape instead, and by the same content check: identifiers, digests, the producer name, the runtime session reference, the names of declared gaps. Dotted kinds (a runtime family, a capability, an event kind, an attachment name) are valid whatever they say, so they pass the content check too; one it flags is shown as a placeholder (a withheld runtime family, `withheld-<hash>` for a capability, `other.withheld-<hash>` for an event kind) and an attachment so named is not listed (reading it by name is refused). The bases a v0 record may carry exclude `inferred`, and the basis of each identity claim is fixed by what it is (identity derived, version reported, entrypoint and package observed, or unavailable with the projection's own reason).

**Identifiers and aliases.** (Content-addressed evidence ids are the exception to the next sentence, and are always aliased: see "What changed in `.3`".) An identifier is presented as it is when its opaque local part is lowercase letters, digits and hyphens in dot-separated segments of at most 64 characters and the content check passes it; real identifiers (digests, counters, attachment-derived names) are of that shape. Any other identifier is presented as a deterministic alias in the same namespace, `endo.<kind>.withheld-` and 32 hex digits of a keyed token of the identifier (above), the same everywhere under one key it appears, so every reference relationship (a derived event and its source, a state and its fingerprint, the watermark's last event and the entry) holds, while the underlying identity protocol is unchanged. The alias is one-way, and a reference stays addressable by position (`storageSequence` or `index`), which the alias does not touch. The alias namespace is reserved: any identifier or dotted kind with a segment beginning `withheld-` is never presented as it is, only aliased, so a generated alias can never equal a value a source wrote and two distinct sources never share a public value (source admission and public validation are separate: a wire record may carry an alias, a source may not pass one through). Residuals, stated rather than claimed away: a lowercase hexadecimal credential is indistinguishable from the digests identifiers legitimately carry; a low-entropy secret can no longer be confirmed against its alias without the key, but a key holder can.

**Notes and latest records.** A derived note is present exactly when its condition holds, once, with exactly its references, wherever the wire decides it (no fingerprint, a failed or unrelated latest change, no capability state, a state without a fingerprint); a note that needs the whole record list (a notice whose change is missing, a runtime family disagreement) is checked for a possible precondition and its references. `current`, the last change, the last notice, the capability state and the state's latest fingerprint are the records the watermark ends at (present exactly when there are any, at the last position, carrying the last id), and the previous different observation is an earlier one. When a record was set aside as foreign or repeated (a store never produces either) the latest is the latest KEPT record, which the watermark does not locate, and the check falls back to the range. Each registry projection carries only the notes its own projector emits (identity: no fingerprint, the two latest-change notes, a notice whose change is missing, a runtime disagreement; capability state: a duplicate capability, a state without a fingerprint, no state recorded; both: a source that is not projectable and the foreign/repeated-record notes, for the kinds each projection cleans), so a code of the other projection is refused.

**Declared gaps, digests and positions.** A session start or resume considers at most `ENDO_COCKPIT_MAX_DECLARED_UNAVAILABLE_V0` (32) items of its `unavailable` list and presents at most that many `unavailable.<name>` fields (the validator enforces the same bound); a name declared twice keeps its last item and the array then counts once as withheld, as does an array with a lost, malformed or extra-member item. A tool event's `argsDigest`/`resultDigest` members are shown only when the whole parent object is an exact keyed digest (`hmac-sha256`, the key-id grammar, 64 lowercase hex; shape only, not the HMAC or the key's secrecy), together or not at all. The exported timeline projector requires its input positions to be contiguous from `afterSequence + 1` (a duplicate event consumes its position and is counted), so its result always accounts for the whole window.


**Public errors.** A source's `error` is one of a closed set of categories (`ENDO_COCKPIT_SOURCE_ERRORS_V0`), each with ONE fixed message, and the validator requires exactly that pair. Nothing a store, an operating-system error or a record said is public: an Error message can quote an identifier, a path or the record's own text, so the category is chosen from the typed error or the store's own fixed phrase and the message is the category's sentence. A future explicit evidence-inspection endpoint can
extend this safely only by being a separate, deliberate request for one referenced record: addressed by the `ref` a
projection already carries, gated and logged by the transport, serving one record's approved body or reporting that none
is approved, and never widening the allowlists of the default projections.

**Not in the bridge.** No server, no watcher, no polling, no SSE, no renderer. The session overview reducer
(`reduceEndoSessionOverviewV0`) is not applied: it needs the whole log, not a window. Usage is shown per event where
recorded and is not summed (the same call can be recorded by more than one event). The cognition graph is not read.

**For the next stage (local HTTP).** A server needs only `cockpit/index.ts` and one digest key that the host loads from
an existing key (never created, defaulted or persisted by the bridge) and passes explicitly to every call:

```ts
import {
  checkEndoCockpitSourceFreshnessV0,
  type EndoDigestKeyV0,
  readEndoCockpitRecordV0,
  readEndoCockpitRuntimeV0,
  readEndoCockpitSnapshotV0,
  readEndoCockpitTimelineV0,
} from "./cockpit/index.ts";

declare const digestKey: EndoDigestKeyV0; // host-managed, private; a public fixture key is for synthetic data only

const timeline = readEndoCockpitTimelineV0(root, { afterSequence, limit, digestKey });
const runtime = readEndoCockpitRuntimeV0(root, attachment, digestKey);
const snapshot = readEndoCockpitSnapshotV0(root, { limit, attachments, digestKey });
const verdict = checkEndoCockpitSourceFreshnessV0(root, heldSource, digestKey); // may be "digest-context-differs"
const record = readEndoCockpitRecordV0(body); // validates what the server forwards
```

Bodies are the contracts unchanged; pagination is the timeline `window`. A server validates a client's `afterSequence` and
`limit` itself against the exported bounds (`ENDO_COCKPIT_PAGE_MAX_LIMIT_V0`), so any `TypeError` from the bridge is a host
or internal defect, not a client error: a read without a usable key throws one before touching the disk, a projection
under another key than its source's throws one, and the projectors throw one for input that breaks their contract or
results that would fail their validators. `checkEndoCockpitSourceFreshnessV0` with another admitted key, or none, answers
`digest-context-differs` for a source that holds a position instead of throwing; a supplied key that is not admitted throws.

## The trajectory-comparison presentation (implemented and served)

`endo.cockpit-trajectory-comparison.v0` (`protocol/cockpit-comparison.ts`, projection `cockpit-trajectory-comparison.3`) is the shape
in which a future Studio **Compare** workspace is shown two recorded trajectories compared. It is a presentation of
`endo.trajectory-comparison.v1` ([trajectory.md](trajectory.md)), not another comparison: `compareEndoTrajectoriesV0` stays the one
authority on what the recordings establish, and the projection copies its verdicts and withholds what a browser must not receive.

```ts
import { projectEndoCockpitTrajectoryComparisonV0 } from "./cockpit/index.ts"; // a repository module; the package exports no library API

const record = projectEndoCockpitTrajectoryComparisonV0(trajectoryA, trajectoryB, digestKey);
```

It takes the two **trajectories** (not a comparison) and an explicit digest key, as every other bridge function does. Making the
comparison inside the projection means a comparison can never be attached to trajectories it was not made from. It reads no store,
key file, clock, network or environment, and throws a `TypeError` for an invalid trajectory, a key a cockpit read does not admit, or
a comparison it does not know how to present. Its own output is validated before it is returned
(`validateEndoCockpitTrajectoryComparisonV0`).

**What the record establishes**, per layer, exactly as the comparator does: lifecycle, tool calls, tool results and outcome are each
`EXACT`, `DIVERGED` (the first differing position *within that layer*, both lengths, the common prefix, and both entries, a side
without an entry there being `present: false`) or `UNAVAILABLE` (which side did not report the layer and why, or which positions
could not be verified, as a code: `digest-not-recorded` or `digest-domains-differ`). Tool calls (what the agent chose) and tool
results (what the world answered) are separate layers. `toolCallsAgainstInputs` is an *ordering of positions* with a reason code, not
a cause. Usage is runtime-reported and timing is observer-measured; both are `b minus a`, per run and in total, and a delta that
cannot be established is `UNAVAILABLE`, never 0. `flags` lists runtime fingerprint, version, mapping, digest domain, configuration,
model and projection differences; an empty list means no difference among those listed facets (a value neither side recorded is not compared), not a controlled experiment.

**What it cannot establish, and does not claim.** Alignment is by position within each layer, so there is no single "first point
where the runs diverged" across layers and no event-by-event correspondence between the two sessions; the record has neither. It
carries no overall verdict, no significance, no efficiency or success judgement and no cause. Absent evidence is never equivalence.

**What it withholds.** Store paths (`provenance`) are not carried. A plain sha256 that commits to content the cockpit withholds
(the recorded events, a trajectory, the comparison, a runtime fingerprint, configuration digests, an unrecognised lifecycle payload,
a failure cause) is replaced by a keyed token under `keyId`: equal values give equal tokens, so the record says *same* or *different*
and nothing else. They are therefore not the digests `endo trajectory diff` prints; a local cross-reference is a CLI concern.
The keyed argument and result digests are already HMACs and are shown as recorded with their key id, together or (when the key id is
not one the cockpit admits) not at all. Free text goes through the text policy and, when withheld, becomes a token of itself so two
withheld values that differ still read as different. Lifecycle and outcome facts are a flat, bounded list of (path, scalar): a name is held to the same text policy as a value, text containing a digest-shaped span (including `sha256=<hex>`) is tokenized whole, and what is left out is counted with a keyed token so entries that differ only there still read as different. This conservatively withholds long opaque words too; it is not a claim that the value is a hash. Empty containers also count as omissions with their path and type committed to that token. The source trajectory's `recognized` flag is preserved independently of this presenter's kind vocabulary. Arbitrary source session strings become session aliases; they are not treated as other identifier namespaces.

Projection version `cockpit-trajectory-comparison.3` commits omitted paths as segment arrays with each container's kind, so dotted keys cannot alias nested keys and array indices cannot alias object keys. Text, stored digests and omissions have separate token domains; text cannot alias a raw digest equal to its hash. All distinct flag values are retained rather than imposing a limit absent from the source contract. The fact-item and depth bounds remain in place. The validator rejects identical presented entries claiming a divergence, numerical run deltas with a missing side, and ordering reasons or coordinates that contradict the presented layers. It checks internal consistency, not whether a wire record matches real source evidence; the comparator remains authoritative.

**Compatibility.** `comparisonRules` carries the comparator's rules version (`trajectory-comparison.3`) and the validator accepts that
version only; a rules change is a projection version change, and the projection refuses an ordering sentence it has no code for
instead of guessing (a test pins every sentence), and carries an unrecognised unverified-position reason only as policy-checked text. The record is registered in `ENDO_COCKPIT_VERSIONS_V0`, `EndoCockpitRecordV0` and
`ENDO_COCKPIT_PROJECTION_VERSIONS_V0`; the HTTP server validates it through the same wire gate as every other response.
Studio's frontend remains unchanged.

**Comparison acquisition.** `cockpit-http/comparison.ts` assembles both trajectories from
`readEndoCockpitVerifiedEventsV0`: one read-only open of the configured store, all validated event pages from that
materialized snapshot, and guaranteed closure. A complete append after open appears only on the next request. A torn
append or a corrupt suffix refuses the whole comparison, even if both sessions occur in the verified prefix; a later read
may succeed when an append completes. No recovery, import, harness, model invocation, cache, watcher, source discovery or
write occurs. The adapter-free `cockpit/` boundary is preserved: only the HTTP-side assembly imports the existing pure source
projectors, never adapter indexes or attachment/control modules. The presentation projector invokes the authoritative
comparator internally; the browser receives neither raw trajectories nor the comparison evidence record.

The source kind is explicit (`pi` or `dsh`), with an Endophasia session coordinate, never a raw runtime id. Pi qualification
uses recording producers and requires exactly one qualifying attachment; lifecycle-only evidence does not qualify and
multiple attachments are refused. Pi's projector accepts a generic valid Endophasia coordinate; its prefix does not choose
the source. DSH requires `endo.session.dsh.<local>` and always uses `sessionKind: "endo-coordinate"`. DSH also requires its latest recorded import checkpoint to report a clean
source tail and to reference and cover the final recorded row; a missing, lagging, ambiguous or torn checkpoint is
`source-degraded`. This is a completed import observation, not a claim about the original DSH file now. An identical
clean checkpoint is deduplicated by the existing importer: after clean → torn → clean at the same high-water mark, the
latest recorded checkpoint can remain torn and this API conservatively refuses it. An unchanged re-import need not
clear that refusal. The API never opens the original source. Both are projected
from the same events, preserving their recorded producers and digest domains. The host's dedicated cockpit key protects
presentation tokens; it never rekeys recorded argument/result HMACs. Different domains cannot establish equality.
DSH turns remain qualified runs, tool requests do not prove execution, recovery-written closers do not prove observed
interruptions, and absent usage, observer timing and runtime identity remain unavailable. Mapping/coverage differences
remain visible under the existing comparator rules. No server read time is substituted for a source timestamp or added to
the deterministic presentation.

## Compare candidate discovery

The backend exposes a bounded `endo.cockpit-compare-candidates.v0` presentation (projection
`cockpit-compare-candidates.1`), registered at the normal cockpit version gate. The source-build React Compare workspace consumes this contract; Observe remains unchanged. PRs #69–73 supply the existing authoritative comparison presentation,
DSH cold-import evidence and guarded raw-coordinate comparison API. Discovery adds selection compatibility, not another
comparator or source mapping.

```text
GET /<cap>/api/v0/compare/candidates
GET /<cap>/api/v0/compare/candidates?cursor=<nextCursor>
GET /<cap>/api/v0/compare/selected/pi/<selector-a>/dsh/<selector-b>
```

The original `/compare/<source>/<coordinate>/<source>/<coordinate>` route remains unchanged. A discovery result contains:

```json
{
  "schemaVersion": "endo.cockpit-compare-candidates.v0",
  "projectionVersion": "cockpit-compare-candidates.1",
  "generation": "<64 lowercase hex keyed token>",
  "candidates": [{
    "source": "pi",
    "session": "endo.session.pi.example",
    "label": "Pi recording",
    "eligibility": "selectable",
    "selector": "c1-<64 lowercase hex keyed token>"
  }],
  "page": { "offset": 0, "total": 1, "hasMore": false, "nextCursor": null }
}
```

The placeholders illustrate the shape, not valid tokens. Source kinds are exactly `pi` and `dsh`. Candidate sessions are
public identifiers or the existing keyed aliases; labels are fixed `Pi recording` or `DSH recording`. No arbitrary attachment
name, runtime ID, path, source payload, plain content hash or error message is returned.

**Admission.** Candidates come from recording producers, never timeline membership or a guessed session prefix. The same
helper admits and validates trajectories for discovery and both comparison routes. Pi requires exactly one attachment with
recording producer evidence. Several attachments produce `ambiguous`; lifecycle-only events qualify no attachment. Native
recording evidence requires an Endophasia coordinate and a latest clean, complete import checkpoint, exactly as above;
missing, stale, ambiguous or torn checkpoint evidence produces `insufficient`. An invalid native coordinate is also
`insufficient`, never interpreted as a raw runtime ID. Unrelated producers are omitted. Nonselectable rows have
`selector: null`. Unexpected projection defects refuse the request with a sanitized 500 instead of inventing eligibility.
`selectable` establishes admission and a valid trajectory for this observation, not run success or guaranteed success of every
future pair presentation. Pair comparison still uses the authoritative comparator and its existing failure handling.

**Identity.** Display aliases are not coordinates. Every selectable row, including one with an admitted public coordinate,
gets a `c1-<64 hex>` opaque selector, under the dedicated host cockpit key and a separate purpose, binding the source kind,
original coordinate and full verified log generation. `/selected` resolves each token uniquely against the currently verified
inventory and reapplies admission. It never falls back to interpreting a token or display alias as a literal identifier.
An alias-shaped source identifier is itself re-aliased by the existing policy; any alias or selector collision refuses the
inventory rather than conflating recordings. Tokens for the two sources and different purposes are separated. This additive
route avoids overloading the original coordinate route, which must continue treating coordinates literally. It also permits
valid underlying coordinates beyond that route's 220-character transport bound without publishing them.

**Pages and changes.** Each page contains at most 100 candidates in code-unit order of `(source, public session)`; `total`,
`hasMore` and `nextCursor` state completeness explicitly. Above 10,000 candidates the request refuses with fixed
`503 too-many-candidates`, never a truncated complete-looking list. Only optional `cursor` is accepted, once, within the
existing 96-character query bound. Its syntax is `p1-<offset>-<64 hex MAC>`, with canonical positive multiples of 100 below
10,000; offsets are authenticated against the full verified generation and checked against the observed inventory before
use. Same-generation replay is deterministic and idempotent. A malformed cursor is 400 before any read. A well-shaped forged,
wrong-key, out-of-range or stale cursor is `409 continuation-invalid`: the server cannot distinguish those causes and does
not claim it observed a change. Restart discovery.

Generation is a purpose-separated keyed token over the existing whole-event-log prefix token, including an explicit empty
observation. Every append (even unrelated evidence), truncation, or content rewrite invalidates continuation and selection;
replacing content under the same event count and last ID is still detected. Old, unknown and wrong-source selections are
fixed 404s; rediscover instead of silently retargeting them. Restoring byte-identical evidence under the same key restores the
same deterministic generation and tokens. There is no persistent alias database, cache, timer or index.

**Read and privacy boundary.** Each request uses one fully validated read-only store open, closed before projection. Events
are grouped once; only the returned page or selected pair is projected. Pagination bounds output, not the full-store
verification cost. An absent store is `503 source-absent`, a valid empty log is an empty complete list, and damaged/torn or
unopenable stores refuse as `source-degraded`/`source-unopenable`; no verified prefix masquerades as a complete inventory.
All existing capability, Host, Origin, fetch-metadata, GET/no-body, security-header, no-CORS, connection and read-budget
policies apply, including validation and canonical serialization costs. Diagnostics receive fixed sanitized errors without
source causes. The original DSH files are never opened: checkpoints describe previously imported evidence, not those files
now. DSH turn/run, tool-request/execution, recovery-closer/interruption and missing usage/timing distinctions remain intact;
no server read time or cross-domain equality claim is introduced.

## The optional workbench hook (implemented)

`startEndoCockpitServerV0` accepts one optional `workbench` handler (`protocol/workbench-http.ts`), supplied only by the process that
is itself the writable boundary (`endo harness attach --control --workbench`); `endo studio` never passes one. Without it the server
is unchanged: GET only, every POST a 405, and the one extra answer is a constant `GET api/v0/workbench/status` →
`{"available":false,"schemaVersion":"endo.workbench-status.v0"}` (so a page can ask quietly). With it, the routes under
`api/v0/workbench/` pass the same Host, Origin and Fetch Metadata guards and, for a POST, an Origin that is exactly the server's own,
`Content-Type: application/json` and a body of at most 40 KiB (the largest prompt, 16 KiB, with every byte JSON-escaped); the server forwards the single `x-endo-grant` header and the parsed body
and charges nothing to the read budget because it reads no store. The handler decides what any command means.

## DEVELOP session desk projection (implemented)

Two bounded, versioned presentations serve the DEVELOP workspace of Endophasia Web. They are projections of **one verified
observation of the event log** (`readEndoCockpitObservationV0`: the source's condition and watermark exactly as every other cockpit
read reports them, plus every event of the readable prefix, from a single read-only open). They are registered at the normal cockpit
version gate and are not durable evidence.

| Route | Record | Projection |
| :--- | :--- | :--- |
| `GET /<cap>/api/v0/develop/sessions[?cursor=s1-…]` | `endo.cockpit-develop-sessions.v0` | `cockpit-develop-sessions.1` |
| `GET /<cap>/api/v0/develop/session/<d1-selector>[?cursor=a1-…]` | `endo.cockpit-develop-session.v0` | `cockpit-develop-session.1` |

**What a session is.** A *recording*: Pi or DSH evidence of one session, admitted the way Compare admits it (a Pi recording by its
recording producer; a DSH recording by its import producer). It is not a process, a task or a run, and lifecycle-only sessions of other
producers are counted (`otherSessions`), never listed. `ambiguous` (several Pi attachments recorded it) and `insufficient` (an incomplete
DSH import, or a recording that could not be qualified) rows keep what does not depend on qualification (event count, positions, last
producer clock) and carry no selector and no recorded state. One recording that fails qualification degrades its own row, never the list.

**What a row says.** Source label, public alias, qualification and its fixed reason, event count, first and last storage position, the
producer's clock reading on the last event, and, for an inspectable recording, the lifecycle state the recorded events reduce to
(`not-observed`, `idle`, `running`, `interrupted` or `detached`, from the existing lifecycle reducer), the last run outcome and the run
and turn counts. **`running` is a recorded state: a run was open at the last recorded event. It does not show that a process exists.**
The producer clock is not an order and not "now". Project association, current attachment availability and token totals are not
established by this evidence and are not carried; usage is per run, as the runtime reported it, never summed.

**What a detail says.** The row, the Pi attachment name where presentable, the lifecycle counts (runs, turns, outcomes, compactions, stop
requested, accepted and refused, anomalies, unrecognised kinds, and the fields the runtime did not report with their reasons), per-run
outcome, usage and observer-measured wall time from the existing trajectory projection (each reported or unavailable with a reason), the
count of tool calls and of results the runtime reported as errors, category and flag counts over the whole session, and one page of the
session's events in storage order. Those entries are **the timeline's own entries** (same allowlist, aliases, flags and withheld-field
count; validated by the timeline's own entry validator), so tool arguments, results, prompts and paths are withheld exactly as in Observe.

**Tokens.** A selector is `d1-<64 hex>`, a keyed token of the verified prefix (generation), the source and the session. Cursors are
`s1-<offset>-<mac>` (sessions, 50 per page, offsets multiples of 50) and `a1-<offset>-<mac>` (activity, 100 per page; bound also to the
selector). Every token has its **own purpose** under the dedicated key (`endo.cockpit.develop-generation.v0`, `…-selection.v0`,
`…-sessions-cursor.v0`, `…-activity-cursor.v0`): a Compare selector or cursor is never valid here, nor the reverse. Any append or
rewrite changes the generation: a held selector is then a 404 and a held cursor a `409 continuation-invalid`; rediscover. An unchanged
generation permits an idempotent replay. Nothing is cached, and no selection is stored.

**Conditions.** Absent, degraded and unopenable logs are answered as `200` records carrying the source condition and no sessions (absent,
unopenable) or the verified prefix (degraded; a torn tail may be an append in flight), so the page can say which. A store over 10,000
recordings is a `503 too-many-candidates`. Queries are exactly the one `cursor` of the route; anything else is `400`. Errors are the closed
refusal codes of the server; no source error, path or raw identifier is exposed.

**Cost.** Like every cockpit read, one request reopens and validates the whole log and is charged to the read budget. Measured on this
repository's fixtures (Node 26, one core): about 100 ms for a 1,800-event store and about 0.8 s for a 14,000-event store with a
10,000-event session, comparable to the existing snapshot (0.6 s) and Compare discovery (0.8 s) reads. The pages bound the output, not that
cost; there is no polling, so a read happens only when the operator asks.

## The local HTTP server (implemented)

A transport over the bridge, not another observation system: it reconstructs no evidence, infers no fact, manages no harness
and writes nothing. Every API body is a contract the bridge returned, read back under the version it declares and serialized in
canonical JSON (`canonicalEndoJsonV0`, re-exported by `cockpit/index.ts`); the only other bodies are the host's own page files,
served from memory. The code is `cockpit-http/server.ts` (the transport:
`node:http`, `node:crypto` and `cockpit/index.ts` only) and `cockpit-http/launch.ts` (the development launcher, the only file that
loads a key). `cockpit/` itself still imports no network API.

**Architecture decision.** (1) A new top-level directory, because the bridge's boundary test forbids `node:http` under `cockpit/`
and the CLI build deliberately compiles only the `cli/index.ts` closure, so the library and the server stay out of `dist/`
(packaging is a later stage; since PR D the closure reaches them through `endo studio`, which loads the host lazily, and the page is
built into `dist/studio-ui/`, see [studio.md](studio.md)). (2) Node's built-in `http`, no dependency. (3) The original transport added four re-exports
(`canonicalEndoJsonV0`, `endoCockpitDigestKeyAdmittedV0`, `isEndoCockpitSourceKindAdmittedV0`, `isWellFormedKindV0`), so the
server refuses exactly the keys and attachment names the reader would throw on, as client errors before any read. (4) **Freshness
is deferred.** `checkEndoCockpitSourceFreshnessV0` needs a client-held source descriptor, which means a POST body and the
content-type and CSRF surface that comes with it; it costs about one full re-read anyway, and a client can compare the watermarks
of two GETs. Every route is therefore a body-less GET and one rule (reject any body) covers them all. (5) No polling, SSE, watcher,
cache, worker or timer.

**Routes** (the access capability `<cap>` is part of every URL; `baseUrl` is `http://127.0.0.1:<port>/<cap>`):

| Route | Body | Query |
| :--- | :--- | :--- |
| `GET /<cap>/api/v0/snapshot` | `EndoCockpitSnapshotV0` (`readEndoCockpitSnapshotV0`, every attachment found) | `afterSequence`, `limit` |
| `GET /<cap>/api/v0/timeline` | `EndoCockpitSessionTimelineV0` (`readEndoCockpitTimelineV0`) | `afterSequence`, `limit` |
| `GET /<cap>/api/v0/streams/<stream>/snapshot` (or `timeline`) | Stream standing, a stream-local window and its next cursor | `limit`; optionally `cursor`, or `session` and optional `firstStorageSequence`, never both cursor and session |
| `GET /<cap>/api/v0/compare/candidates` | `EndoCockpitCompareCandidatesV0` | optional authenticated `cursor` |
| `GET /<cap>/api/v0/compare/selected/<source-a>/<selector-a>/<source-b>/<selector-b>` | `EndoCockpitTrajectoryComparisonV0` | none |
| `GET /<cap>/api/v0/compare/<source-a>/<coordinate-a>/<source-b>/<coordinate-b>` | `EndoCockpitTrajectoryComparisonV0` | none |
| `GET /<cap>/api/v0/runtime/<attachment>` | `{ identity, capabilities }`, the shape of a snapshot's `runtimes[]` element | none |

A stream handoff accepts a presented session alias. It starts the window at that session's first event in the
stream's verified prefix, and refuses the read if it cannot locate the session or confirm the requested first
position. A position alone is not accepted. Continuations remain authenticated and stream-local.

Comparison example (use the capability shown at launch):

```text
GET /<cap>/api/v0/compare/pi/endo.session.pi.example-a/dsh/endo.session.dsh.example-b
```

Each coordinate is a validated `endo.session.*` identifier of at most **220 ASCII characters**, narrower than the general
identity grammar so that both maximum-length selections fit the existing 512-character path bound. No query parameters,
attachment selectors, root paths or extra segments are accepted; a repeated session (self-comparison) is valid.
Malformed selectors are `404`, unexpected or duplicate query parameters are `400`, all before any evidence read.
Missing selections in a verified (including empty) store are `404 not-found`; multiple qualifying Pi attachments are
`409 ambiguous-selection`. Store absence, damage and an unopenable/unsupported store are respectively
`503 source-absent`, `503 source-degraded` and `503 source-unopenable`; no comparison is returned. Unexpected projector
failures are fixed `500 internal-error`, never an invented UNAVAILABLE verdict; the host diagnostic hook receives only a
fixed sanitized error, without a source message or cause. These refusals carry no source details. All comparison work,
including validation and canonical serialization, is charged to the existing read budget. Existing routes retain their
source-condition responses below.

Legacy pagination uses `window.nextAfterSequence` as `afterSequence` while `window.hasMore`. A named stream uses its
authenticated `nextCursor` instead.
Absent, empty, degraded and unopenable sources are `200` observation data (an attachment with no registry is `200` with condition
`absent`, never `404`). Any other `/api/vN` is `404`: there is no negotiation and no downgrade.

**Request pipeline, in order, each step before any read.** (1) **Host** must be exactly `127.0.0.1:<bound port>` or
`localhost:<bound port>` (case-insensitive), once: a rebound hostname carries its own name here and is `421`. (2) **Origin**, if
present, must be this server's own origin (`null` and every foreign one is `403`); **Sec-Fetch-Site** other than `same-origin`
or `none` is `403`. No CORS header is ever sent, so a cross-origin page can neither read a response nor pass a preflight.
(3) **Method** GET only; `HEAD` too is `405` (it would still run the read), with `Allow: GET`. (4) **No body**: a
`Content-Length` above zero or any `Transfer-Encoding` is `400` and closes the connection. (5) **Path**: the raw target is
checked by hand (never resolved by a URL parser) and must be at most 512 characters of `[A-Za-z0-9._-/]` after the first `/`, so
no `%`, no encoded separator, no dot-segment trick and no non-ASCII reaches a route (this alphabet check is defence in depth: exact
route matching and the reader's attachment predicate refuse the same targets, so no test can tell the layers apart); the first segment must equal the capability
(constant-time comparison). A wrong capability and an unknown path give the same `404`. The attachment must satisfy the reader's
own predicate (well-formed kind, presentable, no reserved segment). (6) **Query**: exact names, at most once each, canonical
non-negative integers (`^(0|[1-9][0-9]{0,15})$`, safe-integer, `limit` 1 to `ENDO_COCKPIT_PAGE_MAX_LIMIT_V0`) or the route's
cursor grammar, at most 96 characters. A stream handoff query also allows a validated public session alias and
allows up to 384 characters in total.
(7) **Read budget**: a budget of read milliseconds that accrues at a duty cycle (default 0.25, with a 1,000 ms burst) from the
monotonic clock, lazily (no timer), and is **charged the time each authenticated read actually took**, so it can go negative; while
it is not positive the next read is `429` with `Retry-After` (the seconds until it recovers, at most 3,600: a budget with a tiny duty can owe far longer, and the answer is then "ask again in an hour", so every client can read the figure as a plain number and hold it in a timer). It is charged by time and not by
request because a request count does not bound a read that outlasts the refill: a 10 requests-per-second bucket never fired against
a 10,000-event store, whose reads take 0.3 s (measured: 30 back-to-back requests, 0 refused), where the time budget refused 25 of 30
and held the server to about a quarter of a core. Small stores are unaffected (30 back-to-back timeline requests on 1,000 events,
about 30 ms each: none refused). Unauthenticated and malformed traffic spends none of it. Every JSON response, error or not, carries `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`,
`Referrer-Policy: no-referrer`, `Content-Security-Policy: default-src 'none'; frame-ancestors 'none'` and a JSON content type.
The page and its assets (below) carry their own, narrower-for-script and wider-for-assets policy.
A refusal body is exactly `{"error":"<code>"}` from a closed set (`bad-request`, `forbidden`, `not-found`, `method-not-allowed`,
`misdirected-request`, `too-many-requests`, `internal-error`, `ambiguous-selection`, `source-absent`, `source-degraded`,
`source-unopenable`, `continuation-invalid`, `too-many-candidates`): never a path, an echo of the request, a message, a stack, a key or
the capability. An internal failure is a generic `500` that closes the connection; the host's optional `onError` hook receives the
error, the client never does.

**Network exposure.** The server listens on `127.0.0.1` only (an operating-system port by default, asserted after `listen`), with at
most 32 connections, an 8 KB header limit and header and request timeouts. A request the HTTP parser itself refuses (malformed, oversized,
timed out) gets the same fixed `400` and a two-second deadline to be read, after which the socket is destroyed, so a peer that never reads
cannot hold one of the 32 slots; on port 80 (where clients omit the port) the bare loopback names are accepted as the same authority. Loopback binding is not treated as authentication: the
Host check answers DNS rebinding, the Origin and fetch-metadata checks answer a hostile page the operator visits, and the capability
answers any other local process that does not know it. The capability is 256 random bits per launch (base64url), unrelated to the
digest key, never written into a response, a header or a source record. It is the **only** secret that guards the data: anyone on this
machine who learns the URL can read it, so it is shown once by the launcher and not logged (a shell history, a terminal log or a
screen share that captures it captures the access). It does not protect against another process running as the same user reading
this process's arguments or memory, and a query string is never used for it.

**Keys.** The library transport takes `digestKey` from its host, checks at startup that it is admitted (the round-29 rule, so a bad
key fails at launch, not per request), and reads no environment and creates no key. The launcher loads a **dedicated, persistent
cockpit key** with the existing `loadOrCreateEndoDigestKeyV0`, by default the file `cockpit-digest-key` beside the installation key
(`endoDigestKeyPathV0`'s directory; created once, mode 0600), or `--key-file <path>`. A refresh, restart or new launch needs no new key
and the same key gives the same ids and tokens for unchanged evidence across launches. The library can admit a private key
supplied by a trusted host, but the Studio host refuses the installation key file under any name and refuses a key path inside
the observed store (see [studio.md](studio.md#what-it-reads-and-what-it-may-write)). The dedicated cockpit key protects presentation
and selection tokens; recorded argument/result HMACs retain their original domains. A public fixture
key is for synthetic data only and is never a default. Global key storage is unchanged.

**Local launch.**

```text
npm run cockpit -- <store-root> [--key-file <path>] [--port <n>]
# cockpit (read-only, loopback only): http://127.0.0.1:<port>/<capability>/api/v0/snapshot
curl -s 'http://127.0.0.1:<port>/<capability>/api/v0/timeline?limit=20'
```

**Installed launch: `endo studio`.** `endo studio [<root>] [--root dir] [--port n] [--key-file path]` starts this same server on the frontend
packaged in the installed `dist/studio-ui/`; it is documented in [studio.md](studio.md). `cli/studio.ts` is a thin command: it
parses its arguments (an invalid invocation is exit 2, decided before anything is created), finds the frontend beside itself, and calls
the shared host, `cockpit-http/host.ts`, which checks the frontend is exactly its manifest, loads or creates the dedicated key (the one write a launch
can cause; never the observed store) and calls `startEndoCockpitServerV0` unchanged. `cockpit-http/launch.ts`, the development entry
above, is a second thin caller of the same host. The server gained nothing for this: its routes, guards, headers, read budget and
asset allowlist are as before. The command prints the access address once on stdout (a human line, an exception to the canonical-JSON convention) and keeps running
until SIGINT or SIGTERM closes the server and ends the process by itself, with status 0.

**Cost and the event loop (measured, `scripts/bench-cockpit-http.ts`).** A request is **not** cheap and is not made cheaper by a small page: the bridge reopens and validates the whole history on every
read (`cockpit/reader.ts`), the read is synchronous, and the transport adds nothing to it (no cache, index or worker; PR B does not
change this). One run on the development machine (Linux, Node 26, one registry, synthetic events of about 360 bytes, the server in its
own process with a read budget that never throttles, a **fresh server process per route** so "cold" is that process's first request (the operating system's page cache is warm: the store was just written), 10 repeated requests per cell; `node scripts/bench-cockpit-http.ts --work <dir>`; the
default budget would answer `429` to back-to-back reads of the longer histories):

| Events in the log | Log size | `snapshot` (200 events): cold / warm median / server CPU per request | `timeline?limit=100`: cold / warm median / CPU | Bytes of log validated per byte returned (snapshot / timeline) | Peak RSS |
| ---: | ---: | :--- | :--- | :--- | ---: |
| 1,000 | 0.35 MB | 121 / 58 / 71 ms | 53 / 34 / 47 ms | 3 / 8 | 160 MB |
| 10,000 | 3.6 MB | 347 / 277 / 317 ms | 310 / 262 / 296 ms | 27 / 76 | 266 MB |
| 50,000 | 18 MB | 1,351 / 1,339 / 1,455 ms | 1,341 / 1,268 / 1,424 ms | 137 / 380 | 433 MB |

Reading the table: (1) cost is linear in the **history**, about 25 to 27 microseconds of CPU per event, whatever the page size; a
100-event page costs about what a 200-event snapshot does, and "warm" is cheaper than "cold" only by the process's own warm-up (a fixed cost of about 20 to 70 ms: 63 ms of the 121 ms cold `snapshot` at 1,000 events, about half, and 19 ms of the cold `timeline`; at 10,000 events 70 ms (20%) and 48 ms (15%); at 50,000 under 1% and about 5%), because no source data is kept
(the server holds no source data between requests and the code keeps none; resident memory was 108 to 110 MB idle and 160 to 433 MB after the workloads, and whether that growth is reclaimable heap or retained was not measured).
(2) **While a read runs the server serves nothing else**: a cheap request made 20 ms after a read started waited 11 ms (1,000
events), 231 to 268 ms (10,000) and 1.2 to 1.3 s (50,000), the rest of the read. Concurrent requests therefore queue rather than
run together, which is also the concurrency bound on expensive reads (the read budget above is the bound on how much of the time they may use). (3) **Idle is
idle**: no CPU was measured over 3 s windows before every workload and after all but one (a 3 ms per second reading, at the 10 ms
resolution of the process clock tick, was seen once just after a workload, in an earlier run); no timer, poll, watcher or worker
exists in the transport, and the process holds one listening socket (Node's own connection-checking timer aside). (4) Request amplification is one read of each source per request: `snapshot` opens the event log
once and each attachment's registry once, `timeline` and `runtime` one source; no source is read twice within a request.

**What this does and does not show about inference.** Nothing here ran an inference workload, and no claim is made about its
throughput. The measured input to a budget is CPU time per request on the process that serves it: about 0.03 s at 1,000 events,
0.3 s at 10,000 and 1.3 s at 50,000. A cockpit that refreshes a 50,000-event store every 10 seconds would keep one core about 13%
busy on the server's process; against the eventual target of under 1 to 2% inference-throughput regression during normal use,
**the current design fits short histories and an operator-driven refresh, and does not fit a long history refreshed on a timer**.
The server never refreshes by itself, and the rest is the bridge's cost (reads that validate the whole log), which an incremental
read position or an index would remove; that is deliberately not built here. If the cockpit runs beside inference, run it as a
separate process at lower priority (`nice`), and keep the page size small only to bound the response, not the cost.

**The page's routes.** When the host passes the built page (`ui`, a map of file name to content held in memory; the server reads no
file), `GET /<cap>/` is the page and `GET /<cap>/assets/<name>` serves each other file, by exact name, with no query string; `/<cap>`
without the slash stays a `404` (a redirect would put the capability in a header). Both go through every guard above, spend none of the
read budget, and carry `Content-Security-Policy: default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src
'self'; font-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; require-trusted-types-for 'script'; trusted-types 'none'` (no inline
script or style, nothing remote, and any HTML sink throws), plus `X-Frame-Options: DENY`, same-origin opener and resource policies and a
`Permissions-Policy` that turns the powerful features off. The frontend's own requests are relative (`./api/...`), so the capability is carried
by the browser's address and never appears in a query string, a script or a log. See [cockpit-ui.md](cockpit-ui.md).

**Not in this stage.** A freshness endpoint (above), an evidence-inspection endpoint, SSE or any push, a watcher, an incremental
index, a cache, authentication beyond the capability, and TLS (the traffic never leaves the loopback interface). The installed command is `endo studio`
(above); an `--open` option, a daemon and any non-loopback listener are not offered. The server is not a general file server: it serves the files the host handed it by exact name and reads none
itself, opens nothing the bridge does not open, and refuses to name a path.
