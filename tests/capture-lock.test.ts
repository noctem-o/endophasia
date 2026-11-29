import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { EndoCaptureLogV0, endoCaptureLockPathV0 } from "../adapters/openai-proxy/capture-log.ts";
import { endoDigestKeyV0 } from "../runtime/contracts/keyed-digest.ts";
import { EndoAsyncDurableQueueV0 } from "../storage/async-append.ts";
import { hasEndoStoreSentinelV0, inspectEndoStoreBarrierV0 } from "../storage/store-format.ts";
import { attachEndoEventStoreWriterV0, initEndoEventStoreV0 } from "../storage/store-format-write.ts";

const cleanup: (() => void | Promise<void>)[] = [];
afterEach(async () => {
	for (const done of cleanup.splice(0).reverse()) await done();
});

function temp(): string {
	const root = mkdtempSync(join(tmpdir(), "endo-capture-lock-"));
	cleanup.push(() => rmSync(root, { recursive: true, force: true }));
	return root;
}

const KEY = endoDigestKeyV0(Buffer.alloc(32, 11), "capture-lock-test");

describe("store-exclusive capture locks", () => {
	it("keeps an absent capture-only root legacy-shaped and does not block a non-capture writer", async () => {
		const root = temp();
		const log = new EndoCaptureLogV0(root, KEY, "record");
		expect(existsSync(endoCaptureLockPathV0(root))).toBe(true);
		expect(inspectEndoStoreBarrierV0(root).state).toBe("legacy-uninitialised");
		const writer = attachEndoEventStoreWriterV0(root, "pi.default");
		expect(writer.mode).toBe("legacy");
		writer.close();
		expect(() => new EndoCaptureLogV0(root, KEY, "record")).toThrow(/one capture-bearing run per store root/);
		await log.close();
		expect(existsSync(endoCaptureLockPathV0(root))).toBe(false);
		const next = new EndoCaptureLogV0(root, KEY, "record");
		await next.close();
	});

	it("locks capture in an E4 root while a non-capture attachment writes its own stream", async () => {
		const root = temp();
		initEndoEventStoreV0(root);
		const log = new EndoCaptureLogV0(root, KEY, "record");
		expect(hasEndoStoreSentinelV0(inspectEndoStoreBarrierV0(root))).toBe(true);
		const writer = attachEndoEventStoreWriterV0(root, "pi.one");
		expect(writer.mode).toBe("attachment");
		writer.close();
		expect(() => new EndoCaptureLogV0(root, KEY, "replay")).toThrow(/one capture-bearing run per store root/);
		await log.close();
		const next = new EndoCaptureLogV0(root, KEY, "replay");
		await next.close();
	});

	it("can initialise an absent root before taking capture.lock", async () => {
		const root = temp();
		const log = new EndoCaptureLogV0(root, KEY, "record", { onAbsent: "initialise" });
		expect(hasEndoStoreSentinelV0(inspectEndoStoreBarrierV0(root))).toBe(true);
		expect(existsSync(endoCaptureLockPathV0(root))).toBe(true);
		await log.close();
	});

	it("refuses a broken format barrier before creating the capture directory or lock", () => {
		const root = temp();
		mkdirSync(join(root, "events"), { recursive: true });
		writeFileSync(join(root, "events", "session-attachment.lock"), '{"format":"future"}\n');
		expect(() => new EndoCaptureLogV0(root, KEY, "record")).toThrow(/format-barrier-broken/);
		expect(existsSync(join(root, "capture"))).toBe(false);
	});

	it("holds capture.lock until asynchronous writes drain, then releases it exactly once", async () => {
		const root = temp();
		let unblock!: () => void;
		const gate = new Promise<void>((done) => {
			unblock = done;
		});
		class SlowQueue extends EndoAsyncDurableQueueV0 {
			protected async beforeWrite(): Promise<void> {
				await gate;
			}
		}
		const log = new EndoCaptureLogV0(root, KEY, "record", { queue: new SlowQueue() });
		log.record("capture.stopped", {});
		const closing = log.close();
		expect(log.close()).toBe(closing);
		expect(() => new EndoCaptureLogV0(root, KEY, "record")).toThrow(/one capture-bearing run per store root/);
		unblock();
		await closing;
		expect(existsSync(endoCaptureLockPathV0(root))).toBe(false);
		const next = new EndoCaptureLogV0(root, KEY, "record");
		await next.close();
	});
});
