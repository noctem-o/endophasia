import { isEndoIdentifierV0 } from "./identity.ts";

export interface EndoRunnerAuthorityV0 {
	readonly instanceId: string;
	readonly fingerprintId: string;
}

export function isEndoRunnerAuthorityV0(value: unknown): value is EndoRunnerAuthorityV0 {
	if (typeof value !== "object" || value === null) return false;
	const runner = value as Record<string, unknown>;
	return (
		Object.keys(runner).sort().join() === "fingerprintId,instanceId" &&
		typeof runner.instanceId === "string" &&
		/^[0-9a-f]{16}$/.test(runner.instanceId) &&
		typeof runner.fingerprintId === "string" &&
		isEndoIdentifierV0(runner.fingerprintId, "evidence")
	);
}

export function endoSameRunnerAuthorityV0(
	a: EndoRunnerAuthorityV0 | null | undefined,
	b: EndoRunnerAuthorityV0 | null | undefined,
): boolean {
	return a != null && b != null && a.instanceId === b.instanceId && a.fingerprintId === b.fingerprintId;
}
