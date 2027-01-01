# モデル既定と Grok 起動

- 既定モデル・推論深度・別名（`lib/companion-logic.mts` の `MODEL_ALIASES`、`session-config.mts` の `pickNewestModel` と `NEWEST_FALLBACKS`）を変えるときは `tests/model-defaults.test.mjs` と `tests/runtime.test.mjs` の関連ケースを確認し、明示指定を既定候補で置き換えない契約を保つ。
- Grok の起動環境や ACP 接続・権限処理を変えるときは `tests/grok-env.test.mjs`、`tests/acp.test.mjs`、`tests/runtime.test.mjs` の関連ケースを確認する。
- JSONL 受信を変えるときは `tests/acp-transport-e2e.test.mjs` で巨大・分割応答、受信中のキャンセル、不正 JSON 後の終了も確認する。
