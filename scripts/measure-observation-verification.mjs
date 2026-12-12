import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, renameSync, rmSync, statfsSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { monitorEventLoopDelay } from "node:perf_hooks";
import { setTimeout as sleep } from "node:timers/promises";
import { ObservationClock } from "../runtime/observation/clock.ts";
import { SyntheticAttachmentV0 } from "../runtime/observation/fixture.ts";
import { ObservationMountV0 } from "../runtime/observation/mount.ts";
import { DevelopTasksStoreV0 } from "../storage/develop-tasks.ts";
import { endoStoreFormatPathsV0 } from "../storage/store-format.ts";
import { initEndoEventStoreV0 } from "../storage/store-format-write.ts";
import { enrollEndoStoreIdentityV0 } from "../storage/store-identity.ts";

const fixture = mkdtempSync(join(tmpdir(), "ob-perf-"));
let mount;
let attachment;
try {
	const root = join(fixture, "s");
	const checkout = join(fixture, "git");
	mkdirSync(root, { mode: 0o700 });
	mkdirSync(checkout);
	execFileSync("git", ["-C", checkout, "init", "-q"]);
	initEndoEventStoreV0(root);
	if ((await enrollEndoStoreIdentityV0(root, { kind: "commissioned-new" }, true)).state !== "enrolled")
		throw new Error("fixture enrollment");
	const project = new DevelopTasksStoreV0(root).registerProject({ name: "Synthetic", path: checkout, observedGitRoot: checkout });
	if (!project.ok) throw new Error("fixture project");
	mount = await ObservationMountV0.open(root, project.value.id);
	if (!mount) throw new Error("fixture mount");
	attachment = await SyntheticAttachmentV0.pin(
		root, checkout, project.value.id, new ObservationClock({ bootLowerMs: () => 10, awakeMs: () => 10 }),
	);
	const streams = endoStoreFormatPathsV0(root).streams;
	const staged = join(fixture, "pressure");
	mkdirSync(staged);
	for (let i = 0; i < 5_550; i += 1) writeFileSync(join(staged, `held-${i}`), "");
	const measure = async (profile) => {
		const dispatch = { prompt: [], stop: [] };
		const verifier = { verified: 0, unavailable: 0 };
		const loop = monitorEventLoopDelay({ resolution: 1 });
		loop.enable();
		let running = true;
		const pressure = (async () => {
			while (running && profile !== "baseline") {
				const result = await mount.verify(attachment.evidence);
				if (result.state === "verified" && result.final()) verifier.verified += 1;
				else verifier.unavailable += 1;
				await sleep(1);
			}
		})();
		for (let i = 0; i < 800; i += 1) {
			const target = performance.now() + 2;
			await new Promise((done) => setTimeout(() => setImmediate(done), 2));
			dispatch[i % 2 === 0 ? "prompt" : "stop"].push(Math.max(0, performance.now() - target));
		}
		running = false;
		await pressure;
		loop.disable();
		const describe = (series) => {
			const sorted = [...series].sort((a, b) => a - b);
			return [0.5, 0.95, 0.99, 1].map((q) => sorted[Math.ceil(q * sorted.length) - 1]);
		};
		return {
			profile, verifier, eventLoopMs: { p50: loop.percentile(50) / 1e6, p95: loop.percentile(95) / 1e6, p99: loop.percentile(99) / 1e6, max: loop.max / 1e6 },
			dispatchMs: Object.fromEntries(Object.entries(dispatch).map(([name, data]) => [name, describe(data)])), rawDispatchMs: dispatch,
		};
	};
	console.log(JSON.stringify({
		node: process.version, executable: process.execPath, fs: statfsSync(root).type.toString(16),
		samplesPerControl: 400, addedEntries: { near: 5_300, over: 5_550 },
	}));
	console.log(JSON.stringify(await measure("baseline")));
	for (let i = 0; i < 5_300; i += 1) renameSync(join(staged, `held-${i}`), join(streams, `held-${i}`));
	console.log(JSON.stringify(await measure("near-budget")));
	for (let i = 5_300; i < 5_550; i += 1) renameSync(join(staged, `held-${i}`), join(streams, `held-${i}`));
	console.log(JSON.stringify(await measure("over-budget")));
	console.log(JSON.stringify(await measure("baseline")));
} finally {
	mount?.close();
	await attachment?.close();
	rmSync(fixture, { recursive: true, force: true });
}
