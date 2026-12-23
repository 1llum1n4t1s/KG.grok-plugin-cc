---
description: Delegate a concrete task to Grok Build. Use only when the user, or a skill the user started, asks for work to be delegated to Grok.
allowed-tools: Bash(bun:*)
---

Raw slash-command arguments: `$ARGUMENTS`. Require a concrete task and pass the user’s task text. Run `bun "--config=${CLAUDE_PLUGIN_ROOT}/config/bunfig.toml" --no-env-file "${CLAUDE_PLUGIN_ROOT}/scripts/grok-companion.mjs" task` once in the foreground, passing the task and explicit model or effort. This needs Bun 1.5.0 or later; if it is unavailable, report that and stop instead of falling back to Node.js. Use --write for requested edits; omit it for read-only work. When a skill or model invokes this command, an edit counts as requested only if the user asked for that change. Put options before the task, then `--`, then the task text as one separately quoted argument; for multiline text, write it to a UTF-8 file and pass --prompt-file <absolute-path> instead, then clean it up. Return completed stdout faithfully, and also return diagnostic lines from stderr (for example the notice that an explicit effort was not applied, or an incomplete-result diagnostic). To continue a conversation, use Grok itself.

Run in the user’s repository, allowing at least 600000 ms for a task. Report failure or timeout without claiming completion.
