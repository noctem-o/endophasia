// STEER, QUEUE and STOP in a real browser, served by the workbench broker (a stand-in session, a controllable desk and a hand-resolved
// terminal approver): the three modes told apart, the intervention cards and what each claims, STOP in the run strip as an INTERRUPTION
// — its own request class, made only where a session authority covers it, with acceptance kept apart from the run's end — and what must
// never appear: a control on a recording, an approve button, a stop called done before the evidence.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { WorkbenchBrokerV0 } from "../adapters/pi/workbench.ts";
import { loadEndoStudioUiFilesV0 } from "../cockpit-http/studio-ui.ts";
import type { EndoExecutionProtectionStatusV0 } from "../runtime/contracts/execution-protection.ts";
import { Browser, findBrowser, type Page } from "./cockpit-browser.ts";
import { removeTempRoots } from "./cockpit-fixtures.ts";
import { serve, stopServers } from "./cockpit-http-fixtures.ts";
import { OTHER_KEY } from "./cockpit-keyed.ts";
import { comparePiEvents } from "./studio-compare-fixtures.ts";
import { developStore } from "./studio-develop-fixtures.ts";
import { Approval, FakeDesk, FakeSession, settle, textMessage } from "./workbench-fixtures.ts";

const executable = findBrowser();
const scratch = mkdtempSync(join(tmpdir(), "endo-workbench-iv-browser-"));
let browser: Browser;
let ui: Record<string, Uint8Array>;
const tabs: Page[] = [];
beforeAll(async () => {
	if (executable === null) {
		if (process.env.ENDO_REQUIRE_BROWSER === "1") throw new Error("Chromium required");
		return;
	}
	const { ensureSharedStudioUiDir } = await import("./helpers/studio-ui-build.ts");
	ui = loadEndoStudioUiFilesV0(await ensureSharedStudioUiDir());
	browser = await Browser.launch(executable);
}, 90_000);
afterEach(async () => {
	await Promise.all(tabs.splice(0).map((p) => p.close()));
	await stopServers();
});
afterAll(async () => {
	await browser?.close();
	rmSync(scratch, { recursive: true, force: true });
	removeTempRoots((r) => rmSync(r, { recursive: true, force: true }));
});
const suite = executable === null ? describe.skip : describe;

/** A STAND-IN execution boundary, reported as enforced: it makes an Everyday authority issuable. It confines nothing. */
const ENFORCED: EndoExecutionProtectionStatusV0 = {
	state: "enforced",
	level: "workspace",
	mechanism: "test-stand-in.v0",
	session: "endo.session.pi.fake-session-1",
	workspaceRoot: "/work/project",
	limitations: [],
};

/** A recording whose last recorded state is a run that never ended: "running", as a recording, and nothing live. */
function historicalRunningStore(): string {
	const terminal = [
		"lifecycle.run-completed",
		"lifecycle.run-aborted",
		"lifecycle.run-failed",
		"lifecycle.run-unclassified",
	];
	return developStore(
		comparePiEvents("baseline", "endo.session.pi.histrunning").filter((e) => !terminal.includes(e.kind)),
	);
}

/** The yield between slices of an evidence check, held by the test when asked: the page can then be seen mid-check. */
class Hold {
	held = false;
	#waiting: (() => void)[] = [];
	readonly yieldToLoop = () =>
		this.held
			? new Promise<void>((resolve) => this.#waiting.push(resolve))
			: new Promise<void>((done) => setImmediate(done));
	/** Let exactly one waiting check go on to its next slice, and hold the one after. */
	step(): void {
		this.#waiting.shift()?.();
	}
	release(): void {
		this.held = false;
		for (const resolve of this.#waiting.splice(0)) resolve();
	}
}

async function open(
	width = 1440,
	height = 900,
	options: { running?: boolean; root?: string; authority?: "everyday" | "strict" } = {},
) {
	const session = new FakeSession();
	session.runActive = options.running ?? true;
	const desk = new FakeDesk(session);
	const approval = new Approval();
	const hold = new Hold();
	const broker = new WorkbenchBrokerV0({
		session,
		key: OTHER_KEY,
		attachment: "pi.default",
		approver: approval.approver,
		interventions: desk,
		yieldToLoop: hold.yieldToLoop,
		// A check may be repeated at once here, so a test can show two answers in a row; the cooldown has its own tests.
		evidenceBudget: { cooldownMs: 0 },
		...(options.authority === undefined
			? {}
			: {
					control: {
						mode: options.authority,
						workspaceRoot: "/work/project",
						protection: { observe: () => ENFORCED },
					},
				}),
	});
	const root = options.root ?? developStore();
	const server = await serve(root, { ui, workbench: broker, readBudget: { duty: 1, burstMs: 1e6 } });
	const page = await browser.open(width, height);
	tabs.push(page);
	await page.goto(`${server.baseUrl}/`);
	await page.settled();
	await page.click("button[data-workspace=develop]");
	await page.waitFor(
		width < 1024
			? "document.querySelector('[data-testid=live-row]')"
			: "document.querySelector('[data-testid=live-row]') && document.querySelector('[data-testid=run-strip-words]')?.textContent",
	);
	if (width < 1024) {
		await page.click("[data-testid=live-row]");
		await page.waitFor("document.querySelector('#develop-live')");
	}
	return { page, session, desk, approval, broker, server, hold };
}
const fill = (page: Page, selector: string, value: string) =>
	page.eval(
		`(() => { const e = document.querySelector(${JSON.stringify(selector)}); const proto = e.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype; Object.getOwnPropertyDescriptor(proto, 'value').set.call(e, ${JSON.stringify(value)}); e.dispatchEvent(new Event('input', { bubbles: true })); })()`,
	);
const pairWith = async (page: Page, broker: WorkbenchBrokerV0) => {
	await fill(page, "[data-testid=pair-code]", broker.issuePairingCode().code);
	await page.click("[data-testid=pair-submit]");
	await page.waitFor(
		"document.querySelector('[data-testid=composer]') || document.querySelector('[data-testid=mode-steer]')",
	);
};
/** Pair with a code that carries session authority: the page may then interrupt, and nothing else, without a terminal question. */
const pairWithAuthority = async (page: Page, broker: WorkbenchBrokerV0) => {
	await fill(page, "[data-testid=pair-code]", broker.issuePairingCode({ control: true }).code);
	await page.click("[data-testid=pair-submit]");
	await page.waitFor("document.querySelector('[data-testid=authority]').dataset.control === 'held'");
};
const refresh = async (page: Page) => {
	await page.waitFor("!document.querySelector('#workbench-refresh').disabled");
	await page.click("#workbench-refresh");
};
const card = (page: Page, op: string) => page.text(`[data-testid=intervention-card][data-op=${op}]`);

suite("steer, queue and stop in the DEVELOP workbench", () => {
	it("requires fresh pairing after re-identification and refuses the old terminal approval", async () => {
		const { page, broker, session, approval, desk } = await open();
		await pairWith(page, broker);
		await page.click("[data-testid=mode-steer]");
		await fill(page, "[data-testid=composer]", "a steer across a re-identification");
		await page.click("[data-testid=send]");
		await approval.waitForRequest();
		session.fingerprint = { ...session.fingerprint!, id: "endo.evidence.fake-pi-fp.new-observation" };
		approval.answer("allow");
		await settle();
		expect(desk.applyCalls).toEqual([]);
		expect(desk.refusals).toEqual([expect.objectContaining({ reason: "runner-changed" })]);
		await refresh(page);
		await page.waitFor("document.querySelector('[data-testid=pair-code]')");
		expect(await page.eval<boolean>("document.querySelector('[data-testid=stop]').disabled")).toBe(true);
		await pairWith(page, broker);
		expect(await page.eval<boolean>("!document.querySelector('[data-testid=stop]').disabled")).toBe(false);
	});

	it("tells the three modes apart, shows each one's delivery semantics, and keeps the draft when the mode changes", async () => {
		const { page, broker, session } = await open(1440, 900, { running: false });
		await pairWith(page, broker);
		const hint = () => page.text("[data-testid=composer-hint]");
		expect(await page.eval<boolean>("document.querySelector('[data-testid=mode-prompt]').checked")).toBe(true);
		expect(await hint()).toContain("Sends a NEW prompt: it starts a run and is not an intervention");
		await fill(page, "[data-testid=composer]", "a half written thought");
		// No run is open: steer and queue are not offered, and the page says why instead of drawing disabled power.
		await page.click("[data-testid=mode-steer]");
		expect(await hint()).toContain("No run is open");
		expect(await page.eval<string>("document.querySelector('[data-testid=send]').textContent")).toBe("Request steer");
		expect(await page.eval<boolean>("document.querySelector('[data-testid=send]').disabled")).toBe(true);
		session.runActive = true;
		await refresh(page);
		// Wait for the send button to transition from disabled (line 140) to enabled once the refreshed `runActive: true`
		// snapshot has rendered; the composer textarea stays editable in both states so `!composer.disabled` is always true.
		await page.waitFor("!document.querySelector('[data-testid=send]').disabled");
		// The mode is the operator's choice: a run opening does not switch it, and the draft followed it across.
		expect(await page.eval<boolean>("document.querySelector('[data-testid=mode-steer]').checked")).toBe(true);
		expect(await page.eval<string>("document.querySelector('[data-testid=composer]').value")).toBe(
			"a half written thought",
		);
		expect(await hint()).toContain("after the current turn's tool calls and before the next model request");
		expect(await hint()).toContain("interventions folder");
		await page.click("[data-testid=mode-queue]");
		expect(await hint()).toContain("when the agent has no more tool calls or steering");
		expect(await page.eval<string>("document.querySelector('[data-testid=composer]').value")).toBe(
			"a half written thought",
		);
		// Back to a prompt while a run is open: it is the one thing that is not offered now.
		await page.click("[data-testid=mode-prompt]");
		expect(await hint()).toContain("A run is open");
		// The field stays editable (a steer can be drafted while a prompt cannot be sent); only the request is gated.
		expect(await page.eval<boolean>("document.querySelector('[data-testid=composer]').disabled")).toBe(false);
		expect(await page.eval<boolean>("document.querySelector('[data-testid=send]').disabled")).toBe(true);
		expect(await page.eval<string>("document.querySelector('[data-testid=composer]').value")).toBe(
			"a half written thought",
		);
		expect(await page.eval<string>("document.querySelector('form.composer').dataset.mode")).toBe("prompt");
		expect(page.seen.problems).toEqual([]);
	});

	it("requests a steer, sends nothing until the terminal approves it, and calls Pi's reply acceptance, not use", async () => {
		const { page, broker, session, desk, approval } = await open();
		await pairWith(page, broker);
		await page.click("[data-testid=mode-steer]");
		await fill(page, "[data-testid=composer]", "also mention the tests");
		await page.click("[data-testid=send]");
		await page.waitFor("document.querySelector('[data-testid=intervention-card]')");
		const asked = await card(page, "steer");
		expect(asked).toContain("Requested. Waiting for you to approve it in the attached terminal");
		expect(asked).toContain("This page cannot approve it");
		expect(asked).toContain("also mention the tests"); // the page's own copy, tagged
		expect(asked).toContain("live · private, cleared at session end");
		const request = await approval.waitForRequest();
		expect(request).toMatchObject({ operation: "steer", message: "also mention the tests" });
		await settle(300);
		expect(desk.applyCalls).toEqual([]);
		// There is no control on the page that approves.
		expect(
			await page.eval<boolean>(
				"![...document.querySelectorAll('button')].some(b => /approve|authori[sz]e|confirm/i.test(b.textContent))",
			),
		).toBe(true);
		approval.answer("allow");
		await page.waitFor("document.querySelector('[data-testid=intervention-card]')?.dataset.state === 'sent'");
		expect(await card(page, "steer")).toContain("Sent to Pi. Waiting for its reply");
		// The draft was cleared by the request that carried it.
		expect(await page.eval<string>("document.querySelector('[data-testid=composer]').value")).toBe("");
		desk.release([...desk.proposals.keys()][0]!);
		await page.waitFor("document.querySelector('[data-testid=intervention-card]')?.dataset.state === 'accepted'");
		const accepted = await card(page, "steer");
		expect(accepted).toContain("Pi accepted it. That is a reply, not proof the message was used");
		// Consumption is its own claim, not implied by acceptance: not checked, then not established when the capture says so.
		expect(accepted).toContain("Consumption: not checked");
		expect(accepted).not.toMatch(/\b(consumed|delivered|applied|worked|done|completed)\b/i);
		await page.click("[data-testid=check-evidence]");
		await page.waitFor(
			"document.querySelector('[data-testid=consumption]')?.textContent.includes('not established')",
		);
		expect(await page.text("[data-testid=consumption]")).toContain("this session store holds no proxy capture");
		desk.consumptionResult = { status: "observed", exchange: 4, captureEvent: "endo.event.c4" };
		await page.click("[data-testid=check-evidence]");
		await page.waitFor("document.querySelector('[data-testid=consumption]')?.textContent.includes('observed')");
		expect(await page.text("[data-testid=consumption]")).toContain("it does not show it helped");
		expect(
			await page.eval<string>(
				"document.querySelector('[data-testid=intervention-card] .chain li:nth-child(5)').dataset.done",
			),
		).toBe("true");
		// The conversation went on meanwhile, and the card sits where the request was made.
		session.live_(textMessage("assistant", "after the steer"));
		await refresh(page);
		await page.waitFor("document.querySelector('[data-testid=turn-assistant]')");
		const order = await page.eval<string[]>(
			"[...document.querySelectorAll('[data-testid=transcript] > li')].map(l => l.dataset.testid || l.className.split(' ').join('.'))",
		);
		expect(order.indexOf("intervention-card")).toBeLessThan(order.indexOf("turn-assistant"));
		expect(page.seen.problems).toEqual([]);
	});

	it("shows a declined, withdrawn or expired request as not sent, and never as approved when it was not", async () => {
		const { page, broker, desk, approval } = await open();
		await pairWith(page, broker);
		await page.click("[data-testid=mode-queue]");
		await fill(page, "[data-testid=composer]", "later please");
		await page.click("[data-testid=send]");
		await approval.waitForRequest();
		approval.answer("deny");
		await page.waitFor("document.querySelector('[data-testid=intervention-card]')?.dataset.state === 'refused'");
		expect(await card(page, "queue")).toContain("Not sent: it was declined in the terminal");
		expect(
			await page.eval<string>(
				"document.querySelectorAll('[data-testid=intervention-card] .chain li')[1].dataset.done",
			),
		).toBe("false");
		await fill(page, "[data-testid=composer]", "withdraw me");
		await page.click("[data-testid=send]");
		await page.waitFor("document.querySelector('[data-testid=withdraw]')");
		await page.click("[data-testid=withdraw]");
		await page.waitFor(
			"document.querySelectorAll('[data-testid=intervention-card][data-state=refused]').length === 2",
		);
		expect(await page.eval<string>("document.body.innerText")).toContain("it was withdrawn before it was approved");
		expect(desk.applyCalls).toEqual([]);
	});

	it("puts STOP in the run strip, refuses it where no authority covers it, and never calls a run stopped", async () => {
		const { page, broker, session, desk, approval } = await open();
		// Unpaired, it is shown disabled with the reason; the message composer does not carry it.
		expect(await page.eval<boolean>("!!document.querySelector('[data-testid=run-strip] [data-testid=stop]')")).toBe(
			true,
		);
		expect(await page.eval<boolean>("document.querySelector('[data-testid=stop]').disabled")).toBe(true);
		expect(await page.text("[data-testid=run-strip]")).toContain("Pair this page to request a stop");
		await pairWith(page, broker);
		expect(await page.eval<boolean>("!document.querySelector('form.composer [data-testid=stop]')")).toBe(true);
		expect(await page.text("[data-testid=run-strip-words]")).toContain("connected · run active");
		// Paired with a plain code this page holds no authority, so interruption belongs to the attached terminal and the page says so.
		expect(await page.text("[data-testid=stop]")).toBe("Request stop");
		expect(await page.eval<boolean>("document.querySelector('[data-testid=stop]').disabled")).toBe(true);
		expect(await page.text("[data-testid=stop-reason]")).toContain("Interrupt the run on the attached terminal");
		// Nothing was asked of the terminal, nothing was dispatched, and no outcome was invented.
		expect(approval.requests).toEqual([]);
		expect(desk.applyCalls).toEqual([]);
		expect(await page.eval<boolean>("!document.querySelector('[data-testid=stop-status]')")).toBe(true);
		expect(await page.eval<boolean>("!document.querySelector('[data-testid=intervention-card][data-op=stop]')")).toBe(
			true,
		);
		// Wherever the page reports on the run, an open run is never called stopped.
		const surface = await page.eval<string>(
			"[...document.querySelectorAll('[data-testid=run-strip], [data-testid=intervention-card]')].map(e => e.innerText).join('\\n')",
		);
		expect(surface).not.toMatch(/\b(stopped|completed|done|ended successfully|succeeded)\b/i);
		// With no run open the control is gone, not disabled.
		session.runActive = false;
		await refresh(page);
		await page.waitFor("!document.querySelector('[data-testid=stop]')");
		expect(page.seen.problems).toEqual([]);
	});

	it("interrupts through the broker's own route, keeps acceptance apart from the run's end, and offers no withdrawal", async () => {
		const { page, broker, desk, approval, session } = await open(1440, 900, { authority: "everyday" });
		await pairWithAuthority(page, broker);
		// Under a covering authority the interruption is one operator act with no terminal question, and the page says which.
		expect(await page.text("[data-testid=stop]")).toBe("Stop");
		expect(await page.text("[data-testid=stop-reason]")).toContain("without a terminal approval");
		expect(await page.eval<string>("document.querySelector('[data-testid=stop]').dataset.turn")).toBe(session.runId);
		await page.click("[data-testid=stop]");
		await page.waitFor("document.querySelector('[data-testid=stop-status]')?.dataset.state === 'pending'");
		expect(await page.text("[data-testid=stop-status]")).toContain("waiting for acknowledgement");
		desk.release(desk.applyCalls[0]!);
		await page.waitFor("document.querySelector('[data-testid=stop-status]')?.dataset.state === 'accepted'");
		const asked = await page.text("[data-testid=stop-status]");
		expect(asked).toContain("the runtime accepted it");
		// Acceptance is not the run's end: the one word this must never carry is "interrupted" before the run was seen to end.
		expect(asked).not.toContain("Interrupted");
		expect(approval.requests).toEqual([]);
		expect(desk.applyCalls).toHaveLength(1);
		// Nothing on the page withdraws a request it has already made: the run's own end decides, and the terminal remains the other door.
		expect(await page.eval<boolean>("!document.querySelector('[data-testid=stop-withdraw]')")).toBe(true);
		const surface = await page.eval<string>(
			"[...document.querySelectorAll('[data-testid=run-strip], [data-testid=intervention-card]')].map(e => e.innerText).join('\\n')",
		);
		expect(surface).not.toMatch(/\b(stopped|completed|done|succeeded)\b/i);
		// Dismissing the outcome returns the strip to the control for the run that is still open.
		await page.click("[data-testid=stop-dismiss]");
		await page.waitFor("!document.querySelector('[data-testid=stop-status]')");
		expect(await page.text("[data-testid=stop]")).toBe("Stop");
		expect(page.seen.problems).toEqual([]);
	});

	it("explains a capability the runtime does not admit, and offers no control for a session that is not connected", async () => {
		const { page, broker, desk, session } = await open();
		desk.admitted.steer = "steering.steer is not admitted by conformance evidence for this runtime";
		await pairWith(page, broker);
		await refresh(page);
		await page.click("[data-testid=mode-steer]");
		await page.waitFor("document.querySelector('[data-testid=composer-hint]').textContent.includes('not admitted')");
		expect(await page.text("[data-testid=composer-hint]")).toContain(
			"steering.steer is not admitted by conformance evidence",
		);
		expect(await page.eval<boolean>("document.querySelector('[data-testid=send]').disabled")).toBe(true);
		expect(await page.text("[data-testid=offer-steer]")).toContain("unavailable");
		expect(await page.text("[data-testid=offer-queue]")).toContain("available");
		session.live = false;
		await refresh(page);
		await page.waitFor(
			"document.querySelector('[data-testid=run-strip-words]').textContent.startsWith('disconnected')",
		);
		expect(await page.eval<boolean>("!document.querySelector('[data-testid=stop]')")).toBe(true);
		expect(await page.text("[data-testid=offer-stop]")).toContain("unavailable");
	});

	it("forgets the text it sent when the session ends, while the card stays", async () => {
		const { page, broker, session, desk, approval } = await open();
		await pairWith(page, broker);
		await page.click("[data-testid=mode-steer]");
		await fill(page, "[data-testid=composer]", "PRIVATE-STEER-TEXT");
		await page.click("[data-testid=send]");
		await approval.waitForRequest();
		approval.answer("allow");
		await page.waitFor("document.querySelector('[data-testid=intervention-card]')?.dataset.state === 'sent'");
		desk.release([...desk.proposals.keys()][0]!);
		await page.waitFor("document.querySelector('[data-testid=intervention-card]')?.dataset.state === 'accepted'");
		expect(await card(page, "steer")).toContain("PRIVATE-STEER-TEXT");
		session.live = false;
		await refresh(page);
		await page.waitFor(
			"document.querySelector('[data-testid=run-strip-words]').textContent.startsWith('disconnected')",
		);
		await page.waitFor("!document.body.innerText.includes('PRIVATE-STEER-TEXT')");
		expect(await page.eval<boolean>("!!document.querySelector('[data-testid=intervention-card]')")).toBe(true);
	});

	it("exposes no live control on a recording, even one whose last recorded state is a running run", async () => {
		const { page, broker } = await open(1440, 900, { running: false, root: historicalRunningStore() });
		await pairWith(page, broker);
		// Choose a recorded session in the rail: the conversation and its controls give way to the recording.
		await page.eval(
			"(() => { const b = [...document.querySelectorAll('[data-session-row]')].find(e => !e.matches('[data-testid=live-row]')); b.click(); })()",
		);
		await page.waitFor("document.querySelector('[data-testid=activity-title]')");
		for (const hidden of ["stop", "composer", "send", "mode-steer", "mode-queue", "intervention-card", "withdraw"])
			expect(await page.eval<boolean>(`!document.querySelector('[data-testid=${hidden}]')`), hidden).toBe(true);
		expect(await page.eval<boolean>("!document.querySelector(\"form[aria-label='Message to agent']\")")).toBe(true);
		expect(page.seen.problems).toEqual([]);
	});

	it("sends a steer on Ctrl+Enter only, and does not overflow at 1440, 1024, 768 and 420 pixels with a request open", async () => {
		for (const width of [1440, 1024, 768, 420]) {
			const { page, broker, approval } = await open(width, 900);
			await pairWith(page, broker);
			await page.click("[data-testid=mode-steer]");
			await fill(page, "[data-testid=composer]", "a long steering message ".repeat(12));
			await page.eval(
				"document.querySelector('[data-testid=composer]').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))",
			);
			await settle(150);
			expect(approval.requests, `${width}px: Enter alone sends nothing`).toEqual([]);
			await page.eval(
				"document.querySelector('[data-testid=composer]').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true, cancelable: true }))",
			);
			await approval.waitForRequest();
			await page.waitFor("document.querySelector('[data-testid=intervention-card]')");
			expect(
				await page.eval<boolean>("document.documentElement.scrollWidth <= document.documentElement.clientWidth"),
				`${width}px`,
			).toBe(true);
			expect(page.seen.problems, `${width}px`).toEqual([]);
		}
	}, 60_000);

	it("keeps STOP available while a steer awaits approval, and the interruption supersedes it", async () => {
		// Strict grants an authority over interruption alone, so the steer still waits for the terminal and STOP need not.
		const { page, broker, approval } = await open(1440, 900, { authority: "strict" });
		await pairWithAuthority(page, broker);
		await page.click("[data-testid=mode-steer]");
		await fill(page, "[data-testid=composer]", "also mention the tests");
		await page.click("[data-testid=send]");
		await approval.waitForRequest();
		await page.waitFor(
			"document.querySelector('[data-testid=intervention-card]')?.dataset.state === 'awaiting-approval'",
		);
		// The steer holds the terminal, and STOP is still there: a reduction never queues behind an unapproved send.
		expect(await page.eval<boolean>("!document.querySelector('[data-testid=stop]').disabled")).toBe(true);
		expect(await page.text("[data-testid=stop]")).toBe("Stop");
		await page.click("[data-testid=stop]");
		// The cancelled request is still in the conversation, said plainly, and was never approved or sent.
		await page.waitFor(
			"document.querySelector('[data-testid=intervention-card][data-op=steer]')?.dataset.state === 'refused'",
		);
		const steer = await card(page, "steer");
		expect(steer).toContain(
			"a stop was requested while it was still waiting for approval, so it was cancelled and never sent",
		);
		expect(
			await page.eval<string>(
				"document.querySelector('[data-testid=intervention-card][data-op=steer] .chain li:nth-child(2)').dataset.done",
			),
		).toBe("false");
		// The interruption itself needed no terminal question: the authority covered it, and only the steer was ever asked.
		await page.waitFor("document.querySelector('[data-testid=stop-status]')?.dataset.state === 'pending'");
		const asked2 = await page.text("[data-testid=stop-status]");
		expect(asked2).toContain("waiting for acknowledgement");
		expect(asked2).not.toContain("Interrupted ·");
		expect(approval.requests.map((r) => r.operation)).toEqual(["steer"]);
		// The page offers nothing that approves anything.
		expect(
			await page.eval<boolean>(
				"![...document.querySelectorAll('button')].some(b => /approve|authori[sz]e|confirm/i.test(b.textContent))",
			),
		).toBe(true);
		expect(page.seen.problems).toEqual([]);
	});

	it("shows a check while it runs, and an incomplete one as establishing nothing about the message", async () => {
		const { page, broker, desk, approval, hold } = await open();
		await pairWith(page, broker);
		await page.click("[data-testid=mode-steer]");
		await fill(page, "[data-testid=composer]", "look again");
		await page.click("[data-testid=send]");
		await approval.waitForRequest();
		approval.answer("allow");
		await page.waitFor("document.querySelector('[data-testid=intervention-card]')?.dataset.state === 'sent'");
		desk.release([...desk.proposals.keys()][0]!);
		await page.waitFor("document.querySelector('[data-testid=intervention-card]')?.dataset.state === 'accepted'");

		hold.held = true;
		desk.steps = [{ status: "scanning", scanned: { requests: 64, bytes: 64000 }, total: 500 }];
		desk.consumptionResult = {
			status: "incomplete",
			reason:
				"1 captured request could not be inspected (unreadable, or over the per-request limit); the message was not found in the others",
			scanned: { requests: 500, bytes: 500000 },
			total: 500,
		};
		await page.click("[data-testid=check-evidence]");
		await page.waitFor("document.querySelector('[data-testid=consumption]')?.textContent.includes('checking')");
		expect(await page.text("[data-testid=consumption]")).toContain("Starting: nothing has been read yet");
		hold.step();
		await new Promise((r) => setTimeout(r, 50));
		await refresh(page);
		await page.waitFor("document.querySelector('[data-testid=consumption]')?.textContent.includes('Read 64 of 500')");
		const running = await page.text("[data-testid=consumption]");
		expect(running).toContain("Read 64 of 500 captured requests so far");
		expect(running).toContain("Nothing is established yet");
		expect(await page.eval<boolean>("document.querySelector('[data-testid=check-evidence]').disabled")).toBe(true);
		hold.release();
		await page.waitFor("document.querySelector('[data-testid=consumption-incomplete]')");
		const incomplete = await page.text("[data-testid=consumption]");
		expect(incomplete).toContain("check incomplete");
		expect(incomplete).toContain("This does not show the message was not used");
		expect(incomplete).not.toContain("not established");
		expect(
			await page.eval<string>(
				"document.querySelector('[data-testid=intervention-card] .chain li:nth-child(5)').dataset.done",
			),
		).toBe("false");
		expect(await page.eval<boolean>("document.querySelector('[data-testid=check-evidence]').disabled")).toBe(false);
		expect(page.seen.problems).toEqual([]);
	});
});
