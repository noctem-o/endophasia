// COORDINATOR-ASSIGNMENT-002 (E1): the companion coordination projection read by the sandboxed status worker. coordination.json is
// descriptor-pinned like the other files; a store without one reads as absent; an unreadable one is reported and the status still reads;
// Git and protected runs are not reachable in the sandbox, so candidates read `unavailable` and nothing is satisfied on identity.
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
	COORDINATOR_ENV_V0,
	coordinatorBwrapV0,
	projectStatusCommandV0,
	readCoordinatorBriefStatusV0,
} from "../adapters/coordinator/status.ts";
import { validateEndoCoordinatorCoordinationV0 } from "../protocol/coordinator-coordination.ts";
import { validateEndoCoordinatorStatusV0, validateEndoCoordinatorStatusV1 } from "../protocol/coordinator-status.ts";
import { readEndoCoordinatorCoordinationV0 } from "../storage/coordinator-coordination.ts";
import { DevelopCoordinationStoreV0 } from "../storage/develop-coordination.ts";
import { DevelopTasksStoreV0 } from "../storage/develop-tasks.ts";
import { attachEndoEventStoreWriterV0, migrateEndoEventStoreV0 } from "../storage/store-format-write.ts";
import { createBriefFixtureV0, fixtureManifestV0 } from "./coordinator-brief-fixtures.ts";
import { concurrentEvent } from "./helpers/concurrent-event-fixture.ts";

const dirs: string[] = [];
afterEach(() => {
	for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const scratch = () => {
	const dir = mkdtempSync(join(tmpdir(), "endo-coord-coordination-"));
	dirs.push(dir);
	return dir;
};

const activityAt = "2026-11-28T01:01:00Z";
const attachmentLog = (root: string, id: string) => join(root, "events", "attachments", id, "events.log");

function activityFixture() {
	const dir = scratch();
	const f = createBriefFixtureV0(dir, "recent-session");
	migrateEndoEventStoreV0(f.root, true);
	const coordination = new DevelopCoordinationStoreV0(f.root);
	const tasks = new DevelopTasksStoreV0(f.root);
	for (const [index, id, session] of [
		[0, "pi.one", "pi.one"],
		[1, "pi.two", "pi.two"],
		[2, "pi.one", "unrecorded"],
	] as const) {
		const task = tasks.createTask(f.projectId, { title: `Activity ${session}` });
		if (!task.ok) throw new Error(task.code);
		const assignment = coordination.createAssignment({
			expectedTaskRevision: task.value.revision,
			expectedFileRevision: index * 2,
			projectId: f.projectId,
			taskId: task.value.id,
			participant: { participantId: `pi-builder-${index}`, role: "builder", intendedHarnessFamily: "pi" },
			workspace: {
				worktreePath: f.repo,
				registration: "project-path",
				accessIntent: "read-only-intended",
				pathHints: [],
				allowSharedWorktree: false,
			},
			targetCandidate: null,
		});
		if (!assignment.ok) throw new Error(assignment.code);
		const a = assignment.value;
		const bound = coordination.associateSession(a.assignmentId, a.revision, {
			source: "pi-live",
			sessionKey: `pi-live:launch:${session}`,
			attachmentId: id,
			instanceId: "instance-1",
			runtimeFingerprintId: null,
		});
		if (!bound.ok) throw new Error(bound.code);
	}
	const ingest = (id: string, payload: ReturnType<typeof concurrentEvent>["payload"]) => {
		const writer = attachEndoEventStoreWriterV0(f.root, id);
		try {
			writer.store.ingest({
				...concurrentEvent(id),
				at: activityAt,
				coordinates: { sessionId: `endo.session.pi.${id}` },
				payload,
			});
		} finally {
			writer.close();
		}
	};
	ingest("pi.one", { instance: "instance-1" });
	return { ...f, dir, ingest };
}

function assignedSession(projection: ReturnType<typeof validateEndoCoordinatorCoordinationV0>, name: string) {
	return projection.projects[0]?.assignments.find(({ session }) => session?.sessionKey === `pi-live:launch:${name}`)
		?.session;
}

it("does not lose assignment activity when an unrelated stream records a null payload", async () => {
	const f = activityFixture();
	f.ingest("pi.three", null);
	const coordination = await readEndoCoordinatorCoordinationV0({ root: f.root, projects: [f.projectId] });
	expect(assignedSession(coordination, "pi.one")).toMatchObject({
		lastRecordedAtMs: Date.parse(activityAt),
		instanceStatus: "recorded-match",
	});
});

const sandboxAvailable = (() => {
	try {
		return (
			process.platform === "linux" &&
			spawnSync("/usr/bin/bwrap", coordinatorBwrapV0([], ["-e", ""]), { env: COORDINATOR_ENV_V0 }).status === 0
		);
	} catch {
		return false;
	}
})();

describe.skipIf(!sandboxAvailable)("the coordination projection in bubblewrap", () => {
	it.each(["attachment", "legacy", "discarded"] as const)(
		"retains labeled local activity for a %s pin finding",
		async (rejected) => {
			const f = activityFixture();
			const canary = join(f.dir, "unmounted-canary");
			writeFileSync(canary, "unmounted synthetic fixture data");
			const legacy = join(f.root, "events", "events.log");
			const sibling = attachmentLog(f.root, "pi.two");
			const unsafe = rejected === "legacy" ? legacy : join(`${sibling}.commit`, "watermark");
			if (rejected !== "legacy") f.ingest("pi.two", { instance: "instance-1" });
			const discarded = join(sibling, "..", "events.log.discarded-fixture");
			if (rejected === "discarded") writeFileSync(discarded, "unmounted synthetic fixture data");
			else {
				rmSync(unsafe);
				symlinkSync(canary, unsafe);
			}
			const before = fixtureManifestV0(f.dir);
			const pinned = await projectStatusCommandV0(f.root, f.projectId);
			if (!pinned.ok) throw new Error(pinned.reason);
			try {
				expect(pinned.mounts).toContain(attachmentLog(f.root, "pi.one"));
				expect(pinned.mounts).not.toContain(rejected === "discarded" ? discarded : unsafe);
				expect(pinned.mounts).not.toContain(canary);
				if (rejected === "attachment") expect(pinned.mounts).not.toContain(sibling);
				const summary = spawnSync(pinned.command.file, [...pinned.command.args, "--v1"], {
					env: pinned.command.env,
					stdio: ["ignore", "pipe", "pipe", ...pinned.fds],
					encoding: "utf8",
				});
				expect(summary.status, summary.stderr).toBe(0);
				expect(summary.stdout).not.toContain("unmounted synthetic fixture data");
				const output = JSON.parse(summary.stdout);
				const status = validateEndoCoordinatorStatusV1(output.coordinatorStatus);
				const coordination = validateEndoCoordinatorCoordinationV0(output.coordinatorCoordination);
				expect(assignedSession(coordination, "pi.one")).toMatchObject({
					localActivity: { stream: "attachment:pi.one", lastObservedAtMs: Date.parse(activityAt) },
					lastRecordedAtMs: null,
					instanceStatus: "unverified",
					livenessState: "unsupported-observation",
					liveness: "unknown",
					terminationConfirmed: false,
				});
				const contradictory = structuredClone(coordination);
				const local = assignedSession(contradictory, "pi.one")!;
				local.instanceStatus = "recorded-match";
				expect(() => validateEndoCoordinatorCoordinationV0(contradictory)).toThrow(
					"session.localActivity cannot support a global session claim",
				);
				for (const id of ["pi.two", "unrecorded"]) {
					expect(assignedSession(coordination, id)).toMatchObject({
						lastRecordedAtMs: null,
						instanceStatus: "unverified",
						livenessState: "unsupported-observation",
					});
					expect(assignedSession(coordination, id)).not.toHaveProperty("localActivity");
				}
				expect(status.sources.events).toMatchObject({
					state: "unavailable",
					discoveryComplete: false,
					count: { kind: "unavailable", reason: "insufficient-coverage" },
					coverage: { verification: "local" },
				});
				expect(status.sessions).toEqual([]);
				expect(status.eventStreams).toContainEqual(
					expect.objectContaining({
						key: "attachment:pi.one",
						localCompleteness: "complete",
						verification: "local",
					}),
				);
				if (rejected === "legacy")
					expect(status.eventStreams).toContainEqual(
						expect.objectContaining({
							key: "legacy",
							localCompleteness: "unopenable",
							findings: expect.arrayContaining([{ code: "legacy-log-unavailable" }]),
						}),
					);
				else
					expect(status.eventStreams).toContainEqual(
						expect.objectContaining({
							key: "attachment:pi.two",
							localCompleteness: rejected === "attachment" ? "unopenable" : "incomplete-uncertain",
						}),
					);
				expect(fixtureManifestV0(f.dir)).toBe(before);
			} finally {
				pinned.close();
			}
		},
	);

	it("does not return stream-local activity when the format barrier is broken", async () => {
		const f = activityFixture();
		rmSync(join(f.root, "events", "session-attachment.lock"));
		const result = await readCoordinatorBriefStatusV0(f.root, f.projectId);
		if (!result.ok) throw new Error(result.reason);
		expect(result.view.sources.events.state).toBe("unavailable");
		expect(assignedSession(result.coordination, "pi.one")).toMatchObject({
			lastRecordedAtMs: null,
			instanceStatus: "unverified",
		});
		expect(assignedSession(result.coordination, "pi.one")).not.toHaveProperty("localActivity");
	});

	it("verifies a mixed store in the sandbox using only pinned logs and commitments", async () => {
		const f = createBriefFixtureV0(scratch(), "healthy");
		migrateEndoEventStoreV0(f.root, true);
		const writer = attachEndoEventStoreWriterV0(f.root, "pi.one");
		try {
			writer.store.ingest(concurrentEvent("pi.one"));
		} finally {
			writer.close();
		}
		const pinned = await projectStatusCommandV0(f.root, f.projectId);
		if (!pinned.ok) throw new Error(pinned.reason);
		try {
			expect(pinned.mounts).toEqual(
				expect.arrayContaining([
					join(f.root, "events", "session-attachment.lock"),
					join(f.root, "events", "attachments", "FORMAT"),
					join(f.root, "events", "attachments", "pi.one", "events.log"),
					join(f.root, "events", "attachments", "pi.one", "events.log.commit", "watermark"),
					join(f.root, "events", "attachment-commitments", "FORMAT"),
					join(f.root, "events", "attachment-commitments", "pi.one"),
				]),
			);
			const summary = spawnSync(pinned.command.file, pinned.command.args, {
				env: pinned.command.env,
				stdio: ["ignore", "pipe", "pipe", ...pinned.fds],
				encoding: "utf8",
			});
			expect(summary.status, summary.stderr).toBe(0);
			const status = validateEndoCoordinatorStatusV0(JSON.parse(summary.stdout).coordinatorStatus);
			expect(status.sources.events).toMatchObject({ state: "ready", detail: "3 event(s)" });
		} finally {
			pinned.close();
		}
	});

	it("a pre-E1 store reads as absent, and the model view is what it was", async () => {
		const dir = scratch();
		const f = createBriefFixtureV0(dir, "healthy");
		const before = fixtureManifestV0(dir);
		const status = await readCoordinatorBriefStatusV0(f.root, f.projectId);
		if (!status.ok) throw new Error(status.reason);
		expect(status.coordination.source).toEqual({ state: "absent", reason: null, revision: null });
		expect(status.coordination.scope.requested).toEqual([f.projectId]);
		expect(JSON.stringify(status.view)).not.toMatch(/coordination|assignment/);
		expect(fixtureManifestV0(dir)).toEqual(before);
	});

	it("reads assignments, dependencies and candidates without writing, and says what it could not verify", async () => {
		const dir = scratch();
		const f = createBriefFixtureV0(dir, "healthy");
		const tasks = new DevelopTasksStoreV0(f.root);
		const read = tasks.read();
		if (!read.ok) throw new Error(read.reason);
		const project = read.file.projects.find((p) => p.id === f.projectId);
		const prerequisite = read.file.tasks.find((t) => t.projectId === f.projectId);
		if (project === undefined || prerequisite === undefined) throw new Error("fixture");
		const made = tasks.createTask(f.projectId, { title: "follow-up" });
		if (!made.ok) throw new Error(made.code);
		const store = new DevelopCoordinationStoreV0(f.root);
		const assignment = store.createAssignment({
			expectedTaskRevision: prerequisite.revision,
			expectedFileRevision: 0,
			projectId: f.projectId,
			taskId: prerequisite.id,
			participant: { participantId: "codex-builder", role: "builder", intendedHarnessFamily: "codex" },
			workspace: {
				worktreePath: project.path,
				registration: "project-path",
				accessIntent: "read-write-intended",
				pathHints: [],
				allowSharedWorktree: false,
			},
			targetCandidate: null,
		});
		expect(assignment.ok).toBe(true);
		expect(
			store.declareCandidate({
				expectedFileRevision: 1,
				projectId: f.projectId,
				taskId: prerequisite.id,
				candidate: {
					kind: "git-commit",
					commonDir: join(project.path, ".git"),
					worktreePath: project.path,
					commitSha: "1".repeat(40),
					treeSha: "e".repeat(40),
					attemptId: null,
				},
			}).ok,
		).toBe(true);
		expect(
			store.addDependency({
				expectedFileRevision: 2,
				projectId: f.projectId,
				dependentTaskId: made.value.id,
				prerequisiteTaskId: prerequisite.id,
				condition: "candidate-has-passing-receipt",
			}).ok,
		).toBe(true);
		const before = fixtureManifestV0(dir);
		const status = await readCoordinatorBriefStatusV0(f.root, f.projectId);
		if (!status.ok) throw new Error(status.reason);
		const c = status.coordination;
		expect(c.source).toEqual({ state: "ready", reason: null, revision: 3 });
		expect(c.gaps).toEqual(expect.arrayContaining(["git-unavailable", "protected-runs-unavailable"]));
		expect(c.authority).toMatchObject({ readinessIsPermission: false, assignmentIsAuthorization: false });
		const p = c.projects[0];
		expect(p?.assignments.map((a) => a.participantId)).toEqual(["codex-builder"]);
		expect(p?.tasks.find((t) => t.taskId === prerequisite.id)?.candidates[0]?.identity).toBe("unavailable");
		expect(p?.dependencies[0]?.satisfaction).not.toBe("satisfied");
		expect(JSON.stringify(status.view)).not.toMatch(/coordination|assignment|codex-builder/);
		expect(fixtureManifestV0(dir)).toEqual(before);
	});

	it("a symlink is never mounted and cannot suppress the model status", async () => {
		const f = createBriefFixtureV0(scratch(), "healthy");
		symlinkSync("tasks.json", join(f.root, "develop", "coordination.json"));
		const result = await readCoordinatorBriefStatusV0(f.root, f.projectId);
		if (!result.ok) throw new Error(result.reason);
		expect(result.view.projects).toHaveLength(1);
		expect(result.coordination.source).toMatchObject({ state: "unreadable", reason: "unsafe-path" });
	});
	it("an unreadable coordination file is reported and the status still reads", async () => {
		const dir = scratch();
		const f = createBriefFixtureV0(dir, "healthy");
		writeFileSync(join(f.root, "develop", "coordination.json"), "{");
		const status = await readCoordinatorBriefStatusV0(f.root, f.projectId);
		if (!status.ok) throw new Error(status.reason);
		expect(status.coordination.source).toMatchObject({ state: "unreadable", reason: "malformed" });
		expect(status.coordination.gaps).toContain("coordination-unreadable");
		expect(status.view.projects).toHaveLength(1);
	});
});
