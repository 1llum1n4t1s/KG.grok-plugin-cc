/**
 * Grok の動画生成（reference_to_video）に固有の判定。実行とコピーの作りは imagine.mts を共有する。
 */
import fs from "node:fs";
import path from "node:path";

import { containWorkspacePath } from "./acp.mjs";
import { t } from "./i18n.mjs";
import { mediaBilling, type ImagineBilling, type MediaKind } from "./imagine.mjs";

export const VIDEO_MEDIA: MediaKind = {
  folder: "videos",
  extension: /\.mp4$/i,
  defaultDirectory: "grok-video",
  maxBytes: 256 * 1024 * 1024,
  copyFailed: (detail) => t("video.copy_failed", { detail }),
  // MP4 は先頭の box が ftyp。
  isContent: (bytes) => bytes.length >= 12 && bytes.toString("latin1", 4, 8) === "ftyp"
};

export const VIDEO_RESOLUTIONS = ["480p", "720p"];
/** reference_to_video が受け付ける aspect ratio。画像用の一覧より少ない。 */
export const VIDEO_ASPECT_RATIOS = ["1:1", "16:9", "9:16", "4:3", "3:4", "3:2", "2:3"];
const MAX_FRAME_BYTES = 64 * 1024 * 1024;

/** 許可するのは reference_to_video だけ。画像生成や他の動画ツールは利用枠を余分に使うため通さない。 */
export function isVideoGenerationTool(tool: { title?: string | null; rawInput?: unknown } | null | undefined): boolean {
  const variant = (tool?.rawInput as { variant?: unknown } | null | undefined)?.variant;
  if (typeof variant === "string" && variant) return variant === "ReferenceToVideo";
  return /^reference_to_video$/i.test(tool?.title?.trim() ?? "");
}

/** プライバシー設定（ZDR）による拒否か。出力が無いときだけ判定に使う。 */
export function isVideoPrivacyRefusal(text: string): boolean {
  return /zero[\s-]+data[\s-]+retention|\bZDR\b/i.test(text);
}

export function videoBilling(env: NodeJS.ProcessEnv, allowApiBilling: boolean): ImagineBilling {
  return mediaBilling(env, allowApiBilling, {
    required: () => t("video.api_billing_required"),
    accepted: () => t("video.api_billing_notice"),
    subscription: () => t("video.subscription_pool")
  });
}

export function parseVideoDuration(value: string | undefined): number {
  if (value === undefined) return 8;
  const seconds = Number(value);
  if (!/^\d+$/.test(value) || seconds < 1 || seconds > 15) throw new Error(t("video.bad_duration", { value }));
  return seconds;
}

export function assertVideoAspect(ratio: string) {
  if (!VIDEO_ASPECT_RATIOS.includes(ratio)) throw new Error(t("video.bad_aspect", { ratio, ratios: VIDEO_ASPECT_RATIOS.join(", ") }));
}

export function parseVideoResolution(value: string | undefined): string {
  if (value === undefined) return "720p";
  if (!VIDEO_RESOLUTIONS.includes(value)) throw new Error(t("video.bad_resolution", { value }));
  return value;
}

/** 参照フレームは imagine の参照画像と同じく、ワークスペース内に置いた画像の通常ファイルに限る。 */
export function assertVideoFrame(cwd: string, option: string, value: string | undefined): string | null {
  if (value === undefined) return null;
  const refuse = () => new Error(t("video.bad_frame", { option, path: value }));
  if (!path.isAbsolute(value) || !/\.(?:png|jpe?g|webp|gif)$/i.test(value) || !containWorkspacePath(cwd, value)) throw refuse();
  let listed: fs.Stats;
  try { listed = fs.lstatSync(value); }
  catch { throw refuse(); }
  if (!listed.isFile() || listed.size <= 0 || listed.size > MAX_FRAME_BYTES) throw refuse();
  return value;
}
