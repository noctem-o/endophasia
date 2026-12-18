/**
 * The confirmation of one native permission request on the controlling terminal, shared by the ACP and Codex commands.
 *
 * A fixed phrase answers whichever request the terminal is asking about when Enter arrives. Requests replace each other
 * without the operator's doing (the agent withdraws one, a turn ends, a stop takes the terminal), so a line typed for one
 * request could allow the next. Each time a request is shown it therefore gets a code of its own, and only the line that
 * carries that code allows it. A code works for one showing: an answer, a withdrawal or a new showing ends it, and no code
 * is given out twice by one terminal.
 *
 * Only allowing needs the code. `CANCEL` and a plain refusal allow nothing, so they stay as short as they were.
 */

import { randomInt } from "node:crypto";

/** Lower case, with no character that reads as another. */
const CODE_ALPHABET = "23456789abcdefghjkmnpqrstuvwxyz";
const CODE_LENGTH = 4;
/** How many codes to try for one showing. Nearly a million exist, so this many repeats mean the source is broken. */
const MAX_CODE_TRIES = 1_000;

/** A short code for one question on the terminal. */
export function terminalShortCodeV0(): string {
	let out = "";
	for (let i = 0; i < CODE_LENGTH; i += 1) out += CODE_ALPHABET[randomInt(0, CODE_ALPHABET.length)]!;
	return out;
}

/** `unbound`: the line was meant to allow something, but not this showing of this request. It decides nothing. */
export type TerminalPermissionAnswerV0 = "accept" | "cancel" | "decline" | "unbound";

export interface TerminalPermissionConfirmationV0 {
	/** The exact line that allows the request this was issued for. */
	readonly phrase: string;
	/** What a typed line means for this request. Whatever it means, the code is used up. */
	read(line: string): TerminalPermissionAnswerV0;
	/** The request is no longer being asked about: its code allows nothing from here on. */
	end(): void;
}

/** What the terminal says when a line was meant to allow something but did not name the request on screen. */
export const TERMINAL_PERMISSION_UNBOUND_V0 =
	"\nThat answer does not carry this request's code, so it decided nothing. The request is still waiting, with a new code:\n";

export class TerminalPermissionConfirmationsV0 {
	readonly #issued = new Set<string>();
	readonly #newCode: () => string;

	constructor(newCode: () => string = terminalShortCodeV0) {
		this.#newCode = newCode;
	}

	/** A new code for one showing of one request. */
	issue(): TerminalPermissionConfirmationV0 {
		let code = this.#newCode();
		for (let tries = 1; this.#issued.has(code); tries += 1) {
			// A handler that throws allows nothing: the request is cancelled.
			if (tries === MAX_CODE_TRIES) throw new Error("no new code could be found for this request");
			code = this.#newCode();
		}
		this.#issued.add(code);
		const phrase = `ALLOW ONCE ${code}`;
		let live = true;
		return {
			phrase,
			read: (line) => {
				const answer = line.trim();
				const accepted = live && answer === phrase;
				live = false;
				if (accepted) return "accept";
				if (answer === "CANCEL") return "cancel";
				// Also the end of a line whose beginning was dropped with the request it was typed for.
				const last = answer.split(/\s+/).at(-1)!;
				return /^allow\b/i.test(answer) || this.#issued.has(last) ? "unbound" : "decline";
			},
			end: () => {
				live = false;
			},
		};
	}
}
