# 設計

## 目的と構造

Claude Code・Codex と、MCP クライアントから既存の Grok Build CLI を呼び出す薄い橋渡し。認証・モデル・外部サービス・会話の保存は Grok Build が担う。

## 主要コンポーネント

Claude 専用 helper（`commands/`・`agents/`・`claude-skills/`）と Codex 公開 skill（`codex-skills/`）は別ディレクトリで、ホスト固有の指示を混在させない。ランタイムの正本は TypeScript の `.mts` で、生成した `.mjs` を直接実行する。Windows helper の正本は `plugins/grok/native/` の Rust で、配布バイナリは Git 管理する。

詳細: [構成表・ビルドと配布の境界](docs/design/components.md)

## 実行経路とデータフロー

各 review、adversarial-review、audit、task、imagine、video、transfer は、Grok を 1 回だけ起動して結果を返す。既定は前景で、review・adversarial-review・audit・task は `--background` で切り離した companion に同じ処理を任せられる。共有 broker は置かない。task は、同じワークスペースで記録したセッションだけを ACP の `session/load` で再開できる。停止時の自動レビューは既定で無効。

MCP の入口（`grok-mcp.mjs`）は companion の各機能をツールとして公開し、呼び出しごとに companion を子プロセスとして 1 回実行する。

詳細: [プロセス所有・ACP 接続・レビュー送信](docs/design/execution-flow.md)、[ジョブの記録・停止・再開・hook](docs/design/jobs-and-sessions.md)、[未コミットの変更の収集](docs/design/execution-flow.md#未コミットの変更の収集)

## 重要な不変条件

- 権限: レビュー・監査・読み取り専用タスクは許可リストで判定し、書込みは編集依頼の task の `--write` だけ。完全なアクセス隔離は保証しない。正常終了には `end_turn`、権限拒否なし、agent の終了確認が要り、不完全な結果を承認扱いしない。表示言語は環境変数・OS の順に判定する。詳細: [権限・終了判定・表示言語](docs/design/safety-invariants.md)
- 秘密の保護: git-crypt や独自の git filter の跡があるリポジトリは、復号した秘密を AI へ送らないよう、レビュー（`review`・`adversarial-review`・`audit`・停止時）を断る。Git LFS だけなら対象外で、回避する指定は無い。跡が残っていないリポジトリは見分けられない。詳細: [権限・終了判定・表示言語](docs/design/safety-invariants.md)
- ジョブ: 記録はリポジトリの外に置き、保存に失敗しても回答を返す。停止は記録した pid が本人のプロセスだと確かめてから行い、確かめられなければ止めない。再開しても書込みの許可は引き継がない。詳細: [ジョブの記録・停止・再開・hook](docs/design/jobs-and-sessions.md)
- モデル: 明示指定を既定候補で置き換えない。402 の利用枠不足と画像権限不足は限定条件でだけ分類する。詳細: [モデル選択とエラー分類](docs/design/model-selection.md)
- imagine: `XAI_API_KEY` があるときは `--allow-api-billing` が無ければ起動しない。画像モデルは文字種だけ検証して渡す。参照画像は形式を確かめ、複製せずパスで渡す。詳細: [課金・モデル指定・参照画像](docs/design/imagine-contract.md)
- video: 課金の境界は imagine と同じ。1 回の実行で `reference_to_video` の許可は 1 回、保存は 1 本だけで、自動では作り直さない。詳細: [動画生成](docs/design/video-contract.md)

利用方法は [README.md](README.md)、Codex 入口の実行契約は [codex-runtime.md](plugins/grok/references/codex-runtime.md)、変更時の検証手順は [AGENTS.md](AGENTS.md) を参照する。
