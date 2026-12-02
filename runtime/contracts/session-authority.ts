// Session authority for the DEVELOP workbench (docs/designs/develop-everyday-first-001.md): ONE standing authority under which the
// operator's browser may send a closed set of operations to ONE session without a terminal phrase for each. It is established by an
// authenticated LOCAL OPERATOR INTERACTION — a pairing code the process's own controlling terminal armed — and not by an observed
// execution boundary. Containment is reported, in `protection`, and never implied by authority.
//
// This is a separate object from the pairing grant (workbench-pairing.ts), which only lets a page read and ask. It holds no session and
// sends nothing: the broker asks it, per request, whether the authority covers the request, and takes the terminal path whenever the
// answer is no.
//
// The rules:
// - ISSUE. Only when a pairing code the TERMINAL armed is redeemed. Nothing a page sends can arm, issue, extend or widen an authority;
//   the interaction mode and the protection profile are constructor arguments.
// - SCOPE. The broker's launch, the exact session and attachment connected at issue, the canonical workspace root, a set of operations,
//   and the runner's own authority. Every one is checked at every use, against what is true THEN.
// - HOLDER. The pairing token of the page that redeemed the armed code, compared in constant time. That token lives in page memory and is
//   lost on reload; the broker resolves a request that carries no token from the operator's session-retention cookie instead
//   (cockpit-http/server.ts `RETENTION_COOKIE`), so the SAME BROWSER re-attaches without a new terminal ceremony. The cookie never
//   reaches this object and is never recorded.
// - END. Permanent, with one closed reason. A new pairing of any kind ends it; so does a revocation, a changed session, attachment,
//   runner or workspace, a lost boundary for a launch that required one, the session closing, or an explicitly configured budget.
// - BUDGETS ARE OPT-IN. There is no default deadline and no default send count: an authority ends on the events above. A host that wants
//   a ceiling asks for one, and neither figure renews on use.
// - MEMORY ONLY. Neither the holder token nor the retention token is written anywhere. The records the host writes (`onGranted`,
//   `onEnded`) carry the authority's public id and scope, never a token.

import { randomBytes, timingSafeEqual } from "node:crypto";
import type { JsonValueV0 } from "../../protocol/primitives.ts";
import { type EndoRunnerAuthorityV0, endoSameRunnerAuthorityV0 } from "../../protocol/runner-authority.ts";
import { ENDO_WORKBENCH_SCHEMA_V0 } from "../../protocol/workbench.ts";
import {
	type EndoExecutionProtectionStatusV0,
	type EndoExecutionProtectionV0,
	type EndoProtectionLevelV0,
	endoObserveProtectionV0,
	endoProtectionHoldsV0,
} from "./execution-protection.ts";
import type { EndoDigestKeyV0 } from "./keyed-digest.ts";

export const ENDO_INTERACTION_MODES_V0 = ["everyday", "strict"] as const;
export type EndoInteractionModeV0 = (typeof ENDO_INTERACTION_MODES_V0)[number];

/** What bounds the agent's effects, as the operator asked for it (`none` is the ordinary local default). Observed separately. */
export const ENDO_PROTECTION_PROFILES_V0 = ["none", "workspace", "restricted"] as const;
export type EndoProtectionProfileV0 = (typeof ENDO_PROTECTION_PROFILES_V0)[number];

/**
 * What an authority may cover. `interrupt` is its own operation, not a kind of message: withdrawing authority is a different act from
 * exercising it (docs/designs/develop-everyday-first-001.md §5). `stop` is the historical name for `interrupt` and is accepted wherever
 * an older store or an older client says it.
 */
export const ENDO_SESSION_AUTHORITY_OPERATIONS_V0 = ["prompt", "steer", "queue", "interrupt"] as const;
export type EndoSessionAuthorityOperationV0 = (typeof ENDO_SESSION_AUTHORITY_OPERATIONS_V0)[number];

export const ENDO_SESSION_AUTHORITY_END_REASONS_V0 = [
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
export type EndoSessionAuthorityEndReasonV0 = (typeof ENDO_SESSION_AUTHORITY_END_REASONS_V0)[number];

/** How an authority was established. Only one way exists, and a remembered preference is never one of them. */
export const ENDO_SESSION_AUTHORITY_BASES_V0 = ["trusted-local-operator"] as const;
export type EndoSessionAuthorityBasisV0 = (typeof ENDO_SESSION_AUTHORITY_BASES_V0)[number];

/** The longest a configured budget may be, whatever the host asks for. Not a default: absent means no budget. */
export const ENDO_SESSION_AUTHORITY_MAX_BUDGET_LIFETIME_MS_V0 = 60 * 60_000;

export const isEndoSessionAuthorityIdV0 = (value: unknown): value is string =>
	typeof value === "string" && /^endo\.evidence\.workbench-session-authority-[0-9a-f]{32}$/.test(value);

/** The identifier an authority issued before DEVELOP-EVERYDAY-FIRST-001 carried. Still valid to read, and still a valid reference. */
export const isEndoSessionGrantIdV0 = (value: unknown): value is string =>
	typeof value === "string" && /^endo\.evidence\.workbench-session-grant-[0-9a-f]{32}$/.test(value);

/** An authority's public id, in either spelling. */
export const isEndoSessionAuthorityRefV0 = (value: unknown): value is string =>
	isEndoSessionAuthorityIdV0(value) || isEndoSessionGrantIdV0(value);

/** What is connected and served NOW, as the host knows it (never as a page says). */
export interface EndoSessionAuthoritySubjectV0 {
	launchId: string;
	/** `endo.session.…` of the connected runtime, or null when none is connected. */
	session: string | null;
	attachment: string;
	runner: EndoRunnerAuthorityV0 | null;
	/** The canonical (real) path of the directory the runtime was launched in. */
	workspaceRoot: string;
}

/** An authority's public description: what a record and a status may say of it. No token. */
export interface EndoSessionAuthorityGrantV0 {
	authorityId: string;
	mode: EndoInteractionModeV0;
	basis: EndoSessionAuthorityBasisV0;
	launchId: string;
	session: string;
	attachment: string;
	runner: EndoRunnerAuthorityV0;
	workspaceRoot: string;
	operations: readonly EndoSessionAuthorityOperationV0[];
	grantedAtMs: number;
	/** Null unless the host was asked for a budget, and the operator configured one. */
	endsAtMs: number | null;
	/** Null unless the host was asked for a budget, and the operator configured one. */
	maxSends: number | null;
	/** What was observed when it was issued. Reported, never a substitute for authority. */
	protection: { profile: EndoProtectionProfileV0; level: EndoProtectionLevelV0; mechanism: string | null };
}

export function endoSessionAuthorityGrantedPayloadV0(
	authority: EndoSessionAuthorityGrantV0,
	key: EndoDigestKeyV0,
): Record<string, JsonValueV0> {
	return {
		schemaVersion: ENDO_WORKBENCH_SCHEMA_V0,
		grantId: authority.authorityId,
		session: authority.session,
		attachment: authority.attachment,
		launchId: authority.launchId,
		runner: { ...authority.runner },
		mode: authority.mode,
		basis: authority.basis,
		operations: [...authority.operations],
		workspace: { ...key.digest({ purpose: "endo.workbench.workspace-root.v0", root: authority.workspaceRoot }) },
		protection: { level: authority.protection.level, mechanism: authority.protection.mechanism },
		confirmation: "terminal-pairing-code",
		issuedAt: new Date(authority.grantedAtMs).toISOString(),
		expiresAt: authority.endsAtMs === null ? null : new Date(authority.endsAtMs).toISOString(),
		maxSends: authority.maxSends,
	};
}

export function endoSessionAuthorityEndedPayloadV0(
	authority: EndoSessionAuthorityGrantV0,
	reason: EndoSessionAuthorityEndReasonV0,
	sends: number,
	now: number,
): Record<string, JsonValueV0> {
	return {
		schemaVersion: ENDO_WORKBENCH_SCHEMA_V0,
		grantId: authority.authorityId,
		reason,
		sends,
		endedAt: new Date(now).toISOString(),
	};
}

export interface EndoSessionAuthorityOptionsV0 {
	/** The interaction mode the operator chose on the command line of the attached process. */
	mode: EndoInteractionModeV0;
	/** The protection profile the same command line asked for. Absent: `none`. */
	profile?: EndoProtectionProfileV0;
	protection?: EndoExecutionProtectionV0;
	now: () => number;
	/**
	 * A clock that only moves forward (default `performance.now`): a configured budget's end is measured on it, so setting the wall clock
	 * back neither lengthens nor revives an authority. `now` is the wall clock, for the times a record and a page show.
	 */
	monotonic?: () => number;
	/** A host-configured ceiling. Absent (the default): no deadline at all. */
	lifetimeMs?: number;
	/** A host-configured ceiling. Absent (the default): no send count at all. */
	maxSends?: number;
	operations?: readonly EndoSessionAuthorityOperationV0[];
	operationAvailable?: (operation: EndoSessionAuthorityOperationV0) => boolean;
	subject: () => EndoSessionAuthoritySubjectV0;
	/** The host is ending or stopping. */
	closed: () => boolean;
	/** Record the authority. Returning false (or throwing) means it could not be recorded, and it is then NOT issued. */
	onGranted: (authority: EndoSessionAuthorityGrantV0) => boolean;
	/** Record the end. Best effort: the authority is ended whatever this does. */
	onEnded: (authority: EndoSessionAuthorityGrantV0, reason: EndoSessionAuthorityEndReasonV0, sends: number) => void;
}

export interface EndoSessionAuthorityViewV0 {
	mode: { requested: EndoInteractionModeV0; effective: EndoInteractionModeV0; reason: string | null };
	protection: {
		profile: EndoProtectionProfileV0;
		state: EndoExecutionProtectionStatusV0["state"];
		level: EndoProtectionLevelV0;
		mechanism: string | null;
		limitations: readonly string[];
	};
	authority: {
		state: "active" | "none";
		/** The request that asked holds the authority: its pairing token, or the same browser's retention cookie resolved to it. */
		holder: boolean;
		/** A pairing code that carries authority is waiting to be typed into a page. */
		armed: boolean;
		/** The protection profile this launch asked for. Reported beside the observation, never inferred from it. */
		profile: EndoProtectionProfileV0;
		authorityId: string | null;
		operations: readonly EndoSessionAuthorityOperationV0[];
		basis: EndoSessionAuthorityBasisV0 | null;
		grantedAtMs: number | null;
		/** Null when no budget was configured: the ordinary case. */
		endsAtMs: number | null;
		/** Null when no budget was configured: the ordinary case. */
		sendsLeft: number | null;
		workspaceRoot: string | null;
		/** Why the last authority of this launch ended, when there is none now. */
		ended: EndoSessionAuthorityEndReasonV0 | null;
	};
}

interface Held extends EndoSessionAuthorityGrantV0 {
	/** A configured budget's end on the monotonic clock. */
	deadline: number | null;
	holder: Buffer;
	sends: number;
}

/** The protection level a profile requires, or null when it requires none. */
const REQUIRED: Readonly<Record<EndoProtectionProfileV0, EndoProtectionLevelV0 | null>> = {
	none: null,
	workspace: "workspace",
	restricted: "restricted",
};

/** Constant-time comparison of a presented secret with the one that was issued. False on any missing side. */
export const endoSameSecretV0 = (given: string | null | undefined, held: string | null | undefined): boolean => {
	if (given === null || given === undefined || held === null || held === undefined) return false;
	const a = Buffer.from(given);
	const b = Buffer.from(held);
	return a.length === b.length && timingSafeEqual(a, b);
};

const same = (have: Buffer | undefined, given: string | null): boolean => {
	if (given === null || have === undefined) return false;
	const bytes = Buffer.from(given);
	return bytes.length === have.length && timingSafeEqual(bytes, have);
};

/** Accept the historical spelling of an interrupt (`stop`) wherever an operation is named. */
export const endoSessionAuthorityOperationV0 = (value: unknown): EndoSessionAuthorityOperationV0 | null => {
	if (value === "stop") return "interrupt";
	return (ENDO_SESSION_AUTHORITY_OPERATIONS_V0 as readonly unknown[]).includes(value)
		? (value as EndoSessionAuthorityOperationV0)
		: null;
};

export class EndoSessionAuthorityV0 {
	readonly #o: EndoSessionAuthorityOptionsV0;
	readonly #profile: EndoProtectionProfileV0;
	readonly #lifetimeMs: number | null;
	readonly #maxSends: number | null;
	readonly #operations: readonly EndoSessionAuthorityOperationV0[];
	/** The authority an unredeemed code carries, with what was connected when the terminal described it. */
	#armed: {
		expiresAtMs: number;
		subject: EndoSessionAuthoritySubjectV0;
		operations: readonly EndoSessionAuthorityOperationV0[];
	} | null = null;
	/** The latest wall time seen: a clock that is set back does not un-expire an armed code. */
	#latest = 0;
	readonly #monotonic: () => number;
	#grant: Held | null = null;
	#ended: EndoSessionAuthorityEndReasonV0 | null = null;

	constructor(options: EndoSessionAuthorityOptionsV0) {
		if (!(ENDO_INTERACTION_MODES_V0 as readonly unknown[]).includes(options.mode))
			throw new TypeError("unknown interaction mode");
		const profile = options.profile ?? "none";
		if (!(ENDO_PROTECTION_PROFILES_V0 as readonly unknown[]).includes(profile))
			throw new TypeError("unknown protection profile");
		this.#o = options;
		this.#profile = profile;
		this.#monotonic = options.monotonic ?? (() => performance.now());
		if (options.lifetimeMs === undefined) this.#lifetimeMs = null;
		else {
			if (!Number.isSafeInteger(options.lifetimeMs) || options.lifetimeMs < 1)
				throw new TypeError("an authority's budget lifetime is a positive integer");
			this.#lifetimeMs = Math.min(options.lifetimeMs, ENDO_SESSION_AUTHORITY_MAX_BUDGET_LIFETIME_MS_V0);
		}
		if (options.maxSends === undefined) this.#maxSends = null;
		else {
			if (!Number.isSafeInteger(options.maxSends) || options.maxSends < 1)
				throw new TypeError("an authority's send budget is a positive integer");
			this.#maxSends = options.maxSends;
		}
		// A Strict launch may hold an authority for interruption alone: withdrawing execution is a different act from authorising it,
		// and Strict's guarantee is that every SEND is approved on the terminal. A wider default here would convert Strict into Everyday.
		const asked = [
			...new Set(
				options.operations ?? (options.mode === "strict" ? ["interrupt"] : ENDO_SESSION_AUTHORITY_OPERATIONS_V0),
			),
		];
		const operations = asked.map((op) => endoSessionAuthorityOperationV0(op));
		if (operations.length === 0 || operations.some((op) => op === null))
			throw new TypeError("a session authority covers only prompt, steer, queue and interrupt");
		const chosen = ENDO_SESSION_AUTHORITY_OPERATIONS_V0.filter((op) =>
			(operations as EndoSessionAuthorityOperationV0[]).includes(op),
		);
		if (options.mode === "strict" && chosen.some((op) => op !== "interrupt"))
			throw new TypeError(
				"a Strict launch's session authority covers interrupt only; every send is approved on the terminal",
			);
		this.#operations = Object.freeze(chosen);
	}

	#now(): number {
		this.#latest = Math.max(this.#latest, this.#o.now());
		return this.#latest;
	}

	get requested(): EndoInteractionModeV0 {
		return this.#o.mode;
	}

	get profile(): EndoProtectionProfileV0 {
		return this.#profile;
	}

	/** What the protection provider observes now, in the form a record and a status carry. */
	observed(): { status: EndoExecutionProtectionStatusV0; holds: boolean } {
		const status = endoObserveProtectionV0(this.#o.protection);
		const subject = this.#o.subject();
		const need = REQUIRED[this.#profile];
		const holds =
			need === null ||
			(subject.session !== null &&
				endoProtectionHoldsV0(status, need, { session: subject.session, workspaceRoot: subject.workspaceRoot }));
		return { status, holds };
	}

	/**
	 * Whether an authority could be issued now, and if not, the one reason (a fixed sentence, or the protection's own first limitation).
	 * `protection` is what was observed for this answer.
	 */
	availability(): {
		available: boolean;
		reason: string | null;
		protection: EndoExecutionProtectionStatusV0;
		/** Whether the profile this launch requires is observed as holding for its own session and workspace now. */
		holds: boolean;
	} {
		// Whatever asks, an authority whose conditions no longer hold ends HERE, with its own reason: a boundary seen as lost by this
		// observation must not be usable again because it was back by the next one.
		this.#standing();
		const protection = endoObserveProtectionV0(this.#o.protection);
		const need = REQUIRED[this.#profile];
		const subject = this.#o.subject();
		const holds =
			need === null ||
			(subject.session !== null &&
				endoProtectionHoldsV0(protection, need, {
					session: subject.session,
					workspaceRoot: subject.workspaceRoot,
				}));
		const no = (reason: string) => ({ available: false, reason, protection, holds: false });
		if (this.#o.closed()) return no("The session is closing or has ended.");
		if (subject.session === null) return no("No session is connected.");
		if (subject.runner === null) return no("No identified runner is connected.");
		// A profile is a promise about the agent's effects. It is checked here, and nowhere does authority depend on it unless asked for.
		if (!holds) {
			this.#end("protection-lost");
			return no(
				protection.state === "enforced"
					? `The execution boundary that is enforced is weaker than this launch's protection profile requires (${this.#profile}), or is for another session or workspace.`
					: (protection.limitations[0] ?? "No execution boundary is enforced for the agent."),
			);
		}
		return { available: true, reason: null, protection, holds };
	}

	/**
	 * THE TERMINAL ONLY. Mark the pairing code the host is about to show as carrying session authority, until `expiresAtMs`. Refused,
	 * with the reason, when an authority could not be issued now. The scope returned is what the terminal tells the operator they are
	 * granting.
	 */
	arm(expiresAtMs: number):
		| {
				ok: true;
				scope: {
					operations: readonly EndoSessionAuthorityOperationV0[];
					workspaceRoot: string;
					basis: EndoSessionAuthorityBasisV0;
					lifetimeMs: number | null;
					maxSends: number | null;
				};
		  }
		| { ok: false; reason: string } {
		this.#armed = null;
		const available = this.availability();
		if (!available.available) return { ok: false, reason: available.reason as string };
		const operations = this.#availableOperations();
		if (operations.length === 0)
			return { ok: false, reason: "No operations support session authority on this runner." };
		const subject = { ...this.#o.subject() };
		this.#armed = { expiresAtMs, subject, operations };
		return {
			ok: true,
			scope: {
				operations,
				workspaceRoot: subject.workspaceRoot,
				basis: "trusted-local-operator",
				lifetimeMs: this.#lifetimeMs,
				maxSends: this.#maxSends,
			},
		};
	}

	/** The code that carried authority was replaced by a plain one, or withdrawn. */
	disarm(): void {
		this.#armed = null;
	}

	/**
	 * A pairing just succeeded and produced `token`. Whatever page held the authority is no longer the paired page, so the authority
	 * ends. If the code that was redeemed is the one the terminal armed, and everything an authority needs still holds, a NEW authority
	 * is issued to this token.
	 */
	paired(token: string): EndoSessionAuthorityGrantV0 | null {
		this.#end("re-paired");
		const armed = this.#armed;
		this.#armed = null; // the code is single use: so is what it carried
		if (armed === null || this.#now() >= armed.expiresAtMs) return null;
		const available = this.availability();
		if (!available.available) return null;
		const operations = this.#availableOperations();
		if (operations.length !== armed.operations.length || operations.some((op, i) => op !== armed.operations[i]))
			return null;
		const subject = this.#o.subject();
		// What the terminal described when it armed the code is what is granted, or nothing: a session, attachment or workspace that
		// changed between the terminal act and the redemption is not the one the operator was told about.
		if (
			subject.launchId !== armed.subject.launchId ||
			subject.session !== armed.subject.session ||
			subject.attachment !== armed.subject.attachment ||
			!endoSameRunnerAuthorityV0(subject.runner, armed.subject.runner) ||
			subject.workspaceRoot !== armed.subject.workspaceRoot
		)
			return null;
		const grantedAtMs = this.#now();
		const created: Held = {
			authorityId: `endo.evidence.workbench-session-authority-${randomBytes(16).toString("hex")}`,
			mode: this.#o.mode,
			basis: "trusted-local-operator",
			launchId: subject.launchId,
			session: subject.session as string,
			attachment: subject.attachment,
			runner: { ...subject.runner! },
			workspaceRoot: subject.workspaceRoot,
			operations,
			grantedAtMs,
			endsAtMs: this.#lifetimeMs === null ? null : grantedAtMs + this.#lifetimeMs,
			maxSends: this.#maxSends,
			// Containment is named only when it was observed as enforced FOR THIS session and workspace: an observation that is absent,
			// unknown, weaker or about another subject records `none`, so a record can never imply a boundary that was not there.
			protection:
				available.protection.state === "enforced" &&
				subject.session !== null &&
				endoProtectionHoldsV0(available.protection, "workspace", {
					session: subject.session,
					workspaceRoot: subject.workspaceRoot,
				})
					? {
							profile: this.#profile,
							level: available.protection.level,
							mechanism: available.protection.mechanism,
						}
					: { profile: this.#profile, level: "none", mechanism: null },
			deadline: this.#lifetimeMs === null ? null : this.#monotonic() + this.#lifetimeMs,
			holder: Buffer.from(token),
			sends: 0,
		};
		let recorded = false;
		try {
			recorded = this.#o.onGranted(describe(created)) === true;
		} catch {
			recorded = false;
		}
		if (!recorded) return null;
		this.#grant = created;
		this.#ended = null;
		return describe(created);
	}

	#availableOperations(): readonly EndoSessionAuthorityOperationV0[] {
		return this.#o.operationAvailable === undefined
			? this.#operations
			: this.#operations.filter(this.#o.operationAvailable);
	}

	/** End the authority if anything it depends on no longer holds. Returns it when it still stands. */
	#standing(checkBudget = true): Held | null {
		const grant = this.#grant;
		if (grant === null) return null;
		if (this.#o.closed()) return this.#end("closing");
		// A configured budget ends it on either clock: the monotonic one cannot be set back, and the wall one is what the operator saw.
		if (grant.deadline !== null && this.#monotonic() >= grant.deadline) return this.#end("expired");
		if (grant.endsAtMs !== null && this.#now() >= grant.endsAtMs) return this.#end("expired");
		const subject = this.#o.subject();
		if (
			subject.launchId !== grant.launchId ||
			subject.attachment !== grant.attachment ||
			subject.session !== grant.session
		)
			return this.#end("session-changed");
		if (!endoSameRunnerAuthorityV0(subject.runner, grant.runner)) return this.#end("runner-changed");
		if (subject.workspaceRoot !== grant.workspaceRoot) return this.#end("workspace-changed");
		const need = REQUIRED[grant.protection.profile];
		if (
			need !== null &&
			!endoProtectionHoldsV0(endoObserveProtectionV0(this.#o.protection), need, {
				session: grant.session,
				workspaceRoot: grant.workspaceRoot,
			})
		)
			return this.#end("protection-lost");
		if (this.#o.operationAvailable !== undefined && !grant.operations.every(this.#o.operationAvailable))
			return this.#end("policy-changed");
		if (checkBudget && grant.maxSends !== null && grant.sends >= grant.maxSends) return this.#end("budget-spent");
		return grant;
	}

	#end(reason: EndoSessionAuthorityEndReasonV0): null {
		const grant = this.#grant;
		if (grant === null) return null;
		this.#grant = null;
		this.#ended = reason;
		try {
			this.#o.onEnded(describe(grant), reason, grant.sends);
		} catch {
			// the record is best effort; the authority is ended
		}
		return null;
	}

	#holds(grant: Held, token: string | null): boolean {
		return same(grant.holder, token);
	}

	/** Whether `token` holds a standing authority that covers `operation`. Uses nothing of any budget. */
	covers(token: string | null, operation: EndoSessionAuthorityOperationV0): boolean {
		const wanted = endoSessionAuthorityOperationV0(operation);
		const grant = this.#standing();
		return grant !== null && wanted !== null && this.#holds(grant, token) && grant.operations.includes(wanted);
	}

	/**
	 * Authorise ONE send of `operation` for `token`, or decline (the request then takes the terminal path). Counts against any
	 * configured budget. The authority's id is what the authorisation record names.
	 */
	authorize(token: string | null, operation: EndoSessionAuthorityOperationV0): { authorityId: string } | null {
		const wanted = endoSessionAuthorityOperationV0(operation);
		const grant = this.#standing();
		if (grant === null || wanted === null || !this.#holds(grant, token) || !grant.operations.includes(wanted))
			return null;
		grant.sends += 1;
		return { authorityId: grant.authorityId };
	}

	permitsAuthorizedDispatch(token: string, authorityId: string): boolean {
		const grant = this.#standing(false);
		return grant !== null && grant.authorityId === authorityId && this.#holds(grant, token);
	}

	/** End the authority now, from the terminal or because the host is closing. Also withdraws an armed code's authority. */
	revoke(reason: "revoked-on-terminal" | "closing"): boolean {
		this.#armed = null;
		const had = this.#grant !== null;
		this.#end(reason);
		return had;
	}

	/**
	 * The interaction mode or protection profile of this launch was changed under a standing authority. A launch's mode is a
	 * constructor argument, so this can only be an explicit host decision; it ends the authority rather than reinterpreting it.
	 */
	policyChanged(): boolean {
		const had = this.#grant !== null;
		this.#end("policy-changed");
		return had;
	}

	runtimeLost(): void {
		this.#armed = null;
		const grant = this.#grant;
		if (grant === null) return;
		const need = REQUIRED[grant.protection.profile];
		if (need === null) {
			this.#end("closing");
			return;
		}
		const holds = endoProtectionHoldsV0(endoObserveProtectionV0(this.#o.protection), need, grant);
		this.#end(holds ? "closing" : "protection-lost");
	}

	/** The page that holds the authority gives it up. Anything else holding a pairing token cannot end another's authority. */
	relinquish(token: string | null): boolean {
		const grant = this.#grant;
		if (grant === null || !this.#holds(grant, token)) return false;
		this.#end("revoked-by-page");
		return true;
	}

	/** For the terminal: the standing authority, or null. */
	current(): (EndoSessionAuthorityGrantV0 & { sendsLeft: number | null }) | null {
		const grant = this.#standing();
		if (grant === null) return null;
		return { ...describe(grant), sendsLeft: grant.maxSends === null ? null : grant.maxSends - grant.sends };
	}

	/**
	 * What a status says. `token` is the asking request's pairing token, already verified by the host; `terminal` says the reader is the
	 * controlling terminal itself, which is the only reader told about a code that is armed but not yet redeemed.
	 */
	view(token: string | null, options: { terminal?: boolean } = {}): EndoSessionAuthorityViewV0 {
		// Availability first: its observation can end the authority, and the view must describe it as it stands AFTER that.
		const available = this.availability();
		const grant = this.#standing();
		const holder = grant !== null && this.#holds(grant, token);
		const sendsWithoutTerminal =
			available.available &&
			(options.terminal === true ? this.#availableOperations() : holder ? grant.operations : []).some(
				(operation) => operation !== "interrupt",
			);
		return {
			mode: {
				requested: this.#o.mode,
				effective: sendsWithoutTerminal ? this.#o.mode : "strict",
				reason: effectiveReason(
					this.#o.mode,
					sendsWithoutTerminal,
					available.reason ??
						(options.terminal === true
							? "No send operation supports session authority on this runner."
							: "Sends from this page require terminal approval without a session authority covering them."),
				),
			},
			protection: {
				profile: this.#profile,
				state: available.protection.state,
				level: available.protection.level,
				mechanism: available.protection.mechanism,
				limitations: available.protection.limitations,
			},
			authority: {
				state: grant === null ? "none" : "active",
				holder,
				profile: this.#profile,
				// A caller that holds nothing is not told that a code is waiting to be typed.
				armed:
					(options.terminal === true || holder) && this.#armed !== null && this.#now() < this.#armed.expiresAtMs,
				authorityId: holder ? grant.authorityId : null,
				operations: holder ? grant.operations : [],
				basis: grant === null ? null : grant.basis,
				grantedAtMs: holder ? grant.grantedAtMs : null,
				endsAtMs: grant === null ? null : grant.endsAtMs,
				sendsLeft: holder && grant.maxSends !== null ? grant.maxSends - grant.sends : null,
				workspaceRoot: holder ? grant.workspaceRoot : null,
				ended: grant === null ? this.#ended : null,
			},
		};
	}
}

/**
 * The member `sessionControl` a status carried before DEVELOP-EVERYDAY-FIRST-001, for readers that still ask for it. It described a
 * BOUNDED grant — one with a deadline and a send count — and this change replaced that with an authority that has neither unless the
 * operator configured one. So there is no bounded grant to describe and this says exactly that; the authority itself is in `authority`
 * (docs/designs/develop-control-plane-everyday.md §10). The reason an authority ended is passed through only when the older vocabulary
 * has a word for it.
 */
export function endoLegacySessionControlV0(view: EndoSessionAuthorityViewV0): {
	state: "none";
	holder: false;
	armed: boolean;
	grantId: null;
	operations: readonly never[];
	expiresAtMs: null;
	sendsLeft: null;
	workspaceRoot: null;
	ended: Exclude<EndoSessionAuthorityEndReasonV0, "policy-changed"> | null;
} {
	const ended = view.authority.ended;
	return {
		state: "none",
		holder: false,
		armed: view.authority.armed,
		grantId: null,
		operations: [],
		expiresAtMs: null,
		sendsLeft: null,
		workspaceRoot: null,
		ended: ended === null || ended === "policy-changed" ? null : ended,
	};
}

/** The reason a mode is not the one in effect, or null when it is (a launch that asked for Strict has nothing to explain). */
function effectiveReason(requested: EndoInteractionModeV0, available: boolean, reason: string | null): string | null {
	if (requested === "strict") return null;
	if (available) return null;
	return reason ?? "Everyday control cannot be established for this launch.";
}

function describe(grant: Held): EndoSessionAuthorityGrantV0 {
	const { holder: _holder, sends: _sends, deadline: _deadline, ...described } = grant;
	return { ...described, runner: { ...described.runner }, operations: [...described.operations] };
}
