// Prompts held in this window before anything is asked of the agent.
//
// Staging exists for one reason: the operator should be able to write the exact words, read them whole, and decide — and then have
// sending be a separate, deliberate act. A held prompt is memory only, is bound to the attachment it was written for, and is never
// dispatched by a timer, a poll, a reconnect or a change of attachment. Releasing it does not approve it either: it asks, and the
// mode's own authority (the attached terminal, or a session grant that covers it) still decides.
import { useCallback, useEffect, useRef, useState } from "react";
import type { Staged } from "./model/supervisor.ts";

export interface Supervisor {
	staged: Staged[];
	/** Hold the text for one attachment. Nothing is sent. */
	stage(attachment: string, text: string): boolean;
	unstage(id: string): void;
	/** Ask to send a held prompt. True when the request reached the broker. */
	release(id: string): Promise<boolean>;
}

export function useSupervisor(
	target: string | null,
	/** What the page asks the broker for, when the operator releases a held prompt. */
	send: (text: string) => Promise<{ kind: string }>,
): Supervisor {
	const [held, setHeld] = useState<{ target: string; items: Staged[] } | null>(null);
	const staged = held?.target === target ? held.items : [];
	const counter = useRef(0);
	const releasing = useRef(new Set<string>());
	useEffect(() => {
		setHeld((previous) => (previous?.target === target ? previous : null));
	}, [target]);

	const stage = useCallback(
		(owner: string, text: string) => {
			if (target === null || text.trim() === "") return false;
			counter.current += 1;
			const item = { id: `held-${counter.current}`, text, attachment: owner };
			setHeld((previous) => ({ target, items: [...(previous?.target === target ? previous.items : []), item] }));
			return true;
		},
		[target],
	);
	const unstage = useCallback((id: string) => {
		setHeld((previous) =>
			previous === null ? null : { ...previous, items: previous.items.filter((item) => item.id !== id) },
		);
	}, []);
	const release = useCallback(
		async (id: string) => {
			const item = staged.find((s) => s.id === id) ?? null;
			if (item === null || releasing.current.has(id)) return false;
			releasing.current.add(id);
			try {
				const reply = await send(item.text);
				if (reply.kind !== "command") return false;
				unstage(id);
				return true;
			} finally {
				releasing.current.delete(id);
			}
		},
		[staged, send, unstage],
	);
	return { staged, stage, unstage, release };
}
