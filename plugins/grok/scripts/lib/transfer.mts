import fs from "node:fs";
import path from "node:path";

import { fitTranscript, readTranscriptMessages } from "./claude-transcript.mjs";
import { t } from "./i18n.mjs";
import type { Execution } from "./jobs.mjs";
import { createBoundary, interpolateTemplate, loadPromptTemplate } from "./prompts.mjs";
import { executeTask, pluginRoot } from "./runs.mjs";
import type { ProgressReporter } from "./session-config.mjs";

export interface TransferRequest {
  cwd: string;
  sourcePath: string;
  model?: string;
  effort?: string;
}

export const resumeCommand = (sessionId: string) => `grok --resume ${sessionId}`;

export async function executeTransfer(request: TransferRequest, onProgress: ProgressReporter): Promise<Execution> {
  const skipped = { brokenLines: 0, nonTextMessages: 0, unclosedInjections: 0 };
  const messages = readTranscriptMessages(fs.readFileSync(request.sourcePath, "utf8"), skipped);
  if (!messages.length) throw new Error(t("err.transfer_empty", { path: request.sourcePath }));
  const transcript = fitTranscript(messages);
  const skippedNotes = [
    ...(skipped.brokenLines ? [t("transfer.skipped_broken", { count: skipped.brokenLines })] : []),
    ...(skipped.nonTextMessages ? [t("transfer.skipped_nontext", { count: skipped.nonTextMessages })] : []),
    ...(skipped.unclosedInjections ? [t("transfer.skipped_unclosed", { count: skipped.unclosedInjections })] : [])
  ];
  const omission = [
    ...(skipped.brokenLines ? [`${skipped.brokenLines} unreadable lines of the transcript were left out.`] : []),
    ...(skipped.nonTextMessages ? [`${skipped.nonTextMessages} messages without text (such as images) were left out.`] : []),
    ...(skipped.unclosedInjections ? [`${skipped.unclosedInjections} unclosed injected parts or tags in the middle of a line were removed as possible injected text.`] : []),
    ...(transcript.omitted ? [`The ${transcript.omitted} oldest messages were omitted because of the size limit.`] : []),
    ...(transcript.truncated ? ["The beginning of the first message below was omitted because of the size limit."] : [])
  ].join(" ") || "No messages were omitted because of the size limit.";
  const prompt = interpolateTemplate(loadPromptTemplate(pluginRoot, "transfer"), { OMISSION_NOTE: omission, TRANSCRIPT: transcript.text, BOUNDARY: createBoundary(transcript.text) });
  const run = await executeTask({ cwd: request.cwd, prompt, model: request.model, effort: request.effort, write: false }, onProgress);
  const result = run.payload as { status: string; sessionId: string | null; error: { classification?: string } | null };
  const delivered = Boolean(result.sessionId) && (run.exitStatus === 0 || result.error?.classification === "empty-answer");
  const source = { sourcePath: request.sourcePath, claudeSessionId: path.basename(request.sourcePath, ".jsonl"), messageCount: transcript.included, omittedMessages: transcript.omitted, truncated: transcript.truncated, ...skipped };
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
      ...skippedNotes,
      t("job.resume", { value: command })
    ].join("\n"),
    notes: [],
    summary: t("transfer.done", { count: transcript.included, id: result.sessionId })
  };
}
