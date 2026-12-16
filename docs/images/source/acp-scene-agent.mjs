// A scripted ACP v1 agent for one README render. It calls no model, reads no file and runs no command: every word below is fixed.
import { createInterface } from "node:readline";

const sessionId = "synthetic-acp-session";
const send = (message) => process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
const update = (body) => send({ method: "session/update", params: { sessionId, update: body } });
const think = (text) => update({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text } });
const say = (text) => update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text } });
const call = (toolCallId, title, kind) => {
	update({ sessionUpdate: "tool_call", toolCallId, title, kind, status: "pending" });
	update({ sessionUpdate: "tool_call_update", toolCallId, status: "completed" });
};
const plan = (...states) =>
	update({
		sessionUpdate: "plan",
		entries: ["Find where the retry delay is set", "Cap the delay and keep the jitter", "Run the retry tests"].map(
			(content, i) => ({ content, priority: "medium", status: states[i] }),
		),
	});

let turn = 0;
let promptId = null;
for await (const line of createInterface({ input: process.stdin })) {
	if (!line.trim()) continue;
	const { id, method } = JSON.parse(line);
	if (method === "initialize")
		send({
			id,
			result: {
				protocolVersion: 1,
				agentInfo: { name: "synthetic-agent", title: "Synthetic ACP agent", version: "1.0.0" },
				agentCapabilities: { loadSession: false },
				authMethods: [],
			},
		});
	else if (method === "session/new") send({ id, result: { sessionId } });
	else if (method === "session/prompt") {
		turn += 1;
		if (turn === 1) {
			think("The delay doubles on every attempt and nothing bounds it, so a long outage ends in hour-long waits.");
			call("t1", "Read src/retry.ts", "read");
			call("t2", "Search for backoff", "search");
			plan("completed", "in_progress", "pending");
			update({ sessionUpdate: "usage_update", used: 18400, size: 200000 });
			say("The delay doubles on every attempt and is never capped. I can cap it at 30 seconds and keep the jitter.");
			send({ id, result: { stopReason: "end_turn" } });
		} else {
			think("The change is one line. The jitter has to stay inside the cap, so apply it before the limit.");
			call("t3", "Edit src/retry.ts", "edit");
			plan("completed", "completed", "in_progress");
			update({ sessionUpdate: "usage_update", used: 23900, size: 200000 });
			say("The cap is in place. I would like to run the retry tests before saying it works.");
			update({ sessionUpdate: "tool_call", toolCallId: "t4", title: "npm test -- retry", kind: "execute", status: "pending" });
			promptId = id;
			send({
				id: "permission-1",
				method: "session/request_permission",
				params: {
					sessionId,
					toolCall: { toolCallId: "t4", title: "npm test -- retry", kind: "execute" },
					options: [
						{ optionId: "allow", name: "Allow once", kind: "allow_once" },
						{ optionId: "reject", name: "Reject once", kind: "reject_once" },
					],
				},
			});
		}
	} else if (id === "permission-1" || method === "session/cancel") {
		if (promptId !== null) send({ id: promptId, result: { stopReason: "cancelled" } });
		promptId = null;
	}
}
