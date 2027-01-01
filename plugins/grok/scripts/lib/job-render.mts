// status・result・cancel の表示。id・種類・状態・段階の名前は --json と同じ識別子なので訳さない。
import fs from "node:fs";

import { gateLabel } from "./companion-logic.mjs";
import { t } from "./i18n.mjs";
import type { StopOutcome } from "./jobs.mjs";
import { isActive, jobFile, type Job, type JobStore, type StoredResult } from "./state.mjs";
import { resumeCommand } from "./transfer.mjs";

const MAX_PROGRESS_LINES = 4;
const MAX_LOG_TAIL_BYTES = 16 * 1024;

const kindLabel = (job: Job) => job.kind === "task" ? "rescue" : job.kind;

function formatElapsed(from: string | null, to: string | null): string | null {
  const seconds = Math.round(((to ? Date.parse(to) : Date.now()) - Date.parse(from ?? "")) / 1000);
  if (!Number.isFinite(seconds) || seconds < 0) return null;
  const parts = [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60];
  const first = parts.findIndex((value) => value > 0);
  return first < 0 ? "0s" : parts.map((value, index) => `${value}${"hms"[index]}`).slice(first).join(" ");
}

/** 進捗の末尾。大きなログ全体は読まない。 */
function readProgress(file: string): string[] {
  let descriptor: number;
  try {
    descriptor = fs.openSync(file, "r");
  } catch {
    return [];
  }
  try {
    const { size } = fs.fstatSync(descriptor);
    const start = Math.max(0, size - MAX_LOG_TAIL_BYTES);
    const buffer = Buffer.alloc(size - start);
    fs.readSync(descriptor, buffer, 0, buffer.length, start);
    const lines = buffer.toString("utf8").split(/\r?\n/).slice(start ? 1 : 0);
    return lines.map((line) => line.replace(/^\[[^\]]*\]\s*/, "").trim()).filter(Boolean).slice(-MAX_PROGRESS_LINES);
  } catch {
    return [];
  } finally {
    fs.closeSync(descriptor);
  }
}

/** --json と表示に使う、記録に計算した項目を足したもの。プロセスの識別に使う値は出さない。 */
export function describeJob(store: JobStore, job: Job) {
  const { processKey: _processKey, agent: _agent, ...rest } = job;
  const logFile = jobFile(store, job.id, "log");
  return {
    ...rest, kind: kindLabel(job),
    elapsed: isActive(job) ? formatElapsed(job.startedAt ?? job.createdAt, null) : null,
    duration: isActive(job) ? null : formatElapsed(job.startedAt ?? job.createdAt, job.completedAt),
    resumeCommand: job.sessionId ? resumeCommand(job.sessionId) : null,
    logFile: fs.existsSync(logFile) ? logFile : null,
    progress: isActive(job) || job.status === "failed" ? readProgress(logFile) : []
  };
}

type DescribedJob = ReturnType<typeof describeJob>;

function jobLines(job: DescribedJob, hints = false): string[] {
  const active = isActive(job);
  const lines = [
    `- ${job.id} | ${job.status} | ${job.kind} | ${job.title}`,
    job.summary && t("job.summary", { value: job.summary }),
    active && job.phase && t("job.phase", { value: job.phase }),
    job.elapsed && t("job.elapsed", { value: job.elapsed }),
    job.duration && t("job.duration", { value: job.duration }),
    job.errorMessage && job.errorMessage !== job.summary && t("job.error", { value: job.errorMessage }),
    job.stopUnconfirmed && t("diag.stop_unconfirmed"),
    job.sessionId && t("job.session", { value: job.sessionId }),
    job.resumeCommand && t("job.resume", { value: job.resumeCommand }),
    job.logFile && (active || hints || job.status === "failed") && t("job.log", { value: job.logFile }),
    hints && active && t("job.cancel_hint", { value: `/grok:cancel ${job.id}` }),
    hints && !active && t("job.result_hint", { value: `/grok:result ${job.id}` }),
    hints && job.status === "completed" && job.write && t("job.review_hint", { value: "/grok:review --wait" })
  ].filter((line): line is string => Boolean(line));
  if (job.progress.length) lines.push(t("job.progress"), ...job.progress.map((line) => `  ${line}`));
  return lines.map((line, index) => index ? `  ${line.replace(/\r?\n/g, " ")}` : line);
}

const cell = (value: string | null) => (value ?? "").replace(/\|/g, "\\|").replace(/\s+/g, " ").trim();

export function renderStatus({ reviewGateEnabled, running, latestFinished, recent }: { reviewGateEnabled: boolean; running: DescribedJob[]; latestFinished: DescribedJob | null; recent: DescribedJob[] }): string {
  const lines = [`# ${t("job.status_title")}`, "", gateLabel(reviewGateEnabled), ""];
  if (running.length) {
    lines.push(t("job.active_heading"), t("job.table_header"), "| --- | --- | --- | --- | --- | --- | --- | --- |");
    for (const job of running) {
      const actions = `/grok:status ${job.id} · /grok:cancel ${job.id}`;
      lines.push(`| ${[job.id, job.kind, job.status, job.phase, job.elapsed, job.sessionId, job.summary, actions].map(cell).join(" | ")} |`);
    }
    lines.push("", ...running.flatMap((job) => jobLines(job)), "");
  }
  if (latestFinished) lines.push(t("job.latest_heading"), ...jobLines(latestFinished), "");
  if (recent.length) lines.push(t("job.recent_heading"), ...recent.flatMap((job) => jobLines(job)), "");
  if (!running.length && !latestFinished) lines.push(t("job.none"), "");
  if (reviewGateEnabled) lines.push(t("job.gate_note"));
  return lines.join("\n").trimEnd();
}

export function renderJobStatus(job: DescribedJob, waitTimedOut = false): string {
  return [`# ${t("job.detail_title")}`, "", ...jobLines(job, true), ...(waitTimedOut ? ["", t("job.wait_timed_out", { id: job.id })] : [])].join("\n");
}

export function renderStoredResult(job: DescribedJob, stored: StoredResult | null): string {
  const reference = job.sessionId ? ["", t("job.session", { value: job.sessionId }), t("job.resume", { value: job.resumeCommand })] : [];
  // 途中で終わったものを完了した回答と取り違えないよう、状態を先に示す。
  const heading = job.status === "completed" ? [] : [...jobLines(job), ""];
  if (stored?.rendered.trim()) return [...heading, stored.rendered.trimEnd(), ...(job.status === "completed" ? reference : [])].join("\n");
  return [`# ${job.title}`, "", ...jobLines(job), "", t("job.no_result")].join("\n");
}

export function renderCancel({ job }: StopOutcome): string {
  return [
    `# ${t("job.cancel_title")}`, "", t("job.cancelled", { id: job.id }), "", `- ${job.title}`,
    ...(job.summary ? [`- ${t("job.summary", { value: job.summary })}`] : []),
    ...(job.stopUnconfirmed ? [`- ${t("diag.stop_unconfirmed")}`] : [])
  ].join("\n");
}
