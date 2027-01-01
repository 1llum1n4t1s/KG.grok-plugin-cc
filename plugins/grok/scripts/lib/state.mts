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
const STATUSES = ["queued", "running", "completed", "failed", "cancelled"] as const;

export type JobStatus = (typeof STATUSES)[number];
export type JobKind = "review" | "adversarial-review" | "audit" | "task" | "stop-gate" | "imagine" | "video" | "transfer";

/** 起動した Grok を所有するプロセス。Windows は kill-on-close の Job を持つ helper、ほかの OS はプロセスグループの先頭。 */
export interface AgentOwner {
  /** 起動の直前に null で残す。起動した直後に落ちると、null のまま残る。 */
  pid: number | null;
  processKey: string | null;
}

export interface Job {
  id: string;
  kind: JobKind;
  status: JobStatus;
  phase: string | null;
  title: string;
  summary: string;
  /** 実行した場所。再開のときに同じ場所で Grok を動かす。 */
  cwd: string;
  write: boolean;
  background: boolean;
  /** 起動元（Claude Code・Codex）のセッション。 */
  hostSessionId: string | null;
  /** Grok のセッション。 */
  sessionId: string | null;
  pid: number | null;
  /** プロセスの作成時刻。PID の使い回しを見分ける。 */
  processKey: string | null;
  createdAt: string;
  updatedAt: string;
  startedAt: string | null;
  completedAt: string | null;
  errorMessage: string | null;
  /** Grok の終了を確かめられなかった。 */
  stopUnconfirmed: boolean;
  /** 実行中か、終了を確かめられていない Grok。まだ起動していなければ null。 */
  agent: AgentOwner | null;
}

export interface StoredResult {
  payload: unknown;
  rendered: string;
  notes: string[];
  /** 記録の更新の前に落ちたときに、ここから終了時の状態を戻す。 */
  final: Partial<Job>;
}

export interface JobStore {
  directory: string;
  jobsDirectory: string;
}

export const isActive = (job: { status?: string } | null | undefined) => job?.status === "queued" || job?.status === "running";

function dataRoot(env: NodeJS.ProcessEnv): { root: string; shared: boolean } {
  const configured = env[DATA_DIR_ENV] || env.CLAUDE_PLUGIN_DATA || env.PLUGIN_DATA;
  return configured ? { root: path.join(configured, "grok-state"), shared: false } : { root: path.join(os.tmpdir(), "grok-companion"), shared: true };
}

/** 一時ディレクトリは POSIX では共有なので、ほかの利用者が作ったものを使わない。 */
function assertPrivateRoot(root: string) {
  const stats = process.getuid ? fs.lstatSync(root, { throwIfNoEntry: false }) : undefined;
  if (!stats) return;
  if (!stats.isDirectory() || stats.uid !== process.getuid()) throw new Error(t("err.job_state_owner", { path: root, variable: DATA_DIR_ENV }));
  if (stats.mode & 0o077) fs.chmodSync(root, 0o700);
}

/** リンク（Windows のジャンクションを含む）の先は、別の用途のフォルダーかもしれないので、読み書きも片付けもしない。 */
function assertNotLinked(store: JobStore) {
  for (const directory of [path.dirname(store.directory), store.directory, store.jobsDirectory]) {
    const stats = fs.lstatSync(directory, { throwIfNoEntry: false });
    if (stats && !stats.isDirectory()) throw new Error(t("err.job_state_linked", { path: directory }));
  }
}

const storeAt = (directory: string): JobStore => ({ directory, jobsDirectory: path.join(directory, "jobs") });

/** ワークスペースの記録の場所。使えるかどうかは確かめない。 */
function locateStore(workspaceRoot: string, env: NodeJS.ProcessEnv): JobStore {
  const slug = path.basename(workspaceRoot).replace(/[^a-zA-Z0-9._-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "workspace";
  return storeAt(path.join(dataRoot(env).root, `${slug}-${createHash("sha256").update(workspaceRoot).digest("hex").slice(0, 16)}`));
}

/** ワークスペースの記録を開く。ここでは作らない。 */
export function openStore(workspaceRoot: string, env: NodeJS.ProcessEnv = process.env): JobStore {
  const { root, shared } = dataRoot(env);
  if (shared) assertPrivateRoot(root);
  const store = locateStore(workspaceRoot, env);
  assertNotLinked(store);
  return store;
}

/** 記録のあるすべてのワークスペース。 */
export function openAllStores(env: NodeJS.ProcessEnv = process.env): JobStore[] {
  const { root, shared } = dataRoot(env);
  if (shared) assertPrivateRoot(root);
  let names: string[];
  try {
    names = fs.readdirSync(root).filter((name) => STORE_NAME.test(name));
  } catch {
    return [];
  }
  return names.map((name) => storeAt(path.join(root, name))).filter((store) => {
    try { assertNotLinked(store); return true; } catch { return false; }
  });
}

/** データ領域がリポジトリの中にあるとき、そのリポジトリの記録を除く。Git が返す `/` 区切りのパスを受け取る。 */
export function withoutOwnState(workspaceRoot: string, names: string[], env: NodeJS.ProcessEnv = process.env): string[] {
  let prefix: string;
  try {
    const root = fs.realpathSync.native(workspaceRoot);
    const relative = path.relative(root, fs.realpathSync.native(locateStore(root, env).directory));
    if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) return names;
    prefix = `${relative.split(path.sep).join("/")}/`;
  } catch {
    // まだ記録が無い。
    return names;
  }
  return names.filter((name) => !name.startsWith(prefix));
}

function writeAtomic(store: JobStore, file: string, value: unknown) {
  const temporary = path.join(store.directory, `${path.basename(file)}.${randomUUID()}.tmp`);
  try {
    fs.writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
    retryBusy(() => fs.renameSync(temporary, file));
  } catch (error) {
    fs.rmSync(temporary, { force: true });
    throw error;
  }
}

function locked<T>(store: JobStore, action: () => T): T {
  fs.mkdirSync(store.jobsDirectory, { recursive: true, mode: 0o700 });
  assertNotLinked(store);
  return withFileLock(path.join(store.directory, "state.lock"), action);
}

/** 無い・壊れているときは null。 */
function readJson(file: string): any {
  try {
    return JSON.parse(retryBusy(() => fs.readFileSync(file, "utf8")));
  } catch {
    return null;
  }
}

/** 停止時レビューは明示的に有効にしたときだけ動かすので、読めなければ無効として扱う。 */
export function isReviewGateEnabled(store: JobStore): boolean {
  return readJson(path.join(store.directory, "config.json"))?.stopReviewGate === true;
}

export function setReviewGate(store: JobStore, enabled: boolean) {
  locked(store, () => writeAtomic(store, path.join(store.directory, "config.json"), { stopReviewGate: enabled }));
}

export function newJobId(kind: JobKind): string {
  const prefix = { "adversarial-review": "review", "stop-gate": "gate" }[kind as string] ?? kind;
  return `${prefix}-${Date.now().toString(36)}-${randomBytes(3).toString("hex")}`;
}

type JobFile = "json" | "result.json" | "request.json" | "log" | "stop" | "started";

export function jobFile(store: JobStore, id: string, suffix: JobFile): string {
  if (!JOB_ID.test(id)) throw new Error(`Invalid job id: ${id}`);
  return path.join(store.jobsDirectory, `${id}.${suffix}`);
}

export function readJob(store: JobStore, id: string): Job | null {
  const job = readJson(jobFile(store, id, "json"));
  const valid = job && typeof job === "object" && job.id === id && STATUSES.includes(job.status) && typeof job.cwd === "string";
  return valid ? { ...job, summary: String(job.summary ?? ""), title: String(job.title ?? ""), agent: job.agent ?? null } : null;
}

function jobIds(store: JobStore): string[] {
  let names: string[];
  try {
    names = fs.readdirSync(store.jobsDirectory);
  } catch {
    return [];
  }
  return names.filter((name) => name.endsWith(".json")).map((name) => name.slice(0, -".json".length)).filter((id) => JOB_ID.test(id));
}

/** 更新の新しい順。壊れた記録は飛ばす。 */
export function listJobs(store: JobStore): Job[] {
  return jobIds(store).map((id) => readJob(store, id)).filter((job): job is Job => job !== null)
    .sort((left, right) => String(right.updatedAt ?? "").localeCompare(String(left.updatedAt ?? "")));
}

function removeFile(file: string) {
  // 残ったファイルのために、ほかの記録の保存を止めない。
  try { retryBusy(() => fs.rmSync(file, { force: true }), 500); } catch { /* 次の整理で消す。 */ }
}

function removeJobFiles(store: JobStore, id: string) {
  for (const suffix of ["request.json", "result.json", "log", "stop", "started", "json"] as const) removeFile(jobFile(store, id, suffix));
}

/** 上限を超えた古い記録と、この仕組みが作ったのに記録の無い残りのファイルを消す。実行中のものは取り消せなくなるので残す。 */
function prune(store: JobStore) {
  const jobs = listJobs(store);
  const readable = new Set(jobs.map((job) => job.id));
  const kept = new Set(jobs.filter((job, index) => index < MAX_JOBS || isActive(job)).map((job) => job.id));
  for (const id of readable) if (!kept.has(id)) removeJobFiles(store, id);
  for (const directory of [store.jobsDirectory, store.directory]) {
    for (const name of fs.readdirSync(directory)) {
      const file = path.join(directory, name);
      const jobId = JOB_FILE.exec(name)?.[1];
      const owned = directory === store.jobsDirectory ? jobId !== undefined && !kept.has(jobId) : TEMPORARY_FILE.test(name);
      const stats = owned ? fs.lstatSync(file, { throwIfNoEntry: false }) : undefined;
      if (stats?.isFile() && Date.now() - stats.mtimeMs > ORPHAN_AGE_MS) removeFile(file);
    }
  }
}

/** Grok のセッションを使っているか、使い終わったと確かめられていない。 */
export const holdsSession = (job: Job, sessionId: string | null) => Boolean(sessionId) && job.sessionId === sessionId && (isActive(job) || job.stopUnconfirmed);

/** 記録を作る。同じ Grok のセッションを使っているジョブがあれば作らず、そのジョブを返す。 */
export function createJob(store: JobStore, job: Omit<Job, "createdAt" | "updatedAt">): Job | null {
  return locked(store, () => {
    const conflict = job.sessionId ? listJobs(store).find((other) => holdsSession(other, job.sessionId)) : undefined;
    if (conflict) return conflict;
    const now = new Date().toISOString();
    writeAtomic(store, jobFile(store, job.id, "json"), { ...job, createdAt: now, updatedAt: now });
    prune(store);
    return null;
  });
}

/** when が認めたときだけ書き換える。書き換えたかどうかを返す。 */
export function updateJob(store: JobStore, id: string, patch: Partial<Job>, when: (job: Job) => boolean): boolean {
  return locked(store, () => {
    const job = readJob(store, id);
    if (!job || !when(job)) return false;
    writeAtomic(store, jobFile(store, id, "json"), { ...job, ...patch, updatedAt: new Date().toISOString() });
    return true;
  });
}

/** 終了した状態を書く。回答を先に保存し、依頼と停止の要求を消す。すでに終了していれば何もしない。 */
export function finishJob(store: JobStore, id: string, final: Partial<Job>, result?: Omit<StoredResult, "final">): boolean {
  return locked(store, () => {
    const job = readJob(store, id);
    if (!job || !isActive(job)) return false;
    // 終了を確かめられなかった Grok は、後から確かめられるように残す。
    const patch = { ...final, pid: null, processKey: null, agent: final.stopUnconfirmed ? job.agent : null, completedAt: final.completedAt ?? new Date().toISOString() };
    if (result) writeAtomic(store, jobFile(store, id, "result.json"), { ...result, final: patch });
    writeAtomic(store, jobFile(store, id, "json"), { ...job, ...patch, updatedAt: new Date().toISOString() });
    removeFile(jobFile(store, id, "request.json"));
    removeFile(jobFile(store, id, "stop"));
    return true;
  });
}

export function readResult(store: JobStore, id: string): StoredResult | null {
  const result = readJson(jobFile(store, id, "result.json"));
  return result && typeof result === "object" && typeof result.rendered === "string" && result.final && typeof result.final === "object"
    ? { ...result, notes: Array.isArray(result.notes) ? result.notes.map(String) : [] } : null;
}

export function writeRequest(store: JobStore, id: string, request: unknown) {
  locked(store, () => writeAtomic(store, jobFile(store, id, "request.json"), request));
}

/** 依頼を読み、読めたかどうかにかかわらず消す。 */
export function takeRequest(store: JobStore, id: string): any {
  const file = jobFile(store, id, "request.json");
  const request = readJson(file);
  removeFile(file);
  return request;
}

export function requestJobStop(store: JobStore, id: string) {
  locked(store, () => fs.writeFileSync(jobFile(store, id, "stop"), "", { mode: 0o600 }));
}

export const isJobStopRequested = (store: JobStore, id: string) => fs.existsSync(jobFile(store, id, "stop"));

export function removeJob(store: JobStore, id: string) {
  locked(store, () => removeJobFiles(store, id));
}
