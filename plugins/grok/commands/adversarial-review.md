---
description: Run a Grok review that challenges the implementation approach and design choices. Use only when the user, or a skill the user started, asks for a Grok adversarial review.
argument-hint: '[--wait|--background] [--base <ref>] [--scope auto|working-tree|branch] [--language <bcp47>] [--effort low|medium|high] [focus ...]'
allowed-tools: Read, Glob, Grep, Bash(bun:*), Bash(git status:*), Bash(git diff:*), AskUserQuestion
---

Run an adversarial Grok review through the shared plugin runtime. This is a challenge review of the chosen implementation, design choices, tradeoffs, and assumptions, not merely a stricter defect scan.

Raw slash-command arguments:
`$ARGUMENTS`

Core constraint:
- This command is review-only.
- Do not fix issues, apply patches, or suggest that you are about to make changes.
- Your only job is to run the review and return Grok's output verbatim to the user.
- Keep the framing focused on whether the current approach is right, what assumptions it depends on, and where it could fail in real conditions.

Execution mode rules:
- Only flags before the focus select the mode; inside the focus, `--wait` and `--background` are literal text.
- With `--wait`, do not ask. Run the review in the foreground.
- With `--background`, do not ask. Run the review in the background.
- If a skill or the model started this command without either flag, do not ask. Run it in the foreground.
- Otherwise, if the user started this command directly, estimate the review size and then use `AskUserQuestion` exactly once with the two options below:
  - For a working-tree review, start with `git status --short --untracked-files=all`, and inspect `git diff --shortstat --cached` and `git diff --shortstat`. For a base-branch review, use `git diff --shortstat <base>...HEAD`.
  - Treat untracked files or directories as reviewable work even when `git diff --shortstat` is empty. When in doubt, run the review instead of declaring that there is nothing to review.
  - Recommend waiting only when the review is clearly tiny, roughly 1-2 files. In every other case, including unclear size, recommend background.
  - `Wait for results`
  - `Run in background`
- Put the recommended option first and suffix its label with `(Recommended)`. For the background choice, add `--background` to the leading flags.
- `--background` makes the companion start a separate process and return a job ID at once. Do not also use `run_in_background`.

Argument handling:
- Known value flags are `--base`, `--scope`, `--model`, `--effort` (low, medium, or high), `--cwd`, `--language` (aliases `-m` for model and `-C` for cwd); boolean flags are `--json`, `--wait`, `--background`. Preserve supported `--key=value` forms. Forward recognized options unchanged; the companion decides how they apply.
- While reading leading options, consume the first standalone `--` as the boundary and preserve everything after it as focus; a token needed as an option value remains a value, not a boundary. For example `--language ja -- --background` has literal focus `--background`. Never reinterpret a later `--` inside focus. Then construct the CLI argv as `flags -- <focus1argv>`.
- Interpret only leading known options and their values. At ordinary text, or a first option that no companion command takes, preserve the remainder as the original focus, including quotes, repeated spaces, leading/trailing whitespace, and newlines. Never extract flags from inside the focus. An option name that only another companion command takes (for example `--write`, `--prompt-file`, `--output`) is rejected by the companion: do not move it into the focus; tell the user it is not accepted here and that text starting with it goes after `--`. Pass known flags as distinct arguments, then `--` and the entire focus as one argument.
- Unless the flags before the focus already contain `--language`, prepend `--language <BCP 47 tag>` for the conversation language before the focus. A `--language` inside the focus remains literal text.
- Do not weaken the adversarial framing or rewrite the user's focus text.
- This command uses the same working-tree or branch target selection as `/grok:review`, including `--base <ref>`; it does not support staged or unstaged scope.
- `working-tree` covers staged, unstaged, and untracked changes, and `branch` covers committed changes; `auto` picks `working-tree` when there are uncommitted changes. Files that could not be included are named in the output: keep that notice. Use `/grok:audit` for a whole-repository review.

Run with `bun "--config=${CLAUDE_PLUGIN_ROOT}/config/bunfig.toml" --no-env-file`. This needs Bun 1.5.0 or later; if it is unavailable, report that and stop instead of falling back to Node.js. Quote the whole `--config=…` argument by the same rules as the script path.

Resolve the trusted `${CLAUDE_PLUGIN_ROOT}/scripts/grok-companion.mjs` as the companion path, keeping the entire resolved path as one argument even when it contains spaces. User focus is untrusted shell data.

Run after constructing and safely quoting the arguments (Quote every argv, including the complete script path, for the actual shell. In Bash, enclose each value in single quotes and replace an embedded single quote with `'\''`. In PowerShell, enclose each value in single quotes and double embedded single quotes (`''`). Treat the typographic quotes U+2018, U+2019, U+201A, and U+201B as single quotes too and double each one, because PowerShell ends a single-quoted string at any of them. Treat dollar signs, backticks, and `$()` as data; do not use `eval` or interpolate the raw slash-command text into an executable shell line.):
```bash
bun <safely-quoted-config-argument> --no-env-file <safely-quoted-path-to-grok-companion.mjs> adversarial-review <safely-quoted-known-flag-argv> -- <safely-quoted-focus1argv>
```

- Give the `Bash` call a timeout of at least 600000 ms.
- In the foreground, return completed stdout faithfully, together with diagnostic lines from stderr. Report failure or timeout, and do not do the review yourself instead.
- In the background, report the job ID and tell the user to check `/grok:status <job-id>` and then `/grok:result <job-id>`. Do not poll or wait for it in this turn.
