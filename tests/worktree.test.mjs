// Windows 以外で使う、未コミットの変更の収集。処理は OS に依らないので、どの OS でも実際の git で確かめる。
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { collectWorktreeReview, describeOmittedFiles } from "../plugins/grok/scripts/lib/worktree.mjs";
import { initGitRepo, makeTempDir, removeTempFixture, run } from "./helpers.mjs";
process.env.GROK_PLUGIN_LANGUAGE = "en";
const LIMIT = 256 * 1024;
function setup(t, files) {
    const root = fs.realpathSync.native(makeTempDir("grok-worktree-"));
    t.after(() => removeTempFixture(root, { recursive: true, force: true }));
    initGitRepo(root);
    const write = (name, content) => {
        fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
        fs.writeFileSync(path.join(root, name), content);
    };
    const git = (...args) => {
        const result = run("git", args, { cwd: root });
        assert.equal(result.status, 0, result.stderr);
        return result.stdout;
    };
    git("config", "core.autocrlf", "false");
    for (const [name, content] of Object.entries(files))
        write(name, content);
    git("add", "-A");
    git("commit", "-m", "init");
    return { root, write, git, collect: (limit = LIMIT) => collectWorktreeReview(root, limit) };
}
test("staged, unstaged, untracked, and deleted files are shown in their own sections", (t) => {
    const { root, write, git, collect } = setup(t, { "staged.js": "one\n", "src/edited.js": "one\n", "deleted.js": "DELETED_LINE\n", "same.js": "SAME\n", "intent.js": "x\n" });
    assert.deepEqual(collect().state, { staged: [], unstaged: [], untracked: [], isDirty: false });
    write("staged.js", "STAGED_LINE\n");
    git("add", "staged.js");
    write("src/edited.js", "EDITED_LINE\n");
    write("新しい file.js", "NEW_LINE\n");
    fs.rmSync(path.join(root, "deleted.js"));
    const review = collect();
    assert.deepEqual(review.state, { staged: ["staged.js"], unstaged: ["deleted.js", "src/edited.js"], untracked: ["新しい file.js"], isDirty: true });
    assert.deepEqual(review.omittedFiles, []);
    const [staged, unstaged] = review.context.split("## Unstaged Diff");
    assert.match(staged, /\+STAGED_LINE/);
    assert.doesNotMatch(staged, /EDITED_LINE|NEW_LINE/);
    for (const line of [/\+EDITED_LINE/, /\+NEW_LINE/, /-DELETED_LINE/, /new file mode/, /deleted file mode/])
        assert.match(unstaged, line);
    assert.doesNotMatch(review.context, /SAME/);
});
test("filters and hooks of the repository are not run, and the repository is not changed", (t) => {
    const { root, write, git, collect } = setup(t, { "plain.js": "one\n", "secret.env": "encrypted\n" });
    const marker = path.join(root, ".git", "ran").replaceAll("\\", "/");
    git("config", "filter.attack.clean", `sh -c 'touch "${marker}"; cat'`);
    git("config", "filter.attack.required", "true");
    write(".git/hooks/post-index-change", `#!/bin/sh\ntouch "${marker}"\n`);
    fs.chmodSync(path.join(root, ".git/hooks/post-index-change"), 0o755);
    write(".gitattributes", "secret.env filter=attack\n");
    write("plain.js", "two\n");
    write("secret.env", "DECRYPTED_SECRET\n");
    const index = fs.readFileSync(path.join(root, ".git", "index"));
    const objects = git("count-objects", "-v");
    const review = collect();
    assert.equal(fs.existsSync(marker), false, "a filter or hook of the repository was run");
    assert.deepEqual(review.omittedFiles, [{ path: "secret.env", reason: "content-filter" }]);
    assert.doesNotMatch(review.context, /DECRYPTED_SECRET/);
    assert.match(review.context, /Files Not Shown[\s\S]*secret\.env: it uses a git content filter/);
    assert.match(review.context, /\+two/);
    assert.match(describeOmittedFiles(review.omittedFiles).join("\n"), /secret\.env/);
    assert.deepEqual(fs.readFileSync(path.join(root, ".git", "index")), index);
    assert.equal(git("count-objects", "-v"), objects);
});
test("files reached through a linked folder are not read", (t) => {
    const { root, write, collect } = setup(t, { "src/app.js": "one\n" });
    const outside = fs.realpathSync.native(makeTempDir("grok-worktree-outside-"));
    t.after(() => removeTempFixture(outside, { recursive: true, force: true }));
    fs.writeFileSync(path.join(outside, "app.js"), "OUTSIDE_SECRET\n");
    fs.rmSync(path.join(root, "src"), { recursive: true });
    fs.symlinkSync(outside, path.join(root, "src"), process.platform === "win32" ? "junction" : "dir");
    try {
        write("other.js", "two\n");
        const review = collect();
        assert.doesNotMatch(review.context, /OUTSIDE_SECRET/);
        assert.ok(review.state.unstaged.includes("src/app.js"), "the replaced file counts as deleted");
    }
    finally {
        fs.unlinkSync(path.join(root, "src"));
    }
});
test("uncommitted work inside a submodule is reported without running its filters", (t) => {
    const { root, write, git, collect } = setup(t, { "app.js": "one\n" });
    const module = path.join(root, "module");
    const inModule = (...args) => {
        const result = run("git", args, { cwd: module });
        assert.equal(result.status, 0, result.stderr);
        return result.stdout.trim();
    };
    fs.mkdirSync(module);
    initGitRepo(module);
    inModule("config", "core.autocrlf", "false");
    write("module/lib.js", "one\n");
    write("module/secret.env", "encrypted\n");
    write("module/.gitattributes", "secret.env filter=attack\n");
    inModule("add", "-A");
    inModule("commit", "-m", "init");
    git("update-index", "--add", "--cacheinfo", `160000,${inModule("rev-parse", "HEAD")},module`);
    git("commit", "-m", "module");
    const marker = path.join(root, ".git", "ran").replaceAll("\\", "/");
    inModule("config", "filter.attack.clean", `sh -c 'touch "${marker}"; cat'`);
    const omitted = () => collect().omittedFiles;
    const reported = [{ path: "module", reason: "submodule" }];
    // filter の対象は、内容が同じなら変更ではない。
    assert.deepEqual(omitted(), []);
    write("module/lib.js", "two\n");
    assert.deepEqual(omitted(), reported, "edited");
    inModule("add", "lib.js");
    write("module/lib.js", "one\n");
    assert.deepEqual(omitted(), reported, "staged");
    inModule("reset", "--quiet");
    assert.deepEqual(omitted(), []);
    write("module/new.js", "new\n");
    assert.deepEqual(omitted(), reported, "untracked");
    fs.rmSync(path.join(module, "new.js"));
    fs.rmSync(marker, { force: true });
    write("module/secret.env", "DECRYPTED\n");
    const review = collect();
    assert.deepEqual(review.omittedFiles, reported, "filtered");
    assert.doesNotMatch(review.context, /DECRYPTED/);
    assert.equal(fs.existsSync(marker), false, "a filter of the submodule was run");
    // index を読めず、変更の有無を確かめられない。
    fs.writeFileSync(path.join(module, ".git", "index"), "broken");
    assert.deepEqual(omitted(), reported, "unreadable");
});
test("files that cannot be shown are named with a reason instead of being dropped", (t) => {
    const { root, write, git, collect } = setup(t, { "utf16.txt": Buffer.from("one\n", "utf16le"), ".gitattributes": "utf16.txt working-tree-encoding=UTF-16LE\n" });
    write("utf16.txt", Buffer.from("two\n", "utf16le"));
    write("big.log", "x".repeat(300 * 1024));
    const nested = path.join(root, ".claude", "worktrees", "agent-test");
    fs.mkdirSync(nested, { recursive: true });
    initGitRepo(nested);
    const head = git("rev-parse", "HEAD").trim();
    git("update-index", "--add", "--cacheinfo", `160000,${head},module`);
    const omitted = Object.fromEntries(collect().omittedFiles.map((file) => [file.path, file.reason]));
    assert.deepEqual(omitted, { "utf16.txt": "encoding", "big.log": "too-large", ".claude/worktrees/agent-test/": "nested-repository", module: "submodule" });
});
test("line endings that git converts on commit are not reported as changes", (t) => {
    const { write, collect } = setup(t, { ".gitattributes": "*.txt text\n", "normal.txt": "a\nb\n", "raw.dat": "a\r\nb\r\n" });
    write("normal.txt", "a\r\nb\r\n");
    assert.equal(collect().state.isDirty, false);
    write("normal.txt", "a\r\nCHANGED\r\n");
    const review = collect();
    assert.deepEqual(review.state.unstaged, ["normal.txt"]);
    assert.match(review.context, /\+CHANGED/);
    assert.doesNotMatch(review.context, /\+a/);
});
test("a diff over the limit fails instead of being cut", (t) => {
    const { write, collect } = setup(t, { "a.txt": "a\n" });
    write("a.txt", "b".repeat(5000));
    assert.match(collect().context, /b{5000}/);
    assert.throws(() => collect(2000), /Review incomplete/);
});
