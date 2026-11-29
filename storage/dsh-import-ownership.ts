import { join } from "node:path";
import { isDshImportProducerV0 } from "../protocol/dsh-import.ts";
import type { EndoEventV0 } from "../protocol/event.ts";
import { readEndoEventStoreV0 } from "./event-store-read.ts";
import { acquireEndoWriterLockHandleV0, EndoStoreLockedErrorV0 } from "./writer-lock.ts";

const wait = new Int32Array(new SharedArrayBuffer(4));

export function acquireEndoDshImportLockV0(root: string, attachment: string) {
	const lockPath = join(root, "events", "dsh-import.lock");
	const deadline = performance.now() + 5_000;
	for (;;) {
		try {
			return acquireEndoWriterLockHandleV0(root, attachment, { lockPath });
		} catch (error) {
			if (!(error instanceof EndoStoreLockedErrorV0))
				throw new TypeError("DSH import failed to acquire its destination lock");
			if ((error.recoveryHint !== null && error.holder !== "unreadable lock") || performance.now() >= deadline)
				throw error;
			Atomics.wait(wait, 0, 0, 10);
		}
	}
}

export function readEndoDshImportOwnershipV0(root: string, attachment: string) {
	const target = `attachment:${attachment}`;
	const read = readEndoEventStoreV0(root, { maxAttachments: Number.MAX_SAFE_INTEGER });
	if (!read.evidence) throw new TypeError(`DSH import cannot verify destination history: ${read.reason}`);
	if (read.coverage.commitmentInventory !== "verified" || read.legacySealVerified !== true)
		throw new TypeError("DSH import requires verified destination commitments and legacy history");
	if (!read.coverage.discoveryComplete)
		throw new TypeError("DSH import cannot verify every destination stream; nothing was written");

	const owners = new Map<string, Set<string>>();
	const ids = new Set<string>();
	const legacy = new Map<string, EndoEventV0>();
	const resume: EndoEventV0[] = [];
	for (const stream of read.streams) {
		if (stream.standing.localCompleteness !== "complete" && stream.standing.localCompleteness !== "absent")
			throw new TypeError("DSH import requires a clean destination event stream; no recovery was performed");
		if (
			stream.standing.localCompleteness === "absent" ||
			!stream.whole ||
			stream.evidenceLength !== stream.localLength
		)
			throw new TypeError("DSH import cannot resume a destination stream with conflicting event evidence");
		const streamKey = stream.standing.key;
		for (const event of stream.events.slice(0, stream.evidenceLength)) {
			ids.add(event.id);
			if (streamKey === "legacy") legacy.set(event.id, event);
			if (streamKey === "legacy" || streamKey === target) resume.push(event);
			const session = event.coordinates.sessionId;
			if (streamKey === "legacy" || session === undefined || !isDshImportProducerV0(event.producer)) continue;
			const found = owners.get(session) ?? new Set<string>();
			found.add(streamKey);
			owners.set(session, found);
		}
	}
	return { target, owners, ids, legacy, resume };
}
