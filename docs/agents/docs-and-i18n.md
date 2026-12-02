# 文書と表示文言

- 文書だけの変更は参照先、実装との整合性、`git diff --check` を確認する。
- 利用者向けの変更を README に反映するときは、英語の `README.md`（正本）と `README.ja.md`・`README.zh-CN.md`・`README.zh-TW.md`・`README.ko.md`・`README.es.md`・`README.fr.md`・`README.de.md`・`README.pt-BR.md` の全言語版を同時に直す。コマンド・パス・設定キー・製品名・URL は訳さない。
- 利用者へ直接見せる文言（companion の出力・エラー・ヘルプ・レビューの見出し）は `plugins/grok/scripts/locales/<タグ>.json` の 9 言語（ja・en・zh-CN・zh-TW・ko・es・fr・de・pt-BR）の辞書に置き、コードは `scripts/lib/i18n.mts` の `t(キー)` で参照する。文言を足したら 9 言語の辞書を同時に更新し、`tests/i18n.test.mts`（キー集合・プレースホルダーの整合）を通す。
- 言語は `GROK_PLUGIN_LANGUAGE` → `LC_ALL` → `LC_MESSAGES` → `LANG` → OS の表示言語 → 英語の順に判定する。
- AI が読む文言（プロンプト・skills・コマンド定義・スキーマ）は英語に統一し、訳さない。利用者へ表示される固定の文言は、例外・`--json` の人が読む欄（`parseError` など）も含めて辞書化し、OS・Git・Grok から受け取った詳細は `{detail}` で埋め込み訳さない。
- ライブラリ内で `t()` を使うキーは、走査できるよう文字列リテラルで渡す。新しい `t()` 参照をテストで英語照合するプロセス内テストは、先頭で `GROK_PLUGIN_LANGUAGE = "en"` に固定する。
- `--language` は Grok の応答言語の指定で、表示言語とは別である。
