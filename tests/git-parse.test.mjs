import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { buildReplacementPatch, displayPath, escapeFormatControls, findBranchComparisonProblem, isSafeSnapshotPathList, parseAttributeRecords, parseHeadRecords, parseIndexRecords, parseSnapshotConfig, toGitCleanForm } from "../plugins/grok/scripts/lib/git-parse.mjs";
const oid = "a".repeat(40);
const bytes = (text) => Buffer.from(text, "utf8");
const char = (code) => String.fromCodePoint(code);
describe("escapeFormatControls", () => {
    it("bidi override", () => assert.equal(escapeFormatControls(`a${char(0x202e)}b`), "a\\u202eb"));
    it("zero width space", () => assert.equal(escapeFormatControls(`a${char(0x200b)}b`), "a\\u200bb"));
    it("byte order mark", () => assert.equal(escapeFormatControls(`${char(0xfeff)}x`), "\\ufeffx"));
    it("line separator", () => assert.equal(escapeFormatControls(`a${char(0x2028)}b${char(0x2029)}`), "a\\u2028b\\u2029"));
    it("japanese stays readable", () => assert.equal(escapeFormatControls("日本語.txt"), "日本語.txt"));
});
describe("displayPath", () => {
    it("plain name", () => assert.equal(displayPath("src/app.js"), "src/app.js"));
    it("newline is quoted", () => assert.equal(displayPath("a\n## x"), JSON.stringify("a\n## x")));
    it("tab is quoted", () => assert.equal(displayPath("a\tb"), JSON.stringify("a\tb")));
    it("delete character is quoted", () => assert.equal(displayPath("a\x7fb"), JSON.stringify("a\x7fb")));
});
describe("isSafeSnapshotPathList", () => {
    const cases = [
        ["ordinary paths", ["a.txt", "dir/b.txt"], true],
        ["empty list", [], true],
        ["not an array", "a.txt", false],
        ["too many entries", ["a", "b", "c"], false],
        ["empty name", [""], false],
        ["non-string name", [1], false],
        ["backslash", ["a\\b"], false],
        ["colon", ["a:b"], false],
        ["control character", ["a\nb"], false],
        ["empty component", ["a//b"], false],
        ["dot component", ["a/./b"], false],
        ["parent component", ["../b"], false],
        ["trailing dot", ["a."], false],
        ["trailing space", ["a "], false],
        [".git component", ["x/.GIT/config"], false],
        ["reserved device name", ["dir/NUL.txt"], false],
        ["case-only duplicate", ["a.txt", "A.TXT"], false],
        ["overlong name", ["a".repeat(30001)], false]
    ];
    for (const [label, input, expected] of cases) {
        it(label, () => assert.equal(isSafeSnapshotPathList(input, 2), expected));
    }
});
describe("findBranchComparisonProblem", () => {
    const record = (oldMode, newMode, status = "M") => `:${oldMode} ${newMode} ${oid} ${oid} ${status}`;
    it("modified file", () => assert.equal(findBranchComparisonProblem(`${record("100644", "100644")}\0a.txt\0`), null));
    it("empty output", () => assert.equal(findBranchComparisonProblem(""), null));
    it("mode change", () => assert.equal(findBranchComparisonProblem(`${record("100644", "100755")}\0a.txt\0`), null));
    it("gitlink on the new side", () => assert.equal(findBranchComparisonProblem(`${record("000000", "160000", "A")}\0sub\0`), "submodule"));
    it("gitlink on the old side", () => assert.equal(findBranchComparisonProblem(`${record("160000", "000000", "D")}\0sub\0`), "submodule"));
    it("unparsable record", () => assert.equal(findBranchComparisonProblem("garbage\0a.txt\0"), "modes"));
    it("missing path", () => assert.equal(findBranchComparisonProblem(`${record("100644", "100644")}\0`), "modes"));
    it("empty path", () => assert.equal(findBranchComparisonProblem(`${record("100644", "100644")}\0\0`), "modes"));
});
describe("parseSnapshotConfig", () => {
    const cases = [
        ["no records", [], { ok: true, fileModeDisabled: false, autoCrlf: false }],
        ["filemode disabled", ["core.filemode\nfalse"], { ok: true, fileModeDisabled: true, autoCrlf: false }],
        ["autocrlf true", ["core.autocrlf\ntrue", "core.filemode\nfalse"], { ok: true, fileModeDisabled: true, autoCrlf: true }],
        ["autocrlf false", ["core.autocrlf\nfalse"], { ok: true, fileModeDisabled: false, autoCrlf: false }],
        ["eol lf", ["core.eol\nlf"], { ok: true, fileModeDisabled: false, autoCrlf: false }],
        ["symlinks any value", ["core.symlinks\ntrue"], { ok: true, fileModeDisabled: false, autoCrlf: false }],
        ["unknown key", ["core.other\nx"], { ok: false, reason: "config_invalid" }],
        ["missing value", ["core.autocrlf"], { ok: false, reason: "config_invalid" }],
        ["extra line", ["core.autocrlf\ntrue\nextra"], { ok: false, reason: "config_invalid" }],
        ["autocrlf unsupported", ["core.autocrlf\nmaybe"], { ok: false, reason: "config_unsupported" }],
        ["eol crlf", ["core.eol\ncrlf"], { ok: false, reason: "config_unsupported" }],
        ["filemode true", ["core.filemode\ntrue"], { ok: false, reason: "config_unsupported" }],
        ["ignorestat true", ["core.ignorestat\ntrue"], { ok: false, reason: "config_unsupported" }]
    ];
    for (const [label, records, expected] of cases) {
        it(label, () => assert.deepEqual({ ...parseSnapshotConfig(records) }, expected));
    }
});
describe("parseIndexRecords", () => {
    it("regular and executable files", () => assert.deepEqual(parseIndexRecords([`H 100644 ${oid} 0\ta.txt`, `H 100755 ${oid} 0\tb sh`]), { ok: true, index: new Map([["a.txt", { mode: "100644", oid }], ["b sh", { mode: "100755", oid }]]) }));
    it("empty index", () => assert.deepEqual(parseIndexRecords([]), { ok: true, index: new Map() }));
    it("conflict stage", () => assert.deepEqual(parseIndexRecords([`H 100644 ${oid} 2\ta.txt`]), { ok: false, reason: "index_entry" }));
    it("assume-unchanged flag", () => assert.deepEqual(parseIndexRecords([`h 100644 ${oid} 0\ta.txt`]), { ok: false, reason: "index_entry" }));
    it("symlink mode", () => assert.deepEqual(parseIndexRecords([`H 120000 ${oid} 0\ta`]), { ok: false, reason: "index_entry" }));
    it("all-zero object id", () => assert.deepEqual(parseIndexRecords([`H 100644 ${"0".repeat(40)} 0\ta`]), { ok: false, reason: "index_entry" }));
    it("duplicate path", () => assert.deepEqual(parseIndexRecords([`H 100644 ${oid} 0\ta`, `H 100644 ${oid} 0\ta`]), { ok: false, reason: "index_duplicate" }));
});
describe("parseHeadRecords", () => {
    it("blobs", () => assert.deepEqual(parseHeadRecords([`100644 blob ${oid}\ta.txt`, `100755 blob ${oid}\tdir/b`]), { ok: true, headFiles: new Map([["a.txt", { mode: "100644", oid }], ["dir/b", { mode: "100755", oid }]]) }));
    it("submodule entry", () => assert.deepEqual(parseHeadRecords([`160000 commit ${oid}\tsub`]), { ok: false, reason: "head_entry" }));
    it("duplicate path", () => assert.deepEqual(parseHeadRecords([`100644 blob ${oid}\ta`, `100644 blob ${oid}\ta`]), { ok: false, reason: "head_entry" }));
});
describe("parseAttributeRecords", () => {
    it("nothing set", () => assert.deepEqual(parseAttributeRecords([]), { ok: true, rawPaths: new Set() }));
    it("text unset marks raw", () => assert.deepEqual(parseAttributeRecords(["a.bin", "text", "unset"]), { ok: true, rawPaths: new Set(["a.bin"]) }));
    it("crlf unset marks raw", () => assert.deepEqual(parseAttributeRecords(["a.bin", "crlf", "unset"]), { ok: true, rawPaths: new Set(["a.bin"]) }));
    it("unspecified conversion attribute", () => assert.deepEqual(parseAttributeRecords(["a", "filter", "unspecified"]), { ok: true, rawPaths: new Set() }));
    it("other attribute", () => assert.deepEqual(parseAttributeRecords(["a", "linguist-generated", "set"]), { ok: true, rawPaths: new Set() }));
    it("filter set", () => assert.deepEqual(parseAttributeRecords(["a", "filter", "lfs"]), { ok: false, reason: "attributes_unsupported" }));
    it("eol set", () => assert.deepEqual(parseAttributeRecords(["a", "eol", "crlf"]), { ok: false, reason: "attributes_unsupported" }));
    it("text set", () => assert.deepEqual(parseAttributeRecords(["a", "text", "set"]), { ok: false, reason: "attributes_unsupported" }));
    it("incomplete triple", () => assert.deepEqual(parseAttributeRecords(["a", "text"]), { ok: false, reason: "attributes_invalid" }));
});
describe("toGitCleanForm", () => {
    it("lf text is kept", () => assert.deepEqual(toGitCleanForm(bytes("a\nb\n"), bytes("a\n")), { ok: true, bytes: bytes("a\nb\n") }));
    it("crlf becomes lf", () => assert.deepEqual(toGitCleanForm(bytes("a\r\nb\r\n"), bytes("a\n")), { ok: true, bytes: bytes("a\nb\n") }));
    it("japanese crlf becomes lf", () => assert.deepEqual(toGitCleanForm(bytes("日本\r\n"), bytes("日本\n")), { ok: true, bytes: bytes("日本\n") }));
    it("mixed line endings become lf", () => assert.deepEqual(toGitCleanForm(bytes("a\r\nb\n"), bytes("a\n")), { ok: true, bytes: bytes("a\nb\n") }));
    it("bare carriage return", () => assert.deepEqual(toGitCleanForm(bytes("a\rb\n"), bytes("a\n")), { ok: false, reason: "bare_cr" }));
    it("bare carriage return beside crlf", () => assert.deepEqual(toGitCleanForm(bytes("a\r\r\nb\r\n"), bytes("a\n")), { ok: false, reason: "bare_cr" }));
    it("crlf already in the index", () => assert.deepEqual(toGitCleanForm(bytes("a\n"), bytes("a\r\n")), { ok: false, reason: "crlf_index" }));
    it("binary worktree file", () => assert.deepEqual(toGitCleanForm(bytes("a\0b"), bytes("a\n")), { ok: false, reason: "binary_conversion" }));
    it("binary indexed file", () => assert.deepEqual(toGitCleanForm(bytes("a\n"), bytes("a\0")), { ok: false, reason: "binary_conversion" }));
    it("invalid utf-8", () => assert.deepEqual(toGitCleanForm(Buffer.from([0xff, 0x0a]), bytes("a\n")), { ok: false, reason: "binary_conversion" }));
});
describe("buildReplacementPatch", () => {
    it("identical content and mode", () => assert.equal(buildReplacementPatch("a", bytes("x\n"), bytes("x\n")), ""));
    it("modified line", () => assert.equal(buildReplacementPatch("a.txt", bytes("old\n"), bytes("new\n")), 'diff --git "a/a.txt" "b/a.txt"\n--- "a/a.txt"\n+++ "b/a.txt"\n@@ -1,1 +1,1 @@\n-old\n+new\n'));
    it("new file", () => assert.equal(buildReplacementPatch("n", null, bytes("x\ny\n")), 'diff --git "a/n" "b/n"\nnew file mode 100644\n--- /dev/null\n+++ "b/n"\n@@ -0,0 +1,2 @@\n+x\n+y\n'));
    it("deleted file", () => assert.equal(buildReplacementPatch("d", bytes("x\n"), null), 'diff --git "a/d" "b/d"\ndeleted file mode 100644\n--- "a/d"\n+++ /dev/null\n@@ -1,1 +0,0 @@\n-x\n'));
    it("missing final newline", () => assert.equal(buildReplacementPatch("a", bytes("x"), bytes("x\n")), 'diff --git "a/a" "b/a"\n--- "a/a"\n+++ "b/a"\n@@ -1,1 +1,1 @@\n-x\n\\ No newline at end of file\n+x\n'));
    it("mode change only", () => assert.equal(buildReplacementPatch("s", bytes("x\n"), bytes("x\n"), "100644", "100755"), 'diff --git "a/s" "b/s"\nold mode 100644\nnew mode 100755\n'));
    it("empty new file", () => assert.equal(buildReplacementPatch("e", null, bytes("")), 'diff --git "a/e" "b/e"\nnew file mode 100644\n'));
    it("quoted special name", () => assert.equal(buildReplacementPatch("a\nb", null, bytes("x\n")), 'diff --git "a/a\\nb" "b/a\\nb"\nnew file mode 100644\n--- /dev/null\n+++ "b/a\\nb"\n@@ -0,0 +1,1 @@\n+x\n'));
    it("binary after content", () => assert.equal(buildReplacementPatch("b", bytes("x\n"), bytes("a\0b")), null));
    it("invalid utf-8 before content", () => assert.equal(buildReplacementPatch("b", Buffer.from([0xff]), bytes("x")), null));
});
