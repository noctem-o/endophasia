import { randomUUID } from "node:crypto";
import { closeSync, fsyncSync, lstatSync, mkdirSync, opendirSync, openSync, renameSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { isWellFormedKindV0 } from "../protocol/identity.ts";
import { sha256HexV0 } from "../runtime/contracts/canonical-json.ts";
import { readEndoLogBytesV0, syncEndoLogDirectoryV0, writeExactSyncV0 } from "./log.ts";

export const ENDO_COMMITMENT_INVENTORY_V0 = "attachment-commitments";
const GENESIS = "FORMAT";
const TEMP = /^(?:\.format-|\.receipt-)[0-9a-f-]{36}$/;
const genesis = (raw: string) => `endo.attachment-inventory.v0 ${sha256HexV0(raw)}\n`;

export function commitmentInventoryDirectoryV0(root: string): string {
	return join(root, "events", ENDO_COMMITMENT_INVENTORY_V0);
}

export function endoAttachmentReceiptPathV0(root: string, attachmentId: string): string {
	if (!isWellFormedKindV0(attachmentId)) throw new TypeError("attachment must be a well-formed dotted kind");
	return join(commitmentInventoryDirectoryV0(root), attachmentId);
}

export function assertEndoCommitmentInventoryV0(root: string, sentinelRaw: string): void {
	const dir = commitmentInventoryDirectoryV0(root);
	const message = "the store commitment inventory is missing, unreadable or does not match its format sentinel";
	let observed: Buffer;
	try {
		if (lstatSync(dir, { throwIfNoEntry: false })?.isDirectory() !== true) throw new TypeError("not a directory");
		observed = readEndoLogBytesV0(join(dir, GENESIS), 4096, true);
	} catch (cause) {
		throw new TypeError(message, { cause });
	}
	if (!observed.equals(Buffer.from(genesis(sentinelRaw)))) throw new TypeError(message);
}

export function readEndoCommitmentInventoryV0(root: string, sentinelRaw: string, cap: number) {
	assertEndoCommitmentInventoryV0(root, sentinelRaw);
	const entries = opendirSync(commitmentInventoryDirectoryV0(root));
	const included: string[] = [];
	try {
		for (let entry = entries.readSync(); entry !== null; entry = entries.readSync()) {
			if (entry.name === GENESIS || TEMP.test(entry.name)) continue;
			if (!isWellFormedKindV0(entry.name) || !entry.isFile())
				throw new TypeError("the store commitment inventory contains an invalid receipt");
			if (included.length >= cap) return { included, next: entry.name };
			included.push(entry.name);
		}
		return { included, next: null };
	} finally {
		entries.closeSync();
	}
}

export function endoEmptyCommitmentPreparationV0(root: string): boolean {
	const path = commitmentInventoryDirectoryV0(root);
	if (lstatSync(path, { throwIfNoEntry: false })?.isDirectory() !== true) return false;
	const entries = opendirSync(path);
	try {
		for (let entry = entries.readSync(); entry !== null; entry = entries.readSync()) {
			if (!entry.isFile() || (entry.name !== GENESIS && !TEMP.test(entry.name))) return false;
		}
		return true;
	} finally {
		entries.closeSync();
	}
}

export function prepareEndoCommitmentInventoryV0(root: string, sentinelRaw: string, assertHeld: () => void): void {
	const dir = commitmentInventoryDirectoryV0(root);
	assertHeld();
	if (lstatSync(dir, { throwIfNoEntry: false }) === undefined) mkdirSync(dir);
	if (!endoEmptyCommitmentPreparationV0(root))
		throw new TypeError("cannot replace a store commitment inventory that has receipts");
	const temp = join(dir, `.format-${randomUUID()}`);
	try {
		const fd = openSync(temp, "wx", 0o600);
		try {
			writeExactSyncV0(fd, Buffer.from(genesis(sentinelRaw)), temp);
			fsyncSync(fd);
		} finally {
			closeSync(fd);
		}
		assertHeld();
		renameSync(temp, join(dir, GENESIS));
		syncEndoLogDirectoryV0(dir);
		syncEndoLogDirectoryV0(dirname(dir));
	} finally {
		rmSync(temp, { force: true });
	}
}
