// F-222-3 (DEVELOP-CLAUDE-001R2): an approval typed on the controlling terminal belongs to the one native permission
// request it was typed for. Every terminal test here runs the real command under a pseudo-terminal, and decides by what
// the agent on the other side received, not by what Endophasia says about it.

import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { TerminalPermissionConfirmationsV0 } from "../cli/terminal-permission.ts";
import { initEndoEventStoreV0 } from "../storage/store-format-write.ts";
import { recordedPayloads } from "./helpers/recorded-payloads.ts";

const CLI = fileURLToPath(new URL("../cli/index.ts", import.meta.url));
const FAKE_ACP_AGENT = fileURLToPath(new URL("./fixtures/fake-acp-agent.ts", import.meta.url));
const FAKE_CODEX = fileURLToPath(new URL("./fixtures/fake-codex-app-server.mjs", import.meta.url));
const hasScript = spawnSync("script", ["--version"]).status === 0;
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const sq = (s: string) => `'${s.replace(/'/g, "'\\''")}'`;

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
	for (const done of cleanups.splice(0).reverse()) await done();
});
const temp = (prefix: string): string => {
	const dir = mkdtempSync(join(tmpdir(), prefix));
	cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
	return dir;
};

function openTerminal(argv: readonly string[], env: Record<string, string>) {
	const proc = spawn(
		"script",
		["-qefc", `stty cols 250; exec ${[process.execPath, CLI, ...argv].map(sq).join(" ")}`, "/dev/null"],
		{ env: { ...process.env, ...env } },
	);
	let output = "";
	let cursor = 0;
	const collect = (chunk: Buffer) => {
		output += chunk.toString("utf8").replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "");
	};
	proc.stdout.on("data", collect);
	proc.stderr.on("data", collect);
	cleanups.push(async () => {
		if (proc.exitCode === null && proc.signalCode === null) {
			proc.kill("SIGTERM");
			await new Promise<void>((r) => proc.once("close", () => r()));
		}
	});
	const closed = new Promise<void>((r) => proc.once("close", () => r()));
	return {
		/** The terminal window is closed on the command, which is told to end. */
		async close() {
			proc.kill("SIGTERM");
			await closed;
		},
		/** What a keyboard sends: no newline is added. `\r` is Enter. */
		type: (text: string) => proc.stdin.write(text),
		sees: (pattern: RegExp) => pattern.test(output.slice(cursor)),
		async wait(pattern: RegExp, timeoutMs = 20_000): Promise<RegExpExecArray> {
			const deadline = Date.now() + timeoutMs;
			while (Date.now() < deadline && proc.exitCode === null) {
				const m = pattern.exec(output.slice(cursor));
				if (m !== null) {
					cursor += m.index + m[0].length;
					return m;
				}
				await sleep(10);
			}
			throw new Error(`terminal output did not match ${pattern}; tail=${output.slice(-1500)}`);
		},
	};
}

type Note = Record<string, unknown>;
const notes = (file: string): Note[] =>
	existsSync(file)
		? readFileSync(file, "utf8")
				.split("\n")
				.filter(Boolean)
				.map((line) => JSON.parse(line) as Note)
		: [];

/** One permission request as the terminal shows it: which tool call, and the exact line that allows it. */
const REQUEST = /Tool: {4}(\w+)[\s\S]*?Type "(ALLOW ONCE[^"]*)"[\s\S]*?native-permission> /;
const CODEX_REQUEST = /Request: (codex-req:\S+)[\s\S]*?Type "(ALLOW ONCE[^"]*)"[\s\S]*?native-approval> /;

describe("the code of one showing of one request", () => {
	/** Codes in a fixed order, so that a test decides what would collide. */
	const inOrder = (...codes: string[]) => new TerminalPermissionConfirmationsV0(() => codes.shift() ?? "none");

	it("allows only with the whole line, once", () => {
		const one = inOrder("aaaa").issue();
		expect(one.phrase).toBe("ALLOW ONCE aaaa");
		expect(one.read("  ALLOW ONCE aaaa ")).toBe("accept");
		expect(one.read("ALLOW ONCE aaaa")).toBe("unbound");
	});

	it.each(["ALLOW ONCE", "aaaa", "ALLOW ONCE bbbb", "allow once aaaa", "ALLOW ONCE  aaaa", "CE aaaa", "ALLOW"])(
		"decides nothing for %j, and uses the code up",
		(line) => {
			const one = inOrder("aaaa").issue();
			expect(one.read(line)).toBe("unbound");
			expect(one.read("ALLOW ONCE aaaa")).toBe("unbound");
		},
	);

	it.each([
		["CANCEL", "cancel"],
		["", "decline"],
		["no", "decline"],
		["DENY", "decline"],
		["disallow", "decline"],
	] as const)("still answers %j without a code", (line, meaning) => {
		expect(inOrder("aaaa").issue().read(line)).toBe(meaning);
	});

	it("gives up, rather than waiting for ever, when no new code can be found", () => {
		const codes = new TerminalPermissionConfirmationsV0(() => "aaaa");
		const first = codes.issue();
		expect(() => codes.issue()).toThrow(/no new code/);
		expect(first.read("ALLOW ONCE aaaa")).toBe("accept");
	});

	it("allows nothing once the request has ended, and never gives a code out again", () => {
		const codes = inOrder("aaaa", "aaaa", "aaaa", "bbbb");
		const first = codes.issue();
		first.end();
		const second = codes.issue();
		expect(second.phrase).toBe("ALLOW ONCE bbbb");
		expect(first.read("ALLOW ONCE aaaa")).toBe("unbound");
		expect(second.read("ALLOW ONCE aaaa")).toBe("unbound");
	});

	it("allows exactly the request on screen, in every order of showing, ending and typing three requests", () => {
		// The rule, stated without the class: a line allows request N only if N is being shown, has had no line yet, and the
		// line is the one shown for N. Every sequence of seven steps is tried.
		const steps = ["show", "end", "type-0", "type-1", "type-2"] as const;
		let allowed = 0;
		const run = (path: readonly (typeof steps)[number][]) => {
			const codes = new TerminalPermissionConfirmationsV0();
			const shown: ReturnType<typeof codes.issue>[] = [];
			let live = -1;
			for (const step of path) {
				if (step === "show") {
					shown.at(-1)?.end();
					if (shown.push(codes.issue()) > 3) return;
					live = shown.length - 1;
				} else if (step === "end") {
					shown.at(-1)?.end();
					live = -1;
				} else {
					const typed = shown[Number(step.slice(5))];
					if (typed === undefined || shown.length === 0) return;
					const accepted = shown.at(-1)!.read(typed.phrase) === "accept";
					if (accepted !== (live !== -1 && typed === shown[live])) throw new Error(path.join(" "));
					if (accepted) allowed += 1;
					live = -1;
				}
			}
		};
		const all = (path: (typeof steps)[number][]): void => {
			if (path.length === 7) run(path);
			else for (const step of steps) all([...path, step]);
		};
		all(["show"]);
		expect(allowed).toBeGreaterThan(1_000);
	});
});

describe.skipIf(!hasScript)("an approval typed at the ACP terminal", () => {
	async function openAcp(mode: string, flags: readonly string[] = []) {
		const root = temp("endo-confirm-store-");
		const cwd = temp("endo-confirm-ws-");
		const out = join(cwd, "agent.jsonl");
		const trigger = join(cwd, "go");
		initEndoEventStoreV0(root);
		const env = { FAKE_ACP_MODE: mode, FAKE_ACP_OUT: out, FAKE_ACP_TRIGGER_FILE: trigger };
		const term = openTerminal(
			[
				...["acp", "session", ...flags, "--root", root, "--cwd", cwd],
				...["--agent-command", process.execPath, "--agent-arg", FAKE_ACP_AGENT],
				...Object.keys(env).flatMap((name) => ["--env-pass", name]),
			],
			env,
		);
		await term.wait(/acp> /);
		term.type("prompt go\r");
		const promptPhrase = (await term.wait(/(APPROVE PROMPT [a-f0-9]{6})/))[1]!;
		term.type(`${promptPhrase}\r`);
		const answered = (call: string) => notes(out).find((n) => n.answered === call);
		const outcome = () => notes(out).find((n) => "permissionOutcome" in n)?.permissionOutcome;
		return { root, promptPhrase, term, answered, outcome, withdrawFirst: () => writeFileSync(trigger, "") };
	}

	it.each([
		["a terminal session", []],
		["a Studio workbench", ["--workbench"]],
	] as const)(
		"is not given to the request that replaces a withdrawn one (%s)",
		async (_name, flags) => {
			const { term, answered, withdrawFirst } = await openAcp("live-permission-replaced", flags);
			const [, firstCall, firstAnswer] = await term.wait(REQUEST);
			expect(firstCall).toBe("first_call");

			// The operator is answering the first request when the agent takes it back and the second one appears.
			withdrawFirst();
			await term.wait(/The agent withdrew this permission request/);
			const [, secondCall] = await term.wait(REQUEST);
			expect(secondCall).toBe("second_call");
			term.type(`${firstAnswer}\r`);

			// The line decides nothing: the second request is asked about again, and only its own answer allows it.
			await expect
				.poll(() => term.sees(REQUEST) || answered("second_call") !== undefined, { timeout: 10_000 })
				.toBe(true);
			expect(answered("second_call")).toBeUndefined();
			const [, askedAgain, secondAnswer] = await term.wait(REQUEST);
			expect(askedAgain).toBe("second_call");
			expect(secondAnswer).not.toBe(firstAnswer);
			term.type(`${secondAnswer}\r`);
			await expect
				.poll(() => answered("second_call"), { timeout: 10_000 })
				.toMatchObject({
					outcome: { outcome: "selected", optionId: "opt_allow_once" },
				});
			expect(answered("first_call")).not.toMatchObject({ outcome: { outcome: "selected" } });
			term.type("quit\r");
			await term.wait(/Closed ACP/);
		},
		60_000,
	);

	it.each([
		["a terminal session", []],
		["a Studio workbench", ["--workbench"]],
	] as const)(
		"is not made for the operator when the terminal closes on an open request (%s)",
		async (_name, flags) => {
			const { root, term, outcome } = await openAcp("live-permission", flags);
			await term.wait(REQUEST);
			await term.close();
			expect(outcome()).toEqual({ outcome: "cancelled" });
			expect(recordedPayloads(root, "permission.decided")).toEqual([
				{ decidedBy: "adapter-default", handlerConsulted: true, decision: "cancelled", optionKind: null },
			]);
		},
		60_000,
	);

	it("approves one sending of a prompt, and not the same text sent again or at another attachment", async () => {
		const one = await openAcp("live-permission");
		const other = await openAcp("live-permission");
		expect(other.promptPhrase).not.toBe(one.promptPhrase);
		const [, , answer] = await one.term.wait(REQUEST);
		one.term.type(`${answer}\r`);
		await expect.poll(one.outcome, { timeout: 10_000 }).toMatchObject({ optionId: "opt_allow_once" });
		await one.term.wait(/acp> /);
		one.term.type("prompt go\r");
		const [, again] = await one.term.wait(/(APPROVE PROMPT [a-f0-9]{6})[\s\S]*?approval> /);
		expect(again).not.toBe(one.promptPhrase);
		one.term.type(`${one.promptPhrase}\r`);
		await one.term.wait(/Approval phrase did not match/);
	}, 60_000);

	it("is not completed by a line half typed for the request before it, nor is that line a refusal", async () => {
		const { term, answered, withdrawFirst } = await openAcp("live-permission-replaced");
		const [, , firstAnswer] = await term.wait(REQUEST);
		term.type(firstAnswer!.slice(0, 8));
		withdrawFirst();
		await term.wait(/The agent withdrew this permission request/);
		await term.wait(REQUEST);
		term.type(`${firstAnswer!.slice(8)}\r`);
		const [, askedAgain] = await term.wait(REQUEST);
		expect(askedAgain).toBe("second_call");
		expect(answered("second_call")).toBeUndefined();
		term.type("no\r");
		await expect
			.poll(() => answered("second_call"), { timeout: 10_000 })
			.toMatchObject({
				outcome: { outcome: "selected", optionId: "opt_reject_once" },
			});
	}, 60_000);

	it("is not taken from what was typed before the request appeared, or without its code", async () => {
		const { term, answered, withdrawFirst } = await openAcp("live-permission-replaced", ["--workbench"]);
		// Typed ahead: both lines are in the terminal's buffer when the second request is put on screen.
		await term.wait(REQUEST);
		withdrawFirst();
		term.type("ALLOW ONCE\rALLOW ONCE\r");
		while ((await term.wait(REQUEST))[1] !== "second_call");
		await sleep(300);
		while (term.sees(REQUEST)) await term.wait(REQUEST);
		expect(answered("second_call")).toBeUndefined();
		term.type("CANCEL\r");
		await expect
			.poll(() => answered("second_call"), { timeout: 10_000 })
			.toMatchObject({
				outcome: { outcome: "cancelled" },
			});
	}, 60_000);

	it("allows nothing at another attachment's terminal", async () => {
		const one = await openAcp("live-permission");
		const other = await openAcp("live-permission");
		const [, , oneAnswer] = await one.term.wait(REQUEST);
		const [, , otherAnswer] = await other.term.wait(REQUEST);
		other.term.type(`${oneAnswer}\r`);
		const [, , otherAgain] = await other.term.wait(REQUEST);
		expect([one.outcome(), other.outcome()]).toEqual([undefined, undefined]);
		one.term.type(`${oneAnswer}\r`);
		await expect.poll(one.outcome, { timeout: 10_000 }).toMatchObject({ optionId: "opt_allow_once" });
		expect(otherAgain).not.toBe(otherAnswer);
		other.term.type(`${otherAgain}\r`);
		await expect.poll(other.outcome, { timeout: 10_000 }).toMatchObject({ optionId: "opt_allow_once" });
	}, 60_000);
});

describe.skipIf(!hasScript)("an approval typed at the Codex terminal", () => {
	it.each([
		["a terminal session", []],
		["a Studio workbench", ["--workbench", "--mode", "strict"]],
	] as const)(
		"is not given to the next request after Codex settles the first itself (%s)",
		async (_name, flags) => {
			const root = temp("endo-confirm-codex-store-");
			const cwd = temp("endo-confirm-codex-ws-");
			const wire = join(cwd, "wire.json");
			const settle = join(cwd, "settle");
			const replies = () =>
				(
					JSON.parse(existsSync(wire) ? readFileSync(wire, "utf8") : "[]") as {
						direction: string;
						result?: { decision?: string };
					}[]
				)
					.filter((entry) => entry.direction === "server-request-reply")
					.map((entry) => entry.result?.decision);
			const term = openTerminal(
				["codex", "session", ...flags, "--root", root, "--cwd", cwd, "--executable", FAKE_CODEX],
				{
					FAKE_CODEX_SCENARIO: "native-approval-cmd,native-approval-external-cancel",
					FAKE_CODEX_LOG_FILE: wire,
					FAKE_CODEX_TRIGGER_FILE: settle,
				},
			);
			const ask = async (text: string) => {
				await term.wait(/codex> /);
				term.type(`prompt ${text}\r`);
				term.type(`${(await term.wait(/(APPROVE PROMPT [a-f0-9]{6})/))[1]!}\r`);
				return term.wait(CODEX_REQUEST);
			};
			const [, firstId, firstAnswer] = await ask("first");
			writeFileSync(settle, "");
			await term.wait(/codex> /);
			rmSync(settle);
			term.type("\r");
			const [, secondId] = await ask("second");
			expect(secondId).not.toBe(firstId);
			term.type(`${firstAnswer}\r`);
			await expect.poll(() => term.sees(CODEX_REQUEST) || replies().length > 0, { timeout: 10_000 }).toBe(true);
			expect(replies()).toEqual([]);
			const [, askedAgain, secondAnswer] = await term.wait(CODEX_REQUEST);
			expect(askedAgain).toBe(secondId);
			term.type(`${secondAnswer}\r`);
			await expect.poll(replies, { timeout: 10_000 }).toEqual(["accept"]);
		},
		60_000,
	);

	async function openCodex(scenario: string, flags: readonly string[]) {
		const root = temp("endo-confirm-codex-store-");
		const cwd = temp("endo-confirm-codex-ws-");
		const wire = join(cwd, "wire.json");
		const trigger = join(cwd, "go");
		const term = openTerminal(
			["codex", "session", ...flags, "--root", root, "--cwd", cwd, "--executable", FAKE_CODEX],
			{ FAKE_CODEX_SCENARIO: scenario, FAKE_CODEX_LOG_FILE: wire, FAKE_CODEX_TRIGGER_FILE: trigger },
		);
		const replies = () =>
			(
				JSON.parse(existsSync(wire) ? readFileSync(wire, "utf8") : "[]") as {
					direction: string;
					result?: { decision?: string };
					error?: { code: number };
				}[]
			)
				.filter((entry) => entry.direction === "server-request-reply")
				.map((entry) => entry.result?.decision ?? entry.error?.code);
		const prompt = async (text: string) => {
			await term.wait(/codex> /);
			term.type(`prompt ${text}\r`);
			const phrase = (await term.wait(/(APPROVE PROMPT [a-f0-9]{6})/))[1]!;
			term.type(`${phrase}\r`);
			return phrase;
		};
		return { root, term, replies, prompt, fire: () => writeFileSync(trigger, "") };
	}
	const modes = [
		["a terminal session", []],
		["a Studio workbench", ["--workbench", "--mode", "strict"]],
	] as const;

	it.each(modes)(
		"is not made for the operator when the terminal closes on an open request (%s)",
		async (_name, flags) => {
			const { root, term, replies, prompt } = await openCodex("native-approval-cmd", flags);
			await prompt("pending");
			await term.wait(CODEX_REQUEST);
			await term.close();
			expect(replies()).toEqual(["cancel"]);
			expect(recordedPayloads(root, "codex.native-approval-resolved")).toEqual([
				expect.objectContaining({ resolution: "cancelled", code: "no-operator-decision" }),
			]);
		},
		60_000,
	);

	it.each(modes)(
		"answers a new request that carries a settled one's ID, with a new code and a new prompt phrase (%s)",
		async (_name, flags) => {
			const { term, replies, prompt } = await openCodex("native-approval-cmd,same-server-req-id", flags);
			const firstPhrase = await prompt("the same text");
			const [, firstId, firstAnswer] = await term.wait(CODEX_REQUEST);
			term.type(`${firstAnswer}\r`);
			await expect.poll(replies, { timeout: 10_000 }).toEqual(["accept"]);
			expect(await prompt("the same text")).not.toBe(firstPhrase);
			const [, secondId, secondAnswer] = await term.wait(CODEX_REQUEST);
			expect(secondId).not.toBe(firstId);
			term.type(`${secondAnswer}\r`);
			await expect.poll(replies, { timeout: 10_000 }).toEqual(["accept", "accept"]);
		},
		60_000,
	);

	it.each(modes)(
		"allows neither of two requests open under one ID, and drops what was half typed (%s)",
		async (_name, flags) => {
			const { term, replies, prompt, fire } = await openCodex(
				"native-approval-cmd,duplicate-server-req-waiting",
				flags,
			);
			await prompt("two under one ID");
			const [, , answer] = await term.wait(CODEX_REQUEST);
			term.type(answer!.slice(0, 8));
			fire();
			await term.wait(/Codex used this request's ID again[^\n]*Nothing was allowed/);
			await expect.poll(replies, { timeout: 10_000 }).toEqual(["cancel", -32600]);
			// What was left on the line does not become the start of the next command.
			await term.wait(/codex> /);
			term.type("quit\r");
			await term.wait(/Closed Codex/);
		},
		60_000,
	);
});
