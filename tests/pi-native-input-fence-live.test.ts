/**
 * The native input fence on an installed Pi, opt-in: ENDO_PI_EXECUTABLE=/path/to/an/installed/pi.
 *
 * The defect MA-F01 is that text accepted as a steer or a queue for one run was delivered into a different, unrelated run. Each scene
 * here is the reproduction of that: a canary instruction accepted for Run 1 (a steer, a queue, or a follow-up accepted while idle),
 * Run 1 ended by an exact guarded Stop, then an unrelated Run 2. What is measured is the marker in Run 2's ACTUAL model request, read
 * from the synthetic endpoint Pi was pointed at, never from an acknowledgement, a transcript entry or a broker-reported completion.
 *
 * The last scene is the control: an ordinary steer must still reach the run it was addressed to. The fence may not withdraw steer or
 * queue, and this suite fails if it does.
 *
 * No provider, no credentials, no network beyond loopback: Pi's model provider is tests/fixtures/fake-openai-server.ts, configured
 * through an isolated PI_CODING_AGENT_DIR/models.json. HOME and the store are scratch directories.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PiAttachmentV0, type PiSessionAttachmentV0 } from "../adapters/pi/attachment.ts";
import { PiInterventionDeskV0 } from "../adapters/pi/intervention.ts";
import { localOperatorAuthorityV0 } from "../runtime/contracts/intervention.ts";
import { endoDigestKeyV0 } from "../runtime/contracts/keyed-digest.ts";
import {
	type FakeOpenAiRequestLog,
	type FakeOpenAiServer,
	startFakeOpenAiServer,
} from "./fixtures/fake-openai-server.ts";

const executable = process.env.ENDO_PI_EXECUTABLE;
const KEY = endoDigestKeyV0(Buffer.alloc(32, 11), "pi-native-input-fence-test");

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

/** Every user message the endpoint was sent, as Pi actually sent it. */
function userMessages(request: FakeOpenAiRequestLog): string[] {
	const messages = (request.body as { messages?: unknown })?.messages;
	if (!Array.isArray(messages)) return [];
	const out: string[] = [];
	for (const message of messages) {
		if (!message || typeof message !== "object" || (message as { role?: unknown }).role !== "user") continue;
		const content = (message as { content?: unknown }).content;
		if (typeof content === "string") out.push(content);
		else if (Array.isArray(content))
			out.push(
				content
					.map((part) =>
						part && typeof part === "object" && typeof (part as { text?: unknown }).text === "string"
							? (part as { text: string }).text
							: "",
					)
					.join(""),
			);
	}
	return out;
}

async function untilStreaming(session: PiSessionAttachmentV0): Promise<void> {
	const deadline = Date.now() + 20_000;
	while (!session.runActive || session.counters.deltasDropped < 2) {
		if (Date.now() > deadline) throw new Error("Pi never streamed");
		await sleep(5);
	}
}

describe.runIf(executable !== undefined && executable.length > 0)(
	"the native input fence (installed Pi, opt-in)",
	() => {
		let server: FakeOpenAiServer;
		let scratch: string;
		let env: Record<string, string>;
		const cleanups: (() => void | Promise<void>)[] = [];
		afterAll(async () => {
			for (const done of cleanups.splice(0).reverse()) await done();
		});

		beforeAll(async () => {
			server = await startFakeOpenAiServer({ slowChunkMs: 60 });
			cleanups.push(() => server.close());
		});

		/** One attachment on its own store, with a fresh Pi process and the synthetic endpoint as its model provider. */
		async function attached() {
			scratch = mkdtempSync(join(tmpdir(), "endo-fence-pi-"));
			cleanups.push(() => rmSync(scratch, { recursive: true, force: true }));
			const agentDir = join(scratch, "agent");
			const home = join(scratch, "home");
			const cwd = join(scratch, "work");
			const root = join(scratch, "store");
			for (const path of [agentDir, home, cwd]) mkdirSync(path, { recursive: true });
			writeFileSync(
				join(agentDir, "models.json"),
				JSON.stringify({
					providers: {
						endostudy: {
							baseUrl: server.baseUrl,
							api: "openai-completions",
							apiKey: "local",
							models: [{ id: "fake-1" }],
						},
					},
				}),
			);
			env = {
				PATH: process.env.PATH ?? "",
				HOME: home,
				PI_CODING_AGENT_DIR: agentDir,
				PI_OFFLINE: "1",
				PI_SKIP_VERSION_CHECK: "1",
				PI_TELEMETRY: "0",
			};
			const pi = new PiAttachmentV0({
				root,
				cwd,
				executable: executable!,
				env,
				provider: "endostudy",
				model: "fake-1",
				tools: "none",
				workbenchRunGuard: true,
				requestTimeoutMs: 60_000,
				digestKey: KEY,
			});
			const identified = await pi.identify();
			const version = identified.fingerprint?.reported.version ?? "unknown";
			await pi.checkLocal();
			await pi.studyLive({ authorized: true, stepTimeoutMs: 60_000 });
			const session = await pi.openSession();
			cleanups.push(() => session.close());
			const desk = new PiInterventionDeskV0(session, KEY);
			return { session, desk, version };
		}

		/** Accept one intervention for the open run, through the desk's own proposal → authorization → apply chain. */
		async function accept(desk: PiInterventionDeskV0, operation: "steer" | "queue", message: string) {
			const proposal = desk.propose({ operation, message });
			const authorization = desk.authorize(proposal.proposalId, localOperatorAuthorityV0(proposal.proposalDigest));
			return desk.apply(proposal.proposalId, authorization.authorizationId);
		}

		/**
		 * End the open run using the exact stop path admitted for this Pi version:
		 * - On pinned Pi 1.7.0, strictly assert and exercise the exact guarded Stop (`applyGuardedStop`).
		 * - On unpinned installed versions (e.g. Pi 1.8.0), assert exact Stop stays fail-closed and use ordinary session Stop
		 *   so the native input fence itself is still verified without enabling Pi 1.8.0 exact Stop without conformance.
		 */
		async function stopRun(
			session: PiSessionAttachmentV0,
			desk: PiInterventionDeskV0,
			version: string,
		): Promise<"exact-guarded-stop" | "ordinary-session-stop"> {
			if (version === "1.7.0") {
				expect(session.exactWorkbenchInterrupt).toBe(true);
				const target = desk.interruptTarget();
				expect(target).toMatch(/^[a-f0-9-]{36}$/);
				const proposal = desk.propose({ operation: "stop" });
				const authorization = desk.authorize(
					proposal.proposalId,
					localOperatorAuthorityV0(proposal.proposalDigest),
				);
				expect(
					await desk.applyGuardedStop(proposal.proposalId, authorization.authorizationId, target!),
				).toMatchObject({
					status: "accepted",
					disposition: null,
				});
				return "exact-guarded-stop";
			}
			// Fail-closed invariant: unpinned Pi versions must not advertise or enable exact Studio Stop without conformance.
			expect(session.exactWorkbenchInterrupt).toBe(false);
			expect(desk.interruptTarget()).toBeNull();
			await session.stop();
			return "ordinary-session-stop";
		}

		it.each(["queue", "steer"] as const)(
			"does not deliver a %s accepted before Stop (exact guarded on Pi 1.7.0; ordinary session Stop on other versions) into an unrelated later run",
			async (operation) => {
				const { session, desk, version } = await attached();
				const settled = session.waitForSettled(30_000);
				void session.prompt("Count to forty slowly for Run 1").catch(() => {});
				await untilStreaming(session);
				const canary = `FENCE_CANARY_${operation.toUpperCase()}_${Math.random().toString(16).slice(2, 10)}`;
				expect(await accept(desk, operation, canary)).toMatchObject({ status: "accepted", disposition: "queued" });
				const stopKind = await stopRun(session, desk, version);
				console.info(
					`[pi-native-input-fence-live] operation=${operation} piVersion=${version} stopPath=${stopKind}`,
				);
				await settled.catch(() => {});
				await session.waitForSettled(30_000);

				const before = server.completionRequests().length;
				await session.prompt("Say hello for unrelated Run 2");
				await session.waitForSettled(30_000);
				const run2 = server.completionRequests().slice(before);
				expect(run2.length).toBeGreaterThan(0);
				const carried = run2.flatMap(userMessages).filter((text) => text.includes(canary));
				expect(carried, "the Run 1 instruction appeared in Run 2's model request").toEqual([]);
			},
			90_000,
		);

		it("does not deliver a follow-up accepted while idle into the next run", async () => {
			const { session } = await attached();
			await session.prompt("Short Run 1");
			await session.waitForSettled(30_000);
			const canary = `FENCE_CANARY_IDLE_${Math.random().toString(16).slice(2, 10)}`;
			expect(await session.followUp(canary)).toBe("queued");

			const before = server.completionRequests().length;
			await session.prompt("Short unrelated Run 2");
			await session.waitForSettled(30_000);
			const run2 = server.completionRequests().slice(before);
			expect(run2.flatMap(userMessages).filter((text) => text.includes(canary))).toEqual([]);
		}, 90_000);

		it("still delivers an ordinary steer into the run it was addressed to", async () => {
			const { session, desk } = await attached();
			const settled = session.waitForSettled(30_000);
			void session.prompt("Count to forty slowly for the run").catch(() => {});
			await untilStreaming(session);
			const canary = `FENCE_CANARY_WITHIN_${Math.random().toString(16).slice(2, 10)}`;
			expect(await accept(desk, "steer", canary)).toMatchObject({ status: "accepted", disposition: "queued" });
			await settled;
			const requests = server.completionRequests();
			expect(requests.flatMap(userMessages).filter((text) => text.includes(canary)).length).toBeGreaterThan(0);
		}, 90_000);
	},
);
