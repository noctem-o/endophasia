// F-222-7 (DEVELOP-CLAUDE-001R2): a permission request the agent had already withdrawn when Endophasia first looked at it.
// SDK 1.7.0 hands a request over before it reads the withdrawal behind it, so real messages do not arrive in this order today.
// The order is forced here: the SDK's own handler is held until the withdrawal has reached its signal. All else is real.

import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("@agentclientprotocol/sdk", async (original) => {
	const sdk = await original<typeof import("@agentclientprotocol/sdk")>();
	type Handler = (ctx: { signal: AbortSignal }) => unknown;
	return {
		...sdk,
		client: (...args: Parameters<typeof sdk.client>) => {
			const app = sdk.client(...args);
			const onRequest = app.onRequest.bind(app) as (method: string, handler: Handler) => unknown;
			const held = (method: string, handler: Handler) =>
				onRequest(method, async (ctx) => {
					if (!ctx.signal.aborted)
						await new Promise((resolve) => ctx.signal.addEventListener("abort", resolve, { once: true }));
					return handler(ctx);
				});
			return Object.assign(app, { onRequest: held });
		},
	};
});

import { AcpClientV0 } from "../adapters/acp/client.ts";
import { AcpLiveControllerV0 } from "../adapters/acp/controller.ts";
import { AcpDevelopAdapterV0 } from "../adapters/acp/develop-adapter.ts";
import type { EndoEventV0 } from "../protocol/event.ts";
import { initEndoEventStoreV0 } from "../storage/store-format-write.ts";

const FAKE_ACP_AGENT = fileURLToPath(new URL("./fixtures/fake-acp-agent.ts", import.meta.url));
let dir: string;
let close: (() => Promise<unknown>) | undefined;
beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "endo-acp-early-"));
});
afterEach(async () => {
	await close?.();
	rmSync(dir, { recursive: true, force: true });
});
const agent = () => ({
	command: process.execPath,
	args: [FAKE_ACP_AGENT],
	env: {
		PATH: process.env.PATH ?? "",
		HOME: process.env.HOME ?? "",
		FAKE_ACP_MODE: "live-permission-withdrawn-at-once",
		FAKE_ACP_OUT: join(dir, "agent.jsonl"),
	},
});
const answers = () =>
	(existsSync(join(dir, "agent.jsonl")) ? readFileSync(join(dir, "agent.jsonl"), "utf8").split("\n") : [])
		.filter(Boolean)
		.map((line) => JSON.parse(line) as Record<string, unknown>)
		.find((note) => "rawAnswers" in note)?.rawAnswers;

it("is answered cancelled, not declined, when no handler is there", async () => {
	const events: EndoEventV0[] = [];
	const client = await AcpClientV0.connect(
		{ attachment: "acp.early", onEvent: (event) => void events.push(event), launch: { ...agent(), cwd: dir } },
		{ cwd: dir },
	);
	close = () => client.close();
	expect((await client.prompt("go")).stopReason).toBe("end_turn");
	expect(answers()).toEqual([{ outcome: "cancelled" }]);
	expect(events.filter((event) => event.kind === "permission.decided").map((event) => event.payload)).toEqual([
		{
			decidedBy: "adapter-default",
			handlerConsulted: false,
			decision: "cancelled",
			optionKind: null,
			withdrawnByAgent: true,
		},
	]);
});

it("is recorded as withdrawn, not as a stale attachment, and nobody is asked", async () => {
	const root = join(dir, "store");
	initEndoEventStoreV0(root);
	let asked = 0;
	const adapter = new AcpDevelopAdapterV0({
		root,
		attachmentId: "acp.early",
		projectScope: dir,
		...agent(),
		onNativePermissionRequest: async () => {
			asked += 1;
			return null;
		},
	});
	close = () => adapter.close();
	await adapter.open();
	const controller = new AcpLiveControllerV0({
		adapter,
		approveOperation: async () => ({ approved: true, mechanism: "terminal-phrase" }),
	});
	expect((await controller.requestPrompt("go")).status).toBe("sent");
	await expect.poll(() => adapter.runActive, { timeout: 8_000 }).toBe(false);
	expect(answers()).toEqual([{ outcome: "cancelled" }]);
	expect(adapter.liveView().recentPermissions.map((r) => [r.resolution, r.code])).toEqual([
		["cancelled", "withdrawn-by-agent"],
	]);
	expect(asked).toBe(0);
});
