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
	stage(attachment: string, text: string): void;
	unstage(id: string): void;
	/** Ask to send a held prompt. True when the request reached the broker. */
	release(id: string): Promise<boolean>;
}

export function useSupervisor(
	/** The attachment the controls act on: a held prompt belongs to it and does not survive it. */
	attachment: string | null,
	/** What the page asks the broker for, when the operator releases a held prompt. */
	send: (text: string) => Promise<{ kind: string }>,
): Supervisor {
	const [staged, setStaged] = useState<Staged[]>([]);
	const counter = useRef(0);
	// A hold belongs to the attachment it was written for: when the attachment the controls act on changes (a new launch, a
	// session that ended, a page that was re-paired to another workbench), nothing is carried over. It is never sent anywhere.
	const bound = useRef(attachment);
	useEffect(() => {
		if (bound.current === attachment) return;
		bound.current = attachment;
		setStaged((held) => (held.length === 0 ? held : []));
	}, [attachment]);

	const stage = useCallback((owner: string, text: string) => {
		if (text.trim() === "") return;
		counter.current += 1;
		setStaged((held) => [...held, { id: `held-${counter.current}`, text, attachment: owner }]);
	}, []);
	const unstage = useCallback((id: string) => {
		setStaged((held) => held.filter((item) => item.id !== id));
	}, []);
	const release = useCallback(
		async (id: string) => {
			const item = staged.find((s) => s.id === id) ?? null;
			if (item === null || item.attachment !== attachment) return false;
			const reply = await send(item.text);
			if (reply.kind !== "command") return false;
			setStaged((held) => held.filter((s) => s.id !== id));
			return true;
		},
		[staged, attachment, send],
	);
	return { staged, stage, unstage, release };
}
