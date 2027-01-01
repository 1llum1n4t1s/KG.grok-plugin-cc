[English](README.md) | [日本語](README.ja.md) | [简体中文](README.zh-CN.md) | [繁體中文](README.zh-TW.md) | [한국어](README.ko.md) | [Español](README.es.md) | [Français](README.fr.md) | [Deutsch](README.de.md) | [Português (Brasil)](README.pt-BR.md)

# Grok plugin for Claude Code and Codex

Run Grok Build from Claude Code or Codex for code reviews, repository audits, X searches, delegated tasks, and image generation. This project is a fork of [openai/codex-plugin-cc](https://github.com/openai/codex-plugin-cc); see [NOTICE](NOTICE).

## Requirements and installation

Install [Grok Build](https://x.ai/cli) (it must support `grok agent stdio`; run `grok update` if needed), sign in or configure its API key, and install Git 2.45 or later (or a Git build with backported `--no-lazy-fetch`). On Windows, macOS, and Linux, install Bun 1.5.0 or later; Node.js is not used. Grok usage is charged to the account or API key used. Windows helpers are bundled; no Rust or MSVC is needed.

In Claude Code:

```text
/plugin marketplace add 1llum1n4t1s/KG.grok-plugin-cc
/plugin install grok@kagayoi-grok
```

For Codex:

```bash
codex plugin marketplace add 1llum1n4t1s/KG.grok-plugin-cc
codex plugin add grok@kagayoi-grok
```

Start a new Codex task to load its skills. Install separately in each host.

### Updates

Enable auto-update under `/plugin` > **Marketplaces** > `kagayoi-grok` (off by default), or run `claude plugin update grok@kagayoi-grok`, then `/reload-plugins`. For Codex, run `codex plugin marketplace upgrade kagayoi-grok` and start a new task.

## Commands

Claude Code exposes `/grok:review`, `/grok:adversarial-review`, `/grok:audit`, `/grok:imagine`, `/grok:video`, `/grok:rescue`, `/grok:x`, and `/grok:setup`. In Codex, select the matching `grok:source-command-<name>` skill. Review, audit, and X search are read-only; rescue can request edits. Run `/grok:setup` when installation or authentication fails; it also lists the available models, the default model, and the remaining plan usage when Grok can report it.

- `/grok:review --scope working-tree` reviews local changes on Windows (`auto` and `working-tree` need a complete safe snapshot and fail without one). On macOS/Linux use `--scope branch` or `--base <ref>` for committed changes; uncommitted changes are excluded from the diff.
- `/grok:audit authentication` focuses a whole-repository audit. `/grok:rescue <task>` delegates a task. Review, adversarial review, and audit accept `--language <BCP 47 tag>` and `--effort <low|medium|high>`.
- `/grok:imagine <description>` copies the generated image into `grok-imagine/` in the workspace, or into `--output <path>` inside it. With `grok login` it uses the subscription's shared weekly usage pool. When `XAI_API_KEY` is set, it stops until `--allow-api-billing` is passed: API images are billed at xAI rates (from $0.04/img for `grok-imagine-image-2.0`).
  - Reference images: `--image <path>` (repeatable) passes a PNG, JPEG, or WebP file to edit or use as a reference. The file can be outside the repository and is not changed. An edit of a single image keeps that image's aspect ratio.
  - Image models: `--image-model <id>` (`GROK_PLUGIN_IMAGE_MODEL`) and, for edits, `--image-edit-model <id>` (`GROK_PLUGIN_IMAGE_EDIT_MODEL`). The default is `grok-imagine-image-2.0` unless you set `GROK_IMAGE_GEN_MODEL_OVERRIDE` / `GROK_IMAGE_EDIT_MODEL_OVERRIDE` yourself. Pass `auto` to let Grok choose. `--effort` sets chat reasoning depth, not image quality.
- `/grok:video --first-frame <path> <description>` generates one short video (8 seconds, 720p by default) and copies the MP4 into `grok-video/` in the workspace, or to `--output <name>` inside it. `--duration <1-15>`, `--resolution <480p|720p>`, `--aspect <1:1|16:9|9:16|4:3|3:4|3:2|2:3>`, `--first-frame`, `--last-frame` set the clip; frame images are absolute paths inside the workspace. Billing follows `/grok:imagine`, including `--allow-api-billing`. It never regenerates on its own; if the Zero Data Retention setting refuses it, change that with `/privacy` in grok. At least one of `--first-frame` / `--last-frame` is required.

Each invocation runs a new Grok session in the foreground and returns its result directly; continue a conversation in Grok itself. Automatic reviews and the former status, result, cancel, and task-resume commands are not supported.

The companion applies a read-only permission allowlist and checks ACP file-request paths; explicitly requested write tasks can modify the workspace. It is not an OS sandbox and does not guarantee complete access isolation, including through symlinks. Review Grok's output and changes before relying on them.

## MCP server

MCP clients that cannot load plugins, and gateways such as Toolport, can use the bundled stdio server. Clone it with `git clone https://github.com/1llum1n4t1s/KG.grok-plugin-cc` and replace `<plugin-root>` with the absolute path of `plugins/grok` in the clone; update with `git pull`. Do not point at a host's plugin cache, whose path changes with each version.

```json
{
  "command": "bun",
  "args": ["--config=<plugin-root>/config/bunfig.toml", "--no-env-file", "<plugin-root>/scripts/grok-mcp.mjs"]
}
```

It provides `review`, `adversarial_review`, `audit`, `x_search`, `rescue`, `imagine`, `video`, and `setup`. `cwd` must be an absolute path. `rescue` edits files only with `write: true`; `imagine` and `video` save files inside `cwd`; the others are read-only. In Claude Code and Codex, the plugin itself is enough.

Set the client's request timeout to at least 600 seconds. The server stops a run after 590 seconds; change that with `GROK_MCP_TIMEOUT_SECONDS`, keeping it at least 10 seconds below the client's limit so that the result of a stopped run can still arrive.

## Display language

Companion messages follow `GROK_PLUGIN_LANGUAGE`, then `LC_ALL`, `LC_MESSAGES`, `LANG`, the system language, then English (`ja`, `en`, `zh-CN`, `zh-TW`, `ko`, `es`, `fr`, `de`, `pt-BR`). `--language` is separate: it sets the language of Grok's review text.

## Troubleshooting

- HTTP 402 with `usage balance exhausted`: Grok Build's usage balance (shared with subscription image generation) is exhausted; retry after it recovers.
- If image tools need a SuperGrok subscription, use a plan that includes Imagine, or an API key with `--allow-api-billing`.
- A timeout, permission denial, incomplete review, or unconfirmed agent stop is a failed invocation; do not treat partial output as complete.
- In read-only reviews and tasks, Python, Node.js, Bun, and shell wrappers are denied; use built-in file tools to inspect evidence.

For source builds and validation, see [Development](CONTRIBUTING.md#english). Runtime structure is described in [DESIGN.md](DESIGN.md).
