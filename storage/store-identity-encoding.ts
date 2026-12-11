import { createHash } from "node:crypto";

const MANIFEST_VERSION = "endo.store-identity.v0";
const RECEIPT_VERSION = "endo.store-identity-receipt.v0";
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
export const ENDO_STORE_IDENTITY_MAX_BYTES_V0 = 512;

export type EndoStoreIdentityV0 = { readonly schemaVersion: typeof MANIFEST_VERSION; readonly storeUuid: string };
export type EndoStoreIdentityReceiptV0 = {
	readonly schemaVersion: typeof RECEIPT_VERSION;
	readonly storeUuid: string;
	readonly sha256: string;
};

function canonicalLine(value: object): string {
	return `${JSON.stringify(value)}\n`;
}

export function encodeEndoStoreIdentityV0(storeUuid: string): string {
	if (!UUID_V4.test(storeUuid)) throw new TypeError("expected a canonical UUIDv4");
	return canonicalLine({ schemaVersion: MANIFEST_VERSION, storeUuid });
}

function parseObject(text: string): Record<string, unknown> | null {
	if (Buffer.byteLength(text) > ENDO_STORE_IDENTITY_MAX_BYTES_V0) return null;
	try {
		const parsed: unknown = JSON.parse(text);
		if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed))
			return parsed as Record<string, unknown>;
	} catch {
		return null;
	}
	return null;
}

export function decodeEndoStoreIdentityV0(
	text: string,
): { state: "valid"; identity: EndoStoreIdentityV0 } | { state: "malformed" | "unsupported-version" } {
	const { schemaVersion, storeUuid } = parseObject(text) ?? {};
	if (
		typeof schemaVersion !== "string" ||
		!/^endo\.store-identity\.v(?:0|[1-9][0-9]*)$/.test(schemaVersion) ||
		typeof storeUuid !== "string" ||
		!UUID_V4.test(storeUuid) ||
		text !== canonicalLine({ schemaVersion, storeUuid })
	)
		return { state: "malformed" };
	if (schemaVersion !== MANIFEST_VERSION) return { state: "unsupported-version" };
	return { state: "valid", identity: { schemaVersion, storeUuid } };
}

export function endoStoreIdentityReceiptV0(storeUuid: string): EndoStoreIdentityReceiptV0 {
	return {
		schemaVersion: RECEIPT_VERSION,
		storeUuid,
		sha256: createHash("sha256").update(encodeEndoStoreIdentityV0(storeUuid)).digest("hex"),
	};
}

export function encodeEndoStoreIdentityReceiptV0(receipt: EndoStoreIdentityReceiptV0): string {
	return canonicalLine({ schemaVersion: RECEIPT_VERSION, storeUuid: receipt.storeUuid, sha256: receipt.sha256 });
}

export function readEndoStoreIdentityReceiptV0(text: string): EndoStoreIdentityReceiptV0 | null {
	const { storeUuid } = parseObject(text) ?? {};
	if (typeof storeUuid !== "string" || !UUID_V4.test(storeUuid)) return null;
	const receipt = endoStoreIdentityReceiptV0(storeUuid);
	const line = encodeEndoStoreIdentityReceiptV0(receipt);
	return text === line || text === line.slice(0, -1) ? receipt : null;
}
