# 実行経路・ジョブ・標準入力

- 公開 CLI は、1 回の呼び出しで Grok を 1 回だけ直接起動する。共有 broker を足さない。旧版の状態ファイルは読まず、移行もしない。責務の境界は [DESIGN.md](../../DESIGN.md#実行経路とデータフロー)、ジョブの契約は [jobs-and-sessions.md](../design/jobs-and-sessions.md) を参照する。
- 背景ジョブは、切り離した companion が前景と同じ処理（`scripts/lib/runs.mts`）を 1 回だけ実行する。前景と背景で判定・権限・出力を分けない。
- ジョブの記録・停止・再開・hook・引き継ぎを変えるときは `tests/jobs.test.mjs`（全 OS で動く）と `tests/claude-transcript.test.mjs` を確認する。テストでは `GROK_COMPANION_PLUGIN_DATA` を一時ディレクトリに向け、利用者の記録に触れない（`tests/helpers.mts` の `grokFixtureEnv` が設定する）。
- 標準入力の読取りを変えるときは `scripts/lib/fs.mjs` の非同期 API と全呼出し元の `await` を照合し、`tests/runtime.test.mjs` のパイプ入力・プロンプト優先順位を確認する。
- 前景実行を変えるときは `tests/foreground-bridge-e2e.test.mjs` で旧状態を読まないこと、読み取り専用権限、agent の終了と終了未確認時の失敗、RPC エラー・利用枠不足の表示を確認する。この E2E は Windows で skip されるため、未実行と成功を区別する。
