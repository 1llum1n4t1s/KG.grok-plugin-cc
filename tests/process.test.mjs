import childProcess from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { getGrokAvailability } from "../plugins/grok/scripts/lib/grok.mjs";
import { makeTempDir, removeTempFixture, writeExecutable } from "./helpers.mjs";
import { binaryAvailable, buildShellCommand, formatCommandFailure, getProcessSnapshot, quoteShellArgument, runCommand } from "../plugins/grok/scripts/lib/process.mjs";
import { windowsHelperPath } from "../plugins/grok/scripts/lib/windows-helper.mjs";
const FILETIME = "134000000000000001";
const NODE = process.execPath;
describe("quoteShellArgument", () => {
    for (const [name, value] of [["a plain word", "grok"], ["a path with backslashes", "C:\\Users\\me\\grok.exe"], ["an option", "--model=fast"], ["a dot and slash", "./a/b.txt"]]) {
        it(`${name} is returned unchanged`, () => {
            assert.equal(quoteShellArgument(value), value);
        });
    }
    for (const [name, value] of [["a space", "a b"], ["a tab", "a\tb"], ["a single quote", "it's"], ["a backtick", "a`b"], ["a dollar", "$HOME"], ["an ampersand", "a&b"], ["a pipe", "a|b"], ["a less-than", "a<b"], ["a greater-than", "a>b"], ["a caret", "a^b"], ["an open parenthesis", "(a"], ["a close parenthesis", "a)"]]) {
        it(`${name} is wrapped in double quotes`, () => {
            assert.equal(quoteShellArgument(value), `"${value}"`);
        });
    }
    it("an embedded double quote is escaped", () => {
        assert.equal(quoteShellArgument('say "hi" now'), '"say \\"hi\\" now"');
    });
    it("an already quoted value is not quoted again", () => {
        assert.equal(quoteShellArgument('"C:\\Program Files\\grok.exe"'), '"C:\\Program Files\\grok.exe"');
    });
    it("a value with a leading quote only", () => {
        assert.equal(quoteShellArgument('"abc'), '"\\"abc"');
    });
    it("a single double quote character", () => {
        assert.equal(quoteShellArgument('"'), '"\\""');
    });
    it("an empty string", () => {
        assert.equal(quoteShellArgument(""), '""');
    });
    it("null", () => {
        assert.equal(quoteShellArgument(null), '""');
    });
    it("a number", () => {
        assert.equal(quoteShellArgument(42), "42");
    });
});
describe("buildShellCommand", () => {
    it("quotes the command and each argument, keeping an empty argument", () => {
        assert.equal(buildShellCommand("C:\\Program Files\\grok.exe", ["a b", ""]), '"C:\\Program Files\\grok.exe" "a b" ""');
    });
});
describe("command names that cmd.exe would split", () => {
    it("quotes a command name containing , ; or = and leaves arguments as they are", () => {
        for (const name of ["C:\\a,b\\grok.cmd", "C:\\a;b\\grok.cmd", "C:\\a=b\\grok.cmd"]) {
            assert.equal(buildShellCommand(name, ["k=v", "a,b"]), `"${name}" k=v a,b`);
        }
    });
    it("checks an absolute .exe without cmd.exe", { skip: process.platform !== "win32" }, (t) => {
        const root = makeTempDir("grok-process-");
        t.after(() => removeTempFixture(root, { recursive: true, force: true }));
        const directory = path.join(root, "a%OS%b");
        fs.mkdirSync(directory);
        const exe = path.join(directory, "probe.exe");
        fs.copyFileSync(path.join(process.env.SystemRoot, "System32", "whoami.exe"), exe);
        assert.equal(binaryAvailable(exe, ["/?"], { shell: true }).available, true);
    });
});
describe("runCommand", () => {
    const SHELLESS = { shell: false };
    it("stdout and a zero status", () => {
        const result = runCommand(NODE, ["-e", "process.stdout.write('out')"], SHELLESS);
        assert.deepEqual(result, { command: NODE, args: ["-e", "process.stdout.write('out')"], status: 0, signal: null, stdout: "out", stderr: "", error: null });
    });
    it("stderr and a non-zero status", () => {
        const result = runCommand(NODE, ["-e", "process.stderr.write('bad'); process.exit(3)"], SHELLESS);
        assert.equal(result.status, 3);
        assert.equal(result.stderr, "bad");
        assert.equal(result.stdout, "");
    });
    it("input on stdin", () => {
        const result = runCommand(NODE, ["-e", "process.stdin.pipe(process.stdout)"], { ...SHELLESS, input: "piped" });
        assert.equal(result.stdout, "piped");
    });
    it("a working directory", () => {
        const result = runCommand(NODE, ["-e", "process.stdout.write(process.cwd())"], { ...SHELLESS, cwd: fs.realpathSync(import.meta.dirname) });
        assert.equal(fs.realpathSync(result.stdout), fs.realpathSync(import.meta.dirname));
    });
    it("an environment", () => {
        const result = runCommand(NODE, ["-e", "process.stdout.write(process.env.GROK_PROCESS_TEST ?? '')"], { ...SHELLESS, env: { ...process.env, GROK_PROCESS_TEST: "set" } });
        assert.equal(result.stdout, "set");
    });
    it("a command that does not exist", () => {
        const result = runCommand("grok-definitely-missing-command", [], SHELLESS);
        assert.equal(result.error.code, "ENOENT");
        assert.equal(result.status, 0);
    });
    it("a timeout", () => {
        const result = runCommand(NODE, ["-e", "setTimeout(() => {}, 5000)"], { ...SHELLESS, timeout: 100 });
        assert.equal(result.error.code, "ETIMEDOUT");
        assert.equal(result.signal, "SIGTERM");
    });
    it("a shell command folds arguments into one string", () => {
        const result = runCommand(NODE, ["-e", "process.stdout.write('a b')"], { shell: true });
        assert.equal(result.stdout, "a b");
    });
    it("a shell command whose executable path contains a space", { skip: process.platform !== "win32" ? "Windows の cmd.exe 経由の引用だけを確かめる" : false }, () => {
        const result = runCommand(`"${NODE}"`, ["-e", "process.stdout.write('quoted')"], { shell: true });
        assert.equal(result.stdout, "quoted");
    });
});
describe("binaryAvailable", () => {
    const SHELLESS = { shell: false };
    it("version output on stdout", () => {
        assert.deepEqual(binaryAvailable(NODE, ["-e", "process.stdout.write('1.2.3\\n')"], SHELLESS), { available: true, detail: "1.2.3" });
    });
    it("version output only on stderr", () => {
        assert.deepEqual(binaryAvailable(NODE, ["-e", "process.stderr.write('v9\\n')"], SHELLESS), { available: true, detail: "v9" });
    });
    it("no output at all", () => {
        assert.deepEqual(binaryAvailable(NODE, ["-e", "0"], SHELLESS), { available: true, detail: "ok" });
    });
    it("the default version argument", () => {
        const result = binaryAvailable(NODE, undefined, SHELLESS);
        assert.equal(result.available, true);
        assert.match(result.detail, /^v?\d+\./);
    });
    it("a missing binary", () => {
        assert.deepEqual(binaryAvailable("grok-definitely-missing-command", ["--version"], SHELLESS), { available: false, detail: "not found" });
    });
    it("a failing binary prefers stderr", () => {
        assert.deepEqual(binaryAvailable(NODE, ["-e", "process.stderr.write(' bad \\n'); process.stdout.write('fine'); process.exit(2)"], SHELLESS), { available: false, detail: "bad" });
    });
    it("a failing binary falls back to stdout", () => {
        assert.deepEqual(binaryAvailable(NODE, ["-e", "process.stdout.write(' only-out '); process.exit(2)"], SHELLESS), { available: false, detail: "only-out" });
    });
    it("a failing binary without output", () => {
        assert.deepEqual(binaryAvailable(NODE, ["-e", "process.exit(4)"], SHELLESS), { available: false, detail: "exit 4" });
    });
    it("a timeout", () => {
        const result = binaryAvailable(NODE, ["-e", "setTimeout(() => {}, 5000)"], { ...SHELLESS, timeout: 100 });
        assert.equal(result.available, false);
        assert.match(result.detail, /ETIMEDOUT/);
    });
    it("a signal termination is not a success", (t) => {
        t.mock.method(childProcess, "spawnSync", () => ({ status: null, signal: "SIGKILL", stdout: "1.2.3", stderr: "" }));
        assert.deepEqual(binaryAvailable(NODE, ["--version"], SHELLESS), { available: false, detail: "signal SIGKILL" });
    });
});
describe("GROK_BIN", () => {
    it("a path containing spaces is launched", (t) => {
        const directory = makeTempDir("grok bin space-");
        t.after(() => removeTempFixture(directory, { recursive: true, force: true }));
        const windows = process.platform === "win32";
        const bin = path.join(directory, windows ? "grok.cmd" : "grok");
        writeExecutable(bin, windows ? "@echo off\r\necho grok 1.0.0\r\n" : "#!/bin/sh\necho grok 1.0.0\n");
        assert.deepEqual(getGrokAvailability(directory, { ...process.env, GROK_BIN: bin }), { available: true, bin, version: "grok 1.0.0" });
    });
});
describe("formatCommandFailure", () => {
    const base = { command: "grok", args: ["run", "--x"], status: 1, signal: null, stdout: "", stderr: "", error: null };
    it("an exit status", () => {
        assert.equal(formatCommandFailure(base), "grok run --x: exit=1");
    });
    it("a signal replaces the exit status", () => {
        assert.equal(formatCommandFailure({ ...base, signal: "SIGKILL" }), "grok run --x: signal=SIGKILL");
    });
    it("stderr is appended", () => {
        assert.equal(formatCommandFailure({ ...base, stderr: " boom \n" }), "grok run --x: exit=1: boom");
    });
    it("stdout is used when stderr is empty", () => {
        assert.equal(formatCommandFailure({ ...base, stdout: "\nnote\n" }), "grok run --x: exit=1: note");
    });
    it("stderr wins over stdout", () => {
        assert.equal(formatCommandFailure({ ...base, stdout: "out", stderr: "err" }), "grok run --x: exit=1: err");
    });
    it("whitespace-only output is ignored", () => {
        assert.equal(formatCommandFailure({ ...base, stdout: "  ", stderr: "\n" }), "grok run --x: exit=1");
    });
    it("no arguments", () => {
        assert.equal(formatCommandFailure({ ...base, args: [] }), "grok: exit=1");
    });
    it("missing output fields", () => {
        assert.equal(formatCommandFailure({ command: "grok", args: [], status: 2, signal: null }), "grok: exit=2");
    });
});
const PRIVATE_TEXT = "private command line";
const reply = (overrides = {}) => (command, args = []) => ({ command, args, status: 0, signal: null, stdout: FILETIME, stderr: PRIVATE_TEXT, error: null, ...overrides });
function silenceDiagnostics(t) {
    return t.mock.method(fs, "writeSync", () => 0);
}
describe("getProcessSnapshot", () => {
    for (const [name, stdout] of [["the bare FILETIME", FILETIME], ["with LF", `${FILETIME}\n`], ["with CRLF", `${FILETIME}\r\n`]]) {
        it(`accepts ${name}`, () => {
            assert.deepEqual(getProcessSnapshot(123, { runCommandImpl: reply({ stdout }) }), { startKey: `win32-filetime:${FILETIME}` });
        });
    }
    for (const [name, stdout] of [["an empty reply", ""], ["zero", "0"], ["a negative number", "-1"], ["a decimal", "1.5"], ["an already prefixed key", `win32-filetime:${FILETIME}`], ["JSON", JSON.stringify({ startKey: FILETIME })], ["a leading space", ` ${FILETIME}`], ["trailing text", `${FILETIME}\nextra`], ["two line breaks", `${FILETIME}\n\n`], ["two numbers", "123\n456"], ["20 digits", "1".repeat(20)]]) {
        it(`rejects ${name}`, () => {
            assert.equal(getProcessSnapshot(123, { runCommandImpl: reply({ stdout }) }), null);
        });
    }
    it("19 digits is the longest accepted", () => {
        assert.deepEqual(getProcessSnapshot(123, { runCommandImpl: reply({ stdout: "9".repeat(19) }) }), { startKey: `win32-filetime:${"9".repeat(19)}` });
    });
    for (const [name, pid] of [["zero", 0], ["a negative pid", -1], ["a fractional pid", 1.5], ["a string pid", "1"], ["NaN", Number.NaN], ["undefined", undefined]]) {
        it(`an invalid pid: ${name}`, () => {
            let calls = 0;
            const run = (() => { calls += 1; throw new Error("must not run"); });
            assert.equal(getProcessSnapshot(pid, { runCommandImpl: run }), null);
            assert.equal(calls, 0);
        });
    }
    it("the helper is invoked without a shell and with bounded output", () => {
        let seen;
        const run = (command, args = [], options = {}) => { seen = { command, args, options }; return reply()(command, args); };
        getProcessSnapshot(4321, { runCommandImpl: run });
        assert.equal(seen?.command, windowsHelperPath());
        assert.deepEqual(seen?.args, ["identity", "4321"]);
        assert.equal(seen?.options.shell, false);
        assert.equal(seen?.options.maxBuffer, 64 * 1024);
    });
    it("the helper timeout is bounded", () => {
        let timeout = 0;
        const run = (command, args = [], options = {}) => { timeout = options.timeout; return reply()(command, args); };
        getProcessSnapshot(123, { runCommandImpl: run });
        assert.equal(timeout, 10000);
    });
    for (const [name, overrides, outcome] of [
        ["a timeout", { error: Object.assign(new Error("private command line"), { code: "ETIMEDOUT" }) }, "timeout"],
        ["a spawn error", { error: Object.assign(new Error("private command line"), { code: "EACCES" }) }, "error"],
        ["a non-zero exit", { status: 1 }, "exit"],
        ["a signal", { signal: "SIGTERM" }, "signal"]
    ]) {
        it(`${name} yields null and one safe diagnostic`, (t) => {
            silenceDiagnostics(t);
            const records = [];
            assert.equal(getProcessSnapshot(123, { runCommandImpl: reply(overrides), onProcessLookupDiagnostic: (record) => records.push(record) }), null);
            assert.equal(records.length, 1);
            assert.equal(records[0].event, "process-lookup");
            assert.equal(records[0].outcome, outcome);
            assert.equal(records[0].lastPhase, "helper-returned");
            assert.equal(records[0].targetPid, 123);
            assert.equal(JSON.stringify(records).includes(PRIVATE_TEXT), false);
        });
    }
    it("a thrown error yields null and a helper-not-returned diagnostic", (t) => {
        silenceDiagnostics(t);
        const records = [];
        const run = (() => { throw Object.assign(new Error("private command line"), { code: "ENOENT" }); });
        assert.equal(getProcessSnapshot(123, { runCommandImpl: run, onProcessLookupDiagnostic: (record) => records.push(record) }), null);
        assert.equal(records.length, 1);
        assert.equal(records[0].outcome, "error");
        assert.equal(records[0].errorCode, "ENOENT");
        assert.equal(records[0].lastPhase, "helper-not-returned");
        assert.equal(JSON.stringify(records).includes(PRIVATE_TEXT), false);
    });
    it("an error code that is not an upper-case token is dropped from the diagnostic", (t) => {
        silenceDiagnostics(t);
        const records = [];
        getProcessSnapshot(123, { runCommandImpl: reply({ error: Object.assign(new Error("x"), { code: "secret path/with spaces" }) }), onProcessLookupDiagnostic: (record) => records.push(record) });
        assert.equal(records[0].errorCode, null);
    });
    it("a signal name that is not an upper-case token is dropped from the diagnostic", (t) => {
        silenceDiagnostics(t);
        const records = [];
        getProcessSnapshot(123, { runCommandImpl: reply({ signal: "not a signal" }), onProcessLookupDiagnostic: (record) => records.push(record) });
        assert.equal(records[0].signal, null);
        assert.equal(records[0].outcome, "exit");
    });
    it("a run that returns nothing yields null", () => {
        const run = (() => undefined);
        assert.equal(getProcessSnapshot(123, { runCommandImpl: run }), null);
    });
    it("a diagnostic callback that throws does not change the result", (t) => {
        silenceDiagnostics(t);
        const options = { runCommandImpl: reply({ status: 1 }), onProcessLookupDiagnostic: () => { throw new Error("disk full"); } };
        assert.equal(getProcessSnapshot(123, options), null);
    });
    it("a closed stderr does not change the result", (t) => {
        t.mock.method(fs, "writeSync", () => { throw Object.assign(new Error("closed"), { code: "EPIPE" }); });
        assert.equal(getProcessSnapshot(123, { runCommandImpl: reply({ status: 1 }) }), null);
    });
    it("the diagnostic is also written to stderr", (t) => {
        const write = silenceDiagnostics(t);
        getProcessSnapshot(123, { runCommandImpl: reply({ status: 1 }) });
        assert.equal(write.mock.callCount(), 1);
        assert.match(String(write.mock.calls[0].arguments[1]), /^\[grok\] Process lookup diagnostic \{"event":"process-lookup"/);
    });
    it("a successful lookup writes no diagnostic", (t) => {
        const write = silenceDiagnostics(t);
        const records = [];
        getProcessSnapshot(123, { runCommandImpl: reply(), onProcessLookupDiagnostic: (record) => records.push(record) });
        assert.equal(write.mock.callCount(), 0);
        assert.equal(records.length, 0);
    });
});
