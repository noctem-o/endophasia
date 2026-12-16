// A deterministic fake ACP v1 agent for the adapter tests, built on the official SDK's agent API. It needs no model,
// network or credentials. `FAKE_ACP_MODE` picks the behaviour; `FAKE_ACP_OUT` (optional) is a file the agent appends
// JSON lines to, so a test can see what the agent itself observed (a permission outcome, a pid).
import { spawn } from "node:child_process";
import { appendFileSync, existsSync } from "node:fs";
import { Readable, Writable } from "node:stream";
import * as acp from "@agentclientprotocol/sdk";

const mode = process.env.FAKE_ACP_MODE ?? "normal";
const out = process.env.FAKE_ACP_OUT;
const note = (value: Record<string, unknown>): void => {
	if (out !== undefined) appendFileSync(out, `${JSON.stringify(value)}\n`);
};

if (mode === "ignore-sigterm" || mode === "list-hang") process.on("SIGTERM", () => {});
if (mode === "grandchild" || mode === "ignore-sigterm") {
	// A descendant in the agent's process group, outliving the agent unless the group is ended.
	const child = spawn(process.execPath, ["-e", "setInterval(()=>{},1000)"], { stdio: "ignore" });
	note({ grandchildPid: child.pid });
}

// What the agent's environment holds: launch.env must be the whole of it.
note({ leakProbe: process.env.ENDO_ACP_LEAK_PROBE ?? null });
if (process.env.FAKE_ACP_NOTE_PID === "1") note({ agentPid: process.pid });

let cancelled: (() => void) | undefined;
let liveTurnCounter = 0;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const sessionId = process.env.FAKE_ACP_SESSION_ID ?? "fake-session-1";
/** What the client answered to the requests that the modes below write by hand. The SDK sent none of them. */
const rawAnswers: unknown[] = [];
const takeRawAnswers = (stream: acp.Stream): acp.Stream => ({
	writable: stream.writable,
	readable: stream.readable.pipeThrough(
		new TransformStream<acp.AnyMessage, acp.AnyMessage>({
			transform(message, controller) {
				const raw = message as { id?: unknown; method?: unknown; result?: { outcome?: unknown } };
				if ((raw.id === "reused" || raw.id === "at-once") && raw.method === undefined)
					rawAnswers.push(raw.result?.outcome ?? "error");
				else controller.enqueue(message);
			},
		}),
	),
});
// Which optional session methods the agent advertises (FAKE_ACP_CAPS=list,resume,close) and what it reports at open.
const caps = new Set((process.env.FAKE_ACP_CAPS ?? "").split(",").filter(Boolean));
const sessionCapabilities: Record<string, unknown> = {};
for (const name of caps) sessionCapabilities[name === "null-list" ? "list" : name] = name === "null-list" ? null : {};
const configOptions =
	process.env.FAKE_ACP_INITIAL_CONFIG !== undefined
		? (JSON.parse(process.env.FAKE_ACP_INITIAL_CONFIG) as unknown[])
		: (process.env.FAKE_ACP_CONFIG ?? "") === ""
			? undefined
			: [
					{
						id: "model",
						name: "SECRET-OPTION-NAME",
						category: "model",
						type: "select",
						currentValue: "m1",
						options: [
							{ value: "m1", name: "SECRET-M1" },
							{ value: "m2", name: "SECRET-M2" },
						],
					},
					{
						id: "thinking",
						name: "Thinking",
						category: "thought_level",
						type: "select",
						currentValue: "low",
						options: [
							{
								group: "g",
								name: "G",
								options: [
									{ value: "low", name: "Low" },
									{ value: "high", name: "High" },
								],
							},
						],
					},
					{ id: "verbose", name: "Verbose", type: "boolean", currentValue: false },
				];
const initialModes =
	process.env.FAKE_ACP_INITIAL_MODES !== undefined
		? (JSON.parse(process.env.FAKE_ACP_INITIAL_MODES) as Record<string, unknown>)
		: undefined;
const startupUpdates =
	process.env.FAKE_ACP_STARTUP_UPDATES !== undefined
		? (JSON.parse(process.env.FAKE_ACP_STARTUP_UPDATES) as Record<string, unknown>[])
		: undefined;

const agent = acp
	.agent({ name: "fake-acp-agent" })
	.onRequest(acp.methods.agent.initialize, () => {
		return {
			protocolVersion: (mode === "version-2" ? 2 : 1) as 1,
			agentInfo: { name: process.env.FAKE_ACP_NAME ?? "fake-acp-agent", title: "Fake", version: "9.9.9" },
			agentCapabilities: {
				loadSession: false,
				promptCapabilities: { image: false },
				...(caps.size > 0 ? { sessionCapabilities } : {}),
			},
			authMethods: [{ id: "none", name: "No authentication" }],
		};
	})
	.onRequest(acp.methods.agent.session.new, (ctx) => {
		if (mode === "exit-after-init") process.exit(3);
		if (mode === "new-refuse") throw new acp.RequestError(-32002, "SECRET-NEW-REFUSAL");
		if (mode === "auth-refuse") throw new acp.RequestError(-32000, "401 unauthorized: \x1b[2Jlogin required");
		if (mode === "init-missing-session-id") return {} as never;
		// The agent's stdout closes while the process lives on.
		if (mode === "close-stdout") setTimeout(() => process.stdout.end(), 50);
		// Answers, then dies at once.
		if (mode === "exit-after-session-new") setImmediate(() => process.exit(5));
		// Immediate post-session/new metadata notifications (matching real ACP agents such as Antigravity `agy acp`).
		if (mode === "startup-usage") {
			setImmediate(async () => {
				try {
					await ctx.client.notify(acp.methods.client.session.update, {
						sessionId,
						update: { sessionUpdate: "available_commands_update", availableCommands: [] },
					} as never);
					await ctx.client.notify(acp.methods.client.session.update, {
						sessionId,
						update: { sessionUpdate: "usage_update", used: 0, size: 1048576 },
					} as never);
				} catch {
					// Transport may already have closed.
				}
			});
		}
		if (startupUpdates !== undefined && startupUpdates.length > 0) {
			setImmediate(async () => {
				try {
					for (const update of startupUpdates) {
						await ctx.client.notify(acp.methods.client.session.update, {
							sessionId,
							update,
						} as never);
					}
				} catch {
					// Transport may already have closed.
				}
			});
		}
		return {
			sessionId,
			...(configOptions !== undefined ? { configOptions } : {}),
			...(initialModes !== undefined ? { modes: initialModes } : {}),
		} as never;
	})
	.onRequest(acp.methods.agent.session.list, async (ctx) => {
		note({ called: "session/list", params: ctx.params });
		if (mode === "list-hang") await new Promise(() => {});
		if (mode === "list-refuse") throw new acp.RequestError(-32001, "SECRET-REFUSAL");
		return {
			sessions: [
				{ sessionId, cwd: "/work/one", title: "SECRET-SESSION-TITLE", updatedAt: "2026-01-01T00:00:00Z" },
				{ sessionId: "other id with spaces", cwd: "/work/two", additionalDirectories: ["/work/extra"] },
			],
			...(mode === "list-more" ? { nextCursor: "page-2" } : {}),
		} as never;
	})
	.onRequest(acp.methods.agent.session.resume, (ctx) => {
		note({ called: "session/resume", sessionId: ctx.params.sessionId });
		if (ctx.params.sessionId === "unknown-session") throw new acp.RequestError(-32602, "no such session");
		return (configOptions ? { configOptions } : {}) as never;
	})
	.onRequest(acp.methods.agent.session.close, async (ctx) => {
		note({ called: "session/close", sessionId: ctx.params.sessionId });
		if (process.env.FAKE_ACP_CLOSE_REFUSE) throw new acp.RequestError(-32004, "no");
		cancelled?.();
		if (mode === "close-slow") await sleep(2500);
		if (mode === "close-noisy") {
			// Unrelated traffic while the close is pending.
			await ctx.client.notify(acp.methods.client.session.update, {
				sessionId,
				update: { sessionUpdate: "tool_call", toolCallId: "noise", title: "t" },
			} as never);
		}
		if (mode === "permission-during-close") {
			// Asks while the close is pending, before answering it.
			const response = await ctx.client.request(acp.methods.client.session.requestPermission, {
				sessionId,
				toolCall: { toolCallId: "closing_call" },
				options: [{ kind: "allow_once", name: "Allow", optionId: "allow" }],
			});
			note({ permissionOutcome: response.outcome });
		}
		if (mode === "close-refuse") {
			// Traffic while the close is pending, then a refusal: the session stays open.
			await ctx.client.notify(acp.methods.client.session.update, {
				sessionId,
				update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "meanwhile" } },
			} as never);
			throw new acp.RequestError(-32003, "no");
		}
		if (mode === "late-after-close") {
			// Traffic about a session the agent just closed, after it answered.
			setTimeout(() => {
				void ctx.client.notify(acp.methods.client.session.update, {
					sessionId,
					update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "late" } },
				} as never);
				void ctx.client
					.request(acp.methods.client.session.requestPermission, {
						sessionId,
						toolCall: { toolCallId: "late_call" },
						options: [{ kind: "allow_once", name: "Allow", optionId: "allow" }],
					})
					.then((response) => note({ permissionOutcome: response.outcome }));
			}, 50);
		}
		return {} as never;
	})
	.onNotification(acp.methods.agent.session.cancel, () => cancelled?.())
	.onRequest(acp.methods.agent.session.prompt, async (ctx) => {
		const update = (u: Record<string, unknown>) =>
			ctx.client.notify(acp.methods.client.session.update, { sessionId, update: u } as never);
		const promptText = Array.isArray(ctx.params?.prompt)
			? ctx.params.prompt
					.map((b: unknown) =>
						typeof b === "object" && b !== null && (b as Record<string, unknown>).type === "text"
							? String((b as Record<string, unknown>).text ?? "")
							: "",
					)
					.join("")
			: "";
		if (mode === "live-user-chunks") {
			liveTurnCounter += 1;
			const turn = liveTurnCounter;
			note({ liveUserChunksTurn: turn, pid: process.pid, sessionId, promptText });
			if (promptText === "NO_OUTPUT_REFUSAL") {
				return { stopReason: "refusal" as const };
			}
			if (promptText === "NO_OUTPUT_CANCELLED") {
				return { stopReason: "cancelled" as const };
			}
			if (promptText === "NO_OUTPUT_MAX_TOKENS") {
				return { stopReason: "max_tokens" as const };
			}
			if (promptText === "hello") {
				// Manifestations A + B + C in one real JSON-RPC turn:
				// 1. Same explicit messageId "nat-m1" starts with matching prefix "hello", interrupted by plan & tool,
				//    then finishes with " world" -> complete native message "hello world" (never " world").
				// 2. Distinct explicit messageId "nat-m2" sends "second" -> distinct native message (never merged).
				await update({
					sessionUpdate: "user_message_chunk",
					messageId: "nat-m1",
					content: { type: "text", text: "hello" },
				});
				await update({
					sessionUpdate: "plan",
					entries: [{ content: "Check context", priority: "medium", status: "in_progress" }],
				});
				await update({
					sessionUpdate: "tool_call",
					toolCallId: `uc_tool_${turn}`,
					name: "fs_read",
					kind: "read",
					status: "pending",
					locations: [{ path: "/repo/doc.md" }],
				});
				await update({
					sessionUpdate: "tool_call_update",
					toolCallId: `uc_tool_${turn}`,
					status: "completed",
				});
				await update({
					sessionUpdate: "user_message_chunk",
					messageId: "nat-m1",
					content: { type: "text", text: " world" },
				});
				await update({
					sessionUpdate: "user_message_chunk",
					messageId: "nat-m2",
					content: { type: "text", text: "second" },
				});
				await update({
					sessionUpdate: "agent_message_chunk",
					content: { type: "text", text: "Turn 1 reply" },
				});
				return { stopReason: "end_turn" as const };
			}
			if (promptText === "exact echo prompt") {
				await update({
					sessionUpdate: "user_message_chunk",
					messageId: "nat-m3",
					content: { type: "text", text: "exact " },
				});
				await update({
					sessionUpdate: "user_message_chunk",
					messageId: "nat-m3",
					content: { type: "text", text: "echo prompt" },
				});
				return { stopReason: "cancelled" as const };
			}
			if (promptText === "fail prompt") {
				await update({
					sessionUpdate: "user_message_chunk",
					messageId: "nat-m4",
					content: { type: "text", text: "fail " },
				});
				await update({
					sessionUpdate: "user_message_chunk",
					messageId: "nat-m4",
					content: { type: "text", text: "divergent" },
				});
				throw new acp.RequestError(-32000, "SECRET-USER-CHUNK-ERROR");
			}
			if (promptText === "oversized-echo-boundary") {
				// ACP-LIVE-REMEDIATION-004: oversized native messageId (> 1024 bytes) followed by a distinct
				// bounded-ID native message matching the local prompt. Echo eligibility must be retired by
				// the oversized-ID degradation path so all three user rows survive end-to-end.
				await update({
					sessionUpdate: "user_message_chunk",
					messageId: "x".repeat(1025),
					content: { type: "text", text: "oversized-other" },
				});
				await update({
					sessionUpdate: "user_message_chunk",
					messageId: "nat-bounded-match",
					content: { type: "text", text: "oversized-echo-boundary" },
				});
				await update({
					sessionUpdate: "agent_message_chunk",
					content: { type: "text", text: "Oversized boundary reply" },
				});
				return { stopReason: "end_turn" as const };
			}
			await update({
				sessionUpdate: "agent_message_chunk",
				content: { type: "text", text: `Successor reply ${turn}` },
			});
			return { stopReason: "end_turn" as const };
		}
		if (mode === "live-multi") {
			liveTurnCounter += 1;
			const turn = liveTurnCounter;
			note({ liveTurn: turn, pid: process.pid, sessionId, promptText });
			if (promptText.includes("FAIL_AFTER_PARTIAL")) {
				await update({
					sessionUpdate: "agent_message_chunk",
					content: { type: "text", text: `Partial turn ${turn} before error` },
				});
				throw new acp.RequestError(-32000, "SECRET-PROMPT-ERROR");
			}
			if (promptText.includes("CANCEL_AFTER_PARTIAL")) {
				await update({
					sessionUpdate: "agent_message_chunk",
					content: { type: "text", text: `Partial turn ${turn} before cancel` },
				});
				return { stopReason: "cancelled" as const };
			}
			if (promptText === "CLEAR_CONFIG_POST_CONNECT") {
				await update({
					sessionUpdate: "config_option_update",
					configOptions: [],
				});
				await update({
					sessionUpdate: "agent_message_chunk",
					content: { type: "text", text: "Config cleared post-connect" },
				});
				return { stopReason: "end_turn" as const };
			}
			if (promptText === "DROP_MODEL_POST_CONNECT") {
				await update({
					sessionUpdate: "config_option_update",
					configOptions: [
						{
							id: "thinking",
							name: "Thinking",
							category: "thought_level",
							type: "select",
							currentValue: "high",
							options: [
								{ value: "low", name: "Low" },
								{ value: "high", name: "High" },
							],
						},
					],
				});
				await update({
					sessionUpdate: "agent_message_chunk",
					content: { type: "text", text: "Model selector removed post-connect" },
				});
				return { stopReason: "end_turn" as const };
			}
			await update({
				sessionUpdate: "agent_thought_chunk",
				content: { type: "text", text: `Runtime thought for turn ${turn}` },
			});
			await update({
				sessionUpdate: "tool_call",
				toolCallId: `call_turn_${turn}`,
				title: "read_workspace",
				kind: "read",
				status: "pending",
				locations: [{ path: "/workspace/README.md" }],
			});
			await update({
				sessionUpdate: "tool_call_update",
				toolCallId: `call_turn_${turn}`,
				status: "completed",
			});
			await update({
				sessionUpdate: "plan",
				entries: [
					{ content: `Step ${turn}A`, priority: "high", status: "completed" },
					{ content: `Step ${turn}B`, priority: "medium", status: "in_progress" },
				],
			});
			await update({
				sessionUpdate: "current_mode_update",
				currentModeId: "code",
			});
			await update({
				sessionUpdate: "usage_update",
				used: 1200 * turn,
				size: 128000,
				cost: { amount: Number((0.02 * turn).toFixed(2)), currency: "USD" },
			});
			await update({
				sessionUpdate: "agent_message_chunk",
				content: { type: "text", text: `ACP turn ${turn} reply: ` },
			});
			await update({
				sessionUpdate: "agent_message_chunk",
				content: { type: "text", text: promptText },
			});
			return { stopReason: "end_turn" as const };
		}
		if (mode === "live-permission") {
			liveTurnCounter += 1;
			const turn = liveTurnCounter;
			note({ liveTurn: turn, pid: process.pid, sessionId, promptText });
			await update({
				sessionUpdate: "agent_thought_chunk",
				content: { type: "text", text: "Need permission before running command" },
			});
			await update({
				sessionUpdate: "tool_call",
				toolCallId: `perm_call_${turn}`,
				title: "run_shell_check",
				kind: "execute",
				status: "pending",
			});
			const response = await ctx.client.request(acp.methods.client.session.requestPermission, {
				sessionId,
				toolCall: { toolCallId: `perm_call_${turn}`, title: "run_shell_check", kind: "execute" },
				options: [
					{ kind: "allow_once", name: "Allow once", optionId: "opt_allow_once" },
					{ kind: "allow_always", name: "Allow always", optionId: "opt_allow_always" },
					{ kind: "reject_once", name: "Deny once", optionId: "opt_reject_once" },
					{ kind: "reject_always", name: "Deny always", optionId: "opt_reject_always" },
				],
			});
			note({ permissionOutcome: response.outcome });
			await update({
				sessionUpdate: "tool_call_update",
				toolCallId: `perm_call_${turn}`,
				status:
					response.outcome.outcome === "selected" && response.outcome.optionId === "opt_allow_once"
						? "completed"
						: "failed",
			});
			await update({
				sessionUpdate: "agent_message_chunk",
				content: { type: "text", text: `Permission outcome: ${JSON.stringify(response.outcome)}` },
			});
			return { stopReason: "end_turn" as const };
		}
		if (mode === "live-permission-withdrawn") {
			// Asks, then takes the request back with `$/cancel_request` while the turn goes on: what an agent does when a
			// hook or a sibling settles the tool call first. The turn ends only once the trigger file exists.
			const withdrawal = new AbortController();
			void ctx.client
				.request(
					acp.methods.client.session.requestPermission,
					{
						sessionId,
						toolCall: { toolCallId: "withdrawn_call", title: "run_shell_check", kind: "execute" },
						options: [
							{ kind: "allow_once", name: "Allow once", optionId: "opt_allow_once" },
							{ kind: "reject_once", name: "Deny once", optionId: "opt_reject_once" },
						],
					},
					{ cancellationSignal: withdrawal.signal },
				)
				.then(
					(response) => note({ permissionOutcome: response.outcome }),
					(error: { code?: number }) => note({ permissionError: error.code ?? null }),
				);
			await sleep(Number(process.env.FAKE_ACP_WITHDRAW_AFTER_MS ?? "50"));
			withdrawal.abort();
			note({ withdrawn: true });
			const trigger = process.env.FAKE_ACP_TRIGGER_FILE;
			while (trigger !== undefined && !existsSync(trigger)) await sleep(10);
			return { stopReason: "end_turn" as const };
		}
		if (mode === "live-permission-replaced") {
			// Two requests are open at once, so the client queues the second behind the first. The first is then withdrawn and
			// the second takes its place at the terminal. Each outcome is noted under its own tool call.
			const withdrawal = new AbortController();
			const ask = (toolCallId: string, cancellationSignal?: AbortSignal) =>
				ctx.client
					.request(
						acp.methods.client.session.requestPermission,
						{
							sessionId,
							toolCall: { toolCallId, title: toolCallId, kind: "execute" },
							options: [
								{ kind: "allow_once", name: "Allow once", optionId: "opt_allow_once" },
								{ kind: "reject_once", name: "Deny once", optionId: "opt_reject_once" },
							],
						},
						cancellationSignal === undefined ? {} : { cancellationSignal },
					)
					.then(
						(response) => note({ answered: toolCallId, outcome: response.outcome }),
						(error: { code?: number }) => note({ answered: toolCallId, error: error.code ?? null }),
					);
			const first = ask("first_call", withdrawal.signal);
			const second = ask("second_call");
			const trigger = process.env.FAKE_ACP_TRIGGER_FILE;
			while (trigger !== undefined && !existsSync(trigger)) await sleep(5);
			withdrawal.abort();
			await Promise.all([first, second]);
			return { stopReason: "end_turn" as const };
		}
		if (mode === "live-permission-withdrawn-at-once") {
			// The request and its withdrawal in one write: the request is already over when the client first looks at it.
			const line = (message: unknown) => `${JSON.stringify({ jsonrpc: "2.0", ...(message as object) })}\n`;
			process.stdout.write(
				line({
					id: "at-once",
					method: "session/request_permission",
					params: {
						sessionId,
						toolCall: { toolCallId: "withdrawn_call", title: "run_shell_check", kind: "execute" },
						options: [
							{ kind: "allow_once", name: "Allow once", optionId: "opt_allow_once" },
							{ kind: "reject_once", name: "Deny once", optionId: "opt_reject_once" },
						],
					},
				}) + line({ method: "$/cancel_request", params: { requestId: "at-once" } }),
			);
			while (rawAnswers.length < 1) await sleep(5);
			note({ rawAnswers });
			return { stopReason: "end_turn" as const };
		}
		if (mode === "permission-id-reused") {
			// Written by hand, because an SDK agent never gives two open requests one JSON-RPC id. The second message is another
			// permission request, a request for a method the client does not serve ("other"), or a permission request sent only
			// once the first was answered ("after-answer"), which reuses nothing.
			const second = process.env.FAKE_ACP_SECOND ?? "permission";
			const ask = (toolCallId: string) =>
				process.stdout.write(
					`${JSON.stringify({
						jsonrpc: "2.0",
						id: "reused",
						method: "session/request_permission",
						params: {
							sessionId,
							toolCall: { toolCallId, title: toolCallId, kind: "execute" },
							options: [
								{ kind: "allow_once", name: "Allow once", optionId: "opt_allow_once" },
								{ kind: "reject_once", name: "Deny once", optionId: "opt_reject_once" },
							],
						},
					})}\n`,
				);
			ask("first_call");
			if (second === "after-answer") while (rawAnswers.length < 1) await sleep(5);
			else await sleep(Number(process.env.FAKE_ACP_SECOND_AFTER_MS ?? "100"));
			if (second === "other")
				process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id: "reused", method: "fake/unserved" })}\n`);
			else ask("second_call");
			note({ reused: true });
			while (rawAnswers.length < 2) await sleep(5);
			note({ rawAnswers });
			return { stopReason: "end_turn" as const };
		}
		if (mode === "live-open-truncate") {
			liveTurnCounter += 1;
			// 35 alternating parts (17 thought/text pairs = 34, plus a 35th thought split across 3 chunks):
			// keeps 32 parts and drops 3 parts (33, 34, 35) while open AND when settled.
			for (let i = 0; i < 17; i += 1) {
				await update({
					sessionUpdate: "agent_thought_chunk",
					content: { type: "text", text: `open-thought-${i}` },
				});
				await update({
					sessionUpdate: "agent_message_chunk",
					content: { type: "text", text: `open-text-${i}` },
				});
			}
			await update({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "dropped-35-a" } });
			await update({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "dropped-35-b" } });
			await update({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "dropped-35-c" } });
			const triggerFile = process.env.FAKE_ACP_TRIGGER_FILE;
			if (triggerFile) {
				while (!existsSync(triggerFile)) {
					await sleep(25);
				}
			}
			return { stopReason: "end_turn" as const };
		}
		if (mode === "live-permission-flood") {
			liveTurnCounter += 1;
			const turn = liveTurnCounter;
			const count = turn === 1 ? Number(process.env.FAKE_ACP_FLOOD_COUNT ?? "12") : 1;
			const requests = Array.from({ length: count }, (_, i) =>
				ctx.client
					.request(acp.methods.client.session.requestPermission, {
						sessionId,
						toolCall: {
							toolCallId: `flood_call_${turn}_${i}`,
							title: `SECRET_PERM_LABEL_${turn}_${i}`,
							kind: "execute",
						},
						options: [
							{ kind: "allow_once", name: `Allow once ${i}`, optionId: `opt_allow_${i}` },
							{ kind: "reject_once", name: `Reject once ${i}`, optionId: `opt_reject_${i}` },
						],
					})
					.then((response) => ({ index: i, outcome: response.outcome })),
			);
			const results = await Promise.all(requests);
			note({ turn, floodOutcomes: results });
			await update({
				sessionUpdate: "agent_message_chunk",
				content: { type: "text", text: `Flood turn ${turn} settled (${results.length} requests)` },
			});
			return { stopReason: "end_turn" as const };
		}
		if (mode === "live-permission-excessive-options") {
			liveTurnCounter += 1;
			const options = Array.from({ length: 20 }, (_, i) => ({
				kind: (i % 2 === 0 ? "allow_once" : "reject_once") as "allow_once" | "reject_once",
				name: `SECRET_OPT_${i}`,
				optionId: `opt_${i}`,
			}));
			const response = (await ctx.client.request(acp.methods.client.session.requestPermission, {
				sessionId,
				toolCall: { toolCallId: "excessive_opt_call", title: "SECRET_EXCESSIVE_TOOL", kind: "execute" },
				options,
			})) as { outcome: unknown };
			note({ excessiveOptionsOutcome: response.outcome });
			return { stopReason: "end_turn" as const };
		}
		if (mode === "live-permission-only-always") {
			const response = await ctx.client.request(acp.methods.client.session.requestPermission, {
				sessionId,
				toolCall: { toolCallId: "perm_always_only", title: "always_only_tool", kind: "execute" },
				options: [{ kind: "allow_always", name: "Allow always", optionId: "opt_allow_always" }],
			});
			note({ permissionOutcome: response.outcome });
			return { stopReason: "end_turn" as const };
		}
		if (mode === "live-permission-empty") {
			const response = await ctx.client.request(acp.methods.client.session.requestPermission, {
				sessionId,
				toolCall: { toolCallId: "perm_empty", title: "empty_opts" },
				options: [],
			});
			note({ permissionOutcome: response.outcome });
			return { stopReason: "end_turn" as const };
		}
		if (mode.startsWith("prompt-refuse:")) {
			note({ refusing: true });
			throw new acp.RequestError(Number(mode.slice("prompt-refuse:".length)), "SECRET-PROMPT-ERROR", {
				reason: "SECRET-PROMPT-DATA",
			});
		}
		if (mode === "live-hold" || mode === "live-hold-then-refuse") {
			liveTurnCounter += 1;
			const turn = liveTurnCounter;
			if (mode === "live-hold-then-refuse" && turn > 1) throw new acp.RequestError(-32603, "SECRET-PROMPT-ERROR");
			note({ liveHoldStarted: turn, pid: process.pid, promptText });
			await update({
				sessionUpdate: "agent_thought_chunk",
				content: { type: "text", text: `Holding turn ${turn}` },
			});
			const trigger = process.env.FAKE_ACP_TRIGGER_FILE;
			let wasCancelled = false;
			await new Promise<void>((resolve) => {
				cancelled = () => {
					wasCancelled = true;
					resolve();
				};
				if (trigger !== undefined) {
					const iv = setInterval(() => {
						if (existsSync(trigger)) {
							clearInterval(iv);
							resolve();
						}
					}, 15);
				}
			});
			if (wasCancelled && process.env.FAKE_ACP_IGNORE_CANCEL !== "1") {
				return { stopReason: "cancelled" as const };
			}
			await update({
				sessionUpdate: "agent_message_chunk",
				content: { type: "text", text: `Released turn ${turn}: ${promptText}` },
			});
			if (promptText.includes("STOP_MAX_TOKENS")) return { stopReason: "max_tokens" as const };
			if (promptText.includes("STOP_REFUSAL")) return { stopReason: "refusal" as const };
			return { stopReason: "end_turn" as const };
		}
		if (mode === "excessive-line") {
			const len = Number(process.env.FAKE_ACP_LINE_BYTES ?? 5 * 1024 * 1024);
			process.stdout.write(`${"x".repeat(len)}\n`);
			await sleep(50);
			return { stopReason: "end_turn" as const };
		}
		if (mode === "foreign-session-update") {
			await ctx.client.notify(acp.methods.client.session.update, {
				sessionId: "foreign-other-session",
				update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "FOREIGN-LEAK-CANARY" } },
			} as never);
			await update({
				sessionUpdate: "agent_message_chunk",
				content: { type: "text", text: "OWN-SESSION-REPLY" },
			});
			return { stopReason: "end_turn" as const };
		}
		if (mode === "unsupported-content") {
			await update({
				sessionUpdate: "agent_message_chunk",
				content: { type: "image", data: "AAAA", mimeType: "image/png" },
			});
			await update({
				sessionUpdate: "agent_message_chunk",
				content: { type: "resource_link", name: "spec", uri: "file:///tmp/spec.md" },
			});
			await update({
				sessionUpdate: "agent_message_chunk",
				content: { type: "text", text: " done" },
			});
			return { stopReason: "end_turn" as const };
		}
		await update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "SECRET-AGENT-TEXT" } });
		await update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "more" } });
		await update({
			sessionUpdate: "tool_call",
			toolCallId: "call_1",
			title: "SECRET-TITLE",
			kind: "read",
			status: "pending",
		});
		await update({ sessionUpdate: "tool_call_update", toolCallId: "call_1", status: "completed" });
		switch (mode) {
			case "unknown-update":
				await update({ sessionUpdate: "future_variant_from_v9", payload: "SECRET-FUTURE" });
				await update({ nonsense: true });
				break;
			case "permission": {
				const response = await ctx.client.request(acp.methods.client.session.requestPermission, {
					sessionId,
					toolCall: { toolCallId: "call_2", title: "SECRET-PERMISSION-TITLE" },
					options: [
						{ kind: "allow_once", name: "Allow", optionId: "allow" },
						{ kind: "reject_once", name: "Reject", optionId: "reject" },
					],
				});
				note({ permissionOutcome: response.outcome });
				break;
			}
			case "permission-duplicate-ids": {
				const response = await ctx.client.request(acp.methods.client.session.requestPermission, {
					sessionId,
					toolCall: { toolCallId: "call_6" },
					options: [
						{ kind: "allow_once", name: "Allow", optionId: "same" },
						{ kind: "reject_once", name: "Reject", optionId: "same" },
					],
				});
				note({ permissionOutcome: response.outcome });
				break;
			}
			case "malformed-nested":
				await update({ sessionUpdate: "agent_message_chunk", content: { type: "text" } });
				await update({ sessionUpdate: "agent_message_chunk", content: { type: "image", data: "x" } });
				await update({ sessionUpdate: "agent_message_chunk", content: { type: "future-block" } });
				await update({ sessionUpdate: "plan", entries: [{ content: "do it" }] });
				await update({ sessionUpdate: "available_commands_update", availableCommands: [{ name: "x" }] });
				await update({ sessionUpdate: "config_option_update", configOptions: [{ name: "x" }] });
				await update({ sessionUpdate: "config_option_update", configOptions: [{ id: "model", name: "Model" }] });
				await update({ sessionUpdate: "agent_message_chunk", content: { type: "resource", resource: {} } });
				await update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "ok" } });
				break;
			case "permission-only-allow": {
				const response = await ctx.client.request(acp.methods.client.session.requestPermission, {
					sessionId,
					toolCall: { toolCallId: "call_2" },
					options: [{ kind: "allow_once", name: "Allow", optionId: "allow" }],
				});
				note({ permissionOutcome: response.outcome });
				break;
			}
			case "permission-wrong-session": {
				const response = await ctx.client.request(acp.methods.client.session.requestPermission, {
					sessionId: "some-other-session",
					toolCall: { toolCallId: "call_3" },
					options: [{ kind: "allow_once", name: "Allow", optionId: "allow" }],
				});
				note({ permissionOutcome: response.outcome });
				break;
			}
			case "permission-late":
				// After the turn has been answered: no turn is open.
				setTimeout(() => {
					void ctx.client
						.request(acp.methods.client.session.requestPermission, {
							sessionId,
							toolCall: { toolCallId: "call_4" },
							options: [{ kind: "allow_once", name: "Allow", optionId: "allow" }],
						})
						.then((response) => note({ permissionOutcome: response.outcome }));
				}, 50);
				break;
			case "permission-unawaited":
				// Asks, then finishes the turn without waiting for the answer.
				void ctx.client
					.request(acp.methods.client.session.requestPermission, {
						sessionId,
						toolCall: { toolCallId: "call_5" },
						options: [{ kind: "allow_once", name: "Allow", optionId: "allow" }],
					})
					.then((response) => note({ permissionOutcome: response.outcome }));
				await sleep(50);
				break;
			case "malformed-known":
				await update({ sessionUpdate: "agent_message_chunk" });
				await update({ sessionUpdate: "tool_call", toolCallId: "call_9" });
				await update({ sessionUpdate: "usage_update", used: 5 });
				await update({ sessionUpdate: "session_info_update" });
				await update({ sessionUpdate: "session_info_update", title: null });
				await update({ sessionUpdate: "session_info_update", title: "SECRET-TITLE" });
				break;
			case "bad-envelope":
				// A valid-looking update, but not a JSON-RPC 2.0 notification.
				process.stdout.write(
					`${JSON.stringify({ method: "session/update", params: { sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "x" } } } })}\n`,
				);
				await sleep(50);
				break;
			case "exit-retaining-pipe": {
				// A descendant keeps the agent's stdout open after the agent exits.
				spawn(process.execPath, ["-e", "setInterval(()=>{},1000)"], { stdio: ["ignore", "inherit", "ignore"] });
				setTimeout(() => process.exit(4), 100);
				await new Promise(() => {});
				break;
			}
			case "late-update-after-exit": {
				// A descendant outlives the agent and writes an update to the stdout it still holds.
				const line = JSON.stringify({
					jsonrpc: "2.0",
					method: "session/update",
					params: {
						sessionId,
						update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "late" } },
					},
				});
				spawn(
					process.execPath,
					[
						"-e",
						`setTimeout(()=>process.stdout.write(${JSON.stringify(`${line}\n`)}),500);setInterval(()=>{},1000)`,
					],
					{ stdio: ["ignore", "inherit", "ignore"] },
				);
				setTimeout(() => process.exit(4), 100);
				await new Promise(() => {});
				break;
			}
			case "semantics":
				await update({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "SECRET-THOUGHT" } });
				await update({ sessionUpdate: "user_message_chunk", content: { type: "text", text: "SECRET-USER" } });
				await update({
					sessionUpdate: "tool_call",
					toolCallId: "call_s",
					title: "SECRET-TOOL-TITLE",
					name: "bash",
					kind: "execute",
					status: "in_progress",
					content: [{ type: "content", content: { type: "text", text: "SECRET-TOOL-CONTENT" } }],
					locations: [{ path: "/secret/path" }],
					rawInput: { command: "SECRET-ARGS" },
				});
				await update({
					sessionUpdate: "tool_call_update",
					toolCallId: "call_s",
					status: "completed",
					rawOutput: { out: "SECRET-RESULT" },
				});
				await update({
					sessionUpdate: "plan",
					entries: [
						{ content: "SECRET-PLAN", priority: "high", status: "pending" },
						{ content: "two", priority: "low", status: "completed" },
						{ content: "three", priority: "low", status: "completed" },
					],
				});
				await update({
					sessionUpdate: "available_commands_update",
					availableCommands: [{ name: "SECRET-CMD", description: "SECRET-CMD-DESC" }],
				});
				await update({ sessionUpdate: "current_mode_update", currentModeId: "plan" });
				await update({ sessionUpdate: "config_option_update", configOptions: configOptions ?? [] });
				await update({
					sessionUpdate: "session_info_update",
					title: "SECRET-TITLE",
					updatedAt: "2026-01-01T00:00:00Z",
				});
				await update({ sessionUpdate: "usage_update", used: 53000, size: 200000 });
				await update({
					sessionUpdate: "usage_update",
					used: 54000,
					size: 200000,
					cost: { amount: 0.25, currency: "USD" },
				});
				await update({ sessionUpdate: "usage_update", used: 55000, size: 200000, cost: null });
				await update({ sessionUpdate: "notice", severity: "info", title: "SECRET-NOTICE" });
				await update({ sessionUpdate: "plan_update", plan: { planId: "p" } });
				break;
			case "hostile-nested": {
				const select = (options: unknown) => ({
					sessionUpdate: "config_option_update",
					configOptions: [{ id: "m", name: "M", type: "select", currentValue: "a", options }],
				});
				await update(select([{}]));
				await update(select([{ group: "g", name: "G" }]));
				await update(select("not-an-array"));
				await update({
					sessionUpdate: "config_option_update",
					configOptions: [{ id: "b", name: "B", type: "boolean", currentValue: "yes" }],
				});
				await update({
					sessionUpdate: "config_option_update",
					configOptions: [{ id: "x", name: "X", type: "slider", currentValue: 1 }],
				});
				await update({ sessionUpdate: "usage_update", used: -5, size: 10 });
				await update({ sessionUpdate: "usage_update", used: 5, size: 10, cost: { amount: 1 } });
				await update({ sessionUpdate: "usage_update", used: 1.5, size: 10 });
				await update({ sessionUpdate: "plan", entries: [{ content: "x", priority: "urgent", status: "pending" }] });
				await update({ sessionUpdate: "tool_call", toolCallId: "t", title: "t", content: "not-an-array" });
				await update({ sessionUpdate: "tool_call_update", toolCallId: "t", locations: [{}] });
				await update({ sessionUpdate: "session_info_update", title: 5 });
				await update({ sessionUpdate: "current_mode_update", currentModeId: 7 });
				break;
			}
			case "permission-after-exit": {
				// A descendant outlives the agent holding both pipes: it asks for permission over the dead agent's stdout and
				// notes whatever answer arrives on the stdin it shares.
				const request = JSON.stringify({
					jsonrpc: "2.0",
					id: 9001,
					method: "session/request_permission",
					params: {
						sessionId,
						toolCall: { toolCallId: "late_call" },
						options: [
							{ kind: "allow_once", name: "Allow", optionId: "allow" },
							{ kind: "reject_once", name: "Reject", optionId: "reject" },
						],
					},
				});
				const script = `const fs=require("fs");setTimeout(()=>{process.stdout.write(${JSON.stringify(`${request}\n`)});process.stdin.on("data",d=>fs.appendFileSync(process.env.FAKE_ACP_OUT,JSON.stringify({lateAnswer:String(d).trim()})+"\\n"))},500);setInterval(()=>{},1000)`;
				spawn(process.execPath, ["-e", script], { stdio: ["inherit", "inherit", "ignore"] });
				setTimeout(() => process.exit(4), 100);
				await new Promise(() => {});
				break;
			}
			case "bad-enums":
				await update({ sessionUpdate: "tool_call_update", toolCallId: "e1", status: "succeeded" });
				await update({ sessionUpdate: "tool_call", toolCallId: "e2", title: "t", kind: "teleport" });
				await update({ sessionUpdate: "current_mode_update", currentModeId: "mode with spaces \u00e9" });
				break;
			case "odd-tool-id": {
				const id = "has space \u00e9 and more";
				await update({ sessionUpdate: "tool_call", toolCallId: id, title: "t", status: "pending" });
				await update({ sessionUpdate: "tool_call_update", toolCallId: id, status: "completed" });
				await update({ sessionUpdate: "tool_call", toolCallId: "x".repeat(300), title: "t" });
				break;
			}
			case "weird-variants":
				await update({ sessionUpdate: "__proto__" });
				await update({ sessionUpdate: "constructor" });
				break;
			case "fs": {
				const error = await ctx.client
					.request(acp.methods.client.fs.readTextFile, { sessionId, path: "/etc/hostname" })
					.then(
						() => null,
						(e: { code?: number }) => e.code ?? "error",
					);
				note({ fsReadError: error });
				break;
			}
			case "hang":
			case "grandchild":
			case "ignore-sigterm":
				await new Promise(() => {});
				break;
			case "permission-hold": {
				// Asks for permission, never waits for the answer, and ends only when cancelled.
				void ctx.client
					.request(acp.methods.client.session.requestPermission, {
						sessionId,
						toolCall: { toolCallId: "held_call" },
						options: [{ kind: "allow_once", name: "Allow", optionId: "allow" }],
					})
					.then((response) => note({ permissionOutcome: response.outcome }));
				await new Promise<void>((resolve) => {
					cancelled = resolve;
				});
				return { stopReason: "cancelled" as const };
			}
			case "cancellable":
				await new Promise<void>((resolve) => {
					cancelled = resolve;
				});
				return { stopReason: "cancelled" as const };
			case "cancel-ignored":
				// Completes regardless: the cancel raced the completion.
				await new Promise<void>((resolve) => {
					cancelled = resolve;
				});
				await sleep(10);
				return { stopReason: "end_turn" as const };
			case "exit-during-prompt":
				process.exit(4);
				break;
			case "malformed":
				process.stdout.write("this is not json\n");
				await sleep(50);
				process.exit(0);
				break;
			case "bad-stop":
				return { stopReason: "bogus" } as never;
			case "refuse":
				throw new acp.RequestError(-32000, "SECRET-ERROR-TEXT");
			case "max-tokens":
				return { stopReason: "max_tokens" as const };
		}
		return { stopReason: "end_turn" as const };
	})
	.connect(
		takeRawAnswers(
			acp.ndJsonStream(
				Writable.toWeb(process.stdout) as WritableStream<Uint8Array>,
				Readable.toWeb(process.stdin) as ReadableStream<Uint8Array>,
			),
		),
	);

await agent.closed;
// A stubborn agent outlives its stdin: only the group kill ends it.
if (mode === "ignore-sigterm" || mode === "close-stdout" || mode === "list-hang") setInterval(() => {}, 1000);
