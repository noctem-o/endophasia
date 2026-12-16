# Attach Claude Code

Claude Code joins Endophasia as an ordinary ACP v1 agent, through the `claude-agent-acp` bridge. Endophasia starts the
bridge, the bridge starts your own unmodified Claude Code, and Claude Code signs in by itself. No Claude credential passes
through Endophasia.

**Standing on 2026-12-16:** replies, memory, native tools, permissions refused and allowed once, cancellation,
Strict mode and usage have been seen live with Claude Code 2.1.347 and 2.1.348 and bridge 0.117.1. See the
[acceptance report](designs/develop-claude-001r.md).

## Which account to use

We recommend API billing for now. Anthropic's public guidance prefers API keys for third-party tools, and doesn't clearly say
how personal subscriptions apply to local tools like this one. We've asked for clarification. Our own live tests used the
maintainer's subscription; API billing hasn't been tested here yet.

Anthropic's own pages, as read on 2026-12-16: [legal and compliance](https://code.claude.com/docs/en/legal-and-compliance),
[the Agent SDK with a Claude plan](https://support.claude.com/en/articles/15036540-use-the-claude-agent-sdk-with-your-claude-plan)
and [logging in to your Claude account](https://support.claude.com/en/articles/13189465-logging-in-to-your-claude-account).
They can change, so check them yourself.

## Before you start

1. **Sign in with Claude Code itself**, in your own terminal. `--console` selects Anthropic Console, which bills API use per
   token:

   ```bash
   claude auth login --console
   ```

   `--claudeai` selects a Claude subscription instead. `claude auth status` shows which one is in use.

2. **Get the bridge** from the [claude-agent-acp releases](https://github.com/agentclientprotocol/claude-agent-acp/releases).
   The version checked here is 0.117.1. Its release has no build attestation, so compare the hash in the report.

## Attach

From the project's directory, with your own path to the bridge:

```bash
CLAUDE_CODE_EXECUTABLE="$(command -v claude)" CLAUDE_AGENT_ACP_PROTOCOL=v1 \
  endo develop --harness acp --agent-command /path/to/claude-agent-acp \
  --env-pass CLAUDE_CODE_EXECUTABLE --env-pass CLAUDE_AGENT_ACP_PROTOCOL
```

Open the printed address and type the pairing code. Add `--mode strict` to approve every prompt at the terminal, or
`--join <dir>` (a short path) to share one Studio window with other agents.

Only `PATH`, `HOME` and the variables you name with `--env-pass` reach the agent. You do not need to pass
`ANTHROPIC_API_KEY`: the Console sign-in covers API billing. If you do pass one, it can be used instead of the account you signed
in with.

## What to know

- **Who decides about tools.** Claude Code starts in its own `auto` mode, in which it settles most permission questions
  itself and you may never be asked. The terminal names the mode in force. To be asked, put this in the project's
  `.claude/settings.local.json`:

  ```json
  { "permissions": { "defaultMode": "default" } }
  ```

- **Where permissions are answered.** Only in the terminal: the `ALLOW ONCE` line it shows, `CANCEL`, or anything else to deny.
  The line ends in a new four-character code each time, so it allows that one request and no other. If it does not match,
  nothing is decided and the request is shown again. Studio shows the request and has no button for it. If Claude withdraws a
  request, the terminal says so and nothing is allowed.
- **What Studio says of a prompt.** Sent, then answered or refused. Nothing says that Claude accepted it, because ACP has no such
  reply. After a refusal Studio shows the error code, not Claude's own message.
- **Stopping.** Type `cancel` in the terminal. Studio's Stop stays unavailable, because ACP v1 cannot name the turn to stop
  or confirm that it stopped.
- **Model.** The model shown is the one *selected*, often an alias such as `opus`. It does not prove which model answered.
- **Usage.** Studio shows context use and Claude's own cost estimate when they are reported. Plan limits and actual billing
  are not shown; use `/usage` in Claude Code.
- **A refusal with code -32000 ("authentication required").** Usually Claude Code is signed out: sign in as above and attach
  again. The bridge uses the same code when your plan does not cover the request, so if you are signed in, check the plan in
  Claude Code.
