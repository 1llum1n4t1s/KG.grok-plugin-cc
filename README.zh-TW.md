[English](README.md) | [日本語](README.ja.md) | [简体中文](README.zh-CN.md) | [繁體中文](README.zh-TW.md) | [한국어](README.ko.md) | [Español](README.es.md) | [Français](README.fr.md) | [Deutsch](README.de.md) | [Português (Brasil)](README.pt-BR.md)

# 適用於 Claude Code 與 Codex 的 Grok 外掛程式

在 Claude Code 或 Codex 中執行 Grok Build，用於程式碼審查、儲存庫稽核、X 搜尋、委派任務與影像產生。本專案是 [openai/codex-plugin-cc](https://github.com/openai/codex-plugin-cc) 的分支（fork），詳見 [NOTICE](NOTICE)。

## 系統需求與安裝

安裝 [Grok Build](https://x.ai/cli)（必須支援 `grok agent stdio`；如有需要請執行 `grok update`），登入或設定其 API 金鑰，並安裝 Git 2.45 或更新版本（或已回移 `--no-lazy-fetch` 的 Git 建置）。在 Windows、macOS 與 Linux 上，請安裝 Bun 1.5.0 或更新版本；不使用 Node.js。Grok 的使用費用會計入所用的帳號或 API 金鑰。Windows helper 已隨附，無需 Rust 或 MSVC。Windows 上需要 PATH 中有 `git.exe`，不支援只提供 `git.cmd` 的環境。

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

請開始新的 Codex 任務以載入其 skills。請在每個宿主中分別安裝。

### 更新

在 `/plugin` > **Marketplaces** > `kagayoi-grok` 下啟用自動更新（預設關閉），或執行 `claude plugin update grok@kagayoi-grok`，然後執行 `/reload-plugins`。對於 Codex，請執行 `codex plugin marketplace upgrade kagayoi-grok` 並開始新任務。

## 指令

Claude Code 提供 `/grok:review`、`/grok:adversarial-review`、`/grok:audit`、`/grok:imagine`、`/grok:video`、`/grok:rescue`、`/grok:status`、`/grok:result`、`/grok:cancel`、`/grok:transfer`、`/grok:x` 與 `/grok:setup`。在 Codex 中，請選擇對應的 `grok:source-command-<name>` skill。審查、稽核與 X 搜尋為唯讀；rescue 可以請求編輯。安裝或驗證失敗時，請執行 `/grok:setup`。`/grok:setup` 還會顯示可用模型、預設模型，以及方案剩餘額度（當 Grok 能提供時）。

- `/grok:review --scope working-tree` 審查未提交的變更。在 Windows 上，`auto` 與 `working-tree` 需要完整的安全快照，否則會失敗。在 macOS/Linux 上，無法安全讀取的檔案（例如已修改的 Git LFS 檔案）會被排除，並在結果中列出。對已提交的變更請使用 `--scope branch` 或 `--base <ref>`。在 Windows 上，如果儲存庫中有指定給 Git LFS 的檔案（已追蹤或未追蹤），則無法使用 `working-tree`，有未提交變更時也無法使用 `auto`；請使用 `--scope branch` 或 `--base <ref>`。
- `/grok:audit authentication` 將整個儲存庫的稽核聚焦於特定主題。`/grok:rescue <task>` 用於委派任務。審查、對抗式審查與稽核接受 `--language <BCP 47 tag>` 和 `--effort <low|medium|high>`。
- `/grok:imagine <description>` 會將產生的影像複製到工作區的 `grok-imagine/`，或複製到工作區內的 `--output <path>`。使用 `grok login` 時，會消耗訂閱共用的每週使用額度。設定了 `XAI_API_KEY` 時，在傳入 `--allow-api-billing` 之前會停止：API 影像依 xAI 的費率計費（`grok-imagine-image-2.0` 起價為 $0.04/張）。
- `/grok:video --first-frame <path> <description>` 產生一部短影片（預設 8 秒、720p），並將 MP4 複製到工作區內的 `grok-video/` 或工作區內的 `--output <name>`。可用 `--duration <1-15>`, `--resolution <480p|720p>`, `--aspect <1:1|16:9|9:16|4:3|3:4|3:2|2:3>`, `--first-frame`, `--last-frame` 設定；影格影像須為工作區內檔案的絕對路徑。計費方式與 `/grok:imagine` 相同（包括 `--allow-api-billing`）。不會自動重新產生；若因 Zero Data Retention 設定遭拒，請在 grok 中使用 `/privacy` 變更。 `--first-frame` 與 `--last-frame` 至少需要指定一個。

companion 套用唯讀權限允許清單，並檢查 ACP 檔案請求的路徑；明確要求的寫入任務可以修改工作區。它不是作業系統沙箱，也不保證完整的存取隔離，包括透過符號連結的存取。請在依賴 Grok 的輸出與變更之前先行檢查。

使用 git-crypt 或自訂 git filter、或留有使用痕跡（屬性、歷史、本機 git 設定、子模組或內部儲存庫）的儲存庫不會被審查，也沒有可以略過此限制的選項。只使用 Git LFS 的儲存庫可以審查。任何地方都沒有留下痕跡的儲存庫無法辨識。停止時審查會允許 Claude 停止，並說明未進行審查。

### 背景執行、恢復與移交

- 預設在前景執行並直接回傳結果。審查、對抗式審查、稽核與 rescue 加上 `--background` 後會立即回傳工作 ID。`/grok:status [job-id]` 顯示進度（`--wait` 會等待工作結束），`/grok:result [job-id]` 顯示回答，`/grok:cancel [job-id]` 停止工作。前景執行也會列出。
- `/grok:rescue --resume [job-id] <task>` 在原本的 Grok 工作階段中繼續同一儲存庫先前的 rescue 任務，`--fresh` 則重新開始。編輯權限不會從上一次執行繼承。
- `/grok:transfer [--source <claude-jsonl>]`（僅限 Claude Code）將目前的 Claude 對話交給新的 Grok 工作階段，並顯示用於繼續對話的 `grok --resume <session-id>` 指令。您與 Claude 寫下的文字會傳送給 xAI；工具的輸入輸出、思考過程與子代理的訊息不包含在內。只能使用 `~/.claude/projects` 中的記錄。包含空格的路徑請用單引號括起來。
- `/grok:setup --enable-review-gate`（僅限 Claude Code）會在 Claude 每次於此儲存庫停止時，讓 Grok 審查上一輪工作。如果 Grok 發現問題，Claude 會繼續一次以進行修正。預設關閉，每次審查都會消耗 Grok 額度。使用 `--disable-review-gate` 關閉。
- 工作記錄保存在儲存庫之外的外掛資料目錄中，每個儲存庫最多 50 筆，包含回答與請求的前 96 個字元。Claude Code 工作階段結束時，會停止該工作階段執行中的工作並刪除其記錄。

## MCP 伺服器

無法載入外掛的 MCP 用戶端以及 Toolport 等閘道，可以使用隨附的 stdio 伺服器。請用 `git clone https://github.com/1llum1n4t1s/KG.grok-plugin-cc` 取得，並將 `<plugin-root>` 換成其中 `plugins/grok` 的絕對路徑；用 `git pull` 更新。不要指向宿主的外掛快取，其路徑會隨版本變更。

```json
{
  "command": "bun",
  "args": ["--config=<plugin-root>/config/bunfig.toml", "--no-env-file", "<plugin-root>/scripts/grok-mcp.mjs"]
}
```

提供 `review`、`adversarial_review`、`audit`、`x_search`、`rescue`、`imagine`、`video` 和 `setup`；`cwd` 必須是絕對路徑。`rescue` 僅在 `write: true` 時編輯檔案，`imagine` 和 `video` 將檔案儲存在 `cwd` 內，其餘為唯讀。在 Claude Code 和 Codex 中，使用外掛本身即可。

請將用戶端的請求逾時設為至少 600 秒。伺服器會在 590 秒後停止執行；可用 `GROK_MCP_TIMEOUT_SECONDS` 變更，並使其至少比用戶端的上限短 10 秒，以便仍能收到被停止執行的結果。

## 顯示語言

companion 的訊息依序遵循 `GROK_PLUGIN_LANGUAGE`、`LC_ALL`、`LC_MESSAGES`、`LANG`、系統語言，最後是英文（`ja`、`en`、`zh-CN`、`zh-TW`、`ko`、`es`、`fr`、`de`、`pt-BR`）。`--language` 是獨立的設定：它設定 Grok 審查文字的語言。

## 疑難排解

- HTTP 402 且顯示 `usage balance exhausted`：Grok Build 的使用額度（與訂閱的影像產生共用）已用盡；請在恢復後重試。
- 如果影像工具需要 SuperGrok 訂閱，請使用包含 Imagine 的方案，或使用搭配 `--allow-api-billing` 的 API 金鑰。
- 逾時、權限遭拒、審查不完整或 agent 停止未獲確認，皆屬呼叫失敗；請勿將部分輸出視為完整結果。
- 參考影像：`--image <path>`（可重複）用於傳入要編輯或參考的 PNG、JPEG 或 WebP 檔案。檔案可以位於儲存庫之外，且不會被修改。僅編輯一張影像時，會保持該影像的長寬比。
- 影像模型：`--image-model <id>`（`GROK_PLUGIN_IMAGE_MODEL`），編輯時使用 `--image-edit-model <id>`（`GROK_PLUGIN_IMAGE_EDIT_MODEL`）。預設值為 `grok-imagine-image-2.0`，除非您自行設定了 `GROK_IMAGE_GEN_MODEL_OVERRIDE` / `GROK_IMAGE_EDIT_MODEL_OVERRIDE`。傳入 `auto` 可讓 Grok 自行選擇。`--effort` 設定的是聊天推理深度，而非影像品質。
- 在唯讀審查與任務中，Python、Node.js、Bun 與 shell 包裝器會被拒絕；請使用內建檔案工具檢查證據。

關於從原始碼建置與驗證，請參閱 [開發指南](CONTRIBUTING.md#english)。執行階段的結構說明於 [DESIGN.md](DESIGN.md)。
