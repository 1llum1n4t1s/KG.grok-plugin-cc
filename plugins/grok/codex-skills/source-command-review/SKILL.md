---
name: source-command-review
description: Ask Grok to review working-tree changes or a branch diff, read-only.
disable-model-invocation: true
---

# Grok code review

Read [the shared runtime contract](../../references/codex-runtime.md), then invoke the companion's
`review` subcommand. This workflow is review-only: do not fix findings or edit files.

- Accept `--base <ref>`, `--scope auto|working-tree|branch`, `--language <bcp47>`, `--effort low|medium|high`, and optional focus text.
- `working-tree` covers staged, unstaged, and untracked changes, and `branch` covers committed changes; `auto` picks `working-tree` when there are uncommitted changes. Files that could not be included are named in the output: keep that notice. Use `grok:source-command-audit` for a whole-repository review.
- Run in the foreground unless the user asked for `--background`; only flags before the focus select the mode, and within focus both are literal text.
- Unless supplied, add `--language` for the conversation language before the focus text.
- Preserve the user's target flags and focus text exactly.
- While reading leading options, consume the first standalone `--` as the boundary and preserve everything after it as focus; a token needed as an option value remains a value, not a boundary. For example `--language ja -- --background` has literal focus `--background`. Never reinterpret a later `--` inside focus. Then construct the CLI argv as `flags -- <focus1argv>`.
- Interpret only leading known options and their values; ordinary text, or a first option that no companion command takes, starts the original focus. Never extract flags from inside it. An option name that only another companion command takes (for example `--write`, `--prompt-file`, `--output`) is rejected by the companion: do not move it into the focus; tell the user it is not accepted here and that text starting with it goes after `--`. Pass each target flag as a distinct argument, followed by `--` and the entire focus as one argument, for example `review --language ja -- <focus1argv>`. Preserve quotes, repeated spaces, newlines, and trailing whitespace in that focus argument.
- Run `bun "--config=<plugin-root>/config/bunfig.toml" --no-env-file <plugin-root>/scripts/grok-companion.mjs review <arguments>` as specified in the shared runtime contract.
- Allow at least 600 seconds for a foreground run and wait silently on that process until it completes. In the background, return the job ID and do not poll.
- Return completed stdout faithfully. Report failure or timeout.
