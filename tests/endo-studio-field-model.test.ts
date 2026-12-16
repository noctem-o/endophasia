// The Field appearance's two pure adapters (studio-ui/src/model/field.ts, model/ledger.ts): what the field may show for each state the
// page can hold, and what the ledger says. The rules pinned here are the honesty rules of docs/develop-field.md: a report is shown as
// current only while it is being re-read, a recording never moves, unreachable is not disconnected, the approval is the terminal's, and
// reading stills the field.
import { describe, expect, it } from "vitest";
import { type FieldInput, fieldSignal } from "../studio-ui/src/model/field.ts";
import { type LedgerInput, ledger } from "../studio-ui/src/model/ledger.ts";
import type { Project } from "../studio-ui/src/model/project-wire.ts";
import type { WorkbenchStatus } from "../studio-ui/src/model/workbench-wire.ts";

const input = (over: Partial<FieldInput> = {}): FieldInput => ({
	surface: "conversation",
	workbench: "available",
	connection: "connected",
	run: "idle",
	unreachable: false,
	closed: false,
	following: false,
	awaiting: null,
	stopping: false,
	received: 4,
	paused: false,
	...over,
});

describe("the field signal", () => {
	it("flows only for a run Pi reports open AND the page is re-reading; otherwise the report is still, as last read", () => {
		const followed = fieldSignal(input({ run: "active", following: true }));
		expect(followed.motion).toBe("current");
		expect(followed.words).toContain("re-read every few seconds");
		expect(followed.words).toContain("not the model's work");
		const stale = fieldSignal(input({ run: "active", following: false }));
		expect(stale.motion).toBe("still");
		expect(stale.words).toContain("at the last read");
		expect(stale.words).toContain("Follow");
	});

	it("never moves for a recording, whatever its last recorded state, and says nothing recorded is live", () => {
		for (const run of ["active", "idle", "unknown", null] as const)
			for (const workbench of ["absent", "available", "unknown"] as const) {
				const s = fieldSignal(input({ surface: "recording", run, workbench, following: true }));
				expect(s.motion).toBe("still");
				expect(s.tempo).toBe(0);
				expect(s.words).toContain("Nothing recorded is live");
			}
	});

	it("draws an unreachable broker broken (dashed) and still, and a disconnected one still and solid: they are different", () => {
		const unreachable = fieldSignal(input({ unreachable: true, run: "active", following: true, surface: "arrival" }));
		expect(unreachable).toMatchObject({ motion: "still", texture: "dashed", responsive: false });
		expect(unreachable.words).toContain("unreachable is not ended");
		const gone = fieldSignal(input({ connection: "disconnected", surface: "arrival" }));
		expect(gone).toMatchObject({ motion: "still", texture: "solid", responsive: false });
		expect(gone.words).toContain("no admitted connection");
		expect(gone.words).not.toContain("ended");
	});

	it("says a closed attachment is closed, not a broker that did not answer, and does not say the session ended", () => {
		const s = fieldSignal(input({ unreachable: true, closed: true, run: "active", following: true }));
		expect(s).toMatchObject({ motion: "still", texture: "solid", responsive: false });
		for (const words of [s.words, s.state]) {
			expect(words).toContain("This attachment closed: it is no longer joined to this Studio.");
			expect(words).not.toMatch(/did not answer|Broken|unreachable/);
		}
	});

	it("holds while something waits for the terminal, tints for attention, and says the page cannot approve", () => {
		for (const op of ["prompt", "steer", "queue", "stop"] as const) {
			const s = fieldSignal(input({ awaiting: op, run: "active", following: true, surface: "arrival" }));
			// Held means held: it does not bend under the pointer either.
			expect(s.responsive).toBe(false);
			expect(s).toMatchObject({ motion: "held", attention: true, tempo: 0 });
			expect(s.words).toContain(`a ${op} waits for your approval in the attached terminal`);
			expect(s.words).toContain("This page cannot approve it");
		}
		// Only a live workbench can have something waiting: on a read-only server nothing is ever held for approval.
		expect(fieldSignal(input({ workbench: "absent", awaiting: "steer", surface: "arrival" })).attention).toBe(false);
	});

	it("is still, and pushed back, while changes are read", () => {
		const s = fieldSignal(input({ surface: "changes", run: "active", following: true }));
		expect(s.motion).toBe("still");
		expect(s.presence).toBeLessThan(0.25);
		expect(s.responsive).toBe(false);
	});

	it("drifts as atmosphere where nothing live is claimed, and says so", () => {
		const readOnly = fieldSignal(input({ workbench: "absent", surface: "arrival", connection: null, run: null }));
		expect(readOnly.motion).toBe("drift");
		expect(readOnly.words).toContain("shows no activity");
		expect(readOnly.responsive).toBe(true);
		const idle = fieldSignal(input({ run: "idle" }));
		expect(idle.motion).toBe("drift");
		expect(idle.words).toContain("not activity");
	});

	it("stops when paused, and says it was paused rather than describing motion it does not show", () => {
		const s = fieldSignal(input({ run: "active", following: true, paused: true }));
		expect(s.motion).toBe("still");
		expect(s.words).toMatch(/^Paused by you\. Pi reports a run open/);
		expect(s.words).not.toContain("Flowing");
		expect(fieldSignal(input({ paused: true, surface: "arrival" })).responsive).toBe(false);
	});

	it("carries only a count of received items as its pulse, never what they say", () => {
		const s = fieldSignal(input({ received: 17 }));
		expect(s.pulse).toBe(17);
		expect(Object.keys(s).sort()).toEqual(
			["attention", "motion", "presence", "pulse", "responsive", "state", "tempo", "texture", "words"].sort(),
		);
	});

	it("also says what is known in a sentence that describes no motion, for when something other than the contours is drawn", () => {
		const cases: Partial<FieldInput>[] = [
			{},
			{ run: "active", following: true },
			{ run: "active", following: false },
			{ run: "unknown" },
			{ awaiting: "steer" },
			{ surface: "changes" },
			{ surface: "recording" },
			{ workbench: "absent" },
			{ workbench: "workspace" },
			{ unreachable: true },
			{ workbench: "unknown", connection: null, run: null },
			{ connection: "disconnected" },
			{ stopping: true },
			{ paused: true },
		];
		for (const over of cases) {
			const s = fieldSignal(input(over));
			expect(s.state, JSON.stringify(over)).toMatch(/\.$/);
			expect(s.state, JSON.stringify(over)).not.toMatch(/\b(drift\w*|flow\w*|field|motion|paused)\b/i);
			expect(s.state, JSON.stringify(over)).not.toMatch(/^(Still|Held|Broken|Drifting|Flowing)\b/);
		}
		// It keeps what the words keep: a report's age, the terminal's authority, and that no answer is not an ending.
		expect(fieldSignal(input({ run: "active", following: false })).state).toContain("at the last read");
		expect(fieldSignal(input({ awaiting: "stop" })).state).toContain("This page cannot approve it");
		expect(fieldSignal(input({ unreachable: true })).state).toContain("unreachable is not ended");
		expect(fieldSignal(input({ surface: "recording" })).state).toContain("Nothing recorded is live");
		// Pausing the field does not change what is known.
		expect(fieldSignal(input({ paused: true })).state).toBe(fieldSignal(input()).state);
	});

	it("shows a first request that got no answer as broken, not as 'not read yet' (the page does not ask again by itself)", () => {
		const s = fieldSignal(
			input({ workbench: "unknown", connection: null, run: null, unreachable: true, surface: "arrival" }),
		);
		expect(s).toMatchObject({ motion: "still", texture: "dashed", responsive: false });
		expect(s.words).toContain("got no answer");
		expect(s.words).not.toContain("Not read yet");
	});

	it("holds while a stop is on its way to Pi", () => {
		const s = fieldSignal(input({ stopping: true, run: "active", following: true }));
		expect(s.motion).toBe("held");
		expect(s.words).toContain("Pi answers once the run is idle");
	});
});

const status = (over: Partial<WorkbenchStatus> = {}): WorkbenchStatus => ({
	schemaVersion: "endo.workbench-status.v0",
	launchId: "0123456789abcdef",
	harness: "pi",
	connection: "connected",
	run: "idle",
	session: "endo.session.pi.alpha",
	attachment: "pi.default",
	offers: {
		prompt: { offered: true, reason: null },
		attempt: { offered: true, reason: null },
		steer: { offered: false, reason: "No run is open." },
		queue: { offered: false, reason: "No run is open." },
		stop: { offered: false, reason: "No run is open." },
	},
	paired: true,
	mode: { requested: "strict", effective: "strict", reason: null },
	protection: { state: "not-enforced", level: "none", mechanism: null, limitations: [] },
	sessionControl: {
		state: "none",
		holder: false,
		armed: false,
		grantId: null,
		operations: [],
		expiresAtMs: null,
		sendsLeft: null,
		workspaceRoot: null,
		ended: null,
	},
	command: null,
	interventions: [],
	transcript: { watermark: 0, firstSeq: 1 },
	...over,
});
const base = (over: Partial<LedgerInput> = {}): LedgerInput => ({
	workbench: "available",
	status: status(),
	statusAt: "10:00:00",
	unreachable: false,
	closed: false,
	following: true,
	paired: true,
	awaiting: null,
	project: { kind: "unread" },
	recordings: { condition: "readable", loaded: 3, total: 3, states: { detached: 3 } },
	...over,
});
const text = (lines: readonly { text: string }[]) => lines.map((l) => l.text).join("\n");

describe("the ledger", () => {
	it("on a read-only server: nothing attached, recordings known, no input offered, the way to attach named", () => {
		const l = ledger(base({ workbench: "absent", status: null, statusAt: null, paired: false }));
		expect(l.statement.before).toBe("Nothing is attached here.");
		expect(text(l.known)).toContain("3 recorded sessions in this store");
		expect(l.known.every((line) => line.basis === "recorded")).toBe(true);
		expect(text(l.possible)).not.toMatch(/Prompt|Steer|Queue|Stop|Pair/);
		expect(text(l.yours)).toContain("--control --workbench");
	});

	it("keeps observed (the connection) apart from reported (the run state), each with its basis", () => {
		const l = ledger(base({ status: status({ run: "active" }) }));
		expect(l.statement).toEqual({ before: "", mono: "pi.alpha", after: " is connected, with a run open." });
		expect(l.known[0]).toEqual({
			basis: "observed",
			text: "Connected: admitted by this broker as pi.alpha (read at 10:00:00, browser clock).",
		});
		expect(l.known[1]).toEqual({
			basis: "reported",
			text: "Pi reported a run open (read at 10:00:00, browser clock).",
		});
	});

	it("puts a status that is not being re-read in the past, with the page's read time, never as Pi's time", () => {
		const l = ledger(base({ status: status({ run: "active" }), following: false }));
		expect(l.statement).toEqual({
			before: "",
			mono: "pi.alpha",
			after: " was connected, with a run open, at the last read.",
		});
		expect(l.source).toContain("Not re-read since");
		expect(l.source).toContain("Follow");
		const all = [l.source, ...l.known.map((line) => line.text)].join("\n");
		expect(all).not.toMatch(/Pi reports|is connected/);
		expect(all).toContain("read at 10:00:00, browser clock");
		const gone = ledger(base({ status: status({ connection: "disconnected" }), following: false }));
		expect(gone.statement.after).toBe(" was disconnected at the last read.");
	});

	it("keeps an absent store, an unopenable one, an empty one and a degraded one apart", () => {
		const of = (condition: NonNullable<LedgerInput["recordings"]>["condition"], total = 0) =>
			ledger(
				base({ workbench: "absent", status: null, recordings: { condition, loaded: total, total, states: {} } }),
			);
		const absent = of("absent");
		expect(text(absent.unknown)).toContain("there is no event store here (absent, which is not empty)");
		expect(text(absent.known)).not.toMatch(/holds no|empty/);
		const unopenable = of("unopenable");
		expect(text(unopenable.unknown)).toContain("could not be opened, so what it holds is not known");
		expect(text(unopenable.known)).toBe("");
		expect(text(of("empty").known)).toContain("The event store is empty: it holds no recording.");
		expect(text(of("readable").known)).toContain("This store holds no Pi or DSH recording.");
		expect(text(of("degraded", 4).known)).toContain(
			"4 recorded sessions in this store, listed from the readable part of a degraded log",
		);
		for (const condition of ["absent", "unopenable", "empty"] as const)
			expect(text(of(condition).possible)).not.toContain("Read a recording");
	});

	it("lists what the broker offers, and why not, from its offers alone; an unpaired page is only told to pair", () => {
		const l = ledger(base());
		expect(l.possible.find((p) => p.text.startsWith("Prompt"))?.basis).toBe("reported");
		expect(text(l.possible)).toContain("Steer: no run is open.");
		const unpaired = ledger(base({ paired: false }));
		expect(text(unpaired.possible)).toContain("Pair this page");
		expect(text(unpaired.possible)).not.toMatch(/^(Prompt|Steer|Queue|Stop):/m);
	});

	it("puts every approval in the terminal, and names what waits there", () => {
		const l = ledger(base({ awaiting: { operation: "steer", digest: "abcdef0123456789", expires: "10:15:00" } }));
		expect(l.statement.before).toBe("Waiting for you in the terminal.");
		expect(text(l.yours)).toContain("A steer (digest abcdef0123456789) waits for you in the attached terminal");
		expect(text(l.yours)).toContain("This page can only request.");
		expect(text(l.yours)).toContain("not proof of identity");
	});

	it("says an unreachable broker is not an ending and claims nothing of the last status as known", () => {
		const l = ledger(base({ unreachable: true }));
		expect(l.statement.before).toBe("The broker did not answer.");
		expect(l.source).toContain("Unreachable is not ended.");
		expect(text(l.unknown)).toContain("Whether the session still runs");
		expect(l.known.some((line) => line.basis === "observed" || line.basis === "reported")).toBe(false);
		expect(l.possible.some((line) => /^(Prompt|Steer|Queue|Stop)/.test(line.text))).toBe(false);
	});

	it("says a closed attachment is closed, and offers nothing that only a joined one can do", () => {
		const l = ledger(base({ unreachable: true, closed: true, paired: false }));
		expect(l.statement.before).toBe("This attachment closed.");
		expect(l.source).toContain("no longer joined to this Studio");
		const all = [l.source, text(l.known), text(l.unknown), text(l.possible)].join("\n");
		expect(all).not.toMatch(/did not answer|Unreachable/);
		expect(text(l.unknown)).toContain("Whether the session still runs");
		expect(text(l.possible)).not.toMatch(/Pair this page|^(Prompt|Steer|Queue|Stop)/m);
		// The same when it closed before its first status was ever read.
		const unread = { workbench: "unknown", status: null, statusAt: null, paired: false } as const;
		const never = ledger(base({ ...unread, unreachable: true, closed: true }));
		expect(never.statement.before).toBe("This attachment closed.");
		expect(text(never.unknown)).not.toContain("got no answer");
	});

	it("names the worktree as read with Git, never as the agent's work, and says Git does not say who changed it", () => {
		const project = {
			repository: { label: "demo", root: "/r/demo", worktreeLabel: "demo", cwdRelative: "" },
			head: { kind: "branch", branch: "main", oid: "0".repeat(40) },
			changes: {
				state: "ready",
				counts: { staged: 2, unstaged: 1, untracked: 0, conflicted: 0, exact: true },
			},
			incomplete: [],
		} as unknown as Project;
		const l = ledger(base({ project: { kind: "ready", project } }));
		expect(text(l.known)).toContain("Worktree demo on main, read with Git: 2 staged · 1 unstaged.");
		expect(text(l.unknown)).toContain("Who changed the files in the worktree: Git does not say.");
		expect(text(l.known)).not.toMatch(/agent (changed|made|wrote)/i);
	});

	it("says a first workbench request that got no answer, and how to ask again, instead of 'reading'", () => {
		const l = ledger(base({ workbench: "unknown", status: null, statusAt: null, unreachable: true, paired: false }));
		expect(l.statement.before).toBe("No answer about a workbench.");
		expect(l.source).toContain("Unreachable is not ended.");
		expect(text(l.unknown)).toContain("Whether this server serves a live workbench");
		expect(text(l.possible)).toContain("Leave DEVELOP and come back to ask again");
		expect(JSON.stringify(l)).not.toContain("Reading the workbench");
	});

	it("reads the worktree as the bar does: clean only from an exact, complete list", () => {
		const project = (counts: Record<string, number | boolean>, incomplete: string[] = []) =>
			({
				repository: { label: "demo", root: "/r/demo", worktreeLabel: "demo", cwdRelative: "" },
				head: { kind: "branch", branch: "main", oid: "0".repeat(40) },
				changes: { state: "ready", counts: { staged: 0, unstaged: 0, untracked: 0, conflicted: 0, ...counts } },
				incomplete,
			}) as unknown as Project;
		const of = (p: Project) => text(ledger(base({ project: { kind: "ready", project: p } })).known);
		expect(of(project({ exact: true }))).toContain("read with Git: clean.");
		// A list cut at a limit with nothing in it is not a clean worktree.
		expect(of(project({ exact: false }))).toContain("read with Git: changes unknown.");
		expect(of(project({ exact: false }))).not.toContain("clean");
		expect(of(project({ exact: false, staged: 500 }))).toContain(
			"≥500 staged (the list was cut at a limit, so these are lower bounds)",
		);
		// Untracked files a repository hides are said to be hidden, never counted as none.
		expect(of(project({ exact: true }, ["untracked-hidden"]))).toContain(
			"clean (untracked files are hidden by this repository)",
		);
	});

	it("says a recording last recorded running is not a process", () => {
		const l = ledger(
			base({ recordings: { condition: "readable", loaded: 2, total: 5, states: { running: 1, detached: 1 } } }),
		);
		expect(text(l.known)).toContain("5 recorded sessions in this store (2 listed so far).");
		expect(text(l.unknown)).toContain("A recording is not a process.");
	});
});
