/**
 * Grok Build の `grok agent stdio` が話す ACP (Agent Client Protocol) クライアント。
 *
 * 本家 codex-plugin-cc の app-server.mjs（Codex 独自 JSON-RPC）を置き換えたもの。
 * JSON-RPC のフレーミングと保留リクエスト管理は本家の構造をそのまま引き継ぎ、
 * 以下の ACP 固有の差分を足している。
 *
 *   1. initialize のパラメータが {protocolVersion, clientCapabilities} である
 *   2. ACP には `initialized` 通知がない（LSP 由来の作法を持たない）
 *   3. agent → client 方向のリクエストが実在する
 *      （session/request_permission, fs/read_text_file, fs/write_text_file）
 *      本家 Codex 版はここを一律 -32601 で突き返していたが、ACP では応答しないと
 *      エージェントの実行が止まるため、ハンドラを差し込めるようにしている。
 *
 */
import fs from "node:fs";
import process from "node:process";
import { fileURLToPath } from "node:url";
import childProcess from "node:child_process";
import { spawnWindowsAgent } from "./windows-agent.mjs";
import { JsonlFramer } from "./jsonl.mjs";
import { t } from "./i18n.mjs";
import { answerAgentRequest, buildJsonRpcError } from "./acp-requests.mjs";
import { classifyMessage, createProtocolError, settleResponse } from "./acp-messages.mjs";
import { rejectAfter, waitForExitWithTimeout } from "./timeouts.mjs";
export { containWorkspacePath, createAllowAllPermissionResponder, createReadOnlyPermissionResponder } from "./acp-requests.mjs";
const PLUGIN_MANIFEST_URL = new URL("../../.codex-plugin/plugin.json", import.meta.url);
const PLUGIN_MANIFEST = JSON.parse(fs.readFileSync(PLUGIN_MANIFEST_URL, "utf8"));
const POSIX_AGENT_SUPERVISOR = fileURLToPath(new URL("./posix-agent-supervisor.mjs", import.meta.url));
// 監督の Bun は作業対象を cwd に起動するため、対象の bunfig.toml（preload）を読ませない。
const BUN_CONFIG = fileURLToPath(new URL("../../config/bunfig.toml", import.meta.url));
const promptFailureEvidence = new WeakMap();
const promptSuccessEvidence = new WeakMap();
/** 実際の prompt RPC 応答を受けた時点の停止・未送信証拠を返す。 */
export function getAcpPromptFailureEvidence(error, client) {
    if (!error || typeof error !== "object")
        return null;
    const record = promptFailureEvidence.get(error);
    return record && record.client === client ? record.evidence : null;
}
/** 実際の prompt RPC 成功応答と、受信時の終了理由を返す。 */
export function getAcpPromptSuccessEvidence(response, client) {
    if (!response || typeof response !== "object")
        return null;
    const record = promptSuccessEvidence.get(response);
    return record && record.client === client ? record.evidence : null;
}
/** ACP のプロトコル版。grok 0.2.x は 1 を返す。 */
const ACP_PROTOCOL_VERSION = 1;
const DIRECT_HANDSHAKE_TIMEOUT_MS = 10_000;
const CONTROL_RPC_TIMEOUT_MS = 30_000;
const CLOSE_TIMEOUT_MS = 1_000;
// 前景の単一セッション中に stderr が増え続けても、直近の診断だけを最大64K UTF-16コード単位で保持する。
const STDERR_RETENTION_LIMIT = 65_536;
/** callback / transport 由来の例外を、agent の RPC 応答証拠と混同しない。 */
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
/**
 * 既定のクライアント能力。
 *
 * fs.readTextFile / writeTextFile を false で申告すると、Grok は自前の
 * ファイルツールで読み書きするため、こちら側へファイル I/O の逆リクエストが
 * 飛んでこない。レビュー用途では Grok に直接読ませたいので false を既定にする。
 * 呼び出し側が true にした場合は handleServerRequest が実ファイルを扱う。
 *
 */
const DEFAULT_CLIENT_CAPABILITIES = {
    fs: { readTextFile: false, writeTextFile: false },
    terminal: false
};
/**
 * shell 経由で起動するとき、空白を含むパスが複数の引数に割れないよう囲う。
 * すでに囲われている場合と、空白が無い場合はそのまま返す。
 */
export function quoteIfNeeded(command) {
    const value = String(command ?? "");
    if (!/\s/.test(value) || /^".*"$/.test(value)) {
        return value;
    }
    return `"${value}"`;
}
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
        /** initialize の応答。モデル一覧や capabilities の確認に使う。 */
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
            // 通知処理の I/O 失敗も接続を閉じ、未完了の要求へ元の原因を返す。
            this.handleExit(error, true);
        }
    }
    appendStderr(chunk) {
        const tail = chunk.length >= STDERR_RETENTION_LIMIT
            ? chunk.slice(-STDERR_RETENTION_LIMIT)
            : (this.stderr + chunk).slice(-STDERR_RETENTION_LIMIT);
        // 切断位置がサロゲートペアの途中なら、不完全な先頭だけを除く。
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
    /** 保留中の要求へ応答を渡す。session/prompt の応答には、受信時点の証拠を結び付ける。 */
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
    /**
     * agent → client 方向のリクエストに応答する。
     * 応答しないとエージェント側のターンが待ち続けて固まるため、処理の失敗も -32603 で返す。
     */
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
    /**
     * ACP のハンドシェイク。Grok 版と違い `initialized` 通知は送らない。
     */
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
        // Windows では shell が要る。PATH / PATHEXT の解決に加えて、
        // `.cmd` / `.bat` は shell 無しでは起動できないため。
        // ここで `process.env.SHELL` を使ってはいけない。Git Bash 環境では
        // bash が選ばれ、`C:\Users\...` のバックスラッシュをエスケープとして
        // 食って `C:Users...` に化ける。`true` なら cmd.exe が使われる。
        const useShell = process.platform === "win32";
        const args = ["agent", "stdio"];
        // shell 有効のまま引数配列を渡すと Node 24 以降が DEP0190 を stderr へ出し、
        // ホストが統合する出力に混ざる。shell のときは 1 本の文字列へ畳む。
        if (useShell) {
            this.windowsOwnedStartup = spawnWindowsAgent(this.cwd, quoteIfNeeded(command), args, {
                env: this.options.env ?? process.env,
                beforeSpawn: () => {
                    if (this.closed || this.closeStarted)
                        throw new Error("Direct Grok agent was closed before supervisor startup.");
                    this.directAgentSpawnAttempted = true;
                }
            });
            this.windowsOwnedAgent = await this.windowsOwnedStartup;
            this.proc = this.windowsOwnedAgent.proc;
            if (this.closed || this.closeStarted) {
                await this.close();
                throw new Error("Direct Grok agent was closed during startup.");
            }
        }
        else {
            const spawnChild = () => {
                if (this.closed || this.closeStarted)
                    throw new Error("Direct Grok agent was closed before spawn.");
                this.directAgentSpawnAttempted = true;
                this.proc = childProcess.spawn(process.execPath, [...("bun" in process.versions ? [`--config=${BUN_CONFIG}`, "--no-env-file"] : []), POSIX_AGENT_SUPERVISOR, command, ...args], {
                    cwd: this.cwd,
                    env: this.options.env ?? process.env,
                    stdio: ["pipe", "pipe", "pipe", "pipe"],
                    shell: false,
                    detached: true,
                    windowsHide: true
                });
                return this.proc;
            };
            spawnChild();
            // PIDだけを受け取る停止APIを作らず、このspawnの直子だけをclosureに固定する。
            const child = this.proc;
            const groupPid = child.pid;
            let childExited = false;
            let childClosed = false;
            let groupSignalled = false;
            let spawnObserved = false;
            let spawnError = null;
            let startedResolve;
            let startedReject;
            const started = new Promise((resolve, reject) => { startedResolve = resolve; startedReject = reject; });
            // 正常pipe経路は起動待ちを要求しないが、errorの未処理rejectionは作らない。
            void started.catch(() => { });
            child.once("spawn", () => { spawnObserved = true; this.#posixSpawnNeverStarted = false; startedResolve(); });
            child.on("error", (error) => { spawnError ??= error; startedReject(error); this.handleExit(error); });
            for (const pipe of [child.stdin, child.stdout, child.stderr])
                pipe?.on("error", error => this.handleExit(error));
            // 制御 pipe の error で未処理例外にしない。pipe 欠落の検査より前に一度だけ登録する。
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
                    // spawn時の同じ通信路にだけ要求し、PIDを使う停止へfallbackしない。
                    child.stdio[3].write("stop\n");
                }
                catch { /* 後の停止証拠だけで判定する */ }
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
                // Bunのspawn失敗は全pipeがnullになり得る。元のspawn errorを優先する。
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
                catch { /* 不完全な証拠は supervisor の終了状態を使う。 */ }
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
        // write() 後の EPIPE 等は ChildProcess ではなく stdin stream に届く。
        this.proc.stdin.on("error", (error) => {
            this.handleExit(error);
        });
        this.proc.on("error", (error) => {
            this.handleExit(error);
        });
        // exit時点ではstdioに未読データが残り得る。最終応答と診断をdrainしてから確定する。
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
        // guard 違反時も先に子の所有・終了監視を登録し、呼出元の close へ渡す。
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
            // hookから同期closeされても、monitor代入と起動gateの確定を先に終える。
            this.windowsClosePromise = Promise.resolve().then(async () => {
                if (!this.windowsOwnedAgent && this.windowsOwnedStartup) {
                    try {
                        this.windowsOwnedAgent = await this.windowsOwnedStartup;
                    }
                    catch { /* 終了証拠は推測しない */ }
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
        // 同期closeが登録callback内で再入しても、ownerの代入を先に完了する。
        this.#posixClosePromise = Promise.resolve().then(async () => {
            const deadline = Date.now() + CLOSE_TIMEOUT_MS;
            if (this.proc && !this.proc.killed) {
                this.proc.stdin?.end();
                setTimeout(() => {
                    // 猶予後も同じchildのfd 3へ要求し、PID/PGIDを停止権限に使わない。
                    this.#stopPosixGroup?.();
                }, 50).unref?.();
            }
            // protocol fatalもexitPromiseを解決するため、実子のstdio closeを別に待つ。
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
