// Claude の会話を新しい Grok のセッションへ渡す。
import fs from "node:fs";
import path from "node:path";

import { fitTranscript, readTranscriptMessages } from "./claude-transcript.mjs";
import { t } from "./i18n.mjs";
import type { Execution } from "./jobs.mjs";
import { interpolateTemplate, loadPromptTemplate } from "./prompts.mjs";
import { executeTask, pluginRoot } from "./runs.mjs";
import type { ProgressReporter } from "./session-config.mjs";

export interface TransferRequest {
  cwd: string;
  /** 範囲を確かめ済みの、記録の実体の場所。 */
  sourcePath: string;
  model?: string;
  effort?: string;
}

export const resumeCommand = (sessionId: string) => `grok --resume ${sessionId}`;

/** 読み取り専用の 1 回の依頼として文章を渡す。 */
export async function executeTransfer(request: TransferRequest, onProgress: ProgressReporter): Promise<Execution> {
  const messages = readTranscriptMessages(fs.readFileSync(request.sourcePath, "utf8"));
  if (!messages.length) throw new Error(t("err.transfer_empty", { path: request.sourcePath }));
  const transcript = fitTranscript(messages);
  const omission = [
    ...(transcript.omitted ? [`The ${transcript.omitted} oldest messages were omitted because of the size limit.`] : []),
    ...(transcript.truncated ? ["The beginning of the first message below was omitted because of the size limit."] : [])
  ].join(" ") || "No messages were omitted because of the size limit.";
  const prompt = interpolateTemplate(loadPromptTemplate(pluginRoot, "transfer"), { OMISSION_NOTE: omission, TRANSCRIPT: transcript.text });
  const run = await executeTask({ cwd: request.cwd, prompt, model: request.model, effort: request.effort, write: false }, onProgress);
  // 渡し終えたかどうかだけが成否を決める。受け取ったという返事が空でもセッションは続けられる。
  const result = run.payload as { status: string; sessionId: string | null; error: { classification?: string } | null };
  const delivered = Boolean(result.sessionId) && (run.exitStatus === 0 || result.error?.classification === "empty-answer");
  const source = { sourcePath: request.sourcePath, claudeSessionId: path.basename(request.sourcePath, ".jsonl"), messageCount: transcript.included, omittedMessages: transcript.omitted, truncated: transcript.truncated };
  if (!delivered) return { ...run, payload: { ...result, ...source } };
  const command = resumeCommand(result.sessionId);
  return {
    ...run,
    exitStatus: 0,
    errorMessage: null,
    payload: { sessionId: result.sessionId, resumeCommand: command, ...source },
    rendered: [
      t("transfer.done", { count: transcript.included, id: result.sessionId }),
      ...(transcript.omitted || transcript.truncated ? [t("transfer.omitted", { count: transcript.omitted })] : []),
      t("job.resume", { value: command })
    ].join("\n"),
    notes: [],
    summary: t("transfer.done", { count: transcript.included, id: result.sessionId })
  };
}
