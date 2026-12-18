import { randomBytes } from "node:crypto";

/**
 * The phrase that approves one asking of one operation on the controlling terminal. Its code is new each time it is
 * asked for, so a phrase read or typed for one request does not approve the same text sent again, or sent at another
 * attachment. What was approved is still bound by the payload digest in the authority proof, not by this code.
 * `attempt`: one governed assignment dispatch (ENDOPHASIA-DISPATCH-001); its code is made with the plan it approves and is
 * compared only with the answer to that plan's question, so it cannot approve another plan, attempt or target.
 */
export const endoApprovalPhraseV0 = (operation: "prompt" | "steer" | "stop" | "attempt"): string =>
	`APPROVE ${operation.toUpperCase()} ${randomBytes(3).toString("hex")}`;
