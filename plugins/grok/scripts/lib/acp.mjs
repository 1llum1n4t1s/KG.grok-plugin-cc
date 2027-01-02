import fs from "node:fs";
import process from "node:process";
import { fileURLToPath } from "node:url";
import childProcess from "node:child_process";
import { spawnWindowsAgent } from "./windows-agent.mjs";
import { withoutRepositoryVariables } from "./git-env.mjs";
import { JsonlFramer } from "./jsonl.mjs";
import { t } from "./i18n.mjs";
import { answerAgentRequest, buildJsonRpcError } from "./acp-requests.mjs";
import { classifyMessage, createProtocolError, settleResponse } from "./acp-messages.mjs";
import { rejectAfter, waitForExitWithTimeout } from "./timeouts.mjs";
export { containWorkspacePath, createAllowAllPermissionResponder, createReadOnlyPermissionResponder } from "./acp-requests.mjs";
const PLUGIN_MANIFEST_URL = new URL("../../.codex-plugin/plugin.json", import.meta.url);
const PLUGIN_MANIFEST = JSON.parse(fs.readFileSync(PLUGIN_MANIFEST_URL, "utf8"));
const POSIX_AGENT_SUPERVISOR = fileURLToPath(new URL("./posix-agent-supervisor.mjs", import.meta.url));
const BUN_CONFIG = fileURLToPath(new URL("../../config/bunfig.toml", import.meta.url));
const promptFailureEvidence = new WeakMap();
const promptSuccessEvidence = new WeakMap();
export function getAcpPromptFailureEvidence(error, client) {
    if (!error || typeof error !== "object")
        return null;
    const record = promptFailureEvidence.get(error);
    return record && record.client === client ? record.evidence : null;
}
export function getAcpPromptSuccessEvidence(response, client) {
    if (!response || typeof response !== "object")
        return null;
    const record = promptSuccessEvidence.get(response);
    return record && record.client === client ? record.evidence : null;
}
const ACP_PROTOCOL_VERSION = 1;
const DIRECT_HANDSHAKE_TIMEOUT_MS = 10_000;
const CONTROL_RPC_TIMEOUT_MS = 30_000;
const CLOSE_TIMEOUT_MS = 1_000;
const STDERR_RETENTION_LIMIT = 65_536;
function normalizeTransportError(value) {
    try {
        const candidate = value;
        const error = new Error(value instanceof Error ? value.message : String(value), { cause: value });
        const code = candidate?.code;
        if (typeof code === "string" || typeof code === "number")
            error.code = code;
        return error;
    }
    catch {
        return new Error(t("err.acp_transport_failure"), { cause: value });
    }
}
class HandshakeTimeoutError extends Error {
    constructor(ms) {
        super(t("err.acp_handshake_timeout", { ms }));
        this.name = "HandshakeTimeoutError";
    }
}
const DEFAULT_CLIENT_INFO = {
    name: "Claude Code",
    title: "Grok Plugin",
    version: PLUGIN_MANIFEST.version ?? "0.0.0"
};
const DEFAULT_CLIENT_CAPABILITIES = {
    fs: { readTextFile: false, writeTextFile: false },
    terminal: false
};
class AcpClientBase {
    constructor(cwd, options = {}) {
        this.cwd = cwd;
        this.options = options;
        this.pending = new Map();
        this.nextId = 1;
        this.stderr = "";
        this.closed = false;
        this.closeStopUnconfirmed = false;
        this.exitError = null;
        this.notificationHandler = null;
        this.permissionHandler = options.permissionHandler ?? null;
        this.writeDeniedHandler = options.onWriteDenied ?? null;
        this.framer = new JsonlFramer((line) => this.handleLine(line));
        this.initializeResult = null;
        this.exitPromise = new Promise((resolve) => {
            this.resolveExit = resolve;
        });
    }
    setNotificationHandler(handler) {
        this.notificationHandler = handler;
    }
    setPermissionHandler(handler) {
        this.permissionHandler = handler;
    }
    setWriteDeniedHandler(handler) {
        this.writeDeniedHandler = handler;
    }
    request(method, params, options = {}) {
        if (this.closed) {
            throw new Error(t("err.acp_client_closed"));
        }
        const signal = options.signal;
        if (signal?.aborted)
            throw signal.reason ?? new Error("Grok ACP request was aborted.");
        const id = this.nextId;
        this.nextId += 1;
        return new Promise((resolve, reject) => {
            const timeoutMs = method === "session/prompt" ? 0 : (this.options.rpcTimeoutMs ?? CONTROL_RPC_TIMEOUT_MS);
            const timer = timeoutMs > 0
                ? setTimeout(() => {
                    const pending = this.pending.get(id);
                    this.pending.delete(id);
                    pending?.reject(new Error(t("err.acp_timeout", { method, ms: timeoutMs })));
                }, timeoutMs)
                : null;
            timer?.unref?.();
            const abort = () => {
                this.pending.delete(id);
                pending.reject(signal.reason ?? new Error("Grok ACP request was aborted."));
            };
            const pending = {
                resolve: (value) => {
                    if (timer)
                        clearTimeout(timer);
                    signal?.removeEventListener("abort", abort);
                    resolve(value);
                },
                reject: (error) => {
                    if (timer)
                        clearTimeout(timer);
                    signal?.removeEventListener("abort", abort);
                    reject(error);
                },
                method
            };
            this.pending.set(id, pending);
            signal?.addEventListener("abort", abort, { once: true });
            try {
                this.sendMessage({ jsonrpc: "2.0", id, method, params });
            }
            catch (error) {
                this.pending.delete(id);
                pending.reject(error);
            }
        });
    }
    notify(method, params = {}) {
        if (this.closed) {
            return;
        }
        this.sendMessage({ jsonrpc: "2.0", method, params });
    }
    handleChunk(chunk) {
        if (this.closed)
            return;
        try {
            this.framer.push(chunk);
        }
        catch (error) {
            this.handleExit(error, true);
        }
    }
    appendStderr(chunk) {
        const tail = chunk.length >= STDERR_RETENTION_LIMIT
            ? chunk.slice(-STDERR_RETENTION_LIMIT)
            : (this.stderr + chunk).slice(-STDERR_RETENTION_LIMIT);
        const first = tail.charCodeAt(0);
        this.stderr = first >= 0xdc00 && first <= 0xdfff ? tail.slice(1) : tail;
    }
    handleLine(line) {
        if (this.closed)
            return;
        if (!line.trim()) {
            return;
        }
        let message;
        try {
            message = JSON.parse(line);
        }
        catch (error) {
            this.handleExit(createProtocolError(t("err.acp_jsonl_parse", { detail: error.message }), { line }));
            return;
        }
        switch (classifyMessage(message)) {
            case "request":
                this.handleServerRequest(message);
                return;
            case "response":
                this.handleResponse(message);
                return;
            case "notification":
                this.notificationHandler?.(message);
                return;
        }
    }
    handleResponse(message) {
        const pending = this.pending.get(message.id);
        if (!pending) {
            return;
        }
        this.pending.delete(message.id);
        const settlement = settleResponse(message, pending.method, () => t("err.acp_rpc_failed", { method: pending.method }));
        if ("error" in settlement) {
            if (settlement.promptFailure) {
                const terminal = "confirmed";
                promptFailureEvidence.set(settlement.error, { client: this, evidence: Object.freeze({ method: pending.method, requestId: message.id, terminal }) });
            }
            pending.reject(settlement.error);
            return;
        }
        if (settlement.promptStopReason !== undefined) {
            promptSuccessEvidence.set(settlement.result, { client: this, evidence: Object.freeze({
                    method: pending.method, requestId: message.id, stopReason: settlement.promptStopReason
                }) });
        }
        pending.resolve(settlement.result);
    }
    handleServerRequest(message) {
        if (this.closed)
            return;
        const send = (answer) => {
            this.sendMessage({ jsonrpc: "2.0", id: message.id, ...answer });
        };
        try {
            send(answerAgentRequest(message, {
                cwd: this.cwd,
                permissionHandler: this.permissionHandler,
                writeEnabled: !this.options.readOnly && this.options.clientCapabilities?.fs?.writeTextFile === true,
                onWriteDenied: () => this.writeDeniedHandler?.(t("err.perm_acp_write_denied"))
            }));
        }
        catch (error) {
            send({ error: buildJsonRpcError(-32603, error?.message ?? String(error)) });
        }
    }
    handleExit(error, failed = error != null) {
        if (this.exitResolved) {
            return;
        }
        this.exitResolved = true;
        this.closed = true;
        this.framer.close();
        this.exitError = failed ? normalizeTransportError(error) : null;
        for (const pending of this.pending.values()) {
            pending.reject(this.exitError ?? new Error(t("err.acp_connection_closed")));
        }
        this.pending.clear();
        this.resolveExit(undefined);
        void this.close().catch(() => { });
    }
    async performInitialize() {
        this.initializeResult = await this.request("initialize", {
            protocolVersion: this.options.protocolVersion ?? ACP_PROTOCOL_VERSION,
            clientCapabilities: this.options.clientCapabilities ?? DEFAULT_CLIENT_CAPABILITIES,
            clientInfo: this.options.clientInfo ?? DEFAULT_CLIENT_INFO
        });
        return this.initializeResult;
    }
    sendMessage(_message) {
        throw new Error("sendMessage must be implemented by subclasses.");
    }
    async close() {
        throw new Error("close must be implemented by subclasses.");
    }
}
class SpawnedAcpClient extends AcpClientBase {
    #stopPosixGroup = null;
    #posixChildClosed = null;
    #posixChildIsClosed = null;
    #posixClosePromise = null;
    #posixGroupIsEmpty = null;
    #posixGroupEmptyConfirmed = false;
    #posixSpawnNeverStarted = false;
    #posixAgentExit = null;
    constructor(cwd, options = {}) {
        super(cwd, options);
        this.windowsOwnedAgent = null;
        this.windowsOwnedStartup = null;
        this.windowsClosePromise = null;
        this.directAgentSpawnAttempted = false;
    }
    async initialize() {
        if (this.closed || this.closeStarted)
            throw new Error("Direct Grok agent was closed before startup.");
        const command = this.options.grokBin ?? "grok";
        const useShell = process.platform === "win32";
        const env = withoutRepositoryVariables(this.options.env ?? process.env);
        const args = ["agent", "stdio"];
        if (useShell) {
            this.windowsOwnedStartup = spawnWindowsAgent(this.cwd, command, args, {
                env,
                beforeSpawn: () => {
                    if (this.closed || this.closeStarted)
                        throw new Error("Direct Grok agent was closed before supervisor startup.");
                    this.options.onAgentOwner?.(null);
                    this.directAgentSpawnAttempted = true;
                }
            });
            this.windowsOwnedAgent = await this.windowsOwnedStartup;
            this.proc = this.windowsOwnedAgent.proc;
            if (this.proc.pid)
                this.options.onAgentOwner?.(this.proc.pid);
            if (this.closed || this.closeStarted) {
                await this.close();
                throw new Error("Direct Grok agent was closed during startup.");
            }
        }
        else {
            const spawnChild = () => {
                if (this.closed || this.closeStarted)
                    throw new Error("Direct Grok agent was closed before spawn.");
                this.options.onAgentOwner?.(null);
                this.directAgentSpawnAttempted = true;
                this.proc = childProcess.spawn(process.execPath, [`--config=${BUN_CONFIG}`, "--no-env-file", POSIX_AGENT_SUPERVISOR, command, ...args], {
                    cwd: this.cwd,
                    env,
                    stdio: ["pipe", "pipe", "pipe", "pipe"],
                    shell: false,
                    detached: true,
                    windowsHide: true
                });
                return this.proc;
            };
            spawnChild();
            const child = this.proc;
            const groupPid = child.pid;
            if (groupPid)
                this.options.onAgentOwner?.(groupPid);
            let childExited = false;
            let childClosed = false;
            let groupSignalled = false;
            let spawnObserved = false;
            let spawnError = null;
            let startedResolve;
            let startedReject;
            const started = new Promise((resolve, reject) => { startedResolve = resolve; startedReject = reject; });
            void started.catch(() => { });
            child.once("spawn", () => { spawnObserved = true; this.#posixSpawnNeverStarted = false; startedResolve(); });
            child.on("error", (error) => { spawnError ??= error; startedReject(error); this.handleExit(error); });
            for (const pipe of [child.stdin, child.stdout, child.stderr])
                pipe?.on("error", error => this.handleExit(error));
            child.stdio?.[3]?.on("error", () => { });
            child.once("exit", () => { childExited = true; });
            this.#posixChildClosed = new Promise((resolve) => {
                child.once("close", () => {
                    childClosed = true;
                    this.#posixSpawnNeverStarted = Boolean(spawnError && !spawnObserved && (!Number.isInteger(child.pid) || child.pid <= 0));
                    startedReject(spawnError ?? new Error(t("err.acp_supervisor_closed")));
                    resolve(undefined);
                });
            });
            this.#posixChildIsClosed = () => this.proc === child && childClosed;
            this.#stopPosixGroup = () => {
                if (this.proc !== child || childExited || groupSignalled || child.killed || child.exitCode !== null || child.signalCode ||
                    !Number.isInteger(groupPid) || groupPid <= 0)
                    return;
                groupSignalled = true;
                try {
                    child.stdio[3].write("stop\n");
                }
                catch { }
            };
            this.#posixGroupIsEmpty = () => {
                if (this.proc !== child || !Number.isInteger(groupPid) || groupPid <= 0)
                    return false;
                try {
                    process.kill(-groupPid, 0);
                    return false;
                }
                catch (error) {
                    return error?.code === "ESRCH";
                }
            };
            if (!child.stdin || !child.stdout || !child.stderr || !child.stdio?.[3]) {
                await withTimeout(started, DIRECT_HANDSHAKE_TIMEOUT_MS);
                throw new Error(t("err.acp_pipes_missing"));
            }
            let exitData = "";
            child.stdio[3].setEncoding("utf8");
            child.stdio[3].on("data", chunk => { if (exitData.length <= 1024)
                exitData += chunk; });
            child.stdio[3].on("end", () => {
                if (exitData.length > 1024)
                    return;
                try {
                    const value = JSON.parse(exitData);
                    if ((Number.isInteger(value.code) && value.code >= 0 && value.code <= 255 && value.signal === null) ||
                        (value.code === null && typeof value.signal === "string" && /^SIG[A-Z0-9]+$/.test(value.signal))) {
                        this.#posixAgentExit = value;
                    }
                }
                catch { }
            });
        }
        this.proc.stdout.setEncoding("utf8");
        this.proc.stderr.setEncoding("utf8");
        this.proc.stderr.on("data", (chunk) => {
            this.appendStderr(chunk);
            try {
                this.options.onStderr?.(chunk);
            }
            catch (error) {
                this.handleExit(error, true);
            }
        });
        this.proc.stdout.on("error", (error) => this.handleExit(error));
        this.proc.stderr.on("error", (error) => this.handleExit(error));
        this.proc.stdin.on("error", (error) => {
            this.handleExit(error);
        });
        this.proc.on("error", (error) => {
            this.handleExit(error);
        });
        this.proc.on("close", (code, signal) => {
            const stderr = this.stderr.trim();
            if (!this.windowsOwnedAgent && this.#posixAgentExit)
                ({ code, signal } = this.#posixAgentExit);
            const detail = code === 0
                ? null
                : createProtocolError(t("err.acp_agent_exited", {
                    cause: signal ? t("err.acp_exit_cause_signal", { signal }) : t("err.acp_exit_cause_code", { code: String(code) }),
                    detail: stderr ? `\n${stderr}` : ""
                }));
            this.handleExit(detail);
        });
        this.proc.stdout.on("data", (chunk) => this.handleChunk(chunk));
        if (this.windowsOwnedAgent)
            await this.windowsOwnedAgent.ready;
        if (this.closed || this.closeStarted)
            throw new Error("Direct Grok agent was closed before its ACP handshake.");
        await withTimeout(this.performInitialize(), DIRECT_HANDSHAKE_TIMEOUT_MS);
    }
    async close() {
        if (this.closeStarted) {
            if (this.windowsClosePromise)
                await this.windowsClosePromise;
            else if (this.#posixClosePromise)
                await this.#posixClosePromise;
            else
                await waitForExitWithTimeout(this.exitPromise, CLOSE_TIMEOUT_MS);
            return;
        }
        this.closeStarted = true;
        this.closed = true;
        this.framer.close();
        if (process.platform === "win32") {
            this.windowsClosePromise = Promise.resolve().then(async () => {
                if (!this.windowsOwnedAgent && this.windowsOwnedStartup) {
                    try {
                        this.windowsOwnedAgent = await this.windowsOwnedStartup;
                    }
                    catch { }
                }
                if (this.windowsOwnedAgent) {
                    this.proc = this.windowsOwnedAgent.proc;
                    this.proc?.stdin?.end();
                    this.closeStopUnconfirmed = !(await this.windowsOwnedAgent.close());
                }
                else {
                    this.closeStopUnconfirmed = Boolean(this.directAgentSpawnAttempted || this.proc);
                }
                if (this.closeStopUnconfirmed)
                    this.releaseUnconfirmedProcess();
            });
            await this.windowsClosePromise;
            return;
        }
        this.#posixClosePromise = Promise.resolve().then(async () => {
            const deadline = Date.now() + CLOSE_TIMEOUT_MS;
            if (this.proc && !this.proc.killed) {
                this.proc.stdin?.end();
                setTimeout(() => {
                    this.#stopPosixGroup?.();
                }, 50).unref?.();
            }
            if (this.proc)
                await waitForExitWithTimeout(this.#posixChildClosed ?? this.exitPromise, Math.max(0, deadline - Date.now()));
            if (this.#posixChildIsClosed?.()) {
                do {
                    if (this.#posixGroupIsEmpty?.()) {
                        this.#posixGroupEmptyConfirmed = true;
                        break;
                    }
                    const remaining = deadline - Date.now();
                    if (remaining <= 0)
                        break;
                    await new Promise(resolve => setTimeout(resolve, Math.min(10, remaining)));
                } while (true);
            }
            if (this.proc && !this.#posixSpawnNeverStarted && (!this.#posixChildIsClosed?.() || !this.#posixGroupEmptyConfirmed))
                this.closeStopUnconfirmed = true;
            if (this.closeStopUnconfirmed)
                this.releaseUnconfirmedProcess();
        });
        await this.#posixClosePromise;
    }
    releaseUnconfirmedProcess() {
        this.proc?.stdin?.destroy?.();
        this.proc?.stdout?.destroy?.();
        this.proc?.stderr?.destroy?.();
        this.proc?.stdio?.[3]?.destroy?.();
        this.proc?.unref?.();
    }
    sendMessage(message) {
        const line = `${JSON.stringify(message)}\n`;
        const stdin = this.proc?.stdin;
        if (!stdin) {
            throw new Error("grok agent stdin is not available.");
        }
        stdin.write(line);
    }
}
export class GrokAcpClient {
    static async connectForeground(cwd, options = {}) {
        const client = new SpawnedAcpClient(cwd, options);
        try {
            await client.initialize();
            return client;
        }
        catch (error) {
            try {
                await client.close();
            }
            catch {
                client.closeStopUnconfirmed = true;
            }
            if (client.closeStopUnconfirmed && error && typeof error === "object")
                error.turnStopUnconfirmed = true;
            throw error;
        }
    }
}
function withTimeout(promise, ms) {
    return rejectAfter(promise, ms, () => new HandshakeTimeoutError(ms));
}
