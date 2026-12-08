// Build the distributable CLI: compile the import closure of cli/index.ts to dist/ (tsconfig.cli.json), bundle the
// internal ACP v1 vendor boundary (adapters/acp/vendor.ts -> dist/adapters/acp/vendor.js) with embedded pinned schema
// bytes so the published package stays free of runtime npm dependencies, copy the public synthetic fixture keys to where
// storage/digest-key.js resolves them (dist/research/fixture-keys/), and build the bundled React frontend `endo studio`
// serves (docs/studio-ui-architecture.md) into dist/studio-ui/ with the same builder `npm run cockpit` uses, with the
// licence notices of everything bundled beside it in dist/licenses/, outside the directory the server reads. The
// frontend is built last: the first step empties dist/.
import { spawnSync } from "node:child_process";
import { chmodSync, cpSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { buildStudioUi, studioUiNotices } from "./build-studio-ui.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
rmSync(`${root}dist`, { recursive: true, force: true });
const tsc = spawnSync(process.execPath, [`${root}node_modules/typescript/bin/tsc`, "-p", `${root}tsconfig.cli.json`], {
	stdio: "inherit",
});
if (tsc.status !== 0) process.exit(tsc.status ?? 1);

async function buildAcpVendor() {
	const require = createRequire(import.meta.url);
	const schemaPath = require.resolve("@agentclientprotocol/sdk/schema/schema.json");
	const schemaBase64 = readFileSync(schemaPath).toString("base64");
	const virtualEntry = [
		'import * as acp from "@agentclientprotocol/sdk";',
		'import { Ajv2020 } from "ajv/dist/2020.js";',
		`const SCHEMA_B64 = ${JSON.stringify(schemaBase64)};`,
		"export { acp, Ajv2020 };",
		"export function readAcpSchemaBytesV0() {",
		'  return new Uint8Array(Buffer.from(SCHEMA_B64, "base64"));',
		"}",
	].join("\n");
	const result = await build({
		stdin: {
			contents: virtualEntry,
			resolveDir: root,
			sourcefile: "adapters/acp/vendor.ts",
			loader: "ts",
		},
		bundle: true,
		platform: "node",
		format: "esm",
		target: "node22",
		sourcemap: false,
		legalComments: "none",
		metafile: true,
		outfile: `${root}dist/adapters/acp/vendor.js`,
		logLevel: "silent",
	});
	if (result.errors.length > 0) throw new Error("the ACP v1 vendor bundle did not compile");
	const packages = new Set(["@agentclientprotocol/sdk"]);
	for (const [, meta] of Object.entries(result.metafile.outputs)) {
		for (const input of Object.keys(meta.inputs)) {
			const match = /^node_modules\/((?:@[^/]+\/)?[^/]+)\//.exec(input);
			if (match) packages.add(match[1]);
		}
	}
	return [...packages].sort();
}

function thirdPartyNotices(header, packages) {
	const parts = [header];
	for (const name of packages) {
		const directory = join(root, "node_modules", name);
		const { version } = JSON.parse(readFileSync(join(directory, "package.json"), "utf8"));
		const licenceFile = readdirSync(directory).find((file) => /^licen[sc]e(\.|$)/i.test(file));
		if (licenceFile === undefined) throw new Error(`${name} has no licence file to carry`);
		parts.push(`\n----\n${name}@${version}\n----\n${readFileSync(join(directory, licenceFile), "utf8").trim()}\n`);
	}
	return parts.join("");
}

const acpVendorPackages = await buildAcpVendor();
cpSync(`${root}research/fixture-keys`, `${root}dist/research/fixture-keys`, {
	recursive: true,
	filter: (src) => !src.endsWith(".md"),
});
const studioUi = await buildStudioUi(`${root}dist/studio-ui`);
mkdirSync(`${root}dist/licenses`, { recursive: true });
writeFileSync(`${root}dist/licenses/studio-ui-third-party.txt`, studioUiNotices(studioUi.packages));
writeFileSync(
	`${root}dist/licenses/acp-vendor-third-party.txt`,
	thirdPartyNotices(
		"Third-party code included in the ACP v1 vendor bundle (dist/adapters/acp/vendor.js).\n" +
			"Each section is the package's licence as published with it.\n",
		acpVendorPackages,
	),
);
chmodSync(`${root}dist/cli/index.js`, 0o755);
