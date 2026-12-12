import { lstatSync } from "node:fs";

export type Check = {
	readonly path: string;
	readonly kind: "inode" | "stamp";
	readonly value: string | null;
};

export const MAX_OBSERVATION_PATH_BYTES = 4096;
export const MAX_VERIFICATION_CHECKS = 24;

export function fileIdentity(info: { dev: bigint; ino: bigint }): string {
	return `${info.dev}:${info.ino}`;
}

export function currentCheck(path: string, kind: Check["kind"]): Check {
	const info = lstatSync(path, { bigint: true, throwIfNoEntry: false });
	return {
		path,
		kind,
		value:
			info === undefined
				? null
				: `${fileIdentity(info)}:${info.mode}:${info.uid}${
						kind === "stamp" ? `:${info.ctimeNs}:${info.mtimeNs}:${info.size}:${info.nlink}` : ""
					}`,
	};
}

export function checkpoint(checks: readonly Check[]): boolean {
	try {
		return (
			checks.length <= MAX_VERIFICATION_CHECKS &&
			checks.every(({ path, kind, value }) => currentCheck(path, kind).value === value)
		);
	} catch {
		return false;
	}
}

export interface FixtureCheckoutEvidence {
	readonly projectId: string | null;
	readonly storeObject: string;
	readonly launchPath: string;
	readonly launchObject: string;
}

export type VerifyRequest = {
	readonly root: string;
	readonly rootObject: string;
	readonly projectId: string;
	readonly expectedMount?: string;
	readonly expectedProject?: string;
	readonly expectedBinding?: string;
	readonly attachment?: FixtureCheckoutEvidence;
};

export type Verification =
	| { readonly state: "unavailable" }
	| { readonly state: "changed" | "mount-changed"; readonly checks: readonly Check[] }
	| {
			readonly state: "verified";
			readonly mount: string;
			readonly storeUuid: string;
			readonly project: string;
			readonly binding: string;
			readonly pins: readonly Check[];
			readonly checks: readonly Check[];
	  };
