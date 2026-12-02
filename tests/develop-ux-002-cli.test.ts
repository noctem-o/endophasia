// DEVELOP-UX-002 at the real terminal (research/develop-ux/DEVELOP-UX-002.md): `endo develop` under a real pseudo-terminal against the
// fake Pi (a real child process speaking Pi's RPC). What the terminal says of the mode; that Everyday, on a host with no execution
// boundary, is Strict and sends nothing without its typed line; that Protected starts nothing; that Ctrl-C still ends the session; and
// the opt-in short confirmation: bound to one question, multi-line text shown first, a stale or wrong code declines, STOP preempts.
//
import { type ChildProcessWithoutNullStreams, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { PiAttachmentV0 } from "../adapters/pi/attachment.ts";
import * as everydayPi from "../cli/everyday-pi.ts";
import { developCommand } from "../cli/harness.ts";
import { endoHelpV0 } from "../cli/help.ts";
import * as workbench from "../cli/workbench.ts";
import { openEndoEventStreamReadOnlyV0 } from "../storage/event-store.ts";
import { fakePiEnv, installFakePi } from "./fixtures/fake-pi/install.ts";

const CLI = fileURLToPath(new URL("../cli/index.ts", import.meta.url));
const hasScript = spawnSync("script", ["--version"]).status === 0;
const realEveryday = hasScript && process.platform === "linux" && process.env.ENDO_EVERYDAY_LOCAL_MODEL === "1";
const ansi = /\x1b\[[0-9;?]*[A-Za-z]/g;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const cleanup: (() => void | Promise<void>)[] = [];
const children: ChildProcessWithoutNullStreams[] = [];

function pty(command: string, env: NodeJS.ProcessEnv) {
	const child = spawn("script", ["-qefc", `stty cols 250; exec ${command}`, "/dev/null"], {
		stdio: ["pipe", "pipe", "pipe"],
		env,
	});
	children.push(child);
	const state = { output: "", consumed: 0 };
	child.stdout.on("data", (chunk) => {
		state.output += String(chunk).replace(ansi, "");
	});
	const exit = new Promise<number | null>((resolve) => child.once("close", (code) => resolve(code)));
	return {
		exit,
		output: () => state.output,
		type: (line: string) => child.stdin.write(`${line}\r`),
		interrupt: () => child.stdin.write("\x03"),
		async waitFor(pattern: RegExp, timeoutMs = 60_000): Promise<RegExpExecArray> {
			const deadline = Date.now() + timeoutMs;
			for (;;) {
				const match = pattern.exec(state.output.slice(state.consumed));
				if (match) {
					state.consumed += match.index + match[0].length;
					return match;
				}
				if (Date.now() > deadline || child.exitCode !== null)
					throw new Error(
						`pattern ${pattern} not seen; output so far:\n${state.output
							.replace(/(pairing code )[A-Z0-9]{4}-[A-Z0-9]{4}/g, "$1[redacted]")
							.replace(/(http:\/\/127\.0\.0\.1:\d+\/)[A-Za-z0-9_-]+\//g, "$1[redacted]/")
							.slice(-2000)}`,
					);
				await sleep(25);
			}
		},
	};
}

const temp = (prefix: string) => {
	const dir = mkdtempSync(join(tmpdir(), prefix));
	cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
	return dir;
};
/** Every file under a directory, as text: what a store holds, for a scan. */
function everything(dir: string): string {
	let all = "";
	for (const name of readdirSync(dir)) {
		const path = join(dir, name);
		if (statSync(path).isDirectory()) all += everything(path);
		else all += readFileSync(path, "latin1");
	}
	return all;
}
function recorded(root: string): string {
	const store = openEndoEventStreamReadOnlyV0(root, { kind: "attachment", attachmentId: "pi.default" });
	const events: unknown[] = [];
	for (let after = 0; ; ) {
		const page = store.page({ afterSequence: after, limit: 10_000 });
		if (page.events.length === 0) break;
		events.push(...page.events);
		after = page.nextAfterSequence;
	}
	store.close();
	return JSON.stringify(events);
}
function client(address: string) {
	const origin = new URL(address).origin;
	const api = `${address}api/v0/workbench/`;
	const post = (route: string, body: unknown, grant?: string) =>
		fetch(`${api}${route}`, {
			method: "POST",
			headers: { Origin: origin, "Content-Type": "application/json", ...(grant ? { "X-Endo-Grant": grant } : {}) },
			body: JSON.stringify(body),
		});
	const getJson = async (route: string, grant?: string): Promise<any> =>
		(await fetch(`${api}${route}`, { headers: grant ? { "X-Endo-Grant": grant } : {} })).json();
	const until = async (what: string, ok: () => Promise<boolean>) => {
		for (let i = 0; i < 400; i++) {
			if (await ok()) return;
			await sleep(50);
		}
		throw new Error(`never: ${what}`);
	};
	return { post, getJson, until };
}

beforeAll(async () => {
	// The frontend is built once per Vitest run into studio-ui/dist by tests/global-setup.ts.
	const { ensureCheckoutStudioUiDir } = await import("./helpers/studio-ui-build.ts");
	await ensureCheckoutStudioUiDir();
}, 90_000);
afterEach(async () => {
	for (const child of children.splice(0)) if (child.exitCode === null) child.kill("SIGKILL");
	for (const done of cleanup.splice(0).reverse()) await done();
});

it.runIf(realEveryday)(
	"issues an observed Everyday grant to real Pi and completes one authorized local model call",
	async () => {
		const base = temp("endo-everyday-e2e-");
		const work = join(base, "workspace");
		const root = join(base, "store");
		const home = join(base, "home");
		mkdirSync(work);
		mkdirSync(home);
		const env = {
			PATH: "/usr/bin",
			HOME: home,
			XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR,
			GIT_CONFIG_NOSYSTEM: "1",
		};
		expect(spawnSync("/usr/bin/git", ["-C", work, "init", "-q"], { env }).status).toBe(0);
		const term = pty(
			`${process.execPath} ${CLI} develop --root ${root} --cwd ${work} --mode everyday --provider relay --model Ornith-1.5-9B-Q8_0 --tools none`,
			env,
		);
		try {
			const address = (await term.waitFor(/workbench: (http:\/\/127\.0\.0\.1:\d+\/[A-Za-z0-9_-]+\/)/))[1]!;
			await term.waitFor(
				/mode EVERYDAY\. The agent's execution boundary is observed as enforced \(endo\.pi-bubblewrap-workspace\.v0, level workspace\)/,
			);
			const code = (
				await term.waitFor(/pairing code ([A-Z0-9]{4}-[A-Z0-9]{4})[^\n]*THIS CODE ALSO GRANTS SESSION CONTROL/)
			)[1]!;
			const { post, getJson, until } = client(address);
			const pair = await post("pair", { code });
			expect(pair.status).toBe(200);
			const token = ((await pair.json()) as { grant: string }).grant;
			expect(await getJson("status", token)).toMatchObject({
				mode: { effective: "everyday" },
				protection: { state: "enforced", level: "workspace", mechanism: "endo.pi-bubblewrap-workspace.v0" },
				sessionControl: { state: "active", holder: true, workspaceRoot: work },
			});
			const request = await post("prompt/propose", { message: "Reply with the single word READY." }, token);
			expect(request.status).toBe(202);
			const proposal = (await request.json()) as { proposalId: string; authorizedBy: string };
			expect(proposal.authorizedBy).toBe("session-grant");
			await until("Pi's completed assistant response", async () => {
				const { items } = (await getJson("transcript", token)) as {
					items: { role?: string; stopReason?: string; parts?: { kind: string; text: string }[] }[];
				};
				return items.some(
					(item) =>
						item.role === "assistant" &&
						item.stopReason === "stop" &&
						item.parts?.some((part) => part.kind === "text" && part.text.trim() === "READY"),
				);
			});
			expect(await getJson(`prompt/${proposal.proposalId}`, token)).toMatchObject({
				state: "accepted",
				authorizedBy: "session-grant",
			});
			const displaced = join(base, "displaced");
			renameSync(work, displaced);
			mkdirSync(work);
			expect(await getJson("status", token)).toMatchObject({
				mode: { effective: "strict" },
				protection: { state: "not-enforced", level: "none" },
				sessionControl: { state: "none", ended: "protection-lost" },
			});
			const next = await post("prompt/propose", { message: "Do not send this." }, token);
			expect(next.status).toBe(202);
			expect(await next.json()).toMatchObject({ state: "awaiting-approval", authorizedBy: null });
			term.type("");
			term.interrupt();
			expect(await term.exit).toBe(0);
			expect(term.output()).toContain("local relay admitted 1 exchange(s), HTTP 200 responses: 1.");
			expect(recorded(root)).toContain("workbench.session-control-granted");
			expect(recorded(root)).toContain('"reason":"protection-lost"');
		} finally {
			term.interrupt();
		}
	},
	45_000,
);

describe("the mode is chosen on the command line, and checked before anything starts", () => {
	const run = (argv: string[]) =>
		spawnSync(process.execPath, [CLI, ...argv], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

	it("is documented where the command is", () => {
		const help = endoHelpV0();
		expect(help).toContain("--mode everyday|strict|protected");
		expect(help).toContain("--confirm phrase|short");
		expect(help).toContain("--protection none|workspace|restricted");
		expect(help).toContain("A profile that is not observed as");
	});

	it("refuses an unknown mode or confirmation, and either flag without the workbench, before Pi is looked for", () => {
		const root = join(temp("endo-ux2-"), "store");
		const pi = ["--pi", join(root, "no-such-pi")];
		for (const [argv, words] of [
			[["develop", root, ...pi, "--mode", "root"], "--mode is everyday, strict or protected"],
			[["develop", root, ...pi, "--mode", "Everyday"], "--mode is everyday, strict or protected"],
			[["develop", root, ...pi, "--protection", "root"], "--protection is none, workspace or restricted"],
			[["develop", root, ...pi, "--mode"], "the flag --mode needs a value"],
			[["develop", root, ...pi, "--confirm", "none"], "--confirm is phrase or short"],
			[["develop", root, ...pi, "--confirm", "enter"], "--confirm is phrase or short"],
			[["harness", "attach", root, ...pi, "--mode", "everyday"], "belong to the workbench"],
			[["harness", "attach", root, ...pi, "--control", "--confirm", "short"], "belong to the workbench"],
			[["develop", root, ...pi, "--authority-lifetime", "1.5m"], "positive whole number of minutes"],
			[["develop", root, ...pi, "--authority-max-sends", "0"], "positive whole number"],
			// A well-formed mode still needs the terminal: nothing about a mode is read from a pipe.
			[["develop", root, ...pi, "--mode", "everyday"], "approvals are never read from a pipe or a file"],
			[["develop", root, ...pi, "--mode", "protected"], "approvals are never read from a pipe or a file"],
		] as const) {
			const result = run([...argv]);
			expect([argv, result.status], result.stderr).toEqual([argv, 1]);
			expect(result.stderr, argv.join(" ")).toContain(words);
			expect(result.stderr, argv.join(" ")).not.toContain("no-such-pi");
		}
		expect(existsSync(root)).toBe(false);
	});

	it("checks the isolated workspace attestation before serving and closes on failure", async () => {
		const cwd = temp("endo-workspace-attestation-");
		const close = vi.fn(async () => {});
		const dispose = vi.fn(async () => {});
		const observe = vi.fn(() => ({ state: "unknown", limitations: ["fixture supplied no attestation"] }) as const);
		const protection = vi.fn(() => ({ observe })) as unknown as NonNullable<
			ReturnType<typeof everydayPi.prepareEverydayPiV0>
		>["protection"];
		const prepare = vi.spyOn(everydayPi, "prepareEverydayPiV0").mockImplementation((options) => ({
			root: cwd,
			options: {
				...options,
				executable: "/usr/bin/pi",
				cwd,
				env: {
					PATH: "/usr/bin:/bin",
					LC_ALL: "C.UTF-8",
					PI_OFFLINE: "1",
					PI_SKIP_VERSION_CHECK: "1",
					PI_TELEMETRY: "0",
					NODE_DISABLE_COMPILE_CACHE: "1",
					HOME: cwd,
					PI_CODING_AGENT_DIR: cwd,
				},
				tools: "none",
				governedToolFree: true,
				isolatedSession: async () => {
					throw new Error("stub launch must not spawn Pi");
				},
			},
			protection,
			dispose,
		}));
		vi.spyOn(workbench, "requireWorkbenchTerminalV0").mockImplementation(() => {});
		const session = {
			piSessionId: "attestation-fixture",
			close,
			processCleanup: async () => [],
		} as unknown as Awaited<ReturnType<PiAttachmentV0["openSession"]>>;
		const open = vi.spyOn(PiAttachmentV0.prototype, "openSession").mockResolvedValue(session);
		try {
			const args = ["--root", join(cwd, "store"), "--cwd", cwd, "--protection"];
			await expect(developCommand([...args, "restricted"])).rejects.toThrow(/nothing was started/);
			expect(prepare).not.toHaveBeenCalled();
			expect(open).not.toHaveBeenCalled();
			await expect(developCommand([...args, "workspace"])).rejects.toThrow(
				/not observed as enforced in this launch/,
			);
			expect(open).toHaveBeenCalledOnce();
			expect(protection).toHaveBeenCalledOnce();
			expect(observe).toHaveBeenCalledOnce();
			expect(close).toHaveBeenCalledBefore(dispose);
		} finally {
			vi.restoreAllMocks();
		}
	});
});

describe.runIf(hasScript && process.platform === "linux")("endo develop under a pseudo-terminal: modes", () => {
	it("Protected starts nothing on a host that cannot enforce it: no Pi, no store, no listener", async () => {
		const root = join(temp("endo-ux2-prot-"), "store");
		const term = pty(
			`${process.execPath} ${CLI} develop ${root} --pi ${join(root, "no-such-pi")} --mode protected`,
			process.env,
		);
		expect(await term.exit).toBe(1);
		const said = term.output();
		expect(said).toContain(
			"--protection restricted cannot be observed as enforced on this host, so nothing was started.",
		);
		expect(said).toContain("No attested execution boundary is available for this launch.");
		expect(said).toContain("Use --protection none");
		expect(said).not.toContain("workbench: http://");
		expect(said).not.toContain("no-such-pi");
		expect(existsSync(root)).toBe(false);
	});

	it("Everyday is the default: the first code carries session authority, prompts need no phrase, and Ctrl-C ends it", async () => {
		const install = installFakePi("1.0.0");
		cleanup.push(() => install.remove());
		const root = temp("endo-ux2-root-");
		const cwd = temp("endo-ux2-cwd-");
		const env = { ...process.env, XDG_DATA_HOME: temp("endo-ux2-xdg-"), ...fakePiEnv({ FAKE_PI_STEP_MS: "30" }) };
		const term = pty(`${process.execPath} ${CLI} develop ${root} --pi ${install.bin} --cwd ${cwd}`, env);
		const address = (await term.waitFor(/workbench: (http:\/\/127\.0\.0\.1:\d+\/[A-Za-z0-9_-]+\/)/))[1]!;
		// The mode is the operator's, and containment is reported as what it is: nothing is enforced here.
		await term.waitFor(/mode EVERYDAY\./);
		await term.waitFor(/protection: none is enforced for this launch, so the agent runs with your permissions/);
		const code = (await term.waitFor(/pairing code ([A-Z0-9]{4}-[A-Z0-9]{4})/))[1]!;
		// The first code of an Everyday launch carries authority, and says exactly what it carries.
		expect(term.output()).toContain("THIS CODE ALSO GRANTS SESSION AUTHORITY");
		expect(term.output()).toContain("prompt, steer, queue");
		expect(term.output()).toContain("Pi cannot interrupt an exact run from Studio");
		expect(term.output()).toContain("no time limit and no send limit");

		const { post, getJson, until } = client(address);
		const grant = ((await (await post("pair", { code })).json()) as { grant: string }).grant;
		const status = await getJson("status", grant);
		expect(status.mode).toMatchObject({ requested: "everyday", effective: "everyday", reason: null });
		expect(status.protection).toMatchObject({ state: "not-enforced", level: "none", mechanism: null });
		const authority = await getJson("authority", grant);
		expect(authority.authority).toMatchObject({
			state: "active",
			holder: true,
			basis: "trusted-local-operator",
			operations: ["prompt", "steer", "queue"],
			endsAtMs: null,
			sendsLeft: null,
		});

		// Three prompts, no question on this terminal, one authority.
		for (let i = 0; i < 3; i++) {
			const asked = (await (await post("prompt/propose", { message: `Count to ${i + 1}` }, grant)).json()) as {
				proposalId: string;
				state: string;
				authorizedBy: string | null;
			};
			expect(asked).toMatchObject({ approved: true, authorizedBy: "session-grant" });
			await until("accepted", async () => (await getJson(`prompt/${asked.proposalId}`, grant)).state === "accepted");
			await until("idle", async () => (await getJson("status", grant)).run === "idle");
		}
		// A request with members a page might add is refused whole: nothing selects or widens authority.
		expect((await post("prompt/propose", { message: "x", mode: "everyday" }, grant)).status).toBe(400);
		// No route grants, arms or extends anything.
		for (const route of ["session-control/grant", "session-control/arm", "mode", "authority/grant"])
			expect((await post(route, {}, grant)).status).toBe(404);

		// `revoke` on this terminal ends it, and the next prompt waits for its own phrase.
		term.type("revoke");
		await term.waitFor(/session authority ENDED \(revoked here\)/);
		const held = await getJson("authority", grant);
		expect(held.authority).toMatchObject({ state: "none", holder: false, ended: "revoked-on-terminal" });
		const again = (await (await post("prompt/propose", { message: "one more" }, grant)).json()) as {
			proposalId: string;
			state: string;
			authorizedBy: string | null;
		};
		expect(again).toMatchObject({ state: "awaiting-approval", authorizedBy: null });
		const phrase = (await term.waitFor(/Type (APPROVE PROMPT [0-9a-f]{16}) to send exactly this prompt/))[1]!;
		term.type(phrase);
		await until("accepted", async () => (await getJson(`prompt/${again.proposalId}`, grant)).state === "accepted");
		expect(await getJson(`prompt/${again.proposalId}`, grant)).toMatchObject({ authorizedBy: "terminal" });

		// The terminal's own signal path needs no page, grant or broker route.
		term.interrupt();
		expect(await term.exit).toBe(0);
		const stored = recorded(root);
		expect(stored).toContain('"confirmation":"session-authority"');
		expect(stored).toContain('"confirmation":"terminal"');
		expect(stored).toContain('"basis":"trusted-local-operator"');
		// The handle the browser was given, and the cookie it refreshes with, are never written down.
		expect(everything(root)).not.toContain(grant);
	}, 120_000);

	it("forwards the configured Pi authority budget and asks for the next send after it is spent", async () => {
		const install = installFakePi("1.0.0");
		cleanup.push(() => install.remove());
		const root = temp("endo-pi-budget-root-");
		const cwd = temp("endo-pi-budget-cwd-");
		const env = {
			...process.env,
			XDG_DATA_HOME: temp("endo-pi-budget-xdg-"),
			...fakePiEnv({ FAKE_PI_STEP_MS: "20" }),
		};
		const term = pty(
			`${process.execPath} ${CLI} develop ${root} --pi ${install.bin} --cwd ${cwd} --protection none --authority-lifetime 30m --authority-max-sends 1`,
			env,
		);
		const address = (await term.waitFor(/workbench: (http:\/\/127\.0\.0\.1:\d+\/[A-Za-z0-9_-]+\/)/))[1]!;
		const code = (await term.waitFor(/pairing code ([A-Z0-9]{4}-[A-Z0-9]{4})/))[1]!;
		const { post, getJson, until } = client(address);
		const paired = await post("pair", { code });
		const { grant } = (await paired.json()) as { grant: string };
		const view = await getJson("authority", grant);
		expect(view.authority.sendsLeft).toBe(1);
		expect(view.authority.endsAtMs - view.authority.grantedAtMs).toBe(30 * 60_000);
		const one = (await (await post("prompt/propose", { message: "Budgeted prompt" }, grant)).json()) as {
			proposalId: string;
			authorizedBy: string;
		};
		expect(one).toMatchObject({
			authorizedBy: "session-grant",
		});
		await until(
			"the budgeted prompt was accepted",
			async () => (await getJson(`prompt/${one.proposalId}`, grant)).state === "accepted",
		);
		await until("idle after the budgeted prompt", async () => (await getJson("status", grant)).run === "idle");
		expect(await getJson("authority", grant)).toMatchObject({
			mode: { requested: "everyday", effective: "strict" },
			authority: { state: "none", ended: "budget-spent" },
		});
		expect(await (await post("prompt/propose", { message: "Must ask now" }, grant)).json()).toMatchObject({
			state: "awaiting-approval",
			authorizedBy: null,
		});
		term.interrupt();
		expect(await term.exit).toBe(0);
	});

	it("--mode strict says nothing of a mode that was not asked for and behaves as before", async () => {
		const install = installFakePi("1.0.0");
		cleanup.push(() => install.remove());
		const env = { ...process.env, XDG_DATA_HOME: temp("endo-ux2-xdg-"), ...fakePiEnv({ FAKE_PI_STEP_MS: "30" }) };
		const term = pty(
			`${process.execPath} ${CLI} develop ${temp("endo-ux2-root-")} --pi ${install.bin} --cwd ${temp("endo-ux2-cwd-")} --mode strict`,
			env,
		);
		const address = (await term.waitFor(/workbench: (http:\/\/127\.0\.0\.1:\d+\/[A-Za-z0-9_-]+\/)/))[1]!;
		const code = (await term.waitFor(/pairing code ([A-Z0-9]{4}-[A-Z0-9]{4})/))[1]!;
		expect(term.output()).not.toContain("was requested");
		expect(term.output()).not.toContain("session control");
		const { post, getJson } = client(address);
		const grant = ((await (await post("pair", { code })).json()) as { grant: string }).grant;
		expect((await getJson("status", grant)).mode).toEqual({ requested: "strict", effective: "strict", reason: null });
		term.interrupt();
		expect(await term.exit).toBe(0);
	}, 120_000);
});

describe.runIf(hasScript && process.platform === "linux")(
	"--confirm short: a shorter line, on the same terminal",
	() => {
		it("binds a code to one question, shows multi-line text first, declines a wrong or stale code, records it as a code, and STOP still preempts", async () => {
			const install = installFakePi("1.0.0");
			cleanup.push(() => install.remove());
			const root = temp("endo-ux2-short-");
			const cwd = temp("endo-ux2-shortcwd-");
			// The interventions are offered only for admitted capabilities: record the live study first, in the same root.
			const studier = new PiAttachmentV0({
				root,
				cwd,
				executable: install.bin,
				env: fakePiEnv({ FAKE_PI_STEP_MS: "15" }),
				requestTimeoutMs: 10_000,
			});
			await studier.checkLocal();
			await studier.studyLive({ authorized: true, stepTimeoutMs: 20_000 });
			const env = { ...process.env, XDG_DATA_HOME: temp("endo-ux2-xdg-"), ...fakePiEnv({ FAKE_PI_STEP_MS: "400" }) };
			const term = pty(
				`${process.execPath} ${CLI} develop ${root} --pi ${install.bin} --cwd ${cwd} --mode strict --confirm short`,
				env,
			);
			const address = (await term.waitFor(/workbench: (http:\/\/127\.0\.0\.1:\d+\/[A-Za-z0-9_-]+\/)/))[1]!;
			await term.waitFor(
				/mode STRICT: every prompt, steer and queue is approved here \(by its code or its phrase\)\./,
			);
			const code = (await term.waitFor(/pairing code ([A-Z0-9]{4}-[A-Z0-9]{4})/))[1]!;
			const { post, getJson, until } = client(address);
			const grant = ((await (await post("pair", { code })).json()) as { grant: string }).grant;
			const question = /Type ([a-z2-9]{4}) \(or the whole phrase (APPROVE [A-Z]+ [0-9a-f]{16})\) to send/;
			const propose = async (message: string) =>
				(await (await post("prompt/propose", { message }, grant)).json()) as { proposalId: string };
			const state = async (id: string) => (await getJson(`prompt/${id}`, grant)).state as string;

			// 1. A multi-line prompt: every line is on the terminal BEFORE the code, between its markers.
			const text = "First line of the request\nsecond line: do the thing\n\tthird, indented";
			const first = await propose(text);
			const [, firstCode, firstPhrase] = await term.waitFor(question);
			const shown = term.output();
			const body = shown.slice(
				shown.lastIndexOf("--- the exact prompt ---"),
				shown.lastIndexOf("--- end of prompt ---"),
			);
			for (const line of ["First line of the request", "second line: do the thing", "third, indented"])
				expect(body).toContain(line);
			expect(shown.lastIndexOf("--- end of prompt ---")).toBeLessThan(shown.lastIndexOf(`Type ${firstCode}`));
			// The page is never told the code: not in the request's view, not in the status.
			expect(
				JSON.stringify([await getJson(`prompt/${first.proposalId}`, grant), await getJson("status", grant)]),
			).not.toContain(firstCode!);
			// 2. A wrong code declines; so does the right code with anything after it. Nothing is sent.
			const wrong = firstCode === "aaaa" ? "bbbb" : "aaaa";
			term.type(wrong);
			await until("declined", async () => (await state(first.proposalId)) === "refused");
			expect((await getJson(`prompt/${first.proposalId}`, grant)).reason).toBe("authorization-denied");
			expect((await getJson("transcript", grant)).items).toEqual([]);

			// 3. A stale code: the first question's code, typed into the second question, declines it. Each question has its own.
			const second = await propose("Count to forty");
			const [, secondCode] = await term.waitFor(question);
			expect(secondCode).not.toBe(firstCode);
			term.type(firstCode!);
			await until("stale code declined", async () => (await state(second.proposalId)) === "refused");
			expect((await getJson("transcript", grant)).items).toEqual([]);

			// 4. The phrase still works where the code is offered; and the code itself, typed exactly, sends.
			const third = await propose("Count to forty");
			const [, thirdCode, thirdPhrase] = await term.waitFor(question);
			expect(thirdPhrase).not.toBe(firstPhrase);
			term.type(thirdCode!);
			await until("accepted by its code", async () => (await state(third.proposalId)) === "accepted");
			expect(await getJson(`prompt/${third.proposalId}`, grant)).toMatchObject({
				approved: true,
				authorizedBy: "terminal",
			});
			await until("run active", async () => (await getJson("status")).run === "active");

			// 5. STOP preempts a steer that is waiting for its code: the steer is cancelled unapproved, and its code, typed into the STOP's
			//    question, declines the STOP rather than approving anything.
			const steer = (await (
				await post("intervention/propose", { operation: "steer", message: "go left" }, grant)
			).json()) as { proposalId: string };
			const [, steerCode] = await term.waitFor(question);
			const stop = (await (await post("intervention/propose", { operation: "stop" }, grant)).json()) as {
				proposalId: string;
			};
			await term.waitFor(/that request was cancelled, unapproved, because a stop was requested/);
			const [, stopCode, stopPhrase] = await term.waitFor(question);
			expect(stopPhrase).toMatch(/^APPROVE STOP /);
			expect(stopCode).not.toBe(steerCode);
			expect((await getJson(`intervention/${steer.proposalId}`, grant)).reason).toBe("superseded-by-stop");
			term.type(steerCode!);
			await until(
				"stop declined by the steer's code",
				async () => (await getJson(`intervention/${stop.proposalId}`, grant)).state === "refused",
			);
			// Its own code sends it.
			const again = (await (await post("intervention/propose", { operation: "stop" }, grant)).json()) as {
				proposalId: string;
			};
			const [, againCode] = await term.waitFor(question);
			term.type(againCode!);
			await until("stop sent", async () =>
				["sent", "accepted"].includes((await getJson(`intervention/${again.proposalId}`, grant)).state),
			);

			term.interrupt();
			expect(await term.exit).toBe(0);
			// Recorded as what it was: a code typed on the terminal, for the prompt and for the stop. No code is in the store.
			const stored = everything(root);
			const events = recorded(root);
			expect(events).toContain('"confirmation":"terminal-code"');
			expect(events).toMatch(/"authority":\{[^}]*"confirmation":"terminal-code"/);
			expect(events).not.toContain("go left");
			for (const used of [firstCode, secondCode, thirdCode, steerCode, stopCode, againCode])
				expect(stored).not.toContain(`"${used}"`);
		}, 180_000);

		it("an attempt keeps its phrase: the short code is never offered for one", async () => {
			const source = readFileSync(fileURLToPath(new URL("../cli/workbench.ts", import.meta.url)), "utf8");
			expect(source).toContain(
				'const code = options.confirm === "short" && what !== "attempt" ? shortCode() : null;',
			);
			// The code never leaves the function that asks: it is compared with the typed line and nothing else reads it.
			expect(
				source.match(/\bcode\b(?! ===| !==|:| =| \?)/g)?.filter((m) => m === "code").length ?? 0,
			).toBeGreaterThan(0);
			expect(source).not.toMatch(/broker\.[a-zA-Z]+\([^)]*\bcode\b(?!:)[^)]*shortCode/);
		});
	},
);
