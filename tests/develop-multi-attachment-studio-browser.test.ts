import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { WorkbenchBrokerV0 } from "../adapters/pi/workbench.ts";
import { loadEndoStudioUiFilesV0 } from "../cockpit-http/studio-ui.ts";
import { attachEndoEventStoreWriterV0, initEndoEventStoreV0 } from "../storage/store-format-write.ts";
import { Browser, findBrowser, type Page } from "./cockpit-browser.ts";
import { removeTempRoots, tempRoot } from "./cockpit-fixtures.ts";
import { serve, stopServers } from "./cockpit-http-fixtures.ts";
import { OTHER_KEY } from "./cockpit-keyed.ts";
import { concurrentEvent } from "./helpers/concurrent-event-fixture.ts";
import { ensureSharedStudioUiDir, verifyStudioUiArtifactDir } from "./helpers/studio-ui-build.ts";
import { Approval, FakeDesk, FakeSession, textMessage } from "./workbench-fixtures.ts";

const chromium = findBrowser();
const required = process.env.ENDO_REQUIRE_BROWSER === "1";
const output = process.env.ENDO_MULTI_ATTACHMENT_SHOTS_DIR;
const viewports = [
	[1366, 768, 1],
	[1366, 768, 2],
	[1440, 900, 1],
	[1440, 900, 1.5],
	[1920, 1080, 1],
	[1920, 1080, 2],
	[3840, 2160, 1],
] as const;

let browser: Browser;
let ui: Record<string, Uint8Array>;
let uiManifestSha256: string;
const tabs: Page[] = [];

beforeAll(async () => {
	if (chromium === null) {
		if (required) throw new Error("Chromium is required");
		return;
	}
	const dir = await ensureSharedStudioUiDir();
	ui = loadEndoStudioUiFilesV0(dir);
	uiManifestSha256 = verifyStudioUiArtifactDir(dir).manifestSha256;
	browser = await Browser.launch(chromium);
}, 120_000);

afterEach(async () => {
	await Promise.all(tabs.splice(0).map((page) => page.close()));
	await stopServers();
	removeTempRoots((root) => rmSync(root, { recursive: true, force: true }));
});

afterAll(async () => {
	await browser?.close();
});

const suite = chromium === null && !required ? describe.skip : describe;
const workbenchRefresh = "#workbench-refresh";
const composer = "[data-testid=composer]";
const live = "[data-testid=rail-item][data-attachment-kind=live]";
const recording = "[data-testid=rail-item][data-attachment-kind=recording]";
const exists = (selector: string) => `document.querySelector(${JSON.stringify(selector)})`;

const fill = (page: Page, selector: string, text: string) =>
	page.eval(`(() => {
		const field = ${exists(selector)};
		const prototype = field.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
		Object.getOwnPropertyDescriptor(prototype, 'value').set.call(field, ${JSON.stringify(text)});
		field.dispatchEvent(new Event('input', { bubbles: true }));
	})()`);

async function readSession(page: Page) {
	await page.waitFor(exists(`${workbenchRefresh}:enabled`));
	await page.click(workbenchRefresh);
}

interface Layout {
	width: number;
	height: number;
	dpr: number;
	conversationColumnHeight: number | null;
	conversationHeight: number | null;
	railHeight: number | null;
	reviewHeight: number | null;
	horizontalOverflow: number;
}

interface CaptureRow extends Layout {
	scene: string;
	image: { file: string; width: number; height: number } | null;
}

async function captureMatrix(
	page: Page,
	scene: string,
	options: { conversation: boolean; expandedReview?: boolean; screenshotAt: number; pairingCode: string },
): Promise<CaptureRow[]> {
	const rows: CaptureRow[] = [];
	for (const [index, [width, height, dpr]] of viewports.entries()) {
		await page.resize(width, height, dpr);
		const measures = await page.eval<Layout>(`(async () => {
			await document.fonts.ready;
			window.scrollTo(0, 0);
			await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
			const heightOf = (selector) => {
				const e = document.querySelector(selector);
				return e === null ? null : Math.round(e.getBoundingClientRect().height * 10) / 10;
			};
			return {
				width: innerWidth, height: innerHeight, dpr: devicePixelRatio,
				conversationColumnHeight: heightOf('.develop-live'),
				conversationHeight: heightOf('.develop-live .live-scroll'),
				railHeight: heightOf('[data-testid=attachment-rail]'),
				reviewHeight: heightOf('[data-testid=review-dock]'),
				horizontalOverflow: Math.max(0, document.documentElement.scrollWidth - innerWidth),
			};
		})()`);
		const label = `${scene}: ${width}×${height} @ ${dpr}`;
		expect(measures, label).toMatchObject({ width, height, dpr, horizontalOverflow: 0 });
		expect(measures.railHeight, label).toBeGreaterThan(0);
		if (options.conversation) expect(measures.conversationHeight, label).toBeGreaterThan(0);
		else expect(measures.conversationHeight, label).toBeNull();
		if (options.expandedReview) {
			expect(measures.reviewHeight, label).toBeGreaterThan(0);
			expect(measures.reviewHeight, label).toBeLessThanOrEqual(Math.min(0.34 * height, 300) + 40);
		}
		let image: CaptureRow["image"] = null;
		if (index === options.screenshotAt) {
			expect(
				await page.eval<boolean>(`(() => {
					const text = document.body.innerText;
					const pairingCode = ${JSON.stringify(options.pairingCode)};
					return !text.includes(location.pathname) && !text.includes(pairingCode) &&
						![...document.querySelectorAll('input')].some(input => input.value === pairingCode);
				})()`),
				`${label}: no capability path or pairing code in the capture`,
			).toBe(true);
			const png = await page.screenshot();
			expect(png.subarray(0, 8).toString("hex"), label).toBe("89504e470d0a1a0a");
			image = {
				file: `${scene}-${width}x${height}@${dpr}.png`,
				width: png.readUInt32BE(16),
				height: png.readUInt32BE(20),
			};
			expect(image.width, label).toBe(width * dpr);
			expect(image.height, label).toBe(height * dpr);
			if (output) {
				mkdirSync(output, { recursive: true });
				writeFileSync(join(output, image.file), png);
			}
		}
		rows.push({ scene, ...measures, image });
	}
	return rows;
}

suite("Studio layout measurements in Chromium", () => {
	it("rehearses the viewport/DPR matrix and safe captures on the legacy single-attachment path", async () => {
		const root = tempRoot("endo-studio-layout-");
		initEndoEventStoreV0(root);
		for (const name of ["codex.recorded", "pi.recorded"]) {
			const writer = attachEndoEventStoreWriterV0(root, name);
			try {
				for (let seq = 1; seq <= 10; seq++) writer.store.ingest(concurrentEvent(name, seq));
			} finally {
				writer.close();
			}
		}
		const session = new FakeSession();
		const approval = new Approval();
		const desk = new FakeDesk(session);
		const broker = new WorkbenchBrokerV0({
			session,
			attachment: "pi.default",
			key: OTHER_KEY,
			approver: approval.approver,
			interventions: desk,
		});
		const server = await serve(root, { ui, workbench: broker, readBudget: { duty: 1, burstMs: 1e6 } });
		const page = await browser.open();
		tabs.push(page);
		await page.reducedMotion();
		await page.goto(`${server.baseUrl}/`);
		await page.settled();
		await page.click("button[data-workspace=develop]");
		await page.waitFor(exists("[data-testid=pair-code]"));
		const { code } = broker.issuePairingCode({ control: true });
		await fill(page, "[data-testid=pair-code]", code);
		await page.click("[data-testid=pair-submit]");
		await page.waitFor(exists(composer));
		const rows: CaptureRow[] = [];
		const capture = async (scene: string, index: number, conversation = true, expandedReview = false) => {
			rows.push(
				...(await captureMatrix(page, `legacy-${scene}`, {
					conversation,
					expandedReview,
					screenshotAt: index,
					pairingCode: code,
				})),
			);
		};

		expect(await page.eval<number>(`document.querySelectorAll('${live}').length`)).toBe(1);
		expect(await page.eval<number>(`document.querySelectorAll('${recording}').length`)).toBe(2);
		session.runActive = true;
		session.live_(textMessage("assistant", "Synthetic progress: index one ready."));
		await readSession(page);
		await page.waitFor(exists(`${live}[data-state=running]`));
		await page.waitFor(
			"document.querySelector('.live-scroll')?.textContent.includes('Synthetic progress: index one ready.')",
		);
		await capture("one-active", 1);

		await page.click(recording);
		await page.waitFor(exists(`${recording}[data-viewed=true]`));
		expect(await page.eval<boolean>(`!${exists(composer)}`)).toBe(true);
		expect(await page.text("[data-testid=rail-binding]")).toContain("controls act on pi.default");
		await capture("recording-read", 3, false);
		await page.click("[data-testid=rail-return]");
		await page.waitFor(exists(composer));

		session.runActive = false;
		await readSession(page);
		await page.waitFor(exists(`${live}[data-state=idle]`));
		await fill(page, composer, "Hold this synthetic follow-up.");
		await page.click("[data-testid=stage]");
		await page.waitFor(exists("[data-testid=review-item][data-kind=staged]"));
		await fill(page, composer, "Ask about the synthetic index.");
		await page.waitFor(exists("[data-testid=send]:enabled"));
		await page.click("[data-testid=send]");
		expect((await approval.waitForRequest()).message).toBe("Ask about the synthetic index.");
		await page.waitFor(exists("[data-testid=review-item][data-kind=prompt]"));
		expect(await page.eval<number>("document.querySelectorAll('[data-testid=review-item]').length")).toBe(2);
		await capture("hold-and-terminal-request", 0, true, true);
		await page.click("[data-testid=review-discard]");
		await page.waitFor(`!${exists("[data-testid=review-item][data-kind=prompt]")}`);
		await page.click("[data-testid=review-unstage]");
		await page.click("[data-testid=review-dock-head]");

		desk.hold = false;
		session.runActive = true;
		await readSession(page);
		await page.waitFor(exists("[data-testid=stop]:enabled"));
		await page.click("[data-testid=stop]");
		await page.waitFor(exists("[data-testid=stop-status][data-state=accepted]"));
		expect(desk.applyCalls).toHaveLength(1);
		expect(session.promptCalls).toEqual([]);
		await capture("stop-acknowledged", 5);

		session.live = false;
		await readSession(page);
		await page.waitFor(exists(`${live}[data-state=disconnected]`));
		expect(await page.eval<number>(`document.querySelectorAll('${recording}').length`)).toBe(2);
		await capture("disconnected-with-recordings", 6);

		expect(rows).toHaveLength(5 * viewports.length);
		expect(rows.filter((row) => row.image !== null)).toHaveLength(5);
		if (output) {
			writeFileSync(
				join(output, "legacy-layout.json"),
				`${JSON.stringify({ source: "legacy synthetic fixture", uiManifestSha256, rows }, null, 2)}\n`,
			);
		}
	}, 90_000);
});
