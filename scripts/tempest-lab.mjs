import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { build } from "esbuild";

const lab = new URL("../studio-ui/lab/", import.meta.url);
const output = process.argv[2];
if (!output) throw new Error("Usage: node scripts/tempest-lab.mjs /path/to/preview.html [plate directory]");
const folder = process.argv[3];
const plates = {};
if (folder) {
	for (const name of readdirSync(folder).sort()) {
		const match = /^(\d+)-([a-z-]+)-(\d+)-([\d.]+)-([A-F])\.webp$/.exec(name);
		if (!match) continue;
		const [, , layout, seed, seconds, variant] = match;
		const label = `${layout.replaceAll("-", " ")} · ${seed} / ${seconds}s`;
		plates[label] ??= {};
		plates[label][variant] = `data:image/webp;base64,${readFileSync(join(folder,name)).toString("base64")}`;
	}
	if (!Object.keys(plates).length || Object.values(plates).some((set) => Object.keys(set).length !== 6))
		throw new Error("Expected matched <order>-<layout>-<seed>-<seconds>-<A..F>.webp plates");
}
const { outputFiles } = await build({
	entryPoints: [new URL("lab.ts", lab).pathname],
	write: false,
	bundle: true,
	format: "iife",
	minify: true,
	define: { __PLATES__: JSON.stringify(plates) },
});
const template = readFileSync(new URL("index.html", lab), "utf8");
writeFileSync(output, template.replace("/*scene*/", () => outputFiles[0].text.replaceAll("</script", "<\\/script")));
