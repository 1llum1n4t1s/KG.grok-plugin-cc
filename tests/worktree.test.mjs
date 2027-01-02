import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { collectWorktreeReview, describeOmittedFiles } from "../plugins/grok/scripts/lib/worktree.mjs";
import { collectReviewContext, collectWorkingTreeSnapshot, resolveReviewTarget } from "../plugins/grok/scripts/lib/git.mjs";
import { initGitRepo, makeTempDir, overridePlatform, removeTempFixture, run } from "./helpers.mjs";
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
const settle = () => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1500);
test("submodule, rename, mode, binary, and line-ending changes keep their diff form", (t) => {
    const { root, write, git, collect } = setup(t, { ".gitattributes": "*.txt text eol=crlf\n", "old.js": "one\ntwo\nthree\n", "mode.sh": "x\n", "blob.bin": Buffer.from([0, 1, 2]), "win.txt": "a\nb\n", "auto.js": "a\nb\n" });
    const head = git("rev-parse", "HEAD").trim();
    git("update-index", "--add", "--cacheinfo", `160000,${head},module`);
    git("mv", "old.js", "new.js");
    git("update-index", "--chmod=+x", "mode.sh");
    fs.chmodSync(path.join(root, "mode.sh"), 0o755);
    write("blob.bin", Buffer.from([0, 9, 9]));
    git("add", "blob.bin");
    const staged = collect().context.split("## Unstaged Diff")[0];
    assert.equal(staged.split("\n\n").slice(1).join("\n\n").trim(), git("diff", "--cached", "--submodule=short").trim());
    git("commit", "-m", "changes");
    git("config", "core.autocrlf", "true");
    write("win.txt", "a\r\nb\r\n");
    write("auto.js", "a\r\nb\r\n");
    const review = collect();
    assert.deepEqual(review.state.unstaged.filter((file) => file !== "module"), []);
    assert.ok(root);
});
test("a branch diff looks the same as git's with binary, textconv, and line-ending attributes", (t) => {
    const { root, write, git } = setup(t, { ".gitattributes": "*.dat binary\n*.conv diff=shout\n*.txt text eol=crlf\n" });
    git("config", "diff.shout.textconv", "sed s/a/A/");
    git("checkout", "-b", "feature");
    write("a.dat", "text but binary\n");
    write("a.conv", "aaa\n");
    write("a.txt", "a\nb\n");
    git("add", "-A");
    git("commit", "-m", "files");
    const context = collectReviewContext(root, { mode: "branch", label: "branch", baseRef: "main", explicit: true }, { includeDiff: true });
    const expected = git("diff", "--binary", "--no-ext-diff", "--no-textconv", "--submodule=short", "main..HEAD");
    assert.ok(context.content.includes(expected), context.content);
    assert.match(expected, /GIT binary patch/);
    assert.match(expected, /\+aaa/);
});
test("files that git status reports as modified are never left out as unchanged", (t) => {
    const { root, write, git, collect } = setup(t, { ".gitattributes": "*.txt text eol=crlf\n", "quick.js": "one\n", "later.js": "one\n", "eol.txt": "one\n", "auto.js": "one\n", "touched.js": "one\n" });
    write("quick.js", "two\n");
    settle();
    git("config", "core.autocrlf", "true");
    write("later.js", "two\n");
    write("eol.txt", "two\r\n");
    write("auto.js", "two\r\n");
    fs.utimesSync(path.join(root, "touched.js"), new Date(), new Date());
    const modified = ["auto.js", "eol.txt", "later.js", "quick.js"];
    assert.deepEqual(git("status", "--porcelain").split("\n").filter(Boolean).map((line) => line.slice(3)), modified);
    const review = collect();
    assert.deepEqual([...review.state.unstaged].sort(), modified);
    assert.deepEqual(review.omittedFiles, []);
    if (process.platform === "win32")
        assert.deepEqual([...collectWorkingTreeSnapshot(root).state.unstaged].sort(), modified);
});
const OLD = new Date("1985-10-26T00:00:00Z");
function bothRoutes(root) {
    const routes = [collectWorktreeReview(root, LIMIT)];
    if (process.platform === "win32") {
        const snapshot = collectWorkingTreeSnapshot(root);
        const diffs = snapshot.buildDiffs();
        routes.push({ context: diffs.stagedDiff + diffs.unstagedDiff });
    }
    return routes;
}
test("edits that keep an old timestamp are shown when git reports them", (t) => {
    const { root, write, git } = setup(t, { "replaced.js": "one\n", "kept.js": "one\n" });
    for (const name of ["replaced.js", "kept.js"])
        fs.utimesSync(path.join(root, name), OLD, OLD);
    git("add", "--renormalize", ".");
    git("status");
    settle();
    write("next.tmp", "two\n");
    fs.renameSync(path.join(root, "next.tmp"), path.join(root, "replaced.js"));
    write("kept.js", "edited\n");
    for (const name of ["replaced.js", "kept.js"])
        fs.utimesSync(path.join(root, name), OLD, OLD);
    assert.match(git("diff-files", "--name-only"), /kept\.js\nreplaced\.js/);
    for (const review of bothRoutes(root)) {
        assert.match(review.context, /\+two/);
        assert.match(review.context, /\+edited/);
    }
});
test("a missing relative diff.orderFile does not stop any review", (t) => {
    const { root, write, git } = setup(t, { "app.js": "one\n" });
    git("checkout", "-q", "-b", "feature");
    write("app.js", "two\n");
    git("commit", "-q", "-am", "two");
    git("config", "diff.orderFile", "missing/order.txt");
    write("app.js", "three\n");
    for (const route of process.platform === "win32" ? ["git", "helper"] : ["git"]) {
        const restore = route === "git" ? overridePlatform("linux") : () => { };
        try {
            assert.match(collectReviewContext(root, { mode: "working-tree", label: "working tree diff", explicit: true }).content, /\+three/);
            assert.match(collectReviewContext(root, { mode: "branch", label: "branch", baseRef: "main", explicit: true }, { includeDiff: true }).content, /\+two/);
        }
        finally {
            restore();
        }
    }
});
test("the directory depth of a tree is not passed to a function as one argument per folder", (t) => {
    const names = Array.from({ length: 300 }, (_, at) => `d${at}/f.js`);
    const { root, write, git } = setup(t, { "app.js": "one\n" });
    for (const name of names)
        write(name, `${name}\n`);
    git("add", "-A");
    const original = Math.max;
    let widest = 0;
    t.mock.method(Math, "max", (...values) => {
        widest = original(widest, values.length);
        return values.reduce((a, b) => original(a, b), -Infinity);
    });
    collectWorktreeReview(root, LIMIT);
    assert.ok(widest < names.length, String(widest));
});
test("a branch comparison does not stop on an unresolved conflict in the index", (t) => {
    const { root, write, git } = setup(t, { "app.js": "one\n" });
    git("checkout", "-q", "-b", "feature");
    git("checkout", "-q", "-b", "other");
    write("app.js", "other\n");
    git("commit", "-q", "-am", "other");
    git("checkout", "-q", "feature");
    write("app.js", "mine\n");
    git("commit", "-q", "-am", "mine");
    assert.notEqual(run("git", ["merge", "other"], { cwd: root }).status, 0);
    assert.match(git("ls-files", "-u"), /app\.js/);
    for (const route of process.platform === "win32" ? ["git", "helper"] : ["git"]) {
        const restore = route === "git" ? overridePlatform("linux") : () => { };
        try {
            for (const options of [{ scope: "branch" }, { base: "main" }]) {
                const context = collectReviewContext(root, resolveReviewTarget(root, options), { includeDiff: true });
                assert.ok(context.changedFiles.includes("app.js"));
                assert.match(context.content, /\+mine/);
            }
        }
        finally {
            restore();
        }
    }
});
test("unchanged converted and large files stay listed in a repository without filters", (t) => {
    const { root, write, git } = setup(t, { ".gitattributes": "*.u16 working-tree-encoding=UTF-16LE-BOM\n" });
    git("checkout", "-q", "-b", "feature");
    git("config", "core.autocrlf", "true");
    write("wide.u16", Buffer.from("\ufeffwide\r\n", "utf16le"));
    write("large.bin", Buffer.alloc(33 * 1024 * 1024));
    write("large.txt", "line\r\n".repeat(6 * 1024 * 1024));
    write("crlf.txt", "line\r\n");
    git("add", "-A");
    git("commit", "-q", "-m", "files");
    settle();
    git("status");
    const context = collectReviewContext(root, resolveReviewTarget(root, { base: "main" }), { includeDiff: false });
    assert.deepEqual([...context.changedFiles].sort(), ["crlf.txt", "large.bin", "large.txt", "wide.u16"]);
});
