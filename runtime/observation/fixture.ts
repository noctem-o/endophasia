import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { type FileHandle, open, realpath } from "node:fs/promises";
import { resolve } from "node:path";
import type { Lifecycle } from "../contracts/broker-lifecycle.ts";
import { type ObservationClock, type ObservationTime, observationSetupValid, observationTimeValid } from "./clock.ts";
import { type FixtureCheckoutEvidence, fileIdentity } from "./verification.ts";

export type { Lifecycle } from "../contracts/broker-lifecycle.ts";
export type ObservationFlow = "host-request" | "terminal-initiated";
export type ObservationOffer = Readonly<{
	id: string;
	host: string;
	principal: "coordinator";
	projectId: string;
	mount: string;
	attachment: string;
	launch: string;
	registration: string;
	runtime: string;
	connection: string;
	flow: ObservationFlow;
	operation: "read";
	field: "lifecycle";
	durationMs: number;
}>;
export type FixtureApproval = Readonly<{ offer: ObservationOffer }>;
export type FixtureInstall = Readonly<{ offer: ObservationOffer; epoch: string }>;
export type FixtureAck = Readonly<{ installation: FixtureInstall }>;
export type FixtureIntent = Readonly<{ host: string; durationMs?: number }>;

type FixtureSlot = {
	readonly approval: FixtureApproval;
	readonly anchor: ObservationTime;
	readonly deadline: number;
	consumed: boolean;
	ack?: FixtureAck;
};

export class SyntheticAttachmentV0 {
	readonly attachment = randomUUID();
	readonly launch = randomUUID();
	readonly registration = randomUUID();
	readonly runtime = randomUUID();
	readonly connection = randomUUID();
	readonly evidence: FixtureCheckoutEvidence;
	readonly #handles: readonly FileHandle[];
	readonly #clock: ObservationClock;
	#closed = false;
	#slot: FixtureSlot | undefined;
	#intent: FixtureIntent | undefined;
	#state: Lifecycle = "unknown";
	#reads = 0;

	private constructor(evidence: FixtureCheckoutEvidence, handles: readonly FileHandle[], clock: ObservationClock) {
		this.evidence = Object.freeze(evidence);
		this.#handles = handles;
		this.#clock = clock;
	}

	static async pin(
		store: string,
		checkout: string,
		explicitProject: string | null,
		clock: ObservationClock,
	): Promise<SyntheticAttachmentV0> {
		const handles: FileHandle[] = [];
		try {
			const identities = [];
			for (const path of [resolve(store), resolve(checkout)]) {
				if ((await realpath(path)) !== path) throw new Error("fixture paths must be canonical");
				const handle = await open(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
				handles.push(handle);
				identities.push(fileIdentity(await handle.stat({ bigint: true })));
			}
			return new SyntheticAttachmentV0(
				{
					projectId: explicitProject,
					launchPath: resolve(checkout),
					storeObject: identities[0]!,
					launchObject: identities[1]!,
				},
				handles,
				clock,
			);
		} catch (error) {
			await Promise.allSettled(handles.map((handle) => handle.close()));
			throw error;
		}
	}

	get closed(): boolean {
		return this.#closed;
	}

	get reads(): number {
		return this.#reads;
	}

	setLifecycle(value: Lifecycle): void {
		this.#state = value === "active" || value === "idle" ? value : "unknown";
	}

	initiateInTerminal(host: string, durationMs?: number): FixtureIntent {
		const intent = Object.freeze({ host, ...(durationMs === undefined ? {} : { durationMs }) });
		this.#intent = intent;
		return intent;
	}

	consumeIntent(intent: FixtureIntent, host: string): boolean {
		if (this.#closed || this.#intent !== intent || intent.host !== host) return false;
		this.#intent = undefined;
		return true;
	}

	confirmInTerminal(offer: ObservationOffer): FixtureApproval | null {
		const now = this.#clock.sample();
		if (
			this.#closed ||
			now === null ||
			this.#slot !== undefined ||
			offer.attachment !== this.attachment ||
			offer.launch !== this.launch ||
			offer.registration !== this.registration ||
			offer.runtime !== this.runtime ||
			offer.connection !== this.connection ||
			offer.projectId !== this.evidence.projectId ||
			offer.field !== "lifecycle" ||
			offer.operation !== "read"
		)
			return null;
		const approval = Object.freeze({ offer });
		this.#slot = { approval, anchor: now, deadline: now.lower + offer.durationMs, consumed: false };
		return approval;
	}

	consumeApproval(offer: ObservationOffer, proof: FixtureApproval): number | null {
		const slot = this.#slot;
		const now = this.#clock.sample();
		if (
			this.#closed ||
			slot === undefined ||
			slot.consumed ||
			slot.approval !== proof ||
			proof.offer !== offer ||
			now === null ||
			!observationSetupValid(now, slot.anchor) ||
			!observationTimeValid(now, slot.anchor, slot.deadline)
		)
			return null;
		slot.consumed = true;
		return slot.deadline - now.upper;
	}

	install(installation: FixtureInstall): FixtureAck | null {
		const slot = this.#slot;
		const now = this.#clock.sample();
		if (
			this.#closed ||
			slot === undefined ||
			!slot.consumed ||
			slot.ack !== undefined ||
			slot.approval.offer !== installation.offer ||
			now === null ||
			!observationSetupValid(now, slot.anchor) ||
			!observationTimeValid(now, slot.anchor, slot.deadline)
		)
			return null;
		slot.ack = Object.freeze({ installation });
		return slot.ack;
	}

	verifies(ack: FixtureAck): boolean {
		const slot = this.#slot;
		const now = this.#clock.sample();
		return (
			!this.#closed &&
			slot !== undefined &&
			slot.ack === ack &&
			now !== null &&
			observationTimeValid(now, slot.anchor, slot.deadline)
		);
	}

	readLifecycle(ack: FixtureAck): Lifecycle | null {
		this.#reads += 1;
		return this.verifies(ack) ? this.#state : null;
	}

	retire(offer: ObservationOffer): void {
		if (this.#slot?.approval.offer === offer) this.#slot = undefined;
	}

	async close(): Promise<void> {
		if (this.#closed) return;
		this.#closed = true;
		this.#slot = undefined;
		this.#intent = undefined;
		await Promise.allSettled(this.#handles.map((handle) => handle.close()));
	}
}
