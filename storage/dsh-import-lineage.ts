import { createPrivateKey, createPublicKey, sign, verify } from "node:crypto";
import { lstatSync, realpathSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";
import {
	DSH_NATIVE_CHECKPOINT_PRODUCER_V0,
	DSH_NATIVE_LIFECYCLE_PRODUCER_V0,
	DSH_NATIVE_RECORDING_ID_PREFIX_V0,
	DSH_NATIVE_RECORDING_PRODUCER_V0,
} from "../protocol/dsh-import.ts";
import type { EndoEventV0 } from "../protocol/event.ts";
import { canonicalEndoJsonV0, sha256HexV0 } from "../runtime/contracts/canonical-json.ts";
import type { EndoDigestKeyV0 } from "../runtime/contracts/keyed-digest.ts";
import { endoDigestKeyPathV0, readEndoDigestKeyV0 } from "./digest-key.ts";

const schemaVersion = "endo.dsh-legacy-lineage.v0";
const pkcs8 = "302e020100300506032b657004220420";
const spki = "302a300506032b6570032100";
const body = (sentinel: string, attachment: string, event: EndoEventV0, parent: EndoEventV0) =>
	Buffer.from(canonicalEndoJsonV0({ schemaVersion, sentinel, attachment, parent, event }));
const objectPayload = (payload: EndoEventV0["payload"]) =>
	payload !== null && typeof payload === "object" && !Array.isArray(payload) ? payload : null;

function claimsLineage(event: EndoEventV0, parent: EndoEventV0): boolean {
	return (
		(event.producer === DSH_NATIVE_LIFECYCLE_PRODUCER_V0 || event.producer === DSH_NATIVE_CHECKPOINT_PRODUCER_V0) &&
		event.source === "interpretation" &&
		event.coordinates.sessionId?.startsWith("endo.session.dsh.") === true &&
		event.coordinates.sessionId === parent.coordinates.sessionId &&
		event.derivedFrom.length === 1 &&
		event.derivedFrom[0] === parent.id &&
		parent.producer === DSH_NATIVE_RECORDING_PRODUCER_V0 &&
		parent.source === "runtime-fact" &&
		parent.derivedFrom.length === 0 &&
		parent.kind !== "dsh.session-imported" &&
		parent.id.startsWith(DSH_NATIVE_RECORDING_ID_PREFIX_V0)
	);
}

function loadTrustedKey(root: string, path: string): EndoDigestKeyV0 {
	const keyPath = realpathSync(path);
	const store = realpathSync(root);
	for (const location of [
		relative(store, keyPath),
		relative(store, resolve(path)),
		relative(resolve(root), resolve(path)),
	]) {
		if (location === "" || (!isAbsolute(location) && location !== ".." && !location.startsWith(`..${sep}`)))
			throw new TypeError("DSH lineage requires an installation key outside the store");
	}
	const info = lstatSync(keyPath, { bigint: true });
	if (
		!info.isFile() ||
		info.nlink !== 1n ||
		(process.platform !== "win32" && ((info.mode & 0o077n) !== 0n || Number(info.uid) !== process.getuid?.()))
	)
		throw new TypeError("DSH lineage requires a singly linked, private installation key");
	const key = readEndoDigestKeyV0(keyPath, () => {});
	const after = lstatSync(keyPath, { bigint: true });
	if (after.dev !== info.dev || after.ino !== info.ino || after.ctimeNs !== info.ctimeNs)
		throw new TypeError("DSH lineage key changed while it was read");
	return key;
}

function privateKey(key: EndoDigestKeyV0) {
	const seed = key.digest({ schemaVersion: "endo.dsh-legacy-lineage-key.v0" }).value;
	return createPrivateKey({ key: Buffer.from(pkcs8 + seed, "hex"), format: "der", type: "pkcs8" });
}

export function endoDshLegacyLineagePublicKeyV0(root: string): string | undefined {
	try {
		const key = loadTrustedKey(root, endoDigestKeyPathV0());
		return createPublicKey(privateKey(key))
			.export({ format: "der", type: "spki" })
			.toString("hex")
			.slice(spki.length);
	} catch {
		return undefined;
	}
}

export const ENDO_DSH_LINEAGE_PUBLIC_KEY_PATTERN_V0 = /^[0-9a-f]{64}$/;

export function endoDshLegacyLineageSignerV0(
	root: string,
	keyPath: string,
	key: EndoDigestKeyV0,
	rawSentinel: string,
	attachment: string,
) {
	const sentinel = sha256HexV0(rawSentinel);
	let signer: ReturnType<typeof privateKey> | undefined;
	return (event: EndoEventV0, parent: EndoEventV0, expected: EndoEventV0): EndoEventV0 => {
		const payload = objectPayload(event.payload);
		if (
			!claimsLineage(event, parent) ||
			payload === null ||
			canonicalEndoJsonV0(parent) !== canonicalEndoJsonV0({ ...expected, at: parent.at })
		)
			throw new TypeError("DSH legacy lineage did not match a recorded row and its interpretation");
		if (signer === undefined) {
			const trusted = loadTrustedKey(root, keyPath);
			if (trusted.keyId !== key.keyId) throw new TypeError("DSH lineage key changed during import");
			signer = privateKey(trusted);
		}
		return {
			...event,
			payload: {
				...payload,
				legacyImportBinding: sign(null, body(sentinel, attachment, event, parent), signer).toString("hex"),
			},
		};
	};
}

export function endoDshLegacyLineageVerifierV0(root: string, rawSentinel: string, trustedPublicKey?: string) {
	const sentinel = sha256HexV0(rawSentinel);
	let key: ReturnType<typeof createPublicKey> | null | undefined;
	return (attachment: string, event: EndoEventV0, parent: EndoEventV0): boolean => {
		const fields = objectPayload(event.payload);
		if (!claimsLineage(event, parent) || fields === null) return false;
		const { legacyImportBinding, ...payload } = fields;
		if (typeof legacyImportBinding !== "string" || !/^[0-9a-f]{128}$/.test(legacyImportBinding)) return false;
		if (key === undefined) {
			const encoded = trustedPublicKey ?? endoDshLegacyLineagePublicKeyV0(root);
			key =
				encoded !== undefined && ENDO_DSH_LINEAGE_PUBLIC_KEY_PATTERN_V0.test(encoded)
					? createPublicKey({ key: Buffer.from(spki + encoded, "hex"), format: "der", type: "spki" })
					: null;
		}
		return (
			key !== null &&
			verify(
				null,
				body(sentinel, attachment, { ...event, payload }, parent),
				key,
				Buffer.from(legacyImportBinding, "hex"),
			)
		);
	};
}
