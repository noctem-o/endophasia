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
	target: string | null,
	run: string | null,
	keepOriginalRun: boolean,
	/** What the page asks the broker for, when the operator releases a held prompt. */
	send: (text: string, target: string, run: string) => Promise<WorkbenchReply>,
): Supervisor {
	const [held, setHeld] = useState<{ target: string; items: (Staged & { run: string })[] } | null>(null);
	const staged = held?.target === target ? held.items : EMPTY;
	const counter = useRef(0);
	const releasing = useRef(new Set<string>());
	useEffect(() => {
		setHeld((previous) => {
			if (previous === null || previous.target !== target) return null;
			if (keepOriginalRun || previous.items.every((item) => item.run === run)) return previous;
			return { ...previous, items: previous.items.filter((item) => item.run === run) };
		});
	}, [target, run, keepOriginalRun]);

	const stage = useCallback(
		(owner: string, text: string) => {
			if (target === null || run === null || text.trim() === "") return false;
			counter.current += 1;
			const item = { id: `held-${counter.current}`, text, attachment: owner, run };
			setHeld((previous) => ({
				target,
				items: [...(previous?.target === target ? previous.items : []), item],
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
			if (item === null || target === null || releasing.current.has(id)) return false;
			releasing.current.add(id);
			try {
				const reply = await send(item.text, target, item.run);
				if (
					reply.kind === "failure" &&
					(reply.code === "stale-prompt-target" ||
						reply.code === "attachment-outcome-unknown" ||
						(reply.status === 0 && reply.code === ""))
				) {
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
		[staged, send, target, unstage],
	);
	const canStage = target !== null && run !== null;
	return useMemo(() => ({ staged, canStage, stage, unstage, release }), [staged, canStage, stage, unstage, release]);
}

const EMPTY: (Staged & { run: string })[] = [];
