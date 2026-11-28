import { createHash } from "node:crypto";
import { lstatSync, opendirSync } from "node:fs";
import { dirname, join } from "node:path";
import type { EndoEventV0 } from "../protocol/event.ts";
import { isWellFormedKindV0 } from "../protocol/identity.ts";
import { canonicalEndoJsonV0, sha256HexV0 } from "../runtime/contracts/canonical-json.ts";
import type { EndoSessionLogReadV0 } from "../runtime/contracts/develop-attempt-execution.ts";
import { createEndoEventStoreV0, ENDO_EVENT_RECORD_PAGE_MAX_LIMIT_V0 } from "../runtime/contracts/event-store.ts";
import {
	type EndoEventStreamIdV0,
	type EndoEventStreamKeyV0,
	endoEventStreamKeyV0,
	endoEventStreamPathV0,
} from "./event-stream-path.ts";
import {
	decodeEndoFrameLogV0,
	type EndoFrameLogRecoveryV0,
	EndoLogUnreadableErrorV0,
	endoFrameLogRecoveryV0,
	readEndoLogBytesV0,
} from "./log.ts";
import {
	classifyEndoLegacySnapshotV0,
	ENDO_WITNESS_TEMP_V0,
	type EndoStoreFormatV0,
	endoLegacySealPresenceV0,
	endoStoreFormatPathsV0,
	hasEndoStoreSentinelV0,
	inspectEndoStoreBarrierV0,
} from "./store-format.ts";
import type { EndoEventStoreWriterV0 } from "./store-format-write.ts";

export type EndoEventStreamCompletenessV0 =
	| "absent"
	| "complete"
	| "torn-tail"
	| "sealed"
	| "incomplete-uncertain"
	| "budget-exhausted"
	| "unopenable";

type LegacyDriftDetail = Extract<EndoStoreFormatV0, { state: "legacy-seal-drift" }>["findings"][number];
type BarrierFinding = Extract<EndoStoreFormatV0, { state: "format-barrier-broken" }>["finding"];

export type EndoEventStreamIntegrityFindingV0 =
	| {
			readonly code: "duplicate-event-id-across-streams";
			readonly stream: EndoEventStreamKeyV0;
			readonly other: EndoEventStreamKeyV0;
			readonly eventId: string;
			readonly conflict: boolean;
	  }
	| {
			readonly code: "cross-stream-derivation";
			readonly stream: EndoEventStreamKeyV0;
			readonly parentStream: EndoEventStreamKeyV0;
			readonly eventId: string;
			readonly parentId: string;
	  }
	| {
			readonly code: "unresolved-derivation";
			readonly stream: EndoEventStreamKeyV0;
			readonly eventId: string;
			readonly parentId: string;
	  }
	| {
			readonly code: "foreign-producer-in-stream";
			readonly stream: EndoEventStreamKeyV0;
			readonly eventId: string;
			readonly producer: string;
	  }
	| {
			readonly code: "discarded-bytes-beside-stream";
			readonly stream: EndoEventStreamKeyV0;
			readonly files: readonly string[];
	  }
	| { readonly code: "attachment-directory-rejected"; readonly name: string }
	| { readonly code: "attachments-unavailable" | "attachments-truncated" }
	| { readonly code: "legacy-seal-drift"; readonly stream: "legacy"; readonly detail: LegacyDriftDetail };

export interface EndoEventStreamWatermarkV0 {
	readonly length: number;
	readonly lastEventId: string | null;
	readonly prefixSha256: string | null;
	readonly bytesObserved: number;
}

export interface EndoEventStreamStandingV0 {
	readonly stream: EndoEventStreamIdV0;
	readonly key: EndoEventStreamKeyV0;
	readonly completeness: EndoEventStreamCompletenessV0;
	readonly recovery: EndoFrameLogRecoveryV0 | null;
	readonly watermark: EndoEventStreamWatermarkV0 | null;
	readonly freshness: {
		readonly readAtMs: number;
		readonly newestEventAtMs: number | null;
		readonly eventsDatedAfterRead: number;
	};
	readonly reason: string | null;
	readonly findings: readonly EndoEventStreamIntegrityFindingV0[];
}

export interface EndoEventStreamReadV0 {
	readonly standing: EndoEventStreamStandingV0;
	readonly events: readonly EndoEventV0[];
	readonly evidenceLength: number;
	readonly whole: boolean;
}

/** A read whose barrier held from start to finish: per-stream evidence. */
export interface EndoEventStoreEvidenceReadV0 {
	readonly evidence: true;
	readonly format: Exclude<EndoStoreFormatV0["state"], "format-barrier-broken" | "initialising">;
	readonly legacySealVerified: boolean | null;
	readonly streams: readonly EndoEventStreamReadV0[];
	readonly discoveryComplete: boolean;
	readonly attachmentsTruncated: boolean;
	readonly budget: { readonly maxBytes: number | null; readonly consumedBytes: number };
	readonly findings: readonly EndoEventStreamIntegrityFindingV0[];
	readonly aggregate: EndoEventStreamCompletenessV0;
}

/**
 * A read of a store whose format barrier could not be trusted (broken, still initialising, or changed during the read).
 * Diagnostics only: it names what is present and carries no events, standings or aggregate.
 */
export interface EndoEventStoreBarrierReadV0 {
	readonly evidence: false;
	readonly format: EndoStoreFormatV0["state"];
	readonly reason: "format-barrier-broken" | "initialising" | "barrier-changed-during-read";
	readonly barrierFinding: BarrierFinding | null;
	readonly streamsPresent: readonly EndoEventStreamKeyV0[];
}

export type EndoEventStoreReadV0 = EndoEventStoreEvidenceReadV0 | EndoEventStoreBarrierReadV0;

export interface EndoEventStoreReadOptionsV0 {
	readonly maxBytes?: number;
	readonly maxAttachments?: number;
	readonly only?: readonly EndoEventStreamIdV0[];
	readonly priority?: readonly EndoEventStreamKeyV0[];
	readonly now?: () => number;
}

function prefixHash(events: readonly EndoEventV0[], count = events.length): string | null {
	if (count === 0) return null;
	const hash = createHash("sha256");
	for (let index = 0; index < count; index += 1) hash.update(`${sha256HexV0(canonicalEndoJsonV0(events[index]))}\n`);
	return hash.digest("hex");
}

const ORDER: readonly EndoEventStreamCompletenessV0[] = [
	"complete",
	"torn-tail",
	"sealed",
	"incomplete-uncertain",
	"budget-exhausted",
	"absent",
	"unopenable",
];
/** Worst-of. Absence dominates completeness; an empty input is "absent", never "complete". */
export function endoWeakestStandingV0(states: readonly EndoEventStreamCompletenessV0[]): EndoEventStreamCompletenessV0 {
	if (states.length === 0) return "absent";
	return states.reduce(
		(weakest, state) => (ORDER.indexOf(state) > ORDER.indexOf(weakest) ? state : weakest),
		"complete",
	);
}

const DECODER = new TextDecoder("utf-8", { fatal: true });
const LEGACY = { kind: "legacy" } as const;
const OWNED_PRODUCER =
	/^(?:pi-rpc-adapter|pi-lifecycle|codex-app-server|codex-lifecycle|acp-adapter|acp-lifecycle):(.+)$/;
const segmentOrder = (a: EndoEventStreamKeyV0, b: EndoEventStreamKeyV0) =>
	a === b ? 0 : a === "legacy" ? -1 : b === "legacy" ? 1 : a < b ? -1 : 1;

function requireLimit(value: number | undefined, field: string): void {
	if (value !== undefined && (!Number.isSafeInteger(value) || value < 0))
		throw new TypeError(`${field} must be a non-negative safe integer`);
}

function attachmentIds(
	root: string,
	cap: number,
	findings: EndoEventStreamIntegrityFindingV0[],
	priority: readonly EndoEventStreamKeyV0[],
) {
	const path = endoStoreFormatPathsV0(root).streams;
	const ids: EndoEventStreamIdV0[] = [];
	const taken = new Set<string>();
	try {
		const parent = lstatSync(join(root, "events"), { throwIfNoEntry: false });
		if (parent === undefined) return ids;
		if (!parent.isDirectory()) throw new TypeError("not an events directory");
		const info = lstatSync(path, { throwIfNoEntry: false });
		if (info === undefined) return ids;
		if (!info.isDirectory()) throw new TypeError("not an attachments directory");
		for (const key of priority) {
			const name = key.startsWith("attachment:") ? key.slice("attachment:".length) : null;
			if (name === null || taken.has(name) || !isWellFormedKindV0(name) || ids.length >= cap) continue;
			if (lstatSync(join(path, name), { throwIfNoEntry: false })?.isDirectory() !== true) continue;
			ids.push({ kind: "attachment", attachmentId: name });
			taken.add(name);
		}
		const entries = opendirSync(path);
		let examined = ids.length;
		try {
			for (let entry = entries.readSync(); entry !== null; entry = entries.readSync()) {
				if (entry.name === "FORMAT" || ENDO_WITNESS_TEMP_V0.test(entry.name) || taken.has(entry.name)) continue;
				if (examined++ >= cap) {
					findings.push({ code: "attachments-truncated" });
					break;
				}
				if (isWellFormedKindV0(entry.name) && entry.isDirectory())
					ids.push({ kind: "attachment", attachmentId: entry.name });
				else findings.push({ code: "attachment-directory-rejected", name: entry.name });
			}
		} finally {
			entries.closeSync();
		}
	} catch {
		findings.push({ code: "attachments-unavailable" });
	}
	return ids;
}

function discardedBeside(path: string): string[] {
	const names: string[] = [];
	const dir = opendirSync(dirname(path));
	try {
		for (let entry = dir.readSync(); entry !== null; entry = dir.readSync())
			if (entry.name.startsWith("events.log.discarded-")) names.push(entry.name);
	} finally {
		dir.closeSync();
	}
	return names.sort();
}

function streamsPresent(root: string, cap: number): EndoEventStreamKeyV0[] {
	const keys: EndoEventStreamKeyV0[] = [];
	try {
		if (lstatSync(endoStoreFormatPathsV0(root).legacy, { throwIfNoEntry: false }) !== undefined) keys.push("legacy");
	} catch {
		keys.push("legacy");
	}
	for (const id of attachmentIds(root, cap, [], [])) keys.push(endoEventStreamKeyV0(id));
	return keys.sort(segmentOrder);
}

export function readEndoEventStoreV0(root: string, options: EndoEventStoreReadOptionsV0 = {}): EndoEventStoreReadV0 {
	requireLimit(options.maxBytes, "maxBytes");
	requireLimit(options.maxAttachments, "maxAttachments");
	const cap = options.maxAttachments ?? 64;
	const readAtMs = (options.now ?? Date.now)();
	const initial = inspectEndoStoreBarrierV0(root);
	const diagnostic = (
		state: EndoStoreFormatV0,
		reason: EndoEventStoreBarrierReadV0["reason"],
	): EndoEventStoreBarrierReadV0 => ({
		evidence: false,
		format: state.state,
		reason,
		barrierFinding: state.state === "format-barrier-broken" ? state.finding : null,
		streamsPresent: streamsPresent(root, cap),
	});
	if (initial.state === "format-barrier-broken") return diagnostic(initial, "format-barrier-broken");
	if (initial.state === "initialising") return diagnostic(initial, "initialising");
	const paths = endoStoreFormatPathsV0(root);
	const findings: EndoEventStreamIntegrityFindingV0[] = [];
	let legacyPresent = false;
	try {
		legacyPresent = lstatSync(paths.legacy, { throwIfNoEntry: false }) !== undefined;
	} catch {
		legacyPresent = true;
	}
	const includeLegacy =
		legacyPresent ||
		initial.state === "legacy-only" ||
		(hasEndoStoreSentinelV0(initial) &&
			(endoLegacySealPresenceV0(initial.sentinel.legacy) !== null || initial.witness === "seal-mismatch"));
	const ids = new Map<EndoEventStreamKeyV0, EndoEventStreamIdV0>();
	for (const id of options.only ?? [
		...(includeLegacy ? [LEGACY] : []),
		...attachmentIds(root, cap, findings, options.priority ?? []),
	])
		ids.set(endoEventStreamKeyV0(id), id);
	const priority = new Map((options.priority ?? []).map((key, index) => [key, index]));
	const ordered = [...ids.keys()].sort(
		(a, b) => (priority.get(a) ?? Infinity) - (priority.get(b) ?? Infinity) || segmentOrder(a, b),
	);
	const streams: EndoEventStreamReadV0[] = [];
	let consumedBytes = 0;
	let format: EndoStoreFormatV0 = initial;
	const attachmentTruncated = findings.some((item) => item.code === "attachments-truncated");
	const discoveryComplete = options.only === undefined && findings.length === 0;
	let legacySealVerified: boolean | null = hasEndoStoreSentinelV0(initial) && !includeLegacy ? true : null;

	for (const key of ordered) {
		const id = ids.get(key)!;
		let events: EndoEventV0[] = [];
		let recovery: EndoFrameLogRecoveryV0 | null = null;
		let bytesObserved: number | null = null;
		let completeness: EndoEventStreamCompletenessV0 = "absent";
		let reason: string | null = null;
		let evidenceLength = 0;
		const localFindings: EndoEventStreamIntegrityFindingV0[] = [];
		const seal =
			key === "legacy" && hasEndoStoreSentinelV0(initial) ? endoLegacySealPresenceV0(initial.sentinel.legacy) : null;
		let measured: Parameters<typeof classifyEndoLegacySnapshotV0>[2] = null;
		let observedSize: number | null = null;
		try {
			const path = endoEventStreamPathV0(root, id);
			const info = lstatSync(path, { throwIfNoEntry: false });
			if (info === undefined) {
				if (key !== "legacy") reason = "the attachment has not written its log";
			} else {
				observedSize = info.size;
				if (!info.isFile()) throw new TypeError("event log is not a regular file");
				const remaining = options.maxBytes === undefined ? undefined : options.maxBytes - consumedBytes;
				if (remaining !== undefined && info.size > remaining) {
					completeness = "budget-exhausted";
					reason = "the log does not fit the remaining byte budget";
				} else {
					const bytes = readEndoLogBytesV0(path, remaining ?? Number.MAX_SAFE_INTEGER, true);
					if (bytes.length !== info.size) throw new EndoLogUnreadableErrorV0("EAGAIN");
					if (key === "legacy" && hasEndoStoreSentinelV0(initial)) {
						measured = {
							bytes: bytes.length,
							sha256: sha256HexV0(bytes),
							prefix:
								seal !== null && bytes.length > seal.bytes
									? sha256HexV0(bytes.subarray(0, seal.bytes))
									: undefined,
						};
					}
					const decoded = decodeEndoFrameLogV0(bytes);
					const validator = createEndoEventStoreV0();
					for (const frame of decoded.frames) events.push(validator.ingest(JSON.parse(DECODER.decode(frame))));
					consumedBytes += bytes.length;
					bytesObserved = bytes.length;
					recovery = endoFrameLogRecoveryV0(decoded, true, null);
					completeness = recovery.sealed ? "sealed" : recovery.truncated ? "torn-tail" : "complete";
					reason = recovery.sealed
						? "frame checksum did not verify"
						: recovery.truncated
							? "partial frame at the end of the log"
							: null;
					evidenceLength = events.length;
					if (key !== "legacy") {
						const files = discardedBeside(path);
						if (files.length > 0) {
							localFindings.push({ code: "discarded-bytes-beside-stream", stream: key, files });
							completeness = endoWeakestStandingV0([completeness, "incomplete-uncertain"]);
							reason = "an earlier recovery cut bytes from this log; what they held is not established";
						}
					}
				}
			}
		} catch (error) {
			const code = error instanceof EndoLogUnreadableErrorV0 ? error.code : null;
			events = [];
			evidenceLength = 0;
			recovery = null;
			bytesObserved = null;
			if (code === "EAGAIN" || code === "EFBIG") {
				completeness = "incomplete-uncertain";
				reason = "the log changed during the read";
			} else {
				completeness = "unopenable";
				reason = code === null ? "log could not be opened and validated" : `log read: ${code}`;
			}
			if (measured === null) measured = "unreadable";
		}
		if (key === "legacy" && hasEndoStoreSentinelV0(initial)) {
			if (completeness !== "budget-exhausted")
				format = classifyEndoLegacySnapshotV0(initial, paths.legacy, measured, observedSize);
			else if (initial.witness === "seal-mismatch")
				format = {
					...initial,
					state: "legacy-seal-drift",
					findings: [
						{
							kind: "witness-seal-mismatch",
							path: paths.legacy,
							sealedBytes: seal?.bytes ?? null,
							sealedSha256: seal?.sha256 ?? null,
							observedBytes: observedSize,
							observedSha256: null,
						},
					],
				};
			if (format.state === "legacy-seal-drift") {
				legacySealVerified = false;
				for (const detail of format.findings)
					localFindings.push({ code: "legacy-seal-drift", stream: "legacy", detail });
				completeness = endoWeakestStandingV0([completeness, "incomplete-uncertain"]);
				reason = "legacy history does not match the seal";
				evidenceLength =
					format.findings.length === 1 &&
					format.findings[0]?.kind === "grown-append" &&
					seal !== null &&
					seal.frames <= events.length &&
					(prefixHash(events, seal.frames) ?? sha256HexV0("")) === seal.prefixDigest
						? seal.frames
						: 0;
			} else if (completeness !== "budget-exhausted") legacySealVerified = true;
		}
		streams.push({
			standing: {
				stream: id,
				key,
				completeness,
				recovery,
				watermark:
					bytesObserved === null
						? null
						: { length: events.length, lastEventId: null, prefixSha256: null, bytesObserved },
				reason,
				findings: localFindings,
				freshness: { readAtMs, newestEventAtMs: null, eventsDatedAfterRead: 0 },
			},
			events,
			evidenceLength,
			whole: false,
		});
	}
	const final = inspectEndoStoreBarrierV0(root);
	const barrierChanged =
		(hasEndoStoreSentinelV0(initial) ? initial.raw : null) !== (hasEndoStoreSentinelV0(final) ? final.raw : null) ||
		final.state === "initialising" ||
		final.state === "format-barrier-broken" ||
		(hasEndoStoreSentinelV0(initial) &&
			hasEndoStoreSentinelV0(final) &&
			(initial.witness === "seal-mismatch") !== (final.witness === "seal-mismatch"));
	if (barrierChanged)
		return diagnostic(
			final,
			final.state === "format-barrier-broken" ? "format-barrier-broken" : "barrier-changed-during-read",
		);
	const allRead =
		discoveryComplete &&
		streams.every(
			({ standing }) =>
				standing.completeness === "absent" || (standing.recovery !== null && !standing.recovery.sealed),
		);
	const validated = checkIntegrity(streams, allRead).map((stream) => {
		const verified = stream.events.slice(0, stream.evidenceLength);
		const observed = stream.standing.watermark;
		let newestEventAtMs: number | null = null;
		let eventsDatedAfterRead = 0;
		for (const [index, event] of stream.events.entries()) {
			const time = Date.parse(event.at);
			if (time > readAtMs) eventsDatedAfterRead += 1;
			else if (index < stream.evidenceLength) newestEventAtMs = Math.max(newestEventAtMs ?? -Infinity, time);
		}
		const watermark =
			observed === null
				? null
				: {
						length: verified.length,
						lastEventId: verified.at(-1)?.id ?? null,
						prefixSha256: prefixHash(verified),
						bytesObserved: observed.bytesObserved,
					};
		return {
			...stream,
			whole: watermark !== null && stream.evidenceLength === stream.events.length,
			standing: {
				...stream.standing,
				watermark,
				freshness: { readAtMs, newestEventAtMs, eventsDatedAfterRead },
			},
		};
	});
	for (const stream of validated) findings.push(...stream.standing.findings);
	return {
		evidence: true,
		format: format.state as EndoEventStoreEvidenceReadV0["format"],
		legacySealVerified,
		streams: validated,
		discoveryComplete,
		attachmentsTruncated: attachmentTruncated,
		budget: { maxBytes: options.maxBytes ?? null, consumedBytes },
		findings,
		aggregate: endoWeakestStandingV0([
			...validated.map(({ standing }) => standing.completeness),
			...(attachmentTruncated ? ["budget-exhausted" as const] : []),
			...(findings.some(
				(item) => item.code === "attachment-directory-rejected" || item.code === "attachments-unavailable",
			)
				? ["unopenable" as const]
				: []),
		]),
	};
}

/** The attachment a recognised, attachment-qualified producer belongs to; null for any other producer. */
function ownerOf(producer: string): string | null {
	return OWNED_PRODUCER.exec(producer)?.[1] ?? null;
}

/**
 * Cross-stream identity and provenance. Rules (ARCHITECTURE §6.3, §7.3; Captain rulings D-R2-01, D-R2-06):
 * - A duplicate id between two attachment streams names both, and a conflict quarantines both: no stream order says
 *   which copy came later.
 * - Between a sealed legacy copy and an attachment copy, the attachment holds the later copy (legacy precedes E4).
 *   A legacy copy beyond a drifted seal is attributed to legacy, whose suffix is diagnostics already.
 * - A parent in the verified legacy prefix, recorded by the child's own attachment, is ordinary lineage.
 *   A parent in another attachment's stream is a finding that quarantines the child.
 * - A parent this read could not resolve as evidence (only in unverified bytes, or possibly in a stream the read did not
 *   cover) quarantines the child, so a narrower read can never admit what a wider one would refuse.
 */
function checkIntegrity(streams: readonly EndoEventStreamReadV0[], allRead: boolean): EndoEventStreamReadV0[] {
	type Copy = { stream: EndoEventStreamKeyV0; event: EndoEventV0; diagnostic: boolean };
	const index = new Map<string, Copy[]>();
	for (const stream of streams)
		for (const [seq, event] of stream.events.entries()) {
			const copies = index.get(event.id) ?? [];
			copies.push({ stream: stream.standing.key, event, diagnostic: seq >= stream.evidenceLength });
			index.set(event.id, copies);
		}
	return streams.map((read) => {
		const { standing, events } = read;
		const findings = [...standing.findings];
		const ids = new Set(events.map((event) => event.id));
		let unsafe = false;
		for (const [seq, event] of events.entries()) {
			const drift = seq >= read.evidenceLength;
			for (const other of index.get(event.id) ?? []) {
				if (other.stream === standing.key) continue;
				if (!drift && (other.diagnostic || (standing.key === "legacy" && other.stream !== "legacy"))) continue;
				const conflict = canonicalEndoJsonV0(event) !== canonicalEndoJsonV0(other.event);
				findings.push({
					code: "duplicate-event-id-across-streams",
					stream: standing.key,
					other: other.stream,
					eventId: event.id,
					conflict,
				});
				unsafe ||= conflict && !drift;
			}
			for (const parentId of event.derivedFrom) {
				if (ids.has(parentId)) continue;
				const copies = index.get(parentId) ?? [];
				const verified = copies.filter((copy) => !copy.diagnostic);
				if (verified.length === 0) {
					if (copies.length > 0 || !allRead) {
						findings.push({ code: "unresolved-derivation", stream: standing.key, eventId: event.id, parentId });
						unsafe ||= !drift;
					}
					continue;
				}
				for (const parent of verified) {
					if (
						parent.stream === "legacy" &&
						standing.stream.kind === "attachment" &&
						ownerOf(parent.event.producer) === standing.stream.attachmentId
					)
						continue;
					findings.push({
						code: "cross-stream-derivation",
						stream: standing.key,
						parentStream: parent.stream,
						eventId: event.id,
						parentId,
					});
					unsafe ||= !drift;
				}
			}
			const producer = ownerOf(event.producer);
			if (standing.stream.kind === "attachment" && producer !== null && producer !== standing.stream.attachmentId) {
				findings.push({
					code: "foreign-producer-in-stream",
					stream: standing.key,
					eventId: event.id,
					producer: event.producer,
				});
				unsafe ||= !drift;
			}
		}
		return {
			...read,
			evidenceLength: unsafe ? 0 : read.evidenceLength,
			standing: {
				...standing,
				findings,
				completeness: unsafe
					? endoWeakestStandingV0([standing.completeness, "incomplete-uncertain"])
					: standing.completeness,
				reason: unsafe ? "integrity finding in event identity or provenance" : standing.reason,
			},
		};
	});
}

export interface EndoEventStreamCursorV0 {
	readonly stream: EndoEventStreamKeyV0;
	readonly afterSequence: number;
	readonly prefixSha256: string | null;
}

export function pageEndoEventStreamV0(stream: EndoEventStreamReadV0, cursor?: EndoEventStreamCursorV0, limit = 1_000) {
	const { key, completeness, watermark } = stream.standing;
	if (watermark === null && completeness !== "absent")
		throw new TypeError(`stream ${key} was not read (${completeness}); it has no pages`);
	const pos = cursor?.afterSequence ?? 0;
	const end = stream.evidenceLength;
	if (!Number.isSafeInteger(limit) || limit < 1 || limit > ENDO_EVENT_RECORD_PAGE_MAX_LIMIT_V0)
		throw new TypeError("invalid stream page limit");
	if (
		!Number.isSafeInteger(pos) ||
		pos < 0 ||
		pos > end ||
		(cursor !== undefined && (cursor.stream !== key || cursor.prefixSha256 !== prefixHash(stream.events, pos)))
	)
		throw new TypeError("stream cursor does not match the verified prefix");
	const afterSequence = Math.min(pos + limit, end);
	const next: EndoEventStreamCursorV0 = {
		stream: key,
		afterSequence,
		prefixSha256: prefixHash(stream.events, afterSequence),
	};
	return {
		standing: stream.standing,
		events: stream.events.slice(pos, afterSequence),
		next,
		atEnd: afterSequence === end,
	};
}

export function endoSessionLogOfStreamV0(stream: EndoEventStreamReadV0 | undefined): EndoSessionLogReadV0 {
	if (stream === undefined) return { state: "unavailable" };
	const { completeness } = stream.standing;
	if (completeness === "absent" || completeness === "unopenable" || completeness === "budget-exhausted")
		return { state: "unavailable" };
	return {
		state: completeness === "complete" ? "complete" : "partial",
		events: stream.events.slice(0, stream.evidenceLength),
	};
}

export function readEndoLegacySessionLogV0(root: string, maxBytes?: number): EndoSessionLogReadV0 {
	if (inspectEndoStoreBarrierV0(root).state !== "legacy-only") return { state: "unavailable" };
	const read = readEndoEventStoreV0(root, { only: [LEGACY], maxBytes });
	return read.evidence && read.format === "legacy-only"
		? endoSessionLogOfStreamV0(read.streams[0])
		: { state: "unavailable" };
}

/**
 * The whole store as one session log, for readers that predate streams (coordinator status, the evidence bridge). A store
 * whose barrier is not trusted, or that holds no stream, is unavailable: never { state: "partial", events: [] } (D-R2-07).
 * A legacy-only store reads exactly as before E4. Otherwise the verified prefixes of every read stream are joined in stream
 * order, and the log is complete only when discovery was complete and every present stream is.
 */
export function endoStoreSessionLogV0(root: string, maxBytes?: number): EndoSessionLogReadV0 {
	const read = readEndoEventStoreV0(root, { maxBytes });
	if (!read.evidence || read.format === "absent") return { state: "unavailable" };
	if (read.format === "legacy-only") return endoSessionLogOfStreamV0(read.streams[0]);
	const present = read.streams.filter(({ standing }) => standing.completeness !== "absent");
	const usable = present.filter(({ standing }) => standing.watermark !== null);
	if (usable.length === 0) return { state: "unavailable" };
	const whole =
		read.discoveryComplete &&
		usable.length === present.length &&
		usable.every(({ standing }) => standing.completeness === "complete");
	return {
		state: whole ? "complete" : "partial",
		events: [...usable]
			.sort((a, b) => segmentOrder(a.standing.key, b.standing.key))
			.flatMap(({ events, evidenceLength }) => events.slice(0, evidenceLength)),
	};
}

/**
 * Resume seeding for one attachment writer: its own stream plus legacy history (read-only). legacySeenIds is every id in
 * the verified legacy prefix, unfiltered: an id seen only in unsealed bytes is not recorded anywhere and stays eligible.
 */
export function readEndoAttachmentResumeV0(
	root: string,
	writer: EndoEventStoreWriterV0,
	belongsToAttachment: (event: EndoEventV0) => boolean,
) {
	const own: EndoEventV0[] = [];
	for (let afterSequence = 0; afterSequence < writer.store.length; ) {
		const page = writer.store.page({ afterSequence });
		own.push(...page.events.filter(belongsToAttachment));
		afterSequence = page.nextAfterSequence;
	}
	let legacy: EndoEventStreamReadV0 | undefined;
	if (writer.mode !== "legacy") {
		const read = readEndoEventStoreV0(root, { only: [LEGACY] });
		if (!read.evidence)
			throw new TypeError(`legacy history cannot be read for resume: ${read.reason}; nothing was changed`);
		legacy = read.streams[0];
	}
	const verified = legacy?.events.slice(0, legacy.evidenceLength) ?? [];
	return {
		legacyStanding: legacy?.standing ?? null,
		legacy: verified.filter(belongsToAttachment),
		legacySeenIds: verified.map(({ id }) => id),
		own,
	};
}

export function endoRouteAttemptEvidenceV0(read: EndoEventStoreReadV0, attachment: string) {
	if (!isWellFormedKindV0(attachment)) return { ok: false, reason: "attachment-not-a-kind" } as const;
	if (!read.evidence)
		return {
			ok: false,
			reason: read.format === "format-barrier-broken" ? "format-barrier-broken" : "stream-not-read",
		} as const;
	if (read.format === "absent") return { ok: false, reason: "stream-not-read" } as const;
	const key: EndoEventStreamKeyV0 = `attachment:${attachment}`;
	const streams = read.streams
		.filter(({ standing }) => standing.key === key || standing.key === "legacy")
		.sort((a, b) => segmentOrder(a.standing.key, b.standing.key));
	const needsLegacy =
		read.format === "legacy-only" ||
		read.format === "legacy-seal-drift" ||
		(read.format === "mixed" && read.legacySealVerified !== true);
	if (
		(needsLegacy && !streams.some(({ standing }) => standing.key === "legacy")) ||
		(!read.discoveryComplete &&
			!streams.some(({ standing }) => standing.key === key) &&
			read.format !== "legacy-only")
	)
		return { ok: false, reason: "stream-not-read" } as const;
	return { ok: true, streams } as const;
}

export function endoSessionStreamsV0(read: EndoEventStoreReadV0, sessionId: string) {
	if (!read.evidence)
		return {
			sessionId,
			found: [] as EndoEventStreamKeyV0[],
			uncertain: [...read.streamsPresent],
			discoveryIncomplete: true,
			inLog: "unknown",
		} as const;
	const found: EndoEventStreamKeyV0[] = [];
	const uncertain: EndoEventStreamKeyV0[] = [];
	for (const { standing, events, evidenceLength } of read.streams) {
		if (events.slice(0, evidenceLength).some(({ coordinates }) => coordinates.sessionId === sessionId))
			found.push(standing.key);
		if (standing.completeness !== "complete") uncertain.push(standing.key);
	}
	found.sort(segmentOrder);
	uncertain.sort(segmentOrder);
	return {
		sessionId,
		found,
		uncertain,
		discoveryIncomplete: !read.discoveryComplete,
		inLog:
			found.length > 0
				? "yes"
				: uncertain.length > 0 || !read.discoveryComplete || read.format === "absent"
					? "unknown"
					: "no",
	} as const;
}

/** D3: a count over streams is exact or a lower bound with the streams that make it one; never an integer with a footnote. */
export type EndoStreamCountV0 =
	| { readonly kind: "exact"; readonly count: number; readonly streams: readonly EndoEventStreamKeyV0[] }
	| {
			readonly kind: "atLeast";
			readonly count: number;
			readonly streams: readonly EndoEventStreamKeyV0[];
			readonly uncertainStreams: readonly EndoEventStreamKeyV0[];
	  };

/**
 * Count verified events matching a predicate, per stream and in total. A stream's count is exact only when the stream is
 * complete; the total is exact only when every stream is and discovery was complete. A barrier read counts nothing.
 */
export function endoCountStreamEventsV0(read: EndoEventStoreReadV0, matches: (event: EndoEventV0) => boolean) {
	if (!read.evidence)
		return {
			perStream: [] as { stream: EndoEventStreamKeyV0; count: EndoStreamCountV0 }[],
			total: {
				kind: "atLeast",
				count: 0,
				streams: [],
				uncertainStreams: [...read.streamsPresent],
			} as EndoStreamCountV0,
		};
	const perStream = [...read.streams]
		.sort((a, b) => segmentOrder(a.standing.key, b.standing.key))
		.map(({ standing, events, evidenceLength }) => {
			const count = events.slice(0, evidenceLength).filter(matches).length;
			const streams = [standing.key];
			return {
				stream: standing.key,
				count: (standing.completeness === "complete"
					? { kind: "exact", count, streams }
					: { kind: "atLeast", count, streams, uncertainStreams: streams }) as EndoStreamCountV0,
			};
		});
	const streams = perStream.map(({ stream }) => stream);
	const count = perStream.reduce((sum, item) => sum + item.count.count, 0);
	const uncertainStreams = perStream.filter((item) => item.count.kind === "atLeast").map(({ stream }) => stream);
	const total: EndoStreamCountV0 =
		uncertainStreams.length === 0 && read.discoveryComplete
			? { kind: "exact", count, streams }
			: { kind: "atLeast", count, streams, uncertainStreams };
	return { perStream, total };
}
