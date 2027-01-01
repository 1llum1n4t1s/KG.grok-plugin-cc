---
name: source-command-status
description: Show active and recent Grok jobs for this repository.
disable-model-invocation: true
---

# Grok job status

Read [the shared runtime contract](../../references/codex-runtime.md). Run the companion's `status` subcommand with `--json`: `bun "--config=<plugin-root>/config/bunfig.toml" --no-env-file <plugin-root>/scripts/grok-companion.mjs status [job-id] --json`. Without a job ID it lists the jobs of this session; add `--all` when the user wants every job of the repository. Add `--wait` with a job ID only when the user asks to wait, and `--timeout-ms <ms>` only when they give a limit. Report the job ID, kind, status, phase, elapsed time, summary, and any error. Do not start, cancel, or repeat a job.
