import fs from "node:fs";
import childProcess from "node:child_process";
try {
    process.kill(-process.pid, 0);
}
catch {
    process.stderr.write("Could not establish the owned Grok process group.\n");
    process.exit(1);
}
const lifeline = fs.createReadStream(null, { fd: 3, autoClose: true });
let stopping = false;
function stopGroup() {
    if (stopping)
        return;
    stopping = true;
    try {
        process.kill(-process.pid, "SIGTERM");
    }
    catch { }
    setTimeout(() => {
        try {
            process.kill(-process.pid, "SIGKILL");
        }
        catch {
            process.exit(1);
        }
    }, 500);
}
process.on("SIGTERM", stopGroup);
process.on("SIGINT", stopGroup);
lifeline.on("end", stopGroup);
lifeline.on("data", stopGroup);
lifeline.on("error", stopGroup);
lifeline.resume();
const agent = childProcess.spawn(process.argv[2], process.argv.slice(3), { stdio: "inherit" });
function reportExit(code, signal) {
    try {
        fs.writeSync(3, `${JSON.stringify({ code, signal })}\n`);
    }
    catch { }
}
agent.on("error", (error) => {
    process.stderr.write(`Could not start Grok agent: ${error.message}\n`);
    reportExit(1, null);
    stopGroup();
});
agent.on("exit", (code, signal) => { reportExit(code, signal); stopGroup(); });
