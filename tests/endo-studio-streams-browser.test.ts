import { appendFileSync, mkdirSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { loadEndoStudioUiFilesV0 } from "../cockpit-http/studio-ui.ts";
import { endoEventStreamPathV0 } from "../storage/event-stream-path.ts";
import { endoStoreFormatPathsV0 } from "../storage/store-format.ts";
import { attachEndoEventStoreWriterV0, initEndoEventStoreV0 } from "../storage/store-format-write.ts";
import { Browser, findBrowser } from "./cockpit-browser.ts";
import { ATTACHMENT, removeTempRoots, seedRegistry, tempRoot } from "./cockpit-fixtures.ts";
import { serve, stopServers } from "./cockpit-http-fixtures.ts";
import { concurrentEvent } from "./helpers/concurrent-event-fixture.ts";
import { ensureSharedStudioUiDir } from "./helpers/studio-ui-build.ts";

const executable = findBrowser();
const required = process.env.ENDO_REQUIRE_BROWSER === "1";
const screenshots = process.env.ENDO_SHOTS_DIR;
let browser: Browser | undefined;

beforeAll(async () => {
	if (executable === null && required) throw new Error("Chromium is required");
	if (executable !== null) browser = await Browser.launch(executable);
	if (screenshots) mkdirSync(screenshots, { recursive: true });
});
afterEach(stopServers);
afterAll(async () => {
	await browser?.close();
	removeTempRoots((root) => rmSync(root, { recursive: true, force: true }));
});

const suite = executable === null && !required ? describe.skip : describe;
suite("Concurrent Studio Observe", () => {
	it("keeps attachment selection, runtime identity, degraded history and barrier failure independent", async () => {
		const root = tempRoot();
		initEndoEventStoreV0(root);
		for (const attachment of [ATTACHMENT, "codex.builder"]) {
			const writer = attachEndoEventStoreWriterV0(root, attachment);
			try {
				const event = concurrentEvent(attachment);
				writer.store.ingest(
					attachment === ATTACHMENT
						? event
						: {
								...event,
								producer: `codex-app-server:${attachment}`,
								kind: "codex.turn-started",
							},
				);
			} finally {
				writer.close();
			}
		}
		seedRegistry(root);
		appendFileSync(endoEventStreamPathV0(root, { kind: "attachment", attachmentId: "codex.builder" }), "xyz");
		const ui = loadEndoStudioUiFilesV0(await ensureSharedStudioUiDir());
		const server = await serve(root, { ui });
		const page = await browser!.open();
		try {
			await page.goto(`${server.baseUrl}/`);
			await page.waitFor("document.querySelectorAll('.stream-select button').length === 2");
			expect(await page.text("#stream-discovery")).toContain("torn-tail");
			expect(await page.text("#stream-discovery")).toContain("Stale");
			expect(await page.eval("document.querySelector('#stream-timeline') === null")).toBe(true);
			await page.click(".stream-select li:nth-child(2) button");
			await page.waitFor("document.querySelector('.stream-events li') !== null");
			expect(await page.text("#stream-timeline")).toContain(`Harness registry · ${ATTACHMENT}`);
			expect(await page.text("#stream-timeline")).toContain("1.0.0");
			expect(await page.text("#stream-timeline")).not.toContain("codex.builder");
			if (screenshots) writeFileSync(join(screenshots, "observe-concurrent.png"), await page.screenshot());
			await page.click(".stream-select li:nth-child(1) button");
			await page.waitFor("document.querySelector('.stream-events li')?.textContent.includes('codex')");
			expect(await page.text("#stream-timeline")).toContain("At least 1 verified event");
			expect(await page.text("#stream-timeline")).not.toContain("1.0.0");
			if (screenshots) writeFileSync(join(screenshots, "observe-degraded-stream.png"), await page.screenshot());
			await page.click("button[data-workspace=develop]");
			await page.waitFor("document.querySelectorAll('.develop-stream-picker option').length === 3");
			await page.eval(`(() => {
				const picker = document.querySelector(".develop-stream-picker select");
				picker.value = ${JSON.stringify(`attachment:${ATTACHMENT}`)};
				picker.dispatchEvent(new Event("change", { bubbles: true }));
			})()`);
			await page.waitFor(
				`performance.getEntriesByType("resource").some(entry => entry.name.endsWith(${JSON.stringify(`/streams/attachment:${ATTACHMENT}/develop/sessions`)}))`,
			);
			expect(
				page.seen.requests.some((url) => url.endsWith(`/streams/attachment:${ATTACHMENT}/develop/sessions`)),
			).toBe(true);
			await page.click("button[data-workspace=observe]");
			await page.waitFor("document.querySelectorAll('.stream-select button').length === 2");
			unlinkSync(endoStoreFormatPathsV0(root).lock);
			await page.click("#refresh");
			await page.waitFor(
				"document.querySelector('#stream-discovery')?.textContent.includes('Event evidence unavailable')",
			);
			expect(await page.eval("document.querySelector('#stream-timeline') === null")).toBe(true);
			expect(page.seen.requests.filter((url) => /\/workbench\/(prompt|intervention|attempt)/.test(url))).toEqual([]);
			if (screenshots) writeFileSync(join(screenshots, "observe-barrier-unavailable.png"), await page.screenshot());
		} finally {
			await page.close();
		}
	});
});
