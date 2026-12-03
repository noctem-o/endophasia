// The supervisory experience in a real browser: several attachments in one window, a persistent line that says which one is being
// read and which one the controls act on, one folded surface for everything waiting on a person, and prompts held before anything is
// asked of the agent. The broker is the real one behind a stand-in session, and the native approvals are Codex's own protocol shapes
// from the deterministic fake App Server. Nothing here approves anything: where approval is required it happens in the terminal.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { runCodexLocalProtocolCheckV0 } from "../adapters/codex/checks.ts";
import { CodexDevelopAdapterV0, type CodexNativeApprovalHandlerV0 } from "../adapters/codex/develop-adapter.ts";
import { type CodexWorkbenchApproverV0, CodexWorkbenchBrokerV0 } from "../adapters/codex/workbench.ts";
import { GitProjectInspectorV0 } from "../adapters/git/project-inspector.ts";
import { WorkbenchBrokerV0 } from "../adapters/pi/workbench.ts";
import { launchEndoCockpitV0 } from "../cockpit-http/host.ts";
import { loadEndoStudioUiFilesV0 } from "../cockpit-http/studio-ui.ts";
import { attachEndoEventStoreWriterV0, initEndoEventStoreV0 } from "../storage/store-format-write.ts";
import { Browser, findBrowser, type Page } from "./cockpit-browser.ts";
import { removeTempRoots, tempRoot } from "./cockpit-fixtures.ts";
import { serve, stopServers } from "./cockpit-http-fixtures.ts";
import { OTHER_KEY } from "./cockpit-keyed.ts";
import { concurrentEvent } from "./helpers/concurrent-event-fixture.ts";
import { Approval, FakeDesk, FakeSession } from "./workbench-fixtures.ts";

const FAKE_CODEX = fileURLToPath(new URL("./fixtures/fake-codex-app-server.mjs", import.meta.url));
const executable = findBrowser();
const required = process.env.ENDO_REQUIRE_BROWSER === "1";
const shots = process.env.ENDO_SUPERVISOR_SHOTS_DIR ?? null;
let browser: Browser | undefined;
let ui: Record<string, Uint8Array>;
const tabs: Page[] = [];
const cleanups: Array<() => Promise<void> | void> = [];

beforeAll(async () => {
	if (executable === null && required) throw new Error("Chromium is required");
	if (executable === null) return;
	const { ensureSharedStudioUiDir } = await import("./helpers/studio-ui-build.ts");
	ui = loadEndoStudioUiFilesV0(await ensureSharedStudioUiDir());
	browser = await Browser.launch(executable);
}, 120_000);
afterEach(async () => {
	await Promise.all(tabs.splice(0).map((p) => p.close()));
	while (cleanups.length > 0) await cleanups.pop()!();
	await stopServers();
});
afterAll(async () => {
	await browser?.close();
	removeTempRoots((root) => rmSync(root, { recursive: true, force: true }));
});

const suite = executable === null && !required ? describe.skip : describe;

const fill = (page: Page, selector: string, value: string) =>
	page.eval(
		`(() => { const e = document.querySelector(${JSON.stringify(selector)}); const proto = e.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype; Object.getOwnPropertyDescriptor(proto, 'value').set.call(e, ${JSON.stringify(value)}); e.dispatchEvent(new Event('input', { bubbles: true })); })()`,
	);
const shot = async (page: Page, name: string) => {
	if (shots === null) return;
	mkdirSync(shots, { recursive: true });
	writeFileSync(join(shots, `${name}.png`), await page.screenshot());
};

/** A store holding two other attachments' recordings, so the window really does hold several. */
function storeWithRecordings(): string {
	const root = tempRoot("endo-supervisor-store-");
	initEndoEventStoreV0(root);
	for (const attachment of ["pi.concurrent", "codex.c3"]) {
		const writer = attachEndoEventStoreWriterV0(root, attachment);
		try {
			for (let i = 1; i < 12; i++) writer.store.ingest(concurrentEvent(attachment, i));
		} finally {
			writer.close();
		}
	}
	return root;
}

async function openPi(width = 1440, height = 900, hideTarget?: () => boolean) {
	const session = new FakeSession();
	const approval = new Approval();
	const desk = new FakeDesk(session);
	const broker = new WorkbenchBrokerV0({
		session,
		key: OTHER_KEY,
		attachment: "pi.default",
		approver: approval.approver,
		interventions: desk,
	});
	const root = storeWithRecordings();
	const server = await serve(root, {
		ui,
		workbench:
			hideTarget === undefined
				? broker
				: {
						async handle(request) {
							const reply = await broker.handle(request);
							return request.route.join("/") === "status" && hideTarget()
								? { ...reply, body: { ...(reply.body as Record<string, unknown>), target: null } }
								: reply;
						},
					},
	});
	const page = await browser!.open(width, height);
	tabs.push(page);
	await page.goto(`${server.baseUrl}/`);
	await page.settled();
	await page.click("button[data-workspace=develop]");
	await page.waitFor("document.querySelector('[data-testid=live-row]')");
	await page.settled();
	const pair = async () => {
		// A code that carries authority: an interruption is its own operation, and the page may make it. Codex itself stays Strict-only
		// for prompts, steers and native approvals, which are approved in its own terminal whatever this page holds.
		const issued = broker.issuePairingCode({ control: true });
		expect(issued.authority).toMatchObject({ operations: ["interrupt"] });
		await fill(page, "[data-testid=pair-code]", issued.code);
		await page.click("[data-testid=pair-submit]");
		await page.waitFor("document.querySelector('[data-testid=composer]')");
		await page.settled();
	};
	return { page, session, approval, desk, broker, server, pair };
}

suite("the supervisory rail", () => {
	it("names every attachment in the window, which one is read, and which one the controls act on", async () => {
		const { page, pair } = await openPi();
		await pair();
		const items = await page.eval<string[]>(
			`[...document.querySelectorAll('[data-testid=rail-item]')].map((b) => b.dataset.attachmentKind + ':' + b.querySelector('.rail-name').textContent)`,
		);
		expect(items).toEqual(["live:pi.default", "recording:codex.c3", "recording:pi.concurrent"]);
		// The live attachment is the one the controls act on, and it is the one being read.
		expect(
			await page.eval<string | null>(
				`document.querySelector('[data-testid=rail-item][data-attachment-kind=live]').dataset.controlled`,
			),
		).toBe("true");
		expect(await page.text("[data-testid=rail-binding]")).toContain("controls act on pi.default");
		expect(
			await page.eval<string | null>("document.querySelector('[data-testid=attachment-rail]').dataset.controlsOn"),
		).toBe("live");
		// A recording is described as what it holds, and never as stale.
		const recording = await page.text("[data-testid=rail-item][data-attachment-kind=recording]");
		expect(recording).toContain("recorded");
		expect(recording.toLowerCase()).not.toContain("stale");
		// Three attachments, one window, no horizontal overflow.
		expect(await page.eval<boolean>("document.documentElement.scrollWidth <= innerWidth")).toBe(true);
		await shot(page, "01-rail-three-attachments");
	});

	it("reads a recording without moving the controls, and says which attachment they still act on", async () => {
		const { page, pair } = await openPi();
		await pair();
		await page.click("[data-testid=rail-item][data-attachment-kind=recording]");
		await page.waitFor("!document.querySelector('[data-testid=composer]')");
		// The view moved; the binding did not.
		expect(await page.text("[data-testid=rail-binding]")).toContain("controls act on pi.default");
		expect(
			await page.eval<string | null>("document.querySelector('[data-testid=attachment-rail]').dataset.controlsOn"),
		).toBe("live");
		expect(
			await page.eval<boolean>(
				"document.querySelector('[data-testid=rail-item][data-attachment-kind=live]').dataset.controlled === 'true'",
			),
		).toBe(true);
		expect(
			await page.eval<number>(
				"document.querySelectorAll('[data-testid=rail-item][data-viewed=true][data-attachment-kind=recording]').length",
			),
		).toBe(1);
		// One explicit way back to the attachment the controls act on.
		await page.click("[data-testid=rail-return]");
		await page.waitFor("document.querySelector('[data-testid=composer]')");
		await shot(page, "02-recording-read-controls-unmoved");
	});

	it("moves between attachments from the keyboard, and never approves anything while doing it", async () => {
		const { page, pair, session, approval } = await openPi();
		await pair();
		await page.eval("document.activeElement instanceof HTMLElement ? document.activeElement.blur() : null");
		await page.press("2", 1);
		await page.waitFor("!document.querySelector('[data-testid=composer]')");
		await page.press("1", 1);
		await page.waitFor("document.querySelector('[data-testid=composer]')");
		expect(session.promptCalls).toEqual([]);
		expect(approval.requests).toEqual([]);
	});
});

suite("a narrow window", () => {
	it("keeps the rail and the review surface usable in one column, with no sideways scrolling", async () => {
		const { page, approval, broker } = await openPi(390, 844);
		// One column: the rail stands above the stages, and the live attachment's row is the way into the conversation.
		expect(await page.eval<number>("document.querySelectorAll('[data-testid=rail-item]').length")).toBe(3);
		expect(await page.eval<boolean>("document.documentElement.scrollWidth <= innerWidth + 1")).toBe(true);
		await page.click("[data-testid=live-row]");
		await page.waitFor("document.querySelector('[data-testid=pair-code]')");
		// A code that carries authority: an interruption is its own operation, and the page may make it. Codex itself stays Strict-only
		// for prompts, steers and native approvals, which are approved in its own terminal whatever this page holds.
		const issued = broker.issuePairingCode({ control: true });
		expect(issued.authority).toMatchObject({ operations: ["interrupt"] });
		await fill(page, "[data-testid=pair-code]", issued.code);
		await page.click("[data-testid=pair-submit]");
		await page.waitFor("document.querySelector('[data-testid=composer]')");
		await page.settled();
		await fill(page, "[data-testid=composer]", "Count to three");
		await page.waitFor("!document.querySelector('[data-testid=send]').disabled");
		await page.click("[data-testid=send]");
		await approval.waitForRequest();
		await page.waitFor("document.querySelector('[data-testid=review-item]')");
		expect(await page.eval<boolean>("document.documentElement.scrollWidth <= innerWidth + 1")).toBe(true);
		// The decision is one gesture away, and its control is inside the window.
		const inside = await page.eval<boolean>(`(() => {
			const b = document.querySelector('[data-testid=review-discard]').getBoundingClientRect();
			return b.left >= 0 && b.right <= innerWidth + 1 && b.width > 0;
		})()`);
		expect(inside).toBe(true);
		await shot(page, "06-narrow-390x844");
	});
});

suite("what is waiting on a person", () => {
	it("forgets held text when the same attachment gets a new session", async () => {
		const { page, pair, session, approval } = await openPi();
		await pair();
		await fill(page, "[data-testid=composer]", "Held for the original session.");
		await page.click("[data-testid=stage]");
		await page.waitFor("document.querySelector('[data-testid=review-release]')");
		session.piSessionId = "fake-session-replaced";
		await page.waitFor("!document.querySelector('#workbench-refresh').disabled");
		await page.click("#workbench-refresh");
		await page.waitFor("document.querySelector('[data-testid=pair-code]')");
		await pair();
		expect(await page.eval("document.querySelector('[data-testid=review-release]')")).toBeNull();
		expect(session.promptCalls).toEqual([]);
		expect(approval.requests).toEqual([]);
	});

	it("surfaces a waiting prompt above the conversation with its action, target, scope and consequence, and withdraws it from there", async () => {
		const { page, pair, approval, session } = await openPi();
		await pair();
		await fill(page, "[data-testid=composer]", "Count to three");
		await page.waitFor("!document.querySelector('[data-testid=send]').disabled");
		await page.click("[data-testid=send]");
		const request = await approval.waitForRequest();
		await page.waitFor("document.querySelector('[data-testid=review-item]')");
		// The surface opened itself where the request arrived: nothing was hunted for, and nothing was sent.
		expect(await page.text("[data-testid=review-summary]")).toContain("1 waiting on you: a prompt");
		const item = await page.text("[data-testid=review-item]");
		expect(item).toContain("send a prompt to Pi");
		expect(item).toContain("pi.default · pi.fake-session-1");
		expect(item).toContain("single use");
		expect(item).toContain("own permission policy");
		// The terminal boundary is stated, and no control anywhere could approve it.
		expect(await page.text("[data-testid=review-boundary]")).toContain("requires independent terminal approval");
		expect(
			await page.eval<number>(
				`[...document.querySelectorAll('button')].filter((b) => /^(approve|allow|authori[sz]e|confirm)\\b/i.test(b.textContent.trim())).length`,
			),
		).toBe(0);
		expect(session.promptCalls).toEqual([]);
		await shot(page, "03-review-pending");
		await page.click("[data-testid=review-discard]");
		await page.waitFor("!document.querySelector('[data-testid=review-item]')");
		expect(session.promptCalls).toEqual([]);
		expect(request.message).toBe("Count to three");
	});

	it("holds a prompt without sending it, and releasing it only asks", async () => {
		const { page, pair, approval, session } = await openPi();
		await pair();
		await fill(page, "[data-testid=composer]", "Rename the module to fetch-retry.");
		await page.waitFor("document.querySelector('[data-testid=stage]')");
		await page.click("[data-testid=stage]");
		await page.waitFor("document.querySelector('[data-testid=review-item][data-kind=staged]')");
		// Held: nothing was asked of the agent, and the exact words are there to read.
		expect(await page.text("[data-testid=review-text]")).toBe("Rename the module to fetch-retry.");
		expect(await page.text("[data-testid=review-summary]")).toContain("1 held");
		expect(approval.requests).toEqual([]);
		expect(session.promptCalls).toEqual([]);
		await shot(page, "04-prompt-held");
		await page.click("[data-testid=review-release]");
		const request = await approval.waitForRequest();
		expect(request.message).toBe("Rename the module to fetch-retry.");
		// Releasing asked; the terminal still decides.
		expect(session.promptCalls).toEqual([]);
		approval.answer("allow");
		await page.waitFor("document.querySelector('[data-testid=command-card]')?.dataset.state === 'accepted'");
		expect(session.promptCalls).toEqual(["Rename the module to fetch-retry."]);
	});

	it("holds only prompt drafts with an exact target and leaves ineligible text untouched", async () => {
		let targetLost = false;
		const { page, pair, approval, session } = await openPi(1440, 900, () => targetLost);
		await pair();
		const composer = "[data-testid=composer]";
		const stage = "[data-testid=stage]";
		await fill(page, composer, "revoke");
		await page.waitFor(`document.querySelector('${stage}:disabled')`);
		await page.eval(`document.querySelector('${stage}').click()`);
		expect(await page.eval(`document.querySelector('${composer}').value`)).toBe("revoke");
		await fill(page, composer, "Keep this synthetic text.");
		for (const mode of ["steer", "queue"]) {
			await page.click(`[data-testid=mode-${mode}]`);
			await page.waitFor(`document.querySelector('${stage}:disabled')`);
		}
		await page.click("[data-testid=mode-prompt]");
		await page.waitFor(`document.querySelector('${stage}:enabled')`);
		targetLost = true;
		await page.waitFor(`document.querySelector('${composer}')?.value === ''`);
		await fill(page, composer, "An unbound synthetic draft.");
		await page.waitFor(`document.querySelector('${stage}:disabled')`);
		await page.eval(`document.querySelector('${stage}').click()`);
		expect(await page.eval(`document.querySelector('${composer}').value`)).toBe("An unbound synthetic draft.");
		expect(await page.eval("document.querySelector('[data-testid=review-item][data-kind=staged]')")).toBeNull();
		expect(approval.requests).toEqual([]);
		expect(session.promptCalls).toEqual([]);
	});

	it("drops a held prompt without sending anything, and keeps it bound to its attachment", async () => {
		const { page, pair, approval, session } = await openPi();
		await pair();
		await fill(page, "[data-testid=composer]", "Never send this.");
		await page.waitFor("document.querySelector('[data-testid=stage]')");
		await page.click("[data-testid=stage]");
		await page.waitFor("document.querySelector('[data-testid=review-item][data-kind=staged]')");
		await page.click("[data-testid=review-unstage]");
		await page.waitFor("!document.querySelector('[data-testid=review-item][data-kind=staged]')");
		expect(approval.requests).toEqual([]);
		expect(session.promptCalls).toEqual([]);
	});
});

suite("a protocol-shaped native approval", () => {
	it("lists Codex's pending native approval where a person will see it, says the terminal decides, and keeps a targeted stop available", async () => {
		if (executable === null) return;
		const root = tempRoot("endo-supervisor-codex-");
		const repo = mkdtempSync(join(tmpdir(), "endo-supervisor-repo-"));
		cleanups.push(() => rmSync(repo, { recursive: true, force: true }));
		execFileSync("git", ["init", "-q", "-b", "feat/synthetic"], { cwd: repo });
		execFileSync("git", ["config", "user.email", "synthetic@example.invalid"], { cwd: repo });
		execFileSync("git", ["config", "user.name", "Synthetic Operator"], { cwd: repo });
		writeFileSync(join(repo, "app.ts"), "export const answer = 42;\n");
		execFileSync("git", ["add", "app.ts"], { cwd: repo });
		execFileSync("git", ["commit", "-q", "-m", "initial synthetic commit"], { cwd: repo });
		const check = await runCodexLocalProtocolCheckV0({
			root,
			attachment: "codex.studio",
			executable: FAKE_CODEX,
			checkCwd: repo,
		});
		const baseEnv = Object.fromEntries(
			Object.entries(process.env).filter((entry): entry is [string, string] => typeof entry[1] === "string"),
		);
		let resolveNative: (() => void) | null = null;
		const onNativeApprovalRequest: CodexNativeApprovalHandlerV0 = (_request, signal) =>
			new Promise((resolve) => {
				resolveNative = () => resolve(null);
				signal.addEventListener("abort", () => resolve(null), { once: true });
			});
		const adapter = new CodexDevelopAdapterV0({
			root,
			attachmentId: "codex.studio",
			projectScope: repo,
			executable: FAKE_CODEX,
			env: { ...baseEnv, FAKE_CODEX_SCENARIO: "native-approval-cmd" },
			fingerprint: check.fingerprint,
			capabilityState: check.capabilityState,
			model: "gpt-6.2-sol",
			reasoningEffort: "low",
			sandboxMode: "read-only",
			ephemeral: true,
			onNativeApprovalRequest,
		});
		const approver: CodexWorkbenchApproverV0 = async () => ({ approved: true, mechanism: "terminal-phrase" });
		const broker = new CodexWorkbenchBrokerV0({
			adapter,
			project: new GitProjectInspectorV0({ cwd: repo }),
			approver,
		});
		await adapter.open();
		cleanups.push(async () => {
			await broker.dispose();
			await adapter.close();
		});
		const launched = await launchEndoCockpitV0({ root, uiDirectory: await ensureUi(), workbench: broker });
		cleanups.push(() => launched.server.close());
		const page = await browser!.open(1440, 900);
		tabs.push(page);
		await page.goto(`${launched.server.baseUrl}/`);
		await page.settled();
		await page.click("button[data-workspace=develop]");
		await page.waitFor("document.querySelector('[data-testid=live-row]')");
		// A code that carries authority: an interruption is its own operation, and the page may make it. Codex itself stays Strict-only
		// for prompts, steers and native approvals, which are approved in its own terminal whatever this page holds.
		const issued = broker.issuePairingCode({ control: true });
		expect(issued.authority).toMatchObject({ operations: ["interrupt"] });
		await fill(page, "[data-testid=pair-code]", issued.code);
		await page.click("[data-testid=pair-submit]");
		await page.waitFor("document.querySelector('[data-testid=composer]')");
		// The turn that raises a native approval.
		await fill(page, "[data-testid=composer]", "Run tests via command execution.");
		await page.waitFor("!document.querySelector('[data-testid=send]').disabled");
		await page.click("[data-testid=send]");
		await page.waitFor("document.querySelector('[data-testid=review-item][data-kind=native]')");
		const item = await page.text("[data-testid=review-item][data-kind=native]");
		expect(item).toContain("requested by Codex");
		expect(item).toContain("item/commandExecution/requestApproval");
		expect(item).toContain("one request, one decision");
		expect(item).toContain("Command execution approval");
		expect(await page.text("[data-testid=review-boundary]")).toContain("Codex decides this in the attached terminal");
		// No control in the surface can answer it: only the attachment's own terminal can.
		expect(
			await page.eval<number>(
				"document.querySelectorAll('[data-testid=review-item][data-kind=native] button').length",
			),
		).toBe(0);
		// The attachment's identity is on the rail, with the turn the runtime named.
		const rail = await page.text("[data-testid=rail-item][data-attachment-kind=live]");
		expect(rail).toContain("waiting on you");
		expect(rail).toContain("turn");
		// A pending native approval does not block a targeted interruption, and the target is the turn Codex named.
		await page.waitFor(
			"document.querySelector('[data-testid=stop]') && !document.querySelector('[data-testid=stop]').disabled",
		);
		expect(
			await page.eval<string | null>("document.querySelector('[data-testid=stop]').dataset.turn"),
		).not.toBeNull();
		expect(await page.text("[data-testid=authority-control]")).toContain("Session authority on · interrupt");
		await shot(page, "05-native-approval-and-stop");
		(resolveNative as (() => void) | null)?.();
	});

	let cachedUi: Record<string, Uint8Array> | null = null;
	async function ensureUi(): Promise<string> {
		const { ensureSharedStudioUiDir } = await import("./helpers/studio-ui-build.ts");
		const dir = await ensureSharedStudioUiDir();
		cachedUi = ui;
		void cachedUi;
		return dir;
	}
});
