# 実行経路とデータフロー（詳細）

各 review、adversarial-review、audit、task、imagine、video、transfer は、Grok を 1 回だけ起動して結果を返す。task の再開だけは既存のセッションを読み込み、ほかは新しい ACP セッションを作る。既定は前景で、review・adversarial-review・audit・task は背景でも実行できる（[ジョブの契約](jobs-and-sessions.md)）。setup は認証状態を確認し、モデル一覧・既定モデル・プランの残り枠（`grok usage`。取得できなくても判定は変えない）を表示する。共有 broker は置かない。

POSIX では専用プロセスグループの supervisor が Grok の標準入出力を中継せず継承させ、親だけが保持する監視パイプの EOF で所有グループを停止する。親が強制終了しても supervisor は自身が leader として生きているグループに停止信号を送り、期限後は強制終了する。通常の終了確認もグループと標準入出力の終了を待つ。

Windows では `windows-agent.mjs` が実行中の Bun の `process.arch` に対応する同梱 helper を選び、専用 Job の supervisor を起動する。helper は親 PID と作成 FILETIME、制御用名前付きパイプの所有者を照合し、Grok の起動プロセスを Job に所属させた停止状態で作成してから再開する。親の終了・制御接続の切断時は所有 Job を停止し、helper 自体の終了時も kill-on-close で子孫を回収する。companion 側は nonce が一致する制御接続から同じ Job の `ActiveProcesses=0` を示す停止通知を受けた場合だけ終了確認を成立させる。PID の不在や helper の終了だけでは成功扱いしない。

ホストの入口から `grok-companion.mjs` を呼び、`grok.mjs` の `withGrok` を経て `GrokAcpClient.connectForeground` でローカルの `grok agent stdio` に接続する。ACP の初期化、セッションの作成または読み込み、プロンプト送信、結果受信、agent の終了を同じ呼出しが担当する。setup は新規セッションを作成して認証を確かめ、タスクのプロンプトは送らない。X 検索と rescue は `task` を利用する。imagine と video は同じ接続をそれぞれのサブコマンドから開始し、新しい接続方式は持たない。

MCP サーバーは `lib/mcp-server.mjs` が stdio の JSON-RPC を処理し、companion を前景と同じ引数で起動して stdout・stderr・終了コードを返す。結果の判定・権限・表示は companion に任せる。編集は `rescue` の `write` が真のときだけ許し、`rescue`・`imagine`・`video` には読み取り専用でないことを示す注釈を付ける。`imagine` と `video` は `--json` で呼び、保存先と診断を構造化したまま返す。キャンセル・時間切れ・接続の切断では companion との IPC を切る。サーバー自身が強制終了されたときも IPC は切れる。companion に preload した `mcp-parent-watch.mjs` がこれを検知し、プロンプトの実行中なら応答待ちだけを打ち切って、agent を閉じてから受信済みの内容と生成済みの画像・動画の場所を返す。猶予内に終わらない companion は強制終了し、Grok はその消滅を検知した supervisor が止める。プラグインの manifest には登録しない（両ホストではコマンドと skill が同じ機能を持つため）。

レビューでは `git.mjs` が差分またはリポジトリの対象情報を集め、`prompts/` のテンプレートと schema を載せて送信する。正常に終了した応答の JSON が壊れている場合だけ、同じセッションで一度再出力を求め、初回の権限拒否記録は保持する。再出力が JSON でない（空を含む）ときは初回の本文を残し、終了理由とエラーは再出力のものを使う。task の入力は `--prompt-file`、位置引数、パイプ標準入力の順で選ぶ。読み取り専用の task（`--write` なし）は、依頼本文の後ろに区切りを置き、シェル許可リストと同じ判定に沿った調査の案内（`buildReadOnlyTaskPrompt`）を足して送る。`--write` の task・imagine・review の送信文は変えない。JSON 出力ではレビューの原文を `reviewText`、タスクの最終応答を `finalMessage` に含め、通常出力ではレビューを描画し、タスクの応答を直接表示する。

## 未コミットの変更の収集

Windows の作業ツリースナップショットでは、同梱 helper の `git-snapshot` が固定ローカルドライブのルートから各成分をハンドル相対で開き、reparse point や曖昧なパスを拒否する。ディレクトリとファイルのハンドルは応答の出力完了まで保持し、パスの差し替えによる境界外の読取りを防ぐ。`git.mjs` は応答の版・対象パス・内容・容量を検証し、安全な完全スナップショットを確立できなければ失敗させる。ファイルがリンクでないフォルダーに、親のフォルダーが通常のファイルに置き換わった場合は、削除として扱う。パスの大文字小文字の違いは区別しない。改行の変換は、`core.autocrlf` と `text`・`eol`・`crlf` 属性から macOS/Linux と同じ関数（`worktree.mjs`）で決め、index の CRLF の有無は読み込んだ blob で調べる。

git は、Windows では PATH の絶対要素にある `git.exe`・`git.com` を絶対パスで起動し、レビュー対象のフォルダーを探さない。別のリポジトリや属性の読み元、差分の出し方を変える環境変数（`git-env.mjs` の `REPOSITORY_VARIABLES`）は除いて起動する。差分には色を付けず、サブモジュールの変更は ignore の設定で消さない。

macOS/Linux では `worktree.mjs` が、作業ツリーのファイルを自分で読んで差分を作る。git に作業ツリーを読ませると、リポジトリの設定にある content filter（任意のコマンド）が動くことがあるためである。gemini-plugin-cc の同じ処理を移植した。

- 作業ツリーのファイルは `lstat` で種類を確かめてから読む。シンボリックリンクはリンク先の文字列だけを載せ、途中のフォルダーがリンクなら、その先を読まない。
- 変更の有無は、読んだ内容から blob の ID を計算し、index の ID と比べる。`text`・`eol`・`core.autocrlf` による改行の違いは変更として扱わない。
- 差分は、変更後の内容をリポジトリの外の一時オブジェクト置き場へ filter なしで入れ、オブジェクト同士の比較だけで作る。リポジトリの index とオブジェクトは変えず、index の変更で動く hook も起動しない。
- 変更した Git LFS のファイル、`working-tree-encoding` を使うファイル、サブモジュール、入れ子のリポジトリ、大きすぎる未追跡ファイルなどは載せず、名前と理由をプロンプト・利用者への注意・`--json` の `omittedFiles` に出す。差分全体が上限を超えたときは、切り詰めずに失敗する。
- サブモジュールは、index と同じ commit で、中に未コミットの変更が無いと確かめられたときだけ変更なしとする。中も同じ方法で調べ、filter と hook は動かさない。
- 背景の自動範囲のレビューがブランチの差分に変わったときも、確かめられなかったファイルを依頼に載せ、結果で知らせる。

ファイル自体を確認の直後にリンクへ差し替えても、先は読まない（`O_NOFOLLOW`）。途中のフォルダーを読み取りの最中に差し替える操作までは防がず、ハンドルを保持する Windows の方式より弱い。それでも、リポジトリに書かれた設定だけで、外のファイルを読ませたりコマンドを動かしたりはできない。
