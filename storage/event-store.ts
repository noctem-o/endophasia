/**
 * Phase 12 — the durable event store (README "## Phase 12 — Operational substrate &
 * integration", work item: "storage/ durable append store"). The in-memory
 * `EndoEventStoreV0` semantics — ingest with namespace + duplicate-id enforcement, the
 * forward page, the persisted record — over the durable frame log at
 * `root/events/events.log`. One frame holds the canonical JSON of one validated event, so
 * a frame is an event record on disk.
 *
 * Legacy opens decode and validate every readable frame before recovering a torn tail;
 * a checksum failure instead seals the log. An attachment open verifies its committed
 * watermark against an independent receipt first, and never admits bytes beyond it.
 * An existing attachment log without either commitment can only be inspected locally. An attachment
 * writer never cuts a suffix unless explicitly recovering it, and recovery preserves
 * discarded bytes with their length and digest.
 *
 * Opened with `{ readOnly: true }`, the store creates no directory and truncates nothing: a
 * torn tail is reported (`truncated`, `tail`) and left in place, and `ingest` throws.
 *
 * Every `ingest` validates in memory, writes and syncs the frame, and, for an attachment,
 * publishes and syncs the new commitment. A failed write or changed exclusive generation
 * invalidates the handle rather than serving a stale in-memory view.
 */

import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import type { EndoEventCoordinatesV0, EndoEventV0 } from "../protocol/event.ts";
import type {
	EndoEventRecordPageQueryV0,
	EndoEventRecordPageV0,
	EndoEventRecordV0,
	EndoResourceUsageV0,
} from "../protocol/event-record.ts";
import { canonicalEndoJsonV0, sha256HexV0 } from "../runtime/contracts/canonical-json.ts";
import { createEndoEventStoreV0 } from "../runtime/contracts/event-store.ts";
import { openEndoAttachmentCommitV0 } from "./attachment-commit.ts";
import { assertEndoAttachmentLockV0, type EndoAttachmentLockHandleV0 } from "./attachment-lock.ts";
import { assertEndoCommitmentInventoryV0, endoAttachmentReceiptPathV0 } from "./commitment-inventory.ts";
import type { EndoEventReadCoverageV0 } from "./event-store-read.ts";
import { type EndoEventStreamIdV0, endoEventStreamKeyV0, endoEventStreamPathV0 } from "./event-stream-path.ts";
import {
	createEndoFrameLogV0,
	decodeEndoFrameLogV0,
	type EndoDurableStoreOptionsV0,
	type EndoFrameLogReadV0,
	type EndoFrameLogRecoveryV0,
	endoFrameLogRecoveryV0,
} from "./log.ts";
import {
	assertEndoLegacyStoreWritableV0,
	endoLegacySealPresenceV0,
	hasEndoStoreSentinelV0,
	inspectEndoStoreBarrierV0,
	refuseEndoStoreBarrierV0,
} from "./store-format.ts";
import { assertEndoLegacyWriterLockV0, type EndoLegacyWriterLockV0 } from "./writer-lock.ts";

/**
 * How open classified the event log, and what it discarded.
 */
export interface EndoDurableEventStoreRecoveryV0 extends EndoFrameLogRecoveryV0 {
	/** True when the discarded bytes included a partial frame. */
	discardedPartial: boolean;
	preWatermark?: true;
}

/**
 * The durable event store of one root: the in-memory event-store surface plus recovery and
 * close.
 */
export interface EndoDurableEventStoreV0 {
	/** The number of ingested events (the readable prefix when sealed). */
	readonly length: number;
	/** Ingest one endo.event.v0 and return the stored frozen copy. Throws when read-only, sealed, dead, or closed. */
	ingest(value: unknown): EndoEventV0;
	/** A forward page of the stored events, same semantics as the in-memory store. */
	page(query?: EndoEventRecordPageQueryV0): EndoEventRecordPageV0;
	/** Materialise the persisted record for an endo.evidence.* id. Throws on invalid arguments. */
	record(id: string, coordinates?: EndoEventCoordinatesV0, resources?: EndoResourceUsageV0): EndoEventRecordV0;
	/** How open classified the log. */
	recovery(): EndoDurableEventStoreRecoveryV0;
	/** Close the store; every later operation throws. */
	close(): void;
}

const decoder = new TextDecoder("utf-8", { fatal: true });

type LegacyLogOptions = Omit<EndoDurableStoreOptionsV0, "readOnly"> & { logPath?: string };

export type EndoDurableEventStoreOptionsV0 = LegacyLogOptions &
	({ readOnly: true; writerLock?: never } | { readOnly?: false; writerLock: EndoLegacyWriterLockV0 });

const openLegacyWriters = new WeakSet<EndoLegacyWriterLockV0>();

/**
 * Create (or reopen) the durable event store under `root`.
 */
export function createEndoDurableEventStoreV0(
	root: string,
	options: EndoDurableEventStoreOptionsV0,
): EndoDurableEventStoreV0 {
	const legacyPath = endoEventStreamPathV0(root, { kind: "legacy" });
	const path = options?.logPath ?? legacyPath;
	if (resolve(path) !== resolve(legacyPath))
		throw new TypeError("log overrides are not allowed; use an explicit event stream or an attachment writer lock");
	const lock = options?.writerLock;
	const assertWritable = () => {
		assertEndoLegacyStoreWritableV0(root);
		assertEndoLegacyWriterLockV0(root, lock);
	};
	if (options?.readOnly === true) return openReadOnlyEventLog(root, path, options);
	assertWritable();
	if (lock === undefined) throw new TypeError("missing legacy writer lock");
	if (openLegacyWriters.has(lock)) throw new TypeError("this legacy lock already has an open event writer");
	const store = openEventLog(path, options, { assertWritable });
	openLegacyWriters.add(lock);
	let closed = false;
	return {
		...store,
		get length() {
			return store.length;
		},
		close() {
			if (closed) return;
			closed = true;
			store.close();
			openLegacyWriters.delete(lock);
		},
	};
}

const openWriters = new WeakSet<EndoAttachmentLockHandleV0>();

export function openEndoAttachmentEventStreamV0(
	root: string,
	lock: EndoAttachmentLockHandleV0,
	options: { maxReadBytes?: number; recoverTornTail?: boolean } = {},
): EndoDurableEventStoreV0 {
	const attachmentId = lock.attachmentId;
	const assertHeld = () => {
		const state = inspectEndoStoreBarrierV0(root);
		refuseEndoStoreBarrierV0(root, state);
		if (!hasEndoStoreSentinelV0(state)) throw new TypeError("an established per-attachment-v1 sentinel is required");
		assertEndoCommitmentInventoryV0(root, state.raw);
		assertEndoAttachmentLockV0(root, attachmentId, lock);
	};
	assertHeld();
	if (openWriters.has(lock)) throw new TypeError("this attachment lock already has an open event writer");
	const path = endoEventStreamPathV0(root, { kind: "attachment", attachmentId });
	const store = openEventLog(
		path,
		{ maxReadBytes: options.maxReadBytes },
		{
			assertWritable: assertHeld,
			attachmentReceipt: endoAttachmentReceiptPathV0(root, attachmentId),
			beforeTruncate(read) {
				if (options.recoverTornTail === true) return;
				const reason = read.truncated ? "ends in a partial frame" : "has an uncommitted suffix";
				throw new TypeError(
					`${path} ${reason}; nothing was changed. An ordinary attach does not cut it. Stop every writer for ${attachmentId}, then run: endo store recover --root ${root} --attachment ${attachmentId}`,
				);
			},
		},
	);
	openWriters.add(lock);
	let closed = false;
	return {
		...store,
		get length() {
			return store.length;
		},
		close() {
			if (closed) return;
			closed = true;
			store.close();
			openWriters.delete(lock);
		},
	};
}

export function openEndoEventStreamReadOnlyV0(
	root: string,
	id: EndoEventStreamIdV0,
	options: { maxReadBytes?: number } = {},
): EndoDurableEventStoreV0 & { readonly coverage: EndoEventReadCoverageV0 & { readonly verification: "local" } } {
	const store = openReadOnlyEventLog(root, endoEventStreamPathV0(root, id), options, id);
	return Object.assign(store, {
		coverage: {
			scope: "selected",
			includedStreams: [endoEventStreamKeyV0(id)],
			discoveryComplete: false,
			truncated: { attachments: false, bytes: false },
			skippedAttachmentNames: [],
			verification: "local",
			commitmentInventory: "not-read",
		} as const,
	});
}

function openReadOnlyEventLog(
	root: string,
	path: string,
	options: EndoDurableStoreOptionsV0,
	stream?: EndoEventStreamIdV0,
): EndoDurableEventStoreV0 {
	const check = () => {
		const state = inspectEndoStoreBarrierV0(root);
		refuseEndoStoreBarrierV0(root, state);
		if (state.state === "initialising") throw new TypeError("the store format is initialising");
		if (hasEndoStoreSentinelV0(state)) {
			if (stream === undefined)
				throw new TypeError("legacy whole-log reads are not available under the per-attachment-v1 format barrier");
			if (stream.kind === "legacy" && (state.state === "e4-sentinel-only" || state.witness === "seal-mismatch"))
				throw new TypeError("there is no verified sealed legacy segment");
			if (stream.kind === "attachment") assertEndoCommitmentInventoryV0(root, state.raw);
		} else if (stream?.kind === "attachment") {
			throw new TypeError("an established per-attachment-v1 sentinel is required");
		}
		return hasEndoStoreSentinelV0(state) ? state : null;
	};
	const before = check();
	const assertReadable = () => {
		if (before?.raw !== check()?.raw) throw new TypeError("the store format changed during the read");
	};
	const store = openEventLog(
		path,
		{ maxReadBytes: options.maxReadBytes, readOnly: true },
		{
			assertReadable,
			attachmentReceipt:
				stream?.kind === "attachment" ? endoAttachmentReceiptPathV0(root, stream.attachmentId) : undefined,
			decode:
				stream?.kind === "legacy" && before !== null
					? (bytes) => {
							const seal = endoLegacySealPresenceV0(before.sentinel.legacy);
							if (
								seal === null
									? bytes !== null
									: bytes === null || bytes.length !== seal.bytes || sha256HexV0(bytes) !== seal.sha256
							)
								throw new TypeError("the legacy segment does not match the seal");
							return decodeEndoFrameLogV0(bytes ?? Buffer.alloc(0));
						}
					: undefined,
		},
	);
	assertReadable();
	return store;
}

function openEventLog(
	logPath: string,
	options: EndoDurableStoreOptionsV0,
	access: {
		assertReadable?: () => void;
		assertWritable?: () => void;
		beforeTruncate?: (read: EndoFrameLogReadV0) => void;
		attachmentReceipt?: string;
		decode?: (bytes: Buffer | null) => EndoFrameLogReadV0;
	} = {},
): EndoDurableEventStoreV0 {
	const readOnly = options.readOnly === true;
	if (!readOnly) mkdirSync(dirname(logPath), { recursive: true });
	let attachmentCommit: ReturnType<typeof openEndoAttachmentCommitV0>["writer"] | undefined;
	let preWatermark = false;
	const receiptPath = access.attachmentReceipt;
	const decode =
		receiptPath === undefined
			? access.decode
			: (bytes: Buffer | null) => {
					attachmentCommit?.assertCurrent();
					const snapshot = openEndoAttachmentCommitV0(logPath, bytes, receiptPath, access.assertWritable);
					attachmentCommit = snapshot.writer;
					preWatermark = snapshot.preWatermark;
					return snapshot.read;
				};
	const log = createEndoFrameLogV0(logPath, options, !readOnly || decode !== undefined ? { decode } : undefined);
	const read = log.read();
	const { frames } = read;

	const inner = createEndoEventStoreV0();
	for (const frame of frames) {
		let event: unknown;
		try {
			event = JSON.parse(decoder.decode(frame));
		} catch {
			throw new TypeError("event log frame does not decode as UTF-8 JSON; the store cannot be opened");
		}
		inner.ingest(event);
	}

	const recover = !readOnly && (read.truncated || read.uncommittedTail !== undefined);
	if (recover) access.beforeTruncate?.(read);
	if (!readOnly) {
		access.assertWritable?.();
		log.assertCurrent();
		attachmentCommit?.establish();
	}
	const discarded = recover ? log.truncateTo(frames.length) : null;
	if (!readOnly) {
		log.assertCurrent();
		attachmentCommit?.assertCurrent();
	}
	const recovery: EndoDurableEventStoreRecoveryV0 = {
		...endoFrameLogRecoveryV0(read, readOnly, discarded),
		discardedPartial: discarded !== null && read.truncated,
		...(preWatermark && readOnly ? { preWatermark: true } : {}),
	};

	let failure: TypeError | undefined;
	let closed = false;

	const guard = (write: boolean): void => {
		if (closed) throw new TypeError("the durable event store is closed");
		if (failure !== undefined) throw failure;
		if (write && readOnly) throw new TypeError("the durable event store is open read-only");
		access.assertReadable?.();
		if (!readOnly) {
			access.assertWritable?.();
			try {
				log.assertCurrent();
				attachmentCommit?.assertCurrent();
			} catch (cause) {
				failure = new TypeError(
					"the durable event store log write failed: its exclusive generation changed; the store is dead",
					{ cause },
				);
				throw failure;
			}
		}
		if (write && recovery.sealed) {
			throw new TypeError(
				`the durable event store is sealed: frame ${recovery.corruptAt} failed verification on open; the store is read-only`,
			);
		}
	};

	return {
		get length(): number {
			guard(false);
			return inner.length;
		},
		ingest(value: unknown): EndoEventV0 {
			guard(true);
			const event = inner.ingest(value);
			try {
				const commit = attachmentCommit;
				log.append(
					new TextEncoder().encode(canonicalEndoJsonV0(event)),
					commit === undefined
						? undefined
						: (frame) => {
								access.assertWritable?.();
								commit.append(frame, event.id);
							},
				);
			} catch (cause) {
				failure = new TypeError("the durable event store log write failed; the store is dead", { cause });
				throw failure;
			}
			return event;
		},
		page(query?: EndoEventRecordPageQueryV0): EndoEventRecordPageV0 {
			guard(false);
			return inner.page(query);
		},
		record(id: string, coordinates?: EndoEventCoordinatesV0, resources?: EndoResourceUsageV0): EndoEventRecordV0 {
			guard(false);
			return inner.record(id, coordinates, resources);
		},
		recovery(): EndoDurableEventStoreRecoveryV0 {
			guard(false);
			return JSON.parse(JSON.stringify(recovery));
		},
		close(): void {
			closed = true;
		},
	};
}
