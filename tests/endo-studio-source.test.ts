// Rules on the source of the Studio command and its packaging, held where a regression would otherwise pass every behavioural test:
// that ordinary commands never load HTTP or the browser page, that the command's modules import only what they should, that the access
// address has exactly one place it can be printed, that nothing here ends the process before it has cleaned up, and that the package
// keeps its conventions (one binary, `dist/`, no runtime dependency, the frontend built after the build empties `dist/`).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { ENDO_USAGE_LINE_V0, endoHelpV0, endoStudioHelpV0 } from "../cli/help.ts";

const root = fileURLToPath(new URL("../", import.meta.url));
const read = (file: string) => readFileSync(join(root, file), "utf8");
const code = (source: string) => source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
const staticImports = (source: string) =>
	[...source.matchAll(/(?:^|\n)\s*(?:import|export)\s+(?:[^;]*?\sfrom\s*)?["']([^"']+)["']/g)].map((m) => m[1]!);
const dynamicImports = (source: string) =>
	[...code(source).matchAll(/\bimport\(\s*["']([^"']+)["']\s*\)/g)].map((m) => m[1]!);

describe("what loads when", () => {
	it("the command table loads Studio lazily: cli/index.ts has no static import of it, and one dynamic import", () => {
		const index = read("cli/index.ts");
		expect(staticImports(index).filter((s) => /studio|cockpit/.test(s))).toEqual([]);
		// The Codex live command (`endo codex`), ACP live command (`endo acp`) and workspace host (`endo workspace open`) are likewise loaded only when asked for.
		expect(dynamicImports(index)).toEqual(["./codex.ts", "./acp.ts", "./studio.ts", "./workspace.ts"]);
	});

	it("Studio loads HTTP and the cockpit library lazily too: its static imports are small, and the host is imported after validation", () => {
		const studio = read("cli/studio.ts");
		expect(staticImports(studio).sort()).toEqual(
			["./help.ts", "./root-args.ts", "node:fs", "node:path", "node:url"].sort(),
		);
		// The OMP, Representation Explorer and Protected Experiment observers are loaded lazily after the host and the arguments were checked.
		expect(dynamicImports(studio)).toEqual([
			"../cockpit-http/host.ts",
			"../adapters/omp/observer.ts",
			"../adapters/observe-representation/observer.ts",
			"../adapters/protected-experiment/observer.ts",
			"./studio-join.ts",
			"../runtime/observation/studio.ts",
		]);
		expect(code(studio).indexOf('import("../adapters/omp/observer.ts")')).toBeGreaterThan(
			code(studio).indexOf("parseEndoStudioArgsV0(argv)"),
		);
		expect(code(studio).indexOf('import("../adapters/observe-representation/observer.ts")')).toBeGreaterThan(
			code(studio).indexOf("parseEndoStudioArgsV0(argv)"),
		);
		expect(code(studio).indexOf('import(\n\t\t\t"../adapters/protected-experiment/observer.ts"')).toBeGreaterThan(
			code(studio).indexOf("parseEndoStudioArgsV0(argv)"),
		);
		const body = code(studio);
		// ...and only after the arguments were parsed and the page's directory found.
		expect(body.indexOf("parseEndoStudioArgsV0(argv)")).toBeLessThan(
			body.indexOf('import("../cockpit-http/host.ts")'),
		);
		expect(body.indexOf("endoStudioUiDirectoryV0()")).toBeLessThan(body.indexOf('import("../cockpit-http/host.ts")'));
		expect(body).toMatch(
			/if \(args\.observationProject !== undefined\) \{\s*try \{\s*const \{ startStudioObservationV0 \} = await import\("\.\.\/runtime\/observation\/studio\.ts"\)/,
		);
	});

	it("the help module stays pure: it imports only what it needs to read the version", () => {
		expect(staticImports(read("cli/help.ts")).sort()).toEqual(["node:fs", "node:path", "node:url"].sort());
	});
});

describe("the command and the host end nothing early and say nothing they should not", () => {
	it("neither Studio nor the host calls process.exit, so cleanup is never bypassed (cli/index.ts, which ends a failed command, may)", () => {
		// The one exception: Studio exits at `beforeExit`, which Node emits only once the event loop has drained, so nothing is left to
		// bypass (and a leak, which would keep the loop alive, still prevents it). It closes the window in which Node has removed the signal
		// listeners and a last Ctrl-C would kill the process. Exactly that statement, once; any other exit is still refused.
		const atDrain = 'process.once("beforeExit", () => process.exit(0));';
		const studio = code(read("cli/studio.ts"));
		expect(studio.split(atDrain)).toHaveLength(2);
		expect(studio.split(atDrain).join(""), "cli/studio.ts").not.toMatch(/process\.exit\b/);
		for (const file of ["cockpit-http/host.ts", "cockpit-http/launch.ts"])
			expect(code(read(file)), file).not.toMatch(/process\.exit\b/);
	});

	it("the access address has one place it can be printed: a single read of baseUrl, written to stdout", () => {
		for (const file of ["cli/studio.ts", "cockpit-http/launch.ts"]) {
			const body = code(read(file));
			expect(body.match(/baseUrl/g), file).toHaveLength(1);
			expect(body, file).toMatch(/process\.stdout\.write\(`[^`]*\$\{server\.baseUrl\}\/\\n`\)/);
		}
		for (const file of ["cli/studio.ts", "cockpit-http/host.ts", "cockpit-http/launch.ts"]) {
			const body = code(read(file));
			expect(body, file).not.toMatch(/console\./);
			expect(body, file).not.toMatch(/\.capability|stack\b|inspect\(/);
		}
	});

	it("Studio writes its notes to stderr before it writes the address to stdout, so a reader that has the address has the notes", () => {
		const body = code(read("cli/studio.ts"));
		const note = body.indexOf("private to this launch");
		const address = body.indexOf("process.stdout.write(`Endophasia Studio");
		expect(note).toBeGreaterThan(-1);
		expect(address).toBeGreaterThan(note);
	});

	it("an error from starting is turned into a fixed sentence or this program's own validation message, never the raw error", () => {
		const studio = code(read("cli/studio.ts"));
		expect(studio).toMatch(/throw new Error\(startupFailure\(error, args\.port\)\)/);
		expect(studio).not.toMatch(/String\(error\)|error\.stack|\$\{error\}/);
		// The only raw message passed on is a TypeError's, which the host and the server write as fixed validation sentences.
		expect(studio).toMatch(/error instanceof TypeError\) return `studio: \$\{error\.message\}`/);
	});

	it("the host reads no environment, starts no process or timer and writes no file itself", () => {
		const host = code(read("cockpit-http/host.ts"));
		expect(host).not.toMatch(/process\.env|child_process|spawn|setTimeout|setInterval|setImmediate/);
		expect(host).not.toMatch(/writeFile|appendFile|mkdir|unlink|\brm\(|rename|copyFile/);
	});

	it("the server is untouched by the launcher work: it still imports only what it did and exposes no listen address option", () => {
		const server = code(read("cockpit-http/server.ts"));
		expect(server).not.toMatch(/\bhost\??:\s*string|options\.host|listen\([^)]*options/);
		expect(server).toMatch(/server\.listen\(\{ host: LOOPBACK, port \}/);
	});
});

describe("what the user is told", () => {
	it("endo --help describes Studio as a long-running command, with its two exceptions, and the usage line lists it", () => {
		expect(ENDO_USAGE_LINE_V0).toMatch(/\|studio\|/);
		const help = endoHelpV0();
		expect(help).toMatch(/Interactive, read-only with respect to the store \(long-running/);
		expect(help).toMatch(/studio \[<root>\] \[--root dir\] \[--port n\] \[--key-file path\]/);
		expect(help).toMatch(/Prints a human line, not a JSON document/);
		expect(help).toMatch(/the first launch creates its own digest key/);
		expect(help).toMatch(/for "studio", also invalid arguments/);
		// The read-only section promises no key is created; Studio is not in it.
		const readOnly = help.slice(help.indexOf("Read-only inspection"), help.indexOf("Interactive, read-only"));
		expect(readOnly).not.toMatch(/studio/);
	});

	it("endo studio --help says what it shows and does not, the loopback binding, the key side effect, the secret address and the exit codes", () => {
		const help = endoStudioHelpV0();
		for (const phrase of [
			/127\.0\.0\.1 only/,
			/Without --join, Studio shows recorded runtime identity, capabilities and session timelines without any live control routes/,
			/With --join, it can route to sessions that their controlling terminals explicitly join/,
			/nothing to the store/,
			/Each joined terminal keeps its own pairing and approvals/,
			/creates its dedicated key file/,
			/mode 0600, in a 0700 directory/,
			/secret for this launch/,
			/never logged and never part of an error/,
			/never created/,
			/0 to 65535, written without leading zeros/,
			/may not be the installation key/,
			/SIGINT \(Ctrl-C\) or SIGTERM/,
		])
			expect(help).toMatch(phrase);
	});

	it("neither help text, nor the page, calls the public command by its development name", () => {
		const visible = (text: string) => text.replaceAll("cockpit-digest-key", "");
		expect(visible(endoHelpV0())).not.toMatch(/cockpit/i);
		expect(visible(endoStudioHelpV0())).not.toMatch(/cockpit/i);
		const page = read("studio-ui/index.html");
		expect(page).toMatch(/<title>Endophasia Studio<\/title>/);
		const text = page.replace(/<[^>]*>/g, " ").replace(/\.\/assets\/\S+/g, "");
		expect(text).not.toMatch(/cockpit/i);
	});
});

describe("the package keeps its conventions", () => {
	const manifest = JSON.parse(read("package.json")) as {
		bin: Record<string, string>;
		files: string[];
		dependencies?: object;
		scripts: Record<string, string>;
	};

	it("one binary, the same files list, no runtime dependency, and the development convenience kept", () => {
		expect(manifest.bin).toEqual({ endo: "dist/cli/index.js" });
		expect(manifest.files).toEqual(["dist/", "README.md", "CHANGELOG.md", "LICENSE"]);
		expect(manifest.dependencies).toBeUndefined();
		expect(manifest.scripts.cockpit).toBe("node scripts/build-studio-ui.mjs && node cockpit-http/launch.ts");
		expect(manifest.scripts["build:studio-ui"]).toBe("node scripts/build-studio-ui.mjs");
		expect(manifest.scripts.prepack).toBe("npm run build");
	});

	it("the frontend is built into dist/ by the one builder, after the build has emptied dist/, with its licence notices beside it", () => {
		const build = read("scripts/build-cli.mjs");
		expect(build).toMatch(/import \{ buildStudioUi, studioUiNotices \} from "\.\/build-studio-ui\.mjs"/);
		expect(build).not.toMatch(/cockpit-ui/);
		expect(build.indexOf("rmSync(")).toBeGreaterThan(-1);
		const page = build.search(/buildStudioUi\(`\$\{root\}dist\/studio-ui`\)/);
		expect(page).toBeGreaterThan(build.indexOf("rmSync("));
		expect(build.indexOf("buildStudioUi(")).toBeGreaterThan(build.indexOf("tsc"));
		expect(build).toMatch(/dist\/licenses\/studio-ui-third-party\.txt/);
		expect(JSON.parse(read("tsconfig.cli.json")).files).toEqual([
			"cli/index.ts",
			"cli/cassette-child.ts",
			"runtime/observation/verification-worker.ts",
		]);
	});

	it("the package-smoke inventory allows exactly the non-JavaScript files the package carries and compares whole sets, not a pattern", () => {
		const smoke = read("scripts/package-smoke.mjs");
		for (const file of [
			"dist/research/fixture-keys/fixture-public.json",
			"dist/research/fixture-keys/fixture-public-alt.json",
		])
			expect(smoke, file).toContain(`"${file}"`);
		// The earlier page is named only to hold an older artifact to what it carried (a build from this checkout must carry none).
		expect(smoke).toMatch(/the build from this checkout carries no earlier page \(dist\/cockpit-ui\)/);
		// The non-JavaScript files are compared as one sorted list; the frontend's are compared against its own manifest.
		expect(smoke).toMatch(/!p\.endsWith\("\.js"\)\)\.sort\(\)\.join\(\) ===\s*\[/);
		expect(smoke).toMatch(/dist\/studio-ui holds exactly the \$\{listed\.length\} files its manifest lists/);
		expect(smoke).toMatch(/no installed JavaScript points at a source map/);
	});
});
