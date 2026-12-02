/**
 * Real-runtime acceptance, opt-in: ENDO_PI_EXECUTABLE=/path/to/an/installed/pi.
 *
 * Runs the attachment against a Pi the operator installed (this suite never installs one). Pi's model provider is the
 * local fake OpenAI-compatible endpoint (tests/fixtures/fake-openai-server.ts), configured through an isolated
 * PI_CODING_AGENT_DIR/models.json, so the live study here costs nothing and needs no credentials; that is why this
 * suite authorizes it. HOME and the agent directory are scratch directories: the operator's Pi configuration and
 * sessions are never read or written.
 *
 * With ENDO_PI_RECORD_DIR set, the identity, the capability state and the evidence records are written there (the
 * repository keeps one such recording per tested version under research/pi-conformance/).
 */
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PiAttachmentV0 } from "../adapters/pi/attachment.ts";
import { PiInterventionDeskV0 } from "../adapters/pi/intervention.ts";
import { WorkbenchBrokerV0 } from "../adapters/pi/workbench.ts";
import { canonicalEndoJsonV0 } from "../runtime/contracts/canonical-json.ts";
import { createEndoEventStoreV0 } from "../runtime/contracts/event-store.ts";
import { endoStoreSessionLogV0 } from "../storage/event-store-read.ts";
import { type FakeOpenAiServer, startFakeOpenAiServer } from "./fixtures/fake-openai-server.ts";

const executable = process.env.ENDO_PI_EXECUTABLE;

describe.runIf(executable !== undefined && executable.length > 0)("real Pi acceptance (opt-in)", () => {
	let server: FakeOpenAiServer;
	let retryServer: FakeOpenAiServer;
	let scratch: string;
	let env: Record<string, string>;
	let root: string;
	let cwd: string;

	beforeAll(async () => {
		server = await startFakeOpenAiServer({ slowChunkMs: 80 });
		retryServer = await startFakeOpenAiServer({
			failWith: { status: 429, body: '{"error":{"message":"synthetic rate limit","type":"rate_limit_error"}}' },
		});
		scratch = mkdtempSync(join(tmpdir(), "endo-real-pi-"));
		const agentDir = join(scratch, "agent");
		mkdirSync(agentDir, { recursive: true });
		const extensions = join(agentDir, "extensions");
		mkdirSync(extensions);
		writeFileSync(
			join(extensions, "benign.ts"),
			`
			import { writeFileSync } from "node:fs";
			export default function (pi) {
				pi.on("ui_prompt_start", () => writeFileSync(${JSON.stringify(join(scratch, "extension-observed"))}, "observed"));
			}
		`,
		);
		writeFileSync(
			join(agentDir, "models.json"),
			JSON.stringify({
				providers: {
					endofake: {
						baseUrl: server.baseUrl,
						api: "openai-completions",
						apiKey: "local",
						models: [{ id: "fake-1" }],
					},
					endoretry: {
						baseUrl: retryServer.baseUrl,
						api: "openai-completions",
						apiKey: "local",
						models: [{ id: "fake-1" }],
					},
				},
			}),
		);
		env = {
			PATH: process.env.PATH ?? "",
			HOME: join(scratch, "home"),
			PI_CODING_AGENT_DIR: agentDir,
			PI_OFFLINE: "1",
			PI_SKIP_VERSION_CHECK: "1",
			PI_TELEMETRY: "0",
		};
		mkdirSync(env.HOME!, { recursive: true });
		root = join(scratch, "endo");
		cwd = join(scratch, "work");
		mkdirSync(cwd, { recursive: true });
	});

	afterAll(async () => {
		await server?.close();
		await retryServer?.close();
		if (scratch !== undefined) rmSync(scratch, { recursive: true, force: true });
	});

	const attach = () =>
		new PiAttachmentV0({
			root,
			cwd,
			executable: executable!,
			env,
			provider: "endofake",
			model: "fake-1",
			requestTimeoutMs: 60_000,
		});

	it.for(["streaming", "429 retry backoff"] as const)(
		"guards Studio Stop inside installed Pi during %s",
		{ timeout: 60_000 },
		async (scenario, { skip }) => {
			const retry = scenario === "429 retry backoff";
			rmSync(join(scratch, "extension-observed"), { force: true });
			const pi = new PiAttachmentV0({
				root: join(scratch, retry ? "retry-endo" : "guarded-endo"),
				cwd,
				executable,
				env,
				provider: retry ? "endoretry" : "endofake",
				model: "fake-1",
				tools: "none",
				workbenchRunGuard: true,
			});
			if ((await pi.identify()).fingerprint?.reported.version !== "1.7.0") return skip();
			const session = await pi.openSession();
			const desk = new PiInterventionDeskV0(session, session.owner.digestKey());
			const broker = new WorkbenchBrokerV0({
				session,
				key: session.owner.digestKey(),
				attachment: session.owner.attachment,
				interventions: desk,
				approver: async () => {
					throw new Error("the terminal must not be asked for exact Stop");
				},
				control: { mode: "everyday", workspaceRoot: cwd },
			});
			try {
				expect(session.exactWorkbenchInterrupt).toBe(true);
				const paired = broker.issuePairingCode({ control: true });
				expect(paired.authority?.operations).toContain("interrupt");
				const pairing = await broker.handle({
					method: "POST",
					route: ["pair"],
					body: { code: paired.code },
					query: "",
					grant: null,
				});
				const grant = (pairing.body as { grant: string }).grant;
				const call = (method: "GET" | "POST", route: string, body: unknown = null) =>
					broker.handle({ method, route: route.split("/"), query: "", grant, body });
				const target = async () => (await call("GET", "interrupt/target")).body as { targetTurnId: string | null };
				const awaitTarget = async () => {
					await expect.poll(async () => (await target()).targetTurnId).toBeTypeOf("string");
					return (await target()).targetTurnId!;
				};
				const eventsOf = (kind: string) =>
					session.store.page({ limit: 10_000 }).events.filter((event) => event.kind === kind);
				await session.prompt("Count to forty for the first synthetic fixture.");
				const first = await awaitTarget();
				if (retry) await expect.poll(() => eventsOf("retry.started").length).toBe(1);
				const nonce = "first-native-fixture";
				const stopped = await call("POST", "interrupt/request", { targetTurnId: first, nonce });
				expect(stopped.status).toBe(202);
				const receipt = (stopped.body as { requestId: string }).requestId;
				await expect
					.poll(async () => (await call("GET", `interrupt/${receipt}`)).body)
					.toMatchObject({
						targetTurnId: first,
						state: "confirmed-interrupted",
						runEnded: "aborted",
					});
				await session.prompt("Count to forty for the successor synthetic fixture.");
				const successor = await awaitTarget();
				if (retry) await expect.poll(() => eventsOf("retry.started").length).toBe(2);
				expect(successor).not.toBe(first);
				expect(
					await call("POST", "interrupt/request", { targetTurnId: first, nonce: "stale-native-fixture" }),
				).toMatchObject({
					status: 409,
					body: { error: "stale-turn" },
				});
				expect((await call("POST", "interrupt/request", { targetTurnId: first, nonce })).body).toMatchObject({
					requestId: receipt,
				});
				expect(await target()).toMatchObject({ targetTurnId: successor });
				const next = await call("POST", "interrupt/request", {
					targetTurnId: successor,
					nonce: "second-native-fixture",
				});
				const nextId = (next.body as { requestId: string }).requestId;
				await expect
					.poll(async () => (await call("GET", `interrupt/${nextId}`)).body)
					.toMatchObject({ state: "confirmed-interrupted", targetTurnId: successor });
				const events = session.store.page({ limit: 10000 }).events;
				expect(eventsOf("agent.settled").map((event) => event.payload)).toEqual([
					{ runtimeEvent: "agent_settled", aborted: true },
					{ runtimeEvent: "agent_settled", aborted: true },
				]);
				expect(eventsOf("lifecycle.run-aborted").map((event) => event.payload)).toMatchObject([
					{ stopRequested: true },
					{ stopRequested: true },
				]);
				expect(eventsOf("lifecycle.run-failed")).toHaveLength(0);
				expect(eventsOf("lifecycle.stop-requested")).toHaveLength(2);
				expect(eventsOf("lifecycle.stop-accepted")).toHaveLength(2);
				if (retry) {
					expect(retryServer.completionRequests()).toHaveLength(2);
					expect(eventsOf("retry.finished").map((event) => event.payload)).toMatchObject([
						{ success: false },
						{ success: false },
					]);
				}
				const requests = events.filter((event) => event.kind === "intervention.request");
				expect(requests).toHaveLength(2);
				for (const request of requests) {
					expect(request.payload).toMatchObject({ capability: "steering.stop-exact" });
					expect(
						events.find(
							(event) => event.kind === "intervention.accepted" && event.derivedFrom.includes(request.id),
						),
					).toBeDefined();
				}
				expect(JSON.stringify(events)).not.toContain("endo.run-guard.v0:");
				const transcript = await call("GET", "transcript");
				expect(transcript.status).toBe(200);
				expect(JSON.stringify(transcript.body)).not.toContain("endo.run-guard.v0:");
				expect(existsSync(join(scratch, "extension-observed"))).toBe(true);
			} finally {
				await broker.dispose();
				await session.close();
			}
		},
	);

	it("identifies, checks locally, studies live, records a session, recovers from a crash and replays", async () => {
		const pi = attach();
		const { fingerprint, change, notification } = await pi.identify();
		expect(fingerprint).not.toBeNull();
		expect(change.kind).toBe("first-observation");
		expect(notification?.kind).toBe("runtime-first-observed");

		const local = await pi.checkLocal();
		expect(local.ran).toBe(true);
		const studied = await pi.studyLive({ authorized: true, stepTimeoutMs: 60_000 });
		const state = studied.state;
		const byId = Object.fromEntries(state.capabilities.map((entry) => [entry.capability, entry]));

		// Nothing is admitted without evidence, and the documented absences stay absent.
		expect(byId["control.active-tools"]?.status).toBe("unavailable");
		expect(byId["session.entries-cursor"]?.classification).toBe("EXACT");
		expect(byId["lifecycle.trace"]?.status).not.toBe("admitted");

		// Pi still supplies no run or turn identifier. Whether its agent_settled carries the documented `aborted` flag
		// (Pi >= 1.1.0) or not (1.0.x), the result is UNAVAILABLE from an observation of the real lifecycle events; the
		// flag, when present, is named as a termination flag. A MISMATCH here would mean an unreviewed key.
		expect(byId["run.identity"]).toMatchObject({ status: "unavailable", classification: "UNAVAILABLE" });
		const runIdentity = pi.registry
			.list("evidence")
			.find((record) => record.check.name === "pi.live.study" && record.capability === "run.identity");
		expect(runIdentity?.check.version).toBe("3");
		expect(runIdentity?.observed).toMatch(/only documented keys: no run or turn identifier/);
		expect(runIdentity?.observed).not.toMatch(/undocumented|wrong type/);

		const again = attach();
		expect((await again.identify()).change.kind).toBe("unchanged");
		const session = await again.openSession();
		expect(await session.prompt("Hello from the Endophasia acceptance run.")).toBe("started");
		expect(await session.waitForSettled(60_000)).toBe(true);
		const pid = session.pid!;
		process.kill(pid, "SIGKILL");
		expect((await session.exited())?.signal).toBe("SIGKILL");
		await session.reconnect();
		expect(await session.prompt("A second prompt after reconnecting.")).toBe("started");
		expect(await session.waitForSettled(60_000)).toBe(true);
		await session.close();

		const log = endoStoreSessionLogV0(root);
		if (log.state !== "complete") throw new Error(`expected a complete recorded session; observed ${log.state}`);
		const events = log.events;
		const store = createEndoEventStoreV0();
		for (const event of events) store.ingest(event);
		const record = store.record("endo.evidence.real-pi-acceptance");
		const entries = events.filter((event) => event.kind === "session.entry-observed");
		expect(new Set(entries.map((event) => event.id)).size).toBe(entries.length);
		expect(entries.length).toBeGreaterThanOrEqual(4);
		expect(events.some((event) => event.kind === "harness.process-exited")).toBe(true);
		expect(events.filter((event) => event.kind === "harness.attached")).toHaveLength(2);
		expect(JSON.stringify(events)).not.toContain("Hello from the Endophasia acceptance run.");

		const output = process.env.ENDO_PI_RECORD_DIR;
		if (output !== undefined && output.length > 0) {
			mkdirSync(output, { recursive: true });
			const write = (name: string, value: unknown) =>
				writeFileSync(join(output, name), `${canonicalEndoJsonV0(JSON.parse(JSON.stringify(value)))}\n`);
			write("fingerprint.json", {
				...fingerprint,
				// Paths are of the recording machine; kept for the record, not for comparison.
			});
			write("capability-state.json", state);
			write("evidence.json", pi.registry.list("evidence"));
			write("inconclusive.json", studied.inconclusive);
			write("session-summary.json", {
				eventCount: events.length,
				eventKinds: [...new Set(events.map((event) => event.kind))].sort(),
				entryEvents: entries.length,
				recordDigest: record.digest,
				counters: session.counters,
			});
		}
	}, 600_000);
});
