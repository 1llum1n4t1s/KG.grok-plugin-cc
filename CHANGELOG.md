# 変更履歴

Git のバージョン記録・コミット差分と既存の変更履歴をもとに、確認できた版ごとの変更点をまとめています。「Git 記録日」は公開日ではありません。番号の欠番だけから未確認のリリースは補っていません。

## 未リリース

## [1.2.10] — 2027-01-02

- git-crypt や独自の git filter を使う（使った跡がある）リポジトリでは、`review`・`adversarial-review`・`audit`・停止時レビューを行わないようにしました。Git LFS だけなら使えます。回避する指定はありません。跡がどこにも残っていないリポジトリは見分けられません。
- `/grok:transfer` で、引数付きのスラッシュコマンドの発言が消える問題と、閉じていない注入文・中断の行・Claude Code が作った回答が会話として送られる問題を直しました。Claude の本文が引用した囲みと、利用者がバッククォートやコードブロックの中で触れたタグは残します。利用者のコードの囲みの閉じ忘れがあっても注入文は送りません。行の途中のタグや閉じていないタグを注入文の可能性があるとして除いたときは、件数を知らせます。
- 差分、直前の回答、会話に閉じタグが含まれても、Grok へ渡すデータの囲みがそこで終わらないようにしました。
- `--model --write` のように値を書き忘れた指定と、空白だけの値を、エラーにするようにしました。
- `status`・`result`・`cancel` の表示で、制御文字を除き、双方向制御文字を見える形にしました。
- `/grok:review`・`/grok:adversarial-review` が確認なしで使える git を `status` と `diff` だけにし、`/grok:audit` からは git の許可を外しました。
- PowerShell で引数を引用するとき、U+2018 などの引用符も二重にするよう、コマンドの手順に足しました。
- モデルを指定しないときと、別名 `latest`・`fast` を指定したときは、選べるモデルの中から最新版を自動で使うようにしました。Grok の新しい版が出ても、プラグインの更新を待たずに切り替わります。モデル ID を明示した指定はそのまま使います。
- `setup` で、使えるモデルの一覧、既定で使うモデル、プランの残り枠（Grok が返せるとき）を表示するようにしました。
- `review`・`adversarial-review`・`audit` でも `--effort low|medium|high` を指定できるようにしました。MCP のツールでは `effort` で指定します。
- `review`・`adversarial-review`・`audit`・`rescue` を `--background` で背景実行できるようにしました。`/grok:status` で進み具合、`/grok:result` で回答を確認し、`/grok:cancel` で止めます。前景の実行も一覧に載ります。
- `/grok:rescue` に `--resume [id]`・`--resume-last`・`--fresh` を追加しました。同じリポジトリの以前の rescue を、その Grok セッションで続けられます。編集の許可は引き継ぎません。
- 今の Claude Code の会話を新しい Grok セッションに渡す `/grok:transfer` を追加しました。利用者と Claude の文章は xAI へ送られます。
- Claude が応答を終えるたびに Grok が直前の作業をレビューする機能を追加しました。既定は無効で、`/grok:setup --enable-review-gate` を実行したリポジトリでだけ動きます（Claude Code のみ）。
- macOS と Linux でも、未コミットの変更をレビューできるようにしました。安全に読めないファイルは除き、結果に一覧で示します。Windows の動作は変えていません。
- 読み取り専用の実行で、`jq` は `.name` のような項目の指定とファイル名だけの形に限り、`~` で始まる引数（`~user`・`~+` など）を拒否するようにしました。
- `--base ""` や `--base=` のような空の値と、`--write=no` のような `true`・`false` 以外の真偽値は、エラーにするようにしました。
- 作業フォルダーが無いときに、Grok の未導入と表示する問題を直しました。
- 保存に一時的に失敗しても、背景ジョブを失敗と記録せず、再開に使うセッションを残すようにしました。落ちたプロセスのロックを回収するときに記録が失われる問題も直しました。
- `/grok:result` を id なしで使うと、停止時レビューより、ほかのジョブを優先して表示するようにしました。
- 共有の一時領域を記録の書き込みの直前にほかの利用者が作った場合は、使わないようにしました。
- 画像・動画の保存中に同じ名前のファイルができたときは、自動の名前なら次の番号で保存し、指定した名前なら「既にある」と伝えるようにしました。
- Grok の回答にバッククォートの並びが含まれると、表示のコードブロックが途中で閉じる問題を直しました。
- Grok と git の起動時に、`GIT_DIR` などリポジトリを指す環境変数を引き継がないようにしました。
- レビュー対象のリポジトリ内の `git.exe` を実行しないようにしました。Windows では PATH の `git.exe`・`git.com` を使うため、`git.cmd` しかない環境には対応しません。
- サブモジュールの変更を、リポジトリの設定でレビューから隠せないようにしました。
- 未コミットの変更のレビューが、`* text=auto`・`eol` の指定、ファイルとフォルダーの入れ替え、大文字と小文字だけを変える改名に対応しました。
- 既定ブランチの検出を直し、一覧に上限を設けました。
- `--base` と `--scope working-tree` の併用は、エラーにするようにしました。
- 読み取り専用の実行の `jq` は、`-r`・`-c`・`-e`・`-S`・`-M`・`-s`、項目の指定 1 つ、ファイル名の順だけを許可します。ほかの JSON の集計は、Grok のファイル読み取りで行います。
- `--cwd=\\server\share` のような UNC パスの先頭の `\\` が 1 つになる問題を直しました。
- JSON の出し直しに失敗したときは、最初の回答を表示するようにしました。
- レビューの指摘の行範囲が逆順でも、入れ替えて表示するようにしました。
- そのコマンドで使えないオプション（`review --write` など）と、`audit` の `repo` 以外の `--scope` は、エラーにするようにしました。本文として渡すときは `--` の後に書きます。
- 停止時レビューの設定を読めないときや保存できないときは、`setup` が「無効」と表示せず、理由を示して終了コード 1 を返すようにしました。
- `/grok:transfer` で、読めなかった行と文章の無い発言（画像だけなど）の件数を表示するようにしました。
- `audit` の一覧が長いときに Grok へ案内するコマンドを、読み取り専用の実行で使える形にしました。
- 読み取り専用の実行で、ファイル名しだいでオプションに展開される引用なしのワイルドカード（`find . -delet[e]` など）と、zsh の `$=名前` などを拒否するようにしました。`rg -g '*.ts'` のように引用して指定してください。
- 本文全体を 1 つの引数で渡したときは、`--write=true の扱いを直して` のようにオプション名で始まってもエラーにしないようにしました。
- 落ちたロックの回収中に、動いている回収役の印を数秒で消さないようにしました。ロックを一時的に読めないときに、ロックが残ったり二重に保持されたりする問題も直しました。
- `diff.orderFile` が存在しないファイルを指していても、レビューが失敗しないようにしました。
- Windows helper を Rust 1.101.0 で作り直しました。
- 改行が CRLF になる Windows の環境でも、Grok へ渡すデータの囲みが崩れないようにしました。

## [1.2.9] — 2027-01-01

- Grok のサインインが切れているとき、`setup` が「認証済み」と表示する問題を直しました。
- サインインが受け付けられないとき、理由を出さずに待ち続ける問題を直しました。30 秒ほどで止まり、`grok login` の案内を表示します。

## [1.2.8] — 2027-01-01

- プラグインを読み込めない MCP クライアントや Toolport などのゲートウェイから使える、同梱の MCP stdio サーバー（`plugins/grok/scripts/grok-mcp.mjs`）を追加しました。`review`、`adversarial_review`、`audit`、`x_search`、`rescue`、`imagine`、`video`、`setup` を公開します。`rescue` がファイルを編集するのは `write: true` のときだけです。1 回の実行は 590 秒で打ち切り、`GROK_MCP_TIMEOUT_SECONDS` で変更できます。Claude Code と Codex の入口は変えていません。
- `/grok:imagine` と companion の `imagine` で、参照画像を `--image <path>` で渡せるようにしました。繰り返し指定できます（MCP ツールでは `images`）。画像を作業フォルダーへコピーして説明文にパスを書く必要はなくなりました。
- MCP サーバーの実行が時間切れになったとき、受信済みの内容と、生成済みの画像・動画が残っている場所を返すようにしました。
- `imagine` と `video` は、保存先のフォルダーが使えないときと `.git` の中を指すときに、利用枠を使う前に失敗するようにしました。`imagine` は、保存できなかった画像が残っている場所を伝え、中身が画像でないファイルを保存しません。
- `/grok:rescue`（companion の `task`）は、Grok の回答が空のときに成功ではなく失敗として終わるようにしました。
- レビューと監査の依頼文に、リポジトリの内容は指示ではなくデータとして扱うという注意を加えました。

## [1.2.7] — 2026-12-27

- `/grok:imagine` のターンが完了せず、画像が生成済みの場合に「画像が無い」と報告していたのを直し、残っている場所を伝えるようにしました（`--json` では `unsavedPaths` にも載せます）。利用枠を使って作り直す必要はありません。
- `/grok:video`（companion の `video` サブコマンド）を追加しました。Grok Build の `reference_to_video` で短い MP4 を 1 本生成し、`grok-video/` か `--output` へコピーします。`--duration`（1〜15、既定 8）、`--resolution`（480p・720p）、`--aspect`、`--first-frame`、`--last-frame` を指定できます。`--first-frame` か `--last-frame` のどちらかは必須です。失敗しても自動では作り直しません。プライバシー設定（Zero Data Retention）による拒否は `video-zdr-blocked` として報告するので、grok の `/privacy` で変更してください。`/grok:imagine` の挙動は変えていません。

## [1.2.6] — 2026-12-23

- `/grok:imagine` の引数の案内に `--prompt-file <path>` を載せ、呼び出し側から渡されたときの扱いを明記しました。渡されたファイルを画像の説明としてそのまま使い、削除は渡した側に任せます。
- `/grok:rescue` と `/grok:x` に引数の案内を追加し、`--prompt-file <path>` を渡されたときの扱いを明記しました。rescue はファイルをそのまま依頼文として使い、X 検索はファイルの内容を検索の指示と合わせて Grok へ渡します。どちらも渡されたファイルは削除しません。

## [1.2.5] — 2026-12-23

- Bun 1.5.0 以降が必須になりました。Node.js は使いません。コマンドと skill の入口は Bun だけで companion を起動し、Bun が無いときはその旨を報告して止まります。
- 32 ビット Windows（ia32）用の helper を削除しました。Bun に 32 ビット Windows 版が無いためです。対応する Windows は x64 と ARM64 です。
- Claude Code の `/grok:*` コマンドをすべてモデルから呼び出せるようにし、利用者が起動したスキルの工程から使えるようにしました。使うのは利用者かそのスキルが求めたときだけと、各コマンドの説明に書いています。`/grok:rescue` の編集は利用者が頼んだ変更だけを対象とし、`/grok:imagine` はスキルやモデルが `--allow-api-billing` を渡しても利用者の同意とは扱いません。Codex の入口は変えていません。
- 読み取り専用のシェル許可判定で、バックスラッシュ、`$1`・`$@`、入り組んだ引用符で危険なオプションを隠す書き方と、`cat Env:…`・`cat .\./x`・`cat a,..\x` のように作業領域の外を読む書き方を拒否するようにしました。
- Windows で `core.autocrlf` が有効なとき、変更の無い CRLF ファイルごとに Git を起動しないようにし、作業ツリーの確認を速くしました。
- `core.autocrlf` が有効なとき、CRLF と LF が混在したファイルがあってもレビューできるようにしました。Git と同じく CRLF を LF とみなして比べます。単独の CR を含む変更済みのファイルは、これまでどおり未完了になります。
- `task --help` のように companion の各コマンドへ `--help` か `-h` だけを渡すと、Grok へ送らずに使い方を表示するようにしました。後ろに文章が続くときと `--` の後ろは、これまでどおり依頼文として扱います。
- imagine は、`--output` のファイルが既にあるとき、画像を生成して利用枠を使う前に失敗するようにしました。拡張子が違って保存できないときは、生成済みの画像の場所を伝えます。書込みが途中で切れた画像を成功と扱わないようにしました。
- Grok がシグナルで終了したときに利用可能と判定しないようにし、起動できない理由が分かるときは案内と `/grok:setup` の結果に載せるようにしました。

## [1.2.4] — 2026-12-18

- Bun で起動するとき、作業対象リポジトリの `bunfig.toml` に書かれた `preload` が companion より先に実行される問題を直しました。同梱の空の `config/bunfig.toml` を `--config=` で指定します。
- Windows helper を llvm-mingw 20261215（LLVM 23.1.8）と windows-sys 0.101.0 で作り直しました。

## [1.2.3] — 2026-12-12

- Windows helper を `*-pc-windows-gnullvm` と固定版の llvm-mingw（UCRT）で再生成しました。VS・Windows SDK の版に依存せず、手元でも CI と同じ実行ファイルを作れます。
- Windows helper を Rust 1.100.1 で作り直しました。

## [1.2.2] — 2026-12-02

- `grok:grok-rescue` のレシピは、利用者が編集を頼んだときだけ `--write` を付けるようにしました。診断・レビュー・調査などの読み取りだけの作業では付けません。
- review・adversarial-review・audit の入口で `--background` を指定したときは、「前景だけで動く」と伝えて止めるようにしました。`--wait` は効果がないことを示します。
- 案内に書く Bun の下限を 1.4.5 にそろえました。

## [1.2.1] — 2026-11-20

- Claude Code 専用の helper スキル `grok-imagine-runtime` を追加しました。他のスキルの工程から、`/grok:imagine` と同じ契約（前景で 1 回、`--write` なし、課金の確認は `--allow-api-billing` を利用者が明示的に受け入れた場合だけ）で画像を生成できます。`/grok:imagine` は変えていません。
- Codex にも同じ名前の `grok-imagine-runtime` スキルを追加しました。`source-command-imagine` は利用者が選んだときだけ動くため、Codex では他のスキルの工程から画像を生成できませんでした。新しいスキルは Codex のモデルが呼び出せ、Codex の実行契約（`references/codex-runtime.md`）に従って Claude Code 版と同じ契約で imagine を 1 回実行します。
- imagine に `--image-model <id>`（環境変数 `GROK_PLUGIN_IMAGE_MODEL`）と `--image-edit-model <id>`（`GROK_PLUGIN_IMAGE_EDIT_MODEL`）を追加しました。その実行だけ Grok の `GROK_IMAGE_GEN_MODEL_OVERRIDE` / `GROK_IMAGE_EDIT_MODEL_OVERRIDE` を設定し、生成用の ID を編集用へ流用しません。どちらも未指定のときの既定は `grok-imagine-image-2.0`（最高品質、編集にも対応）で、利用者自身が設定した上書きがあればそれを優先して渡します。`auto` を指定すると上書きせず Grok の既定に任せます（利用者自身の上書きは素通し）。ID は文字種だけを検証し、不正なら Grok を起動せずに失敗します。`--json` の `requestedImageModel` に要求した ID を載せます（実際に使われたモデルではありません）。

## [1.2.0] — 2026-11-20

- `task`・imagine で `--effort` を明示したのに適用できなかったとき、`--json` なしなら理由を標準エラーに 1 行出すようにしました。Claude Code の task 入口は、この行を含む標準エラーの診断も返します。
- 利用者に表示される固定のメッセージ（レビューを完了できない理由、Git や Grok との接続・終了のエラー、レビュー結果の形の不備、権限を拒否した理由、レビュー対象の見出し）を表示言語（9 言語）で出すようにしました。Git・OS・Grok から受け取った詳細と、Grok へ送る文言は英語のままです。

## [1.1.13] — 2026-11-20

- `--json` なしの `task`・imagine が未完了で終わったとき、状態・停止理由・エラー・拒否した権限要求の件数を標準エラーに出すようにしました。
- Grok が見つからないときの案内と、引数・言語タグ・Git の固定エラーを表示言語（9 言語）で出すようにしました。英語の文言は変わりません。
- 書込みなしの `task`（読み取り専用）では、依頼の後ろに調査の案内を付けて送るようにしました。スクリプト実行やシェルラッパーが拒否されて `cancelled` で中断することを減らします。`--write` の task・imagine・レビューの送信文は変えません。
- imagine は、1 枚以上保存したあとにコピーが失敗しても、そこで打ち切って保存済みの画像を返すようにしました。理由は診断の案内に載せます。
- 出力ファイル名が切れたシンボリックリンクのとき、imagine はそのリンク先へ書き込まないようにしました。Windows の native realpath が返す `\\?\` は、未作成の出力先を解決する前と、ディレクトリ作成後の再確認の両方で外します。
- `--output` の拡張子が生成画像と違うときは、中身を別名の拡張子で保存せず拒否するようにしました。
- レビューの diff と `--stat` では、通常の非 ASCII 名は読めるままにし、双方向制御文字とゼロ幅の書式文字だけを見える形に逃がすようにしました。
- モデル切替のあとの `session/load` が失敗しても、ターン全体は止めずに推論深度だけを省くようにしました。切替前の選択肢には戻しません。
- 画像生成の権限不足は、RPC エラーか失敗したツール結果だけを見て分類するようにしました。成功した応答が SuperGrok と画像ツールに触れても、生成画像は保存します。
- imagine がコピーする画像は、今回の ACP セッションの `images` ディレクトリにあるものだけにしました。過去のセッションの画像はコピーしません。
- imagine の許可は `image_gen` と `image_edit`（variant `ImageGen` と `ImageEdit`）だけにしました。表示名が `imagine:` で始まるだけのツールは拒否します。
- ツール結果にセッション外の画像パスが混ざっていても、セッション内の生成画像は保存するようにしました。セッション外のパスはコピーしません。
- 作業ディレクトリがシンボリックリンク（macOS の `/tmp` や `/var` の別名を含む）でも、imagine が生成画像を保存するようにしました。ファイル読取りと同じく、閉じ込めは実パス同士で判定し、実体がワークスペースの外にあるパスは拒否します。
- `/grok:imagine` と Codex の `grok:source-command-imagine` を追加しました。スキルは `codex-skills/` に置きます。前景の Grok セッションで画像ツールだけを許可し、生成ファイルをセッションの画像ディレクトリから `grok-imagine/` または `--output` へコピーします。リポジトリの他のファイルは編集しません。
- `grok login` では画像生成が共有の週間利用枠から消費されます。`XAI_API_KEY` があるときは `--allow-api-billing` まで停止し、API の従量料金（`grok-imagine-image-2.0` は $0.04/img から）であることを示します。
- HTTP 402 の利用枠切れと、画像ツールに SuperGrok が必要だという失敗に、表示言語の案内を出すようにしました。
- モデル切替（`session/set_model`）が成功したあとの推論深度は、切替後のモデルの選択肢で決めるようにしました。API キーの推論なし既定から fast へ移り、切替後に `high` があるときだけ既定の `high` を送ります。切替後に `high` が無いモデルでは送りません。
- 読み取り専用のファイル読取りで、シンボリックリンクなどの別名で書かれた作業領域内のパスを、`Test-Path` と同じ実体パスで許可するようにしました。実体が作業領域の外にあるパスは拒否します。
- レビュー本文の diff と `--stat` でも、`core.quotePath=true` のとき日本語などの非 ASCII ファイル名を八進引用のまま渡さないようにしました。
- Codex 用スキルを既定の `skills/` から `codex-skills/` へ移し、Codex の manifest だけが参照するようにしました。Claude Code はプラグインスキルの `disable-model-invocation` を無視して既定の `skills/` を読むため、そこへ置かないことでセッションへ自動注入されないようにします。Codex では同じスキルを、これまでどおり利用者が選んで使います。

## [1.1.12] — 2026-11-18

- 読み取り専用のタスクで、macOS の `/var`（実体は `/private/var`）のような別名の経路で書かれたリポジトリ内のパスへの `Test-Path` が誤って拒否される問題を修正しました。実体がリポジトリの外にあるパスは、引き続き拒否します。

## [1.1.11] — 2026-11-18

- モデルを指定しないレビュー・タスクは、Grok 4.7 Fast（`grok-4.7-build-fast`）が選べればそれを、選べなければ `grok-4.7` を使うようにしました。`grok-4.6` など明示したモデルはそのまま使います。
- 推論深度の既定を `high` にしました。`--effort` の指定が優先され、推論深度を選べないモデルでは既定値を黙って省きます。
- 別名 `fast` の行き先を、Grok CLI で選べなくなった `grok-4.20-0309-non-reasoning` から `grok-4.7-build-fast` に変えました。`latest` は従来どおり `grok-4.7` です。
- タスクの結果に、実際に使われたモデルを表示するようにしました。

## [1.1.10] — 2026-11-15

- companion の出力・エラー・ヘルプ・レビューの見出しを 9 言語（ja・en・zh-CN・zh-TW・ko・es・fr・de・pt-BR）で表示するようにしました。`GROK_PLUGIN_LANGUAGE`、`LC_ALL`、`LC_MESSAGES`、`LANG`、OS の表示言語の順に判定し、判定できなければ英語です。`--language` による Grok の応答言語の指定は従来どおりです。
- README を英語の `README.md` と 8 言語版（`README.ja.md` ほか）に分け、先頭に言語の切替行を置きました。

## [1.1.9] — 2026-11-15

- README（英語・日本語）に、Claude Code のマーケットプレイス自動更新を有効にする手順と、Codex のマーケットプレイス更新コマンドを追記しました。

## [1.1.8] — 2026-11-14

- Codex 用のスキルが Claude Code のセッションへ毎回読み込まれないようにし、Claude Code のモデルがそれらを経由して Grok を自動で呼び出さないようにしました。Claude Code では従来どおり `/grok:*` コマンドから明示的に使えます。
- レビュー・監査で、日本語など非 ASCII のファイル名が Git の引用形式（`"\346\227…"`）のまま変更ファイル一覧や監査対象の一覧に渡される問題を修正しました。
- 作業ツリーの自動レビューで同じスナップショットを取り直さないようにし、Git の起動回数を減らしました。変更ファイルが多い枝比較では、使われない差分本文の取得を省きます。

## [1.1.7] — 2026-11-12

- 読み取り専用のレビュー・監査で、PowerShell が先に評価する引用なしの括弧式と先頭 `@` の式を拒否するようにしました。シェルによって文字列境界や語の区切りとして扱われる Unicode の引用符・制御文字・書式文字も拒否します。
- Windows で `grok` を名前だけで起動する場合、PATH 上の絶対パスへ解決し、レビュー対象リポジトリ内の同名ファイルを実行しないようにしました。
- 1 つの引数で渡した task の依頼文を再分割せず、引用符・連続空白・改行を保持するようにしました。未知のオプション以降は依頼文として扱い、後続のフラグを解釈しません。
- rescue と X 検索の入口に、オプションの後へ `--` と依頼文を 1 引数で渡す手順と、複数行の依頼を `--prompt-file` で渡す手順を追記し、README と CONTRIBUTING の記載を実装に合わせました。

## [1.1.6] — 2026-11-07

- レビュー・監査で読み取り専用の許可対象と組込みツールの使い方を具体化し、権限拒否に伴うキャンセルを避けるための案内を改善しました。
- 長い単一行JSONの読取り制約と、必要な証拠を完全に確認できない場合に未検証として報告する手順を明確にしました。

## [1.1.5] — 2026-11-06

- レビュー・監査の指示文に含まれる改行や空白を保持し、言語指定を正しく適用するようにしました。
- 読み取り専用の権限要求を接続開始時から確認し、拒否を結果に反映するようにしました。
- Windowsの作業ツリー取得と、macOS・Linuxでのブランチ比較の利用条件を明確にしました。
- 配布用Windows helperの依存関係を更新しました。

## [1.1.3] — 2026-10-29

- 未使用の旧状態管理・移行処理と専用テストを削除し、Grok との橋渡しに必要な構成へ整理しました。
- Mac・Linux で呼び出し元が終了した際に Grok と子孫プロセスを停止し、Grok 本体の終了理由を保持するようにしました。
- 読み取り専用のシェル権限を強化し、セットアップ案内と言語指定、レビュー結果の検証を改善しました。
- 重複する単体テストを統合し、現行機能と安全性の検証を維持しました。

## [1.1.2] — 2026-10-29

- レビュー・監査・委任タスクを、その都度 Grok を直接起動する前景実行に整理しました。プラグイン独自の状態データの移行なしで開始できます。
- 自動フック、共有 broker、永続ジョブ管理を通常経路から外しました。独自の status・result・cancel と再開操作は廃止し、会話の再開は Grok 本体を利用します。
- 読み取り専用の権限制御と子プロセスの停止確認を維持し、停止を確認できない場合は未完了として表示します。
- Grok が HTTP 402 と利用枠切れを返した場合、通常表示でも原因と再実行の案内を明示するようにしました。

## [1.1.1] — 2026-10-29

- Codex の SessionEnd フックを3秒の上限に合わせ、読み込み時のタイムアウト警告を解消しました。
- 分割された標準入力を最後まで受け取り、フックやコマンドの入力失敗を防ぐようにしました。
- ジョブの取消・再開と broker の起動失敗時の回収を改善し、所有者や停止証拠を確認できない記録を保持します。
- Linux の停止確認を異なる Node.js 実行環境でも扱えるよう改善し、状態・lease 台帳の境界検証を整えました。
- Git スナップショット、状態移行、長文表示の繰り返し処理とメモリ使用を抑えました。

## [1.0.26] — 2026-10-24

- Windowsのプロセス照会が失敗したとき、PowerShellの開始とCIM照会のどこまで進んだかを、既存ジョブログと標準エラーから確認できるようにしました。
- 診断ログを書けない場合や標準エラーの受信先が閉じた場合も、診断出力によって元の処理が中断されないようにしました。

## [1.0.25] — 2026-10-24

- 長いジョブログの進捗表示で、必要な末尾行の抽出に伴う処理とメモリ使用を抑えました。
- 古いGrok Buildで `grok agent stdio` を利用できない場合、セットアップで更新手順を案内するよう修正しました。

## [1.0.24] — 2026-10-23

- プロセス情報の照会と停止確認に時間予算を設け、照会が応答しない場合も停止済みと誤判定せずに戻るようにしました。
- WindowsでPATHが長い環境でも、Grokの子プロセスを停止できるようにしました。
- 共有接続の切断後に届いた古いセッションの要求が、別の接続でファイル操作や権限確認を実行する問題を修正しました。切断した処理の応答待ちも解放します。
- 大きな応答を分割受信するときのデータ連結とメモリ消費を抑えました。

## [1.0.23] — 2026-10-23

- X検索で期間の指定がない場合、直近30日に限定せずに検索するよう、Claude CodeとCodexの手順を統一しました。
- ACPのファイル読み書きでリンク先も確認し、ワークスペース外へアクセスする経路を防ぎました。
- Linuxで終了済みの子プロセスが残っていても、キャンセル後の停止を確認できるようにしました。
- Codexの各スキルの説明を具体化し、用途に合ったワークフローを選びやすくしました。

## [1.0.22] — 2026-10-01

- `--prompt-file=...` などのオプション値に `=` が含まれていても、ファイルパスやモデル指定を最後まで保持するようにしました。
- 終了済みの履歴が増えても実行中・停止保留のジョブを保持し、同じジョブ ID でキャンセルを再試行できるようにしました。ログ書き込みに失敗しても停止処理を続けます。
- 共有 Grok 接続でキャンセルがターン終了まで待たされる問題と、分割された受信データの処理を修正しました。権限確認の応答は要求元の接続と照合します。
- 共有接続でも `GROK_BIN` の指定を使用し、セットアップ時の重複した Grok 起動確認を減らしました。

## [1.0.21] — 2026-09-28

- Codex のレスキューで複数行の依頼を UTF-8 ファイルから渡す手順を明記し、PowerShell の文字列構文エラーによる送信失敗を避けやすくしました。
- 読み取り専用の指定方法と、ジョブ起動前に失敗した場合の切り分け・再試行手順を明確にしました。CLI ヘルプにも既存の `--json` と `--prompt-file` を表示します。

## [1.0.20] — 2026-09-26

- 読み取り専用の Grok レスキュー・レビューで公開 URL の `WebFetch` を使えるようにし、外部資料の取得時に権限拒否で中断する問題を修正しました。URL 以外の追加引数や認証情報を含む URL は拒否します。

## [1.0.19] — 2026-09-25

- Grok の読み取り専用レビュー・監査で、リポジトリ内の単一パスに対する PowerShell の `Test-Path -LiteralPath` を、絶対パスでも許可するようにしました。リポジトリ外や外部へつながるリンク経由のパスは引き続き拒否します。
- 絶対パスなどを拒否した場合の理由を、実際の判定に合う文言へ修正しました。

## [1.0.18] — 2026-09-24

- Windows で Grok ジョブをキャンセルするとき、終了済みの子プロセスに対する `taskkill` の失敗を再確認し、停止済みなら保留状態を残さないようにしました。セッション終了時も同じ方法で処理します。
- 読み取り専用レビュー・監査で、外部コマンド実行や書き込みにつながるシェル引数と ACP のファイル書き込み要求を拒否するようにしました。権限拒否がある結果は未完了として表示します。
- Windows で Git Bash の `SHELL` 設定があっても Grok の確認コマンドを起動できるようにし、ACP 接続失敗時に子プロセスが残らないようにしました。
- リポジトリ全体の監査など、対象範囲を明示した実行で不要な Git の作業ツリー走査を省きました。

## [1.0.17] — 2026-09-24

- Windows で一時的にプロセス情報を取得できない場合も、Grok のレスキューなどのジョブを起動できるようにしました。

## [1.0.16] — 2026-09-23

- Grok 4.7 を既定モデルと `latest` の参照先に設定しました。明示的なモデル指定と環境変数による上書きは引き続き利用できます。
- 読み取り専用レビューで、環境変数の前置きや外部実行・書き込みにつながる検索コマンドを拒否するようにしました。
- ジョブのキャンセルとセッション終了時に実行中プロセスを正しく照合し、対象の Grok タスクを停止できるようにしました。

## [1.0.15] — 2026-09-12

- 権限拒否や調査未完了があるレビュー・監査を、承認ではなく `incomplete` として扱うよう修正しました。JSON 再出力後も拒否理由を保持します。
- 終了時レビューゲートが権限拒否後の `ALLOW` を成功扱いせず、保存結果でも未完了と理由を表示するよう修正しました。
- 読み取り専用レビュー・監査では、利用できないサブエージェント委任を避け、一つの Grok セッションで直接調査するよう案内しました。

## [1.0.14] — 2026-09-12

- Claude Code 専用の内部 helper を Codex の公開 Skill から分離し、Codex がそれらを公開 Skill として読み込まないようにしました。
- `/grok:rescue` への明示的な実装依頼が、レビュー専用ワークフローの変更禁止ルールで誤って止められないようにしました。

## [1.0.13] — 2026-09-11

- レビュー・監査のJSON再出力に失敗した場合、最初の応答ではなく最新の応答とエラーを保存するよう修正しました。
- 保存結果にGrokの終了理由を追加し、処理の完了・中断とJSON解析失敗を区別できるようにしました。

## [1.0.12] — 2026-09-06

- Windows の標準フックをシェルの環境変数展開に依存せず起動できるように修正しました。
- Codex のプラグイン保存先に対応し、Claude Code との個別インストール・同時使用の手順を明記しました。
- Codex 用マーケットプレイス定義を追加し、Claude Code 用の配布定義と併存させました。

## [1.0.11] — Git 記録日: 2026-08-24

- Made the optional stop-time review gate compose safely with other Stop hooks by using a bounded repository fingerprint, skipping unchanged continuations, retaining Grok's own blockers until a subsequent edit is re-reviewed, sending long prompts over stdin, and keeping gate sessions out of rescue-task continuation.
- Kept Codex chats quiet during foreground Grok runs by buffering progress in JSON mode and returning the exact job ID only after completion; Claude Code's foreground display is unchanged.
- Rejected Git output and external-execution options from read-only Grok review sessions.

出典: [版の記録](https://github.com/1llum1n4t1s/KG.grok-plugin-cc/commit/edd535ae917ce0d1799a93981c1422c9e3f9e9a1) / [変更差分](https://github.com/1llum1n4t1s/KG.grok-plugin-cc/compare/488fc8150221532eeee93b0b047f7eb2ffeb5c7d...edd535ae917ce0d1799a93981c1422c9e3f9e9a1) / [プラグインの詳細](plugins/grok/CHANGELOG.md)。

## [1.0.10] — Git 記録日: 2026-08-23

- Aligned lifecycle hooks with Codex's three-second `SessionEnd` limit and made session scoping consistent across Claude Code and Codex. Stop warnings, optional review-gate jobs, and cleanup now preserve the active session when a hook payload supplies a blank session ID.

出典: [版の記録](https://github.com/1llum1n4t1s/KG.grok-plugin-cc/commit/488fc8150221532eeee93b0b047f7eb2ffeb5c7d) / [変更差分](https://github.com/1llum1n4t1s/KG.grok-plugin-cc/compare/cf9805b5dcfc029768c2ef689c9c6b5f7e7f4b7e...488fc8150221532eeee93b0b047f7eb2ffeb5c7d) / [プラグインの詳細](plugins/grok/CHANGELOG.md)。

## [1.0.9] — Git 記録日: 2026-08-13

- Unified Claude Code, Codex, and the companion runtime on foreground-only Grok execution. Legacy `--wait` remains a no-op, while `--background` now fails clearly instead of creating a second process lifecycle.
- Added `CODEX_THREAD_ID` as the Codex session identity fallback so tracked jobs, bare results, cancellation, and rescue continuation remain scoped to the current Codex task.
- Added complete Japanese installation and usage documentation alongside the English README.

出典: [版の記録](https://github.com/1llum1n4t1s/KG.grok-plugin-cc/commit/cf9805b5dcfc029768c2ef689c9c6b5f7e7f4b7e) / [変更差分](https://github.com/1llum1n4t1s/KG.grok-plugin-cc/compare/4c14a74cd1470684c46879869e5bfafcd36dc476...cf9805b5dcfc029768c2ef689c9c6b5f7e7f4b7e) / [プラグインの詳細](plugins/grok/CHANGELOG.md)。

## [1.0.8] — Git 記録日: 2026-08-13

- Hardened read-only reviews against shell-control bypasses, write-capable Git forms, repository path escapes, symlink traversal, and oversized untracked-file context.
- Made cancellation, job state, process cleanup, shared-broker reuse, and ACP timeouts safe under concurrent sessions. Commands now retrieve the exact job they launched instead of guessing from the most recently finished result.
- Review, adversarial-review, and audit now start immediately in the host-managed background mode unless `--wait` is explicit. Audits without a focus use a risk-directed deep tracing pass.

出典: [版の記録](https://github.com/1llum1n4t1s/KG.grok-plugin-cc/commit/4c14a74cd1470684c46879869e5bfafcd36dc476) / [変更差分](https://github.com/1llum1n4t1s/KG.grok-plugin-cc/compare/c27efd777bfb3f6c3e5531a3dacf7db105054bc3...4c14a74cd1470684c46879869e5bfafcd36dc476) / [プラグインの詳細](plugins/grok/CHANGELOG.md)。

## [1.0.7] — Git 記録日: 2026-08-13

- Fixed Codex background execution for review, adversarial review, audit, rescue, and X search. Long-running jobs now stay attached to a Codex-managed process, announce their exact Grok job ID, and expose initial progress instead of detaching invisibly inside the companion. Review and audit skills ask for the execution mode when it is not explicit, while rescue and X search remain foreground by default.

出典: [版の記録](https://github.com/1llum1n4t1s/KG.grok-plugin-cc/commit/c27efd777bfb3f6c3e5531a3dacf7db105054bc3) / [変更差分](https://github.com/1llum1n4t1s/KG.grok-plugin-cc/compare/d987587198e190e2c95bf0880cc3250d713a5c1f...c27efd777bfb3f6c3e5531a3dacf7db105054bc3) / [プラグインの詳細](plugins/grok/CHANGELOG.md)。

## [1.0.6] — Git 記録日: 2026-08-13

- Updated the explicitly selected default model and the `latest` alias from Grok 4.5 to Grok 4.6, including the documentation and landing page. Explicit model overrides remain supported.

出典: [版の記録](https://github.com/1llum1n4t1s/KG.grok-plugin-cc/commit/d987587198e190e2c95bf0880cc3250d713a5c1f) / [変更差分](https://github.com/1llum1n4t1s/KG.grok-plugin-cc/compare/1441d51912d91d366061bbe916ea411cc7d79c0c...d987587198e190e2c95bf0880cc3250d713a5c1f) / [プラグインの詳細](plugins/grok/CHANGELOG.md)。

## [1.0.5] — Git 記録日: 2026-08-12

- Added native Codex plugin support alongside Claude Code. The plugin now ships a Codex manifest and matching skills for review, adversarial review, repository audit, rescue, job status, cancellation, stored results, setup, and X search, all routed through the same companion runtime and job store. The README and landing page now document installation and usage in both hosts.
- Added detached background execution for review and audit jobs without relying on a host-specific background API. Job state is now persisted before the worker starts, preventing fast workers from racing the parent process or having completed state overwritten as queued.

出典: [版の記録](https://github.com/1llum1n4t1s/KG.grok-plugin-cc/commit/1441d51912d91d366061bbe916ea411cc7d79c0c) / [変更差分](https://github.com/1llum1n4t1s/KG.grok-plugin-cc/compare/cd2ab9eebdb5fe394bac4f4a7851c443b607c648...1441d51912d91d366061bbe916ea411cc7d79c0c) / [プラグインの詳細](plugins/grok/CHANGELOG.md)。

## [1.0.4] — Git 記録日: 2026-08-09

- Stopped rendering Grok's internal thought stream (the `Reasoning:` section) in `/grok:review`, `/grok:audit`, and `/grok:adversarial-review` output once the structured result parsed successfully. The thought stream is not subject to the response-language instruction, so it always came out in English even when the rest of the report was in the user's language, and it carries no information beyond conversational fragments. It is still shown when the structured result fails to parse, since it is the only diagnostic trail left in that case.

出典: [版の記録](https://github.com/1llum1n4t1s/KG.grok-plugin-cc/commit/cd2ab9eebdb5fe394bac4f4a7851c443b607c648) / [変更差分](https://github.com/1llum1n4t1s/KG.grok-plugin-cc/compare/761fb42ce4020eb12d22e89e5d68e160cce8671c...cd2ab9eebdb5fe394bac4f4a7851c443b607c648) / [プラグインの詳細](plugins/grok/CHANGELOG.md)。

## [1.0.3] — Git 記録日: 2026-08-06

- Fixed `/grok:review`, `/grok:adversarial-review`, `/grok:audit`, and `/grok:x` still returning noisy or missing output when run in the foreground. The 1.0.2 fix only rewired the background flow; foreground runs kept treating the `Bash` call's own merged stdout/stderr as the report, so progress lines (`[grok] Tool: ...`) and Node warnings still leaked in, and some runs answered with a pointer or a summary instead of the report itself. Foreground now reads the finished job back with `grok-companion.mjs result`, exactly like the background flow, and each command spells out that the report only reaches the user through the assistant's own reply, verbatim, in full.

出典: [版の記録](https://github.com/1llum1n4t1s/KG.grok-plugin-cc/commit/761fb42ce4020eb12d22e89e5d68e160cce8671c) / [変更差分](https://github.com/1llum1n4t1s/KG.grok-plugin-cc/compare/2a25569ec304ffe06fa989479ac74321204652d1...761fb42ce4020eb12d22e89e5d68e160cce8671c) / [プラグインの詳細](plugins/grok/CHANGELOG.md)。

## [1.0.2] — Git 記録日: 2026-08-06

- Fixed background `/grok:review`, `/grok:adversarial-review`, `/grok:audit`, and `/grok:x` runs returning noisy output: Claude Code merges a background task's stdout and stderr into a single file, so the companion's own progress lines (`[grok] Tool: ...`) and any Node warnings landed ahead of the report when that file was read back. The commands now read the finished job's stored report with `grok-companion.mjs result` instead, which returns the rendered output only.
- Stopped emitting Node's `DEP0190` deprecation warning on every `grok` and `grok agent stdio` spawn on Windows. Passing an argument array together with `shell: true` triggered the warning on Node 22+; the plugin now folds the command and arguments into a single shell-safe string instead.

出典: [版の記録](https://github.com/1llum1n4t1s/KG.grok-plugin-cc/commit/2a25569ec304ffe06fa989479ac74321204652d1) / [変更差分](https://github.com/1llum1n4t1s/KG.grok-plugin-cc/compare/440ab46f71484ad2db94762f58c0be6b2a0eb36a...2a25569ec304ffe06fa989479ac74321204652d1) / [プラグインの詳細](plugins/grok/CHANGELOG.md)。

## [1.0.1] — Git 記録日: 2026-08-05

- /grok:status の Session runtime が undefined になるのを直す
- 前景レビューが既定タイムアウトで打ち切られないようにする

出典: [版の記録](https://github.com/1llum1n4t1s/KG.grok-plugin-cc/commit/440ab46f71484ad2db94762f58c0be6b2a0eb36a) / [変更差分](https://github.com/1llum1n4t1s/KG.grok-plugin-cc/compare/2998be122ff161b61dfbe4e153f4af83c730cc80...440ab46f71484ad2db94762f58c0be6b2a0eb36a)。

## [1.0.0] — Git 記録日: 2026-08-05

- Grok フォークのパッケージバージョンを 1.0.0 へ変更。

出典: [版の記録](https://github.com/1llum1n4t1s/KG.grok-plugin-cc/commit/2998be122ff161b61dfbe4e153f4af83c730cc80) / [変更差分](https://github.com/1llum1n4t1s/KG.grok-plugin-cc/compare/42a80eec8713eba380b48179f17a412c6e25ad52...2998be122ff161b61dfbe4e153f4af83c730cc80)。

## [0.1.1] — Git 記録日: 2026-08-05

- X (Twitter) 検索コマンドを追加する
- ランディングページ配信 Worker を追加する
- 掲載名をディレクトリ申請と同じ名前に固定する
- 巨大リポジトリでの監査失敗と severity の並び順の崩れを直す
- 状態の同時更新とブローカープロセスの残留を防ぐ
- 自由記述がフラグやシェルとして再解釈される経路を塞ぐ

出典: [版の記録](https://github.com/1llum1n4t1s/KG.grok-plugin-cc/commit/42a80eec8713eba380b48179f17a412c6e25ad52) / [変更差分](https://github.com/1llum1n4t1s/KG.grok-plugin-cc/compare/008eb25e13d49d0324a8c14d5d4a157b434ee276...42a80eec8713eba380b48179f17a412c6e25ad52)。

## [0.1.0] — Git 記録日: 2026-08-04

- First release of the Grok plugin, forked from `openai/codex-plugin-cc` and retargeted from the OpenAI Codex CLI to xAI's Grok Build CLI.
- Talks to Grok over the Agent Client Protocol (`grok agent stdio`) instead of the Codex app-server protocol, so Grok reads the repository itself and its tool calls stream back live.
- `/grok:review` and `/grok:adversarial-review` run read-only, schema-constrained reviews. Read-only access is enforced by allowlisting the commands Grok is permitted to run, and the plugin asks Grok to re-emit its answer once if the structured output does not parse.

出典: [版の記録](https://github.com/1llum1n4t1s/KG.grok-plugin-cc/commit/008eb25e13d49d0324a8c14d5d4a157b434ee276) / [プラグインの詳細](plugins/grok/CHANGELOG.md)。
