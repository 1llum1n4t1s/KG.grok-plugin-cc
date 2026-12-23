# ランタイム・ビルド・生成物

- 開発・CI・配布ランタイムはすべて Bun を使い、Node.js は使わない。開発と CI は `package.json` の `packageManager` 指定版、配布ランタイムは Windows・macOS・Linux で Bun 1.5.0 以降を使う。CI の `setup-bun` は `bun-version-file` で同じ指定を読む。依存導入は `packageManager` 指定のBunで `bun install --frozen-lockfile`。lockfile は `bun.lock`。
- `node:` で始まる組み込みモジュールと `@types/node` は、Bun が提供する API とその型として使う。PowerShell（7 を含む）・Windows バッチは既存分を含め実装に使用しない。Bash は使用できる。移行は依頼範囲に限り、Windows helper は `plugins/grok/native/` の Rust を正本とする。
- TypeScript の正本は `.mts`。同じ場所の `.mjs` は `bun run build` で生成し、直接編集しない。`.mjs` の実装・テストを変更するときも対応する `.mts` を編集する。利用者環境でビルドせず実行できるよう生成物も Git 管理する。
- `bun run build` は `tsconfig.acp.json` の TypeScript を型検査し、同じ場所へ `.mjs` を生成する。CI は `check-generated` で型検査付きコンパイルとコミット済み生成物との一致を確認し、別のビルド工程は持たない。
- manifest の整合性は `bun run check-version` で確認する。
- ランタイムは配布される `.mjs` を直接実行する。型検査だけに存在する生成物へ実行を依存させず、`plugins/grok/.generated/` は生成領域として扱う。
