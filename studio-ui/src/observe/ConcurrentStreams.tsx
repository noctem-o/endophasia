import { useEffect, useState } from "react";
import type { CockpitStream, CockpitStreamKey, CockpitStreams } from "../../../cockpit/stream-contract.ts";
import { fetchCockpitStreamPage, fetchCockpitStreams } from "../api.ts";
import { Panel } from "../ui/Panel.tsx";
import { Note } from "../ui/text.tsx";

const STALE_MS = 5 * 60_000;
const formatTime = (epoch: number) => new Date(epoch).toISOString();

function Standing({ row, readAt }: { row: CockpitStream; readAt: number }) {
	const last = row.newestEventAtMs;
	return (
		<>
			<span>{row.verification === "local" ? `Unverified · local ${row.localStanding}` : row.standing}</span>
			{row.count === null ? null : (
				<span>
					{" "}
					· {row.count.kind === "atLeast" ? "At least " : ""}
					{row.count.count} verified {row.count.count === 1 ? "event" : "events"}
				</span>
			)}
			{last === null ? (
				<span> · Freshness unavailable</span>
			) : (
				<span>
					{" "}
					· {readAt - last >= STALE_MS ? "Stale" : "Last recorded"}{" "}
					<time dateTime={formatTime(last)}>{formatTime(last)}</time>
				</span>
			)}
			{row.eventsDatedAfterRead > 0 ? <span> · Some producer timestamps are ahead of this read</span> : null}
			{row.findings.length > 0 ? <p>Findings: {row.findings.join(", ")}</p> : null}
		</>
	);
}

function StreamTimeline({ stream, refresh, readAt }: { stream: CockpitStreamKey; refresh: number; readAt: number }) {
	const [cursor, setCursor] = useState<string | undefined>();
	const [session, setSession] = useState("");
	const [result, setResult] = useState<{
		refresh: number;
		cursor: string | undefined;
		reply: Awaited<ReturnType<typeof fetchCockpitStreamPage>>;
	} | null>(null);
	useEffect(() => {
		const abort = new AbortController();
		void fetchCockpitStreamPage(stream, abort.signal, cursor).then((reply) => {
			if (!abort.signal.aborted) setResult({ refresh, cursor, reply });
		});
		return () => abort.abort();
	}, [stream, refresh, cursor]);
	const loaded = result?.refresh === refresh && result.cursor === cursor ? result.reply : null;
	const page = loaded?.page;
	return (
		<Panel
			id="stream-timeline"
			title={stream === "legacy" ? "Legacy timeline" : stream.slice(11)}
			subtitle="Recorded evidence · stream-local storage order"
		>
			<p className="muted">Read-only selection. It does not retarget a live workbench.</p>
			{loaded === null ? (
				<output>Reading selected stream…</output>
			) : page == null ? (
				<Note tone="warn">
					{loaded.status === 409
						? "The stream prefix changed. This cursor is no longer valid."
						: "Selected stream unavailable."}
				</Note>
			) : (
				<>
					<p>
						<Standing row={page.stream} readAt={readAt} />
					</p>
					{page.snapshot.runtimes.map(({ identity }) => (
						<div key={identity.source.attachment} className="stream-runtime">
							<strong>Harness registry · {identity.source.attachment}</strong>
							<p>
								Registry {identity.source.condition.state} ·{" "}
								{identity.runtime.basis === "unavailable" ? "Runtime unknown" : identity.runtime.value}
								{identity.current !== null && identity.current.version.basis !== "unavailable"
									? ` ${identity.current.version.value}`
									: ""}
							</p>
						</div>
					))}
					{page.snapshot.timeline.source.watermark === null || page.stream.standing === "absent" ? (
						<Note tone="warn">Verified timeline unavailable.</Note>
					) : page.snapshot.timeline.entries.length === 0 ? (
						<p>No verified entries in this window.</p>
					) : (
						<>
							<label>
								Session in this window{" "}
								<select
									value={
										page.snapshot.timeline.sessions.some(({ sessionId }) => sessionId === session)
											? session
											: ""
									}
									onChange={(event) => setSession(event.target.value)}
								>
									<option value="">All recorded sessions</option>
									{page.snapshot.timeline.sessions.map(({ sessionId }) => (
										<option value={sessionId} key={sessionId}>
											{sessionId}
										</option>
									))}
								</select>
							</label>
							<ol className="stream-events">
								{page.snapshot.timeline.entries
									.filter(
										({ sessionId }) =>
											session === "" ||
											sessionId === session ||
											!page.snapshot.timeline.sessions.some((row) => row.sessionId === session),
									)
									.map((entry) => (
										<li key={entry.storageSequence}>
											<code>#{entry.storageSequence}</code> <strong>{entry.kind}</strong>
											<span>{entry.sessionId ?? "No session coordinate"}</span>
											<time dateTime={entry.recordedAt}>{entry.recordedAt}</time>
										</li>
									))}
							</ol>
						</>
					)}
				</>
			)}
			{cursor === undefined ? null : (
				<button
					type="button"
					onClick={() => {
						setCursor(undefined);
						setSession("");
					}}
				>
					First page
				</button>
			)}
			{page?.next ? (
				<button type="button" onClick={() => setCursor(page.next!)}>
					Next page
				</button>
			) : null}
		</Panel>
	);
}

export function ConcurrentStreams({ refresh, preferred }: { refresh: number; preferred: CockpitStreamKey | null }) {
	const [selected, setSelected] = useState<CockpitStreamKey | null>(preferred);
	const [result, setResult] = useState<{ refresh: number; inventory: CockpitStreams | null } | null>(null);
	useEffect(() => {
		const abort = new AbortController();
		void fetchCockpitStreams(abort.signal).then((inventory) => {
			if (!abort.signal.aborted) setResult({ refresh, inventory });
		});
		return () => abort.abort();
	}, [refresh]);
	const current = result?.refresh === refresh ? result.inventory : undefined;
	return (
		<div className="observe-streams">
			<Panel id="stream-discovery" title="Attachment streams" subtitle="Independent histories · no global order">
				{current === undefined ? (
					<output>Discovering streams…</output>
				) : current === null || current.mode === "unavailable" ? (
					<Note tone="warn">Event evidence unavailable. No stream standing can be established.</Note>
				) : (
					<>
						{current.discoveryComplete ? null : (
							<Note tone="warn">Discovery incomplete. Other streams may exist.</Note>
						)}
						{current.streams.length === 0 ? (
							<p>No streams discovered.</p>
						) : (
							<ul className="stream-select">
								{current.streams.map((row) => (
									<li key={row.key}>
										<button
											type="button"
											aria-pressed={selected === row.key}
											onClick={() => setSelected(row.key)}
										>
											{row.key === "legacy" ? "Legacy" : row.key.slice(11)}
										</button>
										<div>
											<Standing row={row} readAt={current.readAtMs} />
										</div>
										<small>Live connection not observed</small>
									</li>
								))}
							</ul>
						)}
					</>
				)}
			</Panel>
			{current != null &&
			current.mode !== "unavailable" &&
			selected !== null &&
			current.streams.some(({ key }) => key === selected) ? (
				<StreamTimeline key={selected} stream={selected} refresh={refresh} readAt={current.readAtMs} />
			) : current != null && current.mode !== "unavailable" ? (
				<p>Select an attachment stream to inspect its runtime and timeline.</p>
			) : null}
		</div>
	);
}
