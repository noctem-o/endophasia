// F-222-5 (DEVELOP-CLAUDE-001R2): what Endophasia says happened to a prompt sent over ACP v1 is what it can know.
// ACP v1 has no reply that accepts a prompt: the only answer to `session/prompt` is the end of the turn, or an error. So a
// prompt is sent, and then answered, refused or left with an unknown outcome. Nothing says that the agent accepted it.

import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, expect, it, vi } from "vitest";
import { AcpClientV0 } from "../adapters/acp/client.ts";
import { AcpDevelopAdapterV0 } from "../adapters/acp/develop-adapter.ts";
import { AcpWorkbenchBrokerV0 } from "../adapters/acp/workbench.ts";
import { readEndoEventStoreV0 } from "../storage/event-store-read.ts";
import { initEndoEventStoreV0 } from "../storage/store-format-write.ts";
import { readWorkbenchStatus } from "../studio-ui/src/model/workbench-wire.ts";

const FAKE_ACP_AGENT = fileURLToPath(new URL("./fixtures/fake-acp-agent.ts", import.meta.url));
const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
	vi.restoreAllMocks();
	while (cleanups.length > 0) await cleanups.pop()!();
});
const temp = (prefix: string): string => {
	const dir = mkdtempSync(join(tmpdir(), prefix));
	cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
	return dir;
};

async function open(mode: string, options: { promptWriteTimeoutMs?: number } = {}) {
	const root = temp("endo-acp-sent-store-");
	const cwd = temp("endo-acp-sent-ws-");
	const out = join(cwd, "agent.jsonl");
	const trigger = join(cwd, "go");
	initEndoEventStoreV0(root);
	const adapter = new AcpDevelopAdapterV0({
		root,
		attachmentId: "acp.sent",
		projectScope: cwd,
		command: process.execPath,
		args: [FAKE_ACP_AGENT],
		env: {
			PATH: process.env.PATH ?? "",
			HOME: process.env.HOME ?? "",
			FAKE_ACP_MODE: mode,
			FAKE_ACP_OUT: out,
			FAKE_ACP_TRIGGER_FILE: trigger,
			FAKE_ACP_NOTE_PID: "1",
		},
		...options,
	});
	const broker = new AcpWorkbenchBrokerV0({
		adapter,
		control: { mode: "everyday", workspaceRoot: cwd },
		approver: async () => ({ approved: true, mechanism: "terminal-phrase" }),
	});
	cleanups.push(async () => {
		await broker.dispose();
		await adapter.close();
	});
	await adapter.open();
	const call = (method: "GET" | "POST", route: string[], grant: string | null, body: unknown = null) =>
		broker.handle({ method, route, query: "", grant, body });
	const paired = await call("POST", ["pair"], null, { code: broker.issuePairingCode({ control: true }).code });
	const { grant } = paired.body as { grant: string };
	const send = async (message: string) => {
		const reply = await call("POST", ["prompt", "propose"], grant, { message });
		expect(reply.status).toBe(202);
		const { proposalId } = reply.body as { proposalId: string };
		return async () => (await call("GET", ["prompt", proposalId], grant)).body as Record<string, unknown>;
	};
	const status = async (as: string | null = grant) =>
		readWorkbenchStatus((await call("GET", ["status"], as)).body, true);
	const notes = () =>
		(existsSync(out) ? readFileSync(out, "utf8").split("\n").filter(Boolean) : []).map(
			(line) => JSON.parse(line) as Record<string, unknown>,
		);
	const prompts = () => notes().filter((n) => "promptText" in n || "refusing" in n).length;
	return { adapter, broker, root, send, status, prompts, finish: () => writeFileSync(trigger, "") };
}
const soon = { timeout: 8_000, interval: 5 };

it("is sent while the agent is working, and answered only when the agent ends the turn", async () => {
	const { send, status, finish } = await open("live-hold");
	const command = await send("hold");
	await expect.poll(command, soon).toMatchObject({ state: "sent", approved: true, disposition: null, reason: null });
	expect((await status())?.run).toBe("active");
	finish();
	await expect.poll(command, soon).toMatchObject({ state: "answered", reason: null });
	expect((await status())?.acp).toMatchObject({ lastStopReason: "end_turn", lastTurnFailure: null });
});

it.each([
	[-32000, "authentication"],
	[-32003, "quota"],
	[-32603, "internal"],
])(
	"is refused when the agent answers with JSON-RPC error %d (%s), with the code and nothing the agent wrote",
	async (code) => {
		const { send, status, root, prompts } = await open(`prompt-refuse:${code}`);
		const command = await send("go");
		await expect
			.poll(command, soon)
			.toMatchObject({ state: "refused", approved: true, reason: "agent-refused", errorCode: code });
		const paired = await status();
		expect(paired?.command).toMatchObject({ state: "refused", reason: "agent-refused", errorCode: code });
		expect(paired?.acp?.lastTurnFailure).toEqual({ kind: "agent-refused", errorCode: code });
		// Only a paired page reads it, and the agent's own words are in neither the page nor the store.
		expect((await status(null))?.acp?.lastTurnFailure).toBeNull();
		expect(JSON.stringify(paired)).not.toContain("SECRET");
		const recorded = readEndoEventStoreV0(root);
		expect(JSON.stringify(recorded)).not.toContain("SECRET");
		// Sent once. A refusal is never answered with a second try.
		expect(prompts()).toBe(1);
	},
);

it("has an unknown outcome when the agent's answer is not one ACP allows", async () => {
	const { send } = await open("bad-stop");
	const command = await send("go");
	await expect.poll(command, soon).toMatchObject({ state: "unknown", approved: true });
});

it("knows a prompt is not written while the agent's input has not taken all of it", async () => {
	const cwd = temp("endo-acp-sent-client-");
	const trigger = join(cwd, "go");
	const out = join(cwd, "agent.jsonl");
	const client = await AcpClientV0.connect(
		{
			attachment: "acp.sent",
			onEvent: () => {},
			launch: {
				command: process.execPath,
				args: [FAKE_ACP_AGENT],
				cwd,
				env: {
					PATH: process.env.PATH ?? "",
					HOME: process.env.HOME ?? "",
					FAKE_ACP_MODE: "live-hold",
					FAKE_ACP_OUT: out,
					FAKE_ACP_TRIGGER_FILE: trigger,
					FAKE_ACP_NOTE_PID: "1",
				},
			},
		},
		{ cwd },
	);
	cleanups.push(async () => {
		await client.close();
	});
	const { agentPid } = JSON.parse(
		readFileSync(out, "utf8")
			.split("\n")
			.find((l) => l.includes("agentPid"))!,
	);
	process.kill(agentPid, "SIGSTOP");
	cleanups.push(() => {
		try {
			process.kill(agentPid, "SIGCONT");
		} catch {}
	});
	// Larger than the socket to the agent holds, so the write cannot finish while the agent is stopped.
	const turn = client.prompt("x".repeat(3_000_000));
	let written: boolean | null = null;
	const write = client.promptWritten().then((w) => {
		written = w;
	});
	await new Promise((r) => setTimeout(r, 300));
	expect(written).toBeNull();
	process.kill(agentPid, "SIGCONT");
	await write;
	expect(written).toBe(true);
	writeFileSync(trigger, "");
	expect((await turn).stopReason).toBe("end_turn");
});

it("has an unknown outcome, then the turn's own, when the write is not seen to finish in time", async () => {
	vi.spyOn(AcpClientV0.prototype, "promptWritten").mockReturnValue(new Promise(() => {}));
	const { send, finish } = await open("live-hold", { promptWriteTimeoutMs: 200 });
	const command = await send("hold");
	await expect.poll(command, soon).toMatchObject({ state: "unknown", approved: true });
	finish();
	await expect.poll(command, soon).toMatchObject({ state: "answered" });
});

it("leaves the page's last prompt as it was when a later turn, typed at the terminal, is refused", async () => {
	const { send, status, broker, finish } = await open("live-hold-then-refuse");
	const command = await send("hold");
	finish();
	await expect.poll(command, soon).toMatchObject({ state: "answered" });
	expect(await broker.controller.requestPrompt("typed at the terminal")).toMatchObject({ status: "sent" });
	await expect
		.poll(async () => (await status())?.acp?.lastTurnFailure, soon)
		.toEqual({ kind: "agent-refused", errorCode: -32603 });
	expect(await command()).toMatchObject({ state: "answered", reason: null });
});
