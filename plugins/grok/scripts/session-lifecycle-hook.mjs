#!/usr/bin/env bun
// Claude Code の SessionStart と SessionEnd の hook。Grok は起動しない。
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { TRANSCRIPT_PATH_ENV } from "./lib/claude-transcript.mjs";
import { endSession } from "./lib/job-commands.mjs";
import { HOST_SESSION_ENV } from "./lib/jobs.mjs";
import { DATA_DIR_ENV } from "./lib/state.mjs";
// Claude Code が SessionEnd に許す時間。hooks.json の timeout では延びない。
const SESSION_END_BUDGET_MS = 1500;
const HOOK_TIMEOUT_MS = 5000;
const shellQuote = (value) => `'${value.replace(/'/g, `'"'"'`)}'`;
/** この後の Bash と、コマンドの `!` 実行へ環境変数を渡す。 */
function exportVariable(file, name, value) {
    if (!value)
        return;
    const line = `export ${name}=${shellQuote(value)}`;
    // SessionStart は再開・clear・compact でも動く。
    const current = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
    if (current.split(/\r?\n/).filter((entry) => entry.startsWith(`export ${name}=`)).at(-1) !== line)
        fs.appendFileSync(file, `${line}\n`);
}
/** ジョブの停止は hook の制限時間を超えることがあるので、別のプロセスに任せて、間に合う分だけ待つ。 */
async function startCleanup(session) {
    const script = fileURLToPath(import.meta.url);
    const config = path.join(path.dirname(script), "..", "config", "bunfig.toml");
    const child = spawn(process.execPath, [`--config=${config}`, "--no-env-file", script, "SessionEndCleanup", session], {
        // 作業フォルダーは、削除された worktree のように、もう無いことがある。
        cwd: os.tmpdir(), detached: true, stdio: "ignore", windowsHide: true
    });
    const budget = Math.min(Number(process.env.CLAUDE_CODE_SESSIONEND_HOOKS_TIMEOUT_MS) || SESSION_END_BUDGET_MS, HOOK_TIMEOUT_MS);
    let timer;
    await new Promise((resolve, reject) => {
        timer = setTimeout(resolve, Math.max(0, budget - 500));
        child.once("exit", () => resolve());
        child.once("error", reject);
    }).finally(() => clearTimeout(timer));
    child.unref();
}
async function main() {
    // hook にはこのプラグインの置き場が渡る。Bash から引き継いだ値より優先する。
    if (process.env.CLAUDE_PLUGIN_DATA)
        process.env[DATA_DIR_ENV] = process.env.CLAUDE_PLUGIN_DATA;
    const [event, ...args] = process.argv.slice(2);
    if (event === "SessionEndCleanup")
        return endSession(args[0]);
    const input = JSON.parse(fs.readFileSync(0, "utf8").trim() || "{}");
    if (event === "SessionStart" && process.env.CLAUDE_ENV_FILE) {
        exportVariable(process.env.CLAUDE_ENV_FILE, HOST_SESSION_ENV, input.session_id);
        exportVariable(process.env.CLAUDE_ENV_FILE, TRANSCRIPT_PATH_ENV, input.transcript_path);
        exportVariable(process.env.CLAUDE_ENV_FILE, DATA_DIR_ENV, process.env.CLAUDE_PLUGIN_DATA);
    }
    if (event === "SessionEnd" && input.session_id)
        await startCleanup(input.session_id);
}
main().catch((error) => {
    console.error(error?.message ?? String(error));
    process.exitCode = 1;
});
