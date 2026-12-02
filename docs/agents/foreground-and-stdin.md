# 前景実行と標準入力

- 公開 CLI は前景・新規セッションの直接接続を維持する。通常経路へ旧 broker、状態の読込み・移行、自動 hook を接続しない。責務の境界は [DESIGN.md](../../DESIGN.md#実行経路とデータフロー) を参照する。
- 標準入力の読取りを変えるときは `scripts/lib/fs.mjs` の非同期 API と全呼出し元の `await` を照合し、`tests/runtime.test.mjs` のパイプ入力・プロンプト優先順位を確認する。
- 前景実行を変えるときは `tests/foreground-bridge-e2e.test.mjs` で旧状態を読まないこと、読み取り専用権限、agent の終了と終了未確認時の失敗、RPC エラー・利用枠不足の表示、再開オプションの拒否を確認する。この E2E は Windows で skip されるため、未実行と成功を区別する。
