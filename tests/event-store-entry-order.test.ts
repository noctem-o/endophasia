import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, expect, it } from "vitest";
import { migrateEndoEventStoreV0 } from "../storage/store-format-write.ts";
import { installFakePi } from "./fixtures/fake-pi/install.ts";
import { concurrentEvent } from "./helpers/concurrent-event-fixture.ts";
import { openTestLegacyStoreV0 } from "./helpers/legacy-store.ts";

const paths = (file: string) => fileURLToPath(new URL(file, import.meta.url));
const CLI = paths("../cli/index.ts");
const PRELOAD = paths("./fixtures/event-store-first-write.mjs");
const DRIVER = paths("./fixtures/event-store-entry.ts");
type State = "absent" | "legacy-only" | "legacy-uninitialised" | "mixed" | "format-barrier-broken";
const states: State[] = ["absent", "legacy-only", "legacy-uninitialised", "mixed", "format-barrier-broken"];
const entryPoints = [
	"pi-attach",
	"pi-identify",
	"codex-check",
	"codex-session",
	"codex-workbench",
	"ingest",
	"dsh",
	"fixture",
	"capture",
	"develop",
] as const;
const CODEX = paths("./fixtures/fake-codex-app-server.mjs");
const hasScript = spawnSync("script", ["--version"], { encoding: "utf8" }).status === 0;
const quote = (arg: string) => `'${arg.replaceAll("'", "'\\''")}'`;
let area: string;
let pi: ReturnType<typeof installFakePi>;
beforeAll(() => {
	area = mkdtempSync(join(tmpdir(), "endo-first-write-"));
	pi = installFakePi("1.0.0", join(area, "fake-pi"));
	mkdirSync(join(area, "source"));
	writeFileSync(
		join(area, "source", "session.v4.jsonl"),
		readFileSync(paths("../research/dsh-native/fixtures/real/tool-read.events.jsonl")),
	);
	mkdirSync(join(area, "fixture", "blobs"), { recursive: true });
	writeFileSync(join(area, "fixture", "session.events.jsonl"), JSON.stringify(concurrentEvent("pi.default")));
	writeFileSync(join(area, "fixture", "capture.events.jsonl"), "");
	writeFileSync(join(area, "fixture", "evidence.jsonl"), "");
	writeFileSync(
		join(area, "event.json"),
		JSON.stringify({ ...concurrentEvent("endo.ingest"), producer: "endo.ingest" }),
	);
});
afterAll(() => {
	if (area !== undefined) rmSync(area, { recursive: true, force: true });
});

it.for(states.flatMap((state) => entryPoints.map((entry) => ({ state, entry }))))(
	"C31 $entry decides the $state root before its first write",
	({ state, entry }, context) => {
		const codexSession = entry === "codex-session" || entry === "codex-workbench";
		context.skip(codexSession && !hasScript, "requires the util-linux script PTY");
		const root = join(area, `${entry}-${state}`);
		if (state === "legacy-uninitialised") mkdirSync(join(root, "develop"), { recursive: true });
		if (state === "legacy-only" || state === "mixed" || state === "format-barrier-broken") {
			const seed = openTestLegacyStoreV0(root);
			seed.ingest(concurrentEvent("fixture.seed"));
			seed.close();
		}
		if (state === "mixed" || state === "format-barrier-broken") migrateEndoEventStoreV0(root, true);
		if (state === "format-barrier-broken") rmSync(join(root, "events", "session-attachment.lock"));
		const pathsByEntry = {
			"pi-attach": [CLI, "harness", "attach", "--root", root, "--cwd", area, "--pi", pi.bin],
			"pi-identify": [CLI, "harness", "identify", "--root", root, "--pi", pi.bin],
			"codex-check": [CLI, "codex", "check", "--root", root, "--cwd", area, "--executable", CODEX],
			"codex-session": [CLI, "codex", "session", "--root", root, "--cwd", area, "--executable", CODEX],
			"codex-workbench": [
				CLI,
				"codex",
				"session",
				"--workbench",
				"--root",
				root,
				"--cwd",
				area,
				"--executable",
				CODEX,
			],
			ingest: [CLI, "ingest", "--root", root, join(area, "event.json")],
			dsh: [CLI, "dsh", "import", "--root", root, join(area, "source")],
			fixture: [DRIVER, "fixture", root, join(area, "fixture")],
			capture: [DRIVER, "capture", root],
			develop: [CLI, "project", "add", "--root", root, "--name", "Fixture project", "--path", area],
		};
		const argv = [process.execPath, "--import", PRELOAD, ...pathsByEntry[entry]];
		const ran = spawnSync(
			codexSession ? "script" : argv[0]!,
			codexSession ? ["-qefc", `exec ${argv.map(quote).join(" ")}`, "/dev/null"] : argv.slice(1),
			{
				env: {
					PATH: process.env.PATH,
					HOME: area,
					XDG_DATA_HOME: join(area, "xdg"),
					ENDO_DIGEST_KEY_FILE: join(area, "digest-key"),
					ENDO_TEST_WRITE_ROOT: root,
					...(codexSession ? { FAKE_CODEX_SCENARIO: "permissive-approval-never" } : {}),
				},
				encoding: "utf8",
				timeout: 10_000,
			},
		);
		const output = codexSession ? ran.stdout : ran.stderr;
		const audit = output
			.split("\n")
			.filter((line) => line.startsWith("#store-audit "))
			.map((line) => JSON.parse(line.slice(13)));
		const refuse =
			state === "format-barrier-broken" ||
			(state === "absent" && (entry === "ingest" || entry === "dsh")) ||
			(state !== "absent" && entry === "fixture");
		expect(ran.status, output).toBe(refuse || codexSession ? 1 : 0);
		if (codexSession && !refuse) expect(output).toContain("Codex offline policy check failed");
		expect(audit[0]).toMatchObject({ decision: state });
		const writes = audit.filter((item) => "write" in item);
		if (refuse) expect(writes).toEqual([]);
		else expect(writes.length).toBeGreaterThan(0);
	},
);
