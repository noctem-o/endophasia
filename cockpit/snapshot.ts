// The cockpit's projection API: what a transport (PR B) calls. It reads the sources read-only (reader.ts), projects them
// with the pure projections, and returns validated, versioned contracts. A caller imports this module (cockpit/index.ts),
// never the storage layer, and never needs to know where a record came from.
//
// The sources are read one after another: the event log first, then each attachment's registry in code-unit order. They
// are independent histories with no shared sequence and no shared snapshot boundary; a snapshot carries each source's own
// watermark and says so (`consistency: "independent-sources"`). Nothing here reads the clock or the root's path into a
// result, so the same stores read twice with no writer in between give byte-identical canonical output.

import {
	ENDO_COCKPIT_PROJECTION_VERSIONS_V0,
	type EndoCockpitCapabilityStateV0,
	type EndoCockpitRuntimeIdentityV0,
	type EndoCockpitSessionTimelineV0,
	type EndoCockpitSnapshotV0,
	validateEndoCockpitCapabilityStateV0,
	validateEndoCockpitRuntimeIdentityV0,
	validateEndoCockpitSessionTimelineV0,
	validateEndoCockpitSnapshotV0,
} from "../protocol/cockpit.ts";
import type { EndoDigestKeyV0 } from "../runtime/contracts/keyed-digest.ts";
import { endoEventStreamCursorV0 } from "../storage/event-store-read.ts";
import { projectEndoCockpitCapabilityStateV0 } from "./projections/capability-state.ts";
import { cockpitAliasesV0, cockpitTokenV0, requireAdmittedKeyV0 } from "./projections/common.ts";
import { projectEndoCockpitRuntimeIdentityV0 } from "./projections/runtime-identity.ts";
import { projectEndoCockpitSessionTimelineV0 } from "./projections/session-timeline.ts";
import {
	checkWindow,
	type EndoCockpitEventLogReadOptionsV0,
	type EndoCockpitEventLogReadV0,
	type EndoCockpitObservationV0,
	listEndoCockpitAttachmentsV0,
	readEndoCockpitEventLogV0,
	readEndoCockpitRegistryV0,
} from "./reader.ts";
import type { CockpitStreamHandoffPosition, CockpitStreamKey } from "./stream-contract.ts";
import {
	cockpitStreamMode,
	cockpitStreamObservation,
	cockpitStreamsInventory,
	publicCockpitStream,
	readCockpitStreams,
	unavailableCockpitObservation,
} from "./streams.ts";

/** A projection that fails its own contract is a defect here, not a source condition; it is never returned. */
function checked<T>(name: string, value: T, validate: (value: unknown) => T | null): T {
	if (validate(value) === null) throw new TypeError(`the ${name} projection does not satisfy its contract`);
	return value;
}

/** The session timeline window `options` names (default: the first page). */
export function readEndoCockpitTimelineV0(
	root: string,
	options: EndoCockpitEventLogReadOptionsV0,
): EndoCockpitSessionTimelineV0 {
	const key = requireAdmittedKeyV0(options?.digestKey);
	if (cockpitStreamMode(root) === "legacy") return timelineOf(readEndoCockpitEventLogV0(root, options), key);
	const store = readCockpitStreams(root, "legacy");
	const legacy = store.evidence ? store.streams.find(({ standing }) => standing.key === "legacy") : undefined;
	const observation =
		legacy !== undefined
			? cockpitStreamObservation(legacy, key)
			: store.evidence && store.format === "e4-sentinel-only" && store.discoveryComplete
				? {
						source: {
							domain: "event-log" as const,
							condition: { state: "absent" as const, error: null, tornTail: null, sealedAt: null },
							watermark: { length: 0, lastEventId: null, prefixDigest: null, keyId: key.keyId },
						},
						events: [],
					}
				: unavailableCockpitObservation();
	return windowOf(observation, options);
}

function windowOf({ source, events }: EndoCockpitObservationV0, options: EndoCockpitEventLogReadOptionsV0) {
	const { afterSequence, limit } = checkWindow(options);
	return timelineOf(
		{
			source,
			afterSequence,
			events: events.slice(afterSequence, afterSequence + limit).map((event, i) => ({
				event,
				storageSequence: afterSequence + i + 1,
			})),
		},
		options.digestKey,
	);
}

function timelineOf(read: EndoCockpitEventLogReadV0, key: EndoDigestKeyV0): EndoCockpitSessionTimelineV0 {
	return checked(
		"session timeline",
		projectEndoCockpitSessionTimelineV0(
			{
				source: read.source,
				afterSequence: read.afterSequence,
				events: read.events,
			},
			key,
		),
		validateEndoCockpitSessionTimelineV0,
	);
}

/** One attachment's runtime identity and capability state, from one read of its registry. */
export function readEndoCockpitRuntimeV0(
	root: string,
	attachment: string,
	digestKey: EndoDigestKeyV0,
): { identity: EndoCockpitRuntimeIdentityV0; capabilities: EndoCockpitCapabilityStateV0 } {
	const input = readEndoCockpitRegistryV0(root, attachment, digestKey);
	return {
		identity: checked(
			"runtime identity",
			projectEndoCockpitRuntimeIdentityV0(input, digestKey),
			validateEndoCockpitRuntimeIdentityV0,
		),
		capabilities: checked(
			"capability state",
			projectEndoCockpitCapabilityStateV0(input, digestKey),
			validateEndoCockpitCapabilityStateV0,
		),
	};
}

export interface EndoCockpitSnapshotOptionsV0 extends EndoCockpitEventLogReadOptionsV0 {
	/** The attachments to include. Default: every name `listEndoCockpitAttachmentsV0` finds under the root. */
	attachments?: readonly string[];
}

/** The snapshot: a timeline window and the runtime views of the attachments, each with its own source position. */
export function readEndoCockpitSnapshotV0(root: string, options: EndoCockpitSnapshotOptionsV0): EndoCockpitSnapshotV0 {
	const timeline = readEndoCockpitTimelineV0(root, options);
	const names =
		options.attachments === undefined ? listEndoCockpitAttachmentsV0(root) : [...new Set(options.attachments)].sort();
	return snapshotOf(root, timeline, names, options.digestKey);
}

export function readCockpitStreamWindow(
	root: string,
	stream: CockpitStreamKey,
	surface: "timeline" | "snapshot",
	options: Omit<EndoCockpitEventLogReadOptionsV0, "afterSequence"> & {
		cursor?: string;
		handoff?: CockpitStreamHandoffPosition;
	},
) {
	const key = requireAdmittedKeyV0(options.digestKey);
	const store = readCockpitStreams(root, stream);
	if (!store.evidence) return { state: "unavailable" } as const;
	const read = store.streams.find(({ standing }) => standing.key === stream);
	if (read === undefined) return { state: store.discoveryComplete ? "not-found" : "unavailable" } as const;
	const observation = cockpitStreamObservation(read, key, "selected");
	const cursorAt = (position: number) => {
		const cursor = endoEventStreamCursorV0(read, position);
		return `e1-${position}-${cockpitTokenV0(key, "endo.cockpit.stream-page.v0", { ...cursor })}`;
	};
	let afterSequence = Number(options.cursor?.split("-")[1] ?? 0);
	if (
		options.cursor !== undefined &&
		(observation.source.watermark === null ||
			!Number.isSafeInteger(afterSequence) ||
			afterSequence < 0 ||
			afterSequence > observation.events.length ||
			options.cursor !== cursorAt(afterSequence))
	)
		return { state: "continuation-invalid" } as const;
	if (options.handoff !== undefined) {
		const { session, firstStorageSequence } = options.handoff;
		const alias = cockpitAliasesV0(key).id;
		const seen = new Set<string>();
		const first = observation.events.findIndex(({ coordinates: { sessionId } }) => {
			if (typeof sessionId !== "string" || seen.has(sessionId)) return false;
			seen.add(sessionId);
			return alias(sessionId) === session;
		});
		if (first < 0 || (firstStorageSequence !== undefined && first + 1 !== firstStorageSequence))
			return { state: "unavailable" } as const;
		afterSequence = first;
	}
	const timeline = windowOf(observation, { ...options, afterSequence });
	const names = stream === "legacy" ? listEndoCockpitAttachmentsV0(root) : [stream.slice("attachment:".length)];
	const record = surface === "timeline" ? timeline : snapshotOf(root, timeline, names, key);
	const nextSequence = timeline.window.hasMore ? timeline.window.nextAfterSequence : null;
	const inventory = cockpitStreamsInventory(store, read.standing.freshness.readAtMs);
	return {
		state: "ok",
		standing:
			inventory.mode === "unavailable"
				? publicCockpitStream(read)
				: inventory.streams.find(({ key: name }) => name === stream)!,
		record,
		nextCursor: observation.source.watermark === null || nextSequence === null ? null : cursorAt(nextSequence),
	} as const;
}

function snapshotOf(
	root: string,
	timeline: EndoCockpitSessionTimelineV0,
	names: readonly string[],
	digestKey: EndoDigestKeyV0,
): EndoCockpitSnapshotV0 {
	return checked(
		"snapshot",
		{
			schemaVersion: "endo.cockpit-snapshot.v0",
			projectionVersion: ENDO_COCKPIT_PROJECTION_VERSIONS_V0.snapshot,
			consistency: "independent-sources",
			timeline,
			runtimes: names.map((attachment) => readEndoCockpitRuntimeV0(root, attachment, digestKey)),
		},
		validateEndoCockpitSnapshotV0,
	);
}
