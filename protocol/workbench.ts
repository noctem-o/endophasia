// The workbench prompt chain (`endo.workbench.v0`): a NEW USER PROMPT sent through the DEVELOP workbench broker, as its own
// authorised, verified sequence. A prompt starts agent work; it is not an intervention (steering.md): STEER, QUEUE and STOP change a
// run that is already open, a prompt opens one. The two chains are therefore kept apart, in their own kinds.
//
//   proposed → authorized → dispatched → accepted            (or refused at any step)
//
// | Record (event kind)          | Source class       | What it is                                                              |
// | :--------------------------- | :----------------- | :---------------------------------------------------------------------- |
// | workbench.prompt-proposed    | policy-conclusion  | a prompt, by keyed digest, for one session and attachment                |
// | workbench.prompt-authorized  | authority-decision | allow or deny, bound to the proposal's id and digest                      |
// | workbench.prompt-dispatched  | runtime-fact       | Endophasia is sending the prompt to the runtime                           |
// | workbench.prompt-accepted    | runtime-fact       | the runtime's reply (Pi: a disposition). Acceptance, never completion     |
// | workbench.prompt-refused     | runtime-fact       | the broker's gate refused it, with a closed reason                        |
//
// The prompt text is NEVER in a record: only its keyed digest and byte length. Authorisation is recorded as what it was
// (`confirmation`): `terminal`, the local operator typing the phrase that carries the proposal's digest on the controlling terminal of the
// attached process; `terminal-code`, the operator typing there the short code the terminal showed for that one question (opt-in,
// `--confirm short`); or `session-authority`, a standing session authority (runtime/contracts/session-authority.ts) that the operator
// established once on the terminal and that the record names (`sessionAuthority`). `session-grant` is the historical spelling of the
// same thing, still written by nothing and still read by everything: a store written before DEVELOP-EVERYDAY-FIRST-001 keeps its
// meaning. A send nobody typed for is never recorded as `terminal`. The browser can request; it can never authorise. None of these is
// proof of identity. Completion is not recorded here: it is what the session's own lifecycle events show afterwards.
//
// The authority itself has two records, in the same store (DEVELOP-UX-002 §4.4, kept under their historical kind names so that older
// stores reduce and replay unchanged):
//
// | workbench.session-control-granted | authority-decision | an authority: its scope, basis, protection observed, and any budget |
// | workbench.session-control-ended   | policy-conclusion  | it ended, with a closed reason and the number of sends it covered |
//
// The workspace root is recorded as a keyed digest, never as a path. No token, pairing code or credential is ever in a record.

import { isEndoIdentifierV0 } from "./identity.ts";
import { isPlainJsonObjectV0, type JsonValueV0 } from "./primitives.ts";
import { isEndoRunnerAuthorityV0 } from "./runner-authority.ts";

const SESSION_GRANT_ID = /^endo\.evidence\.workbench-session-(?:grant|authority)-[0-9a-f]{32}$/;
/**
 * How a prompt's authorisation was confirmed. `session-authority` is the Everyday basis (DEVELOP-EVERYDAY-FIRST-001); `session-grant`
 * is the same basis under its earlier name and is still read, so an older store keeps its meaning.
 */
export const ENDO_WORKBENCH_CONFIRMATIONS_V0 = [
	"terminal",
	"terminal-code",
	"session-grant",
	"session-authority",
] as const;
export type EndoWorkbenchConfirmationV0 = (typeof ENDO_WORKBENCH_CONFIRMATIONS_V0)[number];
/** Why a session authority ended (runtime/contracts/session-authority.ts holds the same list; a test keeps them equal). */
export const ENDO_WORKBENCH_GRANT_END_REASONS_V0 = [
	"revoked-on-terminal",
	"revoked-by-page",
	"re-paired",
	"session-changed",
	"runner-changed",
	"workspace-changed",
	"policy-changed",
	"protection-lost",
	"budget-spent",
	"expired",
	"closing",
] as const;

/**
 * How a request was authorised, as the page is told it: `terminal` (the operator typed for this request) or `session-grant` (a standing
 * session authority covered it and nobody typed). `session-grant` is the page's own word for "authorised by session control"; the RECORD of
 * the same act says `confirmation: "session-authority"` with the authority's id, which is the precise form. The wire name is kept because
 * the page's gate reads it exactly, and renaming it would be a Studio change, not a runtime fact.
 */
export type EndoWorkbenchAuthorizedByV0 = "terminal" | "session-grant" | null;

export const ENDO_WORKBENCH_SCHEMA_V0 = "endo.workbench.v0";

/**
 * `GET authority` (DEVELOP-EVERYDAY-FIRST-001): the interaction mode in force, the protection observed, and the standing session
 * authority. Its own answer rather than a member of `status`, because the page's status reader is an exact-shape gate: a new member
 * there would make every older page read no status at all.
 */
export const ENDO_WORKBENCH_AUTHORITY_SCHEMA_V0 = "endo.workbench-authority.v0";

/** The workbench terminal's own commands that take no argument (DEVELOP-UX-002 adds `control` and `revoke`). */
export const ENDO_WORKBENCH_BARE_COMMANDS_V0 = ["pair", "control", "revoke", "unjoin"] as const;
export type EndoWorkbenchTerminalCommandV0 = (typeof ENDO_WORKBENCH_BARE_COMMANDS_V0)[number] | "attempt";

/**
 * The workbench terminal's own command, when a message's whole text is one: `pair`, `control`, `revoke`, `unjoin`, or `attempt` alone or with an
 * attempt id. A message
 * like that typed into the page's composer reaches the agent as chat, not as the command: it sends no attempt's brief and records no
 * authorisation (REVIEW-PILOT-001, run 1). The page refuses to ask for it, and the terminal warns when asked to approve one anyway. Plain
 * English such as "attempt it" is not a command: only an argument that starts like an attempt id is.
 */
export function endoWorkbenchTerminalCommandInV0(
	text: string,
): { command: EndoWorkbenchTerminalCommandV0; argument: string | null } | null {
	const words = text.trim().split(/\s+/);
	const bare = ENDO_WORKBENCH_BARE_COMMANDS_V0.find((command) => command === words[0]);
	if (words.length === 1 && bare !== undefined) return { command: bare, argument: null };
	if (words[0] !== "attempt") return null;
	if (words.length === 1) return { command: "attempt", argument: null };
	return words.length === 2 && /^endo\.attempt\./.test(words[1] as string)
		? { command: "attempt", argument: words[1] as string }
		: null;
}

export const ENDO_WORKBENCH_KINDS_V0 = {
	"workbench.prompt-proposed": "policy-conclusion",
	"workbench.prompt-authorized": "authority-decision",
	"workbench.prompt-dispatched": "runtime-fact",
	"workbench.prompt-accepted": "runtime-fact",
	"workbench.prompt-refused": "runtime-fact",
	"workbench.session-control-granted": "authority-decision",
	"workbench.session-control-ended": "policy-conclusion",
} as const;
export type EndoWorkbenchKindV0 = keyof typeof ENDO_WORKBENCH_KINDS_V0;

export const ENDO_WORKBENCH_REFUSAL_REASONS_V0 = [
	"not-authorized",
	"authorization-denied",
	"approval-timed-out",
	"authorization-expired",
	"session-ended",
	"runner-changed",
	"run-active",
	"stale-prompt-target",
	"capability-unavailable",
	"duplicate",
	"runtime-refused",
	// A prompt that carries a DEVELOP work attempt's brief (docs/designs/develop-attempt-execution.md), refused before it was sent:
	// the attempt, its task or its project no longer allowed it when the approval came back, or its authorisation record could not be
	// written. (`duplicate` is used when the attempt had already been authorised.) Readers never validate these payloads; a build that
	// predates them shows an unknown reason as it would any other.
	"attempt-changed",
	"attempt-not-recorded",
] as const;
export type EndoWorkbenchRefusalReasonV0 = (typeof ENDO_WORKBENCH_REFUSAL_REASONS_V0)[number];

export const ENDO_WORKBENCH_DISPOSITIONS_V0 = ["started", "queued", "handled"] as const;

/** The longest prompt the workbench accepts, in UTF-8 bytes. */
export const ENDO_WORKBENCH_MAX_PROMPT_BYTES_V0 = 16 * 1024;

const HEX64 = /^[0-9a-f]{64}$/;

export function isEndoWorkbenchProposalIdV0(value: unknown): value is string {
	return (
		typeof value === "string" &&
		isEndoIdentifierV0(value, "evidence") &&
		/^endo\.evidence\.workbench-prompt-[0-9a-f]{32}$/.test(value)
	);
}

function digestRef(value: unknown): boolean {
	if (typeof value !== "object" || value === null || !isPlainJsonObjectV0(value)) return false;
	const v = value as Record<string, unknown>;
	if (Object.keys(v).sort().join() !== "bytes,digest") return false;
	const d = v.digest as Record<string, unknown> | null;
	return (
		typeof v.bytes === "number" &&
		Number.isSafeInteger(v.bytes) &&
		v.bytes >= 1 &&
		v.bytes <= ENDO_WORKBENCH_MAX_PROMPT_BYTES_V0 &&
		typeof d === "object" &&
		d !== null &&
		d.algorithm === "hmac-sha256" &&
		typeof d.keyId === "string" &&
		typeof d.value === "string" &&
		HEX64.test(d.value)
	);
}

/** Validate a record's payload by its kind. Null when valid, or the problem. */
export function endoWorkbenchPayloadProblemV0(kind: string, payload: JsonValueV0): string | null {
	if (!(kind in ENDO_WORKBENCH_KINDS_V0)) return `unknown workbench kind ${kind}`;
	if (typeof payload !== "object" || payload === null || !isPlainJsonObjectV0(payload)) return "not an object";
	const p = payload as Record<string, unknown>;
	if (p.schemaVersion !== ENDO_WORKBENCH_SCHEMA_V0) return "wrong schemaVersion";
	if (kind === "workbench.session-control-granted" || kind === "workbench.session-control-ended")
		return sessionControlProblem(kind, p);
	if (!isEndoWorkbenchProposalIdV0(p.proposalId)) return "proposalId must be endo.evidence.workbench-prompt-<32 hex>";
	const runner = "runner" in p ? ["runner"] : [];
	if (runner.length && !isEndoRunnerAuthorityV0(p.runner)) return "invalid runner binding";
	const keys = (...names: string[]) =>
		Object.keys(p).sort().join() === ["proposalId", "schemaVersion", ...names].sort().join();
	switch (kind as EndoWorkbenchKindV0) {
		case "workbench.prompt-proposed":
			if (!keys("session", "attachment", "message", "proposalDigest", "origin", "proposedAt", ...runner))
				return "unexpected members";
			if (typeof p.session !== "string" || !isEndoIdentifierV0(p.session, "session"))
				return "session must be an endo session";
			if (typeof p.attachment !== "string" || p.attachment.length < 1 || p.attachment.length > 256)
				return "attachment is required";
			if (!digestRef(p.message)) return "message must be a keyed digest and a byte length";
			if (typeof p.proposalDigest !== "string" || !HEX64.test(p.proposalDigest))
				return "proposalDigest must be sha256 hex";
			if (p.origin !== "operator-workbench") return "origin must be operator-workbench";
			return typeof p.proposedAt === "string" && !Number.isNaN(Date.parse(p.proposedAt))
				? null
				: "proposedAt must be a date";
		case "workbench.prompt-authorized":
			if (!(ENDO_WORKBENCH_CONFIRMATIONS_V0 as readonly unknown[]).includes(p.confirmation))
				return "confirmation must be terminal, terminal-code, session-grant or session-authority";
			// An authority-authorised send names its authority and is always an allow (an authority never denies: a request it does not
			// cover goes to the terminal); a terminal confirmation names none.
			if (p.confirmation === "session-grant" || p.confirmation === "session-authority") {
				const named = p.confirmation === "session-grant" ? "sessionGrant" : "sessionAuthority";
				if (!keys("decision", "confirmation", "proposalDigest", "decidedAt", named, ...runner))
					return "unexpected members";
				if (typeof p[named] !== "string" || !SESSION_GRANT_ID.test(p[named] as string))
					return `${named} must name a session authority`;
				if (p.decision !== "allow") return "a session authority only allows";
			} else if (!keys("decision", "confirmation", "proposalDigest", "decidedAt", ...runner))
				return "unexpected members";
			if (p.decision !== "allow" && p.decision !== "deny") return "decision must be allow or deny";
			if (typeof p.proposalDigest !== "string" || !HEX64.test(p.proposalDigest)) return "proposalDigest is required";
			return typeof p.decidedAt === "string" && !Number.isNaN(Date.parse(p.decidedAt))
				? null
				: "decidedAt must be a date";
		case "workbench.prompt-dispatched":
			return keys() ? null : "unexpected members";
		case "workbench.prompt-accepted":
			if (!keys("disposition")) return "unexpected members";
			return (ENDO_WORKBENCH_DISPOSITIONS_V0 as readonly unknown[]).includes(p.disposition)
				? null
				: "unknown disposition";
		case "workbench.prompt-refused":
			if (!keys("reason")) return "unexpected members";
			return (ENDO_WORKBENCH_REFUSAL_REASONS_V0 as readonly unknown[]).includes(p.reason)
				? null
				: "unknown refusal reason";
		default:
			return `unknown workbench kind ${kind}`;
	}
}

const isDate = (value: unknown): boolean => typeof value === "string" && !Number.isNaN(Date.parse(value));
const OPERATIONS = ["prompt", "steer", "queue", "interrupt", "stop"];

/** The two records of a session authority. Closed: no member can carry a path, a token or free text. */
function sessionControlProblem(kind: string, p: Record<string, unknown>): string | null {
	const keys = (...names: string[]) =>
		Object.keys(p).sort().join() === ["grantId", "schemaVersion", ...names].sort().join();
	if (typeof p.grantId !== "string" || !SESSION_GRANT_ID.test(p.grantId))
		return "grantId must be endo.evidence.workbench-session-grant-<32 hex> or -session-authority-<32 hex>";
	if (kind === "workbench.session-control-ended") {
		if (!keys("reason", "endedAt", "sends")) return "unexpected members";
		if (!(ENDO_WORKBENCH_GRANT_END_REASONS_V0 as readonly unknown[]).includes(p.reason)) return "unknown end reason";
		if (typeof p.sends !== "number" || !Number.isSafeInteger(p.sends) || p.sends < 0) return "sends must be a count";
		return isDate(p.endedAt) ? null : "endedAt must be a date";
	}
	const runner = "runner" in p ? ["runner"] : [];
	if (runner.length && !isEndoRunnerAuthorityV0(p.runner)) return "invalid runner binding";
	// `basis` is written by DEVELOP-EVERYDAY-FIRST-001 onward; an older record has no basis and means the same thing.
	const basis = "basis" in p ? ["basis"] : [];
	if (basis.length && p.basis !== "trusted-local-operator") return "basis must be trusted-local-operator";
	if (
		!keys(
			"session",
			"attachment",
			"launchId",
			"mode",
			"operations",
			"workspace",
			"protection",
			"confirmation",
			"issuedAt",
			"expiresAt",
			"maxSends",
			...runner,
			...basis,
		)
	)
		return "unexpected members";
	if (typeof p.session !== "string" || !isEndoIdentifierV0(p.session, "session"))
		return "session must be an endo session";
	if (typeof p.attachment !== "string" || p.attachment.length < 1 || p.attachment.length > 256)
		return "attachment is required";
	if (typeof p.launchId !== "string" || !/^[0-9a-f]{16}$/.test(p.launchId)) return "launchId must be 16 hex";
	if (p.mode !== "everyday" && p.mode !== "strict" && p.mode !== "protected") return "mode must be everyday or strict";
	if (
		!Array.isArray(p.operations) ||
		p.operations.length < 1 ||
		p.operations.length > OPERATIONS.length ||
		new Set(p.operations).size !== p.operations.length ||
		!p.operations.every((op) => OPERATIONS.includes(op as string))
	)
		return "operations must be distinct members of prompt, steer, queue, interrupt (or the historical stop)";
	const w = p.workspace as Record<string, unknown> | null;
	if (
		typeof w !== "object" ||
		w === null ||
		!isPlainJsonObjectV0(w as JsonValueV0) ||
		Object.keys(w).sort().join() !== "algorithm,keyId,value" ||
		w.algorithm !== "hmac-sha256" ||
		typeof w.keyId !== "string" ||
		typeof w.value !== "string" ||
		!HEX64.test(w.value)
	)
		return "workspace must be a keyed digest";
	// The protection observed when the authority was issued: an enforced level names its mechanism; `none` names none. Reporting a level
	// without a mechanism (or the other way round) would let a record imply containment it did not observe.
	const g = p.protection as Record<string, unknown> | null;
	if (
		typeof g !== "object" ||
		g === null ||
		!isPlainJsonObjectV0(g as JsonValueV0) ||
		Object.keys(g).sort().join() !== "level,mechanism" ||
		(g.level !== "none" && g.level !== "workspace" && g.level !== "restricted") ||
		(g.level === "none"
			? g.mechanism !== null
			: typeof g.mechanism !== "string" || !/^[a-z0-9][a-z0-9._-]{0,63}$/.test(g.mechanism))
	)
		return "protection must name an observed level and, unless it is none, its mechanism";
	if (p.confirmation !== "terminal-pairing-code") return "confirmation must be terminal-pairing-code";
	// A budget is opt-in and each half is independent: `null` is the ordinary case and means no ceiling of that kind.
	if (!isDate(p.issuedAt)) return "issuedAt must be a date";
	if (p.maxSends !== null && (typeof p.maxSends !== "number" || !Number.isSafeInteger(p.maxSends) || p.maxSends < 1))
		return "maxSends must be a positive count, or null for no budget";
	if (p.expiresAt === null) return null;
	if (!isDate(p.expiresAt)) return "expiresAt must be a date or null";
	return Date.parse(p.expiresAt as string) > Date.parse(p.issuedAt as string) &&
		Date.parse(p.expiresAt as string) - Date.parse(p.issuedAt as string) <= 60 * 60_000
		? null
		: "a configured budget lives at most one hour";
}
