---
name: grok-cli-runtime
description: Run a foreground Grok companion task.
user-invocable: false
---

Run node "${CLAUDE_PLUGIN_ROOT}/scripts/grok-companion.mjs" task once in the foreground. On Windows, macOS, and Linux, use `bun "--config=${CLAUDE_PLUGIN_ROOT}/config/bunfig.toml" --no-env-file` instead of `node` when Bun 1.4.5 or later is available; Node.js 22 or later remains supported. Pass the concrete task, an explicit model or effort when requested, and --write only for requested edits. Put options before the task, then `--`, then the task text as one separately quoted argument; for multiline text, use --prompt-file <absolute-path> with a UTF-8 file and clean it up afterwards. Return completed stdout faithfully, also return diagnostic lines from stderr (for example the notice that an explicit effort was not applied, or an incomplete-result diagnostic), and report failure. Grok itself owns conversation continuation; plugin task resumption is unavailable.
