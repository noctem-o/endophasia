// ACP v1 runtime discovery and fingerprinting (`endo.harness-fingerprint.v1`).
//
// Observes an operator-selected ACP agent executable without modifying, installing, or upgrading it, and without
// inferring agent identity or capabilities from the executable name.
// - Resolves explicit executable path or bare command on PATH (never via shell).
// - Follows symlinks (`realpath`), hashes the entrypoint (`sha256`), checks for an optional nearby `package.json`.
// - Generic ACP binaries/scripts do not expose a verified package-scoped runtime-content tree and may not support a
//   universal `--version` flag; missing facts are recorded explicitly as gaps, producing honest `reduced` confidence so
//   capability evidence is scoped strictly to the exact observation (`fingerprintId`) and never carried over silently.

import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { access, constants, readFile, realpath, stat } from "node:fs/promises";
import { delimiter, dirname, isAbsolute, join, resolve } from "node:path";
import {
	type EndoHarnessFingerprintFactV1,
	type EndoHarnessFingerprintMethodV1,
	type EndoHarnessFingerprintV1,
	endoHarnessIdentityBasisV1,
	endoHarnessIdentityConfidenceV1,
	validateEndoHarnessFingerprintV1,
} from "../../protocol/harness.ts";
import { canonicalEndoJsonV0, sha256HexV0 } from "../../runtime/contracts/canonical-json.ts";
import { ACP_MAPPING_VERSION } from "./translate.ts";

export const ACP_ADAPTER_VERSION_V0 = "acp-v1-live-adapter.1";
export const ACP_SUITE_VERSION_V0 = "acp-v1-live-suite.1";
export const ACP_LIVE_MAPPING_VERSION_V0 = ACP_MAPPING_VERSION;

export interface AcpExecutableSelectionV0 {
	/** Explicit executable path or bare command name (resolved on PATH if bare). Never shell-interpolated. */
	readonly command: string;
	/** PATH override for bare command resolution. Default: `process.env.PATH`. */
	readonly path?: string;
	/** Base directory for relative explicit paths. Default: `process.cwd()`. */
	readonly cwd?: string;
}

export interface AcpFingerprintOptionsV0 extends AcpExecutableSelectionV0 {
	/** Configured attachment identity, e.g. `acp.default`. */
	readonly attachment: string;
	/** Optional runtime-reported version observed from ACP `initialize.agentInfo.version` (clearly reported, not verified). */
	readonly reportedVersion?: string | null;
	/** Max entrypoint size hashed in bytes. Default: 512 MiB. */
	readonly maxEntrypointBytes?: number;
	/** Clock override for deterministic tests. */
	readonly now?: () => Date;
}

export class AcpFingerprintErrorV0 extends Error {
	constructor(message: string) {
		super(message);
		this.name = "AcpFingerprintErrorV0";
	}
}

const SEMVER_PATTERN = /\b(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?)\b/;

async function isExecutableFile(path: string): Promise<boolean> {
	try {
		const info = await stat(path);
		if (!info.isFile()) return false;
		await access(path, constants.X_OK);
		return true;
	} catch {
		return false;
	}
}

/** Resolve an explicit path or bare executable name on PATH without shell interpolation. */
export async function resolveAcpExecutableV0(selection: AcpExecutableSelectionV0): Promise<{
	requested: string;
	method: "explicit-path" | "path-search";
	resolvedPath: string | null;
	reason?: string;
}> {
	const raw = selection.command;
	if (typeof raw !== "string" || raw.length === 0 || /[\u0000-\u001f\u007f]/.test(raw)) {
		throw new AcpFingerprintErrorV0("the ACP agent command must be a non-empty executable path or command name");
	}
	const cwd = selection.cwd ?? process.cwd();
	if (/[\\/]/.test(raw)) {
		const resolved = isAbsolute(raw) ? raw : resolve(cwd, raw);
		if (await isExecutableFile(resolved)) {
			return { requested: raw, method: "explicit-path", resolvedPath: resolved };
		}
		return {
			requested: raw,
			method: "explicit-path",
			resolvedPath: null,
			reason: "the explicit ACP agent command is not an executable file",
		};
	}
	const searchPath = selection.path ?? process.env.PATH ?? "";
	for (const directory of searchPath.split(delimiter)) {
		if (directory.length === 0 || !isAbsolute(directory)) continue;
		const candidate = join(directory, raw);
		if (await isExecutableFile(candidate)) {
			return { requested: raw, method: "path-search", resolvedPath: candidate };
		}
	}
	return { requested: raw, method: "path-search", resolvedPath: null, reason: `${raw} was not found on PATH` };
}

async function sha256File(path: string, maxBytes: number): Promise<{ sha256: string; bytes: number } | string> {
	const info = await stat(path);
	if (info.size > maxBytes) return `the entrypoint is ${info.size} bytes, over the ${maxBytes}-byte hashing bound`;
	const hash = createHash("sha256");
	let bytes = 0;
	await new Promise<void>((done, fail) => {
		createReadStream(path)
			.on("data", (chunk) => {
				bytes += chunk.length;
				hash.update(chunk);
			})
			.on("error", fail)
			.on("end", () => done());
	});
	return { sha256: hash.digest("hex"), bytes };
}

async function nearestPackageManifest(
	start: string,
): Promise<{ name: string; version: string; root: string } | string> {
	let directory = dirname(start);
	for (let depth = 0; depth < 6; depth += 1) {
		const manifestPath = join(directory, "package.json");
		try {
			const parsed: unknown = JSON.parse(await readFile(manifestPath, "utf8"));
			if (typeof parsed === "object" && parsed !== null) {
				const { name, version } = parsed as { name?: unknown; version?: unknown };
				if (typeof name === "string" && name.length > 0 && typeof version === "string" && version.length > 0) {
					return { name: name.slice(0, 256), version: version.slice(0, 256), root: directory };
				}
			}
			return `the nearest package.json (${manifestPath}) declares no name and version`;
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
				return `the package manifest ${manifestPath} is unreadable`;
			}
		}
		const parent = dirname(directory);
		if (parent === directory) break;
		directory = parent;
	}
	return "no package.json manifest was found above the ACP executable";
}

/**
 * Collect one honest `endo.harness-fingerprint.v1` for the selected ACP agent executable.
 * Never infers agent identity or capabilities from the executable name. Records an explicit `runtimeContent`
 * gap so confidence stays honestly `reduced` unless a verified runtime-content digest exists.
 */
export async function fingerprintAcpRuntimeV0(options: AcpFingerprintOptionsV0): Promise<EndoHarnessFingerprintV1> {
	const now = options.now ?? (() => new Date());
	const methods: EndoHarnessFingerprintMethodV1[] = [];
	const gaps: { fact: EndoHarnessFingerprintFactV1; reason: string }[] = [];

	const resolution = await resolveAcpExecutableV0(options);
	methods.push(resolution.method);
	if (resolution.resolvedPath === null) {
		throw new AcpFingerprintErrorV0(
			`the ACP agent command could not be resolved: ${resolution.reason ?? "unknown reason"}`,
		);
	}

	let realPath: string | null = null;
	try {
		realPath = await realpath(resolution.resolvedPath);
		methods.push("realpath");
	} catch {
		gaps.push({ fact: "realPath", reason: "the resolved path could not be followed to a real path" });
	}

	let entrypoint: { sha256: string; bytes: number } | null = null;
	let pkg: { name: string; version: string; root: string } | null = null;

	if (realPath !== null) {
		try {
			const hashed = await sha256File(realPath, options.maxEntrypointBytes ?? 512 * 1024 * 1024);
			if (typeof hashed === "string") gaps.push({ fact: "entrypoint", reason: hashed });
			else {
				entrypoint = hashed;
				methods.push("entrypoint-sha256");
			}
		} catch {
			gaps.push({ fact: "entrypoint", reason: "the entrypoint could not be read" });
		}
		const found = await nearestPackageManifest(realPath);
		if (typeof found === "string") gaps.push({ fact: "package", reason: found });
		else {
			pkg = found;
			methods.push("package-manifest");
		}
		gaps.push({
			fact: "runtimeContent",
			reason:
				"generic ACP agent executable layout does not expose a verified package-scoped runtime-content tree; entrypoint digest covers the launched binary/script only",
		});
	} else {
		gaps.push({ fact: "entrypoint", reason: "no real path to hash" });
		gaps.push({ fact: "package", reason: "no real path to search from" });
		gaps.push({ fact: "runtimeContent", reason: "no real path to scope runtime content from" });
	}

	let versionText: string | null = null;
	let version: string | null = null;
	if (typeof options.reportedVersion === "string" && options.reportedVersion.trim().length > 0) {
		versionText = options.reportedVersion.trim().slice(0, 1024);
		version = SEMVER_PATTERN.exec(versionText)?.[1] ?? null;
		if (version === null) {
			gaps.push({
				fact: "version",
				reason: "agent-reported version from initialize is not a semver string",
			});
		}
	} else {
		gaps.push({
			fact: "version",
			reason:
				"generic ACP executables are not probed with --version; runtime version is only known if initialize reports it",
		});
	}

	const local: EndoHarnessFingerprintV1["local"] = {
		requested: resolution.requested,
		resolvedPath: resolution.resolvedPath,
		realPath,
		entrypoint,
		package: pkg,
		runtimeContent: null,
	};
	const reported = { versionText, version };
	if (realPath === null && version === null) {
		throw new AcpFingerprintErrorV0("neither a real path nor a reported version identifies the ACP runtime");
	}
	const identity = {
		basis: "runtime-content.v1" as const,
		digest: sha256HexV0(canonicalEndoJsonV0(endoHarnessIdentityBasisV1({ runtime: "acp", local, reported }))),
		confidence: endoHarnessIdentityConfidenceV1({ local, reported }),
	};
	const body = {
		schemaVersion: "endo.harness-fingerprint.v1" as const,
		attachment: options.attachment,
		runtime: "acp",
		observedAt: now().toISOString(),
		methods,
		local,
		reported,
		gaps,
		identity,
	};
	const fingerprint = { ...body, id: `endo.evidence.acp-fingerprint.${sha256HexV0(canonicalEndoJsonV0(body))}` };
	const validated = validateEndoHarnessFingerprintV1(fingerprint);
	if (validated === null) {
		throw new AcpFingerprintErrorV0("the collected ACP fingerprint failed protocol validation");
	}
	return validated;
}

/** Deterministic SHA-256 over the ACP launch & negotiated handshake configuration subset. */
export function acpConfigurationDigestV0(effective: {
	readonly command: string;
	readonly args: readonly string[];
	readonly cwd: string;
	readonly protocolVersion: number;
	readonly capabilitiesDigest?: string | null;
}): string {
	return sha256HexV0(
		canonicalEndoJsonV0({
			command: effective.command,
			args: [...effective.args],
			cwd: effective.cwd,
			protocolVersion: effective.protocolVersion,
			capabilitiesDigest: effective.capabilitiesDigest ?? null,
		} as never),
	);
}
