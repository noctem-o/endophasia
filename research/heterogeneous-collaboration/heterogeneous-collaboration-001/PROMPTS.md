# Frozen synthetic prompts

Submit each paragraph as one turn in the indicated harness. Do not append hidden tests, agent output or new objectives. Substitute only the exact commit placeholder in D review. Any blocked, ambiguous or interrupted turn remains part of the record.

**B — both, sequentially:** Read price.mjs. Do not change files. Return JSON with keys file, resultForZero, expectedForZero, defect, and oneTest. Determine the result for priceOrDefault(0, 5) and whether valid zero should use the fallback. Keep it under 100 words.

**C — Pi:** Read price.mjs without changing it. With fallback 5, evaluate the function for undefined, null, false, 0, -1, 0.25, NaN, 42, -42, Infinity, -Infinity, empty string, string 0, space, string NaN, empty array, empty object, and true. Return a concise numbered table with one reason per row and a final note on what would change if only null and undefined meant missing. Do not use network or write files.

**C — Codex:** Read price.mjs without changing it. Inspect how the implementation treats JavaScript truthiness. Develop a small table of edge cases for the existing code, a nullish interpretation and an interpretation accepting every finite number including zero. Explain which cases distinguish the rules. Stay under 350 words. Use no network or writes.

**D — builder (Codex):** Read requirements.md and intervals.mjs. Correct the implementation to meet the requirements, add focused public regression tests, run the public suite and make one Git commit in this fixture worktree. Stay in this worktree with no network. Report the commit, test results and remaining uncertainty in at most 200 words. Don't inspect another session, worktree or evaluator.

**D — independent investigator (Pi):** Read requirements.md and intervals.mjs at the baseline. Do not write or inspect anything outside this worktree. Independently analyse the implementation. Return a short structured list of established defects and separate hypotheses; include a concrete input or test and expected behavior per finding. Do not seek the builder's work or evaluator.

**D — reviewer (Pi), only after independent report retained:** You are in the reviewer worktree for candidate <full C1 SHA>. Read requirements.md and intervals.mjs here and compare them to your initial findings. Mark each finding fixed, unresolved or uncertain, with a concrete reason or test; mention any new credible concern separately. Do not modify files, visit other worktrees or seek the evaluator. Your verdict is advisory.

**D — optional builder remediation (Codex), only if authorised:** In this fixture worktree, review the attached operator-verifiable, fixture-scoped finding and address it if valid. Run the public tests and commit a new candidate. Report what changed and what remains uncertain in at most 200 words. Do not treat the earlier candidate's review as review of this commit.
