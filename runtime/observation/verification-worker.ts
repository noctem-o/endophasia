import { closeSync, constants, fstatSync, lstatSync, openSync, realpathSync, statfsSync } from "node:fs";
import { join } from "node:path";
import { parentPort } from "node:worker_threads";
import { DevelopCoordinationStoreV0 } from "../../storage/develop-coordination.ts";
import { DevelopTasksStoreV0 } from "../../storage/develop-tasks.ts";
import {
	primaryGitCommonDirSyncV0,
	revalidateRegisteredSiblingPointerSyncV0,
} from "../../storage/git-worktree-pointer.ts";
import { endoStoreFormatPathsV0 } from "../../storage/store-format.ts";
import { ENDO_STORE_IDENTITY_NAME_V0, inspectEndoStoreIdentityForObservationV0 } from "../../storage/store-identity.ts";
import {
	type Check,
	checkpoint,
	currentCheck,
	fileIdentity,
	MAX_OBSERVATION_PATH_BYTES,
	type Verification,
	type VerifyRequest,
} from "./verification.ts";

const LOCAL_FILESYSTEMS = new Set([0x58465342, 0xef53, 0x9123683e, 0x01021994]);
const unavailable = { state: "unavailable" } as const;

function verify({
	root,
	rootObject,
	projectId,
	expectedMount,
	expectedProject,
	expectedBinding,
	attachment,
}: VerifyRequest): Verification {
	const checks: Check[] = [];
	const capture = (path: string, kind: Check["kind"] = "stamp") => {
		if (Buffer.byteLength(path) > MAX_OBSERVATION_PATH_BYTES) throw new Error("path budget");
		const check = currentCheck(path, kind);
		checks.push(check);
		return check;
	};
	const refuse = (): Verification => (checkpoint(checks) ? { state: "changed", checks } : unavailable);
	const refuseMount = (): Verification => (checkpoint(checks) ? { state: "mount-changed", checks } : unavailable);
	const pin = (path: string, object?: string): Check | null => {
		const record = capture(path, "inode");
		const info = lstatSync(path, { bigint: true, throwIfNoEntry: false });
		if (
			info?.isDirectory() !== true ||
			realpathSync(path) !== path ||
			(object !== undefined && fileIdentity(info) !== object)
		)
			return null;
		if (!LOCAL_FILESYSTEMS.has(statfsSync(path).type >>> 0)) throw new Error("unsupported filesystem");
		return record;
	};
	try {
		if (process.platform !== "linux" || statfsSync("/proc/self/fd").type !== 0x9fa0) return unavailable;
		const rootPin = pin(root, rootObject);
		if (rootPin === null) return refuseMount();
		const e4 = endoStoreFormatPathsV0(root);
		for (const path of [root, e4.events, e4.streams]) {
			capture(path);
			const info = lstatSync(path, { bigint: true, throwIfNoEntry: false });
			if (info?.isDirectory() !== true) return refuseMount();
			if (!rootObject.startsWith(`${info.dev}:`)) return unavailable;
		}
		const manifest = capture(join(root, ENDO_STORE_IDENTITY_NAME_V0));
		const lock = capture(e4.lock);
		const witness = capture(e4.witness);
		if (capture(e4.recovery).value !== null || capture(e4.legacy).value !== null) return refuseMount();
		const mount = JSON.stringify([rootPin.value, manifest.value, lock.value, witness.value]);
		if (expectedMount !== undefined && mount !== expectedMount) return refuseMount();
		const identity = inspectEndoStoreIdentityForObservationV0(root);
		if (identity.state === "budget-exceeded") return unavailable;
		if (identity.state !== "valid") {
			if (identity.state === "conflict" || identity.state === "format-unavailable") {
				if (lock.value !== null && witness.value !== null && manifest.value !== null) return unavailable;
			}
			return refuseMount();
		}
		if (attachment !== undefined && (attachment.storeObject !== rootObject || attachment.projectId !== projectId))
			return refuse();

		const rootFd = openSync(root, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
		try {
			if (fileIdentity(fstatSync(rootFd, { bigint: true })) !== rootObject) return unavailable;
			const registryRoot = `/proc/self/fd/${rootFd}`;
			const tasks = new DevelopTasksStoreV0(registryRoot);
			const directory = capture(join(root, "develop"), "inode");
			if (directory.value !== null) {
				const info = lstatSync(directory.path, { bigint: true });
				if (!info.isDirectory() || !rootObject.startsWith(`${info.dev}:`)) return unavailable;
			}
			capture(join(root, "develop", "tasks.json"));
			const registered = tasks.read();
			if (!registered.ok) return unavailable;
			const project = registered.file.projects.find((p) => p.id === projectId);
			if (project === undefined || project.observedGitRoot !== project.path) return refuseMount();
			const primary = pin(project.path);
			if (primary === null) return refuseMount();
			const commonPath = join(project.path, ".git");
			const common = pin(commonPath);
			if (
				common === null ||
				primaryGitCommonDirSyncV0(project.path) !== commonPath ||
				lstatSync(join(commonPath, "HEAD"), { throwIfNoEntry: false })?.isFile() !== true ||
				lstatSync(join(commonPath, "objects"), { throwIfNoEntry: false })?.isDirectory() !== true
			)
				return refuseMount();
			const pins = [primary, common];
			const projectBinding = JSON.stringify([projectId, ...pins.map(({ path, value }) => [path, value])]);
			if (expectedProject !== undefined && projectBinding !== expectedProject) return refuseMount();
			let sibling: string | null = null;
			let siblingVerified = true;
			if (attachment !== undefined) {
				if (attachment.launchPath === project.path) {
					if (pin(project.path, attachment.launchObject) === null) return refuse();
				} else {
					const coordination = new DevelopCoordinationStoreV0(registryRoot);
					capture(join(root, "develop", "coordination.json"));
					const registered = coordination.read();
					if (!registered.ok) return unavailable;
					const worktree = registered.file.registeredWorktrees?.find(
						(w) => w.projectId === projectId && w.worktreePath === attachment.launchPath,
					);
					if (worktree === undefined) return refuse();
					const checkout = pin(worktree.worktreePath, attachment.launchObject);
					const gitDir = pin(worktree.gitDir);
					if (checkout === null || gitDir === null) return refuse();
					const pointers = [
						capture(join(worktree.worktreePath, ".git")),
						capture(join(gitDir.path, "gitdir")),
						capture(join(gitDir.path, "commondir")),
					];
					if (pointers.some((pointer) => pointer.value === null)) return refuse();
					siblingVerified = revalidateRegisteredSiblingPointerSyncV0(worktree, commonPath).ok;
					pins.push(checkout, gitDir);
					sibling = JSON.stringify([worktree.worktreeId, ...pointers.map(({ path, value }) => [path, value])]);
				}
			}
			const binding = JSON.stringify([projectId, ...pins.map(({ path, value }) => [path, value]), sibling]);
			if (expectedBinding !== undefined && binding !== expectedBinding) return refuse();
			if (!siblingVerified) return unavailable;
			if (!checkpoint(checks)) return unavailable;
			return {
				state: "verified",
				mount,
				storeUuid: identity.identity.storeUuid,
				project: projectBinding,
				binding,
				pins,
				checks,
			};
		} finally {
			closeSync(rootFd);
		}
	} catch {
		return unavailable;
	}
}

parentPort?.on("message", (request: VerifyRequest) => parentPort?.postMessage(verify(request)));
