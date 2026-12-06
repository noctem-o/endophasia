// ACP v1 capability catalogue, evidence construction, and conservative state derivation (`protocol/harness.ts`).
//
// Reuses `endo.capability-evidence.v0`, `endo.capability-state.v0`, and `endo.harness-change.v1`.
// Strictly enforces reduced-confidence non-carryover: evidence recorded against a reduced-confidence fingerprint
// applies ONLY to that exact observation (`dependencies.fingerprintId === current.id`), never carried across
// observations. A fixture passing conformance never admits a real installed agent's capabilities.

import type { EndoConformanceClassificationV0 } from "../../protocol/evaluation.ts";
import {
	type EndoCapabilityCheckKindV0,
	type EndoCapabilityDependenciesV0,
	type EndoCapabilityEvidenceV0,
	type EndoCapabilityStateEntryV0,
	type EndoCapabilityStateV0,
	type EndoHarnessChangeV1,
	type EndoHarnessDifferenceV1,
	type EndoHarnessFingerprintRecordV0,
	type EndoHarnessObservationRefV1,
	endoCapabilityStatusForV0,
	endoHarnessIdentityBasisNameV0,
	endoHarnessRuntimeContentV0,
	validateEndoCapabilityEvidenceV0,
	validateEndoCapabilityStateV0,
	validateEndoHarnessChangeV1,
} from "../../protocol/harness.ts";
import { canonicalEndoJsonV0, sha256HexV0 } from "../../runtime/contracts/canonical-json.ts";
import { ACP_ADAPTER_VERSION_V0, ACP_LIVE_MAPPING_VERSION_V0, ACP_SUITE_VERSION_V0 } from "./identity.ts";

export interface AcpCapabilityV0 {
	readonly id: string;
	readonly meaning: string;
	readonly requires: EndoCapabilityCheckKindV0;
	readonly control: boolean;
}

export const ACP_CAPABILITIES_V0: readonly AcpCapabilityV0[] = Object.freeze([
	{
		id: "acp.protocol.initialize",
		meaning: "initialize handshake negotiates pinned ACP v1 and returns a schema-valid InitializeResponse over stdio",
		requires: "local-protocol",
		control: false,
	},
	{
		id: "acp.session.new",
		meaning: "session/new creates one explicitly owned fresh ACP v1 session in the target cwd",
		requires: "local-protocol",
		control: false,
	},
	{
		id: "acp.session.prompt",
		meaning: "session/prompt dispatches one operator-authorized idle-only text prompt turn on the owned session",
		requires: "local-protocol",
		control: true,
	},
	{
		id: "acp.session.cancel",
		meaning:
			"terminal-owned session/cancel notification targets the session without a native turn identifier or acknowledgement (not exact Studio Stop)",
		requires: "local-protocol",
		control: false,
	},
]);

export interface AcpCheckDefinitionV0 {
	readonly name: string;
	readonly version: string;
	readonly kind: EndoCapabilityCheckKindV0;
	readonly capabilities: readonly string[];
	readonly procedure: string;
}

export const ACP_HANDSHAKE_CHECK_DEF_V0: AcpCheckDefinitionV0 = Object.freeze({
	name: "acp-v1-live-handshake",
	version: "1",
	kind: "local-protocol",
	capabilities: ["acp.protocol.initialize", "acp.session.new", "acp.session.prompt", "acp.session.cancel"],
	procedure:
		"Launch the explicitly configured ACP agent command without shell interpolation, negotiate pinned ACP v1 InitializeResponse, and open one fresh session via session/new with fs/terminal capabilities disabled (zero provider inference).",
});

export function acpCheckDefinitionDigestV0(definition: AcpCheckDefinitionV0): string {
	return sha256HexV0(canonicalEndoJsonV0({ ...definition, capabilities: [...definition.capabilities] }));
}

function contentId(prefix: string, body: unknown): string {
	return `endo.evidence.${prefix}.${sha256HexV0(canonicalEndoJsonV0(body))}`;
}

function observationRef(fingerprint: EndoHarnessFingerprintRecordV0): EndoHarnessObservationRefV1 {
	return {
		fingerprintId: fingerprint.id,
		identityDigest: fingerprint.identity.digest,
		confidence: fingerprint.identity.confidence,
		version: fingerprint.reported.version,
		realPath: fingerprint.local.realPath,
		basis: endoHarnessIdentityBasisNameV0(fingerprint),
	};
}

export function acpFingerprintDifferencesV0(
	previous: EndoHarnessFingerprintRecordV0,
	current: EndoHarnessFingerprintRecordV0,
): EndoHarnessDifferenceV1[] {
	const differences: EndoHarnessDifferenceV1[] = [];
	const crossBasis = endoHarnessIdentityBasisNameV0(previous) !== endoHarnessIdentityBasisNameV0(current);
	if (previous.local.realPath !== current.local.realPath) differences.push("realPath");
	if ((previous.local.entrypoint?.sha256 ?? null) !== (current.local.entrypoint?.sha256 ?? null))
		differences.push("entrypoint");
	if (
		(previous.local.package?.name ?? null) !== (current.local.package?.name ?? null) ||
		(previous.local.package?.version ?? null) !== (current.local.package?.version ?? null)
	)
		differences.push("package");
	if (previous.reported.version !== current.reported.version) differences.push("version");
	const contentKey = (fp: EndoHarnessFingerprintRecordV0) => {
		const rc = endoHarnessRuntimeContentV0(fp);
		return rc === null ? null : `${rc.scope}\n${rc.sha256}`;
	};
	if (!crossBasis && contentKey(previous) !== contentKey(current)) differences.push("runtimeContent");
	if (previous.identity.confidence !== current.identity.confidence) differences.push("confidence");
	if (crossBasis) differences.push("identityBasis");
	return differences;
}

export function acpChangeV0(args: {
	attachment: string;
	previous: EndoHarnessFingerprintRecordV0 | null;
	current: EndoHarnessFingerprintRecordV0 | null;
	failure?: string;
	at: string;
}): EndoHarnessChangeV1 {
	const { attachment, previous, current, at } = args;
	let body: Omit<EndoHarnessChangeV1, "id">;
	if (current === null) {
		body = {
			schemaVersion: "endo.harness-change.v1",
			attachment,
			runtime: "acp",
			at,
			kind: "collection-failed",
			previous: previous === null ? null : observationRef(previous),
			current: null,
			differences: [],
			versionOrder: "unknown",
			failure: (args.failure ?? "the ACP runtime could not be identified").slice(0, 2048),
		};
	} else if (previous === null) {
		body = {
			schemaVersion: "endo.harness-change.v1",
			attachment,
			runtime: "acp",
			at,
			kind: "first-observation",
			previous: null,
			current: observationRef(current),
			differences: [],
			versionOrder: "unknown",
		};
	} else {
		const same =
			previous.identity.digest === current.identity.digest &&
			endoHarnessIdentityBasisNameV0(previous) === endoHarnessIdentityBasisNameV0(current);
		const differences = same ? [] : acpFingerprintDifferencesV0(previous, current);
		body = {
			schemaVersion: "endo.harness-change.v1",
			attachment,
			runtime: "acp",
			at,
			kind: same ? "unchanged" : "changed",
			previous: observationRef(previous),
			current: observationRef(current),
			differences,
			versionOrder: "unknown",
		};
	}
	const record = { ...body, id: contentId("acp-change", body) };
	const validated = validateEndoHarnessChangeV1(record);
	if (validated === null) throw new TypeError("ACP harness change record failed protocol validation");
	return validated;
}

export function acpDependenciesV0(
	fingerprint: EndoHarnessFingerprintRecordV0,
	configurationDigest: string,
): EndoCapabilityDependenciesV0 {
	return {
		fingerprintId: fingerprint.id,
		identityDigest: fingerprint.identity.digest,
		confidence: fingerprint.identity.confidence,
		adapterVersion: ACP_ADAPTER_VERSION_V0,
		mappingVersion: ACP_LIVE_MAPPING_VERSION_V0,
		suiteVersion: ACP_SUITE_VERSION_V0,
		configurationDigest,
		extension: null,
	};
}

export function acpEvidenceV0(args: {
	attachment: string;
	capability: string;
	definition: AcpCheckDefinitionV0;
	dependencies: EndoCapabilityDependenciesV0;
	inputs: unknown;
	expected: string;
	observed: string;
	classification: EndoConformanceClassificationV0;
	evidence: string[];
	limitations: string[];
	at: string;
}): EndoCapabilityEvidenceV0 {
	const body = {
		schemaVersion: "endo.capability-evidence.v0" as const,
		attachment: args.attachment,
		runtime: "acp",
		capability: args.capability,
		check: {
			name: args.definition.name,
			version: args.definition.version,
			kind: args.definition.kind,
			definitionDigest: acpCheckDefinitionDigestV0(args.definition),
		},
		dependencies: args.dependencies,
		inputsDigest: sha256HexV0(canonicalEndoJsonV0(args.inputs as never)),
		expected: args.expected.slice(0, 4096),
		observed: args.observed.slice(0, 4096),
		classification: args.classification,
		evidence: [...args.evidence],
		limitations: args.limitations.map((l) => l.slice(0, 4096)),
		at: args.at,
	};
	const record = { ...body, id: contentId("acp-capability", body) };
	const validated = validateEndoCapabilityEvidenceV0(record);
	if (validated === null) throw new TypeError(`ACP capability evidence for ${args.capability} failed validation`);
	return validated;
}

const RANK: Readonly<Record<EndoConformanceClassificationV0, number>> = {
	MISMATCH: 0,
	UNAVAILABLE: 1,
	PARTIAL: 2,
	QUALIFIED: 3,
	EXACT: 4,
};

/**
 * Derive current `endo.capability-state.v0` for ACP.
 * Strictly enforces reduced-confidence non-carryover: when `currentFingerprint.identity.confidence === "reduced"`,
 * ONLY evidence with `dependencies.fingerprintId === currentFingerprint.id` applies.
 */
export function deriveAcpCapabilityStateV0(args: {
	attachment: string;
	currentFingerprint: EndoHarnessFingerprintRecordV0 | null;
	evidence: readonly EndoCapabilityEvidenceV0[];
	configurationDigest: string;
	expectedCheckDigests?: Readonly<Record<string, string>>;
	at: string;
}): EndoCapabilityStateV0 {
	const fp = args.currentFingerprint;
	const checkDigests = args.expectedCheckDigests ?? {
		[ACP_HANDSHAKE_CHECK_DEF_V0.name]: acpCheckDefinitionDigestV0(ACP_HANDSHAKE_CHECK_DEF_V0),
	};

	const applies = (ev: EndoCapabilityEvidenceV0): boolean => {
		if (fp === null) return false;
		if (ev.attachment !== args.attachment || ev.runtime !== "acp") return false;
		if (ev.dependencies.identityDigest !== fp.identity.digest) return false;
		const sameObservation = ev.dependencies.fingerprintId === fp.id;
		if (!sameObservation && (fp.identity.confidence !== "strong" || ev.dependencies.confidence !== "strong")) {
			return false;
		}
		if (
			ev.dependencies.adapterVersion !== ACP_ADAPTER_VERSION_V0 ||
			ev.dependencies.mappingVersion !== ACP_LIVE_MAPPING_VERSION_V0 ||
			ev.dependencies.suiteVersion !== ACP_SUITE_VERSION_V0
		) {
			return false;
		}
		if (ev.dependencies.configurationDigest !== args.configurationDigest) return false;
		const expectedDigest = checkDigests[ev.check.name];
		if (expectedDigest !== undefined && ev.check.definitionDigest !== expectedDigest) return false;
		return true;
	};

	const applicable = args.evidence.filter(applies);

	const capabilities: EndoCapabilityStateEntryV0[] = ACP_CAPABILITIES_V0.map((cap) => {
		if (fp === null) {
			return {
				capability: cap.id,
				status: "unverified",
				classification: null,
				evidenceId: null,
				reason: "No ACP runtime fingerprint has been observed.",
				requires: cap.requires,
			};
		}
		const matching = applicable.filter((e) => e.capability === cap.id);
		if (matching.length === 0) {
			return {
				capability: cap.id,
				status: "unverified",
				classification: null,
				evidenceId: null,
				reason: `No current handshake evidence exists for ${cap.id} on this observation.`,
				requires: cap.requires,
			};
		}
		const latestByCheck = new Map<string, EndoCapabilityEvidenceV0>();
		for (const item of matching) latestByCheck.set(item.check.name, item);
		let chosen: EndoCapabilityEvidenceV0 | null = null;
		for (const item of latestByCheck.values()) {
			if (chosen === null || RANK[item.classification] <= RANK[chosen.classification]) {
				chosen = item;
			}
		}
		const c = chosen!;
		const status = endoCapabilityStatusForV0(c.classification);
		const reason =
			c.limitations.length > 0 ? `${c.observed} (${c.limitations[0]})`.slice(0, 512) : c.observed.slice(0, 512);
		return {
			capability: cap.id,
			status,
			classification: c.classification,
			evidenceId: c.id,
			reason,
			requires: cap.requires,
		};
	});

	const state: EndoCapabilityStateV0 = {
		schemaVersion: "endo.capability-state.v0",
		attachment: args.attachment,
		runtime: "acp",
		at: args.at,
		fingerprintId: fp?.id ?? null,
		capabilities,
	};
	const validated = validateEndoCapabilityStateV0(state);
	if (validated === null) throw new TypeError("derived ACP capability state failed protocol validation");
	return validated;
}

/** Build the current-observation handshake evidence & capability state after ACP v1 `initialize` + `session/new`. */
export function buildAcpHandshakeCapabilityEvidenceV0(args: {
	readonly attachment: string;
	readonly fingerprint: EndoHarnessFingerprintRecordV0;
	readonly configurationDigest: string;
	readonly protocolVersion: number;
	readonly sessionOpened: boolean;
	readonly at: string;
}): {
	readonly evidence: readonly EndoCapabilityEvidenceV0[];
	readonly capabilityState: EndoCapabilityStateV0;
} {
	const dependencies = acpDependenciesV0(args.fingerprint, args.configurationDigest);
	const inputs = {
		protocolVersion: args.protocolVersion,
		sessionOpened: args.sessionOpened,
		configurationDigest: args.configurationDigest,
	};
	const evidence: EndoCapabilityEvidenceV0[] = [
		acpEvidenceV0({
			attachment: args.attachment,
			capability: "acp.protocol.initialize",
			definition: ACP_HANDSHAKE_CHECK_DEF_V0,
			dependencies,
			inputs,
			expected: "Agent negotiates ACP protocolVersion 1 with a schema-valid InitializeResponse.",
			observed: `Agent negotiated ACP protocolVersion ${args.protocolVersion}.`,
			classification: args.protocolVersion === 1 ? "EXACT" : "MISMATCH",
			evidence: [args.fingerprint.id],
			limitations: [
				"agentInfo and agentCapabilities are runtime-reported claims, not verified executable identity.",
			],
			at: args.at,
		}),
		acpEvidenceV0({
			attachment: args.attachment,
			capability: "acp.session.new",
			definition: ACP_HANDSHAKE_CHECK_DEF_V0,
			dependencies,
			inputs,
			expected: "session/new creates one fresh owned ACP session in the explicit workspace cwd.",
			observed: args.sessionOpened
				? "session/new returned a schema-valid NewSessionResponse with non-empty sessionId."
				: "session/new did not open a session.",
			classification: args.sessionOpened ? "QUALIFIED" : "UNAVAILABLE",
			evidence: [args.fingerprint.id],
			limitations: [
				"ACP session IDs are agent-local and instance-qualified; run/turn IDs are unavailable in ACP v1.",
			],
			at: args.at,
		}),
		acpEvidenceV0({
			attachment: args.attachment,
			capability: "acp.session.prompt",
			definition: ACP_HANDSHAKE_CHECK_DEF_V0,
			dependencies,
			inputs,
			expected: "Baseline ACP v1 idle-only text session/prompt is callable on an open session.",
			observed: args.sessionOpened
				? "ACP v1 initialize + session/new succeeded; baseline idle-only text session/prompt is admissible for this live attachment."
				: "No ACP v1 session is open.",
			classification: args.sessionOpened ? "QUALIFIED" : "UNAVAILABLE",
			evidence: [args.fingerprint.id],
			limitations: ["Baseline transport admission only; does not establish provider inference or model identity."],
			at: args.at,
		}),
		acpEvidenceV0({
			attachment: args.attachment,
			capability: "acp.session.cancel",
			definition: ACP_HANDSHAKE_CHECK_DEF_V0,
			dependencies,
			inputs,
			expected: "session/cancel is a session-scoped notification without acknowledgement or turn target.",
			observed:
				"ACP v1 session/cancel is available only as terminal-owned session cancellation; exact Studio Stop remains unavailable.",
			classification: "UNAVAILABLE",
			evidence: [args.fingerprint.id],
			limitations: [
				"session/cancel targets the session without a native turn ID or acknowledgement, so it does not satisfy exact Studio Stop.",
			],
			at: args.at,
		}),
	];
	const capabilityState = deriveAcpCapabilityStateV0({
		attachment: args.attachment,
		currentFingerprint: args.fingerprint,
		evidence,
		configurationDigest: args.configurationDigest,
		at: args.at,
	});
	return { evidence, capabilityState };
}
