---
name: grok-imagine-runtime
description: Generate an image with the Grok companion imagine command and copy it into the workspace when another workflow needs one.
---

Use this skill when another workflow needs a generated image. Read [the shared runtime contract](../../references/codex-runtime.md) and follow its plugin-root resolution, argv quoting, and foreground rules. Run `bun "--config=<plugin-root>/config/bunfig.toml" --no-env-file <plugin-root>/scripts/grok-companion.mjs imagine --json` once in the foreground. This needs Bun 1.5.0 or later; if it is unavailable, report that and stop instead of falling back to Node.js. Run it in the target repository, allowing at least 600 seconds, and report failure or timeout without claiming completion.

Read `status` and `images[].saved` from the JSON for the saved paths. Put options before the description, then `--`, then the description as one argument; for multiline text, use --prompt-file <absolute-path> with a UTF-8 file and clean it up afterwards. Use `--cwd <path>` to choose the workspace, `--output <path>` only for a path inside that workspace, `--aspect <ratio>` only when a ratio is required, and `--image-model <id>` (generation) or `--image-edit-model <id>` (editing) only when the user or the workflow specifies an image model. Never invent an ID or reuse the generation ID for edits; `--effort` is not image quality. The JSON `requestedImageModel` is what was requested, not a confirmation of the model used. The default image model is `grok-imagine-image-2.0` (highest quality, also used for edits); `--image-model auto` or `--image-edit-model auto` leaves the choice to Grok (a user-set `GROK_IMAGE_*_MODEL_OVERRIDE` is still passed through). The default directory is `grok-imagine/`.

Do not pass `--write`. This command only copies generated images into the workspace. Grok decides the output format, and on Windows it is often JPEG, so read the saved path instead of assuming an extension. Pass each reference image, or the image to edit, as `--image <path>` (repeatable; PNG, JPEG, or WebP). A relative path is resolved against the `--cwd` workspace, a file outside the workspace is also accepted, and the original is not changed.

Subscription sign-in (`grok login`, no `XAI_API_KEY`) draws image generation from the account's shared weekly usage pool. If `XAI_API_KEY` is set, the companion stops until `--allow-api-billing` is present, because images are billed at xAI API rates instead of that pool. Do not add `--allow-api-billing` unless the user explicitly accepted that charge in this task.

A non-zero exit or a `status` other than completed, including `usage-balance-exhausted`, `image-entitlement-missing`, and `api-billing-required`, is a failure: report it with the stderr diagnostics and do not claim an image was saved.

If the result names an `unsavedPaths` file, or stderr says the image remains in Grok's session directory, copy that file instead of generating again.
