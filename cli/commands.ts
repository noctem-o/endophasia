/**
 * Phase 12 — the thin CLI commands (README "## Phase 12 — Operational substrate &
 * integration", work item: "cli/"). Each command takes its raw argv tail, operates on one
 * root directory through the storage/ host layer, and prints exactly one canonical-JSON
 * document to stdout. Nothing above the host layer is imported: the commands see only
 * `node:fs` (sync), the canonical-JSON contract, and the durable stores.
 *
 * Misuse — a missing argument, a flag with no value, a non-integer number, a missing or
 * non-JSON file, a sealed or dead store, a record that fails its validator — throws
 * TypeError with an operator-readable message; cli/index.ts turns any throw into a one-line
 * stderr error and exit code 1. The commands never repair: what a store refuses is
 * reported, not fixed. The reporting commands (`status`, `events`, `ledger`, `artifacts`) open
 * every store read-only: they create no directory and cut no torn tail, so running one beside
 * a live writer cannot change what that writer is appending to.
 */
import { existsSync, readFileSync } from "node:fs";
import { validateEndoEventV0 } from "../protocol/event.ts";
import { canonicalEndoJsonV0 } from "../runtime/contracts/canonical-json.ts";
import { createEndoArtifactStoreV0 } from "../storage/artifacts.ts";
import { createEndoDurableEventStoreV0 } from "../storage/event-store.ts";
import { endoEventStreamCursorV0, pageEndoEventStreamV0, readEndoEventStoreV0 } from "../storage/event-store-read.ts";
import { endoEventStreamKeyV0 } from "../storage/event-stream-path.ts";
import { createEndoDurableEvidenceLedgerV0 } from "../storage/ledger.ts";
import { hasEndoStoreSentinelV0, inspectEndoStoreBarrierV0 } from "../storage/store-format.ts";
import { attachEndoEventStoreWriterV0 } from "../storage/store-format-write.ts";
import { announceEndoRootV0, takeEndoRootV0 } from "./root-args.ts";

/** The open mode of every reporting command. */
const READ_ONLY = { readOnly: true } as const;

/** Read one value from a UTF-8 file; the file must contain parseable JSON. */
function readJsonValueV0(file: string): unknown {
	let text: string;
	try {
		text = readFileSync(file, "utf8");
	} catch {
		throw new TypeError(`cannot read ${file}`);
	}
	try {
		return JSON.parse(text);
	} catch {
		throw new TypeError(`${file} does not contain JSON`);
	}
}

/** Parse one integer flag value: a non-negative integer, or a TypeError. */
function intFlagV0(flag: string, value: string): number {
	const parsed = Number(value);
	if (!Number.isInteger(parsed) || parsed < 0) throw new TypeError(`${flag} must be a non-negative integer`);
	return parsed;
}

/** `status <root>` — the event log, the ledger layer (when a ledger exists), and artifact digests. */
export function statusCommand(argv: readonly string[]): void {
	const taken = takeEndoRootV0(argv, 0);
	const root = taken.root;
	if (taken.rest.length > 0) throw new TypeError("usage: endo status [<root> | --root dir]");
	announceEndoRootV0(taken);
	const read = readEndoEventStoreV0(root);
	const streamAware =
		!read.evidence ||
		(read.format !== "legacy-only" && read.format !== "absent" && read.format !== "legacy-uninitialised");
	let legacyEvents: { length: number | null; recovery: unknown };
	if (streamAware) {
		const legacy = read.evidence ? read.streams.find(({ standing }) => standing.key === "legacy") : undefined;
		legacyEvents = {
			length: legacy?.standing.watermark?.length ?? null,
			recovery: legacy?.standing.recovery ?? null,
		};
	} else {
		const events = createEndoDurableEventStoreV0(root, READ_ONLY);
		try {
			legacyEvents = { length: events.length, recovery: events.recovery() };
		} finally {
			events.close();
		}
	}

	const metaFile = `${root}/ledger/ledger.meta.json`;
	let ledger: Record<string, unknown> | null = null;
	if (existsSync(metaFile)) {
		const meta = readJsonValueV0(metaFile) as { id?: unknown; experiment?: unknown };
		const opened = createEndoDurableEvidenceLedgerV0(root, meta.id, meta.experiment, READ_ONLY);
		ledger = { ...opened.replay(), recovery: opened.recovery() };
		opened.close();
	}

	const artifacts = createEndoArtifactStoreV0(root, READ_ONLY).list();
	console.log(
		canonicalEndoJsonV0({
			events: legacyEvents,
			...(!read.evidence
				? {
						format: read.format,
						coverage: read.coverage,
						aggregate: "unavailable",
						unavailable: {
							reason: read.reason,
							barrierFinding: read.barrierFinding,
							streamsPresent: read.streamsPresent,
						},
					}
				: streamAware
					? {
							format: read.format,
							coverage: read.coverage,
							aggregate: read.aggregate,
							discoveryComplete: read.discoveryComplete,
							eventStreams: read.streams.map((stream) => ({
								key: stream.standing.key,
								completeness: stream.standing.completeness,
								localCompleteness: stream.standing.localCompleteness,
								verification: stream.standing.verification,
								evidenceLength: stream.evidenceLength,
								recovery: stream.standing.recovery,
								watermark: stream.standing.watermark,
								freshness: stream.standing.freshness,
								reason: stream.standing.reason,
								findings: stream.standing.findings,
							})),
							findings: read.findings,
						}
					: {}),
			...(ledger === null ? {} : { ledger }),
			artifacts,
		}),
	);
	if (!read.evidence) process.exitCode = 2;
}

/** `events <root> [--limit n] [--after sequence]` — a forward page of the durable event log. */
export function eventsCommand(argv: readonly string[]): void {
	const taken = takeEndoRootV0(argv, 0, new Set(["--limit", "--after", "--stream"]));
	const root = taken.root;
	const args = taken.rest;
	let limit: number | undefined;
	let afterSequence: number | undefined;
	let stream: string | undefined;
	while (args.length > 0) {
		const flag = args.shift()!;
		const value = args.shift();
		if (value === undefined) throw new TypeError(`the flag ${flag} needs a value`);
		if (flag === "--limit") limit = intFlagV0(flag, value);
		else if (flag === "--after") afterSequence = intFlagV0(flag, value);
		else if (flag === "--stream") stream = value;
		else throw new TypeError(`unknown flag ${flag}`);
	}
	announceEndoRootV0(taken);
	const format = inspectEndoStoreBarrierV0(root);
	if (
		hasEndoStoreSentinelV0(format) ||
		format.state === "format-barrier-broken" ||
		format.state === "initialising" ||
		format.state === "barrier-contended" ||
		(stream !== undefined && stream !== "legacy")
	) {
		const id =
			stream === undefined || stream === "legacy"
				? { kind: "legacy" as const }
				: { kind: "attachment" as const, attachmentId: stream.replace(/^attachment:/, "") };
		const read = readEndoEventStoreV0(root, { only: id.kind === "attachment" ? [{ kind: "legacy" }, id] : [id] });
		if (!read.evidence)
			throw new TypeError(`event streams are unavailable: ${read.reason}; nothing was read as evidence`);
		const key = endoEventStreamKeyV0(id);
		const selected = read.streams.find(({ standing }) => standing.key === key);
		if (selected === undefined) throw new TypeError(`unknown event stream ${stream}`);
		const watermark = selected.standing.watermark;
		if (stream === undefined && (watermark === null || read.legacySealVerified !== true))
			throw new TypeError(
				"no verified legacy stream is available; select an attachment with --stream attachment:<id>",
			);
		const offset = afterSequence ?? 0;
		const position = stream === undefined && watermark !== null ? Math.min(offset, watermark.length) : offset;
		const page = pageEndoEventStreamV0(selected, endoEventStreamCursorV0(selected, position), limit);
		console.log(
			canonicalEndoJsonV0(
				stream === undefined
					? {
							schemaVersion: "endo.record-page.v0",
							order: "ascending",
							events: page.events,
							nextAfterSequence: offset + page.events.length,
							standing: page.standing,
							coverage: read.coverage,
						}
					: { ...page, coverage: read.coverage },
			),
		);
		return;
	}
	const store = createEndoDurableEventStoreV0(root, READ_ONLY);
	const page = store.page({
		...(limit === undefined ? {} : { limit }),
		...(afterSequence === undefined ? {} : { afterSequence }),
	});
	store.close();
	console.log(canonicalEndoJsonV0(page));
}

/** `ingest <root> <file>` — ingest one endo.event.v0 from a JSON file; prints the stored event. */
export function ingestCommand(argv: readonly string[]): void {
	const taken = takeEndoRootV0(argv, 1, new Set(["--attachment"]));
	const root = taken.root;
	let file: string | undefined;
	let attachment = "endo.ingest";
	for (let index = 0; index < taken.rest.length; index += 1) {
		const arg = taken.rest[index]!;
		if (arg === "--attachment") {
			attachment = taken.rest[++index] ?? "";
			if (attachment.length === 0 || attachment.startsWith("--")) throw new TypeError("--attachment needs a value");
		} else if (arg.startsWith("--") || file !== undefined) {
			throw new TypeError("usage: endo ingest [<root> | --root dir] [--attachment id] <file>");
		} else file = arg;
	}
	if (file === undefined) throw new TypeError("usage: endo ingest [<root> | --root dir] [--attachment id] <file>");
	announceEndoRootV0(taken);
	const value = validateEndoEventV0(readJsonValueV0(file));
	if (value === null) throw new TypeError("ingest requires a valid endo.event.v0 record");
	if (value.producer !== "endo.ingest") throw new TypeError("ingest requires producer endo.ingest");
	if (/^endo\.event\.dsh-(native|checkpoint|lifecycle)\./.test(value.id))
		throw new TypeError("ingest cannot use a reserved DSH event id");
	const writer = attachEndoEventStoreWriterV0(root, attachment, { onAbsent: "refuse" });
	try {
		console.log(canonicalEndoJsonV0(writer.store.ingest(value)));
	} finally {
		writer.close();
	}
}

/** `ledger <root>` — the ledger's replay classification and its full record list. */
export function ledgerCommand(argv: readonly string[]): void {
	const taken = takeEndoRootV0(argv, 0);
	const root = taken.root;
	if (taken.rest.length > 0) throw new TypeError("usage: endo ledger [<root> | --root dir]");
	announceEndoRootV0(taken);
	const metaFile = `${root}/ledger/ledger.meta.json`;
	if (!existsSync(metaFile)) throw new TypeError(`no durable ledger under ${root}`);
	const meta = readJsonValueV0(metaFile) as { id?: unknown; experiment?: unknown };
	const opened = createEndoDurableEvidenceLedgerV0(root, meta.id, meta.experiment, READ_ONLY);
	const replay = opened.replay();
	const recovery = opened.recovery();
	const ledger = opened.ledger();
	opened.close();
	console.log(canonicalEndoJsonV0({ replay, recovery, ledger }));
}

/** `artifacts <root>` — the stored artifact digests, ascending. */
export function artifactsCommand(argv: readonly string[]): void {
	const taken = takeEndoRootV0(argv, 0);
	const root = taken.root;
	if (taken.rest.length > 0) throw new TypeError("usage: endo artifacts [<root> | --root dir]");
	announceEndoRootV0(taken);
	console.log(canonicalEndoJsonV0(createEndoArtifactStoreV0(root, READ_ONLY).list()));
}
