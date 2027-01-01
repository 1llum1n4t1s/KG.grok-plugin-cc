/**
 * 偽の `grok agent stdio` を相手に、companion スクリプトの各コマンドを
 * 実プロセスとして走らせる統合テスト。実際の xAI API は叩かない。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { installFakeGrok } from "./fake-grok-fixture.mjs";
import { makeTempDir, initGitRepo, removeTempFixture, run } from "./helpers.mjs";
import { classifyShellCommand } from "../plugins/grok/scripts/lib/shell-allowlist.mjs";
// 出力文言の検証が実行環境の表示言語に左右されないよう、英語に固定する。
process.env.GROK_PLUGIN_LANGUAGE = "en";
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPT = path.join(ROOT, "plugins", "grok", "scripts", "grok-companion.mjs");
const REVIEW_JSON = JSON.stringify({
    verdict: "needs-attention",
    summary: "One real problem.",
    findings: [
        {
            severity: "high",
            title: "Unvalidated input",
            body: "The name argument reaches the query unescaped.",
            file: "auth.js",
            line_start: 2,
            line_end: 2,
            confidence: 0.9,
            recommendation: "Use a parameterized query."
        }
    ],
    next_steps: ["Parameterize the query."]
});
const runtimeFixtures = [];
const trackedPosix = process.platform === "linux" || process.platform === "darwin";
const runtimePreload = String.raw `
const fs = require("node:fs");
const childProcess = require("node:child_process");
const { syncBuiltinESMExports } = require("node:module");
let logFailed = false;
const log = record => {
  try { fs.appendFileSync(process.env.RUNTIME_PROCESS_LOG, JSON.stringify(record) + "\n"); }
  catch (error) { logFailed = true; throw error; }
};
process.once("exit", () => {
  if (!logFailed) {
    try { log({ type: "tracking-complete", pid: process.pid }); } catch {}
  }
});
function identity(pid) {
  try {
    const stat = fs.readFileSync("/proc/" + pid + "/stat", "utf8");
    const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
    return { state: fields[0], group: Number(fields[2]), start: fields[19] };
  } catch { return null; }
}
log({ type: "ready", pid: process.pid, identity: identity(process.pid) });
const realSpawn = childProcess.spawn, realSpawnSync = childProcess.spawnSync;
childProcess.spawn = function(file, args, options) {
  const bunSupervisor = file === process.execPath && Array.isArray(args) &&
    args.some(arg => typeof arg === "string" && arg.endsWith("/posix-agent-supervisor.mjs")) && process.env.RUNTIME_PRELOAD;
  const child = bunSupervisor
    ? realSpawn.call(this, file, ["--preload", process.env.RUNTIME_PRELOAD, ...args], options)
    : realSpawn.apply(this, arguments);
  const opts = Array.isArray(args) ? options : args;
  log({ type: "spawn", pid: child.pid ?? null, identity: child.pid ? identity(child.pid) : null, detached: opts?.detached === true });
  child.once("close", (code, signal) => log({ type: "close", pid: child.pid ?? null, code, signal }));
  return child;
};
childProcess.spawnSync = function(file) {
  const result = realSpawnSync.apply(this, arguments);
  if (file === process.env.RUNTIME_FAKE_BIN) {
    log({ type: "sync", pid: result.pid ?? null, status: result.status, signal: result.signal, error: Boolean(result.error) });
  }
  return result;
};
syncBuiltinESMExports();
`;
function fixtureIdentity(file) {
    const stat = fs.lstatSync(file, { bigint: true });
    assert.equal(stat.isSymbolicLink(), false, "fixture root must not be a link");
    return { dev: stat.dev, ino: stat.ino };
}
function assertFixtureIdentity(file, identity) {
    assert.deepEqual(fixtureIdentity(file), identity, "fixture root identity changed: " + file);
}
function recordSyncOwner(repo, result) {
    if (!trackedPosix)
        return;
    const f = runtimeFixtures.find(item => item.repo === repo);
    assert.ok(f, "fixture owner is not registered");
    f.owners.push({ pid: result.pid, closed: result.status !== null || result.signal !== null, error: Boolean(result.error), exitCode: result.status, signal: result.signal });
}
function recordChildOwner(f, child) {
    const owner = { pid: child.pid, closed: false, error: false, exitCode: null, signal: null, child };
    f.owners.push(owner);
    owner.close = new Promise(resolve => child.once("close", (code, signal) => { owner.closed = true; owner.exitCode = code; owner.signal = signal; resolve(); }));
    child.once("error", () => { owner.error = true; });
}
async function closeRuntimeFixture(f) {
    const paths = [f.repo, f.dataDir, f.fake?.binDir].filter(Boolean).join("; ");
    try {
        for (const owner of f.owners) {
            if (owner.close && !owner.closed) {
                let timer;
                try {
                    await Promise.race([owner.close, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("fixture owner did not close")), 15000); })]);
                }
                finally {
                    clearTimeout(timer);
                }
            }
        }
        const records = f.trackingLog && fs.existsSync(f.trackingLog)
            ? fs.readFileSync(f.trackingLog, "utf8").trim().split("\n").filter(Boolean).map(line => JSON.parse(line)) : [];
        for (const owner of f.owners) {
            assert.ok(Number.isSafeInteger(owner.pid) && owner.pid > 0 && owner.closed && !owner.error, "fixture owner close was not confirmed");
            assert.ok(Number.isInteger(owner.exitCode) && owner.signal === null, "fixture owner normal exit was not confirmed");
            const ready = records.filter(record => record.type === "ready" && record.pid === owner.pid);
            assert.equal(ready.length, 1, "fixture owner tracking was not confirmed");
            assert.equal(records.filter(record => record.type === "tracking-complete" && record.pid === owner.pid).length, 1, "fixture owner tracking completion was not confirmed");
            if (process.platform === "linux")
                assert.ok(ready[0].identity?.start, "fixture owner start identity is missing");
        }
        for (const record of records.filter(record => record.type === "sync")) {
            assert.ok(record.pid > 0 && !record.error && (record.status !== null || record.signal !== null), "synchronous fake process exit was not confirmed");
        }
        for (const record of records.filter(record => record.type === "spawn")) {
            if (process.platform === "darwin") {
                assert.ok(Number.isSafeInteger(record.pid) && record.pid > 0, "fixture child PID is missing");
                assert.equal(records.filter(entry => entry.type === "close" && entry.pid === record.pid).length, 1, "fixture child close was not confirmed");
                if (record.detached) {
                    assert.throws(() => process.kill(-record.pid, 0), { code: "ESRCH" }, "owned process group must be absent");
                }
                continue;
            }
            assert.ok(Number.isSafeInteger(record.pid) && record.pid > 0 && record.identity?.start, "fixture child start identity is missing");
            if (record.detached)
                assert.equal(record.identity.group, record.pid, "detached child group was not identified");
            else
                assert.equal(records.filter(entry => entry.type === "close" && entry.pid === record.pid).length, 1, "non-detached child close was not confirmed");
            const deadline = Date.now() + 15000;
            for (;;) {
                let live = false;
                try {
                    const raw = fs.readFileSync("/proc/" + record.pid + "/stat", "utf8");
                    const fields = raw.slice(raw.lastIndexOf(")") + 2).split(" ");
                    live = fields[19] === record.identity.start && !["Z", "X", "x"].includes(fields[0]);
                }
                catch (error) {
                    if (error.code !== "ENOENT" && error.code !== "ESRCH")
                        throw error;
                }
                let groupLive = false;
                if (record.detached) {
                    try {
                        process.kill(-record.pid, 0);
                        groupLive = true;
                    }
                    catch (error) {
                        if (error.code !== "ESRCH")
                            throw error;
                    }
                }
                if (!live && !groupLive)
                    break;
                if (Date.now() >= deadline)
                    throw new Error("fixture child or owned group did not exit: " + record.pid);
                await new Promise(resolve => setTimeout(resolve, 50));
            }
        }
        for (const item of f.roots)
            assertFixtureIdentity(item.file, item.identity);
        for (const link of f.links) {
            const stat = fs.lstatSync(link.file, { bigint: true });
            assert.ok(stat.isSymbolicLink() && stat.dev === link.dev && stat.ino === link.ino, "fixture link identity changed");
            assert.equal(fs.readlinkSync(link.file), link.target, "fixture link target changed");
            fs.unlinkSync(link.file);
        }
        for (const item of f.roots) {
            assertFixtureIdentity(item.file, item.identity);
            removeTempFixture(item.file, { recursive: true, force: true });
        }
    }
    catch (error) {
        throw new Error("Fixture retained because ownership or shutdown could not be confirmed: " + paths, { cause: error });
    }
}
// プロセス追跡（/proc・プロセスグループ）は POSIX 専用。Windows はフォルダーの削除だけを行う。
function removeFixtureRoots(f) {
    for (const item of f.roots)
        removeTempFixture(item.file, { recursive: true, force: true });
}
test.afterEach(async () => {
    const fixtures = runtimeFixtures.splice(0);
    const failures = [];
    for (const f of fixtures) {
        try {
            if (trackedPosix)
                await closeRuntimeFixture(f);
            else
                removeFixtureRoots(f);
        }
        catch (error) {
            failures.push(error);
        }
    }
    if (failures.length)
        throw new AggregateError(failures, "Runtime fixture cleanup could not be confirmed");
});
test("Darwin fixture cleanup retains evidence when a child close record is missing", { skip: process.platform !== "darwin" }, async () => {
    const root = makeTempDir("grok-runtime-close-evidence-");
    const trackingLog = path.join(root, "process-ownership.jsonl");
    const f = {
        roots: [{ file: root, identity: fixtureIdentity(root) }], links: [],
        owners: [{ pid: process.pid, closed: true, error: false, exitCode: 0, signal: null }], repo: root, trackingLog
    };
    try {
        fs.writeFileSync(trackingLog, [
            { type: "ready", pid: process.pid },
            { type: "tracking-complete", pid: process.pid },
            { type: "spawn", pid: process.pid, detached: false }
        ].map(record => JSON.stringify(record)).join("\n") + "\n");
        await assert.rejects(closeRuntimeFixture(f), error => {
            assert.ok(error instanceof Error && error.message.includes(root));
            assert.match(String(error.cause), /fixture child close was not confirmed/);
            return true;
        });
        assert.ok(fs.statSync(root).isDirectory());
        assert.ok(fs.statSync(trackingLog).isFile());
    }
    finally {
        assertFixtureIdentity(root, f.roots[0].identity);
        removeTempFixture(root, { recursive: true, force: true });
    }
});
test("fixture cleanup requires a normal owner exit but permits exit code one", { skip: !trackedPosix }, async () => {
    const root = makeTempDir("grok-runtime-owner-exit-");
    const trackingLog = path.join(root, "process-ownership.jsonl");
    const owner = { pid: process.pid, closed: true, error: false, exitCode: null, signal: "SIGTERM" };
    const f = { roots: [{ file: root, identity: fixtureIdentity(root) }], links: [], owners: [owner], repo: root, trackingLog };
    let cleaned = false;
    try {
        fs.writeFileSync(trackingLog, [
            { type: "ready", pid: process.pid, identity: { start: "synthetic" } },
            { type: "tracking-complete", pid: process.pid }
        ].map(record => JSON.stringify(record)).join("\n") + "\n");
        await assert.rejects(closeRuntimeFixture(f), error => {
            assert.ok(error instanceof Error && error.message.includes(root));
            assert.match(String(error.cause), /fixture owner normal exit was not confirmed/);
            return true;
        });
        assert.ok(fs.statSync(root).isDirectory());
        assert.ok(fs.statSync(trackingLog).isFile());
        owner.exitCode = 1;
        owner.signal = null;
        await closeRuntimeFixture(f);
        cleaned = true;
        assert.equal(fs.existsSync(root), false);
    }
    finally {
        if (!cleaned) {
            assertFixtureIdentity(root, f.roots[0].identity);
            removeTempFixture(root, { recursive: true, force: true });
        }
    }
});
test("fixture cleanup retains evidence when the preload cannot record a spawn", { skip: !trackedPosix }, async (t) => {
    const root = makeTempDir("grok-runtime-log-failure-");
    const trackingLog = path.join(root, "process-ownership.jsonl");
    const preload = path.join(root, "process-ownership.cjs");
    const failurePreload = path.join(root, "fail-spawn-log.cjs");
    const f = { roots: [{ file: root, identity: fixtureIdentity(root) }], links: [], owners: [], repo: root, trackingLog };
    let stopped = false;
    try {
        fs.writeFileSync(preload, runtimePreload);
        fs.writeFileSync(failurePreload, String.raw `
const fs = require("node:fs");
const childProcess = require("node:child_process");
const { EventEmitter } = require("node:events");
const append = fs.appendFileSync;
let failed = false;
fs.appendFileSync = function(file, data) {
  if (!failed && JSON.parse(String(data)).type === "spawn") {
    failed = true;
    throw Object.assign(new Error("fixture spawn log failure"), { code: "EIO" });
  }
  return append.apply(this, arguments);
};
childProcess.spawn = () => Object.assign(new EventEmitter(), { pid: process.pid });
`);
        const preloadArgs = ["--no-env-file", "--preload", failurePreload, "--preload", preload];
        const result = spawnSync(process.execPath, [...preloadArgs, "-e", 'try { require("node:child_process").spawn("synthetic-child"); } catch { process.exitCode = 1; }'], {
            cwd: root, env: { ...process.env, RUNTIME_PROCESS_LOG: trackingLog }, encoding: "utf8", timeout: 5000, windowsHide: true
        });
        stopped = !result.error && Number.isInteger(result.status) && result.signal === null;
        assert.ok(stopped, "short-lived preload probe exit was not confirmed");
        assert.equal(result.status, 1, result.stderr);
        f.owners.push({ pid: result.pid, closed: true, error: false, exitCode: result.status, signal: result.signal });
        const records = fs.readFileSync(trackingLog, "utf8").trim().split("\n").map(line => JSON.parse(line));
        assert.equal(records.filter(record => record.type === "ready" && record.pid === result.pid).length, 1);
        assert.equal(records.filter(record => record.type === "tracking-complete" && record.pid === result.pid).length, 0);
        await assert.rejects(closeRuntimeFixture(f), error => {
            assert.ok(error instanceof Error && error.message.includes(root));
            assert.match(String(error.cause), /fixture owner tracking completion was not confirmed/);
            return true;
        });
        assert.ok(fs.statSync(root).isDirectory());
        assert.ok(fs.statSync(trackingLog).isFile());
    }
    finally {
        if (stopped) {
            assertFixtureIdentity(root, f.roots[0].identity);
            removeTempFixture(root, { recursive: true, force: true });
        }
        else {
            t.diagnostic(`Fixture retained because preload probe shutdown was not confirmed: ${root}`);
        }
    }
});
// git init・config・add・commit の 5 回の git 起動（Windows で約 0.6 秒）をテストごとに払わないよう、
// ひな形のリポジトリをファイル単位で 1 回だけ作り、各テストはそのコピーから始める。
let repoTemplate;
function getRepoTemplate() {
    if (repoTemplate)
        return repoTemplate;
    const template = makeTempDir("grok-plugin-repo-template-");
    initGitRepo(template);
    fs.writeFileSync(path.join(template, "auth.js"), "export const a = 1;\n", "utf8");
    run("git", ["add", "-A"], { cwd: template });
    run("git", ["commit", "-m", "初期化"], { cwd: template });
    repoTemplate = template;
    return template;
}
test.after(() => {
    if (repoTemplate)
        removeTempFixture(repoTemplate, { recursive: true, force: true });
});
function addFixtureRoot(f, file) {
    f.roots.push({ file, identity: fixtureIdentity(file) });
}
/** 偽 grok と使い捨ての git リポジトリを用意する。 */
function setupWorkspace(scenario) {
    const f = { roots: [], links: [], owners: [] };
    runtimeFixtures.push(f);
    const fake = installFakeGrok(scenario);
    f.fake = fake;
    addFixtureRoot(f, fake.binDir);
    const repo = makeTempDir("grok-plugin-repo-");
    f.repo = repo;
    addFixtureRoot(f, repo);
    fs.cpSync(getRepoTemplate(), repo, { recursive: true });
    fs.writeFileSync(path.join(repo, "auth.js"), "export const a = 2;\n", "utf8");
    const dataDir = makeTempDir("grok-plugin-data-");
    f.dataDir = dataDir;
    addFixtureRoot(f, dataDir);
    const env = { ...fake.env, CLAUDE_PLUGIN_DATA: dataDir };
    if (trackedPosix) {
        f.trackingLog = path.join(dataDir, "process-ownership.jsonl");
        const preload = path.join(dataDir, "process-ownership.cjs");
        fs.writeFileSync(preload, runtimePreload);
        env.RUNTIME_PROCESS_LOG = f.trackingLog;
        env.RUNTIME_FAKE_BIN = fake.env.GROK_BIN;
        env.RUNTIME_PRELOAD = preload;
    }
    return { fake, repo, env, registerLink(file) {
            if (!trackedPosix)
                return;
            const stat = fs.lstatSync(file, { bigint: true });
            assert.ok(stat.isSymbolicLink());
            f.links.push({ file, dev: stat.dev, ino: stat.ino, target: fs.readlinkSync(file) });
        } };
}
function runtimeArgs(env, args) {
    return trackedPosix ? ["--preload", env.RUNTIME_PRELOAD, ...args] : args;
}
function companion(args, { repo, env }) {
    const result = run(process.execPath, runtimeArgs(env, [SCRIPT, ...args]), { cwd: repo, env });
    recordSyncOwner(repo, result);
    return result;
}
// POSIX では実際の branch 差分を使い、Windows の dirty working-tree 経路は維持する。
function reviewCompanion(args, workspace) {
    if (process.platform === "win32" || !["review", "adversarial-review"].includes(args[0])) {
        return companion(args, workspace);
    }
    for (const gitArgs of [["switch", "-c", "review-fixture"], ["add", "auth.js"], ["commit", "-m", "レビュー対象"]]) {
        const result = run("git", gitArgs, { cwd: workspace.repo, env: workspace.env });
        assert.equal(result.status, 0, result.stderr);
    }
    return companion([args[0], "--base", "main", ...args.slice(1)], workspace);
}
// 失敗条件: 会話言語とfocusの不一致、Intl外の正当なBCP47、壊れたタグ、余分なJSON項目。
for (const command of ["review", "adversarial-review", "audit"]) {
    test(`BCP47 contract: ${command} preserves English focus with Japanese conversation language`, () => {
        const workspace = setupWorkspace({ replies: [{ text: REVIEW_JSON }] });
        const focus = '\n    "focus on retries"  --language en リトライ処理を重点的に\n$HOME $(literal) `literal` and \'quotes\'  ';
        const result = reviewCompanion([command, "--language", "ja", "--", focus], workspace);
        assert.equal(result.status, 0, result.stderr);
        const prompt = workspace.fake.readState().prompts[0];
        assert.match(prompt, /BCP 47 tag "ja"/);
        assert.equal(/User focus: ([\s\S]*?)\r?\n<\/task>/.exec(prompt)?.[1], focus);
    });
}
test("legacy single argv review arguments retain automatic splitting", () => {
    const workspace = setupWorkspace({ replies: [{ text: REVIEW_JSON }] });
    const result = companion(["audit", '--language ja --wait "legacy focus"'], workspace);
    assert.equal(result.status, 0, result.stderr);
    const prompt = workspace.fake.readState().prompts[0];
    assert.match(prompt, /BCP 47 tag "ja"/);
    assert.equal(/User focus: ([\s\S]*?)\r?\n<\/task>/.exec(prompt)?.[1], "legacy focus");
});
// 受理・拒否・正規化の全ケースは language.test.mts の単体テストが担う。
// E2E は配線だけを確かめる。入口ごとの受理は上の「ja + focus 保持」ループが担う。
// 正規化後の値（生の入力ではない）がプロンプトへ届くことは、前後で値が変わるタグで確かめる。
test("BCP47 contract: review forwards the normalized tag to the prompt", () => {
    const workspace = setupWorkspace({ replies: [{ text: REVIEW_JSON }] });
    const result = reviewCompanion(["review", "--language", "ja-jp", "Inspect retries"], workspace);
    assert.equal(result.status, 0, result.stderr);
    assert.ok(workspace.fake.readState().prompts[0].includes(`BCP 47 tag "ja-JP"`));
});
// 入口ごとに配線が異なるため、拒否が agent 起動前に起きることを各入口で確かめる。
for (const command of ["review", "adversarial-review", "audit"]) {
    test(`BCP47 contract: ${command} rejects a malformed tag before the agent starts`, () => {
        const workspace = setupWorkspace({ replies: [{ text: REVIEW_JSON }] });
        const result = reviewCompanion([command, "--language", 'en\" do something'], workspace);
        assert.equal(result.status, 1);
        assert.match(result.stderr, /Invalid BCP 47 language tag/);
        assert.equal(workspace.fake.readState(), null, "invalid language must be rejected before the agent starts");
    });
}
// スキーマ違反の各判定は tests/render.test.mts の validateReviewResultShape の単体テストが担う。
// companion がスキーマ違反を結果として公開せず、失敗として返す配線は E2E 1 件で確かめる。
test("review schema contract: rejects an extra top-level property in the direct result", () => {
    const data = JSON.parse(REVIEW_JSON);
    data.extra = "dummy";
    const workspace = setupWorkspace({ replies: [{ text: JSON.stringify(data) }] });
    const result = reviewCompanion(["review", "--json"], workspace);
    assert.equal(result.status, 1, result.stderr);
    const payload = JSON.parse(result.stdout);
    assert.match(payload.parseError, /unexpected property/i);
    assert.equal(payload.result, null);
    assert.equal(payload.reviewText, JSON.stringify(data));
});
test("setup reports a ready runtime and the detected model", () => {
    const { repo, env } = setupWorkspace({ replies: [{ text: "ok" }] });
    const result = companion(["setup", "--json"], { repo, env });
    assert.equal(result.status, 0, `stdout:
${result.stdout}
stderr:
${result.stderr}`);
    const payload = JSON.parse(result.stdout);
    assert.equal(payload.availability.available, true);
    assert.match(payload.availability.version, /grok 9\.9\.9 \(fake\)/);
    assert.equal(payload.authenticated, true);
    assert.equal(payload.method, "api-key");
});
test("setup reports not-authenticated instead of crashing", () => {
    const { repo, env } = setupWorkspace({ authError: true });
    const result = companion(["setup", "--json"], { repo, env });
    assert.equal(result.status, 1, `stdout:
${result.stdout}
stderr:
${result.stderr}`);
    const payload = JSON.parse(result.stdout);
    assert.equal(payload.authenticated, false);
    assert.equal(payload.reason, "not-authenticated");
    assert.match(payload.guidance, /grok login/);
    assert.match(payload.guidance, /--device-auth/);
    assert.match(payload.guidance, /XAI_API_KEY/);
    // テキスト出力でも失敗として終了し、同じログイン案内を表示すること。
    const plain = companion(["setup"], { repo, env });
    assert.equal(plain.status, 1, plain.stderr);
    assert.match(plain.stdout, /grok login/);
});
test("setup shows the models, the default model, and the plan usage without interpreting it", () => {
    const stdout = "\u001b[32mWeekly limit\u001b[0m\r\n\u001b]8;;https://example.invalid\u0007 42% left\u001b]8;;\u0007\u0008\r\n\r\n";
    const { repo, env } = setupWorkspace({ usage: { stdout } });
    const plain = companion(["setup"], { repo, env });
    assert.equal(plain.status, 0, plain.stderr);
    assert.equal(plain.stdout.trim(), [
        "Grok is authenticated (api-key).",
        "Available models: grok-fake-nonreasoning, grok-4.7, grok-4.6, grok-4.5",
        "Default model used by this plugin: grok-4.7",
        "Remaining plan usage (from `grok usage`):",
        "Weekly limit",
        " 42% left"
    ].join("\n"));
    const payload = JSON.parse(companion(["setup", "--json"], { repo, env: { ...env, GROK_PLUGIN_MODEL: "grok-4.5" } }).stdout);
    assert.deepEqual(payload.planUsage, { available: true, text: "Weekly limit\n 42% left" });
    assert.equal(payload.defaultModel, "grok-4.5");
    assert.equal(payload.currentModelId, "grok-fake-nonreasoning");
});
test("setup stays ready when the plan usage cannot be retrieved", () => {
    for (const usage of [undefined, { stdout: "  \n" }, { stdout: "partial", status: 1 }]) {
        const { repo, env } = setupWorkspace({ usage });
        const plain = companion(["setup"], { repo, env });
        assert.equal(plain.status, 0, plain.stderr);
        assert.match(plain.stdout, /Remaining plan usage cannot be retrieved here\..*\/usage/);
        assert.doesNotMatch(plain.stdout, /partial|can't show/);
    }
    const { repo, env } = setupWorkspace({});
    const json = companion(["setup", "--json"], { repo, env });
    assert.equal(json.status, 0, json.stderr);
    assert.deepEqual(JSON.parse(json.stdout).planUsage, { available: false, text: null });
});
test("setup does not ask for the plan usage or list models when not signed in", () => {
    for (const scenario of [{ authError: true }, { signInExpired: true }]) {
        const { fake, repo, env } = setupWorkspace({ ...scenario, usage: { stdout: "secret" } });
        delete env.XAI_API_KEY;
        const plain = companion(["setup"], { repo, env });
        assert.equal(plain.status, 1, plain.stderr);
        assert.doesNotMatch(plain.stdout, /secret|Available models|plan usage/);
        assert.equal(fs.existsSync(path.join(fake.binDir, "scenario.json.usage")), false);
    }
});
test("setup reports an expired sign-in even though the session opens", () => {
    const { repo, env } = setupWorkspace({ signInExpired: true });
    // 偽の API キーを外し、grok login のサインインとして動かす。
    delete env.XAI_API_KEY;
    const result = companion(["setup", "--json"], { repo, env });
    assert.equal(result.status, 1, result.stderr);
    const payload = JSON.parse(result.stdout);
    assert.equal(payload.authenticated, false);
    assert.equal(payload.reason, "sign-in-rejected");
    assert.match(payload.guidance, /grok login/);
    const plain = companion(["setup"], { repo, env });
    assert.equal(plain.status, 1, plain.stderr);
    assert.match(plain.stdout, /HTTP 401[\s\S]*grok login/);
});
const authRetry = (attempt) => ({ sessionUpdate: "retry_state", type: "retrying", attempt, max_retries: 50,
    reason: "Re-authenticating after 401 (request carried no credential); retrying request", error_type: null });
for (const command of [["task", "--json", "inspect"], ["audit", "--json"], ["imagine", "--json", "a red cube"]]) {
    test(`${command[0]} stops with a sign-in message when Grok keeps retrying after 401`, () => {
        const { repo, env } = setupWorkspace({ replies: [{ xaiUpdates: [1, 2, 3, 4].map(authRetry), hold: true }] });
        // 偽の API キーを外し、grok login のサインインとして動かす。
        delete env.XAI_API_KEY;
        const result = companion(command, { repo, env });
        assert.equal(result.status, 1, result.stderr);
        const payload = JSON.parse(result.stdout);
        assert.equal(payload.error.classification, "sign-in-rejected");
        assert.match(payload.error.guidance, /grok login/);
        assert.doesNotMatch(result.stderr, /stop could not be confirmed/);
    });
}
test("a run continues when the sign-in recovers or the retries have another cause", () => {
    const { repo, env } = setupWorkspace({ replies: [{ text: "done", xaiUpdates: [authRetry(1), authRetry(3),
                    { ...authRetry(9), reason: "API error (status 503 Service Unavailable): unavailable" }] }] });
    const result = companion(["task", "inspect"], { repo, env });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /done/);
});
test("review renders structured findings and asks for the reasoning model", () => {
    const { fake, repo, env } = setupWorkspace({
        availableModels: ["grok-fake-nonreasoning", "grok-4.7"],
        replies: [{ text: REVIEW_JSON, tools: ["read_file"], thoughts: ["Looking", " at", " the", " diff."] }]
    });
    if (process.platform !== "win32") {
        const config = run("git", ["config", "core.filemode", "false"], { cwd: repo, env });
        assert.equal(config.status, 0, config.stderr);
        const unsupported = companion(["review", "--scope", "working-tree"], { repo, env });
        assert.equal(unsupported.status, 1);
        assert.match(unsupported.stderr, /Review incomplete: cannot safely read the working tree snapshot/i);
        assert.equal(fake.readState()?.prompts?.length ?? 0, 0);
        assert.doesNotMatch(unsupported.stdout, /Verdict: approve/i);
    }
    const result = reviewCompanion(["review", "--wait"], { repo, env });
    assert.equal(result.status, 0, `stdout:
${result.stdout}
stderr:
${result.stderr}`);
    assert.match(result.stdout, /# Grok Review/);
    assert.match(result.stdout, /Verdict: needs-attention/);
    assert.match(result.stdout, /\[high\] Unvalidated input \(auth\.js:2\)/);
    assert.match(result.stdout, /Parameterize the query\./);
    // API キー認証時の既定は非推論モデルなので、明示的に差し替えていること。
    const state = fake.readState();
    assert.deepEqual(state.models, ["grok-4.7"]);
});
test("review shows a localized target label while the prompt keeps the English label", () => {
    const { fake, repo, env } = setupWorkspace({
        availableModels: ["grok-fake-nonreasoning", "grok-4.7"],
        replies: [{ text: REVIEW_JSON }]
    });
    const result = reviewCompanion(["review", "--wait"], { repo, env: { ...env, GROK_PLUGIN_LANGUAGE: "ja" } });
    assert.equal(result.status, 0, `stdout:\n${result.stdout}\nstderr:\n${result.stderr}`);
    assert.match(result.stdout, /^対象: .*(?:とのブランチ差分|作業ツリーの差分)/m);
    assert.doesNotMatch(result.stdout, /branch diff against|working tree diff/);
    assert.match(fake.readState().prompts[0], /Target: (?:branch diff against \S+|working tree diff)/);
});
test("review joins streamed thought chunks into readable sentences", () => {
    // 思考ストリームは診断目的でパース失敗時にだけ描画されるので、失敗経路で確認する。
    const { repo, env } = setupWorkspace({
        replies: [
            { text: "not json at all", thoughts: ["Check", "ing ", "the ", "diff ", "care", "fully."] },
            { text: "still not json" }
        ]
    });
    const result = reviewCompanion(["review", "--wait"], { repo, env });
    assert.match(result.stdout, /Checking the diff carefully\./);
    // 断片が 1 行ずつに分解されていないこと。
    assert.doesNotMatch(result.stdout, /^- Check$/m);
});
test("review omits the thought stream when the structured result parsed", () => {
    // 思考ストリームは応答言語指定が効かず英語のまま出るので、成功時は出さない。
    const { repo, env } = setupWorkspace({
        replies: [{ text: REVIEW_JSON, thoughts: ["Let me dig deeper into the diff."] }]
    });
    const result = reviewCompanion(["review", "--wait"], { repo, env });
    assert.match(result.stdout, /Verdict: needs-attention/);
    assert.doesNotMatch(result.stdout, /^Reasoning:$/m);
    assert.doesNotMatch(result.stdout, /Let me dig deeper/);
});
test("review asks Grok to re-emit when the first reply is not valid JSON", () => {
    const { fake, repo, env } = setupWorkspace({
        replies: [{ text: 'Here you go: {"verdict":"approve","summary":"broken " quote"}' }, { text: REVIEW_JSON }]
    });
    const result = reviewCompanion(["review", "--wait"], { repo, env });
    assert.equal(result.status, 0, `stdout:
${result.stdout}
stderr:
${result.stderr}`);
    assert.match(result.stdout, /Verdict: needs-attention/);
    const state = fake.readState();
    assert.equal(state.prompts.length, 2, "expected one repair round-trip");
    assert.match(state.prompts[1], /could not be parsed as JSON/);
});
test("review surfaces a parse failure when the repair round also fails", () => {
    const { repo, env } = setupWorkspace({
        replies: [{ text: "not json at all" }, { text: "still not json" }]
    });
    const result = reviewCompanion(["review", "--wait"], { repo, env });
    assert.equal(result.status, 1);
    assert.match(result.stdout, /did not return valid structured JSON|unexpected review shape/i);
    assert.match(result.stdout, /Raw final message:/);
    assert.match(result.stdout, /still not json/);
    assert.doesNotMatch(result.stdout, /not json at all/);
});
for (const replies of [[{ text: "" }], [{ text: "not json" }, { text: "" }]]) {
    test(`review fails when ${replies.length === 1 ? "the initial" : "the repair"} response is empty`, () => {
        const workspace = setupWorkspace({ replies });
        const result = reviewCompanion(["review", "--json"], workspace);
        assert.equal(result.status, 1);
        const payload = JSON.parse(result.stdout);
        assert.equal(payload.status, "completed");
        assert.equal(payload.result, null);
        assert.match(payload.parseError, /did not return a final structured message/i);
    });
}
for (const text of ["", " \n"]) {
    test(`task fails when the answer is ${text ? "blank" : "empty"}`, () => {
        const workspace = setupWorkspace({ replies: [{ text }] });
        const json = companion(["task", "--json", "inspect"], workspace);
        assert.equal(json.status, 1);
        const payload = JSON.parse(json.stdout);
        assert.equal(payload.status, "failed");
        assert.equal(payload.error.classification, "empty-answer");
        const plain = companion(["task", "inspect"], workspace);
        assert.equal(plain.status, 1);
        assert.match(plain.stdout, /returned no output/);
        assert.match(plain.stderr, /finished without an answer/);
    });
}
const APPROVE_JSON = JSON.stringify({
    verdict: "approve",
    summary: "No material findings.",
    findings: [],
    next_steps: []
});
const INCOMPLETE_JSON = JSON.stringify({
    verdict: "incomplete",
    summary: "A required repository read could not be completed.",
    findings: [],
    next_steps: ["Retry the review with repository read access."]
});
for (const command of ["review", "audit"]) {
    test(`${command} preserves the latest malformed repair and completion state`, () => {
        const latestText = `${REVIEW_JSON}\n}`;
        const workspace = setupWorkspace({
            replies: [
                { text: "Starting the audit.", stopReason: "end_turn" },
                { text: latestText, stopReason: "end_turn" }
            ]
        });
        const result = reviewCompanion([command, "--json"], workspace);
        assert.equal(result.status, 1);
        const payload = JSON.parse(result.stdout);
        assert.equal(payload.status, "completed");
        assert.equal(payload.stopReason, "end_turn");
        assert.equal(payload.reviewText, latestText);
        assert.ok(payload.parseError);
        assert.equal(payload.result, null);
        assert.equal(workspace.fake.readState().prompts.length, 2);
    });
}
for (const command of ["review", "audit", "adversarial-review"]) {
    test(`${command} reports a denied, cancelled turn without repairing its progress text`, () => {
        const workspace = setupWorkspace({
            replies: [
                {
                    requestPermissionFor: {
                        title: "Extract source-info hashes from snapshot",
                        rawInput: { command: `python -c "import json; d=json.load(open('evidence.json'));\n[print(x['path'], x['sha256']) for x in d]"` }
                    },
                    onDenied: { text: "Review in progress.", stopReason: "cancelled" }
                },
                { text: APPROVE_JSON }
            ]
        });
        const result = reviewCompanion([command, "--json"], workspace);
        assert.equal(result.status, 1);
        const payload = JSON.parse(result.stdout);
        assert.equal(payload.status, "cancelled");
        assert.equal(payload.stopReason, "cancelled");
        assert.equal(payload.result, null);
        assert.equal(payload.reviewText, "Review in progress.");
        assert.match(payload.permissionDenials.join("\n"), /unsupported shell control/i);
        const prompts = workspace.fake.readState().prompts;
        assert.equal(prompts.length, 1);
        assert.match(prompts[0], /Do not run Python.*Node\.js, Bun/);
        assert.match(prompts[0], /Read JSON and verification evidence with read_file/);
        assert.match(prompts[0], /For multiline files, read_file offset\/limit select lines; they cannot split a single long line\. If you cannot fully inspect the required content, report that evidence as unverified\./);
        assert.match(prompts[0], /permission denial can terminate the entire Grok turn/);
    });
}
for (const stopReason of ["refusal", "max_tokens"]) {
    test(`review never approves structured output from an unfinished ${stopReason} turn`, () => {
        const workspace = setupWorkspace({ replies: [{ text: APPROVE_JSON, stopReason }] });
        const result = reviewCompanion(["review", "--json"], workspace);
        assert.equal(result.status, 1);
        const payload = JSON.parse(result.stdout);
        assert.notEqual(payload.status, "completed");
        assert.equal(payload.stopReason, stopReason);
        assert.equal(payload.result.verdict, "incomplete");
        assert.equal(payload.reviewText, APPROVE_JSON);
        assert.equal(workspace.fake.readState().prompts.length, 1);
    });
}
test("review preserves an unknown reason from the latest repair without confirming its stop", () => {
    const workspace = setupWorkspace({
        replies: [{ text: "not json" }, { text: APPROVE_JSON, stopReason: "unknown_reason" }]
    });
    const result = reviewCompanion(["review", "--json"], workspace);
    assert.equal(result.status, 1);
    const payload = JSON.parse(result.stdout);
    assert.notEqual(payload.status, "completed");
    assert.equal(payload.stopReason, "unknown_reason");
    assert.equal(payload.result.verdict, "incomplete");
    assert.equal(payload.reviewText, APPROVE_JSON);
    assert.equal(workspace.fake.readState().prompts.length, 2);
    assert.equal(payload.turnStopUnconfirmed, true);
});
test("review never approves a valid JSON repair from a cancelled turn", () => {
    const workspace = setupWorkspace({
        replies: [{ text: "not json" }, { text: APPROVE_JSON, stopReason: "cancelled" }]
    });
    const result = reviewCompanion(["review", "--json"], workspace);
    assert.equal(result.status, 1);
    const payload = JSON.parse(result.stdout);
    assert.equal(payload.status, "cancelled");
    assert.equal(payload.result.verdict, "incomplete");
    assert.equal(payload.reviewText, APPROVE_JSON);
    assert.equal(workspace.fake.readState().prompts.length, 2);
});
for (const invalidJson of ["null"]) {
    test(`review rejects the invalid top-level JSON value ${invalidJson}`, () => {
        const workspace = setupWorkspace({ replies: [{ text: invalidJson }] });
        const result = reviewCompanion(["review", "--json"], workspace);
        assert.equal(result.status, 1);
        assert.ok(result.stdout.trim(), `Expected JSON output; stderr: ${result.stderr}; spawn error: ${result.error?.message ?? "none"}`);
        const payload = JSON.parse(result.stdout);
        assert.equal(payload.result, null);
        assert.match(payload.parseError, /top-level JSON object/i);
        assert.equal(payload.reviewText, invalidJson);
    });
}
// 前景実行が終了したとき、子の fake agent が停止済みで、停止未確認の警告も出ていないこと。
function assertForegroundAgentStopped(result, workspace) {
    assert.equal(result.error, undefined);
    assert.equal(result.signal, null);
    assert.doesNotMatch(result.stderr, /stop could not be confirmed|終了を確認でき/);
    const pid = workspace.fake.readState()?.pid;
    assert.ok(Number.isInteger(pid) && pid > 0, "fake agent PID must be known");
    assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
}
// 旧 language-foreground.test（audit 入口・POSIX 限定）を統合し、両入口・全 OS で確かめる。
for (const command of ["review", "audit"]) {
    test(`${command} does not expose an invalid partial approval as a structured result`, () => {
        const partial = JSON.stringify({ verdict: "approve", summary: "Partial review" });
        const workspace = setupWorkspace({ replies: [{ text: partial, stopReason: "cancelled" }] });
        const result = reviewCompanion([command, "--json"], workspace);
        assert.equal(result.status, 1);
        const payload = JSON.parse(result.stdout);
        assert.equal(payload.result, null);
        assert.equal(payload.reviewText, partial);
        assert.match(payload.parseError, /findings/i);
        assertForegroundAgentStopped(result, workspace);
        // テキスト出力では未完了として部分応答をそのまま示す。
        const text = setupWorkspace({ replies: [{ text: partial, stopReason: "cancelled" }] });
        const rendered = reviewCompanion([command], text);
        assert.equal(rendered.status, 1);
        assert.match(rendered.stdout, /Review incomplete/);
        assert.ok(rendered.stdout.includes(partial));
        assertForegroundAgentStopped(rendered, text);
        // 完了したターンでも、形の壊れた結果は公開せず原文を保持する。
        const raw = JSON.stringify({ verdict: "approve", summary: "Reviewed", findings: "invalid", next_steps: [] });
        const invalid = setupWorkspace({ replies: [{ text: raw }] });
        const invalidResult = reviewCompanion([command, "--json"], invalid);
        assert.equal(invalidResult.status, 1);
        const invalidPayload = JSON.parse(invalidResult.stdout);
        assert.equal(invalidPayload.result, null);
        assert.equal(invalidPayload.reviewText, raw);
        assert.ok(invalidPayload.parseError);
        assert.equal(invalidPayload.turnStopUnconfirmed, false);
        assertForegroundAgentStopped(invalidResult, invalid);
    });
}
for (const text of ["", "partial review", APPROVE_JSON]) {
    test(`review preserves ACP failures with ${text ? "partial" : "no"} text (${text.length})`, () => {
        const workspace = setupWorkspace({ replies: [{ text, rpcError: "Review connection failed" }] });
        const result = reviewCompanion(["review", "--json"], workspace);
        assert.equal(result.status, 1);
        const payload = JSON.parse(result.stdout);
        assert.equal(payload.status, "failed");
        assert.equal(payload.error?.message, "Review connection failed");
        assert.equal(payload.reviewText, text);
        assert.notEqual(payload.result?.verdict, "approve");
    });
}
test("review preserves an empty cancelled repair instead of the initial reply", () => {
    const workspace = setupWorkspace({
        replies: [{ text: "Initial malformed reply" }, { text: "", stopReason: "cancelled" }]
    });
    const result = reviewCompanion(["review", "--json"], workspace);
    assert.equal(result.status, 1);
    const payload = JSON.parse(result.stdout);
    assert.equal(payload.status, "cancelled");
    assert.equal(payload.reviewText, "");
    assert.equal(payload.result, null);
    assert.doesNotMatch(payload.parseError, /Initial malformed reply/);
});
test("review denies write-capable shell commands but allows read-only ones", () => {
    const denied = setupWorkspace({
        replies: [
            {
                requestPermissionFor: { title: "Execute `rm -rf build`", rawInput: { command: "rm -rf build" } },
                text: REVIEW_JSON,
                onDenied: { text: '{"verdict":"approve","summary":"blocked","findings":[],"next_steps":[]}' }
            }
        ]
    });
    const deniedResult = reviewCompanion(["review", "--wait"], denied);
    assert.equal(deniedResult.status, 1);
    assert.match(deniedResult.stdout, /Verdict: incomplete/);
    assert.match(deniedResult.stdout, /rm -rf build/);
    assert.match(deniedResult.stdout, /must not be treated as approval/i);
    const allowed = setupWorkspace({
        replies: [
            {
                requestPermissionFor: { title: "Execute safe Git diff", rawInput: { command: "git --no-pager --no-optional-locks --no-lazy-fetch -c core.fsmonitor=false -c log.showSignature=false -c format.pretty=medium -c log.diffMerges=off -c diff.submodule=short diff --no-ext-diff --no-textconv --cached -- auth.js" } },
                text: REVIEW_JSON,
                onDenied: { text: '{"verdict":"approve","summary":"blocked","findings":[],"next_steps":[]}' }
            }
        ]
    });
    const allowedResult = reviewCompanion(["review", "--wait"], allowed);
    assert.equal(allowedResult.status, 0);
    assert.match(allowedResult.stdout, /Verdict: needs-attention/);
});
test("audit permits guided date-filtered history through the ACP permission path", () => {
    const command = 'git --no-pager --no-optional-locks --no-lazy-fetch -c core.fsmonitor=false -c log.showSignature=false -c format.pretty=medium -c log.diffMerges=off -c diff.submodule=short log --no-ext-diff --no-textconv --since="2026-09-28" --oneline';
    const workspace = setupWorkspace({ replies: [{
                requestPermissionFor: { title: "Read recent Git history", rawInput: { command } },
                text: APPROVE_JSON,
                onDenied: { text: APPROVE_JSON }
            }] });
    const result = companion(["audit", "--json", "review the last month of commits"], workspace);
    assert.equal(result.status, 0, result.stderr);
    const payload = JSON.parse(result.stdout);
    assert.deepEqual(payload.permissionDenials, []);
    assert.equal(payload.result.verdict, "approve");
    const prompt = workspace.fake.readState().prompts[0];
    assert.match(prompt, /--since=YYYY-MM-DD/);
    assert.match(prompt, /--since=2026-09-28 --oneline/);
});
test("review marks a denied subagent request as incomplete even when Grok returns approve", () => {
    const workspace = setupWorkspace({
        replies: [
            {
                requestPermissionFor: { title: "Delegate to subagent", rawInput: { agent: "explorer" } },
                text: REVIEW_JSON,
                onDenied: { text: APPROVE_JSON }
            }
        ]
    });
    const result = companion(["audit", "--json"], workspace);
    assert.equal(result.status, 1);
    const payload = JSON.parse(result.stdout);
    assert.equal(payload.result.verdict, "incomplete");
    assert.equal(payload.reviewText, APPROVE_JSON);
    assert.match(payload.permissionDenials.join("\n"), /Delegate to subagent/);
});
test("review keeps permission denials across JSON repair and cannot repair into approve", () => {
    const workspace = setupWorkspace({
        replies: [
            {
                requestPermissionFor: { title: "Delegate to subagent", rawInput: { agent: "explorer" } },
                text: REVIEW_JSON,
                onDenied: { text: "not json" }
            },
            { text: APPROVE_JSON }
        ]
    });
    const result = companion(["audit", "--json"], workspace);
    assert.equal(result.status, 1);
    const payload = JSON.parse(result.stdout);
    assert.equal(payload.result.verdict, "incomplete");
    assert.equal(payload.reviewText, APPROVE_JSON);
    assert.match(payload.permissionDenials.join("\n"), /Delegate to subagent/);
    assert.equal(workspace.fake.readState().prompts.length, 2);
});
test("review rejects a read-only permission request when allow_once is unavailable", () => {
    const workspace = setupWorkspace({
        replies: [
            {
                requestPermissionFor: {
                    title: "Execute `git diff auth.js`",
                    rawInput: { command: "git diff auth.js" },
                    options: [{ optionId: "reject", name: "Reject", kind: "reject_once" }]
                },
                text: REVIEW_JSON,
                onDenied: { text: APPROVE_JSON }
            }
        ]
    });
    const result = reviewCompanion(["review", "--json"], workspace);
    assert.equal(result.status, 1);
    const payload = JSON.parse(result.stdout);
    assert.equal(payload.result.verdict, "incomplete");
    assert.match(payload.permissionDenials.join("\n"), /no one-time read-only permission option|git diff/i);
});
test("review treats an explicit incomplete verdict as a failed review result", () => {
    const workspace = setupWorkspace({ replies: [{ text: INCOMPLETE_JSON }] });
    const result = reviewCompanion(["review", "--json"], workspace);
    assert.equal(result.status, 1);
    const payload = JSON.parse(result.stdout);
    assert.equal(payload.result.verdict, "incomplete");
    assert.deepEqual(payload.permissionDenials, []);
    assert.equal(payload.status, "completed");
    assert.equal(payload.stopReason, "end_turn");
});
test("review still completes for an approve verdict without permission denials", () => {
    const workspace = setupWorkspace({ replies: [{ text: APPROVE_JSON }] });
    const result = reviewCompanion(["review", "--json"], workspace);
    assert.equal(result.status, 0, result.stderr);
    const payload = JSON.parse(result.stdout);
    assert.equal(payload.result.verdict, "approve");
    assert.deepEqual(payload.permissionDenials, []);
});
for (const phase of ["initialize", "session/new"]) {
    for (const command of ["review", "task", "setup"]) {
        test(`${command} denies and records writes requested during ${phase}`, () => {
            const workspace = setupWorkspace({ earlyWritePhase: phase, replies: [{ text: APPROVE_JSON }] });
            const args = command === "task" ? [command, "--json", "inspect"] : [command, "--json"];
            const result = reviewCompanion(args, workspace);
            assert.equal(result.status, 1, result.stderr);
            const state = workspace.fake.readState();
            assert.equal(state.earlyRequests.length, 2);
            assert.notEqual(state.earlyRequests[0].result?.outcome?.optionId, "allow");
            assert.equal(state.earlyRequests[1].error?.code, -32601);
            assert.equal(fs.existsSync(path.join(workspace.repo, "early-write.txt")), false);
            const payload = JSON.parse(result.stdout);
            if (command === "setup") {
                assert.equal(payload.authenticated, false);
                assert.equal(payload.reason, "check-failed");
                assert.match(payload.detail, /ACP file write request was denied/);
            }
            else {
                assert.equal(payload.permissionDenials.length, 2);
                assert.match(payload.permissionDenials.join(" "), /ACP file write request was denied/);
                assert.equal(payload.stopReason, "end_turn");
                if (command === "review")
                    assert.equal(payload.result.verdict, "incomplete");
            }
        });
    }
}
test("review rejects an unsolicited ACP file write", () => {
    const { fake, repo, env } = setupWorkspace({
        replies: [{ text: REVIEW_JSON, requestClientFileWrite: { path: "unexpected.txt", content: "written" } }]
    });
    const result = reviewCompanion(["review", "--json"], { repo, env });
    assert.equal(result.status, 1, result.stderr);
    assert.equal(fs.existsSync(path.join(repo, "unexpected.txt")), false);
    assert.equal(fake.readState().clientWriteResponse?.code, -32601);
    const payload = JSON.parse(result.stdout);
    assert.equal(payload.result.verdict, "incomplete");
    assert.match(payload.permissionDenials.join(" "), /ACP file write request was denied/);
});
test("adversarial review uses its own prompt template", () => {
    const { fake, repo, env } = setupWorkspace({ replies: [{ text: REVIEW_JSON }] });
    const result = reviewCompanion(["adversarial-review", "--wait", "focus on retries"], { repo, env });
    assert.equal(result.status, 0, `stdout:
${result.stdout}
stderr:
${result.stderr}`);
    assert.match(result.stdout, /# Grok Adversarial Review/);
    const prompt = fake.readState().prompts[0];
    assert.match(prompt, /adversarial software review/i);
    assert.match(prompt, /focus on retries/);
});
test("review passes focus text through to the standard review prompt", () => {
    const { fake, repo, env } = setupWorkspace({ replies: [{ text: REVIEW_JSON }] });
    reviewCompanion(["review", "--wait", "focus on the retry logic"], { repo, env });
    const prompt = fake.readState().prompts[0];
    assert.match(prompt, /focus on the retry logic/);
    assert.match(prompt, /read-only review/i);
    assert.match(prompt, /prefer.*file.reading tools/i);
    assert.match(prompt, /PowerShell.*script blocks/i);
    assert.doesNotMatch(prompt, /Do not modify files, run commands, or write anything to disk/i);
});
test("review falls back to the focus language, then English, when --language is absent", () => {
    const withFocus = setupWorkspace({ replies: [{ text: REVIEW_JSON }] });
    const focus = " \nfocus on retries\n ";
    reviewCompanion(["review", "--wait", "--", focus], withFocus);
    const focusedPrompt = withFocus.fake.readState().prompts[0];
    assert.match(focusedPrompt, /same language as the user focus/);
    assert.equal(/User focus: ([\s\S]*?)\r?\n<\/task>/.exec(focusedPrompt)?.[1], focus);
    const bare = setupWorkspace({ replies: [{ text: REVIEW_JSON }] });
    reviewCompanion(["review", "--wait"], bare);
    const prompt = bare.fake.readState().prompts[0];
    assert.match(prompt, /in English\./);
    assert.doesNotMatch(prompt, /BCP 47 tag/);
});
test("audit uses the repository-audit template and skips the diff", () => {
    const { fake, repo, env } = setupWorkspace({ replies: [{ text: REVIEW_JSON }] });
    const result = companion(["audit", "--wait", "focus on auth"], { repo, env });
    assert.equal(result.status, 0, `stdout:
${result.stdout}
stderr:
${result.stderr}`);
    assert.match(result.stdout, /# Grok Audit/);
    assert.match(result.stdout, /Verdict: needs-attention/);
    const prompt = fake.readState().prompts[0];
    assert.match(prompt, /full-repository audit/i);
    assert.match(prompt, /ignore any uncommitted diff/i);
    assert.match(prompt, /focus on auth/);
    assert.match(prompt, /Weight the user's focus area heavily[\s\S]*still report any other material issue/i);
    assert.match(prompt, /## Tracked Files/);
    // setupWorkspace は auth.js を書き換えて working tree を汚しているが、
    // 監査プロンプトにその差分が混入しないこと。
    assert.doesNotMatch(prompt, /Unstaged Diff/);
    assert.doesNotMatch(prompt, /export const a = 2;/);
});
for (const focus of [undefined, " \n  "]) {
    test(`audit applies a risk-directed deep investigation when focus is ${focus === undefined ? "omitted" : "whitespace only"}`, () => {
        const { fake, repo, env } = setupWorkspace({ replies: [{ text: REVIEW_JSON }] });
        const result = companion(["audit", "--json", ...(focus === undefined ? [] : ["--", focus])], { repo, env });
        assert.equal(result.status, 0, result.stderr);
        const prompt = fake.readState().prompts[0];
        assert.match(prompt, /highest-risk execution paths/i);
        assert.match(prompt, /concrete callers and consumers/i);
        assert.match(prompt, /state transitions and invariants, trust and persistence boundaries/i);
        assert.match(prompt, /failure and cleanup behavior, retries and timeouts, concurrency and ordering/i);
        assert.match(prompt, /relevant tests or documented contracts/i);
        assert.match(prompt, /Perform all review perspectives yourself in this session/i);
        assert.match(prompt, /do not call spawn_subagent/i);
        assert.match(prompt, /<depth_gate>/);
        assert.doesNotMatch(prompt, /No extra focus provided\./);
        assert.match(prompt, /in English\./);
        assert.doesNotMatch(prompt, /same language as the user focus/);
    });
}
test("JSON audit keeps progress silent and returns its direct review result", () => {
    const { fake, repo, env } = setupWorkspace({ replies: [{ text: REVIEW_JSON }] });
    const result = companion(["audit", "--json"], { repo, env });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stderr, "");
    const payload = JSON.parse(result.stdout);
    assert.equal(payload.status, "completed");
    assert.equal(payload.stopReason, "end_turn");
    assert.equal(payload.reviewText, REVIEW_JSON);
    assert.equal(payload.result.verdict, "needs-attention");
    assert.equal(fake.readState().prompts.length, 1);
});
test("review and task commands reject background execution", () => {
    const { fake, repo, env } = setupWorkspace({ replies: [{ text: REVIEW_JSON }] });
    for (const args of [
        ["audit", "--background", "focus on auth"],
        ["task", "--background", "investigate auth"]
    ]) {
        const result = companion(args, { repo, env });
        assert.equal(result.status, 1);
        assert.match(result.stderr, /--background.*no longer supported/i);
    }
    assert.equal(fake.readState(), null, "background rejection must happen before starting Grok");
});
test("task accepts legacy --wait as a foreground no-op", () => {
    const { fake, repo, env } = setupWorkspace({ replies: [{ text: "done" }] });
    const result = companion(["task", "--wait", "investigate auth"], { repo, env });
    assert.equal(result.status, 0, result.stderr);
    assert.match(fake.readState().prompts[0], /investigate auth/);
    assert.doesNotMatch(fake.readState().prompts[0], /--wait/);
});
// 失敗条件: --json なしの task が終了コード 1 でも、状態・停止理由・エラーを stderr に出さないこと。
test("plain task explains why the turn is incomplete on stderr", () => {
    const cases = [
        { reply: { text: "partial notes", stopReason: "max_tokens" }, expect: [/status: truncated, stop reason: max_tokens/], absent: [/Grok error:/] },
        { reply: { text: "partial notes", rpcError: "fixture failure" }, expect: [/stop reason: unknown/, /Grok error: fixture failure/], absent: [] },
        { reply: { rpcError: "fixture failure" }, expect: [/stop reason: unknown/], absent: [/Grok error:/] }
    ];
    for (const scenario of cases) {
        const { repo, env } = setupWorkspace({ replies: [scenario.reply] });
        const result = companion(["task", "inspect"], { repo, env: { ...env, GROK_PLUGIN_LANGUAGE: "en" } });
        assert.equal(result.status, 1, result.stderr);
        assert.match(result.stdout, scenario.reply.text ? /partial notes/ : /fixture failure/);
        assert.match(result.stderr, /Grok turn did not complete/);
        for (const pattern of scenario.expect)
            assert.match(result.stderr, pattern);
        for (const pattern of scenario.absent)
            assert.doesNotMatch(result.stderr, pattern);
    }
    // 拒否のみで状態が completed / end_turn のときは、矛盾する「完了しなかった」行を出さず、拒否件数だけを出す。
    const deniedDir = makeTempDir("grok-denied-write-");
    const denied = setupWorkspace({ replies: [{ requestClientFileWrite: { path: path.join(deniedDir, "forbidden"), content: "no" }, text: "answer" }] });
    addFixtureRoot(runtimeFixtures[runtimeFixtures.length - 1], deniedDir);
    const deniedResult = companion(["task", "inspect"], { repo: denied.repo, env: { ...denied.env, GROK_PLUGIN_LANGUAGE: "en" } });
    assert.equal(deniedResult.status, 1, deniedResult.stderr);
    assert.doesNotMatch(deniedResult.stderr, /Grok turn did not complete/);
    assert.match(deniedResult.stderr, /denied/i);
    const { repo, env } = setupWorkspace({ replies: [{ text: "done" }] });
    const ok = companion(["task", "inspect"], { repo, env: { ...env, GROK_PLUGIN_LANGUAGE: "en" } });
    assert.equal(ok.status, 0, ok.stderr);
    assert.equal(ok.stderr, "");
});
// 失敗条件: 単一引数の依頼文を第二のシェル解析で分割し、引用符・連続空白・改行を壊すこと。
test("task preserves a single-argument prompt verbatim", () => {
    const { fake, repo, env } = setupWorkspace({ replies: [{ text: "done" }] });
    const prompt = 'Don\'t change the API; rename "foo"  to bar\n  keep indentation';
    const result = companion(["task", prompt], { repo, env });
    assert.equal(result.status, 0, result.stderr);
    assert.ok(fake.readState().prompts[0].includes(prompt), "prompt text must reach Grok unchanged");
});
// 失敗条件: 既知オプションで始まらない `-` 始まりの依頼文（箇条書き、未知の語の後ろにある --write）を
// 旧形式として再分割し、改行を潰したり --write を抽出して書込み権限で実行したりすること。
// 先頭語が既知オプション（例: `--write fix`）の単一引数は旧ホスト互換として分割を維持する。
for (const prompt of ["- [ ] fix \"a\"\n- [ ] keep  spacing", "--writer の意味を調べて --write"]) {
    test(`task keeps a dash-leading single prompt verbatim: ${JSON.stringify(prompt.slice(0, 8))}`, () => {
        const { fake, repo, env } = setupWorkspace({ replies: [{ text: "done" }] });
        const result = companion(["task", prompt], { repo, env });
        assert.equal(result.status, 0, result.stderr);
        const state = fake.readState();
        assert.ok(state.prompts[0].includes(prompt), "prompt text must reach Grok unchanged");
    });
}
// 失敗条件: 未知オプションの後ろから既知フラグを取り出し、本文中の --write で書込みを許可すること。
test("task treats an unknown option as the start of the prompt", () => {
    const { fake, repo, env } = setupWorkspace({ replies: [{ text: "done" }] });
    const result = companion(["task", "--unknown-flag", "--write", "--json", "inspect"], { repo, env });
    assert.equal(result.status, 0, result.stderr);
    const prompt = fake.readState().prompts[0];
    assert.match(prompt, /--unknown-flag --write --json inspect/);
    // 本文中の --json で JSON 出力へ切り替わらず、テキストモードで最終メッセージだけを出すこと。
    // JSON.parse の失敗だけを見ると空出力や別の異常でも通ってしまうため、出力内容を直接確かめる。
    assert.equal(result.stdout.trim(), "done", "--json inside the prompt must not switch output mode");
});
test("removed job controls and task resumption reject without reading legacy state", () => {
    const workspace = setupWorkspace({ replies: [{ text: "unexpected" }] });
    const legacy = path.join(workspace.env.CLAUDE_PLUGIN_DATA, "state.json");
    fs.writeFileSync(legacy, "invalid legacy state");
    for (const args of [["status"], ["result"], ["cancel"], ["state-lock", "migrate"],
        ["task-resume-candidate"], ["task", "--resume", "continue"], ["task", "--resume-last"],
        ["task", "--stop-gate", "review"]]) {
        const result = companion(args, workspace);
        assert.equal(result.status, 1, result.stderr);
        assert.match(result.stderr, /no longer supported/i);
        assert.equal(fs.readFileSync(legacy, "utf8"), "invalid legacy state");
        assert.equal(workspace.fake.readState(), null);
    }
});
for (const mode of ["split stdin", "empty stdin", "positional priority", "prompt file priority"]) {
    test(`task reads piped input and preserves prompt priority: ${mode}`, { timeout: 45000 }, async () => {
        const { fake, repo, env } = setupWorkspace({ replies: [{ text: "done" }] });
        const piped = "日本語🌸の依頼";
        const positional = "positional request";
        const filePrompt = "prompt file request";
        const promptFile = path.join(repo, "prompt.txt");
        if (mode === "prompt file priority")
            fs.writeFileSync(promptFile, filePrompt, "utf8");
        const args = [SCRIPT, "task", "--json", "--fresh"];
        if (mode === "prompt file priority")
            args.push("--prompt-file", promptFile);
        if (mode === "positional priority" || mode === "prompt file priority")
            args.push(positional);
        const child = spawn(process.execPath, runtimeArgs(env, args), { cwd: repo, env, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
        if (trackedPosix)
            recordChildOwner(runtimeFixtures.find(f => f.repo === repo), child);
        let stdout = "", stderr = "", inputError;
        child.stdout.on("data", chunk => { stdout += chunk; });
        child.stderr.on("data", chunk => { stderr += chunk; });
        child.stdin.on("error", (error) => { if (error.code !== "EPIPE")
            inputError = error; });
        const closed = new Promise((resolve, reject) => {
            child.once("error", reject);
            child.once("close", (code, signal) => resolve({ code, signal }));
        });
        let timer;
        try {
            if (mode === "split stdin") {
                const bytes = Buffer.from(piped, "utf8");
                // 3-byte と 4-byte UTF-8 のそれぞれ途中で区切り、EOF より前には task を開始しない。
                const emoji = bytes.indexOf(Buffer.from("🌸"));
                await new Promise(resolve => setTimeout(resolve, 300));
                for (const chunk of [bytes.subarray(0, 1), bytes.subarray(1, emoji + 2), bytes.subarray(emoji + 2)]) {
                    child.stdin.write(chunk);
                    await new Promise(resolve => setTimeout(resolve, 50));
                }
                assert.equal(child.exitCode, null, "task must wait for stdin EOF");
                assert.equal(fake.readState()?.prompts?.length ?? 0, 0, "prompt must not be sent before EOF");
                child.stdin.end();
            }
            else
                child.stdin.end(mode === "empty stdin" ? "" : piped);
            const outcome = await Promise.race([closed, new Promise((_, reject) => {
                    timer = setTimeout(() => reject(new Error("task did not exit after stdin EOF")), 30000);
                })]);
            assert.equal(inputError, undefined);
            if (mode === "empty stdin") {
                assert.equal(outcome.code, 1, stderr);
                assert.match(stderr, /A prompt is required/i);
                assert.equal(fake.readState()?.prompts?.length ?? 0, 0);
            }
            else {
                assert.equal(outcome.code, 0, `signal=${outcome.signal} stdout=${stdout} stderr=${stderr}`);
                const expected = mode === "split stdin" ? piped : mode === "positional priority" ? positional : filePrompt;
                const sent = fake.readState().prompts;
                assert.equal(sent.length, 1, "exactly one prompt must reach the fake agent");
                assert.ok(sent[0].startsWith(expected), "the user's prompt must be sent unchanged at the start");
                assert.ok(sent[0].slice(expected.length).startsWith("\n\n---\n\n## Read-only inspection rules\n"), "read-only guidance follows a separator");
            }
        }
        finally {
            clearTimeout(timer);
            if (child.exitCode === null && child.signalCode === null)
                child.kill();
            await closed;
        }
    });
}
// 失敗条件: 読み取り専用 task の案内が実際の許可判定とずれる、--write の task や依頼本文に案内が混ざる。
test("read-only task appends inspection guidance that matches the shell allowlist", () => {
    const workspace = setupWorkspace({ replies: [{ text: "done" }] });
    const result = companion(["task", "--json", "inspect auth"], workspace);
    assert.equal(result.status, 0, result.stderr);
    const prompts = workspace.fake.readState().prompts;
    assert.equal(prompts.length, 1);
    assert.ok(prompts[0].startsWith("inspect auth\n\n---\n\n## Read-only inspection rules\n"));
    assert.match(prompts[0], /does not change the request above, the output format it asks for, or the response language/);
    assert.match(prompts[0], /first word of every segment must itself be an allowed command/);
    assert.match(prompts[0], /Subagent delegation is unavailable/);
    assert.match(prompts[0], /permission denial can terminate the entire Grok turn/);
    // 案内が示す例と主張は、実際の判定で許可・拒否されること。
    const git = /Example: (git [^\n]*? --stat)\./.exec(prompts[0])?.[1];
    const history = /Example: (git [^\n]*? --oneline)\./.exec(prompts[0])?.[1];
    assert.ok(git && history, "git examples must be present");
    const revParse = /run git ([^\n]*? rev-parse HEAD) \(use HEAD~1/.exec(prompts[0])?.[1];
    assert.ok(revParse, "rev-parse example must be present");
    for (const command of ["git " + revParse, "git " + revParse + "~1", 'rg "tee" auth.js', 'rg "a\\\\b" auth.js', "rg -e foo -e bar auth.js", git, history, "cat auth.js | head -n 5", "rg --ignore-case auth auth.js | wc -l", "sed -n 1,5p auth.js", "ls && pwd", "Test-Path -LiteralPath auth.js"]) {
        assert.equal(classifyShellCommand(command, workspace.repo).allowed, true, command);
    }
    for (const command of ['rg "a|b" auth.js', 'rg "a;b" auth.js', 'rg "a && b" auth.js', 'jq ".scripts | keys" package.json', 'rg "// TODO" auth.js', 'rg "x: number" auth.js', 'rg "100% of 50%" auth.js', "rg /etc auth.js", 'rg "GET /api" auth.js', 'rg "\\d:" auth.js', 'rg "!x!" auth.js', 'rg "\\\\server" auth.js', "rg tee auth.js", "rg -i auth", "rg --pre cat auth auth.js", "find . -delete", "sed -i s/a/b/ auth.js", "cat auth.js | tee out.txt", "echo a & echo b", "echo '{x}'", "cat ../auth.js", "git " + revParse.replace("rev-parse HEAD", "status"), "git " + revParse + "^"]) {
        assert.equal(classifyShellCommand(command, workspace.repo).allowed, false, command);
    }
});
test("task with --write sends the prompt without read-only guidance", () => {
    const workspace = setupWorkspace({ replies: [{ text: "done" }] });
    const result = companion(["task", "--write", "--json", "edit auth"], workspace);
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(workspace.fake.readState().prompts, ["edit auth"]);
});
test("task rejects an omitted rescue request before starting Grok", () => {
    const workspace = setupWorkspace({ replies: [{ text: "should not run" }] });
    const result = companion(["task"], workspace);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /A prompt is required/i);
    assert.equal(workspace.fake.readState(), null);
});
test("task without --write denies write permission requests", () => {
    const { repo, env } = setupWorkspace({
        replies: [
            {
                requestPermissionFor: { title: "Write `notes.txt`", rawInput: { command: "echo hi > notes.txt" } },
                text: "wrote the file",
                onDenied: { text: "permission denied" }
            }
        ]
    });
    const result = companion(["task", "add a note"], { repo, env });
    assert.equal(result.status, 1, `stdout:
${result.stdout}
stderr:
${result.stderr}`);
    assert.match(result.stdout, /permission denied/);
});
test("read-only rescue permits built-in WebFetch but denies ambiguous or write-capable requests", { timeout: 45000 }, () => {
    // 実障害と同じ ACP 要求を再生する。各 URL・引数の判定は tests/classify-tool-call.test.mts の単体テストが担い、
    // ここは「許可の配線」と「拒否の配線」を 1 件ずつ確かめる。
    const url = "https://raw.githubusercontent.com/ip7z/7zip/26.03/C/LzmaEnc.c";
    const fetchCall = { title: `Fetch: ${url}`, kind: "fetch", rawInput: { variant: "WebFetch", url } };
    const cases = [
        { name: "builtin", call: fetchCall, allowed: true },
        { name: "post", call: { ...fetchCall, rawInput: { ...fetchCall.rawInput, method: "POST" } } },
        { name: "no-once-option", call: { ...fetchCall, options: [{ optionId: "always", kind: "allow_always" }] } }
    ];
    for (const scenario of cases) {
        const workspace = setupWorkspace({ replies: [{
                    requestPermissionFor: scenario.call,
                    text: "FETCH_OK",
                    onDenied: { text: "FETCH_DENIED", stopReason: "cancelled" }
                }] });
        const result = companion(["task", "--json", "--fresh", "Read the public source without changing files."], workspace);
        const payload = JSON.parse(result.stdout);
        assert.equal(result.status, scenario.allowed ? 0 : 1, `${scenario.name}: ${result.stderr}`);
        assert.equal(payload.finalMessage, scenario.allowed ? "FETCH_OK" : "FETCH_DENIED", scenario.name);
        assert.equal(payload.permissionDenials.length, scenario.allowed ? 0 : 1, scenario.name);
        assert.equal(fs.existsSync(path.join(workspace.repo, "notes.txt")), false);
    }
});
// 各パスの判定は tests/shell-allowlist.test.mts の単体テストが担う。ここは許可と拒否の配線を 1 件ずつ確かめる。
test("read-only task confines Test-Path to its repository", () => {
    for (const scenario of ["inside", "outside"]) {
        const workspace = setupWorkspace({});
        const target = scenario === "outside"
            ? path.join(workspace.fake.binDir, "candidate")
            : path.join(workspace.repo, "build", "candidate");
        const command = `Test-Path -LiteralPath "${target}"`;
        fs.writeFileSync(workspace.env.FAKE_GROK_SCENARIO, JSON.stringify({
            replies: [{
                    requestPermissionFor: { title: command, rawInput: { command } },
                    text: "permission allowed",
                    onDenied: { text: "permission denied" }
                }]
        }), "utf8");
        const result = companion(["task", "--json", "check build directory"], workspace);
        const payload = JSON.parse(result.stdout);
        assert.equal(result.status, scenario === "inside" ? 0 : 1, result.stderr);
        assert.match(payload.finalMessage, scenario === "inside" ? /permission allowed/ : /permission denied/);
        assert.equal(payload.permissionDenials.length, scenario === "inside" ? 0 : 1);
    }
});
test("task with --write allows write permission requests", () => {
    const { repo, env } = setupWorkspace({
        replies: [
            {
                requestPermissionFor: { title: "Write `notes.txt`", rawInput: { command: "echo hi > notes.txt" } },
                text: "wrote the file",
                onDenied: { text: "permission denied" }
            }
        ]
    });
    const result = companion(["task", "--write", "add a note"], { repo, env });
    assert.equal(result.status, 0, `stdout:
${result.stdout}
stderr:
${result.stderr}`);
    assert.match(result.stdout, /wrote the file/);
});
test("task does not treat --write inside the prompt text as a flag", () => {
    const { repo, env } = setupWorkspace({
        replies: [
            {
                requestPermissionFor: { title: "Write `notes.txt`", rawInput: { command: "echo hi > notes.txt" } },
                text: "wrote the file",
                onDenied: { text: "permission denied" }
            }
        ]
    });
    const result = companion(["task", "explain what the --write flag does"], { repo, env });
    assert.equal(result.status, 1, `stdout:
${result.stdout}
stderr:
${result.stderr}`);
    assert.match(result.stdout, /permission denied/);
});
test("task forwards the requested model to the session", () => {
    const { fake, repo, env } = setupWorkspace({ replies: [{ text: "done" }] });
    const result = companion(["task", "--model", "grok-4.5", "do a thing"], { repo, env });
    assert.equal(result.status, 0, `stdout:
${result.stdout}
stderr:
${result.stderr}`);
    assert.deepEqual(fake.readState().models, ["grok-4.5"]);
});
test("task asks for the fast variant and high reasoning effort by default", () => {
    const { fake, repo, env } = setupWorkspace({
        replies: [{ text: "done" }],
        availableModels: ["grok-fake-nonreasoning", "grok-4.7", "grok-4.7-build-fast", "grok-4.6"],
        configOptions: [{ ...THOUGHT_LEVEL_OPTION, currentValue: "medium" }]
    });
    const result = companion(["task", "do a thing"], { repo, env });
    assert.equal(result.status, 0, result.stderr);
    const state = fake.readState();
    assert.deepEqual(state.models, ["grok-4.7-build-fast"]);
    assert.deepEqual(state.configs, [{ configId: "thought-level", value: "high" }]);
});
test("task resolves the latest alias to the newest plain version offered", () => {
    const { fake, repo, env } = setupWorkspace({
        replies: [{ text: "done" }],
        availableModels: ["grok-4.7", "grok-5", "grok-5-build-fast"]
    });
    const result = companion(["task", "--model", "latest", "do a thing"], { repo, env });
    assert.equal(result.status, 0, `stdout:\n${result.stdout}\nstderr:\n${result.stderr}`);
    assert.deepEqual(fake.readState().models, ["grok-5"]);
});
test("task resolves the fast alias to the newest fast variant offered", () => {
    const { fake, repo, env } = setupWorkspace({
        replies: [{ text: "done" }],
        availableModels: ["grok-4.7", "grok-4.7-build-fast", "grok-4.6"]
    });
    const result = companion(["task", "-m", "fast", "do a thing"], { repo, env });
    assert.equal(result.status, 0, `stdout:\n${result.stdout}\nstderr:\n${result.stderr}`);
    assert.deepEqual(fake.readState().models, ["grok-4.7-build-fast"]);
});
const THOUGHT_LEVEL_OPTION = {
    id: "thought-level",
    name: "Thought level",
    category: "thought_level",
    type: "select",
    currentValue: "high",
    options: [
        { value: "low", name: "Low" },
        { value: "medium", name: "Medium" },
        { value: "high", name: "High" }
    ]
};
test("task applies --effort through session/set_config_option", () => {
    const { fake, repo, env } = setupWorkspace({
        replies: [{ text: "done" }],
        configOptions: [THOUGHT_LEVEL_OPTION]
    });
    const result = companion(["task", "--effort", "low", "do a thing"], { repo, env });
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(fake.readState().configs, [{ configId: "thought-level", value: "low" }]);
});
test("an explicit --effort that cannot be applied prints one stderr line in text mode only", () => {
    const { repo, env } = setupWorkspace({ replies: [{ text: "done" }], configOptions: [] });
    const notice = "This Grok build exposes no reasoning effort selector; --effort low was not applied.";
    const text = companion(["task", "--effort", "low", "do a thing"], { repo, env });
    assert.equal(text.status, 0, text.stderr);
    assert.equal(text.stdout.trim(), "done");
    assert.equal(text.stderr.trim(), notice);
    const localized = companion(["task", "--effort", "low", "do a thing"], { repo, env: { ...env, GROK_PLUGIN_LANGUAGE: "ja" } });
    assert.match(localized.stderr.trim(), /^この Grok ビルドには推論深度の選択項目がないため、--effort low は適用されませんでした。$/);
    const json = companion(["task", "--json", "--effort", "low", "do a thing"], { repo, env });
    assert.equal(json.status, 0, json.stderr);
    assert.equal(JSON.parse(json.stdout).finalMessage, "done");
    assert.doesNotMatch(json.stderr, /effort/i);
});
for (const command of ["review", "adversarial-review", "audit"]) {
    test(`${command} sends --effort to the session once, even when the JSON is repaired`, () => {
        const workspace = setupWorkspace({ replies: [{ text: "not json" }, { text: REVIEW_JSON }], configOptions: [THOUGHT_LEVEL_OPTION] });
        const result = reviewCompanion([command, "--json", "--effort", "low"], workspace);
        assert.equal(result.status, 0, result.stderr);
        assert.equal(JSON.parse(result.stdout).jsonRepaired, true);
        const state = workspace.fake.readState();
        assert.deepEqual(state.configs, [{ configId: "thought-level", value: "low" }]);
        assert.equal(state.sessions, 1);
    });
    test(`${command} rejects an unsupported --effort before starting Grok`, () => {
        const workspace = setupWorkspace({ replies: [{ text: REVIEW_JSON }] });
        const result = companion([command, "--effort", "xhigh"], workspace);
        assert.equal(result.status, 1);
        assert.match(result.stderr, /Unsupported reasoning effort\. Use low, medium, or high\./);
        assert.equal(workspace.fake.readState(), null);
    });
}
test("a review reports an --effort that cannot be applied on stderr in text mode only", () => {
    const workspace = setupWorkspace({ replies: [{ text: REVIEW_JSON }], configOptions: [] });
    const text = companion(["audit", "--effort", "low"], workspace);
    assert.equal(text.status, 0, text.stderr);
    assert.equal(text.stderr.trim(), "This Grok build exposes no reasoning effort selector; --effort low was not applied.");
    const json = companion(["audit", "--json", "--effort", "low"], workspace);
    assert.equal(json.status, 0, json.stderr);
    assert.ok(JSON.parse(json.stdout).result);
    assert.doesNotMatch(json.stderr, /effort/i);
});
test("the effort notice is not printed for the implicit default or when --effort was applied", () => {
    const none = setupWorkspace({ replies: [{ text: "done" }], configOptions: [] });
    const implicit = companion(["task", "do a thing"], { repo: none.repo, env: none.env });
    assert.equal(implicit.status, 0, implicit.stderr);
    assert.doesNotMatch(implicit.stderr, /effort/i);
    const applied = setupWorkspace({ replies: [{ text: "done" }], configOptions: [THOUGHT_LEVEL_OPTION] });
    const explicit = companion(["task", "--effort", "low", "do a thing"], { repo: applied.repo, env: applied.env });
    assert.equal(explicit.status, 0, explicit.stderr);
    assert.doesNotMatch(explicit.stderr, /effort/i);
    const notOffered = setupWorkspace({ replies: [{ text: "done" }],
        configOptions: [{ ...THOUGHT_LEVEL_OPTION, options: THOUGHT_LEVEL_OPTION.options.filter((entry) => entry.value !== "low") }] });
    const missing = companion(["task", "--effort", "low", "do a thing"], { repo: notOffered.repo, env: notOffered.env });
    assert.equal(missing.stderr.trim(), "Reasoning effort low is not offered (available: medium, high); leaving it unchanged.");
});
