import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { ObservationAdmissionsV0 } from "./admission.ts";
import { type ObservationTime, observationDuration, observationTimeValid } from "./clock.ts";
import type { ObservationOffer } from "./fixture.ts";

const token = () => randomBytes(32).toString("base64url");
const hash = (value: string) => createHash("sha256").update(value).digest();
const secretPattern = /^[A-Za-z0-9_-]{43}$/;
const commitmentPattern = /^[a-f0-9]{64}$/;
const maxChallenges = 8;
const maxViews = 4;
const challengeMs = 60_000;

export interface PresentationPrompt {
	readonly code: string;
	readonly scope: readonly ObservationOffer[];
	readonly durationMs: number;
}

type Challenge = {
	readonly commitment: Buffer;
	readonly anchor: ObservationTime;
	readonly scope: readonly ObservationOffer[];
	readonly durationMs: number;
	attempts: number;
	approval?: { readonly ids: readonly string[]; readonly deadline: number };
};

type View = {
	readonly code: string;
	readonly anchor: ObservationTime;
	readonly deadline: number;
	readonly rows: Map<string, string>;
};

export class ObservationPresentationsV0 {
	readonly #book: ObservationAdmissionsV0;
	readonly #pending = new Map<string, Challenge>();
	readonly #views = new Map<string, View>();
	readonly #sweep: NodeJS.Timeout;
	#closed = false;

	constructor(book: ObservationAdmissionsV0) {
		this.#book = book;
		this.#sweep = setInterval(() => this.#time(), 1_000).unref();
	}

	#time() {
		if (this.#closed) return null;
		const { now, active } = this.#book.presentationStanding();
		for (const [code, { anchor }] of this.#pending)
			if (now === null || !observationTimeValid(now, anchor, anchor.lower + challengeMs)) this.#pending.delete(code);
		for (const [key, { anchor, deadline, rows }] of this.#views) {
			if (now === null || !observationTimeValid(now, anchor, deadline)) this.#views.delete(key);
			else {
				for (const [row, id] of rows) if (!active.has(id)) rows.delete(row);
				if (rows.size === 0) this.#views.delete(key);
			}
		}
		return now === null ? null : { now, active };
	}

	challenge(commitment: string, duration?: number): PresentationPrompt | null {
		const standing = this.#time();
		const durationMs = observationDuration(duration);
		if (
			standing === null ||
			durationMs === null ||
			!commitmentPattern.test(commitment) ||
			this.#pending.size >= maxChallenges ||
			this.#views.size >= maxViews
		)
			return null;
		const { now: anchor, active } = standing;
		const scope = [...active.values()].map(({ offer }) => offer);
		if (scope.length === 0) return null;
		const code = randomBytes(8).toString("hex");
		this.#pending.set(code, {
			commitment: Buffer.from(commitment, "hex"),
			anchor,
			scope,
			durationMs,
			attempts: 0,
		});
		return { code, scope, durationMs };
	}

	approve(code: string, selected?: readonly string[]): boolean {
		const standing = this.#time();
		const pending = this.#pending.get(code);
		if (standing === null || pending === undefined || pending.approval !== undefined) return false;
		const { now, active } = standing;
		const ids = selected ?? pending.scope.map(({ id }) => id);
		if (ids.length === 0 || ids.length > pending.scope.length || new Set(ids).size !== ids.length) return false;
		let deadline = pending.anchor.lower + pending.durationMs;
		for (const id of ids) {
			if (!pending.scope.some((offer) => offer.id === id)) return false;
			const entry = active.get(id);
			if (entry === undefined) return false;
			deadline = Math.min(deadline, entry.deadline);
		}
		if (!observationTimeValid(now, pending.anchor, deadline)) return false;
		pending.approval = { ids: [...ids], deadline };
		return true;
	}

	exchange(code: string, secret: string): { readonly credential: string; readonly rows: readonly string[] } | null {
		const standing = this.#time();
		const pending = this.#pending.get(code);
		if (standing === null || pending === undefined) return null;
		const { now, active } = standing;
		if (!secretPattern.test(secret) || !timingSafeEqual(pending.commitment, hash(secret))) {
			if (++pending.attempts >= 3) this.#pending.delete(code);
			return null;
		}
		const approval = pending.approval;
		if (approval === undefined) return null;
		this.#pending.delete(code);
		if (
			this.#views.size >= maxViews ||
			!observationTimeValid(now, pending.anchor, approval.deadline) ||
			approval.ids.some((id) => !active.has(id))
		)
			return null;
		const rows = new Map(approval.ids.map((id) => [token(), id] as const));
		const credential = token();
		this.#views.set(hash(credential).toString("hex"), {
			code,
			anchor: pending.anchor,
			deadline: approval.deadline,
			rows,
		});
		return { credential, rows: [...rows.keys()] };
	}

	admits(credential: string): boolean {
		return (
			this.#time() !== null && secretPattern.test(credential) && this.#views.has(hash(credential).toString("hex"))
		);
	}

	row(credential: string, reference: string): string | null {
		if (!this.admits(credential)) return null;
		return this.#views.get(hash(credential).toString("hex"))?.rows.get(reference) ?? null;
	}

	revoke(credential: string): boolean {
		return secretPattern.test(credential) && this.#views.delete(hash(credential).toString("hex"));
	}

	revokeCode(code: string): boolean {
		let found = this.#pending.delete(code);
		for (const [key, view] of this.#views)
			if (view.code === code) {
				this.#views.delete(key);
				found = true;
			}
		return found;
	}

	revokeAll(): void {
		this.#pending.clear();
		this.#views.clear();
	}

	close(): void {
		this.#closed = true;
		clearInterval(this.#sweep);
		this.revokeAll();
	}
}
