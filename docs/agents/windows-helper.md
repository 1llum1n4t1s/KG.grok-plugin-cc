# Windows helper

- helper は `plugins/grok/bin/win32-{ia32,x64,arm64}/grok-windows-helper.exe` を Git 管理し、利用者環境でのダウンロード・ビルドは行わない。
- 変更時は Rust 1.97.1、VS 18.11.12328.437、既定 VC toolset 14.51.36231、Windows SDK 10.0.26100.0 を用意して `bun run build:native`、`bun run check:native`、`cargo test --locked --manifest-path plugins/grok/native/Cargo.toml` と Windows の所有プロセス・Git 境界テストを実行する。
- 配布生成は固定 Rust flags を使用し、VS / VC の版の相違や SDK 不足は失敗する。CI の `windows-2025-vs2026` は同梱 exe を上書きせず SHA-256 の完全一致を必須確認する。再生成手順は [CONTRIBUTING.md](../../CONTRIBUTING.md) を参照する。
- agent の停止と終了確認を変えるときは `tests/foreground-owned-process-e2e.test.mjs` と各 OS の所有プロセス関連テストを確認する。
