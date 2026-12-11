import { fsyncSync, readSync, writeSync } from "node:fs";
import { enrollEndoStoreIdentityV0 } from "../../storage/store-identity.ts";

const [root, pause, kill, fault, receipt] = process.argv.slice(2);
const result = await enrollEndoStoreIdentityV0(
	root,
	receipt ? { kind: "recover", receipt } : { kind: "commissioned-new" },
	true,
	{
		checkpoint(point) {
			if (point === kill) process.kill(process.pid, "SIGKILL");
			if (point === pause) {
				writeSync(1, `${point}\n`);
				if (readSync(0, Buffer.alloc(1), 0, 1, null) !== 1) throw new Error("fixture gate closed");
			}
		},
		sync(fd, point) {
			if (point === fault) throw Object.assign(new Error("fixture fsync failure"), { code: "EIO" });
			fsyncSync(fd);
		},
		waitMs: 1_500,
	},
);
writeSync(1, `${JSON.stringify(result)}\n`);
if (result.state !== "enrolled") process.exitCode = 1;
