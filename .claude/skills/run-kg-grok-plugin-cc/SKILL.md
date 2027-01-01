---
name: run-kg-grok-plugin-cc
description: KG.grok-plugin-cc（Claude Code から Grok Build を使うプラグイン）の companion の起動・実行・ビルド・テスト・動作確認。利用枠を使わずに review や task を試すときに使う。
---

Bun で動く CLI（`plugins/grok/scripts/grok-companion.mjs`）。画面はない。`.claude/skills/run-kg-grok-plugin-cc/driver.mjs` が fake grok と使い捨ての git リポジトリで動かす。パスはリポジトリ直下からの相対。

## セットアップ

Bun 1.5.0 以降。`.mjs` は生成物で Git 管理されている。Windows helper は同梱の `plugins/grok/bin/` を使う。

```bash
bun install --frozen-lockfile
bun run check-generated
bun run check-version
```

## 実行（driver）

```bash
bun .claude/skills/run-kg-grok-plugin-cc/driver.mjs
```

`help`、`setup`、`task`、ブランチ差分の `review` を通し、`smoke OK` で終わる。

同じ環境で任意の引数を実行（fake の返答は固定の review JSON）:

```bash
bun .claude/skills/run-kg-grok-plugin-cc/driver.mjs run task --json "hi"
```

## 実物の確認（利用枠を使わない範囲）

```bash
bun plugins/grok/scripts/grok-companion.mjs help
bun plugins/grok/scripts/grok-companion.mjs setup --json
```

`setup` は実物の grok の導入と認証を確かめるだけ（生成はしない）。`review`・`audit`・`task`・`transfer`・`imagine`・`video` を driver なしで実行すると利用枠を使う。

## テスト

```bash
bun --no-env-file --no-install test ./tests/args.test.mjs
```

## 注意

- Windows では `tests/fake-grok-fixture.mjs` が `GROK_TEST_SHIM` を要求するので、driver は仮の値で通して fake を exe にコンパイルしている。全件の `bun run test` は Rust のビルドを伴う。
