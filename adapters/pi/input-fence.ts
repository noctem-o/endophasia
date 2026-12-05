/**
 * The native input fence for one Pi attachment: an instruction accepted for one run must never be delivered to a different,
 * unrelated run.
 *
 * Pi accepts a `steer` or a `follow_up` into session-wide queues and drains them at its own pace. A queued message outlives the run it
 * was accepted for: an abort does not empty the queue, and whatever is still there when a later run opens is delivered into that run.
 * Endophasia cannot remove one queued message, because Pi's documented `clear_queue` empties both queues whole. So the fence does not
 * try to follow a message. It keeps the boundary at the one place where another run becomes possible: **no prompt opens a run while
 * input accepted earlier on this attachment may still be pending natively.**
 *
 * What establishes that, and what does not:
 *
 *   - A write's completion is Pi's REPLY, not Endophasia's write to its stdin. Individual stdin lines reach Pi's RPC handler without
 *     serialising the handlers, so write order says nothing about native completion order, and a `clear_queue` answered before a
 *     `steer` was handled leaves that steer queued behind it. The argument to `clearQueue` is its reply: the queues it emptied.
 *   - A steer or queue whose reply never came back establishes nothing: nothing says whether its message entered the queue. The fence
 *     refuses a new run then, rather than guess.
 *   - After a clear, Pi's own `pendingMessageCount` must read zero as well, so a message queued by a path this fence did not account
 *     for (an extension writing the native queue directly) is seen rather than assumed absent.
 *
 * A clear is repeated, bounded, when a registered write completed after the previous clear had been answered. Nothing here is held
 * across an inference: the fence is consulted at a prompt's own boundary and released when that prompt is written. It never runs on
 * Pi's `agent_settled`, which is not a run boundary (a retry, a compaction or a continuation may still belong to the current logical
 * run), and it never delays an abort.
 */

/** Bounded rounds of clear-then-verify before a new run is refused. */
export const PI_NATIVE_INPUT_ROUNDS_V0 = 3;
/** How long the fence waits for the replies to writes it already saw sent. */
export const PI_NATIVE_INPUT_WAIT_MS_V0 = 3_000;

/** What the fence needs of the owned Pi process: Pi's two documented queue operations. */
export interface PiNativeInputV0 {
	/** Pi's `clear_queue`: the reply's counts, never the messages (they are user content). */
	clearQueue(): Promise<{ steering: number; followUp: number }>;
	/** Pi's own `pendingMessageCount` from `get_state`. */
	pending(): Promise<number>;
}

export type PiNativeInputRecordV0 =
	| { kind: "cleared"; round: number; steering: number; followUp: number }
	| { kind: "refused"; detail: string };

/** A new run was not opened because nothing could establish that an earlier run's accepted input is gone. */
export class PiNativeInputUnverifiedV0 extends Error {
	readonly detail: string;
	constructor(detail: string) {
		super(`the native Pi input queue was not established empty: ${detail}`);
		this.name = "PiNativeInputUnverifiedErrorV0";
		this.detail = detail;
	}
}

const message = (error: unknown): string => String((error as Error)?.message ?? error).slice(0, 300);

export class PiNativeInputFenceV0 {
	readonly #source: PiNativeInputV0;
	readonly #record: (event: PiNativeInputRecordV0) => void;
	/** A steer or queue was accepted on this attachment since the queue was last established empty. */
	#owed = false;
	/** Writes whose Pi reply has come back since the queue was last established empty. */
	#completed = 0;
	/** Writes sent whose reply has not come back. */
	readonly #inFlight = new Set<Promise<void>>();
	/** A write whose reply never came back: nothing establishes whether it entered Pi's queue. */
	#uncertain: string | null = null;
	#clearing: Promise<void> | null = null;
	#blocked: PiNativeInputUnverifiedV0 | null = null;
	/** Monotonic owned-process generation: invalidated by `reset()` so draining completions from a dead process cannot poison the new one. */
	#generation = 0;

	constructor(source: PiNativeInputV0, record: (event: PiNativeInputRecordV0) => void) {
		this.#source = source;
		this.#record = record;
	}

	get owed(): boolean {
		return this.#owed;
	}

	get blocked(): PiNativeInputUnverifiedV0 | null {
		return this.#blocked;
	}

	/**
	 * Register one steer or follow-up write. `nothingQueued` says which rejections prove nothing was queued (a refusal before the
	 * write, a stale target): every other rejection leaves the message's fate unknown.
	 */
	async send<T>(path: string, write: () => Promise<T>, nothingQueued: (error: unknown) => boolean): Promise<T> {
		const generation = this.#generation;
		let release!: () => void;
		const done = new Promise<void>((resolve) => {
			release = resolve;
		});
		this.#inFlight.add(done);
		try {
			const value = await write();
			// Pi replied: the handler ran to its answer, and an accepted steer or queue may now be in the native queue.
			if (this.#generation === generation) {
				this.#owed = true;
				this.#completed += 1;
			}
			return value;
		} catch (error) {
			if (this.#generation === generation && !nothingQueued(error)) {
				this.#owed = true;
				this.#uncertain = `${path}: Pi did not answer the write, so nothing establishes whether the message entered its queue`;
			}
			throw error;
		} finally {
			release();
			if (this.#generation === generation) this.#inFlight.delete(done);
		}
	}

	/**
	 * Called before a prompt opens a run, with no run open. Returns when Pi's queues are established empty; throws
	 * `PiNativeInputUnverifiedV0` when they are not, naming why, so the caller opens no run rather than risk another run's input.
	 * A failure is sticky for the owned process: only `reset` (a new process, with its own empty queues) clears it.
	 */
	beforeRun(): Promise<void> {
		if (this.#blocked !== null) return Promise.reject(this.#blocked);
		if (!this.#owed && this.#inFlight.size === 0 && this.#uncertain === null) return Promise.resolve();
		const generation = this.#generation;
		this.#clearing ??= this.#establish(generation);
		return this.#clearing;
	}

	/** A new owned process has its own empty queues: nothing the previous one held carries over. */
	reset(): void {
		this.#generation += 1;
		this.#owed = false;
		this.#completed = 0;
		this.#uncertain = null;
		this.#clearing = null;
		this.#blocked = null;
		this.#inFlight.clear();
	}

	async #establish(generation: number): Promise<void> {
		const stale = () =>
			new PiNativeInputUnverifiedV0("Pi process reset while verifying the previous process's queue");
		try {
			for (let round = 1; round <= PI_NATIVE_INPUT_ROUNDS_V0; round++) {
				await this.#awaitSends();
				if (this.#generation !== generation) throw stale();
				if (this.#uncertain !== null) return this.#refuse(this.#uncertain);
				if (this.#inFlight.size > 0)
					return this.#refuse("a steer or queue was written to Pi and its reply had not come back");
				if (!this.#owed) return;
				const completed = this.#completed;
				let cleared: { steering: number; followUp: number };
				try {
					cleared = await this.#source.clearQueue();
				} catch (error) {
					if (this.#generation !== generation) throw stale();
					return this.#refuse(`Pi did not answer clear_queue (${message(error)})`);
				}
				if (this.#generation !== generation) throw stale();
				// An uncertain write leaves the queue's state unknown: refuse immediately rather than guess.
				if (this.#uncertain !== null) return this.#refuse(this.#uncertain);
				// A write answered after the clear was sent may have queued its message behind it: clear again, bounded.
				if (this.#completed !== completed || this.#inFlight.size > 0) continue;
				let pending: number;
				try {
					pending = await this.#source.pending();
				} catch (error) {
					if (this.#generation !== generation) throw stale();
					return this.#refuse(`Pi did not answer get_state after clear_queue (${message(error)})`);
				}
				if (this.#generation !== generation) throw stale();
				// Re-check after awaiting get_state: a write that ran, remained in flight, or failed uncertainly during pending()
				// may have queued input behind the zero observation.
				if (this.#uncertain !== null) return this.#refuse(this.#uncertain);
				if (this.#completed !== completed || this.#inFlight.size > 0) continue;
				if (pending === 0) {
					this.#owed = false;
					this.#completed = 0;
					this.#uncertain = null;
					this.#record({ kind: "cleared", round, steering: cleared.steering, followUp: cleared.followUp });
					return;
				}
			}
			return this.#refuse(`Pi still reported pending messages after ${PI_NATIVE_INPUT_ROUNDS_V0} bounded clears`);
		} finally {
			if (this.#generation === generation) this.#clearing = null;
		}
	}

	#refuse(detail: string): never {
		this.#blocked = new PiNativeInputUnverifiedV0(detail);
		this.#record({ kind: "refused", detail });
		throw this.#blocked;
	}

	async #awaitSends(): Promise<void> {
		const flying = [...this.#inFlight];
		if (flying.length === 0) return;
		let timer: NodeJS.Timeout | undefined;
		try {
			await Promise.race([
				Promise.all(flying),
				new Promise<void>((resolve) => {
					timer = setTimeout(resolve, PI_NATIVE_INPUT_WAIT_MS_V0);
				}),
			]);
		} finally {
			clearTimeout(timer);
		}
	}
}
