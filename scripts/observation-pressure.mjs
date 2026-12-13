// Run only against temporary projects. No native adapter or provider.
import assert from "node:assert/strict";
import { fork, execFileSync } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, mkdirSync, rmSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { startEndoLiveAttachmentIpcV0, joinEndoLiveAttachmentIpcV0 } from "../cockpit-http/live-attachment-ipc.ts";
import { EndoLiveIpcChannelV0 } from "../cockpit-http/live-attachment-channel.ts";
import { EndoLiveAttachmentRegistryV0 } from "../cockpit-http/live-attachments.ts";
import { initEndoEventStoreV0 } from "../storage/store-format-write.ts";
import { enrollEndoStoreIdentityV0 } from "../storage/store-identity.ts";
import { DevelopTasksStoreV0 } from "../storage/develop-tasks.ts";
import { ObservationMountV0 } from "../runtime/observation/mount.ts";
import { ObservationAdmissionsV0 } from "../runtime/observation/admission.ts";
import { openObservationClock } from "../runtime/observation/clock.ts";
import { hostLinks } from "../runtime/observation/host.ts";
import { bindBroker } from "../runtime/observation/broker.ts";
import { LifecycleSource } from "../runtime/contracts/broker-lifecycle.ts";
import { Wire } from "../runtime/observation/wire.ts";

const target = "b".repeat(64),
	keyFingerprint = "a".repeat(32);
const now = () => Number(process.hrtime.bigint()) / 1e6;
const resources = () => ({
	...process.cpuUsage(),
	rss: process.memoryUsage().rss,
	maxRSS: process.resourceUsage().maxRSS,
	fd: readdirSync("/proc/self/fd").length,
});
const summary = (a) => {
	const s = a.toSorted((a, b) => a - b);
	return {
		n: a.length,
		...Object.fromEntries([50, 95, 99, 100].map((p) => [p, s[Math.ceil((p * s.length) / 100) - 1]])),
	};
};
const max = 16 * 1024 * 1024;
async function child(directory, root, checkout, project, phase, index) {
	const launchId = Number(index).toString(16).padStart(16, "0"),
		attachmentId = "pi.fixture" + index;
	const identity = { launchId, attachmentId, harness: "pi", root, model: null, keyFingerprint };
	let drops = 0,
		highWater = 0,
		bulk = 0,
		detached = false;
	const send = Wire.prototype.send;
	Wire.prototype.send = function (...parts) {
		if (phase === "saturated" && Number(index) < 4 && parts[0] === "sample") {
			drops++;
			return true;
		}
		const result = send.apply(this, parts);
		highWater = Math.max(highWater, this.socket.writableLength);
		return result;
	};
	const v1 = EndoLiveIpcChannelV0.prototype.send;
	EndoLiveIpcChannelV0.prototype.send = function (frame) {
		if (frame.kind === "reply" && frame.reply.body === "bulk") {
			const empty = JSON.stringify({ version: 1, ...frame, reply: { status: 200, body: "" } });
			frame.reply.body = "x".repeat(max - Buffer.byteLength(empty));
			bulk++;
		}
		return v1.call(this, frame);
	};
	let control, registration;
	const joined = await joinEndoLiveAttachmentIpcV0({
		directory,
		identity,
		onDetach() {
			detached = true;
		},
		broker: {
			async handle(r) {
				const at = now();
				if (r.route[0] === "status")
					return {
						status: 200,
						body: {
							schemaVersion: "endo.workbench-status.v0",
							attachment: attachmentId,
							harness: "pi",
							launchId,
							connection: "connected",
							target,
						},
					};
				if (r.route[0] === "transcript") return { status: 200, body: "bulk" };
				return { status: 200, body: { at, permission: "unchanged", operation: r.route[0] } };
			},
		},
		...(phase === "baseline"
			? {}
			: {
					onProof(proof) {
						assert(proof);
						registration = proof.registration;
						control = bindBroker(
							proof,
							project,
							root,
							checkout,
							new LifecycleSource(() => ({ instance: "fixture", active: false })),
							(line) => {
								const allow = /observe allow ([a-f0-9-]{36})/.exec(line);
								if (allow) control.command(allow[0]);
							},
						);
						return () => control.close();
					},
				}),
	});
	process.on("message", async (msg) => {
		if (msg === "stats") process.send({ ...resources(), drops, bulk, highWater, detached });
		if (msg === "end") {
			await joined.close();
			process.disconnect();
		}
	});
	process.send(joined.selector);
	if (phase !== "baseline") control.command(index === "0" ? "observe connect" : "observe request " + registration);
}
async function run(phase) {
	const dir = mkdtempSync(join(tmpdir(), "cl-")),
		directory = join(dir, "j"),
		root = join(dir, "r"),
		checkout = join(dir, "p");
	const children = [],
		selectors = [],
		ids = [];
	let mount, service, uptime, book;
	try {
		mkdirSync(root, { mode: 0o700 });
		mkdirSync(checkout, { mode: 0o700 });
		initEndoEventStoreV0(root);
		assert.equal((await enrollEndoStoreIdentityV0(root, { kind: "commissioned-new" }, true)).state, "enrolled");
		execFileSync("git", ["init", "-q", checkout], {
			env: { PATH: "/usr/bin", GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" },
		});
		const project = new DevelopTasksStoreV0(root).registerProject({
			name: "fixture",
			path: checkout,
			observedGitRoot: checkout,
		}).value.id;
		const registry = new EndoLiveAttachmentRegistryV0();
		service = await startEndoLiveAttachmentIpcV0({ directory, root, registry, keyFingerprint });
		if (phase !== "baseline") {
			mount = await ObservationMountV0.open(root, project);
			assert(mount);
			uptime = openObservationClock();
			book = new ObservationAdmissionsV0(mount, uptime.clock);
			const links = hostLinks(book, project, (line) => {
				const request = /observe request ([a-f0-9-]{36})/.exec(line);
				if (request) links.request(request[1]);
				const id = /admitted ([a-f0-9-]{36})/.exec(line);
				if (id) ids.push(id[1]);
			});
			await service.observe(book.incarnation, links.accept);
		}
		for (let i = 0; i < 16; i++) {
			const c = fork(new URL(import.meta.url), [directory, root, checkout, project, phase, String(i)]);
			children.push(c);
			selectors.push((await once(c, "message"))[0]);
			const until = now() + 3000;
			while (book && ids.length <= i && now() < until) await sleep(5);
			if (book) assert.equal(ids.length, i + 1, "admission");
		}
		const stats = () =>
			Promise.all(
				children.map(async (c) => {
					c.send("stats");
					return (await once(c, "message"))[0];
				}),
			);
		const before = [resources(), ...(await stats())];
		const signal = new AbortController().signal;
		const dispatch = (i, route) =>
			registry.dispatch(
				selectors[i],
				{
					method: route === "transcript" ? "GET" : "POST",
					route: route.split("/"),
					query: "",
					body: route === "transcript" ? null : {},
					grant: null,
					retention: null,
					target,
					...(route === "prompt/propose" ? { promptTarget: target } : {}),
				},
				signal,
			);
		const start = now(),
			duration = 11000;
		const stop = [],
			prompt = [],
			publications = ids.map(() => []),
			latency = [],
			failed = [];
		let bulk = 0;
		const jobs = selectors.map(async (_, i) => {
			let turn = i;
			while (now() - start < duration) {
				const then = now(),
					isStop = turn++ % 2 === 0;
				const r = await dispatch(i, isStop ? "interrupt/request" : "prompt/propose");
				assert.equal(r.body.permission, "unchanged", JSON.stringify(r.body));
				assert.equal(r.body.operation, isStop ? "interrupt" : "prompt");
				(isStop ? stop : prompt).push(r.body.at - then);
				await sleep(Math.max(1, 50 - (now() - then)));
			}
		});
		jobs.push(
			(async () => {
				for (let i = 0; i < 11; i++) {
					await sleep(Math.max(0, start + 500 + i * 1000 - now()));
					const r = await dispatch(i, "transcript");
					assert(r.status === 200 && r.body.length > max - 256);
					bulk++;
				}
			})(),
		);
		for (const [i, id] of ids.entries())
			jobs.push(
				(async () => {
					for (let j = 0; j < 4; j++) {
						await sleep(Math.max(0, start + j * 3200 - now()));
						const t = now();
						const ok = await book.read(
							id,
							() => true,
							(state, value) => {
								assert.equal(state, "idle");
								assert.equal(value.source, "broker-held");
								publications[i].push(now() - start);
								latency.push(now() - t);
							},
						);
						if (!ok) failed.push([i, j]);
					}
				})(),
			);
		await Promise.all(jobs);
		const after = [resources(), ...(await stats())];
		const gaps = publications.map((samples) =>
			Math.max(...[...samples, duration].map((v, i) => v - (samples[i - 1] ?? 0))),
		);
		const result = {
			phase,
			node: process.version,
			before,
			after,
			bulk,
			failed,
			gaps,
			publications,
			stop,
			prompt,
			latency,
			summary: {
				stop: summary(stop),
				prompt: summary(prompt),
				latency: summary(latency),
				healthyMax: Math.max(0, ...gaps.slice(phase === "saturated" ? 4 : 0)),
			},
		};
		console.log(JSON.stringify(result));
		assert(after.slice(1).every((s) => !s.detached));
		if (book) assert.equal(book.presentationStanding().active.size, 16);
		return result.summary;
	} finally {
		for (const c of children) if (c.connected) c.send("end");
		book?.close();
		mount?.close();
		uptime?.close();
		await service?.close();
		await Promise.all(
			children.map(async (c) => {
				if (c.exitCode === null && c.signalCode === null) {
					const timer = setTimeout(() => c.kill(), 2000);
					await once(c, "exit");
					clearTimeout(timer);
				}
			}),
		);
		rmSync(dir, { recursive: true, force: true });
	}
}
if (process.send) await child(...process.argv.slice(2));
else {
	const base = await run("baseline");
	const phases = [await run("ordinary"), await run("saturated")];
	for (const row of phases) {
		assert(row.healthyMax <= 6000);
		for (const field of ["prompt", "stop"]) assert(row[field][99] - base[field][99] <= 25);
	}
}
