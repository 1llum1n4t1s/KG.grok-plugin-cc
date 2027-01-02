---
name: source-command-adversarial-review
description: Read-only Grok review challenging the approach, design, and ship-or-no-ship decision.
disable-model-invocation: true
---

# Grok adversarial review

Read [the shared runtime contract](../../references/codex-runtime.md), then invoke the companion's
`adversarial-review` subcommand. This workflow is review-only: do not fix findings or edit files.

- Accept the same flags as `grok:source-command-review` and preserve any focus text exactly.
- It selects the same targets and reports files it could not include in the same way. Use `grok:source-command-audit` for a whole-repository review.
- Run in the foreground unless the user asked for `--background`; only flags before the focus select the mode, and within focus both are literal text.
- Unless supplied, add `--language` for the conversation language before the focus text.
- Do not weaken or supplement the adversarial framing.
- While reading leading options, consume the first standalone `--` as the boundary and preserve everything after it as focus; a token needed as an option value remains a value, not a boundary. For example `--language ja -- --background` has literal focus `--background`. Never reinterpret a later `--` inside focus. Then construct the CLI argv as `flags -- <focus1argv>`.
- Interpret only leading known options and their values; ordinary text, or a first option that no companion command takes, starts the original focus. Never extract flags from inside it. An option name that only another companion command takes (for example `--write`, `--prompt-file`, `--output`) is rejected by the companion: do not move it into the focus; tell the user it is not accepted here and that text starting with it goes after `--`. Pass each target flag as a distinct argument, followed by `--` and the entire focus as one argument, for example `adversarial-review --language ja -- <focus1argv>`. Preserve quotes, repeated spaces, newlines, and trailing whitespace in that focus argument.
- Run `bun "--config=<plugin-root>/config/bunfig.toml" --no-env-file <plugin-root>/scripts/grok-companion.mjs adversarial-review <arguments>` as specified in the shared runtime contract.
- Allow at least 600 seconds for a foreground run and wait silently on that process until it completes. In the background, return the job ID and do not poll.
- Return completed stdout faithfully. Report failure or timeout.
