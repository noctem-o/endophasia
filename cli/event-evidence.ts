import {
	type EndoEventStoreReadV0,
	type EndoEventStreamReadV0,
	readEndoEventStoreV0,
} from "../storage/event-store-read.ts";

export function completeEndoEventEvidenceV0(read: EndoEventStoreReadV0): boolean {
	return read.evidence && read.coverage.verification === "global" && read.aggregate === "complete";
}

export function incompleteEndoEventEvidenceV0(
	root: string,
	read: EndoEventStoreReadV0,
	streams?: readonly EndoEventStreamReadV0[],
): TypeError {
	if (!read.evidence) return new TypeError(`event evidence unavailable in ${root}: ${read.reason}`);
	const details = (streams ?? read.streams).flatMap(({ standing }) =>
		standing.completeness === "complete"
			? []
			: [`${standing.key}: ${standing.completeness}${standing.reason === null ? "" : ` (${standing.reason})`}`],
	);
	if (read.coverage.verification !== "global")
		details.push(
			`global verification unavailable (${read.format}; commitments: ${read.coverage.commitmentInventory})`,
		);
	return new TypeError(`incomplete event evidence in ${root}: ${details.join("; ") || read.aggregate}`);
}

export function completeEndoEventStreamsV0(
	root: string,
	read = readEndoEventStoreV0(root),
): readonly EndoEventStreamReadV0[] {
	if (!read.evidence || !completeEndoEventEvidenceV0(read)) throw incompleteEndoEventEvidenceV0(root, read);
	return read.streams;
}
