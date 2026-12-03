import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";

export function endoStudioUiSourceSha256(root: string): string {
	const hash = createHash("sha256");
	const add = (path: string): void => {
		const bytes = readFileSync(join(root, path));
		hash.update(`${path}\0${bytes.length}\0`).update(bytes);
	};
	const walk = (path: string): void => {
		const entries = readdirSync(join(root, path), { withFileTypes: true });
		entries.sort((a, b) => (a.name < b.name ? -1 : a.name === b.name ? 0 : 1));
		for (const entry of entries) {
			const child = `${path}/${entry.name}`;
			if (entry.isDirectory()) walk(child);
			else if (entry.isFile() && /\.(?:[cm]?jsx?|tsx?|css|svg|json|woff2)$/.test(entry.name)) add(child);
		}
	};
	for (const path of [
		"package-lock.json",
		"scripts/build-studio-ui.mjs",
		"studio-ui/icon.svg",
		"studio-ui/index.html",
		"studio-ui/tsconfig.json",
		"tsconfig.base.json",
	])
		add(path);
	walk("studio-ui/src");
	walk("protocol");
	return hash.digest("hex");
}

export function endoCheckoutStudioUiStampV0(directory: string): string | undefined {
	const parent = dirname(resolve(directory));
	if (basename(directory) !== "dist" || basename(parent) !== "studio-ui" || !existsSync(join(parent, "index.html")))
		return undefined;
	try {
		return endoStudioUiSourceSha256(dirname(parent));
	} catch {
		throw new TypeError("the Studio checkout sources could not be checked; run `npm run build:studio-ui`");
	}
}
