// ワークスペースごとの設定とジョブの記録。リポジトリの外の、利用者だけが読める場所に置く。
//   <データ領域>/grok-state/<フォルダー名>-<ハッシュ>/
//     config.json               停止時レビューの有効・無効
//     jobs/<id>.json            一覧に使う記録
//     jobs/<id>.result.json     回答と、終了時の記録
//     jobs/<id>.request.json    背景ジョブへの依頼。ジョブが読んだ直後に消す
//     jobs/<id>.log             進捗
//     jobs/<id>.stop            停止の要求
//     jobs/<id>.started         Grok の起動を試みたが、記録へ保存できなかった印
// 記録は 1 件ずつ別のファイルなので、壊れたものがあってもほかのジョブは読める。
import { createHash, randomBytes, randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { retryBusy, withFileLock } from "./file-lock.mjs";
import { t } from "./i18n.mjs";
/** SessionStart の hook が Bash の環境へ渡す名前。CLAUDE_PLUGIN_DATA のままでは、ほかのプラグインの値と入れ替わる。 */
export const DATA_DIR_ENV = "GROK_COMPANION_PLUGIN_DATA";
const MAX_JOBS = 50;
const ORPHAN_AGE_MS = 60 * 60 * 1000;
const JOB_ID = /^[a-z]+-[a-z0-9]{6,12}-[a-z0-9]{6}$/;
// 片付けで消してよい、この仕組みが作る名前。ほかのファイルには触らない。
const JOB_FILE = /^([a-z]+-[a-z0-9]{6,12}-[a-z0-9]{6})\.(?:json|result\.json|request\.json|log|stop|started)$/;
const TEMPORARY_FILE = /^(?:config\.json|state\.lock|[a-z]+-[a-z0-9]{6,12}-[a-z0-9]{6}\.(?:result\.|request\.)?json)\.[0-9a-f-]{36}\.tmp$/;
const STORE_NAME = /-[0-9a-f]{16}$/;
const STATUSES = ["queued", "running", "completed", "failed", "cancelled"];
export const isActive = (job) => job?.status === "queued" || job?.status === "running";
function dataRoot(env) {
    const configured = env[DATA_DIR_ENV] || env.CLAUDE_PLUGIN_DATA || env.PLUGIN_DATA;
    return configured ? { root: path.join(configured, "grok-state"), shared: false } : { root: path.join(os.tmpdir(), "grok-companion"), shared: true };
}
/** 一時ディレクトリは POSIX では共有なので、ほかの利用者が作ったものを使わない。 */
function assertPrivateRoot(root) {
    const stats = process.getuid ? fs.lstatSync(root, { throwIfNoEntry: false }) : undefined;
    if (!stats)
        return;
    if (!stats.isDirectory() || stats.uid !== process.getuid())
        throw new Error(t("err.job_state_owner", { path: root, variable: DATA_DIR_ENV }));
    if (stats.mode & 0o077)
        fs.chmodSync(root, 0o700);
}
/** リンク（Windows のジャンクションを含む）の先は、別の用途のフォルダーかもしれないので、読み書きも片付けもしない。 */
function assertNotLinked(store) {
    for (const directory of [path.dirname(store.directory), store.directory, store.jobsDirectory]) {
        const stats = fs.lstatSync(directory, { throwIfNoEntry: false });
        if (stats && !stats.isDirectory())
            throw new Error(t("err.job_state_linked", { path: directory }));
    }
}
const storeAt = (directory) => ({ directory, jobsDirectory: path.join(directory, "jobs") });
/** ワークスペースの記録の場所。使えるかどうかは確かめない。 */
function locateStore(workspaceRoot, env) {
    const slug = path.basename(workspaceRoot).replace(/[^a-zA-Z0-9._-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "workspace";
    return storeAt(path.join(dataRoot(env).root, `${slug}-${createHash("sha256").update(workspaceRoot).digest("hex").slice(0, 16)}`));
}
/** ワークスペースの記録を開く。ここでは作らない。 */
export function openStore(workspaceRoot, env = process.env) {
    const { root, shared } = dataRoot(env);
    if (shared)
        assertPrivateRoot(root);
    const store = locateStore(workspaceRoot, env);
    assertNotLinked(store);
    return store;
}
/** 記録のあるすべてのワークスペース。 */
export function openAllStores(env = process.env) {
    const { root, shared } = dataRoot(env);
    if (shared)
        assertPrivateRoot(root);
    let names;
    try {
        names = fs.readdirSync(root).filter((name) => STORE_NAME.test(name));
    }
    catch {
        return [];
    }
    return names.map((name) => storeAt(path.join(root, name))).filter((store) => {
        try {
            assertNotLinked(store);
            return true;
        }
        catch {
            return false;
        }
    });
}
/** データ領域がリポジトリの中にあるとき、そのリポジトリの記録を除く。Git が返す `/` 区切りのパスを受け取る。 */
export function withoutOwnState(workspaceRoot, names, env = process.env) {
    let prefix;
    try {
        const root = fs.realpathSync.native(workspaceRoot);
        const relative = path.relative(root, fs.realpathSync.native(locateStore(root, env).directory));
        if (!relative || relative.startsWith("..") || path.isAbsolute(relative))
            return names;
        prefix = `${relative.split(path.sep).join("/")}/`;
    }
    catch {
        // まだ記録が無い。
        return names;
    }
    return names.filter((name) => !name.startsWith(prefix));
}
function writeAtomic(store, file, value) {
    const temporary = path.join(store.directory, `${path.basename(file)}.${randomUUID()}.tmp`);
    try {
        fs.writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
        retryBusy(() => fs.renameSync(temporary, file));
    }
    catch (error) {
        fs.rmSync(temporary, { force: true });
        throw error;
    }
}
function locked(store, action) {
    fs.mkdirSync(store.jobsDirectory, { recursive: true, mode: 0o700 });
    assertNotLinked(store);
    return withFileLock(path.join(store.directory, "state.lock"), action);
}
/** 無い・壊れているときは null。 */
function readJson(file) {
    try {
        return JSON.parse(retryBusy(() => fs.readFileSync(file, "utf8")));
    }
    catch {
        return null;
    }
}
/** 停止時レビューは明示的に有効にしたときだけ動かすので、読めなければ無効として扱う。 */
export function isReviewGateEnabled(store) {
    return readJson(path.join(store.directory, "config.json"))?.stopReviewGate === true;
}
export function setReviewGate(store, enabled) {
    locked(store, () => writeAtomic(store, path.join(store.directory, "config.json"), { stopReviewGate: enabled }));
}
export function newJobId(kind) {
    const prefix = { "adversarial-review": "review", "stop-gate": "gate" }[kind] ?? kind;
    return `${prefix}-${Date.now().toString(36)}-${randomBytes(3).toString("hex")}`;
}
export function jobFile(store, id, suffix) {
    if (!JOB_ID.test(id))
        throw new Error(`Invalid job id: ${id}`);
    return path.join(store.jobsDirectory, `${id}.${suffix}`);
}
export function readJob(store, id) {
    const job = readJson(jobFile(store, id, "json"));
    const valid = job && typeof job === "object" && job.id === id && STATUSES.includes(job.status) && typeof job.cwd === "string";
    return valid ? { ...job, summary: String(job.summary ?? ""), title: String(job.title ?? ""), agent: job.agent ?? null } : null;
}
function jobIds(store) {
    let names;
    try {
        names = fs.readdirSync(store.jobsDirectory);
    }
    catch {
        return [];
    }
    return names.filter((name) => name.endsWith(".json")).map((name) => name.slice(0, -".json".length)).filter((id) => JOB_ID.test(id));
}
/** 更新の新しい順。壊れた記録は飛ばす。 */
export function listJobs(store) {
    return jobIds(store).map((id) => readJob(store, id)).filter((job) => job !== null)
        .sort((left, right) => String(right.updatedAt ?? "").localeCompare(String(left.updatedAt ?? "")));
}
function removeFile(file) {
    // 残ったファイルのために、ほかの記録の保存を止めない。
    try {
        retryBusy(() => fs.rmSync(file, { force: true }), 500);
    }
    catch { /* 次の整理で消す。 */ }
}
function removeJobFiles(store, id) {
    for (const suffix of ["request.json", "result.json", "log", "stop", "started", "json"])
        removeFile(jobFile(store, id, suffix));
}
/** 上限を超えた古い記録と、この仕組みが作ったのに記録の無い残りのファイルを消す。実行中のものは取り消せなくなるので残す。 */
function prune(store) {
    const jobs = listJobs(store);
    const readable = new Set(jobs.map((job) => job.id));
    const kept = new Set(jobs.filter((job, index) => index < MAX_JOBS || isActive(job)).map((job) => job.id));
    for (const id of readable)
        if (!kept.has(id))
            removeJobFiles(store, id);
    for (const directory of [store.jobsDirectory, store.directory]) {
        for (const name of fs.readdirSync(directory)) {
            const file = path.join(directory, name);
            const jobId = JOB_FILE.exec(name)?.[1];
            const owned = directory === store.jobsDirectory ? jobId !== undefined && !kept.has(jobId) : TEMPORARY_FILE.test(name);
            const stats = owned ? fs.lstatSync(file, { throwIfNoEntry: false }) : undefined;
            if (stats?.isFile() && Date.now() - stats.mtimeMs > ORPHAN_AGE_MS)
                removeFile(file);
        }
    }
}
/** Grok のセッションを使っているか、使い終わったと確かめられていない。 */
export const holdsSession = (job, sessionId) => Boolean(sessionId) && job.sessionId === sessionId && (isActive(job) || job.stopUnconfirmed);
/** 記録を作る。同じ Grok のセッションを使っているジョブがあれば作らず、そのジョブを返す。 */
export function createJob(store, job) {
    return locked(store, () => {
        const conflict = job.sessionId ? listJobs(store).find((other) => holdsSession(other, job.sessionId)) : undefined;
        if (conflict)
            return conflict;
        const now = new Date().toISOString();
        writeAtomic(store, jobFile(store, job.id, "json"), { ...job, createdAt: now, updatedAt: now });
        prune(store);
        return null;
    });
}
/** when が認めたときだけ書き換える。書き換えたかどうかを返す。 */
export function updateJob(store, id, patch, when) {
    return locked(store, () => {
        const job = readJob(store, id);
        if (!job || !when(job))
            return false;
        writeAtomic(store, jobFile(store, id, "json"), { ...job, ...patch, updatedAt: new Date().toISOString() });
        return true;
    });
}
/** 終了した状態を書く。回答を先に保存し、依頼と停止の要求を消す。すでに終了していれば何もしない。 */
export function finishJob(store, id, final, result) {
    return locked(store, () => {
        const job = readJob(store, id);
        if (!job || !isActive(job))
            return false;
        // 終了を確かめられなかった Grok は、後から確かめられるように残す。
        const patch = { ...final, pid: null, processKey: null, agent: final.stopUnconfirmed ? job.agent : null, completedAt: final.completedAt ?? new Date().toISOString() };
        if (result)
            writeAtomic(store, jobFile(store, id, "result.json"), { ...result, final: patch });
        writeAtomic(store, jobFile(store, id, "json"), { ...job, ...patch, updatedAt: new Date().toISOString() });
        removeFile(jobFile(store, id, "request.json"));
        removeFile(jobFile(store, id, "stop"));
        return true;
    });
}
export function readResult(store, id) {
    const result = readJson(jobFile(store, id, "result.json"));
    return result && typeof result === "object" && typeof result.rendered === "string" && result.final && typeof result.final === "object"
        ? { ...result, notes: Array.isArray(result.notes) ? result.notes.map(String) : [] } : null;
}
export function writeRequest(store, id, request) {
    locked(store, () => writeAtomic(store, jobFile(store, id, "request.json"), request));
}
/** 依頼を読み、読めたかどうかにかかわらず消す。 */
export function takeRequest(store, id) {
    const file = jobFile(store, id, "request.json");
    const request = readJson(file);
    removeFile(file);
    return request;
}
export function requestJobStop(store, id) {
    locked(store, () => fs.writeFileSync(jobFile(store, id, "stop"), "", { mode: 0o600 }));
}
export const isJobStopRequested = (store, id) => fs.existsSync(jobFile(store, id, "stop"));
export function removeJob(store, id) {
    locked(store, () => removeJobFiles(store, id));
}
