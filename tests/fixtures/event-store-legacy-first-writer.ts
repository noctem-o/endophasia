import { channel } from "node:diagnostics_channel";
import fs, { readFileSync, readSync, writeSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { dirname, join } from "node:path";
import { EndoCaptureLogV0 } from "../../adapters/openai-proxy/capture-log.ts";
import { materializePiCassetteFixtureV0 } from "../../cli/cassette-fixture.ts";
import { endoDigestKeyV0 } from "../../runtime/contracts/keyed-digest.ts";
import { DevelopAttemptRoutesStoreV0 } from "../../storage/develop-attempt-routes.ts";
import { DevelopCoordinationStoreV0 } from "../../storage/develop-coordination.ts";
import { DevelopTasksStoreV0 } from "../../storage/develop-tasks.ts";
import { openEndoHarnessRegistryV0 } from "../../storage/harness-registry.ts";
import { attachEndoEventStoreWriterV0 } from "../../storage/store-format-write.ts";

const [root, mode, fixture] = process.argv.slice(2) as [string, string, string];
const operation = mode.replace(/^(?:hold|follow)-/, "");
const attachment = "fx.attachment";
const attemptId = `endo.attempt.${"a".repeat(32)}`;
const say = (line: string) => writeSync(1, `${line}\n`);
let paused = false;
const pause = (message: string) => {
	if (paused) return;
	paused = true;
	say(message);
	if (readSync(0, Buffer.alloc(1), 0, 1, null) !== 1) process.exit(2);
};
if (mode === operation) {
	channel("endo.store-format.decided").subscribe((value) => {
		const decision = value as { root: string; action: string };
		if (decision.root === root && decision.action === "keep-absent") pause("observed:absent");
	});
} else if (mode.startsWith("follow-")) {
	const original = Atomics.wait;
	Atomics.wait = ((...args: Parameters<typeof Atomics.wait>) => {
		if (!paused) {
			paused = true;
			say("waiting:bootstrap");
		}
		return original(...args);
	}) as typeof Atomics.wait;
} else {
	const directory =
		operation === "registry"
			? ["harness", attachment]
			: operation === "capture" || operation === "fixture"
				? ["capture"]
				: ["develop"];
	const original = fs.mkdirSync;
	fs.mkdirSync = ((path, options) => {
		if (path === join(root, ...directory)) pause("held:bootstrap");
		return original(path, options);
	}) as typeof fs.mkdirSync;
	syncBuiltinESMExports();
}

try {
	switch (operation) {
		case "tasks": {
			const result = new DevelopTasksStoreV0(root).registerProject({
				name: "First project",
				path: dirname(root),
				observedGitRoot: null,
			});
			if (!result.ok) throw new Error(result.code);
			break;
		}
		case "coordination": {
			const result = new DevelopCoordinationStoreV0(root).claimUnlinkedAttemptRoute({
				attemptId,
				route: "workbench",
				writeRouteRecord: () => "created",
			});
			if (!result.ok) throw new Error(result.code);
			break;
		}
		case "write-once": {
			const result = DevelopAttemptRoutesStoreV0.forRoot(root).claim(attemptId, "workbench", 1);
			if (result !== "created") throw new Error(result);
			break;
		}
		case "registry": {
			const record = JSON.parse(
				readFileSync(new URL("./schema-compat/endo.harness-fingerprint.v1/minimal.json", import.meta.url), "utf8"),
			);
			openEndoHarnessRegistryV0(root, attachment).append("fingerprint", record);
			break;
		}
		case "capture": {
			const log = new EndoCaptureLogV0(root, endoDigestKeyV0(Buffer.alloc(32, 17), "first-write"), "test");
			log.record("capture.stopped", { exchanges: 0 });
			await log.close();
			break;
		}
		case "fixture":
			materializePiCassetteFixtureV0(fixture, root);
			break;
		case "legacy-attach":
			attachEndoEventStoreWriterV0(root, attachment, { onAbsent: "legacy" }).close();
			break;
		default:
			throw new TypeError(`unexpected operation ${operation}`);
	}
	say("written");
} catch (error) {
	say(`refused:${(error as Error).message}`);
	process.exitCode = 1;
}
