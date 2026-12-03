// Prompts held in this window before anything is asked of the agent.
//
// Staging exists for one reason: the operator should be able to write the exact words, read them whole, and decide — and then have
// sending be a separate, deliberate act. A held prompt is memory only, is bound to the attachment it was written for, and is never
// dispatched by a timer, a poll, a reconnect or a change of attachment. Releasing it does not approve it either: it asks, and the
// mode's own authority (the attached terminal, or a session grant that covers it) still decides.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Staged } from "./model/supervisor.ts";
import type { WorkbenchReply } from "./model/workbench-wire.ts";

export interface Supervisor {
	staged: Staged[];
	canStage: boolean;
	/** Hold the text for one attachment. Nothing is sent. */
	stage(attachment: string, text: string): boolean;
	unstage(id: string): void;
	/** Ask to send a held prompt. True when the request reached the broker. */
	release(id: string): Promise<boolean>;
}

export function useSupervisor(
	binding: { target: string; run: string } | null,
	/** What the page asks the broker for, when the operator releases a held prompt. */
	send: (text: string, target: string, run: string) => Promise<WorkbenchReply>,
): Supervisor {
	const target = binding?.target ?? null;
	const run = binding?.run ?? null;
	const [held, setHeld] = useState<{ target: string; run: string; items: Staged[] } | null>(null);
	const staged = held?.target === target && held.run === run ? held.items : EMPTY;
	const counter = useRef(0);
	const releasing = useRef(new Set<string>());
	useEffect(() => {
		setHeld((previous) => (previous?.target === target && previous.run === run ? previous : null));
	}, [target, run]);

	const stage = useCallback(
		(owner: string, text: string) => {
			if (target === null || run === null || text.trim() === "") return false;
			counter.current += 1;
			const item = { id: `held-${counter.current}`, text, attachment: owner };
			setHeld((previous) => ({
				target,
				run,
				items: [...(previous?.target === target && previous.run === run ? previous.items : []), item],
			}));
			return true;
		},
		[target, run],
	);
	const unstage = useCallback((id: string) => {
		setHeld((previous) =>
			previous === null ? null : { ...previous, items: previous.items.filter((item) => item.id !== id) },
		);
	}, []);
	const release = useCallback(
		async (id: string) => {
			const item = staged.find((s) => s.id === id) ?? null;
			if (item === null || target === null || run === null || releasing.current.has(id)) return false;
			releasing.current.add(id);
			try {
				const reply = await send(item.text, target, run);
				if (reply.kind === "failure" && (reply.status >= 500 || (reply.status === 0 && reply.code === ""))) {
					unstage(id);
					return false;
				}
				if (reply.kind !== "command") return false;
				unstage(id);
				return true;
			} finally {
				releasing.current.delete(id);
			}
		},
		[staged, send, target, run, unstage],
	);
	const canStage = target !== null && run !== null;
	return useMemo(() => ({ staged, canStage, stage, unstage, release }), [staged, canStage, stage, unstage, release]);
}

const EMPTY: Staged[] = [];
