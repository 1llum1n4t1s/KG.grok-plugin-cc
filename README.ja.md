[English](README.md) | [日本語](README.ja.md) | [简体中文](README.zh-CN.md) | [繁體中文](README.zh-TW.md) | [한국어](README.ko.md) | [Español](README.es.md) | [Français](README.fr.md) | [Deutsch](README.de.md) | [Português (Brasil)](README.pt-BR.md)

# Claude Code・Codex 向け Grok プラグイン

Claude Code や Codex から Grok Build を使い、コードレビュー、リポジトリ監査、X 検索、タスクの委任、画像生成を行えます。本プロジェクトは [openai/codex-plugin-cc](https://github.com/openai/codex-plugin-cc) のフォークです。詳細は [NOTICE](NOTICE) を参照してください。

## 必要環境とインストール

[Grok Build](https://x.ai/cli)（`grok agent stdio` が使えることが必要です。使えない場合は `grok update` を実行してください）をインストールし、ログインまたは API キーを設定してください。Git 2.45 以降（または `--no-lazy-fetch` のバックポート版）も必要です。Windows・macOS・Linux では Bun 1.5.0 以降が必要です。Node.js は使いません。Grok の利用は使用するアカウントまたは API キーに課金されます。Windows 用 helper は同梱されており、Rust や MSVC は不要です。

Claude Code では次を実行します。

```text
/plugin marketplace add 1llum1n4t1s/KG.grok-plugin-cc
/plugin install grok@kagayoi-grok
```

Codex では次を実行します。

```bash
codex plugin marketplace add 1llum1n4t1s/KG.grok-plugin-cc
codex plugin add grok@kagayoi-grok
```

新しい Codex タスクでスキルを読み込みます。インストールはホストごとに別々に行ってください。

### 更新

`/plugin` > **Marketplaces** > `kagayoi-grok` で自動更新を有効にする（既定は無効）か、`claude plugin update grok@kagayoi-grok` を実行し、その後 `/reload-plugins` を実行します。Codex では `codex plugin marketplace upgrade kagayoi-grok` を実行し、新しいタスクを開始します。

## コマンド

Claude Code では `/grok:review`、`/grok:adversarial-review`、`/grok:audit`、`/grok:imagine`、`/grok:video`、`/grok:rescue`、`/grok:x`、`/grok:setup` を使います。Codex では対応する `grok:source-command-<name>` スキルを選びます。レビュー・監査・X 検索は読み取り専用です。rescue は編集も依頼できます。インストールや認証に失敗したら `/grok:setup` を実行してください。`/grok:setup` は、使えるモデルの一覧、既定のモデル、プランの残り枠（Grok が返せるとき）も表示します。

- `/grok:review --scope working-tree` は Windows でローカル変更をレビューします（`auto` と `working-tree` は安全なスナップショットを完全に取得できることが条件で、取得できなければ失敗します）。macOS/Linux ではコミット済みの変更に `--scope branch` または `--base <ref>` を使います。未コミット変更は差分に含まれません。
- `/grok:audit authentication` はリポジトリ全体の監査を絞り込みます。`/grok:rescue <task>` はタスクを委任します。レビュー・敵対的レビュー・監査には `--language <BCP 47 tag>` と `--effort <low|medium|high>` を指定できます。
- `/grok:imagine <description>` は生成した画像をワークスペース内の `grok-imagine/`、またはワークスペース内の `--output <path>` へコピーします。`grok login` ではサブスクリプションの共有週間利用枠を使います。`XAI_API_KEY` があるときは、`--allow-api-billing` を付けるまで停止します。API の画像は xAI の料金で課金されます（`grok-imagine-image-2.0` は $0.04/img から）。
- `/grok:video --first-frame <path> <description>` は短い動画を 1 本（既定は 8 秒・720p）生成し、MP4 をワークスペース内の `grok-video/`、またはワークスペース内の `--output <name>` へコピーします。`--duration <1-15>`, `--resolution <480p|720p>`, `--aspect <1:1|16:9|9:16|4:3|3:4|3:2|2:3>`, `--first-frame`, `--last-frame` で指定でき、フレーム画像はワークスペース内のファイルを絶対パスで渡します。課金の扱いは `/grok:imagine` と同じで、`--allow-api-billing` も同様です。自動では作り直しません。Zero Data Retention の設定で拒否された場合は、grok の `/privacy` で変更してください。 `--first-frame` か `--last-frame` のどちらかは必須です。

各実行は新しい Grok セッションを前景で開始し、その結果を直接返します。会話の続きは Grok 本体で行ってください。自動レビューと旧 status・result・cancel・タスク再開コマンドは利用できません。

companion は読み取り専用の権限を許可リストで判定し、ACP のファイル要求のパスを検査します。明示的に編集を依頼したタスクはワークスペースを変更できます。OS サンドボックスではなく、symlink 経由を含む完全なアクセス隔離は保証しません。結果と変更を確認してから利用してください。

## MCP サーバー

プラグインを読み込めない MCP クライアントや、Toolport などのゲートウェイからは、同梱の stdio サーバーを使えます。`git clone https://github.com/1llum1n4t1s/KG.grok-plugin-cc` で取得し、`<plugin-root>` をその中の `plugins/grok` の絶対パスに置き換えてください。更新は `git pull` で行います。ホストのプラグインキャッシュは版ごとにパスが変わるので、指定しないでください。

```json
{
  "command": "bun",
  "args": ["--config=<plugin-root>/config/bunfig.toml", "--no-env-file", "<plugin-root>/scripts/grok-mcp.mjs"]
}
```

使えるツールは `review`・`adversarial_review`・`audit`・`x_search`・`rescue`・`imagine`・`video`・`setup` です。`cwd` には絶対パスを渡します。`rescue` がファイルを編集するのは `write: true` のときだけで、`imagine` と `video` は `cwd` の中へ保存します。ほかは読み取り専用です。Claude Code と Codex では、プラグインだけで足ります。

クライアントのリクエストのタイムアウトは 600 秒以上にしてください。サーバーは 590 秒で実行を止めます。変えるときは `GROK_MCP_TIMEOUT_SECONDS` に、クライアントの上限より 10 秒以上短い秒数を指定します（止めた実行の結果を受け取るためです）。

## 表示言語

companion のメッセージは `GROK_PLUGIN_LANGUAGE`、`LC_ALL`、`LC_MESSAGES`、`LANG`、システムの言語、英語の順に判定した言語で表示します（`ja`、`en`、`zh-CN`、`zh-TW`、`ko`、`es`、`fr`、`de`、`pt-BR`）。`--language` は別の設定で、Grok のレビュー本文の言語を決めます。

## トラブルシュート

- HTTP 402 と `usage balance exhausted`: Grok Build の利用枠（サブスクリプションの画像生成と共有）が不足しています。回復後に再実行してください。
- 画像ツールに SuperGrok のサブスクリプションが必要と返った場合は、Imagine を含むプランを使うか、`--allow-api-billing` を付けた API キーを使ってください。
- タイムアウト、権限拒否、不完全なレビュー、agent の終了未確認は実行失敗です。途中の出力を完了したものとして扱わないでください。
- 参照画像: `--image <path>`（繰り返し可）で、編集元や参考にする PNG・JPEG・WebP を渡します。リポジトリの外のファイルも指定でき、元のファイルは変わりません。1 枚だけの編集では、その画像の縦横比のままになります。
- 画像モデル: `--image-model <id>`（`GROK_PLUGIN_IMAGE_MODEL`）、編集には `--image-edit-model <id>`（`GROK_PLUGIN_IMAGE_EDIT_MODEL`）を使います。既定は `grok-imagine-image-2.0` です。ただし利用者自身が `GROK_IMAGE_GEN_MODEL_OVERRIDE` / `GROK_IMAGE_EDIT_MODEL_OVERRIDE` を設定している場合は除きます。`auto` を指定すると Grok に選ばせます。`--effort` はチャットの推論深度で、画像の品質ではありません。
- 読み取り専用のレビューと task では Python・Node.js・Bun・シェルラッパーは拒否されます。証拠の確認には組込みのファイルツールを使ってください。

ソースからのビルドと検証は [開発ガイド](CONTRIBUTING.md#日本語)、実行時の構造は [DESIGN.md](DESIGN.md) を参照してください。
