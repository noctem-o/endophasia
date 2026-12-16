// The workbench's reads and commands, one at a time. A read happens when DEVELOP is first opened, when the operator asks (Refresh, pair,
// send, withdraw), and, only while a prompt or an intervention is open (waiting, being sent, or waiting for Pi) or the operator has switched Follow on, every few seconds (every second while a message is being written) from one timer that is
// set after each read ends (never two at once, never while the page is hidden, never by hover). It reads the broker's memory, not the
// store. A grant is held in this hook's state only.
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import type { EndoLiveAttachmentSelectorV0 } from "../../protocol/live-attachments.ts";
import { fetchWorkbench } from "./api.ts";
import {
	anyOpen,
	initialWorkbench,
	interruptReceiptToRead,
	reduceWorkbench,
	shouldReadSessionInformation,
	WorkbenchReadGeneration,
	type WorkbenchState,
} from "./model/workbench.ts";
import type { InterventionOperation, WorkbenchReply, WorkbenchRequest } from "./model/workbench-wire.ts";
import { useSupervisor } from "./use-supervisor.ts";

const FOLLOW_MS = 3000;
/** Following while a message is being written: often enough that its text (revealed gradually, ui/use-reveal.ts) reads as a flow. */
const FOLLOW_WRITING_MS = 1000;
const WAITING_MS = 1500;
/** A name for ONE act of the operator (a press of Send or Stop), so a request repeated for any reason is the same request. Not a secret. */
const nonce = (): string => crypto.randomUUID();
// Enough pages for anything the broker can hold (400 items and 2 MiB, pages of 200 items or 512 KiB, a message at most 128 KiB: at most
// seven pages). A read that still finds more after them reads again at once, as long as it made progress.
const MAX_PAGES = 8;

function observedRun(state: WorkbenchState): string | null {
	const status = state.status;
	if (status?.run === "idle") return `idle:${status.transcript.watermark}`;
	if (status?.run !== "active") return null;
	const turn = status.codex?.activeTurnId ?? state.interruptTarget;
	return turn === null ? null : `run:${turn}`;
}

export function useWorkbench(active: boolean, discoverHost = false, selector?: EndoLiveAttachmentSelectorV0) {
	const [state, dispatch] = useReducer(reduceWorkbench, undefined, initialWorkbench);
	const latest = useRef(state);
	latest.current = state;
	// Whether DEVELOP is shown NOW: a read that was already running when the operator left must not re-arm the timer when it ends.
	const shown = useRef(active);
	shown.current = active;
	const running = useRef(false);
	// A read asked for while another is running: its answer may predate what the asker just did (a proposal made meanwhile), so one fresh read
	// follows the running one rather than being dropped.
	const again = useRef(false);
	const controller = useRef<AbortController | null>(null);
	const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
	const mutationEpoch = useRef(0);
	const noticeEpoch = useRef(0);
	// The unsent prompt lives here, not in the composer: the composer is unmounted when the stage or the layout changes. Memory only.
	const target = state.status?.target;
	const [draftRecord, setDraftRecord] = useState<{ text: string; target: typeof target } | null>(null);
	const draft = draftRecord?.target === target ? (draftRecord?.text ?? "") : "";
	const setDraft = useCallback(
		(value: string | ((previous: string) => string)) =>
			setDraftRecord((previous) => {
				const text =
					typeof value === "string" ? value : value(previous?.target === target ? (previous?.text ?? "") : "");
				if (typeof value !== "string" && previous?.target !== target) return previous;
				return { text, target };
			}),
		[target],
	);
	// What the operator is composing: a new prompt, or a change to the run that is open. Chosen by the operator and never switched for them.
	const [mode, setMode] = useState<"prompt" | "steer" | "queue">("prompt");
	// The text THIS page sent as a steer or queue, by request, so its card can show it. Memory only; the broker's view never carries text.
	const [sentText, setSentText] = useState<Readonly<Record<string, string>>>({});
	// It is private live text, so it goes when the session ends or the launch changes, and with the cards the broker no longer lists.
	const ended = state.status?.connection === "disconnected";
	const listed = state.interventions.map((i) => i.proposalId).join();
	useEffect(() => {
		setSentText((now) => {
			const keep = Object.keys(now).filter((id) => !ended && listed.split(",").includes(id));
			return keep.length === Object.keys(now).length
				? now
				: Object.fromEntries(keep.map((id) => [id, now[id] as string]));
		});
	}, [ended, listed]);
	const reading = useRef<(() => Promise<void>) | null>(null);

	// Bumped when a grant is issued. A read that began before it carries an older status (paired: false) that must not be applied over the
	// new grant, which no later status can bring back: the broker never repeats the token.
	const generation = useRef(new WorkbenchReadGeneration());
	const resumeAttempt = useRef<number | null>(null);

	const send = useCallback(
		async (request: WorkbenchRequest, pinned?: string | null): Promise<WorkbenchReply> => {
			if (pinned !== undefined && (pinned === null || latest.current.status?.target !== pinned)) {
				const reply = {
					kind: "failure",
					status: 409,
					code: "stale-target",
					message:
						"The selected attachment or runner changed. Refresh and review the live target before asking again.",
					retrySeconds: null,
				} as const;
				dispatch({ type: "reply", reply, at: new Date() });
				return reply;
			}
			const observed = request.kind === "status" || request.kind === "transcript";
			const informationRead = request.kind === "status" && request.information === true;
			const epoch = observed ? mutationEpoch.current : ++mutationEpoch.current;
			const since = request.kind === "pair" ? generation.current.beginPair() : generation.current.beginRead();
			const abort = controller.current ?? new AbortController();
			controller.current = abort;
			if (informationRead) {
				const action = { type: "information-started" } as const;
				latest.current = reduceWorkbench(latest.current, action);
				dispatch(action);
			}
			const reply = await fetchWorkbench(request, latest.current.grant, abort.signal, pinned, selector);
			if (!observed) mutationEpoch.current += 1;
			if (
				abort.signal.aborted ||
				(observed && epoch !== mutationEpoch.current) ||
				(pinned !== undefined && latest.current.status?.target !== pinned) ||
				!generation.current.accept(since, latest.current, reply)
			)
				return { kind: "failure", status: 0, code: "", message: "Request superseded", retrySeconds: null };
			const at = new Date();
			const action = { type: "reply", reply, at, statusRead: request.kind === "status", informationRead } as const;
			latest.current = reduceWorkbench(latest.current, action);
			dispatch(action);
			if (selector !== undefined && !observed && epoch >= noticeEpoch.current) {
				noticeEpoch.current = epoch;
				const notice = {
					type: "notice",
					notice: reply.kind === "failure" ? { operation: request.kind, failure: reply, id: epoch } : null,
				} as const;
				latest.current = reduceWorkbench(latest.current, notice);
				dispatch(notice);
			}
			return reply;
		},
		[selector],
	);

	/**
	 * What this page holds: the mode in effect, what bounds the agent, and the standing session authority. Its own route, so `status`
	 * keeps the exact shape the page already gates it by. A broker that does not serve it leaves the panel to the status it does serve,
	 * rather than showing an error the operator cannot act on.
	 */
	const readSupplement = useCallback(
		async (
			request: Extract<
				WorkbenchRequest,
				{
					kind:
						| "authority"
						| "resume-pairing"
						| "interrupt-target"
						| "interrupt-view"
						| "prompt-target"
						| "run-target";
				}
			>,
		) => {
			const epoch = generation.current.current;
			const mutation = mutationEpoch.current;
			const pinned = latest.current.status?.target;
			const held = latest.current.grant;
			const abort = controller.current ?? new AbortController();
			const reply = await fetchWorkbench(request, held, abort.signal, pinned, selector);
			if (
				abort.signal.aborted ||
				reply.kind === "failure" ||
				epoch !== generation.current.current ||
				((request.kind === "prompt-target" || request.kind === "run-target") &&
					mutation !== mutationEpoch.current) ||
				pinned !== latest.current.status?.target ||
				held !== latest.current.grant
			)
				return false;
			if (
				request.kind === "resume-pairing" &&
				(reply.kind !== "grant" || !generation.current.acceptResume(epoch, latest.current))
			)
				return false;
			if (request.kind === "interrupt-view" && latest.current.interrupt.view?.requestId !== request.requestId)
				return false;
			const at = new Date();
			latest.current = reduceWorkbench(latest.current, { type: "reply", reply, at });
			dispatch({ type: "reply", reply, at });
			return true;
		},
		[selector],
	);

	const schedule = useCallback(() => {
		if (timer.current !== null) clearTimeout(timer.current);
		timer.current = null;
		const s = latest.current;
		if (!shown.current || (s.availability !== "available" && selector === undefined) || document.hidden) return;
		if (!s.follow && !anyOpen(s)) return;
		timer.current = setTimeout(
			() => {
				if (shown.current) void reading.current?.();
			},
			s.follow ? (s.open !== null ? FOLLOW_WRITING_MS : FOLLOW_MS) : WAITING_MS,
		);
	}, [selector]);

	const read = useCallback(async (): Promise<void> => {
		if (running.current) {
			again.current = true;
			return;
		}
		running.current = true;
		again.current = false;
		let since = generation.current.current;
		dispatch({ type: "started" });
		try {
			const information = shown.current && !discoverHost && shouldReadSessionInformation(latest.current);
			let status = await send({ kind: "status", information });
			if (shown.current && latest.current.availability === "available" && since === generation.current.current) {
				if (status.kind === "status" && status.record.paired && status.record.connection === "connected") {
					if (latest.current.grant === null && resumeAttempt.current !== since) {
						resumeAttempt.current = since;
						if (await readSupplement({ kind: "resume-pairing" })) since = generation.current.current;
					}
					if (
						shown.current &&
						!discoverHost &&
						!information &&
						since === generation.current.current &&
						shouldReadSessionInformation(latest.current)
					)
						status = await send({ kind: "status", information: true });
				} else {
					resumeAttempt.current = null;
				}
				if (shown.current && since === generation.current.current) await readSupplement({ kind: "authority" });
			}
			if (
				shown.current &&
				since === generation.current.current &&
				status.kind === "status" &&
				status.record.paired &&
				latest.current.grant !== null
			) {
				const requestId = interruptReceiptToRead(latest.current);
				if (requestId !== null) await readSupplement({ kind: "interrupt-view", requestId });
				if (status.record.run === "active") {
					await readSupplement({ kind: "interrupt-target" });
					if (selector !== undefined && (status.record.offers.steer.offered || status.record.offers.queue.offered))
						await readSupplement({ kind: "run-target" });
				}
				if (selector !== undefined && status.record.run === "idle") await readSupplement({ kind: "prompt-target" });
				let after = status.record.launchId === latest.current.launchId ? latest.current.watermark : 0;
				const from = after;
				let more = false;
				for (let page = 0; page < MAX_PAGES && since === generation.current.current; page += 1) {
					const reply = await send({ kind: "transcript", after });
					more = reply.kind === "transcript" && reply.record.more && reply.record.items.length > 0;
					if (!more || reply.kind !== "transcript") break;
					after = reply.record.items.at(-1)?.seq ?? after;
				}
				// The broker still has more: never leave the conversation silently short. One more read follows this one (it made progress,
				// so this cannot loop on a broker that answers the same page).
				if (more && after > from) again.current = true;
			}
		} finally {
			running.current = false;
			dispatch({ type: "finished" });
			// State from this read is applied before the timer decides.
			if (again.current && shown.current) queueMicrotask(() => void reading.current?.());
			else queueMicrotask(schedule);
		}
	}, [send, schedule, readSupplement, selector, discoverHost]);
	reading.current = read;

	useEffect(() => {
		// On entering DEVELOP, and on coming back to it after a visit elsewhere (the timer was cleared when it was left), read once now: this
		// also discovers a workbench whose first status failed, and resumes Follow or a waiting prompt's check. Nothing keeps polling while
		// the workspace is not shown, and a server known to have no workbench is not asked again.
		if (active && latest.current.availability !== "absent") void read();
		else if (discoverHost && latest.current.availability === "unknown") void read();
		if (!active) {
			if (timer.current !== null) clearTimeout(timer.current);
			timer.current = null;
		}
	}, [active, discoverHost, read]);
	useEffect(
		() => () => {
			if (timer.current !== null) clearTimeout(timer.current);
			controller.current?.abort();
		},
		[],
	);
	// A page that is hidden reads nothing; coming back reads once and resumes.
	useEffect(() => {
		const visible = () => {
			if (
				!document.hidden &&
				active &&
				latest.current.availability === "available" &&
				(latest.current.follow || anyOpen(latest.current))
			)
				void read();
		};
		document.addEventListener("visibilitychange", visible);
		return () => document.removeEventListener("visibilitychange", visible);
	}, [active, read]);

	const propose = useCallback(
		async (message: string) => {
			const reply = await send(
				{
					kind: "propose",
					message,
					nonce: nonce(),
					...(state.promptGeneration === null ? {} : { idleGeneration: state.promptGeneration }),
				},
				target,
			);
			if (reply.kind === "command" || selector !== undefined) void read();
			return reply;
		},
		[send, read, target, state.promptGeneration, selector],
	);
	const releaseHeld = useCallback(
		async (message: string, pinned: string, run: string): Promise<WorkbenchReply> => {
			const s = latest.current;
			if (
				s.grant === null ||
				s.unreachable ||
				s.status?.connection !== "connected" ||
				s.status.target !== pinned ||
				(selector === undefined && observedRun(s) !== run)
			)
				return {
					kind: "failure",
					status: 409,
					code: "stale-target",
					message: "The held prompt no longer has its original target.",
					retrySeconds: null,
				};
			const reply = await send(
				{ kind: "propose", message, nonce: nonce(), ...(selector === undefined ? {} : { idleGeneration: run }) },
				pinned,
			);
			if (reply.kind === "command" || selector !== undefined) void read();
			return reply;
		},
		[read, send, selector],
	);
	const run = selector === undefined ? observedRun(state) : state.promptGeneration;
	const supervisor = useSupervisor(
		state.grant === null || ended ? null : (target ?? null),
		run,
		selector !== undefined,
		releaseHeld,
	);

	return useMemo(
		() => ({
			state,
			dispatch,
			draft,
			setDraft,
			mode,
			setMode,
			scoped: selector !== undefined,
			sentText,
			supervisor,
			refresh: () => void read(),
			pair: async (code: string) => {
				const reply = await send({ kind: "pair", code });
				// A refused code stays on screen as refused: a read would replace the message with a fresh status.
				if (reply.kind === "grant") void read();
			},
			propose,
			/** Ask to send a prepared attempt's brief, by its id. Only a request: it is approved in the attached terminal, or not at all. */
			requestAttempt: async (attemptId: string) => {
				const reply = await send({ kind: "attempt", attemptId }, target);
				if (reply.kind === "command") void read();
				return reply;
			},
			intervene: async (operation: InterventionOperation, message: string | null) => {
				const reply = await send(
					{
						kind: "intervene",
						operation,
						message,
						nonce: nonce(),
						...(state.runPin === null ? {} : { runPin: state.runPin }),
					},
					target,
				);
				if (reply.kind === "intervention") {
					if (message !== null) setSentText((now) => ({ ...now, [reply.record.proposalId]: message }));
				}
				if (reply.kind === "intervention" || selector !== undefined) void read();
				return reply;
			},
			withdraw: async (proposalId: string) => {
				await send({ kind: "withdraw", proposalId }, target);
				void read();
			},
			check: async (proposalId: string) => {
				const reply = await send({ kind: "check", proposalId }, target);
				// A check runs in the broker and is read back: start reading until it ends.
				if (reply.kind === "intervention") void read();
			},
			discard: async (proposalId = state.command?.proposalId) => {
				const open = latest.current.command;
				if (open !== null && open.proposalId === proposalId && open.state === "awaiting-approval") {
					await send({ kind: "discard", proposalId: open.proposalId }, target);
					void read();
				}
			},
			setFollow: (on: boolean) => {
				dispatch({ type: "follow", on });
				latest.current = { ...latest.current, follow: on };
				if (on) void read();
				else schedule();
			},
			setView: (view: "live" | "recorded") => dispatch({ type: "view", view }),
			unpair: () => {
				generation.current.invalidate();
				latest.current = reduceWorkbench(latest.current, { type: "unpair" });
				dispatch({ type: "unpair" });
			},
			/** The registration ended: everything private this page holds of it goes, what was typed here included. */
			close: () => {
				generation.current.invalidate();
				latest.current = reduceWorkbench(latest.current, { type: "closed" });
				dispatch({ type: "closed" });
				setSentText({});
				setDraftRecord(null);
			},
			/** One operator act against the run that is open. The page never says "stopped": the interruption's own view does. */
			interrupt: async (targetTurnId: string) => {
				if (latest.current.interrupt.pending || latest.current.interruptTarget !== targetTurnId) return;
				const start = { type: "interrupt-started" } as const;
				latest.current = reduceWorkbench(latest.current, start);
				dispatch(start);
				const reply = await send({ kind: "interrupt", targetTurnId, nonce: nonce() }, target);
				if (reply.kind === "failure" && latest.current.status?.target === target) {
					const failed = {
						type: "interrupt-failed",
						targetTurnId,
						unknown:
							reply.code === "attachment-outcome-unknown" ||
							reply.status === 0 ||
							reply.status === 200 ||
							reply.status === 202 ||
							(reply.status >= 500 && selector === undefined),
					} as const;
					latest.current = reduceWorkbench(latest.current, failed);
					dispatch(failed);
				}
				void read();
				return reply;
			},
			/** Clear the interruption's own outcome from the strip; nothing about the run changes. */
			dismissInterrupt: () => {
				const dismiss = { type: "interrupt-dismissed" } as const;
				latest.current = reduceWorkbench(latest.current, dismiss);
				dispatch(dismiss);
			},
			/** Give up this page's session authority. The page stays paired: every request waits for the terminal again. */
			relinquish: async () => {
				await send({ kind: "relinquish" }, selector === undefined ? undefined : target);
				void read();
			},
		}),
		[state, draft, setDraft, mode, sentText, supervisor, read, send, target, propose, schedule, selector],
	);
}
