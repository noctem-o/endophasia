import { readEndoEventStoreV0 } from "../../storage/event-store-read.ts";

/** What the store recorded of one kind, in order. */
export function recordedPayloads(root: string, kind: string): unknown[] {
	const store = readEndoEventStoreV0(root);
	const events = store.evidence ? store.streams.flatMap((stream) => stream.events) : [];
	return events.filter((event) => event.kind === kind).map((event) => event.payload);
}
