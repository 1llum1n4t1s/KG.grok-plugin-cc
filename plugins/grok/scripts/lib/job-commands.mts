// status・result・cancel・task-resume-candidate の処理。引数の解釈は companion が行う。
import { setTimeout as delay } from "node:timers/promises";

import { t } from "./i18n.mjs";
import { describeJob, renderCancel, renderJobStatus, renderStatus, renderStoredResult } from "./job-render.mjs";
import { currentHostSession, currentSessionJobs, findJob, findResumableTask, listCurrentJobs, selectCancelableJob, selectFinishedJob, stopJob } from "./jobs.mjs";
import { isActive, isReviewGateEnabled, listJobs, openAllStores, openStore, readResult, removeJob } from "./state.mjs";
import { resolveWorkspaceRoot } from "./workspace.mjs";

const DEFAULT_WAIT_MS = 240000;
const POLL_MS = 2000;
const MAX_RECENT = 8;

export interface CommandOutput {
  payload: unknown;
  rendered: string;
  notes?: string[];
}

export async function statusCommand(cwd: string, reference: string, options: { wait?: boolean; timeoutMs?: number; all?: boolean }): Promise<CommandOutput> {
  const workspaceRoot = resolveWorkspaceRoot(cwd);
  const store = openStore(workspaceRoot);
  const reviewGateEnabled = isReviewGateEnabled(store);
  if (!reference) {
    if (options.wait) throw new Error(t("err.job_wait_needs_id"));
    const all = listCurrentJobs(store);
    const jobs = (options.all ? all : currentSessionJobs(all)).map((job) => describeJob(store, job));
    const finished = jobs.filter((job) => !isActive(job));
    const report = { workspaceRoot, reviewGateEnabled, running: jobs.filter(isActive), latestFinished: finished[0] ?? null, recent: options.all ? finished.slice(1) : finished.slice(1, MAX_RECENT) };
    return { payload: report, rendered: renderStatus(report) };
  }
  const timeoutMs = options.timeoutMs ?? DEFAULT_WAIT_MS;
  const deadline = Date.now() + timeoutMs;
  let job = findJob(listCurrentJobs(store), reference);
  while (options.wait && isActive(job) && Date.now() < deadline) {
    await delay(Math.min(POLL_MS, Math.max(1, deadline - Date.now())));
    job = findJob(listCurrentJobs(store), job.id);
  }
  const waitTimedOut = Boolean(options.wait) && isActive(job);
  const described = describeJob(store, job);
  return { payload: { workspaceRoot, job: described, ...(options.wait ? { waitTimedOut, timeoutMs } : {}) }, rendered: renderJobStatus(described, waitTimedOut) };
}

export function resultCommand(cwd: string, reference: string): CommandOutput {
  const store = openStore(resolveWorkspaceRoot(cwd));
  const job = selectFinishedJob(listCurrentJobs(store), reference);
  const stored = readResult(store, job.id);
  const described = describeJob(store, job);
  return { payload: { job: described, result: stored?.payload ?? null, notes: stored?.notes ?? [] }, rendered: renderStoredResult(described, stored), notes: stored?.notes };
}

export async function cancelCommand(cwd: string, reference: string): Promise<CommandOutput> {
  const store = openStore(resolveWorkspaceRoot(cwd));
  const jobs = listCurrentJobs(store);
  const exact = reference ? jobs.find((job) => job.id === reference) : undefined;
  if (exact && !isActive(exact)) throw finishedFirst(exact.id);
  const outcome = await stopJob(store, selectCancelableJob(jobs, reference));
  const { job } = outcome;
  if (job.status !== "cancelled") throw finishedFirst(job.id);
  return { payload: { jobId: job.id, status: job.status, title: job.title, stopAcknowledged: outcome.acknowledged, stopUnconfirmed: job.stopUnconfirmed }, rendered: renderCancel(outcome) };
}

const finishedFirst = (id: string) => new Error(t("job.finished_first", { id }));

export function resumeCandidateCommand(cwd: string): CommandOutput {
  const store = openStore(resolveWorkspaceRoot(cwd));
  const job = findResumableTask(listCurrentJobs(store));
  const candidate = job && { id: job.id, status: job.status, title: job.title, summary: job.summary, write: job.write, sessionId: job.sessionId, completedAt: job.completedAt, updatedAt: job.updatedAt };
  return {
    payload: { available: Boolean(job), sessionId: currentHostSession(), candidate },
    rendered: job ? t("job.resumable", { id: job.id, status: job.status }) : t("job.not_resumable")
  };
}

/** 終わったセッションのジョブを、別のワークスペースで始めたものも含めて止め、記録を消す。止められなかったものは、後から見つけられるように残す。 */
export async function endSession(session: string): Promise<void> {
  const jobs = openAllStores().flatMap((store) => listJobs(store).filter((job) => job.hostSessionId === session).map((job) => ({ store, job })));
  await Promise.allSettled(jobs.map(async ({ store, job }) => {
    if (isActive(job)) await stopJob(store, job);
    // Grok が残っているかもしれないセッションを、別の記録から再開させない。
    if (!listCurrentJobs(store).find((current) => current.id === job.id)?.stopUnconfirmed) removeJob(store, job.id);
  }));
}
