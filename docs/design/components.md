# 主要コンポーネント（詳細）

以下のパスは Git ルート基準。Claude 専用 helper と Codex 公開 skill は、それぞれの manifest が異なるディレクトリを公開し、ホスト固有の指示を混在させない。

ランタイム、管理スクリプト、テストの正本は TypeScript の `.mts`。`bun run build` で同じ場所へ `.mjs` を生成し、配布用の生成物も Git 管理する。Windows helper の正本は `plugins/grok/native/` の Rust と Cargo.lock。PowerShell / CMD 実装は使用しない。両ホストは Windows・macOS・Linux で Bun 1.5.0 以降を使い、`.mjs` を直接実行する。Node.js は使わない。起動は `bun "--config=<plugin-root>/config/bunfig.toml" --no-env-file` で行う（`--config` が無いと、作業対象の `bunfig.toml` の `preload` が companion より先に実行される。companion 内部の Bun 子プロセスも同じ）。Windows の対応アーキテクチャでは同梱 executable を呼ぶ。利用者には Git と Bun が必要で、Rust、MSVC、コンパイラ、実行時ダウンロードは不要。生成物の照合と開発手順は [CONTRIBUTING.md](../../CONTRIBUTING.md) を参照する。

| 構成 | 責務 |
| --- | --- |
| `plugins/grok/commands/`、`agents/`、`claude-skills/` | Claude Code の入口と専用 helper。Grok に仕事を頼む `commands/` は、利用者が起動したスキルの工程からも使えるよう、モデルからの呼出しを許可し（`disable-model-invocation` を付けない）、使う条件を各 `description` に書く。`status`・`result`・`cancel`・`transfer` は利用者だけが呼び出す |
| `plugins/grok/codex-skills/` | Codex の公開入口。Codex の manifest だけがこのディレクトリを指す。Claude Code は既定の `skills/` も読むうえ、プラグイン skill の `disable-model-invocation` を無視するため、Codex 用入口は既定の `skills/` に置かない。`disable-model-invocation: true` は Codex が自動呼出ししないための指定として残す。例外の `grok-imagine-runtime` と `grok-video-runtime` は他の工程から画像・動画を生成するためにモデルが呼び出す skill で、この指定を持たず、Claude 専用 helper と同じ名前・契約を Codex の実行契約で記述する |
| `plugins/grok/scripts/grok-companion.mjs` | CLI 引数の解釈とサブコマンドの振り分け、出力 |
| `plugins/grok/scripts/lib/runs.mjs`、`media-runs.mjs`、`transfer.mjs` | 1 回の実行の本体（レビュー・監査・task、画像・動画、会話の引き継ぎ）。前景と背景で共用する |
| `plugins/grok/scripts/lib/state.mjs`、`file-lock.mjs`、`jobs.mjs`、`process-identity.mjs` | ジョブの記録と排他、背景の起動・停止・再開対象の選択、pid の使い回しの見分け |
| `plugins/grok/scripts/lib/job-commands.mjs`、`job-render.mjs` | status・result・cancel の処理と表示 |
| `plugins/grok/scripts/lib/claude-transcript.mjs` | Claude Code の会話記録の場所の検証と、文章の取り出し |
| `plugins/grok/scripts/lib/worktree.mjs` | macOS/Linux の未コミットの変更の収集。改行の変換の判定は Windows の収集も使う |
| `plugins/grok/scripts/lib/git-env.mjs` | git を起動するときの実行ファイルの解決と、引き継がない環境変数 |
| `plugins/grok/scripts/session-lifecycle-hook.mjs`、`stop-review-gate-hook.mjs` | Claude Code の hook。`hooks/hooks.json` が登録する。Codex の manifest は空の `hooks/codex-hooks.json` を指す |
| `plugins/grok/scripts/grok-mcp.mjs` と `lib/mcp-server.mjs` | プラグインを読み込めない MCP クライアント向けの stdio サーバー。ツールの引数を検証し、companion を子プロセスとして実行する。依存パッケージは使わない |
| `plugins/grok/scripts/lib/companion-logic.mjs` | 引数の解釈・モデル別名・診断・レビュープロンプトの組み立て。I/O なし |
| `plugins/grok/scripts/lib/grok.mjs` と ACP 関連 | Grok の新規プロセスへの直接接続、権限と結果 |
| `plugins/grok/scripts/lib/shell-allowlist.mjs` | 読み取り専用実行で許可するシェルコマンドの判定。セキュリティ境界の判定を実行本体から分け、`grok.mjs` は既存の公開名 `classifyShellCommand` を再 export する |
| `plugins/grok/scripts/lib/language.mjs` | `--language` の BCP 47 言語タグの検証と正規化。Grok 起動前に拒否できるよう、単体テストの対象として companion から分けている |
| `plugins/grok/scripts/lib/i18n.mjs` と `plugins/grok/scripts/locales/<タグ>.json` | companion が利用者へ直接見せる固定文言（setup の結果・レビューの見出しと対象・診断・ヘルプ、利用者が見るエラー（Git の安全のための未完了理由、レビュー結果の検証、ACP・Windows agent の起動と通信の失敗、ターン終了の未確認、権限拒否の理由。拒否理由は Grok へ返らず利用者表示と `permissionDenials` だけに使う）、`--json` の `parseError` など人が読む欄）の 9 言語辞書と表示言語の判定。コードは `t(キー)` で参照し、辞書に無いキーは英語、英語にも無ければキーそのものを返す。`--language`（Grok の応答言語）とは独立。訳す境界は「利用者へ表示される固定の文言は訳す。OS・Git・Grok から受け取った詳細（例外 message、stderr の転記、`JSON.parse` の message）は `{detail}` などのプレースホルダーでそのまま埋め込む。AI へ送るプロンプト・skills・スキーマ（レビューの `TARGET_LABEL` を含む英語の対象ラベル）と、利用者へ届かない内部の状態確認用の文言は訳さない」。機械可読な判別は `classification`・`rpcCode`・`status`・`code` で行い、人が読む欄は表示言語で変わる |
| `plugins/grok/native/` | Windows の `supervisor`、`identity`、`git-snapshot` を実装する Rust helper とテスト用 shim |
| `plugins/grok/bin/win32-{x64,arm64}/grok-windows-helper.exe` | Rust 1.101.0（gnullvm）と llvm-mingw 20261215 で生成し Git 管理する Windows 配布バイナリ。ビルド用 `native/target/` は配布しない |
| `plugins/grok/prompts/`、`plugins/grok/schemas/` | レビュープロンプトと構造化結果の契約 |
| `tests/` | fake Grok によるランタイムとホスト入口の検証 |

Windows 配布生成はツールチェーンと Rust flags を固定し、CI で同梱 exe と再生成物の SHA-256 一致を確認する。利用者環境でビルドしない配布方式でも、ソースから同一バイナリを再現できるようにするための境界である。固定版と再生成手順は [CONTRIBUTING.md](../../CONTRIBUTING.md) を参照する。
