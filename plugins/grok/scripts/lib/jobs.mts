// ジョブの実行の記録と、一覧・停止・再開先の選択。
// 1 つのジョブは 1 つの companion プロセスで、前景も背景も同じ処理を 1 回だけ実行する。
// 記録は補助なので、保存に失敗しても実行と回答は止めない。
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

import { isPidInUse } from "./file-lock.mjs";
import { t } from "./i18n.mjs";
import { isAgentGone, matchProcess, readProcessKey } from "./process-identity.mjs";
import type { ProgressReporter } from "./session-config.mjs";
import {
  createJob, finishJob, holdsSession, isActive, isJobStopRequested, jobFile, listJobs, newJobId, openStore, readJob, readResult, requestJobStop, takeRequest,
  updateJob, writeRequest, type Job, type JobKind, type JobStore
} from "./state.mjs";
import { isStopRequested, requestStop } from "./stop-request.mjs";
import { shortenText } from "./text.mjs";
import { resolveWorkspaceRoot } from "./workspace.mjs";

export const HOST_SESSION_ENV = "GROK_COMPANION_SESSION_ID";
/** MCP サーバーが付ける。結果はクライアントへ直接返すので、記録を残さない。 */
export const NO_RECORD_ENV = "GROK_COMPANION_NO_RECORD";
const SUMMARY_LENGTH = 96;
const STOP_POLL_MS = 500;
// 終わらせた companion に代わって、supervisor か Windows の Job が Grok を止めるまでの時間。
const AGENT_EXIT_MS = 3000;
// 実行中の companion は、Grok の終了を確かめ終わるまでに 15 秒ほどかかることがある。
const STOP_WAIT_MS = 25000;
const scriptsDirectory = path.resolve(fileURLToPath(new URL("..", import.meta.url)));

/** 1 回の実行の結果。rendered は標準出力の本文、notes は標準エラーの行。 */
export interface Execution {
  exitStatus: number;
  payload: unknown;
  rendered: string;
  notes: string[];
  sessionId: string | null;
  summary: string;
  errorMessage: string | null;
  stopUnconfirmed: boolean;
}

export interface JobMeta {
  kind: JobKind;
  title: string;
  summary: string;
  cwd: string;
  write?: boolean;
  /** 再開する Grok のセッション。 */
  sessionId?: string | null;
}

/** 起動元のセッション。Claude Code は hook の値か自分の環境変数、Codex は CODEX_THREAD_ID で分かる。 */
export function currentHostSession(env: NodeJS.ProcessEnv = process.env): string | null {
  return env[HOST_SESSION_ENV] || env.CLAUDE_CODE_SESSION_ID || env.CODEX_THREAD_ID || null;
}

const firstLine = (text: string) => text.split(/\r?\n/).map((line) => line.trim()).find(Boolean) ?? "";

function newJob(meta: JobMeta, state: Pick<Job, "status" | "phase" | "background" | "startedAt">): Omit<Job, "createdAt" | "updatedAt"> {
  return {
    id: newJobId(meta.kind), kind: meta.kind, title: meta.title, summary: shortenText(meta.summary, SUMMARY_LENGTH), cwd: meta.cwd, write: Boolean(meta.write),
    hostSessionId: currentHostSession(), sessionId: meta.sessionId ?? null, pid: process.pid, processKey: readProcessKey(process.pid),
    completedAt: null, errorMessage: null, stopUnconfirmed: false, agent: null, ...state
  };
}

function assertNotInUse(conflict: Job | null | undefined) {
  if (!conflict) return;
  throw new Error(isActive(conflict) ? t("err.job_session_busy", { id: conflict.id }) : t("err.job_session_unconfirmed", { id: conflict.id }));
}

/** 実行の進み具合と結果を記録する。 */
class JobRecorder {
  readonly notices: string[] = [];
  private phase: string | null = null;
  private sessionId: string | null = null;
  /** まだ保存できていない変更。保存に失敗しても、次の進捗で保存し直す。 */
  private unsaved: Partial<Job> = {};
  private watcher: NodeJS.Timeout;

  constructor(readonly store: JobStore, readonly id: string) {
    const check = () => {
      if (!isJobStopRequested(store, id)) return;
      clearInterval(this.watcher);
      requestStop();
    };
    this.watcher = setInterval(check, STOP_POLL_MS);
    // 監視だけのために companion の終了を遅らせない。
    this.watcher.unref();
  }

  log(message: string) {
    const text = message.trim();
    if (!text) return;
    try { fs.appendFileSync(jobFile(this.store, this.id, "log"), `[${new Date().toISOString()}] ${text}\n`, { mode: 0o600 }); } catch { /* 進捗は参考情報。 */ }
  }

  readonly report: ProgressReporter = (update) => {
    const event = typeof update === "string" ? { message: update, phase: null } : update;
    this.log(event.message);
    const patch = this.unsaved;
    if (event.phase && event.phase !== this.phase) patch.phase = this.phase = event.phase;
    if (event.sessionId && event.sessionId !== this.sessionId) patch.sessionId = this.sessionId = event.sessionId;
    if (event.agentPid !== undefined) patch.agent = { pid: event.agentPid, processKey: event.agentPid === null ? null : readProcessKey(event.agentPid) };
    if (!Object.keys(patch).length) return;
    try {
      updateJob(this.store, this.id, patch, isActive);
      this.unsaved = {};
    } catch {
      // 終了時の保存で改めて知らせる。保存し直す前に落ちても、起動を試みたことだけは、ロックの要らない別のファイルで分かるようにする。
      if (patch.agent) try { fs.writeFileSync(jobFile(this.store, this.id, "started"), "", { mode: 0o600 }); } catch { /* 保存先そのものが使えない。 */ }
    }
  };

  private finish(final: Partial<Job>, result?: { payload: unknown; rendered: string; notes: string[] }) {
    clearInterval(this.watcher);
    try { finishJob(this.store, this.id, final, result); } catch (error) { console.error(t("job.record_failed", { detail: error?.message ?? String(error) })); }
  }

  complete(execution: Execution) {
    const status = execution.exitStatus === 0 ? "completed" : isStopRequested() ? "cancelled" : "failed";
    this.log(`Finished: ${status}.`);
    this.finish({
      status, phase: status === "completed" ? "done" : status, summary: shortenText(firstLine(execution.summary), SUMMARY_LENGTH),
      errorMessage: execution.errorMessage, stopUnconfirmed: execution.stopUnconfirmed,
      ...(execution.sessionId ? { sessionId: execution.sessionId } : {})
    }, { payload: execution.payload, rendered: execution.rendered, notes: [...this.notices, ...execution.notes] });
  }

  fail(error) {
    const status = isStopRequested() ? "cancelled" : "failed";
    const errorMessage = error?.message ?? String(error);
    this.log(`Finished: ${status}. ${errorMessage}`);
    this.finish({ status, phase: status, errorMessage, stopUnconfirmed: Boolean(error?.turnStopUnconfirmed) });
  }
}

type Run = (onProgress: ProgressReporter) => Promise<Execution>;

async function runRecorded(recorder: JobRecorder | null, run: Run, onNotice?: ProgressReporter): Promise<Execution> {
  try {
    const execution = await run((update) => {
      recorder?.report(update);
      onNotice?.(update);
    });
    recorder?.complete(execution);
    return execution;
  } catch (error) {
    recorder?.fail(error);
    throw error;
  }
}

/** この場で実行して記録する。 */
export async function runForegroundJob(meta: JobMeta, run: Run, onNotice?: ProgressReporter): Promise<Execution> {
  let recorder: JobRecorder | null = null;
  let conflict: Job | null = null;
  if (!process.env[NO_RECORD_ENV]) {
    try {
      const store = openStore(resolveWorkspaceRoot(meta.cwd));
      const job = newJob(meta, { status: "running", phase: "starting", background: false, startedAt: new Date().toISOString() });
      conflict = createJob(store, job);
      if (!conflict) recorder = new JobRecorder(store, job.id);
    } catch (error) {
      console.error(t("job.record_failed", { detail: error?.message ?? String(error) }));
    }
  }
  assertNotInUse(conflict);
  return runRecorded(recorder, run, (update) => {
    if (typeof update === "object" && update.kind) recorder?.notices.push(update.message);
    onNotice?.(update);
  });
}

/** 切り離した companion に任せ、ジョブの記録を返す。依頼は、そのプロセスが読むまでの間だけ保存する。 */
export async function startBackgroundJob(meta: JobMeta, request: unknown): Promise<{ store: JobStore; job: Job }> {
  const workspaceRoot = resolveWorkspaceRoot(meta.cwd);
  const store = openStore(workspaceRoot);
  const job = newJob(meta, { status: "queued", phase: "queued", background: true, startedAt: null });
  // 速く終わったジョブの記録を上書きしないよう、起動の前に保存する。
  assertNotInUse(createJob(store, job));
  try {
    writeRequest(store, job.id, request);
    const child = spawn(process.execPath, [
      `--config=${path.join(scriptsDirectory, "..", "config", "bunfig.toml")}`, "--no-env-file",
      path.join(scriptsDirectory, "grok-companion.mjs"), "task-worker", "--cwd", workspaceRoot, "--job-id", job.id
      // 作業フォルダーを開いたままにすると、Windows でそのフォルダーを動かせなくなる。
    ], { cwd: os.tmpdir(), detached: true, stdio: "ignore", windowsHide: true });
    await new Promise<void>((resolve, reject) => {
      child.once("spawn", resolve);
      child.once("error", reject);
    });
    child.unref();
    updateJob(store, job.id, { pid: child.pid, processKey: readProcessKey(child.pid) }, (current) => current.status === "queued");
  } catch (error) {
    finishJob(store, job.id, { status: "failed", phase: "failed", errorMessage: error?.message ?? String(error) });
    throw error;
  }
  return { store, job: readJob(store, job.id) ?? { ...job, createdAt: "", updatedAt: "" } };
}

/** 切り離した companion の本体。 */
export async function runBackgroundJob(workspaceRoot: string, id: string, execute: (request: any, onProgress: ProgressReporter) => Promise<Execution>): Promise<void> {
  const store = openStore(workspaceRoot);
  const request = takeRequest(store, id);
  const started = updateJob(store, id, {
    status: "running", phase: "starting", pid: process.pid, processKey: readProcessKey(process.pid), startedAt: new Date().toISOString()
  }, (job) => job.status === "queued" && !isJobStopRequested(store, id));
  if (!started) {
    // 始まる前に取り消された。
    finishJob(store, id, { status: "cancelled", phase: "cancelled" });
    return;
  }
  const recorder = new JobRecorder(store, id);
  if (!request) return recorder.fail(new Error(t("err.job_request_missing")));
  await runRecorded(recorder, (onProgress) => execute(request, onProgress), (update) => {
    if (typeof update === "object" && update.kind) recorder.notices.push(update.message);
  });
}

/** 一覧を返す。プロセスが消えたのに実行中のままのものは、先に失敗へ直す。終了を確かめられなかった Grok は、ここで確かめ直す。 */
export function listCurrentJobs(store: JobStore): Job[] {
  let changed = false;
  const jobs = listJobs(store);
  for (const job of jobs) {
    if (isActive(job) && matchProcess(job.pid, job.processKey) === "gone") changed = settleLostJob(store, job) || changed;
  }
  for (const job of changed ? listJobs(store) : jobs) {
    if (!isActive(job) && job.stopUnconfirmed && isAgentGone(job.agent)) changed = updateJob(store, job.id, { stopUnconfirmed: false, agent: null }, (current) => !isActive(current)) || changed;
  }
  return changed ? listJobs(store) : jobs;
}

/** Grok の起動を試みたか。試みていなければ、残っている Grok は無い。 */
const attemptedStart = (store: JobStore, job: Job) => Boolean(job.agent) || fs.existsSync(jobFile(store, job.id, "started"));

/** 回答を保存した後に落ちたものは、その結果に合わせる。 */
function settleLostJob(store: JobStore, job: Job): boolean {
  // 読んでから確かめるまでの間に、起動した companion や本人が記録を進めていれば触らない。
  const current = readJob(store, job.id);
  if (!current || !isActive(current) || current.pid !== job.pid) return true;
  const saved = readResult(store, job.id)?.final;
  return finishJob(store, job.id, saved ?? { status: "failed", phase: "failed", errorMessage: t("job.process_gone"), stopUnconfirmed: attemptedStart(store, current) });
}

/** 起動元のセッションが分かるときは、そのセッションのジョブだけにする。 */
export function currentSessionJobs(jobs: Job[], session = currentHostSession()): Job[] {
  return session ? jobs.filter((job) => job.hostSessionId === session) : jobs;
}

/** id の全体か先頭で 1 件を選ぶ。 */
export function findJob(jobs: Job[], reference: string): Job {
  const exact = jobs.find((job) => job.id === reference);
  if (exact) return exact;
  const matches = jobs.filter((job) => job.id.startsWith(reference));
  if (matches.length > 1) throw new Error(t("err.job_ambiguous", { id: reference }));
  if (!matches.length) throw new Error(t("err.job_not_found", { id: reference }));
  return matches[0];
}

export function selectFinishedJob(jobs: Job[], reference: string): Job {
  const scoped = reference ? [] : currentSessionJobs(jobs);
  const job = reference ? findJob(jobs, reference) : scoped.find((item) => !isActive(item)) ?? scoped[0];
  if (!job) throw new Error(t("err.job_none_finished"));
  if (isActive(job)) throw new Error(t("err.job_still_running", { id: job.id }));
  return job;
}

export function selectCancelableJob(jobs: Job[], reference: string): Job {
  const active = jobs.filter(isActive);
  if (reference) return findJob(active, reference);
  const scoped = currentSessionJobs(active);
  if (scoped.length > 1) throw new Error(t("err.job_cancel_ambiguous"));
  if (!scoped.length) throw new Error(t("err.job_none_active"));
  return scoped[0];
}

/** 最新の task。停止時レビューの分は含めない。 */
const latestTask = (jobs: Job[]) => currentSessionJobs(jobs).find((job) => job.kind === "task" && (isActive(job) || job.sessionId)) ?? null;

/** 最新の task を続けられるときだけ返す。 */
export function findResumableTask(jobs: Job[]): Job | null {
  const latest = latestTask(jobs);
  return latest && !isActive(latest) && !jobs.some((job) => holdsSession(job, latest.sessionId)) ? latest : null;
}

/** 再開する task を決める。このワークスペースで記録したものだけを対象にし、Grok が終わったと確かめられないものは続けない。 */
export function selectResumableTask(jobs: Job[], reference: string | null): Job {
  const tasks = jobs.filter((job) => job.kind === "task");
  const selected = reference ? tasks.find((job) => job.sessionId === reference) ?? findJob(tasks, reference) : latestTask(tasks);
  if (!selected) throw new Error(t("err.job_none_resumable"));
  assertNotInUse(isActive(selected) ? selected : jobs.find((job) => holdsSession(job, selected.sessionId)));
  if (!selected.sessionId) throw new Error(t("err.job_none_resumable"));
  return selected;
}

export interface StopOutcome {
  /** ジョブが停止の要求を受け取り、自分で後始末を終えた。 */
  acknowledged: boolean;
  job: Job;
}

/**
 * ジョブを止める。まず停止を求めて Grok の終了まで任せ、応じなければ、記録と同じプロセスだと確かめてから終わらせる。
 * そのとき Grok は supervisor か Windows の Job が続けて止めるので、残っていないかを少しの間だけ確かめる。
 */
export async function stopJob(store: JobStore, job: Job, waitMs = STOP_WAIT_MS): Promise<StopOutcome> {
  requestJobStop(store, job.id);
  const deadline = Date.now() + waitMs;
  let current = readJob(store, job.id);
  while (current && isActive(current) && Date.now() < deadline) {
    // プロセスが消えていれば、待っても記録は進まない。消える直前に保存した分だけ読み直す。
    const vanished = !isPidInUse(current.pid);
    await delay(200);
    current = readJob(store, job.id);
    if (vanished && current && !isPidInUse(current.pid)) break;
  }
  if (!current) throw new Error(t("err.job_not_found", { id: job.id }));
  if (!isActive(current)) return { acknowledged: true, job: current };

  const match = matchProcess(current.pid, current.processKey);
  if (match === "unknown") throw new Error(t("err.job_unverified_process", { id: job.id, pid: current.pid ?? "-" }));
  if (match === "same") {
    try { process.kill(current.pid, "SIGKILL"); } catch (error) { if (error?.code !== "ESRCH") throw error; }
    for (const limit = Date.now() + 5000; matchProcess(current.pid, current.processKey) === "same";) {
      if (Date.now() >= limit) throw new Error(t("err.job_still_alive", { id: job.id, pid: current.pid }));
      await delay(100);
    }
  }
  // 終わらせるまでの間に Grok を起動していることがある。
  current = readJob(store, job.id) ?? current;
  const saved = readResult(store, job.id)?.final;
  for (const limit = Date.now() + AGENT_EXIT_MS; current.agent && Date.now() < limit && !isAgentGone(current.agent);) await delay(100);
  finishJob(store, job.id, saved ?? { status: "cancelled", phase: "cancelled", errorMessage: t("job.cancelled_by_user"), stopUnconfirmed: attemptedStart(store, current) && !isAgentGone(current.agent) });
  return { acknowledged: false, job: readJob(store, job.id) ?? current };
}
