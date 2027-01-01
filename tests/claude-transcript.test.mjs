import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fitTranscript, readTranscriptMessages, resolveClaudeTranscript } from "../plugins/grok/scripts/lib/claude-transcript.mjs";
import { makeTempDir, removeTempFixture } from "./helpers.mjs";
process.env.GROK_PLUGIN_LANGUAGE = "en";
const read = (...entries) => readTranscriptMessages(entries.map((entry) => typeof entry === "string" ? entry : JSON.stringify(entry)).join("\n"));
const user = (content, extra = {}) => ({ type: "user", message: { content }, ...extra });
const claude = (content, extra = {}) => ({ type: "assistant", message: { content }, ...extra });
describe("readTranscriptMessages", () => {
    it("joins the lines of one answer and skips broken and repeated lines", () => {
        assert.deepEqual(read(user("question", { uuid: "a" }), "{ broken", user("question", { uuid: "a" }), claude([{ type: "text", text: "one" }]), claude([{ type: "text", text: "two" }])), [{ role: "user", text: "question" }, { role: "assistant", text: "one\n\ntwo" }]);
    });
    for (const [name, entry] of [
        ["a sub-agent message", claude("hidden", { isSidechain: true })],
        ["a meta message", user("hidden", { isMeta: true })],
        ["a compaction summary", user("hidden", { isCompactSummary: true })],
        ["an API error", claude("hidden", { isApiErrorMessage: true })],
        ["a message from another agent", user("hidden", { origin: { kind: "agent" } })],
        ["a slash command", user("<command-name>/grok:status</command-name>")],
        ["local command output", user("<local-command-stdout>hidden</local-command-stdout>")],
        ["a tool result", user([{ type: "tool_result", content: "hidden" }])],
        ["a turn the host made up", user("hidden", { turnOrigin: "host_synthetic" })],
        ["an automatic continuation", user("hidden", { turnOrigin: "auto_continuation" })],
        ["a task notification turn", user("hidden", { turnOrigin: "task_notification" })],
        ["a side session event", user("<system-reminder>x</system-reminder>\n<side-sessions-event>hidden</side-sessions-event>")],
        ["a CI monitor event", user("<ci-monitor-event>hidden</ci-monitor-event>")],
        ["a system reminder", user("<system-reminder>hidden</system-reminder>")],
        ["another record type", { type: "system", message: { content: "hidden" } }]
    ]) {
        it(`leaves out ${name}`, () => assert.deepEqual(read(entry), []));
    }
    for (const tag of ["system-reminder", "artifact-view-context", "ide_selection", "ide_opened_file"]) {
        it(`removes only the ${tag} part of a message`, () => {
            assert.deepEqual(read(user(`before <${tag}>hidden</${tag}>after`, { turnOrigin: "human" })), [{ role: "user", text: "before after" }]);
        });
    }
    it("keeps Claude's answer in a turn that the host started", () => {
        assert.deepEqual(read(claude("answer", { turnOrigin: "task_notification" })), [{ role: "assistant", text: "answer" }]);
    });
});
describe("fitTranscript", () => {
    it("drops the oldest messages first", () => {
        const fitted = fitTranscript([{ role: "user", text: "old ".repeat(30) }, { role: "assistant", text: "middle" }, { role: "user", text: "latest" }], 60);
        assert.deepEqual([fitted.included, fitted.omitted, fitted.truncated], [2, 1, false]);
        assert.ok(fitted.text.indexOf("middle") < fitted.text.indexOf("latest"));
        assert.doesNotMatch(fitted.text, /old/);
    });
    it("keeps the end of a single message that is too long", () => {
        const fitted = fitTranscript([{ role: "user", text: `start${"x".repeat(100)}end` }], 20);
        assert.deepEqual([fitted.included, fitted.omitted, fitted.truncated], [1, 0, true]);
        assert.match(fitted.text, /earlier part omitted\] x+end/);
        assert.doesNotMatch(fitted.text, /start/);
    });
});
describe("resolveClaudeTranscript", () => {
    it("accepts only .jsonl files whose real location is inside ~/.claude/projects", (t) => {
        const home = fs.realpathSync.native(makeTempDir("grok-transcript-home-"));
        t.after(() => removeTempFixture(home, { recursive: true, force: true }));
        const projects = path.join(home, ".claude", "projects", "work");
        const outside = path.join(home, "outside");
        for (const directory of [projects, outside]) {
            fs.mkdirSync(directory, { recursive: true });
            fs.writeFileSync(path.join(directory, "a.jsonl"), "{}");
        }
        const resolve = (source, env = {}) => resolveClaudeTranscript(projects, source, env, home);
        assert.equal(resolve("a.jsonl"), path.join(projects, "a.jsonl"));
        assert.equal(resolve("~/.claude/projects/work/a.jsonl"), path.join(projects, "a.jsonl"));
        assert.equal(resolve(undefined, { GROK_COMPANION_TRANSCRIPT_PATH: path.join(projects, "a.jsonl") }), path.join(projects, "a.jsonl"));
        assert.throws(() => resolve(undefined), /--source/);
        assert.throws(() => resolve("a.txt"), /must be a \.jsonl file/);
        assert.throws(() => resolve("missing.jsonl"), /was not found/);
        assert.throws(() => resolve("../../../outside/a.jsonl"), /Only Claude transcripts inside/);
        // フォルダーのリンクを通しても、外の記録は読まない。
        const link = path.join(projects, "link");
        fs.symlinkSync(outside, link, process.platform === "win32" ? "junction" : "dir");
        try {
            assert.throws(() => resolve("link/a.jsonl"), /Only Claude transcripts inside/);
        }
        finally {
            fs.unlinkSync(link);
        }
    });
});
