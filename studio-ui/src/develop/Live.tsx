// The live conversation: what a connected Pi session is saying and doing, and the one governed input path. Nothing here is recorded
// evidence. The text is the broker's private, in-memory transcript; the page says so. A prompt, steer, queue or stop can only be
// REQUESTED here: the operator approves it in the attached terminal, and a refused or unapproved request is shown as not sent. The one
// exception is said wherever it applies: while this page holds a session-control grant (DEVELOP-UX-002), a request the grant covers is
// sent without a terminal approval, and is worded as authorised by the grant, never as approved by the operator. What each
// card claims stops where the evidence stops: acceptance is Pi's reply, consumption is proxy evidence, and a run's end is Pi's report.
import {
	type FormEvent,
	Fragment,
	type KeyboardEvent,
	memo,
	type ReactElement,
	type ReactNode,
	useCallback,
	useContext,
	useId,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import type { ActivityDescriptor, DescriptorBasis } from "../../../protocol/private-activity.ts";
import { nextStep, requestWords, shortAttempt } from "../model/attempt-request.ts";
import { presentLiveWorkbenchSession, presentPairedSessionInformation } from "../model/develop-session.ts";
import { lower } from "../model/ledger.ts";
import { REASON_WORDS } from "../model/project.ts";
import {
	type Disclosure,
	disclosureOf,
	type ReasoningMode,
	reasoningKey,
	reasoningNotice,
	reasoningParts,
} from "../model/reasoning.ts";
import {
	agentRefusalWords,
	authorisedStepWords,
	CLOSED_WORDS,
	CONTROL_END_WORDS,
	commandOpen,
	commandWords,
	controlCovers,
	harnessDisplayName,
	interventionOpen,
	interventionWords,
	MODE_WORDS,
	OPERATION_WORDS,
	operationWordsFor,
	PROFILE_WORDS,
	protectionWords,
	REFUSAL_WORDS,
	runEndWordsFor,
	runStripWords,
	terminalCommandIn,
	terminalCommandWords,
} from "../model/workbench.ts";
import type {
	CodexUsageSummary,
	MessagePart,
	OpenMessage,
	TranscriptItem,
	TranscriptMessage,
	WorkbenchInterrupt,
	WorkbenchIntervention,
} from "../model/workbench-wire.ts";
import { ConnectionGlyph } from "../ui/marks.tsx";
import { Panel, PanelBoundary } from "../ui/Panel.tsx";
import { Note } from "../ui/text.tsx";
import { useNarrow } from "../ui/use-narrow.ts";
import { useRevealed } from "../ui/use-reveal.ts";
import type { ProjectApi } from "../use-project.ts";
import type { useWorkbench } from "../use-workbench.ts";
import type { WorkspaceApi } from "../use-workspace.ts";
import { AttemptRequest } from "./AttemptRequest.tsx";
import { ChangesList, DiffView, projectView, WorktreeBar, WorktreeOverview } from "./Changes.tsx";
import { GrowContext, ReasoningBlock, ReasoningPreference, type ReasoningView, ReflowContext } from "./Reasoning.tsx";
import { SurfaceTag, SurfaceView } from "./Surface.tsx";
import { ProjectBlock, TaskCluster, TaskPanel } from "./Tasks.tsx";

export type Workbench = ReturnType<typeof useWorkbench>;
const clock = (at: Date | null): string => (at === null ? "" : at.toLocaleTimeString([], { hour12: false }));
export const shortSession = (alias: string): string => alias.replace(/^endo\.session\./, "");

/** What the connection's mark shows: what the broker last said, unless it did not answer or the attachment closed. */
const connectionOf = ({ status, unreachable, closed }: Workbench["state"]): string =>
	closed ? "closed" : status === null || unreachable ? "unknown" : status.connection;

/** The Connected row of the session rail. */
export function LiveRow({
	wb,
	selected,
	onSelect,
}: {
	wb: Workbench;
	selected: boolean;
	onSelect(): void;
}): ReactElement {
	const { status, unreachable, closed } = wb.state;
	const connection = connectionOf(wb.state);
	const harness = harnessDisplayName(status?.harness);
	const fallbackName =
		status?.harness === "codex" ? "codex session" : status?.harness === "acp" ? "acp session" : "pi session";
	return (
		<button
			type="button"
			className="caprow session-row live-row"
			aria-pressed={selected}
			data-testid="live-row"
			data-session-row=""
			onClick={onSelect}
		>
			<span className="session-name mono">
				{status?.session === null || status === null ? fallbackName : shortSession(status.session)}
			</span>
			<span className="session-state">
				<span className="state state-life" data-conn={connection}>
					<ConnectionGlyph state={connection} />
					<span>{runStripWords(status, unreachable, closed)}</span>
				</span>
			</span>
			<SurfaceTag session={presentLiveWorkbenchSession(status, unreachable, closed)} />
			<span className="session-meta">
				{connection === "connected"
					? `${harness} · admitted by this broker`
					: connection === "disconnected"
						? `${harness} · no admitted connection now`
						: connection === "closed"
							? `${harness} · closed`
							: `${harness} · connection unknown`}{" "}
				· live text is private
			</span>
		</button>
	);
}

type Row =
	| { kind: "item"; item: TranscriptItem }
	| { kind: "tools"; items: Extract<TranscriptItem, { kind: "tool" }>[] };

/** Three or more tool calls in a row become one folded line; errors, messages and run markers are never folded. */
function rowsOf(items: readonly TranscriptItem[]): Row[] {
	const rows: Row[] = [];
	let run: Extract<TranscriptItem, { kind: "tool" }>[] = [];
	const flush = () => {
		if (run.length >= 3) rows.push({ kind: "tools", items: run });
		else for (const item of run) rows.push({ kind: "item", item });
		run = [];
	};
	for (const item of items) {
		if (item.kind === "tool") run.push(item);
		else {
			flush();
			rows.push({ kind: "item", item });
		}
	}
	flush();
	return rows;
}

const BASIS_WORDS: Readonly<Record<DescriptorBasis, string>> = {
	assessed: "admitted by the runtime assessment",
	observed: "seen on this connection",
	advertised: "claimed by the provider, not checked",
	unavailable: "no path in this integration",
	unknown: "not established",
};
const OBSERVATION_WORDS: Readonly<Record<keyof ActivityDescriptor["observation"], string>> = {
	nativeSessionIdentity: "Stable native session identity",
	stableCallIdentity: "Stable tool-call identity",
	toolBoundaries: "Tool start and end reports",
	argumentPreview: "Bounded argument previews",
	resultPreview: "Bounded result previews",
	fileChanges: "Structured file-change reports",
	subagents: "Subagent observation",
};
const CONTROL_WORDS: Readonly<Record<keyof ActivityDescriptor["providerControls"], string>> = {
	interrupt: "Interruption",
	steer: "Steering",
	approvals: "Interactive approvals",
	toolCancellation: "Tool cancellation",
	resume: "Session resume",
};

/**
 * What the source said about its activity reports. Words only: the offers above, session authority and execution protection decide what
 * this page may request, and none of them reads this.
 */
function ActivityDescriptorView({ descriptor }: { descriptor: ActivityDescriptor | null }): ReactElement | null {
	if (descriptor === null) return null;
	const list = <K extends string>(map: Record<K, DescriptorBasis>, words: Record<K, string>, id: string) => (
		<ul className="plain" data-testid={id}>
			{(Object.keys(words) as K[]).map((key) => (
				<li key={key} data-key={key} data-basis={map[key]}>
					{words[key]}: {BASIS_WORDS[map[key]]}
				</li>
			))}
		</ul>
	);
	return (
		<>
			<h4>What its activity reports can show</h4>
			{list(descriptor.observation, OBSERVATION_WORDS, "activity-observation")}
			<h4>Provider control features (descriptive)</h4>
			{list(descriptor.providerControls, CONTROL_WORDS, "provider-controls")}
			<p className="dim small">
				A description, not a permission: what this page can request is only what is offered above, and the broker
				decides each request. A feature listed here enables nothing and is not enforcement.
			</p>
		</>
	);
}

type Activity = Extract<TranscriptItem, { kind: "tool" | "file-change" | "activity" }>;

/** What a row is, in the reader's words: the observation type the provider reported, never the category it is drawn under. */
const ACTIVITY_WORDS: Readonly<Record<Activity["kind"], { role: string; what: string; caveat: string }>> = {
	tool: {
		role: "tool",
		what: "Tool call",
		caveat: "Arguments come from the start report. No independent check of execution or correctness.",
	},
	"file-change": {
		role: "file change",
		what: "File-change report",
		caveat: "The provider's report that files changed. Not a tool call, and not an observed filesystem write.",
	},
	activity: {
		role: "activity",
		what: "Activity report",
		caveat: "The provider's report of its own activity. No independent check of what happened.",
	},
};
const STATUS_WORDS: Readonly<Record<Activity["status"], string>> = {
	requested: "requested",
	running: "running",
	"in-progress": "in progress",
	reported: "reported, no lifecycle",
	completed: "completed",
	failed: "error (reported)",
	declined: "declined (reported)",
	unknown: "outcome unavailable",
};

function ActivityDisclosure({ item }: { item: Activity }) {
	const reflow = useContext(ReflowContext);
	const main = item.fields.find((f) => f.label === "Command" || f.label === "Path");
	const words = ACTIVITY_WORDS[item.kind];
	return (
		<details className="turn-body tool-disclosure" data-activity={item.kind} onToggle={() => reflow?.()}>
			<summary>
				<span className="mono">
					{item.kind === "file-change" ? "file change" : item.name}
					{main && "text" in main ? ` · ${main.text}` : ""}
				</span>{" "}
				· {STATUS_WORDS[item.status]} <small className="dim">reported by {item.source}</small>
			</summary>
			<dl>
				{item.fields.map((f) => (
					<div key={f.label}>
						<dt>{f.label === "Command" ? "Requested command" : f.label}</dt>
						<dd>
							{"text" in f ? (
								<>
									<code>{f.text || "(empty)"}</code>{" "}
									<small>
										{f.state === "truncated"
											? "reported · truncated after validation"
											: f.state === "counted"
												? "counted in provider report"
												: "provider-reported"}
									</small>
								</>
							) : f.state === "withheld" ? (
								"withheld by safe-preview policy"
							) : (
								"unavailable · not supplied by the provider"
							)}
						</dd>
					</div>
				))}
			</dl>
			<p className="dim small">
				{words.what} · activity #{item.occurrence} · {item.category} · {item.source} report. {words.caveat}
			</p>
		</details>
	);
}

/** What a message's body draws: its parts in the runtime's order, reasoning as disclosures and text as text. */
function Parts({
	parts,
	owner,
	mode,
	overrides,
	onSet,
	partial = false,
}: {
	parts: readonly MessagePart[];
	owner: { seq: number; from: number | null } | { open: number };
	mode: ReasoningMode;
	overrides: ReadonlyMap<string, Disclosure>;
	onSet(key: string, disclosure: Disclosure): void;
	partial?: boolean;
}): ReactElement {
	const traces = reasoningParts(parts);
	const ordinals = new Map(traces.map((t) => [t.index, t.ordinal]));
	return (
		<>
			{parts.map((part, index) => {
				if (part.kind === "text")
					return part.text === "" ? null : (
						// biome-ignore lint/suspicious/noArrayIndexKey: parts are positional and never reordered
						<RevealedText key={index} text={part.text} partial={partial} />
					);
				const ordinal = ordinals.get(index) ?? 0;
				const key = reasoningKey(owner, ordinal);
				return (
					<ReasoningBlock
						// biome-ignore lint/suspicious/noArrayIndexKey: parts are positional and never reordered
						key={index}
						part={part}
						ordinal={ordinal}
						count={traces.length}
						traceKey={key}
						disclosure={disclosureOf(mode, overrides, key)}
						onSet={onSet}
						partial={partial}
					/>
				);
			})}
		</>
	);
}

/**
 * One row of the conversation. Memoised: a read that brings nothing new for this row (most reads) does not redraw it, so a long
 * conversation is not redrawn every few seconds while Follow is on.
 */
const Turn = memo(function Turn({
	item,
	mode,
	overrides,
	onSet,
}: {
	item: TranscriptItem;
	mode: ReasoningMode;
	overrides: ReadonlyMap<string, Disclosure>;
	onSet(key: string, disclosure: Disclosure): void;
}): ReactElement {
	if (item.kind === "run") {
		const stopFlag =
			item.state === "ended" && item.stopReason != null ? STOP_REASON_FLAGS[item.stopReason] : undefined;
		return (
			<li
				className="turn-run"
				data-testid="run-marker"
				data-run-seq={item.seq}
				data-run-state={item.state}
				data-stop-reason={stopFlag !== undefined ? (item.stopReason ?? undefined) : undefined}
				tabIndex={-1}
			>
				<span>{item.state === "started" ? "run started" : "run ended"}</span>
				{stopFlag !== undefined ? (
					<span className={stopFlag.anomaly ? "flag flag-anomaly" : "flag"}> · {stopFlag.text}</span>
				) : null}
			</li>
		);
	}
	if (item.kind !== "message")
		return (
			<li
				className={`turn turn-tool tool-${item.status}`}
				data-testid={item.kind === "tool" ? "tool-row" : "activity-row"}
				data-activity={item.kind}
			>
				<span className="turn-role">{ACTIVITY_WORDS[item.kind].role}</span>
				<ActivityDisclosure item={item} />
			</li>
		);
	const empty = item.parts.length === 0;
	return (
		<li
			className={`turn turn-${item.role}`}
			data-testid={`turn-${item.role}`}
			data-empty={empty}
			data-reasoning={item.parts.some((p) => p.kind === "reasoning")}
		>
			<span className="turn-role">{item.role === "user" ? "user" : "assistant"}</span>
			<div className="turn-body">
				<Parts parts={item.parts} owner={item} mode={mode} overrides={overrides} onSet={onSet} />
				<TurnMeta item={item} />
			</div>
		</li>
	);
});

const STOP_REASON_FLAGS: Readonly<Record<string, { text: string; anomaly: boolean }>> = {
	error: { text: "run error (reported)", anomaly: true },
	aborted: { text: "aborted (reported): what is shown may be incomplete", anomaly: false },
	cancelled: { text: "cancelled (reported): what is shown may be incomplete", anomaly: false },
	max_tokens: { text: "token limit reached (reported: max_tokens): what is shown may be incomplete", anomaly: false },
	max_turn_requests: {
		text: "turn request limit reached (reported: max_turn_requests): what is shown may be incomplete",
		anomaly: false,
	},
	refusal: { text: "refusal (reported): the runtime declined to complete this turn", anomaly: true },
};

function TurnMeta({ item }: { item: TranscriptMessage }): ReactElement | null {
	const stopFlag = item.stopReason === null ? undefined : STOP_REASON_FLAGS[item.stopReason];
	if (!item.truncated && stopFlag === undefined) return null;
	return (
		<p className="turn-meta">
			{item.truncated ? (
				<span className="dim">
					{item.partsDropped > 0
						? `cut at the display limit (${item.partsDropped} more ${item.partsDropped === 1 ? "part" : "parts"} not kept)`
						: "cut at the display limit"}
				</span>
			) : null}
			{stopFlag !== undefined ? (
				<span className={stopFlag.anomaly ? "flag flag-anomaly" : "flag"}> {stopFlag.text}</span>
			) : null}
		</p>
	);
}

/** A message's text: a message still being written appears as it grows, not in blocks (display only; see ui/use-reveal.ts). */
function RevealedText({ text, partial }: { text: string; partial: boolean }): ReactElement {
	const shown = useRevealed(text, partial);
	const grow = useContext(GrowContext);
	// biome-ignore lint/correctness/useExhaustiveDependencies: `shown` stands for "the text grew on screen"
	useLayoutEffect(() => {
		if (partial) grow?.();
	}, [shown]);
	return (
		<p className="turn-text" data-partial={partial}>
			{shown}
		</p>
	);
}

/** The assistant message being written, as of the last read: drawn after the conversation, and replaced by the completed message. */
function OpenTurn({
	open,
	readAt,
	mode,
	overrides,
	onSet,
}: {
	open: OpenMessage;
	readAt: string;
	mode: ReasoningMode;
	overrides: ReadonlyMap<string, Disclosure>;
	onSet(key: string, disclosure: Disclosure): void;
}): ReactElement {
	const dropped = open.partsDropped ?? 0;
	const truncated = (open.truncated ?? false) || dropped > 0 || open.parts.some((p) => p.truncated);
	return (
		<li className="turn turn-assistant turn-open" data-testid="turn-open">
			<span className="turn-role">assistant</span>
			<div className="turn-body">
				<Parts
					parts={open.parts}
					owner={{ open: open.id }}
					mode={mode}
					overrides={overrides}
					onSet={onSet}
					partial
				/>
				<p className="turn-meta turn-open-meta">
					{truncated ? (
						<span className="dim" data-testid="turn-open-truncated">
							{dropped > 0
								? `cut at the display limit (${dropped} more ${dropped === 1 ? "part" : "parts"} not kept) · `
								: "cut at the display limit · "}
						</span>
					) : null}
					<span className="dim">
						Being written, as of the read at {readAt} (browser clock). Partial: the completed message replaces it.
					</span>
				</p>
			</div>
		</li>
	);
}

function InterventionCard({
	wb,
	i,
	mutate,
}: {
	wb: Workbench;
	i: WorkbenchIntervention;
	mutate: boolean;
}): ReactElement {
	const harness = wb.state.status?.harness;
	const runtimeName = harnessDisplayName(harness);
	const isCodex = harness === "codex";
	const { name } = operationWordsFor(i.operation, harness);
	const text = wb.sentText[i.proposalId];
	const reached =
		i.state === "sent" || i.state === "accepted" || i.state === "unknown" || i.reason === "runtime-refused";
	const replied = i.state === "accepted" || i.reason === "runtime-refused";
	const expires = new Date(i.expiresAtMs).toLocaleTimeString([], { hour12: false });
	const message = i.operation !== "stop";
	return (
		<li
			className="turn turn-intervention"
			data-testid="intervention-card"
			data-op={i.operation}
			data-state={i.state}
			aria-label={`${name} request`}
		>
			<span className="turn-role">{i.operation}</span>
			<div className="turn-body">
				<p className="intervention-head">
					<strong>{interventionWords(i, harness)}</strong>
					{i.state === "refused" && i.reason !== null && i.reason !== "runtime-refused" ? (
						<span>: {REFUSAL_WORDS[i.reason] ?? i.reason}</span>
					) : null}
				</p>
				{text === undefined ? null : (
					<p className="turn-text">
						{text} <span className="live-tag">· live · private, cleared at session end</span>
					</p>
				)}
				<ol className="chain" aria-label="Steps">
					<li data-done="true">requested</li>
					<li data-done={i.approved} data-by={i.authorizedBy ?? ""}>
						{authorisedStepWords(i.authorizedBy)}
					</li>
					<li data-done={reached}>sent to {runtimeName}</li>
					<li data-done={replied}>
						{i.reason === "runtime-refused"
							? `${runtimeName} refused`
							: isCodex && i.operation === "stop"
								? "Codex acknowledged interrupt"
								: `${runtimeName} replied`}
					</li>
					{message && !isCodex ? (
						<li data-done={i.consumption?.status === "observed"}>consumption observed</li>
					) : null}
					<li data-done={i.runEnded !== null}>
						{isCodex && i.operation === "stop" ? "turn interruption observed" : "run ended"}
					</li>
				</ol>
				{i.state === "awaiting-approval" ? (
					<>
						<p className="small">
							{i.bytes === null ? "no message" : `${i.bytes} bytes`} · digest{" "}
							<span className="mono">{i.digestPrefix}</span> · expires {expires} (browser clock) · single use.
							Type the approval phrase shown in the attached terminal. A local confirmation, not proof of
							identity. This page cannot approve it.
						</p>
						{mutate ? (
							<button
								type="button"
								className="btn small-btn"
								data-testid="withdraw"
								onClick={() => void wb.withdraw(i.proposalId)}
							>
								Withdraw
							</button>
						) : null}
					</>
				) : null}
				{message && !isCodex && i.state === "accepted" ? (
					<div className="small" data-testid="consumption">
						{i.consumption === null ? (
							<p>
								Consumption: <strong>not checked</strong>. Acceptance does not show the message was used. It can
								be checked against the recording proxy&apos;s capture, and is checked when the session closes.
							</p>
						) : i.consumption.status === "observed" ? (
							<p>
								Consumption: <strong>observed</strong> in captured request {i.consumption.exchange}, which
								carried the message one more time than the request before it. That shows the model was sent it;
								it does not show it helped.
							</p>
						) : i.consumption.status === "checking" ? (
							<p>
								Consumption: <strong>checking</strong>.{" "}
								{i.consumption.total === 0
									? "Starting: nothing has been read yet."
									: `Read ${i.consumption.scanned.requests} of ${i.consumption.total} captured requests so far.`}{" "}
								Nothing is established yet.
							</p>
						) : i.consumption.status === "incomplete" ? (
							<p data-testid="consumption-incomplete">
								Consumption: <strong>check incomplete</strong>. {i.consumption.reason}. This does not show the
								message was not used. It can be checked again after{" "}
								{new Date(i.consumption.retryAtMs).toLocaleTimeString([], { hour12: false })} (browser clock).
							</p>
						) : (
							<p>
								Consumption: <strong>not established</strong>. {i.consumption.reason}
							</p>
						)}
						{!mutate || i.consumption?.status === "observed" ? null : (
							<button
								type="button"
								className="btn small-btn"
								data-testid="check-evidence"
								disabled={i.consumption?.status === "checking"}
								onClick={() => void wb.check(i.proposalId)}
							>
								{i.consumption === null ? "Check evidence" : "Check again"}
							</button>
						)}
					</div>
				) : null}
				{i.runEnded === null ? null : (
					<p className="small dim" data-testid="run-ended">
						{isCodex ? "The turn this targeted" : "The run this was made in"}{" "}
						{runEndWordsFor(i.runEnded, harness)}. That is not shown to be caused by this request.
					</p>
				)}
				{i.state === "accepted" && i.operation === "stop" && i.runEnded === null ? (
					<p className="small dim">
						{isCodex
							? "Codex acknowledged turn/interrupt, but turn completion has not been observed yet."
							: "Pi replied, but no end of the run has been seen yet."}
					</p>
				) : null}
				{interventionOpen(i) ? null : !isCodex && (i.state === "accepted" || i.state === "unknown") ? (
					<p className="small dim">The effect and the consequence are recorded when the session closes.</p>
				) : null}
			</div>
		</li>
	);
}

function Transcript({
	wb,
	reasoning,
	mutate,
}: {
	wb: Workbench;
	reasoning: ReasoningView;
	mutate: boolean;
}): ReactElement {
	const { state } = wb;
	const { mode, overrides, set } = reasoning;
	const rows = rowsOf(state.items);
	// Each intervention card sits after the last row it followed in time (the transcript position when it was requested).
	const cards = [...state.interventions].sort((a, b) => a.afterSeq - b.afterSeq);
	const out: ReactElement[] = [];
	let next = 0;
	const flush = (before: number) => {
		while (next < cards.length && cards[next]!.afterSeq < before) {
			out.push(<InterventionCard key={cards[next]!.proposalId} wb={wb} i={cards[next]!} mutate={mutate} />);
			next += 1;
		}
	};
	for (const row of rows) {
		const first = row.kind === "item" ? row.item.seq : (row.items[0]?.seq ?? 0);
		flush(first);
		out.push(
			row.kind === "item" ? (
				<Turn key={row.item.seq} item={row.item} mode={mode} overrides={overrides} onSet={set} />
			) : (
				<li key={row.items[0]!.seq} className="turn turn-tool">
					<span className="turn-role">tools</span>
					<details className="turn-body">
						<summary>
							{row.items.length} tool calls
							{row.items.some((i) => i.status === "failed")
								? ` (${row.items.filter((i) => i.status === "failed").length} error)`
								: ""}
						</summary>
						<ul className="plain">
							{row.items.map((i) => (
								<li key={i.seq} className="mono">
									<ActivityDisclosure item={i} />
								</li>
							))}
						</ul>
					</details>
				</li>
			),
		);
	}
	flush(Number.POSITIVE_INFINITY);
	if (state.open !== null)
		out.push(
			<OpenTurn
				key={`open-${state.open.id}`}
				open={state.open}
				readAt={clock(state.statusAt)}
				mode={mode}
				overrides={overrides}
				onSet={set}
			/>,
		);
	const dropped = state.evicted + state.trimmed;
	const notice = reasoningNotice(state.reasoning, state.items, state.open);
	return (
		<>
			{notice === null ? null : (
				<p className="dim small reasoning-notice" data-testid="reasoning-none">
					{notice}
				</p>
			)}
			{dropped > 0 ? (
				<Note>Earlier items are no longer held here ({dropped} dropped to stay within the limit).</Note>
			) : null}
			{out.length === 0 ? (
				<div className="develop-empty" data-testid="transcript-empty">
					{wb.state.closed ? (
						<>
							<h3>No messages held here</h3>
							<p>{CLOSED_WORDS} Its live text was cleared from this page.</p>
						</>
					) : wb.state.unreachable ? (
						<>
							<h3>No messages held here</h3>
							<p>
								The attached process is not answering. Its live text is cleared from this page when it closes.
							</p>
						</>
					) : (
						<>
							<h3>No messages seen yet</h3>
							<p>
								This conversation shows what the attached process has received since the workbench started.
								Anything said before that, and anything this page is not paired to read, is not available here.
								Pair this page to read the conversation.
							</p>
						</>
					)}
				</div>
			) : (
				<ol className="transcript" aria-label="Conversation" data-testid="transcript">
					{out}
				</ol>
			)}
		</>
	);
}

function CommandCard({ wb, mutate }: { wb: Workbench; mutate: boolean }): ReactElement | null {
	const c = wb.state.command;
	if (c === null) return null;
	const expires = new Date(c.expiresAtMs).toLocaleTimeString([], { hour12: false });
	if (c.attempt !== null) {
		// A prepared attempt's brief, requested as a prompt: its own words and steps (the attempt's authorisation is one of them). The brief
		// is not repeated here: it is the attempt's record, in Task, and the terminal showed it whole for approval.
		const words = requestWords(c);
		const sent = c.state === "accepted" || c.state === "unknown" || c.reason === "runtime-refused";
		return (
			<section
				className="command-card"
				data-testid="command-card"
				data-state={c.state}
				data-attempt={c.attempt.attemptId}
				aria-label="Attempt request status"
			>
				<p>
					<span className="chip-ref">Attempt {shortAttempt(c.attempt.attemptId)}</span>{" "}
					<strong>{words.head}.</strong>
				</p>
				<p className="small">{words.detail}</p>
				<ol className="chain" aria-label="Steps">
					<li data-done="true">requested</li>
					<li data-done={c.approved}>approved in the terminal</li>
					<li data-done={c.attempt.bound}>authorisation recorded</li>
					<li data-done={sent}>recorded as sent</li>
					<li data-done={c.state === "accepted" || c.reason === "runtime-refused"}>Pi replied</li>
				</ol>
				{c.state === "awaiting-approval" ? (
					<>
						<p className="small">
							{c.bytes} bytes · expires {expires} (browser clock) · single use. A local confirmation, not proof
							of identity.
						</p>
						<button
							type="button"
							className="btn small-btn"
							data-testid="discard"
							disabled={!mutate}
							onClick={() => void wb.discard(c.proposalId)}
						>
							Withdraw
						</button>
					</>
				) : null}
				<p className="dim small">
					A later prompt is your own message, not this attempt. A steer or queue sent while its run is open changes
					that run, and so is part of what the run's reading reflects.
				</p>
			</section>
		);
	}
	// ACP v1 answers a prompt only when the turn ends: it is sent, and then answered or refused. Nothing accepts it.
	const replies = wb.state.status?.harness !== "acp";
	const agentRefused = c.reason === "agent-refused";
	return (
		<section className="command-card" data-testid="command-card" data-state={c.state} aria-label="Prompt status">
			<p>
				<strong>{commandWords(c)}</strong>
				{agentRefused && c.errorCode != null ? (
					<span>: {agentRefusalWords(c.errorCode)}.</span>
				) : c.state === "refused" && c.reason !== null ? (
					<span>: {REFUSAL_WORDS[c.reason] ?? c.reason}</span>
				) : null}
				{c.state === "accepted" ? (
					<span> (a reply from the runtime, not a result: follow the run above)</span>
				) : c.state === "sent" ? (
					<span> (ACP has no reply that accepts a prompt: follow the run above)</span>
				) : c.state === "answered" ? (
					<span> (the turn's end, not a result: read the run above)</span>
				) : null}
			</p>
			<ol className="chain" aria-label="Steps">
				<li data-done="true">requested</li>
				<li data-done={c.approved} data-by={c.authorizedBy ?? ""}>
					{authorisedStepWords(c.authorizedBy)}
				</li>
				<li
					data-done={
						replies
							? c.state === "dispatching" || c.state === "accepted" || c.state === "unknown"
							: c.state === "sent" || c.state === "answered" || agentRefused
					}
				>
					sent
				</li>
				{replies ? (
					<li data-done={c.state === "accepted"}>accepted by the runtime</li>
				) : (
					<li data-done={c.state === "answered" || agentRefused}>answered by the agent</li>
				)}
			</ol>
			{c.state === "awaiting-approval" ? (
				<>
					<p className="small">
						{c.bytes} bytes · digest <span className="mono">{c.digestPrefix}</span> · expires {expires} (browser
						clock) · single use. Type the approval phrase shown in the attached terminal. A local confirmation,
						not proof of identity. This page cannot approve it.
					</p>
					<button
						type="button"
						className="btn small-btn"
						data-testid="discard"
						disabled={!mutate}
						onClick={() => void wb.discard(c.proposalId)}
					>
						Withdraw
					</button>
				</>
			) : null}
		</section>
	);
}

/**
 * The selected task's next decision, beside the conversation in every view: read from the broker's one request (which names its attempt)
 * and the attempts' records, never inferred from the conversation. A line, not a control: the request and its withdrawal are in Task and
 * in the conversation's card, and approval is the terminal's.
 */
function NextStepStrip({
	wb,
	workspace,
	view,
	onTask,
}: {
	wb: Workbench;
	workspace: WorkspaceApi;
	view: string;
	onTask(): void;
}): ReactElement | null {
	const step = nextStep(workspace.attempts.view, wb.state.command);
	if (step === null) return null;
	return (
		<div className="next-step" data-testid="next-step" data-kind={step.kind} aria-live="polite">
			<span className="chip-ref">Attempt {shortAttempt(step.attemptId)}</span>{" "}
			<span className="small">{step.text}</span>
			{workspace.attempts.current ? null : <span className="dim small"> (attempts as last read)</span>}
			{view === "task" ? null : (
				<button type="button" className="btn quiet small-btn" data-testid="next-step-task" onClick={onTask}>
					Open in Task
				</button>
			)}
		</div>
	);
}

/** The pairing form. `hint` says what pairing lets this page do on this kind of host. */
export function Pairing({ wb, hint }: { wb: Workbench; hint?: string }): ReactElement {
	const [code, setCode] = useState("");
	const id = useId();
	return (
		<form
			className="composer pairing"
			aria-label="Pair this page"
			onSubmit={(event: FormEvent) => {
				event.preventDefault();
				const entered = code.trim();
				setCode("");
				if (entered !== "") void wb.pair(entered);
			}}
		>
			<label htmlFor={id}>Pairing code</label>
			<p className="dim small" id={`${id}-hint`}>
				{hint ??
					"This page can read and ask. To let it, type the code shown in the terminal that started the workbench (type `pair` there for a new one). Pairing does not approve anything."}
			</p>
			<div className="composer-row">
				<input
					id={id}
					className="search"
					autoComplete="off"
					spellCheck={false}
					aria-describedby={`${id}-hint`}
					value={code}
					onChange={(e) => setCode(e.currentTarget.value)}
					data-testid="pair-code"
				/>
				<button type="submit" className="btn" data-testid="pair-submit" disabled={code.trim() === ""}>
					Pair
				</button>
			</div>
		</form>
	);
}

const MODES = [
	{ id: "prompt", label: "Prompt", gist: "new run" },
	{ id: "steer", label: "Steer", gist: "change the open run" },
	{ id: "queue", label: "Queue", gist: "after the run's work" },
] as const;
const MODE_HINT: Readonly<Record<(typeof MODES)[number]["id"], string>> = {
	prompt:
		"Sends a NEW prompt: it starts a run and is not an intervention. It is only requested here; you approve it in the attached terminal, and it may use the model and cost money. Ctrl+Enter requests it.",
	steer: `${OPERATION_WORDS.steer.delivery} It is only requested here; you approve it in the attached terminal, and it may use the model and cost money. Its text is also kept in this store's interventions folder (as endo steer does), outside the event log, even if you decline it. Ctrl+Enter requests it.`,
	queue: `${OPERATION_WORDS.queue.delivery} It is only requested here; you approve it in the attached terminal, and it may use the model and cost money. Its text is also kept in this store's interventions folder (as endo steer does), outside the event log, even if you decline it. Ctrl+Enter requests it.`,
};

/** The same delivery, said for a request this page's session authority covers: nobody is asked, and it is recorded as such. */
const COVERED_HINT: Readonly<Record<(typeof MODES)[number]["id"], string>> = {
	prompt:
		"Sends a NEW prompt: it starts a run and is not an intervention. This page holds session authority, so it is sent at once, without a terminal approval, and recorded as authorised by the session authority. It may use the model and cost money. Ctrl+Enter sends it.",
	steer: `${OPERATION_WORDS.steer.delivery} This page holds session authority, so it is sent at once, without a terminal approval, and recorded as authorised by the session authority. It may use the model and cost money. Its text is also kept in this store's interventions folder (as endo steer does), outside the event log. Ctrl+Enter sends it.`,
	queue: `${OPERATION_WORDS.queue.delivery} This page holds session authority, so it is sent at once, without a terminal approval, and recorded as authorised by the session authority. It may use the model and cost money. Its text is also kept in this store's interventions folder (as endo steer does), outside the event log. Ctrl+Enter sends it.`,
};

/**
 * The launch's mode and this page's standing, above the input: which mode was asked for and which is in effect, why a requested mode is
 * not, whether session authority is on, what it permits, where and until when. It displays what the broker said. It asks for nothing:
 * the only control here REDUCES what this page may do, and a new grant is a code from the terminal, typed below like any pairing code.
 */
function formatTokenCount(n: number | null | undefined): string {
	return n === null || n === undefined ? "unavailable" : n.toLocaleString("en-US");
}

function UsageFacts({ usage, testId }: { usage: CodexUsageSummary | null; testId: string }): ReactElement {
	if (usage === null) {
		return (
			<p className="dim small" data-testid={testId}>
				Unavailable (not reported).
			</p>
		);
	}
	return (
		<dl className="facts" data-testid={testId}>
			<div className="fact">
				<dt>input</dt>
				<dd className="mono">{formatTokenCount(usage.inputTokens)}</dd>
			</div>
			<div className="fact">
				<dt>cached input</dt>
				<dd className="mono">{formatTokenCount(usage.cachedInputTokens)}</dd>
			</div>
			<div className="fact">
				<dt>output</dt>
				<dd className="mono">{formatTokenCount(usage.outputTokens)}</dd>
			</div>
			<div className="fact">
				<dt>cache-write input</dt>
				<dd className="mono">{formatTokenCount(usage.cacheWriteTokens)}</dd>
			</div>
			<div className="fact">
				<dt>reasoning output</dt>
				<dd className="mono">{formatTokenCount(usage.reasoningTokens)}</dd>
			</div>
			<div className="fact">
				<dt>total</dt>
				<dd className="mono">{formatTokenCount(usage.totalTokens)}</dd>
			</div>
			<div className="fact">
				<dt>cost</dt>
				<dd className="mono">{usage.costUsd === null ? "unavailable (not reported)" : `${usage.costUsd} USD`}</dd>
			</div>
		</dl>
	);
}

function InfoFact({ name, value }: { name: string; value: ReactNode }): ReactElement {
	return (
		<div className="fact">
			<dt>{name}</dt>
			<dd className="mono">{value ?? "unavailable"}</dd>
		</div>
	);
}

function reportTime(at: number | null): string {
	return at === null ? "source time unavailable" : `${new Date(at).toISOString()} (broker clock)`;
}

function SessionInformation({ wb, available }: { wb: Workbench; available: boolean }): ReactElement {
	const information = presentPairedSessionInformation(wb.state, available);
	if (information.standing !== "live")
		return (
			<details className="more block" data-testid="session-information" data-standing={information.standing}>
				<summary>Session Information</summary>
				<p className="dim small">
					{information.standing === "unavailable" ? "Unavailable. " : ""}
					{information.reason}
				</p>
			</details>
		);
	const { configuration: c, resources: t, authority: a } = information;
	const native = c.native;
	return (
		<details
			className="more block"
			data-testid="session-information"
			data-standing="live"
			data-attachment={information.attachment}
		>
			<summary>Session Information</summary>
			<p className="dim small">
				Live broker view of {information.attachment}. Last status read:{" "}
				{information.statusAt === null ? "unavailable" : `${clock(information.statusAt)} (browser clock)`}.
			</p>
			<h4>Configuration</h4>
			<p className="dim small">Runtime-reported settings are not authority or verified inference placement.</p>
			<dl className="facts">
				<InfoFact name="harness" value={harnessDisplayName(c.harness)} />
				<InfoFact
					name="runtime"
					value={c.runtimeName ?? (c.harness === "acp" ? null : harnessDisplayName(c.harness))}
				/>
				<InfoFact name="runtime version" value={c.runtimeVersion} />
				<InfoFact
					name={c.modelKind === "native-alias" ? "native model alias" : "reported model identifier"}
					value={c.model}
				/>
				<InfoFact name="model display name" value={c.displayName} />
				<InfoFact name="native effort" value={c.effort} />
				<InfoFact name="observed effort choices" value={c.effortChoices?.join(", ") || null} />
				<InfoFact name="legacy native mode" value={c.legacyMode} />
				<InfoFact name="native config mode" value={c.configMode === null ? null : String(c.configMode)} />
			</dl>
			{c.model !== null ? <p className="dim small">Model sample: {reportTime(c.modelAtMs)}.</p> : null}
			{c.effort !== null ? <p className="dim small">Effort sample: {reportTime(c.effortAtMs)}.</p> : null}
			<h4>Native configuration</h4>
			{native === null ? (
				<p className="dim small">Unavailable.</p>
			) : (
				<>
					<p className="dim small">
						{native.validity === "current" ? "Runtime-reported" : "Last known (latest report rejected)"} ·{" "}
						{native.coverage === "complete" ? "complete snapshot" : "bounded, partial summary"} · {native.source}{" "}
						· {reportTime(native.observedAtMs)}
					</p>
					{native.optionCount === 0 ? (
						<p className="dim small">The runtime reported no configuration options.</p>
					) : (
						<details className="more">
							<summary>
								Native options shown ({native.options.length}/{native.optionCount})
							</summary>
							<dl className="facts">
								{native.options.map((option, index) => (
									<InfoFact
										key={`${option.id}:${index}`}
										name={option.id}
										value={option.currentValue === null ? null : String(option.currentValue)}
									/>
								))}
							</dl>
						</details>
					)}
				</>
			)}
			<h4>Usage and lifecycle</h4>
			<dl className="facts" data-testid={t.context.used === null ? undefined : "acp-context-usage"}>
				<InfoFact name="lifecycle" value={t.run === "unknown" ? null : t.run} />
				<InfoFact name="context occupancy (tokens)" value={formatTokenCount(t.context.used)} />
				<InfoFact name="context capacity (tokens)" value={formatTokenCount(t.context.capacity)} />
				<InfoFact
					name="context utilization (derived)"
					value={
						t.context.utilization === null
							? null
							: `${(100 * t.context.utilization).toLocaleString("en-US", { maximumFractionDigits: 1 })}%`
					}
				/>
				<InfoFact
					name="native cumulative session cost"
					value={t.cumulativeCost === null ? null : `${t.cumulativeCost.amount} ${t.cumulativeCost.currency}`}
				/>
				<InfoFact name="pending broker decisions" value={t.brokerPending} />
				<InfoFact name="pending native decisions" value={t.nativePending} />
			</dl>
			{t.context.source !== null ? (
				<p className="dim small">
					Context: {t.context.source} · {reportTime(t.context.atMs)}.
				</p>
			) : null}
			<div data-testid={c.harness === "codex" ? "context-codex-usage" : undefined}>
				<h4>Cumulative thread token usage</h4>
				<UsageFacts usage={t.cumulative} testId="codex-usage" />
				{t.cumulative !== null ? (
					<p className="dim small">Reported by Codex · {reportTime(t.cumulativeAtMs)}.</p>
				) : null}
				<h4>Last-turn token usage</h4>
				<UsageFacts usage={t.lastTurn} testId="codex-last-usage" />
				{t.lastTurn !== null ? (
					<p className="dim small">Last reported by Codex · {reportTime(t.lastTurnAtMs)}.</p>
				) : null}
				{c.harness === "pi" ? (
					<>
						<h4>Last assistant message usage</h4>
						<UsageFacts usage={t.lastMessage?.usage ?? null} testId="pi-message-usage" />
						{t.lastMessage !== null ? (
							<p className="dim small">Reported by Pi · {reportTime(t.lastMessage.reportedAtMs)}.</p>
						) : null}
					</>
				) : null}
			</div>
			<h4>Authority</h4>
			<dl className="facts">
				<InfoFact name="Endophasia mode" value={MODE_WORDS[a.mode]} />
				<InfoFact
					name="session grant standing"
					value={
						a.grant === null
							? null
							: a.grant.holder
								? "held by this page"
								: a.grant.state === "active"
									? "held by another page"
									: "not held"
					}
				/>
				<InfoFact name="native permission policy" value={a.nativePermissionPolicy} />
				<InfoFact
					name="prompt capability admitted"
					value={a.promptAdmitted === null ? null : a.promptAdmitted ? "yes" : "no"}
				/>
				<InfoFact
					name="native session methods advertised"
					value={
						a.nativeAdvertised === null
							? null
							: Object.entries(a.nativeAdvertised)
									.filter(([, advertised]) => advertised)
									.map(([method]) => method)
									.join(", ") || "none"
					}
				/>
				<InfoFact
					name="broker controls offered"
					value={
						Object.entries(a.brokerOffers)
							.filter(([, offer]) => offer.offered)
							.map(([op]) => op)
							.join(", ") || "none"
					}
				/>
			</dl>
			<p className="dim small">Offers do not transfer control. Native permission decisions stay in the terminal.</p>
		</details>
	);
}

/**
 * What governs the next request and what bounds the agent, in the broker's own words, from `GET authority`.
 *
 * The two are independent and are drawn independently: `mode` is the authority to SEND (Everyday when a standing session authority
 * covers it; otherwise Strict, and the reason says why), and `protection` is what bounds the agent's effects, which is a profile the
 * operator asked for plus the state the attached process observed. A profile is never called enforced unless it was observed enforced.
 */
function AuthorityStrip({ wb }: { wb: Workbench }): ReactElement | null {
	const { status, grant, authority } = wb.state;
	if (status === null || status.connection !== "connected") return null;
	const isCodex = status.harness === "codex";
	const codex = status.codex;
	const isAcp = status.harness === "acp";
	const acp = status.acp;
	// The authority's own route is the only place the mode in effect and the standing authority are readable; an older broker that does
	// not serve it leaves the panel with what `status` honestly says, and says so.
	const view = authority;
	if (view === null) {
		return (
			<section
				className="authority"
				data-testid="authority"
				data-requested={status.mode.requested}
				data-effective={status.mode.effective}
				data-control="off"
				aria-label="Mode and session authority"
			>
				<p className="authority-line">
					<span className="chip-ref" data-testid="authority-mode">
						Mode: {MODE_WORDS[status.mode.effective]}
					</span>{" "}
					<span data-testid="authority-control">
						Every prompt, steer, queue and stop is approved in the attached terminal.
					</span>
				</p>
			</section>
		);
	}
	const { mode, protection } = view;
	const a = view.authority;
	const until = a.endsAtMs === null ? "" : new Date(a.endsAtMs).toLocaleTimeString([], { hour12: false });
	const held = a.state === "active" && a.holder && grant !== null;
	const fallback = mode.effective !== mode.requested;
	// No configured budget is said as exactly that: an authority with no end and no send count is not drawn as a countdown.
	const budget =
		a.endsAtMs === null && a.sendsLeft === null
			? "no configured budget"
			: `${a.endsAtMs === null ? "no time limit" : `until ${until} (browser clock)`}${a.sendsLeft === null ? "" : ` · ${a.sendsLeft} sends left`}`;
	const operations = wb.scoped
		? a.operations.filter((operation) => operation !== "steer" && operation !== "queue")
		: a.operations;
	const scope = held ? (
		<p className="dim small" data-testid="authority-scope">
			In <span className="mono">{a.workspaceRoot}</span>, for this session only, established by{" "}
			{a.basis === null ? "the operator" : a.basis.replace(/-/g, " ")}. Covered requests are sent without asking in
			the terminal and are recorded as authorised by the session authority, never as a typed approval. It cannot be
			renewed or widened from this page; a reload keeps it for this browser, and pairing another browser ends it.
			Sending an attempt is still approved in the terminal.
		</p>
	) : null;
	return (
		<section
			className="authority"
			data-testid="authority"
			data-requested={mode.requested}
			data-effective={mode.effective}
			data-control={held ? "held" : a.state === "active" ? "other" : "off"}
			data-protection={protection.state}
			data-profile={protection.profile}
			aria-label="Mode and session authority"
		>
			<p className="authority-line">
				<span className="chip-ref" data-testid="authority-mode">
					Mode: {MODE_WORDS[mode.effective]}
				</span>{" "}
				{isCodex && codex !== undefined ? (
					<span className="dim small" data-testid="codex-policy-strip">
						Codex{codex.model ? ` · ${codex.model}` : ""}
						{codex.reasoningEffort ? ` · effort ${codex.reasoningEffort}` : ""}
						{codex.sandbox ? ` · sandbox ${codex.sandbox}` : ""}
						{codex.approvalPolicy ? ` · policy ${codex.approvalPolicy}` : ""}
						{" · "}
					</span>
				) : null}
				{isAcp && acp !== undefined ? (
					<span className="dim small" data-testid="acp-policy-strip">
						ACP{acp.protocolVersion !== null ? ` v${acp.protocolVersion}` : ""}
						{(acp.agentTitle ?? acp.agentName) ? ` · ${acp.agentTitle ?? acp.agentName}` : ""}
						{acp.model ? ` · ${acp.model}` : ""}
						{acp.currentModeId ? ` · native mode ${acp.currentModeId}` : ""}
						{" · "}
					</span>
				) : null}
				{held ? (
					<strong data-testid="authority-control">
						Session authority on · {operations.join(", ")} · {budget}
					</strong>
				) : (
					<span data-testid="authority-control">
						{a.state === "active"
							? "A different page holds session authority. Sends from this page require terminal approval."
							: mode.requested === "strict" && a.ended === null
								? "Sends require approval in the attached terminal."
								: `Session authority off${a.ended === null ? "" : ` (it ended: ${CONTROL_END_WORDS[a.ended] ?? a.ended})`}. Every request waits for the terminal.`}
					</span>
				)}{" "}
				{isCodex ? (
					<span className="dim small">· Native Codex approvals are always one-time and terminal-only.</span>
				) : null}
				{isAcp ? (
					<span className="dim small">
						· Idle-only prompts; native ACP permissions are always one-time and terminal-only.
					</span>
				) : null}
				{/* Said on the line only when it is a warning: an enforced boundary is the expected case, and its mechanism is in the
				    disclosure beside the limitations. An unenforced one is what the operator must know before trusting a covered send. */}
				{protection.state === "enforced" ? null : (
					<span
						className="dim authority-protection"
						data-testid="authority-protection"
						title={protection.limitations.join(" ")}
					>
						{"· "}
						{protection.profile === "none" ? "" : `${PROFILE_WORDS[protection.profile]} · `}
						{protectionWords(view)}
					</span>
				)}
				{held ? (
					<button
						type="button"
						className="btn quiet small-btn"
						data-testid="authority-relinquish"
						onClick={() => void wb.relinquish()}
					>
						Give up session authority
					</button>
				) : null}
			</p>
			{wb.scoped && scope !== null ? (
				<details className="dim small">
					<summary>Session authority details</summary>
					{scope}
				</details>
			) : (
				scope
			)}
			{fallback ? (
				<p className="small" data-testid="authority-unavailable">
					{MODE_WORDS[mode.requested]} was requested and is not in effect: {mode.reason ?? "no reason was given"}
				</p>
			) : null}
			{/* What the process observed about the boundary, shown where it is a warning. An unobserved boundary is said on the line; its
			    limitations stay behind this disclosure, one line, and only where there is something wrong to read. */}
			{held && protection.state !== "enforced" && protection.limitations.length > 0 ? (
				<details className="dim small" data-testid="authority-limitations">
					<summary>What the attached process observed about what bounds the agent</summary>
					<ul>
						{protection.limitations.map((line) => (
							<li key={line}>{line}</li>
						))}
					</ul>
				</details>
			) : null}
			{mode.requested === "everyday" && !held && grant !== null ? (
				<Pairing
					wb={wb}
					hint="For session authority, type `control` in the attached terminal. It says whether authority is available and what the code covers. Entering a code here pairs this page again."
				/>
			) : null}
		</section>
	);
}

function Composer({ wb, recipient }: { wb: Workbench; recipient?: string }): ReactElement {
	const { draft, setDraft, mode, setMode } = wb;
	const [sending, setSending] = useState(false);
	const field = useRef<HTMLTextAreaElement>(null);
	const id = useId();
	const offerFor = (operation: typeof mode) => {
		const offer = wb.state.status?.offers[operation] ?? { offered: false, reason: "Not read yet." };
		if (!wb.scoped || !offer.offered) return offer;
		if (operation === "prompt" && wb.state.promptGeneration === null)
			return { offered: false, reason: "No current idle target. Read this session before requesting a prompt." };
		if (operation !== "prompt" && wb.state.runPin === null)
			return {
				offered: false,
				reason: "No observed active run. Read this session before requesting an intervention.",
			};
		return offer;
	};
	const offer = offerFor(mode);
	const promptOpen = mode === "prompt" && commandOpen(wb.state.command);
	// The terminal's own command is not a message: from here it would reach the agent as chat (REVIEW-PILOT-001, run 1).
	const asCommand = terminalCommandIn(draft);
	const canStage = mode === "prompt" && asCommand === null && wb.supervisor.canStage;
	const ok = offer.offered && !sending && !promptOpen && asCommand === null && draft.trim() !== "";
	const label = MODES.find((m) => m.id === mode)!.label;
	// Words only: whether a request is authorised by the grant is the broker's decision when it arrives.
	const isCodex = wb.state.status?.harness === "codex";
	const isAcp = wb.state.status?.harness === "acp";
	const covered = controlCovers(wb.state.authority, mode);
	const hint = covered
		? COVERED_HINT[mode]
		: isAcp && (mode === "steer" || mode === "queue")
			? operationWordsFor(mode, "acp").delivery
			: isCodex && mode === "steer"
				? `${operationWordsFor("steer", "codex").delivery} Requested here; approved in the attached terminal. Ctrl+Enter requests it.`
				: isCodex && mode === "queue"
					? operationWordsFor("queue", "codex").delivery
					: MODE_HINT[mode];
	const send = async () => {
		if (!ok) return;
		setSending(true);
		const sent = draft;
		const reply = mode === "prompt" ? await wb.propose(sent) : await wb.intervene(mode, sent);
		setSending(false);
		// Only what was requested is cleared: edits made while the request was pending stay.
		if (reply.kind === "command" || reply.kind === "intervention") setDraft((now) => (now === sent ? "" : now));
		field.current?.focus();
	};
	return (
		<form
			className="composer"
			aria-label={recipient === undefined ? "Message to agent" : `Message to ${recipient}`}
			data-mode={mode}
			onSubmit={(event) => {
				event.preventDefault();
				void send();
			}}
		>
			<label htmlFor={id} className="sr-only">
				{label}
			</label>
			<textarea
				id={id}
				ref={field}
				rows={2}
				value={draft}
				aria-describedby={`${id}-hint`}
				data-testid="composer"
				placeholder={
					offer.offered
						? mode === "prompt"
							? "A new prompt for the agent"
							: mode === "steer"
								? "A steering message for the run that is open"
								: "A follow-up for when the run's work is done"
						: "You can draft here; why it cannot be requested now is below."
				}
				onChange={(e) => setDraft(e.currentTarget.value)}
				onKeyDown={(event: KeyboardEvent<HTMLTextAreaElement>) => {
					// Ctrl/Cmd+Enter sends; Enter is a newline; nothing sends while an input method is composing.
					if (event.key === "Enter" && (event.ctrlKey || event.metaKey) && !event.nativeEvent.isComposing) {
						event.preventDefault();
						void send();
					}
				}}
			/>
			{asCommand === null ? null : (
				<p className="small composer-command" role="alert" data-testid="composer-command">
					{terminalCommandWords(asCommand)}
				</p>
			)}
			{/* One row under the field: what to send it as, what that does and who approves it, and the button. The hint is two lines
			    here and whole while the composer has focus; it is also the field's description. */}
			<div className="composer-bar">
				<fieldset className="modes">
					<legend className="sr-only">Send as</legend>
					{MODES.map((m) => (
						<label
							key={m.id}
							className="mode"
							data-mode={m.id}
							data-selected={mode === m.id}
							data-offered={offerFor(m.id).offered ? "yes" : "no"}
							title={m.gist}
						>
							<input
								type="radio"
								name={`${id}-mode`}
								value={m.id}
								checked={mode === m.id}
								onChange={() => setMode(m.id)}
								data-testid={`mode-${m.id}`}
							/>
							<span className="mode-name">{m.label}</span> <span className="dim">· {m.gist}</span>
						</label>
					))}
				</fieldset>
				<p
					className="dim small composer-hint"
					id={`${id}-hint`}
					data-testid="composer-hint"
					title={offer.offered ? hint : (offer.reason ?? "")}
				>
					{recipient === undefined ? null : <strong data-testid="composer-recipient">To {recipient} · </strong>}
					{offer.offered ? hint : (offer.reason ?? "")}
				</p>
				{draft.trim() === "" ? null : (
					<button
						type="button"
						className="btn quiet"
						data-testid="stage"
						disabled={!canStage}
						title="Hold this prompt in the window so it can be read whole and released later. Holding it asks the agent for nothing."
						onClick={() => {
							if (!canStage || !wb.supervisor.stage(wb.state.status?.attachment ?? "", draft)) return;
							setDraft("");
							field.current?.focus();
						}}
					>
						Hold
					</button>
				)}
				<button
					type="submit"
					className="btn"
					data-testid="send"
					data-covered={covered ? "yes" : "no"}
					disabled={!ok}
				>
					{covered ? "Send" : "Request"} {mode}
				</button>
			</div>
		</form>
	);
}

/**
 * STOP: in the run strip, because it is a control on the run, not a message.
 *
 * One bound operator act: `interrupt/request` names the run this page saw (`targetTurnId`), so a finished run can never stop its
 * successor. The four outcomes are the runtime's own words and are never rounded up: `accepted` is "stop requested", and only
 * `confirmed-interrupted` — the run observed to end as aborted — is "interrupted".
 */
function StopControl({ wb, recipient }: { wb: Workbench; recipient?: string }): ReactElement | null {
	const { status, grant, authority, interrupt, interruptTarget } = wb.state;
	const harness = status?.harness;
	const stopWords = operationWordsFor("stop", harness);
	const covered = controlCovers(authority, "stop");
	if (status === null || status.connection !== "connected") return null;
	const view = interrupt.view;
	if (interrupt.pending || view !== null) {
		const state = interrupt.pending ? "requesting" : (view?.state ?? "requesting");
		return (
			<span className="stop-control" data-testid="stop-status" data-state={state}>
				<strong>{interruptWords(wb.state.interrupt)}</strong>
				{state === "requesting" ? null : (
					<button
						type="button"
						className="btn quiet small-btn"
						data-testid="stop-dismiss"
						onClick={() => wb.dismissInterrupt()}
					>
						Dismiss
					</button>
				)}
			</span>
		);
	}
	if (status.run !== "active") return null;
	const offer = status.offers.stop;
	const usable = offer.offered && grant !== null && covered && interruptTarget !== null;
	const reason = (() => {
		if (grant === null) return "Pair this page to request a stop.";
		if (!offer.offered) return offer.reason ?? "";
		if (!covered)
			return "This page holds no session authority that covers interruption, so nothing was sent. Interrupt the run on the attached terminal.";
		if (interruptTarget === null) return "No exact active run has been read. Refresh before requesting a stop.";
		return `${stopWords.delivery} This page holds the session authority and requests interruption only for the named run, without a terminal approval.`;
	})();
	return (
		<span className="stop-control">
			<button
				type="button"
				className="btn small-btn"
				data-testid="stop"
				data-turn={interruptTarget}
				title={interruptTarget === null ? undefined : `Request interruption of ${interruptTarget}.`}
				disabled={!usable}
				aria-describedby="stop-reason"
				onClick={() => {
					if (interruptTarget !== null) void wb.interrupt(interruptTarget);
				}}
			>
				{covered ? "Stop" : "Request stop"}
				{recipient === undefined ? "" : ` ${recipient}`}
			</button>
			{/* The clause beside the button, and the whole sentence as the control's description: a disabled control is not a wall of text. */}
			<span className="dim small stop-short" data-offered={grant !== null && offer.offered}>
				{grant === null
					? "pair this page to request a stop"
					: !offer.offered
						? harness === "pi"
							? "use the attached terminal"
							: "not offered now"
						: !covered
							? "use the attached terminal"
							: interruptTarget === null
								? "waiting for the exact active run"
								: "no terminal approval required"}
			</span>
			<span
				className="dim small sr-only"
				id="stop-reason"
				data-testid="stop-reason"
				data-offered={grant !== null && offer.offered}
				title={reason}
			>
				{reason}
			</span>
		</span>
	);
}

/** An interruption's own outcome, in words that never say "stopped" before the run was seen to end. */
function interruptWords(interrupt: { view: WorkbenchInterrupt | null; pending: boolean }): string {
	if (interrupt.pending) return "Stop requested · waiting for the runtime's answer";
	const view = interrupt.view;
	if (view === null) return "Stop requested";
	if (view.state === "pending") return "Stop requested · waiting for acknowledgement";
	if (view.state === "accepted" && view.runEnded === "completed")
		return "Stop acknowledged · the run completed normally";
	if (view.state === "accepted") return "Stop requested · the runtime accepted it · not yet confirmed interrupted";
	if (view.state === "confirmed-interrupted")
		return `Interrupted · the run was observed to end as ${view.runEnded ?? "aborted"}`;
	if (view.state === "unknown" && view.reason === "target-unavailable")
		return "Stop not sent · the exact run could not be established";
	if (view.state === "unknown")
		return view.reason === "no-run"
			? "Nothing to interrupt · no run was open when the request was read"
			: "Stop outcome unknown · no conclusive reply was received";
	return `Stop refused · ${STOP_REFUSAL_WORDS[view.reason ?? ""] ?? view.reason ?? "the runtime refused it"}`;
}

const STOP_REFUSAL_WORDS: Readonly<Record<string, string>> = {
	"no-run": "no run was open",
	"needs-terminal": "the runtime left it to the attached terminal",
	"authorization-required": "this policy requires the interruption on the attached terminal",
	"stale-turn": "that run is no longer the one open",
	"run-gone": "the run ended before the request arrived",
	"not-authorized": "the request was not authorised",
	"superseded-by-stop": "another stop already covered this run",
	"supersedes-pending": "it cancelled a request that was waiting",
};

/**
 * The scrolling part of the conversation: it follows the newest item while the reader is at the bottom, and when the reader has scrolled
 * up it leaves them where they are and says there is something below. The scroll position survives a switch to the Changes view and back.
 * The message being written (`tail`) is followed the same way, but its growth is not announced as new items. Opening or folding a trace
 * re-judges whether the reader is at the bottom, so a long trace opened there is read from its top, not scrolled past on the next read.
 */
function LiveScroll({
	signature,
	tail,
	visible,
	children,
}: {
	signature: string;
	tail: string;
	visible: boolean;
	children: ReactNode;
}): ReactElement {
	const box = useRef<HTMLDivElement>(null);
	const stick = useRef(true);
	const saved = useRef(0);
	const [below, setBelow] = useState(false);
	// Whether the conversation is the view shown now: a hidden scroller has no geometry, and judging it would lose the reader's place
	// (a preference changed while changes are read redraws every trace).
	const shown = useRef(visible);
	shown.current = visible;
	const judge = useCallback(() => {
		const el = box.current;
		if (el === null || !shown.current) return;
		stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
		saved.current = el.scrollTop;
		if (stick.current) setBelow(false);
	}, []);
	const onScroll = () => judge();
	// biome-ignore lint/correctness/useExhaustiveDependencies: `signature` stands for "the conversation changed"
	useLayoutEffect(() => {
		const el = box.current;
		if (el === null || !visible) return;
		if (stick.current) el.scrollTop = el.scrollHeight;
		else {
			el.scrollTop = saved.current;
			setBelow(true);
		}
	}, [signature, visible]);
	// Follow growth of the message being written: at the bottom if the reader was there, else their place kept. On each new block, and on
	// each frame of its reveal (GrowContext), since the reveal grows the text after the block arrived (Codex, #145).
	const grow = useCallback(() => {
		const el = box.current;
		if (el === null || !shown.current) return;
		if (stick.current) el.scrollTop = el.scrollHeight;
		else el.scrollTop = saved.current;
	}, []);
	// biome-ignore lint/correctness/useExhaustiveDependencies: `tail` stands for "the message being written grew"
	useLayoutEffect(() => {
		grow();
	}, [tail]);
	return (
		<ReflowContext.Provider value={judge}>
			<GrowContext.Provider value={grow}>
				<div className="live-scroll" ref={box} onScroll={onScroll}>
					{children}
					{below ? (
						<button
							type="button"
							className="btn small-btn new-below"
							data-testid="new-below"
							onClick={() => {
								const el = box.current;
								if (el !== null) el.scrollTop = el.scrollHeight;
								stick.current = true;
								setBelow(false);
							}}
						>
							New items below ↓
						</button>
					) : null}
				</div>
			</GrowContext.Provider>
		</ReflowContext.Provider>
	);
}

const VIEWS = [
	{ id: "conversation", label: "Conversation" },
	{ id: "changes", label: "Changes" },
	{ id: "task", label: "Task" },
] as const;

export function LiveConversation({
	wb,
	project,
	workspace,
	reasoning,
	leading,
	trailing,
	arrival,
	beacon,
	review,
	controls,
}: {
	wb: Workbench;
	project: ProjectApi;
	/** The operator's project and tasks: metadata beside the conversation, never part of it, and never a way to send anything. */
	workspace: WorkspaceApi;
	/** How model-provided reasoning is shown: the operator's choice and the traces opened or folded by hand. Memory only. */
	reasoning: ReasoningView;
	/** Shown at the start of the header: the sessions toggle at the widths where the list is a drawer. */
	leading?: ReactElement;
	/** Shown at the end of the header's tools: the control that hides or shows the context column, where there is one. */
	trailing?: ReactElement;
	/** Field appearance: shown in place of the empty conversation (the ledger). */
	arrival?: ReactNode;
	/** Field appearance: a line under the run strip while something waits for the terminal. Text only, never a control. */
	beacon?: ReactNode;
	/** What is waiting on you, above the conversation: folded to one line until it is opened. */
	review?: ReactNode;
	controls?: { wb: Workbench; name: string } | null;
}): ReactElement {
	const { state } = wb;
	const operation = controls === undefined ? wb : (controls?.wb ?? null);
	const recipient = controls?.name;
	const words = runStripWords(state.status, state.unreachable, state.closed);
	const connection = connectionOf(state);
	const paired = state.grant !== null;
	const connected = connection === "connected";
	const view = controls === undefined ? project.state.view : "conversation";
	const changesOffered = controls === undefined && project.state.availability !== "absent";
	const narrow = useNarrow();
	const empty =
		state.items.length === 0 && state.interventions.length === 0 && state.command === null && state.open === null;
	const tail = state.open === null ? "" : `${state.open.id}:${state.open.parts.map((p) => p.text.length).join(",")}`;
	const signature = `${state.items.at(-1)?.seq ?? 0}:${state.interventions.map((i) => `${i.proposalId}${i.state}${i.consumption?.status ?? ""}`).join()}:${state.command?.state ?? ""}`;
	// Something arrived in the conversation while the operator was reading changes: the tab says so (an agent's question must not go unseen).
	const seen = useRef(signature);
	if (view === "conversation") seen.current = signature;
	const unseen = view !== "conversation" && signature !== seen.current;
	const offered =
		controls === undefined
			? VIEWS.filter((v) => v.id !== "changes" || changesOffered)
			: VIEWS.filter((v) => v.id === "conversation");
	// Left and right arrows move between the views, as on any tab list; the view is the operator's choice and is never switched for them.
	const tabKeys = (event: KeyboardEvent<HTMLDivElement>) => {
		if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
		event.preventDefault();
		const at = offered.findIndex((v) => v.id === view);
		const next =
			event.key === "Home"
				? 0
				: event.key === "End"
					? offered.length - 1
					: Math.max(0, Math.min(offered.length - 1, at + (event.key === "ArrowRight" ? 1 : -1)));
		const to = offered[next]?.id ?? "conversation";
		project.setView(to);
		document.getElementById(`develop-tab-${to}`)?.focus();
	};
	return (
		<PanelBoundary resetKey={state.status?.launchId ?? "none"}>
			<section
				className="panel develop-activity develop-live"
				id="develop-live"
				aria-label="Live session"
				data-view={view}
			>
				<header className="panel-head live-head">
					{leading}
					<div className="view-tabs" role="tablist" aria-label="Conversation or changes" onKeyDown={tabKeys}>
						{offered.map((v) => (
							<button
								key={v.id}
								type="button"
								role="tab"
								id={`develop-tab-${v.id}`}
								className="view-tab"
								data-testid={`tab-${v.id}`}
								aria-selected={view === v.id}
								aria-controls={`develop-view-${v.id}`}
								tabIndex={view === v.id ? 0 : -1}
								onClick={() => project.setView(v.id)}
							>
								{v.label}
								{v.id === "conversation" && unseen ? (
									<span className="view-count" data-testid="conversation-new">
										{" "}
										· new
									</span>
								) : null}
							</button>
						))}
					</div>
					<div className="panel-tools">
						<ReasoningPreference view={reasoning} relay={state.reasoning} />
						<label
							className="check"
							title="Reads the broker's memory every few seconds while on. On when the page opens; switch it off to read only when you ask."
						>
							<input
								type="checkbox"
								checked={state.follow}
								onChange={(e) => wb.setFollow(e.currentTarget.checked)}
								data-testid="follow"
							/>
							Follow
						</label>
						<button
							type="button"
							className="btn"
							id="workbench-refresh"
							disabled={state.busy}
							title="Read the session's status and conversation again. It does not read the worktree."
							onClick={wb.refresh}
						>
							{state.busy ? "Reading…" : "Read session"}
						</button>
						{trailing}
					</div>
				</header>
				{/* The head of the work: the session, read from the broker, with STOP; then the worktree, read with Git. Two sources, two
				    segments, each with its own currency mark: side by side where the column is wide, one under the other where it is not.
				    The times of the last reads, the revision and the paths are in Context. */}
				<div className="session-head">
					<div className="run-strip" data-testid="run-strip" data-connection={connection}>
						<span
							className="strip-identity"
							title={
								state.statusAt === null
									? "The session this conversation belongs to. Its status has not been read yet."
									: `The session this conversation belongs to. Status as of the last read, ${clock(state.statusAt)} (browser clock).`
							}
						>
							<ConnectionGlyph state={connection} />
							<span className="mono strip-session" data-testid="run-strip-session">
								{state.status?.session == null
									? "session not identified yet"
									: shortSession(state.status.session)}
							</span>
							<span aria-live="polite" data-testid="run-strip-words">
								{words}
							</span>
						</span>
						{operation === null ? null : <StopControl wb={operation} recipient={recipient} />}
					</div>
					<WorktreeBar
						api={project}
						paired={paired}
						connected={connected}
						compact
						// With no Git context AND no project, there is nothing for the bar to say (as before): no bar at all.
						leading={
							workspace.state.availability === "absent" && !changesOffered ? null : (
								<TaskCluster
									workspace={workspace}
									git={project.state.project}
									onDetails={() => project.setView("task")}
								/>
							)
						}
					/>
				</div>
				{controls === undefined ? (
					<NextStepStrip wb={wb} workspace={workspace} view={view} onTask={() => project.setView("task")} />
				) : null}
				{review}
				{beacon}
				<div
					className="live-view"
					id="develop-view-conversation"
					role="tabpanel"
					aria-labelledby="develop-tab-conversation"
					hidden={view !== "conversation"}
				>
					{/* Field: with nothing in the conversation yet, the ledger stands in its place, read from the top (the
					    conversation's own scroller follows the newest item, which would carry the ledger's head out of view). */}
					{arrival != null && empty ? (
						<div className="live-scroll arrival-scroll">
							<p className="dim small live-privacy" data-testid="live-privacy">
								Live text: private to the attached process, not recorded, and cleared when the session ends.
							</p>
							{state.problem === null ? null : <Note tone="error">{state.problem}</Note>}
							{arrival}
						</div>
					) : (
						<LiveScroll signature={signature} tail={tail} visible={view === "conversation"}>
							<p className="dim small live-privacy" data-testid="live-privacy">
								Live text: private to the attached process, not recorded, and cleared when the session ends.
							</p>
							{state.problem === null ? null : <Note tone="error">{state.problem}</Note>}
							<Transcript wb={wb} reasoning={reasoning} mutate={controls === undefined} />
							<CommandCard wb={wb} mutate={controls === undefined} />
						</LiveScroll>
					)}
				</div>
				{changesOffered ? (
					<div
						className="live-view"
						id="develop-view-changes"
						role="tabpanel"
						aria-labelledby="develop-tab-changes"
						hidden={view !== "changes"}
					>
						<DiffView
							api={project}
							paired={paired}
							connected={connected}
							narrow={narrow}
							onBack={() => {
								project.setView("conversation");
								document.getElementById("develop-tab-conversation")?.focus();
							}}
						/>
					</div>
				) : null}
				{controls === undefined ? (
					<div
						className="live-view"
						id="develop-view-task"
						role="tabpanel"
						aria-labelledby="develop-tab-task"
						hidden={view !== "task"}
					>
						<TaskPanel
							workspace={workspace}
							git={project.state.project}
							session={connected ? "connected" : "disconnected"}
							request={(attempt) => <AttemptRequest wb={wb} attempt={attempt} onSettled={workspace.refresh} />}
						/>
					</div>
				) : null}
				{operation === null ? (
					<p className="small dim supervisor-no-control">Select a live control target to pair, send or stop.</p>
				) : (
					<Fragment key={operation.state.status?.target ?? "none"}>
						<AuthorityStrip wb={operation} />
						{operation.state.grant === null ? (
							<Pairing
								wb={operation}
								hint={
									recipient === undefined
										? undefined
										: `Enter the code from the attached terminal for ${recipient}. Pairing does not approve anything.`
								}
							/>
						) : (
							<Composer wb={operation} recipient={recipient} />
						)}
					</Fragment>
				)}
			</section>
		</PanelBoundary>
	);
}

/** The context column in live mode: where the session is working, what changed there, what can be requested, and the way back to evidence. */
export function LiveContext({
	wb,
	project,
	workspace,
	onObserve,
	viewAvailable,
}: {
	wb: Workbench;
	project: ProjectApi;
	workspace: WorkspaceApi;
	onObserve(): void;
	viewAvailable: boolean;
}): ReactElement {
	const { status } = wb.state;
	const isCodex = status?.harness === "codex";
	const isAcp = status?.harness === "acp";
	const runtimeName = harnessDisplayName(status?.harness);
	const codex = status?.codex;
	const acp = status?.acp;
	const paired = wb.state.grant !== null;
	const connected = status?.connection === "connected" && !wb.state.unreachable;
	const view = projectView(project, paired);
	const shown = project.state.project;
	const repo = shown?.repository ?? null;
	return (
		<Panel
			id="develop-context"
			title="Context"
			subtitle="where it works, and what you can do"
			className="develop-inspector"
			resetKey={status?.launchId ?? "none"}
		>
			<section className="block" data-testid="context-worktree">
				<h3>Worktree</h3>
				{repo === null ? (
					<p className="dim small" data-testid="context-worktree-none">
						{view.kind === "unpaired"
							? "Pair this page to read the worktree."
							: view.kind === "unsupported"
								? "This workbench does not offer worktree reading."
								: view.kind === "unavailable"
									? (REASON_WORDS[view.reason] ?? REASON_WORDS["git-failed"])
									: "Not read yet. Nothing is known about where the session works."}
					</p>
				) : (
					<WorktreeOverview
						api={project}
						paired={paired}
						connected={connected}
						basis={`the directory ${runtimeName} was launched in`}
					/>
				)}
				{shown === null || shown.worktrees.length < 2 ? null : (
					<details className="more" data-testid="other-worktrees">
						<summary>Other worktrees of this repository ({shown.worktrees.length - 1})</summary>
						<p className="dim small">
							These are places Git knows, not sessions: nothing says an agent runs in any of them.
						</p>
						<ul className="plain">
							{shown.worktrees.map((w) => (
								<li key={w.path} data-current={w.current} className={w.current ? "dim" : undefined}>
									<span className="mono path" title={w.path}>
										{w.path}
									</span>
									<span className="dim small">
										{" "}
										{w.current ? "this worktree · " : ""}
										{w.branch ?? (w.detached ? "detached" : "no branch")}
										{w.locked ? " · locked" : ""}
										{w.prunable ? " · missing" : ""}
									</span>
								</li>
							))}
						</ul>
					</details>
				)}
			</section>
			<ChangesList api={project} paired={paired} connected={connected} />
			<ProjectBlock workspace={workspace} git={project.state.project} />
			<SessionInformation key={status?.target ?? status?.launchId ?? "none"} wb={wb} available={viewAvailable} />
			<section className="block">
				<h3>Session</h3>
				<dl className="facts">
					<div className="fact">
						<dt>harness</dt>
						<dd data-testid="context-harness">{runtimeName}</dd>
					</div>
					{isCodex && codex !== undefined ? (
						<>
							<div className="fact">
								<dt>version</dt>
								<dd className="mono">{codex.version ?? "unavailable"}</dd>
							</div>
							<div className="fact">
								<dt>model</dt>
								<dd className="mono" data-testid="context-model">
									{codex.model ?? "unavailable"}
								</dd>
							</div>
							<div className="fact">
								<dt>reasoning effort</dt>
								<dd className="mono">{codex.reasoningEffort ?? "default"}</dd>
							</div>
							<div className="fact">
								<dt>sandbox</dt>
								<dd className="mono" data-testid="context-sandbox">
									{codex.sandbox ?? "unavailable"}
								</dd>
							</div>
							<div className="fact">
								<dt>approval policy</dt>
								<dd className="mono" data-testid="context-approval-policy">
									{codex.approvalPolicy ?? "unavailable"}
									{codex.approvalsReviewer ? ` (${codex.approvalsReviewer})` : ""}
								</dd>
							</div>
							{codex.threadId !== null ? (
								<div className="fact">
									<dt>thread</dt>
									<dd className="mono">{codex.threadId}</dd>
								</div>
							) : null}
							{codex.activeTurnId !== null ? (
								<div className="fact">
									<dt>active turn</dt>
									<dd className="mono">{codex.activeTurnId}</dd>
								</div>
							) : null}
						</>
					) : null}
					{isAcp && acp !== undefined ? (
						<>
							<div className="fact">
								<dt>protocol</dt>
								<dd className="mono" data-testid="context-acp-protocol">
									{acp.protocolVersion !== null ? `ACP v${acp.protocolVersion}` : "unavailable"}
								</dd>
							</div>
							<div className="fact">
								<dt>reported agent</dt>
								<dd className="mono" data-testid="context-acp-agent">
									{acp.agentTitle ?? acp.agentName ?? "unavailable"}
									{acp.agentVersion ? ` ${acp.agentVersion}` : ""}
								</dd>
							</div>
							<div className="fact">
								<dt>reported model</dt>
								<dd className="mono" data-testid="context-model">
									{acp.model ?? "unavailable"}
								</dd>
							</div>
							{acp.currentModeId !== null ? (
								<div className="fact">
									<dt>legacy native mode</dt>
									<dd className="mono">{acp.currentModeId}</dd>
								</div>
							) : null}
							{acp.sessionId !== null ? (
								<div className="fact">
									<dt>native session</dt>
									<dd className="mono">{acp.sessionId}</dd>
								</div>
							) : null}
							{acp.lastStopReason !== null ? (
								<div className="fact">
									<dt>last stop reason</dt>
									<dd className="mono">{acp.lastStopReason}</dd>
								</div>
							) : null}
							{acp.lastTurnFailure != null ? (
								<div className="fact">
									<dt>last turn</dt>
									<dd data-testid="context-acp-turn-failure">
										{acp.lastTurnFailure.errorCode !== null
											? `refused by the agent: ${agentRefusalWords(acp.lastTurnFailure.errorCode)}`
											: acp.lastTurnFailure.kind === "process-ended"
												? "outcome unknown: the agent's process ended first"
												: "outcome unknown: no valid answer was seen"}
									</dd>
								</div>
							) : null}
							{acp.cancelState !== "none" ? (
								<div className="fact">
									<dt>cancel status</dt>
									<dd className="mono">{acp.cancelState}</dd>
								</div>
							) : null}
						</>
					) : null}
					<div className="fact">
						<dt>attachment</dt>
						<dd className="mono">{status?.attachment ?? "unknown"}</dd>
					</div>
					<div className="fact">
						<dt>session</dt>
						<dd className="mono">
							{status?.session === null || status === null ? "not identified yet" : shortSession(status.session)}
						</dd>
					</div>
					<div className="fact">
						<dt>status read</dt>
						<dd data-testid="context-status-read">
							{wb.state.statusAt === null ? (
								<span className="dim">not yet</span>
							) : (
								<>
									{clock(wb.state.statusAt)} <span className="dim">(browser clock)</span>
									{wb.state.closed ? (
										<span className="dim"> · this attachment has closed since</span>
									) : wb.state.unreachable ? (
										<span className="dim"> · the broker has not answered since</span>
									) : null}
								</>
							)}
						</dd>
					</div>
				</dl>
				<button type="button" className="btn" data-testid="live-observe" onClick={onObserve}>
					Open in Observe
				</button>
				<p className="dim small">What was recorded about this session (structure, never its text) is in Observe.</p>
			</section>
			{isCodex && codex !== undefined && paired && connected && viewAvailable ? (
				<section className="block">
					{codex.recentNativeApprovals.length > 0 ? (
						<details className="more" data-testid="codex-recent-approvals">
							<summary>Recent native approvals ({codex.recentNativeApprovals.length})</summary>
							<p className="dim small">
								Terminal-resolved native Codex approval decisions (distinct from observed tool execution).
							</p>
							<ul className="plain">
								{codex.recentNativeApprovals.map((r) => (
									<li key={`${r.requestId}:${r.resolvedAtMs}`} className="small">
										<span className="mono">{r.approvalKind}</span> · <strong>{r.resolution}</strong>
										{r.code ? <span className="dim"> ({r.code})</span> : null}
									</li>
								))}
							</ul>
						</details>
					) : null}
				</section>
			) : null}
			{isAcp && acp !== undefined && paired && connected && viewAvailable ? (
				<section className="block" data-testid="context-acp-usage">
					{acp.plan !== null ? (
						<p className="dim small" data-testid="acp-plan-summary">
							Plan: {acp.plan.completed}/{acp.plan.total} completed ({acp.plan.inProgress} in progress,{" "}
							{acp.plan.pending} pending)
						</p>
					) : null}
					{acp.recentNativePermissions.length > 0 ? (
						<details className="more" data-testid="acp-recent-permissions">
							<summary>Recent native permissions ({acp.recentNativePermissions.length})</summary>
							<p className="dim small">
								Terminal-resolved native ACP permission decisions (distinct from observed tool execution).
							</p>
							<ul className="plain">
								{acp.recentNativePermissions.map((r) => (
									<li key={`${r.requestId}:${r.resolvedAtMs}`} className="small">
										<span className="mono">{r.toolCallId ?? r.requestId}</span> ·{" "}
										<strong>{r.resolution}</strong>
										{r.chosenOptionKind ? <span className="dim"> ({r.chosenOptionKind})</span> : null}
										{r.code ? <span className="dim"> [{r.code}]</span> : null}
									</li>
								))}
							</ul>
						</details>
					) : null}
				</section>
			) : null}
			<details className="more block" data-testid="controls">
				<summary>Controls: what the broker offers</summary>
				<ul className="plain">
					{(["prompt", "steer", "queue", "stop"] as const).map((op) => {
						const o = status?.offers[op];
						const gist =
							op === "prompt" ? "a new prompt" : operationWordsFor(op, status?.harness).name.toLowerCase();
						return (
							<li key={op} data-testid={`offer-${op}`}>
								<strong>{op === "prompt" ? "Prompt" : OPERATION_WORDS[op].name}</strong> —{" "}
								{o?.offered
									? controlCovers(wb.state.authority, op)
										? `available: ${gist}, sent under this page's session authority (no terminal approval)`
										: `available: ${gist}, approved in the attached terminal`
									: `unavailable: ${lower(o?.reason ?? "not read yet")}`}
							</li>
						);
					})}
				</ul>
			</details>
			<details className="more block" data-testid="source-capabilities">
				<summary>Source and capabilities</summary>
				<SurfaceView session={presentLiveWorkbenchSession(status, wb.state.unreachable, wb.state.closed)} />
				<ActivityDescriptorView descriptor={wb.state.activityDescriptor} />
				<h4>Where the text lives</h4>
				<p className="dim small">
					The conversation is held in the attached process's memory only, bounded, and cleared when the session
					ends. It is not written to the event store or any read view. {runtimeName} keeps its own session state as
					it always does; that is {runtimeName}&apos;s retention, not Endophasia&apos;s evidence.
				</p>
			</details>
			{connected ? null : (
				<p className="dim small" data-testid="context-disconnected">
					No admitted connection now
					{codex?.connectionReason
						? ` (${codex.connectionReason.replace(/\.+$/, "")})`
						: acp?.connectionReason
							? ` (${acp.connectionReason.replace(/\.+$/, "")})`
							: ""}
					: the worktree shown is what was last read.
				</p>
			)}
		</Panel>
	);
}
