import { STOP_REQUEST_EVENT } from "./stop-request.mjs";

const FORCED_EXIT_MS = 8000;

process.on("disconnect", () => {
  if (!(process as NodeJS.EventEmitter).emit(STOP_REQUEST_EVENT)) process.exit(1);
  setTimeout(() => process.kill(process.pid, "SIGKILL"), FORCED_EXIT_MS).unref();
});
(process.channel as { unref?: () => void } | undefined)?.unref?.();
