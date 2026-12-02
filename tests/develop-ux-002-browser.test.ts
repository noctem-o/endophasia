// DEVELOP-UX-002 in a real browser, served by the real broker over the real HTTP guards (a stand-in session, a hand-resolved terminal).
// What the page shows of the mode, of the execution boundary and of the session authority — read from `GET authority`, which is the route
// that serves them (docs/designs/develop-control-plane-everyday.md §0.3) — the everyday loop (pair once, send repeatedly, interrupt, give
// up), a reload that does not renew anything, and an Everyday launch on a host with no execution boundary, which is Strict and says why.
//
// The enforced boundary here is a STAND-IN the test constructs: it makes the broker's authority path reachable. It confines nothing,
// and nothing in this file is evidence of containment.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { PiAttachmentV0 } from "../adapters/pi/attachment.ts";
import { PiInterventionDeskV0 } from "../adapters/pi/intervention.ts";
import { WorkbenchBrokerV0, type WorkbenchControlOptionsV0 } from "../adapters/pi/workbench.ts";
import { hostExecutionProtectionV0 } from "../cli/execution-protection.ts";
import { loadEndoStudioUiFilesV0 } from "../cockpit-http/studio-ui.ts";
import type { EndoExecutionProtectionStatusV0 } from "../runtime/contracts/execution-protection.ts";
import { Browser, findBrowser, type Page } from "./cockpit-browser.ts";
import { event, ingestAll, removeTempRoots, tempRoot } from "./cockpit-fixtures.ts";
import { serve, stopServers } from "./cockpit-http-fixtures.ts";
import { OTHER_KEY } from "./cockpit-keyed.ts";
import { startFakeOpenAiServer } from "./fixtures/fake-openai-server.ts";
import { Approval, FakeDesk, FakeSession, settle } from "./workbench-fixtures.ts";

const executable = findBrowser();
const scratch = mkdtempSync(join(tmpdir(), "endo-ux2-browser-"));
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

const WORKSPACE = "/work/project";
const STAND_IN: EndoExecutionProtectionStatusV0 = {
	state: "enforced",
	level: "workspace",
	mechanism: "test-stand-in.v0",
	session: "endo.session.pi.fake-session-1",
	workspaceRoot: WORKSPACE,
	limitations: [],
};

async function open(control: WorkbenchControlOptionsV0 | null, width = 1440, height = 900, exactInterrupt = true) {
	const session = new FakeSession();
	const desk = new FakeDesk(session, exactInterrupt);
	desk.hold = false;
	const approval = new Approval();
	const broker = new WorkbenchBrokerV0({
		session,
		key: OTHER_KEY,
		attachment: "pi.default",
		approver: approval.approver,
		interventions: desk,
		...(control === null ? {} : { control }),
	});
	const root = tempRoot("endo-ux2-ui-");
	ingestAll(root, [
		event(
			"harness.attached",
			{},
			{ session: "endo.session.pi.fake-session-1", producer: "pi-rpc-adapter:pi.default" },
		),
	]);
	const server = await serve(root, { ui, workbench: broker, readBudget: { duty: 1, burstMs: 1e6 } });
	const page = await browser.open(width, height);
	tabs.push(page);
	const enter = async (tab = page) => {
		await tab.goto(`${server.baseUrl}/`);
		await tab.settled();
		await tab.click("button[data-workspace=develop]");
		// On a narrow screen DEVELOP starts at the session list: the conversation, and the strip above its input, are one stage away.
		if (width < 1024) {
			await tab.waitFor("document.querySelector('[data-testid=live-row]')");
			await tab.click("[data-testid=live-row]");
		}
		await tab.waitFor("document.querySelector('[data-testid=authority][data-protection]')");
	};
	await enter();
	return { page, session, desk, approval, broker, server, enter };
}
const everyday = (): WorkbenchControlOptionsV0 => ({
	mode: "everyday",
	workspaceRoot: WORKSPACE,
	protection: { observe: () => STAND_IN },
});
const fill = (page: Page, selector: string, value: string) =>
	page.eval(
		`(() => { const e = document.querySelector(${JSON.stringify(selector)}); const proto = e.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype; Object.getOwnPropertyDescriptor(proto, 'value').set.call(e, ${JSON.stringify(value)}); e.dispatchEvent(new Event('input', { bubbles: true })); })()`,
	);
const pairWith = async (page: Page, code: string) => {
	await fill(page, "[data-testid=pair-code]", code);
	await page.click("[data-testid=pair-submit]");
	await page.waitFor("document.querySelector('[data-testid=composer]')");
};
const data = (page: Page, name: string) =>
	page.eval<string>(`document.querySelector('[data-testid=authority]').dataset.${name}`);
const sendPrompt = async (page: Page, text: string) => {
	await fill(page, "[data-testid=composer]", text);
	await page.waitFor("!document.querySelector('[data-testid=send]').disabled");
	await page.click("[data-testid=send]");
};

suite("Everyday in the page (a stand-in boundary: authority only, not containment)", () => {
	it.runIf(Boolean(process.env.ENDO_PI_EXECUTABLE))(
		"stops an installed Pi run with one Studio click and only a loopback fake endpoint",
		async ({ skip }) => {
			const home = tempRoot("endo-pi-guard-browser-");
			const root = join(home, "store");
			const provider = await startFakeOpenAiServer({ slowChunkMs: 100 });
			try {
				writeFileSync(
					join(home, "models.json"),
					JSON.stringify({
						providers: {
							endofake: {
								baseUrl: provider.baseUrl,
								api: "openai-completions",
								apiKey: "local",
								models: [{ id: "fake-1" }],
							},
						},
					}),
				);
				const pi = new PiAttachmentV0({
					root,
					cwd: home,
					executable: process.env.ENDO_PI_EXECUTABLE,
					env: {
						PATH: process.env.PATH ?? "",
						HOME: home,
						PI_CODING_AGENT_DIR: home,
						PI_OFFLINE: "1",
						PI_SKIP_VERSION_CHECK: "1",
						PI_TELEMETRY: "0",
					},
					provider: "endofake",
					model: "fake-1",
					tools: "none",
					workbenchRunGuard: true,
				});
				if ((await pi.identify()).fingerprint?.reported.version !== "1.7.0") return skip();
				const session = await pi.openSession();
				const approval = new Approval();
				const key = session.owner.digestKey();
				const broker = new WorkbenchBrokerV0({
					session,
					key,
					attachment: session.owner.attachment,
					approver: approval.approver,
					interventions: new PiInterventionDeskV0(session, key),
					control: { mode: "everyday", workspaceRoot: home },
				});
				try {
					const server = await serve(root, { ui, workbench: broker, readBudget: { duty: 1, burstMs: 1e6 } });
					const page = await browser.open();
					tabs.push(page);
					await page.goto(`${server.baseUrl}/`);
					await page.settled();
					await page.click("button[data-workspace=develop]");
					await page.waitFor("document.querySelector('[data-testid=pair-code]')");
					await pairWith(page, broker.issuePairingCode({ control: true }).code);
					await page.waitFor("document.querySelector('[data-testid=authority]')?.dataset.control === 'held'");
					await sendPrompt(page, "Count to forty using the disposable synthetic endpoint.");
					await expect.poll(() => provider.completionRequests().length).toBe(1);
					await page.waitFor("document.querySelector('[data-testid=stop]:enabled')");
					await page.click("[data-testid=stop]");
					await page.waitFor(
						"document.querySelector('[data-testid=stop-status]')?.dataset.state === 'confirmed-interrupted'",
					);
					expect(await page.text("[data-testid=stop-status]")).toContain("run was observed to end as aborted");
					expect(page.seen.requests.filter((url) => url.endsWith("/interrupt/request"))).toHaveLength(1);
					expect(approval.requests).toEqual([]);
					expect(page.seen.problems).toEqual([]);
				} finally {
					await broker.dispose();
					await session.close();
				}
			} finally {
				await provider.close();
			}
		},
		30_000,
	);

	it("pairs once, then sends prompt after prompt with no terminal approval, worded as authorised by the session authority", async () => {
		const { page, session, approval, broker, server } = await open(everyday());
		expect(await page.text("[data-testid=authority-mode]")).toBe("Mode: Strict");
		expect(await data(page, "control")).toBe("off");
		const issued = broker.issuePairingCode({ control: true });
		expect(issued.authority).not.toBeNull();
		// The authority the terminal granted has no deadline and no count unless the operator configured one, and the page says exactly that.
		expect(issued.authority).toMatchObject({ lifetimeMs: null, maxSends: null });
		await pairWith(page, issued.code);
		await page.waitFor("document.querySelector('[data-testid=authority]').dataset.control === 'held'");
		expect(await page.text("[data-testid=authority-mode]")).toBe("Mode: Everyday");
		const control = await page.text("[data-testid=authority-control]");
		expect(control).toBe("Session authority on · prompt, steer, queue, interrupt · no configured budget");
		expect(await data(page, "protection")).toBe("enforced");
		expect(await data(page, "profile")).toBe("none");
		// A profile is a promise the launch asked for; the boundary that is drawn beside it is what the attached process observed.
		// An enforced boundary is the expected case: it costs no line of its own, and the facts are on the section for anything reading them.
		expect(await page.eval<boolean>("!document.querySelector('[data-testid=authority-protection]')")).toBe(true);
		expect(await page.text("[data-testid=authority-scope]")).toContain(WORKSPACE);
		expect(await page.text("[data-testid=authority-scope]")).toContain("cannot be renewed or widened from this page");
		expect(await page.text("[data-testid=authority-chip]")).toContain("paired · session authority on");
		expect(await page.text("[data-testid=send]")).toBe("Send prompt");
		expect(await page.text("[data-testid=composer-hint]")).toContain("without a terminal approval");
		expect(await page.text("[data-testid=offer-prompt]")).toContain("sent under this page's session authority");
		for (let i = 1; i <= 3; i++) {
			await sendPrompt(page, `message ${i}`);
			await page.waitFor(
				`document.querySelector('[data-testid=command-card]')?.dataset.state === 'accepted' && ${JSON.stringify(session.promptCalls.length)} < 99`,
			);
			for (let n = 0; n < 100 && session.promptCalls.length < i; n++) await settle(20);
			expect(session.promptCalls).toHaveLength(i);
			// The composer is free again for the next one.
			await page.waitFor("document.querySelector('[data-testid=composer]').value === ''");
		}
		expect(session.promptCalls).toEqual(["message 1", "message 2", "message 3"]);
		// The terminal was asked nothing.
		expect(approval.requests).toEqual([]);
		const card = await page.text("[data-testid=command-card]");
		expect(card).toContain("authorised by the session authority");
		expect(card).not.toContain("approved in the terminal");
		expect(await page.eval<string>("document.querySelector('[data-testid=command-card] [data-by]').dataset.by")).toBe(
			"session-grant",
		);
		// The records agree with the page: authorised by the grant, never as typed.
		expect(
			session.records.filter((r) => r.kind === "workbench.prompt-authorized").map((r) => r.payload.confirmation),
		).toEqual(["session-authority", "session-authority", "session-authority"]);
		// Nothing of the authority is kept anywhere a reload, another tab or another origin could find it.
		expect(await page.eval<number>("localStorage.length + sessionStorage.length")).toBe(0);
		expect(await page.eval<string>("document.cookie")).toBe("");
		const grantId = String(session.records[0]!.payload.grantId);
		for (const url of page.seen.requests) {
			expect(url.startsWith(server.baseUrl)).toBe(true);
			expect(url).not.toContain(grantId);
			expect(url).not.toContain("session-grant");
		}
		expect(await page.eval<string>("location.href")).not.toContain(grantId);
		expect(page.seen.problems).toEqual([]);
	});

	it("reload retains the browser's existing authority, then cannot resurrect it after revocation", async () => {
		const { page, session, approval, broker, enter } = await open(everyday());
		await pairWith(page, broker.issuePairingCode({ control: true }).code);
		await page.waitFor("document.querySelector('[data-testid=authority]').dataset.control === 'held'");
		await enter();
		await page.waitFor("document.querySelector('[data-testid=composer]')");
		expect(await data(page, "control")).toBe("held");
		expect(await page.eval<string>("document.cookie")).toBe("");
		expect(await page.eval<number>("localStorage.length + sessionStorage.length")).toBe(0);
		await sendPrompt(page, "after the reload");
		await page.waitFor("document.querySelector('[data-testid=command-card]')?.dataset.state === 'accepted'");
		expect(session.promptCalls).toEqual(["after the reload"]);
		expect(approval.requests).toEqual([]);
		expect(broker.revokeSessionControl()).toBe(true);
		await enter();
		await page.waitFor("document.querySelector('[data-testid=composer]')");
		await page.waitFor("document.querySelector('[data-testid=authority]').dataset.control === 'off'");
		expect(await page.text("[data-testid=authority-control]")).toBe(
			"Session authority off (it ended: it was revoked in the terminal). Every request waits for the terminal.",
		);
		expect(await page.text("[data-testid=send]")).toBe("Request prompt");
		await sendPrompt(page, "after revocation");
		await page.waitFor("document.querySelector('[data-testid=command-card]')?.dataset.state === 'awaiting-approval'");
		expect((await approval.waitForRequest()).phrase).toMatch(/^APPROVE PROMPT /);
		expect(session.promptCalls).toEqual(["after the reload"]);
		expect(await page.text("[data-testid=command-card]")).toContain("approved in the terminal");
		expect(session.records.filter((r) => r.kind === "workbench.session-control-granted")).toHaveLength(1);
	});

	it("shares retained pairing across tabs in one profile, then rejects the superseded cookie in both tabs", async () => {
		const { page, session, approval, broker, enter } = await open(everyday());
		await pairWith(page, broker.issuePairingCode({ control: true }).code);
		const siblingTab = await browser.open();
		tabs.push(siblingTab);
		await enter(siblingTab);
		await siblingTab.waitFor("document.querySelector('[data-testid=authority]').dataset.control === 'held'");
		await sendPrompt(siblingTab, "one prompt from the same profile");
		await siblingTab.waitFor("document.querySelector('[data-testid=command-card]')?.dataset.state === 'accepted'");
		expect(session.promptCalls).toEqual(["one prompt from the same profile"]);
		expect(approval.requests).toEqual([]);

		const separateProfile = await Browser.launch(executable!);
		try {
			const separateTab = await separateProfile.open();
			await enter(separateTab);
			await separateTab.waitFor("document.querySelector('[data-testid=pair-code]')");
			expect(await data(separateTab, "control")).not.toBe("held");
			await pairWith(separateTab, broker.issuePairingCode({ control: true }).code);
			await separateTab.waitFor("document.querySelector('[data-testid=authority]').dataset.control === 'held'");
			for (const tab of [page, siblingTab]) {
				await enter(tab);
				await tab.waitFor("document.querySelector('[data-testid=pair-code]')");
				expect(await data(tab, "control")).not.toBe("held");
				expect(await tab.eval<boolean>("document.querySelector('[data-testid=composer]') === null")).toBe(true);
				expect(tab.seen.problems).toEqual([]);
			}
			expect(session.records.filter((r) => r.kind === "workbench.session-control-granted")).toHaveLength(2);
		} finally {
			await separateProfile.close();
		}
	});

	it("shows Pi's terminal-only fallback when its desk has no exact native target", async () => {
		const { page, session, broker, enter, desk } = await open(everyday(), 1440, 900, false);
		await pairWith(page, broker.issuePairingCode({ control: true }).code);
		expect(await page.text("[data-testid=authority-control]")).not.toContain("interrupt");
		session.runActive = true;
		await enter();
		await page.waitFor("document.querySelector('[data-testid=stop]')?.disabled");
		expect(await page.text(".stop-short")).toBe("use the attached terminal");
		expect(await page.text("[data-testid=stop-reason]")).toContain("Pi cannot interrupt an exact run from Studio");
		expect(desk.applyCalls).toEqual([]);
	});

	it("gives the session authority up from the page, and an interruption under it is one act with no terminal approval", async () => {
		const { page, session, desk, approval, broker } = await open(everyday());
		await pairWith(page, broker.issuePairingCode({ control: true }).code);
		await page.waitFor("document.querySelector('[data-testid=authority]').dataset.control === 'held'");
		session.runActive = true;
		await page.waitFor("!document.querySelector('#workbench-refresh').disabled");
		await page.click("#workbench-refresh");
		await page.waitFor(
			"document.querySelector('[data-testid=stop]') && !document.querySelector('[data-testid=stop]').disabled",
		);
		expect(await page.text("[data-testid=stop]")).toBe("Stop");
		expect(await page.text("[data-testid=stop-reason]")).toContain("without a terminal approval");
		expect(await page.eval<string>("document.querySelector('[data-testid=stop]').dataset.turn")).toBe(session.runId);
		await page.click("[data-testid=stop]");
		for (let n = 0; n < 100 && desk.applyCalls.length < 1; n++) await settle(20);
		expect(desk.applyCalls).toHaveLength(1);
		// The terminal was asked nothing: the authority covered it, and the request is one operator act against the run that was open.
		expect(approval.requests).toEqual([]);
		expect(desk.authorizations[0]!.authority).toMatchObject({
			kind: "local-operator",
			confirmation: "session-authority",
		});
		expect(desk.proposals.size).toBe(1);
		expect([...desk.proposals.values()][0]!.proposal.runStartId).toBe(session.runStartId);
		// Accepted is not interrupted: the strip says which one it is, and never rounds the one up into the other.
		await page.waitFor("document.querySelector('[data-testid=stop-status]')?.dataset.state === 'accepted'");
		const asked = await page.text("[data-testid=stop-status]");
		expect(asked).toContain("the runtime accepted it");
		// The one thing it never says: that the run stopped, which only the run's own end can establish.
		expect(asked).not.toContain("Interrupted");
		await page.click("[data-testid=stop-dismiss]");
		await page.waitFor("!document.querySelector('[data-testid=stop-status]')");
		await page.click("[data-testid=authority-relinquish]");
		await page.waitFor("document.querySelector('[data-testid=authority]').dataset.control === 'off'");
		expect(await page.text("[data-testid=authority-control]")).toBe(
			"Session authority off (it ended: this page gave it up). Every request waits for the terminal.",
		);
		expect(await page.text("[data-testid=authority-chip]")).not.toContain("session authority on");
		expect(session.records.at(-1)!.payload).toMatchObject({ reason: "revoked-by-page" });
		// Still paired: the composer is there, and asks again.
		expect(await page.eval<boolean>("!!document.querySelector('[data-testid=composer]')")).toBe(true);
		expect(page.seen.problems).toEqual([]);
	});

	it("under a Strict authority the page offers interruption alone, and a prompt still waits for the terminal", async () => {
		// Strict grants an authority that covers interruption and nothing else: stopping is always a reduction, sending never is.
		const { page, session, desk, approval, broker } = await open({ ...everyday(), mode: "strict" });
		const issued = broker.issuePairingCode({ control: true });
		expect(issued.authority).toMatchObject({ operations: ["interrupt"] });
		await pairWith(page, issued.code);
		await page.waitFor("document.querySelector('[data-testid=authority]').dataset.control === 'held'");
		expect(await page.text("[data-testid=authority-control]")).toBe(
			"Session authority on · interrupt · no configured budget",
		);
		expect(await page.text("[data-testid=send]")).toBe("Request prompt");
		session.runActive = true;
		await page.click("#workbench-refresh");
		await page.waitFor(
			"document.querySelector('[data-testid=stop]') && !document.querySelector('[data-testid=stop]').disabled",
		);
		expect(await page.text("[data-testid=stop]")).toBe("Stop");
		await page.click("[data-testid=stop]");
		for (let n = 0; n < 100 && desk.applyCalls.length < 1; n++) await settle(20);
		expect(desk.applyCalls).toHaveLength(1);
		expect(approval.requests).toEqual([]);
		// The prompt is a different operation, and the authority does not cover it: once no run is open, the composer asks the terminal.
		await page.waitFor("document.querySelector('[data-testid=stop-dismiss]')");
		await page.click("[data-testid=stop-dismiss]");
		session.runActive = false;
		await page.click("#workbench-refresh");
		await sendPrompt(page, "still needs its phrase");
		expect(await page.text("[data-testid=send]")).toBe("Request prompt");
		await page.waitFor("document.querySelector('[data-testid=command-card]')?.dataset.state === 'awaiting-approval'");
		await approval.waitForRequest();
		expect(session.promptCalls).toEqual([]);
	});

	it("says when the authority has ended on the terminal's side, and the next send waits for the terminal", async () => {
		const { page, session, approval, broker } = await open(everyday());
		await pairWith(page, broker.issuePairingCode({ control: true }).code);
		await page.waitFor("document.querySelector('[data-testid=authority]').dataset.control === 'held'");
		broker.revokeSessionControl();
		// The page has not read yet: it still says Send. The broker, not the page, decides; the request waits for its phrase.
		await sendPrompt(page, "after the revoke");
		await page.waitFor("document.querySelector('[data-testid=command-card]')?.dataset.state === 'awaiting-approval'");
		expect(session.promptCalls).toEqual([]);
		await approval.waitForRequest();
		await page.waitFor("document.querySelector('[data-testid=authority]').dataset.control === 'off'");
		expect(await page.text("[data-testid=authority-control]")).toContain("it was revoked in the terminal");
		expect(await page.text("[data-testid=command-card]")).toContain(
			"Waiting for you to approve it in the attached terminal",
		);
	});
});

suite("Everyday where it cannot be in effect, and Strict", () => {
	it("an Everyday launch that asked for the workspace profile on a host that enforces nothing is Strict, and the page says exactly why", async () => {
		const { page, session, approval, broker } = await open({
			mode: "everyday",
			profile: "workspace",
			workspaceRoot: WORKSPACE,
			protection: hostExecutionProtectionV0({
				uid: () => 1000,
				writable: (path) => path === "/run/docker.sock",
				read: () => null,
			}),
		});
		expect(await page.text("[data-testid=authority-mode]")).toBe("Mode: Strict");
		expect(await data(page, "requested")).toBe("everyday");
		expect(await data(page, "effective")).toBe("strict");
		expect(await data(page, "protection")).toBe("not-enforced");
		const why = await page.text("[data-testid=authority-unavailable]");
		expect(why).toContain("Everyday was requested and is not in effect");
		expect(why).toContain("No attested execution boundary is available for this launch.");
		// What the attached process observed, including the route to root a boundary would have to hide, is the reason's own text.
		expect(await page.eval<string>("document.querySelector('[data-testid=authority-protection]').title")).toContain(
			"Docker daemon's socket",
		);
		const issued = broker.issuePairingCode({ control: true });
		// A launch that requires the workspace profile, on a host that enforces nothing: no authority, and the page says why.
		expect(issued.authority).toBeNull();
		await pairWith(page, issued.code);
		expect(await data(page, "control")).toBe("off");
		expect(await page.text("[data-testid=authority-control]")).toBe(
			"Session authority off. Every request waits for the terminal.",
		);
		expect(await page.eval<boolean>("!document.querySelector('[data-testid=authority-relinquish]')")).toBe(true);
		expect(await page.text("[data-testid=send]")).toBe("Request prompt");
		await sendPrompt(page, "needs its phrase");
		await page.waitFor("document.querySelector('[data-testid=command-card]')?.dataset.state === 'awaiting-approval'");
		await approval.waitForRequest();
		expect(session.promptCalls).toEqual([]);
		expect(session.records.map((r) => r.kind)).toEqual(["workbench.prompt-proposed"]);
		expect(page.seen.problems).toEqual([]);
	});

	it("an Everyday launch that asked for no profile is in effect on an unenforced host, and the page says nothing is enforced", async () => {
		// Nothing was promised, so nothing is broken: the mode is Everyday because no boundary was asked for, and the panel still
		// reports what the attached process observed rather than a reassuring silence.
		const { page, broker } = await open({
			mode: "everyday",
			workspaceRoot: WORKSPACE,
			protection: hostExecutionProtectionV0({
				uid: () => 1000,
				writable: (path) => path === "/run/docker.sock",
				read: () => null,
			}),
		});
		expect(await page.text("[data-testid=authority-mode]")).toBe("Mode: Strict");
		expect(await data(page, "protection")).toBe("not-enforced");
		expect(await page.text("[data-testid=authority-protection]")).toBe("· not enforced");
		expect(await page.eval<string>("document.querySelector('[data-testid=authority-protection]').title")).toContain(
			"Docker daemon's socket",
		);
		// The full statement is drawn where a covered send could act on an unenforced launch: with an authority this page holds.
		expect(await page.eval<boolean>("!document.querySelector('[data-testid=authority-limitations]')")).toBe(true);
		await pairWith(page, broker.issuePairingCode({ control: true }).code);
		await page.waitFor("document.querySelector('[data-testid=authority]').dataset.control === 'held'");
		expect(await page.text("[data-testid=authority-mode]")).toBe("Mode: Everyday");
		expect(await page.text("[data-testid=authority-limitations]")).toContain("Docker daemon's socket");
		expect(await page.eval<boolean>("!document.querySelector('[data-testid=authority-unavailable]')")).toBe(true);
		expect(broker.issuePairingCode({ control: true }).authority).not.toBeNull();
		expect(page.seen.problems).toEqual([]);
	});

	it("a Strict launch says Strict and nothing about a mode that was not asked for; it fits a phone", async () => {
		const { page, broker } = await open(null, 390, 844);
		expect(await page.text("[data-testid=authority-mode]")).toBe("Mode: Strict");
		expect(await data(page, "requested")).toBe("strict");
		expect(await page.eval<boolean>("!document.querySelector('[data-testid=authority-unavailable]')")).toBe(true);
		// Strict still grants interruption, and nothing else.
		expect(broker.issuePairingCode({ control: true }).authority).toMatchObject({ operations: ["interrupt"] });
		expect(
			await page.eval<boolean>("document.documentElement.scrollWidth <= document.documentElement.clientWidth"),
		).toBe(true);
		expect(page.seen.problems).toEqual([]);
	});
});
