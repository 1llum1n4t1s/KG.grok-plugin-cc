import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { filterRefusal, findFilterTraces } from "../plugins/grok/scripts/lib/filter-traces.mjs";
import { openStore, setReviewGate } from "../plugins/grok/scripts/lib/state.mjs";
import { installFakeGrok } from "./fake-grok-fixture.mjs";
import { initGitRepo, makeTempDir, removeTempFixture, run } from "./helpers.mjs";
process.env.GROK_PLUGIN_LANGUAGE = "en";
const scripts = fileURLToPath(new URL("../plugins/grok/scripts", import.meta.url));
function makeRepository(root) {
    fs.mkdirSync(root, { recursive: true });
    initGitRepo(root);
    const write = (name, content) => {
        fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
        fs.writeFileSync(path.join(root, name), content);
    };
    const git = (...args) => {
        const result = run("git", args, { cwd: root });
        assert.equal(result.status, 0, result.stderr);
        return result.stdout.trim();
    };
    const commit = (message = "c") => { git("add", "-A"); git("commit", "-q", "--allow-empty", "-m", message); };
    write("app.js", "one\n");
    commit("init");
    return { root, write, git, commit };
}
function setup(t) {
    const directory = fs.realpathSync.native(makeTempDir("grok-traces-"));
    t.after(() => removeTempFixture(directory, { recursive: true, force: true }));
    return makeRepository(path.join(directory, "repo"));
}
const TRACES = {
    "an untracked .gitattributes": { found: /^\.gitattributes: filter=crypt$/, act: ({ write }) => write(".gitattributes", "*.key filter=crypt\n") },
    "a tracked .gitattributes in a folder": { found: /^sub\/\.gitattributes: filter=crypt$/, act: ({ write, commit }) => { write("sub/.gitattributes", "*.key filter=crypt\n"); commit(); } },
    "a .gitattributes only in the index": { found: /index: \.gitattributes: filter=crypt/, act: ({ root, write, git }) => { write(".gitattributes", "*.key filter=crypt\n"); git("add", ".gitattributes"); fs.rmSync(path.join(root, ".gitattributes")); } },
    "a macro attribute": { found: /filter=crypt/, act: ({ write }) => write(".gitattributes", "[attr]secret filter=crypt\n") },
    "info/attributes": { found: /^info\/attributes: filter=crypt$/, act: ({ write }) => write(".git/info/attributes", "\"a b\" text filter=crypt\n") },
    "core.attributesFile": { found: /filter=crypt$/, act: ({ root, git }) => { const file = path.join(root, "..", "shared-attributes"); fs.writeFileSync(file, "* filter=crypt\n"); git("config", "core.attributesFile", file.replaceAll("\\", "/")); } },
    "a past commit": { found: /^commit [0-9a-f]{12}: filter=crypt$/, act: ({ root, write, commit }) => { write(".gitattributes", "*.key filter=crypt\n"); commit(); fs.rmSync(path.join(root, ".gitattributes")); commit(); } },
    "another branch": { found: /^commit [0-9a-f]+: filter=crypt$/, act: ({ write, git, commit }) => { git("checkout", "-q", "-b", "other"); write(".gitattributes", "*.key filter=crypt\n"); commit(); git("checkout", "-q", "main"); } },
    "an older stash": { found: /^commit [0-9a-f]+: filter=crypt$/, act: ({ write, git }) => { write(".gitattributes", "*.key filter=crypt\n"); git("stash", "push", "-q", "--include-untracked"); write("app.js", "two\n"); git("stash", "push", "-q"); } },
    "a local filter program": { found: /^git config \(local\): filter\.crypt\.smudge$/, act: ({ git }) => git("config", "filter.crypt.smudge", "decrypt") },
    "an lfs filter that does not call git-lfs": { found: /filter\.lfs\.clean/, act: ({ git }) => git("config", "filter.lfs.clean", "decrypt %f") },
    "a git-crypt directory": { found: /^git-crypt directory/, act: ({ root }) => fs.mkdirSync(path.join(root, ".git", "git-crypt")) },
    "a submodule": {
        found: /^module\/ \.gitattributes: filter=crypt$/,
        act: ({ root, git }) => {
            const module = makeRepository(path.join(root, "module"));
            git("update-index", "--add", "--cacheinfo", `160000,${module.git("rev-parse", "HEAD")},module`);
            git("commit", "-q", "-m", "module");
            module.write(".gitattributes", "*.key filter=crypt\n");
        }
    },
    "an inner repository": { found: /^tools\/inner\/ git config \(local\): filter\.crypt\.clean$/, act: ({ root }) => makeRepository(path.join(root, "tools", "inner")).git("config", "filter.crypt.clean", "encrypt") },
    "a repository inside a tracked folder": {
        found: /^vendor\/ git config \(local\): filter\.crypt\.clean$/,
        act: ({ root, write, commit }) => {
            write("vendor/lib.js", "one\n");
            commit();
            makeRepository(path.join(root, "vendor")).git("config", "filter.crypt.clean", "encrypt");
        }
    },
    "a gitlink behind a junction": {
        found: /^module\/ git config \(local\): filter\.crypt\.clean$/,
        act: ({ root, git }) => {
            const module = makeRepository(path.join(root, "..", "elsewhere"));
            module.git("config", "filter.crypt.clean", "encrypt");
            git("update-index", "--add", "--cacheinfo", `160000,${module.git("rev-parse", "HEAD")},module`);
            git("commit", "-q", "-m", "module");
            fs.symlinkSync(module.root, path.join(root, "module"), "junction");
        }
    },
    "an ignored .gitattributes above a tracked file": { found: /^sub\/\.gitattributes: filter=crypt$/, act: ({ write, commit }) => { write("sub/deeper/a.js", "a\n"); commit(); write(".gitignore", ".gitattributes\n"); write("sub/.gitattributes", "*.key filter=crypt\n"); } },
    "a quoted pattern without a space": { found: /filter=crypt$/, act: ({ write }) => write(".gitattributes", "\"s.txt\"filter=crypt\n") },
    "an empty filter name": { found: /filter=$/, act: ({ write }) => write(".gitattributes", "*.key filter=\n") },
    "a line with a byte order mark and tabs": { found: /filter=crypt$/, act: ({ write }) => write(".gitattributes", "\uFEFF*.key\ttext\tfilter=crypt\r\n") },
    "a past .GitAttributes": { found: /^commit [0-9a-f]{12}: filter=crypt$/, act: ({ root, write, commit }) => { write(".GitAttributes", "*.key filter=crypt\n"); commit(); fs.rmSync(path.join(root, ".GitAttributes")); commit(); } },
    "a .GitAttributes only in the index": { found: /index: \.GitAttributes: filter=crypt/, act: ({ root, write, git }) => { write(".GitAttributes", "*.key filter=crypt\n"); git("add", ".GitAttributes"); fs.rmSync(path.join(root, ".GitAttributes")); } }
};
for (const [name, { found, act }] of Object.entries(TRACES)) {
    test(`a trace is found in ${name}`, (t) => {
        const repo = setup(t);
        act(repo);
        try {
            const traces = findFilterTraces(repo.root);
            assert.ok(traces.some((text) => found.test(text)), JSON.stringify(traces));
            assert.match(filterRefusal(repo.root), /Not reviewed: this repository shows signs[\s\S]*no option to override/);
        }
        finally {
            const link = path.join(repo.root, "module");
            if (fs.lstatSync(link, { throwIfNoEntry: false })?.isSymbolicLink())
                fs.unlinkSync(link);
        }
    });
}
test("Git LFS alone, an uninitialized submodule, and no filter at all are not traces", (t) => {
    const { root, write, git, commit } = setup(t);
    assert.equal(filterRefusal(root), null);
    write(".gitattributes", "*.bin filter=lfs diff=lfs merge=lfs -text\n# *.key filter=crypt\nfilter=name text\n");
    git("config", "filter.lfs.clean", "git-lfs clean -- %f");
    git("config", "filter.lfs.smudge", "git-lfs smudge --skip -- %f");
    git("config", "filter.lfs.process", "git-lfs filter-process");
    git("config", "filter.lfs.required", "true");
    commit();
    git("update-index", "--add", "--cacheinfo", `160000,${git("rev-parse", "HEAD")},absent`);
    fs.mkdirSync(path.join(root, "absent"));
    assert.deepEqual(findFilterTraces(root), []);
});
for (const format of ["off", "combined", "dense-combined"]) {
    test(`attributes added only by a merge are found with log.diffMerges=${format}`, (t) => {
        const { root, write, git, commit } = setup(t);
        git("checkout", "-q", "-b", "other");
        write("other.js", "two\n");
        commit();
        git("checkout", "-q", "main");
        git("merge", "-q", "--no-ff", "--no-commit", "other");
        write(".gitattributes", "*.key filter=crypt\n");
        commit("merge");
        fs.rmSync(path.join(root, ".gitattributes"));
        commit();
        git("config", "log.diffMerges", format);
        assert.match(findFilterTraces(root).join("\n"), /^commit [0-9a-f]{12}: filter=crypt$/m);
    });
}
test("ignored folders are not scanned", (t) => {
    const { root, write, commit } = setup(t);
    write(".gitignore", "node_modules/\n");
    commit();
    write("node_modules/package/.gitattributes", "*.key filter=crypt\n");
    makeRepository(path.join(root, "node_modules", "inner")).git("config", "filter.crypt.clean", "encrypt");
    const broken = path.join(root, "node_modules", "broken");
    fs.symlinkSync(path.join(root, "missing"), broken, "junction");
    try {
        assert.deepEqual(findFilterTraces(root), []);
    }
    finally {
        fs.unlinkSync(broken);
    }
});
for (const command of [
    "git lfs clean -- %f",
    "git lfs clean %f",
    "C:/x/git-lfs.exe clean -- %f",
    "\"C:/Program Files/Git LFS/git-lfs.exe\" clean -- %f"
]) {
    test(`the Git LFS command ${command} is not a trace`, (t) => {
        const { root, write, git } = setup(t);
        write(".gitattributes", "*.bin filter=lfs\n");
        git("config", "filter.lfs.clean", command);
        assert.equal(filterRefusal(root), null);
    });
}
for (const command of [
    "A=/git-lfs sh other.sh",
    "\"$(sh other.sh)/git-lfs\" clean",
    "\"`sh other.sh`/git-lfs\" clean",
    "git-lfs\nsh other.sh",
    "git-lfs\nclean"
]) {
    test(`the command ${JSON.stringify(command)} is a trace even under the name lfs`, (t) => {
        const { root, write } = setup(t);
        write(".gitattributes", "*.bin filter=lfs\n");
        fs.appendFileSync(path.join(root, ".git", "config"), `[filter "lfs"]\n\tclean = ${JSON.stringify(command)}\n`);
        assert.match(filterRefusal(root) ?? "", /lfs/);
    });
}
test("a missing diff.orderFile does not refuse a repository with attributes in its history", (t) => {
    const { root, write, git, commit } = setup(t);
    write(".gitattributes", "* text=auto\n");
    commit();
    git("config", "diff.orderFile", "missing/order.txt");
    assert.equal(filterRefusal(root), null);
});
test("a broken junction that is not ignored does not refuse the repository", (t) => {
    const { root } = setup(t);
    const broken = path.join(root, "broken");
    fs.symlinkSync(path.join(root, "missing"), broken, "junction");
    try {
        assert.equal(filterRefusal(root), null);
    }
    finally {
        fs.unlinkSync(broken);
    }
});
test("a repository that cannot be checked completely is refused", (t) => {
    const repo = setup(t);
    assert.match(filterRefusal(repo.root, 0), /could not confirm[\s\S]*time limit/);
    repo.write(".gitattributes", "*.txt text\n");
    repo.commit();
    const id = repo.git("rev-parse", "HEAD:.gitattributes");
    fs.rmSync(path.join(repo.root, ".git", "objects", id.slice(0, 2), id.slice(2)), { force: true });
    assert.match(filterRefusal(repo.root), /could not confirm/);
});
function gate(t) {
    const repo = setup(t);
    const fake = installFakeGrok({ replies: [{ text: "ALLOW: ok" }] });
    t.after(() => removeTempFixture(fake.binDir, { recursive: true, force: true }));
    const env = { ...fake.env, GROK_COMPANION_SESSION_ID: "host-1" };
    const spawn = (script, args, input) => run(process.execPath, ["--no-env-file", path.join(scripts, script), ...args], { cwd: repo.root, env: { ...env, CLAUDE_PLUGIN_DATA: env.GROK_COMPANION_PLUGIN_DATA }, input });
    return { repo, fake, env, spawn };
}
for (const command of ["review", "adversarial-review", "audit"]) {
    test(`${command} fails with the places and sends nothing`, { timeout: 45000 }, (t) => {
        const { repo, fake, spawn } = gate(t);
        repo.write(".gitattributes", "*.key filter=crypt\n");
        const result = spawn("grok-companion.mjs", [command]);
        assert.equal(result.status, 1, result.stdout);
        assert.match(result.stderr, /Not reviewed[\s\S]*\.gitattributes: filter=crypt/);
        assert.deepEqual(fake.readState()?.prompts ?? [], []);
    });
}
test("the stop-time review lets the stop through and says it did not run", { timeout: 45000 }, (t) => {
    const { repo, fake, env, spawn } = gate(t);
    setReviewGate(openStore(repo.root, env), true);
    repo.write(".gitattributes", "*.key filter=crypt\n");
    const result = spawn("stop-review-gate-hook.mjs", [], JSON.stringify({ cwd: repo.root, session_id: "host-1", last_assistant_message: "done" }));
    assert.equal(result.status, 0, result.stderr);
    const output = JSON.parse(result.stdout);
    assert.equal(output.decision, undefined);
    assert.match(output.systemMessage, /stop-time review was not run[\s\S]*filter=crypt/);
    const task = spawn("grok-companion.mjs", ["task", "--json", "--stop-gate", "check"]);
    assert.match(JSON.parse(task.stdout).refused, /Not reviewed/);
    assert.deepEqual(fake.readState()?.prompts ?? [], []);
});
