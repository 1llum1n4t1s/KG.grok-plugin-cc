---
name: source-command-result
description: Show the stored final output of a finished Grok job.
disable-model-invocation: true
---

# Grok job result

Read [the shared runtime contract](../../references/codex-runtime.md). Run `bun "--config=<plugin-root>/config/bunfig.toml" --no-env-file <plugin-root>/scripts/grok-companion.mjs result [job-id]`. Without a job ID it returns the latest finished job of this session. Return the stored output in full without summarizing it, including findings, file paths, line numbers, and error messages. If the job is still running, say so and do not poll.
