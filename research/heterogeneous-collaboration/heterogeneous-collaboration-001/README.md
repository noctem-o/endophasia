# Installed-harness acceptance and heterogeneous collaboration 001

This is an operator-mediated experiment over Endophasia's existing Pi, Codex, E4, Studio and Coordinator surfaces. It does not install services, dispatch prompts, grant approvals, migrate a store or measure activation capture.

The live study stopped in Phase B. Installed Pi attachment and local model startup worked twice, but neither trial recorded an approved prompt or inference. No Codex inference, live E4 validation, or collaboration pilot ran. See [results](RESULTS.md) before using the conditional later-stage instructions.

At the pinned Endophasia checkout, run `npm ci --no-audit --no-fund && npm run build`. From this directory, `RUN=$(python3 trial.py prepare)` makes three disposable fixture repositories, linked worktrees, an empty legacy root and isolated Pi configuration in a new 0700 directory under `~/.capy/work`. Use `python3 trial.py argv "$RUN" b-pi` (or `b-codex`, `c`, `c-reopen`, `d`) to print the exact commands without starting anything.

Do not run `trial.py live` without the recorded gate approval in [PROTOCOL.md](PROTOCOL.md). Every live invocation belongs in the operator's requested terminal. Type no prompt on the operator's behalf and do not use tmux's input-injection or capture commands. A dedicated socket gives the two simultaneous harnesses independent controlling terminals in the same requested terminal; switch windows with Ctrl-B then N/P. Only the operator uses the strict workbench terminal and paired page, and a separate read-only Studio has no live control.

Keep the trial root after shutdown, including all unsuccessful phases. [ACCEPTANCE.md](ACCEPTANCE.md) fixes the criteria; [acceptance.json](acceptance.json) records statuses. Never commit the trial root or its key, configuration, raw transcripts, HTTP/server logs, screenshots with private content or local process identifiers.
