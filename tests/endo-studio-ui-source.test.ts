// What the Studio frontend's source is allowed to contain. The frontend shows text from a store, so it must have no way to turn that text
// into markup, a request, a style or a script; it must reach nothing outside the Studio server; and it must run nothing in the
// background. Joined attachment discovery samples only while live DEVELOP is visible. These are facts about the source, held here so a
// later change that breaks one fails a test rather than a review. (They are
// the rules the page this frontend replaces was held to, carried over, plus the rules that are new with React.)
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const root = fileURLToPath(new URL("../studio-ui/", import.meta.url));
const sourceDir = join(root, "src");
const walk = (dir: string): string[] =>
	readdirSync(dir).flatMap((name) => {
		const path = join(dir, name);
		return statSync(path).isDirectory() ? walk(path) : [path];
	});
const files = walk(sourceDir).map((path) => relative(sourceDir, path));
const read = (path: string) => readFileSync(join(sourceDir, path), "utf8");
const code = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1");
const scripts = files.filter((name) => /\.tsx?$/.test(name));
const sources = Object.fromEntries(scripts.map((name) => [name, code(read(name))]));
const specifiers = (text: string) =>
	[...text.matchAll(/(?:^|\n)\s*(?:import|export)\s+(type\s+)?(?:[^;]*?\sfrom\s*)?["']([^"']+)["']/g)].map(
		(match) => ({
			typeOnly: match[1] !== undefined,
			specifier: match[2]!,
		}),
	);

describe("the frontend's source", () => {
	it("is these modules, in these directories", () => {
		expect(files.sort()).toEqual(
			[
				"App.tsx",
				"api.ts",
				"assets.d.ts",
				"main.tsx",
				"model/attachment-routing.ts",
				"model/cells.ts",
				"model/compare.ts",
				"model/compare-wire.ts",
				"model/course.ts",
				"compare/CompareWorkspace.tsx",
				"compare/Comparison.tsx",
				"coordinator/CoordinationViews.tsx",
				"coordinator/CoordinatorWorkspace.tsx",
				"coordinator/Evidence.tsx",
				"coordinator/OperationsViews.tsx",
				"coordinator/attention.ts",
				"coordinator/read.ts",
				"coordinator/use-coordinator.ts",
				"use-attachment-directory.ts",
				"use-compare.ts",
				"use-develop.ts",
				"use-evolve.ts",
				"use-workbench.ts",
				"evolve/EvolveWorkspace.tsx",
				"model/protected-experiment-wire.ts",
				"develop/Live.tsx",
				"develop/Course.tsx",
				"develop/Changes.tsx",
				"develop/Desk.tsx",
				"model/project.ts",
				"model/project-wire.ts",
				"use-project.ts",
				"develop/Tasks.tsx",
				"model/workspace.ts",
				"model/workspace-wire.ts",
				"use-workspace.ts",
				"develop/Attempts.tsx",
				"develop/AttemptRequest.tsx",
				"model/attempt-request.ts",
				"model/attempts-wire.ts",
				"develop/Provenance.tsx",
				"model/provenance-wire.ts",
				"use-attempts.ts",
				"model/attempts-reader.ts",
				"develop/Attention.tsx",
				"model/attention.ts",
				"model/attention-wire.ts",
				"use-attention.ts",
				"model/workbench.ts",
				"model/supervisor.ts",
				"model/workbench-wire.ts",
				"develop/Activity.tsx",
				"develop/DevelopWorkspace.tsx",
				"develop/Navigator.tsx",
				"develop/SessionInspector.tsx",
				"develop/Omp.tsx",
				"model/omp-wire.ts",
				"model/private-activity-wire.ts",
				"use-omp.ts",
				"develop/Surface.tsx",
				"develop/Field.tsx",
				"develop/FieldCanvas.tsx",
				"develop/WeatherCanvas.tsx",
				"develop/TempestCanvas.tsx",
				"develop/tempest/climate.ts",
				"develop/tempest/renderer.ts",
				"develop/tempest/sky.ts",
				"develop/tempest/rain.ts",
				"model/weather.ts",
				"develop/Reasoning.tsx",
				"model/reasoning.ts",
				"model/reveal.ts",
				"model/field.ts",
				"model/ledger.ts",
				"model/develop.ts",
				"model/develop-session.ts",
				"model/develop-wire.ts",
				"model/contract.ts",
				"model/labels.ts",
				"model/detail.ts",
				"model/observe.ts",
				"model/representation.ts",
				"model/representation-wire.ts",
				"model/reply.ts",
				"model/state.ts",
				"model/timeline.ts",
				"model/types.ts",
				"model/views.ts",
				"observe/Attention.tsx",
				"observe/Chrome.tsx",
				"observe/ConcurrentStreams.tsx",
				"observe/EventTable.tsx",
				"observe/Inspector.tsx",
				"observe/ObserveWorkspace.tsx",
				"observe/Overview.tsx",
				"observe/RepresentationExplorer.tsx",
				"observe/Side.tsx",
				"observe/Unavailable.tsx",
				"studio.css",
				"ui/Panel.tsx",
				"ui/marks.tsx",
				"ui/text.tsx",
				"ui/use-narrow.ts",
				"ui/use-reveal.ts",
				"use-observe.ts",
				"use-supervisor.ts",
				"supervisor/Attachments.tsx",
				"supervisor/Review.tsx",
				"supervisor/WorkbenchSlots.tsx",
				"use-representations.ts",
			].sort(),
		);
	});

	it("imports only the allowlisted pure protocol validators at runtime", () => {
		const coordinatorProtocol = code(
			readFileSync(new URL("../protocol/coordinator-status.ts", import.meta.url), "utf8"),
		);
		expect(
			specifiers(coordinatorProtocol)
				.filter(({ typeOnly }) => !typeOnly)
				.map(({ specifier }) => specifier)
				.sort(),
		).toEqual(["./identity.ts", "./versioned.ts"]);
		expect(coordinatorProtocol).not.toMatch(/\b(import\(|require\(|fetch\(|process\.\w|Date\.now\(|Math\.random\()/);
		const coordinationProtocol = code(
			readFileSync(new URL("../protocol/coordinator-coordination.ts", import.meta.url), "utf8"),
		);
		expect(coordinationProtocol).not.toMatch(
			/\b(import\(|require\(|fetch\(|process\.\w|Date\.now\(|Math\.random\()|from "node:/,
		);
		const operationsProtocol = code(
			readFileSync(new URL("../protocol/coordinator-studio-operations.ts", import.meta.url), "utf8"),
		);
		expect(operationsProtocol).not.toMatch(
			/\b(import\(|require\(|fetch\(|process\.\w|Date\.now\(|Math\.random\()|from "node:/,
		);
		for (const [file, directImports] of [
			["live-attachments.ts", [{ typeOnly: false, specifier: "./workbench-http.ts" }]],
			[
				"workbench-http.ts",
				[
					{ typeOnly: true, specifier: "./develop-adapter.ts" },
					{ typeOnly: true, specifier: "./workbench.ts" },
				],
			],
		] as const) {
			const protocol = code(readFileSync(new URL(`../protocol/${file}`, import.meta.url), "utf8"));
			expect(specifiers(protocol), file).toEqual(directImports);
			if (file === "live-attachments.ts")
				expect(protocol.replace(/\s+/g, " ")).toContain(
					'import { ENDO_WORKBENCH_RUN_TARGET_PATTERN_V0, ENDO_WORKBENCH_SESSION_INFORMATION_QUERY_V0, type EndoCockpitWorkbenchRequestV0, } from "./workbench-http.ts";',
				);
			else
				expect(protocol).toContain(
					'export const ENDO_WORKBENCH_SESSION_INFORMATION_QUERY_V0 = "include=session-information";',
				);
			expect(protocol, file).not.toMatch(
				/\b(?:import\s*\(|require\s*\(|fetch\b|process\b|Date\.now\b|Math\.random\b|setTimeout\b|setInterval\b|requestAnimationFrame\b|window\b|document\b|crypto\b)|from "node:/,
			);
		}
		const liveProtocol = /^(?:\.\.\/){2,3}protocol\/(?:live-attachments|workbench-http)\.ts$/;
		const liveSpecifiers = Object.values(sources)
			.flatMap(specifiers)
			.filter(({ specifier }) => liveProtocol.test(specifier));
		const liveImports = Object.entries(sources).flatMap(([name, text]) =>
			[...text.matchAll(/(?:^|\n)\s*import\s+(type\s+)?\{\s*([^}]+)\}\s+from\s+"([^"]+)";/g)]
				.filter((match) => liveProtocol.test(match[3]!))
				.map(
					([_, type, names, specifier]) =>
						`${name}: ${type ?? ""}${names!.replace(/\s+/g, " ").trim().replace(/,$/, "")} from ${specifier}`,
				),
		);
		expect(liveImports).toEqual([
			"api.ts: type EndoLiveAttachmentSelectorV0 from ../../protocol/live-attachments.ts",
			"api.ts: ENDO_WORKBENCH_PROMPT_TARGET_HEADER_V0, ENDO_WORKBENCH_RUN_TARGET_HEADER_V0, ENDO_WORKBENCH_RUN_TARGET_PATTERN_V0, ENDO_WORKBENCH_SESSION_INFORMATION_QUERY_V0 from ../../protocol/workbench-http.ts",
			"model/attachment-routing.ts: ENDO_LIVE_ATTACHMENT_OPERATIONS_V0, ENDO_LIVE_ATTACHMENT_SELECTOR_V0, ENDO_LIVE_ATTACHMENTS_SCHEMA_V0, type EndoLiveAttachmentSelectorV0, type EndoLiveAttachmentV0 from ../../../protocol/live-attachments.ts",
			"model/attachment-routing.ts: ENDO_WORKBENCH_PROMPT_TARGET_SCHEMA_V0, ENDO_WORKBENCH_RUN_TARGET_SCHEMA_V0, type EndoWorkbenchPromptTargetV0, type EndoWorkbenchRunTargetV0 from ../../../protocol/workbench-http.ts",
			"model/workbench-wire.ts: type EndoWorkbenchPromptTargetV0, EndoWorkbenchRunTargetV0, EndoWorkbenchSessionInformationV0 from ../../../protocol/workbench-http.ts",
			"model/workbench.ts: endoWorkbenchRunPinV0 from ../../../protocol/workbench-http.ts",
			"use-workbench.ts: type EndoLiveAttachmentSelectorV0 from ../../protocol/live-attachments.ts",
		]);
		expect(liveSpecifiers).toHaveLength(liveImports.length);
		for (const [name, text] of Object.entries(sources)) {
			for (const { typeOnly, specifier } of specifiers(text)) {
				if (specifier.startsWith("./") || specifier.startsWith("../")) {
					if (/protocol\//.test(specifier)) {
						expect(specifier, `${name}: ${specifier}`).toMatch(/^(\.\.\/)+protocol\/[a-z-]+\.ts$/);
						if (liveProtocol.test(specifier)) {
							expect(
								liveImports.some(
									(entry) => entry.startsWith(`${name}: `) && entry.endsWith(` from ${specifier}`),
								),
							).toBe(true);
							continue;
						}
						if (!typeOnly && specifier === "../../protocol/cockpit-fields.ts") {
							expect(name).toBe("api.ts");
							expect(text).toContain(
								'import { isEndoCockpitPublicIdV0 } from "../../protocol/cockpit-fields.ts";',
							);
						} else if (!typeOnly) {
							expect([
								"../../../protocol/coordinator-status.ts",
								"../../../protocol/coordinator-coordination.ts",
								"../../../protocol/coordinator-studio-operations.ts",
							]).toContain(specifier);
							expect([
								"coordinator/CoordinatorWorkspace.tsx",
								"coordinator/Evidence.tsx",
								"coordinator/read.ts",
							]).toContain(name);
						}
					} else if (specifier.endsWith("/cockpit/stream-contract.ts")) {
						expect(typeOnly).toBe(true);
						expect([
							"api.ts",
							"observe/ConcurrentStreams.tsx",
							"observe/ObserveWorkspace.tsx",
							"use-develop.ts",
						]).toContain(name);
					} else if (/cockpit-ui\//.test(specifier)) {
						// the pure modules shared with the page this replaces: labels, model, reply (see model/contract.ts)
						expect(name, specifier).toBe("model/contract.ts");
						expect(specifier).toMatch(/^\.\.\/\.\.\/\.\.\/cockpit-ui\/src\/(labels|model|reply)\.ts$/);
					} else {
						expect(specifier, `${name}: ${specifier}`).toMatch(/^(\.\/|\.\.\/)[A-Za-z0-9_./-]+\.(ts|tsx|css)$/);
						expect(specifier, `${name}: ${specifier}`).not.toMatch(
							/(^|\/)(cockpit|cockpit-http|storage|runtime|cli|tests|scripts)\//,
						);
					}
				} else {
					expect(specifier, `${name}: ${specifier}`).toMatch(/^(react|react-dom\/client)$|^\.\/studio\.css$/);
				}
			}
			expect(text, name).not.toMatch(/from "node:|require\(/);
		}
		// Four dynamic imports, each a module of this directory: the placeholder workspaces, the Field appearance's renderer, which is
		// requested only when DEVELOP is drawn as Field (docs/develop-field.md), so Instrument never loads it, and the night weather, which
		// is requested only for Rain and Storm, and Tempest's separate renderer (docs/develop-atmospheres.md).
		const dynamic = Object.entries(sources).flatMap(([name, text]) =>
			[...text.matchAll(/\bimport\(\s*["']([^"']+)["']\s*\)/g)].map((m) => `${name}: ${m[1]}`),
		);
		expect(dynamic).toEqual([
			"App.tsx: ./observe/Unavailable.tsx",
			"develop/Field.tsx: ./FieldCanvas.tsx",
			"develop/Field.tsx: ./WeatherCanvas.tsx",
			"develop/Field.tsx: ./TempestCanvas.tsx",
		]);
		for (const text of Object.values(sources)) expect(text).not.toMatch(/\bimport\(\s*[^"'\s]/);
	});

	it("has no way to make markup, run code from text, or reach anything outside the page's own server", () => {
		const forbidden: [string, RegExp][] = [
			[
				"an HTML sink",
				/\b(dangerouslySetInnerHTML|innerHTML|outerHTML|insertAdjacentHTML|document\.write|createContextualFragment|srcdoc|DOMParser)\b/,
			],
			["dynamic code", /\b(eval|Function)\s*\(|\bnew\s+Function\b|setTimeout\(\s*["'`]|setInterval\(\s*["'`]/],
			[
				"a request channel other than fetch",
				/\b(XMLHttpRequest|EventSource|WebSocket|sendBeacon|postMessage|BroadcastChannel|SharedWorker|Worker\(|serviceWorker)\b/,
			],
			["storage", /\b(localStorage|sessionStorage|indexedDB|document\.cookie|caches\b)/],
			[
				"the page's own address",
				/\b(window\.location|document\.location|location\.(href|search|hash|pathname|origin|assign|replace|reload)|history\.(push|replace|go|back)|document\.URL|document\.referrer|window\.name)/,
			],
			[
				"navigation or a loaded script",
				/\.(href|src|action|formAction)\s*=|createElement\(\s*["'](script|iframe|link|object|embed|form|base)["']\)/,
			],
			["a script-set style attribute", /setAttribute\(\s*["']style|\.style\.|cssText|<style/],
			["logging", /\bconsole\./],
			["a polling loop", /\b(setInterval|requestIdleCallback)\b/],
			["an absolute address", /https?:\/\//],
			["a raw target attribute that opens something", /\btarget=|\bhref=\{/],
			[
				"telemetry or a hosted service",
				/supabase|analytics|telemetry|posthog|sentry|segment\.com|googletagmanager/i,
			],
		];
		for (const [name, text] of Object.entries(sources))
			for (const [what, pattern] of forbidden) expect(text, `${name}: ${what}`).not.toMatch(pattern);
		// Animation frames are drawn in four modules only: the Field's three renderers (see the tests below
		// for what each may touch), and the reveal of text still being written (ui/use-reveal.ts), which only changes how fast already-read
		// text appears and honours reduced motion.
		const animated = Object.entries(sources)
			.filter(([, text]) => /\b(requestAnimationFrame|cancelAnimationFrame)\b/.test(text))
			.map(([name]) => name);
		expect(animated).toEqual([
			"develop/FieldCanvas.tsx",
			"develop/TempestCanvas.tsx",
			"develop/WeatherCanvas.tsx",
			"ui/use-reveal.ts",
		]);
		// A style prop is set through the CSS object model, which the page policy allows. It is used in two places and no others.
		const styled = Object.entries(sources)
			.filter(([, text]) => /\bstyle=\{/.test(text))
			.map(([name]) => name)
			.sort();
		expect(styled).toEqual(["observe/Overview.tsx"]);
	});

	it("uses fetch in exactly one module, on closed relative routes with only the workbench permitted its same-origin cookie", () => {
		const users = Object.entries(sources)
			.filter(([, text]) => /\bfetch\(/.test(text))
			.map(([name]) => name);
		expect(users).toEqual(["api.ts"]);
		const api = sources["api.ts"]!;
		expect(api).toMatch(
			/new URL\(\s*`\.\/api\/v0\/snapshot\?afterSequence=\$\{request\.afterSequence\}&limit=\$\{request\.limit\}`,\s*document\.baseURI/,
		);
		expect(api.match(/\/api\//g)?.length).toBe(23);
		expect(api.match(/\bfetch\(/g)).toHaveLength(16);
		expect(api).toContain("./api/v0/streams");
		// Evolve Protected Experiment Inspector (EVOLVE-INSPECT-001): two fixed GET routes, gated by opaque selector, zero write routes.
		expect(api).toContain("./api/v0/evolve/experiments");
		expect(api).toMatch(/\.\/api\/v0\/evolve\/experiment\/\$\{request\.selector\}/);
		expect(api).toMatch(/if \(!evolveExperimentSelector\(request\.selector\)\)/);
		expect(api).not.toMatch(/evolve\/(run|rerun|execute|delete|mutate|create)/);
		// Representation Explorer (OBSERVE-GEOMETRY-001): two fixed GET routes, gated by opaque selector and explicit layer grammar.
		expect(api).toContain("./api/v0/observe/representations");
		expect(api).toMatch(/\.\/api\/v0\/observe\/representation\/\$\{request\.selector\}/);
		expect(api).toMatch(/if \(!representationSelector\(request\.selector\)\)/);
		// Oh My Pi's saved sessions: two fixed GET routes, the second named only by an opaque selector the list gave, gated first.
		expect(api).toContain("./api/v0/develop/omp/sessions");
		expect(api).toMatch(/\.\/api\/v0\/develop\/omp\/session\/\$\{request\.selector\}/);
		expect(api).toMatch(/if \(!ompSelector\(request\.selector\)\)/);
		// The workbench has one legacy prefix and one scoped prefix; the only substitution is a grammar-checked selector.
		const routing = sources["model/attachment-routing.ts"]!;
		expect(api.match(/\.\/api\/v0\/workbench\//g)?.length).toBe(8);
		expect(routing.match(/\/api\//g)).toHaveLength(2);
		expect(routing.match(/\.\/api\/v0\/workbench\//g)).toHaveLength(1);
		expect(routing.match(/\.\/api\/v0\/attachments\/\$\{selector\}\/workbench\//g)).toHaveLength(1);
		expect(code(readFileSync(new URL("../protocol/live-attachments.ts", import.meta.url), "utf8"))).toContain(
			"export const ENDO_LIVE_ATTACHMENT_SELECTOR_V0 = /^a1-[a-f0-9]{32}-[a-f0-9]{8}$/;",
		);
		expect(
			routing
				.slice(
					routing.indexOf("export function workbenchPath"),
					routing.indexOf("export function readPromptTarget"),
				)
				.trim(),
		).toBe(
			[
				"export function workbenchPath(path: string, selector?: EndoLiveAttachmentSelectorV0): string {",
				"\tif (selector !== undefined && !ENDO_LIVE_ATTACHMENT_SELECTOR_V0.test(selector))",
				'\t\tthrow new TypeError("Invalid attachment selector");',
				`\tconst prefix = selector === undefined ? "./api/v0/workbench/" : \`./api/v0/attachments/\${selector}/workbench/\`;`,
				`\treturn \`\${prefix}\${path}\`;`,
				"}",
			].join("\n"),
		);
		expect(
			Object.entries(sources)
				.filter(([, text]) => /\bworkbenchPath\b/.test(text))
				.map(([name]) => name),
		).toEqual(["api.ts", "model/attachment-routing.ts"]);
		expect(api.match(/\bworkbenchPath\b/g)).toHaveLength(2);
		expect(api).toContain(
			'import { readAttachmentDirectory, readPromptTarget, readRunTarget, workbenchPath } from "./model/attachment-routing.ts";',
		);
		// The authority is a READ, so the page displays what the broker says instead of deciding from `status`; the interruption is one
		// operator act against a named run, whose body names no message, mode, scope or lifetime, and which only ever reduces activity.
		expect(api.match(/credentials: "same-origin"/g)).toHaveLength(1);
		const workbench = api.slice(
			api.indexOf("export async function fetchWorkbench"),
			api.indexOf("export async function fetchAttachmentDirectory"),
		);
		expect(workbench).toContain('credentials: "same-origin"');
		expect(workbench).toContain('method: body === null ? "GET" : "POST",');
		expect(
			workbench
				.split("\n")
				.filter((line) => /\broute\b/.test(line))
				.map((line) => line.trim()),
		).toEqual([
			'let route = "status";',
			`if (request.kind === "status" && request.information) route += \`?\${ENDO_WORKBENCH_SESSION_INFORMATION_QUERY_V0}\`;`,
			`route = \`transcript\${request.after === 0 ? "" : \`?after=\${request.after}\`}\`;`,
			'route = "pair";',
			'route = "pair/resume";',
			'route = "prompt/propose";',
			'route = "prompt/target";',
			'route = "intervention/target";',
			'route = "session-control/revoke";',
			'route = "attempt/propose";',
			'route = "intervention/propose";',
			`route = \`intervention/\${request.kind === "withdraw" ? "discard" : "check"}\`;`,
			'route = "authority";',
			'route = "interrupt/target";',
			'route = "interrupt/request";',
			`route = \`interrupt/\${request.requestId}\`;`,
			`if (request.kind === "command") route = \`prompt/\${request.proposalId}\`;`,
			'route = "prompt/discard";',
			"const response = await fetch(new URL(workbenchPath(route, selector), document.baseURI), {",
		]);
		expect(workbench).toMatch(
			/if \(!Number\.isSafeInteger\(request\.after\) \|\| request\.after < 0\) return bad\("[^"]+"\);\s*route = `transcript/,
		);
		expect(workbench).toMatch(
			/if \(!\/\^endo\\\.evidence\\\.intervention\\\.proposal\\\.\[0-9a-f\]\{64\}\$\/\.test\(request\.requestId\)\)\s*return bad\("[^"]+"\);\s*route = `interrupt\//,
		);
		expect(workbench).toMatch(
			/if \(!\/\^endo\\\.evidence\\\.workbench-prompt-\[0-9a-f\]\{32\}\$\/\.test\(request\.proposalId\)\)\s*return bad\("[^"]+"\);\s*if \(request\.kind === "command"\) route = `prompt\//,
		);
		expect(workbench).toMatch(
			/if \(selector === undefined\) return bad\("[^"]+"\);\s*route = "intervention\/target";/,
		);
		expect(workbench).toMatch(
			/if \(selector !== undefined\) \{\s*if \(stop\) return workbenchFailure\(409, \{ error: "exact-interrupt-required" \}, null\);\s*runPin = request\.runPin;\s*if \(runPin === undefined \|\| !ENDO_WORKBENCH_RUN_TARGET_PATTERN_V0\.test\(runPin\)\)\s*return workbenchFailure\(409, \{ error: "stale-run-target" \}, null\);\s*\}\s*route = "intervention\/propose";/,
		);
		expect(
			workbench
				.split("\n")
				.filter((line) => /\brunPin\b/.test(line))
				.map((line) => line.trim()),
		).toEqual([
			"let runPin: string | undefined;",
			"runPin = request.runPin;",
			"if (runPin === undefined || !ENDO_WORKBENCH_RUN_TARGET_PATTERN_V0.test(runPin))",
			"...(runPin === undefined ? {} : { [ENDO_WORKBENCH_RUN_TARGET_HEADER_V0]: runPin }),",
		]);
		const directory = api.slice(
			api.indexOf("export async function fetchAttachmentDirectory"),
			api.indexOf("export async function fetchProject"),
		);
		expect(directory).toContain('fetch(new URL("./api/v0/attachments", document.baseURI), {');
		expect(directory).not.toMatch(/\b(?:method|headers|body):/);
		expect(directory.match(/credentials: "[^"]+"/g)).toEqual(['credentials: "omit"']);
		for (const option of [
			'redirect: "error"',
			'cache: "no-store"',
			'referrerPolicy: "no-referrer"',
			"AbortSignal.any([cancel,",
		])
			expect(directory).toContain(option);
		expect(api).not.toMatch(/interrupt\/(approve|authorize|grant|extend|renew)/);
		const coordinator = api.slice(api.indexOf("export async function fetchCoordinator"));
		expect(coordinator).toMatch(/new URL\("\.\/api\/v0\/workbench\/workspace\/coordinator", document\.baseURI\)/);
		expect(coordinator).toMatch(
			/new URL\("\.\/api\/v0\/workbench\/workspace\/coordinator\/coordination", document\.baseURI\)/,
		);
		expect(coordinator).toMatch(
			/new URL\("\.\/api\/v0\/workbench\/workspace\/coordinator\/operations", document\.baseURI\)/,
		);
		expect(coordinator).toMatch(/method: "GET"/);
		expect(coordinator).toMatch(/headers: \{ "X-Endo-Grant": grant \}/);
		expect(coordinator).not.toMatch(/body:|method: "POST"/);
		for (const pattern of [
			/credentials: "omit"/,
			/referrerPolicy: "no-referrer"/,
			/redirect: "error"/,
			/cache: "no-store"/,
		])
			expect(coordinator).toMatch(pattern);
		// DEVELOP-UX-002: the one new route can only REDUCE what the page may do, and its body is empty. No route, member or header of the
		// page's names a mode, a scope or a lifetime; the replay nonce is the only member added to a request.
		expect(workbench).toContain('route = "session-control/revoke";\n\t\tbody = "{}";');
		expect(api).not.toMatch(/session-control\/(?!revoke)/);
		expect(api).not.toMatch(
			/JSON\.stringify\(\{[^}]*\b(mode|sessionControl|authorizedBy|expiresAtMs|operations|grant)\b/,
		);
		// Asking to send a prepared attempt (docs/designs/develop-attempt-workbench.md): one fixed route, its body the attempt's id alone,
		// gated to the id's shape first. No brief, task, session or project travels from the page.
		expect(workbench).toContain("body = JSON.stringify({ attemptId: request.attemptId });");
		expect(workbench).toMatch(/if \(!\/\^endo\\\.attempt\\\.\[0-9a-f\]\{32\}\$\/\.test\(request\.attemptId\)\)/);
		// The workspace routes (the operator's tasks): one GET, and a closed list of six POSTs built from a task id and a revision the page
		// holds, plus the operator's words. Nothing names a project, a path, a session, a launch or a command.
		expect(api).toContain("./api/v0/workbench/workspace");
		for (const operation of ["create", "update", "status", "select", "link-session", "unlink-session"])
			expect(api).toContain(`/tasks/${operation}`);
		expect(api).not.toMatch(/tasks\/(prompt|intervention|propose|stop|steer|queue|delete|shell|run)/);
		// The work attempts: one fixed GET with no query and no body; the page names no project, task or attempt, and there is no route to
		// prepare or record one (docs/designs/develop-work-attempts.md).
		expect(api).toContain('"./api/v0/workbench/workspace/attempts"');
		expect(api).not.toMatch(/attempts\/(prepare|handoff|report|abandon|send|dispatch)|attempts\?/);
		// Verification receipts come with the attempts, read-only (docs/designs/develop-verification-receipts.md): the page has no route to run
		// a check, record a receipt, or name a directory to compare with.
		expect(api).not.toMatch(/receipt|\/check\b|attempts\/check|cwd=/i);
		// The attention overview: one fixed GET with no query and no body (docs/designs/develop-attention.md). The page names no project, task
		// or path, and there is no route that changes a task or runs anything from it.
		expect(api).toContain('"./api/v0/workbench/workspace/attention"');
		expect(api).not.toMatch(/attention\/|attention\?/);
		// The project routes: GET only, a snapshot id and a number validated first, never a path, a branch or a command.
		expect(api).toContain("./api/v0/workbench/project");
		expect(api).toMatch(/\/diff\?snapshot=\$\{request\.snapshot\}&file=\$\{request\.id\}/);
		expect(api).toMatch(/\^\[0-9a-f\]\{16\}\$/);
		// Withdraw and check name their route from the closed pair above; the id is gated before it enters the body.
		expect(workbench).toMatch(
			/if \(!\/\^endo\\\.evidence\\\.intervention\\\.proposal\\\.\[0-9a-f\]\{64\}\$\/\.test\(request\.proposalId\)\)\s*return bad\("[^"]+"\);\s*route = `intervention\//,
		);
		expect(api).toContain('"X-Endo-Grant"');
		expect(api).not.toMatch(/grant=|\?grant|localStorage|sessionStorage|document\.cookie/);
		expect(api).toContain("./api/v0/develop/sessions");
		expect(api).toMatch(/\.\/api\/v0\/develop\/session\/\$\{request\.selector\}/);
		expect(api).toMatch(/developSelector/);
		expect(api).toMatch(/activityCursor/);
		expect(api).toMatch(/sessionsCursor/);
		expect(api).toContain("./api/v0/compare/candidates");
		expect(api).toContain("./api/v0/compare/selected/");
		expect(api).not.toMatch(/request\.pair\.[ab]\.session/);
		expect(api).toMatch(/opaqueSelector/);
		expect(api).toMatch(/candidateCursor/);
		expect(api).toMatch(/AbortSignal\.any/);
		for (const pattern of [
			/credentials: "omit"/,
			/referrerPolicy: "no-referrer"/,
			/redirect: "error"/,
			/cache: "no-store"/,
			/method: "GET"/,
		])
			expect(api).toMatch(pattern);
	});

	it("keeps reads and timeouts on their allowlisted paths, with nothing scheduled in the background", () => {
		const hook = sources["use-observe.ts"]!;
		expect(hook.match(/setTimeout\(/g)?.length).toBe(1);
		expect(hook).toMatch(/if \(running\.current \|\| pacedNow\(latest\.current, performance\.now\(\)\)\) return;/);
		expect(hook.match(/load\(\{ afterSequence: 0/g)?.length).toBe(1); // the read at open
		for (const [name, text] of Object.entries(sources))
			if (
				name !== "use-observe.ts" &&
				name !== "use-attachment-directory.ts" &&
				name !== "use-compare.ts" &&
				name !== "use-develop.ts" &&
				name !== "use-workbench.ts" &&
				name !== "coordinator/use-coordinator.ts"
			)
				expect(text, name).not.toMatch(/setTimeout|setInterval/);
		const discovery = sources["use-attachment-directory.ts"]!;
		expect(discovery.match(/setTimeout\(/g)).toHaveLength(1);
		expect(discovery.match(/clearTimeout\(/g)).toHaveLength(2);
		expect(discovery).not.toMatch(/setInterval|requestAnimationFrame/);
		expect(discovery).toContain('document.documentElement.dataset.attachments === "v0"');
		expect(discovery).toMatch(
			/useEffect\(\(\) => \{\s*if \(!active \|\| !routed\) return;\s*const life = new AbortController\(\);/,
		);
		expect(discovery).toMatch(
			/if \(reading \|\| life\.signal\.aborted \|\| document\.hidden\) return;\s*reading = true;\s*const answer = await fetchAttachmentDirectory\(life\.signal\);\s*reading = false;\s*if \(life\.signal\.aborted\) return;/,
		);
		expect(discovery).toContain("if (!document.hidden) timer = setTimeout(() => void load(), 3000);");
		expect(discovery).toMatch(
			/const visible = \(\) => \{\s*if \(timer !== undefined\) clearTimeout\(timer\);\s*timer = undefined;\s*void load\(\);\s*\};\s*document\.addEventListener\("visibilitychange", visible\);\s*visible\(\);/,
		);
		expect(discovery).toMatch(
			/return \(\) => \{\s*life\.abort\(\);\s*if \(timer !== undefined\) clearTimeout\(timer\);\s*document\.removeEventListener\("visibilitychange", visible\);\s*\};\s*\}, \[active, routed\]\);/,
		);
		expect(sources["App.tsx"]).toContain('const liveDevelop = workspace === "develop" && routedView === "live";');
		// The list is read on all of DEVELOP, so that an attachment that closes behind a recording is seen to. Sessions are read on live only.
		expect(sources["App.tsx"]).toContain('const directory = useAttachmentDirectory(workspace === "develop");');
		expect(sources["App.tsx"]).toMatch(
			/<WorkbenchSlot\s+key=\{entry\.selector\}\s+selector=\{entry\.selector\}\s+active=\{liveDevelop && entry\.broker === "available"\}/,
		);
		expect(sources["App.tsx"]).toContain("onRoutedView={setRoutedView}");
		expect(sources["develop/DevelopWorkspace.tsx"]).toContain(
			"const setSessionView = routed === null ? legacyWorkbench.setView : onRoutedView;",
		);
		expect(sources["develop/DevelopWorkspace.tsx"]).toMatch(
			/onRecorded=\{\(\) => \{\s*omp\.choose\(null\);\s*setSessionView\("recorded"\);/,
		);
		expect(sources["supervisor/WorkbenchSlots.tsx"]).toContain("useWorkbench(active, false, selector)");
		for (const [name, text] of Object.entries(sources)) {
			if (!["api.ts", "use-attachment-directory.ts"].includes(name))
				expect(text, name).not.toMatch(/\bfetchAttachmentDirectory\b/);
			if (!["App.tsx", "use-attachment-directory.ts"].includes(name))
				expect(text, name).not.toMatch(/\buseAttachmentDirectory\b/);
		}
		// Coordinator hook: opt-in bounded refresh OFF by default, ONE setTimeout strictly after completion, stops when hidden or grant lost.
		const coordHook = sources["coordinator/use-coordinator.ts"]!;
		expect(coordHook.match(/setTimeout\(/g)?.length).toBe(1);
		expect(coordHook).not.toMatch(/setInterval|requestAnimationFrame/);
		expect(coordHook).toContain("useState(false)");
		expect(coordHook).toContain("document.hidden");
		expect(coordHook).toContain('document.addEventListener("visibilitychange", onVisibility)');
		// Pure deterministic attention ruleset: no clock, no randomness, no React, no network.
		expect(sources["coordinator/attention.ts"]).not.toMatch(
			/Date\.now|new Date|fetch\(|from "react"|localStorage|setTimeout|Math\.random/,
		);
		// OperationsViews is strictly read-only: zero forms, zero mutation controls, zero API fetches.
		expect(sources["coordinator/OperationsViews.tsx"]).not.toMatch(
			/from "\.\.\/api\.ts"|fetch\(|<form\b|acceptProposal|dismissProposal|executeSchedule/i,
		);
		// DEVELOP has the same shape as Compare: one request at a time, one timer (the pause), a read at first entry and on action only.
		const develop = sources["use-develop.ts"]!;
		expect(develop.match(/setTimeout\(/g)?.length).toBe(1);
		expect(develop).toContain("if (sequence.current !== id) return;");
		expect(develop).toContain("if (active && !entered.current)");
		expect(develop).toContain("if (paced(latest.current, performance.now())) return;");
		for (const [name, text] of Object.entries(sources))
			if (name !== "api.ts" && name !== "use-develop.ts") expect(text, name).not.toMatch(/fetchDevelop/);
		// The workbench hook: ONE timer, set only after a read ends and only while a prompt or an intervention is open or Follow is on (opt-in), never while the
		// page is hidden; the only fetch of the workbench is behind it; no interval and no animation frame anywhere.
		const wb = sources["use-workbench.ts"]!;
		expect(wb.match(/setTimeout\(/g)?.length).toBe(1);
		expect(wb).not.toMatch(/setInterval|requestAnimationFrame/);
		// One read at a time: a read asked for while one runs is queued behind it (one fresh read), never run alongside it.
		expect(wb).toMatch(/if \(running\.current\) \{\s*again\.current = true;\s*return;\s*\}/);
		expect(wb).toContain("document.hidden");
		expect(wb).toContain("if (!s.follow && !anyOpen(s)) return;");
		for (const [name, text] of Object.entries(sources))
			if (name !== "api.ts" && name !== "use-workbench.ts") expect(text, name).not.toMatch(/fetchWorkbench/);
		// The workspace hook: no timer, no polling, one automatic read; only it asks the workspace routes. The components that draw tasks
		// import neither the api nor the workbench's commands: they call what the hook returns, and none of that can send a prompt.
		const workspaceHook = sources["use-workspace.ts"]!;
		expect(workspaceHook).not.toMatch(/setTimeout|setInterval|requestAnimationFrame/);
		expect(workspaceHook.match(/automatic\.current = key;/g)?.length).toBe(1);
		// An edit sends only the fields the operator changed, against the revision they read, never a whole stale copy.
		expect(workspaceHook).toContain("changedFields(input)");
		expect(sources["api.ts"]).toMatch(
			/request\.acceptance === undefined \? \{\} : \{ acceptance: request\.acceptance \}/,
		);
		for (const [name, text] of Object.entries(sources))
			if (name !== "api.ts" && name !== "use-workspace.ts") expect(text, name).not.toMatch(/fetchWorkspace/);
		// The attempts hook: no timer; it reads after a good workspace read, one read at a time; it is the only caller of the attempts route.
		// The section that draws attempts imports no api, no workbench command and no composer: Copy writes the clipboard and nothing else.
		const attemptsHook = sources["use-attempts.ts"]!;
		expect(attemptsHook).not.toMatch(/setTimeout|setInterval|requestAnimationFrame/);
		// One read at a time (a read asked for during one is queued), and a read whose launch or pairing has gone is obsolete: its answer is
		// dropped before it can touch the state (tests/develop-attempts-reader.test.ts drives these with deferred requests).
		const reader = sources["model/attempts-reader.ts"]!;
		expect(reader).not.toMatch(/setTimeout|setInterval|requestAnimationFrame|from "react"|api\.ts/);
		expect(reader).toMatch(/if \(this\.#flight !== null\) \{\s*this\.#queued = true;\s*return;\s*\}/);
		expect(reader).toMatch(/if \(this\.#flight !== flight\) return;/);
		expect(reader).toMatch(/if \(launchChanged \|\| grantChanged\) \{/);
		expect(attemptsHook).toContain("new AttemptsReader(fetchAttempts, setState)");
		for (const [name, text] of Object.entries(sources))
			if (name !== "api.ts" && name !== "use-attempts.ts") expect(text, name).not.toMatch(/fetchAttempts/);
		expect(sources["develop/Attempts.tsx"]).not.toMatch(
			/from "\.\.\/api\.ts"|use-workbench|use-workspace|propose|intervene|withdraw|\.prompt\b|fetch|composer|draft/,
		);
		// The one control that can ask to send an attempt: only the live conversation renders it (the workspace host's desk and Studio
		// cannot), it asks by the attempt's id, withdraws only that request, and touches no composer, draft, prompt or intervention.
		const request = sources["develop/AttemptRequest.tsx"]!;
		for (const [name, text] of Object.entries(sources))
			if (!["develop/Live.tsx", "develop/AttemptRequest.tsx", "use-workbench.ts"].includes(name))
				expect(text, name).not.toMatch(/AttemptRequest\b(?!s)|requestAttempt/);
		expect(sources["develop/Live.tsx"]).toContain('import { AttemptRequest } from "./AttemptRequest.tsx";');
		expect(request.match(/wb\.[a-zA-Z]+\(/g)?.sort()).toEqual(["wb.discard(", "wb.refresh(", "wb.requestAttempt("]);
		expect(request).not.toMatch(/from "\.\.\/api\.ts"|fetch|propose|intervene|setDraft|composer|\.prompt\b/);
		expect(request).not.toMatch(/verified (task|work)|agent succeeded|task (is )?(done|complete)/i);
		expect(sources["model/attempt-request.ts"]).not.toMatch(/Date\.now|new Date|fetch|from "react"|localStorage/);
		// No word on the page calls an observed check "verified", or a receipt the task's acceptance.
		expect(sources["develop/Attempts.tsx"]).not.toMatch(/verified (task|work)|agent succeeded|accepted/i);
		expect(sources["model/attempts-wire.ts"]).toContain('ATTEMPTS_SCHEMA = "endo.develop-attempts-view.v5"');
		// The working tree around an attempt: a reading of observations, never authorship, and nothing in it observes or runs anything.
		const provenance = sources["develop/Provenance.tsx"]!;
		expect(provenance).not.toMatch(/from "\.\.\/api\.ts"|fetch|propose|intervene|composer|use-workbench/);
		expect(provenance).not.toMatch(/\b(by the agent|the agent (changed|wrote|made)|authored|authorship (is|was) )/i);
		expect(provenance).toContain("not who changed it");
		for (const text of [provenance, sources["model/provenance-wire.ts"]!])
			expect(text).not.toMatch(/verified (task|work)|agent succeeded|accepted/i);
		// The attention hook: no timer, read beside the attempts by the same reader (one at a time, obsolete when the launch or pairing goes);
		// it is the only caller of its route. The overview imports no api, no workbench command and no composer: a row only chooses a task.
		const attentionHook = sources["use-attention.ts"]!;
		expect(attentionHook).not.toMatch(/setTimeout|setInterval|requestAnimationFrame/);
		expect(attentionHook).toContain("new LaunchReader<AttentionView>(fetchAttention, setState)");
		for (const [name, text] of Object.entries(sources))
			if (name !== "api.ts" && name !== "use-attention.ts") expect(text, name).not.toMatch(/fetchAttention/);
		expect(sources["develop/Attention.tsx"]).not.toMatch(
			/from "\.\.\/api\.ts"|use-workbench|propose|intervene|withdraw|\.prompt\b|fetch|composer|setStatus|\.create\(|\.update\(|\.link\(/,
		);
		// The classification is pure: no clock, no network, no React, no storage.
		expect(sources["model/attention.ts"]).not.toMatch(
			/Date\.now|new Date|fetch|from "react"|localStorage|setTimeout|Math\.random/,
		);
		expect(sources["develop/Attention.tsx"]).not.toMatch(
			/verified (task|work)|agent succeeded|accepted|approved|priority|score/i,
		);
		expect(sources["model/attention-wire.ts"]).toContain('ATTENTION_SCHEMA = "endo.develop-attention-view.v1"');
		const tasks = sources["develop/Tasks.tsx"]!;
		expect(tasks).not.toMatch(/from "\.\.\/api\.ts"|use-workbench|propose|intervene|withdraw|\.prompt\b|fetch/);
		expect(sources["model/workspace.ts"]).not.toMatch(/prompt|intervene|propose/i);
		expect(sources["use-compare.ts"]!.match(/setTimeout\(/g)?.length).toBe(1);
		expect(sources["use-compare.ts"]).toContain("if (sequence.current !== id) return;");
		expect(sources["use-compare.ts"]).toContain("if (active && !entered.current)");
		for (const [name, text] of Object.entries(sources))
			if (name !== "api.ts" && name !== "use-compare.ts") expect(text, name).not.toMatch(/fetchCompare/);
		// The OMP hook: no timer, one automatic read (the list, at first entry), the rest on the operator's action; only it asks the routes.
		const ompHook = sources["use-omp.ts"]!;
		expect(ompHook).not.toMatch(/setTimeout|setInterval|requestAnimationFrame/);
		expect(ompHook.match(/entered\.current = true;/g)?.length).toBe(1);
		for (const [name, text] of Object.entries(sources))
			if (name !== "api.ts" && name !== "use-omp.ts") expect(text, name).not.toMatch(/fetchOmp/);
		// The OMP views import no api and no workbench command: they read the hook's state and call its read functions.
		expect(sources["develop/Omp.tsx"]).not.toMatch(
			/from "\.\.\/api\.ts"|use-workbench|propose|intervene|\.prompt\b|fetch/,
		);
		// The representation explorer hook: no timer, one automatic read (at first entry into Representation Explorer, never on Observe Timeline open).
		const repHook = sources["use-representations.ts"]!;
		expect(repHook).not.toMatch(/setTimeout|setInterval|requestAnimationFrame/);
		expect(repHook.match(/entered\.current = true;/g)?.length).toBe(1);
		for (const [name, text] of Object.entries(sources))
			if (name !== "api.ts" && name !== "use-representations.ts")
				expect(text, name).not.toMatch(/fetchRepresentations/);
		// The Representation Explorer UI imports no api or workbench commands and never fabricates data.
		expect(sources["observe/RepresentationExplorer.tsx"]).not.toMatch(
			/from "\.\.\/api\.ts"|use-workbench|propose|intervene|\.prompt\b|fetch/,
		);
		// Only the hook starts a read; a component calls what the hook returns.
		for (const [name, text] of Object.entries(sources))
			if (name !== "api.ts" && name !== "use-observe.ts") expect(text, name).not.toMatch(/fetchSnapshot/);
	});

	it("keeps model/ free of the browser, the clock and randomness, and keeps the one place that fetches outside it", () => {
		for (const [name, text] of Object.entries(sources)) {
			if (!name.startsWith("model/")) continue;
			expect(text, name).not.toMatch(
				/(?<![\w.])(document|window|navigator)\.[A-Za-z_]|\bfetch\(|\blocalStorage\b|Date\.now|new Date\(\s*\)|Math\.random|\bperformance\.|setTimeout|from "react/,
			);
			// `import type` of the protocol, or its own modules: no module of model/ reaches the components or the hook.
			for (const { specifier } of specifiers(text))
				expect(specifier, `${name}: ${specifier}`).not.toMatch(/^\.\.\/(observe|ui|api|use-observe|App)/);
		}
	});

	it("keeps the Field renderer a drawing of one typed signal: loaded on demand, given no text, able to request nothing", () => {
		const renderer = sources["develop/FieldCanvas.tsx"]!;
		// It imports React and the signal's TYPE, nothing else: no wire module, no hook, no api, no transcript or project type.
		expect(specifiers(renderer)).toEqual([
			{ typeOnly: false, specifier: "react" },
			{ typeOnly: true, specifier: "../model/field.ts" },
		]);
		// Nothing imports it statically: it is its own file in the bundle, requested by the Field appearance only.
		for (const [name, text] of Object.entries(sources))
			for (const { specifier } of specifiers(text)) expect(specifier, name).not.toMatch(/FieldCanvas/);
		// It schedules nothing but frames, reads nothing over the network and has one prop.
		expect(renderer).not.toMatch(/\bfetch\(|setTimeout|\bdocument\.cookie|\bWorker\b|getContext\(\s*["']webgl/);
		expect(renderer).toMatch(/export default function FieldCanvas\(\{ signal \}: \{ signal: FieldSignal \}\)/);
		// Every frame it asks for can be cancelled, and it is cancelled when the component goes.
		expect(renderer).toContain("cancelAnimationFrame(frame)");
		expect(renderer).toContain('document.addEventListener("visibilitychange", visible)');
		expect(renderer).toContain('"(prefers-reduced-motion: reduce)"');
		// The signal is built from typed state only: the adapter imports nothing at all, so it cannot be handed a record's text.
		expect(specifiers(sources["model/field.ts"]!)).toEqual([]);
		// The workspace hands the renderer the signal and nothing else.
		const field = sources["develop/Field.tsx"]!;
		expect(field.match(/<FieldCanvas [^>]*\/>/g)).toEqual(["<FieldCanvas signal={signal} />"]);
		// Model-provided reasoning never reaches the field: not its text, its size, its presence, nor the message being written. The signal
		// is built from typed state and the count of items only.
		const workspace = sources["develop/DevelopWorkspace.tsx"]!;
		const call = workspace.slice(workspace.indexOf("const signal = fieldSignal({"));
		const args = call.slice(0, call.indexOf("});"));
		expect(args).not.toMatch(/\b(reasoning|open|parts|text)\b/);
		expect(args).toContain("received: wbs.items.length,");
		expect(sources["model/field.ts"]).not.toMatch(/reasoning|thinking/i);
	});

	it("keeps the weather scenery: loaded on demand, told only which weather and whether it is paused, able to request nothing", () => {
		const weather = sources["develop/WeatherCanvas.tsx"]!;
		// It imports React and the pure weather rules, nothing else: no field signal, no wire module, no hook, no api.
		expect(specifiers(weather)).toEqual([
			{ typeOnly: false, specifier: "react" },
			{ typeOnly: false, specifier: "../model/weather.ts" },
		]);
		// Nothing imports it statically: it is its own file in the bundle, requested only when Rain or Storm is chosen.
		for (const [name, text] of Object.entries(sources))
			for (const { specifier } of specifiers(text)) expect(specifier, name).not.toMatch(/WeatherCanvas/);
		// Two props, neither of them the session's: weather cannot be made to mean something.
		expect(weather).toMatch(
			/export default function WeatherCanvas\(\{\s*atmosphere,\s*paused,\s*\}: \{\s*atmosphere: "rain" \| "storm";\s*paused: boolean;\s*\}\)/,
		);
		expect(weather).not.toMatch(/FieldSignal|signal\b|workbench|transcript|reasoning|\bitems\b|\bpulse\b/i);
		const field = sources["develop/Field.tsx"]!;
		expect(field.match(/<WeatherCanvas [^>]*\/>/g)).toEqual([
			"<WeatherCanvas atmosphere={atmosphere} paused={paused} />",
		]);
		// It schedules nothing but frames, asks for no GPU, reads nothing over the network and starts no worker.
		expect(weather).not.toMatch(
			/\bfetch\(|setTimeout|\bdocument\.cookie|\bWorker\b|getContext\(\s*["']webgl|webgpu/i,
		);
		expect(weather.match(/getContext\("2d"/g)?.length).toBe(2);
		// One loop: one place asks for a frame from outside the loop, and every frame asked for can be cancelled and is when it goes.
		expect(weather.match(/requestAnimationFrame\(tick\)/g)?.length).toBe(3);
		expect(weather.match(/requestAnimationFrame\(/g)?.length).toBe(3);
		expect(weather).toContain("cancelAnimationFrame(frame)");
		// It stops when the page is hidden, when the operator pauses it and when the system asks for reduced motion.
		expect(weather).toContain('document.addEventListener("visibilitychange", visible)');
		expect(weather).toContain('"(prefers-reduced-motion: reduce)"');
		expect(weather).toMatch(
			/const wanted = \(\) => !dead && !manual && !document\.hidden && !reduced\.matches && !latest\.current\.paused;/,
		);
		// The panels are measured where a drop lands or lightning strikes, never in the frame loop itself.
		expect(weather.match(/getBoundingClientRect\(\)/g)?.length).toBe(2);
		expect(weather.match(/\bmeasured\(\)/g)?.length).toBe(2);
		// What it reads from the page is a class name and boxes: never text.
		expect(weather).not.toMatch(/textContent|innerText|\.value\b|nodeValue/);
		// The rules of the weather are pure and import nothing: the seed and the clock are the caller's.
		expect(specifiers(sources["model/weather.ts"]!)).toEqual([]);
	});

	it("keeps Tempest optional and sealed off from the instrument and its contents", () => {
		const entry = sources["develop/TempestCanvas.tsx"]!;
		const render = sources["develop/tempest/renderer.ts"]!;
		expect(specifiers(entry).map(({ specifier }) => specifier)).toEqual(["react", "./tempest/renderer.ts"]);
		expect(specifiers(render).map(({ specifier }) => specifier)).toEqual([
			"../../model/weather.ts",
			"./climate.ts",
			"./rain.ts",
			"./sky.ts",
		]);
		expect(specifiers(sources["develop/tempest/climate.ts"]!)).toEqual([
			{ typeOnly: false, specifier: "../../model/weather.ts" },
		]);
		expect(render).toContain("const lightningTime = stormTime(time)");
		expect(render).toContain("strokeLevel(s, lightningTime)");
		expect(specifiers(sources["develop/tempest/rain.ts"]!)).toEqual([]);
		expect(specifiers(sources["develop/tempest/sky.ts"]!)).toEqual([]);
		for (const [name, text] of Object.entries(sources)) {
			for (const { specifier } of specifiers(text)) {
				expect(specifier, name).not.toMatch(/TempestCanvas/);
				if (text !== entry) expect(specifier, name).not.toMatch(/tempest\//);
			}
			if (text !== entry && text !== render) expect(text, name).not.toMatch(/getContext\(\s*["']webgl|webgpu/i);
			if (text !== entry && !name.startsWith("develop/tempest/")) continue;
			expect(text, name).not.toMatch(
				/FieldSignal|signal\b|workbench|transcript|reasoning|session|authority|coordinator|querySelector|\.closest\(|textContent|innerText|\.value\b|\bfetch\(|setTimeout|readPixels|drawImage|captureStream/i,
			);
		}
		expect(sources["develop/Field.tsx"]!.match(/<TempestCanvas [^>]*\/>/g)).toEqual([
			"<TempestCanvas paused={paused} onUnavailable={onTempestFailure} />",
		]);
		expect(entry).toContain('document.addEventListener("visibilitychange", update)');
		expect(entry).toContain('canvas.addEventListener("webglcontextlost", fail)');
		expect(entry).toContain("cancelAnimationFrame(frame)");
		expect(entry).toContain("scene?.dispose()");
	});

	it("makes text a React child only: no component builds an element from a record's string", () => {
		for (const [name, text] of Object.entries(sources)) {
			expect(text, name).not.toMatch(/createElement\(\s*[^"'\s]/); // a computed tag name
		}
	});
});

describe("the page, style sheet and icon", () => {
	const html = readFileSync(join(root, "index.html"), "utf8");
	const css = read("studio.css");

	it("is a template of one module script and one style sheet from its own assets, and no inline script", () => {
		const tags = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)];
		expect(tags.length).toBe(1);
		expect(tags[0]![1]).toMatch(/type="module"/);
		expect(tags[0]![1]).toMatch(/src="\.\/assets\/\{\{SCRIPT\}\}"/);
		expect(tags[0]![2]!.trim()).toBe("");
		for (const match of html.matchAll(/\b(?:href|src|action)="([^"]*)"/g))
			expect(match[1], match[0]).toMatch(/^\.\/assets\/(\{\{STYLE\}\}|\{\{SCRIPT\}\}|icon\.svg)$/);
		expect(html).not.toMatch(/\son[a-z]+=|\sstyle=|<style|<iframe|<object|<embed|<form|<base|javascript:/i);
		expect(html).toMatch(/<title>Endophasia Studio<\/title>/);
	});

	it("uses no external resource: no import, no remote address, and its only urls are the three bundled font files", () => {
		expect(css).not.toMatch(/@import|https?:|\/\/[a-z]/i);
		const urls = [...css.matchAll(/url\(\s*["']?([^"')]+)["']?\s*\)/g)].map((m) => m[1]);
		expect(urls).toEqual([
			"@fontsource/ibm-plex-sans/files/ibm-plex-sans-latin-400-normal.woff2",
			"@fontsource/ibm-plex-sans/files/ibm-plex-sans-latin-600-normal.woff2",
			"@fontsource/ibm-plex-mono/files/ibm-plex-mono-latin-400-normal.woff2",
		]);
		expect(css.match(/@font-face/g)?.length).toBe(3);
		expect(css).not.toMatch(/data:/);
	});

	it("honours reduced motion, shows focus, states its tokens once and draws hatching with gradients, not images", () => {
		expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\)/);
		expect(css).toMatch(/:focus-visible/);
		expect(css.match(/:root \{/g)?.length).toBe(1);
		expect(css).toMatch(/color-scheme: dark/);
		expect(css).toMatch(/repeating-linear-gradient/);
	});

	it("runs no animation except the loading spinner and, drawn as Field, the horizon while the field is flowing and motion is allowed", () => {
		const animations = [...css.matchAll(/animation:[^;]*;/g)].map((match) => match[0]);
		expect(animations).toEqual([
			"animation: spin 0.9s linear infinite;",
			"animation: none;",
			"animation: horizon 6.5s linear infinite;",
		]);
		expect(css.match(/@keyframes/g)?.length).toBe(2);
		// The horizon moves only under the reduced-motion query's "no preference", and only while the field's signal says it is flowing.
		// (And not with no atmosphere chosen: then nothing on the page moves by itself.)
		expect(css).toMatch(
			/@media \(prefers-reduced-motion: no-preference\) \{\s*\.develop\[data-appearance="field"\]\[data-motion="current"\]:not\(\[data-atmosphere="none"\]\) \.develop-live \.run-strip::after \{\s*animation: horizon/,
		);
	});

	it("keeps ivory for selection and focus: no provenance, status or flag colour is the selection colour", () => {
		const select = /--select:\s*(#[0-9a-f]{6});/i.exec(css)![1]!.toLowerCase();
		for (const token of ["--obs", "--rep", "--der", "--na", "--attention", "--fault", "--fg-1", "--fg-2", "--fg-3"]) {
			const value = new RegExp(`${token}:\\s*(#[0-9a-f]{6});`, "i").exec(css)?.[1]?.toLowerCase();
			expect(value, token).not.toBe(select);
		}
		// Mixed marks are drawn in a neutral text colour, never the selection's.
		expect(css).toMatch(/\.mk-mixed \{\s*color: var\(--fg-2\);/);
	});
});
