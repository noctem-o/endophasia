import { randomUUID } from "node:crypto";
import {
	type BigIntStats,
	closeSync,
	constants,
	fchmodSync,
	fstatSync,
	fsyncSync,
	linkSync,
	lstatSync,
	opendirSync,
	openSync,
	readSync,
	statSync,
	unlinkSync,
	writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import {
	ENDO_FORMAT_TEMP_V0,
	ENDO_WITNESS_TEMP_V0,
	endoStoreFormatPathsV0,
	inspectEndoStoreBarrierV0,
} from "./store-format.ts";
import {
	decodeEndoStoreIdentityV0,
	ENDO_STORE_IDENTITY_MAX_BYTES_V0,
	type EndoStoreIdentityReceiptV0,
	type EndoStoreIdentityV0,
	encodeEndoStoreIdentityV0,
	endoStoreIdentityReceiptV0,
	readEndoStoreIdentityReceiptV0,
} from "./store-identity-encoding.ts";

export const ENDO_STORE_IDENTITY_NAME_V0 = "STORE-IDENTITY";
const RESIDUE_PREFIX = `.${ENDO_STORE_IDENTITY_NAME_V0}.`;
const RESIDUE_GUIDANCE =
	"Stop all adopters and writers. Inspect identity staging offline; preserve evidence and remove only an independently verified stage/alias from the identity namespace. Do not promote a stage. Retry with independently trusted receipt evidence if restoring continuity.";

type Refusal = {
	readonly state: "malformed" | "unsupported-version" | "conflict" | "incomplete-enrollment" | "format-unavailable";
	readonly detail: string;
};
type IdentityStanding =
	| { readonly state: "absent"; readonly detail: string }
	| { readonly state: "valid"; readonly identity: EndoStoreIdentityV0 }
	| Refusal;
type Request =
	| { readonly kind: "commissioned-new" | "new-lineage" }
	| { readonly kind: "recover"; readonly receipt: string };
type SyncPoint = "stage-file" | "published-directory" | "clean-directory" | "existing-file";
type Checkpoint = "before-stage" | "before-link" | "after-link" | "after-publication-sync" | "after-cleanup";
type TestHooks = {
	readonly checkpoint?: (point: Checkpoint) => void;
	readonly sync?: (fd: number, point: SyncPoint) => void;
	readonly waitMs?: number;
};
type Enrollment =
	| Refusal
	| { readonly state: "dry-run"; readonly action: "publish" | "verify-existing" }
	| { readonly state: "enrolled"; readonly published: boolean; readonly receipt: EndoStoreIdentityReceiptV0 };

class IdentityRefusal extends Error {
	readonly state: Refusal["state"];
	constructor(state: Refusal["state"], detail: string) {
		super(detail);
		this.state = state;
	}
}

function refuse(state: Refusal["state"], detail: string): never {
	throw new IdentityRefusal(state, detail);
}

function errorCode(error: unknown): string | undefined {
	return (error as NodeJS.ErrnoException).code;
}

type EntryBudget = { left: number; exceeded: boolean };

function hasEntry(path: string, matches: (name: string) => boolean, budget?: EntryBudget): boolean {
	const dir = opendirSync(path);
	try {
		for (let entry = dir.readSync(); entry !== null; entry = dir.readSync()) {
			if (budget !== undefined && --budget.left < 0) {
				budget.exceeded = true;
				refuse("format-unavailable", "Store namespace exceeded the verification budget.");
			}
			if (matches(entry.name)) return true;
		}
		return false;
	} finally {
		dir.closeSync();
	}
}

function sameInode(a: BigIntStats, b: BigIntStats): boolean {
	return a.dev === b.dev && a.ino === b.ino;
}

function established(path: string, budget?: EntryBudget): string {
	let barrier = inspectEndoStoreBarrierV0(path, budget !== undefined);
	for (let attempt = 0; barrier.state === "barrier-contended" && attempt < 7; attempt += 1)
		barrier = inspectEndoStoreBarrierV0(path, budget !== undefined);
	if (barrier.state !== "e4-sentinel-only" || barrier.witness !== "present" || barrier.residue.length !== 0)
		refuse("format-unavailable", "Identity requires E4 sentinel-only, a matching witness and no barrier residue.");
	const paths = endoStoreFormatPathsV0(path);
	if (
		lstatSync(paths.legacy, { throwIfNoEntry: false }) !== undefined ||
		hasEntry(paths.events, (name) => ENDO_FORMAT_TEMP_V0.test(name), budget) ||
		hasEntry(paths.streams, (name) => ENDO_WITNESS_TEMP_V0.test(name), budget)
	)
		refuse("format-unavailable", "Inspect the unexpected legacy log or E4 initialization residue before enrollment.");
	return barrier.raw;
}

function pinRoot(input: string, budget?: EntryBudget) {
	if (process.platform !== "linux" || process.geteuid === undefined)
		refuse("format-unavailable", "Store identity requires local Linux with procfs.");
	const path = resolve(input);
	const owner = BigInt(process.geteuid());
	const before = lstatSync(path, { bigint: true });
	const checkDirectory = (info: BigIntStats) => {
		if (!info.isDirectory() || info.uid !== owner || (info.mode & 0o022n) !== 0n)
			refuse("format-unavailable", "Use an owned store directory, not a symlink or group/other-writable root.");
	};
	checkDirectory(before);
	const sentinel = established(path, budget);
	const fd = openSync(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
	try {
		const pinned = fstatSync(fd, { bigint: true });
		const directory = `/proc/self/fd/${fd}`;
		if (!sameInode(before, pinned) || !sameInode(statSync(directory, { bigint: true }), pinned))
			refuse("conflict", "Store root changed or cannot be pinned through procfs.");
		const checkBinding = () => {
			const named = lstatSync(path, { bigint: true, throwIfNoEntry: false });
			if (named === undefined || !sameInode(named, pinned))
				refuse("conflict", "Store root moved or was replaced; nothing may claim enrollment at the old path.");
			checkDirectory(named);
		};
		const checkFormat = () => {
			checkBinding();
			if (established(`${directory}/.`, budget) !== sentinel)
				refuse("format-unavailable", "E4 sentinel changed during the identity operation.");
			checkBinding();
		};
		// Live inspection immediately checks the pinned format on entering inspectPinned.
		// Keep the original enrollment and offline paths unchanged.
		if (budget === undefined) checkFormat();
		return { fd, directory, owner, checkFormat, checkBinding, budget };
	} catch (error) {
		closeSync(fd);
		throw error;
	}
}

type PinnedRoot = ReturnType<typeof pinRoot>;
type NamedIdentity = { fd: number; info: BigIntStats; identity: EndoStoreIdentityV0 };

function openIdentity(root: PinnedRoot): NamedIdentity | null {
	const path = join(root.directory, ENDO_STORE_IDENTITY_NAME_V0);
	const named = lstatSync(path, { bigint: true, throwIfNoEntry: false });
	if (named === undefined) return null;
	if (!named.isFile()) refuse("malformed", "STORE-IDENTITY is not a regular file.");
	const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
	try {
		const info = fstatSync(fd, { bigint: true });
		if (!sameInode(named, info)) refuse("conflict", "The named identity changed while opening it.");
		if (!info.isFile() || info.uid !== root.owner || (info.mode & 0o7777n) !== 0o600n)
			refuse("malformed", "STORE-IDENTITY must be a regular file owned by the effective user, with mode 0600.");
		if (info.size < 1n || info.size > BigInt(ENDO_STORE_IDENTITY_MAX_BYTES_V0))
			refuse("malformed", "STORE-IDENTITY exceeds the byte bound or is empty.");
		const buffer = Buffer.alloc(ENDO_STORE_IDENTITY_MAX_BYTES_V0 + 1);
		let count = 0;
		while (count < buffer.length) {
			const bytes = readSync(fd, buffer, count, buffer.length - count, count);
			if (bytes === 0) break;
			count += bytes;
		}
		const current = lstatSync(path, { bigint: true, throwIfNoEntry: false });
		if (
			current === undefined ||
			!sameInode(info, current) ||
			info.mtimeNs !== current.mtimeNs ||
			info.size !== current.size ||
			BigInt(count) !== info.size ||
			(info.nlink === current.nlink && info.ctimeNs !== current.ctimeNs) ||
			current.mode !== info.mode ||
			current.uid !== info.uid
		)
			refuse("conflict", "STORE-IDENTITY changed while reading it.");
		const bytes = buffer.subarray(0, count);
		const text = bytes.toString("utf8");
		if (!bytes.equals(Buffer.from(text, "utf8"))) refuse("malformed", "STORE-IDENTITY is not valid UTF-8.");
		const result = decodeEndoStoreIdentityV0(text);
		if (result.state !== "valid")
			refuse(result.state, "STORE-IDENTITY does not match the supported canonical schema.");
		return { fd, info: current, identity: result.identity };
	} catch (error) {
		closeSync(fd);
		throw error;
	}
}

function inspectPinned(root: PinnedRoot, use?: (file: NamedIdentity) => void): IdentityStanding {
	const hasResidue = () => hasEntry(root.directory, (name) => name.startsWith(RESIDUE_PREFIX), root.budget);
	root.checkFormat();
	if (hasResidue()) return { state: "incomplete-enrollment", detail: RESIDUE_GUIDANCE };
	const file = openIdentity(root);
	try {
		if (file !== null && file.info.nlink !== 1n) refuse("conflict", "STORE-IDENTITY has unexplained hard links.");
		if (file !== null) use?.(file);
		if (use !== undefined) root.checkFormat();
		else root.checkBinding();
		if (hasResidue()) return { state: "incomplete-enrollment", detail: RESIDUE_GUIDANCE };
		const current = lstatSync(join(root.directory, ENDO_STORE_IDENTITY_NAME_V0), {
			bigint: true,
			throwIfNoEntry: false,
		});
		if (file === null && current !== undefined)
			return { state: "incomplete-enrollment", detail: "Identity publication began during inspection; retry." };
		if (
			file !== null &&
			(current === undefined || !sameInode(file.info, current) || current.ctimeNs !== file.info.ctimeNs)
		)
			refuse("conflict", "STORE-IDENTITY changed during final verification; retry inspection.");
		root.checkBinding();
		return file === null
			? { state: "absent", detail: "Identity missing or lost; absence cannot prove the store was never enrolled." }
			: { state: "valid", identity: file.identity };
	} finally {
		if (file !== null) closeSync(file.fd);
	}
}

function failure(error: unknown, state: Refusal["state"], detail: string): Refusal {
	if (error instanceof IdentityRefusal) return { state: error.state, detail: error.message };
	const code = errorCode(error);
	return { state, detail: code === undefined ? detail : `${detail} (${code})` };
}

function inspectIdentity(input: string, budget?: EntryBudget): IdentityStanding {
	let root: PinnedRoot | undefined;
	try {
		root = pinRoot(input, budget);
		return inspectPinned(root);
	} catch (error) {
		return failure(error, root === undefined ? "format-unavailable" : "conflict", "Could not verify store identity.");
	} finally {
		if (root !== undefined) closeSync(root.fd);
	}
}

export function inspectEndoStoreIdentityV0(input: string): IdentityStanding {
	return inspectIdentity(input);
}

export const ENDO_STORE_LIVE_ENTRY_LIMIT_V0 = 16_384;

export function inspectEndoStoreIdentityForObservationV0(input: string) {
	const budget = { left: ENDO_STORE_LIVE_ENTRY_LIMIT_V0, exceeded: false };
	const standing = inspectIdentity(input, budget);
	return budget.exceeded ? { state: "budget-exceeded" as const } : standing;
}

export async function enrollEndoStoreIdentityV0(
	input: string,
	request: Request,
	commit = false,
	testHooks?: TestHooks,
): Promise<Enrollment> {
	const trusted = request.kind === "recover" ? readEndoStoreIdentityReceiptV0(request.receipt) : undefined;
	if (trusted === null) return { state: "malformed", detail: "Expected a canonical receipt with a matching SHA-256." };
	const sync = (fd: number, point: SyncPoint) => {
		try {
			if (testHooks?.sync !== undefined) testHooks.sync(fd, point);
			else fsyncSync(fd);
		} catch (error) {
			refuse(
				"incomplete-enrollment",
				`fsync failed at ${point} (${errorCode(error) ?? "error"}). ${RESIDUE_GUIDANCE}`,
			);
		}
	};
	let root: PinnedRoot | undefined;
	let stageFd: number | undefined;
	try {
		const pin = pinRoot(input);
		root = pin;
		const verify = (identity: EndoStoreIdentityV0) => {
			if (trusted !== undefined && identity.storeUuid !== trusted.storeUuid)
				refuse("conflict", "STORE-IDENTITY differs from the trusted receipt; never overwrite the winner.");
		};
		const waitMs = testHooks?.waitMs ?? 2_000;
		const clean = async (use?: (file: NamedIdentity) => void) => {
			const deadline = performance.now() + waitMs;
			for (;;) {
				const standing = inspectPinned(pin, use);
				if (standing.state !== "incomplete-enrollment" || !commit || performance.now() >= deadline) return standing;
				await delay(15);
			}
		};
		let expectedInode: BigIntStats | undefined;
		const before = await clean((file) => {
			expectedInode = file.info;
		});
		if (before.state !== "valid" && before.state !== "absent") return before;
		if (before.state === "valid") {
			verify(before.identity);
			if (request.kind === "new-lineage")
				refuse("conflict", "New lineage requires no existing identity; never overwrite.");
		}
		if (!commit) return { state: "dry-run", action: before.state === "valid" ? "verify-existing" : "publish" };

		let published = false;
		let candidate = before.state === "valid" ? before.identity.storeUuid : (trusted?.storeUuid ?? randomUUID());
		if (before.state === "absent") {
			testHooks?.checkpoint?.("before-stage");
			pin.checkFormat();
			const stage = join(pin.directory, `${RESIDUE_PREFIX}stage-${randomUUID()}`);
			const destination = join(pin.directory, ENDO_STORE_IDENTITY_NAME_V0);
			stageFd = openSync(
				stage,
				constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
				0o600,
			);
			fchmodSync(stageFd, 0o600);
			const staged = fstatSync(stageFd, { bigint: true });
			const assertStage = (links: bigint) => {
				const current = lstatSync(stage, { bigint: true, throwIfNoEntry: false });
				if (
					current === undefined ||
					!sameInode(staged, current) ||
					!current.isFile() ||
					current.uid !== pin.owner ||
					(current.mode & 0o7777n) !== 0o600n ||
					current.nlink !== links
				)
					refuse("conflict", `The staging name or its links changed. ${RESIDUE_GUIDANCE}`);
			};
			writeFileSync(stageFd, encodeEndoStoreIdentityV0(candidate));
			sync(stageFd, "stage-file");
			testHooks?.checkpoint?.("before-link");
			pin.checkFormat();
			assertStage(1n);
			try {
				linkSync(stage, destination);
				published = true;
			} catch (error) {
				if (errorCode(error) !== "EEXIST") throw error;
			}
			testHooks?.checkpoint?.("after-link");
			const deadline = performance.now() + waitMs;
			for (;;) {
				const winner = openIdentity(pin);
				if (winner === null) refuse("conflict", "The published name disappeared.");
				try {
					if (published) {
						assertStage(2n);
						if (!sameInode(staged, winner.info) || winner.identity.storeUuid !== candidate)
							refuse("conflict", "The published inode or identity changed.");
						expectedInode = winner.info;
						break;
					}
					if (winner.info.nlink === 1n) {
						candidate = winner.identity.storeUuid;
						expectedInode = winner.info;
						break;
					}
					if (winner.info.nlink !== 2n) refuse("incomplete-enrollment", RESIDUE_GUIDANCE);
					if (performance.now() >= deadline) {
						pin.checkFormat();
						assertStage(1n);
						unlinkSync(stage);
						sync(pin.fd, "clean-directory");
						refuse("incomplete-enrollment", RESIDUE_GUIDANCE);
					}
				} finally {
					closeSync(winner.fd);
				}
				await delay(15);
			}
			pin.checkFormat();
			sync(pin.fd, "published-directory");
			testHooks?.checkpoint?.("after-publication-sync");
			pin.checkFormat();
			assertStage(published ? 2n : 1n);
			unlinkSync(stage);
			testHooks?.checkpoint?.("after-cleanup");
		}
		const settled = await clean((file) => {
			if (
				expectedInode === undefined ||
				!sameInode(expectedInode, file.info) ||
				file.identity.storeUuid !== candidate
			)
				refuse("conflict", "STORE-IDENTITY changed before final verification.");
			if (!published) sync(file.fd, "existing-file");
			sync(pin.fd, "clean-directory");
		});
		if (settled.state === "absent") return { state: "conflict", detail: "The published name disappeared." };
		if (settled.state !== "valid") return settled;
		verify(settled.identity);
		if (!published && request.kind === "new-lineage")
			refuse("conflict", "Another operation published an identity; no new lineage was created.");
		return { state: "enrolled", published, receipt: endoStoreIdentityReceiptV0(settled.identity.storeUuid) };
	} catch (error) {
		return failure(
			error,
			root === undefined ? "format-unavailable" : stageFd === undefined ? "conflict" : "incomplete-enrollment",
			root === undefined
				? "Could not verify an eligible E4 root."
				: `Identity operation refused. ${RESIDUE_GUIDANCE}`,
		);
	} finally {
		if (stageFd !== undefined) closeSync(stageFd);
		if (root !== undefined) closeSync(root.fd);
	}
}
