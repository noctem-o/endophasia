import { appendFileSync, mkdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { pinCoordinatorStoreV0 } from "../adapters/coordinator/status-mounts.ts";
import { validateEndoCoordinatorStatusV0, validateEndoCoordinatorStatusV1 } from "../protocol/coordinator-status.ts";
import type { EndoEventV0 } from "../protocol/event.ts";
import { endoCoordinatorStatusV0 } from "../runtime/contracts/coordinator-status.ts";
import { readEndoCoordinatorStatusV0, readEndoCoordinatorStatusV1 } from "../storage/coordinator-status.ts";
import { DevelopAttemptsStoreV0 } from "../storage/develop-attempts.ts";
import { DevelopTasksStoreV0 } from "../storage/develop-tasks.ts";
import { endoStoreFormatPathsV0 } from "../storage/store-format.ts";
import {
	attachEndoEventStoreWriterV0,
	initEndoEventStoreV0,
	migrateEndoEventStoreV0,
} from "../storage/store-format-write.ts";
import { cleanCoordinatorFixturesV0, coordinatorTempDirV0 } from "./coordinator-status-fixture.ts";
import { concurrentEvent } from "./helpers/concurrent-event-fixture.ts";
import { openTestLegacyStoreV0 } from "./helpers/legacy-store.ts";

afterEach(cleanCoordinatorFixturesV0);
const scratch = () => coordinatorTempDirV0("endo-coordinator-streams-");
const now = () => Date.parse("2026-11-28T01:01:00Z");
const attached = (owner: string): EndoEventV0 => ({
	...concurrentEvent(owner),
	kind: "harness.attached",
	payload: { runtime: "pi", runtimeSessionId: owner, instance: "i", unavailable: [] },
});
const log = (root: string, id: string) => join(root, "events", "attachments", id, "events.log");
function append(root: string, id: string, ...events: EndoEventV0[]) {
	const writer = attachEndoEventStoreWriterV0(root, id);
	try {
		for (const event of events) writer.store.ingest(event);
	} finally {
		writer.close();
	}
}

it("preserves the complete and torn legacy v0 projection byte for byte", async () => {
	const root = scratch();
	const first = attached("pi.one");
	const store = openTestLegacyStoreV0(root);
	store.ingest(first);
	store.close();
	for (const state of ["complete", "partial"] as const) {
		if (state === "partial") appendFileSync(endoStoreFormatPathsV0(root).legacy, Buffer.from([0, 1]));
		const legacy = endoCoordinatorStatusV0({
			readAtMs: now(),
			staleAfterMs: 10 * 60_000,
			requested: null,
			tasks: new DevelopTasksStoreV0(root).read(),
			attempts: new DevelopAttemptsStoreV0(root).read(),
			events: { state, events: [first] },
			attention: new Map(),
			presence: { attempts: false, receipts: false },
		});
		const status = validateEndoCoordinatorStatusV0(await readEndoCoordinatorStatusV0({ root, now }));
		expect(status.sessions).toHaveLength(1);
		expect(JSON.stringify(status)).toBe(JSON.stringify(legacy));
	}
});

it("joins a verified legacy segment only to its own attachment and keeps the interpretation basis", async () => {
	const root = scratch();
	const event = attached("pi.one");
	const store = openTestLegacyStoreV0(root);
	store.ingest(event);
	store.close();
	migrateEndoEventStoreV0(root, true);
	const child: EndoEventV0 = {
		...event,
		id: concurrentEvent("pi.one", 2).id,
		kind: "lifecycle.session-started",
		source: "interpretation",
		sequence: 2,
		derivedFrom: [event.id],
	};
	append(root, "pi.one", child);
	append(root, "pi.two", attached("pi.two"));
	const status = validateEndoCoordinatorStatusV1(await readEndoCoordinatorStatusV1({ root, now }));
	expect(status.sources.events.count).toMatchObject({ kind: "exact", count: 3 });
	expect(status.eventStreams.map(({ key }) => key)).toEqual(["legacy", "attachment:pi.one", "attachment:pi.two"]);
	expect(status.sessions.find(({ sessionId }) => sessionId === event.coordinates.sessionId)).toMatchObject({
		eventStanding: { found: ["legacy", "attachment:pi.one"], uncertain: [], discoveryIncomplete: false },
		activity: [
			{ eventId: child.id, basis: "controller-observed" },
			{ eventId: event.id, basis: "controller-observed" },
		],
	});
});

it("does not overwrite either conflicting attachment record or run a reducer over ambiguous histories", async () => {
	const root = scratch();
	initEndoEventStoreV0(root);
	const first = attached("pi.one");
	append(root, "pi.one", first);
	append(root, "pi.two", { ...attached("pi.two"), id: first.id });
	append(root, "pi.three", attached("pi.three"));
	const status = validateEndoCoordinatorStatusV1(await readEndoCoordinatorStatusV1({ root, now }));
	expect(status.sources.events).toMatchObject({
		state: "partial",
		completeness: "incomplete-uncertain",
		count: { kind: "atLeast", count: 1 },
		findings: expect.arrayContaining([
			{
				code: "duplicate-event-id-across-streams",
				stream: "attachment:pi.one",
				other: "attachment:pi.two",
				conflict: true,
				eventId: first.id,
			},
			{
				code: "duplicate-event-id-across-streams",
				stream: "attachment:pi.two",
				other: "attachment:pi.one",
				conflict: true,
				eventId: first.id,
			},
		]),
	});
	expect(status.eventStreams.map(({ completeness }) => completeness)).toEqual([
		"incomplete-uncertain",
		"complete",
		"incomplete-uncertain",
	]);
	expect(status.sessions.map(({ sessionId }) => sessionId)).toEqual(["endo.session.pi.three"]);

	const separate = scratch();
	initEndoEventStoreV0(separate);
	const same = attached("pi.one");
	append(separate, "pi.one", same);
	append(separate, "pi.two", { ...attached("pi.two"), coordinates: same.coordinates });
	const ambiguous = validateEndoCoordinatorStatusV1(await readEndoCoordinatorStatusV1({ root: separate, now }));
	expect(ambiguous.sources.events.count).toMatchObject({ kind: "exact", count: 2 });
	expect(ambiguous.sessions).toEqual([]);
});

it("keeps a committed unrelated torn suffix distinct from a complete stream", async () => {
	const root = scratch();
	initEndoEventStoreV0(root);
	append(root, "pi.one", attached("pi.one"));
	append(root, "pi.two", attached("pi.two"));
	appendFileSync(log(root, "pi.two"), Buffer.from([0, 1]));
	const status = validateEndoCoordinatorStatusV1(await readEndoCoordinatorStatusV1({ root, now }));
	expect(status.sources.events).toMatchObject({
		state: "partial",
		completeness: "torn-tail",
		count: { kind: "atLeast", count: 2, uncertainStreams: ["attachment:pi.two"] },
	});
	expect(status.eventStreams.map(({ completeness }) => completeness)).toEqual(["complete", "torn-tail"]);
	expect(status.sessions.find(({ sessionId }) => sessionId === "endo.session.pi.one")).toMatchObject({
		eventStanding: { found: ["attachment:pi.one"], uncertain: ["attachment:pi.two"] },
		freshness: { state: "incomplete" },
	});
});

it("marks unread evidence unavailable and preserves named absence and budget exhaustion in diagnostics", async () => {
	const root = scratch();
	initEndoEventStoreV0(root);
	append(root, "pi.one", attached("pi.one"));
	append(root, "pi.two", attached("pi.two"));
	mkdirSync(join(root, "events", "attachments", "pi.unopened"));
	const project = "endo.project.aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
	const budget = {
		eventsBytes: statSync(log(root, "pi.one")).size,
		attemptEntries: 8,
		attemptBytes: 1024,
		receiptFiles: 8,
		receiptBytes: 1024,
	};
	const status = validateEndoCoordinatorStatusV1(
		await readEndoCoordinatorStatusV1({ root, now, projects: [project], budget }),
	);
	expect(status.sources.events).toMatchObject({
		state: "unavailable",
		freshness: { state: "unavailable" },
		count: { kind: "unavailable" },
	});
	expect(status.eventStreams).toEqual(
		expect.arrayContaining([
			expect.objectContaining({ key: "attachment:pi.one", localCompleteness: "complete", verification: "local" }),
			expect.objectContaining({ key: "attachment:pi.two", completeness: "budget-exhausted", watermark: null }),
			expect.objectContaining({ key: "attachment:pi.unopened", localCompleteness: "absent", watermark: null }),
		]),
	);
	expect(status.sessions).toEqual([]);
});

it("never returns sessions, a ready source, or fresh event evidence after barrier loss", async () => {
	const root = scratch();
	initEndoEventStoreV0(root);
	append(root, "pi.one", attached("pi.one"));
	rmSync(endoStoreFormatPathsV0(root).lock);
	const legacy = validateEndoCoordinatorStatusV0(await readEndoCoordinatorStatusV0({ root, now }));
	const v1 = validateEndoCoordinatorStatusV1(await readEndoCoordinatorStatusV1({ root, now }));
	for (const status of [legacy, v1]) {
		expect(status.sources.events).toMatchObject({
			state: "unavailable",
			freshness: { state: "unavailable" },
			detail: null,
		});
		expect(status.sessions).toEqual([]);
	}
	expect(v1.eventStreams).toEqual([]);
	expect(v1.sources.events.count).toMatchObject({ kind: "unavailable", reason: "barrier" });
});

function pinRoot() {
	const root = scratch();
	initEndoEventStoreV0(root);
	mkdirSync(join(root, "develop"));
	writeFileSync(join(root, "develop", "tasks.json"), "{}");
	return root;
}

it.skipIf(process.platform !== "linux")(
	"pins only regular allowlisted logs and refuses symlink files/directories",
	() => {
		const root = pinRoot();
		const attachments = join(root, "events", "attachments");
		const good = join(attachments, "pi.good");
		mkdirSync(good);
		for (const name of ["events.log", "attachment.lock", "events.log.tmp", "events.log.discarded-x", ".recover"])
			writeFileSync(join(good, name), "fixture");
		writeFileSync(join(attachments, "FORMAT.tmp-deadbeef-1234-aaaa-aaaa-123456789012"), "fixture");
		mkdirSync(join(attachments, "bad name"));
		symlinkSync(good, join(attachments, "pi.symlink"));
		mkdirSync(join(attachments, "pi.symlink-file"));
		symlinkSync(join(good, "events.log"), join(attachments, "pi.symlink-file", "events.log"));
		const pins = pinCoordinatorStoreV0(root);
		try {
			expect(pins.mounts.filter((arg) => arg.startsWith(attachments))).toEqual([
				attachments,
				join(attachments, "FORMAT"),
				good,
				join(good, "events.log"),
			]);
			expect(pins.eventFindings).toEqual(
				expect.arrayContaining([
					{ code: "attachment-directory-rejected", name: "bad name" },
					{ code: "attachment-directory-rejected", name: "pi.symlink" },
					{ code: "attachment-directory-rejected", name: "pi.symlink-file" },
				]),
			);
			expect(pins.fds).toHaveLength(5);
		} finally {
			pins.close();
		}
	},
);

it.skipIf(process.platform !== "linux")(
	"surfaces attachment discovery truncation and closes every retained descriptor",
	() => {
		const root = pinRoot();
		for (let i = 0; i < 65; i += 1) {
			const path = join(root, "events", "attachments", `pi.n${i}`);
			mkdirSync(path);
			writeFileSync(join(path, "events.log"), "");
		}
		const pins = pinCoordinatorStoreV0(root);
		try {
			expect(pins.eventFindings).toContainEqual(expect.objectContaining({ code: "attachments-truncated" }));
			expect(pins.mounts.filter((arg) => arg.endsWith("/events.log"))).toHaveLength(64);
			expect(pins.fds).toHaveLength(68);
		} finally {
			pins.close();
		}
		expect(pins.fds).toEqual([]);
	},
);

it.skipIf(process.platform !== "linux")(
	"rolls back secondary event mounts at the global cap without dropping primary inputs",
	() => {
		const root = pinRoot();
		const receipts = join(root, "develop", "receipts");
		mkdirSync(receipts);
		for (let i = 0; i < 4085; ++i) mkdirSync(join(receipts, `fixture-${i}`));
		const legacy = join(root, "events", "events.log");
		writeFileSync(legacy, "");
		for (const id of ["pi.one", "pi.two"]) {
			mkdirSync(join(root, "events", "attachments", id));
			writeFileSync(log(root, id), "");
		}
		const pins = pinCoordinatorStoreV0(root);
		try {
			expect(pins.eventFindings).toContainEqual({ code: "attachments-truncated", next: "sandbox-limit" });
			expect(pins.fds).toHaveLength(2);
			expect(pins.mounts).toContain(legacy);
			expect(pins.mounts).not.toContain(join(root, "events", "attachments"));
		} finally {
			pins.close();
		}
	},
);
