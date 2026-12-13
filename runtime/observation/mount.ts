import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { type FileHandle, open } from "node:fs/promises";
import { resolve } from "node:path";
import { Worker } from "node:worker_threads";
import { ENDO_PROJECT_ID_PATTERN_V0 } from "../../protocol/develop-tasks.ts";
import {
	type Check,
	checkpoint,
	type FixtureCheckoutEvidence,
	fileIdentity,
	MAX_OBSERVATION_PATH_BYTES,
	type Verification,
	type VerifyRequest,
} from "./verification.ts";

const unavailable = { state: "unavailable" } as const;
const startBudgetMs = 2_000;
const verifyBudgetMs = 250;

class VerificationLane {
	readonly #worker = new Worker(
		new URL(`./verification-worker.${import.meta.url.endsWith(".ts") ? "ts" : "js"}`, import.meta.url),
		{ execArgv: [], resourceLimits: { maxOldGenerationSizeMb: 96, stackSizeMb: 4 } },
	);
	#finish: ((value: Verification) => void) | undefined;
	#closed = false;

	constructor() {
		this.#worker.on("message", (result: Verification) => {
			const finish = this.#finish;
			this.#finish = undefined;
			finish?.(result);
		});
		const stopped = () => {
			this.#closed = true;
			this.#finish?.(unavailable);
			this.#finish = undefined;
		};
		this.#worker.on("error", stopped);
		this.#worker.on("exit", stopped);
	}

	run(request: VerifyRequest, until: number): Promise<Verification> {
		if (this.#closed || this.#finish !== undefined || performance.now() >= until) return Promise.resolve(unavailable);
		return new Promise((done) => {
			const timer = setTimeout(() => done(unavailable), until - performance.now());
			this.#finish = (result) => {
				clearTimeout(timer);
				done(performance.now() < until ? result : unavailable);
			};
			this.#worker.postMessage(request);
		});
	}

	close(): void {
		this.#closed = true;
		this.#finish?.(unavailable);
		this.#finish = undefined;
		void this.#worker.terminate();
	}
}

export type AssociationStanding =
	| { readonly state: "unavailable" | "changed" }
	| {
			readonly state: "verified";
			readonly binding: string;
			readonly final: () => boolean;
			readonly pins: readonly Check[];
	  };

async function pinDirectory(path: string): Promise<FileHandle> {
	return open(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
}

export async function pinProofDirectories(pins: readonly Check[]): Promise<() => void> {
	const handles: FileHandle[] = [];
	const close = () => {
		for (const handle of handles.splice(0)) void handle.close().catch(() => {});
	};
	try {
		for (const { path, value } of pins) {
			const handle = await pinDirectory(path);
			handles.push(handle);
			const info = await handle.stat({ bigint: true });
			if (`${fileIdentity(info)}:${info.mode}:${info.uid}` !== value) throw new Error("proof directory changed");
		}
		return close;
	} catch (error) {
		close();
		throw error;
	}
}

export class ObservationMountV0 {
	readonly incarnation = randomUUID();
	readonly storeUuid: string;
	readonly projectId: string;
	readonly #request: VerifyRequest;
	readonly #lane: VerificationLane;
	readonly #root: FileHandle;
	readonly #mount: string;
	readonly #project: string;
	readonly #releaseProject: () => void;
	#retired = false;
	#onRetire = new Set<() => void>();

	private constructor(
		request: VerifyRequest,
		lane: VerificationLane,
		root: FileHandle,
		standing: Extract<Verification, { state: "verified" }>,
		releaseProject: () => void,
	) {
		this.projectId = request.projectId;
		this.storeUuid = standing.storeUuid;
		this.#request = request;
		this.#lane = lane;
		this.#root = root;
		this.#mount = standing.mount;
		this.#project = standing.project;
		this.#releaseProject = releaseProject;
	}

	static async open(input: string, projectId: string): Promise<ObservationMountV0 | null> {
		const until = performance.now() + startBudgetMs;
		let deadline: NodeJS.Timeout | undefined;
		let abandoned = false;
		try {
			return await Promise.race([
				ObservationMountV0.#establish(input, projectId, until).then((mount) => {
					if (!abandoned) return mount;
					mount?.close();
					return null;
				}),
				new Promise<null>((resolve) => {
					deadline = setTimeout(
						() => {
							abandoned = true;
							resolve(null);
						},
						Math.max(0, until - performance.now()),
					);
				}),
			]);
		} finally {
			clearTimeout(deadline);
		}
	}

	static async #establish(input: string, projectId: string, until: number): Promise<ObservationMountV0 | null> {
		const root = resolve(input);
		if (
			process.platform !== "linux" ||
			Buffer.byteLength(root) > MAX_OBSERVATION_PATH_BYTES ||
			!ENDO_PROJECT_ID_PATTERN_V0.test(projectId)
		)
			return null;
		let handle: FileHandle | undefined;
		let lane: VerificationLane | undefined;
		let releaseProject: (() => void) | undefined;
		try {
			handle = await pinDirectory(root);
			const request = { root, rootObject: fileIdentity(await handle.stat({ bigint: true })), projectId };
			if (performance.now() >= until) return null;
			lane = new VerificationLane();
			const standing = await lane.run(request, until);
			if (standing.state !== "verified") return null;
			releaseProject = await pinProofDirectories(standing.pins);
			if (performance.now() >= until || !checkpoint(standing.checks)) return null;
			const mount = new ObservationMountV0(request, lane, handle, standing, releaseProject);
			handle = undefined;
			lane = undefined;
			releaseProject = undefined;
			return mount;
		} catch {
			return null;
		} finally {
			lane?.close();
			if (handle !== undefined) void handle.close().catch(() => {});
			releaseProject?.();
		}
	}

	get retired(): boolean {
		return this.#retired;
	}

	onRetire(notify: () => void): void {
		if (this.#retired) notify();
		else this.#onRetire.add(notify);
	}

	async verify(attachment: FixtureCheckoutEvidence, expectedBinding?: string): Promise<AssociationStanding> {
		if (this.#retired) return { state: "changed" };
		const until = performance.now() + verifyBudgetMs;
		const result = await this.#lane.run(
			{
				...this.#request,
				expectedMount: this.#mount,
				expectedProject: this.#project,
				attachment,
				...(expectedBinding === undefined ? {} : { expectedBinding }),
			},
			until,
		);
		const final = () =>
			!this.#retired &&
			performance.now() < until &&
			result.state !== "unavailable" &&
			checkpoint(result.checks) &&
			performance.now() < until;
		if (
			result.state === "mount-changed" ||
			(result.state === "verified" && (result.project !== this.#project || result.storeUuid !== this.storeUuid))
		) {
			if (!final()) return unavailable;
			this.close();
			return { state: "changed" };
		}
		if (result.state !== "verified")
			return result.state === "changed" && final() ? { state: "changed" } : unavailable;
		return {
			state: "verified",
			binding: result.binding,
			// The mount already owns primary and common for this exact project binding.
			pins: result.pins.slice(2),
			final,
		};
	}

	close(): void {
		if (this.#retired) return;
		this.#retired = true;
		this.#lane.close();
		void this.#root.close().catch(() => {});
		this.#releaseProject();
		for (const notify of this.#onRetire) notify();
		this.#onRetire.clear();
	}
}
