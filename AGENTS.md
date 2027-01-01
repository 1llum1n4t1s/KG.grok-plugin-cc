# リポジトリ作業規約

## 正本と構造

- 利用者向け手順は [README.md](README.md)、構造と不変条件は [DESIGN.md](DESIGN.md) を参照する。DESIGN.md は設計資料として扱う。
- 配布実装は `plugins/grok/`。Claude Code の入口は `commands/` と `agents/`、Claude 専用 helper は `claude-skills/`、Codex の入口は `codex-skills/`、共通実装は `scripts/` に置く。MCP の入口は `scripts/grok-mcp.mts`。

## 共通の検証

- 実装変更後は `bun run build`、`bun run check-generated`、`bun run test` を実行する。manifest の整合性は `bun run check-version` で確認する。
- TypeScript の正本は `.mts`。`.mjs` は生成物で直接編集しない。
- テストは fake Grok と、リポジトリ外の一時ディレクトリを使い、実アカウントへの実行と分離する。
- companion を手元で動かして確かめるときは、利用枠を使わないよう `bun .claude/skills/run-kg-grok-plugin-cc/driver.mjs`（`smoke OK` で成功。任意の引数は `run <args>`）を使う。fake Grok と使い捨ての git リポジトリで動き、全件テストの代わりにはならない。
- 公開 CLI は、1 回の呼び出しで Grok を 1 回だけ直接起動する。共有 broker は使わない。背景実行は 1 ジョブにつき切り離した companion 1 つとし、停止時の自動レビューは利用者が有効にしたワークスペースでだけ動かす。旧版（1.1.1 以前）の状態ファイルは読まず、移行もしない。

## 変更前に読む文書

- ランタイム・ビルド・生成物を変える前に [runtime-and-build.md](docs/agents/runtime-and-build.md) を読む。
- Windows helper や所有プロセスを変える前に [windows-helper.md](docs/agents/windows-helper.md) を読む。
- コマンド・manifest・skill・ホスト入口を変える前に [host-entrypoints.md](docs/agents/host-entrypoints.md) を読む。
- 実行経路・ジョブの記録・hook・標準入力を変える前に [foreground-and-stdin.md](docs/agents/foreground-and-stdin.md) を読む。
- 既定モデルや Grok の起動・ACP を変える前に [models-and-grok-launch.md](docs/agents/models-and-grok-launch.md) を読む。
- 権限・シェル許可リスト・レビュー出力を変える前に [permissions-and-review.md](docs/agents/permissions-and-review.md) を読む。
- 文書・README・利用者向け文言を変える前に [docs-and-i18n.md](docs/agents/docs-and-i18n.md) を読む。
