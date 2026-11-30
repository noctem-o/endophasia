import type { EndoCockpitEventLogSourceV0 } from "../protocol/cockpit.ts";
import { isEndoCockpitSourceKindAdmittedV0 } from "../protocol/cockpit-fields.ts";
import { isWellFormedKindV0 } from "../protocol/identity.ts";
import type { EndoDigestKeyV0 } from "../runtime/contracts/keyed-digest.ts";
import {
	type EndoEventStoreEvidenceReadV0,
	type EndoEventStoreReadV0,
	type EndoEventStreamReadV0,
	endoCountStreamEventsV0,
	readEndoEventStoreV0,
} from "../storage/event-store-read.ts";
import type { EndoEventStreamKeyV0 } from "../storage/event-stream-path.ts";
import { inspectEndoStoreBarrierV0 } from "../storage/store-format.ts";
import {
	cockpitAliasesV0,
	cockpitTokenV0,
	eventLogPrefixDigestV0,
	eventPrefixTokenV0,
	requireAdmittedKeyV0,
} from "./projections/common.ts";
import { conditionOf, type EndoCockpitObservationV0, unreadable } from "./reader.ts";
import type { CockpitStream, CockpitStreams } from "./stream-contract.ts";

const READ_BYTES = 16 * 1024 * 1024;

export function isCockpitStreamKey(value: unknown): value is EndoEventStreamKeyV0 {
	if (value === "legacy") return true;
	if (typeof value !== "string" || !value.startsWith("attachment:")) return false;
	const attachment = value.slice("attachment:".length);
	return isWellFormedKindV0(attachment) && isEndoCockpitSourceKindAdmittedV0(attachment);
}

export function cockpitStreamMode(root: string): CockpitStreams["mode"] {
	return modeOf(inspectEndoStoreBarrierV0(root).state);
}

function modeOf(format: EndoEventStoreReadV0["format"]): CockpitStreams["mode"] {
	switch (format) {
		case "absent":
		case "legacy-only":
		case "legacy-uninitialised":
			return "legacy";
		case "initialising":
		case "barrier-contended":
		case "format-barrier-broken":
			return "unavailable";
		default:
			return "per-attachment";
	}
}

export function readCockpitStreams(root: string, priority?: EndoEventStreamKeyV0) {
	return readEndoEventStoreV0(root, {
		maxBytes: READ_BYTES,
		...(priority === undefined ? {} : { priority: [priority] }),
	});
}

export function publicCockpitStream(stream: EndoEventStreamReadV0, count?: CockpitStream["count"]): CockpitStream {
	const { key, completeness, localCompleteness, verification, freshness, findings } = stream.standing;
	return {
		key,
		standing: completeness,
		localStanding: localCompleteness,
		verification,
		count: count ?? null,
		newestEventAtMs: freshness.newestEventAtMs,
		eventsDatedAfterRead: freshness.eventsDatedAfterRead,
		findings: [...new Set(findings.map(({ code }) => code))].sort(),
	};
}

export function cockpitStreamsInventory(read: EndoEventStoreReadV0, readAtMs: number): CockpitStreams {
	if (!read.evidence)
		return { schemaVersion: "endo.cockpit-streams.v0", mode: "unavailable", readAtMs, reason: read.reason };
	const exposed = read.streams.filter(({ standing }) => isCockpitStreamKey(standing.key));
	const counts = new Map(
		endoCountStreamEventsV0(read, () => true).perStream.map(({ stream, count }) => [stream, count]),
	);
	return {
		schemaVersion: "endo.cockpit-streams.v0",
		mode: modeOf(read.format) === "legacy" ? "legacy" : "per-attachment",
		discoveryComplete: read.discoveryComplete && exposed.length === read.streams.length,
		readAtMs,
		streams: exposed.map((stream) => {
			const count = counts.get(stream.standing.key);
			return publicCockpitStream(stream, count?.kind === "unavailable" ? null : count);
		}),
	};
}

export function unavailableCockpitObservation(): EndoCockpitObservationV0 {
	return { source: { domain: "event-log", condition: unreadable("invalid-store"), watermark: null }, events: [] };
}

export function cockpitStreamObservation(
	stream: EndoEventStreamReadV0,
	digestKey: EndoDigestKeyV0,
	scope: "global" | "selected" = "global",
): EndoCockpitObservationV0 {
	const key = requireAdmittedKeyV0(digestKey);
	const { completeness, localCompleteness, verification, recovery, watermark, findings } = stream.standing;
	const local = scope === "selected" && verification === "local";
	const standing = local ? localCompleteness : completeness;
	const events = stream.events.slice(0, local ? (watermark?.length ?? 0) : stream.evidenceLength);
	const prefixAdmitted =
		(standing === "complete" || standing === "torn-tail" || standing === "sealed") &&
		(!local ||
			(watermark !== null &&
				watermark.length === stream.localLength &&
				(!recovery?.sealed || recovery.corruptAt === watermark.length + 1) &&
				!findings.some(({ code }) => code === "pre-watermark")));
	const condition: EndoCockpitEventLogSourceV0["condition"] =
		standing === "absent"
			? { state: "absent", tornTail: null, sealedAt: null, error: null }
			: recovery !== null && prefixAdmitted
				? conditionOf(key, recovery, events.length)
				: unreadable("invalid-store");
	const last = events.at(-1);
	const length = events.length;
	const source: EndoCockpitEventLogSourceV0 = {
		domain: "event-log",
		condition,
		watermark:
			condition.state === "unopenable"
				? null
				: {
						length,
						lastEventId: last === undefined ? null : cockpitAliasesV0(key).id(last.id),
						prefixDigest:
							watermark?.length === length
								? eventPrefixTokenV0(key, length, watermark.prefixSha256)
								: eventLogPrefixDigestV0(key, events),
						keyId: key.keyId,
					},
	};
	return { source, events: source.watermark === null ? [] : events };
}

export function cockpitStreamGeneration(read: EndoEventStoreEvidenceReadV0, key: EndoDigestKeyV0) {
	return cockpitTokenV0(key, "endo.cockpit.stream-vector.v0", {
		format: read.format,
		discoveryComplete: read.discoveryComplete,
		verification: read.coverage.verification,
		streams: read.streams
			.map(({ standing, evidenceLength }) => ({
				key: standing.key,
				completeness: standing.completeness,
				watermark: standing.watermark,
				evidenceLength,
			}))
			.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0)),
	});
}
