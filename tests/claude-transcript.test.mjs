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
    it("counts broken lines and messages that have no text", () => {
        const skipped = { brokenLines: 0, nonTextMessages: 0, unclosedInjections: 0 };
        const lines = [user([{ type: "image" }], { uuid: "i" }), user([{ type: "image" }], { uuid: "i" }), user([{ type: "document" }, { type: "text", text: "see" }]),
            user([{ type: "tool_result", content: "x" }]), claude([{ type: "thinking" }]), claude([{ type: "tool_use" }])].map((entry) => JSON.stringify(entry));
        assert.deepEqual(readTranscriptMessages(["{ broken", "", ...lines, "also broken", ""].join("\n"), skipped), [{ role: "user", text: "see" }]);
        assert.deepEqual(skipped, { brokenLines: 2, nonTextMessages: 1, unclosedInjections: 0 });
    });
    const command = (args) => `<command-message>fix</command-message>\n<command-name>/fix</command-name>\n<command-args>${args}</command-args>`;
    it("restores a slash command with arguments to what was typed", () => {
        assert.deepEqual(read(user(command("repair the login page"))), [{ role: "user", text: "/fix repair the login page" }]);
    });
    it("leaves out a slash command without arguments", () => {
        assert.deepEqual(read(user(command(""))), []);
    });
    const mention = "What does `<system-reminder>` mean here? Please also fix the login bug.";
    const fenced = "Explain this:\n```\n<system-reminder>\n```\nand fix the login bug.";
    for (const [name, content, expected] of [
        ["a tag named in backticks", mention, mention],
        ["a tag named before a real reminder", `${mention}\n<system-reminder>injected</system-reminder>`, mention],
        ["an attached tag named before a real one", "Is `<ide_selection>` kept?\n<ide_selection>injected</ide_selection>", "Is `<ide_selection>` kept?"],
        ["a tag inside a code block", fenced, fenced],
        ["a tag inside a code block before a real reminder", `${fenced}\n<system-reminder>injected</system-reminder>`, fenced],
        ["a reminder that holds a code block", "typed\n<system-reminder>\n```\ncode\n```\n</system-reminder>", "typed"]
    ]) {
        it(`removes only injected text with ${name}`, () => {
            const skipped = { brokenLines: 0, nonTextMessages: 0, unclosedInjections: 0 };
            assert.deepEqual(readTranscriptMessages(JSON.stringify(user(content)), skipped), [{ role: "user", text: expected }]);
            assert.equal(skipped.unclosedInjections, 0);
        });
    }
    it("removes an unclosed system reminder to the end and counts it", () => {
        const skipped = { brokenLines: 0, nonTextMessages: 0, unclosedInjections: 0 };
        assert.deepEqual(readTranscriptMessages(JSON.stringify(user("typed <system-reminder>injected")), skipped), [{ role: "user", text: "typed" }]);
        assert.equal(skipped.unclosedInjections, 1);
    });
    for (const [name, entry] of [
        ["a synthetic answer", claude("hidden", { message: { model: "<synthetic>", content: "hidden" } })],
        ["an interrupted request", user("[Request interrupted by user]")],
        ["an interrupted tool use", user([{ type: "text", text: "[Request interrupted by user for tool use]" }])]
    ]) {
        it(`leaves out ${name}`, () => assert.deepEqual(read(entry), []));
    }
    const typedOnly = (content) => {
        const skipped = { brokenLines: 0, nonTextMessages: 0, unclosedInjections: 0 };
        const text = readTranscriptMessages(JSON.stringify(user(content)), skipped).map((message) => message.text).join("");
        return [text, skipped.unclosedInjections];
    };
    const reminder = (body) => `<system-reminder>\n${body}\n</system-reminder>`;
    const fencedReminder = reminder("```\nSECRET\n```");
    for (const [name, content, expected, count] of [
        ["an unclosed code block before a reminder with a fence", `\`\`\`\nmine\n${fencedReminder}`, "```\nmine", 0],
        ["a one-line quote before a reminder with a fence", `\`\`\`npm test\`\`\` fails\n${fencedReminder}`, "```npm test``` fails", 0],
        ["CRLF before a reminder with a fence", `\`\`\`\r\nmine\r\n${fencedReminder.replaceAll("\n", "\r\n")}`, "```\r\nmine", 0],
        ["tildes before a reminder with a fence", `~~~\nmine\n${reminder("~~~\nSECRET\n~~~")}`, "~~~\nmine", 0],
        ["four backticks before a reminder with a fence", `\`\`\`\`\nmine\n${reminder("````\nSECRET\n````")}`, "````\nmine", 0],
        ["nested reminders", `mine\n${reminder(`SECRET\n${reminder("SECRET")}\nSECRET`)}`, "mine", 0],
        ["a reminder that quotes its own tags mid-line", `mine\n${reminder("SECRET <system-reminder>x</system-reminder> SECRET")}`, "mine", 0],
        ["a paired tag in four backticks around three", "````\n```\n<system-reminder>x</system-reminder>\n```\n````", "````\n```\n<system-reminder>x</system-reminder>\n```\n````", 0],
        ["a paired tag in tildes with CRLF", "~~~\r\n<ide_selection>x</ide_selection>\r\n~~~", "~~~\r\n<ide_selection>x</ide_selection>\r\n~~~", 0],
        ["a longer closing fence", "```\n<system-reminder>x</system-reminder>\n`````", "```\n<system-reminder>x</system-reminder>\n`````", 0],
        ["text that starts like an interruption", "[Request interrupted by user] appeared, why?", "[Request interrupted by user] appeared, why?", 0],
        ["a mid-line tag and a quoted closing tag", "Use <ide_selection> then `</ide_selection>` please", "Use <ide_selection> then `</ide_selection>` please", 0],
        ["a mid-line reminder tag and a quoted closing tag", "Use <system-reminder> then `</system-reminder>` please", "Use", 1],
        ["a tag named mid-line before a real one", "What is <ide_selection>?\n<ide_selection>SECRET</ide_selection>", "What is <ide_selection>?", 0],
        ["a tag named at the line start before a real one", "<ide_selection> is what?\n<ide_selection>SECRET</ide_selection>", "", 1],
        ["a closed tag mid-line", "before <ide_selection>SECRET</ide_selection>after", "before after", 1],
        ["an unclosed attached tag at the line start", "mine\n<ide_selection>SECRET", "mine", 1]
    ]) {
        it(`tells injected text from typed text with ${name}`, () => assert.deepEqual(typedOnly(content), [expected, count]));
    }
    it("reads many unclosed fences quickly", () => {
        const content = "```js x\n".repeat(20000);
        const started = performance.now();
        assert.deepEqual(typedOnly(content), [content.trim(), 0]);
        assert.ok(performance.now() - started < 1000, `${performance.now() - started} ms`);
    });
    it("keeps the tags that Claude quotes", () => {
        const quoted = "Wrap it in <system-reminder>this</system-reminder> or <ide_selection>that</ide_selection>";
        assert.deepEqual(read(claude(quoted)), [{ role: "assistant", text: quoted }]);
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
