import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";
import test from "node:test";
import { collectReviewContext, collectWorkingTreeSnapshot, detectDefaultBranch, resolveReviewTarget } from "../plugins/grok/scripts/lib/git.mjs";
import { withoutRepositoryVariables } from "../plugins/grok/scripts/lib/git-env.mjs";
import { escapeFormatControls } from "../plugins/grok/scripts/lib/git-parse.mjs";
import { t as translate } from "../plugins/grok/scripts/lib/i18n.mjs";
import { classifyShellCommand } from "../plugins/grok/scripts/lib/shell-allowlist.mjs";
import { attrTreeIsSet, collectWorktreeReview } from "../plugins/grok/scripts/lib/worktree.mjs";
import { initGitRepo, makeTempDir, removeTempFixture, run } from "./helpers.mjs";
process.env.GROK_PLUGIN_LANGUAGE = "en";
const windowsOnly = { skip: process.platform !== "win32" };
function setup(t, files = { "app.js": "one\n" }) {
    const root = fs.realpathSync.native(makeTempDir("grok-git-hardening-"));
    t.after(() => removeTempFixture(root, { recursive: true, force: true }));
    initGitRepo(root);
    const write = (name, content) => {
        fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
        fs.writeFileSync(path.join(root, name), content);
    };
    const git = (...args) => {
        const result = run("git", args, { cwd: root, shell: false });
        assert.equal(result.status, 0, result.stderr);
        return result.stdout;
    };
    git("config", "core.autocrlf", "false");
    git("config", "core.filemode", "false");
    for (const [name, content] of Object.entries(files))
        write(name, content);
    git("add", "-A");
    git("commit", "-m", "init");
    return { root, write, git };
}
function withEnv(values, action) {
    const previous = Object.keys(values).map((name) => [name, process.env[name]]);
    Object.assign(process.env, values);
    try {
        return action();
    }
    finally {
        for (const [name, value] of previous) {
            if (value === undefined)
                delete process.env[name];
            else
                process.env[name] = value;
        }
    }
}
test("withoutRepositoryVariables removes repository variables and keeps configuration ones", () => {
    const kept = { PATH: "x", GIT_CONFIG_GLOBAL: "g", GIT_CONFIG_COUNT: "0", GIT_NO_REPLACE_OBJECTS: "1" };
    const source = { ...kept, GIT_DIR: "a", GIT_ATTR_SOURCE: "b", GIT_DIFF_OPTS: "c", GIT_CONFIG: "d", GIT_IMPLICIT_WORK_TREE: "0" };
    assert.deepEqual(withoutRepositoryVariables(source), kept);
    assert.equal(source.GIT_DIR, "a");
    assert.deepEqual(withoutRepositoryVariables({ git_dir: "a" }), process.platform === "win32" ? {} : { git_dir: "a" });
});
test("GIT_DIR of another repository does not leak into the review", (t) => {
    const own = setup(t, { "own.js": "one\n" });
    const other = setup(t, { "other-secret.js": "one\n" });
    const context = withEnv({ GIT_DIR: path.join(other.root, ".git") }, () => collectReviewContext(own.root, { mode: "repo" }));
    assert.match(context.content, /own\.js/);
    assert.doesNotMatch(context.content, /other-secret/);
});
test("GIT_ATTR_SOURCE does not lift the rejection of a content filter", windowsOnly, (t) => {
    const { root, write } = setup(t);
    write(".gitattributes", "app.js filter=attack\n");
    write("app.js", "two\n");
    withEnv({ GIT_ATTR_SOURCE: "HEAD" }, () => assert.throws(() => collectWorkingTreeSnapshot(root), /Review incomplete/));
});
test("GIT_DIFF_OPTS does not change the branch diff", (t) => {
    const { root, write, git } = setup(t, { "app.js": "CONTEXT_LINE\nold\n" });
    git("checkout", "-b", "feature");
    write("app.js", "CONTEXT_LINE\nnew\n");
    git("commit", "-am", "change");
    const context = withEnv({ GIT_DIFF_OPTS: "--unified=0" }, () => collectReviewContext(root, { mode: "branch", baseRef: "main" }));
    assert.match(context.content, /\n CONTEXT_LINE\n/);
});
test("GIT_GLOB_PATHSPECS does not break the line ending check", (t) => {
    const { root, write, git } = setup(t);
    git("config", "core.autocrlf", "true");
    write("app.js", "two\r\n");
    const review = withEnv({ GIT_GLOB_PATHSPECS: "1" }, () => collectWorktreeReview(root, 256 * 1024));
    assert.deepEqual(review.state.unstaged, ["app.js"]);
});
test("color settings do not put escape sequences into the context", (t) => {
    const { root, write, git } = setup(t);
    git("checkout", "-b", "feature");
    write("app.js", "two\n");
    git("commit", "-am", "change");
    git("config", "color.ui", "always");
    assert.doesNotMatch(collectReviewContext(root, { mode: "branch", baseRef: "main" }).content, /\x1b/);
    assert.doesNotMatch(collectReviewContext(root, { mode: "repo" }).content, /\x1b/);
});
for (const [name, ignore] of [
    ["diff.ignoreSubmodules=all", (repo) => repo.git("config", "diff.ignoreSubmodules", "all")],
    [".gitmodules ignore=all", () => { }]
]) {
    test(`a changed submodule is not silently passed with ${name}`, (t) => {
        const repo = setup(t, { "app.js": "one\n", ".gitmodules": `[submodule "child"]\n\tpath = child\n\turl = ./child\n${name.startsWith(".") ? "\tignore = all\n" : ""}` });
        const head = repo.git("rev-parse", "HEAD").trim();
        repo.git("update-index", "--add", "--cacheinfo", `160000,${head},child`);
        repo.git("commit", "-m", "add child");
        repo.git("checkout", "-b", "feature");
        repo.git("update-index", "--cacheinfo", `160000,${repo.git("rev-parse", "HEAD").trim()},child`);
        repo.write("app.js", "two\n");
        repo.git("add", "app.js");
        repo.git("commit", "-m", "move child");
        ignore(repo);
        assert.throws(() => collectReviewContext(repo.root, { mode: "branch", baseRef: "main" }), /submodule/);
    });
}
test("the remote default branch is returned as a ref that exists", (t) => {
    const { root, git } = setup(t);
    git("update-ref", "refs/remotes/origin/develop", "HEAD");
    git("symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/develop");
    assert.equal(detectDefaultBranch(root), "origin/develop");
    git("branch", "develop");
    assert.equal(detectDefaultBranch(root), "develop");
    git("branch", "-D", "develop");
    git("update-ref", "-d", "refs/remotes/origin/develop");
    assert.equal(detectDefaultBranch(root), "main");
});
test("--base is rejected with the working-tree scope and an unknown scope is rejected even with --base", (t) => {
    const { root } = setup(t);
    assert.throws(() => resolveReviewTarget(root, { scope: "working-tree", base: "main" }), { message: translate("err.base_scope") });
    assert.throws(() => resolveReviewTarget(root, { scope: "bogus", base: "main" }), /bogus/);
});
test("invisible format characters are escaped, including those outside the BMP", () => {
    assert.equal(escapeFormatControls("a\u180e\u2060\u206f\ufff9\ufffb\u{e0000}\u{e0041}\u{e007f}\u00ad\u{e0100}"), "a\\u180e\\u2060\\u206f\\ufff9\\ufffb\\u{e0000}\\u{e0041}\\u{e007f}\u00ad\u{e0100}");
});
test("the working tree context is escaped while file names stay raw", windowsOnly, (t) => {
    const { root, write } = setup(t);
    write("new\u2060.txt", "x\u{e0041}\n");
    const context = collectReviewContext(root, { mode: "working-tree" });
    assert.doesNotMatch(context.content, /\u2060|\u{e0041}/u);
    assert.match(context.content, /\\u\{e0041\}/);
    assert.deepEqual(context.changedFiles, ["new\u2060.txt"]);
    assert.throws(() => collectReviewContext(root, { mode: "working-tree" }, { maxInlineDiffBytes: context.diffBytes - 1 }), /Review incomplete/);
});
const FILTERED = "secret.txt filter=crypt\n";
const ATTR_TREE_ENV = { GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "attr.tree", GIT_CONFIG_VALUE_0: "HEAD" };
for (const source of ["config", "GIT_CONFIG_COUNT"]) {
    for (const side of ["worktree", "attr.tree"]) {
        test(`attr.tree from ${source} does not hide a filter named only on the ${side} side`, (t) => {
            const committed = { "secret.txt": "cipher\n", ...(side === "attr.tree" ? { ".gitattributes": FILTERED } : {}) };
            const { root, write, git } = setup(t, committed);
            if (side === "attr.tree")
                fs.rmSync(path.join(root, ".gitattributes"));
            else
                write(".gitattributes", FILTERED);
            write("secret.txt", "PLAINTEXT-SECRET\n");
            if (source === "config")
                git("config", "attr.tree", "HEAD");
            withEnv(source === "config" ? {} : ATTR_TREE_ENV, () => {
                const review = collectWorktreeReview(root, 1024 * 1024);
                assert.deepEqual(review.omittedFiles, [{ path: "secret.txt", reason: "content-filter" }]);
                assert.doesNotMatch(review.context, /PLAINTEXT-SECRET/);
                if (process.platform === "win32")
                    assert.throws(() => collectReviewContext(root, { mode: "working-tree" }), /Review incomplete/);
                else
                    assert.doesNotMatch(collectReviewContext(root, { mode: "working-tree" }).content, /PLAINTEXT-SECRET/);
            });
        });
    }
}
for (const side of ["worktree", "GIT_ATTR_SOURCE"]) {
    test(`GIT_ATTR_SOURCE does not hide a filter named only on the ${side} side`, (t) => {
        const committed = { "secret.txt": "cipher\n", ...(side === "worktree" ? {} : { ".gitattributes": FILTERED }) };
        const { root, write } = setup(t, committed);
        if (side === "worktree")
            write(".gitattributes", FILTERED);
        else
            fs.rmSync(path.join(root, ".gitattributes"));
        write("secret.txt", "PLAINTEXT-SECRET\n");
        withEnv({ GIT_ATTR_SOURCE: "HEAD" }, () => {
            const review = collectWorktreeReview(root, 1024 * 1024);
            assert.deepEqual(review.omittedFiles, [{ path: "secret.txt", reason: "content-filter" }]);
            assert.doesNotMatch(review.context, /PLAINTEXT-SECRET/);
            if (process.platform === "win32")
                assert.throws(() => collectWorkingTreeSnapshot(root), /Review incomplete/);
        });
        withEnv({ GIT_ATTR_SOURCE: "no-such-tree" }, () => {
            assert.throws(() => collectWorktreeReview(root, 1024 * 1024));
            if (process.platform === "win32")
                assert.throws(() => collectWorkingTreeSnapshot(root));
        });
    });
}
test("attr.tree lookup failures are not read as unset", () => {
    assert.equal(attrTreeIsSet({ status: 0 }), true);
    assert.equal(attrTreeIsSet({ status: 1 }), false);
    for (const result of [{ status: 128 }, { status: null, signal: "SIGTERM" }, { status: 0, signal: "SIGTERM" }, { status: null, error: new Error("spawn failed") }]) {
        assert.throws(() => attrTreeIsSet(result));
    }
});
test("a capped repository listing suggests commands that the read-only allowlist accepts", (t) => {
    const { root, git } = setup(t);
    const blob = git("rev-parse", "HEAD:app.js").trim();
    const records = Array.from({ length: 2005 }, (_, at) => `100644 ${blob}\tf${String(at).padStart(4, "0")}\n`).join("");
    assert.equal(run("git", ["update-index", "--index-info"], { cwd: root, shell: false, input: records }).status, 0);
    for (let at = 0; at < 2001; at += 1)
        fs.writeFileSync(path.join(root, `u${at}`), "");
    const { content } = collectReviewContext(root, { mode: "repo" });
    const commands = [...content.matchAll(/run `([^`]+)` for the full list/g)].map((match) => match[1]);
    assert.equal(commands.length, 2);
    for (const command of commands)
        assert.deepEqual(classifyShellCommand(command, root), { allowed: true, reason: null });
    assert.match(commands[1], /ls-files --others --exclude-standard$/);
});
test("branch listings are capped and say how to see the rest", (t) => {
    const { root, git } = setup(t);
    git("checkout", "-b", "feature");
    const blob = git("rev-parse", "HEAD:app.js").trim();
    const records = Array.from({ length: 2005 }, (_, at) => `100644 ${blob}\tf${String(at).padStart(4, "0")}\n`).join("");
    assert.equal(run("git", ["update-index", "--index-info"], { cwd: root, shell: false, input: records }).status, 0);
    git("commit", "-m", "many");
    const empty = Array.from({ length: 204 }, (_, at) => `commit refs/heads/feature\ncommitter t <t@example.com> ${1700000000 + at} +0000\ndata 5\nempty\n${at ? "" : "from refs/heads/feature^0\n"}`).join("");
    assert.equal(run("git", ["fast-import", "--quiet"], { cwd: root, shell: false, input: empty }).status, 0);
    const context = collectReviewContext(root, { mode: "branch", baseRef: "main" });
    assert.equal(context.fileCount, 2005);
    assert.equal(context.changedFiles.length, 2005);
    assert.match(context.content, /\(\+5 more files - run `git .*diff --no-ext-diff --no-textconv [a-f0-9.]+ --name-only`/);
    assert.match(context.content, /\(\+5 more commits\)/);
    const stat = context.content.split("## Diff Stat\n\n")[1].split("\n## ")[0];
    assert.ok(stat.split("\n").length < 220, "diff stat is capped");
    assert.match(stat, /2005 files changed/);
});
function lookup(cwd, pathValue) {
    const module = pathToFileURL(path.resolve(import.meta.dirname, "../plugins/grok/scripts/lib/git.mjs")).href;
    const env = { ...process.env };
    for (const name of Object.keys(env)) {
        if (/^(?:NoDefaultCurrentDirectoryInExePath)$/i.test(name) || (pathValue !== undefined && /^path$/i.test(name)))
            delete env[name];
    }
    if (pathValue !== undefined)
        env.PATH = pathValue;
    const result = run(process.execPath, ["--no-env-file", "--no-install", "-e",
        `const git = await import(${JSON.stringify(module)}); try { process.stdout.write("ok:" + git.ensureGitRepository(process.cwd())); } catch (error) { process.stdout.write(error.message); }`], { cwd, env, shell: false });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout;
}
test("git is started only from absolute PATH entries, never from the reviewed folder", windowsOnly, (t) => {
    const { root, write } = setup(t);
    const decoy = path.join(process.env.SystemRoot, "System32", "whoami.exe");
    fs.mkdirSync(path.join(root, "relative"));
    for (const target of ["git.exe", "relative/git.exe"])
        fs.copyFileSync(decoy, path.join(root, target));
    assert.match(lookup(root, undefined), /^ok:/);
    const real = run("where", ["git.exe"], { shell: false }).stdout.split(/\r?\n/)[0];
    assert.match(lookup(root, `.;relative;${path.dirname(real)}`), /^ok:/);
    assert.equal(lookup(root, ".;relative"), translate("err.git_not_installed"));
    write("scripts/git.cmd", "@echo off\r\necho SHOULD_NOT_RUN\r\n");
    assert.equal(lookup(root, path.join(root, "scripts")), translate("err.git_not_installed"));
});
const ATTRIBUTES = ["", "text", "text=auto", "-text", "-crlf", "crlf", "crlf=input", "eol=lf", "eol=crlf", "text=auto eol=crlf", "text eol=lf", "-text eol=crlf"];
const INDEXED = { lf: "a\nb\n", crlf: "a\r\nb\r\n" };
const WORKTREE = { lf: "a\nb\n", crlf: "a\r\nb\r\n", mixed: "a\r\nb\n", "no-eol": "a\r\nb", "lf-no-eol": "a\nb", "bare-cr": "a\rb\r\n", edited: "a\r\nc\r\n" };
for (const autocrlf of ["false", "true", "input"]) {
    test(`working tree comparison matches git add -u for every line ending attribute (autocrlf=${autocrlf})`, windowsOnly, (t) => {
        const cases = ATTRIBUTES.flatMap((attributes, at) => Object.entries(INDEXED).flatMap(([indexed, before]) => Object.entries(WORKTREE).map(([worktree, after]) => ({ name: `a${at}-${indexed}-${worktree}`, attributes, before, after }))));
        const repo = setup(t, Object.fromEntries(cases.map((item) => [item.name, item.before])));
        repo.write(".gitattributes", ATTRIBUTES.map((attributes, at) => attributes ? `a${at}-* ${attributes}\n` : "").join(""));
        repo.git("add", ".gitattributes");
        repo.git("commit", "-m", "attributes");
        repo.git("config", "core.autocrlf", autocrlf);
        for (const item of cases)
            repo.write(item.name, item.after);
        const actual = collectWorkingTreeSnapshot(repo.root).state.unstaged;
        repo.git("add", "-u");
        const expected = repo.git("diff", "--cached", "--name-only").split("\n").filter(Boolean);
        const same = new Set(cases.filter((item) => item.before === item.after).map((item) => item.name));
        assert.deepEqual(actual, expected.filter((name) => !same.has(name)).sort());
    });
}
test("a file and a folder that replaced each other are read as deletions", windowsOnly, (t) => {
    const { root, write } = setup(t, { "to-folder": "one\n", "to-file/inner/a.txt": "one\n" });
    fs.rmSync(path.join(root, "to-folder"));
    write("to-folder/b.txt", "two\n");
    fs.rmSync(path.join(root, "to-file", "inner", "a.txt"));
    fs.rmdirSync(path.join(root, "to-file", "inner"));
    fs.rmdirSync(path.join(root, "to-file"));
    write("to-file", "two\n");
    const { state } = collectWorkingTreeSnapshot(root);
    assert.deepEqual(state.unstaged, ["to-file/inner/a.txt", "to-folder"]);
    assert.deepEqual(state.untracked, ["to-file", "to-folder/b.txt"]);
});
test("a junction in place of a file or a folder still fails, even when broken", windowsOnly, (t) => {
    for (const name of ["app.js", "dir"]) {
        const { root } = setup(t, { "app.js": "one\n", "dir/a.txt": "one\n" });
        const target = fs.realpathSync.native(makeTempDir("grok-git-hardening-target-"));
        const link = path.join(root, name);
        t.after(() => { if (fs.lstatSync(link, { throwIfNoEntry: false })?.isSymbolicLink())
            fs.rmdirSync(link); removeTempFixture(target, { recursive: true, force: true }); });
        fs.rmSync(link, { recursive: true });
        fs.symlinkSync(target, link, "junction");
        assert.throws(() => collectWorkingTreeSnapshot(root), /Review incomplete/);
        fs.rmdirSync(target);
        assert.throws(() => collectWorkingTreeSnapshot(root), /Review incomplete/);
        fs.mkdirSync(target);
        fs.rmdirSync(link);
    }
});
test("renames that only change letter case are reviewed", windowsOnly, (t) => {
    const { root, git } = setup(t, { "file.txt": "one\n", "folder/a.txt": "one\n" });
    fs.renameSync(path.join(root, "file.txt"), path.join(root, "File.txt"));
    fs.renameSync(path.join(root, "folder"), path.join(root, "Folder"));
    assert.equal(collectWorkingTreeSnapshot(root).state.isDirty, false);
    git("mv", "-f", "file.txt", "FILE.txt");
    assert.deepEqual(collectWorkingTreeSnapshot(root).state.staged, ["FILE.txt", "file.txt"]);
});
