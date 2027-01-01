---
description: Check Grok Build installation and authentication. Use only when the user, or a skill the user started, asks for this check, or when another Grok command reports a setup problem.
argument-hint: '[--enable-review-gate|--disable-review-gate]'
allowed-tools: Bash(bun:*)
---

Run `bun "--config=${CLAUDE_PLUGIN_ROOT}/config/bunfig.toml" --no-env-file "${CLAUDE_PLUGIN_ROOT}/scripts/grok-companion.mjs" setup` and report all checks faithfully, including the available models, the default model, and the plan usage or the note that it is unavailable. This needs Bun 1.5.0 or later; if it is unavailable, report that and stop instead of falling back to Node.js. Follow the helper’s install and login guidance; do not install or authenticate automatically.

If the arguments (`$ARGUMENTS`) contain `--enable-review-gate` or `--disable-review-gate`, pass that flag to the same command. The gate is off by default and applies to this repository only. While it is on, Grok reviews the last turn each time Claude stops and can ask Claude to keep working, which uses Grok quota. Never turn it on unless the user asked for it.

Run in the user’s repository, allowing at least 600000 ms for a task. Report failure or timeout without claiming completion.
