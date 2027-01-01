/** 停止の要求。MCP サーバーの preload（mcp-parent-watch.mts）と、ジョブの cancel（jobs.mts）が process へ通知する。 */
export const STOP_REQUEST_EVENT = "grok-plugin-stop";

let requested = false;

/** 実行を中断させる。プロンプトの送信前に求められた分は、送信の直前に isStopRequested で確かめる。 */
export function requestStop() {
  requested = true;
  (process as NodeJS.EventEmitter).emit(STOP_REQUEST_EVENT);
}

export function isStopRequested() {
  return requested;
}
