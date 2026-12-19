// Write-once store for controller-observed Git state around governed adapter dispatches (REVIEW-PILOT-001A):
// `<root>/develop/adapter-observations/<attemptId>.<point>.json`, one file per point (protocol/develop-adapter-observation.ts).
//
// - One record per (attempt, point), written once (`O_EXCL` temporary -> fsync -> `link(2)`, storage/write-once.ts). A second write of the
//   same point is `exists` and leaves the first as it is: the first observation of a point is the one kept.
// - A separate directory: develop/observations/ (workbench observations bound to event ids) and develop/adapter-authorizations/ are not
//   touched, so no existing reader sees a record it does not know.
// - Reading keeps three states apart: `absent` (the directory was read and no file has that name), `present`, and `problem` (a file at
//   exactly that name is not a usable record, or the directory itself is unsafe or unreadable). A problem is never read as absent.

import { lstatSync } from "node:fs";
import { join } from "node:path";
import {
	ENDO_ADAPTER_OBSERVATION_POINTS_V0,
	ENDO_DEVELOP_ADAPTER_OBSERVATION_MAX_BYTES_V0,
	type EndoAdapterObservationPointV0,
	type EndoDevelopAdapterObservationV0,
	validateEndoDevelopAdapterObservationV0,
} from "../protocol/develop-adapter-observation.ts";
import { ENDO_ATTEMPT_ID_PATTERN_V0 } from "../protocol/develop-attempts.ts";
import { canonicalEndoJsonV0, sha256HexV0 } from "../runtime/contracts/canonical-json.ts";
import { ENDO_DEVELOP_DIRECTORY_V0 } from "./develop-tasks.ts";
import {
	checkDirectoriesSyncV0,
	ensureDirectoriesSyncV0,
	readBoundedJsonSyncV0,
	writeOnceSyncV0,
} from "./write-once.ts";

export const ENDO_DEVELOP_ADAPTER_OBSERVATIONS_DIRECTORY_V0 = "adapter-observations";

export type EndoAdapterObservationReadV0 =
	| { state: "absent" }
	| { state: "present"; record: EndoDevelopAdapterObservationV0 }
	| { state: "problem"; reason: string };

export type EndoAdapterObservationWriteV0 = "created" | "exists" | "unsafe-path" | "failed";

export class DevelopAdapterObservationsStoreV0 {
	readonly #develop: string;
	readonly #dir: string;
	readonly #beforeLink: (() => void) | undefined;

	constructor(developDir: string, options: { beforeLink?: () => void } = {}) {
		this.#develop = developDir;
		this.#dir = join(developDir, ENDO_DEVELOP_ADAPTER_OBSERVATIONS_DIRECTORY_V0);
		this.#beforeLink = options.beforeLink;
	}

	static forRoot(root: string, options: { beforeLink?: () => void } = {}): DevelopAdapterObservationsStoreV0 {
		return new DevelopAdapterObservationsStoreV0(join(root, ENDO_DEVELOP_DIRECTORY_V0), options);
	}

	get directory(): string {
		return this.#dir;
	}

	readPoint(attemptId: string, point: EndoAdapterObservationPointV0): EndoAdapterObservationReadV0 {
		if (!ENDO_ATTEMPT_ID_PATTERN_V0.test(attemptId)) return { state: "problem", reason: "invalid" };
		// The point is a file-name part: checked at run time too, not only by its type.
		if (!(ENDO_ADAPTER_OBSERVATION_POINTS_V0 as readonly string[]).includes(point))
			return { state: "problem", reason: "invalid" };
		const dirs = checkDirectoriesSyncV0([this.#develop, this.#dir]);
		if (dirs === "missing") return { state: "absent" };
		if (dirs !== "ok") return { state: "problem", reason: dirs };
		const file = join(this.#dir, `${attemptId}.${point}.json`);
		let present: ReturnType<typeof lstatSync> | undefined;
		try {
			present = lstatSync(file, { throwIfNoEntry: false });
		} catch {
			return { state: "problem", reason: "io" };
		}
		if (present === undefined) return { state: "absent" };
		const read = readBoundedJsonSyncV0(file, ENDO_DEVELOP_ADAPTER_OBSERVATION_MAX_BYTES_V0);
		if (!read.ok) return { state: "problem", reason: read.reason };
		let record: EndoDevelopAdapterObservationV0;
		try {
			record = validateEndoDevelopAdapterObservationV0(read.value, sha256HexV0);
		} catch {
			return { state: "problem", reason: "invalid" };
		}
		// A valid record under another attempt's or point's name is not this one's, and is not silently ignored either.
		if (record.attemptId !== attemptId || record.point !== point) return { state: "problem", reason: "misnamed" };
		return { state: "present", record };
	}

	read(attemptId: string): Record<EndoAdapterObservationPointV0, EndoAdapterObservationReadV0> {
		return Object.fromEntries(
			ENDO_ADAPTER_OBSERVATION_POINTS_V0.map((point) => [point, this.readPoint(attemptId, point)]),
		) as Record<EndoAdapterObservationPointV0, EndoAdapterObservationReadV0>;
	}

	write(record: EndoDevelopAdapterObservationV0): EndoAdapterObservationWriteV0 {
		let checked: EndoDevelopAdapterObservationV0;
		try {
			checked = validateEndoDevelopAdapterObservationV0(record, sha256HexV0);
		} catch {
			return "failed";
		}
		const bytes = Buffer.from(`${canonicalEndoJsonV0(checked as never)}\n`, "utf8");
		if (bytes.length > ENDO_DEVELOP_ADAPTER_OBSERVATION_MAX_BYTES_V0) return "failed";
		if (!ensureDirectoriesSyncV0([this.#develop, this.#dir])) return "unsafe-path";
		return writeOnceSyncV0(this.#dir, `${checked.attemptId}.${checked.point}.json`, bytes, this.#beforeLink);
	}
}
