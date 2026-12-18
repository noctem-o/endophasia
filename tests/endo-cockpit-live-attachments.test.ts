import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { CodexLiveControllerV0 } from "../adapters/codex/controller.ts";
import {
	type EndoLiveAttachmentRegistrationV0,
	EndoLiveAttachmentRegistryV0,
} from "../cockpit-http/live-attachments.ts";
import { startEndoCockpitServerV0 } from "../cockpit-http/server.ts";
import {
	ENDO_LIVE_ATTACHMENT_COOKIE_V0,
	ENDO_LIVE_ATTACHMENT_SELECTOR_V0,
	type EndoLiveAttachmentsV0,
} from "../protocol/live-attachments.ts";
import {
	ENDO_WORKBENCH_SESSION_INFORMATION_QUERY_V0,
	type EndoCockpitWorkbenchV0,
	type EndoWorkbenchPromptTargetV0,
	type EndoWorkbenchRunTargetV0,
	endoWorkbenchRunPinV0,
} from "../protocol/workbench-http.ts";
import { endoStoreSessionLogV0 } from "../storage/event-store-read.ts";
import { readWorkbenchStatus } from "../studio-ui/src/model/workbench-wire.ts";
import { LIVE_FIXTURE_KEY, openCodexLiveFixture, openPiLiveFixture } from "./helpers/live-attachment-fixture.ts";

const cleanups: Array<() => void | Promise<void>> = [];
afterEach(async () => {
	while (cleanups.length > 0) await cleanups.pop()!();
});
const temp = (): string => {
	const dir = mkdtempSync(join(tmpdir(), "endo-live-attachments-"));
	cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
	return dir;
};
const nonce = (n: number) => `multi_attachment_nonce_${n}`;

async function serve(root: string, registry: EndoLiveAttachmentRegistryV0) {
	const server = await startEndoCockpitServerV0({
		root,
		digestKey: LIVE_FIXTURE_KEY,
		liveAttachments: registry,
		ui: { "index.html": '<!doctype html><html lang="en"><title>fixture</title></html>' },
	});
	cleanups.push(() => server.close());
	const base = `${server.baseUrl}/api/v0`;
	const discovery = async () => (await (await fetch(`${base}/attachments`)).json()) as EndoLiveAttachmentsV0;
	const target = (selector: string) => `${base}/attachments/${selector}/workbench`;
	const call = (
		selector: string,
		route: string,
		body?: unknown,
		grant?: string,
		pin?: string,
		cookie?: string,
		idleGeneration?: string,
		runTarget?: string,
	) =>
		fetch(`${target(selector)}/${route}`, {
			method: body === undefined ? "GET" : "POST",
			headers: {
				...(body === undefined ? {} : { Origin: server.origin, "Content-Type": "application/json" }),
				...(grant === undefined ? {} : { "X-Endo-Grant": grant }),
				...(pin === undefined ? {} : { "X-Endo-Target": pin }),
				...(cookie === undefined ? {} : { Cookie: cookie }),
				...(idleGeneration === undefined ? {} : { "X-Endo-Prompt-Target": idleGeneration }),
				...(runTarget === undefined ? {} : { "X-Endo-Run-Target": runTarget }),
			},
			body: body === undefined ? undefined : JSON.stringify(body),
		});
	const status = async (selector: string, grant?: string) => {
		const response = await call(selector, "status", undefined, grant);
		expect(response.status).toBe(200);
		const seen = readWorkbenchStatus(await response.json());
		expect(seen).not.toBeNull();
		return seen!;
	};
	const pair = async (selector: string, code: string) => {
		const response = await call(selector, "pair", { code });
		expect(response.status).toBe(200);
		const retention = response.headers.get("set-cookie")!;
		expect(retention).toContain(`Path=${new URL(target(selector)).pathname}/; HttpOnly; SameSite=Strict`);
		expect(retention).toMatch(new RegExp(`^${ENDO_LIVE_ATTACHMENT_COOKIE_V0}=[A-Za-z0-9_-]{43};`));
		return { ...((await response.json()) as { grant: string }), cookie: retention.split(";")[0]! };
	};
	const idle = async (selector: string, grant: string) => {
		const response = await call(selector, "prompt/target", undefined, grant);
		expect(response.status).toBe(200);
		const seen = (await response.json()) as EndoWorkbenchPromptTargetV0;
		expect(seen.schemaVersion).toBe("endo.workbench-prompt-target.v0");
		expect(seen.idleGeneration).toMatch(/^[a-f0-9]{64}$/);
		return seen.idleGeneration!;
	};
	const run = async (selector: string, grant: string) => {
		const answer = await call(selector, "intervention/target", undefined, grant);
		expect(answer.status).toBe(200);
		const view = (await answer.json()) as EndoWorkbenchRunTargetV0;
		const pin = endoWorkbenchRunPinV0(view);
		expect(pin).toMatch(/^[a-f0-9]{64}\.[a-f0-9]{64}$/);
		return pin!;
	};
	return { base, server, discovery, call, status, pair, target, idle, run };
}

it.each(["claude-sonnet-4-6[1m]", "vendor/model@2026-12-01", "provider:model+tools"])(
	"registers and lists the model name %s, which the agent reports and the adapter keeps",
	async (model) => {
		const registry = new EndoLiveAttachmentRegistryV0();
		const launchId = "0123456789abcdef";
		const attachmentId = "acp.fixture";
		const body = {
			schemaVersion: "endo.workbench-status.v0",
			launchId,
			attachment: attachmentId,
			harness: "acp",
			connection: "connected",
			acp: { model },
		};
		const broker: EndoCockpitWorkbenchV0 = { handle: async () => ({ status: 200, body }) };
		register(registry, { attachmentId, launchId, harness: "acp", model, broker });
		expect((await registry.discover(new AbortController().signal)).attachments).toMatchObject([
			{ broker: "available", model },
		]);
	},
);

it.each(["[1m]", "model\n", "a<b>", "x".repeat(129)])("still refuses %j as a model name", (model) => {
	const broker: EndoCockpitWorkbenchV0 = { handle: async () => ({ status: 503, body: null }) };
	expect(
		new EndoLiveAttachmentRegistryV0().register({
			attachmentId: "acp.fixture",
			launchId: "0123456789abcdef",
			harness: "acp",
			model,
			broker,
		}),
	).toEqual({ ok: false, error: "invalid-registration" });
});

it.each(["acp", "codex"] as const)(
	"distinguishes a %s broker's current model from registration metadata",
	async (harness) => {
		const registry = new EndoLiveAttachmentRegistryV0();
		const launchId = "0123456789abcdef";
		const attachmentId = `${harness}.fixture`;
		let status: unknown = null;
		const broker: EndoCockpitWorkbenchV0 = { handle: async () => ({ status: 200, body: status }) };
		const entry = register(registry, { attachmentId, launchId, harness, model: "at-registration", broker });
		register(registry, {
			attachmentId: "pi.other",
			launchId: "1123456789abcdef",
			harness: "pi",
			model: "unrelated",
			broker: { handle: async () => ({ status: 503, body: null }) },
		});
		const probe = async () => (await registry.discover(new AbortController().signal)).attachments;
		const connected = {
			schemaVersion: "endo.workbench-status.v0",
			launchId,
			attachment: attachmentId,
			harness,
			connection: "connected",
		};
		expect((await probe())[0]).toMatchObject({
			broker: "unavailable",
			model: "at-registration",
			evidence: "unavailable",
		});
		status = { ...connected, [harness]: {} };
		expect((await probe())[0]).toMatchObject({ broker: "available", model: "at-registration" });
		status = { ...connected, [harness]: { model: "native-current" } };
		expect((await probe())[0]).toMatchObject({ broker: "available", model: "native-current" });
		status = { ...connected, [harness]: { model: null } };
		expect(await probe()).toMatchObject([{ broker: "available", model: null }, { model: "unrelated" }]);
		status = { ...connected, connection: "disconnected", [harness]: { model: "native-current" } };
		expect((await probe())[0]).toMatchObject({ broker: "unavailable", model: "at-registration" });
		entry.deregister();
		expect((await probe()).find((row) => row.selector === entry.selector)).toMatchObject({
			broker: "closed",
			evidence: "registration-only",
			model: "at-registration",
		});
	},
);

it("marks the served HTML exactly when the same listener mounts versioned discovery", async () => {
	const root = temp();
	const ui = { "index.html": '<!doctype html><html lang="en" data-start="develop"><title>fixture</title></html>' };
	for (const liveAttachments of [undefined, new EndoLiveAttachmentRegistryV0()]) {
		const server = await startEndoCockpitServerV0({
			root,
			digestKey: LIVE_FIXTURE_KEY,
			ui,
			...(liveAttachments === undefined ? {} : { liveAttachments }),
		});
		cleanups.push(() => server.close());
		const [page, discovery] = await Promise.all([
			fetch(`${server.baseUrl}/`),
			fetch(`${server.baseUrl}/api/v0/attachments`),
		]);
		expect(discovery.status).toBe(liveAttachments === undefined ? 404 : 200);
		const html = await page.text();
		expect(html).toContain('data-start="develop"');
		expect(html.includes('data-attachments="v0"')).toBe(discovery.status === 200);
	}
});

function register(registry: EndoLiveAttachmentRegistryV0, input: EndoLiveAttachmentRegistrationV0) {
	const registration = registry.register(input);
	if (!registration.ok) throw new Error(registration.error);
	return registration;
}

it("routes independent live Pi and Codex workbench brokers, keeps credentials separate, and confirms only the targeted native Stop", async () => {
	const root = temp();
	const piCwd = temp();
	const codexCwd = temp();
	const shared = join(root, "store");
	mkdirSync(shared);
	const piLog = join(root, "pi.log");
	const codexLog = join(root, "codex.log");
	let clock = Date.now();
	let piApprovalBarrier: (() => Promise<void>) | undefined;
	const pi = await openPiLiveFixture(
		shared,
		piCwd,
		() => clock,
		piLog,
		async () => piApprovalBarrier?.(),
	);
	cleanups.push(pi.close);
	let approvalBarrier: (() => Promise<void>) | undefined;
	const codex = await openCodexLiveFixture(
		shared,
		codexCwd,
		() => clock,
		codexLog,
		async () => approvalBarrier?.(),
	);
	cleanups.push(codex.close);
	const registry = new EndoLiveAttachmentRegistryV0({ now: () => ++clock });
	const piEntry = register(registry, {
		attachmentId: "pi.default",
		harness: "pi",
		model: "fake-1",
		launchId: pi.broker.launchId,
		displayLabel: "Pi fixture",
		recording: "available",
		broker: pi.broker,
	});
	const codexEntry = register(registry, {
		attachmentId: "codex.default",
		harness: "codex",
		launchId: codex.broker.launchId,
		displayLabel: "Codex fixture",
		recording: "available",
		broker: codex.broker,
	});
	const p = piEntry.selector;
	const c = codexEntry.selector;
	expect(p).toMatch(ENDO_LIVE_ATTACHMENT_SELECTOR_V0);
	expect(c).not.toBe(p);
	const http = await serve(shared, registry);
	const view = await http.discovery();
	expect(view).toMatchObject({
		schemaVersion: "endo.live-attachments.v0",
		sampling: "independent",
		attachments: [
			{
				attachmentId: "pi.default",
				selector: p,
				broker: "available",
				lifecycle: "idle",
				model: "fake-1",
				recording: "available",
				capabilities: { prompt: true },
				evidence: "broker-observed",
			},
			{
				attachmentId: "codex.default",
				selector: c,
				broker: "available",
				lifecycle: "idle",
				recording: "available",
				capabilities: { prompt: true, queue: false },
				evidence: "broker-observed",
			},
		],
	});
	expect(view.attachments[0]!.sampledAt).not.toBe(view.attachments[1]!.sampledAt);
	expect(await (await fetch(`${http.base}/workbench/status`)).json()).toEqual({
		schemaVersion: "endo.workbench-status.v0",
		available: false,
	});

	const piCode = pi.broker.issuePairingCode({ control: true }).code;
	const codexCode = codex.broker.issuePairingCode({ control: true }).code;
	expect((await http.call(c, "pair", { code: piCode })).status).toBe(401);
	const pa = await http.pair(p, piCode);
	expect((await http.status(c)).paired).toBe(false);
	const ca = await http.pair(c, codexCode);
	const ps = await http.status(p, pa.grant);
	const cs = await http.status(c, ca.grant);
	expect([ps.mode.effective, cs.mode.effective]).toEqual(["everyday", "strict"]);
	expect(ps.target).not.toBe(cs.target);
	const piPin = ps.target!;
	const codexPin = cs.target!;
	const piIdle = await http.idle(p, pa.grant);
	const codexIdle = await http.idle(c, ca.grant);
	const prompt = { message: "PI_FIXTURE_PRIVATE_PROMPT", nonce: nonce(1) };
	expect(
		await (await http.call(c, "prompt/propose", prompt, pa.grant, codexPin, undefined, codexIdle)).json(),
	).toEqual({ error: "grant-required" });
	expect((await http.call(c, "pair/resume", {}, undefined, undefined, pa.cookie)).status).toBe(204);
	expect(await (await http.call(p, "pair/resume", {}, undefined, undefined, pa.cookie)).json()).toMatchObject({
		grant: pa.grant,
	});
	expect((await http.call(p, "prompt/propose", prompt, ca.grant, piPin, pa.cookie, piIdle)).status).toBe(401);
	expect(await (await http.call(p, "prompt/propose", prompt, pa.grant, codexPin, undefined, piIdle)).json()).toEqual({
		error: "stale-target",
	});

	const [piSent, codexSent] = await Promise.all([
		http.call(p, "prompt/propose", prompt, pa.grant, piPin, undefined, piIdle),
		http.call(
			c,
			"prompt/propose",
			{ message: "CODEX_FIXTURE_PRIVATE_PROMPT", nonce: nonce(2) },
			ca.grant,
			codexPin,
			undefined,
			codexIdle,
		),
	]);
	expect([piSent.status, codexSent.status]).toEqual([202, 202]);
	await expect
		.poll(async () => (await http.discovery()).attachments.map((r) => r.lifecycle), { timeout: 10_000 })
		.toEqual(["working", "working"]);
	expect(pi.approved).toEqual([]);
	expect(codex.approved).toEqual(["prompt"]);
	const stopTarget = (await (await http.call(c, "interrupt/target", undefined, ca.grant)).json()) as {
		targetTurnId: string;
	};
	expect(typeof stopTarget.targetTurnId).toBe("string");
	const stop = { targetTurnId: stopTarget.targetTurnId, nonce: nonce(3) };
	const stops = await Promise.all([
		http.call(c, "interrupt/request", stop, ca.grant, codexPin),
		http.call(c, "interrupt/request", stop, ca.grant, codexPin),
	]);
	const receipts = await Promise.all(stops.map(async (response) => (await response.json()) as { requestId: string }));
	expect(receipts[0]!.requestId).toMatch(/^endo\.evidence\.intervention\.proposal\./);
	expect(receipts[1]!.requestId).toBe(receipts[0]!.requestId);
	await expect
		.poll(async () => await (await http.call(c, `interrupt/${receipts[0]!.requestId}`, undefined, ca.grant)).json(), {
			timeout: 10_000,
		})
		.toMatchObject({ state: "confirmed-interrupted", targetTurnId: stop.targetTurnId });
	expect(pi.session.runActive).toBe(true);
	const steer = { operation: "steer", message: "PI_AFTER_CODEX_STOP", nonce: nonce(4) };
	const pinnedPiRun = await http.run(p, pa.grant);
	expect(
		(await http.call(p, "intervention/propose", steer, pa.grant, piPin, undefined, undefined, pinnedPiRun)).status,
	).toBe(202);
	expect(await pi.session.waitForSettled(10_000)).toBe(true);
	const piTranscript = await (await http.call(p, "transcript", undefined, pa.grant)).text();
	const codexWire = JSON.parse(readFileSync(codexLog, "utf8")) as Array<{ msg?: { method?: string } }>;
	expect(piTranscript).toContain("PI_AFTER_CODEX_STOP");
	expect(piTranscript).toContain("PI_FIXTURE_PRIVATE_PROMPT");
	expect(piTranscript).not.toContain("CODEX_FIXTURE_PRIVATE_PROMPT");
	expect(JSON.stringify(codexWire)).not.toContain("PI_FIXTURE_PRIVATE_PROMPT");
	expect(codexWire.filter((entry) => entry.msg?.method === "turn/interrupt")).toHaveLength(1);
	expect((await http.status(p, pa.grant)).run).toBe("idle");
	expect(
		await (
			await http.call(
				p,
				"prompt/propose",
				{ message: "STALE_PI_HELD", nonce: nonce(5) },
				pa.grant,
				piPin,
				undefined,
				piIdle,
			)
		).json(),
	).toEqual({ error: "stale-prompt-target" });
	expect(
		await (
			await http.call(
				c,
				"prompt/propose",
				{ message: "STALE_CODEX_HELD", nonce: nonce(6) },
				ca.grant,
				codexPin,
				undefined,
				codexIdle,
			)
		).json(),
	).toEqual({ error: "stale-prompt-target" });
	const approvalReached = Promise.withResolvers<void>();
	const releaseApproval = Promise.withResolvers<void>();
	cleanups.push(() => releaseApproval.resolve());
	approvalBarrier = () => {
		approvalReached.resolve();
		return releaseApproval.promise;
	};
	const beforeRace = await http.idle(c, ca.grant);
	const pending = await http.call(
		c,
		"prompt/propose",
		{ message: "CODEX_STALE_AFTER_APPROVAL", nonce: nonce(7) },
		ca.grant,
		codexPin,
		undefined,
		beforeRace,
	);
	expect(pending.status).toBe(202);
	const { proposalId } = (await pending.json()) as { proposalId: string };
	await approvalReached.promise;
	const otherController = new CodexLiveControllerV0({
		adapter: codex.adapter,
		now: () => clock,
		approveOperation: async () => ({ approved: true, mechanism: "terminal-phrase" }),
	});
	const started = await otherController.requestPrompt("CODEX_INTERVENING_TURN");
	expect(started.status).toBe("accepted");
	if (started.status !== "accepted" || started.turnId === null) throw new Error("missing fixture turn");
	const settled = codex.adapter.waitForTurnCompletion(started.turnId, 5_000);
	expect((await otherController.requestStop(started.turnId)).status).toBe("accepted");
	expect(await settled).toBe("interrupted");
	releaseApproval.resolve();
	await expect
		.poll(async () => await (await http.call(c, `prompt/${proposalId}`, undefined, ca.grant)).json(), {
			timeout: 5_000,
		})
		.toMatchObject({ state: "refused", reason: "stale-prompt-target" });
	expect(readFileSync(codexLog, "utf8")).not.toContain("CODEX_STALE_AFTER_APPROVAL");
	const discovery = JSON.stringify(await http.discovery());
	for (const secret of [piCode, codexCode, pa.grant, ca.grant, pa.cookie, ca.cookie, prompt.message]) {
		expect(discovery).not.toContain(secret);
	}
	codexEntry.deregister("unavailable");
	expect((await http.call(c, "status")).status).toBe(410);
	expect((await http.status(p, pa.grant)).connection).toBe("connected");
	expect((await http.discovery()).attachments).toMatchObject([
		{ selector: p, broker: "available", lifecycle: "idle" },
		{ selector: c, broker: "unavailable", lifecycle: "unknown" },
	]);

	const piApprovalReached = Promise.withResolvers<void>();
	const releasePiApproval = Promise.withResolvers<void>();
	cleanups.push(() => releasePiApproval.resolve());
	piApprovalBarrier = () => {
		piApprovalReached.resolve();
		return releasePiApproval.promise;
	};
	const piPair = await http.call(p, "pair", { code: pi.broker.issuePairingCode().code });
	expect(piPair.status).toBe(200);
	const { grant: piGrant } = (await piPair.json()) as { grant: string };
	const piPending = await http.call(
		p,
		"prompt/propose",
		{ message: "PI_STALE_AFTER_APPROVAL", nonce: nonce(8) },
		piGrant,
		(await http.status(p, piGrant)).target!,
		undefined,
		await http.idle(p, piGrant),
	);
	expect(piPending.status).toBe(202);
	const { proposalId: piProposal } = (await piPending.json()) as { proposalId: string };
	await piApprovalReached.promise;
	expect(await pi.session.prompt("PI_INTERVENING_TURN")).toBe("started");
	releasePiApproval.resolve();
	try {
		await expect
			.poll(async () => await (await http.call(p, `prompt/${piProposal}`, undefined, piGrant)).json())
			.toMatchObject({ state: "refused", reason: "stale-prompt-target" });
		expect(endoStoreSessionLogV0(shared)).toMatchObject({
			events: expect.arrayContaining([
				expect.objectContaining({
					kind: "workbench.prompt-refused",
					payload: expect.objectContaining({ proposalId: piProposal, reason: "runtime-refused" }),
				}),
			]),
		});
		expect(readFileSync(piLog, "utf8")).not.toContain("PI_STALE_AFTER_APPROVAL");

		const steerApproval = Promise.withResolvers<void>();
		const releaseSteer = Promise.withResolvers<void>();
		cleanups.push(() => releaseSteer.resolve());
		piApprovalBarrier = () => {
			steerApproval.resolve();
			return releaseSteer.promise;
		};
		const runBeforeApproval = await http.run(p, piGrant);
		const lateSteer = await http.call(
			p,
			"intervention/propose",
			{ operation: "steer", message: "PI_STEER_MUST_NOT_CROSS_APPROVAL", nonce: nonce(9) },
			piGrant,
			piPin,
			undefined,
			undefined,
			runBeforeApproval,
		);
		expect(lateSteer.status).toBe(202);
		const { proposalId: lateSteerId } = (await lateSteer.json()) as { proposalId: string };
		await steerApproval.promise;
		const firstSettled = pi.session.waitForSettled(5_000);
		await pi.session.steer("PI_INTERVENING_FIRST_DONE");
		expect(await firstSettled).toBe(true);
		expect(await pi.session.prompt("PI_INTERVENING_REPLACEMENT")).toBe("started");
		const rpcCount = (type: string) =>
			readFileSync(piLog, "utf8")
				.split("\n")
				.filter((line) => line === type).length;
		const before = rpcCount("steer");
		releaseSteer.resolve();
		await expect
			.poll(async () => await (await http.call(p, `intervention/${lateSteerId}`, undefined, piGrant)).json())
			.toMatchObject({ state: "refused", reason: "stale-run-target" });
		expect(rpcCount("steer")).toBe(before);

		const replacementRun = await http.run(p, piGrant);
		expect(replacementRun).not.toBe(runBeforeApproval);
		const beforeQueue = rpcCount("follow_up");
		const queue = await http.call(
			p,
			"intervention/propose",
			{ operation: "queue", message: "PI_NATIVE_FOLLOW_UP", nonce: nonce(10) },
			piGrant,
			piPin,
			undefined,
			undefined,
			replacementRun,
		);
		expect(queue.status).toBe(202);
		const { proposalId: queueId } = (await queue.json()) as { proposalId: string };
		await expect
			.poll(async () => await (await http.call(p, `intervention/${queueId}`, undefined, piGrant)).json())
			.toMatchObject({ state: "accepted", disposition: "queued" });
		expect(rpcCount("follow_up")).toBe(beforeQueue + 1);
	} finally {
		if (pi.session.runActive) {
			const settled = pi.session.waitForSettled(5_000);
			await pi.session.stop();
			expect(await settled).toBe(true);
		}
	}
}, 45_000);

function stub(attachmentId: string, digit: string): EndoLiveAttachmentRegistrationV0 {
	const launchId = digit.repeat(16);
	const target = digit.repeat(64);
	return {
		attachmentId,
		harness: "pi",
		launchId,
		broker: {
			async handle() {
				return {
					status: 200,
					body: {
						schemaVersion: "endo.workbench-status.v0",
						launchId,
						target,
						attachment: attachmentId,
						harness: "pi",
						connection: "connected",
						run: "idle",
					},
				};
			},
		},
	};
}

it("drops an in-flight observation after retirement and never retargets it to a replacement", async () => {
	const registry = new EndoLiveAttachmentRegistryV0();
	const old = stub("pi.reused", "a");
	const ready = Promise.withResolvers<void>();
	const release = Promise.withResolvers<void>();
	const previous = register(registry, {
		...old,
		broker: {
			async handle(request) {
				if (request.query !== ENDO_WORKBENCH_SESSION_INFORMATION_QUERY_V0) return old.broker.handle(request);
				ready.resolve();
				await release.promise;
				return { status: 200, body: { sessionInformation: "RETIRED-OBSERVATION-CANARY" } };
			},
		},
	});
	const http = await serve(temp(), registry);
	const route = `status?${ENDO_WORKBENCH_SESSION_INFORMATION_QUERY_V0}`;
	const inFlight = http.call(previous.selector, route, undefined, "a".repeat(43));
	await ready.promise;
	previous.deregister();
	const replacement = register(registry, stub("pi.reused", "b"));
	release.resolve();
	expect(replacement.selector).not.toBe(previous.selector);
	const retired = await inFlight;
	expect(retired.status).toBe(410);
	expect(await retired.text()).not.toContain("RETIRED-OBSERVATION-CANARY");
	const current = await http.call(replacement.selector, route);
	expect(await current.json()).toMatchObject({ attachment: "pi.reused", launchId: "b".repeat(16) });
});

it("does not dispatch after replacement at admission, reuse identities, or guess the outcome after a lost reply", async () => {
	const registry = new EndoLiveAttachmentRegistryV0({ timeoutMs: 150, now: () => 1_700_000_000_000 });
	const ready = Promise.withResolvers<void>();
	const release = Promise.withResolvers<void>();
	const old = stub("pi.old", "a");
	const hook: EndoCockpitWorkbenchV0 = {
		async handle(request) {
			expect(request.method).toBe("GET");
			ready.resolve();
			await release.promise;
			return old.broker.handle(request);
		},
	};
	const a = register(registry, { ...old, broker: hook });
	expect(registry.register(stub("pi.old", "b"))).toEqual({ ok: false, error: "duplicate-registration" });
	const sibling = register(registry, stub("pi.sibling", "f"));
	const http = await serve(temp(), registry);
	const inFlight = http.call(
		a.selector,
		"prompt/propose",
		{ message: "old" },
		"a".repeat(43),
		"a".repeat(64),
		undefined,
		"1".repeat(64),
	);
	await ready.promise;
	a.deregister();
	const replacement = stub("pi.old", "b");
	const b = register(registry, replacement);
	expect(b.selector).not.toBe(a.selector);
	release.resolve();
	expect((await inFlight).status).toBe(410);
	expect(registry.register({ ...old, attachmentId: "pi.other" })).toEqual({ ok: false, error: "stale-registration" });
	expect(
		await (
			await http.call(
				b.selector,
				"prompt/propose",
				{ message: "stale" },
				"b".repeat(43),
				"a".repeat(64),
				undefined,
				"1".repeat(64),
			)
		).json(),
	).toEqual({ error: "stale-target" });
	const dispatched = Promise.withResolvers<void>();
	const late = Promise.withResolvers<void>();
	let writes = 0;
	const lost = stub("pi.lost", "c");
	const l = register(registry, {
		...lost,
		broker: {
			async handle(request) {
				if (request.method === "GET") return lost.broker.handle(request);
				writes += 1;
				dispatched.resolve();
				await late.promise;
				return { status: 202, body: { done: true } };
			},
		},
	});
	const lostReply = http.call(
		l.selector,
		"prompt/propose",
		{ message: "uncertain" },
		"c".repeat(43),
		"c".repeat(64),
		undefined,
		"1".repeat(64),
	);
	await dispatched.promise;
	expect((await http.call(sibling.selector, "status")).status).toBe(200);
	const lostResponse = await lostReply;
	expect(lostResponse.status).toBe(504);
	expect(await lostResponse.json()).toEqual({ error: "attachment-outcome-unknown" });
	late.resolve();
	expect(writes).toBe(1);
});

it("keeps scoped routes behind the same loopback guards and refuses ambiguous credentials and generic forwarding", async () => {
	const registry = new EndoLiveAttachmentRegistryV0();
	const a = register(registry, stub("pi.example", "a"));
	const http = await serve(temp(), registry);
	const url = http.target(a.selector);
	const post = {
		method: "POST",
		headers: { Origin: http.server.origin, "Content-Type": "application/json" },
		body: "{}",
	};
	const hostRefusal = await new Promise<[number | undefined, string | undefined]>((resolve, reject) => {
		httpRequest(`${url}/status`, { headers: { Host: "untrusted.invalid" } }, (response) => {
			response.resume();
			resolve([response.statusCode, response.headers["cache-control"]]);
		})
			.on("error", reject)
			.end();
	});
	expect(hostRefusal).toEqual([421, "no-store"]);
	expect((await fetch(`${http.server.baseUrl}/`)).headers.get("cross-origin-resource-policy")).toBe("same-origin");
	const faults: Array<[string, RequestInit, number]> = [
		[`${url}/status`, { headers: { Origin: "https://untrusted.invalid" } }, 403],
		[`${url}/status`, { headers: { "Sec-Fetch-Site": "cross-site" } }, 403],
		[`${url}/status`, { method: "HEAD" }, 405],
		[`${url}/status?url=http://127.0.0.1`, {}, 400],
		[`${url}/%73tatus`, {}, 404],
		[`${url}/http://127.0.0.1/path`, {}, 404],
		[`${http.base}/attachments/not-an-id/workbench/status`, {}, 400],
		[`${http.base}/attachments/a1-${"a".repeat(32)}-00000000/workbench/status`, {}, 404],
		[`${http.base.replace("v0", "v1")}/attachments`, {}, 404],
		[`${url}/pair`, { ...post, headers: { "Content-Type": "application/json" } }, 403],
		[`${url}/pair`, { ...post, body: `"${"A".repeat(40 * 1024)}"` }, 400],
		[
			`${url}/pair/resume`,
			{
				...post,
				headers: { ...post.headers, Cookie: `endo_live_wa=${"a".repeat(43)}; endo_live_wa=${"b".repeat(43)}` },
			},
			400,
		],
		[`${http.base}/attachments`, post, 405],
		[`${http.base}/workbench/prompt/propose`, post, 404],
		[`${url}/prompt/propose`, post, 409],
		[`${url}/intervention/propose`, { ...post, headers: { ...post.headers, "X-Endo-Run-Target": "malformed" } }, 400],
	];
	for (const [path, options, status] of faults) {
		const response = await fetch(path, options);
		expect(response.status, path).toBe(status);
		expect(response.headers.get("cache-control")).toBe("no-store");
		await response.arrayBuffer();
	}
	const rawStatus = await new Promise<number | undefined>((resolve, reject) => {
		const request = httpRequest(
			`${url}/status`,
			{
				headers: ["Host", new URL(url).host, "Cookie", "foo=one", "Cookie", "bar=two"],
			},
			(response) => {
				response.resume();
				resolve(response.statusCode);
			},
		);
		request.once("error", reject);
		request.end();
	});
	expect(rawStatus).toBe(400);
});
