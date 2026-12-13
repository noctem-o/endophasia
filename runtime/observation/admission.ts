import { randomUUID } from "node:crypto";
import type { Sample } from "../contracts/broker-lifecycle.ts";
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
const backoffMs = 10_001;
const minReadIntervalMs = 3_000;

type Phase =
	| { readonly state: "offer" }
	| { readonly state: "approved"; readonly deadline: number }
	| { readonly state: "installing"; readonly deadline: number; readonly install: FixtureInstall }
	| { readonly state: "active"; readonly deadline: number; readonly ack: FixtureAck }
	| { readonly state: "retired" };

export type ObservationPeer = Pick<
	SyntheticAttachmentV0,
	"closed" | "evidence" | "consumeIntent" | "consumeApproval" | "verifies" | "retire"
> & {
	readonly runtime: string;
	readonly attachment: string;
	readonly launch: string;
	readonly registration: string;
	readonly connection: string;
	readLifecycle: (ack: FixtureAck) => Lifecycle | null | Promise<Sample | null>;
};
export type Publication = Sample & {
	source: "broker-held";
	connection: "connected";
	receiptMs: number;
	assemblyMs: number;
	sampleAgeUpperMs: number;
};
type Delivery = (value: Lifecycle, sample?: Publication) => void;
type Admission = {
	readonly offer: ObservationOffer;
	readonly anchor: ObservationTime;
	readonly peer: ObservationPeer;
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
				entry.peer.closed ||
				(phase.state !== "active" && !observationSetupValid(now, entry.anchor)) ||
				("deadline" in phase && !observationTimeValid(now, entry.anchor, phase.deadline)) ||
				(phase.state === "active" && !entry.peer.verifies(phase.ack))
			)
				this.revoke(entry.offer.id);
		}
		return now;
	}

	request(peer: ObservationPeer, duration?: number): Promise<ObservationOffer | null> {
		return this.#offer(peer, "host-request", duration);
	}

	acceptIntent(peer: ObservationPeer, intent: FixtureIntent): Promise<ObservationOffer | null> {
		if (!peer.consumeIntent(intent, this.incarnation)) return Promise.resolve(null);
		return this.#offer(peer, "terminal-initiated", intent.durationMs);
	}

	async #offer(peer: ObservationPeer, flow: ObservationFlow, duration?: number): Promise<ObservationOffer | null> {
		const durationMs = observationDuration(duration);
		if (
			this.time() === null ||
			this.#issuing ||
			durationMs === null ||
			peer.closed ||
			(flow !== "host-request" && flow !== "terminal-initiated") ||
			this.#admissions.size >= slotLimit ||
			[...this.#admissions.values()].some((entry) => entry.peer === peer)
		)
			return null;
		this.#issuing = true;
		let release: (() => void) | undefined;
		try {
			const standing = await this.#mount.verify(peer.evidence);
			if (standing.state !== "verified") return null;
			release = await pinProofDirectories(standing.pins);
			const anchor = this.time();
			if (anchor === null || peer.closed || !standing.final()) return null;
			const offer = Object.freeze({
				id: randomUUID(),
				host: this.incarnation,
				principal: this.principal,
				projectId: this.#mount.projectId,
				mount: this.#mount.incarnation,
				attachment: peer.attachment,
				launch: peer.launch,
				registration: peer.registration,
				runtime: peer.runtime,
				connection: peer.connection,
				flow,
				operation: "read" as const,
				field: "lifecycle" as const,
				durationMs,
			});
			this.#admissions.set(offer.id, {
				offer,
				anchor,
				peer,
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
		const remaining = entry.peer.consumeApproval(offer, proof);
		const deadline = entry.anchor.lower + Math.min(offer.durationMs, remaining ?? 0);
		if (remaining === null || !observationTimeValid(now, entry.anchor, deadline)) {
			this.revoke(offer.id);
			return false;
		}
		entry.phase = { state: "approved", deadline };
		return true;
	}

	async #association(entry: Admission): Promise<(() => boolean) | null> {
		const result = await this.#mount.verify(entry.peer.evidence, entry.binding);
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
			!entry.peer.verifies(ack)
		)
			return false;
		const prior = entry.phase;
		const final = await this.#association(entry);
		if (final === null || this.time() === null || entry.phase !== prior || !entry.peer.verifies(ack) || !final())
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

	async read(id: string, permitted: () => boolean, deliver: Delivery): Promise<boolean> {
		if (!permitted()) return false;
		const now = this.time();
		const entry = this.#admissions.get(id);
		if (now === null || entry?.phase.state !== "active") return false;
		if (entry.reading || entry.demand || now.awakeBefore < entry.nextRead)
			return new Promise((resolve) => setImmediate(() => resolve(false)));
		entry.reading = true;
		try {
			const phase = entry.phase;
			const dispatch = await this.#turn(entry, () => {
				const current = this.time();
				if (!current || phase !== entry.phase || !permitted() || this.time() === null || entry.phase !== phase)
					return null;
				const result = entry.peer.readLifecycle(phase.ack);
				if (result === null) return null;
				entry.nextRead = current.awakeAfter + minReadIntervalMs + 1;
				return { current, result };
			});
			if (!dispatch) return false;
			const { current, result } = dispatch;
			if (typeof result === "string") {
				// Synchronous test sources still require a fresh final checkpoint.
				return (
					(await this.#turn(entry, () => {
						if (!permitted() || !this.time() || phase !== entry.phase) return false;
						deliver(result);
						return true;
					})) === true
				);
			}
			// Release the single verification lane during IPC. Re-enter it for a fresh O1 checkpoint before delivery.
			const sample = await result;
			const receipt = this.time();
			if (!sample || !receipt || phase !== entry.phase) {
				if (receipt) entry.nextRead = receipt.awakeAfter + backoffMs;
				return false;
			}
			return (
				(await this.#turn(entry, () => {
					if (!permitted() || phase !== entry.phase) return false;
					const assembly = this.time();
					if (
						!assembly ||
						phase !== entry.phase ||
						assembly.awakeAfter + 1 - current.awakeBefore >= 2000 ||
						assembly.upper - current.lower >= 2000
					)
						return false;
					const value: Publication = {
						...sample,
						source: "broker-held",
						connection: "connected",
						receiptMs: receipt.awakeAfter,
						assemblyMs: assembly.awakeAfter,
						sampleAgeUpperMs: assembly.upper - current.lower,
					};
					if (!permitted() || !this.active(id) || entry.phase !== phase) return false;
					deliver(value.lifecycle, value);
					return true;
				})) === true
			);
		} finally {
			entry.reading = false;
		}
	}

	#turn<T>(entry: Admission, commit: () => T): Promise<T | null> {
		if (entry.phase.state !== "active" || entry.demand) return Promise.resolve(null);
		return new Promise((resolve) => {
			entry.demand = {
				cancel: () => resolve(null),
				start: async () => {
					try {
						const now = this.time();
						if (!now || entry.phase.state !== "active") return resolve(null);
						const final = await this.#association(entry);
						if (!final || !this.time() || !final()) {
							entry.nextRead = now.awakeAfter + backoffMs;
							return resolve(null);
						}
						const value = commit();
						if (value === null) entry.nextRead = now.awakeAfter + backoffMs;
						resolve(value);
					} catch {
						resolve(null);
					}
				},
			};
			this.#schedule();
		});
	}

	revoke(id: string): boolean {
		const entry = this.#admissions.get(id);
		if (entry === undefined) return false;
		entry.demand?.cancel();
		delete entry.demand;
		entry.phase = { state: "retired" };
		this.#admissions.delete(id);
		entry.peer.retire(entry.offer);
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
