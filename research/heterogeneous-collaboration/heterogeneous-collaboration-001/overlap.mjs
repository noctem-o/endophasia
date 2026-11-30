import { readFileSync } from "node:fs";
import { endoEventStreamCursorV0, readEndoEventStoreV0 } from "../../../storage/event-store-read.ts";

const [root, samplesFile] = process.argv.slice(2);
if (!root || !samplesFile) throw new Error("usage: node overlap.mjs <closed E4 root> <private c.witness.log>");
const read = readEndoEventStoreV0(root, { maxBytes: 16 * 1024 * 1024 });
if (!read.evidence || read.aggregate !== "complete" || read.coverage.commitmentInventory !== "verified")
	throw new Error("requires globally verified closed E4 evidence");
const keyOf = (harness) => `attachment:${harness}.concurrent`;
const select = (name, harness, predicate) => {
	const stream = read.streams.find((row) => row.standing.key === keyOf(harness));
	const position = (stream?.events.findIndex(predicate) ?? -1) + 1;
	if (position < 1) throw new Error(`Missing verified event for ${name}`);
	return { name, stream: keyOf(harness), position };
};
const piEnds = read.streams.find((row) => row.standing.key === keyOf("pi"))?.events
	.filter((event) => event.kind === "agent.turn-started") ?? [];
const targets = [
	select("piContinuationStart", "pi", (event) => event.id === piEnds.at(-1)?.id),
	select("piCompletion", "pi", (event) => event.kind === "agent.turn-finished" && event.payload.stopReason === "stop"),
	select("codexTurnStart", "codex", (event) => event.kind === "codex.turn-started"),
	select("codexUserItem", "codex", (event) => event.kind === "codex.item-completed" && event.payload.itemType === "userMessage"),
	select("codexFirstAssistantItem", "codex", (event) => event.kind === "codex.item-started" && event.payload.itemType === "agentMessage"),
	select("codexCompletion", "codex", (event) => event.kind === "codex.turn-completed"),
];
const streams = new Map(read.streams.map((stream) => [stream.standing.key, stream]));
const last = new Map();
const intervals = {};
let verifiedSamples = 0;
for (const line of readFileSync(samplesFile, "utf8").trim().split("\n")) {
	const row = JSON.parse(line);
	for (const sample of row.streams ?? []) {
		const stream = streams.get(sample.key);
		if (!stream || sample.localCompleteness !== "complete" || !sample.watermark) continue;
		const length = sample.watermark.length;
		if (endoEventStreamCursorV0(stream, length).prefixSha256 !== sample.watermark.prefixSha256)
			throw new Error(`Recorded watermark does not match the final verified prefix: ${sample.key}/${length}`);
		verifiedSamples++;
		const before = last.get(sample.key);
		if (before && before.length > length) throw new Error(`Sampled prefix shrank: ${sample.key}`);
		for (const target of targets) {
			if (target.stream !== sample.key || intervals[target.name] || length < target.position) continue;
			if (!before) throw new Error(`No earlier eligible sample for ${target.name}`);
			intervals[target.name] = { position: target.position, earliestMs: before.startMs, latestMs: row.readEndMs };
		}
		last.set(sample.key, { length, startMs: row.readStartMs });
	}
}
if (Object.keys(intervals).length !== targets.length) throw new Error("Some event bounds were not observed");
const { piContinuationStart: ps, piCompletion: pe, codexTurnStart: cs, codexCompletion: ce } = intervals;
const overlap = {
	conservativeMs: Math.max(0, Math.min(pe.earliestMs, ce.earliestMs) - Math.max(ps.latestMs, cs.latestMs)),
	upperMs: Math.max(0, Math.min(pe.latestMs, ce.latestMs) - Math.max(ps.earliestMs, cs.earliestMs)),
};
console.log(JSON.stringify({ verifiedSamples, intervals, overlap }, null, 2));
