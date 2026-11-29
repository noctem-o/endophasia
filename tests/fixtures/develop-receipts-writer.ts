// A child process for the receipts' concurrency test: it writes one receipt (given as JSON in a file) through its own store object, as a
// second `endo attempt check` process would. It reports "ready" once loaded, waits for the go-file, then writes once and prints its answer.
import { existsSync, readFileSync } from "node:fs";
import { DevelopReceiptsStoreV0 } from "../../storage/develop-receipts.ts";
import { EndoStoreLockedErrorV0 } from "../../storage/writer-lock.ts";

const [root, receiptFile, go] = process.argv.slice(2) as [string, string, string];
const store = new DevelopReceiptsStoreV0(root);
const receipt = JSON.parse(readFileSync(receiptFile, "utf8"));
process.stdout.write("ready\n");
const pause = new Int32Array(new SharedArrayBuffer(4));
const give = Date.now() + 30_000;
while (!existsSync(go)) {
	if (Date.now() > give) {
		process.stderr.write("no start signal\n");
		process.exit(1);
	}
	Atomics.wait(pause, 0, 0, 1);
}
try {
	const result = store.write(receipt);
	process.stdout.write(`${result}\n`);
	if (result !== "created") process.exitCode = 1;
} catch (error) {
	if (!(error instanceof EndoStoreLockedErrorV0)) throw error;
	process.stderr.write(`${error.name}: ${error.message}\n`);
	process.exitCode = 75;
}
