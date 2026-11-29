import { createHash } from "node:crypto";
import { lstatSync, opendirSync } from "node:fs";
import { dirname, join } from "node:path";
import { isDshImportProducerV0 } from "../protocol/dsh-import.ts";
import type { EndoEventV0 } from "../protocol/event.ts";
import type { EndoEventReadCoverageV0, EndoStreamCountV0 } from "../protocol/event-stream.ts";
import { isWellFormedKindV0 } from "../protocol/identity.ts";
import { canonicalEndoJsonV0, sha256HexV0 } from "../runtime/contracts/canonical-json.ts";
import type { EndoSessionLogReadV0 } from "../runtime/contracts/develop-attempt-execution.ts";
import { createEndoEventStoreV0, ENDO_EVENT_RECORD_PAGE_MAX_LIMIT_V0 } from "../runtime/contracts/event-store.ts";
import {
	EndoAttachmentCommittedLossErrorV0,
	endoAttachmentCommitGenerationV0,
	verifyEndoAttachmentCommitV0,
} from "./attachment-commit.ts";
import {
	assertEndoCommitmentInventoryV0,
	commitmentInventoryDirectoryV0,
	endoAttachmentReceiptPathV0,
	readEndoCommitmentInventoryV0,
} from "./commitment-inventory.ts";
import { endoDshLegacyLineageVerifierV0 } from "./dsh-import-lineage.ts";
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
	endoLogGenerationV0,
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

export type { EndoEventReadCoverageV0, EndoStreamCountV0 } from "../protocol/event-stream.ts";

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
	| { readonly code: "attachments-unavailable" }
	| { readonly code: "attachment-discovery-changed" }
	| { readonly code: "commitment-inventory-unavailable" | "format-witness-unavailable" }
	| { readonly code: "attachments-truncated"; readonly next: string }
	| { readonly code: "legacy-log-unavailable"; readonly stream: "legacy" }
	| { readonly code: "legacy-suffix-unreadable"; readonly stream: "legacy" }
	| {
			readonly code: "committed-log-loss" | "pre-watermark" | "uncommitted-suffix";
			readonly stream: EndoEventStreamKeyV0;
	  }
	| { readonly code: "legacy-seal-drift"; readonly stream: "legacy"; readonly detail: LegacyDriftDetail };

export type EndoEventPinFindingV0 = Extract<
	EndoEventStreamIntegrityFindingV0,
	{
		code:
			| "attachments-truncated"
			| "attachments-unavailable"
			| "attachment-directory-rejected"
			| "discarded-bytes-beside-stream"
			| "legacy-log-unavailable";
	}
>;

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
	readonly localCompleteness: EndoEventStreamCompletenessV0;
	readonly verification: "global" | "local";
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
	readonly localLength: number;
	readonly whole: boolean;
}

/** A read whose barrier held from start to finish: per-stream evidence. */
export interface EndoEventStoreEvidenceReadV0 {
	readonly evidence: true;
	readonly coverage: EndoEventReadCoverageV0;
	readonly format: Exclude<EndoStoreFormatV0["state"], "format-barrier-broken" | "initialising" | "barrier-contended">;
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
	readonly coverage: EndoEventReadCoverageV0;
	readonly format: EndoStoreFormatV0["state"];
	readonly reason: "format-barrier-broken" | "initialising" | "barrier-changed-during-read";
	readonly barrierFinding: BarrierFinding | null;
	readonly streamsPresent: readonly EndoEventStreamKeyV0[];
}

export type EndoEventStoreReadV0 = EndoEventStoreEvidenceReadV0 | EndoEventStoreBarrierReadV0;

export interface EndoEventStoreReadOptionsV0 {
	readonly dshLineagePublicKey?: string;
	readonly maxBytes?: number;
	readonly maxAttachments?: number;
	readonly only?: readonly EndoEventStreamIdV0[];
	readonly priority?: readonly EndoEventStreamKeyV0[];
	readonly now?: () => number;
	readonly pinFindings?: readonly EndoEventPinFindingV0[];
	readonly pinBarrierUnavailable?: boolean;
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

function directoryGeneration(path: string): string | null {
	try {
		const info = lstatSync(path, { bigint: true, throwIfNoEntry: false });
		return info === undefined ? "absent" : `${info.dev}:${info.ino}:${info.ctimeNs}`;
	} catch {
		return null;
	}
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
					findings.push({ code: "attachments-truncated", next: entry.name });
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
		coverage: {
			scope: options.only === undefined ? "store" : "selected",
			includedStreams: [],
			discoveryComplete: false,
			truncated: { attachments: false, bytes: false },
			skippedAttachmentNames: [],
			commitmentInventory: "unavailable",
			verification: "unavailable",
		},
		format: state.state,
		reason,
		barrierFinding: state.state === "format-barrier-broken" ? state.finding : null,
		streamsPresent: streamsPresent(root, cap),
	});
	if (initial.state === "format-barrier-broken") return diagnostic(initial, "format-barrier-broken");
	if (initial.state === "initialising") return diagnostic(initial, "initialising");
	if (initial.state === "barrier-contended") return diagnostic(initial, "barrier-changed-during-read");
	if (options.pinBarrierUnavailable) return diagnostic(initial, "barrier-changed-during-read");
	const paths = endoStoreFormatPathsV0(root);
	const findings: EndoEventStreamIntegrityFindingV0[] = [...(options.pinFindings ?? [])];
	const legacyPin = options.pinFindings?.find(({ code }) => code === "legacy-log-unavailable");
	const rejectedPins = new Set(
		(options.pinFindings ?? []).flatMap((finding) =>
			finding.code === "attachment-directory-rejected" && isWellFormedKindV0(finding.name) ? [finding.name] : [],
		),
	);
	const discoveryGeneration = directoryGeneration(paths.streams);
	let legacyPresent = false;
	try {
		legacyPresent = lstatSync(paths.legacy, { throwIfNoEntry: false }) !== undefined;
	} catch {
		legacyPresent = true;
	}
	const includeLegacy =
		legacyPin !== undefined ||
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
	if (options.only === undefined)
		for (const attachmentId of rejectedPins) {
			if (ids.size - (ids.has("legacy") ? 1 : 0) >= cap) break;
			ids.set(`attachment:${attachmentId}`, { kind: "attachment", attachmentId });
		}
	const inventoryPath = commitmentInventoryDirectoryV0(root);
	const inventoryGeneration = directoryGeneration(inventoryPath);
	let commitmentInventory: EndoEventReadCoverageV0["commitmentInventory"] = "not-required";
	if (hasEndoStoreSentinelV0(initial)) {
		try {
			if (options.only !== undefined) {
				assertEndoCommitmentInventoryV0(root, initial.raw);
				commitmentInventory = "not-read";
			} else {
				const inventory = readEndoCommitmentInventoryV0(root, initial.raw, cap);
				let next = inventory.next;
				let attachments = ids.size - (ids.has("legacy") ? 1 : 0);
				for (const attachmentId of inventory.included) {
					const id = { kind: "attachment", attachmentId } as const;
					const key = endoEventStreamKeyV0(id);
					if (ids.has(key)) continue;
					if (attachments >= cap) next ??= attachmentId;
					else {
						ids.set(key, id);
						attachments += 1;
					}
				}
				if (next !== null && !findings.some((finding) => finding.code === "attachments-truncated"))
					findings.push({ code: "attachments-truncated", next });
				commitmentInventory = next === null ? "verified" : "not-read";
			}
		} catch {
			commitmentInventory = "unavailable";
			findings.push({ code: "commitment-inventory-unavailable" });
		}
		if (initial.witness === "missing") findings.push({ code: "format-witness-unavailable" });
	}
	const priority = new Map((options.priority ?? []).map((key, index) => [key, index]));
	const ordered = [...ids.keys()].sort(
		(a, b) => (priority.get(a) ?? Infinity) - (priority.get(b) ?? Infinity) || segmentOrder(a, b),
	);
	const streams: EndoEventStreamReadV0[] = [];
	let consumedBytes = 0;
	let format: EndoStoreFormatV0 = initial;
	const attachmentTruncated = findings.some((item) => item.code === "attachments-truncated");
	let legacySealVerified: boolean | null = hasEndoStoreSentinelV0(initial) && !includeLegacy ? true : null;

	for (const key of ordered) {
		const id = ids.get(key)!;
		let events: EndoEventV0[] = [];
		let recovery: EndoFrameLogRecoveryV0 | null = null;
		let bytesObserved: number | null = null;
		let completeness: EndoEventStreamCompletenessV0 = "absent";
		let reason: string | null = null;
		let evidenceLength = 0;
		const localFindings: EndoEventStreamIntegrityFindingV0[] = (options.pinFindings ?? []).filter(
			(finding) => finding.code === "discarded-bytes-beside-stream" && finding.stream === key,
		);
		const seal =
			key === "legacy" && hasEndoStoreSentinelV0(initial) ? endoLegacySealPresenceV0(initial.sentinel.legacy) : null;
		let measured: Parameters<typeof classifyEndoLegacySnapshotV0>[2] = null;
		let observedSize: number | null = null;
		try {
			if (
				(id.kind === "legacy" && legacyPin !== undefined) ||
				(id.kind === "attachment" && rejectedPins.has(id.attachmentId))
			)
				throw new EndoLogUnreadableErrorV0("EACCES");
			const path = endoEventStreamPathV0(root, id);
			const receipt = id.kind === "attachment" ? endoAttachmentReceiptPathV0(root, id.attachmentId) : null;
			const sample = () =>
				receipt === null
					? null
					: JSON.stringify([
							endoLogGenerationV0(path),
							endoAttachmentCommitGenerationV0(path),
							endoLogGenerationV0(receipt),
						]);
			const attachmentGeneration = sample();
			const verifyCommit = (data: Buffer | null) => {
				if (receipt === null) throw new TypeError("an attachment receipt requires an attachment stream");
				let result: ReturnType<typeof verifyEndoAttachmentCommitV0>;
				try {
					result = verifyEndoAttachmentCommitV0(path, data, receipt);
				} catch (error) {
					if (attachmentGeneration !== sample()) throw new EndoLogUnreadableErrorV0("EAGAIN");
					throw error;
				}
				if (attachmentGeneration !== sample()) throw new EndoLogUnreadableErrorV0("EAGAIN");
				return result;
			};
			const info = lstatSync(path, { throwIfNoEntry: false });
			if (info === undefined) {
				if (receipt !== null) {
					const commit = verifyCommit(null);
					const directory = lstatSync(dirname(path), { throwIfNoEntry: false });
					if (commit.evidenceFrames === 0 && directory?.isDirectory() === true) {
						bytesObserved = 0;
						completeness = "complete";
						reason = "the attachment has committed no frames";
					} else {
						reason = "the attachment log is missing; prior activity is unknown";
					}
				}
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
					consumedBytes += bytes.length;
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
					const intactSeal =
						seal !== null && bytes.length >= seal.bytes && (measured?.prefix ?? measured?.sha256) === seal.sha256;
					const commit = key === "legacy" ? null : verifyCommit(bytes);
					const decoded = decodeEndoFrameLogV0(intactSeal ? bytes.subarray(0, seal.bytes) : bytes);
					events = decodeEvents(decoded.frames.slice(0, commit?.evidenceFrames ?? decoded.frames.length));
					if (
						intactSeal &&
						(decoded.truncated ||
							decoded.corruptAt !== null ||
							events.length !== seal.frames ||
							(prefixHash(events) ?? sha256HexV0("")) !== seal.prefixDigest)
					)
						throw new TypeError("the legacy seal does not describe its sealed frames");
					bytesObserved = bytes.length;
					recovery = endoFrameLogRecoveryV0(decoded, true, null);
					completeness = recovery.sealed ? "sealed" : recovery.truncated ? "torn-tail" : "complete";
					reason = recovery.sealed
						? "frame checksum did not verify"
						: recovery.truncated
							? "partial frame at the end of the log"
							: null;
					evidenceLength = events.length;
					if (commit?.diagnostic !== null && commit?.diagnostic !== undefined) {
						localFindings.push({ code: commit.diagnostic, stream: key });
						if (completeness === "complete") {
							completeness = "incomplete-uncertain";
							reason =
								commit.diagnostic === "pre-watermark"
									? "the attachment has no committed watermark"
									: "the bytes past the watermark are not committed";
						}
					}
					if (intactSeal && bytes.length > seal.bytes) {
						const suffix = decodeEndoFrameLogV0(bytes.subarray(seal.bytes));
						try {
							events = events.concat(decodeEvents(suffix.frames));
							if (suffix.truncated || suffix.corruptAt !== null) throw new TypeError("unreadable legacy suffix");
						} catch {
							localFindings.push({ code: "legacy-suffix-unreadable", stream: "legacy" });
						}
					}
					if (key !== "legacy") {
						const files = discardedBeside(path);
						if (files.length > 0 || localFindings.some(({ code }) => code === "discarded-bytes-beside-stream")) {
							if (files.length > 0)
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
			if (error instanceof EndoAttachmentCommittedLossErrorV0) {
				localFindings.push({ code: "committed-log-loss", stream: key });
				completeness = "incomplete-uncertain";
				reason = error.message;
			} else if (code === "EAGAIN" || code === "EFBIG") {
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
			} else if (completeness !== "budget-exhausted") legacySealVerified = completeness !== "unopenable";
		}
		if (id.kind === "legacy" && legacyPin !== undefined) {
			localFindings.push(legacyPin);
			reason = "legacy log could not be pinned safely";
		} else if (id.kind === "attachment" && rejectedPins.has(id.attachmentId)) {
			reason = "attachment could not be pinned safely";
		}
		streams.push({
			standing: {
				stream: id,
				key,
				completeness,
				localCompleteness: completeness,
				verification: "local",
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
			localLength: evidenceLength,
			whole: false,
		});
	}
	const final = inspectEndoStoreBarrierV0(root);
	const barrierChanged =
		(hasEndoStoreSentinelV0(initial) ? initial.raw : null) !== (hasEndoStoreSentinelV0(final) ? final.raw : null) ||
		final.state === "initialising" ||
		final.state === "barrier-contended" ||
		final.state === "format-barrier-broken" ||
		(hasEndoStoreSentinelV0(initial) && hasEndoStoreSentinelV0(final) && initial.witness !== final.witness);
	if (barrierChanged)
		return diagnostic(
			final,
			final.state === "format-barrier-broken" ? "format-barrier-broken" : "barrier-changed-during-read",
		);
	if (
		options.only === undefined &&
		(discoveryGeneration === null || discoveryGeneration !== directoryGeneration(paths.streams))
	)
		findings.push({ code: "attachment-discovery-changed" });
	if (hasEndoStoreSentinelV0(initial) && commitmentInventory !== "unavailable") {
		try {
			if (inventoryGeneration === null || inventoryGeneration !== directoryGeneration(inventoryPath))
				throw new TypeError("the commitment inventory changed during discovery");
			assertEndoCommitmentInventoryV0(root, initial.raw);
		} catch {
			commitmentInventory = "unavailable";
			findings.push({ code: "commitment-inventory-unavailable" });
		}
	}
	const discoveryComplete = options.only === undefined && findings.length === 0;
	const allRead =
		discoveryComplete &&
		format.state !== "absent" &&
		format.state !== "legacy-uninitialised" &&
		(!hasEndoStoreSentinelV0(initial) || commitmentInventory === "verified") &&
		streams.every(({ standing }) =>
			format.state === "legacy-only"
				? standing.watermark !== null
				: standing.watermark !== null &&
					(!standing.recovery?.sealed || standing.findings.some(({ code }) => code === "uncommitted-suffix")) &&
					!standing.findings.some(({ code }) => code === "pre-watermark") &&
					(standing.key !== "legacy" ||
						legacySealVerified === true ||
						(format.state === "legacy-seal-drift" &&
							format.findings.length === 1 &&
							format.findings[0]?.kind === "grown-append")),
		);
	const coverage: EndoEventReadCoverageV0 = {
		scope: options.only === undefined ? "store" : "selected",
		includedStreams: [...ordered].sort(segmentOrder),
		discoveryComplete,
		truncated: {
			attachments: attachmentTruncated,
			bytes: streams.some(({ standing }) => standing.completeness === "budget-exhausted"),
		},
		skippedAttachmentNames: findings.flatMap((finding) =>
			finding.code === "attachments-truncated"
				? [finding.next]
				: finding.code === "attachment-directory-rejected"
					? [finding.name]
					: [],
		),
		commitmentInventory,
		verification: allRead ? "global" : "local",
	};
	const dshLineage =
		hasEndoStoreSentinelV0(initial) &&
		initial.witness === "present" &&
		endoLegacySealPresenceV0(initial.sentinel.legacy) !== null &&
		commitmentInventory !== "unavailable"
			? endoDshLegacyLineageVerifierV0(root, initial.raw, options.dshLineagePublicKey)
			: undefined;
	const validated = checkIntegrity(streams, allRead, dshLineage).map((stream): EndoEventStreamReadV0 => {
		const verified = stream.events.slice(0, stream.evidenceLength);
		const observed = stream.standing.watermark;
		let newestEventAtMs: number | null = null;
		let eventsDatedAfterRead = 0;
		for (const [index, event] of stream.events.entries()) {
			const time = Date.parse(event.at);
			if (time > readAtMs) eventsDatedAfterRead += 1;
			else if (allRead && index < stream.evidenceLength)
				newestEventAtMs = Math.max(newestEventAtMs ?? -Infinity, time);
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
			evidenceLength: allRead ? stream.evidenceLength : 0,
			whole: allRead && stream.standing.completeness === "complete",
			standing: {
				...stream.standing,
				verification: allRead ? "global" : "local",
				completeness: allRead
					? stream.standing.completeness
					: endoWeakestStandingV0([stream.standing.completeness, "incomplete-uncertain"]),
				watermark,
				freshness: { readAtMs, newestEventAtMs, eventsDatedAfterRead },
			},
		};
	});
	for (const stream of validated)
		for (const finding of stream.standing.findings) if (!findings.includes(finding)) findings.push(finding);
	return {
		evidence: true,
		coverage,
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
			...(findings.some((item) => item.code === "attachment-discovery-changed")
				? ["incomplete-uncertain" as const]
				: []),
			...(findings.some(
				(item) => item.code === "commitment-inventory-unavailable" || item.code === "format-witness-unavailable",
			)
				? ["incomplete-uncertain" as const]
				: []),
			...(findings.some(
				(item) => item.code === "attachment-directory-rejected" || item.code === "attachments-unavailable",
			)
				? ["unopenable" as const]
				: []),
		]),
	};
}

function decodeEvents(frames: readonly Uint8Array[]): EndoEventV0[] {
	const validator = createEndoEventStoreV0();
	return frames.map((frame) => validator.ingest(JSON.parse(DECODER.decode(frame))));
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
function checkIntegrity(
	streams: readonly EndoEventStreamReadV0[],
	allRead: boolean,
	dshLineage: ReturnType<typeof endoDshLegacyLineageVerifierV0> | undefined,
): EndoEventStreamReadV0[] {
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
		const ids = new Set(events.slice(0, read.evidenceLength).map((event) => event.id));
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
						(isDshImportProducerV0(event.producer)
							? dshLineage?.(standing.stream.attachmentId, event, parent.event) === true
							: ownerOf(parent.event.producer) === standing.stream.attachmentId)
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

export function endoEventStreamCursorV0(stream: EndoEventStreamReadV0, afterSequence: number): EndoEventStreamCursorV0 {
	if (
		!Number.isSafeInteger(afterSequence) ||
		afterSequence < 0 ||
		afterSequence > (stream.standing.watermark?.length ?? 0)
	)
		throw new TypeError("stream cursor is outside the verified prefix");
	return {
		stream: stream.standing.key,
		afterSequence,
		prefixSha256: prefixHash(stream.events, afterSequence),
	};
}

export function pageEndoEventStreamV0(stream: EndoEventStreamReadV0, cursor?: EndoEventStreamCursorV0, limit = 1_000) {
	const { key, completeness, watermark } = stream.standing;
	if (watermark === null) throw new TypeError(`stream ${key} was not read (${completeness}); it has no pages`);
	const pos = cursor?.afterSequence ?? 0;
	const end = watermark.length;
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
	if (stream === undefined || stream.standing.verification !== "global") return { state: "unavailable" };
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
	const read = readEndoEventStoreV0(root, { maxBytes });
	return read.evidence && read.format === "legacy-only"
		? endoSessionLogOfStreamV0(read.streams[0])
		: { state: "unavailable" };
}

export function endoStoreSessionLogV0(root: string, maxBytes?: number): EndoSessionLogReadV0 {
	const read = readEndoEventStoreV0(root, { maxBytes });
	if (!read.evidence || read.coverage.verification !== "global") return { state: "unavailable" };
	if (read.format === "legacy-only") return endoSessionLogOfStreamV0(read.streams[0]);
	if (read.streams.length === 0) return { state: "unavailable" };
	const sessionOwners = new Map<string, EndoEventStreamKeyV0>();
	const events: EndoEventV0[] = [];
	for (const stream of read.streams) {
		for (const event of stream.events.slice(0, stream.evidenceLength)) {
			const session = event.coordinates.sessionId;
			if (session !== undefined) {
				const previous = sessionOwners.get(session);
				if (previous !== undefined && previous !== stream.standing.key) return { state: "unavailable" };
				sessionOwners.set(session, stream.standing.key);
			}
			events.push(event);
		}
	}
	return {
		state: read.aggregate === "complete" ? "complete" : "partial",
		events,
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
	const verified = legacy?.events.slice(0, legacy.localLength) ?? [];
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
	return { ok: true, streams, coverage: read.coverage } as const;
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
			found.length > 0 ? "yes" : uncertain.length > 0 || read.coverage.verification !== "global" ? "unknown" : "no",
	} as const;
}

/** Counts physical records, not unique event identities or sends. */
export function endoCountStreamEventsV0(read: EndoEventStoreReadV0, matches: (event: EndoEventV0) => boolean) {
	const perStream: { stream: EndoEventStreamKeyV0; count: EndoStreamCountV0 }[] = [];
	if (!read.evidence || read.coverage.verification !== "global") {
		const total: EndoStreamCountV0 = {
			kind: "unavailable",
			coverage: read.coverage,
			reason: !read.evidence
				? "barrier"
				: read.format === "absent" || read.format === "legacy-uninitialised"
					? "absent"
					: "insufficient-coverage",
		};
		return { perStream, total };
	}
	const streams: EndoEventStreamKeyV0[] = [];
	const uncertainStreams: EndoEventStreamKeyV0[] = [];
	let count = 0;
	for (const { standing, events, evidenceLength } of [...read.streams].sort((a, b) =>
		segmentOrder(a.standing.key, b.standing.key),
	)) {
		const key = standing.key;
		const localCount = events.slice(0, evidenceLength).filter(matches).length;
		const exact = standing.completeness === "complete" && read.coverage.commitmentInventory === "verified";
		streams.push(key);
		count += localCount;
		if (!exact) uncertainStreams.push(key);
		perStream.push({
			stream: key,
			count: exact
				? { kind: "exact", count: localCount, streams: [key] }
				: { kind: "atLeast", count: localCount, streams: [key], uncertainStreams: [key] },
		});
	}
	const total: EndoStreamCountV0 =
		uncertainStreams.length === 0 && read.coverage.commitmentInventory === "verified"
			? { kind: "exact", count, streams }
			: { kind: "atLeast", count, streams, uncertainStreams };
	return { perStream, total };
}
