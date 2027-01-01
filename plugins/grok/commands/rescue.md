---
description: Delegate a concrete task to Grok Build, or continue the previous one. Use only when the user, or a skill the user started, asks for work to be delegated to Grok.
argument-hint: '[--background|--wait] [--resume [id]|--fresh] [--write] [--model <model>] [--effort low|medium|high] [--prompt-file <path> | task ...]'
allowed-tools: Bash(bun:*), AskUserQuestion
---

Raw slash-command arguments: `$ARGUMENTS`. Require a concrete task, given either as text or as `--prompt-file <path>`, and pass it unchanged. Only `--resume` may come without a task; Grok then continues from where that session stopped.

Choose the session first:

- With `--resume`, `--resume-last`, or `--fresh`, do not ask. Forward the flag as given. `--resume` may be followed by a job ID or a Grok session ID from `/grok:status`.
- If a skill or the model started this command without one of these flags, do not ask. Start a new session.
- Otherwise run `bun "--config=${CLAUDE_PLUGIN_ROOT}/config/bunfig.toml" --no-env-file "${CLAUDE_PLUGIN_ROOT}/scripts/grok-companion.mjs" task-resume-candidate --json`. If it reports `available: true`, use `AskUserQuestion` exactly once with the choices `Continue current Grok session` and `Start a new Grok session`. Put the first one first and mark it `(Recommended)` when the request is clearly a follow-up such as "continue", "keep going", or "apply the top fix"; otherwise recommend the new session. Add `--resume` or `--fresh` according to the answer. If it reports `available: false`, do not ask.

Then run `bun "--config=${CLAUDE_PLUGIN_ROOT}/config/bunfig.toml" --no-env-file "${CLAUDE_PLUGIN_ROOT}/scripts/grok-companion.mjs" task` once in the foreground, passing the task and explicit model or effort. With `--background`, forward the flag: the companion starts a separate process and returns a job ID at once, so report the ID and `/grok:status <job-id>` and do not poll. Do not also use `run_in_background`. This needs Bun 1.5.0 or later; if it is unavailable, report that and stop instead of falling back to Node.js.

Use --write for requested edits; omit it for read-only work. When a skill or model invokes this command, an edit counts as requested only if the user asked for that change. A continued session is read-only again unless this request also has --write. Put options before the task, then `--`, then the task text as one separately quoted argument; for multiline text, write it to a UTF-8 file and pass --prompt-file <absolute-path> instead, then clean it up. When the arguments already contain `--prompt-file <path>`, that file is the task: forward the path as given, do not ask for a task or rewrite the file, and do not delete it, because whoever passed it owns the cleanup. A relative path is resolved against the working directory. If task text is given as well, the companion uses only the file, so say that the text was ignored. Return completed stdout faithfully, and also return diagnostic lines from stderr (for example the notice that an explicit effort was not applied, or an incomplete-result diagnostic).

Run in the user’s repository, allowing at least 600000 ms for a task. Report failure or timeout without claiming completion, and do not do the task yourself instead.
