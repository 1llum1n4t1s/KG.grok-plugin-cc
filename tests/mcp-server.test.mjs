import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { installFakeGrok } from "./fake-grok-fixture.mjs";
import { initGitRepo, makeTempDir, removeTempFixture } from "./helpers.mjs";
import { buildCompanionCall, timeoutSeconds, TOOLS } from "../plugins/grok/scripts/lib/mcp-server.mjs";
process.env.GROK_PLUGIN_LANGUAGE = "en";
const root = fileURLToPath(new URL("../plugins/grok", import.meta.url));
const server = path.join(root, "scripts", "grok-mcp.mjs");
const cwd = os.tmpdir();
const build = (name, args) => buildCompanionCall(root, TOOLS.find((tool) => tool.name === name), args);
function connect(env) {
    const child = spawn(process.execPath, ["--no-env-file", server], { env, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    const messages = [];
    const waiting = new Set();
    let buffered = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
        buffered += chunk;
        const lines = buffered.split("\n");
        buffered = lines.pop();
        messages.push(...lines.map((line) => JSON.parse(line)));
        for (const check of waiting)
            check();
    });
    const closed = new Promise((resolve) => child.once("close", resolve));
    const send = (message) => child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
    const response = (id) => new Promise((resolve) => {
        const check = () => {
            const found = messages.find((message) => message.id === id);
            if (found) {
                waiting.delete(check);
                resolve(found);
            }
        };
        waiting.add(check);
        check();
    });
    return { child, closed, messages, send, response, request: (id, method, params) => { send({ id, method, params }); return response(id); } };
}
async function until(read) {
    for (let attempt = 0; attempt < 200; attempt += 1) {
        const value = read();
        if (value)
            return value;
        await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error("condition not met in time");
}
const isGone = (pid) => { try {
    process.kill(pid, 0);
    return false;
}
catch {
    return true;
} };
test("review arguments keep the focus as one literal argument", () => {
    const focus = "--write  \"quoted\"\n--base x ";
    assert.deepEqual(build("adversarial_review", { cwd, language: "ja", scope: "branch", base: "main", model: "grok-4.7", focus }).args, ["adversarial-review", "--language", "ja", "--scope", "branch", "--base", "main", "--model", "grok-4.7", "--", focus]);
    assert.deepEqual(build("audit", { cwd, language: "en", focus: "  " }).args, ["audit", "--language", "en"]);
    assert.deepEqual(build("setup", { cwd }), { args: ["setup"], cwd, input: "" });
});
test("X search stays read-only and carries the search instructions", () => {
    const call = build("x_search", { cwd, language: "ja", query: "{{RESPONSE_LANGUAGE}} --write", effort: "low" });
    assert.deepEqual(call.args, ["task", "--effort", "low"]);
    assert.match(call.input, /\{\{RESPONSE_LANGUAGE\}\} --write/);
    assert.match(call.input, /author, date, and URL/);
    assert.match(call.input, /`ja`/);
});
test("invalid arguments are rejected before anything runs", () => {
    const valid = { cwd, language: "en" };
    for (const [args, message] of [
        [{ language: "en" }, /cwd is required/],
        [{ cwd }, /language is required/],
        [{ ...valid, cwd: "relative" }, /absolute path/],
        [{ ...valid, cwd: path.join(cwd, "grok-mcp-missing-directory") }, /not an existing directory/],
        [{ ...valid, language: "not a tag" }, /language/i],
        [{ ...valid, write: "true" }, /Unknown argument: write/],
        [{ ...valid, toString: "x" }, /Unknown argument: toString/],
        [{ ...valid, scope: "repo" }, /scope must be one of/],
        [{ ...valid, base: "--output=x" }, /base is not valid/],
        [{ ...valid, model: "" }, /model is not valid/],
        [{ ...valid, focus: 1 }, /focus must be a string/],
        [{ ...valid, focus: "a\0b" }, /NUL/],
        [{ ...valid, focus: "a".repeat(12001) }, /at most 12000/],
        [[], /must be an object/]
    ])
        assert.throws(() => build("review", args), message);
    if (process.platform === "win32")
        assert.throws(() => build("review", { ...valid, cwd: "/" }), /absolute path/);
});
test("the time limit accepts only whole seconds in range", () => {
    assert.equal(timeoutSeconds(undefined), 590);
    assert.equal(timeoutSeconds("1200"), 1200);
    for (const value of ["0", "-1", "1.5", "abc", "86401"])
        assert.throws(() => timeoutSeconds(value), /GROK_MCP_TIMEOUT_SECONDS/);
});
test("a companion started by the server stops by itself when the server is gone", { timeout: 45000 }, () => {
    const directory = makeTempDir("grok-mcp-watch-");
    try {
        const script = path.join(directory, "wait.mjs");
        fs.writeFileSync(script, "console.log(process.env.GROK_MCP_PARENT_PID ?? 'removed'); setTimeout(() => console.log('survived'), Number(process.argv[2]));");
        const start = (parentPid, delay) => spawnSync(process.execPath, ["--no-env-file", "--preload", path.join(root, "scripts", "lib", "mcp-parent-watch.mjs"), script, String(delay)], { env: { ...process.env, GROK_MCP_PARENT_PID: String(parentPid) }, encoding: "utf8", timeout: 20000, windowsHide: true });
        const gone = spawnSync(process.execPath, ["--version"], { windowsHide: true }).pid;
        const orphan = start(gone, 15000);
        assert.equal(orphan.error, undefined);
        assert.equal(orphan.stdout.trim(), "removed");
        assert.match(start(process.pid, 2500).stdout, /survived/);
    }
    finally {
        removeTempFixture(directory, { recursive: true, force: true });
    }
});
test("the protocol handshake, tool list, and errors follow MCP", { timeout: 45000 }, async () => {
    const client = connect({ ...process.env });
    try {
        const initialized = await client.request(1, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } });
        assert.equal(initialized.result.protocolVersion, "2025-06-18");
        assert.equal(initialized.result.serverInfo.version, JSON.parse(fs.readFileSync(path.join(root, ".claude-plugin/plugin.json"), "utf8")).version);
        assert.equal((await client.request(2, "initialize", { protocolVersion: "1999-01-01" })).result.protocolVersion, "2025-11-25");
        client.send({ method: "notifications/initialized" });
        const { tools } = (await client.request(3, "tools/list")).result;
        assert.deepEqual(tools.map((tool) => tool.name), ["review", "adversarial_review", "audit", "x_search", "setup"]);
        assert.ok(tools.every((tool) => tool.annotations.readOnlyHint && tool.inputSchema.additionalProperties === false));
        assert.deepEqual((await client.request(4, "ping")).result, {});
        assert.equal((await client.request(5, "resources/list")).error.code, -32601);
        assert.equal((await client.request(6, "tools/call", { name: "rescue", arguments: {} })).error.code, -32602);
        const invalid = await client.request(7, "tools/call", { name: "review", arguments: { cwd: "relative", language: "en" } });
        assert.equal(invalid.result.isError, true);
        client.child.stdin.write("{broken\n");
        assert.equal((await client.response(null)).error.code, -32700);
    }
    finally {
        client.child.stdin.end();
    }
    assert.equal(await client.closed, 0);
});
test("tool calls return Grok output, report failures, and stop on cancel and disconnect", { timeout: 45000 }, async () => {
    const workspace = makeTempDir("grok-mcp-work-");
    const review = JSON.stringify({ verdict: "approve", summary: "確認しました", findings: [], next_steps: [] });
    const fake = installFakeGrok({ replies: [{ text: review }] });
    const scenario = (value) => fs.writeFileSync(fake.env.FAKE_GROK_SCENARIO, JSON.stringify(value));
    const client = connect(fake.env);
    let limited;
    try {
        initGitRepo(workspace);
        fs.writeFileSync(path.join(workspace, "a.txt"), "a\n");
        const call = (id, name, args) => client.request(id, "tools/call", { name, arguments: { cwd: workspace, language: "ja", ...args } });
        const audit = await call(1, "audit", { focus: "認証 \"x\"" });
        assert.equal(audit.result.isError, false, JSON.stringify(audit));
        assert.match(audit.result.content[0].text, /確認しました/);
        assert.match(fake.readState().prompts[0], /認証 "x"/);
        scenario({ replies: [{ text: "found posts" }] });
        const search = await call(2, "x_search", { query: "新機能の評判" });
        assert.equal(search.result.isError, false, JSON.stringify(search));
        assert.match(search.result.content[0].text, /found posts/);
        assert.match(fake.readState().prompts[0], /新機能の評判/);
        scenario({ replies: [{ rpcError: "fixture failure" }] });
        const failed = await call(3, "x_search", { query: "q" });
        assert.equal(failed.result.isError, true);
        assert.match(JSON.stringify(failed.result.content), /fixture failure.*exit code 1/s);
        // 直前の実行の state を読まないよう、新しい agent の PID を待つ。
        const holding = (previous) => until(() => { const state = fake.readState(); return state?.pid !== previous && state.prompts.length ? state.pid : 0; });
        scenario({ holdPrompt: true });
        const before = fake.readState().pid;
        client.send({ id: 4, method: "tools/call", params: { name: "x_search", arguments: { cwd: workspace, language: "ja", query: "q" } } });
        const cancelledPid = await holding(before);
        client.send({ method: "notifications/cancelled", params: { requestId: 4 } });
        await until(() => isGone(cancelledPid));
        assert.deepEqual((await client.request(5, "ping")).result, {});
        assert.equal(client.messages.some((message) => message.id === 4), false);
        client.send({ id: 6, method: "tools/call", params: { name: "x_search", arguments: { cwd: workspace, language: "ja", query: "q" } } });
        const disconnectedPid = await holding(cancelledPid);
        client.child.stdin.end();
        assert.equal(await client.closed, 0);
        await until(() => isGone(disconnectedPid));
        limited = connect({ ...fake.env, GROK_MCP_TIMEOUT_SECONDS: "10" });
        limited.send({ id: 1, method: "tools/call", params: { name: "x_search", arguments: { cwd: workspace, language: "ja", query: "q" } } });
        const timedOutPid = await holding(disconnectedPid);
        const timedOut = await limited.response(1);
        assert.equal(timedOut.result.isError, true);
        assert.match(timedOut.result.content.at(-1).text, /Timed out after 10 seconds/);
        await until(() => isGone(timedOutPid));
        // サーバー自身が強制終了されても、Grok を残さない。
        limited.send({ id: 2, method: "tools/call", params: { name: "x_search", arguments: { cwd: workspace, language: "ja", query: "q" } } });
        const orphanedPid = await holding(timedOutPid);
        limited.child.kill("SIGKILL");
        await until(() => isGone(orphanedPid));
    }
    finally {
        client.child.stdin.end();
        limited?.child.stdin.end();
        await Promise.all([client.closed, limited?.closed]);
        removeTempFixture(workspace, { recursive: true, force: true });
        removeTempFixture(fake.binDir, { recursive: true, force: true });
    }
});
