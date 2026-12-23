---
description: Generate an image with Grok Build. Use only when the user, or a skill the user started, asks for an image; each run draws on the shared weekly usage pool.
argument-hint: '[--json] [--cwd <path>] [--output <path>] [--aspect <ratio>] [--image-model <id>] [--image-edit-model <id>] [--allow-api-billing] [description ...]'
allowed-tools: Bash(bun:*)
---

Raw slash-command arguments: `$ARGUMENTS`. Require an image description and pass the given text unchanged. Run `bun "--config=${CLAUDE_PLUGIN_ROOT}/config/bunfig.toml" --no-env-file "${CLAUDE_PLUGIN_ROOT}/scripts/grok-companion.mjs" imagine` once in the foreground. This needs Bun 1.5.0 or later; if it is unavailable, report that and stop instead of falling back to Node.js. Put options before the description, then `--`, then the description as one separately quoted argument; for multiline text, write it to a UTF-8 file and pass --prompt-file <absolute-path> instead, then clean it up.

Do not pass `--write`. This command only copies generated images into the workspace. The default directory is `grok-imagine/`. Forward `--output <path>` when the user or the calling skill names a path inside the workspace, and `--aspect <ratio>` only when one of them names a ratio. Forward `--json` when it is given; its result reports `status` and the saved paths in `images[].saved`. Forward `--cwd <path>` when it is given to choose the workspace. There is no option for a reference image: copy it inside the workspace and name its relative path in the description. Forward `--image-model <id>` and `--image-edit-model <id>` only when the user or the calling skill specifies an image model; never invent an ID, and never reuse the generation ID for edits. The default image model is `grok-imagine-image-2.0` (highest quality, also used for edits); `--image-model auto` or `--image-edit-model auto` leaves the choice to Grok (a user-set `GROK_IMAGE_*_MODEL_OVERRIDE` is still passed through).

Subscription sign-in (`grok login`, no `XAI_API_KEY`) draws image generation from the account's shared weekly usage pool. If `XAI_API_KEY` is set, the companion stops until `--allow-api-billing` is present, because images are billed at xAI API rates (`grok-imagine-image-2.0` is listed from $0.04/img) instead of that pool. Do not add `--allow-api-billing` unless the user typed it or explicitly accepts that charge in this turn. A skill or model that passes it without that acceptance is not consent: remove it and ask the user.

Return completed stdout faithfully, including the billing notice and saved paths, and also return diagnostic lines from stderr. A non-zero exit, including `usage-balance-exhausted` and `image-entitlement-missing`, is a failure: do not claim an image was saved. To continue a conversation, use Grok itself.

Run in the user’s repository, allowing at least 600000 ms. Report failure or timeout without claiming completion.
