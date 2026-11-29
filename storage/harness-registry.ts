/**
 * The durable harness registry: per configured attachment, the append-only history of runtime fingerprints, the
 * changes between them, capability evidence, capability states and operator notifications (protocol/harness.ts).
 *
 * One frame log per attachment at `root/harness/<attachment>/records.log`; each frame is the canonical JSON of
 * `{ kind, record }` with the record validated by its protocol validator on the way in and again on open. Open
 * behaviour matches the durable event store: a torn tail is truncated away and reported; a frame that fails its
 * digest seals the registry read-only; a frame that decodes but fails validation makes the registry unopenable (it is
 * never repaired, and nothing is truncated before every frame has validated). recovery() reports what a truncation cut
 * and where its bytes were preserved. Opened with `{ readOnly: true }`, the registry creates no directory, cuts
 * nothing, and refuses append. Nothing here interprets a runtime: the registry stores what the attachment service
 * decided.
 *
 * Host infrastructure: node:fs and protocol only. It imports no adapter and no runtime.
 */

import { mkdirSync } from "node:fs";
import {
	ENDO_HARNESS_REGISTRY_RECORD_VERSIONS_V0,
	type EndoCapabilityEvidenceV0,
	type EndoCapabilityStateV0,
	type EndoHarnessChangeRecordV0,
	type EndoHarnessFingerprintRecordV0,
	type EndoHarnessNotificationV0,
} from "../protocol/harness.ts";
import { isWellFormedKindV0 } from "../protocol/identity.ts";
import { isPlainJsonObjectV0 } from "../protocol/primitives.ts";
import { EndoSchemaVersionErrorV0, endoFirstUnknownKeyV0, readEndoVersionedV0 } from "../protocol/versioned.ts";
import { canonicalEndoJsonV0 } from "../runtime/contracts/canonical-json.ts";
import { assertEndoAttachmentLockV0, type EndoAttachmentLockHandleV0 } from "./attachment-lock.ts";
import {
	createEndoFrameLogV0,
	type EndoDurableStoreOptionsV0,
	type EndoFrameLogRecoveryV0,
	endoFrameLogRecoveryV0,
} from "./log.ts";
import { acquireEndoNumberedLockV0 } from "./numbered-lock.ts";
import { assertEndoStoreWriteAdmissionV0, withEndoStoreDirectoryAdmissionV0 } from "./store-format-write.ts";

/**
 * The record kinds the registry holds, each with the schema versions it may carry. A log is append-only and may hold
 * frames of several generations (a v0 fingerprint followed by a v1 one): each frame is read by the validator of the
 * version it declares and is never rewritten.
 */
const VERSIONS_OF_KIND = {
	fingerprint: ["endo.harness-fingerprint.v0", "endo.harness-fingerprint.v1"],
	change: ["endo.harness-change.v0", "endo.harness-change.v1"],
	evidence: ["endo.capability-evidence.v0"],
	state: ["endo.capability-state.v0"],
	notification: ["endo.harness-notification.v0"],
} as const satisfies Record<string, readonly string[]>;

export type EndoHarnessRegistryKindV0 = keyof typeof VERSIONS_OF_KIND;

export interface EndoHarnessRegistryRecordsV0 {
	fingerprint: EndoHarnessFingerprintRecordV0;
	change: EndoHarnessChangeRecordV0;
	evidence: EndoCapabilityEvidenceV0;
	state: EndoCapabilityStateV0;
	notification: EndoHarnessNotificationV0;
}

export type EndoHarnessRegistryRecoveryV0 = EndoFrameLogRecoveryV0;

export interface EndoHarnessRegistryV0 {
	readonly attachment: string;
	/**
	 * Append one validated record. Throws TypeError when invalid, when it names another attachment, when sealed, or when
	 * the registry is open read-only.
	 */
	append<K extends EndoHarnessRegistryKindV0>(kind: K, record: EndoHarnessRegistryRecordsV0[K]): void;
	appendIfMissing<K extends EndoHarnessRegistryKindV0>(kind: K, record: EndoHarnessRegistryRecordsV0[K]): void;
	entries(): {
		kind: EndoHarnessRegistryKindV0;
		record: EndoHarnessRegistryRecordsV0[EndoHarnessRegistryKindV0];
	}[];
	/** Every record of one kind, in append order. */
	list<K extends EndoHarnessRegistryKindV0>(kind: K): EndoHarnessRegistryRecordsV0[K][];
	/** The last record of one kind, or null. */
	last<K extends EndoHarnessRegistryKindV0>(kind: K): EndoHarnessRegistryRecordsV0[K] | null;
	/** Whether a record with this id is already stored (any kind). */
	has(id: string): boolean;
	recovery(): EndoHarnessRegistryRecoveryV0;
}

const decoder = new TextDecoder("utf-8", { fatal: true });

/** The attachment name is a dotted kind, so it is also a safe single path segment. */
export function endoHarnessRegistryDirectoryV0(root: string, attachment: string): string {
	if (!isWellFormedKindV0(attachment)) throw new TypeError("attachment must be a well-formed dotted kind");
	return `${root}/harness/${attachment}`;
}

/** Open (or create) the registry of one attachment under `root`. */
export function openEndoHarnessRegistryV0(
	root: string,
	attachment: string,
	options: EndoDurableStoreOptionsV0 & { lock?: EndoAttachmentLockHandleV0 } = {},
): EndoHarnessRegistryV0 {
	const readOnly = options.readOnly === true;
	const directory = endoHarnessRegistryDirectoryV0(root, attachment);
	const assertAttachment = () => {
		if (options.lock !== undefined) assertEndoAttachmentLockV0(root, attachment, options.lock);
	};
	const rewrite = (record?: Parameters<typeof rewriteRegistry>[3]) => {
		assertAttachment();
		withEndoStoreDirectoryAdmissionV0(root, () => mkdirSync(directory, { recursive: true }));
		return rewriteRegistry(
			directory,
			attachment,
			() => {
				assertEndoStoreWriteAdmissionV0(root);
				assertAttachment();
			},
			record,
		);
	};
	let current = registrySnapshot(directory, attachment, readOnly, false);
	if (!readOnly && current.recovery().truncated) {
		current = rewrite();
	}
	const append = <K extends EndoHarnessRegistryKindV0>(
		kind: K,
		record: EndoHarnessRegistryRecordsV0[K],
		ifMissing: boolean,
	) => {
		if (readOnly) throw new TypeError("the harness registry is open read-only");
		if (current.recovery().sealed)
			throw new TypeError(
				`the harness registry is sealed: frame ${current.recovery().corruptAt} failed verification`,
			);
		current = rewrite({ kind, record, ifMissing });
	};
	return {
		attachment,
		append: (kind, record) => append(kind, record, false),
		appendIfMissing: (kind, record) => append(kind, record, true),
		entries: () => current.entries(),
		list: (kind) => current.list(kind),
		last: (kind) => current.last(kind),
		has: (id) => current.has(id),
		recovery: () => current.recovery(),
	};
}

function rewriteRegistry(
	directory: string,
	attachment: string,
	assertWritable: () => void,
	append?: {
		kind: EndoHarnessRegistryKindV0;
		record: EndoHarnessRegistryRecordsV0[EndoHarnessRegistryKindV0];
		ifMissing: boolean;
	},
) {
	const release = acquireEndoNumberedLockV0(directory, "records.lock", { waitMs: 1_000 });
	if (typeof release !== "function") throw new TypeError(`harness registry lock ${release}: ${directory}`);
	try {
		assertWritable();
		const current = registrySnapshot(directory, attachment, false);
		if (append !== undefined) current.append(append.kind, append.record, append.ifMissing);
		return current;
	} finally {
		release();
	}
}

function registrySnapshot(directory: string, attachment: string, readOnly: boolean, recover = !readOnly) {
	const log = createEndoFrameLogV0(`${directory}/records.log`, { readOnly });
	const read = log.read();
	const { frames } = read;

	const records: { kind: EndoHarnessRegistryKindV0; record: { id?: string } }[] = [];
	const ids = new Map<string, Uint8Array>();

	const admit = (kind: unknown, record: unknown): { kind: EndoHarnessRegistryKindV0; record: { id?: string } } => {
		if (typeof kind !== "string" || !Object.hasOwn(VERSIONS_OF_KIND, kind)) {
			throw new TypeError("unknown harness registry record kind");
		}
		// The record's declared version selects its validator; the kind the frame names must be that version's kind.
		const read = readEndoVersionedV0(ENDO_HARNESS_REGISTRY_RECORD_VERSIONS_V0, record);
		if (!read.ok)
			throw new EndoSchemaVersionErrorV0({ ...read, message: `not a valid ${kind} record (${read.message})` });
		if (!(VERSIONS_OF_KIND[kind as EndoHarnessRegistryKindV0] as readonly string[]).includes(read.schemaVersion))
			throw new TypeError(`a ${read.schemaVersion} record is not a ${kind} record`);
		const validated = read.value as { attachment?: string; id?: string };
		if (validated.attachment !== attachment) throw new TypeError(`the ${kind} record names another attachment`);
		return { kind: kind as EndoHarnessRegistryKindV0, record: validated };
	};

	for (const frame of frames) {
		let parsed: unknown;
		try {
			parsed = JSON.parse(decoder.decode(frame));
		} catch {
			throw new TypeError("a harness registry frame does not decode as UTF-8 JSON; the registry cannot be opened");
		}
		// A frame is exactly `{ kind, record }`; the writer emits nothing else.
		if (!isPlainJsonObjectV0(parsed) || endoFirstUnknownKeyV0(parsed as object, ["kind", "record"]) !== undefined)
			throw new TypeError("a harness registry frame is not exactly { kind, record }; the registry cannot be opened");
		const { kind, record } = parsed as { kind?: unknown; record?: unknown };
		const entry = admit(kind, record);
		if (entry.record.id !== undefined && ids.has(entry.record.id))
			throw new TypeError(`duplicate record id ${entry.record.id}`);
		records.push(entry);
		if (entry.record.id !== undefined) ids.set(entry.record.id, frame);
	}

	// Only now, with every remaining frame validated, is a torn tail cut.
	const discarded = read.truncated && recover ? log.truncateTo(frames.length) : null;
	const recovery = endoFrameLogRecoveryV0(read, readOnly, discarded);

	return {
		attachment,
		append<K extends EndoHarnessRegistryKindV0>(
			kind: K,
			record: EndoHarnessRegistryRecordsV0[K],
			ifMissing: boolean,
		) {
			if (readOnly) throw new TypeError("the harness registry is open read-only");
			if (recovery.sealed) {
				throw new TypeError(`the harness registry is sealed: frame ${recovery.corruptAt} failed verification`);
			}
			const entry = admit(kind, record);
			const text = canonicalEndoJsonV0(entry);
			const bytes = Buffer.from(text, "utf8");
			const existing = entry.record.id === undefined ? undefined : ids.get(entry.record.id);
			if (existing !== undefined) {
				if (ifMissing && bytes.equals(existing)) return;
				throw new TypeError(`duplicate record id ${entry.record.id}`);
			}
			// Stored as a plain JSON copy: later changes to the caller's object never reach the registry.
			log.append(bytes);
			records.push(JSON.parse(text));
			if (entry.record.id !== undefined) ids.set(entry.record.id, bytes);
		},
		entries: (): ReturnType<EndoHarnessRegistryV0["entries"]> => JSON.parse(JSON.stringify(records)),
		list<K extends EndoHarnessRegistryKindV0>(kind: K): EndoHarnessRegistryRecordsV0[K][] {
			return records.filter((entry) => entry.kind === kind).map((entry) => JSON.parse(JSON.stringify(entry.record)));
		},
		last<K extends EndoHarnessRegistryKindV0>(kind: K): EndoHarnessRegistryRecordsV0[K] | null {
			for (let index = records.length - 1; index >= 0; index -= 1) {
				const entry = records[index]!;
				if (entry.kind === kind) return JSON.parse(JSON.stringify(entry.record));
			}
			return null;
		},
		has(id: string) {
			return ids.has(id);
		},
		recovery() {
			return JSON.parse(JSON.stringify(recovery));
		},
	};
}
