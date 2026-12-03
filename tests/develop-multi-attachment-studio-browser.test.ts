import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { WorkbenchBrokerV0 } from "../adapters/pi/workbench.ts";
import { EndoLiveAttachmentRegistryV0 } from "../cockpit-http/live-attachments.ts";
import { loadEndoStudioUiFilesV0 } from "../cockpit-http/studio-ui.ts";
import type { EndoLiveAttachmentsV0 } from "../protocol/live-attachments.ts";
import { type EndoWorkbenchRunTargetV0, endoWorkbenchRunPinV0 } from "../protocol/workbench-http.ts";
import { attachEndoEventStoreWriterV0, initEndoEventStoreV0 } from "../storage/store-format-write.ts";
import { Browser, findBrowser, type Page } from "./cockpit-browser.ts";
import { removeTempRoots, tempRoot } from "./cockpit-fixtures.ts";
import { serve, stopServers } from "./cockpit-http-fixtures.ts";
import { OTHER_KEY } from "./cockpit-keyed.ts";
import { installFakePi } from "./fixtures/fake-pi/install.ts";
import { concurrentEvent } from "./helpers/concurrent-event-fixture.ts";
import { LIVE_FIXTURE_KEY, openCodexLiveFixture, openPiLiveFixture } from "./helpers/live-attachment-fixture.ts";
import { loopbackPortIsFreeV0 } from "./helpers/process-lifecycle.ts";
import {
	ensureCheckoutStudioUiDir,
	ensureSharedStudioUiDir,
	verifyStudioUiArtifactDir,
} from "./helpers/studio-ui-build.ts";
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
const owned: (() => Promise<void> | void)[] = [];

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
	while (owned.length > 0) await owned.pop()!();
	removeTempRoots((root) => rmSync(root, { recursive: true, force: true }));
}, 30_000);

afterAll(async () => {
	await browser?.close();
});

const suite = chromium === null && !required ? describe.skip : describe;
const workbenchRefresh = "#workbench-refresh";
const composer = "[data-testid=composer]";
const live = "[data-testid=rail-item][data-attachment-kind=live]";
const recording = "[data-testid=rail-item][data-attachment-kind=recording]";
const exists = (selector: string) => `document.querySelector(${JSON.stringify(selector)})`;
const rail = (id: string) => `${live}[data-attachment-id="${id}"]`;
const controlTarget = "[data-testid=control-target]";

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

async function openDevelop(base: string, page?: Page) {
	if (page === undefined) {
		page = await browser.open();
		tabs.push(page);
		await page.reducedMotion();
	}
	await page.goto(`${base}/`);
	await page.settled();
	if (!(await page.eval<boolean>(`Boolean(${exists("[data-testid=develop]")})`)))
		await page.click("button[data-workspace=develop]");
	await page.waitFor(exists("[data-testid=attachment-rail]"));
	return page;
}

async function control(page: Page, id: string) {
	if (id !== "") await page.waitFor(exists(`${controlTarget} option[value="${id}"]:enabled`));
	await page.eval(`(() => {
		const picker = ${exists(controlTarget)};
		picker.value = ${JSON.stringify(id)};
		picker.dispatchEvent(new Event("change", { bubbles: true }));
	})()`);
	await page.waitFor(
		`${exists("[data-testid=attachment-rail]")}?.dataset.controlsOn === ${JSON.stringify(id || "none")}`,
	);
}

async function pair(page: Page, code: string) {
	await page.waitFor(exists("[data-testid=pair-code]"));
	await fill(page, "[data-testid=pair-code]", code);
	await page.click("[data-testid=pair-submit]");
	await page.waitFor(exists(composer));
}

async function hold(page: Page, text: string) {
	await fill(page, composer, text);
	await page.waitFor(exists("[data-testid=stage]:enabled"));
	await page.click("[data-testid=stage]");
	await page.waitFor(exists("[data-testid=review-item][data-kind=staged]"));
}

async function sendPrompt(page: Page, text: string) {
	await fill(page, composer, text);
	await page.waitFor(exists("[data-testid=send]:enabled"));
	await page.click("[data-testid=send]");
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
	options: { conversation: boolean; expandedReview?: boolean; screenshotAt: number; pairingCodes: readonly string[] },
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
					const codes = ${JSON.stringify(options.pairingCodes)};
					return !text.includes(location.pathname) && codes.every(code => !text.includes(code)) &&
						![...document.querySelectorAll('input')].some(input => codes.includes(input.value));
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
					pairingCodes: [code],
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

suite("routed attachment Studio in Chromium", () => {
	it("in-process brokers preserve separate read, control, draft and held idle targets", async () => {
		const root = tempRoot("endo-studio-routed-");
		const piCwd = tempRoot("endo-studio-routed-pi-");
		const codexCwd = tempRoot("endo-studio-routed-codex-");
		const piLog = join(piCwd, "wire.log");
		const codexLog = join(codexCwd, "wire.json");
		const pi = await openPiLiveFixture(root, piCwd, Date.now, piLog);
		owned.push(pi.close);
		const codex = await openCodexLiveFixture(root, codexCwd, Date.now, codexLog);
		owned.push(codex.close);
		const registry = new EndoLiveAttachmentRegistryV0({ timeoutMs: 800 });
		const late = Promise.withResolvers<void>();
		owned.push(() => late.resolve());
		let dropReply = false;
		let proposals = 0;
		let interventions = 0;
		let observedRunPin: string | null = null;
		let staleRunRefusal: { hadObservedPin: boolean; status: number } | null = null;
		const p = registry.register({
			attachmentId: "pi.default",
			displayLabel: "Fixture Pi",
			harness: "pi",
			launchId: pi.broker.launchId,
			broker: {
				async handle(request) {
					const path = request.route.join("/");
					const isPrompt = request.method === "POST" && path === "prompt/propose";
					if (isPrompt) proposals += 1;
					const isIntervention = request.method === "POST" && path === "intervention/propose";
					const hadObservedPin = observedRunPin !== null && request.runTarget === observedRunPin;
					if (isIntervention) interventions += 1;
					const reply = await pi.broker.handle(request);
					if (path === "intervention/target" && reply.status === 200)
						observedRunPin = endoWorkbenchRunPinV0(reply.body as EndoWorkbenchRunTargetV0);
					if (isIntervention && (reply.body as { error?: string }).error === "stale-run-target")
						staleRunRefusal = { hadObservedPin, status: reply.status };
					if (isPrompt && dropReply) await late.promise;
					return reply;
				},
			},
			recording: "available",
		});
		const c = registry.register({
			attachmentId: "codex.default",
			displayLabel: "Fixture Codex",
			harness: "codex",
			launchId: codex.broker.launchId,
			broker: codex.broker,
			recording: "available",
		});
		if (!p.ok || !c.ok) throw new Error("Fixture registration failed");
		const server = await serve(root, {
			ui,
			digestKey: LIVE_FIXTURE_KEY,
			liveAttachments: registry,
			readBudget: { duty: 1, burstMs: 1e6 },
		});
		const page = await openDevelop(server.baseUrl);
		const renderErrors: string[] = [];
		browser.onEvent((method, params) => {
			if (method !== "Runtime.consoleAPICalled" || params.type !== "error" || !Array.isArray(params.args)) return;
			for (const arg of params.args as { description?: string; value?: string }[]) {
				const detail = arg.description ?? arg.value ?? "";
				const code =
					/Minified React error #\d+|Maximum update depth exceeded|Cannot read properties of (?:null|undefined) \(reading '[A-Za-z]+'\)|Invalid time value/.exec(
						detail,
					);
				if (code !== null) renderErrors.push(code[0]);
			}
		});
		await page.waitFor(`${exists(rail(p.selector))}?.dataset.state === 'idle' &&
			${exists(rail(c.selector))}?.dataset.state === 'idle'`);
		expect(await page.eval<boolean>(`!${exists(composer)} && !${exists("[data-testid=pair-code]")}`)).toBe(true);
		await control(page, p.selector);
		await pair(page, pi.broker.issuePairingCode({ control: true }).code);
		await hold(page, "Synthetic held text must not leave Pi's old idle generation.");
		await fill(page, composer, "Synthetic draft stays with Pi.");
		await control(page, c.selector);
		expect(await page.eval<boolean>(`Boolean(${exists("[data-testid=pair-code]")})`)).toBe(true);
		await pair(page, codex.broker.issuePairingCode({ control: true }).code);
		expect(await page.text("[data-testid=composer-recipient]")).toContain("Fixture Codex");
		expect(await page.eval<string>(`${exists(composer)}.value`)).toBe("");
		expect(await page.eval<boolean>(`${exists("[data-testid=review-release]")}?.disabled`)).toBe(true);
		await page.click(rail(c.selector));
		await page.waitFor(exists(`${rail(c.selector)}[data-viewed=true]`));
		await page.press("1", 1);
		await page.waitFor(exists(`${rail(p.selector)}[data-viewed=true]`));
		expect(await page.eval<string>(`${exists(controlTarget)}.value`)).toBe(c.selector);
		await control(page, p.selector);
		expect(await page.eval<string>(`${exists(composer)}.value`)).toBe("Synthetic draft stays with Pi.");

		expect(await pi.session.prompt("Synthetic terminal-started Pi run.")).toBe("started");
		await readSession(page);
		await page.waitFor(exists(`${rail(p.selector)}[data-state=running]`));
		await page.click("[data-testid=review-release]");
		const refusal = `[data-kind=outcome][data-source="${p.selector}"]`;
		await page.waitFor(`${exists(refusal)}?.textContent.includes("original idle target is no longer current")`);
		expect(await page.eval<boolean>(`!${exists("[data-testid=review-release]")}`)).toBe(true);
		expect(readFileSync(piLog, "utf8").includes("must not leave Pi")).toBe(false);
		expect(readFileSync(codexLog, "utf8").includes("must not leave Pi")).toBe(false);
		expect(pi.approved).toEqual([]);
		expect(codex.approved).toEqual([]);

		await page.click("[data-testid=follow]:checked");
		await page.click("[data-testid=mode-steer]");
		const staleText = "Synthetic steer must not cross into the successor run.";
		await fill(page, composer, staleText);
		await page.waitFor(exists("[data-testid=send]:enabled"));
		await page.waitFor(exists(`${workbenchRefresh}:enabled`));
		const settled = pi.session.waitForSettled(5_000);
		await pi.session.stop();
		expect(await settled).toBe(true);
		expect(await pi.session.prompt("Synthetic successor Pi run.")).toBe("started");
		const rpcCount = (type: string) =>
			readFileSync(piLog, "utf8")
				.split("\n")
				.filter((line) => line === type).length;
		const codexMutations = () =>
			(JSON.parse(readFileSync(codexLog, "utf8")) as { msg?: { method?: string } }[]).filter((entry) =>
				["turn/start", "turn/steer", "turn/interrupt"].includes(entry.msg?.method ?? ""),
			).length;
		const piSteers = rpcCount("steer");
		const codexBaseline = codexMutations();
		await page.click("[data-testid=send]");
		await page.waitFor(
			`[...document.querySelectorAll(${JSON.stringify(refusal)})].some(
				item => item.textContent.includes("Observed run changed") && item.textContent.includes("This intervention was not sent"))`,
		);
		expect(staleRunRefusal).toEqual({ hadObservedPin: true, status: 409 });
		expect(interventions).toBe(1);
		expect(rpcCount("steer")).toBe(piSteers);
		expect(codexMutations()).toBe(codexBaseline);
		expect(pi.session.runActive).toBe(true);
		expect(await page.eval<string>(`${exists(composer)}.value`)).toBe(staleText);
		await page.click("[data-testid=mode-queue]");
		const beforeQueue = rpcCount("follow_up");
		await sendPrompt(page, "Synthetic queue applies only to the current Pi run.");
		await expect.poll(() => rpcCount("follow_up")).toBe(beforeQueue + 1);
		expect(interventions).toBe(2);
		expect(codexMutations()).toBe(codexBaseline);
		await page.click("[data-testid=mode-prompt]");
		await page.click("[data-testid=follow]:not(:checked)");

		const sibling = await page.eval<{
			state: string;
			selectable: boolean;
			live: boolean;
			panelFailed: boolean;
		}>(`(() => ({
			state: ${exists(rail(c.selector))}?.dataset.state,
			selectable: Boolean(${exists(`${controlTarget} option[value="${c.selector}"]:enabled`)}),
			live: Boolean(${exists(`${rail(p.selector)}[data-viewed=true]`)}),
			panelFailed: document.querySelector("main")?.textContent.includes("This panel could not be displayed."),
		}))()`);
		expect({ ...sibling, renderErrors }).toEqual({
			state: "idle",
			selectable: true,
			live: true,
			panelFailed: false,
			renderErrors: [],
		});
		await control(page, c.selector);
		expect(pi.broker.revokeSessionControl()).toBe(true);
		await control(page, p.selector);
		await page.waitFor(`${exists("[data-testid=authority]")}?.dataset.control === 'off'`);
		await control(page, c.selector);
		await page.waitFor(`${exists("[data-testid=authority]")}?.dataset.control === 'held'`);
		c.deregister("unavailable");
		await page.waitFor(exists(`${rail(c.selector)}[data-state=unavailable]`));
		expect(await page.eval<string>(`${exists(controlTarget)}.value`)).toBe("");
		expect(await page.eval<boolean>(`Boolean(${exists(`${rail(p.selector)}[data-state=running]`)})`)).toBe(true);
		await page.waitFor(`${exists(".live-scroll")}?.textContent.includes("Synthetic terminal-started Pi run.")`);
		expect(page.seen.requests.every((url) => new URL(url).origin === server.origin)).toBe(true);
		await pi.session.stop();

		const replacementCwd = tempRoot("endo-studio-routed-replacement-");
		const replacement = await openCodexLiveFixture(
			tempRoot("endo-studio-other-root-"),
			replacementCwd,
			Date.now,
			join(replacementCwd, "wire.json"),
		);
		owned.push(replacement.close);
		const next = registry.register({
			attachmentId: "codex.default",
			displayLabel: "Fixture Codex",
			harness: "codex",
			launchId: replacement.broker.launchId,
			broker: replacement.broker,
			recording: "unavailable",
		});
		if (!next.ok) throw new Error("Replacement fixture registration failed");
		await page.waitFor(exists(`${rail(next.selector)}[data-state=idle]`));
		await page.click(rail(next.selector));
		expect(await page.eval<string>(`${exists(controlTarget)}.value`)).toBe("");
		await control(page, next.selector);
		expect(await page.eval<boolean>(`Boolean(${exists("[data-testid=pair-code]")})`)).toBe(true);
		await page.click(rail(p.selector));
		await control(page, p.selector);
		await pair(page, pi.broker.issuePairingCode({ control: true }).code);
		await page.waitFor(`${exists("[data-testid=authority]")}?.dataset.control === 'held'`);
		dropReply = true;
		const before = proposals;
		await sendPrompt(page, "Synthetic prompt with a lost response.");
		await page.waitFor(`${exists(refusal)}?.textContent.includes("Request outcome unknown")`);
		expect(proposals).toBe(before + 1);
		expect(pi.session.runActive).toBe(true);
		expect(await page.eval<boolean>(`Boolean(${exists(`${rail(next.selector)}[data-state=idle]`)})`)).toBe(true);
		late.resolve();
		await readSession(page);
		await page.waitFor(`${exists(".live-scroll")}?.textContent.includes("Synthetic prompt with a lost response.")`);
		expect(proposals).toBe(before + 1);
		await pi.session.stop();
	}, 60_000);
});

const cli = fileURLToPath(new URL("../cli/index.ts", import.meta.url));
const fakeCodex = fileURLToPath(new URL("./fixtures/fake-codex-app-server.mjs", import.meta.url));
const quote = (text: string) => `'${text.replaceAll("'", "'\\''")}'`;

function ownedCli(argv: readonly string[], env: NodeJS.ProcessEnv, tty: boolean) {
	const command = [process.execPath, cli, ...argv];
	const child = tty
		? spawn(
				"script",
				[
					"-qefc",
					`stty cols 250; printf 'FIXTURE_PID=%s\\n' "$$"; exec ${command.map(quote).join(" ")}`,
					"/dev/null",
				],
				{ env },
			)
		: spawn(process.execPath, [cli, ...argv], { env });
	let pid = tty ? undefined : child.pid;
	let text = "";
	let cursor = 0;
	const collect = (chunk: Buffer) => {
		text += chunk.toString("utf8").replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "");
		if (tty && pid === undefined) {
			const match = /FIXTURE_PID=(\d+)/.exec(text);
			if (match !== null) pid = Number(match[1]);
		}
	};
	child.stdout.on("data", collect);
	child.stderr.on("data", collect);
	const exited = new Promise<number | null>((resolve, reject) => {
		child.once("close", resolve);
		child.once("error", reject);
	});
	void exited.catch(() => {});
	const stop = async (signal: NodeJS.Signals = "SIGTERM") => {
		if (child.exitCode !== null || child.signalCode !== null) return exited;
		const kill = (how: NodeJS.Signals) => {
			try {
				if (pid === undefined) child.kill(how);
				else process.kill(pid, how);
			} catch (error) {
				if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
			}
		};
		kill(signal);
		const deadline = setTimeout(() => {
			if (child.exitCode !== null || child.signalCode !== null) return;
			kill("SIGKILL");
			child.kill("SIGKILL");
		}, 7000).unref();
		try {
			return await exited;
		} finally {
			clearTimeout(deadline);
		}
	};
	owned.push(async () => {
		await stop();
	});
	return {
		pid: () => pid,
		stop,
		type: (line: string) => {
			child.stdin.write(`${line}\r`);
		},
		wait: async (pattern: RegExp) => {
			const until = performance.now() + 15_000;
			while (performance.now() < until && child.exitCode === null && child.signalCode === null) {
				const match = pattern.exec(text.slice(cursor));
				if (match !== null) {
					cursor += match.index + match[0].length;
					return match;
				}
				await new Promise<void>((resolve) => setTimeout(resolve, 25));
			}
			throw new Error(`Owned CLI did not reach ${pattern.source} (exit ${child.exitCode})`);
		},
	};
}

suite("Studio over independently joined CLI processes", () => {
	it("joins real fixture processes, retains pairing per attachment, and captures the five mission states", async () => {
		await ensureCheckoutStudioUiDir();
		const parent = tempRoot("endo-studio-joined-");
		const root = join(parent, "store");
		const home = join(parent, "home");
		const piCwd = join(parent, "pi");
		const codexCwd = join(parent, "codex");
		const directory = join(parent, "join");
		for (const path of [home, piCwd, codexCwd]) mkdirSync(path, { mode: 0o700 });
		initEndoEventStoreV0(root);
		const install = installFakePi("1.0.0");
		owned.push(install.remove);
		const env = { PATH: process.env.PATH, HOME: home, ENDO_DIGEST_KEY_FILE: join(home, "digest-key") };
		const seed = spawnSync(
			process.execPath,
			[cli, "harness", "study", "--root", root, "--pi", install.bin, "--cwd", piCwd, "--authorize-live-study"],
			{ env, stdio: "ignore", timeout: 20_000 },
		);
		expect(seed.status, "synthetic Pi study succeeds").toBe(0);
		install.setScenario("hold-run-until-steer");
		const studio = ownedCli(["studio", "--root", root, "--join", directory], env, false);
		const base = (
			await studio.wait(
				/Endophasia Studio \(joined attachments, loopback only\): (http:\/\/127\.0\.0\.1:\d+\/[A-Za-z0-9_-]+)\//,
			)
		)[1]!;
		const pi = ownedCli(
			["develop", "--root", root, "--cwd", piCwd, "--pi", install.bin, "--join", directory],
			env,
			true,
		);
		const codexLog = join(parent, "codex-wire.json");
		const codex = ownedCli(
			[
				"develop",
				"--harness",
				"codex",
				"--mode",
				"strict",
				"--root",
				root,
				"--cwd",
				codexCwd,
				"--executable",
				fakeCodex,
				"--join",
				directory,
			],
			{
				...env,
				FAKE_CODEX_SCENARIO: "native-approval-cmd,replace-turn-after-approval",
				FAKE_CODEX_LOG_FILE: codexLog,
			},
			true,
		);
		const code = /pairing code ([A-Z0-9]{4}-[A-Z0-9]{4})/;
		const [pCode, unused] = await Promise.all([pi.wait(code), codex.wait(code)]);
		codex.type("control");
		const cCode = await codex.wait(code);
		const pids = [studio.pid(), pi.pid(), codex.pid()];
		expect(pids.every((pid) => typeof pid === "number" && pid !== process.pid)).toBe(true);
		expect(new Set(pids).size).toBe(3);

		const page = await openDevelop(base);
		const discovery = async () => (await (await fetch(`${base}/api/v0/attachments`)).json()) as EndoLiveAttachmentsV0;
		const directoryRows = (await discovery()).attachments;
		const p = directoryRows.find((row) => row.harness === "pi")!.selector;
		const c = directoryRows.find((row) => row.harness === "codex")!.selector;
		await page.waitFor(exists(`${rail(p)}[data-state=idle]`));
		await page.waitFor(exists(`${rail(c)}[data-state=idle]`));
		await page.click(rail(p));
		await control(page, p);
		await pair(page, pCode[1]!);
		await fill(page, composer, "This synthetic draft is memory only.");
		await openDevelop(base, page);
		expect(await page.eval<string>(`${exists(controlTarget)}.value`)).toBe("");
		await control(page, p);
		await page.waitFor(exists(composer));
		expect(await page.eval<string>(`${exists(composer)}.value`)).toBe("");
		await page.waitFor(`${exists("[data-testid=authority]")}?.dataset.control === 'held'`);
		expect(await page.text("[data-testid=authority-mode]")).toContain("Everyday");
		await hold(page, "Hold this synthetic Pi prompt on Pi.");
		await page.click(rail(p));
		await control(page, c);
		await pair(page, cCode[1]!);
		expect(await page.text("[data-testid=authority-mode]")).toContain("Strict");

		const rows: CaptureRow[] = [];
		const capture = async (scene: string, screenshotAt: number, expandedReview = false) => {
			rows.push(
				...(await captureMatrix(page, scene, {
					conversation: true,
					screenshotAt,
					expandedReview,
					pairingCodes: [pCode[1]!, unused[1]!, cCode[1]!],
				})),
			);
		};
		expect(await page.text("[data-testid=composer-recipient]")).toContain("codex.default");
		expect(await page.text("[data-testid=rail-binding]")).toContain(
			"Reading pi.default · controls act on codex.default",
		);
		await page.click("[data-testid=review-dock-head]");
		await capture("02-view-pi-control-codex", 3);

		await sendPrompt(page, "Run a synthetic Codex check.");
		codex.type((await codex.wait(/(APPROVE PROMPT [a-f0-9]{6})/))[1]!);
		await codex.wait(/native-approval>/);
		await page.waitFor(exists(`${rail(c)}[data-state=terminal-approval]`));
		await page.click("[data-testid=review-dock-head]");
		await page.waitFor(exists(`[data-kind=native][data-source="${c}"]`));
		expect(await page.eval<boolean>(`Boolean(${exists(`[data-kind=staged][data-source="${p}"]`)})`)).toBe(true);
		expect(
			await page.eval<number>(
				`${exists(`[data-kind=native][data-source="${c}"]`)}.querySelectorAll('button').length`,
			),
		).toBe(0);
		expect(await page.eval<boolean>(`${exists("[data-testid=review-release]")}?.disabled`)).toBe(true);
		await capture("03-held-pi-native-codex", 0, true);

		codex.type("ALLOW ONCE");
		await page.waitFor(exists(`${rail(c)}[data-state=running]`));
		await control(page, p);
		await sendPrompt(page, "Start the synthetic Pi run.");
		await page.waitFor(exists(`${rail(p)}[data-state=running]`));
		expect((await discovery()).attachments.map((row) => row.lifecycle)).toEqual(["working", "working"]);
		await page.click("[data-testid=review-dock-head]");
		await capture("01-two-active", 1);

		await control(page, c);
		await page.click("[data-testid=mode-queue]");
		await fill(page, composer, "Synthetic queue must stay unavailable for Codex.");
		expect(await page.text("[data-testid=composer-hint]")).toContain("no Pi-equivalent follow-up queue");
		expect(await page.eval<boolean>("document.querySelector('[data-testid=send]').disabled")).toBe(true);
		await fill(page, composer, "");
		await page.click("[data-testid=mode-prompt]");
		await page.waitFor(exists("[data-testid=stop]:enabled"));
		const requested = await page.eval<string>(`${exists("[data-testid=stop]")}.dataset.turn`);
		await page.eval(`(() => {
			const button = ${exists("[data-testid=stop]")};
			button.click();
			button.click();
		})()`);
		await page.waitFor(exists(`${rail(c)}[data-state=interrupted]`));
		expect(await page.eval<boolean>(`Boolean(${exists(`${rail(p)}[data-state=running]`)})`)).toBe(true);
		const wire = JSON.parse(readFileSync(codexLog, "utf8")) as {
			msg?: { method?: string; params?: { turnId?: string } };
		}[];
		expect(JSON.stringify(wire)).toContain("Run a synthetic Codex check.");
		expect(JSON.stringify(wire)).not.toContain("Start the synthetic Pi run.");
		expect(await page.text(".live-scroll")).toContain("Start the synthetic Pi run.");
		expect(await page.text(".live-scroll")).not.toContain("Run a synthetic Codex check.");
		expect(
			wire.filter((event) => event.msg?.method === "turn/interrupt").map((event) => event.msg?.params?.turnId),
		).toEqual([requested]);
		await control(page, p);
		await page.click("[data-testid=mode-steer]");
		await sendPrompt(page, "Synthetic Pi progress after Codex Stop.");
		await page.waitFor(`${exists(".live-scroll")}.textContent.includes("Synthetic Pi progress after Codex Stop.")`);
		await page.click("[data-testid=mode-prompt]");
		await page.waitFor(exists(`${rail(p)}[data-state=idle]`));
		await page.click("[data-testid=review-dock-head]");
		await page.waitFor(exists(`[data-kind=receipt][data-source="${c}"]`));
		await capture("05-exact-stop-sibling-progress", 5, true);

		await codex.stop("SIGKILL");
		await page.waitFor(exists(`${rail(c)}[data-state=unavailable]`));
		expect(await page.eval<boolean>(`Boolean(${exists(`${rail(p)}[data-state=idle]`)})`)).toBe(true);
		expect(await page.text(".live-scroll")).toContain("Synthetic Pi progress after Codex Stop.");
		await page.click("[data-testid=review-dock-head]");
		await capture("04-unavailable-healthy-sibling", 6);

		await page.waitFor(exists(recording));
		await page.click(recording);
		await page.waitFor(exists(`${recording}[data-viewed=true]`));
		expect(await page.eval<boolean>(`!${exists(composer)} && !${exists("[data-testid=stop]")}`)).toBe(true);
		expect(await page.eval<string>(`${exists("[data-testid=attachment-rail]")}.dataset.controlsOn`)).toBe(p);
		const isScopedRead = (url: string) => /\/api\/v0\/attachments(?:\/|$)/.test(new URL(url).pathname);
		const discoveryCount = () =>
			page.seen.requests.filter((url) => new URL(url).pathname.endsWith("/api/v0/attachments")).length;
		const still = async () => {
			await page.settled();
			const before = page.seen.requests.filter(isScopedRead).length;
			await page.eval("new Promise(resolve => setTimeout(resolve, 3300))");
			expect(page.seen.requests.filter(isScopedRead)).toHaveLength(before);
		};
		await still();
		const beforeLive = discoveryCount();
		await page.click(rail(p));
		await page.waitFor(exists(`${rail(p)}[data-viewed=true]`));
		await expect.poll(discoveryCount).toBeGreaterThan(beforeLive);
		await page.click("button[data-workspace=observe]");
		await page.waitFor(`!${exists("[data-testid=develop]")}`);
		await still();
		expect(page.seen.requests.every((url) => new URL(url).origin === new URL(base).origin)).toBe(true);
		expect(rows).toHaveLength(35);
		if (output)
			writeFileSync(
				join(output, "joined-layout.json"),
				`${JSON.stringify(
					{
						source: "separate Studio, Pi and Codex CLI processes with synthetic harnesses",
						uiManifestSha256,
						rows,
					},
					null,
					2,
				)}\n`,
			);
		expect(await studio.stop()).toBe(0);
		await pi.wait(/detached from Studio; browser pairing ended/);
		expect(existsSync(directory)).toBe(false);
		expect(await loopbackPortIsFreeV0(Number(new URL(base).port))).toBe(true);
		expect(await pi.stop()).toBe(0);
	}, 120_000);
});
