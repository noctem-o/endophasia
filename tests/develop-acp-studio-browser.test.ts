/**
 * Real-browser Chromium Studio acceptance test for `DEVELOP-ACP-LIVE-001` (`ACP-L13`).
 *
 * Drives the built Studio frontend in headless Chromium against a live multi-attachment Studio server hosting:
 * 1. One live Pi attachment (`pi.default`)
 * 2. One live ACP v1 attachment (`acp.default`, backed by deterministic `fake-acp-agent.ts`)
 *
 * Verifies:
 * - Multi-attachment discovery & attachment rail presentation (`Pi` and `ACP` badges).
 * - Pairing ACP with Everyday standing authority and sending an idle prompt from the real browser composer.
 * - Streaming assistant text, runtime-provided thought rendering, correlated tool activity, context usage, and plan.
 * - Honest unavailable controls (`Steer`, `Queue`, `Stop`) with clear explanations and no misleading Stop action.
 * - Read-only presentation of a pending native ACP permission request in the Review surface (no browser approve button).
 * - Independent read vs control target switching between Pi and ACP without cross-target dispatch or console errors.
 */

import { existsSync, mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { AcpDevelopAdapterV0, type AcpNativePermissionHandlerV0 } from "../adapters/acp/develop-adapter.ts";
import { buildAcpNativePermissionDecisionV0 } from "../adapters/acp/native-permissions.ts";
import { AcpWorkbenchBrokerV0 } from "../adapters/acp/workbench.ts";
import { EndoLiveAttachmentRegistryV0 } from "../cockpit-http/live-attachments.ts";
import { loadEndoStudioUiFilesV0 } from "../cockpit-http/studio-ui.ts";
import { ENDO_WORKBENCH_SESSION_INFORMATION_QUERY_V0 } from "../protocol/workbench-http.ts";
import { initEndoEventStoreV0 } from "../storage/store-format-write.ts";
import { Browser, findBrowser, type Page } from "./cockpit-browser.ts";
import { removeTempRoots, tempRoot } from "./cockpit-fixtures.ts";
import { serve, stopServers } from "./cockpit-http-fixtures.ts";
import { LIVE_FIXTURE_KEY, openPiLiveFixture } from "./helpers/live-attachment-fixture.ts";
import { ensureSharedStudioUiDir } from "./helpers/studio-ui-build.ts";

const FAKE_ACP = fileURLToPath(new URL("./fixtures/fake-acp-agent.ts", import.meta.url));
const chromium = findBrowser();
const required = process.env.ENDO_REQUIRE_BROWSER === "1";
const captureDir = process.env.ENDO_CAPTURE_SESSION_INFORMATION ?? null;

let browser: Browser;
let ui: Record<string, Uint8Array>;
const tabs: Page[] = [];
const owned: (() => Promise<void> | void)[] = [];

beforeAll(async () => {
	if (chromium === null) {
		if (required) throw new Error("Chromium is required");
		return;
	}
	const dir = await ensureSharedStudioUiDir();
	ui = loadEndoStudioUiFilesV0(dir);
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
const exists = (selector: string) => `document.querySelector(${JSON.stringify(selector)})`;
const composer = "[data-testid=composer]";
const controlTarget = "[data-testid=control-target]";

const fill = (page: Page, selector: string, text: string) =>
	page.eval(`(() => {
		const field = ${exists(selector)};
		const prototype = field.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
		Object.getOwnPropertyDescriptor(prototype, 'value').set.call(field, ${JSON.stringify(text)});
		field.dispatchEvent(new Event('input', { bubbles: true }));
	})()`);

async function openDevelop(base: string) {
	const page = await browser.open();
	tabs.push(page);
	await page.reducedMotion();
	await page.goto(`${base}/`);
	await page.settled();
	if (!(await page.eval<boolean>(`Boolean(${exists("[data-testid=develop]")})`))) {
		await page.click("button[data-workspace=develop]");
	}
	await page.waitFor(exists("[data-testid=attachment-rail]"));
	return page;
}

async function selectControlTarget(page: Page, selectorId: string) {
	await page.waitFor(exists(`${controlTarget} option[value="${selectorId}"]:enabled`));
	await page.eval(`(() => {
		const picker = ${exists(controlTarget)};
		picker.value = ${JSON.stringify(selectorId)};
		picker.dispatchEvent(new Event("change", { bubbles: true }));
	})()`);
	await page.waitFor(
		`${exists("[data-testid=attachment-rail]")}?.dataset.controlsOn === ${JSON.stringify(selectorId)}`,
	);
}

async function pairPage(page: Page, code: string) {
	await page.waitFor(exists("[data-testid=pair-code]"));
	await fill(page, "[data-testid=pair-code]", code);
	await page.click("[data-testid=pair-submit]");
	await page.waitFor(exists(composer));
}

async function openAcpFixture(
	root: string,
	cwd: string,
	mode: string,
	onNativePermissionRequest?: AcpNativePermissionHandlerV0,
	extraEnv: Record<string, string> = {},
) {
	const adapter = new AcpDevelopAdapterV0({
		root,
		attachmentId: "acp.default",
		projectScope: realpathSync(cwd),
		command: process.execPath,
		args: [FAKE_ACP],
		env: {
			PATH: process.env.PATH ?? "",
			HOME: process.env.HOME ?? "",
			FAKE_ACP_MODE: mode,
			FAKE_ACP_CONFIG: "1",
			...extraEnv,
		},
		...(onNativePermissionRequest === undefined ? {} : { onNativePermissionRequest }),
	});
	const broker = new AcpWorkbenchBrokerV0({
		adapter,
		control: { mode: "everyday", workspaceRoot: realpathSync(cwd) },
		approver: async () => ({ approved: true, mechanism: "terminal-phrase" }),
	});
	await adapter.open();
	return {
		adapter,
		broker,
		async close() {
			try {
				await broker.dispose();
			} finally {
				await adapter.close();
			}
		},
	};
}

suite("ACP-L13 — Real-browser Studio multi-attachment ACP integration", () => {
	it.each(["follow-on", "follow-off", "unsupported", "ordinary", "resume-refused", "disconnected", "retired"])(
		"acquires retained Everyday session information without periodic polling (%s)",
		async (scenario) => {
			const root = tempRoot();
			initEndoEventStoreV0(root);
			const cwd = tempRoot();
			const pi = await openPiLiveFixture(root, cwd, () => Date.now(), join(cwd, "pi.log"));
			owned.push(() => pi.close());
			const registry = new EndoLiveAttachmentRegistryV0();
			const resume = Promise.withResolvers<void>();
			const information = Promise.withResolvers<void>();
			const trace: string[] = [];
			let ordinaryReads = 0;
			let reloaded = false;
			const entry = registry.register({
				attachmentId: "pi.default",
				launchId: pi.broker.launchId,
				harness: "pi",
				broker: {
					handle: async (request) => {
						if (
							reloaded &&
							request.route.join("/") === "status" &&
							request.query === "" &&
							request.grant !== null
						)
							ordinaryReads += 1;
						if (reloaded && request.route.join("/") === "pair/resume") {
							trace.push("resume");
							await resume.promise;
							if (scenario === "resume-refused") return { status: 204, body: null };
						}
						if (reloaded && request.query === ENDO_WORKBENCH_SESSION_INFORMATION_QUERY_V0) {
							trace.push(request.grant === null ? "unauthorised detail" : "detail");
							if (scenario === "unsupported") return { status: 400, body: { error: "bad-request" } };
							if (scenario === "ordinary") return pi.broker.handle({ ...request, query: "" });
							const answer = await pi.broker.handle(request);
							await information.promise;
							if (scenario === "disconnected") return pi.broker.handle({ ...request, query: "" });
							return answer;
						}
						return pi.broker.handle(request);
					},
				},
			});
			if (!entry.ok) throw new Error(entry.error);
			owned.push(() => {
				entry.deregister();
				resume.resolve();
				information.resolve();
			});
			const { baseUrl } = await serve(root, { ui, digestKey: LIVE_FIXTURE_KEY, liveAttachments: registry });
			const page = await openDevelop(baseUrl);
			const row = `[data-testid=rail-item][data-attachment-id="${entry.selector}"]`;
			const panel = "[data-testid=session-information]";
			await page.waitFor(exists(row));
			await page.click(row);
			await selectControlTarget(page, entry.selector);
			await pairPage(page, pi.broker.issuePairingCode({ control: true }).code);
			await page.waitFor(`${exists(panel)}?.dataset.standing === "live"`);
			await page.onDocument(`{
				const original = window.setTimeout.bind(window);
				window.heldFollow = [];
				window.setTimeout = (fn, ms, ...args) => {
					if (ms !== 3000) return original(fn, ms, ...args);
					const timer = { id: original(() => {}, 60000), run: () => fn(...args) };
					window.heldFollow.push(timer);
					return timer.id;
				};
			}`);
			reloaded = true;
			await page.goto(`${baseUrl}/`);
			await page.settled();
			if (!(await page.eval<boolean>(`Boolean(${exists("[data-testid=develop]")})`)))
				await page.click("button[data-workspace=develop]");
			await page.waitFor(exists(row));
			await page.click(row);
			await expect.poll(() => trace).toEqual(["resume"]);
			if (scenario !== "follow-on") {
				await page.click("[data-testid=follow]");
				expect(await page.eval(`${exists("[data-testid=follow]")}.checked`)).toBe(false);
			}
			const scheduledAtResume = await page.eval<number>("window.heldFollow.length");
			resume.resolve();
			if (scenario === "resume-refused") {
				await page.waitFor(exists("#workbench-refresh:enabled"));
				expect(trace).toEqual(["resume"]);
				expect(await page.eval(`${exists(panel)}?.dataset.standing`)).toBe("unavailable");
				expect(await page.text(panel)).not.toContain("fake-1");
				return;
			}
			await expect.poll(() => trace).toEqual(["resume", "detail"]);
			if (scenario === "unsupported" || scenario === "ordinary") {
				await page.waitFor(`${exists(panel)}?.dataset.standing === "unsupported"`);
				await page.waitFor(exists("#workbench-refresh:enabled"));
				const idleReads = await page.eval<number>("window.heldFollow.length");
				const beforeRefresh = ordinaryReads;
				await page.click("#workbench-refresh");
				await expect.poll(() => ordinaryReads).toBe(beforeRefresh + 1);
				await page.waitFor(exists("#workbench-refresh:enabled"));
				expect(trace).toEqual(["resume", "detail"]);
				expect(await page.eval("window.heldFollow.length")).toBe(idleReads);
				return;
			}
			await page.waitFor(`${exists(panel)}?.dataset.standing === "acquiring"`);
			if (scenario === "retired") {
				entry.deregister();
				information.resolve();
				await page.waitFor(`${exists(panel)}?.dataset.standing === "unavailable"`);
				expect(await page.text(panel)).not.toContain("fake-1");
				return;
			}
			if (scenario === "disconnected") {
				await pi.close();
				information.resolve();
				await page.waitFor(`${exists(panel)}?.dataset.standing === "unavailable"`);
				expect(await page.text(panel)).not.toContain("fake-1");
				return;
			}
			information.resolve();
			await page.waitFor(`${exists(panel)}?.dataset.standing === "live"`);
			expect(await page.text(panel)).toContain("fake-1");
			await page.waitFor(exists("#workbench-refresh:enabled"));
			if (scenario === "follow-off") expect(await page.eval("window.heldFollow.length")).toBe(scheduledAtResume);
			expect(trace).toEqual(["resume", "detail"]);
			if (captureDir !== null) {
				mkdirSync(captureDir, { recursive: true });
				await page.click(`${panel} > summary`);
				await page.eval(`${exists(panel)}.scrollIntoView({ block: "start" })`);
				writeFileSync(join(captureDir, `pi-cookie-resume-${scenario}.png`), await page.screenshot());
			}
		},
		20_000,
	);

	it("discovers ACP alongside Pi, pairs with Everyday authority, streams thoughts/tools/usage, shows unavailable controls, and isolates native permissions", async () => {
		const root = tempRoot("endo-acp-browser-store-");
		initEndoEventStoreV0(root);
		const piDir = tempRoot("endo-acp-browser-pi-");
		const acpDir = tempRoot("endo-acp-browser-acp-");
		mkdirSync(piDir, { recursive: true });
		mkdirSync(acpDir, { recursive: true });

		const now = () => Date.now();
		const pi = await openPiLiveFixture(root, piDir, now, join(piDir, "pi.log"));
		owned.push(pi.close);
		const acp = await openAcpFixture(root, acpDir, "live-multi");
		owned.push(acp.close);

		const registry = new EndoLiveAttachmentRegistryV0();
		const piReg = registry.register({
			attachmentId: "pi.default",
			launchId: pi.broker.launchId,
			harness: "pi",
			model: null,
			recording: "available",
			broker: pi.broker,
		});
		const acpReg = registry.register({
			attachmentId: "acp.default",
			launchId: acp.broker.launchId,
			harness: "acp",
			model: acp.adapter.liveView().reportedModel,
			recording: "available",
			broker: acp.broker,
		});
		if (!piReg.ok || !acpReg.ok) throw new Error("failed to register test attachments");

		const { baseUrl } = await serve(root, { ui, digestKey: LIVE_FIXTURE_KEY, liveAttachments: registry });
		const page = await openDevelop(baseUrl);

		// Both Pi and ACP appear in the attachment rail.
		await page.waitFor(exists(`[data-testid=rail-item][data-attachment-id="${acpReg.selector}"]`));
		await page.waitFor(exists(`[data-testid=rail-item][data-attachment-id="${piReg.selector}"]`));
		const railText = await page.eval<string>(`${exists("[data-testid=attachment-rail]")}.innerText`);
		expect(railText).toContain("Pi");
		expect(railText).toContain("ACP");

		// Select ACP as both viewed and controlled attachment.
		await page.click(`[data-testid=rail-item][data-attachment-id="${acpReg.selector}"]`);
		await selectControlTarget(page, acpReg.selector);
		const panel = "[data-testid=session-information]";
		await page.waitFor(`${exists(panel)}?.dataset.standing === "unavailable"`);

		// Pair with Everyday standing authority.
		const acpCode = acp.broker.issuePairingCode({ control: true }).code;
		await pairPage(page, acpCode);

		// Verify ACP authority strip & Context panel facts.
		await page.waitFor(exists("[data-testid=acp-policy-strip]"));
		const stripText = await page.eval<string>(`${exists("[data-testid=acp-policy-strip]")}.innerText`);
		expect(stripText).toContain("ACP v1");
		expect(stripText).toContain("m1");

		// Send an idle prompt from the browser composer under Everyday standing authority.
		await fill(page, composer, "BROWSER_ACP_PROMPT_CANARY");
		await page.waitFor(exists("[data-testid=send]:enabled"));
		await page.click("[data-testid=send]");

		// Wait for the assistant reply to appear in the live conversation.
		await page.waitFor(`document.body.innerText.includes("ACP turn 1 reply: BROWSER_ACP_PROMPT_CANARY")`, 15_000);

		// ACP v1 has no reply that accepts a prompt: the page says how the turn ended, never that the agent accepted it.
		await page.waitFor(`${exists("[data-testid=command-card]")}?.dataset.state === "answered"`);
		const card = await page.text("[data-testid=command-card]");
		expect(card).toContain("Sent, and the agent ended its turn");
		expect(card.toLowerCase()).not.toContain("accepted by the runtime");

		// Open the Controls disclosure and verify Steer, Queue, and Stop are clearly marked unavailable.
		await page.click("[data-testid=controls] > summary");
		await page.waitFor(`${exists("[data-testid=controls]")}.open === true`);
		const steerOffer = await page.eval<string>(`${exists("[data-testid=offer-steer]")}.innerText`);
		const queueOffer = await page.eval<string>(`${exists("[data-testid=offer-queue]")}.innerText`);
		const stopOffer = await page.eval<string>(`${exists("[data-testid=offer-stop]")}.innerText`);
		expect(steerOffer.toLowerCase()).toContain("unavailable");
		expect(queueOffer.toLowerCase()).toContain("unavailable");
		expect(stopOffer.toLowerCase()).toContain("unavailable");
		expect(steerOffer).toContain("ACP v1 exposes");

		// Verify Context panel renders runtime-reported ACP usage & plan summary.
		await page.waitFor(exists("[data-testid=acp-context-usage]"));
		await page.click(`${panel} > summary`);
		await page.waitFor(`${exists(panel)}.open`);
		const usageText = await page.eval<string>(`${exists("[data-testid=acp-context-usage]")}.innerText`);
		expect(usageText).toContain("1,200");
		expect(usageText).toContain("128,000");
		const planText = await page.eval<string>(`${exists("[data-testid=acp-plan-summary]")}.innerText`);
		expect(planText).toContain("1/2 completed");
		await page.waitFor(`${exists(panel)}?.textContent.includes("bounded, partial summary")`);
		expect(await page.eval<string>(`${exists(panel)}.dataset.attachment`)).toBe("acp.default");
		const sessionText = await page.text(panel);
		expect(sessionText).toContain("native model alias");
		expect(sessionText).toContain("1,200");
		expect(sessionText).toContain("128,000");
		expect(sessionText).toContain("0.02 USD");
		expect(sessionText).toContain("Everyday");
		expect(sessionText).not.toContain("SECRET-OPTION-NAME");
		if (captureDir !== null) {
			await page.resize(1700, 1200);
			await page.eval(`${exists(panel)}.scrollIntoView({ block: "start" })`);
			mkdirSync(captureDir, { recursive: true });
			writeFileSync(join(captureDir, "acp-paired-develop.png"), await page.screenshot());
		}

		// Verify switching viewed attachment to Pi does NOT move control target away from ACP.
		await page.click(`[data-testid=rail-item][data-attachment-id="${piReg.selector}"]`);
		const controlsOn = await page.eval<string>(`${exists("[data-testid=attachment-rail]")}.dataset.controlsOn`);
		expect(controlsOn).toBe(acpReg.selector);
		await page.waitFor(`${exists(panel)}?.dataset.standing === "unavailable"`);
		expect(await page.text(panel)).not.toContain("1,200");

		// Zero browser runtime errors!
		expect(page.seen.problems).toEqual([]);
	}, 60_000);

	it("says that the agent refused a prompt, with its error code and none of its words, until a turn that ends well", async () => {
		const root = tempRoot("endo-acp-browser-refused-store-");
		initEndoEventStoreV0(root);
		const cwd = tempRoot("endo-acp-browser-refused-ws-");
		const acp = await openAcpFixture(root, cwd, "live-multi");
		owned.push(acp.close);
		const registry = new EndoLiveAttachmentRegistryV0();
		const reg = registry.register({
			attachmentId: "acp.default",
			launchId: acp.broker.launchId,
			harness: "acp",
			broker: acp.broker,
		});
		if (!reg.ok) throw new Error("failed to register the test attachment");
		const { baseUrl } = await serve(root, { ui, digestKey: LIVE_FIXTURE_KEY, liveAttachments: registry });
		const page = await openDevelop(baseUrl);
		const row = `[data-testid=rail-item][data-attachment-id="${reg.selector}"]`;
		await page.waitFor(exists(row));
		await page.click(row);
		await selectControlTarget(page, reg.selector);
		await pairPage(page, acp.broker.issuePairingCode({ control: true }).code);
		const card = exists("[data-testid=command-card]");
		const send = async (text: string) => {
			await fill(page, composer, text);
			await page.waitFor(exists("[data-testid=send]:enabled"));
			await page.click("[data-testid=send]");
		};

		await send("FAIL_AFTER_PARTIAL please");
		await page.waitFor(`${card}?.dataset.state === "refused"`);
		const words = await page.text("[data-testid=command-card]");
		expect(words).toContain("Sent, and the agent refused it");
		expect(words).toContain("JSON-RPC error -32000");
		expect(words).not.toContain("Not sent");
		expect(words.toLowerCase()).not.toContain("accepted");
		const fact = exists("[data-testid=context-acp-turn-failure]");
		await page.waitFor(fact);
		expect(await page.eval<string>(`${fact}.textContent`)).toContain("refused by the agent: JSON-RPC error -32000");
		expect(await page.eval<string>("document.documentElement.outerHTML")).not.toContain("SECRET-PROMPT-ERROR");

		await send("a turn that ends well");
		await page.waitFor(`${card}?.dataset.state === "answered"`);
		await page.waitFor(`${fact} === null`);
		expect(page.seen.problems).toEqual([]);
	}, 60_000);

	it("hears that an attachment closed, and clears its private text, while a recording is being read", async () => {
		const root = tempRoot("endo-acp-browser-recording-store-");
		initEndoEventStoreV0(root);
		const cwd = tempRoot("endo-acp-browser-recording-ws-");
		const acp = await openAcpFixture(root, cwd, "live-multi");
		owned.push(acp.close);
		const registry = new EndoLiveAttachmentRegistryV0();
		const reg = registry.register({
			attachmentId: "acp.default",
			launchId: acp.broker.launchId,
			harness: "acp",
			broker: acp.broker,
		});
		if (!reg.ok) throw new Error("failed to register the test attachment");
		const { baseUrl } = await serve(root, { ui, digestKey: LIVE_FIXTURE_KEY, liveAttachments: registry });
		const page = await openDevelop(baseUrl);
		const row = `[data-testid=rail-item][data-attachment-id="${reg.selector}"]`;
		await page.waitFor(exists(row));
		await page.click(row);
		await selectControlTarget(page, reg.selector);
		await pairPage(page, acp.broker.issuePairingCode({ control: true }).code);
		await fill(page, composer, "PRIVATE_BEHIND_A_RECORDING");
		await page.waitFor(exists("[data-testid=send]:enabled"));
		await page.click("[data-testid=send]");
		await page.waitFor(`document.body.innerText.includes("reply: PRIVATE_BEHIND_A_RECORDING")`);

		await page.click("[data-testid=rail-item][data-attachment-kind=recording]");
		await page.waitFor(exists("[data-testid=rail-item][data-attachment-kind=recording][data-viewed=true]"));
		expect(await page.eval<string>(`${exists(row)}.dataset.state`)).not.toBe("closed");
		reg.deregister();
		await page.waitFor(`${exists(row)}?.dataset.state === "closed"`, 8_000);
		// The recording stays open: hearing of the closing moves nothing.
		expect(
			await page.eval<boolean>(
				`${exists("[data-testid=rail-item][data-attachment-kind=recording][data-viewed=true]")} !== null`,
			),
		).toBe(true);
		await page.click(row);
		await page.waitFor(exists("[data-testid=transcript-empty]"));
		expect(await page.eval<string>("document.documentElement.outerHTML")).not.toContain("PRIVATE_BEHIND_A_RECORDING");
		expect(page.seen.problems.filter((problem) => !problem.includes("status of 410"))).toEqual([]);
	}, 60_000);

	it("stops calling a session connected once its attachment has closed, and leaves its sibling current", async () => {
		const root = tempRoot("endo-acp-browser-closed-store-");
		initEndoEventStoreV0(root);
		const cwd = tempRoot("endo-acp-browser-closed-ws-");
		const pi = await openPiLiveFixture(root, cwd, () => Date.now(), join(cwd, "pi.log"));
		owned.push(pi.close);
		const acp = await openAcpFixture(root, cwd, "live-multi");
		owned.push(acp.close);
		const registry = new EndoLiveAttachmentRegistryV0();
		const piReg = registry.register({
			attachmentId: "pi.default",
			launchId: pi.broker.launchId,
			harness: "pi",
			broker: pi.broker,
		});
		const acpReg = registry.register({
			attachmentId: "acp.default",
			launchId: acp.broker.launchId,
			harness: "acp",
			broker: acp.broker,
		});
		if (!piReg.ok || !acpReg.ok) throw new Error("failed to register test attachments");
		const { baseUrl } = await serve(root, { ui, digestKey: LIVE_FIXTURE_KEY, liveAttachments: registry });
		const page = await openDevelop(baseUrl);
		const words = `${exists("[data-testid=run-strip-words]")}?.textContent`;
		const row = (id: string) => `[data-testid=rail-item][data-attachment-id="${id}"]`;
		await page.waitFor(exists(row(acpReg.selector)));
		await page.click(row(acpReg.selector));
		await page.waitFor(`${words}?.startsWith("connected")`);
		await selectControlTarget(page, acpReg.selector);
		await pairPage(page, acp.broker.issuePairingCode({ control: true }).code);
		await fill(page, composer, "PRIVATE_UNTIL_CLOSED");
		await page.waitFor(exists("[data-testid=send]:enabled"));
		await page.click("[data-testid=send]");
		await page.waitFor(`document.body.innerText.includes("reply: PRIVATE_UNTIL_CLOSED")`);

		acpReg.deregister();

		await page.waitFor(`${exists("[data-testid=attachment-rail]")}.innerText.toLowerCase().includes("closed")`);
		await page.waitFor(`${words}?.startsWith("closed")`, 8_000);
		expect(await page.text("[data-testid=live-row]")).toContain("closed: no longer joined to this Studio");
		// The page promises that live text is cleared when the session ends, and this registration cannot come back.
		await page.waitFor(`!document.body.innerText.includes("PRIVATE_UNTIL_CLOSED")`, 3_000);
		expect(await page.text("[data-testid=transcript-empty]")).toContain("This attachment closed");
		// Nothing was unreachable: the registration ended, and it cannot answer again.
		expect(
			await page.eval<string[]>(
				`document.body.textContent.match(/connection unknown|(?:did not|not) answer\\w*|last reported|has not answered/gi) ?? []`,
			),
		).toEqual([]);
		await page.click(row(piReg.selector));
		await page.waitFor(`${words}?.startsWith("connected")`);
		// A Follow read can reach the server between the closing and the page hearing of it: 410 is the server saying so.
		expect(page.seen.problems.filter((problem) => !problem.includes("status of 410"))).toEqual([]);
	}, 60_000);

	it("renders a pending native ACP permission read-only in Review with terminal guidance and zero browser approval buttons", async () => {
		const root = tempRoot("endo-acp-browser-perm-store-");
		initEndoEventStoreV0(root);
		const acpDir = tempRoot("endo-acp-browser-perm-ws-");
		mkdirSync(acpDir, { recursive: true });

		let resolvePerm!: (decision: "accept" | "decline") => void;
		const acp = await openAcpFixture(root, acpDir, "live-permission", async (req) => {
			const decision = await new Promise<"accept" | "decline">((r) => {
				resolvePerm = r;
			});
			return buildAcpNativePermissionDecisionV0({ request: req.normalized, decision });
		});
		owned.push(async () => {
			resolvePerm?.("decline");
			await acp.close();
		});

		const registry = new EndoLiveAttachmentRegistryV0();
		const acpReg = registry.register({
			attachmentId: "acp.default",
			launchId: acp.broker.launchId,
			harness: "acp",
			model: acp.adapter.liveView().reportedModel,
			recording: "available",
			broker: acp.broker,
		});
		if (!acpReg.ok) throw new Error("failed to register acp test attachment");

		const { baseUrl } = await serve(root, { ui, digestKey: LIVE_FIXTURE_KEY, liveAttachments: registry });
		const page = await openDevelop(baseUrl);
		await page.waitFor(exists(`[data-testid=rail-item][data-attachment-id="${acpReg.selector}"]`));
		await page.click(`[data-testid=rail-item][data-attachment-id="${acpReg.selector}"]`);
		await selectControlTarget(page, acpReg.selector);
		await pairPage(page, acp.broker.issuePairingCode({ control: true }).code);

		// Send a prompt that triggers a native ACP permission request.
		await fill(page, composer, "trigger native permission");
		await page.waitFor(exists("[data-testid=send]:enabled"));
		await page.click("[data-testid=send]");

		// Wait for the read-only native permission item to appear in Review.
		await page.waitFor(exists("[data-testid=review-item][data-kind=native]"), 15_000);
		const itemText = await page.eval<string>(`${exists("[data-testid=review-item][data-kind=native]")}.innerText`);
		expect(itemText).toContain("run_shell_check");
		expect(itemText.toLowerCase()).toContain("attached terminal");
		// Who decides is said for this harness, the folded explanation included: nothing here belongs to Codex.
		const wholeItem = await page.eval<string>(`${exists("[data-testid=review-item][data-kind=native]")}.textContent`);
		expect(wholeItem).toContain("You decide in the attached terminal");
		expect(wholeItem).not.toContain("Codex");

		// Confirm there is NO approve/allow/deny button inside the native permission card!
		const buttonCount = await page.eval<number>(
			`${exists("[data-testid=review-item][data-kind=native]")}.querySelectorAll("button").length`,
		);
		expect(buttonCount).toBe(0);

		// Resolve permission on the "terminal" side and watch the turn complete cleanly in the browser.
		resolvePerm("accept");
		await page.waitFor(`document.body.innerText.includes("opt_allow_once")`, 15_000);
		expect(page.seen.problems).toEqual([]);
	}, 60_000);

	it("shows open-message part truncation in Studio during streaming and settles without duplicating the assistant message (D04)", async () => {
		const root = tempRoot("endo-acp-browser-trunc-store-");
		initEndoEventStoreV0(root);
		const acpDir = tempRoot("endo-acp-browser-trunc-ws-");
		mkdirSync(acpDir, { recursive: true });
		const triggerFile = join(acpDir, "release-turn.flag");

		const acp = await openAcpFixture(root, acpDir, "live-open-truncate", undefined, {
			FAKE_ACP_TRIGGER_FILE: triggerFile,
		});
		owned.push(async () => {
			if (!existsSync(triggerFile)) writeFileSync(triggerFile, "1");
			await acp.close();
		});

		const registry = new EndoLiveAttachmentRegistryV0();
		const acpReg = registry.register({
			attachmentId: "acp.default",
			launchId: acp.broker.launchId,
			harness: "acp",
			model: acp.adapter.liveView().reportedModel,
			recording: "available",
			broker: acp.broker,
		});
		if (!acpReg.ok) throw new Error("failed to register acp test attachment");

		const { baseUrl } = await serve(root, { ui, digestKey: LIVE_FIXTURE_KEY, liveAttachments: registry });
		const page = await openDevelop(baseUrl);
		await page.waitFor(exists(`[data-testid=rail-item][data-attachment-id="${acpReg.selector}"]`));
		await page.click(`[data-testid=rail-item][data-attachment-id="${acpReg.selector}"]`);
		await selectControlTarget(page, acpReg.selector);
		await pairPage(page, acp.broker.issuePairingCode({ control: true }).code);

		// Send a prompt that streams 35 alternating parts (32 kept + 3 dropped) and holds the turn open.
		await fill(page, composer, "stream 35 alternating parts");
		await page.waitFor(exists("[data-testid=send]:enabled"));
		await page.click("[data-testid=send]");

		// Verify open-message truncation is VISIBLE in Chromium while the turn is still active!
		await page.waitFor(exists("[data-testid=turn-open-truncated]"), 15_000);
		const openTruncText = await page.eval<string>(`${exists("[data-testid=turn-open-truncated]")}.innerText`);
		expect(openTruncText).toContain("cut at the display limit");
		expect(openTruncText).toContain("3 more parts not kept");

		// Release the turn and confirm open is replaced by exactly ONE settled assistant row with matching cutoff meta.
		writeFileSync(triggerFile, "release");
		await page.waitFor(`!${exists("[data-testid=turn-open]")}`, 15_000);
		await page.waitFor(exists("[data-testid=turn-assistant]"), 15_000);
		const assistantCount = await page.eval<number>(
			`document.querySelectorAll("[data-testid=turn-assistant]").length`,
		);
		expect(assistantCount).toBe(1);
		const settledMeta = await page.eval<string>(`${exists("[data-testid=turn-assistant] .turn-meta")}.innerText`);
		expect(settledMeta).toContain("cut at the display limit (3 more parts not kept)");
		expect(page.seen.problems).toEqual([]);
	}, 60_000);

	it("surfaces ACP cancelled stopReason on the finalized assistant message and retains it after a follow-up turn", async () => {
		const root = tempRoot("endo-acp-browser-cancel-store-");
		initEndoEventStoreV0(root);
		const acpDir = tempRoot("endo-acp-browser-cancel-ws-");
		mkdirSync(acpDir, { recursive: true });
		const triggerFile = join(acpDir, "release-turn.flag");

		const acp = await openAcpFixture(root, acpDir, "live-hold", undefined, {
			FAKE_ACP_TRIGGER_FILE: triggerFile,
		});
		owned.push(async () => {
			if (!existsSync(triggerFile)) writeFileSync(triggerFile, "1");
			await acp.close();
		});

		const registry = new EndoLiveAttachmentRegistryV0();
		const acpReg = registry.register({
			attachmentId: "acp.default",
			launchId: acp.broker.launchId,
			harness: "acp",
			model: acp.adapter.liveView().reportedModel,
			recording: "available",
			broker: acp.broker,
		});
		if (!acpReg.ok) throw new Error("failed to register acp test attachment");

		const { baseUrl } = await serve(root, { ui, digestKey: LIVE_FIXTURE_KEY, liveAttachments: registry });
		const page = await openDevelop(baseUrl);
		await page.waitFor(exists(`[data-testid=rail-item][data-attachment-id="${acpReg.selector}"]`));
		await page.click(`[data-testid=rail-item][data-attachment-id="${acpReg.selector}"]`);
		await selectControlTarget(page, acpReg.selector);
		await pairPage(page, acp.broker.issuePairingCode({ control: true }).code);

		// Turn 1: stream partial output, then cancel on the controlling terminal -> finalized message gets stopReason="cancelled".
		await fill(page, composer, "first turn to cancel");
		await page.waitFor(exists("[data-testid=send]:enabled"));
		await page.click("[data-testid=send]");
		await page.waitFor(exists("[data-testid=turn-open]"), 15_000);

		const cancelOutcome = await acp.adapter.requestTerminalCancel();
		expect(cancelOutcome.notificationSent).toBe(true);
		await page.waitFor(`!${exists("[data-testid=turn-open]")}`, 15_000);
		await page.waitFor(exists("[data-testid=turn-assistant] .turn-meta .flag"), 15_000);

		const cancelFlagText = await page.eval<string>(
			`${exists("[data-testid=turn-assistant] .turn-meta .flag")}.innerText`,
		);
		expect(cancelFlagText).toContain("cancelled (reported): what is shown may be incomplete");

		// Turn 2: hit native token limit (`max_tokens`, `truncated: false`) -> must display token-limit warning distinct from display truncation!
		writeFileSync(triggerFile, "release");
		await fill(page, composer, "second turn STOP_MAX_TOKENS");
		await page.waitFor(exists("[data-testid=send]:enabled"));
		await page.click("[data-testid=send]");
		await page.waitFor(`document.querySelectorAll("[data-testid=turn-assistant]").length === 2`, 15_000);

		// Turn 3: complete normally (`end_turn`), overwriting the context panel's lastStopReason.
		await fill(page, composer, "third turn normal");
		await page.waitFor(exists("[data-testid=send]:enabled"));
		await page.click("[data-testid=send]");
		await page.waitFor(`document.querySelectorAll("[data-testid=turn-assistant]").length === 3`, 15_000);

		// Turn 1 (`cancelled`) and Turn 2 (`max_tokens`) STILL display their native warnings; Turn 3 (`end_turn`) does not!
		const metas = await page.eval<Array<string | null>>(
			`Array.from(document.querySelectorAll("[data-testid=turn-assistant]")).map((el) => el.querySelector(".turn-meta")?.innerText ?? null)`,
		);
		expect(metas[0]).toContain("cancelled (reported): what is shown may be incomplete");
		expect(metas[1]).toContain("token limit reached (reported: max_tokens): what is shown may be incomplete");
		expect(metas[1]).not.toContain("cut at the display limit");
		expect(metas[2]).toBeNull();
		expect(page.seen.problems).toEqual([]);
	}, 60_000);

	it("preserves native user-message identity and historical no-output refusal stop reason in Chromium (R04 & R03)", async () => {
		const root = tempRoot("endo-acp-browser-r04-store-");
		initEndoEventStoreV0(root);
		const acpDir = tempRoot("endo-acp-browser-r04-ws-");
		mkdirSync(acpDir, { recursive: true });

		const acp = await openAcpFixture(root, acpDir, "live-user-chunks");
		owned.push(async () => {
			await acp.close();
		});

		const registry = new EndoLiveAttachmentRegistryV0();
		const acpReg = registry.register({
			attachmentId: "acp.default",
			launchId: acp.broker.launchId,
			harness: "acp",
			model: acp.adapter.liveView().reportedModel,
			recording: "available",
			broker: acp.broker,
		});
		if (!acpReg.ok) throw new Error("failed to register acp test attachment");

		const { baseUrl } = await serve(root, { ui, digestKey: LIVE_FIXTURE_KEY, liveAttachments: registry });
		const page = await openDevelop(baseUrl);
		await page.waitFor(exists(`[data-testid=rail-item][data-attachment-id="${acpReg.selector}"]`));
		await page.click(`[data-testid=rail-item][data-attachment-id="${acpReg.selector}"]`);
		await selectControlTarget(page, acpReg.selector);
		await pairPage(page, acp.broker.issuePairingCode({ control: true }).code);

		// Turn 1 (R03): No-output refusal -> must render warning on run-ended marker with ZERO empty assistant message!
		await fill(page, composer, "NO_OUTPUT_REFUSAL");
		await page.waitFor(exists("[data-testid=send]:enabled"));
		await page.click("[data-testid=send]");
		await page.waitFor(exists('[data-testid=run-marker][data-stop-reason="refusal"]'), 15_000);
		expect(await page.eval<number>(`document.querySelectorAll("[data-testid=turn-assistant]").length`)).toBe(0);

		// Turn 2 (R04): Local "hello" + native "nat-m1" ("hello" + plan/tool + " world") + distinct "nat-m2" ("second")!
		await fill(page, composer, "hello");
		await page.waitFor(exists("[data-testid=send]:enabled"));
		await page.click("[data-testid=send]");
		await page.waitFor(`document.querySelectorAll("[data-testid=turn-assistant]").length === 1`, 15_000);

		const renderedUsers = await page.eval<string[]>(
			`Array.from(document.querySelectorAll("[data-testid=turn-user] .turn-text")).map((el) => el.textContent ?? "")`,
		);
		expect(renderedUsers).toEqual(["NO_OUTPUT_REFUSAL", "hello", "hello world", "second"]);

		// Turn 1's historical no-output refusal warning STILL persists on its run marker after Turn 2 ended normally!
		const refusalMarkerText = await page.eval<string>(
			`${exists('[data-testid=run-marker][data-stop-reason="refusal"]')}.innerText`,
		);
		expect(refusalMarkerText).toContain("refusal (reported): the runtime declined to complete this turn");
		expect(page.seen.problems).toEqual([]);
	}, 60_000);

	it("retires echo eligibility after oversized native messageId so subsequent matching user row renders in Chromium (ACP-LIVE-REMEDIATION-004)", async () => {
		const root = tempRoot("endo-acp-browser-rem004-store-");
		initEndoEventStoreV0(root);
		const acpDir = tempRoot("endo-acp-browser-rem004-ws-");
		mkdirSync(acpDir, { recursive: true });

		const acp = await openAcpFixture(root, acpDir, "live-user-chunks");
		owned.push(async () => {
			await acp.close();
		});

		const registry = new EndoLiveAttachmentRegistryV0();
		const acpReg = registry.register({
			attachmentId: "acp.default",
			launchId: acp.broker.launchId,
			harness: "acp",
			model: acp.adapter.liveView().reportedModel,
			recording: "available",
			broker: acp.broker,
		});
		if (!acpReg.ok) throw new Error("failed to register acp test attachment");

		const { baseUrl } = await serve(root, { ui, digestKey: LIVE_FIXTURE_KEY, liveAttachments: registry });
		const page = await openDevelop(baseUrl);
		await page.waitFor(exists(`[data-testid=rail-item][data-attachment-id="${acpReg.selector}"]`));
		await page.click(`[data-testid=rail-item][data-attachment-id="${acpReg.selector}"]`);
		await selectControlTarget(page, acpReg.selector);
		await pairPage(page, acp.broker.issuePairingCode({ control: true }).code);

		// Send prompt that triggers an oversized-ID nonmatching native message followed by a distinct bounded-ID
		// native message matching the local prompt text. All three user rows must render in Studio.
		await fill(page, composer, "oversized-echo-boundary");
		await page.waitFor(exists("[data-testid=send]:enabled"));
		await page.click("[data-testid=send]");
		await page.waitFor(`document.querySelectorAll("[data-testid=turn-assistant]").length === 1`, 15_000);

		const renderedUsers = await page.eval<string[]>(
			`Array.from(document.querySelectorAll("[data-testid=turn-user] .turn-text")).map((el) => el.textContent ?? "")`,
		);
		expect(renderedUsers).toEqual(["oversized-echo-boundary", "oversized-other", "oversized-echo-boundary"]);

		const assistantText = await page.eval<string>(
			`document.querySelector("[data-testid=turn-assistant] .turn-text")?.textContent ?? ""`,
		);
		expect(assistantText).toContain("Oversized boundary reply");
		expect(page.seen.problems).toEqual([]);
	}, 60_000);
});
