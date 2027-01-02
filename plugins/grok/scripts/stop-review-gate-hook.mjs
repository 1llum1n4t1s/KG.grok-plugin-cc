#!/usr/bin/env bun
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { filterRefusal } from "./lib/filter-traces.mjs";
import { getGrokAvailability } from "./lib/grok.mjs";
import { t } from "./lib/i18n.mjs";
import { currentSessionJobs, HOST_SESSION_ENV, listCurrentJobs } from "./lib/jobs.mjs";
import { createBoundary, interpolateTemplate, loadPromptTemplate } from "./lib/prompts.mjs";
import { pluginRoot } from "./lib/runs.mjs";
import { DATA_DIR_ENV, isActive, isReviewGateEnabled, openStore } from "./lib/state.mjs";
import { resolveWorkspaceRoot } from "./lib/workspace.mjs";
const REVIEW_TIMEOUT_MS = 14 * 60 * 1000;
function runReview(cwd, lastMessage) {
    const refusal = filterRefusal(cwd);
    if (refusal)
        return { skipped: t("gate.not_reviewed", { detail: refusal }) };
    const response = String(lastMessage ?? "").trim();
    const boundary = createBoundary(response);
    const tag = `claude_response_${boundary}`;
    const prompt = interpolateTemplate(loadPromptTemplate(pluginRoot, "stop-review-gate"), {
        CLAUDE_RESPONSE_BLOCK: response ? `Previous Claude response:\n<${tag}>\n${response}\n</${tag}>` : "",
        BOUNDARY: boundary
    });
    const result = spawnSync(process.execPath, [
        `--config=${path.join(pluginRoot, "config", "bunfig.toml")}`, "--no-env-file", path.join(pluginRoot, "scripts", "grok-companion.mjs"), "task", "--json", "--stop-gate"
    ], { cwd, encoding: "utf8", input: prompt, maxBuffer: 64 * 1024 * 1024, windowsHide: true, timeout: REVIEW_TIMEOUT_MS });
    if (result.error?.code === "ETIMEDOUT")
        return t("gate.timed_out", { minutes: REVIEW_TIMEOUT_MS / 60000 });
    let payload;
    try {
        payload = JSON.parse(result.stdout);
    }
    catch { }
    if (payload?.refused)
        return { skipped: t("gate.not_reviewed", { detail: payload.refused }) };
    if (result.status !== 0 || !payload) {
        return t("gate.failed", { detail: payload?.error?.message || payload?.permissionDenials?.[0] || result.stderr?.trim() || result.error?.message || t("render.unknown") });
    }
    const answer = String(payload.finalMessage ?? "").trim();
    const [, decision, detail] = /^(ALLOW|BLOCK):([^\n]*)/.exec(String(payload.messageAfterTools ?? "").trim()) ?? [];
    if (decision === "ALLOW")
        return null;
    if (decision)
        return t("gate.blocked", { reason: detail.trim() || answer });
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
    if (isReviewGateEnabled(store) && !input.stop_hook_active) {
        if (getGrokAvailability(cwd, process.env, { version: false }).available) {
            const reason = runReview(cwd, input.last_assistant_message);
            if (reason && typeof reason === "object") {
                console.log(JSON.stringify({ systemMessage: [...notes, reason.skipped].join(" ") }));
                return;
            }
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
