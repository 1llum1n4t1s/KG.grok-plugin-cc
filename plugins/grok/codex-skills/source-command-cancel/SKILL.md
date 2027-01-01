---
name: source-command-cancel
description: Cancel an active background Grok job in this repository.
disable-model-invocation: true
---

# Cancel a Grok job

Read [the shared runtime contract](../../references/codex-runtime.md). Run `bun "--config=<plugin-root>/config/bunfig.toml" --no-env-file <plugin-root>/scripts/grok-companion.mjs cancel [job-id]`. A job ID is required when more than one job is running. Report the output faithfully, and keep the warning if it says that the process could not be confirmed to have stopped. Do not stop any process in another way.
