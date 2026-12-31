// MCP サーバーが companion を起動するときの preload。
// サーバーが IPC を切るか消えたら止まる。プロンプトの実行中なら中断して、生成済みの出力の場所を報告してから終わる。
// 中断を受け取る処理がまだ無ければ、報告するものも無いのでそのまま終わる。Grok は supervisor が続けて止める。
import { STOP_REQUEST_EVENT } from "./stop-request.mjs";

const FORCED_EXIT_MS = 8000;

process.on("disconnect", () => {
  if (!(process as NodeJS.EventEmitter).emit(STOP_REQUEST_EVENT)) process.exit(1);
  // サーバーが先に消えていても、後始末が終わらない companion を残さない。
  setTimeout(() => process.kill(process.pid, "SIGKILL"), FORCED_EXIT_MS).unref();
});
// 監視だけのために companion の終了を遅らせない。
(process.channel as { unref?: () => void } | undefined)?.unref?.();
