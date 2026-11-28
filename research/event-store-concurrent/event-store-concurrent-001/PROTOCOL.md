# Store-format protocol — implemented B–D

This is the implementation update to the A2 protocol. The closed, fixture-pinned sentinel carries `schemaVersion: "endo.store-format.v0"`, `format: "per-attachment-v1"`, `createdAt`, `attachment` (operator-readable), `origin` and `legacy`. There is no `pid` or `token`. Created roots use `legacy: null`. Migrated roots use a seal of `{bytes, frames, sha256, prefixDigest}` or `{logPresent: false}`. Both digests in a present-log seal are lowercase SHA-256 hex. The prefix digest hashes newline-terminated, canonical per-event hashes, so a present empty log uses the SHA-256 of empty input rather than null.

| Classification | Writes | Reads |
| --- | --- | --- |
| `absent` | The new attach API creates E4. No legacy file is created. | No store; no negative activity claim. |
| `initialising` | The init owner holds a PID lock; another attacher waits for a bounded period, or recovers a dead owner through #182. | Diagnostics only. |
| `legacy-uninitialised` | Legacy lock and path remain valid. No implicit migration. | No legacy event log yet. |
| `legacy-only` | One PID-locked writer via the attach entry. | Legacy frames and original recovery semantics. |
| `mixed` / `e4-sentinel-only` | Only attachment streams, each under its lock. | Retain originally sealed legacy history and individual streams. |
| `legacy-seal-drift` | Legacy writes refused. Attachment writers do not wait, refuse, or prompt. | Uncertainty is confined to legacy. On growth with a proven intact prefix, present the original sealed prefix as evidence; the suffix is diagnostics only. |
| `format-barrier-broken` | All event and registry writers refuse. Never recreate or remove format artefacts. | Diagnostics only, no complete or absent activity claim. |

Initialisation stages a **complete PID lock and its containing directory** next to the root, after read-only classification, then publishes the `events/` directory by rename. That avoids a visible bare `events/` between mkdir and lock publication: a bare directory is a real legacy-uninitialised root, and cannot be treated as absent by a racing attacher. Under the lock the winner rechecks the root, syncs and renames the sentinel over its own lock, then syncs the directory and publishes the witness. The loser re-detects, and after publication both can open their own streams. The first attacher announces creation once. Explicit CLI initialisation shares the protocol and reports the same creation line.

An intact sentinel and a valid witness that differ only on the seal produce drift, not a write lockout. A broken barrier is separate (exit 2 in status; drift exits 0). Growth with an intact hash of the sealed prefix, growth with a rewritten prefix, truncation, deletion, appearance, and same-size rewrite are different report kinds. A read with insufficient bytes to verify the legacy seal does not claim it verified. A local append or read failure in one attachment does not seal siblings.

Discovery and duplicate examination establish what this read saw, not a shared clock. Conflicting copies of one id in two attachment streams are both marked and both lose their evidence (D-R2-01); enumeration order never picks a winner. Against a sealed legacy copy, the attachment copy is the later one and is marked; a proven outside-seal legacy copy is quarantined to legacy instead. Neither identical nor conflicting duplicates disappear from the diagnostic arrays. `derivedFrom` across attachments is a finding. A parent in the verified sealed legacy prefix and owned by the child's own attachment is ordinary lineage (D-R2-06). A parent only in unverified bytes, or possibly in a stream the read did not cover, is `unresolved-derivation` and quarantines the child, so a narrower read never admits what a wider one refuses.

A store read whose barrier is broken, still initialising, or changed during the read is a distinct `evidence: false` result that names the streams present and carries no events, standings or aggregate (D-R2-07). Legacy-shaped event consumers (the evidence bridge and coordinator status) answer `unavailable` for it, never an empty partial log.

An ordinary attach refuses a stream that ends in a partial frame, because a damaged length prefix looks the same as a torn append; `endo store recover --root <dir> --attachment <id>` cuts it under the attachment lock and preserves the bytes as `events.log.discarded-*`. While that file remains, readers report the stream `incomplete-uncertain` and session lookup stays `unknown` (R1 #3).

A `format-tmp-<dead pid>-*` with no sentinel is migrator residue, not sentinel loss; migration deletes only those temps. An `events/` holding only `.recover` and dead temps, with nothing else in the root, is an interrupted first initialisation (`initialising`), never `legacy-uninitialised` (R1 #4, #5, R2-02).

A writable legacy event store requires the held canonical legacy writer lock for that root, checked at open and before each append. One handle admits one writable event store. Read-only opens need no handle. An unexpected log generation change invalidates the exclusive handle, including when the byte count did not change. The witness compares the complete canonical sentinel: a legacy-seal-only difference is drift, and a difference in any other field breaks the format barrier. An incomplete PID lock with no surviving E4 artefacts still refuses writes; the operator can recover after stopping all writers and confirming that the damaged file is a PID lock, not a sentinel.

R1 #10's registry half belongs to E/F. Duplicate-id refusal must run under its numbered `records.lock.<n>`, since the CLI identify path holds no attachment lock.

## R3: committed attachment watermarks

With the attachment lock held, an append fsyncs the frame before publishing the committed watermark via a synced temporary file and atomic rename, then fsyncs the containing directory before acknowledgement. The versioned watermark records the committed frame end and count, final frame checksum, digest of ordered event IDs, and a digest of all committed bytes. Creation syncs the attachment and parent directory entries; a clean pre-watermark stream can establish a baseline under the lock, but a read of such a stream alone cannot prove a committed history. This only establishes the observed baseline, not proof of what was acknowledged by older binaries.

If the on-disk generation changes under a live exclusive writer, the handle is invalid, including for reads of its in-memory index. Reopen checks the watermark against the prefix and refuses a shorter, missing or divergent committed log. Recovery never cuts into the committed prefix. Bytes beyond the watermark were not acknowledged; explicit tail recovery preserves those bytes before cutting them, even when they form complete frames. This protocol covers observed local POSIX generations, not hostile replacement of both log and watermark or loss of the whole attachment directory before discovery.

## R3: read claims

Global verification means discovery completed, no log was skipped for budget, and the reader covered all candidate committed histories needed for cross-stream identity checking. It does not mean every event was admitted: a conflict may still quarantine both streams. On limited coverage the standing is marked local, globally admitted length is zero, and counts are unavailable with coverage metadata. An absent root does not yield an exact zero. A valid sealed legacy prefix survives malformed post-seal bytes; stable malformed buffers still cost bytes. Broken or changing format barriers give no ordinary event pages. Legacy order-sensitive attempt projections likewise answer unavailable on E4.
