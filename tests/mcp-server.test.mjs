import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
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
    for (const name of ["review", "adversarial_review", "audit"]) {
        assert.deepEqual(build(name, { cwd, language: "en", effort: "low" }).args, [name.replace("_", "-"), "--language", "en", "--effort", "low"]);
        assert.throws(() => build(name, { cwd, language: "en", effort: "xhigh" }), /effort must be one of: low, medium, high/);
    }
    assert.deepEqual(build("setup", { cwd }), { args: ["setup"], cwd, input: "" });
});
test("X search stays read-only and carries the search instructions", () => {
    const call = build("x_search", { cwd, language: "ja", query: "{{RESPONSE_LANGUAGE}} --write", effort: "low" });
    assert.deepEqual(call.args, ["task", "--effort", "low"]);
    assert.match(call.input, /\{\{RESPONSE_LANGUAGE\}\} --write/);
    assert.match(call.input, /author, date, and URL/);
    assert.match(call.input, /`ja`/);
});
test("rescue edits only when write is true", () => {
    const task = "--write \"x\"\nfix it ";
    assert.deepEqual(build("rescue", { cwd, task }), { args: ["task"], cwd, input: task });
    assert.deepEqual(build("rescue", { cwd, task, write: false }).args, ["task"]);
    assert.deepEqual(build("rescue", { cwd, task, write: true, model: "grok-4.7", effort: "high" }).args, ["task", "--write", "--model", "grok-4.7", "--effort", "high"]);
    assert.throws(() => build("rescue", { cwd, task, write: "true" }), /write must be a boolean/);
    assert.throws(() => build("rescue", { cwd, task: " " }), /task is required/);
});
test("media tools ask for JSON and pass the prompt through standard input", () => {
    const prompt = "--allow-api-billing 猫";
    assert.deepEqual(build("imagine", { cwd, prompt, output: "out", aspect: "16:9", image_model: "auto", image_edit_model: "m", allow_api_billing: false }), { args: ["imagine", "--json", "--output", "out", "--aspect", "16:9", "--image-model", "auto", "--image-edit-model", "m"], cwd, input: prompt });
    assert.deepEqual(build("imagine", { cwd, prompt, allow_api_billing: true }).args, ["imagine", "--json", "--allow-api-billing"]);
    assert.deepEqual(build("imagine", { cwd, prompt, images: ["a b.png", "../c.jpg"] }).args, ["imagine", "--json", "--image", "a b.png", "--image", "../c.jpg"]);
    for (const images of ["a.png", [""], [1], ["a\0b"]])
        assert.throws(() => build("imagine", { cwd, prompt, images }), /images must be an array of non-empty strings/);
    assert.deepEqual(build("video", { cwd, prompt, first_frame: "/w/a.jpg", last_frame: "/w/b.jpg", duration: 5, resolution: "720p", aspect: "16:9", output: "a.mp4" }).args, ["video", "--json", "--output", "a.mp4", "--duration", "5", "--resolution", "720p", "--aspect", "16:9", "--first-frame", "/w/a.jpg", "--last-frame", "/w/b.jpg"]);
    assert.throws(() => build("video", { cwd, prompt, duration: "5" }), /duration must be an integer/);
    assert.throws(() => build("imagine", { cwd, prompt, write: true }), /Unknown argument: write/);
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
test("the protocol handshake, tool list, and errors follow MCP", { timeout: 45000 }, async () => {
    const client = connect({ ...process.env });
    try {
        const initialized = await client.request(1, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } });
        assert.equal(initialized.result.protocolVersion, "2025-06-18");
        assert.equal(initialized.result.serverInfo.version, JSON.parse(fs.readFileSync(path.join(root, ".claude-plugin/plugin.json"), "utf8")).version);
        assert.equal((await client.request(2, "initialize", { protocolVersion: "1999-01-01" })).result.protocolVersion, "2025-11-25");
        client.send({ method: "notifications/initialized" });
        const { tools } = (await client.request(3, "tools/list")).result;
        assert.deepEqual(tools.map((tool) => tool.name), ["review", "adversarial_review", "audit", "x_search", "rescue", "imagine", "video", "setup"]);
        assert.ok(tools.every((tool) => tool.inputSchema.additionalProperties === false));
        assert.deepEqual(tools.filter((tool) => !tool.annotations.readOnlyHint).map((tool) => [tool.name, tool.annotations.destructiveHint]), [["rescue", true], ["imagine", false], ["video", false]]);
        assert.deepEqual((await client.request(4, "ping")).result, {});
        assert.equal((await client.request(5, "resources/list")).error.code, -32601);
        assert.equal((await client.request(6, "tools/call", { name: "task", arguments: {} })).error.code, -32602);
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
// 実行を順に重ねるので、全件を並列に流すと 1 件だけのときの倍以上かかる。
test("tool calls return Grok output, report failures, and stop on cancel and disconnect", { timeout: 90000 }, async () => {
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
        // 結果はクライアントへ直接返すので、ジョブの記録には残さない。
        assert.equal(fs.existsSync(path.join(fake.env.GROK_COMPANION_PLUGIN_DATA, "grok-state")), false);
        scenario({ replies: [{ rpcError: "fixture failure" }] });
        const failed = await call(3, "x_search", { query: "q" });
        assert.equal(failed.result.isError, true);
        assert.match(JSON.stringify(failed.result.content), /fixture failure.*exit code 1/s);
        const writing = { replies: [{ requestPermissionFor: { title: "Edit a file", kind: "edit", rawInput: { path: "made.txt" } }, text: "edit allowed", onDenied: { text: "edit denied" } }] };
        scenario(writing);
        const readOnly = await call(10, "rescue", { language: undefined, task: "make a file" });
        assert.equal(readOnly.result.isError, true);
        assert.match(readOnly.result.content[0].text, /edit denied/);
        scenario(writing);
        const written = await call(11, "rescue", { language: undefined, task: "make a file", write: true });
        assert.equal(written.result.isError, false, JSON.stringify(written));
        assert.match(written.result.content[0].text, /edit allowed/);
        // fake の環境には XAI_API_KEY があるので、同意が無ければ Grok を起動しない。
        const refused = await call(12, "imagine", { language: undefined, prompt: "a cat" });
        assert.equal(refused.result.isError, true);
        assert.equal(JSON.parse(refused.result.content[0].text).error.classification, "api-billing-required");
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
// 失敗条件: 完了していた初回のレビュー本文が、JSON の訂正中の時間切れで消える。
test("a review stopped while repairing its JSON keeps the first answer", { timeout: 45000 }, async () => {
    const workspace = makeTempDir("grok-mcp-repair-");
    const fake = installFakeGrok({ replies: [{ text: "FIRST ANSWER, not JSON" }, { text: "partial", hold: true }] });
    const client = connect({ ...fake.env, GROK_MCP_TIMEOUT_SECONDS: "12" });
    try {
        initGitRepo(workspace);
        fs.writeFileSync(path.join(workspace, "a.txt"), "a\n");
        const stopped = await client.request(1, "tools/call", { name: "audit", arguments: { cwd: workspace, language: "en" } });
        assert.equal(fake.readState().prompts.length, 2);
        assert.equal(stopped.result.isError, true);
        assert.match(stopped.result.content[0].text, /FIRST ANSWER, not JSON/);
        assert.match(stopped.result.content.at(-1).text, /Timed out after 12 seconds/);
    }
    finally {
        client.child.stdin.end();
        await client.closed;
        for (const directory of [workspace, fake.binDir])
            removeTempFixture(directory, { recursive: true, force: true });
    }
});
test("imagine returns the saved path and tells where an unsaved image is", { timeout: 45000 }, async () => {
    const workspace = makeTempDir("grok-mcp-media-");
    const home = makeTempDir("grok-mcp-home-");
    const source = path.join(home, ".grok", "sessions", "cwd", "fake-session-1", "images", "1.jpg");
    fs.mkdirSync(path.dirname(source), { recursive: true });
    fs.writeFileSync(source, Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0xff, 0xd9]));
    const fake = installFakeGrok({ replies: [{
                requestPermissionFor: { title: "image_gen", kind: "other", rawInput: { prompt: "cube" } },
                updates: [
                    { sessionUpdate: "tool_call", toolCallId: "call-img", title: "image_gen", rawInput: { prompt: "cube" } },
                    { sessionUpdate: "tool_call_update", toolCallId: "call-img", status: "completed", content: [{ type: "content", content: { type: "text", text: JSON.stringify({ path: source, filename: "1.jpg", session_folder: "images" }) } }] }
                ],
                text: "saved"
            }] });
    const env = { ...fake.env, HOME: home, USERPROFILE: home };
    delete env.XAI_API_KEY;
    const client = connect(env);
    let limited;
    try {
        const saved = await client.request(1, "tools/call", { name: "imagine", arguments: { cwd: workspace, prompt: "cube", output: "out" } });
        assert.equal(saved.result.isError, false, JSON.stringify(saved));
        const report = JSON.parse(saved.result.content[0].text);
        assert.equal(report.status, "completed");
        assert.ok(fs.existsSync(report.images[0].saved));
        const unsaved = await client.request(2, "tools/call", { name: "imagine", arguments: { cwd: workspace, prompt: "cube", output: "cat.png" } });
        assert.equal(unsaved.result.isError, true);
        assert.ok(unsaved.result.content.some((item) => item.text.includes(fs.realpathSync(source))), JSON.stringify(unsaved));
        // 失敗条件: 生成後に時間切れになると場所が分からず、作り直しで利用枠を二重に使う。
        fs.writeFileSync(fake.env.FAKE_GROK_SCENARIO, JSON.stringify({ holdPrompt: true }));
        limited = connect({ ...env, GROK_MCP_TIMEOUT_SECONDS: "10" });
        const timedOut = await limited.request(1, "tools/call", { name: "imagine", arguments: { cwd: workspace, prompt: "cube" } });
        assert.equal(timedOut.result.isError, true);
        assert.match(timedOut.result.content.at(-1).text, /Timed out after 10 seconds. The run was stopped/);
        const stopped = JSON.parse(timedOut.result.content[0].text);
        assert.equal(stopped.status, "failed");
        assert.equal(stopped.turnStopUnconfirmed, false);
        assert.deepEqual(stopped.unsavedPaths.map((file) => fs.realpathSync(file)), [fs.realpathSync(source)]);
        await until(() => isGone(fake.readState().pid));
    }
    finally {
        client.child.stdin.end();
        limited?.child.stdin.end();
        await Promise.all([client.closed, limited?.closed]);
        for (const directory of [workspace, home, fake.binDir])
            removeTempFixture(directory, { recursive: true, force: true });
    }
});
