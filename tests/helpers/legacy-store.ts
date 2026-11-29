import {
	createEndoDurableEventStoreV0,
	type EndoDurableEventStoreOptionsV0,
	type EndoDurableEventStoreV0,
} from "../../storage/event-store.ts";
import { assertEndoLegacyStoreWritableV0 } from "../../storage/store-format.ts";
import { acquireEndoLegacyWriterLockV0 } from "../../storage/writer-lock.ts";

/**
 * Test-only seeding of a legacy store: takes the root's legacy writer lock, opens the writable store with it, and releases
 * the lock on close. Production writers acquire their own handle; this is the fixture route, and says so.
 */
export function openTestLegacyStoreV0(
	root: string,
	options: Omit<EndoDurableEventStoreOptionsV0, "readOnly" | "writerLock"> = {},
): EndoDurableEventStoreV0 {
	assertEndoLegacyStoreWritableV0(root);
	const lock = acquireEndoLegacyWriterLockV0(root, "endo.test-seed");
	let store: EndoDurableEventStoreV0;
	try {
		store = createEndoDurableEventStoreV0(root, { ...options, writerLock: lock });
	} catch (error) {
		lock.release();
		throw error;
	}
	let closed = false;
	return {
		...store,
		get length() {
			return store.length;
		},
		close() {
			if (closed) return;
			closed = true;
			try {
				store.close();
			} finally {
				lock.release();
			}
		},
	};
}
