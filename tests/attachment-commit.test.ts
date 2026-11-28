import { createHash } from "node:crypto";
import {
	appendFileSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	renameSync,
	rmSync,
	truncateSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import type { EndoEventV0 } from "../protocol/event.ts";
import { canonicalEndoJsonV0, sha256HexV0 } from "../runtime/contracts/canonical-json.ts";
import { EndoAttachmentCommittedLossErrorV0, verifyEndoAttachmentCommitV0 } from "../storage/attachment-commit.ts";
import { createEndoDurableEventStoreV0, openEndoEventStreamReadOnlyV0 } from "../storage/event-store.ts";
import { endoEventStreamPathV0 } from "../storage/event-stream-path.ts";
import { endoFrameBytesV0 } from "../storage/log.ts";
import { ENDO_STORE_INIT_LABEL_V0, endoStoreFormatPathsV0 } from "../storage/store-format.ts";
import {
	attachEndoEventStoreWriterV0,
	initEndoEventStoreV0,
	migrateEndoEventStoreV0,
	recoverEndoAttachmentTailV0,
} from "../storage/store-format-write.ts";
import { concurrentEvent } from "./helpers/concurrent-event-fixture.ts";
import { openTestLegacyStoreV0 } from "./helpers/legacy-store.ts";

const faults = vi.hoisted(() => ({ failWatermarkRename: false }));
vi.mock("node:fs", async (importOriginal) => {
	const original = await importOriginal<typeof import("node:fs")>();
	return {
		...original,
		renameSync(from: string, to: string) {
			if (faults.failWatermarkRename && to.endsWith("/events.log.commit/watermark"))
				throw new Error("injected watermark publication failure");
			original.renameSync(from, to);
		},
	};
});

const legacy = { kind: "legacy" } as const;
const stream = { kind: "attachment", attachmentId: "pi.one" } as const;
const event = (seq: number) => concurrentEvent(stream.attachmentId, seq);
const frame = (value: EndoEventV0) => endoFrameBytesV0(Buffer.from(canonicalEndoJsonV0(value)));
const roots: string[] = [];

function scratch(initialise = true) {
	const root = mkdtempSync(join(tmpdir(), "endo-attachment-commit-"));
	roots.push(root);
	if (initialise) initEndoEventStoreV0(root);
	return { root, path: endoEventStreamPathV0(root, stream) };
}

afterEach(() => {
	faults.failWatermarkRename = false;
	for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

it("rejects append to an intact shorter generation and permanently invalidates the live page", () => {
	const { root, path } = scratch();
	const writer = attachEndoEventStoreWriterV0(root, stream.attachmentId);
	try {
		writer.store.ingest(event(1));
		const first = readFileSync(path);
		writer.store.ingest(event(2));
		const original = readFileSync(path);
		truncateSync(path, first.length);
		expect(() => writer.store.ingest(event(3))).toThrow(/generation changed/);
		expect(readFileSync(path)).toEqual(first);
		writeFileSync(path, original);
		expect(() => writer.store.page()).toThrow(/generation changed/);
		expect(() => writer.store.record(event(1).id)).toThrow(/generation changed/);
		expect(() => writer.store.length).toThrow(/generation changed/);
	} finally {
		writer.close();
	}
});

it.each(["inode replacement", "unexpected append"])("refuses a stale page on live %s", (change) => {
	const { root, path } = scratch();
	const writer = attachEndoEventStoreWriterV0(root, stream.attachmentId);
	try {
		writer.store.ingest(event(1));
		if (change === "inode replacement") {
			writeFileSync(`${path}.replacement`, readFileSync(path));
			renameSync(`${path}.replacement`, path);
		} else appendFileSync(path, frame(event(2)));
		expect(() => writer.store.page()).toThrow(/generation changed/);
		expect(() => writer.store.ingest(event(3))).toThrow(/generation changed/);
	} finally {
		writer.close();
	}
});

it.each(["shorter", "divergent checked frames", "missing"])("refuses a %s committed log after reopen", (change) => {
	const { root, path } = scratch();
	const writer = attachEndoEventStoreWriterV0(root, stream.attachmentId);
	try {
		writer.store.ingest(event(1));
		writer.store.ingest(event(2));
	} finally {
		writer.close();
	}
	const original = readFileSync(path);
	const altered =
		change === "missing"
			? null
			: change === "shorter"
				? frame(event(1))
				: Buffer.concat([frame(event(3)), frame(event(2))]);
	if (altered === null) rmSync(path);
	else writeFileSync(path, altered);
	if (change === "divergent checked frames") expect(altered?.length).toBe(original.length);
	expect(() => verifyEndoAttachmentCommitV0(path, altered)).toThrow(EndoAttachmentCommittedLossErrorV0);
	expect(() => openEndoEventStreamReadOnlyV0(root, stream)).toThrow(EndoAttachmentCommittedLossErrorV0);
	expect(() => attachEndoEventStoreWriterV0(root, stream.attachmentId)).toThrow(EndoAttachmentCommittedLossErrorV0);
	expect(() => recoverEndoAttachmentTailV0(root, stream.attachmentId)).toThrow(EndoAttachmentCommittedLossErrorV0);
	expect(existsSync(path) ? readFileSync(path) : null).toEqual(altered);
});

it("records and verifies the committed frame, ordered IDs and byte prefix independently", () => {
	const { root, path } = scratch();
	const writer = attachEndoEventStoreWriterV0(root, stream.attachmentId);
	try {
		writer.store.ingest(event(2));
		writer.store.ingest(event(1));
	} finally {
		writer.close();
	}
	const bytes = readFileSync(path);
	const orderedIds = createHash("sha256");
	for (const id of [event(2).id, event(1).id]) orderedIds.update(`${JSON.stringify(id)}\n`);
	const file = join(`${path}.commit`, "watermark");
	const watermark = JSON.parse(readFileSync(file, "utf8"));
	expect(watermark).toEqual({
		schemaVersion: "endo.attachment-commit.v0",
		frameEnd: bytes.length,
		frameCount: 2,
		frameDigest: bytes.subarray(-32).toString("hex"),
		orderedEventIdsDigest: orderedIds.digest("hex"),
		prefixDigest: sha256HexV0(bytes),
	});
	writeFileSync(file, JSON.stringify({ ...watermark, orderedEventIdsDigest: "0".repeat(64) }));
	expect(() => verifyEndoAttachmentCommitV0(path, bytes)).toThrow(EndoAttachmentCommittedLossErrorV0);
	rmSync(file);
	expect(() => verifyEndoAttachmentCommitV0(path, bytes)).toThrow(EndoAttachmentCommittedLossErrorV0);
});

it.each(["torn", "whole", "bad JSON"])("preserves a %s uncommitted suffix without admitting its event", (kind) => {
	const { root, path } = scratch();
	const writer = attachEndoEventStoreWriterV0(root, stream.attachmentId);
	try {
		writer.store.ingest(event(1));
	} finally {
		writer.close();
	}
	const committed = readFileSync(path);
	const next = frame(event(2));
	const suffix = kind === "torn" ? next.subarray(0, 11) : kind === "whole" ? next : endoFrameBytesV0(Buffer.from("{"));
	appendFileSync(path, suffix);
	expect(verifyEndoAttachmentCommitV0(path, readFileSync(path))).toEqual({
		evidenceBytes: committed.length,
		evidenceFrames: 1,
		diagnostic: "uncommitted-suffix",
	});
	const reader = openEndoEventStreamReadOnlyV0(root, stream);
	try {
		expect(reader.page().events).toEqual([event(1)]);
		expect(reader.recovery()).toMatchObject({
			truncated: kind === "torn",
			uncommittedTail: { bytes: suffix.length },
		});
	} finally {
		reader.close();
	}
	expect(() => attachEndoEventStoreWriterV0(root, stream.attachmentId)).toThrow(/nothing was changed/);
	const recovery = recoverEndoAttachmentTailV0(root, stream.attachmentId);
	expect(recovery).toMatchObject({ recovered: true, discardedPartial: kind === "torn" });
	expect(readFileSync(recovery.discarded!.preservedAt)).toEqual(suffix);
	expect(readFileSync(path)).toEqual(committed);
	const reopened = attachEndoEventStoreWriterV0(root, stream.attachmentId);
	try {
		expect(reopened.store.page().events).toEqual([event(1)]);
		expect(reopened.store.ingest(event(2))).toEqual(event(2));
	} finally {
		reopened.close();
	}
});

it("does not acknowledge a synced frame if watermark publication fails", () => {
	const { root, path } = scratch();
	const writer = attachEndoEventStoreWriterV0(root, stream.attachmentId);
	try {
		writer.store.ingest(event(1));
		faults.failWatermarkRename = true;
		expect(() => writer.store.ingest(event(2))).toThrow(/log write failed/);
		expect(() => writer.store.page()).toThrow(/store is dead/);
		expect(readFileSync(path)).toEqual(Buffer.concat([frame(event(1)), frame(event(2))]));
	} finally {
		faults.failWatermarkRename = false;
		writer.close();
	}
	const reader = openEndoEventStreamReadOnlyV0(root, stream);
	try {
		expect(reader.page().events).toEqual([event(1)]);
	} finally {
		reader.close();
	}
	const recovery = recoverEndoAttachmentTailV0(root, stream.attachmentId);
	expect(readFileSync(recovery.discarded!.preservedAt)).toEqual(frame(event(2)));
});

it("distinguishes absent pre-watermark history from an explicitly zero-committed stream", () => {
	const { root, path } = scratch();
	expect(verifyEndoAttachmentCommitV0(path, null)).toEqual({
		evidenceBytes: 0,
		evidenceFrames: null,
		diagnostic: "pre-watermark",
	});
	const writer = attachEndoEventStoreWriterV0(root, stream.attachmentId);
	writer.close();
	expect(existsSync(path)).toBe(false);
	expect(verifyEndoAttachmentCommitV0(path, null)).toEqual({ evidenceBytes: 0, evidenceFrames: 0, diagnostic: null });
});

it.each(["clean", "torn"])("baselines only a validated pre-watermark %s prefix under lock", (kind) => {
	const { root, path } = scratch();
	mkdirSync(dirname(path));
	const first = frame(event(1));
	const suffix = kind === "torn" ? frame(event(2)).subarray(0, 9) : Buffer.alloc(0);
	const original = Buffer.concat([first, suffix]);
	writeFileSync(path, original);
	expect(verifyEndoAttachmentCommitV0(path, original)).toMatchObject({
		evidenceFrames: null,
		diagnostic: "pre-watermark",
	});
	expect(existsSync(`${path}.commit`)).toBe(false);
	const reader = openEndoEventStreamReadOnlyV0(root, stream);
	try {
		expect(reader.recovery().preWatermark).toBe(true);
		expect(reader.page().events).toEqual([event(1)]);
	} finally {
		reader.close();
	}
	if (kind === "torn") {
		expect(() => attachEndoEventStoreWriterV0(root, stream.attachmentId)).toThrow(
			/partial frame; nothing was changed/,
		);
		expect(existsSync(`${path}.commit`)).toBe(false);
		const recovery = recoverEndoAttachmentTailV0(root, stream.attachmentId);
		expect(readFileSync(recovery.discarded!.preservedAt)).toEqual(suffix);
	}
	const writer = attachEndoEventStoreWriterV0(root, stream.attachmentId);
	try {
		expect(writer.store.page().events).toEqual([event(1)]);
	} finally {
		writer.close();
	}
	expect(readFileSync(path)).toEqual(first);
	expect(verifyEndoAttachmentCommitV0(path, first)).toEqual({
		evidenceBytes: first.length,
		evidenceFrames: 1,
		diagnostic: null,
	});
});

it("admits an explicit sealed mixed legacy segment, but refuses whole-log reads and a broken barrier", () => {
	const { root } = scratch(false);
	const old = openTestLegacyStoreV0(root);
	try {
		old.ingest(event(1));
	} finally {
		old.close();
	}
	migrateEndoEventStoreV0(root, true);
	expect(() => createEndoDurableEventStoreV0(root, { readOnly: true })).toThrow(/legacy whole-log reads/);
	const reader = openEndoEventStreamReadOnlyV0(root, legacy);
	try {
		expect(reader.page().events).toEqual([event(1)]);
	} finally {
		reader.close();
	}
	const paths = endoStoreFormatPathsV0(root);
	appendFileSync(paths.legacy, frame(event(2)));
	expect(() => openEndoEventStreamReadOnlyV0(root, legacy)).toThrow(/does not match the seal/);
	rmSync(paths.lock);
	expect(() => createEndoDurableEventStoreV0(root, { readOnly: true })).toThrow(/format-barrier-broken/);
	expect(() => openEndoEventStreamReadOnlyV0(root, legacy)).toThrow(/format-barrier-broken/);
	expect(() => openEndoEventStreamReadOnlyV0(root, stream)).toThrow(/format-barrier-broken/);
});

it("does not open either raw read-only API while the format is initialising", () => {
	const { root } = scratch(false);
	const paths = endoStoreFormatPathsV0(root);
	mkdirSync(paths.events);
	writeFileSync(paths.lock, JSON.stringify({ pid: process.pid, attachment: `${ENDO_STORE_INIT_LABEL_V0}test` }));
	expect(() => createEndoDurableEventStoreV0(root, { readOnly: true })).toThrow(/initialising/);
	expect(() => openEndoEventStreamReadOnlyV0(root, stream)).toThrow(/initialising/);
});

it("checks the format barrier on retained writable and read-only handles without following healthy appends", () => {
	const { root } = scratch();
	const writer = attachEndoEventStoreWriterV0(root, stream.attachmentId);
	let reader: ReturnType<typeof openEndoEventStreamReadOnlyV0> | undefined;
	try {
		writer.store.ingest(event(1));
		reader = openEndoEventStreamReadOnlyV0(root, stream);
		writer.store.ingest(event(2));
		expect(reader.page().events).toEqual([event(1)]);
		rmSync(endoStoreFormatPathsV0(root).lock);
		for (const handle of [writer.store, reader]) {
			expect(() => handle.page()).toThrow(/format-barrier-broken/);
			expect(() => handle.record(event(1).id)).toThrow(/format-barrier-broken/);
			expect(() => handle.length).toThrow(/format-barrier-broken/);
			expect(() => handle.recovery()).toThrow(/format-barrier-broken/);
		}
	} finally {
		reader?.close();
		writer.close();
	}
});
