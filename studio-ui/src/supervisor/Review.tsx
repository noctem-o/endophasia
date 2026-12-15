// The review surface: everything waiting on a person, in one place, scoped to the attachment it belongs to.
//
// It is folded to one line until the operator opens it, so it costs the conversation almost nothing while there is nothing to
// decide, and it stands above the conversation rather than in it: a request waiting for approval is a state of the session, not a
// message that scrolls away. Nothing here approves anything. The page shows what would happen, to what, how far and with what
// consequence, and offers the one act it really has — withdrawing, discarding, or releasing a prompt it is holding.
import { type ReactElement, useEffect, useState } from "react";
import { type ReviewItem, reviewSummary } from "../model/supervisor.ts";

const KIND_LABEL: Readonly<Record<ReviewItem["kind"], string>> = {
	prompt: "prompt",
	attempt: "attempt brief",
	steer: "steer",
	queue: "queued follow-up",
	stop: "stop",
	native: "native approval",
	staged: "held",
	receipt: "Stop receipt",
	outcome: "outcome",
};

const clock = (ms: number): string => new Date(ms).toLocaleTimeString([], { hour12: false });

/** Who decides, in the fewest words that are still exact — the first thing a person needs from an item. */
function whoDecides(item: ReviewItem): string {
	if (item.approval === "evidence") return "Evidence only";
	if (item.approval === "terminal")
		return item.kind === "native"
			? `${item.decidedBy ?? "You"} ${item.decidedBy === undefined ? "decide" : "decides"} in the attached terminal`
			: "Terminal approval required";
	if (item.approval === "session-grant") return "Session authority sends this";
	return "Held here, not sent";
}

/** What authorises the item, said exactly, so a terminal boundary is never mistaken for something this page can cross. */
function boundary(item: ReviewItem): string {
	if (item.approval === "evidence") return "This reports what was observed; it authorises nothing.";
	if (item.approval === "terminal" && item.kind === "native" && item.decidedBy === undefined)
		return "You decide this in the attached terminal, once. Studio cannot approve native requests, grant a session approval or widen the policy.";
	if (item.approval === "terminal")
		return item.kind === "native"
			? "Codex decides this in the attached terminal, by its own protocol. Studio cannot approve native requests, grant a session approval or widen the policy."
			: "This policy requires independent terminal approval. Studio shows the request; it cannot approve it. Type the phrase shown in the attached terminal.";
	if (item.approval === "session-grant")
		return "This page holds session authority for this operation: releasing it sends at once and is recorded as authorised by the session authority, not by a terminal approval.";
	return "Held in this window only: nothing is sent until you release it, and releasing it only asks — it approves nothing.";
}

export interface ReviewEntry extends ReviewItem {
	source: string;
	sourceLabel: string | null;
	actionable: boolean;
}

export function ReviewDock({
	items,
	open,
	onToggle,
	onAct,
	attachment,
	readOnly = false,
}: {
	items: readonly ReviewEntry[];
	open: boolean;
	onToggle(): void;
	onAct(item: ReviewEntry, action: "apply" | "drop-held"): void;
	/** The attachment these items belong to, in its own name. */
	attachment: string | null;
	readOnly?: boolean;
}): ReactElement | null {
	const summary = reviewSummary(items);
	// A request that has just arrived is marked, once, so it is noticed without a modal and without motion.
	const [fresh, setFresh] = useState(false);
	const keys = JSON.stringify(items.map((item) => item.id));
	const [seen, setSeen] = useState(keys);
	useEffect(() => {
		if (keys === seen) return;
		const previous = new Set<string>(JSON.parse(seen));
		if ((JSON.parse(keys) as string[]).some((id) => !previous.has(id))) setFresh(true);
		setSeen(keys);
	}, [keys, seen]);
	if (summary === null && !open) return null;
	const VERB: Readonly<Record<NonNullable<ReviewItem["control"]>["kind"], string>> = {
		withdraw: "Withdraw",
		discard: "Withdraw",
		release: "Release",
		unstage: "Discard",
	};
	return (
		<section
			className="review-dock"
			id="develop-review"
			data-testid="review-dock"
			data-open={open ? "true" : "false"}
			data-fresh={fresh && !open ? "true" : undefined}
			data-count={items.length}
			aria-label="Attachment review"
		>
			<button
				type="button"
				className="review-head"
				data-testid="review-dock-head"
				aria-expanded={open}
				onClick={() => {
					setFresh(false);
					onToggle();
				}}
			>
				<span className="review-title" aria-live="polite" data-testid="review-summary">
					{summary ?? "Nothing waiting on you"}
				</span>
				{attachment === null ? null : <span className="dim small">{attachment}</span>}
				<span className="review-toggle">{open ? "Hide" : "Review"}</span>
			</button>
			{open ? (
				<ul className="review-list" aria-label="Requests waiting for a decision">
					{items.map((item) => (
						<li
							key={item.id}
							className="review-item"
							data-testid="review-item"
							data-kind={item.kind}
							data-source={item.source}
							data-approval={item.approval}
							aria-label={`${KIND_LABEL[item.kind]}: ${item.action}`}
						>
							<div className="review-item-head">
								{item.sourceLabel === null ? null : <span className="mono">{item.sourceLabel}</span>}
								<span className="chip-ref" data-kind={item.kind}>
									{KIND_LABEL[item.kind]}
								</span>
								<strong>{item.action}</strong>
								<span className="dim small">on {item.target}</span>
								{item.expiresAtMs === null ? null : (
									<span className="dim small review-expiry">expires {clock(item.expiresAtMs)}</span>
								)}
							</div>
							{item.text === null ? null : (
								<p className="review-text" data-testid="review-text">
									{item.text}
								</p>
							)}
							{item.kind === "staged" && !readOnly ? (
								<span className="review-actions">
									<button
										type="button"
										className="btn small-btn"
										data-testid="review-release"
										disabled={!item.actionable}
										title={
											item.actionable
												? undefined
												: "Select this live attachment as the control target first."
										}
										onClick={() => onAct(item, "apply")}
									>
										Release prompt
									</button>
									<button
										type="button"
										className="btn quiet small-btn"
										data-testid="review-unstage"
										onClick={() => onAct(item, "drop-held")}
									>
										Discard
									</button>
								</span>
							) : null}
							<p className="small review-scope">{item.scope}</p>
							{/* The consequence and the boundary in full, one disclosure down: the surface says who decides before it is opened,
							    and the conversation keeps the space while it is not. */}
							<details className="review-why">
								<summary data-testid="review-boundary-summary">{whoDecides(item)}</summary>
								<p className="small dim review-consequence">{item.consequence}</p>
								<p className="small review-boundary" data-testid="review-boundary">
									{boundary(item)}
								</p>
								{item.detail.length === 0 ? null : (
									<dl className="review-detail-facts">
										{item.detail.map((d) => (
											<div key={d.label}>
												<dt>{d.label}</dt>
												<dd className="mono">{d.value}</dd>
											</div>
										))}
									</dl>
								)}
							</details>
							{item.control === null || item.kind === "staged" || readOnly ? null : (
								<button
									type="button"
									className="btn small-btn"
									data-testid={item.control.kind === "withdraw" ? "review-withdraw" : "review-discard"}
									disabled={!item.actionable}
									title={
										item.actionable ? undefined : "Select this live attachment as the control target first."
									}
									onClick={() => onAct(item, "apply")}
								>
									{VERB[item.control.kind]}
								</button>
							)}
						</li>
					))}
					{items.length === 0 ? <li className="dim small">Nothing is waiting on you.</li> : null}
				</ul>
			) : null}
		</section>
	);
}
