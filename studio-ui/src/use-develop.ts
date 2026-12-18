// One request at a time, no polling, no prefetch. Cancellation plus the reducer's request identity fence late responses. A read
// happens when DEVELOP is first opened and when the operator asks (Refresh, a page of sessions, a session, a page of its activity).
import { useCallback, useEffect, useLayoutEffect, useReducer, useRef, useState } from "react";
import type { CockpitStream, CockpitStreamKey } from "../../cockpit/stream-contract.ts";
import { fetchCockpitStreams, fetchDevelop } from "./api.ts";
import { type DevelopRequest, initialDevelop, paced, reduceDevelop } from "./model/develop.ts";

const emptyInventory = { keys: [], rows: [], problem: null, scoped: false };

/**
 * `per-attachment` reads the store's stream inventory first, and then only a stream the operator chose: the unscoped route reads the
 * legacy log alone, so on such a store it can only refuse, which says nothing about the recordings. It is also the mode for a store
 * whose format this page has not been told: the inventory says which it is, and a legacy store is then read as one.
 */
export function useDevelop(active: boolean, mode: "legacy" | "per-attachment" | "unavailable" = "legacy") {
	const [state, dispatch] = useReducer(reduceDevelop, undefined, initialDevelop);
	const latest = useRef(state);
	latest.current = state;
	const sequence = useRef(0);
	const running = useRef<AbortController | null>(null);
	const entered = useRef(false);
	const [stream, setStream] = useState<CockpitStreamKey | undefined>();
	const [streamInventory, setStreamInventory] = useState<{
		keys: CockpitStreamKey[];
		/** The same streams with their standing, for the attachment rail: what each recording holds, and how current it is. */
		rows: CockpitStream[];
		problem: string | null;
		scoped: boolean;
	}>(emptyInventory);
	const selectedStream = useRef(stream);
	const legacyDefault = useRef(false);
	const discover = mode === "per-attachment";
	const previousMode = useRef(mode);
	const focusAfterRead = useRef<string | null>(null);
	const cancel = useCallback(() => {
		sequence.current += 1;
		focusAfterRead.current = null;
		running.current?.abort();
		running.current = null;
		dispatch({ type: "cancel" });
	}, []);
	const load = useCallback(
		(read: DevelopRequest, discoverStreams = false) => {
			if (paced(latest.current, performance.now())) return;
			focusAfterRead.current = document.activeElement instanceof HTMLElement ? document.activeElement.id : null;
			running.current?.abort();
			const controller = new AbortController();
			running.current = controller;
			const id = ++sequence.current;
			dispatch({ type: "start", id, read });
			void (async () => {
				if (discoverStreams) {
					const inventory = await fetchCockpitStreams(controller.signal);
					if (sequence.current !== id) return;
					legacyDefault.current = inventory?.mode === "legacy";
					if (legacyDefault.current) {
						setStreamInventory(emptyInventory);
					} else if (inventory?.mode !== "per-attachment") {
						setStreamInventory((previous) => ({
							...previous,
							problem: "Attachment inventory unavailable. Reload the list to try again.",
						}));
					} else {
						if (selectedStream.current === undefined && latest.current.inventory !== null) {
							latest.current = initialDevelop();
							dispatch({ type: "reset" });
							dispatch({ type: "start", id, read });
						}
						const keys = inventory.streams.map(({ key }) => key);
						const selection = selectedStream.current;
						if (selection !== undefined && !keys.includes(selection)) {
							if (inventory.discoveryComplete) {
								selectedStream.current = undefined;
								setStream(undefined);
								latest.current = initialDevelop();
								dispatch({ type: "reset" });
								dispatch({ type: "start", id, read });
							} else {
								keys.push(selection);
							}
						}
						setStreamInventory({
							keys,
							rows: inventory.streams,
							scoped: true,
							problem: inventory.discoveryComplete
								? null
								: "Attachment inventory incomplete. Other attachments may exist. Reload the list to try again.",
						});
					}
				}
				if (discover && !legacyDefault.current && selectedStream.current === undefined) {
					running.current = null;
					dispatch({ type: "discovered", id });
					return;
				}
				const reply = await fetchDevelop(read, controller.signal, selectedStream.current);
				if (sequence.current !== id) return;
				running.current = null;
				dispatch({ type: "finish", id, reply, now: performance.now(), at: new Date() });
			})();
		},
		[discover],
	);
	useEffect(() => {
		if (active && !entered.current) {
			entered.current = true;
			load({ kind: "list" }, discover);
		}
		if (!active) {
			if (discover) entered.current = false;
			cancel();
		}
	}, [active, discover, load, cancel]);
	useLayoutEffect(() => {
		if (previousMode.current === mode) return;
		previousMode.current = mode;
		cancel();
		selectedStream.current = undefined;
		setStream(undefined);
		setStreamInventory(emptyInventory);
		latest.current = initialDevelop();
		dispatch({ type: "reset" });
		entered.current = active;
		if (active) load({ kind: "list" }, discover);
	}, [active, mode, discover, cancel, load]);
	useEffect(
		() => () => {
			sequence.current += 1;
			running.current?.abort();
		},
		[],
	);
	// A server-requested pause lifts controls once; it never starts a read.
	useEffect(() => {
		const remaining = state.holdUntil - performance.now();
		if (remaining <= 0) return;
		const timer = setTimeout(() => dispatch({ type: "tick" }), remaining + 50);
		return () => clearTimeout(timer);
	}, [state]);
	useLayoutEffect(() => {
		if (!active || state.request !== null || paced(state, performance.now())) return;
		const id = focusAfterRead.current;
		const target = id ? document.getElementById(id) : null;
		const current = document.activeElement;
		if (
			(current === document.body || (current instanceof HTMLElement && current.matches(":disabled"))) &&
			target instanceof HTMLElement &&
			!(target as HTMLButtonElement).disabled
		)
			target.focus({ preventScroll: true });
		focusAfterRead.current = null;
	}, [active, state]);

	/** Choose the stream the recorded reads are made on: dropping what was held, and reading the new stream's first page. */
	const select = (selection: CockpitStreamKey | undefined) => {
		if (
			selection === selectedStream.current ||
			(selection !== undefined && !streamInventory.keys.includes(selection))
		)
			return;
		selectedStream.current = selection;
		setStream(selection);
		cancel();
		latest.current = initialDevelop();
		dispatch({ type: "reset" });
		load({ kind: "list" });
	};

	return {
		state,
		dispatch,
		paced: paced(state, performance.now()),
		cancel,
		stream,
		availableStreams: streamInventory.keys,
		streamRows: streamInventory.rows,
		streamInventoryProblem: streamInventory.problem,
		recordingChoice:
			discover && stream === undefined && streamInventory.scoped && streamInventory.problem === null
				? streamInventory.rows.length === 0
					? ("none-available" as const)
					: ("not-selected" as const)
				: null,
		/** Select a stream by the key as text, for callers that hold a string (the attachment rail) rather than a typed key. */
		selectStreamByKey: (selection: string | undefined) => {
			select(selection as CockpitStreamKey | undefined);
		},
		selectStream: (selection: CockpitStreamKey | undefined) => {
			select(selection);
		},
		refresh: () => load({ kind: "list" }, discover),
		more: () => {
			const held = latest.current.inventory;
			if (held?.page.nextCursor && held.generation !== null)
				load({ kind: "more", cursor: held.page.nextCursor, generation: held.generation });
		},
		/** Select a listed, inspectable session and read its detail: two explicit steps of one operator action. */
		choose: (selector: string) => {
			const s = latest.current;
			if (s.inventory?.generation == null || paced(s, performance.now())) return;
			dispatch({ type: "select", selector });
			load({ kind: "session", selector, generation: s.inventory.generation });
		},
		moreEvents: () => {
			const s = latest.current;
			const next = s.detail?.activity.page.nextCursor;
			if (s.selected && s.detail && next)
				load({ kind: "events", selector: s.selected, cursor: next, generation: s.detail.generation });
		},
	};
}
