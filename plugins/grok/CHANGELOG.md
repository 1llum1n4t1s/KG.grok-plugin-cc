# Changelog

## Unreleased

- `/grok:transfer` no longer drops slash commands that have arguments, and no longer sends unclosed injected text, interrupted-request lines, or answers made up by Claude Code as conversation. Tags that Claude quotes are kept, as are tags you name in backticks or inside a code block. An unclosed code block in your message no longer lets injected text through, and parts removed as possible injected text, such as tags in the middle of a line, are counted.
- Closing tags inside a diff, the previous response, or the conversation no longer end the data block sent to Grok.
- An option whose value was left out, as in `--model --write`, and a blank value are now errors.
- `status`, `result`, and `cancel` now remove control characters and make bidirectional control characters visible.
- `/grok:review` and `/grok:adversarial-review` now pre-approve only `git status` and `git diff`, and `/grok:audit` no longer pre-approves git.
- The quoting instructions for PowerShell now also double the typographic quotes such as U+2018.
- When no model is given, and for the `latest` and `fast` aliases, the plugin now picks the newest version among the models the session offers, so a new Grok version is used without a plugin update. An explicit model ID is still used exactly as given.
- `setup` now lists the available models, the model used by default, and the remaining plan usage when Grok can report it.
- `review`, `adversarial-review`, and `audit` now accept `--effort low|medium|high`, also as the `effort` argument of the MCP tools.
- `review`, `adversarial-review`, `audit`, and `rescue` can now run in the background with `--background`. Check progress with `/grok:status`, read the answer with `/grok:result`, and stop a job with `/grok:cancel`. Foreground runs are listed too.
- `/grok:rescue` now accepts `--resume [id]`, `--resume-last`, and `--fresh`, so an earlier rescue task of the same repository can continue in its Grok session. Permission to edit is not carried over.
- Added `/grok:transfer`, which passes the current Claude Code conversation to a new Grok session. What you and Claude wrote is sent to xAI.
- Grok can now review the last turn each time Claude stops. This is off by default and runs only in repositories where you ran `/grok:setup --enable-review-gate` (Claude Code only).
- Uncommitted changes can now be reviewed on macOS and Linux. Files that cannot be read safely are left out and listed in the result. Windows behaves as before.
- `review`, `adversarial-review`, `audit`, and the stop-time review no longer run in a repository that uses git-crypt or a custom git filter, or shows traces of having used one. Repositories that only use Git LFS are reviewed as before. There is no option to override this, and a repository where no trace is left cannot be told apart.
- A `diff.orderFile` setting that points to a missing file no longer makes a review fail.

## 1.2.9

- `setup` no longer reports "authenticated" when the Grok sign-in has expired.
- When Grok's sign-in is rejected, runs now stop in about 30 seconds and point to `grok login` instead of waiting without a reason.

## 1.2.8

- Added a bundled MCP stdio server (`scripts/grok-mcp.mjs`) for MCP clients that cannot load plugins and for gateways such as Toolport. It provides `review`, `adversarial_review`, `audit`, `x_search`, `rescue`, `imagine`, `video`, and `setup`; `rescue` edits files only with `write: true`. The Claude Code and Codex entry points are unchanged.
- `/grok:imagine` and the companion `imagine` command take reference images with `--image <path>`, which can be repeated (`images` in the MCP tool). You no longer need to copy the file into the workspace and name it in the description.
- When an MCP server run times out, the result now includes what was received so far and where any generated image or video remains.
- `imagine` and `video` now fail before using quota when the output directory cannot be used or is inside `.git`. When an image cannot be saved, `imagine` says where it remains, and it no longer saves a file whose content is not an image.
- `/grok:rescue` (companion `task`) now fails instead of succeeding when Grok returns an empty answer.
- Review and audit prompts now tell Grok to treat repository content as data, not instructions.

## 1.2.7

- Fixed: when an `/grok:imagine` turn did not finish but the image had already been generated, it reported that no image was returned. It now says where the image remains (also listed in `unsavedPaths` with `--json`), so you do not have to spend quota generating it again.
- Added `/grok:video` (companion `video` subcommand), which generates one short MP4 with Grok Build's `reference_to_video` tool and copies it into `grok-video/` or `--output`. It takes `--duration` (1-15, default 8), `--resolution` (480p or 720p), `--aspect`, `--first-frame`, and `--last-frame`, and never regenerates on failure. At least one of `--first-frame` and `--last-frame` is required. A refusal caused by the Zero Data Retention privacy setting is reported as `video-zdr-blocked`; change it with `/privacy` in grok. `/grok:imagine` behaves as before.

## 1.2.6

- `/grok:imagine` now lists `--prompt-file <path>` in its argument hint and explains what happens when the caller passes one: the file is used as the image description as is, and its cleanup is left to the caller.
- `/grok:rescue` and `/grok:x` now have an argument hint and explain how a passed `--prompt-file <path>` is handled: rescue uses the file as the task as is, and X search sends its text to Grok together with the search instructions. Neither deletes the passed file.

## 1.2.5

- Bun 1.5.0 or later is now required. Node.js is no longer used: the command and skill entry points launch the companion only with Bun, and stop with a report when Bun is unavailable.
- Removed the 32-bit Windows (ia32) helper, because Bun has no 32-bit Windows build. Windows x64 and ARM64 are supported.
- In Claude Code, the model can now invoke every `/grok:*` command, so skills the user started can use them. Each description limits use to requests from the user or such a skill. `/grok:rescue` treats an edit as requested only if the user asked for it, and `/grok:imagine` does not treat `--allow-api-billing` passed by a skill or model as consent. Codex entry points are unchanged.
- The read-only shell check now denies options hidden with backslashes, `$1` / `$@`, or tricky quoting, and reads outside the workspace such as `cat Env:…`, `cat .\./x`, and `cat a,..\x`.
- On Windows with `core.autocrlf` enabled, working tree collection no longer starts Git once per unchanged CRLF file, which makes it faster.
- With `core.autocrlf` enabled, files that mix CRLF and LF can now be reviewed. As Git does, CRLF is compared as LF. A changed file with a bare CR still makes the review incomplete.
- Passing only `--help` or `-h` to a companion command, such as `task --help`, now prints the usage instead of sending it to Grok. It is still treated as request text when more text follows or when it comes after `--`.
- Imagine fails before generating (and using quota) when the `--output` file already exists. When an extension mismatch prevents saving, the message says where the generated image is. A partially written image is no longer reported as saved.
- A Grok binary that ends by a signal is no longer treated as available, and a known launch failure reason is shown in the guidance and in `/grok:setup`.

## 1.2.4

- Fixed: when started with Bun, the `preload` of the target repository's `bunfig.toml` ran before the companion. The launch recipes and the internal supervisor now pass the bundled empty `config/bunfig.toml` with `--config=`.
- Rebuilt the Windows helper with llvm-mingw 20261215 (LLVM 23.1.8) and windows-sys 0.101.0.

## 1.2.3

- Rebuilt the Windows helper with the `*-pc-windows-gnullvm` targets and a pinned llvm-mingw (UCRT). The build no longer depends on Visual Studio or Windows SDK versions, and the same executables can be reproduced locally.
- Rebuilt the Windows helper with Rust 1.100.1.

## 1.2.2

- `grok:grok-rescue` recipes pass `--write` only when the user requested edits, and omit it for read-only work such as diagnosis, review, and research.
- When `--background` is given, the review, adversarial-review, and audit entry points stop and say they run only in the foreground. `--wait` is documented as having no effect.
- The documented minimum Bun version is now 1.4.5.

## 1.2.1

- Added the Claude Code-only helper skill `grok-imagine-runtime`. Other skills can generate an image from their own steps under the same contract as `/grok:imagine`: one foreground run, no `--write`, and `--allow-api-billing` only when the user explicitly accepted the charge. `/grok:imagine` is unchanged.
- Added a Codex skill with the same name, `grok-imagine-runtime`. `source-command-imagine` runs only when the user selects it, so Codex workflows could not generate images from their own steps. The new skill is model-invoked and runs imagine once under the Codex runtime contract (`references/codex-runtime.md`) with the same contract as the Claude Code helper.
- Imagine accepts `--image-model <id>` (env `GROK_PLUGIN_IMAGE_MODEL`) and `--image-edit-model <id>` (env `GROK_PLUGIN_IMAGE_EDIT_MODEL`). For that run only, they set Grok's `GROK_IMAGE_GEN_MODEL_OVERRIDE` / `GROK_IMAGE_EDIT_MODEL_OVERRIDE`; the generation ID is never reused for edits. Without them the default is `grok-imagine-image-2.0` (highest quality, also used for edits), unless the user set an override, which is passed through unchanged. `auto` sets nothing and leaves the choice to Grok (a user-set override is still passed through). IDs are checked for characters only, and an invalid one fails before Grok starts. `--json` reports the IDs as `requestedImageModel` (requested, not confirmed as used).

## 1.2.0

- Plain-text `task` and imagine print one stderr line explaining why an explicit `--effort` could not be applied. The Claude Code task entry points also return stderr diagnostics.
- Fixed user-facing messages (incomplete review reasons, Git and Grok connection or exit errors, review result shape problems, permission denial reasons, and review target headings) follow the display language in all 9 locales. Details received from Git, the OS, or Grok and text sent to Grok stay in English.

## 1.1.13

- Read-only tasks (without `--write`) append inspection rules after the request that match the read-only shell allowlist, so a denied command cancels the turn less often. Review, imagine, and `--write` task prompts are unchanged.
- Plain-text `task` and imagine report the status, stop reason, error, and denied permission count on stderr when the turn does not complete.
- Imagine returns the images already saved when a later copy fails, reports the failure in the diagnostic, and no longer leaves a partial output file.
- The missing-Grok guidance and fixed argument, language tag, and Git errors follow the display language. English text is unchanged.
- Imagine does not write through a dangling symlink at the output file name. Windows native realpath prefixes are stripped before a missing output directory is resolved, including the check after that directory is created.
- An explicit `--output` file whose extension differs from the generated image is rejected instead of renaming the bytes.
- Review diff and `--stat` text escape Unicode bidi and zero-width format characters while leaving ordinary non-ASCII names readable.
- A failure from `session/load` after a successful model switch no longer aborts the turn. Reasoning effort is skipped instead of using the previous model's options.
- Missing image entitlement is classified from an RPC error or a failed tool result. A successful reply that mentions SuperGrok and image tools no longer discards the saved image.
- Imagine copies an image only from the current ACP session's `images` directory. An image from another session is left in place.
- Imagine grants permission only for `image_gen` and `image_edit` (variants `ImageGen` and `ImageEdit`). A tool titled `imagine:` is denied unless it is one of those tools.
- A tool result that also names an image outside the session directory still saves the session image. Paths outside that directory are not copied.
- Imagine saves generated images when the working directory is a symlink, such as macOS `/tmp` or `/var`. Containment uses the same real-path check as file reads, and still rejects paths whose real location is outside the workspace.
- Added `/grok:imagine` and the Codex skill `grok:source-command-imagine` under `codex-skills/`. The command starts one foreground Grok session, allows only the image tool, and copies the generated file from Grok's session images directory into `grok-imagine/` or `--output`. It does not edit the rest of the repository.
- Subscription sign-in draws image generation from the shared weekly usage pool. When `XAI_API_KEY` is set, imagine stops until `--allow-api-billing` is passed and states that API images are billed at xAI rates (`grok-imagine-image-2.0` is listed from $0.04/img).
- HTTP 402 with `usage balance exhausted` and a report that image tools need a SuperGrok subscription now include localized guidance.
- After `session/set_model` succeeds, the default reasoning effort is chosen from the switched model's options. `high` is sent only when that model offers it, including when an API-key session starts on a no-reasoning model and then moves to fast. It is not sent when the new model has no `high`.
- Read-only file reads now allow a path inside the workspace when it is written through a symlink alias of the workspace, using the same real-path check as `Test-Path`. Paths whose real location is outside the workspace are still denied.
- Review diff bodies and `--stat` now pass non-ASCII file names, such as Japanese names, as UTF-8 instead of Git's octal quotes when `core.quotePath=true`.
- Codex skills now live in `codex-skills/`, named only by the Codex manifest. Claude Code ignores `disable-model-invocation` on plugin skills and also scans the default `skills/` directory, so keeping the Codex entry points out of that directory stops them from being injected into Claude Code sessions. In Codex, the same skills remain available for explicit selection.

## 1.1.12

- Read-only tasks no longer deny `Test-Path` on a path inside the repository when it is written through a symlinked alias of the repository path, such as macOS `/var` for `/private/var`. Paths whose real location is outside the repository are still denied.

## 1.1.11

- When no model is given (neither `--model` nor `GROK_PLUGIN_MODEL`), reviews and tasks now use `grok-4.7-build-fast` if the session offers it, and `grok-4.7` otherwise (for example on accounts without the fast variant). An explicit model, including `grok-4.6` or `grok-4.7`, is used exactly as given. The `fast` alias now resolves to `grok-4.7-build-fast` (it previously pointed to `grok-4.20-0309-non-reasoning`, which the Grok CLI no longer offers); `latest` still resolves to `grok-4.7`.
- Reasoning effort now defaults to `high` for both reviews and tasks, judged on the options the session reports after the model switch. `--effort` still takes precedence. When the model has no effort selector or no `high`, the default is skipped silently; an explicit `--effort` that cannot be applied is still reported.
- A task's reported model is now the one actually in use.

## 1.1.10

- The companion's output, errors, help, and review headings are now shown in nine languages (ja, en, zh-CN, zh-TW, ko, es, fr, de, pt-BR), chosen from `GROK_PLUGIN_LANGUAGE`, `LC_ALL`, `LC_MESSAGES`, `LANG`, then the system display language, with English as the fallback. `--language` still sets the language of Grok's review text.
- The README is now English-first with translations in eight other languages (`README.ja.md` and others), linked from a language switcher at the top.

## 1.1.9

- The README now explains how to turn on marketplace auto-update in Claude Code and how to refresh the marketplace in Codex.

## 1.1.8

- Codex skills are no longer loaded into every Claude Code session, and the Claude Code model no longer invokes Grok through them automatically. The `/grok:*` commands remain available for explicit use.
- Reviews and audits no longer pass non-ASCII file names such as Japanese names in Git's quoted form (`"\346\227…"`) to the changed-file and audit file lists.
- Automatic working-tree reviews reuse the snapshot taken while selecting the target, reducing Git launches. Branch comparisons with many changed files skip fetching a diff body that would not be used.

## 1.1.7

- Read-only reviews and audits now reject unquoted parenthesized expressions and leading `@` expressions that PowerShell evaluates first, as well as Unicode quotes, control characters, and format characters that shells treat as string or word boundaries.
- On Windows, a bare `grok` command name is resolved to its absolute path on PATH, so a same-named file inside the reviewed repository is never executed.
- A task request passed as a single argument is no longer re-split; quotes, repeated spaces, and line breaks are preserved. Everything after an unknown option is treated as the request text, and later flags are not interpreted.
- Documented passing `--` and the request as one argument after the options, and using `--prompt-file` for multi-line requests, in the rescue and X search entry points.

## 1.1.6

- Clarified which read-only commands and built-in tools reviews and audits may use, reducing cancellations caused by permission denials.
- Clarified the limits on reading long single-line JSON and the requirement to report findings as unverified when the needed evidence cannot be fully checked.

## 1.1.5

- Preserved line breaks and spacing in review and audit instructions and applied the requested language correctly.
- Checked read-only permission requests from the start of the connection and reflected denials in the result.
- Clarified when Windows working-tree snapshots and macOS/Linux branch comparisons are available.
- Updated the dependencies of the bundled Windows helper.

## 1.1.4

- Replaced Windows PowerShell, CIM, and batch helpers with native Rust helpers, including prebuilt ia32, x64, and arm64 binaries so users do not need Rust or MSVC.
- Kept Node.js 22 or later support while maintaining the shared runtime in TypeScript and shipping ready-to-run JavaScript.
- Hardened descendant-process cleanup after abnormal termination while preserving process ownership and Git safety boundaries.

## 1.1.3

- Removed unused legacy state management, migration code, and their dedicated tests to keep the Grok bridge minimal.
- Stop Grok and its descendants when the caller exits on macOS or Linux, preserving the agent's original exit status.
- Hardened read-only shell permissions and improved setup guidance, language selection, and review-result validation.
- Consolidated duplicate unit tests while retaining current functionality and safety checks.

## 1.1.2

- Run reviews, audits, and delegated tasks in fresh foreground Grok sessions without requiring plugin state migration.
- Removed automatic hooks, shared broker usage, and persistent job tracking from normal execution. Plugin status, result, cancel, and resume operations are retired; use Grok itself to resume conversations.
- Retained read-only permission enforcement and owned-process cleanup, reporting an incomplete result when shutdown cannot be confirmed.
- Show explicit usage-balance guidance in normal output when Grok reports HTTP 402 with an exhausted balance.

## 1.1.1

- Aligned the SessionEnd hook timeout with Codex's three-second limit to avoid a hook-loading warning.
- Read fragmented standard input asynchronously so hooks and commands receive complete payloads.
- Improved cancellation, task resumption, and broker cleanup after startup failures while retaining records with unverified ownership or stop evidence.
- Improved Linux sentinel identity checks across Node.js installations and strengthened state and lease boundary checks.
- Reduced repeated work and allocations in Git snapshots, state migration, and long-text summaries.

## 1.0.26

- Added failure-only Windows process lookup diagnostics to stderr and existing job logs, separating PowerShell startup from CIM query progress.
- Kept process checks working when diagnostic log writes fail or the stderr reader closes its pipe.

## 1.0.25

- Reduced processing and memory use when extracting the latest progress lines from long job logs.
- Fixed setup guidance to recommend updating older Grok Build versions that do not support `grok agent stdio`.

## 1.0.24

- Bounded process identity and stop checks so unresponsive lookups return without incorrectly treating processes as stopped.
- Fixed child-process termination on Windows when PATH is long.
- Rejected requests from disconnected sessions instead of routing file operations or permission checks to another connection, and released pending responses on disconnect.
- Reduced data concatenation and memory use when receiving large responses in chunks.

## 1.0.23

- Aligned Claude Code and Codex X search instructions to avoid a default 30-day limit unless a date range is requested.
- Checked resolved link targets for ACP file reads and writes to prevent access outside the workspace.
- Recognized exited Linux child processes awaiting reaping so cancellation can confirm that they have stopped.
- Clarified Codex skill descriptions so users can choose the appropriate workflow.

## 1.0.22

- Preserved equals signs in inline option values, including prompt-file paths and model IDs.
- Kept running and pending-cancellation jobs available as finished history grows. Cancellation now continues when its log cannot be written.
- Fixed cancellation blocked behind an active shared Grok turn and fragmented broker messages. Permission replies are checked against the requesting connection.
- Honored `GROK_BIN` for shared connections and removed duplicate Grok availability checks during setup.

## 1.0.20

- Allowed read-only Grok rescue and reviews to fetch public HTTP(S) sources with the built-in `WebFetch` tool. Requests with extra inputs or URL credentials remain denied.

## 1.0.19

- Allowed read-only Grok reviews and audits to check one repository path with PowerShell `Test-Path -LiteralPath`, including absolute paths inside the repository, while rejecting paths outside it or through links that leave it.
- Clarified permission-denial messages for absolute or potentially escaping paths.

## 1.0.18

- Confirmed process exit after a Windows `taskkill` race so cancellation and session shutdown no longer leave an already stopped Grok job pending.
- Rejected shell arguments and ACP file write requests that could bypass read-only review and audit permissions, and showed permission-denied results as incomplete.
- Kept Grok checks working when Git Bash sets `SHELL` on Windows and closed spawned agents after a failed ACP connection.
- Skipped unnecessary working-tree Git scans when the review or full-repository audit scope is explicit.

## 1.0.17

- Retried transient Windows process identity lookup failures so Grok rescue and other jobs can start reliably.

## 1.0.16

- Selected Grok 4.7 by default and for the `latest` alias, while preserving explicit model overrides.
- Rejected environment prefixes and search commands that can execute other programs or write files during read-only reviews.
- Fixed cancellation and session-end cleanup to verify and stop the tracked Grok task process.

## 1.0.15

- Marked reviews and audits as `incomplete` when permission is denied or required inspection is unfinished, preserving denial reasons across JSON re-emission.
- Prevented the stop-time review gate from accepting `ALLOW` after a permission denial, and kept the incomplete status and reasons visible in saved results.
- Directed read-only reviews and audits to inspect code in one Grok session instead of requesting unavailable subagent delegation.

## 1.0.14

- Separated Claude Code-only internal helpers from Codex's public skills so Codex no longer discovers them as public skills.
- Kept explicit implementation requests through `/grok:rescue` from being blocked by the review-only workflow boundary.

## 1.0.13

- Preserved the latest reply and error when JSON re-emission fails during reviews and audits, instead of reporting the initial response.
- Added Grok's stop reason to saved results to distinguish completion or cancellation from JSON parsing failures.

## 1.0.12

- Fixed standard hook startup on Windows by resolving plugin paths in Node.js instead of shell expansion.
- Respected Codex plugin data directories and documented separate installations for concurrent Claude Code and Codex use.
- Added the Codex marketplace definition alongside the Claude Code distribution metadata.

## 1.0.11

- Made the optional stop-time review gate compose safely with other Stop hooks by using a bounded
  repository fingerprint, skipping unchanged continuations, retaining Grok's own blockers until a
  subsequent edit is re-reviewed, sending long prompts over stdin, and keeping gate sessions out of
  rescue-task continuation.
- Kept Codex chats quiet during foreground Grok runs by buffering progress in JSON mode and
  returning the exact job ID only after completion; Claude Code's foreground display is unchanged.
- Rejected Git output and external-execution options from read-only Grok review sessions.

## 1.0.10

- Aligned lifecycle hooks with Codex's three-second `SessionEnd` limit and made session scoping
  consistent across Claude Code and Codex. Stop warnings, optional review-gate jobs, and cleanup
  now preserve the active session when a hook payload supplies a blank session ID.

## 1.0.9

- Unified Claude Code, Codex, and the companion runtime on foreground-only Grok execution. Legacy
  `--wait` remains a no-op, while `--background` now fails clearly instead of creating a second
  process lifecycle.
- Added `CODEX_THREAD_ID` as the Codex session identity fallback so tracked jobs, bare results,
  cancellation, and rescue continuation remain scoped to the current Codex task.
- Added complete Japanese installation and usage documentation alongside the English README.

## 1.0.8

- Hardened read-only reviews against shell-control bypasses, write-capable Git forms, repository
  path escapes, symlink traversal, and oversized untracked-file context.
- Made cancellation, job state, process cleanup, shared-broker reuse, and ACP timeouts safe under
  concurrent sessions. Commands now retrieve the exact job they launched instead of guessing from
  the most recently finished result.
- Review, adversarial-review, and audit now start immediately in the host-managed background mode
  unless `--wait` is explicit. Audits without a focus use a risk-directed deep tracing pass.
- Raised the minimum runtime to Node.js 22 and improved the landing page's copy feedback,
  accessibility labels, text contrast, and sticky-header anchor behavior.

## 1.0.7

- Fixed Codex background execution for review, adversarial review, audit, rescue, and X search.
  Long-running jobs now stay attached to a Codex-managed process, announce their exact Grok job ID,
  and expose initial progress instead of detaching invisibly inside the companion. Review and audit
  skills ask for the execution mode when it is not explicit, while rescue and X search remain
  foreground by default.

## 1.0.6

- Updated the explicitly selected default model and the `latest` alias from Grok 4.5 to Grok 4.6,
  including the documentation and landing page. Explicit model overrides remain supported.

## 1.0.5

- Added native Codex plugin support alongside Claude Code. The plugin now ships a Codex manifest
  and matching skills for review, adversarial review, repository audit, rescue, job status,
  cancellation, stored results, setup, and X search, all routed through the same companion runtime
  and job store. The README and landing page now document installation and usage in both hosts.
- Added detached background execution for review and audit jobs without relying on a host-specific
  background API. Job state is now persisted before the worker starts, preventing fast workers from
  racing the parent process or having completed state overwritten as queued.

## 1.0.4

- Stopped rendering Grok's internal thought stream (the `Reasoning:` section) in
  `/grok:review`, `/grok:audit`, and `/grok:adversarial-review` output once the structured
  result parsed successfully. The thought stream is not subject to the response-language
  instruction, so it always came out in English even when the rest of the report was in the
  user's language, and it carries no information beyond conversational fragments. It is still
  shown when the structured result fails to parse, since it is the only diagnostic trail left
  in that case.

## 1.0.3

- Fixed `/grok:review`, `/grok:adversarial-review`, `/grok:audit`, and `/grok:x` still returning
  noisy or missing output when run in the foreground. The 1.0.2 fix only rewired the background
  flow; foreground runs kept treating the `Bash` call's own merged stdout/stderr as the report, so
  progress lines (`[grok] Tool: ...`) and Node warnings still leaked in, and some runs answered with
  a pointer or a summary instead of the report itself. Foreground now reads the finished job back
  with `grok-companion.mjs result`, exactly like the background flow, and each command spells out
  that the report only reaches the user through the assistant's own reply, verbatim, in full.

## 1.0.2

- Fixed background `/grok:review`, `/grok:adversarial-review`, `/grok:audit`, and `/grok:x` runs
  returning noisy output: Claude Code merges a background task's stdout and stderr into a single
  file, so the companion's own progress lines (`[grok] Tool: ...`) and any Node warnings landed
  ahead of the report when that file was read back. The commands now read the finished job's
  stored report with `grok-companion.mjs result` instead, which returns the rendered output only.
- Stopped emitting Node's `DEP0190` deprecation warning on every `grok` and `grok agent stdio`
  spawn on Windows. Passing an argument array together with `shell: true` triggered the warning on
  Node 22+; the plugin now folds the command and arguments into a single shell-safe string instead.

## 0.1.0

- First release of the Grok plugin, forked from `openai/codex-plugin-cc` and retargeted from the
  OpenAI Codex CLI to xAI's Grok Build CLI.
- Talks to Grok over the Agent Client Protocol (`grok agent stdio`) instead of the Codex app-server
  protocol, so Grok reads the repository itself and its tool calls stream back live.
- `/grok:review` and `/grok:adversarial-review` run read-only, schema-constrained reviews. Read-only
  access is enforced by allowlisting the commands Grok is permitted to run, and the plugin asks Grok
  to re-emit its answer once if the structured output does not parse.
- `/grok:review` now accepts focus text, which the upstream plugin could not because it delegated to
  Codex's built-in reviewer.
- Added `/grok:audit`, which audits the entire existing codebase instead of a diff. The audit
  context is only a file inventory; Grok reads the files it inspects itself with read-only
  commands.
- Review, adversarial-review, and audit findings now follow the sender's language: the slash
  commands forward the conversation language via `--language <bcp47>`, with a fallback to the
  focus text's language and then English. The rescue path keeps the task text in the user's
  original language instead of translating it. Upstream always answered in English because every
  prompt Codex saw was English with no language directive.
- Removed `/codex:transfer`; Grok Build has no equivalent of Codex's Claude session import.
- Added `GROK_COMPANION_DISABLE_BROKER` to bypass the shared broker, and `GROK_PLUGIN_MODEL` to set
  the default model.
