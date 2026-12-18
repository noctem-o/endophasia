import { appendFileSync, mkdirSync, renameSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { WorkbenchBrokerV0 } from "../adapters/pi/workbench.ts";
import { loadEndoStudioUiFilesV0 } from "../cockpit-http/studio-ui.ts";
import { endoEventStreamPathV0 } from "../storage/event-stream-path.ts";
import { endoStoreFormatPathsV0 } from "../storage/store-format.ts";
import {
	attachEndoEventStoreWriterV0,
	initEndoEventStoreV0,
	migrateEndoEventStoreV0,
} from "../storage/store-format-write.ts";
import { Browser, findBrowser, type Page } from "./cockpit-browser.ts";
import { ATTACHMENT, ingestAll, removeTempRoots, seedRegistry, tempRoot } from "./cockpit-fixtures.ts";
import { serve, stopServers } from "./cockpit-http-fixtures.ts";
import { OTHER_KEY } from "./cockpit-keyed.ts";
import { concurrentEvent } from "./helpers/concurrent-event-fixture.ts";
import { ensureSharedStudioUiDir } from "./helpers/studio-ui-build.ts";
import { comparePiEvents } from "./studio-compare-fixtures.ts";
import { Approval, FakeSession } from "./workbench-fixtures.ts";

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

const earlySession = `endo.session.${ATTACHMENT}`;
const targetSession = "endo.session.pi.fake-session-1";
const targetPosition = 111;

function seedHandoffStream(root: string, first = targetPosition) {
	const writer = attachEndoEventStoreWriterV0(root, ATTACHMENT);
	try {
		for (let i = 1; i < first; i++) writer.store.ingest(concurrentEvent(ATTACHMENT, i));
		for (const event of comparePiEvents("baseline", targetSession))
			writer.store.ingest({ ...event, derivedFrom: [] });
		for (let i = 1_000; i < 1_070; i++) writer.store.ingest(concurrentEvent(ATTACHMENT, i));
	} finally {
		writer.close();
	}
}

const chooseStream = (page: Page, attachment: string) =>
	page.eval(`(() => {
		const picker = document.querySelector(".develop-stream-picker select");
		picker.value = ${JSON.stringify(`attachment:${attachment}`)};
		picker.dispatchEvent(new Event("change", { bubbles: true }));
	})()`);

async function openRecording(page: Page) {
	await page.waitFor("document.querySelector('.develop-stream-picker select')");
	await chooseStream(page, ATTACHMENT);
	await selectTargetRecording(page);
	await page.waitFor("document.querySelector('[data-testid=open-observe]')");
}

const targetRow =
	"[...document.querySelectorAll('[data-session-row]')].find(row => row.textContent.startsWith('pi.fake-session-1'))";
async function selectTargetRecording(page: Page) {
	await page.waitFor(targetRow);
	await page.eval(`${targetRow}.click()`);
}

async function openConcurrent(root: string, workbench?: WorkbenchBrokerV0) {
	const ui = loadEndoStudioUiFilesV0(await ensureSharedStudioUiDir());
	const server = await serve(root, { ui, workbench, readBudget: { duty: 1, burstMs: 1e6 } });
	const page = await browser!.open();
	await page.goto(`${server.baseUrl}/`);
	await page.waitFor("document.querySelector('.stream-select button')");
	await page.settled();
	return page;
}

suite("Concurrent Studio Observe", () => {
	it("browses the locally verified prefix when a committed sibling log is missing", async () => {
		const root = tempRoot();
		initEndoEventStoreV0(root);
		const missing = "codex.concurrent";
		const pi = attachEndoEventStoreWriterV0(root, ATTACHMENT);
		const codex = attachEndoEventStoreWriterV0(root, missing);
		try {
			for (let i = 1; i <= 44; i++) pi.store.ingest(concurrentEvent(ATTACHMENT, i));
			codex.store.ingest({
				...concurrentEvent(missing),
				producer: `codex-app-server:${missing}`,
				kind: "codex.turn-started",
			});
		} finally {
			codex.close();
			pi.close();
		}
		const log = endoEventStreamPathV0(root, { kind: "attachment", attachmentId: missing });
		renameSync(dirname(log), join(root, "withheld-attachment"));
		const page = await openConcurrent(root);
		try {
			await page.click(".stream-select li:nth-child(2) button");
			await page.waitFor("document.querySelector('#stream-timeline select, #stream-timeline .note-warn')");
			expect(
				await page.eval("[...document.querySelectorAll('.stream-events li code')].map(x => x.textContent)"),
			).toEqual(Array.from({ length: 44 }, (_, index) => `#${index + 1}`));
			expect(await page.text("#stream-timeline")).toContain("Global verification unavailable · local complete");
			expect(await page.text(".stream-select li:first-child")).toContain("committed-log-loss");
			if (screenshots) writeFileSync(join(screenshots, "observe-local-sibling.png"), await page.screenshot());

			await page.click(".stream-select li:first-child button");
			await page.waitFor("document.querySelector('#stream-timeline .note-warn')");
			expect(await page.text("#stream-timeline")).toContain("local incomplete-uncertain");
			expect(await page.text("#stream-timeline")).toContain("committed-log-loss");
			expect(await page.text("#stream-timeline .note-warn")).toBe("Verified timeline unavailable.");
			expect(await page.eval("document.querySelector('.stream-events li')")).toBe(null);
			if (screenshots) writeFileSync(join(screenshots, "observe-missing-sibling.png"), await page.screenshot());
		} finally {
			await page.close();
		}
	});

	it.each(["recorded", "live"] as const)("opens the %s session beyond the first stream page", async (kind) => {
		const root = tempRoot();
		initEndoEventStoreV0(root);
		seedHandoffStream(root);
		const workbench =
			kind === "live"
				? new WorkbenchBrokerV0({
						session: new FakeSession(),
						key: OTHER_KEY,
						attachment: ATTACHMENT,
						approver: new Approval().approver,
					})
				: undefined;
		const page = await openConcurrent(root, workbench);
		try {
			await page.click("button[data-workspace=develop]");
			if (kind === "recorded") {
				await openRecording(page);
				await page.click("[data-testid=open-observe]");
			} else {
				await page.waitFor("document.querySelector('[data-testid=live-observe]')");
				await page.click("[data-testid=live-observe]");
			}
			await page.waitFor("document.querySelector('.stream-events li')");
			expect(await page.text(".stream-events li")).toContain(`#${targetPosition}`);
			expect(await page.text("#stream-timeline")).toContain(targetSession);
			expect(await page.text(".stream-events")).not.toContain(earlySession);
			expect(await page.eval("document.querySelector('#stream-timeline select')?.value")).toBe(targetSession);
			expect(
				page.seen.requests.filter((url) => url.includes(`/streams/attachment:${ATTACHMENT}/snapshot`)),
			).toHaveLength(1);
			if (screenshots) writeFileSync(join(screenshots, `observe-${kind}-handoff.png`), await page.screenshot());
			await page.click("#stream-timeline button:last-of-type");
			await page.waitFor(
				"document.querySelector('#stream-timeline')?.textContent.includes('No verified entries for the selected session')",
			);
			expect(await page.eval("document.querySelector('#stream-timeline select')?.value")).toBe(targetSession);
			expect(await page.eval("document.querySelector('.stream-events li')")).toBe(null);
		} finally {
			await page.close();
		}
	});

	it("does not silently relocate a recorded handoff when its first position changed", async () => {
		const root = tempRoot();
		initEndoEventStoreV0(root);
		seedHandoffStream(root);
		const page = await openConcurrent(root);
		try {
			await page.click("button[data-workspace=develop]");
			await openRecording(page);
			rmSync(root, { recursive: true, force: true });
			initEndoEventStoreV0(root);
			seedHandoffStream(root, targetPosition + 1);
			await page.click("[data-testid=open-observe]");
			await page.waitFor("document.querySelector('#stream-timeline .note-warn, .stream-events li')");
			expect(await page.text("#stream-timeline .note-warn")).toContain("Handoff unavailable");
			expect(await page.eval("document.querySelector('.stream-events li')")).toBe(null);
		} finally {
			await page.close();
		}
	});

	it("does not show another session when the live broker's session has no located stream position", async () => {
		const root = tempRoot();
		initEndoEventStoreV0(root);
		seedHandoffStream(root);
		const session = new FakeSession();
		session.piSessionId = "not-recorded";
		const workbench = new WorkbenchBrokerV0({
			session,
			key: OTHER_KEY,
			attachment: ATTACHMENT,
			approver: new Approval().approver,
		});
		const page = await openConcurrent(root, workbench);
		try {
			await page.click("button[data-workspace=develop]");
			await page.waitFor("document.querySelector('[data-testid=live-observe]')");
			await page.click("[data-testid=live-observe]");
			await page.waitFor("document.querySelector('#stream-timeline .note-warn, .stream-events li')");
			expect(await page.text("#stream-timeline")).toContain("Handoff unavailable");
			expect(await page.eval("document.querySelector('.stream-events li')")).toBe(null);
			if (screenshots) writeFileSync(join(screenshots, "observe-handoff-unavailable.png"), await page.screenshot());
			await page.click("#stream-timeline button");
			await page.waitFor("document.querySelector('.stream-events li')");
			expect(await page.text(".stream-events li")).toContain(earlySession);
		} finally {
			await page.close();
		}
	});

	it("adds a new attachment on Develop refresh without dropping the selected stream", async () => {
		const root = tempRoot();
		initEndoEventStoreV0(root);
		seedHandoffStream(root);
		const page = await openConcurrent(root);
		try {
			await page.click("button[data-workspace=develop]");
			await page.waitFor(
				"document.querySelector('.develop-stream-picker select') && !document.querySelector('#develop-refresh').disabled",
			);
			await chooseStream(page, ATTACHMENT);
			await page.waitFor(
				"document.querySelector('[data-session-row]') && !document.querySelector('#develop-refresh').disabled",
			);
			await selectTargetRecording(page);
			await page.waitFor(
				"document.querySelector('[data-testid=activity-title]') && !document.querySelector('#develop-refresh').disabled",
			);
			await page.click("#develop-refresh");
			await page.waitFor("!document.querySelector('#develop-refresh').disabled");
			expect(await page.text("[data-testid=activity-title]")).toBe("pi.fake-session-1");
			const added = attachEndoEventStoreWriterV0(root, "pi.second");
			try {
				added.store.ingest(concurrentEvent("pi.second"));
			} finally {
				added.close();
			}
			expect(await page.eval("document.querySelector('.develop-stream-picker select').options.length")).toBe(2);
			await page.click("#develop-refresh");
			await page.waitFor("document.querySelector('.develop-stream-picker select').options.length === 3");
			expect(await page.eval("document.querySelector('.develop-stream-picker select').value")).toBe(
				`attachment:${ATTACHMENT}`,
			);
			await page.waitFor("!document.querySelector('#develop-refresh').disabled");
			expect(await page.eval(`${targetRow} !== undefined`)).toBe(true);
			if (screenshots) writeFileSync(join(screenshots, "develop-refreshed-inventory.png"), await page.screenshot());
			await chooseStream(page, "pi.second");
			await page.waitFor(
				"document.querySelector('.develop-stream-picker select').value === 'attachment:pi.second' && !document.querySelector('#develop-refresh').disabled",
			);
			if (screenshots) writeFileSync(join(screenshots, "develop-new-attachment.png"), await page.screenshot());
		} finally {
			await page.close();
		}
	});

	it("makes an initial Develop inventory failure visible and recovers in place on reload", async () => {
		const root = tempRoot();
		initEndoEventStoreV0(root);
		seedHandoffStream(root);
		const page = await openConcurrent(root);
		try {
			await page.block(["*/api/v0/streams"]);
			await page.click("button[data-workspace=develop]");
			await page.waitFor(
				"document.querySelector('#develop-refresh') && !document.querySelector('#develop-refresh').disabled",
			);
			expect(await page.text("#main")).toContain("Attachment inventory unavailable");
			expect(await page.text("#main")).not.toContain("No recorded sessions");
			if (screenshots)
				writeFileSync(join(screenshots, "develop-inventory-unavailable.png"), await page.screenshot());
			await page.block([]);
			await page.click("#develop-refresh");
			await page.waitFor("document.querySelector('.develop-stream-picker select')");
			expect(await page.text("#main")).not.toContain("Attachment inventory unavailable");
		} finally {
			await page.close();
		}
	});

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
			// Recency is stated as recency: a closed, complete history is not made to look invalid by its age (DEFICIENCIES.md, the
			// operator read an earlier "Stale" label as "outdated" and avoided valid evidence).
			expect(await page.text("#stream-discovery")).toContain("newest event");
			expect(await page.text("#stream-discovery")).not.toContain("Stale");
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

/** One terminal's Studio: a broker for one attachment, and no attachment directory (that is the joined Studio). */
const oneTerminal = () =>
	new WorkbenchBrokerV0({
		session: new FakeSession(),
		key: OTHER_KEY,
		attachment: ATTACHMENT,
		approver: new Approval().approver,
	});
const SESSIONS = "#develop-sessions";
const READ_DONE = "document.querySelector('#develop-refresh:enabled')";
const says = (text: string) => `document.querySelector("${SESSIONS}")?.textContent.includes(${JSON.stringify(text)})`;
/** The recording's own row: the live row names the same session, so it is told apart by what it is. */
const RECORDED_ROW =
	"[...document.querySelectorAll('[data-testid=session-row][data-qualification=inspectable]')].find(row => row.textContent.startsWith('pi.fake-session-1'))";
const rail = (key: string) => `[data-testid=rail-item][data-attachment-id="recording:${key}"]`;
const sessionReads = (page: Page) =>
	page.seen.requests
		.map((url) => new URL(url).pathname)
		.filter((path) => path.endsWith("/develop/sessions"))
		.map((path) => path.slice(path.indexOf("/api/v0/")));

async function openDevelop(root: string, blocked: string[] = [], workbench?: WorkbenchBrokerV0) {
	const ui = loadEndoStudioUiFilesV0(await ensureSharedStudioUiDir());
	const server = await serve(root, { ui, workbench, readBudget: { duty: 1, burstMs: 1e6 } });
	const page = await browser!.open();
	await page.block(blocked);
	await page.goto(`${server.baseUrl}/`);
	await page.settled();
	if (!(await page.eval<boolean>("Boolean(document.querySelector('[data-testid=develop]'))")))
		await page.click("button[data-workspace=develop]");
	if (workbench !== undefined) await page.waitFor("document.querySelector('[data-testid=live-row]')");
	await page.waitFor(READ_DONE);
	return page;
}

suite("DEVELOP on a single terminal's per-attachment store", () => {
	it("asks for a recording, reads the chosen stream, and still reports one that cannot be read", async () => {
		const root = tempRoot();
		initEndoEventStoreV0(root);
		seedHandoffStream(root, 3);
		const other = attachEndoEventStoreWriterV0(root, "pi.unreadable");
		try {
			other.store.ingest(concurrentEvent("pi.unreadable"));
		} finally {
			other.close();
		}
		const page = await openDevelop(root, [], oneTerminal());
		try {
			await page.waitFor(says("Select a recording"));
			expect(await page.text("#main")).not.toContain("unopenable");
			expect(await page.text("#main")).not.toContain("Recorded sessions unavailable");
			expect(sessionReads(page)).toEqual([]);

			await page.click(rail(`attachment:${ATTACHMENT}`));
			await page.waitFor(RECORDED_ROW);
			expect(await page.text(SESSIONS)).not.toContain("unopenable");

			const log = endoEventStreamPathV0(root, { kind: "attachment", attachmentId: "pi.unreadable" });
			renameSync(log, join(root, "withheld-synthetic-stream"));
			await page.click(rail("attachment:pi.unreadable"));
			await page.waitFor(says("Recorded sessions unavailable"));
			expect(await page.text("[data-testid=develop-source-note]")).toContain("unopenable");
			expect(sessionReads(page)).toEqual([
				`/api/v0/streams/attachment:${ATTACHMENT}/develop/sessions`,
				"/api/v0/streams/attachment:pi.unreadable/develop/sessions",
			]);
		} finally {
			await page.close();
		}
	});

	it.each([
		["one terminal's", oneTerminal],
		["the read-only", () => undefined],
	])("offers the recording on %s page when the first snapshot never said the store's format", async (_, host) => {
		const root = tempRoot();
		initEndoEventStoreV0(root);
		seedHandoffStream(root, 3);
		const page = await openDevelop(root, ["*/api/v0/snapshot*"], host());
		try {
			await page.waitFor(says("Select a recording"));
			expect(await page.text("#main")).not.toContain("unopenable");
			expect(sessionReads(page)).toEqual([]);
			await chooseStream(page, ATTACHMENT);
			await page.waitFor(RECORDED_ROW);
		} finally {
			await page.close();
		}
	});

	it.each(["rail", "picker"])("reads a migrated store's earlier log when it is chosen in the %s", async (control) => {
		const root = tempRoot();
		ingestAll(root, comparePiEvents("baseline", targetSession));
		migrateEndoEventStoreV0(root, true);
		const page = await openDevelop(root, [], oneTerminal());
		try {
			await page.waitFor(says("Select a recording"));
			expect(await page.eval("document.querySelector('.develop-stream-picker select').value")).toBe("");
			expect(
				await page.eval(
					"document.querySelector('[data-testid=rail-item][data-attachment-kind=recording][data-viewed=true]')",
				),
			).toBe(null);
			if (control === "rail") await page.click(rail("legacy"));
			else
				await page.eval(`(() => {
					const picker = document.querySelector(".develop-stream-picker select");
					picker.value = "legacy";
					picker.dispatchEvent(new Event("change", { bubbles: true }));
				})()`);
			await page.waitFor(RECORDED_ROW);
			expect(sessionReads(page)).toEqual(["/api/v0/streams/legacy/develop/sessions"]);
		} finally {
			await page.close();
		}
	});

	it("still reads a legacy store without asking for a stream", async () => {
		const root = tempRoot();
		ingestAll(root, comparePiEvents("baseline", targetSession));
		const page = await openDevelop(root, [], oneTerminal());
		try {
			await page.waitFor(RECORDED_ROW);
			expect(sessionReads(page)).toEqual(["/api/v0/develop/sessions"]);
			expect(page.seen.requests.filter((url) => url.endsWith("/api/v0/streams"))).toEqual([]);
		} finally {
			await page.close();
		}
	});

	it("tells the read-only page's activity pane to choose a recording, not to press a button that reads nothing", async () => {
		const root = tempRoot();
		initEndoEventStoreV0(root);
		seedHandoffStream(root, 3);
		const page = await openConcurrent(root);
		try {
			await page.click("button[data-workspace=develop]");
			await page.waitFor(says("Select a recording"));
			expect(await page.text("[data-testid=activity-empty]")).toContain("Select a recording");
			expect(await page.text("[data-testid=activity-empty]")).not.toContain("press Read sessions");
		} finally {
			await page.close();
		}
	});
});
