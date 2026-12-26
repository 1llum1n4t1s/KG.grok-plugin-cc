---
name: source-command-video
description: Explicitly ask Grok Build to generate one short video and save it in the workspace.
disable-model-invocation: true
---

# Video with Grok

Read [the shared runtime contract](../../references/codex-runtime.md). Require a frame image (`--first-frame` or `--last-frame`) and a video description. Run `bun "--config=<plugin-root>/config/bunfig.toml" --no-env-file <plugin-root>/scripts/grok-companion.mjs video --json` once in the foreground as specified in that contract. Preserve the description language and any explicit option values. Use --prompt-file for multiline text. Put options before the description, then `--`, then the description as one argument. Do not pass --write.

Options: `[--json] [--cwd <path>] [--output <name>] [--duration <1-15>] [--resolution <480p|720p>] [--aspect <ratio>] (--first-frame <absolute-path> and/or --last-frame <absolute-path>)`. At least one of `--first-frame` and `--last-frame` is required, because the video tool cannot generate from text alone. The defaults are 8 seconds and 720p. `--first-frame` and `--last-frame` take the absolute path of an image file inside the `--cwd` workspace; copy the image there first. `--output` ending in `.mp4` names the file, any other value names a directory inside the workspace; the default directory is `grok-video/`. Forward `--aspect`, `--duration`, and `--resolution` only when the user or the calling skill names a value. Video `--aspect` accepts only `1:1`, `16:9`, `9:16`, `4:3`, `3:4`, `3:2`, and `2:3`.

Each run generates at most one video and draws on the shared weekly usage pool. Never run it again on your own after a failure or timeout; report it and let the user decide. If the result names an `unsavedPaths` file, or stderr says the video remains in Grok's session directory, copy that file instead of generating again. `video-zdr-blocked` means the privacy setting refused video generation: tell the user to change it with `/privacy` in grok, and never change it yourself.

Subscription sign-in (`grok login`, no `XAI_API_KEY`) draws video generation from the account's shared weekly usage pool. If `XAI_API_KEY` is set, the companion stops until `--allow-api-billing` is present, because video is billed at xAI API rates instead of that pool. Do not add `--allow-api-billing` unless the user already supplied it or explicitly accepts that charge in this turn. Show the billing notice and saved path from the JSON (`billing`, `videos`). Return failure or timeout without claiming completion.
