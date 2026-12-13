import { execFileSync, fork, spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { cpSync, existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { afterEach, expect, it, vi } from "vitest";
import { startEndoCockpitServerV0 } from "../cockpit-http/server.ts";
import { EndoSessionAuthorityV0 } from "../runtime/contracts/session-authority.ts";
import { ObservationAdmissionsV0 } from "../runtime/observation/admission.ts";
import {
	OBSERVATION_DEFAULT_MS,
	OBSERVATION_MAX_MS,
	ObservationClock,
	observationTimeValid,
	openObservationClock,
	parseProcUptimeLowerMs,
} from "../runtime/observation/clock.ts";
import { type ObservationOffer, SyntheticAttachmentV0 } from "../runtime/observation/fixture.ts";
import { startObservationIngressV0 } from "../runtime/observation/ingress.ts";
import { ObservationMountV0 } from "../runtime/observation/mount.ts";
import type { PresentationPrompt } from "../runtime/observation/presentation.ts";
import { DevelopCoordinationStoreV0 } from "../storage/develop-coordination.ts";
import { DevelopTasksStoreV0 } from "../storage/develop-tasks.ts";
import { inspectLinkedGitPointerV0 } from "../storage/git-worktree-pointer.ts";
import { endoStoreFormatPathsV0 } from "../storage/store-format.ts";
import { initEndoEventStoreV0 } from "../storage/store-format-write.ts";
import { ENDO_STORE_IDENTITY_NAME_V0, enrollEndoStoreIdentityV0 } from "../storage/store-identity.ts";
import { OTHER_KEY } from "./cockpit-keyed.ts";

const cleanup: (() => void | Promise<void>)[] = [];
afterEach(async () => {
	while (cleanup.length > 0) await cleanup.pop()!();
});
const adopt = { kind: "commissioned-new" } as const;
const git = (path: string, ...args: string[]) =>
	execFileSync("git", ["-C", path, ...args], {
		env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" },
		stdio: "pipe",
	});

function clock(boot = 100_000, awake = 1000) {
	const source = { boot: boot as number | null, awake, wall: 1000 };
	return {
		source,
		clock: new ObservationClock({
			bootLowerMs: () => source.boot,
			awakeMs: () => source.awake,
			wallMs: () => source.wall,
		}),
		advance(ms: number, awakeMs = ms) {
			source.boot! += ms;
			source.awake += awakeMs;
		},
	};
}

async function projectFixture() {
	const dir = mkdtempSync(join(tmpdir(), "co-"));
	cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
	const root = join(dir, "store");
	const checkout = join(dir, "primary");
	mkdirSync(root, { mode: 0o700 });
	mkdirSync(checkout, { mode: 0o700 });
	initEndoEventStoreV0(root);
	expect(await enrollEndoStoreIdentityV0(root, adopt, true)).toMatchObject({ state: "enrolled" });
	git(checkout, "init", "-q");
	const tree = execFileSync("git", ["-C", checkout, "mktree"], { input: "" }).toString().trim();
	const initial = execFileSync("git", ["-C", checkout, "hash-object", "-w", "-t", "commit", "--stdin"], {
		input: `tree ${tree}\nauthor Synthetic Fixture <fixture@invalid> 1700000000 +0000\ncommitter Synthetic Fixture <fixture@invalid> 1700000000 +0000\n\nFixture\n`,
	})
		.toString()
		.trim();
	git(checkout, "update-ref", "HEAD", initial);
	const tasks = new DevelopTasksStoreV0(root);
	const made = tasks.registerProject({ name: "Fixture", path: checkout, observedGitRoot: checkout });
	if (!made.ok) throw new Error(JSON.stringify(made));
	return { dir, root, checkout, tasks, projectId: made.value.id };
}

async function host(fixture: Awaited<ReturnType<typeof projectFixture>>) {
	const mount = await ObservationMountV0.open(fixture.root, fixture.projectId);
	expect(mount).not.toBeNull();
	cleanup.push(() => mount!.close());
	const time = clock();
	const book = new ObservationAdmissionsV0(mount!, time.clock);
	cleanup.push(() => book.close());
	return { mount: mount!, book, time };
}

async function producer(root: string, checkout: string, id: string | null) {
	const time = clock(900_000, 7000);
	const producer = await SyntheticAttachmentV0.pin(root, checkout, id, time.clock);
	cleanup.push(() => producer.close());
	return { producer, time };
}

async function activate(book: ObservationAdmissionsV0, source: SyntheticAttachmentV0, offer: ObservationOffer) {
	const proof = source.confirmInTerminal(offer);
	expect(proof).not.toBeNull();
	expect(book.approve(offer, proof!)).toBe(true);
	expect(book.active(offer.id)).toBeNull();
	const install = await book.beginInstall(offer);
	expect(install).not.toBeNull();
	expect(book.active(offer.id)).toBeNull();
	expect(await book.activate(install!, { installation: install! })).toBe(false);
	const ack = source.install(install!);
	expect(ack).not.toBeNull();
	expect(await book.activate(install!, ack!)).toBe(true);
	expect(await book.activate(install!, ack!)).toBe(false);
	return book.active(offer.id)!;
}

function registerSibling(fixture: Awaited<ReturnType<typeof projectFixture>>, path: string) {
	const commonDir = join(fixture.checkout, ".git");
	const pointer = inspectLinkedGitPointerV0(path, commonDir);
	if (!pointer.ok) throw new Error(pointer.detail);
	const store = new DevelopCoordinationStoreV0(fixture.root);
	const current = store.read();
	if (!current.ok) throw new Error(current.reason);
	const registered = store.registerWorktree({
		projectId: fixture.projectId,
		expectedFileRevision: current.file.revision,
		worktreePath: path,
		commonDir,
		gitDir: pointer.gitDir,
	});
	if (!registered.ok) throw new Error(JSON.stringify(registered));
	return { store, record: registered.value };
}

it("pins the enrolled physical store, refuses copies as the original, and retires on move or replacement", async () => {
	const fixture = await projectFixture();
	const { mount, book } = await host(fixture);
	const alpha = await producer(fixture.root, fixture.checkout, fixture.projectId);
	const admitted = await book.request(alpha.producer);
	expect(admitted).not.toBeNull();
	await activate(book, alpha.producer, admitted!);
	const copied = join(fixture.dir, "copy");
	cpSync(fixture.root, copied, { recursive: true });
	const foreign = await producer(copied, fixture.checkout, fixture.projectId);
	expect(await book.request(foreign.producer)).toBeNull();
	const copy = await host({ ...fixture, root: copied });
	expect(copy.mount.incarnation).not.toBe(mount.incarnation);
	expect(copy.mount.storeUuid).toBe(mount.storeUuid);
	expect(await copy.book.request(alpha.producer)).toBeNull();
	expect(await copy.book.request(foreign.producer)).not.toBeNull();
	const moved = join(fixture.dir, "moved");
	renameSync(fixture.root, moved);
	renameSync(copied, fixture.root);
	expect(
		await book.read(
			admitted!.id,
			() => true,
			() => {},
		),
	).toBe(false);
	expect(mount.retired).toBe(true);
	expect(book.active(admitted!.id)).toBeNull();
	const remount = await host({ ...fixture, root: moved });
	expect(remount.mount.incarnation).not.toBe(mount.incarnation);
	expect(remount.book.active(admitted!.id)).toBeNull();
	const missing = join(fixture.dir, "missing");
	mkdirSync(missing);
	initEndoEventStoreV0(missing);
	expect(await ObservationMountV0.open(missing, fixture.projectId)).toBeNull();
	expect(existsSync(join(missing, ENDO_STORE_IDENTITY_NAME_V0))).toBe(false);
	const malformed = join(fixture.dir, "malformed");
	cpSync(moved, malformed, { recursive: true });
	writeFileSync(join(malformed, ENDO_STORE_IDENTITY_NAME_V0), '{"not":"an identity"}');
	expect(await ObservationMountV0.open(malformed, fixture.projectId)).toBeNull();
	const stage = join(moved, `.${ENDO_STORE_IDENTITY_NAME_V0}.stage-fixture`);
	writeFileSync(stage, "");
	expect(await ObservationMountV0.open(moved, fixture.projectId)).toBeNull();
	expect(existsSync(stage)).toBe(true);
});

it("requires explicit project evidence and stable relevant checkout registration, not global revisions", async () => {
	const fixture = await projectFixture();
	const { book, time } = await host(fixture);
	const sibling = join(fixture.dir, "sibling");
	const other = join(fixture.dir, "unrelated");
	git(fixture.checkout, "worktree", "add", "--detach", sibling);
	git(fixture.checkout, "worktree", "add", "--detach", other);
	const noProject = await producer(fixture.root, fixture.checkout, null);
	expect(await book.request(noProject.producer)).toBeNull();
	const alpha = await producer(fixture.root, fixture.checkout, fixture.projectId);
	const beta = await producer(fixture.root, sibling, fixture.projectId);
	expect(await book.request(beta.producer)).toBeNull();
	const original = registerSibling(fixture, sibling);
	const first = (await book.request(alpha.producer))!;
	await activate(book, alpha.producer, first);
	const intent = beta.producer.initiateInTerminal(book.incarnation);
	const second = (await book.acceptIntent(beta.producer, intent))!;
	expect(second.flow).toBe("terminal-initiated");
	expect(await book.acceptIntent(beta.producer, intent)).toBeNull();
	await activate(book, beta.producer, second);
	registerSibling(fixture, other);
	const tasksNow = fixture.tasks.read();
	if (!tasksNow.ok) throw new Error(tasksNow.reason);
	const editing = fixture.tasks.createTask(fixture.projectId, { title: "Task progress" }, { select: true });
	if (!editing.ok) throw new Error(JSON.stringify(editing));
	expect(
		fixture.tasks.updateTask(fixture.projectId, editing.value.id, editing.value.revision, { title: "Task edit" }),
	).toMatchObject({ ok: true });
	expect(
		await book.read(
			second.id,
			() => true,
			() => {},
		),
	).toBe(true);
	const before = original.store.read();
	if (!before.ok) throw new Error(before.reason);
	expect(original.store.unregisterWorktree(original.record.worktreeId, before.file.revision)).toMatchObject({
		ok: true,
	});
	const replacement = registerSibling(fixture, sibling);
	expect(replacement.record.worktreeId).not.toBe(original.record.worktreeId);
	time.advance(3_100);
	beta.time.advance(3_100);
	expect(
		await book.read(
			second.id,
			() => true,
			() => {},
		),
	).toBe(false);
	expect(book.active(second.id)).toBeNull();
	expect(book.active(first.id)).not.toBeNull();
	expect(beta.producer.reads).toBe(1);
	expect((await book.request(beta.producer))?.id).not.toBe(second.id);
});

it("retirement and same-path replacement never inherit an active admission or another source's approval", async () => {
	const fixture = await projectFixture();
	const { book } = await host(fixture);
	const sibling = join(fixture.dir, "sibling");
	git(fixture.checkout, "worktree", "add", "--detach", sibling);
	registerSibling(fixture, sibling);
	const initial = await producer(fixture.root, sibling, fixture.projectId);
	const other = await producer(fixture.root, fixture.checkout, fixture.projectId);
	const admitted = (await book.request(initial.producer))!;
	await activate(book, initial.producer, admitted);
	const renamed = join(fixture.dir, "renamed");
	renameSync(sibling, renamed);
	cpSync(renamed, sibling, { recursive: true });
	expect(
		await book.read(
			admitted.id,
			() => true,
			() => {},
		),
	).toBe(false);
	expect(book.active(admitted.id)).toBeNull();
	expect(initial.producer.reads).toBe(0);

	const previous = (await book.request(other.producer))!;
	const proof = other.producer.confirmInTerminal(previous)!;
	await other.producer.close();
	const fresh = await producer(fixture.root, fixture.checkout, fixture.projectId);
	const replacement = (await book.request(fresh.producer))!;
	expect(book.approve(replacement, proof)).toBe(false);
	expect(book.active(previous.id)).toBeNull();
	expect(book.active(replacement.id)).toBeNull();
	expect(fresh.producer.reads).toBe(0);
});

it("fails closed under namespace budget pressure and re-establishes unchanged association after it clears", async () => {
	const fixture = await projectFixture();
	const { book, time } = await host(fixture);
	const alpha = await producer(fixture.root, fixture.checkout, fixture.projectId);
	const offer = (await book.request(alpha.producer))!;
	await activate(book, alpha.producer, offer);
	const streams = endoStoreFormatPathsV0(fixture.root).streams;
	for (let i = 0; i < 8_200; i += 1) writeFileSync(join(streams, `fixture-${i}`), "");
	expect(
		await book.read(
			offer.id,
			() => true,
			() => {},
		),
	).toBe(false);
	expect(alpha.producer.reads).toBe(0);
	expect(book.active(offer.id)).not.toBeNull();
	expect(
		await book.read(
			offer.id,
			() => true,
			() => {},
		),
	).toBe(false);
	time.advance(10_100);
	alpha.time.advance(10_100);
	const drained = join(fixture.dir, "drained");
	mkdirSync(drained);
	for (let i = 0; i < 8_200; i += 1) renameSync(join(streams, `fixture-${i}`), join(drained, `fixture-${i}`));
	expect(
		await book.read(
			offer.id,
			() => true,
			() => {},
		),
	).toBe(true);
	expect(book.active(offer.id)).not.toBeNull();
});

it("uses strict conservative owner-clock bounds, not wall time", () => {
	expect(parseProcUptimeLowerMs(Buffer.from("30.01 4.50\n"))).toBe(30_010);
	for (const input of ["01.00 4.50", "1.001 4", "3.10", "-1.00 0", "9999999999999.99 0", "1.20 \u0080"])
		expect(parseProcUptimeLowerMs(Buffer.from(input))).toBeNull();
	const probe = openObservationClock();
	expect(probe.clock.sample()).not.toBeNull();
	probe.close();
	expect(probe.clock.sample()).toBeNull();
	const r = clock();
	const anchor = r.clock.sample()!;
	expect(observationTimeValid(anchor, anchor, anchor.lower + 10)).toBe(false);
	expect(observationTimeValid(anchor, anchor, anchor.lower + 11)).toBe(true);
	r.source.wall = -2_000_000_000;
	r.advance(3_000, 1);
	expect(observationTimeValid(r.clock.sample()!, anchor, anchor.lower + 20_000)).toBe(true);
	expect(observationTimeValid(r.clock.sample()!, anchor, anchor.lower + 3_010)).toBe(false);
	r.advance(2_020, 0);
	expect(observationTimeValid(r.clock.sample()!, anchor, anchor.lower + 20_000)).toBe(false);
	r.source.boot = 100;
	expect(r.clock.sample()).toBeNull();
	const uncertain = new ObservationClock({
		bootLowerMs: () => 120,
		awakeMs: () => {
			r.source.awake += 30;
			return r.source.awake;
		},
	});
	expect(uncertain.sample()).toBeNull();
});

it("never extends approved lifetime and loses volatile standing on retirement, invalid time or host replacement", async () => {
	const fixture = await projectFixture();
	const { book, time, mount } = await host(fixture);
	const alpha = await producer(fixture.root, fixture.checkout, fixture.projectId);
	expect(await book.request(alpha.producer, OBSERVATION_MAX_MS + 1)).toBeNull();
	const offered = (await book.request(alpha.producer, 20_000))!;
	const owner = alpha.producer.confirmInTerminal(offered)!;
	alpha.time.advance(2_000);
	time.advance(2_000);
	expect(book.approve(offered, owner)).toBe(true);
	const install = (await book.beginInstall(offered))!;
	const ack = alpha.producer.install(install)!;
	time.advance(1_000);
	alpha.time.advance(1_000);
	expect(await book.activate(install, ack)).toBe(true);
	expect(book.active(offered.id)?.deadline).toBe(117_990);
	expect(
		await book.read(
			offered.id,
			() => true,
			() => {},
		),
	).toBe(true);
	time.advance(14_980);
	alpha.time.advance(14_980);
	expect(book.active(offered.id)).toBeNull();
	const pending = (await book.request(alpha.producer))!;
	expect(pending.durationMs).toBe(OBSERVATION_DEFAULT_MS);
	expect(book.approve(pending, alpha.producer.confirmInTerminal(pending)!)).toBe(true);
	const late = (await book.beginInstall(pending))!;
	const lateAck = alpha.producer.install(late)!;
	time.advance(30_000);
	alpha.time.advance(30_000);
	expect(await book.activate(late, lateAck)).toBe(false);
	const next = (await book.request(alpha.producer))!;
	await activate(book, alpha.producer, next);
	time.source.boot = null;
	expect(book.active(next.id)).toBeNull();
	const nextHost = await host(fixture);
	expect(nextHost.book.incarnation).not.toBe(book.incarnation);
	expect(nextHost.book.active(next.id)).toBeNull();
	mount.close();
	expect(book.active(next.id)).toBeNull();
});

it("expires a presentation without shortening its host admission and rejects setup delayed by suspend", async () => {
	const fixture = await projectFixture();
	const { book, time } = await host(fixture);
	const alpha = await producer(fixture.root, fixture.checkout, fixture.projectId);
	const offer = (await book.request(alpha.producer, 500_000))!;
	await activate(book, alpha.producer, offer);
	const live = await startObservationIngressV0(book, () => {});
	cleanup.push(live.close);
	const secret = randomBytes(32).toString("base64url");
	const commitment = createHash("sha256").update(secret).digest("hex");
	const short = live.presentations.challenge(commitment, 1_010)!;
	expect(live.presentations.approve(short.code)).toBe(true);
	const grant = live.presentations.exchange(short.code, secret)!;
	time.advance(1_000);
	alpha.time.advance(1_000);
	expect(live.presentations.admits(grant.credential)).toBe(false);
	expect(book.active(offer.id)).not.toBeNull();
	const max = live.presentations.challenge(commitment, OBSERVATION_MAX_MS);
	expect(max?.durationMs).toBe(OBSERVATION_MAX_MS);
	expect(live.presentations.challenge(commitment, OBSERVATION_MAX_MS + 1)).toBeNull();
	expect(live.presentations.approve(max!.code)).toBe(true);
	const long = live.presentations.exchange(max!.code, secret)!;
	time.advance(36_000_000, 0);
	expect(live.presentations.admits(long.credential)).toBe(false);
	expect(book.active(offer.id)).toBeNull();
	const another = (await book.request(alpha.producer, 60_000))!;
	expect(book.approve(another, alpha.producer.confirmInTerminal(another)!)).toBe(true);
	time.advance(6_000, 0);
	expect(await book.beginInstall(another)).toBeNull();
});

it("exercises independent R/L/E grants on the real local recorded and observation listeners and existing execution gate", async () => {
	const fixture = await projectFixture();
	const { book, time } = await host(fixture);
	const alpha = await producer(fixture.root, fixture.checkout, fixture.projectId);
	const beta = await producer(fixture.root, fixture.checkout, fixture.projectId);
	const offer = (await book.request(alpha.producer))!;
	await activate(book, alpha.producer, offer);
	alpha.producer.setLifecycle("idle");
	const other = (await book.request(beta.producer))!;
	await activate(book, beta.producer, other);
	const prompts: PresentationPrompt[] = [];
	const live = await startObservationIngressV0(book, (prompt) => prompts.push(prompt));
	cleanup.push(live.close);
	const recorded = await startEndoCockpitServerV0({ root: fixture.root, digestKey: OTHER_KEY });
	cleanup.push(() => recorded.close());
	const post = (path: string, body: object, credential?: string, origin = live.origin, headers = {}) =>
		fetch(`${live.origin}${path}`, {
			method: "POST",
			body: JSON.stringify(body),
			headers: {
				"Content-Type": "application/json",
				Origin: origin,
				...(credential ? { Authorization: `Bearer ${credential}` } : {}),
				...headers,
			},
		});
	const secret = randomBytes(32).toString("base64url");
	const commitment = createHash("sha256").update(secret).digest("hex");
	expect((await post("/auth/challenge", { commitment }, undefined, recorded.origin)).status).toBe(404);
	const authorizeView = async (durationMs?: number, id = offer.id) => {
		const challenge = await post("/auth/challenge", { commitment, durationMs });
		expect(challenge.status).toBe(200);
		const { code } = (await challenge.json()) as { code: string };
		expect((await post("/auth/exchange", { code, secret })).status).toBe(404);
		expect(prompts.at(-1)?.code).toBe(code);
		expect(live.presentations.approve(code, [id])).toBe(true);
		expect((await post("/auth/exchange", { code, secret: randomBytes(32).toString("base64url") })).status).toBe(404);
		const accepted = await post("/auth/exchange", { code, secret });
		expect(accepted.headers.get("set-cookie")).toBeNull();
		expect(accepted.headers.get("cache-control")).toBe("no-store");
		const grant = (await accepted.json()) as { credential: string; rows: string[] };
		expect(grant.rows).toHaveLength(1);
		expect((await post("/auth/exchange", { code, secret })).status).toBe(404);
		return grant;
	};
	const view = await authorizeView();
	expect(prompts[0]?.durationMs).toBe(OBSERVATION_DEFAULT_MS);
	const execution = new EndoSessionAuthorityV0({
		mode: "everyday",
		now: () => 100,
		subject: () => ({
			launchId: "0000000000000001",
			session: "endo.session.pi.fixture",
			attachment: "pi.fixture",
			runner: { instanceId: "0000000000000002", fingerprintId: "endo.evidence.fixture" },
			workspaceRoot: fixture.checkout,
		}),
		closed: () => false,
		onGranted: () => true,
		onEnded: () => {},
	});
	const executionToken = randomBytes(32).toString("base64url");
	for (const r of [false, true])
		for (const l of [false, true])
			for (const e of [false, true]) {
				if (e) {
					expect(execution.arm(1000).ok).toBe(true);
					expect(execution.paired(executionToken)).not.toBeNull();
				} else execution.revoke("revoked-on-terminal");
				const getRecord = await fetch(`${r ? recorded.baseUrl : recorded.origin}/api/v0/snapshot`);
				expect(getRecord.ok).toBe(r);
				const getLive = await post("/read/lifecycle", { row: view.rows[0] }, l ? view.credential : undefined);
				expect(getLive.ok).toBe(l);
				if (l) expect(await getLive.json()).toEqual({ source: "synthetic", lifecycle: "idle" });
				expect(execution.authorize(executionToken, "prompt") !== null).toBe(e);
				expect(execution.authorize(view.credential, "prompt")).toBeNull();
				for (const simulated of [time, alpha.time, beta.time]) simulated.advance(3_100);
			}
	expect(alpha.producer.reads).toBe(4);
	expect(beta.producer.reads).toBe(0);
	for (const route of [
		"/api/v0/snapshot",
		"/api/v0/attachments",
		"/workbench/prompt",
		"/read/lifecycle?token=ignored",
	])
		expect((await post(route, { row: view.rows[0] }, view.credential)).status).toBe(404);
	expect((await post("/read/lifecycle", { row: view.rows[0] }, executionToken)).status).toBe(404);
	expect(
		(await post("/read/lifecycle", { row: view.rows[0] }, new URL(recorded.baseUrl).pathname.slice(1))).status,
	).toBe(404);
	expect(
		(
			await post("/read/lifecycle", { row: view.rows[0] }, undefined, live.origin, {
				Cookie: `session=${view.credential}`,
			})
		).status,
	).toBe(404);
	expect((await post("/read/lifecycle", { row: other.id }, view.credential)).status).toBe(404);
	expect((await post("/read/lifecycle", { row: randomBytes(32).toString("base64url") }, view.credential)).status).toBe(
		404,
	);
	const fresh = await authorizeView(OBSERVATION_MAX_MS);
	expect(fresh.rows[0]).not.toBe(view.rows[0]);
	expect((await post("/read/lifecycle", { row: view.rows[0] }, fresh.credential)).status).toBe(404);
	expect((await post("/view/close", {}, view.credential)).status).toBe(200);
	expect(book.active(offer.id)).not.toBeNull();
	expect((await post("/read/lifecycle", { row: view.rows[0] }, view.credential)).status).toBe(404);
	expect((await post("/read/lifecycle", { row: fresh.rows[0] }, fresh.credential)).status).toBe(200);
	book.revoke(offer.id);
	expect((await post("/read/lifecycle", { row: fresh.rows[0] }, fresh.credential)).status).toBe(404);
	expect(book.active(other.id)).not.toBeNull();
	expect(execution.authorize(executionToken, "prompt")).not.toBeNull();
	expect((await fetch(`${recorded.baseUrl}/api/v0/snapshot`)).ok).toBe(true);
	expect(alpha.producer.reads).toBe(5);
	expect(beta.producer.reads).toBe(0);
	const betaView = await authorizeView(undefined, other.id);
	expect((await post("/read/lifecycle", { row: betaView.rows[0] }, fresh.credential)).status).toBe(404);
	expect(beta.producer.reads).toBe(0);
	await recorded.close();
	expect(execution.authorize(executionToken, "prompt")).not.toBeNull();
	expect((await post("/read/lifecycle", { row: betaView.rows[0] }, betaView.credential)).status).toBe(200);
	live.presentations.revokeCode(prompts.at(-1)!.code);
	expect((await post("/read/lifecycle", { row: betaView.rows[0] }, betaView.credential)).status).toBe(404);
	expect(book.active(other.id)).not.toBeNull();
});

it("does not recover presentation or fixture admission after a host process restart on the same enrolled store", async () => {
	const fixture = await projectFixture();
	const start = async (mode: string) => {
		const child = fork(
			fileURLToPath(new URL("./fixtures/observation-host-child.ts", import.meta.url)),
			[fixture.root, fixture.projectId, fixture.checkout, mode],
			{ execArgv: [] },
		);
		const ended = once(child, "exit");
		const close = async () => {
			if (child.connected) child.disconnect();
			return ended;
		};
		cleanup.push(async () => {
			await close();
		});
		const ready = await Promise.race([once(child, "message"), ended.then(() => [])]);
		const origin = (ready[0] as { origin?: string } | undefined)?.origin;
		if (origin === undefined) throw new Error("observation host child did not start");
		return { child, close, origin };
	};
	const post = (origin: string, path: string, input: object, credential?: string) =>
		fetch(`${origin}${path}`, {
			method: "POST",
			body: JSON.stringify(input),
			headers: {
				Origin: origin,
				"Content-Type": "application/json",
				...(credential ? { Authorization: `Bearer ${credential}` } : {}),
			},
		});
	const first = await start("admitted");
	const secret = randomBytes(32).toString("base64url");
	const commitment = createHash("sha256").update(secret).digest("hex");
	const notice = once(first.child, "message");
	const request = await post(first.origin, "/auth/challenge", { commitment });
	expect(request.status).toBe(200);
	const { code } = (await request.json()) as { code: string };
	expect((await notice)[0]).toMatchObject({ code });
	const approved = once(first.child, "message");
	first.child.send(code);
	expect((await approved)[0]).toMatchObject({ approved: true });
	const result = await post(first.origin, "/auth/exchange", { code, secret });
	const grant = (await result.json()) as { credential: string; rows: string[] };
	expect((await post(first.origin, "/read/lifecycle", { row: grant.rows[0] }, grant.credential)).status).toBe(200);
	expect(await first.close()).toEqual([0, null]);
	const restarted = await start("empty");
	expect((await post(restarted.origin, "/read/lifecycle", { row: grant.rows[0] }, grant.credential)).status).toBe(404);
	expect((await post(restarted.origin, "/auth/challenge", { commitment })).status).toBe(404);
}, 12_000);

it.each([true, false])(
	"composes Studio and its optional observation listener (eligible=%s)",
	async (eligible) => {
		const fixture = await projectFixture();
		const root = eligible ? fixture.root : join(fixture.dir, "unmounted");
		if (!eligible) {
			mkdirSync(root);
			initEndoEventStoreV0(root);
		}
		const child = spawn(
			process.execPath,
			[
				...(process.env.ENDO_OBSERVATION_CLI === undefined ? [] : ["--no-experimental-strip-types"]),
				process.env.ENDO_OBSERVATION_CLI ?? "cli/index.ts",
				"studio",
				"--root",
				root,
				"--project",
				fixture.projectId,
				"--join",
				join(fixture.dir, "join"),
			],
			{
				env: {
					...process.env,
					HOME: fixture.dir,
					XDG_DATA_HOME: join(fixture.dir, "data"),
					XDG_CONFIG_HOME: join(fixture.dir, "config"),
				},
				stdio: ["ignore", "pipe", "pipe"],
			},
		);
		const closed = new Promise<{ code: number | null; signal: string | null }>((resolve) => {
			child.once("close", (code, signal) => resolve({ code, signal }));
		});
		cleanup.push(async () => {
			if (child.exitCode === null && child.signalCode === null) child.kill("SIGTERM");
			await closed;
		});
		const stderr: string[] = [];
		child.stderr.setEncoding("utf8").on("data", (chunk) => stderr.push(chunk));
		const lines = createInterface({ input: child.stdout });
		const line = await Promise.race([
			new Promise<string>((resolve) => lines.once("line", resolve)),
			closed.then(() => ""),
		]);
		const studio = /http:\/\/127\.0\.0\.1:[0-9]+\/[A-Za-z0-9_-]+/.exec(line)?.[0];
		if (studio === undefined) throw new Error(`Studio did not start: ${stderr.join("")}`);
		expect((await fetch(`${studio}/api/v0/snapshot`)).status).toBe(200);
		const observation = /independent Coordinator observation .*: (http:\/\/127\.0\.0\.1:[0-9]+)\//.exec(
			stderr.join(""),
		)?.[1];
		if (eligible) {
			expect(observation).toBeDefined();
			const shell = await fetch(`${observation}/`);
			expect(shell.status).toBe(200);
			expect(shell.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
			expect(shell.headers.get("referrer-policy")).toBe("no-referrer");
			expect((await fetch(`${observation}/api/v0/snapshot`)).status).toBe(404);
		} else {
			expect(observation).toBeUndefined();
			expect(stderr.join("")).toContain("observation unavailable");
			expect(existsSync(join(root, ENDO_STORE_IDENTITY_NAME_V0))).toBe(false);
		}
		child.kill("SIGTERM");
		expect(await closed).toEqual({ code: 0, signal: null });
	},
	12_000,
);

it("closes a mount that finishes after an early startup timeout", async () => {
	const fixture = await projectFixture();
	const close = vi.spyOn(ObservationMountV0.prototype, "close");
	const timeout = globalThis.setTimeout;
	const timer = vi
		.spyOn(globalThis, "setTimeout")
		.mockImplementationOnce(((callback: () => void) => timeout(callback, 0)) as typeof setTimeout);
	try {
		expect(await ObservationMountV0.open(fixture.root, fixture.projectId)).toBeNull();
		await vi.waitFor(() => expect(close).toHaveBeenCalledOnce(), { timeout: 2500 });
	} finally {
		timer.mockRestore();
		close.mockRestore();
	}
});

it("paces failed verification and gives each ready admission one turn", async () => {
	const fixture = await projectFixture();
	const { book, mount } = await host(fixture);
	const ids: string[] = [];
	for (let i = 0; i < 16; i++) {
		const { producer: source } = await producer(fixture.root, fixture.checkout, fixture.projectId);
		const offer = (await book.request(source))!;
		await activate(book, source, offer);
		ids.push(offer.id);
	}
	const verify = vi.spyOn(mount, "verify");
	let checks = 0;
	const read = (id: string) =>
		book.read(
			id,
			() => id !== ids[0] || ++checks === 1,
			() => {},
		);
	expect(await Promise.all(ids.map(read))).toEqual([false, ...Array(15).fill(true)]);
	expect(await read(ids[0]!)).toBe(false);
	expect(verify).toHaveBeenCalledTimes(31);
	verify.mockRestore();
});

it("fences an independent broker's delayed sample across revoke, readmission and runtime rotation", async () => {
	const { startEndoLiveAttachmentIpcV0 } = await import("../cockpit-http/live-attachment-ipc.ts");
	const { EndoLiveAttachmentRegistryV0 } = await import("../cockpit-http/live-attachments.ts");
	const { hostLinks } = await import("../runtime/observation/host.ts");
	const fixture = await projectFixture();
	const { book } = await host(fixture);
	const directory = join(fixture.dir, "join");
	const service = await startEndoLiveAttachmentIpcV0({
		directory,
		root: fixture.root,
		keyFingerprint: "a".repeat(32),
		registry: new EndoLiveAttachmentRegistryV0(),
	});
	cleanup.push(() => service.close());
	const ids: string[] = [];
	await service.observe(
		book.incarnation,
		hostLinks(book, fixture.projectId, (line) => {
			const match = /admitted ([a-f0-9-]{36})/.exec(line);
			if (match) ids.push(match[1]!);
		}).accept,
	);
	const child = fork(
		fileURLToPath(new URL("./fixtures/observation-broker-child.ts", import.meta.url)),
		[directory, fixture.root, fixture.checkout, fixture.projectId],
		{ execArgv: [] },
	);
	const events: string[] = [];
	child.on("message", (m) => events.push(String(m)));
	cleanup.push(async () => {
		if (child.exitCode === null && child.signalCode === null) {
			const done = once(child, "exit");
			child.kill();
			await done;
		}
	});
	const wait = (fn: () => boolean) => vi.waitFor(() => expect(fn()).toBe(true), { timeout: 4000, interval: 10 });
	await wait(() => events.includes("ready"));
	child.send("push");
	await wait(() => ids.length === 1);
	const delivered = vi.fn();
	const pending = book.read(ids[0]!, () => true, delivered);
	await wait(() => events.includes("captured"));
	book.revoke(ids[0]!);
	child.send("release");
	expect(await pending).toBe(false);
	await wait(() => events.includes("retired"));
	child.send("push");
	await wait(() => ids.length === 2);
	expect(ids[0]).not.toBe(ids[1]);
	child.send("release");
	child.send("rotate");
	await wait(() => book.active(ids[1]!) === null);
	expect(events).not.toContain("detached");
	expect(delivered).not.toHaveBeenCalled();
	child.send("close");
	await once(child, "exit");
}, 15000);
