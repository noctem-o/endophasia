import { readFileSync, writeFileSync } from "node:fs";
import { build } from "esbuild";

const lab = new URL("../studio-ui/lab/", import.meta.url);
const output = process.argv[2];
if (!output) throw new Error("Usage: node scripts/tempest-lab.mjs /path/to/preview.html");
const { outputFiles } = await build({
	entryPoints: [new URL("lab.ts", lab).pathname],
	write: false,
	bundle: true,
	format: "iife",
	minify: true,
});
const template = readFileSync(new URL("index.html", lab), "utf8");
writeFileSync(output, template.replace("/*scene*/", () => outputFiles[0].text.replaceAll("</script", "<\\/script")));
