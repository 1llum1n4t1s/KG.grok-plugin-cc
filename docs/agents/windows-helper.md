# Windows helper

- helper は `plugins/grok/bin/win32-{x64,arm64}/grok-windows-helper.exe` を Git 管理し、利用者環境でのダウンロード・ビルドは行わない。
- 変更時は Rust 1.101.0（host `x86_64-pc-windows-gnullvm`）と llvm-mingw 20261215（`bun run setup:native` で `.toolchains/` へ導入）を用意して `bun run build:native`、`bun run check:native`、`bun run test`（Rust 単体テストと Windows の所有プロセス・Git 境界テストを含む。素の `cargo test` は rustup proxy が msvc host を選ぶため使わない）を実行する。VS・Windows SDK は不要。
- 配布生成は固定 Rust flags と固定 release profile を使用し、ビルド後に PE・import DLL・パス漏れを検査する。CI の `windows-2025` はツールを runner image から取らず、同梱 exe を上書きせず SHA-256 の完全一致を必須確認する。再生成手順は [CONTRIBUTING.md](../../CONTRIBUTING.md) を参照する。
- Rust の版を上げるときは、`rust-toolchain.toml`、`scripts/rust-toolchain-paths.mts`、`.github/workflows/dependency-validation.yml`、CONTRIBUTING.md（英日）と、この文書・[components.md](../design/components.md) の記載をそろえ、helper を再生成する。版が複数箇所に固定されているため、Dependabot の rust-toolchain PR は自動マージの対象外にしている。
- agent の停止と終了確認を変えるときは `tests/foreground-owned-process-e2e.test.mjs` と各 OS の所有プロセス関連テストを確認する。
