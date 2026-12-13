import { randomUUID } from "node:crypto";
export type Lifecycle = "active" | "idle" | "unknown";

export type Sample = { lifecycle: Lifecycle; transitionAgeMs: number | null; sequence: number };
export type HeldState = { instance: string; active: boolean } | null;

// Native identity stays inside this closure. A generation only names this
// continuous period of observed connection to the same runtime.
export class LifecycleSource {
	readonly #held: () => HeldState;
	#instance: string | undefined;
	#runtime: string | undefined;
	#active: boolean | undefined;
	#transition: number | null = null;
	constructor(held: () => HeldState) {
		this.#held = held;
	}
	observe() {
		const state = this.#held();
		if (!state) {
			this.#runtime = undefined;
			this.#instance = undefined;
			return null;
		}
		if (this.#instance !== state.instance) {
			this.#instance = state.instance;
			this.#runtime = randomUUID();
			this.#transition = null;
		} else if (this.#active !== state.active) this.#transition = performance.now();
		this.#active = state.active;
		return this.#runtime!;
	}
	capture(runtime: string, sequence: number): Sample | null {
		if (this.observe() !== runtime) return null;
		return {
			lifecycle: this.#active ? "active" : "idle",
			transitionAgeMs: this.#transition === null ? null : Math.floor(performance.now() - this.#transition),
			sequence,
		};
	}
}
