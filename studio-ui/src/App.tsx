// Studio shell with separate request state for Observe, Compare, Develop, Evolve and Coordinator.
// Research and Hardware remain explicit planned placeholders.
import { Fragment, lazy, type ReactElement, Suspense, useCallback, useEffect, useRef, useState } from "react";
import type { EndoCockpitDevelopSessionRowV0 } from "../../protocol/cockpit-develop.ts";
import { CompareWorkspace } from "./compare/CompareWorkspace.tsx";
import { CoordinatorWorkspace } from "./coordinator/CoordinatorWorkspace.tsx";
import { DevelopWorkspace } from "./develop/DevelopWorkspace.tsx";
import { useReasoningView } from "./develop/Reasoning.tsx";
import { EvolveWorkspace } from "./evolve/EvolveWorkspace.tsx";
import { candidateValue } from "./model/compare.ts";
import { NO_FILTERS } from "./model/contract.ts";
import { sourcesModel } from "./model/detail.ts";
import { liveObserveStart, observeHandoffBlock } from "./model/develop.ts";
import { attentionOf } from "./model/observe.ts";
import { type Atmosphere, DEFAULT_ATMOSPHERE } from "./model/weather.ts";
import { Attention } from "./observe/Attention.tsx";
import { Banner, readStatusText } from "./observe/Chrome.tsx";
import type { ObserveHandoff } from "./observe/ConcurrentStreams.tsx";
import { ObserveWorkspace } from "./observe/ObserveWorkspace.tsx";
import { type BrokerWorkbench, WorkbenchSlot } from "./supervisor/WorkbenchSlots.tsx";
import { PanelBoundary } from "./ui/Panel.tsx";
import { Note } from "./ui/text.tsx";
import { useAttachmentDirectory } from "./use-attachment-directory.ts";
import { useCompare } from "./use-compare.ts";
import { useDevelop } from "./use-develop.ts";
import { useEvolve } from "./use-evolve.ts";
import { useObserve } from "./use-observe.ts";
import { useOmp } from "./use-omp.ts";
import { useProject } from "./use-project.ts";
import { useRepresentations } from "./use-representations.ts";
import { useWorkbench } from "./use-workbench.ts";
import { useWorkspace } from "./use-workspace.ts";

// The placeholder workspace is loaded on demand, so the build's handling of a dynamic import (a separate file under the same
// capability-prefixed assets path) is exercised by every browser run.
const Unavailable = lazy(() => import("./observe/Unavailable.tsx"));

const WORKSPACES = [
	{ id: "observe", label: "Observe", ready: true, separated: false },
	{ id: "compare", label: "Compare", ready: true, separated: false },
	{ id: "develop", label: "Develop", ready: true, separated: false },
	{ id: "evolve", label: "Evolve", ready: true, separated: false },
	{ id: "research", label: "Research", ready: false, separated: false },
	{ id: "hardware", label: "Hardware", ready: false, separated: false },
	{ id: "coordinator", label: "Coordinator", ready: true, separated: true },
] as const;

export function App(): ReactElement {
	const observe = useObserve();
	const { state } = observe;
	// The page opens on Observe, or on DEVELOP when the server that served it says so in the page (`data-start`, set by
	// `endo workspace open` and by the live workbench). Read once; no request, and never the page's own address.
	const [workspace, setWorkspaceId] = useState<(typeof WORKSPACES)[number]["id"]>(() =>
		document.documentElement.dataset.start === "develop" ? "develop" : "observe",
	);
	const [routedView, setRoutedView] = useState<"live" | "recorded">("live");
	const setWorkspace = (next: typeof workspace) => {
		if (next !== "develop") setRoutedView("live");
		setWorkspaceId(next);
	};
	const [observeView, setObserveView] = useState<"timeline" | "representations">("timeline");
	const [observeHandoff, setObserveHandoff] = useState<ObserveHandoff | null>(null);
	const representations = useRepresentations(workspace === "observe" && observeView === "representations");
	// How DEVELOP is drawn: Instrument (the default) or Field. Only the drawing differs; every hook above and below is the same, so a
	// switch keeps the draft, the selection and the file being read. Memory only (the page keeps no storage): a reload is Instrument.
	const [appearance, setAppearance] = useState<"instrument" | "field">("instrument");
	const [fieldPaused, setFieldPaused] = useState(false);
	// Field only: what is drawn behind the work (none, the contours, rain, a storm). Decoration, and memory only like the appearance: a
	// reload is the contours again.
	const [atmosphere, setAtmosphere] = useState<Atmosphere>(DEFAULT_ATMOSPHERE);
	const compare = useCompare(workspace === "compare");
	const evolve = useEvolve(workspace === "evolve");
	const omp = useOmp(workspace === "develop");
	const liveDevelop = workspace === "develop" && routedView === "live";
	// The list alone is also read while a recording is (no session is): the rail still shows the live attachments, and one that closes
	// must be seen to, and must drop its private text.
	const directory = useAttachmentDirectory(workspace === "develop");
	const routed = directory.kind === "routed";
	// The first snapshot says which format the store has. DEVELOP waits for that read to end, and asks the stream inventory if it failed.
	const develop = useDevelop(
		workspace === "develop" && (routed || state.attempts > 0),
		routed || state.loaded === null ? "per-attachment" : observe.streams,
	);
	const workbench = useWorkbench(workspace === "develop" && !routed, workspace === "coordinator");
	const [brokers, setBrokers] = useState<ReadonlyMap<string, BrokerWorkbench>>(() => new Map());
	const report = useCallback((id: string, wb: BrokerWorkbench | null) => {
		setBrokers((before) => {
			if ((before.get(id) ?? null) === wb) return before;
			const next = new Map(before);
			if (wb === null) next.delete(id);
			else next.set(id, wb);
			return next;
		});
	}, []);
	const workbenchOn = workbench.state.availability === "available";
	// Words only (DEVELOP-UX-002): what the broker last said this page holds, from the authority route where the broker serves one and from
	// the status field it replaced otherwise. The broker decides what any request is authorised by; this page only names it.
	const authority = workbench.state.authority;
	const heldControl = workbench.state.status?.sessionControl;
	const controlHeld =
		workbenchOn &&
		workbench.state.grant !== null &&
		(authority === null
			? heldControl?.state === "active" && heldControl.holder === true
			: authority.authority.state === "active" && authority.authority.holder);
	// A workspace host: the project's tasks and evidence, writable after pairing, with no harness (`endo workspace open`).
	const workspaceHost = workbench.state.availability === "workspace";
	const launchId = workbench.state.launchId;
	// The worktree context belongs to the live launch, so it is held here beside the workbench's state: switching workspaces does not drop it,
	// and losing the grant or changing launch does.
	const project = useProject(routed ? null : workbench.state.grant, launchId, workspace === "develop");
	// When a run ends, the worktree is read once: the agent's changes are then there to see, and the Changes list would otherwise still show
	// the tree from before the run. One read on the transition, never polling.
	const run = workbench.state.status?.run ?? null;
	const lastRun = useRef(run);
	// biome-ignore lint/correctness/useExhaustiveDependencies: only the moment a run ends, once
	useEffect(() => {
		if (lastRun.current === "active" && run === "idle" && workspace === "develop") project.refresh();
		lastRun.current = run;
	}, [run]);
	// The operator's project and tasks: metadata, held beside the workbench for the same reason as the worktree context. Choosing a task here
	// sends nothing and changes no session, worktree or status.
	const tasks = useWorkspace(routed ? null : workbench.state.grant, launchId, workspace === "develop");
	// A read or change refused for want of a grant: the host has refused THIS page's token (revoked, expired, or replaced because another
	// page paired). That refusal is the answer, so the page drops its grant and shows the pairing form again; drafts stay. (The host's
	// status cannot say this: its `paired` means some page holds the grant, which after a replacement is another page.)
	// Only a refusal that ARRIVES acts, never one still on screen from the grant before: just after a new pairing, the previous grant's
	// "unpaired" states remain until the first reads under the new one return, and must not drop it.
	const refused =
		tasks.state.problem === "unpaired" ||
		tasks.state.notice === "grant-required" ||
		tasks.attention.problem === "unpaired" ||
		tasks.attempts.problem === "unpaired" ||
		project.state.problem === "unpaired";
	// biome-ignore lint/correctness/useExhaustiveDependencies: only the moment a refusal appears, once; a new grant alone never acts
	useEffect(() => {
		if (refused && workbench.state.grant !== null) workbench.unpair();
	}, [refused]);
	// How model-provided reasoning is shown, in both appearances: folded (the default) or shown, and the traces opened or folded by hand.
	// Display only, memory only: it never changes the model's thinking setting, and a reload is the default again.
	const reasoning = useReasoningView(workbench.state.status?.launchId ?? null);
	// A hand-off from DEVELOP to Compare: the recording is preselected as Recording A once Compare's own inventory has it as selectable.
	const [pending, setPending] = useState<{ source: "pi" | "dsh"; session: string } | null>(null);
	const [compareNotice, setCompareNotice] = useState<string | null>(null);
	useEffect(() => {
		if (pending === null || workspace !== "compare") return;
		const inventory = compare.state.inventory;
		if (inventory === null || compare.state.request !== null) return;
		const found = inventory.candidates.find(
			(c) =>
				c.source === pending.source &&
				c.session === pending.session &&
				c.eligibility === "selectable" &&
				c.selector !== null,
		);
		if (found !== undefined) compare.choose("a", candidateValue(found));
		else
			setCompareNotice(
				"The recording opened from Develop is not among the selectable candidates Compare has loaded, so nothing was preselected.",
			);
		setPending(null);
	}, [pending, workspace, compare.state.inventory, compare.state.request, compare.choose]);
	const observeBlocked = observeHandoffBlock(observe.locked);
	const showObserve = (row: EndoCockpitDevelopSessionRowV0, attachment: string | null) => {
		if (observeBlocked !== null) return;
		setObserveHandoff({
			stream: develop.stream ?? "legacy",
			position: { session: row.session, firstStorageSequence: row.firstStorageSequence },
		});
		observe.dispatch({ type: "set-filters", filters: { ...NO_FILTERS, session: row.session } });
		if (attachment !== null) observe.dispatch({ type: "want-attachment", name: attachment });
		setObserveView("timeline");
		setWorkspace("observe");
		// One explicit read, starting just before the session's first event; Observe shows its own window and may need paging.
		if (observe.streams === "legacy") observe.goTo(Math.max(0, row.firstStorageSequence - 1));
	};
	const showObserveLive = (alias: string | null, attachment: string | null) => {
		if (observeBlocked !== null) return;
		setObserveHandoff({
			stream: attachment === null ? null : `attachment:${attachment}`,
			position: alias === null ? null : { session: alias },
		});
		if (alias !== null) observe.dispatch({ type: "set-filters", filters: { ...NO_FILTERS, session: alias } });
		if (attachment !== null) observe.dispatch({ type: "want-attachment", name: attachment });
		setObserveView("timeline");
		setWorkspace("observe");
		if (observe.streams !== "legacy") return;
		// One explicit read of a window that contains the live session (its recorded row, else the latest window), never the old window.
		const start = liveObserveStart(
			alias,
			develop.state.inventory,
			state.loaded?.snapshot.timeline.source.watermark?.length ?? null,
			state.pageSize,
		);
		if (start === null) observe.refresh();
		else observe.goTo(start);
	};
	const showCompare = (row: EndoCockpitDevelopSessionRowV0) => {
		setCompareNotice(null);
		setPending({ source: row.source, session: row.session });
		setWorkspace("compare");
	};

	// The page's state, for a test that must know a read finished, and for the style sheet.
	useEffect(() => {
		document.body.dataset.state = state.busy
			? "loading"
			: state.problem !== null
				? "error"
				: state.loaded !== null
					? "ready"
					: "idle";
		document.body.dataset.attempts = String(state.attempts);
		document.body.dataset.busy = String(state.busy);
	}, [state.busy, state.problem, state.loaded, state.attempts]);

	// `r` reads again, unless the operator is typing.
	useEffect(() => {
		const key = (event: KeyboardEvent) => {
			// Not while the inspector dialog is open: the page behind it is inert, and so are its shortcuts.
			if (document.querySelector("dialog[open]") !== null) return;
			if (workspace !== "observe" || observeView !== "timeline") return;
			if (event.key !== "r" || event.ctrlKey || event.metaKey || event.altKey || event.defaultPrevented) return;
			const target = event.target as HTMLElement | null;
			if (target !== null && ["INPUT", "SELECT", "TEXTAREA"].includes(target.tagName)) return;
			observe.refresh();
		};
		document.addEventListener("keydown", key);
		return () => document.removeEventListener("keydown", key);
	}, [observe.refresh, workspace, observeView]);

	const attention = (() => {
		if (state.loaded === null) return [];
		try {
			return attentionOf(sourcesModel(state.loaded.snapshot, state.attachment));
		} catch {
			return [];
		}
	})();

	return (
		<>
			<a className="skip" href="#main">
				Skip to the content
			</a>
			<header className="topbar">
				<span className="wordmark">
					{/* Icon geometry from docs/images/logo-dark.svg. */}
					<svg
						className="sigil"
						width="17"
						height="17"
						viewBox="166 102 568 568"
						aria-hidden="true"
						focusable="false"
					>
						<g fill="none" stroke="#E6E8EA">
							<rect x="198" y="134" width="504" height="504" strokeWidth="14" />
							<path
								d="M303 298 L450 239 L597 386 L450 533 L303 474 L450 239 M303 298 L450 386 L597 386 M303 474 L450 386 M303 298 L450 533"
								strokeWidth="7"
								strokeLinejoin="round"
							/>
						</g>
						<g fill="#E6E8EA">
							<circle cx="303" cy="298" r="21" />
							<circle cx="303" cy="474" r="21" />
							<circle cx="450" cy="239" r="21" />
							<circle cx="450" cy="386" r="21" />
							<circle cx="450" cy="533" r="21" />
							<circle cx="597" cy="386" r="21" />
						</g>
					</svg>
					Endophasia
				</span>
				<nav className="workspaces" aria-label="Workspaces">
					{WORKSPACES.map((w) => (
						<Fragment key={w.id}>
							{w.separated ? (
								<span
									className="workspace-divider"
									data-testid={`workspace-divider-${w.id}`}
									aria-hidden="true"
								/>
							) : null}
							<button
								type="button"
								className="workspace"
								aria-current={workspace === w.id ? "page" : undefined}
								aria-label={w.ready ? undefined : `${w.label} — planned workspace`}
								title={w.ready ? undefined : `${w.label} — planned workspace (not yet functional)`}
								data-workspace={w.id}
								data-planned={w.ready ? undefined : "true"}
								onClick={() => setWorkspace(w.id)}
							>
								{w.label}
							</button>
						</Fragment>
					))}
				</nav>
				<span className="spacer" />
				{workspace === "develop" || workspace === "coordinator" ? (
					<fieldset className="appearance" data-testid="appearance">
						<legend className="sr-only">
							{workspace === "develop" ? "Develop appearance" : "Coordinator appearance"}
						</legend>
						{(["instrument", "field"] as const).map((a) => (
							<label key={a} className="appearance-option" data-selected={appearance === a}>
								<input
									type="radio"
									name={`${workspace}-appearance`}
									value={a}
									checked={appearance === a}
									onChange={() => setAppearance(a)}
									data-testid={`appearance-${a}`}
								/>
								{a === "instrument" ? "Instrument" : "Field"}
							</label>
						))}
					</fieldset>
				) : null}
				<span
					className="readonly"
					data-testid="authority-chip"
					title={
						workspace === "coordinator"
							? "Coordinator can read the paired workspace's recorded status. It cannot change a task, session, check, approval or grant."
							: routed && workspace === "develop"
								? "Live attachments · authority is per attachment"
								: workbenchOn
									? controlHeld
										? "This server is a workbench, and this page holds the session authority: the requests it covers are sent without a terminal approval, to one session, and are recorded as authorised by the session authority. Anything it does not cover is approved in the attached terminal."
										: "This server is a workbench. The page can read and, once paired, ask for a prompt; only the operator in the attached terminal can approve one. It changes no store and runs no command itself."
									: workspaceHost
										? "This server is a workspace host. Once paired, the page can read the project's tasks and evidence and change task metadata. It runs no agent and no command, and cannot prompt, steer or stop anything."
										: "This page only reads. It cannot change a store, steer a runtime or start anything."
					}
				>
					<svg width="11" height="11" viewBox="0 0 12 12" aria-hidden="true" focusable="false">
						<rect
							x="2.4"
							y="5.4"
							width="7.2"
							height="5"
							rx="1"
							fill="none"
							stroke="currentColor"
							strokeWidth="1.2"
						/>
						<path d="M4 5.4V4a2 2 0 0 1 4 0v1.4" fill="none" stroke="currentColor" strokeWidth="1.2" />
					</svg>
					{workspace === "coordinator"
						? workspaceHost && workbench.state.grant !== null
							? "Paired · read-only"
							: "Read-only"
						: routed && workspace === "develop"
							? "Per-attachment authority"
							: workbenchOn || workspaceHost
								? `${workspaceHost ? "Workspace" : "Workbench"} · ${workbench.state.grant === null ? "not paired" : controlHeld ? "paired · session authority on" : "paired"}`
								: "Read-only"}
				</span>
				<span id="read-status" className="read-status" aria-live="polite">
					{workspace === "coordinator"
						? "Workspace records"
						: workspace === "observe"
							? observe.streams === "legacy"
								? readStatusText(state)
								: observe.streams === "unavailable"
									? "Event evidence unavailable"
									: "Attachment streams"
							: routed && workspace === "develop"
								? "Independent live attachments"
								: workbenchOn
									? "Live workbench"
									: workspaceHost
										? "Workspace · no agent attached"
										: "Read-only workspace"}
				</span>
				{workspace === "observe" ? (
					<button
						type="button"
						id="refresh"
						className="btn"
						data-focus="refresh"
						disabled={observe.locked}
						onClick={observe.refresh}
					>
						{state.busy ? "Reading…" : "Refresh"}
					</button>
				) : null}
			</header>
			{workspace === "observe" && observe.streams === "legacy" ? (
				<>
					<Banner state={state} />
					<Attention items={attention} testid="attention" />
				</>
			) : null}
			<main id="main" data-studio-ui="ready">
				{directory.kind === "routed"
					? directory.entries.map((entry) => (
							<WorkbenchSlot
								key={entry.selector}
								selector={entry.selector}
								active={liveDevelop && entry.broker === "available"}
								available={entry.broker === "available"}
								closed={entry.broker === "closed"}
								report={report}
							/>
						))
					: null}
				<PanelBoundary resetKey={`${workspace}:${state.attempts}`}>
					{workspace === "observe" ? (
						<ObserveWorkspace
							observe={observe}
							view={observeView}
							onViewChange={setObserveView}
							representations={representations}
							handoff={observeHandoff}
						/>
					) : workspace === "compare" ? (
						<>
							{compareNotice === null ? null : <Note tone="warn">{compareNotice}</Note>}
							{observe.streams === "per-attachment" ? (
								<p className="develop-stream-picker">
									Candidates are listed in presentation order. Each comparison reads its own streams.
								</p>
							) : null}
							<CompareWorkspace compare={compare} />
						</>
					) : workspace === "develop" ? (
						<DevelopWorkspace
							streams={develop.streamRows}
							routed={directory.kind === "routed" ? { ...directory, brokers } : null}
							routedView={routedView}
							onRoutedView={setRoutedView}
							develop={develop}
							streamControl={
								routed || develop.availableStreams.length === 0 ? null : (
									<div className="develop-stream-picker">
										<label>
											<span className="sr-only">Recorded attachment to read</span>
											<select
												value={develop.stream ?? ""}
												onChange={(event) => {
													const selection = develop.availableStreams.find(
														(stream) => stream === event.target.value,
													);
													if (selection !== undefined) develop.selectStream(selection);
												}}
											>
												<option value="" disabled>
													Select an attachment
												</option>
												{develop.availableStreams.map((stream) => (
													<option value={stream} key={stream}>
														{stream === "legacy" ? "Legacy" : stream.slice(11)}
													</option>
												))}
											</select>
										</label>
										<small>Recorded evidence only; live controls do not follow this selection.</small>
									</div>
								)
							}
							streamProblem={develop.streamInventoryProblem}
							onObserve={showObserve}
							onCompare={showCompare}
							observeBlocked={observeBlocked}
							workbench={workbench}
							project={project}
							workspace={tasks}
							omp={omp}
							reasoning={reasoning}
							onObserveLive={showObserveLive}
							appearance={appearance}
							paused={fieldPaused}
							onPause={setFieldPaused}
							atmosphere={atmosphere}
							onAtmosphere={setAtmosphere}
						/>
					) : workspace === "evolve" ? (
						<EvolveWorkspace evolve={evolve} />
					) : workspace === "coordinator" ? (
						<CoordinatorWorkspace
							key={launchId}
							workbench={workbench.state}
							streams={observe.streams !== "legacy"}
							onGrantRequired={workbench.unpair}
							onHostRefresh={workbench.refresh}
							onDevelop={() => setWorkspace("develop")}
							appearance={appearance}
							atmosphere={atmosphere === "tempest" ? DEFAULT_ATMOSPHERE : atmosphere}
							paused={fieldPaused}
							onPause={setFieldPaused}
							onAtmosphere={setAtmosphere}
						/>
					) : (
						<Suspense fallback={<output>Loading…</output>}>
							<Unavailable
								workspace={workspace}
								label={WORKSPACES.find((w) => w.id === workspace)?.label ?? ""}
							/>
						</Suspense>
					)}
				</PanelBoundary>
			</main>
		</>
	);
}
