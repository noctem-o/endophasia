# COORDINATOR-LIVE-OBSERVATION-001B-1 — post-sentinel store identity

**Executive verdict:** implementation evidence for independent audit, not audit closure, observation eligibility, or installed-runtime acceptance. The production change adds an explicit offline CLI and storage codec; ordinary recorded operations do not require identity. No mount, association, admission, transport, browser credential, or UI is added.

**Baseline (source-verified):** `origin/main` `0ac6a7ce7d1e07f0aed7be0edac000fb1d478f31` (endophasia#215), parents `fbb0fe224b9d6ed422d3043eab298db20991ae7e` and `689dc3878e6d14d3efdc1c3e481da9f1dd4e5f93`, tree `2a527d75c0e70c5a65a404eb368166126528d7c4`. [001A §3](coordinator-live-observation-001a.md#3-e4-and-identity-substrate-dr-01) and the [review matrix](coordinator-live-observation-001a-review.md#clo-01clo-19-production-acceptance-matrix) remain unchanged.

## Manifest and operator contract

On an eligible root `STORE-IDENTITY` is a regular, effective-user-owned, `0600` file with exactly one link in settled standing. Its bytes are UTF-8, compact JSON with the keys in this order and one trailing LF:

```json
{"schemaVersion":"endo.store-identity.v0","storeUuid":"12345678-1234-4234-8234-123456789abc"}
```

The UUID is lowercase RFC-variant UUIDv4. The [codec](../../storage/store-identity-encoding.ts) round-trips exactly these bytes, rejecting duplicate/extra keys, alternate escaping, whitespace/order, encoding changes and UUIDs taken from arbitrary text. The [reader](../../storage/store-identity.ts) opens nofollow and nonblocking, checks type, owner, mode, inode and metadata, and reads at most 513 bytes (512-byte limit plus a probe). `unsupported-version` is reserved for a canonical envelope with a different version of the same schema family; other byte/schema failures are `malformed`. `conflict`, `incomplete-enrollment`, `format-unavailable`, `absent` and `valid` are distinct. `valid` is structural standing at inspection, not a proof of a prior successful flush, unbroken provenance, recorded integrity, or live eligibility.

```shell
endo store identity inspect --root dir
endo store identity adopt --root dir --commissioned-new [--commit]
endo store identity recover --root dir --receipt '<receipt JSON>' [--commit]
endo store identity enroll --root dir --new-lineage [--commit]
```

- All commands require an explicit root. `inspect` prints diagnostic JSON; it never writes. Mutation commands default to dry-run (`publish` or `verify-existing`), which does not generate a UUID, fsync, or change any name. A refusal exits nonzero with a typed diagnostic on stderr, not a receipt.
- `adopt --commissioned-new` is an operator assertion based on independent commissioning knowledge, not a claim inferred by inspecting E4. It publishes a UUID or verifies and converges on the existing winner, including a retry on that same commissioned store.
- `recover --receipt` reconstructs and restores the exact prior bytes or verifies an existing matching identity. A different valid winner is a conflict even if another process won during recovery. A receipt must be independently trusted by the operator; its digest is an integrity check, not a signature.
- `enroll --new-lineage` deliberately asserts **no continuity** and refuses any existing manifest or concurrent winner. An absent name could mean never enrolled, deleted/lost identity, or a lost/incomplete enrollment. No default mutation silently chooses among these. There is no in-place fork: prepare a separate eligible identity-free root offline before asking for a new lineage.
- A committed success emits one line with ordered keys `schemaVersion` (`endo.store-identity-receipt.v0`), `storeUuid`, and `sha256` (lowercase hex of the exact manifest bytes, including LF). Save this receipt independently of the store. It carries no path, credentials or authority. The recovery argument accepts exactly that compact line, with or without the trailing LF.

## Enrollment, concurrency and recovery

Eligibility is narrower than recorded E4 support: `e4-sentinel-only` with matching witness and no reported barrier residue, unexpected legacy log or known E4 initialization temps. The existing [barrier](../../storage/store-format.ts) stays byte-for-byte unchanged. Root-level placement matches 001A; no sentinel-less exception was introduced. Loss of the sentinel still refuses identity, and a premature manifest/stage is still visible to the original barrier. `endo store init` remains format-only.

1. Verify the established barrier on the explicit path; pin the directory; recheck the path binding, same eligible sentinel and witness under the pin before mutation. An ineligible root gets no identity artifacts.
2. Open an exclusive, private same-root `.STORE-IDENTITY.stage-<uuid4>`; write canonical bytes; fsync that descriptor. Recheck the eligible pinned root and stage identity, then use `linkSync` to publish without overwriting.
3. Reopen the winner. A winning adopter verifies that it is its own staged inode with exactly the expected two links. An `EEXIST` loser waits for a verifiable single-link winner. After verifying the winner, fsync the directory, unlink only this invocation's own verified staging name, wait for staging to drain, then fsync the directory again and recheck standing. Existing-identity verification fsyncs the validated file and directory. Commit success requires final single-link standing, no observed identity residue, compatible expected identity, and successful required syncs. Bounded waits permit concurrent approved adopters to converge, but neither arbitrate ownership nor diagnose stale processes.
4. If interrupted before link, an orphan stage is not a manifest. If interrupted after link but before cleanup, a winning manifest may still share the inode with its stage. Unknown files, stages or hard-link aliases are never adopted, promoted, or automatically removed by recovery. Quiesce all processes; independently inspect and preserve evidence. An operator may quarantine a verified orphan or remove the independently verified staging *alias* without touching the final name (merely moving the alias on the same filesystem does not reduce its link count). Do not delete the E4 sentinel. If residue cannot be explained, stop. Retry with the separately saved receipt to preserve continuity; a commissioned-new retry is only for a store independently known to have been commissioned as new.
5. A failed file or first directory fsync can leave a stage; a failed last directory fsync or kill after cleanup can leave a structurally valid single name without a success receipt. Retry can verify and flush a matching winner, or restore exact bytes if the name is absent, once residue is resolved. With no trusted continuity proof and a missing manifest, the only minting choices are independently commissioned-new or explicit new lineage. No operation overwrites a valid or invalid final name.

**R1-F3:** receipt and reconstruction are implemented; interrupted attempts either verify/restore from independent evidence or give a non-success diagnostic. 001A considered removing a known prior staging name during offline recovery. This implementation is stricter: no command unlinks a stage it did not create, even if a previous process's alias matches the winner. Manual triage is explicit, with no PID-based inference. A crash before returning the receipt is not a receipt.

## Filesystem assumptions and limitations

**Source-verified:** Linux only, trusted local operator and kernel, effective-user-owned root not writable by group/others, trusted ancestors and filesystem, and operator maintenance (no unapproved writers, remount, or replacement; explicitly approved identity adopters may race). Require local filesystem semantics for hard links, coherent inode/link counts, exclusive create and file/directory fsync. The program does not certify filesystem type, local mount provenance, or the storage hardware's persistence claims.

The supplied path is used for the first barrier check, `lstat`, nofollow directory open, and path-binding rechecks. The live descriptor pins the root; comparisons use BigInt `dev:ino`. Subsequent barrier and child operations use paths under `/proc/self/fd/<dirfd>` while that descriptor stays open, and fsync uses actual descriptors. Node 26.15.0 and 22.19.0 have no public `fs.openat`. The checks are not atomic with each other or with named `link`, `unlink` and enumeration. Procfs narrows ancestor replacement exposure but is not an openat-based sandbox: a concurrent same-UID process can still rename or mutate children between checks, replace path bindings, or perform an ABA. A positive result describes verified standing at the end of this call, not what future processes may do. The identity file's byte read is bounded; checking for namespace and E4 temp residue enumerates the relevant directories. No OS locking of the operator or enforcement of maintenance is claimed.

Process kill and EIO injection test namespace/retry behavior, **not** power loss, a corrupt filesystem/kernel, or device cache behavior. Offline copies/restores may share logical UUIDs; their physical inodes may differ. No mount incarnation, project association, equivalence proof, or admission is inferred from matching UUIDs.

## Acceptance evidence and Neon handoff

The [fixture suite](../../tests/store-identity.test.ts) exercises old E4 reader and writer APIs and the unchanged barrier around each publication/sync checkpoint, eight gated adopting processes, conflicting recovery, an unresolved concurrent stage, four SIGKILL windows and injected fsync failures. It checks lost/missing witness, mixed stores, unknown residue, canonical/metadata validation, inode substitution, copy/move/exact restoration, deliberate new lineage and CLI flags/receipts. **Independently observed:** the baseline archive's actual reader and writer ran before and after enrollment on XFS under both Nodes; old and new readers agreed, old appends still worked. **Independently observed mutation control:** removing the single-link guard in an isolated source copy turned the external-hard-link rejection test red.

The DR-01 controls first demonstrate the production guard makes no write, then reproduce the counterexamples with direct fixture writes: A1 `STORE-IDENTITY` or A2 `.STORE-IDENTITY.tmp-negative` under a live init lock → `format-barrier-broken`; A3 `STORE-IDENTITY` in an otherwise empty root → `legacy-uninitialised`. The test does not relax any baseline barrier state.

**Dual-runtime results (runtime-reported unless noted):**

| Check | Node 26.15.0 | Node 22.19.0 |
| --- | --- | --- |
| Focused `store-identity`, `event-store-format`, `event-store-read`, `endo-event-store` files, identity roots on XFS | 126 passed | 126 passed |
| Baseline archive read/write before and after enrollment on XFS | Pass (independently observed) | Pass (independently observed) |
| Packed identity CLI init/adopt/recover with type stripping disabled | Pass; exact receipt/bytes; 0 path-canary matches | Pass; exact receipt/bytes; 0 path-canary matches |

The counts overlap standard suites and are not additive. The Captain's run report records per-command standard-suite and hosted-CI standing, including failed or inconclusive runs. To repeat the focused matrix, set a short `TMPDIR` (e.g. `/tmp/e1b1`), set `ENDO_IDENTITY_TEST_ROOT` to an existing disposable directory on XFS, and use each runtime's `node node_modules/vitest/vitest.mjs run tests/store-identity.test.ts tests/event-store-format.test.ts tests/event-store-read.test.ts tests/endo-event-store.test.ts --reporter=verbose`.

**CLO-01** is implementation/fixture evidence only; mount and observation standing are out of scope, and durability beyond checked syncs is unverified. **CLO-15** covers adjacent recorded E4 and existing workspace/DEVELOP/browser/package regressions only; the old/new peer and optional D′ cases belong to 001C. None of the tests close Claude live acceptance or the installed-provider E4 format-writing gate.

**Future dependencies:** R1-F1 (presentation credential ergonomics, 001B-2/001D) and R1-F2 (observation transport binding, 001C) remain open and not implemented here.

**Neon:** reproduce the focused XFS cases on both Node versions, then try forcing same-UUID inode substitution, excess links, contender interleaving with a failed sync, and receipt-loss ambiguity. Compare recorded behavior against the exact baseline. Audit filesystem and operator assumptions separately from the process-kill transcript; do not promote fixture evidence to installed-provider acceptance.
