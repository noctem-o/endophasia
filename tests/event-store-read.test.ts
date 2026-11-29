import {
	appendFileSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { endoSessionLogV0 } from "../cli/develop-service.ts";
import type { EndoEventV0 } from "../protocol/event.ts";
import { canonicalEndoJsonV0 } from "../runtime/contracts/canonical-json.ts";
import { commitmentInventoryDirectoryV0, endoAttachmentReceiptPathV0 } from "../storage/commitment-inventory.ts";
import { readEndoCoordinatorStatusV0, readEndoCoordinatorStatusV1 } from "../storage/coordinator-status.ts";
import { createEndoDurableEventStoreV0 } from "../storage/event-store.ts";
import {
	type EndoEventStoreReadOptionsV0,
	endoCountStreamEventsV0,
	endoRouteAttemptEvidenceV0,
	endoSessionLogOfStreamV0,
	endoSessionStreamsV0,
	endoStoreSessionLogV0,
	endoWeakestStandingV0,
	pageEndoEventStreamV0,
	readEndoAttachmentResumeV0,
	readEndoEventStoreV0,
} from "../storage/event-store-read.ts";
import { endoEventStreamPathV0 } from "../storage/event-stream-path.ts";
import { endoFrameBytesV0 } from "../storage/log.ts";
import { detectEndoStoreFormatV0, endoStoreFormatPathsV0 } from "../storage/store-format.ts";
import {
	acquireEndoLegacyStoreWriterV0,
	attachEndoEventStoreWriterV0,
	initEndoEventStoreV0,
	migrateEndoEventStoreV0,
	recoverEndoAttachmentTailV0,
} from "../storage/store-format-write.ts";
import { concurrentEvent } from "./helpers/concurrent-event-fixture.ts";
import { openTestLegacyStoreV0 } from "./helpers/legacy-store.ts";

const growth = vi.hoisted(() => ({ path: null as string | null, hook: null as ((path: string) => void) | null }));
vi.mock("../storage/log.ts", async (original) => {
	const actual = await original<typeof import("../storage/log.ts")>();
	return {
		...actual,
		readEndoLogBytesV0: (...args: Parameters<typeof actual.readEndoLogBytesV0>) => {
			if (growth.path === args[0]) {
				const hook = growth.hook;
				growth.hook = null;
				hook?.(args[0]);
			}
			return actual.readEndoLogBytesV0(...args);
		},
	};
});

const roots: string[] = [];
const stream = (attachmentId: string) => ({ kind: "attachment", attachmentId }) as const;
const frame = (event: EndoEventV0) => endoFrameBytesV0(Buffer.from(canonicalEndoJsonV0(event)));
const legacy = { kind: "legacy" } as const;
const at = () => Date.parse("2026-11-28T02:00:00Z");
const logOf = (root: string, attachment: string) => endoEventStreamPathV0(root, stream(attachment));

function scratch() {
	const path = mkdtempSync(join(tmpdir(), "endo-event-read-"));
	roots.push(path);
	return path;
}
function add(root: string, attachment: string, ...events: EndoEventV0[]) {
	const writer = attachEndoEventStoreWriterV0(root, attachment);
	try {
		for (const event of events) writer.store.ingest(event);
	} finally {
		writer.close();
	}
}
function addLegacy(root: string, ...events: EndoEventV0[]) {
	const store = openTestLegacyStoreV0(root);
	try {
		for (const event of events) store.ingest(event);
	} finally {
		store.close();
	}
}
function evidenceRead(root: string, options?: EndoEventStoreReadOptionsV0) {
	const read = readEndoEventStoreV0(root, options);
	if (!read.evidence) throw new Error(`expected an evidence read, got ${read.reason}`);
	return read;
}
afterEach(() => {
	for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

it.each(["absent", "empty", "clean", "torn", "sealed", "invalid", "duplicate", "over-budget"])(
	"matches the legacy-only projection byte for byte for a %s log",
	(kind) => {
		const root = scratch();
		const path = endoEventStreamPathV0(root, legacy);
		const one = concurrentEvent("pi.one");
		const two = frame(concurrentEvent("pi.two"));
		if (kind === "sealed") two[two.length - 1] ^= 1;
		if (kind !== "absent") {
			mkdirSync(join(root, "events"));
			const suffix =
				kind === "torn"
					? two.subarray(0, 21)
					: kind === "sealed"
						? two
						: kind === "invalid"
							? endoFrameBytesV0(Buffer.from("{"))
							: kind === "duplicate"
								? frame(one)
								: Buffer.alloc(0);
			writeFileSync(path, kind === "empty" ? Buffer.alloc(0) : Buffer.concat([frame(one), suffix]));
		}
		const expected =
			kind === "absent" || kind === "invalid" || kind === "duplicate" || kind === "over-budget"
				? { state: "unavailable" }
				: {
						state: kind === "torn" || kind === "sealed" ? "partial" : "complete",
						events: kind === "empty" ? [] : [one],
					};
		const maxBytes = kind === "over-budget" ? 1 : undefined;
		const first = existsSync(path) ? readFileSync(path) : null;
		const model = evidenceRead(root, { maxBytes, now: at });
		expect(canonicalEndoJsonV0(endoSessionLogOfStreamV0(model.streams[0]))).toBe(canonicalEndoJsonV0(expected));
		if (first !== null && kind !== "invalid" && kind !== "duplicate" && kind !== "over-budget") {
			const old = createEndoDurableEventStoreV0(root, { readOnly: true });
			expect(endoSessionLogOfStreamV0(model.streams[0])).toEqual({
				state: old.recovery().sealed || old.recovery().truncated ? "partial" : "complete",
				events: old.page().events,
			});
			old.close();
		}
		if (kind !== "over-budget")
			expect(canonicalEndoJsonV0(endoSessionLogV0(root))).toBe(canonicalEndoJsonV0(expected));
		expect(existsSync(path) ? readFileSync(path) : null).toEqual(first);
	},
);

it("retains unrelated stream standing after checksum damage and recovers the next read after a partial tail", () => {
	const root = scratch();
	initEndoEventStoreV0(root);
	const first = concurrentEvent("pi.one");
	const next = concurrentEvent("pi.one", 2);
	const healthy = concurrentEvent("pi.two");
	add(root, "pi.one", first, next);
	add(root, "pi.two", healthy);
	const bad = logOf(root, "pi.one");
	const bytes = readFileSync(bad);
	bytes[bytes.length - 1] ^= 1;
	writeFileSync(bad, bytes);
	const before = evidenceRead(root, { now: at });
	expect(before.aggregate).toBe("incomplete-uncertain");
	expect(before.streams[0]).toMatchObject({
		events: [],
		evidenceLength: 0,
		standing: { findings: [{ code: "committed-log-loss", stream: "attachment:pi.one" }] },
	});
	expect(before.streams[1]).toMatchObject({
		events: [healthy],
		localLength: 1,
		evidenceLength: 0,
		standing: { localCompleteness: "complete", verification: "local" },
	});
	const two = concurrentEvent("pi.two", 2);
	appendFileSync(logOf(root, "pi.two"), frame(two).subarray(0, 9));
	const partial = evidenceRead(root, { only: [stream("pi.two")], maxBytes: 1000 });
	expect(partial.streams[0]?.standing.localCompleteness).toBe("torn-tail");
	expect(partial.streams[0]?.evidenceLength).toBe(0);
	expect(() => add(root, "pi.two", two)).toThrow(/partial frame; nothing was changed/);
	expect(recoverEndoAttachmentTailV0(root, "pi.two")).toMatchObject({ truncated: true, discardedPartial: true });
	add(root, "pi.two", two);
	const after = evidenceRead(root, { only: [stream("pi.two")], maxBytes: 1000 });
	expect(after.streams[0]).toMatchObject({
		events: [healthy, two],
		localLength: 2,
		evidenceLength: 0,
		standing: {
			completeness: "incomplete-uncertain",
			findings: [{ code: "discarded-bytes-beside-stream", stream: "attachment:pi.two" }],
		},
	});
	expect(endoSessionStreamsV0(after, "endo.session.never").inLog).toBe("unknown");
	expect(readFileSync(bad)).toEqual(bytes);
});

it("shares a finite byte budget across streams and refuses to infer absence after bounded discovery", () => {
	const root = scratch();
	initEndoEventStoreV0(root);
	for (const attachment of ["pi.one", "pi.two", "pi.three"]) add(root, attachment, concurrentEvent(attachment));
	const maxBytes = frame(concurrentEvent("pi.one")).length;
	const read = evidenceRead(root, { maxBytes, maxAttachments: 2, priority: ["attachment:pi.one"] });
	expect(read.attachmentsTruncated).toBe(true);
	expect(read.discoveryComplete).toBe(false);
	expect(read.aggregate).toBe("budget-exhausted");
	expect(read.budget.consumedBytes).toBeLessThanOrEqual(maxBytes);
	expect(read.findings).toContainEqual(
		expect.objectContaining({ code: "attachments-truncated", next: expect.any(String) }),
	);
	expect(endoSessionStreamsV0(read, "endo.session.never").inLog).toBe("unknown");
	const only = evidenceRead(root, { maxBytes, priority: ["attachment:pi.one"] });
	expect(only.budget.consumedBytes).toBe(maxBytes);
	expect(only.streams[0]?.standing.localCompleteness).toBe("complete");
	expect(only.streams.map(({ standing }) => standing.completeness)).toEqual([
		"incomplete-uncertain",
		"budget-exhausted",
		"budget-exhausted",
	]);
});

it("rejects an unavailable stream safely without hiding later streams, and sees the stream on the next bounded read", () => {
	const root = scratch();
	initEndoEventStoreV0(root);
	const path = logOf(root, "pi.one");
	mkdirSync(join(path, ".."));
	symlinkSync("/dev/null", path);
	add(root, "pi.two", concurrentEvent("pi.two"));
	const blocked = evidenceRead(root, { maxBytes: 1000 });
	expect(blocked.streams.map(({ standing }) => standing.localCompleteness)).toEqual(["unopenable", "complete"]);
	expect(blocked.streams[1]?.evidenceLength).toBe(0);
	rmSync(path);
	add(root, "pi.one", concurrentEvent("pi.one"));
	expect(evidenceRead(root, { maxBytes: 1000 }).aggregate).toBe("complete");
});

it("retains identical and conflicting duplicate events, and refuses a derivation from a sibling", () => {
	const root = scratch();
	initEndoEventStoreV0(root);
	const one = { ...concurrentEvent("pi.one"), producer: "fixture" };
	const two = concurrentEvent("pi.two", 2);
	add(root, "pi.one", one);
	add(root, "pi.two", one, two);
	add(root, "pi.three", { ...two, producer: "pi-rpc-adapter:pi.three", payload: { changed: true } });
	const child = { ...concurrentEvent("pi.four"), derivedFrom: [two.id] };
	add(root, "pi.four", child);
	const read = evidenceRead(root, { priority: ["attachment:pi.three"] });
	expect(read.findings).toEqual(
		expect.arrayContaining([
			{
				code: "duplicate-event-id-across-streams",
				stream: "attachment:pi.two",
				other: "attachment:pi.one",
				eventId: one.id,
				conflict: false,
			},
			{
				code: "duplicate-event-id-across-streams",
				stream: "attachment:pi.two",
				other: "attachment:pi.three",
				eventId: two.id,
				conflict: true,
			},
			{
				code: "cross-stream-derivation",
				stream: "attachment:pi.four",
				parentStream: "attachment:pi.two",
				eventId: child.id,
				parentId: two.id,
			},
		]),
	);
	expect(read.streams.flatMap(({ events }) => events.map(({ id }) => id)).filter((id) => id === one.id)).toHaveLength(
		2,
	);
	expect(read.streams.find(({ standing }) => standing.key === "attachment:pi.four")).toMatchObject({
		events: [child],
		evidenceLength: 0,
		standing: { completeness: "incomplete-uncertain" },
	});
	expect(read.streams.find(({ standing }) => standing.key === "attachment:pi.one")?.standing.completeness).toBe(
		"complete",
	);
});

it("keeps the legacy section and the attachment called legacy distinct, including their cursors", () => {
	const root = scratch();
	const store = openTestLegacyStoreV0(root);
	store.ingest(concurrentEvent("legacy"));
	store.close();
	migrateEndoEventStoreV0(root, true);
	const own = concurrentEvent("legacy", 2);
	add(root, "legacy", own);
	const read = evidenceRead(root, { now: at });
	const [a, b] = read.streams;
	expect(a?.standing.key).toBe("legacy");
	expect(b?.standing.key).toBe("attachment:legacy");
	const page = pageEndoEventStreamV0(b!);
	expect(page.events).toEqual([own]);
	expect(() => pageEndoEventStreamV0(a!, page.next)).toThrow(/does not match/);
	const following = concurrentEvent("legacy", 3);
	add(root, "legacy", following);
	const resumed = evidenceRead(root, { only: [stream("legacy")] }).streams[0]!;
	expect(pageEndoEventStreamV0(resumed, page.next).events).toEqual([following]);
	writeFileSync(logOf(root, "legacy"), frame({ ...own, payload: { changed: true } }));
	expect(() => pageEndoEventStreamV0(evidenceRead(root).streams[1]!, page.next)).toThrow(/has no pages/);
	expect(endoRouteAttemptEvidenceV0(read, "legacy")).toMatchObject({ ok: true, streams: [a, b] });
	expect(endoSessionLogV0(root)).toEqual({ state: "unavailable" });
});

it("seeds an attachment from legacy and its own stream without re-observing deterministic entries", () => {
	const root = scratch();
	const first = concurrentEvent("pi.one");
	const other = concurrentEvent("pi.two");
	addLegacy(root, first, other);
	migrateEndoEventStoreV0(root, true);
	const second = concurrentEvent("pi.one", 2);
	add(root, "pi.one", second);
	const writer = attachEndoEventStoreWriterV0(root, "pi.one");
	try {
		const resume = readEndoAttachmentResumeV0(root, writer, (event) => event.producer === first.producer);
		expect(resume.legacy).toEqual([first]);
		expect(resume.own).toEqual([second]);
		const seen = new Set([...resume.legacySeenIds, ...resume.own.map(({ id }) => id)]);
		const cursor = Math.max(...[...resume.legacy, ...resume.own].map(({ sequence }) => sequence));
		expect(cursor).toBe(2);
		for (const replay of [first, second, concurrentEvent("pi.one", cursor + 1)]) {
			if (!seen.has(replay.id)) writer.store.ingest(replay);
		}
		expect(writer.store.page().events).toEqual([second, concurrentEvent("pi.one", 3)]);
	} finally {
		writer.close();
	}
	expect(evidenceRead(root).findings).toEqual([]);
});

it("isolates drift and quarantines post-seal duplicates to legacy without spending an attachment-only budget on it", () => {
	const root = scratch();
	const legacyEvent = concurrentEvent("pi.one");
	addLegacy(root, legacyEvent);
	migrateEndoEventStoreV0(root, true);
	const own = concurrentEvent("pi.two");
	add(root, "pi.two", own);
	appendFileSync(endoStoreFormatPathsV0(root).legacy, frame({ ...own, payload: { changedAfterSeal: true } }));
	const all = evidenceRead(root, { now: at });
	expect(all.format).toBe("legacy-seal-drift");
	expect(all.streams[0]).toMatchObject({ evidenceLength: 1, standing: { completeness: "incomplete-uncertain" } });
	expect(all.streams[1]).toMatchObject({ evidenceLength: 1, standing: { completeness: "complete" } });
	expect(all.findings).toContainEqual({
		code: "duplicate-event-id-across-streams",
		stream: "legacy",
		other: "attachment:pi.two",
		eventId: own.id,
		conflict: true,
	});
	const only = evidenceRead(root, { only: [stream("pi.two")], maxBytes: frame(own).length });
	expect(only.findings).toEqual([]);
	expect(only.legacySealVerified).toBeNull();
	expect(only.aggregate).toBe("incomplete-uncertain");
	expect(only.streams[0]?.standing.localCompleteness).toBe("complete");
	rmSync(endoStoreFormatPathsV0(root).lock);
	const broken = readEndoEventStoreV0(root, { only: [stream("pi.two")] });
	expect(broken).toMatchObject({
		evidence: false,
		reason: "format-barrier-broken",
		barrierFinding: { kind: "sentinel-lost" },
		streamsPresent: ["legacy", "attachment:pi.two"],
	});
	expect(broken).not.toHaveProperty("streams");
});

it("admits a same-attachment parent from the verified legacy prefix and refuses a parent owned by another attachment (D-R2-06, R1 #1)", () => {
	const root = scratch();
	const parent = concurrentEvent("pi.one");
	const foreign = concurrentEvent("pi.two");
	addLegacy(root, parent, foreign);
	migrateEndoEventStoreV0(root, true);
	const child = { ...concurrentEvent("pi.one", 2), derivedFrom: [parent.id] };
	const stray = { ...concurrentEvent("pi.three"), derivedFrom: [foreign.id] };
	add(root, "pi.one", child);
	add(root, "pi.three", stray);
	const read = evidenceRead(root, { now: at });
	const of = (key: string) => read.streams.find(({ standing }) => standing.key === key);
	expect(of("attachment:pi.one")).toMatchObject({
		evidenceLength: 1,
		standing: { completeness: "complete", findings: [] },
	});
	expect(of("attachment:pi.three")).toMatchObject({
		evidenceLength: 0,
		standing: {
			completeness: "incomplete-uncertain",
			findings: [
				{
					code: "cross-stream-derivation",
					stream: "attachment:pi.three",
					parentStream: "legacy",
					eventId: stray.id,
					parentId: foreign.id,
				},
			],
		},
	});
	const selected = evidenceRead(root, { only: [stream("pi.one")] });
	expect(selected.streams[0]?.evidenceLength).toBe(0);
});

it("quarantines both attachment copies of a conflicting event id, whatever the enumeration order (D-R2-01)", () => {
	const root = scratch();
	initEndoEventStoreV0(root);
	const shared = { ...concurrentEvent("shared"), id: "endo.event.shared", producer: "fixture" };
	add(root, "codex.default", shared);
	add(root, "pi.default", { ...shared, payload: { changed: true } });
	for (const priority of [[], ["attachment:pi.default" as const]]) {
		const read = evidenceRead(root, { priority });
		for (const [key, other] of [
			["attachment:codex.default", "attachment:pi.default"],
			["attachment:pi.default", "attachment:codex.default"],
		] as const)
			expect(read.streams.find(({ standing }) => standing.key === key)).toMatchObject({
				evidenceLength: 0,
				standing: {
					completeness: "incomplete-uncertain",
					findings: [
						{ code: "duplicate-event-id-across-streams", stream: key, other, eventId: shared.id, conflict: true },
					],
				},
			});
	}
});

it("lets absence dominate the weakest standing, and an empty input is absent (R2-04)", () => {
	expect(endoWeakestStandingV0(["complete", "absent"])).toBe("absent");
	expect(endoWeakestStandingV0(["absent", "complete", "torn-tail"])).toBe("absent");
	expect(endoWeakestStandingV0(["absent", "unopenable"])).toBe("unopenable");
	expect(endoWeakestStandingV0([])).toBe("absent");
});

it("accounts for a managed attachment with matching zero commitments without masking a sibling (RV5)", () => {
	const root = scratch();
	initEndoEventStoreV0(root);
	attachEndoEventStoreWriterV0(root, "pi.one").close();
	const event = concurrentEvent("pi.two");
	add(root, "pi.two", event);
	const read = evidenceRead(root);
	expect(
		read.streams.map(({ standing, evidenceLength }) => [
			standing.key,
			standing.completeness,
			standing.reason,
			evidenceLength,
		]),
	).toEqual([
		["attachment:pi.one", "complete", "the attachment has committed no frames", 0],
		["attachment:pi.two", "complete", null, 1],
	]);
	expect(read.findings).toEqual([]);
	expect(endoStoreSessionLogV0(root)).toEqual({ state: "complete", events: [event] });
});

it("routes attempts on a migrated legacy-uninitialised root whose seal says no legacy log exists (R2-05, R1 #6)", () => {
	const root = scratch();
	mkdirSync(join(root, "develop"));
	expect(detectEndoStoreFormatV0(root).state).toBe("legacy-uninitialised");
	migrateEndoEventStoreV0(root, true);
	add(root, "pi.one", concurrentEvent("pi.one"));
	expect(endoRouteAttemptEvidenceV0(evidenceRead(root), "pi.one")).toMatchObject({ ok: true });
	expect(endoRouteAttemptEvidenceV0(evidenceRead(root, { only: [stream("pi.one")] }), "pi.one")).toMatchObject({
		ok: true,
	});
});

it("never seeds resume from legacy bytes beyond the seal (R1 #2)", () => {
	const root = scratch();
	const sealed = concurrentEvent("pi.one");
	addLegacy(root, sealed);
	migrateEndoEventStoreV0(root, true);
	const unsealed = concurrentEvent("pi.one", 2);
	appendFileSync(endoStoreFormatPathsV0(root).legacy, frame(unsealed));
	const writer = attachEndoEventStoreWriterV0(root, "pi.one");
	try {
		const resume = readEndoAttachmentResumeV0(root, writer, () => true);
		expect(resume.legacySeenIds).toEqual([sealed.id]);
		expect(resume.legacy).toEqual([sealed]);
	} finally {
		writer.close();
	}
});

it("reports growth during a bounded read as uncertain and charges no budget for it (R2-08, R1 #9)", () => {
	for (const maxBytes of [10_000, undefined]) {
		const root = scratch();
		initEndoEventStoreV0(root);
		add(root, "pi.one", concurrentEvent("pi.one"));
		growth.path = logOf(root, "pi.one");
		growth.hook = (path) => appendFileSync(path, frame(concurrentEvent("pi.one", 9)));
		const read = evidenceRead(root, { maxBytes });
		expect(read.streams[0]?.standing).toMatchObject({
			completeness: "incomplete-uncertain",
			reason: "the log changed during the read",
		});
		expect(read.budget.consumedBytes).toBe(0);
		expect(read.aggregate).toBe("incomplete-uncertain");
	}
});

it("answers unavailable, never ready or an empty partial log, for a store whose barrier is broken (D-R2-07, D-R2-09)", async () => {
	const root = scratch();
	addLegacy(root, concurrentEvent("pi.one"));
	migrateEndoEventStoreV0(root, true);
	add(root, "pi.two", concurrentEvent("pi.two"));
	const before = await readEndoCoordinatorStatusV0({ root });
	expect(before.sources.events.state).toBe("ready");
	rmSync(endoStoreFormatPathsV0(root).lock);
	expect(detectEndoStoreFormatV0(root).state).toBe("format-barrier-broken");
	const status = await readEndoCoordinatorStatusV0({ root });
	expect(status.sources.events.state).not.toBe("ready");
	expect(endoStoreSessionLogV0(root)).toEqual({ state: "unavailable" });
	const counted = endoCountStreamEventsV0(readEndoEventStoreV0(root), () => true);
	expect(counted.total).toMatchObject({ kind: "unavailable", reason: "barrier" });
	expect(counted.total).not.toHaveProperty("count");
});

it("counts exactly only over complete streams with complete discovery, else at least with the uncertain streams named (D-R2-09)", () => {
	const root = scratch();
	initEndoEventStoreV0(root);
	add(root, "pi.one", concurrentEvent("pi.one"));
	add(root, "pi.two", concurrentEvent("pi.two"));
	expect(endoCountStreamEventsV0(evidenceRead(root), () => true).total).toEqual({
		kind: "exact",
		count: 2,
		streams: ["attachment:pi.one", "attachment:pi.two"],
	});
	appendFileSync(logOf(root, "pi.two"), frame(concurrentEvent("pi.two", 2)).subarray(0, 9));
	const counted = endoCountStreamEventsV0(evidenceRead(root), () => true);
	expect(counted.total).toEqual({
		kind: "atLeast",
		count: 2,
		streams: ["attachment:pi.one", "attachment:pi.two"],
		uncertainStreams: ["attachment:pi.two"],
	});
	expect(counted.perStream[0]?.count.kind).toBe("exact");
	expect(endoCountStreamEventsV0(evidenceRead(root, { only: [stream("pi.one")] }), () => true).total.kind).toBe(
		"unavailable",
	);
});

it("treats dead migrator temps as residue, not sentinel loss, and resumes an interrupted first initialisation as E4 (R2-02, R1 #4, R1 #5)", () => {
	const root = scratch();
	const { events, lock } = endoStoreFormatPathsV0(root);
	mkdirSync(join(root, "develop"), { recursive: true });
	mkdirSync(events);
	const temp = join(events, `session-attachment.lock.format-tmp-999999999-${"a".repeat(24)}`);
	writeFileSync(
		lock,
		`${JSON.stringify({ pid: 999999999, attachment: "endo-store-migrate:dead", at: "2026-11-28T00:00:00Z" })}\n`,
	);
	writeFileSync(temp, "{}\n");
	acquireEndoLegacyStoreWriterV0(root, "pi.one").release();
	expect(detectEndoStoreFormatV0(root).state).toBe("legacy-uninitialised");
	expect(migrateEndoEventStoreV0(root, true).state.state).toBe("mixed");
	expect(existsSync(temp)).toBe(false);

	const fresh = scratch();
	const paths = endoStoreFormatPathsV0(fresh);
	mkdirSync(paths.events, { recursive: true });
	writeFileSync(join(paths.events, `session-attachment.lock.format-tmp-999999999-${"b".repeat(24)}`), "{}\n");
	expect(detectEndoStoreFormatV0(fresh).state).toBe("initialising");
	const writer = attachEndoEventStoreWriterV0(fresh, "pi.one", { announce: () => {} });
	expect(writer.mode).toBe("attachment");
	writer.close();
	expect(existsSync(paths.legacy)).toBe(false);

	const recovering = scratch();
	const third = endoStoreFormatPathsV0(recovering);
	mkdirSync(third.events, { recursive: true });
	writeFileSync(
		third.recovery,
		`${JSON.stringify({ pid: 999999999, attachment: "endo-store-init:dead", token: "t" })}\n`,
	);
	expect(detectEndoStoreFormatV0(recovering).state).toBe("initialising");
	expect(() => attachEndoEventStoreWriterV0(recovering, "pi.one")).toThrow(/stale-lock recovery barrier/);
	expect(existsSync(third.legacy)).toBe(false);
});

it("does not count a killed witness publication's temp against the discovery cap (R1 #12)", () => {
	const root = scratch();
	initEndoEventStoreV0(root);
	add(root, "pi.one", concurrentEvent("pi.one"));
	writeFileSync(join(endoStoreFormatPathsV0(root).streams, "FORMAT.tmp-0b0e8c2a-3f4d-4e5f-8a9b-0c1d2e3f4a5b"), "{}\n");
	const read = evidenceRead(root, { maxAttachments: 1 });
	expect(read.attachmentsTruncated).toBe(false);
	expect(read.discoveryComplete).toBe(true);
	expect(read.findings).toEqual([]);
	expect(read.aggregate).toBe("complete");
});

it("never strengthens standing as the same store bytes become less covered (R3 F2)", () => {
	const root = scratch();
	initEndoEventStoreV0(root);
	const event = { ...concurrentEvent("pi.one"), producer: "fixture" };
	const conflicting = { ...event, payload: { conflict: true } };
	add(root, "pi.one", event);
	add(root, "pi.two", conflicting);
	add(root, "pi.three", concurrentEvent("pi.three"));
	const full = evidenceRead(root);
	const first = full.streams.find(({ standing }) => standing.key === "attachment:pi.one")!;
	expect(first).toMatchObject({ evidenceLength: 0, standing: { completeness: "incomplete-uncertain" } });
	for (const options of [
		{ only: [stream("pi.one")] },
		{ only: [stream("pi.one"), stream("pi.three")] },
		{ maxAttachments: 1, priority: ["attachment:pi.one"] },
		{ maxBytes: frame(event).length, priority: ["attachment:pi.one"] },
	] satisfies EndoEventStoreReadOptionsV0[]) {
		const narrow = evidenceRead(root, options);
		const selected = narrow.streams.find(({ standing }) => standing.key === "attachment:pi.one")!;
		expect(endoWeakestStandingV0([first.standing.completeness, selected.standing.completeness])).toBe(
			selected.standing.completeness,
		);
		expect(selected.evidenceLength).toBeLessThanOrEqual(first.evidenceLength);
		expect(narrow.coverage).toMatchObject({ verification: "local" });
		expect(selected).toMatchObject({
			localLength: 1,
			standing: { localCompleteness: "complete", verification: "local" },
		});
		expect(pageEndoEventStreamV0(selected).events).toEqual([event]);
		const matches = vi.fn(() => true);
		expect(endoCountStreamEventsV0(narrow, matches).total).toMatchObject({ kind: "unavailable" });
		expect(matches).not.toHaveBeenCalled();
	}
});

it.each(["invalid-json", "duplicate-id"])("keeps a proved legacy seal before a %s suffix (R3 F3)", (kind) => {
	const root = scratch();
	const parent = concurrentEvent("pi.one");
	addLegacy(root, parent);
	migrateEndoEventStoreV0(root, true);
	appendFileSync(
		endoStoreFormatPathsV0(root).legacy,
		kind === "invalid-json" ? endoFrameBytesV0(Buffer.from("{")) : frame(parent),
	);
	const child = { ...concurrentEvent("pi.one", 2), derivedFrom: [parent.id] };
	add(root, "pi.one", child);
	const read = evidenceRead(root);
	expect(read.streams[0]).toMatchObject({
		evidenceLength: 1,
		standing: { completeness: "incomplete-uncertain", watermark: { length: 1 } },
	});
	expect(read.streams[1]).toMatchObject({ evidenceLength: 1, standing: { completeness: "complete" } });
});

it("never turns a disappeared attachment into a complete session log (R3 F5)", () => {
	const root = scratch();
	initEndoEventStoreV0(root);
	add(root, "pi.one", concurrentEvent("pi.one"));
	add(root, "pi.two", concurrentEvent("pi.two"));
	rmSync(logOf(root, "pi.two"));
	expect(endoStoreSessionLogV0(root)).toEqual({ state: "unavailable" });
	expect(endoSessionStreamsV0(evidenceRead(root), "endo.session.pi.two").inLog).toBe("unknown");
});

it("does not report an exact zero for an absent root (R3 F6)", () => {
	const absent = readEndoEventStoreV0(join(scratch(), "missing"));
	expect(endoCountStreamEventsV0(absent, () => true).total).toMatchObject({ kind: "unavailable", reason: "absent" });
});

it("serializes the known skipped name and unknown discovery in an unavailable count (R3 F6)", () => {
	const root = scratch();
	initEndoEventStoreV0(root);
	for (const key of ["pi.one", "pi.two"]) add(root, key, concurrentEvent(key));
	const capped = readEndoEventStoreV0(root, { maxAttachments: 1, priority: ["attachment:pi.one"] });
	expect(endoCountStreamEventsV0(capped, () => true).total).toMatchObject({
		kind: "unavailable",
		coverage: {
			scope: "store",
			includedStreams: ["attachment:pi.one"],
			discoveryComplete: false,
			truncated: { attachments: true, bytes: false },
			skippedAttachmentNames: ["pi.two"],
		},
	});
});

it("charges successfully read invalid JSON before opening another stream (R3 F8)", () => {
	const root = scratch();
	initEndoEventStoreV0(root);
	const invalid = endoFrameBytesV0(Buffer.from("{".repeat(1000)));
	for (const key of ["pi.one", "pi.two"]) {
		const path = logOf(root, key);
		mkdirSync(join(path, ".."));
		writeFileSync(path, invalid);
	}
	const read = evidenceRead(root, { maxBytes: invalid.length + 14 });
	expect(read.budget.consumedBytes).toBe(invalid.length);
	expect(read.streams.map(({ standing }) => standing.completeness)).toEqual(["unopenable", "budget-exhausted"]);
	expect(read.coverage.truncated.bytes).toBe(true);
});

it("refuses Coordinator lifecycle projection if a session spans two admitted streams (R3 F4)", async () => {
	const root = scratch();
	initEndoEventStoreV0(root);
	const first = concurrentEvent("pi.one");
	add(root, "pi.one", first);
	add(root, "pi.two", { ...concurrentEvent("pi.two"), coordinates: first.coordinates });
	const status = await readEndoCoordinatorStatusV0({ root });
	expect(status.sources.events.state).toBe("unavailable");
	expect(status.sessions).toEqual([]);
	const v1 = await readEndoCoordinatorStatusV1({ root });
	expect(v1.sessions).toEqual([]);
	expect(v1.sources.events.findings).toContainEqual({ code: "session-history-ambiguous" });
	const read = evidenceRead(root);
	expect(read.coverage.verification).toBe("global");
	expect(read.streams.map(({ evidenceLength }) => evidenceLength)).toEqual([1, 1]);
});

it("keeps a vanished committed attachment in scope, with no negative lookup or exact surviving count (RV3)", () => {
	const root = scratch();
	initEndoEventStoreV0(root);
	const gone = concurrentEvent("pi.two");
	add(root, "pi.one", concurrentEvent("pi.one"));
	add(root, "pi.two", gone);
	const sessionId = gone.coordinates.sessionId!;
	const before = readEndoEventStoreV0(root);
	expect(endoCountStreamEventsV0(before, () => true).total).toMatchObject({ kind: "exact", count: 2 });
	expect(endoSessionStreamsV0(before, sessionId).inLog).toBe("yes");

	rmSync(join(logOf(root, "pi.two"), ".."), { recursive: true });
	const after = evidenceRead(root);
	expect(endoSessionStreamsV0(after, sessionId).inLog).toBe("unknown");
	expect(endoCountStreamEventsV0(after, () => true).total).toMatchObject({ kind: "unavailable" });
	expect(after.coverage.includedStreams).toContain("attachment:pi.two");
	expect(after.streams.find(({ standing }) => standing.key === "attachment:pi.two")?.standing.findings).toContainEqual(
		{ code: "committed-log-loss", stream: "attachment:pi.two" },
	);
	expect(() => attachEndoEventStoreWriterV0(root, "pi.two")).toThrow(/commit/);
});

it.each([
	"watermark deletion",
	"watermark corruption",
	"witness deletion",
	"witness corruption",
	"inventory deletion",
	"inventory corruption",
	"receipt deletion",
	"receipt corruption",
	"attachment deletion",
])("never strengthens or halves an acknowledged history after %s (companion invariant)", (damage) => {
	const root = scratch();
	initEndoEventStoreV0(root);
	const acknowledged = concurrentEvent("pi.two");
	add(root, "pi.one", concurrentEvent("pi.one"));
	add(root, "pi.two", acknowledged);
	const session = acknowledged.coordinates.sessionId!;
	const before = evidenceRead(root);
	expect(endoCountStreamEventsV0(before, () => true).total).toMatchObject({ kind: "exact", count: 2 });
	expect(endoSessionStreamsV0(before, session).inLog).toBe("yes");

	const log = logOf(root, "pi.two");
	const companion = damage.startsWith("watermark")
		? join(`${log}.commit`, "watermark")
		: damage.startsWith("witness")
			? endoStoreFormatPathsV0(root).witness
			: damage === "inventory deletion"
				? commitmentInventoryDirectoryV0(root)
				: damage === "inventory corruption"
					? join(commitmentInventoryDirectoryV0(root), "FORMAT")
					: damage.startsWith("receipt")
						? endoAttachmentReceiptPathV0(root, "pi.two")
						: join(log, "..");
	if (damage.endsWith("deletion")) rmSync(companion, { recursive: true });
	else writeFileSync(companion, "{");
	const after = readEndoEventStoreV0(root);
	const counted = endoCountStreamEventsV0(after, () => true);
	expect(counted.total).toMatchObject({ kind: "unavailable" });
	expect(counted.total).not.toHaveProperty("count");
	expect(endoSessionStreamsV0(after, session).inLog).toBe("unknown");
	expect(endoStoreSessionLogV0(root)).toEqual({ state: "unavailable" });
	if (after.evidence) expect(after.aggregate).not.toBe("complete");
});

it("withholds a negative lookup on an empty local DEVELOP root (RV6)", () => {
	const root = scratch();
	mkdirSync(join(root, "develop"));
	const read = evidenceRead(root);
	expect(endoSessionStreamsV0(read, "endo.session.unknown").inLog).toBe("unknown");
});

it("does not certify an exact count without a store-level inventory (R5)", () => {
	const root = scratch();
	addLegacy(root, concurrentEvent("pi.one"));
	expect(endoCountStreamEventsV0(evidenceRead(root), () => true).total).toMatchObject({ kind: "atLeast", count: 1 });
});
