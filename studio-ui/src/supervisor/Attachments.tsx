// The attachment rail: the one line that is always on screen while DEVELOP is open, saying which attachments this window holds,
// what each of them is doing, which one is being read, and which one the controls act on.
//
// It is a view switch and nothing else. Selecting an attachment changes what is read; it sends nothing, approves nothing and moves
// no control. The live attachment keeps reading while a recording is shown, so an approval that arrives there is still counted
// here — and nothing an operator decides in one attachment is ever applied to another.
import type { ReactElement } from "react";
import type { Attachment } from "../model/supervisor.ts";

const STATE_WORD: Readonly<Record<Attachment["state"], string>> = {
	running: "working",
	waiting: "waiting on you",
	interrupting: "stop requested",
	interrupted: "interrupted",
	idle: "idle",
	disconnected: "disconnected",
	uncertain: "uncertain",
	"terminal-approval": "awaiting terminal approval",
	"operator-action": "awaiting operator action",
	closed: "closed",
	unavailable: "unavailable",
	unknown: "unknown",
	recorded: "recorded",
};

const HARNESS_WORD = (harness: Attachment["harness"]): string =>
	harness === "codex" ? "Codex" : harness === "pi" ? "Pi" : "Store";

/** The second line of an item: what it runs under, or what it holds. Never both, and never a guess. */
function facts(a: Attachment): string {
	if (a.kind === "recording") return a.words;
	const parts: string[] = [HARNESS_WORD(a.harness)];
	if (a.model !== null) parts.push(a.model);
	if (a.mode !== null) parts.push(a.mode === "everyday" ? "Everyday" : a.mode === "strict" ? "Strict" : "Protected");
	if (a.protection !== null && a.protection.state === "enforced" && a.protection.level !== "none")
		parts.push(`${a.protection.level} boundary`);
	// The turn the runtime names, where it names one: a stop is bound to a turn, so the turn is part of what this line says.
	if (a.turn !== null) parts.push(`turn ${a.turn}`);
	return parts.join(" · ");
}

/**
 * One attachment with nothing waiting on a person is already named by the run strip beside the conversation: the rail is worth its
 * space when it says something that is not said there — another attachment to read, or work waiting on you.
 */
export function railWorth(attachments: readonly Attachment[]): boolean {
	return attachments.length > 1 || (attachments[0]?.pending.total ?? 0) > 0;
}

export function AttachmentRail({
	attachments,
	viewed,
	controlled,
	onSelect,
	onControl,
}: {
	attachments: readonly Attachment[];
	/** The attachment whose conversation or recording is on screen. */
	viewed: string | null;
	/** The attachment the controls act on: the live one, or null when this server hosts no agent. */
	controlled: string | null;
	onSelect(id: string): void;
	onControl?(id: string | null): void;
}): ReactElement | null {
	if (!railWorth(attachments) && onControl === undefined) return null;
	const control = attachments.find((a) => a.id === controlled) ?? null;
	const reading = attachments.find((a) => a.id === viewed) ?? null;
	return (
		<nav className="attachment-rail" data-testid="attachment-rail" data-controls-on={controlled ?? "none"}>
			<ul className="rail-list" aria-label="Attachments in this window">
				{attachments.map((a, index) => {
					const isViewed = a.id === viewed;
					const isControlled = a.id === controlled;
					return (
						<li key={a.id}>
							<button
								type="button"
								className="rail-item"
								data-testid="rail-item"
								data-attachment-id={a.id}
								data-attachment-kind={a.kind}
								data-state={a.state}
								data-viewed={isViewed ? "true" : undefined}
								data-controlled={isControlled ? "true" : undefined}
								aria-current={isViewed ? "page" : undefined}
								aria-label={`${a.name}, ${a.kind === "live" ? "live" : "recording"}, ${STATE_WORD[a.state]}${
									a.pending.total === 0 ? "" : `, ${a.pending.total} waiting on you`
								}${isControlled ? ", your controls act on it" : ""}`}
								title={`${a.name} — ${a.words}${isControlled ? " · your controls act on this attachment" : ""}${
									index < 9 ? ` (Alt+${index + 1})` : ""
								}`}
								onClick={() => onSelect(a.id)}
							>
								<span className="rail-mark" data-state={a.state} aria-hidden="true" />
								<span className="rail-name mono">{a.name}</span>
								<span className="rail-facts" aria-hidden="true">
									{facts(a)}
								</span>
								<span className="rail-state" data-state={a.state} aria-hidden="true">
									{STATE_WORD[a.state]}
								</span>
								{a.pending.total === 0 ? null : (
									<span className="rail-pending" title={`${a.pending.total} waiting on you`}>
										{a.pending.total}
									</span>
								)}
								{isControlled && onControl === undefined ? (
									<span
										className="rail-control"
										aria-hidden="true"
										title="Your controls act on this attachment"
									>
										controlling
									</span>
								) : null}
							</button>
						</li>
					);
				})}
			</ul>
			{onControl !== undefined ? (
				<label className="rail-control-picker">
					Control
					<select
						aria-label="Control target"
						data-testid="control-target"
						value={controlled ?? ""}
						disabled={reading?.kind === "recording"}
						onChange={(event) => onControl(event.currentTarget.value || null)}
					>
						<option value="">None selected</option>
						{attachments
							.filter((a) => a.kind === "live")
							.map((a) => (
								<option key={a.id} value={a.id} disabled={a.state === "unavailable" || a.state === "closed"}>
									{a.name}
								</option>
							))}
					</select>
				</label>
			) : null}
			{control === null ? null : (
				<span className="rail-binding" data-testid="rail-binding">
					Reading <strong className="mono">{attachments.find((a) => a.id === viewed)?.name ?? "nothing"}</strong> ·
					controls act on <strong className="mono">{control.name}</strong>
					{attachments.find((a) => a.id === viewed)?.kind === "recording" ? (
						<button
							type="button"
							className="btn quiet small-btn"
							data-testid="rail-return"
							onClick={() => onSelect(control.id)}
						>
							Return
						</button>
					) : null}
				</span>
			)}
		</nav>
	);
}
