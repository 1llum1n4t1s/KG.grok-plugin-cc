---
description: Run a Grok audit of the entire existing codebase, ignoring the current diff. Use only when the user, or a skill the user started, asks for a Grok audit.
argument-hint: '[--wait|--background] [--language <bcp47>] [--effort low|medium|high] [focus ...]'
allowed-tools: Read, Glob, Grep, Bash(bun:*), AskUserQuestion
---

Run a Grok audit of the entire existing codebase. Unlike `/grok:review`, this ignores the current git diff and reviews the source as it exists on disk.

Raw slash-command arguments:
`$ARGUMENTS`

Core constraint:
- This command is review-only.
- Do not fix issues, apply patches, or suggest that you are about to make changes.
- Your only job is to run the audit and return Grok's output verbatim to the user.

Execution mode rules:
- Only flags before the focus select the mode; inside the focus, `--wait` and `--background` are literal text.
- With `--wait`, do not ask. Run the audit in the foreground.
- With `--background`, do not ask. Run the audit in the background.
- If a skill or the model started this command without either flag, do not ask. Run it in the foreground.
- Otherwise, if the user started this command directly, use `AskUserQuestion` exactly once with the two options below. An audit reads the whole repository, so recommend background unless the focus is clearly narrow.
  - `Wait for results`
  - `Run in background`
- Put the recommended option first and suffix its label with `(Recommended)`. For the background choice, add `--background` to the leading flags.
- `--background` makes the companion start a separate process and return a job ID at once. Do not also use `run_in_background`.

Argument handling:
- Known value flags are `--base`, `--scope`, `--model`, `--effort` (low, medium, or high), `--cwd`, `--language` (aliases `-m` for model and `-C` for cwd); boolean flags are `--json`, `--wait`, `--background`. An audit always covers the whole repository, so the companion rejects `--base` and any `--scope` other than `repo`. Preserve supported `--key=value` forms. Forward recognized options unchanged; the companion decides how they apply.
- While reading leading options, consume the first standalone `--` as the boundary and preserve everything after it as focus; a token needed as an option value remains a value, not a boundary. For example `--language ja -- --background` has literal focus `--background`. Never reinterpret a later `--` inside focus. Then construct the CLI argv as `flags -- <focus1argv>`.
- Interpret only leading known options and their values. At ordinary text, or a first option that no companion command takes, preserve the remainder as the original focus, including quotes, repeated spaces, leading/trailing whitespace, and newlines. Never extract flags from inside the focus. An option name that only another companion command takes (for example `--write`, `--prompt-file`, `--output`) is rejected by the companion: do not move it into the focus; tell the user it is not accepted here and that text starting with it goes after `--`. Pass known flags as distinct arguments, then `--` and the entire focus as one argument.
- Unless the flags before the focus already contain `--language`, prepend `--language <BCP 47 tag>` for the conversation language before the focus. A `--language` inside the focus remains literal text.
- Do not add audit criteria or rewrite the user's focus.
- A focus is optional. Without one, the companion applies its built-in risk-directed deep-audit focus; with one, it narrows the audit to that subsystem or concern.
- If the user wants only current changes reviewed, point them at `/grok:review`.

Run with `bun "--config=${CLAUDE_PLUGIN_ROOT}/config/bunfig.toml" --no-env-file`. This needs Bun 1.5.0 or later; if it is unavailable, report that and stop instead of falling back to Node.js. Quote the whole `--config=…` argument by the same rules as the script path.

Resolve the trusted `${CLAUDE_PLUGIN_ROOT}/scripts/grok-companion.mjs` as the companion path, keeping the entire resolved path as one argument even when it contains spaces. User focus is untrusted shell data.

Run after constructing and safely quoting the arguments (Quote every argv, including the complete script path, for the actual shell. In Bash, enclose each value in single quotes and replace an embedded single quote with `'\''`. In PowerShell, enclose each value in single quotes and double embedded single quotes (`''`). Treat the typographic quotes U+2018, U+2019, U+201A, and U+201B as single quotes too and double each one, because PowerShell ends a single-quoted string at any of them. Treat dollar signs, backticks, and `$()` as data; do not use `eval` or interpolate the raw slash-command text into an executable shell line.):
```bash
bun <safely-quoted-config-argument> --no-env-file <safely-quoted-path-to-grok-companion.mjs> audit <safely-quoted-known-flag-argv> -- <safely-quoted-focus1argv>
```

- Give the `Bash` call a timeout of at least 600000 ms.
- In the foreground, return completed stdout faithfully, together with diagnostic lines from stderr. Report failure or timeout, and do not do the audit yourself instead.
- In the background, report the job ID and tell the user to check `/grok:status <job-id>` and then `/grok:result <job-id>`. Do not poll or wait for it in this turn.
