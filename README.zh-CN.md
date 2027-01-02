[English](README.md) | [日本語](README.ja.md) | [简体中文](README.zh-CN.md) | [繁體中文](README.zh-TW.md) | [한국어](README.ko.md) | [Español](README.es.md) | [Français](README.fr.md) | [Deutsch](README.de.md) | [Português (Brasil)](README.pt-BR.md)

# 适用于 Claude Code 和 Codex 的 Grok 插件

在 Claude Code 或 Codex 中运行 Grok Build，用于代码审查、仓库审计、X 搜索、委派任务和图像生成。本项目是 [openai/codex-plugin-cc](https://github.com/openai/codex-plugin-cc) 的分支，详见 [NOTICE](NOTICE)。

## 要求与安装

安装 [Grok Build](https://x.ai/cli)（必须支持 `grok agent stdio`；如有需要请运行 `grok update`），登录或配置其 API 密钥，并安装 Git 2.45 或更高版本（或已回移 `--no-lazy-fetch` 的 Git 构建）。在 Windows、macOS 和 Linux 上，请安装 Bun 1.5.0 或更高版本；不使用 Node.js。Grok 的使用费用会计入所用的账户或 API 密钥。Windows helper 已随附，无需 Rust 或 MSVC。Windows 上需要 PATH 中有 `git.exe`，不支持只提供 `git.cmd` 的环境。

在 Claude Code 中：

```text
/plugin marketplace add 1llum1n4t1s/KG.grok-plugin-cc
/plugin install grok@kagayoi-grok
```

在 Codex 中：

```bash
codex plugin marketplace add 1llum1n4t1s/KG.grok-plugin-cc
codex plugin add grok@kagayoi-grok
```

请启动新的 Codex 任务以加载其 skills。请在每个宿主中分别安装。

### 更新

在 `/plugin` > **Marketplaces** > `kagayoi-grok` 下启用自动更新（默认关闭），或运行 `claude plugin update grok@kagayoi-grok`，然后运行 `/reload-plugins`。对于 Codex，请运行 `codex plugin marketplace upgrade kagayoi-grok` 并启动新任务。

## 命令

Claude Code 提供 `/grok:review`、`/grok:adversarial-review`、`/grok:audit`、`/grok:imagine`、`/grok:video`、`/grok:rescue`、`/grok:status`、`/grok:result`、`/grok:cancel`、`/grok:transfer`、`/grok:x` 和 `/grok:setup`。在 Codex 中，请选择对应的 `grok:source-command-<name>` skill。审查、审计和 X 搜索为只读；rescue 可以请求编辑。安装或认证失败时，请运行 `/grok:setup`。`/grok:setup` 还会显示可用模型、默认模型，以及套餐剩余额度（当 Grok 能提供时）。

- `/grok:review --scope working-tree` 审查未提交的更改。在 Windows 上，`auto` 和 `working-tree` 需要完整的安全快照，否则会失败。在 macOS/Linux 上，无法安全读取的文件（例如已修改的 Git LFS 文件）会被排除，并在结果中列出。对已提交的更改请使用 `--scope branch` 或 `--base <ref>`。在 Windows 上，如果仓库中有指定给 Git LFS 的文件（已跟踪或未跟踪），则无法使用 `working-tree`，有未提交更改时也无法使用 `auto`；请使用 `--scope branch` 或 `--base <ref>`。
- `/grok:audit authentication` 将整个仓库的审计聚焦于特定主题。`/grok:rescue <task>` 用于委派任务。审查、对抗式审查和审计接受 `--language <BCP 47 tag>` 和 `--effort <low|medium|high>`。
- `/grok:imagine <description>` 将生成的图像复制到工作区的 `grok-imagine/`，或复制到工作区内的 `--output <path>`。使用 `grok login` 时，会消耗订阅共享的每周使用额度。设置了 `XAI_API_KEY` 时，在传入 `--allow-api-billing` 之前会停止：API 图像按 xAI 的费率计费（`grok-imagine-image-2.0` 起价为 $0.04/张）。
- `/grok:video --first-frame <path> <description>` 生成一个短视频（默认 8 秒、720p），并将 MP4 复制到工作区内的 `grok-video/` 或工作区内的 `--output <name>`。可用 `--duration <1-15>`, `--resolution <480p|720p>`, `--aspect <1:1|16:9|9:16|4:3|3:4|3:2|2:3>`, `--first-frame`, `--last-frame` 设置；帧图像须为工作区内文件的绝对路径。计费方式与 `/grok:imagine` 相同（包括 `--allow-api-billing`）。不会自动重新生成；若因 Zero Data Retention 设置被拒绝，请在 grok 中使用 `/privacy` 更改。 `--first-frame` 与 `--last-frame` 至少需要指定一个。

companion 应用只读权限允许列表，并检查 ACP 文件请求的路径；明确请求的写入任务可以修改工作区。它不是操作系统沙箱，也不保证完全的访问隔离，包括通过符号链接的访问。请在依赖 Grok 的输出和更改之前先进行检查。

使用 git-crypt 或自定义 git filter、或留有使用痕迹（属性、历史、本地 git 配置、子模块或内部仓库）的仓库不会被审查，也没有可以跳过此限制的选项。只使用 Git LFS 的仓库可以审查。任何地方都没有留下痕迹的仓库无法识别。停止时审查会允许 Claude 停止，并说明未进行审查。

### 后台运行、恢复与移交

- 默认在前台运行并直接返回结果。审查、对抗式审查、审计和 rescue 加上 `--background` 后会立即返回作业 ID。`/grok:status [job-id]` 显示进度（`--wait` 会等待作业结束），`/grok:result [job-id]` 显示回答，`/grok:cancel [job-id]` 停止作业。前台运行也会列出。
- `/grok:rescue --resume [job-id] <task>` 在原来的 Grok 会话中继续同一仓库先前的 rescue 任务，`--fresh` 则重新开始。编辑权限不会从上一次运行继承。
- `/grok:transfer [--source <claude-jsonl>]`（仅限 Claude Code）将当前的 Claude 对话交给新的 Grok 会话，并显示用于继续对话的 `grok --resume <session-id>` 命令。您和 Claude 写下的文字会发送给 xAI；工具的输入输出、思考过程和子代理的消息不包含在内。只能使用 `~/.claude/projects` 中的记录。包含空格的路径请用单引号括起来。
- `/grok:setup --enable-review-gate`（仅限 Claude Code）会在 Claude 每次于此仓库停止时，让 Grok 审查上一轮工作。如果 Grok 发现问题，Claude 会继续一次以进行修复。默认关闭，每次审查都会消耗 Grok 额度。使用 `--disable-review-gate` 关闭。
- 作业记录保存在仓库之外的插件数据目录中，每个仓库最多 50 条，包含回答和请求的前 96 个字符。Claude Code 会话结束时，会停止该会话正在运行的作业并删除其记录。

## MCP 服务器

无法加载插件的 MCP 客户端以及 Toolport 等网关，可以使用随附的 stdio 服务器。请用 `git clone https://github.com/1llum1n4t1s/KG.grok-plugin-cc` 获取，并将 `<plugin-root>` 替换为其中 `plugins/grok` 的绝对路径；用 `git pull` 更新。不要指向宿主的插件缓存，其路径会随版本变化。

```json
{
  "command": "bun",
  "args": ["--config=<plugin-root>/config/bunfig.toml", "--no-env-file", "<plugin-root>/scripts/grok-mcp.mjs"]
}
```

提供 `review`、`adversarial_review`、`audit`、`x_search`、`rescue`、`imagine`、`video` 和 `setup`；`cwd` 必须是绝对路径。`rescue` 仅在 `write: true` 时编辑文件，`imagine` 和 `video` 将文件保存在 `cwd` 内，其余为只读。在 Claude Code 和 Codex 中，使用插件本身即可。

请将客户端的请求超时设为至少 600 秒。服务器会在 590 秒后停止运行；可用 `GROK_MCP_TIMEOUT_SECONDS` 更改，并使其至少比客户端的上限短 10 秒，以便仍能收到被停止运行的结果。

## 显示语言

companion 的消息依次遵循 `GROK_PLUGIN_LANGUAGE`、`LC_ALL`、`LC_MESSAGES`、`LANG`、系统语言，最后是英语（`ja`、`en`、`zh-CN`、`zh-TW`、`ko`、`es`、`fr`、`de`、`pt-BR`）。`--language` 是独立的设置：它设定 Grok 审查文本的语言。

## 故障排查

- HTTP 402 且提示 `usage balance exhausted`：Grok Build 的使用额度（与订阅的图像生成共享）已用尽；请在恢复后重试。
- 如果图像工具需要 SuperGrok 订阅，请使用包含 Imagine 的方案，或使用带 `--allow-api-billing` 的 API 密钥。
- 超时、权限被拒绝、审查不完整或 agent 停止未得到确认，均属于调用失败；请勿将部分输出视为完整结果。
- 参考图像：`--image <path>`（可重复）用于传入要编辑或参考的 PNG、JPEG 或 WebP 文件。文件可以位于仓库之外，且不会被修改。仅编辑一张图像时，会保持该图像的宽高比。
- 图像模型：`--image-model <id>`（`GROK_PLUGIN_IMAGE_MODEL`），编辑时使用 `--image-edit-model <id>`（`GROK_PLUGIN_IMAGE_EDIT_MODEL`）。默认值为 `grok-imagine-image-2.0`，除非您自行设置了 `GROK_IMAGE_GEN_MODEL_OVERRIDE` / `GROK_IMAGE_EDIT_MODEL_OVERRIDE`。传入 `auto` 可让 Grok 自行选择。`--effort` 设定的是聊天推理深度，而非图像质量。
- 在只读审查和任务中，Python、Node.js、Bun 和 shell 包装器会被拒绝；请使用内置文件工具检查证据。

关于从源码构建和验证，请参阅 [Development](CONTRIBUTING.md#english)。运行时结构请参阅 [DESIGN.md](DESIGN.md)。
