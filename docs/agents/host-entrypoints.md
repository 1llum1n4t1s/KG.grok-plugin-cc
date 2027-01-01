# コマンドとホスト入口

- コマンドの挙動を変えるときは両ホストの入口、共通ランタイム、関連テストを照合する。CLI の引数や起動手順は、`plugins/grok/scripts/grok-companion.mts` のオプション一覧、`lib/args.mts` と `lib/companion-logic.mts` の解析、`scripts/locales/*.json` の `cli.usage`（ヘルプ）とも照合し、`tests/commands.test.mjs` と `tests/runtime.test.mjs` の関連ケースを確認する。Codex の実行契約（前景と背景の実行、プロンプトファイル、起動失敗時の復旧）は [codex-runtime.md](../../plugins/grok/references/codex-runtime.md) を参照する。
- companion のサブコマンドや引数、X 検索の依頼文を変えるときは、MCP の入口も照合する。MCP サーバー（`scripts/lib/mcp-server.mts`）は companion の引数を自分で組み立て、X 検索の指示を `prompts/x-search.md` に別に持つためである。`tests/mcp-server.test.mts` で確認する。
- marketplace は `.claude-plugin/marketplace.json` と `.agents/plugins/marketplace.json`、配布 manifest は `plugins/grok/.claude-plugin/plugin.json` と `plugins/grok/.codex-plugin/plugin.json` を照合する。
- skill の追加・移動時は、両 manifest の `skills` と `tests/commands.test.mjs` を照合し、Claude 専用 helper を Codex の公開 skill ディレクトリへ混在させない。構成は [DESIGN.md](../../DESIGN.md#主要コンポーネント) を参照する。
- ホスト連携を変えるときは `tests/commands.test.mjs` の関連ケースと、`hooks/hooks.json`（Claude Code の SessionStart・SessionEnd・Stop）、`hooks/codex-hooks.json`（空の登録。Codex の manifest が指す）を照合する。Codex は既定で `hooks/hooks.json` を読むため、Codex の manifest から `hooks` の指定を外さない。テストの fake Grok と一時ディレクトリを使って、実アカウントへの実行と分離する。一時領域は `tests/helpers.mjs` と同様にリポジトリ外へ置き、Git 基点の検出がテスト対象へ干渉しないようにする。
- 両ホストの入口で plugin root と空白を含むパスを扱う。複数行タスクのプロンプトファイルと引数の渡し方は Codex 実行契約にそろえる。
- Claude Code のコマンドが呼び出し側から `--prompt-file` を受け取る場合、そのファイルは書き換えず削除しない。後片付けは渡した側の責任で、コマンドが消すのは自分で作ったファイルだけである。`/grok:x` は検索の指示を落とさないよう、ファイルをそのまま転送せず内容を依頼文に組み込む。
- 利用者だけが始める `status`・`result`・`cancel`・`transfer` には `disable-model-invocation: true` を付ける。`transfer` は会話を xAI へ送るためで、ほかの 3 つは出力をそのまま見せるだけで足りるためである。
- 背景実行は companion の `--background` を使い、Claude Code の `run_in_background` と併用しない（ジョブの記録と停止の対象が二重になるため）。
- 入口の起動手順や companion 内部の子プロセスで Bun を起動するときは、`--no-env-file` に加えて `--config=<plugin-root>/config/bunfig.toml` を渡す。省くと、作業対象の `bunfig.toml` の `preload` が先に実行されるためである。入口の記述は `tests/commands.test.mjs` で確認する。
