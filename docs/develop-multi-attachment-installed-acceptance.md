# Operator-run acceptance: joined Pi and Codex

**Not executed by the implementation crew.** Run this only after a separate operator approval for actual inference.
It is a bounded usability and attribution check on the installed configuration; it does not rerun C4, change its
criterion, qualify a model, or replace the provider-free acceptance matrix.

## Prepare and set a limit

Use the revision under review and the operator's existing executable and provider configuration, in two disposable
working directories. Confirm the intended installed Pi and Codex versions and model IDs before starting. Do not
change the default checkouts, account settings, running model server/router, or load/unload a model for this check.
Stop if either model is not already available at its intended endpoint. In particular, an ordinary installed Pi launch
must not be described as having exact Studio Stop unless its own workbench advertises the native run guard.

Allow at most 10 minutes, one initial short prompt per attachment, and one short Pi follow-up or steer. Disable tools
on the Pi launch for this check. Codex runs with the existing conservative App Server policy and read-only sandbox;
decline any unplanned native approval. Never bypass the terminal or ask for a command, edit or network call.

Prepare the fresh shared root and one private listener as in the [local quick-start](designs/develop-studio-multi-attachment.md#local-quick-start).
Set these variables in the appropriate terminals to the values already in use: `PI_PROVIDER`, `PI_MODEL` (the installed
Turnstone Lambda model ID), `CODEX_MODEL`, `PI_WORKTREE`, `CODEX_WORKTREE`, `STORE` and `JOIN`. Do not put keys,
cookies or provider tokens in a command history or report. Execute the same built tool in all terminals:

```sh
endo develop --root "$STORE" --cwd "$PI_WORKTREE" --join "$JOIN" \
  --provider "$PI_PROVIDER" --model "$PI_MODEL" --tools none

endo develop --harness codex --mode strict --sandbox read-only --ephemeral \
  --root "$STORE" --cwd "$CODEX_WORKTREE" --join "$JOIN" --model "$CODEX_MODEL"
```

## Observe three operator actions

1. Pair from each terminal's own code. Use two synthetic, distinct prompts that ask for a short text-only response.
   Never paste source from a real task. Put Codex in Strict; confirm its prompt visibly waits for the attached terminal.
   Verify a Pi pairing does not enable Codex. Compare explicit read and control targets before approving the prompts.
2. If both runs really overlap, type `control` in the Codex terminal and redeem that attachment's code to arm
   only its configured authority. Request exact Codex Stop in Studio, without changing Pi's target. Record the native
   turn identifier or a redacted stable reference, the initial acknowledgement, and the subsequently classified
   outcome. Require confirmation for that turn before attempting the one Pi follow-up or steer. A run that completes
   normally, unknown Stop, Pi already idle, or an unavailable capability is **NOT DEMONSTRATED** for sibling progress;
   do not extend the run budget or retry a mutation to manufacture overlap.
3. Detach one terminal with `unjoin`. Verify its browser grant or retained session cannot be used, the healthy
   attachment remains readable, and the detached attachment's shared-root recording is read-only. Then close both
   terminal launches and Studio normally. Note teardown findings instead of killing unrelated processes.

Keep the exact revision, versions, effective profiles, only the necessary redacted request references and outcomes,
and observed limitations. Do not collect raw prompts, cookies, pairing codes, capability URLs, or installation data.
One observed run is installed-provider smoke evidence (L6); do not label it sustained use or C4.
