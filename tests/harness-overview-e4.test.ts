import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { harnessOverviewCommand } from "../cli/harness.ts";
import type { EndoEventV0 } from "../protocol/event.ts";
import { attachEndoEventStoreWriterV0 } from "../storage/store-format-write.ts";
import { readEventLogBytesV0 } from "./helpers/event-log-bytes.ts";

const roots: string[] = [];
afterEach(() => {
	for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
	vi.restoreAllMocks();
});

it.each(["incomplete-discovery", "conflicting-sibling"] as const)(
	"keeps reviewed local lifecycle visible without an exact overview with %s",
	async (issue) => {
		const root = join(mkdtempSync(join(tmpdir(), "endo-harness-overview-")), "store");
		roots.push(join(root, ".."));
		const fixture = readFileSync(
			new URL("./fixtures/pi-lifecycle/fake-pi-1.0.0/completes.events.jsonl", import.meta.url),
			"utf8",
		)
			.trim()
			.split("\n")
			.map((line) => JSON.parse(line) as EndoEventV0);
		const writer = attachEndoEventStoreWriterV0(root, "pi.default");
		for (const event of fixture) writer.store.ingest(event);
		writer.close();
		if (issue === "incomplete-discovery") {
			mkdirSync(join(root, "events", "attachments", "bad name"));
		} else {
			const sibling = attachEndoEventStoreWriterV0(root, "pi.sibling");
			const copy = fixture.find(({ kind }) => kind === "lifecycle.session-started")!;
			sibling.store.ingest({ ...copy, producer: "pi-lifecycle:pi.sibling", payload: { different: true } });
			sibling.close();
		}
		const before = readEventLogBytesV0(root);
		const out = vi.spyOn(console, "log").mockImplementation(() => {});
		await harnessOverviewCommand([root]);
		expect(out).toHaveBeenCalledTimes(1);
		const result = JSON.parse(String(out.mock.calls[0]![0]));
		expect(result).toMatchObject({
			overview: null,
			unavailable: { reason: "insufficient-verified-lifecycle" },
			localObservation: {
				verification: "local",
				streams: [{ key: "attachment:pi.default", observedLifecycleRecords: expect.any(Number) }],
			},
		});
		expect(result.localObservation.streams[0].observedLifecycleRecords).toBeGreaterThan(1);
		expect(readEventLogBytesV0(root)).toEqual(before);
	},
);
