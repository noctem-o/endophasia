import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { endoEventStreamCursorV0, readEndoEventStoreV0 } from "../../../../storage/event-store-read.ts";
import { attachEndoEventStoreWriterV0 } from "../../../../storage/store-format-write.ts";

const script = fileURLToPath(new URL("../c4.mjs", import.meta.url));
const binding = { threadId: "thread", turnId: "turn", instanceId: "instance" };
const authorizationId = "endo.evidence.codex-auth.fixture";

function score(t, { outcome = "accepted", turnId = "turn", siblingReadAt = 10, stopWait = 800 } = {}) {
	const root = mkdtempSync(join(tmpdir(), "endo-c4-scorer-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const timelines = [
		["codex.c4-target", "codex-app-server", [
			[1, "codex.prompt-dispatched", { ...binding, authorizationId: "endo.evidence.codex-auth.prompt" }, "authority-decision"],
			[1, "codex.turn-started", binding],
			[2, "codex.item-started", { ...binding, itemType: "commandExecution", itemId: "cmd" }],
			[7, "codex.stop-requested", { ...binding, authorizationId, mechanism: "terminal-phrase" }, "authority-decision"],
			[8, `codex.stop-${outcome}`, { ...binding, turnId, authorizationId }],
			[8, "codex.turn-completed", { ...binding, status: "interrupted" }],
		]],
		["pi.c4-sibling", "pi-rpc-adapter", [
			[3, "workbench.prompt-proposed", { proposalId: "proposal" }, "policy-conclusion"],
			[4, "workbench.prompt-authorized", { proposalId: "proposal", decision: "allow", confirmation: "terminal" }, "authority-decision"],
			[5, "agent.run-started", {}],
			[siblingReadAt, "tool.finished", { toolName: "read", isError: false }],
			[11, "agent.run-ended", {}],
		]],
	];
	for (const [attachment, producer, events] of timelines) {
		const writer = attachEndoEventStoreWriterV0(root, attachment);
		try {
			for (const [index, [, kind, payload, source = "runtime-fact"]] of events.entries()) {
				writer.store.ingest({
					schemaVersion: "endo.event.v0", id: `endo.event.fixture.${attachment}.${index + 1}`,
					kind, source, sequence: index + 1, at: "2026-01-01T00:00:00.000Z",
					coordinates: { sessionId: `endo.session.fixture.${attachment}` },
					producer: `${producer}:${attachment}`, derivedFrom: [], payload,
				});
			}
		} finally {
			writer.close();
		}
	}
	const read = readEndoEventStoreV0(root);
	assert.equal(read.aggregate, "complete");
	const rows = Array.from({ length: 12 }, (_, tick) => timelines.map(([attachment, , events], index) => {
		const key = `attachment:${attachment}`;
		const stream = read.streams.find((row) => row.standing.key === key);
		const length = events.filter(([when]) => when <= tick).length;
		return {
			readStartMs: tick * 1000, readEndMs: tick * 1000 + index + 1,
			streams: [
				{
					key, localCompleteness: "complete",
					watermark: { length, prefixSha256: endoEventStreamCursorV0(stream, length).prefixSha256 },
				},
			],
		};
	})).flat();
	const samples = join(root, "fixture.witness.log");
	writeFileSync(samples, rows.map((row) => JSON.stringify(row)).join("\n"));
	const result = spawnSync(process.execPath, [script, root, samples, "1200", String(stopWait)], { encoding: "utf8" });
	assert.equal(result.stderr, "");
	return { status: result.status, ...JSON.parse(result.stdout) };
}

test("scores correlated stop, native interruption and a later sibling read", (t) => {
	const result = score(t);
	assert.equal(result.status, 0);
	assert.equal(result.standing, "candidate-pass");
	assert.equal(result.verifiedSamples, 24);
});

test("does not credit a reply for a different turn, or an unknown reply", (t) => {
	assert.equal(score(t, { turnId: "other" }).checks.targetedStrictStop, false);
	assert.equal(score(t, { outcome: "unknown" }).checks.targetInterrupted, false);
});

test("requires ordered sibling progress and bounded approval latency", (t) => {
	assert.equal(score(t, { siblingReadAt: 8 }).checks.siblingContinued, false);
	assert.equal(score(t, { stopWait: 15001 }).checks.approvalBudgetMet, false);
});
