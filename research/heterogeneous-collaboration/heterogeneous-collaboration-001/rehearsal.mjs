import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { startFakeOpenAiServer } from "../../../tests/fixtures/fake-openai-server.ts";
import { readEndoEventStoreV0 } from "../../../storage/event-store-read.ts";
import { recorder, watchHttp } from "./rehearsal-observer.mjs";

process.umask(0o077);
const closing = process.argv[2] === "--close";
const run = process.argv[closing ? 3 : 2];
const privateBase = realpathSync(join(homedir(), ".capy/work"));
const root = run === undefined ? "" : join(run, "legacy");
if (
	process.argv.length !== (closing ? 4 : 3) || !process.stdin.isTTY || !process.stderr.isTTY ||
	run === undefined || dirname(run) !== privateBase || !/^endo-hc001-[a-zA-Z0-9_]+$/.test(run.split("/").at(-1)) ||
	run !== realpathSync(run) || statSync(run).uid !== process.getuid() || (statSync(run).mode & 0o777) !== 0o700 ||
	!existsSync(join(run, "prepared.json")) || existsSync(join(run, "live-window.json"))
) throw new Error("Run in the operator's terminal with a private prepared rehearsal root");

const model = "fake-workbench-control";
const agent = join(run, "rehearsal-agent");
const logs = join(run, "logs");
const timeline = join(logs, "rehearsal-timeline.jsonl");
const cli = resolve(import.meta.dirname, "../../../dist/cli/index.js");
if (closing) {
	if (!existsSync(timeline) || existsSync(join(logs, "rehearsal-result.json")) ||
		!statSync(join(root, "control/pi.rehearsal/endpoint.sock"), { throwIfNoEntry: false })?.isSocket())
		throw new Error("No open rehearsal attachment to close");
	recorder(timeline)("operator-close-command");
	const result = spawnSync("/usr/bin/node", [cli, "steer", "close", "--root", root, "--attachment", "pi.rehearsal"],
		{ stdio: "inherit", timeout: 5000 });
	process.exit(result.status ?? 1);
}
if (readdirSync(join(root, "events")).length !== 0)
	throw new Error("Rehearsal requires an empty legacy event directory");
mkdirSync(agent, { mode: 0o700 });
writeFileSync(timeline, "", { flag: "wx", mode: 0o600 });
const record = recorder(timeline);
watchHttp(record, new Map([["/v1/chat/completions", "fake-provider"]]));
const fake = await startFakeOpenAiServer({
	toolScript: { steps: [], finalText: "WORKBENCH REHEARSAL OK — synthetic reply, no model ran." },
});
record("fake-provider-ready");

let child;
let watchdog;
let forced;
let timeout = false;
let outcome;
const stop = () => {
	record("operator-terminal-term");
	child?.kill("SIGTERM");
};
const observeInterrupt = () => record("operator-terminal-interrupt");
process.on("SIGTERM", stop);
process.on("SIGINT", observeInterrupt);

try {
	writeFileSync(join(agent, "models.json"), JSON.stringify({ providers: { rehearsal: {
		baseUrl: fake.baseUrl, api: "openai-completions", apiKey: "loopback-placeholder",
		compat: { maxTokensField: "max_tokens", supportsStore: false },
		models: [{ id: model, name: model, contextWindow: 4096, maxTokens: 128 }],
	} } }), { mode: 0o600, flag: "wx" });
	writeFileSync(join(agent, "settings.json"), JSON.stringify({
		defaultProjectTrust: "ask", defaultThinkingLevel: "off",
		retry: { enabled: false, provider: { maxRetries: 0, timeoutMs: 10000 } },
	}), { mode: 0o600, flag: "wx" });
	const env = Object.fromEntries(Object.entries(process.env).filter(([k]) =>
		["HOME", "PATH", "LANG", "LC_ALL", "TERM", "COLORTERM", "XDG_RUNTIME_DIR", "DBUS_SESSION_BUS_ADDRESS"].includes(k)
	));
	Object.assign(env, {
		PI_CODING_AGENT_DIR: agent, ENDO_DIGEST_KEY_FILE: join(run, "digest-key"),
		ENDO_REHEARSAL_TIMELINE: timeline,
	});
	console.log("FAKE PROVIDER ONLY — no model, no GPU, no real inference.");
	console.log("Open the workbench URL below and pair with the displayed code (no session-control grant).");
	console.log("Submit this exact prompt once: Say whether this workbench rehearsal completed.");
	console.log("Approve it in this terminal. As soon as WORKBENCH REHEARSAL OK appears, close the rehearsal manually.");
	console.log("For a timestamped close, paste the following in a second Ghostty tab:");
	console.log(`/usr/bin/node '${import.meta.filename}' --close '${run}'`);
	child = spawn("/usr/bin/node", [
		"--import", join(import.meta.dirname, "rehearsal-observer.mjs"),
		cli,
		"develop", "--root", root, "--cwd", join(run, "control"), "--attachment", "pi.rehearsal",
		"--pi", "/usr/bin/pi", "--provider", "rehearsal", "--model", model,
		"--tools", "read", "--mode", "strict", "--confirm", "phrase",
	], { cwd: join(run, "control"), env, stdio: "inherit" });
	record("endo-launch");
	watchdog = setTimeout(() => {
		timeout = true;
		record("rehearsal-watchdog");
		child.kill("SIGTERM");
		forced = setTimeout(() => child.kill("SIGKILL"), 15_000);
	}, 252_000);
	outcome = await new Promise((resolve, reject) => {
		child.once("error", reject);
		child.once("close", (code, signal) => resolve({ code, signal }));
	});
} finally {
	clearTimeout(watchdog);
	clearTimeout(forced);
	process.off("SIGTERM", stop);
	process.off("SIGINT", observeInterrupt);
	const fakeCompletions = fake.completionRequests().length;
	await fake.close();
	record("fake-provider-closed");
	const read = readEndoEventStoreV0(root, { maxBytes: 16 * 1024 * 1024 });
	const events = read.evidence ? read.streams.flatMap((stream) => stream.events.slice(0, stream.evidenceLength)) : [];
	const markers = new Set([
		"harness.attached", "workbench.prompt-proposed", "workbench.prompt-authorized",
		"agent.run-started", "agent.turn-started", "agent.turn-finished",
		"agent.settled", "harness.process-exited", "lifecycle.detached",
	]);
	const lifecycle = events.filter((event) => markers.has(event.kind)).map(({ kind, at, payload }) => ({
		kind, at, ...(kind === "workbench.prompt-authorized"
			? { decision: payload.decision, confirmation: payload.confirmation } : {}),
	}));
	const requests = readFileSync(timeline, "utf8").trim().split("\n").map((line) => JSON.parse(line));
	const ok = (key) => requests.some((row) => row.marker === key && row.status >= 200 && row.status < 300);
	const settledAt = Date.parse(lifecycle.find((event) => event.kind === "agent.settled")?.at);
	const operatorClose = requests.some((row) =>
		(row.marker === "operator-terminal-interrupt" || row.marker === "operator-close-command") &&
		row.unixMs >= settledAt
	);
	const done = !timeout && outcome?.code === 0 && fakeCompletions === 1 && read.evidence &&
		operatorClose &&
		ok("pair-responded") && ok("prompt-responded") &&
		read.aggregate === "complete" && lifecycle.some(({ kind, decision, confirmation }) =>
			kind === "workbench.prompt-authorized" && decision === "allow" && confirmation === "terminal") &&
		["agent.turn-started", "agent.turn-finished", "agent.settled", "lifecycle.detached"]
			.every((kind) => lifecycle.some((e) => e.kind === kind));
	writeFileSync(join(logs, "rehearsal-result.json"), JSON.stringify({
		done, synthetic: true, timeout, outcome, fakeCompletions, operatorClose, lifecycle,
	}, null, 2) + "\n", { flag: "wx", mode: 0o600 });
	console.log(done ? "Fake-provider rehearsal completed and detached." : "Rehearsal incomplete; preserve the diagnostic and do not resend.");
	process.exitCode = done ? 0 : 1;
}
