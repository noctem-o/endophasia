import { statSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { readEndoEventStoreV0 } from "../../../storage/event-store-read.ts";
import { endoEventStreamPathV0 } from "../../../storage/event-stream-path.ts";

const [root, duration = "0", ...attachments] = process.argv.slice(2);
if (
	!root ||
	!isAbsolute(root) ||
	!resolve(root).startsWith(resolve(homedir(), ".capy/work") + "/") ||
	!/\/endo-hc001-[a-zA-Z0-9_]+\/(legacy|concurrent|interrupt|pilot)$/.test(resolve(root)) ||
	!/^\d+$/.test(duration) ||
	Number(duration) > 720 ||
	attachments.length > 2 ||
	attachments.some((attachment) => !/^(?:(?:pi|codex)\.(?:concurrent|pilot)|pi\.c4-sibling|codex\.c4-target)$/.test(attachment))
) throw new Error("usage: node witness.mjs <private trial store> [duration seconds [attachment ...]]");

const types = new Set([
	"agent.run-started", "agent.run-ended", "agent.settled", "agent.turn-started", "agent.turn-finished",
	"message.completed", "tool.started", "tool.finished", "retry.started", "retry.finished",
	"codex.thread-started", "codex.thread-closed", "codex.prompt-dispatched", "codex.turn-started",
	"codex.turn-completed", "codex.item-started", "codex.item-completed", "codex.token-usage-updated",
	"workbench.prompt-proposed", "workbench.prompt-authorized",
	"codex.stop-requested", "codex.stop-accepted", "codex.stop-refused", "codex.stop-unknown",
]);
const start = process.hrtime.bigint();
const ms = () => Number(process.hrtime.bigint() - start) / 1e6;
const emit = (row) => process.stdout.write(JSON.stringify(row) + "\n");
const seen = new Set();

do {
	const readStartMs = ms();
	const reads = attachments.length
		? attachments.map((attachmentId) => readEndoEventStoreV0(root, {
			maxBytes: 16 * 1024 * 1024, only: [{ kind: "attachment", attachmentId }],
		}))
		: [readEndoEventStoreV0(root, { maxBytes: 16 * 1024 * 1024 })];
	for (const read of reads) {
		if (!read.evidence) {
			emit({ readStartMs, readEndMs: ms(), format: read.format, coverage: read.coverage, unavailable: read.reason });
			continue;
		}
		emit({
			readStartMs, readEndMs: ms(), format: read.format, coverage: read.coverage,
			discoveryComplete: read.discoveryComplete, aggregate: read.aggregate, findings: read.findings.map(({ code }) => code),
			streams: read.streams.map(({ standing, events, evidenceLength, localLength, whole }) => ({
				key: standing.key, completeness: standing.completeness, localCompleteness: standing.localCompleteness,
				verification: standing.verification, whole, evidenceLength, watermark: standing.watermark,
				factBasis: standing.verification === "local" ? "selected-local" : "committed-global",
				bytes: statSync(endoEventStreamPathV0(root, standing.stream), { throwIfNoEntry: false })?.size ?? null,
				producers: [...new Set(events.map(({ producer }) => producer))],
				sessions: [...new Set(events.map(({ coordinates }) => coordinates.sessionId).filter(Boolean))],
				facts: events.slice(0, standing.verification === "local" ? localLength : evidenceLength).filter((event) => {
					const key = standing.key + ":" + event.id;
					if (!types.has(event.kind) || seen.has(key)) return false;
					seen.add(key);
					return true;
				}).map(({ id, sequence, producer, kind, coordinates, payload }) => ({
					id, sequence, producer, kind, coordinates,
					...(kind === "codex.item-started" ? { itemType: payload.itemType } : {}),
					...((kind === "codex.turn-completed" || kind === "agent.turn-finished")
						? { terminal: payload.status ?? payload.stopReason ?? null } : {}),
				})),
			})),
		});
	}
	if (ms() < Number(duration) * 1000) await sleep(250);
} while (ms() < Number(duration) * 1000);
