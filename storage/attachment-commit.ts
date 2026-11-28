import { createHash, type Hash, randomUUID } from "node:crypto";
import { closeSync, fsyncSync, lstatSync, mkdtempSync, opendirSync, openSync, renameSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { sha256HexV0 } from "../runtime/contracts/canonical-json.ts";
import {
	decodeEndoFrameLogV0,
	type EndoFrameLogReadV0,
	EndoLogUnreadableErrorV0,
	endoLogGenerationV0,
	readEndoLogBytesV0,
	syncEndoLogDirectoryV0,
	writeExactSyncV0,
} from "./log.ts";

const SCHEMA = "endo.attachment-commit.v0";
const decoder = new TextDecoder("utf-8", { fatal: true });
const hexDigest = (value: unknown): value is string => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);

interface Watermark {
	schemaVersion: typeof SCHEMA;
	frameEnd: number;
	frameCount: number;
	frameDigest: string | null;
	orderedEventIdsDigest: string;
	prefixDigest: string;
}

export interface EndoAttachmentCommitCheckV0 {
	evidenceBytes: number;
	evidenceFrames: number | null;
	diagnostic: "pre-watermark" | "uncommitted-suffix" | null;
}

export class EndoAttachmentCommittedLossErrorV0 extends TypeError {
	constructor(reason: string) {
		super(`attachment committed evidence cannot be verified: ${reason}`);
		this.name = "EndoAttachmentCommittedLossErrorV0";
	}
}

function digestId(hash: Hash, id: string): void {
	hash.update(JSON.stringify(id)).update("\n");
}

function digestFrameIds(hash: Hash, frames: Uint8Array[]): void {
	for (const frame of frames) {
		const event = JSON.parse(decoder.decode(frame));
		if (event === null || typeof event !== "object" || typeof event.id !== "string")
			throw new TypeError("the event frame has no string ID");
		digestId(hash, event.id);
	}
}

function readCommitmentFile(file: string, required: boolean, label: "watermark" | "receipt") {
	let bytes: Buffer;
	let generation: string | null;
	try {
		generation = endoLogGenerationV0(file);
		if (generation === null && !required) return null;
		bytes = readEndoLogBytesV0(file, 4096, true);
		if (generation === null || generation !== endoLogGenerationV0(file)) throw new EndoLogUnreadableErrorV0("EAGAIN");
	} catch (error) {
		if (error instanceof EndoLogUnreadableErrorV0 && error.code === "EAGAIN") throw error;
		throw new EndoAttachmentCommittedLossErrorV0(`the ${label} is missing or unreadable`);
	}
	return { bytes, generation };
}

function parseWatermark(bytes: Buffer): Watermark {
	let value: Partial<Watermark> | null;
	try {
		value = JSON.parse(decoder.decode(bytes));
	} catch {
		throw new EndoAttachmentCommittedLossErrorV0("the watermark is invalid");
	}
	if (
		value === null ||
		value.schemaVersion !== SCHEMA ||
		typeof value.frameEnd !== "number" ||
		!Number.isSafeInteger(value.frameEnd) ||
		value.frameEnd < 0 ||
		typeof value.frameCount !== "number" ||
		!Number.isSafeInteger(value.frameCount) ||
		value.frameCount < 0 ||
		(value.frameEnd === 0) !== (value.frameCount === 0) ||
		(value.frameCount === 0 ? value.frameDigest !== null : !hexDigest(value.frameDigest)) ||
		!hexDigest(value.prefixDigest) ||
		!hexDigest(value.orderedEventIdsDigest)
	)
		throw new EndoAttachmentCommittedLossErrorV0("the watermark is invalid");
	return value as Watermark;
}

function inspect(logPath: string, observed: Buffer | null, receiptFile: string) {
	const directory = `${logPath}.commit`;
	const file = join(directory, "watermark");
	const dir = lstatSync(directory, { throwIfNoEntry: false });
	if (dir !== undefined && !dir.isDirectory())
		throw new EndoAttachmentCommittedLossErrorV0("the watermark directory is not a directory");
	if (lstatSync(dirname(receiptFile), { throwIfNoEntry: false })?.isDirectory() !== true)
		throw new EndoAttachmentCommittedLossErrorV0("the receipt directory is missing or invalid");
	const local = dir === undefined ? null : readCommitmentFile(file, true, "watermark");
	const receipt = readCommitmentFile(receiptFile, false, "receipt");
	if (
		(local?.generation ?? null) !== endoLogGenerationV0(file) ||
		(receipt?.generation ?? null) !== endoLogGenerationV0(receiptFile)
	)
		throw new EndoLogUnreadableErrorV0("EAGAIN");
	const bytes = observed ?? Buffer.alloc(0);
	const prefixHash = createHash("sha256");
	const idsHash = createHash("sha256");
	if (local === null && receipt === null)
		return { commit: null, bytes, directory, file, prefixHash, idsHash, prefixRead: null };
	if (local === null || receipt === null || !local.bytes.equals(receipt.bytes))
		throw new EndoAttachmentCommittedLossErrorV0("the watermark and independent receipt do not agree");
	const watermark = parseWatermark(local.bytes);
	const commit = { watermark, generation: local.generation, receiptGeneration: receipt.generation };
	if (bytes.length < watermark.frameEnd)
		throw new EndoAttachmentCommittedLossErrorV0(
			observed === null ? "the committed log is missing" : "the log is shorter than its committed end",
		);
	const prefix = bytes.subarray(0, watermark.frameEnd);
	prefixHash.update(prefix);
	if (prefixHash.copy().digest("hex") !== watermark.prefixDigest)
		throw new EndoAttachmentCommittedLossErrorV0("the committed log prefix differs from the watermark");
	const prefixRead = decodeEndoFrameLogV0(prefix);
	if (
		prefixRead.truncated ||
		prefixRead.corruptAt !== null ||
		prefixRead.frames.length !== watermark.frameCount ||
		(prefix.length === 0 ? null : prefix.subarray(-32).toString("hex")) !== watermark.frameDigest
	)
		throw new EndoAttachmentCommittedLossErrorV0("the committed frame boundary or digest does not match");
	try {
		digestFrameIds(idsHash, prefixRead.frames);
	} catch {
		throw new EndoAttachmentCommittedLossErrorV0("the committed event IDs cannot be decoded");
	}
	if (idsHash.copy().digest("hex") !== watermark.orderedEventIdsDigest)
		throw new EndoAttachmentCommittedLossErrorV0("the ordered committed event IDs differ from the watermark");
	return { commit, bytes, directory, file, prefixHash, idsHash, prefixRead };
}

export function endoAttachmentCommitGenerationV0(path: string): string | null {
	const directory = `${path}.commit`;
	const info = lstatSync(directory, { throwIfNoEntry: false });
	if (info === undefined) return null;
	if (!info.isDirectory()) return "invalid-watermark-directory";
	return endoLogGenerationV0(join(directory, "watermark")) ?? "missing-watermark";
}

export function verifyEndoAttachmentCommitV0(
	path: string,
	bytes: Buffer | null,
	receiptPath: string,
): EndoAttachmentCommitCheckV0 {
	const { commit } = inspect(path, bytes, receiptPath);
	if (commit === null) return { evidenceBytes: bytes?.length ?? 0, evidenceFrames: null, diagnostic: "pre-watermark" };
	const { frameEnd, frameCount } = commit.watermark;
	return {
		evidenceBytes: frameEnd,
		evidenceFrames: frameCount,
		diagnostic: (bytes?.length ?? 0) > frameEnd ? "uncommitted-suffix" : null,
	};
}

export function openEndoAttachmentCommitV0(
	path: string,
	bytes: Buffer | null,
	receiptPath: string,
	assertWritable?: () => void,
) {
	const {
		commit,
		directory,
		file,
		prefixHash,
		idsHash,
		prefixRead,
		bytes: observed,
	} = inspect(path, bytes, receiptPath);
	if (assertWritable !== undefined && commit === null && bytes !== null)
		throw new EndoAttachmentCommittedLossErrorV0("the existing log has no watermark or independent receipt");
	const read: EndoFrameLogReadV0 = prefixRead ?? decodeEndoFrameLogV0(observed);
	let frameCount = commit?.watermark.frameCount ?? 0;
	let frameEnd = commit?.watermark.frameEnd ?? 0;
	let frameDigest = commit?.watermark.frameDigest ?? null;
	let generation = commit?.generation ?? null;
	let receiptGeneration = commit?.receiptGeneration ?? null;
	const preWatermark = commit === null;
	if (commit !== null && observed.length > frameEnd) {
		const suffix = observed.subarray(frameEnd);
		const suffixRead = decodeEndoFrameLogV0(suffix);
		read.truncated = suffixRead.truncated;
		read.tail = suffixRead.tail;
		read.uncommittedTail = { bytes: suffix.length, sha256: sha256HexV0(suffix) };
	}

	const assertCurrent = (): void => {
		if (
			generation !== endoLogGenerationV0(file) ||
			receiptGeneration !== endoLogGenerationV0(receiptPath) ||
			(generation === null && lstatSync(directory, { throwIfNoEntry: false }) !== undefined)
		)
			throw new EndoAttachmentCommittedLossErrorV0("the live watermark or receipt generation changed");
	};

	const persist = (): void => {
		if (assertWritable === undefined) throw new TypeError("the attachment commitment is open read-only");
		const watermark: Watermark = {
			schemaVersion: SCHEMA,
			frameEnd,
			frameCount,
			frameDigest,
			orderedEventIdsDigest: idsHash.copy().digest("hex"),
			prefixDigest: prefixHash.copy().digest("hex"),
		};
		const content = Buffer.from(`${JSON.stringify(watermark)}\n`);
		const first = generation === null;
		assertWritable();
		assertCurrent();
		const stage = first ? mkdtempSync(`${directory}.tmp-`) : directory;
		const temp = join(stage, `.watermark-${randomUUID()}`);
		try {
			const fd = openSync(temp, "wx", 0o600);
			try {
				writeExactSyncV0(fd, content, temp);
				fsyncSync(fd);
				assertWritable();
				assertCurrent();
				renameSync(temp, first ? join(stage, "watermark") : file);
				const installed = endoLogGenerationV0(fd);
				syncEndoLogDirectoryV0(stage);
				if (first) {
					assertWritable();
					assertCurrent();
					renameSync(stage, directory);
					const attachment = dirname(directory);
					const attachments = dirname(attachment);
					syncEndoLogDirectoryV0(attachment);
					syncEndoLogDirectoryV0(attachments);
					syncEndoLogDirectoryV0(dirname(attachments));
				}
				generation = installed;
			} finally {
				closeSync(fd);
			}
		} finally {
			if (first) rmSync(stage, { recursive: true, force: true });
			else rmSync(temp, { force: true });
		}
		const receiptDirectory = dirname(receiptPath);
		const stagedReceipt = join(receiptDirectory, `.receipt-${randomUUID()}`);
		try {
			const fd = openSync(stagedReceipt, "wx", 0o600);
			try {
				writeExactSyncV0(fd, content, stagedReceipt);
				fsyncSync(fd);
				assertWritable();
				assertCurrent();
				renameSync(stagedReceipt, receiptPath);
				receiptGeneration = endoLogGenerationV0(fd);
				syncEndoLogDirectoryV0(receiptDirectory);
			} finally {
				closeSync(fd);
			}
		} finally {
			rmSync(stagedReceipt, { force: true });
		}
		assertWritable();
		assertCurrent();
	};

	return {
		read,
		preWatermark,
		writer: {
			assertCurrent,
			establish() {
				if (generation !== null) return;
				const attachment = opendirSync(dirname(path));
				try {
					for (let entry = attachment.readSync(); entry !== null; entry = attachment.readSync())
						if (entry.name !== "attachment.lock")
							throw new EndoAttachmentCommittedLossErrorV0("the unenrolled attachment is not empty");
				} finally {
					attachment.closeSync();
				}
				persist();
			},
			append(frame: Buffer, id: string) {
				frameCount += 1;
				frameEnd += frame.length;
				frameDigest = frame.subarray(-32).toString("hex");
				prefixHash.update(frame);
				digestId(idsHash, id);
				persist();
			},
		},
	};
}
