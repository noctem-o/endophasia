import { channel } from "node:diagnostics_channel";
import fs, { constants } from "node:fs";
import promises from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { isAbsolute, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(process.env.ENDO_TEST_WRITE_ROOT);
const emit = (entry) => process.stderr.write("#store-audit " + JSON.stringify(entry) + "\n");
const within = (path) => {
	if (typeof path !== "string" && !Buffer.isBuffer(path) && !(path instanceof URL)) return null;
	const name = relative(root, path instanceof URL ? fileURLToPath(path) : resolve(path.toString()));
	return name === ".." || name.startsWith("../") || isAbsolute(name) ? null : name;
};
channel("endo.store-format.decided").subscribe((decision) => {
	if (decision.root === root) emit({ decision: decision.state, action: decision.action });
});
const openingForWrite = (flags) =>
	typeof flags === "number"
		? (flags & (constants.O_WRONLY | constants.O_RDWR | constants.O_CREAT | constants.O_TRUNC | constants.O_APPEND)) !== 0
		: typeof flags === "string" && /[wa+]/.test(flags);
const sources = [
	[fs, ["mkdirSync", "writeFileSync", "appendFileSync", "truncateSync", "rmSync", "unlinkSync", "rmdirSync", "chmodSync", "mkdtempSync"]],
	[promises, ["mkdir", "writeFile", "appendFile", "truncate", "rm", "unlink", "rmdir", "chmod", "mkdtemp"]],
	[fs, ["mkdir", "writeFile", "appendFile", "truncate", "rm", "unlink", "rmdir", "chmod", "mkdtemp"]],
];
function trace(target, method, paths) {
	const original = target[method];
	target[method] = function (...args) {
		for (const index of paths(args)) {
			const path = within(args[index]);
			if (path !== null) emit({ write: method, path });
		}
		return Reflect.apply(original, this, args);
	};
}
for (const [target, methods] of sources) for (const method of methods) trace(target, method, () => [0]);
for (const [target, suffix] of [[fs, "Sync"], [fs, ""], [promises, ""]]) {
	for (const method of ["rename", "link", "symlink", "copyFile", "cp"])
		trace(target, method + suffix, () => method === "rename" ? [0, 1] : [1]);
	trace(target, "open" + suffix, (args) => openingForWrite(args[1]) ? [0] : []);
}
syncBuiltinESMExports();
