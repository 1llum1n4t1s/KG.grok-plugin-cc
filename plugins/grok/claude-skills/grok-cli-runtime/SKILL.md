---
name: grok-cli-runtime
description: Run or continue a Grok companion task.
user-invocable: false
---

Run `bun "--config=${CLAUDE_PLUGIN_ROOT}/config/bunfig.toml" --no-env-file "${CLAUDE_PLUGIN_ROOT}/scripts/grok-companion.mjs" task` once in the foreground. This needs Bun 1.5.0 or later; if it is unavailable, report that and stop instead of falling back to Node.js. Pass the concrete task, an explicit model or effort when requested, and --write only for requested edits. Put options before the task, then `--`, then the task text as one separately quoted argument; for multiline text, use --prompt-file <absolute-path> with a UTF-8 file and clean it up afterwards. Return completed stdout faithfully, also return diagnostic lines from stderr (for example the notice that an explicit effort was not applied, or an incomplete-result diagnostic), and report failure. To continue an earlier task, add `--resume` (optionally followed by a job ID or Grok session ID); `--fresh` states that a new session is wanted. A continued session is read-only again unless --write is given. With `--background` the companion returns a job ID at once; `status <job-id>` and `result <job-id>` show it later. Use --background only when the request asks for it.
