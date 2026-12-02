import assert from "node:assert/strict";
import { test } from "node:test";
import { classifyShellCommand, classifyToolCall } from "../plugins/grok/scripts/lib/grok.mjs";
import { t } from "../plugins/grok/scripts/lib/i18n.mjs";
// 判定は ACP の権限要求（params）だけで決まる純粋関数。実障害と同じ WebFetch 要求を基準に、1 項目ずつ崩して過剰許可を検出する。
const url = "https://raw.githubusercontent.com/ip7z/7zip/26.03/C/LzmaEnc.c";
const fetchCall = { title: `Fetch: ${url}`, kind: "fetch", rawInput: { variant: "WebFetch", url } };
const classify = (call, cwd = null) => classifyToolCall({ toolCall: call }, cwd);
const withInput = (rawInput) => ({ ...fetchCall, rawInput });
const ALLOWED = { allowed: true, reason: null };
const denied = (key) => ({ allowed: false, reason: t(key) });
test("classifyToolCall: 組み込み WebFetch の https を許可する", () => {
    assert.deepEqual(classify(fetchCall), ALLOWED);
});
test("classifyToolCall: http の URL も許可する", () => {
    assert.deepEqual(classify(withInput({ variant: "WebFetch", url: "http://example.com/" })), ALLOWED);
});
test("classifyToolCall: variant 以外の組み込み名・title だけの要求は許可しない", () => {
    assert.deepEqual(classify({ title: fetchCall.title, rawInput: fetchCall.rawInput }), denied("err.perm_tool_unknown"));
    assert.deepEqual(classify(withInput({ variant: "Upload", url })), denied("err.perm_tool_unknown"));
});
for (const [name, extra] of [["method", { method: "POST" }], ["output file", { output: "notes.txt" }], ["command", { command: "echo hi > notes.txt" }]]) {
    test(`classifyToolCall: WebFetch に追加引数 ${name} があれば拒否する`, () => {
        assert.deepEqual(classify(withInput({ variant: "WebFetch", url, ...extra })), denied("err.perm_webfetch_url_only"));
    });
}
test("classifyToolCall: url が文字列でなければ拒否する", () => {
    assert.deepEqual(classify(withInput({ variant: "WebFetch" })), denied("err.perm_webfetch_url_only"));
});
for (const [name, target] of [["file URL", "file:///secret"], ["invalid URL", "not a URL"], ["credentials", "https://user:password@example.com/"]]) {
    test(`classifyToolCall: WebFetch の ${name} を拒否する`, () => {
        assert.deepEqual(classify(withInput({ variant: "WebFetch", url: target })), denied("err.perm_webfetch_http"));
    });
}
test("classifyToolCall: シェルコマンドは許可リストの判定に委ねる", () => {
    for (const command of ["git checkout .", "rg TODO src"]) {
        const expected = classifyShellCommand(command, ".");
        assert.deepEqual(classify({ rawInput: { command } }, "."), expected);
        assert.deepEqual(classify({ rawInput: { cmd: command } }, "."), expected);
    }
    assert.equal(classifyShellCommand("git checkout .", ".").allowed, false);
    assert.equal(classifyShellCommand("rg TODO src", ".").allowed, true);
});
test("classifyToolCall: コマンドを持たない書き込み系ツールは変更理由で拒否する", () => {
    assert.deepEqual(classify({ title: "Edit file", kind: "edit", rawInput: {} }), denied("err.perm_tool_modifies_files"));
});
