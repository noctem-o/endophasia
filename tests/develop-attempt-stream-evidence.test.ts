import { createHash } from "node:crypto";
import { appendFileSync, mkdtempSync, rmSync, truncateSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { readDevelopEvidenceBridgeV0 } from "../adapters/develop/evidence-bridge.ts";
import { readEndoLocalTurnLedgerV0 } from "../adapters/develop/scheduler-tick.ts";
import { endoDevelopServiceV0 } from "../cli/develop-service.ts";
import {
	type EndoDevelopAttemptAuthorizationV0,
	validateEndoDevelopAttemptAuthorizationV0,
} from "../protocol/develop-attempt-execution.ts";
import { renderEndoDevelopBriefV0 } from "../protocol/develop-attempts.ts";
import type { EndoEventV0 } from "../protocol/event.ts";
import { canonicalEndoJsonV0 } from "../runtime/contracts/canonical-json.ts";
import { endoUnattributedSendsLineV0 } from "../runtime/contracts/develop-attempt-evidence.ts";
import {
	endoAttemptExecutionFindingV0,
	endoAttemptExecutionViewV0,
	endoBriefSha256V0,
} from "../runtime/contracts/develop-attempt-execution.ts";
import { DevelopAttemptsServiceV0 } from "../runtime/contracts/develop-attempts.ts";
import { DevelopAttemptsStoreV0 } from "../storage/develop-attempts.ts";
import { DevelopTasksStoreV0 } from "../storage/develop-tasks.ts";
import { endoRouteAttemptEvidenceV0, readEndoEventStoreV0 } from "../storage/event-store-read.ts";
import { endoEventStreamPathV0 } from "../storage/event-stream-path.ts";
import { endoFrameBytesV0 } from "../storage/log.ts";
import { endoStoreFormatPathsV0 } from "../storage/store-format.ts";
import {
	attachEndoEventStoreWriterV0,
	initEndoEventStoreV0,
	migrateEndoEventStoreV0,
} from "../storage/store-format-write.ts";
import { openTestLegacyStoreV0 } from "./helpers/legacy-store.ts";

const roots: string[] = [];
const SESSION = "endo.session.pi.shared";
const MESSAGE = {
	digest: { algorithm: "hmac-sha256" as const, keyId: "endo.key.test", value: "a".repeat(64) },
	bytes: 100,
};
let sequence = 0;

function scratch(): string {
	const root = mkdtempSync(join(tmpdir(), "endo-attempt-stream-evidence-"));
	roots.push(root);
	initEndoEventStoreV0(root);
	return root;
}

function mixedStore(events: readonly EndoEventV0[]): string {
	const root = mkdtempSync(join(tmpdir(), "endo-attempt-stream-mixed-"));
	roots.push(root);
	const legacy = openTestLegacyStoreV0(root);
	try {
		for (const event of events) legacy.ingest(event);
	} finally {
		legacy.close();
	}
	migrateEndoEventStoreV0(root, true);
	return root;
}

function add(root: string, attachment: string, events: readonly EndoEventV0[]): void {
	const writer = attachEndoEventStoreWriterV0(root, attachment);
	try {
		for (const event of events) writer.store.ingest(event);
	} finally {
		writer.close();
	}
}

function event(
	tag: string,
	kind: string,
	payload: Record<string, unknown>,
	derivedFrom: string[] = [],
	attachment = "pi.one",
): EndoEventV0 {
	return {
		schemaVersion: "endo.event.v0",
		id: `endo.event.${tag}`,
		kind,
		source: "runtime-fact",
		sequence: ++sequence,
		at: "2026-11-28T01:00:00Z",
		coordinates: { sessionId: SESSION },
		producer: `pi-rpc-adapter:${attachment}`,
		derivedFrom,
		payload: payload as never,
	};
}

function chain(attachment: string, tag: string, attemptId: string, brief = "brief") {
	const content = {
		session: SESSION,
		attachment,
		message: MESSAGE,
		origin: "operator-workbench",
		proposedAt: "2026-11-28T01:00:00.000Z",
	};
	const proposalDigest = createHash("sha256")
		.update(canonicalEndoJsonV0(content as never))
		.digest("hex");
	const proposalId = `endo.evidence.workbench-prompt-${proposalDigest.slice(0, 32)}`;
	const id = (name: string) => `endo.event.${tag}.${name}`;
	const events = [
		event(`${tag}.start`, "lifecycle.session-started", { instance: `instance-${tag}` }, [], attachment),
		event(
			`${tag}.proposal`,
			"workbench.prompt-proposed",
			{ schemaVersion: "endo.workbench.v0", proposalId, proposalDigest, ...content },
			[],
			attachment,
		),
		event(
			`${tag}.authorization`,
			"workbench.prompt-authorized",
			{
				schemaVersion: "endo.workbench.v0",
				proposalId,
				proposalDigest,
				decision: "allow",
				confirmation: "terminal",
				decidedAt: "2026-11-28T01:00:01.000Z",
			},
			[id("proposal")],
			attachment,
		),
		event(`${tag}.dispatch`, "workbench.prompt-dispatched", { proposalId }, [id("authorization")], attachment),
		event(`${tag}.run`, "lifecycle.run-started", { instance: `instance-${tag}` }, [], attachment),
		event(
			`${tag}.accepted`,
			"workbench.prompt-accepted",
			{ proposalId, disposition: "started" },
			[id("dispatch")],
			attachment,
		),
		event(`${tag}.end`, "lifecycle.run-completed", { turns: 1 }, [], attachment),
	];
	const authorization = validateEndoDevelopAttemptAuthorizationV0({
		schemaVersion: "endo.develop-attempt-authorization.v0",
		attemptId,
		recordedAtMs: 1_800_000_000_000,
		briefSha256: endoBriefSha256V0(brief),
		taskRevision: 0,
		harness: "pi",
		session: SESSION,
		attachment,
		launchId: "0123456789abcdef",
		proposalId,
		proposalDigest,
		authorizationEventId: id("authorization"),
		message: MESSAGE,
		approvedBy: "operator",
		via: "workbench-terminal",
	});
	return { events, authorization };
}

function prepare(root: string, objective: string) {
	const tasks = new DevelopTasksStoreV0(root);
	const existing = tasks.read();
	let project = existing.ok ? existing.file.projects.find((candidate) => candidate.name === "demo") : undefined;
	if (project === undefined) {
		const registered = tasks.registerProject({ name: "demo", path: root, observedGitRoot: null });
		if (!registered.ok) throw new Error("project setup failed");
		project = registered.value;
	}
	const task = tasks.createTask(project.id, { title: objective }, { select: true });
	if (!task.ok) throw new Error("task setup failed");
	const attempts = new DevelopAttemptsStoreV0(root);
	const service = new DevelopAttemptsServiceV0(tasks, attempts, {
		sessionLog: () => readEndoEventStoreV0(root),
	});
	const attempt = service.prepare(project.id, task.value.id, { objective });
	if (!attempt.ok) throw new Error("attempt setup failed");
	return { tasks, attempts, service, project, task: task.value, attempt: attempt.value };
}

function writeAuthorization(attempts: DevelopAttemptsStoreV0, authorization: EndoDevelopAttemptAuthorizationV0): void {
	if (attempts.write(authorization.attemptId, "authorized", authorization) !== "created")
		throw new Error("authorization setup failed");
}

afterEach(() => {
	for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("routed attempt execution", () => {
	it("keeps execution unavailable when another attachment supplies a matching process and run", async () => {
		const root = scratch();
		const prepared = prepare(root, "workspace attempt");
		const own = chain("pi.one", "own", prepared.attempt.id, renderEndoDevelopBriefV0(prepared.attempt));
		add(root, "pi.one", own.events.slice(0, 4));
		add(root, "pi.two", [
			event("foreign.start", "lifecycle.run-started", { instance: "instance-own" }, [], "pi.two"),
			event("foreign.end", "lifecycle.run-completed", { turns: 1 }, [], "pi.two"),
		]);
		const read = readEndoEventStoreV0(root);
		expect(read.evidence && read.coverage.verification).toBe("global");
		const route = endoRouteAttemptEvidenceV0(read, own.authorization.attachment);
		expect(route.ok && route.streams.map(({ standing }) => standing.key)).toEqual(["attachment:pi.one"]);
		expect(endoAttemptExecutionFindingV0(own.authorization, read)).toMatchObject({
			send: "evidence-unavailable",
			run: "not-observed",
		});
		const view = endoAttemptExecutionViewV0(own.authorization, read, "brief");
		expect(view.evidence).toBe("unavailable");

		const workspace = endoDevelopServiceV0(root);
		writeAuthorization(prepared.attempts, own.authorization);
		const scope = workspace.forLaunch(
			{ projectId: prepared.project.id, launchDirectory: root },
			{ launchId: "0123456789abcdef", attachment: "pi.one", session: null },
		);
		const attempts = await scope.attemptsView();
		expect(attempts?.attempts[0]?.execution).toMatchObject({
			send: "evidence-unavailable",
			run: "not-observed",
		});

		const bridge = await readDevelopEvidenceBridgeV0({ root, attemptId: prepared.attempt.id, cwd: root });
		expect(bridge.ok).toBe(true);
		if (bridge.ok) {
			expect(bridge.bridge.execution.dispatch).toMatchObject({
				send: "evidence-unavailable",
				logEvidence: "unavailable",
			});
			expect(bridge.bridge.execution.piReport).toMatchObject({ run: "not-observed", runSource: "unknown" });
			expect(bridge.bridge.transitions).toEqual(
				expect.arrayContaining([
					expect.objectContaining({ id: "authorization-to-dispatch", status: "unavailable" }),
					expect.objectContaining({ id: "dispatch-to-run", status: "unavailable" }),
				]),
			);
		}
	});

	it("preserves routed standing when an unrelated stream has an uncommitted tail", () => {
		const root = scratch();
		const own = chain("pi.one", "own", "endo.attempt.bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb");
		const other = chain("pi.two", "other", "endo.attempt.cccccccccccccccccccccccccccccccc");
		add(root, "pi.one", own.events);
		add(root, "pi.two", other.events);
		appendFileSync(
			endoEventStreamPathV0(root, { kind: "attachment", attachmentId: "pi.two" }),
			Buffer.from([1, 2, 3]),
		);
		const read = readEndoEventStoreV0(root);
		expect(
			read.evidence &&
				read.streams.find((stream) => stream.standing.key === "attachment:pi.two")?.standing.completeness,
		).toBe("torn-tail");
		const route = endoRouteAttemptEvidenceV0(read, own.authorization.attachment);
		expect(route.ok && route.streams.map(({ standing }) => standing.completeness)).toEqual(["complete"]);
		expect(endoAttemptExecutionViewV0(own.authorization, read, "brief").evidence).toBe("unavailable");
	});

	it("does not join a dispatch in legacy to a run in the attachment stream", () => {
		const own = chain("pi.one", "split", "endo.attempt.eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee");
		const root = mixedStore(own.events.slice(0, 4));
		add(root, "pi.one", own.events.slice(4));
		const read = readEndoEventStoreV0(root);
		const route = endoRouteAttemptEvidenceV0(read, own.authorization.attachment);
		expect(route.ok && route.streams.map(({ standing, evidenceLength }) => [standing.key, evidenceLength])).toEqual([
			["legacy", 4],
			["attachment:pi.one", 3],
		]);
		expect(read.evidence && read.findings).toEqual([]);
		const finding = endoAttemptExecutionFindingV0(own.authorization, read);
		expect(finding.send).toBe("evidence-unavailable");
		expect(finding.run).toBe("not-observed");
	});

	it("does not turn a malformed routed attachment into an empty log", () => {
		const own = chain("Pi/one", "own", "endo.attempt.dddddddddddddddddddddddddddddddd");
		const root = mixedStore(own.events);
		const read = readEndoEventStoreV0(root);
		expect(endoRouteAttemptEvidenceV0(read, own.authorization.attachment)).toEqual({
			ok: false,
			reason: "attachment-not-a-kind",
		});
		expect(endoAttemptExecutionFindingV0(own.authorization, read).send).toBe("evidence-unavailable");
	});

	it("refuses malformed bytes without treating the routed log as empty", () => {
		const root = scratch();
		const own = chain("pi.one", "malformed", "endo.attempt.dddddddddddddddddddddddddddddddd");
		add(root, "pi.one", own.events);
		appendFileSync(
			endoEventStreamPathV0(root, { kind: "attachment", attachmentId: "pi.one" }),
			endoFrameBytesV0(Buffer.from("{")),
		);
		const read = readEndoEventStoreV0(root);
		expect(endoAttemptExecutionFindingV0(own.authorization, read).send).toBe("evidence-unavailable");
	});

	it("quarantines both streams that contain conflicting bytes for one event id", () => {
		const root = scratch();
		const own = chain("pi.one", "own", "endo.attempt.dddddddddddddddddddddddddddddddd");
		add(root, "pi.one", own.events);
		add(root, "pi.two", [event("own.run", "lifecycle.run-started", { instance: "different" }, [], "pi.two")]);
		const read = readEndoEventStoreV0(root);
		expect(
			read.evidence &&
				read.streams.map(({ standing, evidenceLength }) => [standing.key, standing.completeness, evidenceLength]),
		).toEqual([
			["attachment:pi.one", "incomplete-uncertain", 0],
			["attachment:pi.two", "incomplete-uncertain", 0],
		]);
		expect(read.evidence && read.findings.filter(({ code }) => code === "duplicate-event-id-across-streams")).toEqual(
			[
				{
					code: "duplicate-event-id-across-streams",
					stream: "attachment:pi.one",
					other: "attachment:pi.two",
					eventId: "endo.event.own.run",
					conflict: true,
				},
				{
					code: "duplicate-event-id-across-streams",
					stream: "attachment:pi.two",
					other: "attachment:pi.one",
					eventId: "endo.event.own.run",
					conflict: true,
				},
			],
		);
		expect(endoAttemptExecutionFindingV0(own.authorization, read).send).toBe("evidence-unavailable");
	});
});

describe("D3 unattributed workbench sends", () => {
	it("reports exact counts only when every stream is complete, then a named lower bound", () => {
		const root = scratch();
		const damaged = prepare(root, "damaged authorization");
		const one = prepare(root, "accounted one");
		const two = prepare(root, "accounted two");
		const first = chain("pi.one", "first", one.attempt.id, renderEndoDevelopBriefV0(one.attempt));
		const second = chain("pi.two", "second", two.attempt.id, renderEndoDevelopBriefV0(two.attempt));
		writeAuthorization(one.attempts, first.authorization);
		writeAuthorization(two.attempts, second.authorization);
		writeFileSync(join(damaged.attempts.directory, `${damaged.attempt.id}.authorized.json`), "{not json\n");
		add(root, "pi.one", [
			...first.events,
			event("unattributed", "workbench.prompt-dispatched", {
				proposalId: "endo.evidence.workbench-prompt-ffffffffffffffffffffffffffffffff",
			}),
		]);
		add(root, "pi.two", second.events);

		const exact = damaged.service.get(damaged.attempt.id);
		expect(exact.ok).toBe(true);
		if (!exact.ok) return;
		expect(exact.value.unattributedWorkbenchSends).toBe(1);
		expect(exact.value.unattributedWorkbenchSendsByStream?.total).toMatchObject({ kind: "exact", count: 1 });
		expect(exact.value.unattributedWorkbenchSendsByStream?.perStream).toEqual([
			{ stream: "attachment:pi.one", count: { kind: "exact", count: 1, streams: ["attachment:pi.one"] } },
			{ stream: "attachment:pi.two", count: { kind: "exact", count: 0, streams: ["attachment:pi.two"] } },
		]);

		appendFileSync(endoEventStreamPathV0(root, { kind: "attachment", attachmentId: "pi.two" }), Buffer.from([9, 9]));
		const lower = damaged.service.get(damaged.attempt.id);
		expect(lower.ok).toBe(true);
		if (!lower.ok) return;
		expect(lower.value.unattributedWorkbenchSends).toBeNull();
		expect(lower.value.unattributedWorkbenchSendsByStream?.total).toMatchObject({
			kind: "atLeast",
			count: 1,
			uncertainStreams: ["attachment:pi.two"],
		});

		unlinkSync(endoStoreFormatPathsV0(root).lock);
		const unavailable = damaged.service.get(damaged.attempt.id);
		expect(unavailable.ok).toBe(true);
		if (!unavailable.ok) return;
		expect(unavailable.value.unattributedWorkbenchSends).toBeNull();
		expect(unavailable.value.unattributedWorkbenchSendsByStream?.total).toMatchObject({
			kind: "unavailable",
			reason: "barrier",
		});
		expect(endoUnattributedSendsLineV0(unavailable.value.unattributedWorkbenchSendsByStream!)).toContain(
			"unavailable",
		);
		expect(endoAttemptExecutionViewV0(first.authorization, readEndoEventStoreV0(root), "brief").evidence).toBe(
			"unavailable",
		);
		expect(readEndoLocalTurnLedgerV0({ root, nowMs: 1 })).toBeNull();
	});
});

describe("scheduler stream lower bound", () => {
	it("does not turn two physical copies of one turn record into two turns", () => {
		const root = scratch();
		const turn = { ...event("turn-copy", "agent.turn-started", {}), producer: "test.turn-source" };
		add(root, "pi.one", [turn]);
		add(root, "pi.two", [turn]);
		const read = readEndoEventStoreV0(root);
		expect(read.evidence && read.coverage.verification).toBe("global");
		expect(read.evidence && read.streams.map(({ evidenceLength }) => evidenceLength)).toEqual([1, 1]);
		expect(readEndoLocalTurnLedgerV0({ root, nowMs: 1 })).toBeNull();
	});

	it("sums readable streams and retains counts when another stream is incomplete", () => {
		const root = scratch();
		add(root, "pi.one", [
			event("turn-one", "agent.turn-started", {}, [], "pi.one"),
			event("turn-two", "agent.turn-started", {}, [], "pi.one"),
		]);
		add(root, "codex.one", [event("turn-codex", "codex.turn-started", {}, [], "codex.one")]);
		expect(readEndoLocalTurnLedgerV0({ root, nowMs: 1 })).toEqual(
			new Map(
				Object.entries({
					"pi-harness": 2,
					"codex-subscription": 1,
				}),
			),
		);
		appendFileSync(endoEventStreamPathV0(root, { kind: "attachment", attachmentId: "codex.one" }), Buffer.from([1]));
		expect(readEndoLocalTurnLedgerV0({ root, nowMs: 1 })).toEqual(
			new Map(
				Object.entries({
					"pi-harness": 2,
					"codex-subscription": 1,
				}),
			),
		);
		truncateSync(endoEventStreamPathV0(root, { kind: "attachment", attachmentId: "codex.one" }), 0);
		expect(readEndoLocalTurnLedgerV0({ root, nowMs: 1 })).toBeNull();
	});
});
