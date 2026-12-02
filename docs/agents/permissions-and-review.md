# 権限とレビュー出力

- 権限や構造化レビュー出力を変更するときは [設計の不変条件](../../DESIGN.md#重要な不変条件) と対応するテストを照合する。
- レビュー結果の契約は `schemas/review-output.schema.json`、`prompts/`、共通ランタイムの判定・表示をそろえ、`tests/render.test.mjs` と前景 E2E で確認する。
- 読み取り専用シェル許可リストの変更は `tests/shell-allowlist.test.mjs` を確認する。
