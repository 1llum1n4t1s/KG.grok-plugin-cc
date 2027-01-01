import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { spawnSync } from "node:child_process";
import { buildShellCommand } from "../plugins/grok/scripts/lib/process.mjs";
export function makeTempDir(prefix = "grok-plugin-test-") {
    return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}
export function writeExecutable(filePath, source) {
    fs.writeFileSync(filePath, source, { encoding: "utf8", mode: 0o755 });
}
export function grokFixtureEnv(scriptPath, wrapperPath) {
    let bin = wrapperPath;
    if (process.platform === "win32") {
        const shim = process.env.GROK_TEST_SHIM;
        if (!shim || !path.isAbsolute(shim) || !fs.statSync(shim).isFile()) {
            throw new Error("Windows fixtures require GROK_TEST_SHIM; run bun run test to build it");
        }
        bin = shim;
    }
    else {
        const quote = (value) => `'${value.replaceAll("'", "'\\''")}'`;
        writeExecutable(wrapperPath, `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(scriptPath)} "$@"\n`);
    }
    // 出力文言の検証が実行環境の言語に左右されないよう、表示言語は英語に固定する（言語別の検証は個別に上書きする）。
    const env = { ...process.env };
    // 開発者のセッションや実際の記録を巻き込まないよう、ジョブの置き場はフィクスチャごとに分ける。
    for (const name of ["CLAUDE_PLUGIN_DATA", "PLUGIN_DATA", "CLAUDE_CODE_SESSION_ID", "CODEX_THREAD_ID", "GROK_COMPANION_SESSION_ID", "GROK_COMPANION_TRANSCRIPT_PATH", "GROK_COMPANION_NO_RECORD", "CLAUDE_ENV_FILE"])
        delete env[name];
    return { ...env, GROK_COMPANION_PLUGIN_DATA: path.join(path.dirname(wrapperPath), "plugin-data"), GROK_PLUGIN_LANGUAGE: "en", GROK_BIN: bin, GROK_TEST_NODE: process.execPath, GROK_TEST_SCRIPT: scriptPath };
}
export function run(command, args, options = {}) {
    const shell = options.shell ?? (process.platform === "win32" && !path.isAbsolute(command));
    return spawnSync(shell ? buildShellCommand(command, args) : command, shell ? [] : args, {
        cwd: options.cwd,
        env: options.env,
        encoding: "utf8",
        input: options.input,
        shell,
        windowsHide: true
    });
}
/** OS ごとの経路を、どの OS のテストでも通す。戻す関数を返す。 */
export function overridePlatform(platform) {
    const original = Object.getOwnPropertyDescriptor(process, "platform");
    Object.defineProperty(process, "platform", { ...original, value: platform });
    return () => Object.defineProperty(process, "platform", original);
}
export function initGitRepo(cwd) {
    run("git", ["init", "-b", "main"], { cwd });
    run("git", ["config", "user.name", "Grok Plugin Tests"], { cwd });
    run("git", ["config", "user.email", "tests@example.com"], { cwd });
    run("git", ["config", "commit.gpgsign", "false"], { cwd });
    run("git", ["config", "tag.gpgsign", "false"], { cwd });
}
// 許可rootの境界とリンクを検査してから標準APIへ渡す。
function assertCleanupPath(target, allowedRoot) {
    if (typeof target !== 'string' || !target || typeof allowedRoot !== 'string' || !allowedRoot || !path.isAbsolute(target) || !path.isAbsolute(allowedRoot))
        throw new Error('Cleanup paths must be absolute');
    const resolved = path.resolve(target);
    const root = path.resolve(allowedRoot);
    // GitHub の Windows では一時 root が 8.3 短縮名（RUNNER~1）になり、対象だけが長い名前のことがある。
    const relative = [root, fs.realpathSync.native(root)].map((base) => path.relative(base, resolved))
        .find((name) => name && name !== '..' && !name.startsWith('..' + path.sep) && !path.isAbsolute(name));
    if (!relative)
        throw new Error('Cleanup target is outside the allowed root');
    // OS指定の一時rootは /var -> /private/var 等の正規aliasを含み得る。
    // rootの実体を確認し、root配下だけは従来どおりリンクを拒否する。
    const canonicalRoot = fs.realpathSync(root);
    const rootStat = fs.lstatSync(canonicalRoot);
    if (rootStat.isSymbolicLink() || !rootStat.isDirectory())
        throw new Error('Cleanup root is not a directory');
    const canonicalTarget = path.join(canonicalRoot, relative);
    for (let current = canonicalTarget; path.relative(canonicalRoot, current); current = path.dirname(current)) {
        try {
            if (fs.lstatSync(current).isSymbolicLink())
                throw new Error('Cleanup path contains a link');
        }
        catch (error) {
            if (error.code !== 'ENOENT')
                throw error;
        }
    }
    const pending = [canonicalTarget];
    while (pending.length) {
        const current = pending.pop();
        let stat;
        try {
            stat = fs.lstatSync(current);
        }
        catch (error) {
            if (error.code === 'ENOENT')
                continue;
            throw error;
        }
        if (stat.isSymbolicLink())
            throw new Error('Cleanup directory contains a link');
        if (stat.isDirectory())
            for (const entry of fs.readdirSync(current))
                pending.push(path.join(current, entry));
    }
    return canonicalTarget;
}
export function removeTempFixture(target, options) {
    // ローカル Windows 検証では親が専用一時領域を Prunlet で清掃する。
    if (process.platform === "win32" && process.env.GROK_TEST_DEFER_CLEANUP === "1")
        return;
    const resolved = assertCleanupPath(target, path.resolve(os.tmpdir()));
    // Windows can keep a killed process's handles briefly; retry transient lock errors
    // here because Bun's fs.rmSync does not guarantee Node's maxRetries behavior.
    for (let attempt = 0;; attempt += 1) {
        try {
            return fs.rmSync(resolved, options);
        }
        catch (error) {
            if (attempt >= 10 || !TRANSIENT_REMOVE_ERRORS.has(error?.code))
                throw error;
            Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
        }
    }
}
const TRANSIENT_REMOVE_ERRORS = new Set(["EBUSY", "EPERM", "ENOTEMPTY"]);
