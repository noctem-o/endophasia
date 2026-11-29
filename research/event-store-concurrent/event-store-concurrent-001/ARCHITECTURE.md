# Architecture — B–F

This is the implementation update to the A1 architecture and consumer inventory. Paths under the root:

| Path | Role |
| --- | --- |
| `events/events.log` | Original stream, frozen under E4. No moves, re-encoding, or shared append order. |
| `events/session-attachment.lock` | Original PID lock on legacy; permanent format sentinel on E4. |
| `events/attachments/FORMAT` | Write-once witness. |
| `events/attachments/<id>/attachment.lock`, `events.log` | Attachment lock and log. |
| `harness/<id>/records.log` | Existing registry; appends and recovery recheck the file under `records.lock.<n>`. Read-only opens do not make a directory. |
| `capture/capture.lock` | One capture writer per root; it also holds the legacy writer lock for the capture substore until its queue drains. |
| `develop/` | Unchanged root-wide governance and attempt reservation. |

## Storage

`prepareEndoEventStoreFormatV0` classifies the target before entry-point writes; the shared writer uses the existing PID lock on legacy roots or binds a writer and lock to the selected attachment on E4. There is at most one writable event store per handle. A forged, released or wrong-root handle cannot open or append. Pi seeds reconnect from its verified sealed legacy history and its own stream, not siblings. Codex admits the writer before prechecks. Ingest and DSH refuse absent or broken roots and default to `endo.ingest` and `dsh.import` on E4; DSH rechecks the log identity under lock before append. Generic ingest accepts only records whose producer is `endo.ingest`, including when its target stream has an explicit override. It does not relabel foreign evidence or mint DSH-native event IDs. Unsupported writable explicit paths cannot bypass admission.

The D4a order is outermost first: store-format/init, `capture.lock`, `attachment.lock`, `coordination.lock.<n>`, `records.lock.<n>`. Standalone identification can take the short registry lock without opening an event writer. A holder of the registry lock never takes an attachment lock. Never hold `coordination.lock.<n>` and `tasks.lock.<n>` together or take two attachment locks. The registry checks duplicate IDs under its short lock; an idempotent retry must match the record's bytes. Capture ownership does not block non-capture attachments; a plain attachment cannot infer capture ownership from the shared path.

## Reads

Every `readEndoEventStoreV0` variant declares its coverage: store or selected scope, included stream keys, discovery completeness, attachment and byte truncation separately, the skipped names observed within discovery, and global, local or unavailable verification. Discovery considers both attachment paths and the independent commitment inventory and records an entry encountered beyond the cap; it does not claim an inventory of omitted streams. If discovery changes during the read, or any candidate committed history could not be inspected, global verification is unavailable. This is a cross-stream identity check over covered stable buffers, not an atomic multi-file snapshot. Selection never proves global identity, even when it appears to name every stream.

The result distinguishes byte-local standing and length from the global claim. An attachment can decode cleanly while having no globally admitted events. A local read never gives positive or negative whole-store session or count claims. Stream pages keep their stream key and prefix hash and carry the standing's verification label; the end of a page is the end of that observed prefix, not proof of store completeness. `EndoStreamCountV0` counts physical records, not unique IDs or sends. It returns `unavailable`, with coverage and no number, for selected, truncated, undiscovered, absent or barrier-broken reads. Exact and lower-bound counts use only globally admitted records; an exact count additionally needs verified store-level commitment inventory. A lower bound names the uncertain scope.

Charge stable log buffers to the shared log-byte budget before any hashing, decoding or validation; malformed contents are not free. A read that fails to obtain a stable buffer is uncertain, not a budget refusal and not charged. For legacy growth with a hash-matching seal, verify and decode exactly the sealed range, including its count and identity digest; a malformed or duplicate append after it is diagnostic only. An attachment missing its log is not a healthy sibling. A stable, matching zero watermark and receipt can account for an unwritten log; a missing nonempty committed log or missing companion is unknown, not a shorter history.

Within each stream the writer's order is append order. Derivation accepts parents in the same stream and parents in the verified sealed legacy prefix owned by the child's own attachment; a cross-attachment parent is a finding. Different streams' positions are incomparable. No global cursor or global sequence exists. Coordinator v0 preserves its legacy shape and reports the weakest mixed-store standing. V1 exposes individual streams and distinguishes found, uncertain and incomplete discovery. Both withhold incompatible lifecycle histories. The sandbox pins regular logs and only the format and commitment files needed to verify them; it excludes locks, temp files and discards.

DEVELOP keeps independent plan, receipt and worktree evidence, but refuses execution or bridge conclusions that need cross-stream position. The scheduler omits counts it cannot establish. Cassette and trajectory readers use the selected attachment and its verified legacy prefix, and refuse incomplete, ambiguous or unverified inputs. Studio leaves the legacy snapshot and timeline cursor semantics intact; its stream-keyed routes bind each cursor to one stream and prefix. CLI status states coverage and per-stream standing; `endo events` defaults to the legacy prefix and names an attachment explicitly to read it. `endo harness overview` computes lifecycle facts only from globally admitted evidence in the selected route. Otherwise it labels observed lifecycle records local and withholds the derived overview.

The resume helper returns the attachment writer's committed stream and the independently verified legacy segment separately. This is a route-local replay input, not a claim that all peers were inspected.
