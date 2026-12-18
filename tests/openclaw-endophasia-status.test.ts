// The OpenClaw plugin for COORDINATOR-STATUS-001 (integrations/openclaw-endophasia-status).
//
// - Mocked OpenClaw boundary: the plugin definition is built against a fake `defineToolPlugin` and `Type`, and its one tool is driven the
//   way OpenClaw drives a declarative tool (`execute(params, config, context)`), both with a fake runner (to pin the exact command and the
//   unavailable paths) and with the real runner against a real store, where the read is proven to write nothing.
// - Sandbox: the shipped reader has no unsandboxed mode. A missing or failing bubblewrap is shown, with the real runner, to yield
//   `unavailable` without endo ever running. Tests that need endo to run on a host without bubblewrap inject `unwrapped`, a test-only
//   runner that strips the bwrap prefix, so the opt-out lives here and not in the plugin's config.
// - On a host with bubblewrap, the sandbox is shown read-only from the inside (a write fails with EROFS) with the
//   credential stores masked, which is a negative control for the read-only claim that does not depend on Endophasia's own code.
// - Real SDK: on a host with OpenClaw installed, the same definition is bound to the installed `defineToolPlugin` and its metadata read.

import { spawnSync } from "node:child_process";
import {
	chmodSync,
	copyFileSync,
	existsSync,
	linkSync,
	mkdirSync,
	realpathSync,
	renameSync,
	symlinkSync,
	unlinkSync,
	writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { homedir, userInfo } from "node:os";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
	createEndophasiaStatusPluginV0,
	ENDOPHASIA_STATUS_TOOL_NAME,
	type ToolDefinitionV0,
	type TypeBuilderV0,
} from "../integrations/openclaw-endophasia-status/src/plugin.ts";
import {
	type EndophasiaCommandV0,
	type EndophasiaHostViewV0,
	type EndophasiaRunV0,
	endophasiaStatusCommandV0,
	execEndophasiaV0,
	readEndophasiaStatusV0,
	realHostViewV0,
	validateEndophasiaStatusConfigV0,
} from "../integrations/openclaw-endophasia-status/src/status-reader.ts";
import { DevelopTasksStoreV0 } from "../storage/develop-tasks.ts";
import {
	buildCoordinatorStoreV0,
	COORDINATOR_FIXTURE_SESSION_V0,
	cleanCoordinatorFixturesV0,
	coordinatorTempDirV0,
} from "./coordinator-status-fixture.ts";
import { manifestOf } from "./read-only-manifest.ts";

afterEach(cleanCoordinatorFixturesV0);

const CLI = fileURLToPath(new URL("../cli/index.ts", import.meta.url));
const PROJECT = "endo.project.0123456789abcdef0123456789abcdef";
const BWRAP = "/usr/bin/bwrap";
const bwrapWorks = existsSync(BWRAP) && spawnSync(BWRAP, ["--unshare-all", "--ro-bind", "/", "/", "true"]).status === 0;
const OPENCLAW_SDK = join(homedir(), ".local/lib/node_modules/openclaw/dist/plugin-sdk/tool-plugin.js");

/** A stand-in for TypeBox: records the schema shape as plain JSON-schema-like objects. */
const FakeType: TypeBuilderV0 = {
	Object: (properties, options = {}) => ({ type: "object", properties, ...options }),
	Optional: (schema) => ({ ...(schema as object), optional: true }),
	String: (options = {}) => ({ type: "string", ...options }),
	Boolean: (options = {}) => ({ type: "boolean", ...options }),
	Integer: (options = {}) => ({ type: "integer", ...options }),
	Array: (items, options = {}) => ({ type: "array", items, ...options }),
};

/** The mocked OpenClaw boundary: a `defineToolPlugin` that keeps what it was given and returns the declared tools. */
function mockedOpenClaw(run?: EndophasiaRunV0) {
	let definition: Parameters<Parameters<typeof createEndophasiaStatusPluginV0>[0]["defineToolPlugin"]>[0] | undefined;
	createEndophasiaStatusPluginV0(
		{
			defineToolPlugin: (d) => {
				definition = d;
				return d;
			},
			Type: FakeType,
		},
		run,
	);
	if (definition === undefined) throw new Error("defineToolPlugin was not called");
	const tools = definition.tools((t: ToolDefinitionV0) => t) as ToolDefinitionV0[];
	return { definition, tools, tool: tools[0] as ToolDefinitionV0 };
}

function config(over: Record<string, unknown> = {}) {
	return {
		endo: { node: process.execPath, entry: CLI },
		storeRoot: "/store",
		projects: [{ id: PROJECT, root: "/repo/alpha", label: "alpha" }],
		...over,
	};
}

/** Test-only: run the command bubblewrap would have run, without bubblewrap. Asserts it was handed a bwrap command first. */
const unwrapped: EndophasiaRunV0 = (command, options) => {
	expect(command.file).toBe(BWRAP);
	const inner = command.args.slice(command.args.indexOf("--") + 1);
	return execEndophasiaV0({ file: inner[0]!, args: inner.slice(1), env: command.env }, options);
};

const recorder = (stdout = "{}", code = 0, error: string | null = null) => {
	const calls: EndophasiaCommandV0[] = [];
	const run: EndophasiaRunV0 = async (command) => {
		calls.push(command);
		return { code, signal: null, stdout, error };
	};
	return { calls, run };
};

describe("endophasia-status plugin against a mocked OpenClaw boundary", () => {
	it("declares one optional, read-only tool whose only parameter is a permitted project", () => {
		const { definition, tools, tool } = mockedOpenClaw();
		expect(definition.id).toBe("endophasia-status");
		expect(tools.map((t) => t.name)).toEqual([ENDOPHASIA_STATUS_TOOL_NAME]);
		expect(tool.optional).toBe(true);
		const params = tool.parameters as { properties: Record<string, unknown>; additionalProperties: boolean };
		expect(Object.keys(params.properties)).toEqual(["project"]);
		expect(params.additionalProperties).toBe(false);
		expect((definition.configSchema as { additionalProperties: boolean }).additionalProperties).toBe(false);
		expect(tool.description).toContain("cannot change anything");
	});

	it("runs exactly one fixed command built from config: no shell, scrubbed env, every permitted project", async () => {
		const { calls, run } = recorder("not json");
		const { tool } = mockedOpenClaw(run);
		await tool.execute({}, config({ staleAfterSeconds: 120 }), {});
		expect(calls).toHaveLength(1);
		const call = calls[0]!;
		expect(call.file).toBe(BWRAP);
		expect({
			env: call.env,
			file: call.args[call.args.indexOf("--") + 1],
			args: call.args.slice(call.args.indexOf("--") + 2),
		}).toEqual({
			file: realpathSync(process.execPath),
			args: [
				realpathSync(CLI),
				"coordinator",
				"status",
				"--quiet",
				"--root",
				"/store",
				"--stale-after",
				"120",
				"--project",
				PROJECT,
			],
			env: { PATH: "/usr/local/bin:/usr/bin:/bin", HOME: "/tmp", LANG: "C.UTF-8" },
		});
	});

	it("refuses a project outside the allowlist without running anything, whatever the model passes", async () => {
		const { calls, run } = recorder();
		const { tool } = mockedOpenClaw(run);
		for (const project of [
			"--root /etc",
			"endo.project.ffffffffffffffffffffffffffffffff",
			"../../",
			"alpha; rm -rf ~",
		]) {
			const out = (await tool.execute({ project }, config(), {})) as { ok: boolean; error: string };
			expect(out.ok).toBe(false);
			expect(out.error).toContain("is not a permitted project");
		}
		expect(calls).toEqual([]);
		const named = recorder("x");
		await mockedOpenClaw(named.run).tool.execute({ project: "ALPHA" }, config(), {});
		expect(named.calls[0]!.args.slice(-2)).toEqual(["--project", PROJECT]);
	});

	it("refuses a config that is relative, open-ended or carries unknown keys", async () => {
		const { calls, run } = recorder();
		const { tool } = mockedOpenClaw(run);
		for (const bad of [
			config({ storeRoot: "relative/store" }),
			config({ endo: { node: "node", entry: CLI } }),
			config({ projects: [] }),
			config({ projects: [{ id: "*" }] }),
			config({ extraArgs: ["--write"] }),
			config({ sandbox: "host" }),
			config({ sandbox: "none" }),
			config({ sandbox: "bwrap" }),
		]) {
			const out = (await tool.execute({}, bad, {})) as { ok: boolean; error: string };
			expect(out.ok).toBe(false);
			expect(out.error).toContain("not configured correctly");
		}
		expect(calls).toEqual([]);
	});

	it("reports Endophasia unavailable, with a closed reason, rather than guessing", async () => {
		const cases: [ReturnType<typeof recorder>, string][] = [
			[recorder("", 1), "exited-nonzero"],
			[recorder("", null as never, "timed-out"), "timed-out"],
			[recorder("", null as never, "spawn-failed"), "spawn-failed"],
			[recorder("{ not json"), "not-json"],
			[
				recorder(JSON.stringify({ coordinatorStatus: { schemaVersion: "endo.coordinator-status.v9" } })),
				"invalid-status",
			],
		];
		for (const [rec, reason] of cases) {
			const out = (await mockedOpenClaw(rec.run).tool.execute({}, config(), {})) as Record<string, unknown>;
			expect(out).toMatchObject({ ok: true, availability: "unavailable" });
			expect(out.summary).toContain(reason);
			expect(out.summary).toContain("do not infer any");
			expect(out).not.toHaveProperty("coordinatorStatus");
			expect(out).not.toHaveProperty("status");
		}
	});

	it("always builds a bubblewrap sandbox over an empty root: only what the read needs is mounted, read-only", () => {
		const host = {
			exists: (p: string) => p === "/opt/endo/package.json" || p === "/opt/endo/node_modules",
			link: (p: string) => (p === "/lib" ? "usr/lib" : p === "/bin" ? "usr/bin" : null),
			kind: () => "missing" as const,
			real: (p: string) => p,
		};
		const c = validateEndophasiaStatusConfigV0(
			config({
				endo: { node: "/usr/bin/node", entry: "/opt/endo/cli/index.ts" },
				storeRoot: "/home/op/.local/share/endophasia/store",
				projects: [
					{ id: PROJECT, root: "/repo/alpha", label: "alpha" },
					{ id: "endo.project.ffffffffffffffffffffffffffffffff", root: "/repo/other" },
				],
			}),
		);
		const cmd = endophasiaStatusCommandV0(c, [PROJECT], host);
		expect(cmd.file).toBe(BWRAP);
		const a = cmd.args;
		const binds = (flag: string) => a.flatMap((x, i) => (x === flag ? [a[i + 1]] : []));
		expect(a.slice(0, 5)).toEqual(["--die-with-parent", "--new-session", "--unshare-all", "--tmpfs", "/tmp"]);
		expect(binds("--ro-bind")).toEqual(["/usr", "/opt/endo", "/repo/alpha"]);
		expect(binds("--ro-bind-try")).toEqual([
			"/sbin",
			"/lib64",
			"/etc/ld.so.cache",
			"/etc/localtime",
			"/etc/passwd",
			"/etc/group",
			"/etc/nsswitch.conf",
			"/home/op/.local/share/endophasia/store/develop",
			"/home/op/.local/share/endophasia/store/events",
		]);
		expect(a.join(" ")).toContain("--symlink usr/bin /bin");
		// No whole-host bind, no writable bind, no network, nothing of the home directory or the store's control socket.
		expect(a.join(" ")).not.toMatch(
			/--ro-bind \/ \/|--bind |--share-net|\/home\/op\/\.openclaw|\/store\/control|\/repo\/other/,
		);
		expect(a.slice(a.indexOf("--") + 1, a.indexOf("--") + 3)).toEqual(["/usr/bin/node", "/opt/endo/cli/index.ts"]);
	});

	it("refuses a linked worktree before launch instead of mounting its external Git directory", async () => {
		const f = await buildCoordinatorStoreV0();
		const linked = coordinatorTempDirV0("endo-coord-linked-");
		const added = spawnSync("git", ["worktree", "add", "--detach", linked, "HEAD"], {
			cwd: f.repo,
			encoding: "utf8",
		});
		expect(added.status, added.stderr).toBe(0);
		const { calls, run } = recorder();
		const out = await mockedOpenClaw(run).tool.execute(
			{},
			config({ storeRoot: f.root, projects: [{ id: f.projectId, root: linked }] }),
			{},
		);
		expect(out).toMatchObject({
			availability: "unavailable",
			summary: expect.stringContaining("project-git-layout-refused"),
		});
		expect(JSON.stringify(out)).not.toContain(f.repo);
		expect(calls).toEqual([]);
	});

	it("refuses a config whose project has no absolute root, or the filesystem root", async () => {
		const { calls, run } = recorder();
		const { tool } = mockedOpenClaw(run);
		for (const projects of [[{ id: PROJECT }], [{ id: PROJECT, root: "repo" }], [{ id: PROJECT, root: "/" }]]) {
			const out = (await tool.execute({}, config({ projects }), {})) as { ok: boolean; error: string };
			expect(out.error).toContain("root");
		}
		expect(calls).toEqual([]);
	});

	it("refuses a project root symlink that leaves its parent before launch", async () => {
		const f = await buildCoordinatorStoreV0();
		const alias = join(coordinatorTempDirV0("endo-coord-root-parent-"), "alias");
		symlinkSync(f.repo, alias);
		const { calls, run } = recorder();
		const out = await mockedOpenClaw(run).tool.execute(
			{},
			config({ storeRoot: f.root, projects: [{ id: f.projectId, root: alias }] }),
			{},
		);
		expect(out).toMatchObject({
			availability: "unavailable",
			summary: expect.stringContaining("project-root-refused"),
		});
		expect(calls).toEqual([]);
	});

	it("refuses a status whose returned scope does not match the request", async () => {
		const f = await buildCoordinatorStoreV0();
		const other = spawnSync(process.execPath, [CLI, "coordinator", "status", "--quiet", "--root", f.root], {
			encoding: "utf8",
		});
		expect(other.status, other.stderr).toBe(0);
		const out = (await mockedOpenClaw(recorder(other.stdout).run).tool.execute(
			{},
			config({ storeRoot: f.root, projects: [{ id: f.projectId, root: f.repo }] }),
			{},
		)) as { availability: string; summary: string };
		expect(out.availability).toBe("unavailable");
		expect(out.summary).toContain("returned scope does not match");
	});
});

describe("endophasia-status plugin end to end (real CLI, real store)", () => {
	it.skipIf(!bwrapWorks)(
		"records the canonical mounted root for an allowed alias only in detailed output",
		async () => {
			const f = await buildCoordinatorStoreV0();
			const alias = coordinatorTempDirV0("endo-coord-root-alias-");
			const link = `${alias}-link`;
			symlinkSync(f.repo, link);
			try {
				const c = config({ storeRoot: f.root, projects: [{ id: f.projectId, root: link }] });
				const tool = mockedOpenClaw().tool;
				const read = await tool.execute({}, c, {});
				expect(read).toMatchObject({ availability: "available", status: { projects: [{ head: "clean" }] } });
				expect(read).not.toHaveProperty("projectRoots");
				expect(await tool.execute({}, { ...c, disclose: { detail: true } }, {})).toMatchObject({
					availability: "available",
					projectRoots: [{ projectId: f.projectId, resolvedRoot: f.repo }],
				});
			} finally {
				unlinkSync(link);
			}
		},
	);

	it.skipIf(!bwrapWorks)(
		"does not turn a surviving pass into a task pass after a later same-HEAD failure disappears",
		async () => {
			const f = await buildCoordinatorStoreV0({ repeatWithFailure: true });
			const c = config({ storeRoot: f.root, projects: [{ id: f.projectId, root: f.repo }] });
			const tool = mockedOpenClaw().tool;
			expect(await tool.execute({}, c, {})).toMatchObject({
				availability: "available",
				status: {
					projects: [
						{
							tasks: [
								{ verification: { state: "failing", results: [{ outcome: "failed", relation: "at-head" }] } },
							],
						},
					],
				},
			});
			renameSync(f.failedReceiptPath!, join(f.root, "held-back-receipt.json"));
			const out = await tool.execute({}, c, {});
			expect(out).toMatchObject({
				availability: "available",
				status: {
					projects: [
						{
							tasks: [
								{
									verification: {
										state: "incomplete",
										freshness: "incomplete",
										results: [{ outcome: "passed", relation: "at-head" }],
									},
									gaps: expect.arrayContaining(["receipt-history-unverifiable"]),
								},
							],
						},
					],
				},
			});
		},
	);
	const variants = [
		["test-only unwrapped runner", unwrapped, true],
		["real bwrap", execEndophasiaV0, bwrapWorks],
	] as const;
	for (const [name, run, enabled] of variants)
		it.skipIf(!enabled)(`answers from the real status and writes nothing (${name})`, async () => {
			const f = await buildCoordinatorStoreV0();
			const before = { store: manifestOf(f.root), repo: manifestOf(f.repo) };
			const { tool } = mockedOpenClaw(run);
			const out = (await tool.execute(
				{ project: "disk" },
				config({ storeRoot: f.root, projects: [{ id: f.projectId, root: f.repo, label: "disk" }] }),
				{},
			)) as Record<string, unknown>;
			expect({ store: manifestOf(f.root), repo: manifestOf(f.repo) }).toEqual(before);
			expect(out).toMatchObject({
				ok: true,
				availability: "available",
				provenance: { sandbox: "bwrap", projects: [f.projectId] },
			});
			const status = out.status as { projects: { project: string; tasks: Record<string, unknown>[] }[] };
			expect(status.projects[0]!.project).toBe("disk");
			expect(status.projects[0]!.tasks[0]).toMatchObject({ phase: "awaiting-review" });
			expect(status.projects[0]!.tasks[0]).not.toHaveProperty("title");
			const summary = out.summary as string;
			expect(summary).toContain("1 awaiting review");
			expect(summary).toContain("verification incomplete [incomplete]");
			expect(summary).toContain("no session is linked by any record (relationship unknown)");
			expect(summary).toContain("Sessions with no recorded link to these projects are not counted in this answer.");
			expect(summary).not.toContain("Make ok.mjs succeed");
			expect(JSON.stringify(out)).not.toContain(COORDINATOR_FIXTURE_SESSION_V0);
			expect(out.status).not.toHaveProperty("unlistedSessions");
			expect(out).not.toHaveProperty("coordinatorStatus");
		});

	it("discloses task titles only when the operator configures it", async () => {
		const f = await buildCoordinatorStoreV0();
		const out = (await mockedOpenClaw(unwrapped).tool.execute(
			{},
			config({ storeRoot: f.root, projects: [{ id: f.projectId, root: f.repo }], disclose: { taskTitles: true } }),
			{},
		)) as { summary: string };
		expect(out.summary).toContain('"Make ok.mjs succeed"');
	});

	it.skipIf(!bwrapWorks)(
		"negative control: inside the sandbox only the mounted paths exist, all read-only, with no host network",
		() => {
			const scratch = coordinatorTempDirV0("endo-coord-sandbox-");
			const store = join(scratch, "store");
			const project = join(scratch, "project");
			const code = join(scratch, "code");
			for (const d of ["develop", "events", "control"]) mkdirSync(join(store, d), { recursive: true });
			writeFileSync(join(store, "develop", "tasks.json"), "{}");
			writeFileSync(join(store, "control", "endpoint.sock"), "stand-in for the control socket path");
			mkdirSync(join(project, ".git"), { recursive: true });
			mkdirSync(join(scratch, "home", ".openclaw"), { recursive: true });
			writeFileSync(join(scratch, "home", ".openclaw", "openclaw.json"), '{"secret":"canary"}');
			mkdirSync(join(scratch, "unrequested-project"), { recursive: true });
			writeFileSync(join(scratch, "unrequested-project", "secret.txt"), "canary");
			mkdirSync(code, { recursive: true });
			writeFileSync(join(code, "package.json"), "{}");
			const probe = join(code, "probe.mjs");
			const c = validateEndophasiaStatusConfigV0({
				...config({ storeRoot: store, projects: [{ id: PROJECT, root: project }] }),
				endo: { node: process.execPath, entry: probe },
			});
			const cmd = endophasiaStatusCommandV0(c, [PROJECT]);
			// bwrap creates the parent directories of a bind it was given, so a node binary under the home directory (nvm) leaves a
			// skeleton of the home inside. The expected skeleton is derived from this test's own layout, never from the command: every
			// path this test configures is under `scratch`, and the only other bind is the running node binary itself. Anything else of
			// the home inside fails the control, and the credential must not be readable.
			const home = homedir();
			const skeleton = [
				...new Set(
					[realpathSync(process.execPath), scratch].flatMap((path) => {
						const rel = relative(home, path);
						return path.startsWith("/usr/") || rel === "" || rel.startsWith("..") ? [] : [rel.split(sep)[0]!];
					}),
				),
			];
			const paths = {
				storeFile: join(store, "develop", "tasks.json"),
				write: join(store, "develop", "probe-write"),
				control: join(store, "control", "endpoint.sock"),
				credential: join(scratch, "home", ".openclaw", "openclaw.json"),
				unrequested: join(scratch, "unrequested-project", "secret.txt"),
				hostHome: home,
				skeleton,
			};
			writeFileSync(
				probe,
				[
					'import { spawnSync } from "node:child_process";',
					'import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";',
					`const p = ${JSON.stringify(paths)};`,
					"let write = 'written';",
					"try { writeFileSync(p.write, 'x'); } catch (e) { write = e.code; }",
					"const seen = Object.fromEntries(['storeFile', 'control', 'unrequested'].map((k) => [k, existsSync(p[k])]));",
					"let credential = 'read';",
					"try { readFileSync(p.credential, 'utf8'); } catch (e) { credential = e.code; }",
					"const homeBeyondSkeleton = existsSync(p.hostHome) ? readdirSync(p.hostHome).filter((n) => !p.skeleton.includes(n)) : [];",
					"const userns = existsSync('/usr/bin/unshare') ? spawnSync('/usr/bin/unshare', ['-Ur', 'true']).status : 'no-unshare';",
					"const capEff = /CapEff:\\s*(\\w+)/.exec(readFileSync('/proc/self/status', 'utf8'))[1];",
					"const interfaces = Object.keys((await import('node:os')).networkInterfaces()).sort();",
					"console.log(JSON.stringify({ write, seen, credential, homeBeyondSkeleton, userns, capEff, interfaces, env: Object.keys(process.env).sort(), store: readFileSync(p.storeFile, 'utf8') }));",
				].join("\n"),
			);
			type Inside = {
				write: string;
				seen: Record<string, boolean>;
				credential: string;
				homeBeyondSkeleton: string[];
				userns: number | null | string;
				capEff: string;
				interfaces: string[];
				env: string[];
				store: string;
			};
			const runInside = (args: string[]) => {
				const run = spawnSync(cmd.file, args, { env: cmd.env, encoding: "utf8" });
				expect(run.status, run.stderr).toBe(0);
				return JSON.parse(run.stdout) as Inside;
			};
			const confined = (inside: Inside) => {
				expect(inside.write).toBe("EROFS");
				expect(inside.store).toBe("{}");
				expect(inside.seen).toEqual({ storeFile: true, control: false, unrequested: false });
				expect(inside.credential).toBe("ENOENT");
				expect(inside.homeBeyondSkeleton).toEqual([]);
				// No nested user namespace and no capabilities (--unshare-user --disable-userns --cap-drop ALL).
				expect(inside.userns).not.toBe(0);
				expect(inside.capEff).toMatch(/^0+$/);
				expect(inside.interfaces.filter((i) => i !== "lo")).toEqual([]);
				expect(inside.env).toEqual(
					["HOME", "LANG", "PATH"].concat(inside.env.includes("PWD") ? ["PWD"] : []).sort(),
				);
			};
			confined(runInside(cmd.args));
			// Mutation: a launcher bug that bound a directory of the home (here a synthetic stand-in for ~/.config) must fail the
			// control, which a skeleton taken from the command's own binds would have accepted.
			const standIn = join(scratch, "config-stand-in");
			mkdirSync(standIn);
			const mutated = [...cmd.args];
			mutated.splice(mutated.indexOf("--"), 0, "--ro-bind", standIn, join(home, ".config"));
			const leaked = runInside(mutated);
			expect(leaked.homeBeyondSkeleton).toEqual([".config"]);
			expect(() => confined(leaked)).toThrow();
			// Control for the control: outside the sandbox the same probe writes and sees every one of those paths.
			const outside = spawnSync(process.execPath, [probe], { env: cmd.env, encoding: "utf8" });
			const seenOutside = JSON.parse(outside.stdout) as Inside;
			expect(seenOutside.write).toBe("written");
			expect(seenOutside.seen).toEqual({ storeFile: true, control: true, unrequested: true });
			expect(seenOutside.credential).toBe("read");
			// A count, not the names: the real home's listing is not test output.
			expect(seenOutside.homeBeyondSkeleton.length).toBeGreaterThan(0);
			expect(seenOutside.userns).toBe(0);
			expect(seenOutside.interfaces.some((i) => i !== "lo")).toBe(true);
		},
	);
});

describe("endophasia-status sandbox never mounts the home directory, its XDG or credential directories, the store or / (F-03)", () => {
	const SENTINEL = "F03-SENTINEL-synthetic-not-a-credential";

	/** A pure host view: only `files` exist (as files) and `dirs` as directories, nothing is a symlink, and `real` maps through `reals`. */
	function fakeHost(
		homes: string[],
		files: string[],
		o: { reals?: Record<string, string>; dirs?: string[]; env?: Record<string, string> } = {},
	): EndophasiaHostViewV0 {
		return {
			exists: (p) => files.includes(p) || (o.dirs ?? []).includes(p),
			link: () => null,
			kind: (p) => ((o.dirs ?? []).includes(p) ? "directory" : files.includes(p) ? "other" : "missing"),
			real: (p) => o.reals?.[p] ?? p,
			homes: () => homes,
			env: () => o.env ?? {},
		};
	}

	const pureRead = (endo: { node: string; entry: string }, host: EndophasiaHostViewV0, storeRoot = "/store") => {
		const { calls, run } = recorder();
		const read = readEndophasiaStatusV0(
			validateEndophasiaStatusConfigV0(
				config({ endo, storeRoot, projects: [{ id: PROJECT, root: "/repo/alpha" }] }),
			),
			[PROJECT],
			{ run, host },
		);
		return { calls, read };
	};
	const command = (endo: { node: string; entry: string }, host: EndophasiaHostViewV0, storeRoot = "/store") => {
		const a = endophasiaStatusCommandV0(
			validateEndophasiaStatusConfigV0(config({ endo, storeRoot })),
			[PROJECT],
			host,
		).args;
		return {
			binds: a.flatMap((x, i) => (x === "--ro-bind" ? [a[i + 1]] : [])),
			exec: a.slice(a.indexOf("--") + 1, a.indexOf("--") + 3),
			args: a,
		};
	};
	const endoPackage = ["/opt/endo/package.json", "/opt/endo/node_modules"];

	it("binds only the resolved node binary, never its install prefix, and executes that resolved path", () => {
		const host = fakeHost(["/home/op"], endoPackage, {
			reals: { "/home/op/bin/node-link": "/home/op/.nvm/versions/node/v22.19.0/bin/node" },
		});
		const entry = "/opt/endo/cli/index.ts";
		for (const node of [
			"/home/op/bin/node",
			"/home/op/.local/bin/node",
			"/home/op/.local/share/bin/node",
			"/home/op/.config/bin/node",
			"/home/op/.nvm/versions/node/v22.19.0/bin/node",
			"/opt/node/bin/node",
		]) {
			const cmd = command({ node, entry }, host);
			expect(cmd.binds, node).toEqual(["/usr", node, "/opt/endo", "/repo/alpha"]);
			expect(cmd.exec, node).toEqual([node, entry]);
		}
		expect(command({ node: "/usr/bin/node", entry }, host).binds).toEqual(["/usr", "/opt/endo", "/repo/alpha"]);
		// A symlinked node is bound and executed at its resolved path, which is the one that exists inside (F-03 F3).
		const linked = command({ node: "/home/op/bin/node-link", entry }, host);
		expect(linked.binds).toEqual([
			"/usr",
			"/home/op/.nvm/versions/node/v22.19.0/bin/node",
			"/opt/endo",
			"/repo/alpha",
		]);
		expect(linked.exec).toEqual(["/home/op/.nvm/versions/node/v22.19.0/bin/node", entry]);
		// A symlinked entry is resolved before its code root is found, and the resolved entry is what runs.
		const viaLink = command(
			{ node: "/usr/bin/node", entry: "/srv/endo-link/cli/index.ts" },
			fakeHost(["/home/op"], endoPackage, { reals: { "/srv/endo-link/cli/index.ts": entry } }),
		);
		expect(viaLink.binds).toEqual(["/usr", "/opt/endo", "/repo/alpha"]);
		expect(viaLink.exec).toEqual(["/usr/bin/node", entry]);
	});

	it("refuses a node that resolves to a directory or into a credential store or the control directory", async () => {
		const entry = "/opt/endo/cli/index.ts";
		for (const [node, dirs] of [
			["/opt/node-dir", ["/opt/node-dir"]],
			["/home/op/.ssh/node", []],
			["/home/op/.openclaw/bin/node", []],
			["/store/control/node", []],
		] as const) {
			const { calls, read } = pureRead({ node, entry }, fakeHost(["/home/op"], endoPackage, { dirs: [...dirs] }));
			expect(await read, node).toMatchObject({ availability: "unavailable", reason: "node-binary-refused" });
			expect(calls, node).toEqual([]);
		}
	});

	it("requires endo's code root to be the entry's own package, refusing one that is or contains a guarded directory", async () => {
		const node = "/usr/bin/node";
		const homeIsAPackage = ["/home/op/package.json", "/home/op/node_modules"];
		expect(command({ node, entry: "/opt/endo/cli/index.ts" }, fakeHost(["/home/op"], endoPackage)).binds[1]).toBe(
			"/opt/endo",
		);
		// The entry's own package, even when an enclosing package has the node_modules.
		const nested = [
			...homeIsAPackage,
			"/home/op/src/endo/packages/cli/package.json",
			"/home/op/src/endo/package.json",
			"/home/op/src/endo/node_modules",
		];
		expect(
			command({ node, entry: "/home/op/src/endo/packages/cli/main.ts" }, fakeHost(["/home/op"], nested)).binds[1],
		).toBe("/home/op/src/endo/packages/cli");
		const refused: [string, string[], { homes?: string[]; env?: Record<string, string>; store?: string }][] = [
			// No package of its own below the home (which has package.json and node_modules): refused, never the home.
			["/home/op/work/probe.mjs", homeIsAPackage, {}],
			["/home/op/Documents/x.mjs", homeIsAPackage, {}],
			["/home/op/probe.mjs", homeIsAPackage, {}],
			// The XDG and credential directories, as the entry's directory or the package that contains it.
			["/home/op/.local/share/probe.mjs", ["/home/op/.local/share/package.json"], {}],
			["/home/op/.local/state/probe.mjs", ["/home/op/.local/state/package.json"], {}],
			["/home/op/.config/probe.mjs", ["/home/op/.config/package.json"], {}],
			["/home/op/.cache/probe.mjs", ["/home/op/.cache/package.json"], {}],
			["/home/op/.ssh/endo/probe.mjs", ["/home/op/.ssh/endo/package.json"], {}],
			["/home/op/.openclaw/endo/probe.mjs", ["/home/op/.openclaw/endo/package.json"], {}],
			["/srv/probe.mjs", ["/srv/package.json"], { env: { XDG_CONFIG_HOME: "/srv/op-config" } }],
			// A package that contains the store (and its control socket).
			[
				"/home/op/.local/share/endophasia/probe.mjs",
				["/home/op/.local/share/endophasia/package.json"],
				{ store: "/home/op/.local/share/endophasia/store" },
			],
			["/opt/endo/store/control/x.mjs", ["/opt/endo/store/control/package.json"], { store: "/opt/endo/store" }],
			// A home that is the passwd entry's but not $HOME's is guarded as well.
			["/home/op/probe.mjs", ["/home/op/package.json"], { homes: ["/tmp/other-home", "/home/op"] }],
			// No package anywhere: refused rather than mounting the entry's directory.
			["/opt/bare/probe.mjs", [], {}],
			["/probe.mjs", [], {}],
		];
		for (const [entry, files, o] of refused) {
			const host = fakeHost(o.homes ?? ["/home/op"], files, o.env === undefined ? {} : { env: o.env });
			const { calls, read } = pureRead({ node, entry }, host, o.store);
			expect(await read, entry).toMatchObject({ availability: "unavailable", reason: "code-root-refused" });
			expect(calls, entry).toEqual([]);
		}
		// Contrast: guarding only $HOME's home would have made the passwd home the code root.
		expect(
			command({ node, entry: "/home/op/probe.mjs" }, fakeHost(["/tmp/other-home"], ["/home/op/package.json"]))
				.binds[1],
		).toBe("/home/op");
	});

	it("runs with no nested user namespace and no capabilities", () => {
		const { args } = command(
			{ node: "/usr/bin/node", entry: "/opt/endo/cli/index.ts" },
			fakeHost(["/home/op"], endoPackage),
		);
		expect(args.slice(0, args.indexOf("--"))).toEqual(
			expect.arrayContaining(["--unshare-all", "--unshare-user", "--disable-userns", "--cap-drop", "ALL"]),
		);
		expect(args[args.indexOf("--cap-drop") + 1]).toBe("ALL");
	});

	it("guards both the HOME variable's home and the passwd entry's home on the real host view", async () => {
		const passwdHome = userInfo().homedir;
		const other = coordinatorTempDirV0("endo-coord-other-home-");
		const saved = process.env.HOME;
		process.env.HOME = other;
		try {
			expect(realHostViewV0.homes?.()).toEqual(expect.arrayContaining([other, passwdHome]));
			// An entry directly in the passwd home (which has package.json on some hosts) is refused even with HOME elsewhere.
			const { calls, read } = pureRead(
				{ node: "/usr/bin/node", entry: join(passwdHome, "probe.mjs") },
				realHostViewV0,
			);
			expect(await read).toMatchObject({ availability: "unavailable", reason: "code-root-refused" });
			expect(calls).toEqual([]);
		} finally {
			process.env.HOME = saved;
		}
	});

	/**
	 * A real synthetic home: sentinel files where credentials and personal data usually live, a package.json and node_modules at its
	 * top (as on a host where npm was once run in ~), the default store under ~/.local/share with a live control socket, and a working
	 * node binary at each install layout (hard links to one copy of the running node, so each is a real executable whose real path is
	 * its own, plus a symlink). The nvm prefix holds a sentinel etc/npmrc and a global package. The project lives outside the home.
	 */
	function syntheticHome() {
		const home = coordinatorTempDirV0("endo-coord-home-");
		const nvm = join(home, ".nvm", "versions", "node", "v22.0.0");
		const sentinels = {
			ssh: join(home, ".ssh", "id_ed25519"),
			openclaw: join(home, ".openclaw", "openclaw.json"),
			localShare: join(home, ".local", "share", "keyrings", "login.keyring"),
			localState: join(home, ".local", "state", "history"),
			config: join(home, ".config", "gh", "hosts.yml"),
			cache: join(home, ".cache", "token"),
			homeFile: join(home, ".netrc"),
			homeModules: join(home, "node_modules", "left-behind", "index.js"),
			nvmNpmrc: join(nvm, "etc", "npmrc"),
			nvmGlobal: join(nvm, "lib", "node_modules", "global-cli", "index.js"),
		};
		for (const path of Object.values(sentinels)) {
			mkdirSync(dirname(path), { recursive: true });
			writeFileSync(path, SENTINEL);
		}
		writeFileSync(join(home, "package.json"), "{}");
		const nodes = {
			nvm: join(nvm, "bin", "node"),
			localBin: join(home, ".local", "bin", "node"),
			homeBin: join(home, "bin", "node"),
			localShareBin: join(home, ".local", "share", "bin", "node"),
			configBin: join(home, ".config", "bin", "node"),
			symlink: join(home, "links", "node"),
		};
		mkdirSync(dirname(nodes.nvm), { recursive: true });
		copyFileSync(process.execPath, nodes.nvm);
		chmodSync(nodes.nvm, 0o755);
		for (const path of [nodes.localBin, nodes.homeBin, nodes.localShareBin, nodes.configBin]) {
			mkdirSync(dirname(path), { recursive: true });
			linkSync(nodes.nvm, path);
		}
		mkdirSync(dirname(nodes.symlink), { recursive: true });
		symlinkSync(nodes.nvm, nodes.symlink);
		const store = join(home, ".local", "share", "endophasia", "store");
		for (const d of ["develop", "events", "control"]) mkdirSync(join(store, d), { recursive: true });
		const socket = join(store, "control", "endpoint.sock");
		const probe = [
			'import { readFileSync } from "node:fs";',
			'import { connect } from "node:net";',
			`const paths = ${JSON.stringify(sentinels)};`,
			"const read = (p) => { try { return readFileSync(p, 'utf8'); } catch (e) { return e.code; } };",
			"const out = Object.fromEntries(Object.entries(paths).map(([k, p]) => [k, read(p)]));",
			`out.control = await new Promise((done) => { const s = connect(${JSON.stringify(socket)}); s.on("connect", () => { s.destroy(); done("connected"); }); s.on("error", (e) => done(e.code)); });`,
			"console.log(JSON.stringify(out));",
		].join("\n");
		const entries = {
			pkg: join(home, "src", "endo", "probe.mjs"),
			link: join(home, "links", "probe.mjs"),
			home: join(home, "probe.mjs"),
			documents: join(home, "Documents", "probe.mjs"),
			localShare: join(home, ".local", "share", "probe.mjs"),
			storeParent: join(home, ".local", "share", "endophasia", "probe.mjs"),
		};
		for (const [name, entry] of Object.entries(entries)) {
			if (name === "link") continue;
			mkdirSync(dirname(entry), { recursive: true });
			writeFileSync(entry, probe);
		}
		writeFileSync(join(dirname(entries.pkg), "package.json"), "{}");
		writeFileSync(join(dirname(entries.storeParent), "package.json"), "{}");
		symlinkSync(entries.pkg, entries.link);
		const project = join(coordinatorTempDirV0("endo-coord-home-project-"), "project");
		mkdirSync(join(project, ".git"), { recursive: true });
		return { home, sentinels, nodes, entries, store, socket, project };
	}

	type Home = ReturnType<typeof syntheticHome>;
	const layouts: {
		name: string;
		node: keyof Home["nodes"] | "/usr/bin/node";
		entry: keyof Home["entries"];
		outcome: "launched" | "code-root-refused";
	}[] = [
		{ name: "/usr/bin/node", node: "/usr/bin/node", entry: "pkg", outcome: "launched" },
		{ name: "an nvm prefix with etc/npmrc", node: "nvm", entry: "pkg", outcome: "launched" },
		{ name: "~/.local/bin/node", node: "localBin", entry: "pkg", outcome: "launched" },
		{ name: "~/bin/node", node: "homeBin", entry: "pkg", outcome: "launched" },
		{ name: "~/.local/share/bin/node", node: "localShareBin", entry: "pkg", outcome: "launched" },
		{ name: "~/.config/bin/node", node: "configBin", entry: "pkg", outcome: "launched" },
		{ name: "a symlinked node, symlinked entry", node: "symlink", entry: "link", outcome: "launched" },
		{ name: "an nvm prefix, entry in ~", node: "nvm", entry: "home", outcome: "code-root-refused" },
		{ name: "an nvm prefix, entry in ~/Documents", node: "nvm", entry: "documents", outcome: "code-root-refused" },
		{
			name: "an nvm prefix, entry in ~/.local/share",
			node: "nvm",
			entry: "localShare",
			outcome: "code-root-refused",
		},
		{
			name: "an nvm prefix, entry in a package holding the store",
			node: "nvm",
			entry: "storeParent",
			outcome: "code-root-refused",
		},
	];
	for (const layout of layouts)
		it.skipIf(!bwrapWorks || (layout.node === "/usr/bin/node" && !existsSync("/usr/bin/node")))(
			`node at ${layout.name}: no home sentinel or control socket is reachable inside, or the read is refused before launch`,
			async () => {
				const h = syntheticHome();
				const node = layout.node === "/usr/bin/node" ? layout.node : h.nodes[layout.node];
				const entry = h.entries[layout.entry];
				const host: EndophasiaHostViewV0 = { ...realHostViewV0, homes: () => [h.home] };
				const server = createServer();
				await new Promise<void>((done) => server.listen(h.socket, done));
				try {
					let launched = false;
					let stdout = "";
					const run: EndophasiaRunV0 = async (command, options) => {
						launched = true;
						const ran = await execEndophasiaV0(command, options);
						stdout = ran.stdout;
						return ran;
					};
					const c = validateEndophasiaStatusConfigV0(
						config({ storeRoot: h.store, projects: [{ id: PROJECT, root: h.project }], endo: { node, entry } }),
					);
					const read = await readEndophasiaStatusV0(c, [PROJECT], { run, host });
					const keys = [...Object.keys(h.sentinels), "control"];
					if (layout.outcome === "launched") {
						// The probe ran and printed its own JSON, which is not a status document.
						expect(read).toMatchObject({ availability: "unavailable", reason: "invalid-status" });
						expect(JSON.parse(stdout)).toEqual(Object.fromEntries(keys.map((k) => [k, "ENOENT"])));
					} else {
						expect(read).toMatchObject({ availability: "unavailable", reason: layout.outcome });
						expect(launched).toBe(false);
					}
					// Control: outside the sandbox the same node runs the same probe, reads every sentinel and reaches the socket.
					const outside = spawnSync(node, [entry], { encoding: "utf8" });
					expect(outside.status, outside.stderr).toBe(0);
					expect(JSON.parse(outside.stdout)).toEqual({
						...Object.fromEntries(Object.keys(h.sentinels).map((k) => [k, SENTINEL])),
						control: "connected",
					});
				} finally {
					await new Promise((done) => server.close(done));
				}
			},
		);
});

describe("endophasia-status plugin returns only what a status answer needs (real CLI, real store)", () => {
	const CANARY = "CANARY-7f3a9c";

	it("drops argv-derived command strings, identifiers, commit ids, project names and store-wide counts unless detail is disclosed", async () => {
		const f = await buildCoordinatorStoreV0({ checkArgv: ["node", "ok.mjs", CANARY] });
		const head = spawnSync("git", ["rev-parse", "HEAD"], { cwd: f.repo, encoding: "utf8" }).stdout.trim();
		const base = config({ storeRoot: f.root, projects: [{ id: f.projectId, root: f.repo }] });
		const out = (await mockedOpenClaw(unwrapped).tool.execute({}, base, {})) as Record<string, unknown>;
		expect(out.availability).toBe("available");
		const text = JSON.stringify(out);
		for (const secret of [
			CANARY,
			COORDINATOR_FIXTURE_SESSION_V0,
			"disk-0001",
			head,
			head.slice(0, 12),
			"Disk Demo",
			"endo.receipt.",
		])
			expect(text).not.toContain(secret);
		expect(out).not.toHaveProperty("coordinatorStatus");
		expect(out.status).not.toHaveProperty("unlistedSessions");

		const detailed = (await mockedOpenClaw(unwrapped).tool.execute(
			{},
			{ ...base, disclose: { detail: true } },
			{},
		)) as Record<string, unknown>;
		// The canary really was in the record: only the explicit detail setting returns it.
		expect(JSON.stringify(detailed.coordinatorStatus)).toContain(CANARY);
		expect(JSON.stringify(detailed.coordinatorStatus)).toContain("[not disclosed]");
	});

	it("keeps a completed task's qualification in the summary", async () => {
		const f = await buildCoordinatorStoreV0();
		const tasks = new DevelopTasksStoreV0(f.root);
		const moved = tasks.setStatus(f.projectId, f.taskId, f.revision, "done", null);
		expect(moved.ok).toBe(true);
		const out = (await mockedOpenClaw(unwrapped).tool.execute(
			{},
			config({ storeRoot: f.root, projects: [{ id: f.projectId, root: f.repo }] }),
			{},
		)) as { summary: string };
		expect(out.summary).toContain(`- [completed] ${f.taskId}: gaps: completed-not-reverified.`);
	});
});

describe("endophasia-status plugin fails closed when bubblewrap is unavailable (real runner)", () => {
	function failClosedProbe() {
		const scratch = coordinatorTempDirV0("endo-coord-failclosed-");
		const marker = join(scratch, "endo-ran");
		const entry = join(scratch, "code", "endo.mjs");
		mkdirSync(join(scratch, "code"));
		writeFileSync(join(scratch, "code", "package.json"), "{}");
		writeFileSync(
			entry,
			`import { writeFileSync } from "node:fs"; try { writeFileSync(${JSON.stringify(marker)}, "ran"); } catch {} console.log("ENDO-RAN");`,
		);
		const failingBwrap = join(scratch, "bwrap-userns-denied");
		writeFileSync(failingBwrap, "#!/bin/sh\necho 'bwrap: setting up uid map: Permission denied' >&2\nexit 1\n");
		chmodSync(failingBwrap, 0o755);
		let stdout = "";
		const run: EndophasiaRunV0 = async (command, options) => {
			const ran = await execEndophasiaV0(command, options);
			stdout = ran.stdout;
			return ran;
		};
		const read = async (bwrapPath: string) =>
			(await mockedOpenClaw(run).tool.execute(
				{},
				config({
					storeRoot: scratch,
					projects: [{ id: PROJECT, root: scratch }],
					endo: { node: process.execPath, entry },
					bwrapPath,
				}),
				{},
			)) as { availability: string; summary: string; provenance: { sandbox: string } };
		return { scratch, marker, failingBwrap, read, stdout: () => stdout };
	}

	it("bwrap missing or unable to start => unavailable, and endo never runs directly", async () => {
		const p = failClosedProbe();
		for (const [bwrapPath, reason] of [
			[join(p.scratch, "no-such-bwrap"), "spawn-failed"],
			[p.failingBwrap, "exited-nonzero"],
		] as const) {
			const out = await p.read(bwrapPath);
			expect(out.availability).toBe("unavailable");
			expect(out.summary).toContain(reason);
			expect(out.provenance.sandbox).toBe("bwrap");
			expect(p.stdout()).not.toContain("ENDO-RAN");
			expect(existsSync(p.marker)).toBe(false);
		}
	});

	it.skipIf(!bwrapWorks)(
		"control: with a working bwrap the same entry does run, inside the read-only sandbox",
		async () => {
			const p = failClosedProbe();
			const out = await p.read(BWRAP);
			expect(out.availability).toBe("unavailable");
			expect(out.summary).toContain("not-json");
			expect(p.stdout()).toContain("ENDO-RAN");
			expect(existsSync(p.marker)).toBe(false);
		},
	);
});

describe("endophasia-status plugin against the installed OpenClaw SDK (host only)", () => {
	it.skipIf(!existsSync(OPENCLAW_SDK))(
		"binds to the real defineToolPlugin and declares endophasia_status",
		async () => {
			const sdk = (await import(OPENCLAW_SDK)) as {
				defineToolPlugin: Parameters<typeof createEndophasiaStatusPluginV0>[0]["defineToolPlugin"];
				getToolPluginMetadata: (entry: unknown) => {
					id: string;
					tools: { name: string; optional?: boolean; parameters: unknown }[];
				};
			};
			const typebox = (await import(
				join(homedir(), ".local/lib/node_modules/openclaw/node_modules/typebox/build/index.mjs")
			)) as {
				Type: TypeBuilderV0;
			};
			const entry = createEndophasiaStatusPluginV0({ defineToolPlugin: sdk.defineToolPlugin, Type: typebox.Type });
			const meta = sdk.getToolPluginMetadata(entry);
			expect(meta.id).toBe("endophasia-status");
			expect(meta.tools.map((t) => [t.name, t.optional])).toEqual([["endophasia_status", true]]);
			expect(JSON.stringify(meta.tools[0]!.parameters)).toContain('"project"');
		},
	);
});
