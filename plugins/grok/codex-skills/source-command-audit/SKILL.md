---
name: source-command-audit
description: Ask Grok for a read-only audit of the entire repository, independent of the current diff.
disable-model-invocation: true
---

# Grok repository audit

Read [the shared runtime contract](../../references/codex-runtime.md), then invoke the companion's
`audit` subcommand. This workflow is review-only: do not fix findings or edit files.

- Accept `--language <bcp47>`, `--effort low|medium|high`, and optional focus text.
- Run in the foreground unless the user asked for `--background`; only flags before the focus select the mode, and within focus both are literal text.
- Unless supplied, add `--language` for the conversation language before the focus text.
- Preserve every other flag and the focus text exactly. Do not add audit criteria the user did not
  request.
- When no focus text is supplied, let the companion apply its built-in risk-directed deep-audit
  focus. An explicit focus narrows that deep audit to the requested subsystem or concern.
- While reading leading options, consume the first standalone `--` as the boundary and preserve everything after it as focus; a token needed as an option value remains a value, not a boundary. For example `--language ja -- --background` has literal focus `--background`. Never reinterpret a later `--` inside focus. Then construct the CLI argv as `flags -- <focus1argv>`.
- Interpret only leading known options and their values; ordinary text, or a first option that no companion command takes, starts the original focus. Never extract flags from inside it. An option name that only another companion command takes (for example `--write`, `--prompt-file`, `--output`) is rejected by the companion: do not move it into the focus; tell the user it is not accepted here and that text starting with it goes after `--`. Pass each target flag as a distinct argument, followed by `--` and the entire focus as one argument, for example `audit --language ja -- <focus1argv>`. Preserve quotes, repeated spaces, newlines, and trailing whitespace in that focus argument.
- Run `bun "--config=<plugin-root>/config/bunfig.toml" --no-env-file <plugin-root>/scripts/grok-companion.mjs audit <arguments>` as specified in the shared runtime contract.
- Allow at least 600 seconds for a foreground run and wait silently on that process until it completes. In the background, return the job ID and do not poll.
- Return completed stdout faithfully. Report failure or timeout.
