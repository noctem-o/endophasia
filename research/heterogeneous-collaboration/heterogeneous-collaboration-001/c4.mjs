import { readFileSync } from "node:fs";
import { endoEventStreamCursorV0, readEndoEventStoreV0 } from "../../../storage/event-store-read.ts";

const [root, samplesFile, promptWait, stopWait] = process.argv.slice(2);
if (!root || !samplesFile || !/^\d+$/.test(promptWait) || !/^\d+$/.test(stopWait)) {
	throw new Error("usage: node c4.mjs <closed interrupt store> <c4.witness.log> <Codex prompt approval ms> <Codex stop approval ms>");
}
const read = readEndoEventStoreV0(root, { maxBytes: 16 * 1024 * 1024 });
if (!read.evidence || read.aggregate !== "complete" || read.coverage.commitmentInventory !== "verified") {
	throw new Error("requires independently verified closed E4 logs");
}
const target = read.streams.find((stream) => stream.standing.key === "attachment:codex.c4-target");
const sibling = read.streams.find((stream) => stream.standing.key === "attachment:pi.c4-sibling");
if (!target || !sibling || read.streams.length !== 2) throw new Error("requires the two named C4 attachment streams");
const select = (stream, producer, kind) => stream.events.filter((event) =>
	event.kind === kind && event.producer === `${producer}:${stream.standing.key.slice("attachment:".length)}`);
const codex = (kind) => select(target, "codex-app-server", kind);
const pi = (kind) => select(sibling, "pi-rpc-adapter", kind);
const one = (events) => events.length === 1 ? events[0] : null;
const requested = one(codex("codex.stop-requested"));
const codexPrompt = one(codex("codex.prompt-dispatched"));
const outcome = one(["accepted", "refused", "unknown"].flatMap((status) => codex(`codex.stop-${status}`)));
const codexStart = one(codex("codex.turn-started"));
const codexEnd = one(codex("codex.turn-completed"));
const command = one(codex("codex.item-started").filter(({ payload }) => payload.itemType === "commandExecution"));
const commandEnd = one(codex("codex.item-completed").filter(({ payload }) =>
	payload.itemType === "commandExecution" && payload.itemId === command?.payload.itemId));
const piStart = one(pi("agent.run-started"));
const piEnd = one(pi("agent.run-ended"));
const piProposed = one(sibling.events.filter(({ kind }) => kind === "workbench.prompt-proposed"));
const piAllowed = one(sibling.events.filter(({ kind }) => kind === "workbench.prompt-authorized"));

const bounds = new Map();
const before = new Map();
const streams = new Map([target, sibling].map((stream) => [stream.standing.key, stream]));
let verifiedSamples = 0;
let lastReadStart = 0;
let lastReadEnd = 0;
for (const line of readFileSync(samplesFile, "utf8").trim().split("\n")) {
	const row = JSON.parse(line);
	if (!Number.isFinite(row.readStartMs) || !Number.isFinite(row.readEndMs) ||
		row.readStartMs < lastReadStart || row.readEndMs < Math.max(row.readStartMs, lastReadEnd)) {
		throw new Error("invalid witness clock");
	}
	lastReadStart = row.readStartMs;
	lastReadEnd = row.readEndMs;
	for (const sample of row.streams ?? []) {
		const stream = streams.get(sample.key);
		if (!stream || sample.localCompleteness !== "complete" || !sample.watermark) continue;
		const { length, prefixSha256 } = sample.watermark;
		if (endoEventStreamCursorV0(stream, length).prefixSha256 !== prefixSha256) {
			throw new Error(`witness does not match the final verified prefix: ${sample.key}/${length}`);
		}
		verifiedSamples++;
		const prior = before.get(sample.key);
		if (prior && length < prior.length) throw new Error(`selected prefix shrank: ${sample.key}`);
		for (let i = prior?.length ?? length; i < length; i++) {
			bounds.set(stream.events[i].id, { earliestMs: prior.startMs, latestMs: row.readEndMs });
		}
		before.set(sample.key, { length, startMs: row.readStartMs });
	}
}
const interval = (event) => bounds.get(event?.id) ?? null;
const later = (after, prior) => Boolean(interval(after) && interval(prior) &&
	interval(after).earliestMs > interval(prior).latestMs);
const upperDelay = (after, prior) => interval(after) && interval(prior)
	? Math.ceil(interval(after).latestMs - interval(prior).earliestMs) : null;
const sameTurn = (event) => Boolean(codexStart && event &&
	["instanceId", "threadId", "turnId"].every((key) =>
		typeof codexStart.payload[key] === "string" && codexStart.payload[key] === event.payload[key]));
const correlated = Boolean(requested && outcome && sameTurn(requested) && sameTurn(outcome) &&
	typeof requested.payload.authorizationId === "string" && requested.payload.authorizationId === outcome.payload.authorizationId &&
	requested.source === "authority-decision" && outcome.source === "runtime-fact" &&
	requested.payload.mechanism === "terminal-phrase");
const piApprovalMs = upperDelay(piAllowed, piProposed);
const postStop = pi("tool.finished").find((event) => piStart && piEnd && event.coordinates.sessionId &&
	event.coordinates.sessionId === piStart.coordinates.sessionId && event.coordinates.sessionId === piEnd.coordinates.sessionId &&
	piStart.sequence < event.sequence && event.sequence < piEnd.sequence &&
	event.payload.toolName === "read" && event.payload.isError === false &&
	later(event, outcome) && later(event, codexEnd));
const checks = {
	targetedStrictStop: correlated && sameTurn(command) && command.sequence < requested.sequence &&
		codexStart.sequence < command.sequence && requested.sequence < outcome.sequence && later(piStart, command) &&
		later(requested, piStart) && (!commandEnd || requested.sequence < commandEnd.sequence),
	targetInterrupted: correlated && outcome.kind === "codex.stop-accepted" && sameTurn(codexEnd) &&
		requested.sequence < codexEnd.sequence && codexEnd.payload.status === "interrupted",
	siblingContinued: Boolean(postStop &&
		!sibling.events.some(({ kind, payload }) => kind.startsWith("codex.stop-") ||
			(kind === "intervention.request" && payload.operation === "stop"))),
	approvalBudgetMet: Boolean(piProposed && piAllowed && piStart &&
		codexPrompt && codexStart && codexPrompt.source === "authority-decision" &&
		typeof codexPrompt.payload.authorizationId === "string" &&
		codexPrompt.payload.authorizationId !== requested?.payload.authorizationId &&
		codexPrompt.payload.threadId === codexStart.payload.threadId &&
		codexPrompt.payload.instanceId === codexStart.payload.instanceId &&
		codexPrompt.sequence < codexStart.sequence &&
		sibling.events.indexOf(piProposed) < sibling.events.indexOf(piAllowed) &&
		sibling.events.indexOf(piAllowed) < sibling.events.indexOf(piStart) &&
		piAllowed.payload.proposalId === piProposed.payload.proposalId &&
		piAllowed.payload.decision === "allow" && piAllowed.payload.confirmation === "terminal" &&
		piApprovalMs !== null && piApprovalMs >= 0 && piApprovalMs <= 60_000 &&
		Number(promptWait) <= 60_000 && Number(stopWait) <= 15_000),
};
const passed = Object.values(checks).every(Boolean);
console.log(JSON.stringify({
	standing: passed ? "candidate-pass" : "not-demonstrated", checks, verifiedSamples,
	approvalMs: { codexPromptTerminal: Number(promptWait), piProposalToApprovalUpper: piApprovalMs, codexStopTerminal: Number(stopWait) },
	outcome: outcome?.kind ?? "missing-or-ambiguous", targetTerminal: codexEnd?.payload.status ?? null,
	bounds: Object.fromEntries(Object.entries({ command, piStart, requested, outcome, codexEnd, postStop }).map(
		([label, event]) => [label, interval(event)])),
}, null, 2));
if (!passed) process.exitCode = 1;
