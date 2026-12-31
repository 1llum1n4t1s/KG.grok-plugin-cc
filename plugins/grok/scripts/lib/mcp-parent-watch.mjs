// MCP サーバーが companion を起動するときの preload。
// POSIX ではサーバーが SIGKILL されても子は残るため、companion 自身が親の消滅を検知して止まる。Grok は supervisor が続けて止める。
const parentPid = Number(process.env.GROK_MCP_PARENT_PID);
delete process.env.GROK_MCP_PARENT_PID;
if (Number.isInteger(parentPid) && parentPid > 0) {
    setInterval(() => {
        try {
            process.kill(parentPid, 0);
        }
        // EPERM などは存在の証拠なので、消滅が確かなときだけ止まる。
        catch (error) {
            if (error?.code === "ESRCH")
                process.kill(process.pid, "SIGKILL");
        }
    }, 1000).unref();
}
export {};
