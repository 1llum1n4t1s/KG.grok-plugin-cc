#!/usr/bin/env bun
// Claude Code の Stop の hook。setup で有効にしたワークスペースでだけ、直前の作業を Grok に確かめさせる。
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { getGrokAvailability } from "./lib/grok.mjs";
import { t } from "./lib/i18n.mjs";
import { currentSessionJobs, HOST_SESSION_ENV, listCurrentJobs } from "./lib/jobs.mjs";
import { interpolateTemplate, loadPromptTemplate } from "./lib/prompts.mjs";
import { pluginRoot } from "./lib/runs.mjs";
import { DATA_DIR_ENV, isActive, isReviewGateEnabled, openStore } from "./lib/state.mjs";
import { resolveWorkspaceRoot } from "./lib/workspace.mjs";
// hooks.json の制限時間（15 分）より短くして、時間切れをこの hook が伝えられるようにする。
const REVIEW_TIMEOUT_MS = 14 * 60 * 1000;
/** 止めるべき理由。止めなくてよければ null。完了しなかったレビューは、許可として扱わない。 */
function runReview(cwd, lastMessage) {
    const response = String(lastMessage ?? "").trim();
    const prompt = interpolateTemplate(loadPromptTemplate(pluginRoot, "stop-review-gate"), {
        CLAUDE_RESPONSE_BLOCK: response ? `Previous Claude response:\n${response}` : ""
    });
    // 直前の回答はコマンドラインの上限を超えることがあるので、標準入力で渡す。
    const result = spawnSync(process.execPath, [
        `--config=${path.join(pluginRoot, "config", "bunfig.toml")}`, "--no-env-file", path.join(pluginRoot, "scripts", "grok-companion.mjs"), "task", "--json", "--stop-gate"
    ], { cwd, encoding: "utf8", input: prompt, maxBuffer: 64 * 1024 * 1024, windowsHide: true, timeout: REVIEW_TIMEOUT_MS });
    if (result.error?.code === "ETIMEDOUT")
        return t("gate.timed_out", { minutes: REVIEW_TIMEOUT_MS / 60000 });
    let payload;
    try {
        payload = JSON.parse(result.stdout);
    }
    catch { /* 下で失敗として扱う。 */ }
    if (result.status !== 0 || !payload) {
        return t("gate.failed", { detail: payload?.error?.message || payload?.permissionDenials?.[0] || result.stderr?.trim() || result.error?.message || t("render.unknown") });
    }
    const answer = String(payload.finalMessage ?? "").trim();
    // 調べた後の発話の 1 行目が判定なら、それに従う。
    const [, decision, detail] = /^(ALLOW|BLOCK):([^\n]*)/.exec(String(payload.messageAfterTools ?? "").trim()) ?? [];
    if (decision === "ALLOW")
        return null;
    if (decision)
        return t("gate.blocked", { reason: detail.trim() || answer });
    // Grok の回答には、調べる前の発話が改行なしで前に付くことがある。文の先頭にある印を探し、BLOCK を優先する。
    const verdict = (name) => new RegExp(`(?:^|[\\n.。!！?？…])[ \\t]*${name}:([^\\n]*)`).exec(answer);
    const block = verdict("BLOCK");
    if (block)
        return t("gate.blocked", { reason: block[1].trim() || answer });
    if (verdict("ALLOW"))
        return null;
    return t("gate.unexpected");
}
function main() {
    if (process.env.CLAUDE_PLUGIN_DATA)
        process.env[DATA_DIR_ENV] = process.env.CLAUDE_PLUGIN_DATA;
    const input = JSON.parse(fs.readFileSync(0, "utf8").trim() || "{}");
    if (input.session_id)
        process.env[HOST_SESSION_ENV] = input.session_id;
    const cwd = input.cwd || process.env.CLAUDE_PROJECT_DIR || process.cwd();
    const store = openStore(resolveWorkspaceRoot(cwd));
    const running = currentSessionJobs(listCurrentJobs(store)).find(isActive);
    const notes = running ? [t("gate.job_running", { id: running.id })] : [];
    // 一度止めた後の終了でも止めると、指摘が続くかぎり終われなくなる。
    if (isReviewGateEnabled(store) && !input.stop_hook_active) {
        if (getGrokAvailability(cwd).available) {
            const reason = runReview(cwd, input.last_assistant_message);
            if (reason) {
                console.log(JSON.stringify({ decision: "block", reason: [...notes, reason].join(" ") }));
                return;
            }
        }
        else
            notes.push(t("gate.not_ready"));
    }
    for (const note of notes)
        console.error(note);
}
try {
    main();
}
catch (error) {
    console.error(error?.message ?? String(error));
    process.exitCode = 1;
}
