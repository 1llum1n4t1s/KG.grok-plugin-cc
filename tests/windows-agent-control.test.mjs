import { describe, it } from "node:test";
import assert from "node:assert/strict";
import net from "node:net";
import { EventEmitter, once } from "node:events";
import { PassThrough } from "node:stream";
import { spawnWindowsAgent } from "../plugins/grok/scripts/lib/windows-agent.mjs";
import { buildShellCommand } from "../plugins/grok/scripts/lib/process.mjs";
import { windowsHelperPath } from "../plugins/grok/scripts/lib/windows-helper.mjs";
process.env.GROK_PLUGIN_LANGUAGE = "en";
// 制御チャネルは Windows の名前付きパイプなので、接続を伴うケースは Windows だけで実行する。
const WINDOWS_ONLY = { skip: process.platform !== "win32" ? "名前付きパイプ（Windows 専用）が必要" : false };
const OWNER = { startKey: "win32-filetime:134000000000000001" };
const COMMAND = '"C:\\space 日\\grok.cmd"';
const ARGS = ["agent", "stdio"];
/** supervisor ごとの stdin 受信バイト数の合計（bootstrap 後も数える）。 */
const totals = new WeakMap();
/** supervisor の代役。bootstrap（長さ付き JSON）を受け取ったら onBootstrap へ渡す。 */
function fakeSupervisor(onBootstrap) {
    const spawned = [];
    const spawnImpl = ((command, args, options) => {
        assert.equal(command, windowsHelperPath());
        assert.deepEqual(args, ["supervisor"]);
        assert.equal(options.shell, false);
        const proc = new EventEmitter();
        proc.stdin = new PassThrough();
        proc.stdout = new PassThrough();
        proc.stderr = new PassThrough();
        proc.unref = () => { };
        spawned.push(proc);
        let raw = Buffer.alloc(0);
        let delivered = false;
        proc.stdin.on("data", (chunk) => {
            totals.set(proc, (totals.get(proc) ?? 0) + chunk.length);
            if (delivered)
                return;
            raw = Buffer.concat([raw, chunk]);
            if (delivered || raw.length < 4 || raw.length < 4 + raw.readUInt32LE(0))
                return;
            delivered = true;
            const config = JSON.parse(raw.subarray(4).toString("utf8"));
            const connect = () => new Promise((resolve) => {
                const socket = net.createConnection(`\\\\.\\pipe\\${config.PipeName}`);
                socket.on("connect", () => resolve(socket));
            });
            onBootstrap({ config, raw, proc, args, options, connect });
        });
        return proc;
    });
    return { spawnImpl, spawned };
}
const send = (socket, message) => socket.write(`${JSON.stringify(message)}\n`);
const closeProc = (proc) => { proc.exitCode = 0; proc.emit("close", 0, null); };
function spawnOwned(spawnImpl, options = {}) {
    return spawnWindowsAgent("C:\\mock", COMMAND, ARGS, { getProcessSnapshotImpl: () => OWNER, spawnImpl, closeTimeoutMs: 400, ...options });
}
/** 標準の supervisor: ready を送り、close 要求に stopped の ACK で応える。 */
function standardSupervisor({ acknowledge = true, malformed = false, closeNaturally = false, delayedAck = false, delayedReady = false } = {}) {
    return fakeSupervisor(async ({ config, proc, args, options, connect }) => {
        assert.equal(args.includes("-ConfigBase64"), false, "control credentials must not appear in the process command line");
        assert.equal(args.join(" ").includes(config.Nonce), false);
        assert.equal(Object.values(options.env).includes(config.Nonce), false);
        const socket = await connect();
        const ready = () => send(socket, { nonce: config.Nonce, state: "ready" });
        if (delayedReady)
            setTimeout(ready, 120);
        else
            ready();
        if (closeNaturally)
            socket.end(JSON.stringify({ nonce: config.Nonce, state: "stopped", exitCode: 0 }) + "\n");
        socket.on("data", () => {
            const respond = () => {
                // 停止を報告して送信側を閉じた後に close 要求が届くことがある。
                if (socket.destroyed || socket.writableEnded)
                    return;
                if (malformed)
                    socket.write("invalid\n");
                else if (acknowledge)
                    send(socket, { nonce: config.Nonce, state: "stopped", exitCode: 1 });
                socket.end();
            };
            if (delayedAck)
                setTimeout(respond, 120);
            else
                respond();
        });
        socket.on("close", () => closeProc(proc));
    });
}
describe("spawnWindowsAgent stop proof", WINDOWS_ONLY, () => {
    const cases = [
        ["a prompt ACK confirms the stop", {}, true],
        ["a delayed ACK still confirms the stop", { delayedAck: true }, true],
        ["a cancel before ready is replayed once ready arrives", { delayedReady: true }, true],
        ["a lost ACK is not a confirmed stop", { acknowledge: false }, false],
        ["a malformed reply is not a confirmed stop", { malformed: true }, false],
        ["a natural exit with a stopped report is confirmed", { closeNaturally: true }, true]
    ];
    for (const [name, behavior, confirmed] of cases) {
        it(name, async () => {
            const { spawnImpl } = standardSupervisor(behavior);
            const owned = await spawnOwned(spawnImpl);
            const closing = "delayedReady" in behavior ? owned.close() : null;
            await owned.ready;
            assert.equal(await (closing ?? owned.close()), confirmed);
            assert.equal(owned.stopConfirmed, confirmed);
        });
    }
});
describe("spawnWindowsAgent startup", () => {
    it("no pinned owner identity", async () => {
        const { spawnImpl, spawned } = fakeSupervisor(() => { });
        await assert.rejects(spawnWindowsAgent("mock", "grok", [], { getProcessSnapshotImpl: () => null, spawnImpl }), /identity/);
        assert.equal(spawned.length, 0);
    });
    it("an owner start key that is not a FILETIME", async () => {
        const { spawnImpl, spawned } = fakeSupervisor(() => { });
        await assert.rejects(spawnWindowsAgent("mock", "grok", [], { getProcessSnapshotImpl: () => ({ startKey: "bad" }), spawnImpl }), new Error("Windows agent owner identity could not be pinned before startup."));
        assert.equal(spawned.length, 0);
    });
    it("beforeSpawn throwing stops before spawning", WINDOWS_ONLY, async () => {
        const { spawnImpl, spawned } = fakeSupervisor(() => { });
        await assert.rejects(spawnOwned(spawnImpl, { beforeSpawn: () => { throw new Error("verification failed"); } }), new Error("verification failed"));
        assert.equal(spawned.length, 0);
    });
    it("beforeSpawn returning a promise is rejected", WINDOWS_ONLY, async () => {
        const { spawnImpl, spawned } = fakeSupervisor(() => { });
        await assert.rejects(spawnOwned(spawnImpl, { beforeSpawn: async () => { } }), new TypeError("Windows agent startup verification must be synchronous."));
        assert.equal(spawned.length, 0);
    });
    it("a failing pipe server", async () => {
        const failing = (() => { const server = new EventEmitter(); server.listen = () => { queueMicrotask(() => server.emit("error", new Error("pipe busy"))); }; server.close = () => { }; return server; });
        const { spawnImpl, spawned } = fakeSupervisor(() => { });
        await assert.rejects(spawnOwned(spawnImpl, { createServerImpl: failing }), new Error("pipe busy"));
        assert.equal(spawned.length, 0);
    });
});
describe("spawnWindowsAgent bootstrap", WINDOWS_ONLY, () => {
    async function bootstrapOf(options = {}) {
        let captured;
        const { spawnImpl } = fakeSupervisor((context) => { captured = context; });
        const owned = await spawnOwned(spawnImpl, options);
        await new Promise((resolve) => setTimeout(resolve, 50));
        await owned.close();
        return captured;
    }
    it("the frame is a little-endian length followed by the JSON config", async () => {
        const { raw, config } = await bootstrapOf();
        assert.equal(raw.readUInt32LE(0), raw.length - 4);
        assert.deepEqual(Object.keys(config).sort(), ["ApplicationName", "CommandLine", "Cwd", "Nonce", "ParentPid", "ParentStartKey", "PipeName"]);
    });
    it("nothing but the one bootstrap frame is written to stdin", async () => {
        const { raw, proc } = await bootstrapOf();
        assert.equal(totals.get(proc), raw.readUInt32LE(0) + 4);
    });
    it("the owner and working directory are passed on", async () => {
        const { config } = await bootstrapOf();
        assert.equal(config.ParentPid, process.pid);
        assert.equal(config.ParentStartKey, OWNER.startKey);
        assert.equal(config.Cwd, "C:\\mock");
    });
    it("the command line runs the quoted command through the shell", async () => {
        const { config } = await bootstrapOf({ env: { ComSpec: "C:\\Tools\\cmd.exe" } });
        assert.equal(config.ApplicationName, "C:\\Tools\\cmd.exe");
        assert.equal(config.CommandLine, `"C:\\Tools\\cmd.exe" /d /s /c "${buildShellCommand(COMMAND, ARGS)}"`);
    });
    it("without ComSpec the shell comes from SystemRoot", async () => {
        const saved = { ComSpec: process.env.ComSpec, SystemRoot: process.env.SystemRoot };
        delete process.env.ComSpec;
        process.env.SystemRoot = "D:\\Win";
        try {
            const { config } = await bootstrapOf({ env: {} });
            assert.equal(config.ApplicationName, "D:\\Win\\System32\\cmd.exe");
        }
        finally {
            for (const [key, value] of Object.entries(saved)) {
                if (value === undefined)
                    delete process.env[key];
                else
                    process.env[key] = value;
            }
        }
    });
    it("the pipe name and nonce are unique per spawn", async () => {
        const first = await bootstrapOf();
        const second = await bootstrapOf();
        assert.notEqual(first.config.PipeName, second.config.PipeName);
        assert.notEqual(first.config.Nonce, second.config.Nonce);
        assert.match(first.config.PipeName, /^grok-owned-agent-/);
    });
});
describe("spawnWindowsAgent supervisor failures", WINDOWS_ONLY, () => {
    it("a spawn error", async () => {
        const { spawnImpl, spawned } = fakeSupervisor(() => { });
        const owned = await spawnOwned(spawnImpl);
        spawned[0].emit("error", new Error("spawn failed"));
        await assert.rejects(owned.ready, new Error("spawn failed"));
        assert.equal(await owned.close(), false);
    });
    it("an exit before ready", async () => {
        const { spawnImpl, spawned } = fakeSupervisor(() => { });
        const owned = await spawnOwned(spawnImpl);
        closeProc(spawned[0]);
        await assert.rejects(owned.ready, new Error("Windows owned agent supervisor exited before startup was confirmed."));
        assert.equal(owned.stopConfirmed, false);
    });
    it("a closed stdin", async () => {
        const { spawnImpl, spawned } = fakeSupervisor(() => { });
        const owned = await spawnOwned(spawnImpl);
        spawned[0].stdin.emit("error", new Error("EPIPE"));
        await assert.rejects(owned.ready, new Error("EPIPE"));
        await owned.close();
    });
    it("close without a control connection waits only for closeTimeoutMs", async () => {
        const { spawnImpl } = fakeSupervisor(() => { });
        const owned = await spawnOwned(spawnImpl, { closeTimeoutMs: 50 });
        const started = Date.now();
        assert.equal(await owned.close(), false);
        assert.ok(Date.now() - started < 2000);
    });
    it("close is idempotent", async () => {
        const { spawnImpl } = fakeSupervisor(() => { });
        const owned = await spawnOwned(spawnImpl, { closeTimeoutMs: 50 });
        const first = owned.close();
        assert.equal(owned.close(), first);
        await first;
    });
});
describe("spawnWindowsAgent control protocol", WINDOWS_ONLY, () => {
    /** 接続して 1 通送り、サーバーが切断するのを待つ。 */
    async function dropped(payload) {
        let closed;
        const { spawnImpl, spawned } = fakeSupervisor(async ({ config, connect }) => {
            const socket = await connect();
            closed = once(socket, "close");
            socket.on("error", () => { });
            socket.write(payload(config));
        });
        const owned = await spawnOwned(spawnImpl, { closeTimeoutMs: 100 });
        await new Promise((resolve) => setTimeout(resolve, 100));
        await closed;
        closeProc(spawned[0]);
        return owned;
    }
    it("a wrong nonce is dropped and never becomes ready", async () => {
        const owned = await dropped(() => `${JSON.stringify({ nonce: "wrong", state: "ready" })}\n`);
        await assert.rejects(owned.ready, /exited before startup/);
    });
    it("invalid JSON is dropped", async () => {
        const owned = await dropped(() => "not json\n");
        await assert.rejects(owned.ready, /exited before startup/);
    });
    it("more than 8192 characters without a newline is dropped", async () => {
        const owned = await dropped(() => "x".repeat(8193));
        await assert.rejects(owned.ready, /exited before startup/);
    });
    it("a stopped report before ready is dropped", async () => {
        const owned = await dropped((config) => `${JSON.stringify({ nonce: config.Nonce, state: "stopped", exitCode: 0 })}\n`);
        await assert.rejects(owned.ready, /exited before startup/);
        assert.equal(owned.stopConfirmed, false);
    });
    it("an unknown state is dropped", async () => {
        const owned = await dropped((config) => `${JSON.stringify({ nonce: config.Nonce, state: "hello" })}\n`);
        await assert.rejects(owned.ready, /exited before startup/);
    });
    it("a second control connection is dropped while the first stays", async () => {
        let second;
        let first;
        const { spawnImpl } = fakeSupervisor(async ({ config, connect }) => {
            first = await connect();
            send(first, { nonce: config.Nonce, state: "ready" });
            await new Promise((resolve) => setTimeout(resolve, 50));
            const other = await connect();
            second = once(other, "close");
            other.on("error", () => { });
            send(other, { nonce: config.Nonce, state: "ready" });
        });
        const owned = await spawnOwned(spawnImpl, { closeTimeoutMs: 100 });
        await owned.ready;
        await new Promise((resolve) => setTimeout(resolve, 150));
        await second;
        assert.equal(first.destroyed, false);
        assert.equal(await owned.close(), false);
    });
    it("a stopped report with a non-integer exit code is not a confirmation", async () => {
        const { spawnImpl } = fakeSupervisor(async ({ config, proc, connect }) => {
            const socket = await connect();
            send(socket, { nonce: config.Nonce, state: "ready" });
            socket.on("data", () => { send(socket, { nonce: config.Nonce, state: "stopped", exitCode: "0" }); });
            socket.on("error", () => { });
            socket.on("close", () => closeProc(proc));
        });
        const owned = await spawnOwned(spawnImpl, { closeTimeoutMs: 200 });
        await owned.ready;
        assert.equal(await owned.close(), false);
        assert.equal(owned.stopConfirmed, false);
    });
});
