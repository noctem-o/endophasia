import { createHash, type Hash, randomUUID } from "node:crypto";
import { closeSync, fsyncSync, lstatSync, mkdtempSync, openSync, renameSync, rmSync } from "node:fs";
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

function readWatermark(directory: string, file: string) {
	const dir = lstatSync(directory, { throwIfNoEntry: false });
	if (dir === undefined) return null;
	if (!dir.isDirectory()) throw new EndoAttachmentCommittedLossErrorV0("the watermark directory is not a directory");
	const generation = endoLogGenerationV0(file);
	let bytes: Buffer;
	try {
		bytes = readEndoLogBytesV0(file, 4096, true);
	} catch (error) {
		if (error instanceof EndoLogUnreadableErrorV0 && error.code === "EAGAIN") throw error;
		throw new EndoAttachmentCommittedLossErrorV0("the watermark is missing or unreadable");
	}
	if (generation === null || generation !== endoLogGenerationV0(file)) throw new EndoLogUnreadableErrorV0("EAGAIN");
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
	return { watermark: value as Watermark, generation };
}

function inspect(logPath: string, observed: Buffer | null) {
	const directory = `${logPath}.commit`;
	const file = join(directory, "watermark");
	const commit = readWatermark(directory, file);
	const bytes = observed ?? Buffer.alloc(0);
	const prefixHash = createHash("sha256");
	const idsHash = createHash("sha256");
	if (commit === null) return { commit, bytes, directory, file, prefixHash, idsHash, prefixRead: null };
	const watermark = commit.watermark;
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

export function verifyEndoAttachmentCommitV0(path: string, bytes: Buffer | null): EndoAttachmentCommitCheckV0 {
	const { commit } = inspect(path, bytes);
	if (commit === null) return { evidenceBytes: bytes?.length ?? 0, evidenceFrames: null, diagnostic: "pre-watermark" };
	const { frameEnd, frameCount } = commit.watermark;
	return {
		evidenceBytes: frameEnd,
		evidenceFrames: frameCount,
		diagnostic: (bytes?.length ?? 0) > frameEnd ? "uncommitted-suffix" : null,
	};
}

export function openEndoAttachmentCommitV0(path: string, bytes: Buffer | null) {
	const { commit, directory, file, prefixHash, idsHash, prefixRead, bytes: observed } = inspect(path, bytes);
	const read: EndoFrameLogReadV0 = prefixRead ?? decodeEndoFrameLogV0(observed);
	let frameCount = read.frames.length;
	let frameEnd = commit?.watermark.frameEnd ?? observed.length - (read.tail?.bytes ?? 0);
	let frameDigest = frameEnd === 0 ? null : observed.subarray(frameEnd - 32, frameEnd).toString("hex");
	let generation = commit?.generation ?? null;
	const preWatermark = commit === null;
	const canEstablish = preWatermark && read.corruptAt === null;
	if (canEstablish) prefixHash.update(observed.subarray(0, frameEnd));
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
			(generation === null && lstatSync(directory, { throwIfNoEntry: false }) !== undefined)
		)
			throw new EndoAttachmentCommittedLossErrorV0("the live watermark generation changed");
	};

	const persist = (): void => {
		const watermark: Watermark = {
			schemaVersion: SCHEMA,
			frameEnd,
			frameCount,
			frameDigest,
			orderedEventIdsDigest: idsHash.copy().digest("hex"),
			prefixDigest: prefixHash.copy().digest("hex"),
		};
		const first = generation === null;
		assertCurrent();
		const stage = first ? mkdtempSync(`${directory}.tmp-`) : directory;
		const temp = join(stage, `.watermark-${randomUUID()}`);
		try {
			const fd = openSync(temp, "wx", 0o600);
			try {
				writeExactSyncV0(fd, Buffer.from(`${JSON.stringify(watermark)}\n`), temp);
				fsyncSync(fd);
				assertCurrent();
				renameSync(temp, first ? join(stage, "watermark") : file);
				const installed = endoLogGenerationV0(fd);
				syncEndoLogDirectoryV0(stage);
				if (first) {
					renameSync(stage, directory);
					const attachment = dirname(directory);
					const attachments = dirname(attachment);
					syncEndoLogDirectoryV0(attachment);
					syncEndoLogDirectoryV0(attachments);
					syncEndoLogDirectoryV0(dirname(attachments));
				}
				generation = installed;
				assertCurrent();
			} finally {
				closeSync(fd);
			}
		} finally {
			if (first) rmSync(stage, { recursive: true, force: true });
			else rmSync(temp, { force: true });
		}
	};

	return {
		read,
		preWatermark,
		writer: {
			assertCurrent,
			establish(syncLog: () => void, frames: Uint8Array[]) {
				if (generation !== null || !canEstablish) return;
				syncLog();
				digestFrameIds(idsHash, frames);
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
