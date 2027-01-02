import { createHash, randomBytes, randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { retryBusy, withFileLock } from "./file-lock.mjs";
import { t } from "./i18n.mjs";
export const DATA_DIR_ENV = "GROK_COMPANION_PLUGIN_DATA";
const MAX_JOBS = 50;
const ORPHAN_AGE_MS = 60 * 60 * 1000;
const JOB_ID = /^[a-z]+-[a-z0-9]{6,12}-[a-z0-9]{6}$/;
const JOB_FILE = /^([a-z]+-[a-z0-9]{6,12}-[a-z0-9]{6})\.(?:json|result\.json|request\.json|log|stop|started)$/;
const RECLAIM_FILE = /^state\.lock\.reclaim-[0-9a-f]{32}$/;
const TEMPORARY_FILE = /^(?:config\.json|state\.lock|[a-z]+-[a-z0-9]{6,12}-[a-z0-9]{6}\.(?:result\.|request\.)?json)\.[0-9a-f-]{36}\.tmp$/;
const STORE_NAME = /-[0-9a-f]{16}$/;
const STATUSES = ["queued", "running", "completed", "failed", "cancelled"];
export const isActive = (job) => job?.status === "queued" || job?.status === "running";
function dataRoot(env) {
    const configured = env[DATA_DIR_ENV] || env.CLAUDE_PLUGIN_DATA || env.PLUGIN_DATA;
    return configured ? { root: path.join(configured, "grok-state"), shared: false } : { root: path.join(os.tmpdir(), "grok-companion"), shared: true };
}
function assertPrivateRoot(root) {
    const stats = process.getuid ? fs.lstatSync(root, { throwIfNoEntry: false }) : undefined;
    if (!stats)
        return;
    if (!stats.isDirectory() || stats.uid !== process.getuid())
        throw new Error(t("err.job_state_owner", { path: root, variable: DATA_DIR_ENV }));
    if (stats.mode & 0o077)
        fs.chmodSync(root, 0o700);
}
function assertNotLinked(store) {
    for (const directory of [path.dirname(store.directory), store.directory, store.jobsDirectory]) {
        const stats = fs.lstatSync(directory, { throwIfNoEntry: false });
        if (stats && !stats.isDirectory())
            throw new Error(t("err.job_state_linked", { path: directory }));
    }
}
const storeAt = (directory) => ({ directory, jobsDirectory: path.join(directory, "jobs") });
function locateStore(workspaceRoot, env) {
    const slug = path.basename(workspaceRoot).replace(/[^a-zA-Z0-9._-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "workspace";
    return storeAt(path.join(dataRoot(env).root, `${slug}-${createHash("sha256").update(workspaceRoot).digest("hex").slice(0, 16)}`));
}
export function openStore(workspaceRoot, env = process.env) {
    const { root, shared } = dataRoot(env);
    if (shared)
        assertPrivateRoot(root);
    const store = locateStore(workspaceRoot, env);
    assertNotLinked(store);
    return shared ? { ...store, sharedRoot: root } : store;
}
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
    return names.map((name) => ({ ...storeAt(path.join(root, name)), ...(shared ? { sharedRoot: root } : {}) })).filter((store) => {
        try {
            assertNotLinked(store);
            return true;
        }
        catch {
            return false;
        }
    });
}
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
    if (store.sharedRoot)
        assertPrivateRoot(store.sharedRoot);
    assertNotLinked(store);
    return withFileLock(path.join(store.directory, "state.lock"), action);
}
function readJson(file) {
    try {
        return JSON.parse(retryBusy(() => fs.readFileSync(file, "utf8")));
    }
    catch {
        return null;
    }
}
export function readReviewGate(store) {
    const file = path.join(store.directory, "config.json");
    let text;
    try {
        text = retryBusy(() => fs.readFileSync(file, "utf8"));
    }
    catch (error) {
        return error?.code === "ENOENT" ? { enabled: false } : { enabled: null, detail: error.message };
    }
    let config = null;
    try {
        config = JSON.parse(text);
    }
    catch { }
    return typeof config?.stopReviewGate === "boolean" ? { enabled: config.stopReviewGate } : { enabled: null, detail: t("err.gate_config_invalid", { path: file }) };
}
export function isReviewGateEnabled(store) {
    return readReviewGate(store).enabled === true;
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
export function listJobs(store) {
    return jobIds(store).map((id) => readJob(store, id)).filter((job) => job !== null)
        .sort((left, right) => String(right.updatedAt ?? "").localeCompare(String(left.updatedAt ?? "")));
}
function removeFile(file) {
    try {
        retryBusy(() => fs.rmSync(file, { force: true }), 500);
    }
    catch { }
}
function removeJobFiles(store, id) {
    for (const suffix of ["request.json", "result.json", "log", "stop", "started", "json"])
        removeFile(jobFile(store, id, suffix));
}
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
            const owned = directory === store.jobsDirectory ? jobId !== undefined && !kept.has(jobId) : TEMPORARY_FILE.test(name) || RECLAIM_FILE.test(name);
            const stats = owned ? fs.lstatSync(file, { throwIfNoEntry: false }) : undefined;
            if (stats?.isFile() && Date.now() - stats.mtimeMs > ORPHAN_AGE_MS)
                removeFile(file);
        }
    }
}
export const holdsSession = (job, sessionId) => Boolean(sessionId) && job.sessionId === sessionId && (isActive(job) || job.stopUnconfirmed);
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
export function updateJob(store, id, patch, when) {
    return locked(store, () => {
        const job = readJob(store, id);
        if (!job || !when(job))
            return false;
        writeAtomic(store, jobFile(store, id, "json"), { ...job, ...patch, updatedAt: new Date().toISOString() });
        return true;
    });
}
export function finishJob(store, id, final, result) {
    return locked(store, () => {
        const job = readJob(store, id);
        if (!job || !isActive(job))
            return false;
        const patch = { ...final, pid: null, processKey: null, agent: final.stopUnconfirmed ? final.agent ?? job.agent : null, completedAt: final.completedAt ?? new Date().toISOString() };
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
