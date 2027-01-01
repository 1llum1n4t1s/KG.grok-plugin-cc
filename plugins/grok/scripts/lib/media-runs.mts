// imagine と video の実行。入力と課金の検査は companion が済ませてから呼ぶ。
import fs from "node:fs";
import process from "node:process";

import { errorDiagnostic, imagineEntitlementDiagnostic, imagineFinalDiagnostic, resolveModel, turnDiagnosticLines, turnIncomplete, videoPrivacyDiagnostic } from "./companion-logic.mjs";
import { runGrokImagine, runGrokVideo } from "./grok.mjs";
import { t } from "./i18n.mjs";
import { copySessionImages, findSessionFiles, IMAGE_MEDIA, isMissingImageEntitlement, partitionSessionImages, withImageModelEnv, type imagineBilling, type resolveImageModels, type resolveImagineOutput } from "./imagine.mjs";
import type { Execution } from "./jobs.mjs";
import type { ProgressReporter } from "./session-config.mjs";
import { isVideoPrivacyRefusal, VIDEO_MEDIA } from "./video.mjs";

interface MediaRequest {
  cwd: string;
  prompt: string;
  model?: string;
  effort?: string;
  destination: ReturnType<typeof resolveImagineOutput>;
  billing: ReturnType<typeof imagineBilling>;
}

// imagine / video 共通の結果。
function mediaExecution({ result, status, succeeded, diagnostic, billing, saved, noOutput, extra, notes }): Execution {
  const turn = { ...result };
  delete turn.imagePaths;
  delete turn.toolFailureText;
  const outcome: string[] = saved.length ? saved.map((item) => t("imagine.saved", { path: item.saved })) : [result.finalMessage || result.error?.message || noOutput];
  return {
    exitStatus: succeeded ? 0 : 1,
    payload: { ...turn, status, error: diagnostic, billing, ...extra },
    rendered: [billing.notice, ...outcome].join("\n"),
    notes: [...turnDiagnosticLines(diagnostic, result, { explainIncomplete: true, errorShown: !saved.length && !result.finalMessage }), ...notes],
    sessionId: result.sessionId,
    summary: outcome[0],
    errorMessage: succeeded ? null : diagnostic?.message ?? null,
    stopUnconfirmed: Boolean(result.turnStopUnconfirmed)
  };
}

export async function executeImagine(request: MediaRequest & { imageModels: ReturnType<typeof resolveImageModels> }, onProgress: ProgressReporter): Promise<Execution> {
  const { cwd, destination, billing, imageModels } = request;
  const result = await runGrokImagine(cwd, { prompt: request.prompt, model: resolveModel(request.model), effort: request.effort, onProgress, env: withImageModelEnv(process.env, imageModels) });
  const entitlementText = [result.error?.message, result.toolFailureText].filter(Boolean).join("\n");
  const entitlement = isMissingImageEntitlement(entitlementText);
  const initialDiagnostic = imagineEntitlementDiagnostic(result, errorDiagnostic(result.error), entitlement);
  const turnFailed = turnIncomplete(result);
  const partitioned = turnFailed || entitlement ? { accepted: [], rejected: [] } : partitionSessionImages(result.imagePaths ?? [], process.env, result.sessionId);
  // セッション外のパスはコピーしないが、同じ結果にあるセッション画像までは捨てない。
  let copied: ReturnType<typeof copySessionImages> = { saved: [], failure: null };
  if (partitioned.accepted.length) {
    try { copied = copySessionImages(partitioned.accepted, destination, cwd); }
    // 生成済みの画像を作り直させないよう、保存に失敗しても元の場所を伝える。
    catch (error) { throw new Error([error?.message ?? String(error), ...partitioned.accepted.map((file) => t("imagine.left_in_session", { path: file }))].join("\n"), { cause: error }); }
  }
  const images = copied.saved;
  // 未完了ターンはコピーしないが、生成済みの画像は場所を伝える。パスの報告前に打ち切られた場合はセッションを見る。
  // 途中でコピーを打ち切ったときは、残りの画像の場所を伝える。
  let unsaved: string[] = partitioned.accepted.slice(images.length);
  if (turnFailed && !entitlement) {
    // 報告の前に打ち切られた分もあるので、報告されたパスとセッション内のファイルを合わせる。
    const reported = partitionSessionImages(result.imagePaths ?? [], process.env, result.sessionId).accepted;
    const files = [...reported, ...findSessionFiles(process.env, result.sessionId, IMAGE_MEDIA).accepted];
    unsaved = [...new Map(files.map((file) => [fs.realpathSync.native(file), file])).values()];
  }
  const { diagnostic, succeeded, status } = imagineFinalDiagnostic({ result, diagnostic: initialDiagnostic, entitlement, turnFailed,
    savedCount: images.length, rejectedCount: partitioned.rejected.length, copyFailure: copied.failure, unsavedPath: turnFailed ? unsaved[0] ?? null : null });
  return mediaExecution({ result, status, succeeded, diagnostic, billing, saved: images,
    noOutput: unsaved.length ? t("imagine.left_in_session", { path: unsaved[0] }) : t("imagine.no_image"),
    extra: { requestedImageModel: imageModels, images, ...(unsaved.length ? { unsavedPaths: unsaved } : {}), ...(partitioned.rejected.length ? { ignoredPaths: partitioned.rejected } : {}) },
    // 診断の案内と同じ行は繰り返さない。
    notes: unsaved.map((file) => t("imagine.left_in_session", { path: file })).filter((note) => note !== diagnostic?.guidance) });
}

export async function executeVideo(request: MediaRequest & { requestedVideo: object }, onProgress: ProgressReporter): Promise<Execution> {
  const { cwd, destination, billing, requestedVideo } = request;
  const result = await runGrokVideo(cwd, { prompt: request.prompt, model: resolveModel(request.model), effort: request.effort, onProgress });
  const found = findSessionFiles(process.env, result.sessionId, VIDEO_MEDIA);
  const privacy = !found.accepted.length && isVideoPrivacyRefusal([result.error?.message, result.toolFailureText].filter(Boolean).join("\n"));
  const initialDiagnostic = videoPrivacyDiagnostic(result, errorDiagnostic(result.error), privacy);
  const turnFailed = turnIncomplete(result);
  // 1 回の呼び出しで保存するのは 1 本だけ。
  const [first, ...extras] = found.accepted;
  let copied: ReturnType<typeof copySessionImages> = { saved: [], failure: null };
  if (!turnFailed && first) {
    try { copied = copySessionImages([first], destination, cwd, VIDEO_MEDIA); }
    // 生成済みの動画を作り直させないよう、保存に失敗しても元の場所を伝える。
    catch (error) { throw new Error([error?.message ?? String(error), ...found.accepted.map((file) => t("video.left_in_session", { path: file }))].join("\n"), { cause: error }); }
  }
  const videos = copied.saved;
  let { diagnostic, succeeded, status } = imagineFinalDiagnostic({ result, diagnostic: initialDiagnostic, entitlement: privacy, turnFailed,
    savedCount: videos.length, rejectedCount: found.rejected.length, copyFailure: copied.failure, video: true, unsavedPath: turnFailed ? first ?? null : null });
  if (succeeded && extras.length && !diagnostic) {
    const guidance = t("video.extra_outputs", { count: extras.length });
    diagnostic = { message: guidance, rpcCode: null, data: null, classification: "video-extra-outputs", guidance };
  }
  const unsaved = turnFailed ? found.accepted : [];
  const ignored = [...(turnFailed ? [] : extras), ...found.rejected];
  return mediaExecution({ result, status, succeeded, diagnostic, billing, saved: videos, noOutput: unsaved.length ? t("video.left_in_session", { path: first }) : t("video.no_video"),
    extra: { requestedVideo, videos, ...(unsaved.length ? { unsavedPaths: unsaved } : {}), ...(ignored.length ? { ignoredPaths: ignored } : {}) },
    // 診断の案内と同じ行は繰り返さない。
    notes: unsaved.map((file) => t("video.left_in_session", { path: file })).filter((note) => note !== diagnostic?.guidance) });
}
