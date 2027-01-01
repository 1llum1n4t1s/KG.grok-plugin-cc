// Claude Code の会話の記録から、利用者と Claude の文章だけを取り出す。
// Grok には会話を取り込む機能が無いので、取り出した文章を 1 回の依頼として新しいセッションへ渡す。
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { t } from "./i18n.mjs";
/** SessionStart の hook が渡す、今の会話の記録の場所。 */
export const TRANSCRIPT_PATH_ENV = "GROK_COMPANION_TRANSCRIPT_PATH";
/** 渡す文章の上限（文字数）。超えるときは新しいほうを残す。 */
export const MAX_TRANSCRIPT_LENGTH = 120000;
const MAX_TRANSCRIPT_BYTES = 256 * 1024 * 1024;
// 利用者が書いた文章ではなく、Claude Code が利用者の発言の形で差し込むもの。
const INJECTED = /^<(?:command-(?:name|message|args)|local-command-[a-z]+|bash-(?:input|stdout|stderr)|task-notification|user-prompt-submit-hook|side-sessions-event|ci-monitor-event)\b/;
// 利用者の発言に添えられるもの。その部分だけを除く。
const ATTACHED = /<(system-reminder|artifact-view-context|ide_selection|ide_opened_file)\b[^>]*>[\s\S]*?<\/\1>/g;
// 利用者が始めた発言。ほかは、通知や自動の継続など Claude Code が始めたもの。
const USER_TURNS = new Set([undefined, null, "human", "sdk"]);
/** ~/.claude/projects の中にある記録だけを受け取る。リンクは実体の場所で確かめる。 */
export function resolveClaudeTranscript(cwd, source, env = process.env, home = os.homedir()) {
    const requested = source ?? env[TRANSCRIPT_PATH_ENV];
    if (!requested)
        throw new Error(t("err.transfer_source_unknown"));
    const file = requested === "~" ? home : /^~[\\/]/.test(requested) ? path.join(home, requested.slice(2)) : path.resolve(cwd, requested);
    if (path.extname(file) !== ".jsonl")
        throw new Error(t("err.transfer_not_jsonl", { path: file }));
    const projects = path.join(home, ".claude", "projects");
    let resolved;
    try {
        resolved = fs.realpathSync.native(file);
    }
    catch {
        throw new Error(t("err.transfer_not_found", { path: file }));
    }
    let relative = "..";
    try {
        relative = path.relative(fs.realpathSync.native(projects), resolved);
    }
    catch {
        // projects が無ければ、その中の記録ではない。
    }
    if (!relative || relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
        throw new Error(t("err.transfer_outside", { directory: projects, path: resolved }));
    }
    const stats = fs.statSync(resolved);
    if (!stats.isFile())
        throw new Error(t("err.transfer_not_found", { path: resolved }));
    if (stats.size > MAX_TRANSCRIPT_BYTES)
        throw new Error(t("err.transfer_too_large", { limit: MAX_TRANSCRIPT_BYTES / 1024 / 1024 }));
    return resolved;
}
const visibleText = (text) => typeof text === "string" ? text.replace(ATTACHED, "").trim() : "";
function messageText(entry) {
    const content = entry.message?.content;
    const blocks = typeof content === "string" ? [content] : Array.isArray(content) ? content.filter((block) => block?.type === "text").map((block) => block.text) : [];
    return blocks.map(visibleText).filter((text) => text && !(entry.type === "user" && INJECTED.test(text))).join("\n\n");
}
/** 差し込まれた文、サブエージェント、要約、エラーの行を除く。 */
function isConversation(entry) {
    if (!entry || (entry.type !== "user" && entry.type !== "assistant"))
        return false;
    if (entry.isMeta || entry.isSidechain || entry.isCompactSummary || entry.isVisibleInTranscriptOnly || entry.isApiErrorMessage)
        return false;
    return entry.type === "assistant" || ((!entry.origin || entry.origin.kind === "human") && USER_TURNS.has(entry.turnOrigin));
}
/** 記録の並びのまま返す。壊れた行は飛ばす。 */
export function readTranscriptMessages(jsonl) {
    const messages = [];
    const seen = new Set();
    for (const line of jsonl.split("\n")) {
        let entry;
        try {
            entry = JSON.parse(line);
        }
        catch {
            continue;
        }
        if (!isConversation(entry) || (entry.uuid && seen.has(entry.uuid)))
            continue;
        if (entry.uuid)
            seen.add(entry.uuid);
        const text = messageText(entry);
        if (!text)
            continue;
        // 1 回の回答は、ブロックごとの行に分かれて記録される。
        const last = messages.at(-1);
        if (last && last.role === entry.type)
            last.text += `\n\n${text}`;
        else
            messages.push({ role: entry.type, text });
    }
    return messages;
}
/** 新しいほうから上限まで残す。最新の 1 件だけで超えるときは、その末尾を残す。 */
export function fitTranscript(messages, limit = MAX_TRANSCRIPT_LENGTH) {
    const parts = [];
    let length = 0;
    let truncated = false;
    for (const message of [...messages].reverse()) {
        const heading = `### ${message.role === "user" ? "User" : "Claude"}\n\n`;
        const part = `${heading}${message.text}\n`;
        if (length + part.length > limit) {
            if (!parts.length) {
                truncated = true;
                parts.push(`${heading}[earlier part omitted] ${message.text.slice(-limit).replace(/^[\uDC00-\uDFFF]/, "")}\n`);
            }
            break;
        }
        parts.push(part);
        length += part.length;
    }
    return { text: parts.reverse().join("\n"), included: parts.length, omitted: messages.length - parts.length, truncated };
}
