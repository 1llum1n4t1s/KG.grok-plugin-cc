import path from "node:path";
import { fileURLToPath } from "node:url";

import { buildReviewPrompt, displayTargetLabel, emptyAnswerDiagnostic, errorDiagnostic, resolveModel, reviewKind, turnDiagnosticLines, turnIncomplete } from "./companion-logic.mjs";
import { assertNoFilterTraces, filterRefusal } from "./filter-traces.mjs";
import { collectReviewContext,resolveReviewTarget } from "./git.mjs";
import { parseStructuredOutput, readOutputSchema, runGrokReview, runGrokTurn } from "./grok.mjs";
import { t } from "./i18n.mjs";
import type { Execution } from "./jobs.mjs";
import { renderReviewResult, validateReviewResultShape } from "./render.mjs";
import type { ProgressReporter } from "./session-config.mjs";
import { describeOmittedFiles, type OmittedFile } from "./worktree.mjs";

export const pluginRoot = path.resolve(fileURLToPath(new URL("../..", import.meta.url)));

export type ReviewCommand = "review" | "adversarial-review" | "audit";

export interface ReviewRequest {
  command: ReviewCommand;
  cwd: string;
  focus: string;
  base?: string;
  scope?: string;
  model?: string;
  effort?: string;
  language?: string;
  omittedFiles?: OmittedFile[];
}

export interface TaskRequest {
  cwd: string;
  prompt: string;
  model?: string;
  effort?: string;
  write: boolean;
  resumeSessionId?: string;
  stopGate?: boolean;
}

export async function executeReview(request: ReviewRequest, onProgress: ProgressReporter): Promise<Execution> {
  const { command, focus } = request;
  assertNoFilterTraces(request.cwd);
  const target = resolveReviewTarget(request.cwd, { base: request.base, scope: request.scope });
  if (request.omittedFiles) target.omittedFiles = request.omittedFiles;
  const context = collectReviewContext(request.cwd, target);
  const reviewLabel = t(reviewKind(command).labelKey);
  const prompt = buildReviewPrompt(pluginRoot, command, { focus, language: request.language, target, context });
  assertNoFilterTraces(request.cwd);
  const result = await runGrokReview(context.repoRoot, { instructions: prompt, model: resolveModel(request.model), effort: request.effort, onProgress, outputSchema: readOutputSchema(path.join(pluginRoot, "schemas", "review-output.schema.json")) });

  const parsed: ReturnType<typeof parseStructuredOutput> & { permissionDenials?: string[] } = parseStructuredOutput(result.reviewText, { status: result.status, stopReason: result.stopReason, error: result.error?.message ?? null, failureMessage: result.error?.message ?? result.stderr });
  if (!parsed.parseError) parsed.parseError = validateReviewResultShape(parsed.parsed);
  if (!parsed.parseError) for (const finding of parsed.parsed.findings) {
    if (finding.line_end < finding.line_start) [finding.line_start, finding.line_end] = [finding.line_end, finding.line_start];
  }
  parsed.permissionDenials = result.permissionDenials;
  const incomplete = Boolean(parsed.parseError || turnIncomplete(result) || parsed.parsed?.verdict === "incomplete");
  if (incomplete && parsed.parsed && !parsed.parseError) parsed.parsed.verdict = "incomplete";
  const diagnostic = errorDiagnostic(result.error);
  const omittedFiles = context.omittedFiles ?? [];
  const targetLabel = displayTargetLabel(target);
  return {
    exitStatus: incomplete ? 1 : 0,
    payload: { ...result, error: diagnostic, result: parsed.parseError ? null : parsed.parsed, parseError: parsed.parseError, ...(omittedFiles.length ? { omittedFiles } : {}) },
    rendered: renderReviewResult(parsed, { reviewLabel, targetLabel, reasoningSummary: result.reasoningSummary }),
    notes: [...turnDiagnosticLines(diagnostic, result), ...describeOmittedFiles(omittedFiles)],
    sessionId: result.sessionId,
    summary: (!parsed.parseError && parsed.parsed?.summary) || parsed.parseError || targetLabel,
    errorMessage: incomplete ? diagnostic?.message ?? parsed.parseError ?? null : null,
    stopUnconfirmed: Boolean(result.turnStopUnconfirmed)
  };
}

export async function executeTask(request: TaskRequest, onProgress: ProgressReporter): Promise<Execution> {
  const refused = request.stopGate ? filterRefusal(request.cwd) : null;
  if (refused) return { exitStatus: 1, payload: { status: "failed", refused }, rendered: refused, notes: [], sessionId: null, summary: refused, errorMessage: refused, stopUnconfirmed: false };
  const { messageAfterTools, ...result } = await runGrokTurn(request.cwd, {
    prompt: request.prompt, model: resolveModel(request.model), effort: request.effort, readOnly: !request.write, resumeSessionId: request.resumeSessionId, onProgress
  });
  const empty = emptyAnswerDiagnostic(result);
  const diagnostic = empty ?? errorDiagnostic(result.error);
  const rendered = result.finalMessage.trim() && result.finalMessage || result.error?.message || result.stderr || t("cli.no_output");
  const failed = Boolean(empty || turnIncomplete(result));
  return {
    exitStatus: failed ? 1 : 0,
    payload: { ...result, ...(empty ? { status: "failed" } : {}), error: diagnostic, ...(request.stopGate ? { messageAfterTools } : {}) },
    rendered,
    notes: [...turnDiagnosticLines(diagnostic, result, { explainIncomplete: true, errorShown: !result.finalMessage })],
    sessionId: result.sessionId,
    summary: rendered,
    errorMessage: failed ? diagnostic?.message ?? null : null,
    stopUnconfirmed: Boolean(result.turnStopUnconfirmed)
  };
}
