import { appendFileSync, renameSync, rmSync, unlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { endoEventStreamPathV0 } from "../storage/event-stream-path.ts";
import { endoStoreFormatPathsV0 } from "../storage/store-format.ts";
import {
	attachEndoEventStoreWriterV0,
	initEndoEventStoreV0,
	migrateEndoEventStoreV0,
} from "../storage/store-format-write.ts";
import { ingestAll, removeTempRoots, tempRoot } from "./cockpit-fixtures.ts";
import { get, serve, stopServers } from "./cockpit-http-fixtures.ts";
import { concurrentEvent } from "./helpers/concurrent-event-fixture.ts";
import { comparePiEvents } from "./studio-compare-fixtures.ts";

function write(root: string, attachment: string, ...sequences: number[]) {
	const writer = attachEndoEventStoreWriterV0(root, attachment);
	try {
		for (const sequence of sequences) writer.store.ingest(concurrentEvent(attachment, sequence));
	} finally {
		writer.close();
	}
}

afterEach(async () => {
	await stopServers();
	removeTempRoots((root) => rmSync(root, { recursive: true, force: true }));
});

it("preserves the legacy window in mixed stores and binds each cursor to its own stream and prefix", async () => {
	const root = tempRoot();
	ingestAll(root, [concurrentEvent("pi.legacy")]);
	const server = await serve(root);
	const old = await get(server, "/api/v0/timeline");
	migrateEndoEventStoreV0(root, true);
	write(root, "pi.alpha", 1, 2);
	write(root, "pi.beta", 1, 2);
	const mixed = await get(server, "/api/v0/timeline");
	expect(mixed.body).toBe(old.body);
	expect(mixed.headers["x-endo-streams"]).toBe("per-attachment");
	const base = "/api/v0/streams";
	const alpha = await get(server, `${base}/attachment:pi.alpha/timeline?limit=1`);
	expect(alpha.status).toBe(200);
	const first = JSON.parse(alpha.body);
	expect(first.record.entries.map(({ storageSequence }: { storageSequence: number }) => storageSequence)).toEqual([1]);
	expect(first.nextCursor).toMatch(/^e1-1-[a-f0-9]{64}$/);
	const wrongStream = await get(server, `${base}/attachment:pi.beta/timeline?cursor=${first.nextCursor}`);
	expect(wrongStream.status).toBe(409);
	expect((await get(server, `${base}/attachment:pi.alpha/timeline?afterSequence=1`)).status).toBe(400);
	write(root, "pi.alpha", 3);
	const next = await get(server, `${base}/attachment:pi.alpha/timeline?cursor=${first.nextCursor}`);
	expect(next.status).toBe(200);
	expect(
		JSON.parse(next.body).record.entries.map(({ storageSequence }: { storageSequence: number }) => storageSequence),
	).toEqual([2, 3]);
	const wrongPrefix = first.nextCursor.replace(/^e1-1/, "e1-2");
	expect((await get(server, `${base}/attachment:pi.alpha/timeline?cursor=${wrongPrefix}`)).status).toBe(409);
});

it("anchors a named stream by its presented session and confirms any requested first position", async () => {
	const root = tempRoot();
	initEndoEventStoreV0(root);
	const writer = attachEndoEventStoreWriterV0(root, "pi.alpha");
	try {
		writer.store.ingest(concurrentEvent("pi.alpha", 1));
		writer.store.ingest({
			...concurrentEvent("pi.alpha", 2),
			coordinates: { sessionId: "endo.session.Withheld" },
		});
		writer.store.ingest(concurrentEvent("pi.alpha", 3));
	} finally {
		writer.close();
	}
	write(root, "pi.beta", 1);
	const server = await serve(root);
	const alpha = "/api/v0/streams/attachment:pi.alpha/timeline";
	const beta = "/api/v0/streams/attachment:pi.beta/timeline";
	const { sessionId } = JSON.parse((await get(server, alpha)).body).record.entries[1];
	expect(sessionId).toMatch(/^endo\.session\.withheld-[a-f0-9]{32}$/);
	const focus = `session=${sessionId}&firstStorageSequence=2`;
	const reply = await get(server, `${alpha}?limit=1&${focus}`);
	expect(reply.status).toBe(200);
	const page = JSON.parse(reply.body);
	expect(page.record.entries).toEqual([expect.objectContaining({ sessionId, storageSequence: 2 })]);
	expect((await get(server, `${alpha}?cursor=${page.nextCursor}`)).status).toBe(200);
	expect((await get(server, `${beta}?${focus}`)).status).toBe(503);
	expect((await get(server, `${alpha}?session=${sessionId}&firstStorageSequence=1`)).status).toBe(503);
	expect((await get(server, `${alpha}?session=endo.session.Withheld`)).status).toBe(400);
	expect((await get(server, `${alpha}?firstStorageSequence=2`)).status).toBe(400);
	expect((await get(server, `${alpha}?${focus}&cursor=${page.nextCursor}`)).status).toBe(400);
});

it("separates verified prefixes and structural counts, then exposes no inventory or timeline on a broken barrier", async () => {
	const root = tempRoot();
	initEndoEventStoreV0(root);
	write(root, "pi.alpha", 1);
	write(root, "pi.beta", 1);
	appendFileSync(endoEventStreamPathV0(root, { kind: "attachment", attachmentId: "pi.beta" }), "xyz");
	const server = await serve(root);
	const base = "/api/v0/streams";
	const inventory = JSON.parse((await get(server, base)).body);
	expect(
		inventory.streams.map(({ key, standing, count }: { key: string; standing: string; count: { kind: string } }) => [
			key,
			standing,
			count.kind,
		]),
	).toEqual([
		["attachment:pi.alpha", "complete", "exact"],
		["attachment:pi.beta", "torn-tail", "atLeast"],
	]);
	expect(JSON.parse((await get(server, "/api/v0/timeline")).body).source.condition.state).toBe("absent");
	unlinkSync(endoStoreFormatPathsV0(root).lock);
	const unavailable = JSON.parse((await get(server, base)).body);
	expect(unavailable).toEqual({
		schemaVersion: "endo.cockpit-streams.v0",
		mode: "unavailable",
		readAtMs: expect.any(Number),
		reason: "format-barrier-broken",
	});
	expect((await get(server, `${base}/attachment:pi.alpha/timeline`)).status).toBe(503);
	const legacy = JSON.parse((await get(server, "/api/v0/timeline")).body);
	expect(legacy.source.watermark).toBeNull();
	expect(legacy.source.condition.state).toBe("unopenable");
	expect((await get(server, "/api/v0/compare/candidates")).status).toBe(503);
});

it("pages only the admitted local prefix when a sibling commitment cannot be verified", async () => {
	const root = tempRoot();
	initEndoEventStoreV0(root);
	write(root, "pi.alpha", 1, 2);
	write(root, "pi.beta", 1);
	const child = attachEndoEventStoreWriterV0(root, "pi.child");
	try {
		child.store.ingest({ ...concurrentEvent("pi.child"), derivedFrom: [concurrentEvent("pi.beta").id] });
	} finally {
		child.close();
	}
	const log = endoEventStreamPathV0(root, { kind: "attachment", attachmentId: "pi.beta" });
	renameSync(dirname(log), join(root, "withheld-attachment"));
	write(root, "pi.torn", 1);
	appendFileSync(endoEventStreamPathV0(root, { kind: "attachment", attachmentId: "pi.torn" }), "xyz");

	const server = await serve(root);
	const base = "/api/v0/streams";
	const alpha = `${base}/attachment:pi.alpha/timeline`;
	const first = await get(server, `${alpha}?limit=1`);
	expect(first.status).toBe(200);
	const page = JSON.parse(first.body);
	expect(page).toMatchObject({
		stream: { verification: "local", standing: "incomplete-uncertain", localStanding: "complete", count: null },
		record: { source: { watermark: { length: 2 } }, entries: [{ storageSequence: 1 }] },
		nextCursor: expect.stringMatching(/^e1-1-[a-f0-9]{64}$/),
	});
	const next = await get(server, `${alpha}?cursor=${page.nextCursor}`);
	expect(next.status).toBe(200);
	expect(JSON.parse(next.body)).toMatchObject({ record: { entries: [{ storageSequence: 2 }] }, nextCursor: null });
	const torn = await get(server, `${base}/attachment:pi.torn/timeline`);
	expect(torn.status).toBe(200);
	expect(JSON.parse(torn.body)).toMatchObject({
		stream: { verification: "local", standing: "incomplete-uncertain", localStanding: "torn-tail", count: null },
		record: {
			source: { condition: { state: "degraded" }, watermark: { length: 1 } },
			entries: [{ storageSequence: 1 }],
		},
		nextCursor: null,
	});
	for (const [attachment, finding] of [
		["pi.beta", "committed-log-loss"],
		["pi.child", "unresolved-derivation"],
	]) {
		const reply = await get(server, `${base}/attachment:${attachment}/timeline`);
		expect(reply.status).toBe(200);
		expect(JSON.parse(reply.body)).toMatchObject({
			stream: { verification: "local", count: null, findings: [finding] },
			record: { source: { watermark: null }, entries: [] },
			nextCursor: null,
		});
	}
});

it("binds Develop generation to every watermark and compares only the two selected complete streams", async () => {
	const root = tempRoot();
	const a = "endo.session.pi.a";
	const b = "endo.session.pi.b";
	ingestAll(root, comparePiEvents("baseline", a));
	const server = await serve(root);
	const path = "/api/v0/develop/sessions";
	const legacy = JSON.parse((await get(server, path)).body);
	migrateEndoEventStoreV0(root, true);
	const writer = attachEndoEventStoreWriterV0(root, "pi.default");
	try {
		for (const event of comparePiEvents("baseline", b)) writer.store.ingest(event);
	} finally {
		writer.close();
	}
	const develop = "/api/v0/streams/attachment:pi.default/develop";
	const mixed = JSON.parse((await get(server, path)).body);
	expect(mixed.generation).not.toBe(legacy.generation);
	const selected = JSON.parse((await get(server, `${develop}/sessions`)).body);
	expect(selected.sessions.map(({ session }: { session: string }) => session)).toEqual([b]);
	const [row] = selected.sessions;
	expect((await get(server, `${develop}/session/${row.selector}`)).status).toBe(200);
	write(root, "pi.other", 1);
	appendFileSync(endoEventStreamPathV0(root, { kind: "attachment", attachmentId: "pi.other" }), "xyz");
	const refreshed = JSON.parse((await get(server, `${develop}/sessions`)).body);
	expect(refreshed.generation).not.toBe(selected.generation);
	expect((await get(server, `${develop}/session/${row.selector}`)).status).toBe(404);
	expect((await get(server, `/api/v0/compare/pi/${a}/pi/${b}`)).status).toBe(200);
	const candidates = JSON.parse((await get(server, "/api/v0/compare/candidates")).body).candidates;
	const [left, right] = candidates.filter(({ eligibility }: { eligibility: string }) => eligibility === "selectable");
	expect([left.session, right.session]).toEqual([a, b]);
	expect((await get(server, `/api/v0/compare/selected/pi/${left.selector}/pi/${right.selector}`)).status).toBe(200);
});
