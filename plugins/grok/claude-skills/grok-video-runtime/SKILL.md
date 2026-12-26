---
name: grok-video-runtime
description: Generate one short video with the Grok companion video command and copy it into the workspace.
user-invocable: false
---

Use this helper when another workflow needs a generated video. Run `bun "--config=${CLAUDE_PLUGIN_ROOT}/config/bunfig.toml" --no-env-file "${CLAUDE_PLUGIN_ROOT}/scripts/grok-companion.mjs" video` once in the foreground. This needs Bun 1.5.0 or later; if it is unavailable, report that and stop instead of falling back to Node.js. Run it in the target repository, allowing at least 600000 ms, and report failure or timeout without claiming completion.

Prefer `--json` and read `status` and `videos[].saved` for the saved path. Put options before the description, then `--`, then the description as one argument; for multiline text, use --prompt-file <absolute-path> with a UTF-8 file and clean it up afterwards. Options: `[--json] [--cwd <path>] [--output <name>] [--duration <1-15>] [--resolution <480p|720p>] [--aspect <ratio>] (--first-frame <absolute-path> and/or --last-frame <absolute-path>)`. At least one of `--first-frame` and `--last-frame` is required, because the video tool cannot generate from text alone. The defaults are 8 seconds and 720p. `--first-frame` and `--last-frame` take the absolute path of an image file inside the `--cwd` workspace; copy the image there first. `--output` ending in `.mp4` names the file, any other value names a directory inside the workspace; the default directory is `grok-video/`. Forward `--aspect`, `--duration`, and `--resolution` only when the user or the calling skill names a value. Video `--aspect` accepts only `1:1`, `16:9`, `9:16`, `4:3`, `3:4`, `3:2`, and `2:3`.

Each run generates at most one video and draws on the shared weekly usage pool. Never run it again on your own after a failure or timeout; report it and let the user decide. If the result names an `unsavedPaths` file, or stderr says the video remains in Grok's session directory, copy that file instead of generating again. `video-zdr-blocked` means the privacy setting refused video generation: tell the user to change it with `/privacy` in grok, and never change it yourself. Do not pass `--write`.

Subscription sign-in (`grok login`, no `XAI_API_KEY`) draws video generation from the account's shared weekly usage pool. If `XAI_API_KEY` is set, the companion stops until `--allow-api-billing` is present, because video is billed at xAI API rates instead of that pool. Do not add `--allow-api-billing` unless the user explicitly accepted that charge in this task.

A non-zero exit or a `status` other than completed, including `usage-balance-exhausted`, `video-zdr-blocked`, and `api-billing-required`, is a failure: report it with the stderr diagnostics and do not claim a video was saved.
