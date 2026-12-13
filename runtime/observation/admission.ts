import { randomUUID } from "node:crypto";
import {
	type ObservationClock,
	type ObservationTime,
	observationDuration,
	observationSetupValid,
	observationTimeValid,
} from "./clock.ts";
import type {
	FixtureAck,
	FixtureApproval,
	FixtureInstall,
	FixtureIntent,
	Lifecycle,
	ObservationFlow,
	ObservationOffer,
	SyntheticAttachmentV0,
} from "./fixture.ts";
import { type ObservationMountV0, pinProofDirectories } from "./mount.ts";

const slotLimit = 16;
const minReadIntervalMs = 3_000;

type Phase =
	| { readonly state: "offer" }
	| { readonly state: "approved"; readonly deadline: number }
	| { readonly state: "installing"; readonly deadline: number; readonly install: FixtureInstall }
	| { readonly state: "active"; readonly deadline: number; readonly ack: FixtureAck }
	| { readonly state: "retired" };

type Admission = {
	readonly offer: ObservationOffer;
	readonly anchor: ObservationTime;
	readonly fixture: SyntheticAttachmentV0;
	readonly binding: string;
	readonly release: () => void;
	phase: Phase;
	reading: boolean;
	demand?: { start: () => Promise<void>; cancel: () => void };
	nextRead: number;
};

export class ObservationAdmissionsV0 {
	readonly principal = "coordinator";
	readonly incarnation = randomUUID();
	readonly #mount: ObservationMountV0;
	readonly #clock: ObservationClock;
	readonly #admissions = new Map<string, Admission>();
	readonly #sweep: NodeJS.Timeout;
	#closed = false;
	#issuing = false;
	#scheduled = false;
	#last = "";
	// One demand bit per admission. Never enqueue verification requests on the worker.
	#schedule(): void {
		if (this.#scheduled || this.#closed) return;
		this.#scheduled = true;
		setTimeout(async () => {
			try {
				const rows = [...this.#admissions.values()];
				const start = rows.findIndex((row) => row.offer.id === this.#last) + 1;
				for (let i = 0; i < rows.length; i++) {
					const row = rows[(i + start) % rows.length]!;
					if (!row.demand) continue;
					const demand = row.demand;
					delete row.demand;
					this.#last = row.offer.id;
					await demand.start();
					break;
				}
			} finally {
				this.#scheduled = false;
				if ([...this.#admissions.values()].some((row) => row.demand)) this.#schedule();
			}
		}, 10);
	}

	constructor(mount: ObservationMountV0, clock: ObservationClock) {
		this.#mount = mount;
		this.#clock = clock;
		this.#sweep = setInterval(() => this.time(), 1_000).unref();
		mount.onRetire(() => this.close());
	}

	time(): ObservationTime | null {
		if (this.#closed) return null;
		const now = this.#clock.sample();
		for (const entry of this.#admissions.values()) {
			const phase = entry.phase;
			if (
				now === null ||
				entry.fixture.closed ||
				(phase.state !== "active" && !observationSetupValid(now, entry.anchor)) ||
				("deadline" in phase && !observationTimeValid(now, entry.anchor, phase.deadline)) ||
				(phase.state === "active" && !entry.fixture.verifies(phase.ack))
			)
				this.revoke(entry.offer.id);
		}
		return now;
	}

	request(fixture: SyntheticAttachmentV0, duration?: number): Promise<ObservationOffer | null> {
		return this.#offer(fixture, "host-request", duration);
	}

	acceptIntent(fixture: SyntheticAttachmentV0, intent: FixtureIntent): Promise<ObservationOffer | null> {
		if (!fixture.consumeIntent(intent, this.incarnation)) return Promise.resolve(null);
		return this.#offer(fixture, "terminal-initiated", intent.durationMs);
	}

	async #offer(
		fixture: SyntheticAttachmentV0,
		flow: ObservationFlow,
		duration?: number,
	): Promise<ObservationOffer | null> {
		const durationMs = observationDuration(duration);
		if (
			this.time() === null ||
			this.#issuing ||
			durationMs === null ||
			fixture.closed ||
			(flow !== "host-request" && flow !== "terminal-initiated") ||
			this.#admissions.size >= slotLimit ||
			[...this.#admissions.values()].some((entry) => entry.fixture === fixture)
		)
			return null;
		this.#issuing = true;
		let release: (() => void) | undefined;
		try {
			const standing = await this.#mount.verify(fixture.evidence);
			if (standing.state !== "verified") return null;
			release = await pinProofDirectories(standing.pins);
			const anchor = this.time();
			if (anchor === null || fixture.closed || !standing.final()) return null;
			const offer = Object.freeze({
				id: randomUUID(),
				host: this.incarnation,
				principal: this.principal,
				projectId: this.#mount.projectId,
				mount: this.#mount.incarnation,
				attachment: fixture.attachment,
				launch: fixture.launch,
				registration: fixture.registration,
				runtime: fixture.runtime,
				connection: fixture.connection,
				flow,
				operation: "read" as const,
				field: "lifecycle" as const,
				durationMs,
			});
			this.#admissions.set(offer.id, {
				offer,
				anchor,
				fixture,
				binding: standing.binding,
				release,
				phase: { state: "offer" },
				reading: false,
				nextRead: 0,
			});
			release = undefined;
			return offer;
		} catch {
			return null;
		} finally {
			release?.();
			this.#issuing = false;
		}
	}

	approve(offer: ObservationOffer, proof: FixtureApproval): boolean {
		const now = this.time();
		const entry = this.#admissions.get(offer.id);
		if (entry?.offer !== offer || entry.phase.state !== "offer" || now === null) return false;
		const remaining = entry.fixture.consumeApproval(offer, proof);
		const deadline = entry.anchor.lower + Math.min(offer.durationMs, remaining ?? 0);
		if (remaining === null || !observationTimeValid(now, entry.anchor, deadline)) {
			this.revoke(offer.id);
			return false;
		}
		entry.phase = { state: "approved", deadline };
		return true;
	}

	async #association(entry: Admission): Promise<(() => boolean) | null> {
		const result = await this.#mount.verify(entry.fixture.evidence, entry.binding);
		if (result.state === "changed") this.revoke(entry.offer.id);
		return result.state === "verified" ? result.final : null;
	}

	async beginInstall(offer: ObservationOffer): Promise<FixtureInstall | null> {
		if (this.time() === null) return null;
		const entry = this.#admissions.get(offer.id);
		if (entry?.offer !== offer || entry.phase.state !== "approved") return null;
		const prior = entry.phase;
		const final = await this.#association(entry);
		if (final === null || this.time() === null || entry.phase !== prior || !final()) return null;
		const install = Object.freeze({ offer, epoch: randomUUID() });
		entry.phase = { state: "installing", deadline: prior.deadline, install };
		return install;
	}

	async activate(install: FixtureInstall, ack: FixtureAck): Promise<boolean> {
		if (this.time() === null) return false;
		const entry = this.#admissions.get(install.offer.id);
		if (
			entry?.phase.state !== "installing" ||
			entry.phase.install !== install ||
			ack.installation !== install ||
			!entry.fixture.verifies(ack)
		)
			return false;
		const prior = entry.phase;
		const final = await this.#association(entry);
		if (final === null || this.time() === null || entry.phase !== prior || !entry.fixture.verifies(ack) || !final())
			return false;
		entry.phase = { state: "active", deadline: prior.deadline, ack };
		return true;
	}

	active(id: string): { readonly deadline: number; readonly offer: ObservationOffer } | null {
		if (this.time() === null) return null;
		const entry = this.#admissions.get(id);
		return entry?.phase.state === "active" ? { offer: entry.offer, deadline: entry.phase.deadline } : null;
	}

	presentationStanding() {
		const now = this.time();
		const active = new Map<string, { offer: ObservationOffer; deadline: number }>();
		for (const [id, { offer, phase }] of this.#admissions)
			if (phase.state === "active") active.set(id, { offer, deadline: phase.deadline });
		return { now, active };
	}

	async read(id: string, permitted: () => boolean, deliver: (value: Lifecycle) => void): Promise<boolean> {
		if (!permitted()) return false;
		const now = this.time();
		const entry = this.#admissions.get(id);
		if (now === null || entry?.phase.state !== "active") return false;
		if (entry.reading || entry.demand || now.awakeBefore < entry.nextRead)
			return new Promise((resolve) => setImmediate(() => resolve(false)));
		return new Promise((resolve) => {
			entry.demand = {
				cancel: () => resolve(false),
				start: async () => {
					try {
						resolve(await this.#sample(entry, permitted, deliver));
					} catch {
						resolve(false);
					}
				},
			};
			this.#schedule();
		});
	}
	async #sample(entry: Admission, permitted: () => boolean, deliver: (value: Lifecycle) => void): Promise<boolean> {
		const now = this.time();
		if (now === null || entry.phase.state !== "active") return false;
		entry.nextRead = now.awakeAfter + 10_001;
		const phase = entry.phase;
		entry.reading = true;
		try {
			const final = await this.#association(entry);
			const current = this.time();
			if (final === null || current === null || entry.phase !== phase || !permitted() || !final()) return false;
			entry.nextRead = current.awakeAfter + minReadIntervalMs + 1;
			const value = entry.fixture.readLifecycle(phase.ack);
			if (value === null || this.time() === null || entry.phase !== phase || !permitted() || !final()) return false;
			deliver(value);
			return true;
		} finally {
			entry.reading = false;
		}
	}

	revoke(id: string): boolean {
		const entry = this.#admissions.get(id);
		if (entry === undefined) return false;
		entry.demand?.cancel();
		delete entry.demand;
		entry.phase = { state: "retired" };
		this.#admissions.delete(id);
		entry.fixture.retire(entry.offer);
		entry.release();
		return true;
	}

	close(): void {
		if (this.#closed) return;
		this.#closed = true;
		clearInterval(this.#sweep);
		for (const id of this.#admissions.keys()) this.revoke(id);
	}
}
