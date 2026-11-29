import { closeSync, constants, fstatSync, opendirSync, openSync } from "node:fs";
import { join } from "node:path";
import { ENDO_PROJECT_ID_PATTERN_V0 } from "../../protocol/develop-tasks.ts";
import { isWellFormedKindV0 } from "../../protocol/identity.ts";
import { ENDO_COMMITMENT_INVENTORY_V0 } from "../../storage/commitment-inventory.ts";
import type { EndoEventPinFindingV0 } from "../../storage/event-store-read.ts";
import { ENDO_WITNESS_TEMP_V0, inspectEndoStoreBarrierV0 } from "../../storage/store-format.ts";
import { WRITE_ONCE_TEMPORARY_V0 } from "../../storage/write-once.ts";

const PATH_FLAGS = 0o10000000 | constants.O_NOFOLLOW;
const MAX_ENTRIES = 4096;
const MAX_ATTACHMENTS = 64;
const INVENTORY_TEMPORARY = /^(?:\.format-|\.receipt-)[0-9a-f-]{36}$/;
const directoryGeneration = (fd: number) => fstatSync(fd, { bigint: true }).ctimeNs;
const fdPath = (fd: number) => `/proc/self/fd/${fd}`;

export class CoordinatorStoreMountErrorV0 extends Error {
	readonly reason: "status-source-not-regular" | "status-source-too-large";

	constructor(reason: CoordinatorStoreMountErrorV0["reason"]) {
		super(reason);
		this.reason = reason;
	}
}

export function pinCoordinatorStoreV0(store: string, projectId?: string) {
	const mounts: string[] = [];
	const fds: number[] = [];
	let entries = 0;
	let coordinationUnsafe = false;
	let reviewsUnsafe = false;
	const eventFindings: EndoEventPinFindingV0[] = [];
	let eventBarrierUnavailable = false;
	const close = () => {
		for (const fd of fds.splice(0)) closeSync(fd);
	};
	const checkpoint = () => {
		const mountCount = mounts.length;
		const fdCount = fds.length;
		const entryCount = entries;
		return () => {
			mounts.length = mountCount;
			for (const fd of fds.splice(fdCount)) closeSync(fd);
			entries = entryCount;
		};
	};
	const open = (path: string, expected: "file" | "directory", action: (fd: number) => boolean, optional = false) => {
		let fd: number;
		try {
			fd = openSync(path, PATH_FLAGS);
		} catch (error) {
			const code = (error as NodeJS.ErrnoException).code;
			if (optional && code === "ENOENT") return;
			if (code === "EMFILE" || code === "ENFILE") throw new CoordinatorStoreMountErrorV0("status-source-too-large");
			throw error;
		}
		let retained = false;
		try {
			const stat = fstatSync(fd);
			if (expected === "file" ? !stat.isFile() : !stat.isDirectory())
				throw new CoordinatorStoreMountErrorV0("status-source-not-regular");
			if (++entries > MAX_ENTRIES) throw new CoordinatorStoreMountErrorV0("status-source-too-large");
			retained = action(fd);
		} finally {
			if (!retained) closeSync(fd);
		}
	};
	const file = (parent: number, name: string, dest: string, optional = false) =>
		open(
			join(fdPath(parent), name),
			"file",
			(fd) => {
				mounts.push("--ro-bind-fd", String(fds.length + 3), dest);
				fds.push(fd);
				return true;
			},
			optional,
		);
	const dir = (parent: number, name: string, dest: string, read: (fd: number) => void, optional = false) =>
		open(
			join(fdPath(parent), name),
			"directory",
			(fd) => {
				mounts.push("--dir", dest);
				read(fd);
				return false;
			},
			optional,
		);
	const visits = (fd: number, read: (name: string, isDirectory: boolean) => boolean) => {
		const before = directoryGeneration(fd);
		const listing = opendirSync(fdPath(fd));
		let total = 0;
		try {
			for (let entry = listing.readSync(); entry !== null; entry = listing.readSync()) {
				if (++total > MAX_ENTRIES) throw new CoordinatorStoreMountErrorV0("status-source-too-large");
				if (!read(entry.name, entry.isDirectory())) break;
			}
		} finally {
			listing.closeSync();
		}
		if (before !== directoryGeneration(fd)) throw new Error("event directory changed while pinning");
	};
	const MAX_REVIEW_ENTRIES = 320;
	const enumerate = (
		fd: number,
		dest: string,
		receiptRoot: boolean,
		skipTemporaries = false,
		maxLocalEntries?: number,
	) => {
		const listing = opendirSync(fdPath(fd));
		let localCount = 0;
		try {
			for (let entry = listing.readSync(); entry !== null; entry = listing.readSync()) {
				if (skipTemporaries && WRITE_ONCE_TEMPORARY_V0.test(entry.name)) continue;
				if (maxLocalEntries !== undefined && ++localCount > maxLocalEntries) {
					throw new Error("status-reviews-too-large");
				}
				const path = join(dest, entry.name);
				if (entry.isDirectory() && receiptRoot)
					dir(fd, entry.name, path, (child) => enumerate(child, path, false, skipTemporaries, maxLocalEntries));
				else file(fd, entry.name, path);
			}
		} finally {
			listing.closeSync();
		}
	};
	try {
		open(store, "directory", (root) => {
			const develop = join(store, "develop");
			const events = join(store, "events");
			// Mount primary Coordinator inputs FIRST so a bloated or unsafe review directory can NEVER starve
			// `MAX_ENTRIES` or FDs for `tasks.json`, `attempts/`, `receipts/`, or `events/events.log` (Adversarial Finding #3).
			dir(root, "develop", develop, (fd) => {
				file(fd, "tasks.json", join(develop, "tasks.json"));
				// E1: exactly the coordination FILE, descriptor-pinned, when it exists (a pre-E1 store has none). Never its directory, its
				// writer locks (`coordination.lock.<n>`) or temporaries, and nothing a coordination record names.
				try {
					file(fd, "coordination.json", join(develop, "coordination.json"), true);
				} catch {
					coordinationUnsafe = true;
				}
				const attempts = join(develop, "attempts");
				const receipts = join(develop, "receipts");
				dir(fd, "attempts", attempts, (child) => enumerate(child, attempts, false), true);
				dir(fd, "receipts", receipts, (child) => enumerate(child, receipts, true), true);
			});
			const barrier = inspectEndoStoreBarrierV0(store);
			const rollbackEvents = checkpoint();
			dir(
				root,
				"events",
				events,
				(fd) => {
					if (
						barrier.state === "format-barrier-broken" ||
						barrier.state === "initialising" ||
						barrier.state === "barrier-contended"
					)
						return;
					if ("sentinel" in barrier) {
						const rollbackLegacy = checkpoint();
						try {
							file(fd, "events.log", join(events, "events.log"), true);
						} catch {
							rollbackLegacy();
							eventFindings.push({ code: "legacy-log-unavailable", stream: "legacy" });
						}
					} else file(fd, "events.log", join(events, "events.log"), true);
					const rollback = checkpoint();
					try {
						if ("sentinel" in barrier)
							file(fd, "session-attachment.lock", join(events, "session-attachment.lock"));
						const attachments = join(events, "attachments");
						dir(
							fd,
							"attachments",
							attachments,
							(attachmentRoot) => {
								file(attachmentRoot, "FORMAT", join(attachments, "FORMAT"), true);
								let examined = 0;
								visits(attachmentRoot, (name, isDirectory) => {
									if (name === "FORMAT" || ENDO_WITNESS_TEMP_V0.test(name)) return true;
									if (++examined > MAX_ATTACHMENTS) {
										eventFindings.push({ code: "attachments-truncated", next: name });
										return false;
									}
									if (!isWellFormedKindV0(name) || !isDirectory) {
										eventFindings.push({ code: "attachment-directory-rejected", name });
										return true;
									}
									const rollbackAttachment = checkpoint();
									try {
										const dest = join(attachments, name);
										dir(attachmentRoot, name, dest, (child) => {
											const before = directoryGeneration(child);
											file(child, "events.log", join(dest, "events.log"), true);
											if ("sentinel" in barrier) {
												dir(
													child,
													"events.log.commit",
													join(dest, "events.log.commit"),
													(commit) => {
														file(commit, "watermark", join(dest, "events.log.commit", "watermark"), true);
													},
													true,
												);
												visits(child, (entry) => {
													if (!entry.startsWith("events.log.discarded-")) return true;
													eventFindings.push({
														code: "discarded-bytes-beside-stream",
														stream: `attachment:${name}`,
														files: [],
													});
													return false;
												});
											}
											if (before !== directoryGeneration(child))
												throw new Error("attachment changed while pinning");
										});
									} catch (error) {
										rollbackAttachment();
										if (
											error instanceof CoordinatorStoreMountErrorV0 &&
											error.reason === "status-source-too-large"
										)
											throw error;
										eventFindings.push({ code: "attachment-directory-rejected", name });
									}
									return true;
								});
							},
							true,
						);
						const inventory = join(events, ENDO_COMMITMENT_INVENTORY_V0);
						dir(
							fd,
							ENDO_COMMITMENT_INVENTORY_V0,
							inventory,
							(inventoryRoot) => {
								if (!("sentinel" in barrier)) return;
								file(inventoryRoot, "FORMAT", join(inventory, "FORMAT"));
								let examined = 0;
								visits(inventoryRoot, (name) => {
									if (name === "FORMAT" || INVENTORY_TEMPORARY.test(name)) return true;
									if (++examined > MAX_ATTACHMENTS) {
										eventFindings.push({ code: "attachments-truncated", next: name });
										return false;
									}
									if (!isWellFormedKindV0(name)) throw new Error("invalid attachment receipt name");
									file(inventoryRoot, name, join(inventory, name));
									return true;
								});
							},
							true,
						);
					} catch (error) {
						rollback();
						if (error instanceof CoordinatorStoreMountErrorV0 && error.reason === "status-source-too-large")
							eventFindings.push({ code: "attachments-truncated", next: "sandbox-limit" });
						else eventFindings.push({ code: "attachments-unavailable" });
					}
				},
				true,
			);
			const finalBarrier = inspectEndoStoreBarrierV0(store);
			if (
				barrier.state === "format-barrier-broken" ||
				barrier.state === "initialising" ||
				barrier.state === "barrier-contended" ||
				barrier.state !== finalBarrier.state ||
				("raw" in barrier &&
					(!("raw" in finalBarrier) ||
						barrier.raw !== finalBarrier.raw ||
						barrier.witness !== finalBarrier.witness))
			) {
				rollbackEvents();
				eventBarrierUnavailable = true;
				eventFindings.push({ code: "attachments-unavailable" });
			}
			// E2-D: descriptor-pin ONLY the requested project's advisory review directory LAST, with a dedicated
			// per-project entry cap and full mount/FD/entry rollback on any error so primary status stays isolated.
			if (projectId !== undefined && ENDO_PROJECT_ID_PATTERN_V0.test(projectId)) {
				const rollback = checkpoint();
				const reviewsRoot = join(develop, "coordination-reviews");
				const projectReviews = join(reviewsRoot, projectId);
				try {
					open(
						join(fdPath(root), "develop"),
						"directory",
						(devFd) => {
							dir(
								devFd,
								"coordination-reviews",
								reviewsRoot,
								(revRootFd) => {
									dir(
										revRootFd,
										projectId,
										projectReviews,
										(projRevFd) => enumerate(projRevFd, projectReviews, false, true, MAX_REVIEW_ENTRIES),
										true,
									);
								},
								true,
							);
							return false;
						},
						true,
					);
				} catch {
					reviewsUnsafe = true;
					rollback();
				}
			}
			return false;
		});
		return { mounts, fds, close, coordinationUnsafe, reviewsUnsafe, eventFindings, eventBarrierUnavailable };
	} catch (error) {
		close();
		throw error;
	}
}
