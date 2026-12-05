// The native input fence (adapters/pi/input-fence.ts), without a Pi: what it establishes before a run opens, and when it refuses to
// open one instead. The live counterpart, against an installed Pi and a synthetic endpoint, is opt-in in
// tests/pi-native-input-fence-live.test.ts.
import { describe, expect, it } from "vitest";
import {
	PI_NATIVE_INPUT_ROUNDS_V0,
	PiNativeInputFenceV0,
	type PiNativeInputRecordV0,
	PiNativeInputUnverifiedV0,
} from "../adapters/pi/input-fence.ts";

/** Pi's two queue operations, controlled by the test: the reply to each is what the fence may rely on. */
class Queue {
	readonly cleared: { steering: number; followUp: number }[] = [];
	pendingReads = 0;
	/** What `get_state` reports as pendingMessageCount, read once per clear round. */
	pendingNow = 0;
	/** The counts each clear empties. */
	empties: { steering: number; followUp: number }[] = [];
	/** Runs while a clear's reply is outstanding, so a write can complete after it. */
	duringClear: (() => void | Promise<void>) | null = null;
	/** Runs while get_state's reply is outstanding, so a write can start, complete or fail during pending(). */
	duringPending: (() => void | Promise<void>) | null = null;
	failClear = false;
	failPending = false;

	async clearQueue(): Promise<{ steering: number; followUp: number }> {
		if (this.failClear) throw new Error("clear_queue timed out");
		const cleared = this.empties.shift() ?? { steering: 0, followUp: 0 };
		this.cleared.push(cleared);
		await this.duringClear?.();
		return cleared;
	}

	async pending(): Promise<number> {
		if (this.failPending) throw new Error("get_state timed out");
		this.pendingReads += 1;
		await this.duringPending?.();
		return this.pendingNow;
	}
}

function fence(queue: Queue) {
	const records: PiNativeInputRecordV0[] = [];
	const subject = new PiNativeInputFenceV0(queue, (event) => records.push(event));
	return { subject, records };
}

const accepted = async (subject: PiNativeInputFenceV0, text = "a steer") =>
	subject.send(
		"steering.steer",
		async () => Promise.resolve(`accepted:${text}`),
		() => false,
	);

describe("the native input fence", () => {
	it("calls nothing to Pi when nothing was accepted on this attachment", async () => {
		const queue = new Queue();
		const { subject, records } = fence(queue);
		await subject.beforeRun();
		expect(queue.cleared).toEqual([]);
		expect(queue.pendingReads).toBe(0);
		expect(records).toEqual([]);
		expect(subject.owed).toBe(false);
	});

	it("clears and verifies before the next run, from a reply the fence saw complete", async () => {
		const queue = new Queue();
		queue.empties.push({ steering: 1, followUp: 0 });
		const { subject, records } = fence(queue);
		expect(await accepted(subject)).toBe("accepted:a steer");
		expect(subject.owed).toBe(true);
		await expect(subject.beforeRun()).resolves.toBeUndefined();
		expect(queue.cleared).toEqual([{ steering: 1, followUp: 0 }]);
		expect(queue.pendingReads).toBe(1);
		expect(records).toEqual([{ kind: "cleared", round: 1, steering: 1, followUp: 0 }]);
		expect(subject.owed).toBe(false);
	});

	it("clears again when a write's reply lands after the clear it raced", async () => {
		const queue = new Queue();
		const { subject, records } = fence(queue);
		await accepted(subject);
		let second: Promise<string> | null = null;
		// A concurrent steer is written while the clear's reply is outstanding: its message may land behind the clear.
		queue.duringClear = () => {
			queue.duringClear = null;
			second = subject.send(
				"steering.follow-up",
				async () => "accepted:late",
				() => false,
			);
		};
		await expect(subject.beforeRun()).resolves.toBeUndefined();
		await second;
		expect(queue.cleared).toHaveLength(2);
		expect(records).toEqual([{ kind: "cleared", round: 2, steering: 0, followUp: 0 }]);
	});

	it("refuses a new run when Pi's queues still hold something after the bounded clears", async () => {
		const queue = new Queue();
		queue.empties.push({ steering: 1, followUp: 0 });
		queue.pendingNow = 1;
		const { subject, records } = fence(queue);
		await accepted(subject);
		await expect(subject.beforeRun()).rejects.toBeInstanceOf(PiNativeInputUnverifiedV0);
		expect(queue.cleared).toHaveLength(PI_NATIVE_INPUT_ROUNDS_V0);
		expect(records.at(-1)).toMatchObject({ kind: "refused" });
		// The refusal stands for this process: no further clear is attempted until a new one starts.
		const attempts = queue.cleared.length;
		await expect(subject.beforeRun()).rejects.toBeInstanceOf(PiNativeInputUnverifiedV0);
		expect(queue.cleared).toHaveLength(attempts);
		expect(subject.blocked).toBeInstanceOf(PiNativeInputUnverifiedV0);
	});

	it("refuses when the clear itself does not answer, and says so", async () => {
		const queue = new Queue();
		queue.failClear = true;
		const { subject, records } = fence(queue);
		await accepted(subject);
		await expect(subject.beforeRun()).rejects.toThrow(/clear_queue timed out/);
		expect(subject.blocked?.detail).toContain("clear_queue timed out");
		expect(records.at(-1)).toMatchObject({ kind: "refused" });
	});

	it("refuses when Pi will not report what is pending after the clear", async () => {
		const queue = new Queue();
		queue.failPending = true;
		const { subject } = fence(queue);
		await accepted(subject);
		await expect(subject.beforeRun()).rejects.toThrow(/get_state/);
	});

	it("refuses without clearing when a write's reply was lost, because nothing establishes what it queued", async () => {
		const queue = new Queue();
		const { subject, records } = fence(queue);
		await expect(
			subject.send(
				"steering.steer",
				async () => {
					throw new Error("pi did not answer the steer");
				},
				() => false,
			),
		).rejects.toThrow(/did not answer the steer/);
		await expect(subject.beforeRun()).rejects.toThrow(/steering\.steer/);
		expect(queue.cleared).toEqual([]);
		expect(records).toEqual([{ kind: "refused", detail: expect.stringContaining("steering.steer") }]);
	});

	it("owes nothing when the gate refused the write before anything was sent", async () => {
		const queue = new Queue();
		const { subject } = fence(queue);
		await expect(
			subject.send(
				"steering.steer",
				async () => {
					throw new Error("run-changed");
				},
				(error) => (error as Error).message === "run-changed",
			),
		).rejects.toThrow("run-changed");
		await subject.beforeRun();
		expect(queue.cleared).toEqual([]);
		expect(subject.owed).toBe(false);
	});

	it("shares one clear between concurrent runs asked for at once", async () => {
		const queue = new Queue();
		const { subject } = fence(queue);
		await accepted(subject);
		await Promise.all([subject.beforeRun(), subject.beforeRun(), subject.beforeRun()]);
		expect(queue.cleared).toHaveLength(1);
	});

	it("lets a new owned process open runs again: its queues start empty", async () => {
		const queue = new Queue();
		queue.pendingNow = 1;
		const { subject } = fence(queue);
		await accepted(subject);
		await expect(subject.beforeRun()).rejects.toBeInstanceOf(PiNativeInputUnverifiedV0);
		subject.reset();
		expect(subject.owed).toBe(false);
		expect(subject.blocked).toBeNull();
		queue.pendingNow = 0;
		await expect(subject.beforeRun()).resolves.toBeUndefined();
	});

	it("clears again when a registered send completes while pending() is in flight", async () => {
		const queue = new Queue();
		const { subject, records } = fence(queue);
		await accepted(subject);
		queue.duringPending = async () => {
			queue.duringPending = null;
			await subject.send(
				"steering.follow-up",
				async () => "accepted:during-pending",
				() => false,
			);
		};
		await expect(subject.beforeRun()).resolves.toBeUndefined();
		expect(queue.cleared).toHaveLength(2);
		expect(queue.pendingReads).toBe(2);
		expect(records).toEqual([{ kind: "cleared", round: 2, steering: 0, followUp: 0 }]);
		expect(subject.owed).toBe(false);
	});

	it("waits and clears again when a registered send remains in flight after pending() returns zero", async () => {
		const queue = new Queue();
		const { subject, records } = fence(queue);
		await accepted(subject);
		let finishInFlight!: () => void;
		let late: Promise<string> | null = null;
		queue.duringPending = () => {
			queue.duringPending = null;
			late = subject.send(
				"steering.steer",
				() =>
					new Promise<string>((resolve) => {
						finishInFlight = () => resolve("accepted:still-in-flight");
					}),
				() => false,
			);
			queueMicrotask(() => finishInFlight());
		};
		await expect(subject.beforeRun()).resolves.toBeUndefined();
		await late;
		expect(queue.cleared).toHaveLength(2);
		expect(queue.pendingReads).toBe(2);
		expect(records).toEqual([{ kind: "cleared", round: 2, steering: 0, followUp: 0 }]);
		expect(subject.owed).toBe(false);
	});

	it("refuses immediately and never wipes uncertainty when a send fails uncertainly during clearQueue()", async () => {
		const queue = new Queue();
		const { subject, records } = fence(queue);
		await accepted(subject);
		queue.duringClear = async () => {
			queue.duringClear = null;
			await subject
				.send(
					"steering.steer",
					async () => {
						throw new Error("socket write lost during clear");
					},
					() => false,
				)
				.catch(() => {});
		};
		await expect(subject.beforeRun()).rejects.toBeInstanceOf(PiNativeInputUnverifiedV0);
		expect(queue.cleared).toHaveLength(1);
		expect(queue.pendingReads).toBe(0);
		expect(subject.blocked).toBeInstanceOf(PiNativeInputUnverifiedV0);
		expect(records).toEqual([{ kind: "refused", detail: expect.stringContaining("steering.steer") }]);
	});

	it("refuses immediately and never wipes uncertainty when a send fails uncertainly during pending()", async () => {
		const queue = new Queue();
		const { subject, records } = fence(queue);
		await accepted(subject);
		queue.duringPending = async () => {
			queue.duringPending = null;
			await subject
				.send(
					"steering.follow-up",
					async () => {
						throw new Error("socket write lost during pending");
					},
					() => false,
				)
				.catch(() => {});
		};
		await expect(subject.beforeRun()).rejects.toBeInstanceOf(PiNativeInputUnverifiedV0);
		expect(queue.cleared).toHaveLength(1);
		expect(queue.pendingReads).toBe(1);
		expect(subject.blocked).toBeInstanceOf(PiNativeInputUnverifiedV0);
		expect(records).toEqual([{ kind: "refused", detail: expect.stringContaining("steering.follow-up") }]);
	});

	it("stays persistently refused across repeated beforeRun() calls after an uncertain write until reset()", async () => {
		const queue = new Queue();
		const { subject } = fence(queue);
		await accepted(subject);
		queue.duringPending = async () => {
			queue.duringPending = null;
			await subject
				.send(
					"steering.steer",
					async () => {
						throw new Error("lost reply");
					},
					() => false,
				)
				.catch(() => {});
		};
		await expect(subject.beforeRun()).rejects.toBeInstanceOf(PiNativeInputUnverifiedV0);
		const clearsAfterFirst = queue.cleared.length;
		const pendingAfterFirst = queue.pendingReads;
		await expect(subject.beforeRun()).rejects.toBeInstanceOf(PiNativeInputUnverifiedV0);
		await expect(subject.beforeRun()).rejects.toBeInstanceOf(PiNativeInputUnverifiedV0);
		expect(queue.cleared).toHaveLength(clearsAfterFirst);
		expect(queue.pendingReads).toBe(pendingAfterFirst);
		expect(subject.owed).toBe(true);
		expect(subject.blocked).toBeInstanceOf(PiNativeInputUnverifiedV0);
	});

	it("ignores stale send rejections and completions from a previous process generation after reset()", async () => {
		const queue = new Queue();
		const { subject, records } = fence(queue);
		let rejectOld!: (error: Error) => void;
		let resolveOld!: (value: string) => void;
		const oldFailed = subject.send(
			"steering.steer",
			() =>
				new Promise<string>((_resolve, reject) => {
					rejectOld = reject;
				}),
			() => false,
		);
		const oldSucceeded = subject.send(
			"steering.follow-up",
			() =>
				new Promise<string>((resolve) => {
					resolveOld = resolve;
				}),
			() => false,
		);
		// Pi reconnects to a fresh process with empty queues before the dead connection's stdout finishes draining.
		subject.reset();
		rejectOld(new Error("previous process stdout drained after exit"));
		resolveOld("accepted:stale");
		await expect(oldFailed).rejects.toThrow(/previous process stdout drained/);
		await expect(oldSucceeded).resolves.toBe("accepted:stale");

		// The new process's fence must remain completely unpoisoned and require zero queue RPCs.
		expect(subject.owed).toBe(false);
		expect(subject.blocked).toBeNull();
		await expect(subject.beforeRun()).resolves.toBeUndefined();
		expect(queue.cleared).toEqual([]);
		expect(queue.pendingReads).toBe(0);
		expect(records).toEqual([]);
	});

	it("ignores stale beforeRun() clear/pending failures from a previous process generation after reset()", async () => {
		const queue = new Queue();
		const { subject, records } = fence(queue);
		await accepted(subject);
		let enteredClear!: () => void;
		const clearEntered = new Promise<void>((resolve) => {
			enteredClear = resolve;
		});
		let failOldClear!: (error: Error) => void;
		queue.duringClear = () => {
			enteredClear();
			return new Promise<void>((_resolve, reject) => {
				failOldClear = reject;
			});
		};
		const oldRun = subject.beforeRun();
		await clearEntered;
		// Pi reconnects while the previous process's clear_queue is still pending.
		subject.reset();
		queue.duringClear = null;
		failOldClear(new Error("old clear_queue failed after exit"));
		await expect(oldRun).rejects.toBeInstanceOf(PiNativeInputUnverifiedV0);

		// The new process must stay unblocked and unaffected by the old clear failure.
		expect(subject.owed).toBe(false);
		expect(subject.blocked).toBeNull();
		expect(records).toEqual([]);
		await expect(subject.beforeRun()).resolves.toBeUndefined();
	});
});
