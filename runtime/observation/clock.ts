import { closeSync, constants, fstatSync, openSync, readSync, statfsSync } from "node:fs";

export const OBSERVATION_DEFAULT_MS = 60 * 60 * 1_000;
export const OBSERVATION_MAX_MS = 8 * OBSERVATION_DEFAULT_MS;
export const OBSERVATION_SETUP_MS = 30_000;
const tickMs = 10;
const maxTime = Number.MAX_SAFE_INTEGER - OBSERVATION_MAX_MS - 1_000;

export interface ObservationClockSeams {
	readonly bootLowerMs: () => number | null;
	readonly awakeMs: () => number;
	readonly wallMs?: () => number;
}

export interface ObservationTime {
	readonly lower: number;
	readonly upper: number;
	readonly awakeBefore: number;
	readonly awakeAfter: number;
}

export function observationDuration(value = OBSERVATION_DEFAULT_MS): number | null {
	return Number.isSafeInteger(value) && value > 0 && value <= OBSERVATION_MAX_MS ? value : null;
}

export function parseProcUptimeLowerMs(bytes: Buffer): number | null {
	if (bytes.length === 0 || bytes.length > 128 || bytes.some((byte) => byte > 0x7f)) return null;
	const match = /^(0|[1-9][0-9]{0,12})\.([0-9]{2}) /.exec(bytes.toString("ascii"));
	if (match === null) return null;
	const ms = Number(match[1]) * 1_000 + Number(match[2]) * tickMs;
	return ms <= maxTime ? ms : null;
}

export class ObservationClock {
	readonly #seams: ObservationClockSeams;
	#last: ObservationTime | undefined;

	constructor(seams: ObservationClockSeams) {
		this.#seams = seams;
	}

	sample(): ObservationTime | null {
		try {
			const awakeBefore = Math.floor(this.#seams.awakeMs());
			const lower = this.#seams.bootLowerMs();
			const awakeAfter = Math.floor(this.#seams.awakeMs());
			if (
				lower === null ||
				!Number.isSafeInteger(lower) ||
				lower < 0 ||
				lower > maxTime ||
				lower % tickMs !== 0 ||
				!Number.isSafeInteger(awakeBefore) ||
				!Number.isSafeInteger(awakeAfter) ||
				awakeBefore < 0 ||
				awakeAfter > maxTime ||
				awakeAfter < awakeBefore ||
				awakeAfter - awakeBefore > 25 ||
				(this.#last !== undefined && (lower < this.#last.lower || awakeBefore < this.#last.awakeAfter))
			)
				return null;
			const sample = { lower, upper: lower + tickMs, awakeBefore, awakeAfter };
			this.#last = sample;
			return sample;
		} catch {
			return null;
		}
	}
}

export function observationTimeValid(now: ObservationTime, anchor: ObservationTime, deadline: number): boolean {
	const elapsedAwakeLower = now.awakeBefore - (anchor.awakeAfter + 1);
	const elapsedAwakeUpper = now.awakeAfter + 1 - anchor.awakeBefore;
	const divergenceUpper = now.upper - anchor.lower - elapsedAwakeLower;
	const divergenceLower = now.lower - anchor.upper - elapsedAwakeUpper;
	return now.upper < deadline && divergenceUpper <= 5_000 && divergenceLower >= -100;
}

export function observationSetupValid(now: ObservationTime, anchor: ObservationTime): boolean {
	return (
		observationTimeValid(now, anchor, anchor.lower + OBSERVATION_SETUP_MS) &&
		now.awakeAfter + 1 - anchor.awakeBefore < OBSERVATION_SETUP_MS
	);
}

export function openObservationClock(): { clock: ObservationClock; close: () => void } {
	const path = "/proc/uptime";
	if (process.platform !== "linux" || statfsSync(path).type !== 0x9fa0)
		throw new Error("Linux procfs uptime required");
	const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
	let closed = false;
	const close = () => {
		if (!closed) {
			closed = true;
			closeSync(fd);
		}
	};
	try {
		if (!fstatSync(fd).isFile() || statfsSync(`/proc/self/fd/${fd}`).type !== 0x9fa0)
			throw new Error("invalid uptime source");
		const bytes = Buffer.alloc(129);
		const clock = new ObservationClock({
			bootLowerMs: () => {
				if (closed) return null;
				const n = readSync(fd, bytes, 0, bytes.length, 0);
				return n === bytes.length ? null : parseProcUptimeLowerMs(bytes.subarray(0, n));
			},
			awakeMs: () => performance.now(),
		});
		if (clock.sample() === null) throw new Error("uptime unavailable");
		return { clock, close };
	} catch (error) {
		close();
		throw error;
	}
}
