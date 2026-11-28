# Architecture — B–D

This is the implementation update to the A1 architecture and consumer inventory. Paths under the root:

| Path | Role |
| --- | --- |
| `events/events.log` | Original stream, frozen under E4. No moves, re-encoding, or shared append order. |
| `events/session-attachment.lock` | Original PID lock on legacy; permanent format sentinel on E4. |
| `events/attachments/FORMAT` | Write-once witness. |
| `events/attachments/<id>/attachment.lock`, `events.log` | Attachment lock and log. |
| `harness/<id>/records.log` | Existing registry; a write on an E4 root requires the attachment's lock. Opening an empty registry no longer makes a directory. |
| `develop/` | Unchanged root-wide governance and attempt reservation. |

## Storage

`attachEndoEventStoreWriterV0` is the storage admission entry for E. It returns a writer and its lifetime; the attachment variant carries a process-local lock handle backed by the lock's disk identity. There is at most one writable event store per handle. A forged, released or wrong-root handle cannot open or append. Legacy callers use the existing store and the legacy PID lock. Ingest and DSH now participate in that lock; DSH snapshots log identity before preflight and validates it again after acquiring, before appending. Unsupported writable explicit log paths cannot bypass the format guard.

The D4a order for E is outermost first: store-format/init, `capture.lock`, `attachment.lock`, `coordination.lock.<n>`, `records.lock.<n>`. A holder of the attachment lock may take the numbered registry lock; a holder of the registry lock never takes the attachment lock. Never hold `coordination.lock.<n>` and `tasks.lock.<n>` together or take two attachment locks. B–D validates the attachment lock before an E4 registry write but does not introduce the numbered registry lock. Frame format, decoding, fsync per append, and preservation of cut bytes on torn-tail recovery are reused. Artifact and blob puts use independent exclusively created temp names.

## Reads

Every `readEndoEventStoreV0` variant declares its coverage: store or selected scope, included stream keys, discovery completeness, attachment and byte truncation separately, the skipped names observed within discovery, and global, local or unavailable verification. Discovery considers both attachment paths and the independent commitment inventory and records an entry encountered beyond the cap; it does not claim an inventory of omitted streams. If discovery changes during the read, or any candidate committed history could not be inspected, global verification is unavailable. This is a cross-stream identity check over covered stable buffers, not an atomic multi-file snapshot. Selection never proves global identity, even when it appears to name every stream.

The result distinguishes byte-local standing and length from the global claim. An attachment can decode cleanly while having no globally admitted events. A local read never gives positive or negative whole-store session or count claims. Stream pages keep their stream key and prefix hash and carry the standing's verification label; the end of a page is the end of that observed prefix, not proof of store completeness. `EndoStreamCountV0` counts physical records, not unique IDs or sends. It returns `unavailable`, with coverage and no number, for selected, truncated, undiscovered, absent or barrier-broken reads. Exact and lower-bound counts use only globally admitted records; an exact count additionally needs verified store-level commitment inventory. A lower bound names the uncertain scope.

Charge stable log buffers to the shared log-byte budget before any hashing, decoding or validation; malformed contents are not free. A read that fails to obtain a stable buffer is uncertain, not a budget refusal and not charged. For legacy growth with a hash-matching seal, verify and decode exactly the sealed range, including its count and identity digest; a malformed or duplicate append after it is diagnostic only. An attachment missing its log is not a healthy sibling. A stable, matching zero watermark and receipt can account for an unwritten log; a missing nonempty committed log or missing companion is unknown, not a shorter history.

Within each stream the writer's order is append order. Derivation accepts parents in the same stream and parents in the verified sealed legacy prefix owned by the child's own attachment; a cross-attachment parent is a finding. Different streams' positions are incomparable. No global cursor or global sequence exists. Coordinator's compatibility summary can collect globally verified prefixes only when a session is never split across streams; otherwise its legacy reducer cannot claim lifecycle order. In all E4 stores, the production DEVELOP attempt projection returns unavailable on E4: it cannot interpret its `after` predicate over concatenated streams. Legacy whole-log readers and legacy status/events commands refuse E4 and broken barriers. The descriptor-pinned Coordinator reader never mounts a legacy log as if it were the whole store on E4 or for an untrusted barrier.

The resume helper returns the attachment writer's committed stream and the independently verified legacy segment separately. This is a route-local replay input, not a claim that all peers were inspected.
