/**
 * Grok Imagine（画像生成）の判定と、セッションディレクトリからワークスペースへのコピー。
 *
 * 画像そのものは Grok Build の image_gen / image_edit がセッション配下へ書く。
 * companion はリポジトリの編集を許可せず、そのファイルだけを出力先へ複製する。
 */
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { containWorkspacePath } from "./acp.mjs";
import { t } from "./i18n.mjs";

/** API 課金の案内に出す画像モデル。docs.x.ai の従量単価の起点。 */
export const IMAGINE_API_IMAGE_MODEL = "grok-imagine-image-2.0";
/** grok-imagine-image-2.0 の公開リスト価格（1K・low）。解像度と品質で上がる。 */
export const IMAGINE_API_IMAGE_PRICE = "$0.04/img";
/** xAI の画像 API が受け付ける aspect ratio。--aspect はこれ以外を起動前に拒否する。 */
export const IMAGINE_ASPECT_RATIOS = ["1:1", "16:9", "9:16", "4:3", "3:4", "3:2", "2:3", "2:1", "1:2", "19.5:9", "9:19.5", "20:9", "9:20", "auto"] as const;
/** セッション画像としてコピーする上限。これを超える報告は生成画像として扱わない。 */
const MAX_IMAGE_BYTES = 64 * 1024 * 1024;
const IMAGE_EXT = /\.(?:png|jpe?g|webp|gif)$/i;
const PROSE_IMAGE_PATH = /(?:\\\\[?]\\|[A-Za-z]:\\|\/)[^\r\n"<>|]+?\.(?:png|jpe?g|webp|gif)(?!\w)/gi;
const VIDEO_VARIANT = /^(?:ImageToVideo|ReferenceToVideo|VideoGen)$/;
const VIDEO_TITLE = /^(?:image_to_video|video_gen|reference_to_video|image-to-video:|imagine-video:)/i;

export interface ImagineOutput {
  directory: string;
  fileName: string | null;
}

/** 出力 1 種類分の違い。実行・探索・コピー・課金の作りは画像と動画で共有する。 */
export interface MediaKind {
  /** セッションディレクトリ直下のフォルダー名。 */
  folder: string;
  extension: RegExp;
  defaultDirectory: string;
  maxBytes: number;
  copyFailed(detail: string): string;
  /** 中身がこの種類でなければコピーしない。 */
  isContent(bytes: Buffer): boolean;
}

export const IMAGE_MEDIA: MediaKind = {
  folder: "images",
  extension: IMAGE_EXT,
  defaultDirectory: "grok-imagine",
  maxBytes: MAX_IMAGE_BYTES,
  copyFailed: (detail) => t("imagine.copy_failed", { detail }),
  isContent: (bytes) => isReferenceImage(bytes) || /^GIF8[79]a/.test(bytes.toString("latin1", 0, 6))
};

export interface ImagineBilling {
  method: "api-key" | "browser-login";
  allowed: boolean;
  notice: string;
}

export interface SavedImage {
  source: string;
  saved: string;
}

/** Windows の拡張長プレフィックス `\\?\` を、実ファイルを開くパスから外す。 */
export function cleanExtendedPath(value: string): string {
  return value.startsWith("\\\\?\\") ? value.slice(4) : value;
}

function rawVariant(raw: unknown): string {
  if (!raw || typeof raw !== "object") return "";
  const variant = (raw as { variant?: unknown }).variant;
  return typeof variant === "string" ? variant : "";
}

/**
 * 画像生成・編集のツール要求か。許可は image_gen / image_edit と
 * variant ImageGen / ImageEdit だけ。表示名が imagine: で始まるだけでは許可しない。
 * 動画ツールは先に拒否する。完了通知は title が空になるため、呼び出し側は toolCallId を覚えておく。
 */
export function isImageGenerationTool(tool: { title?: string | null; rawInput?: unknown } | null | undefined): boolean {
  const title = typeof tool?.title === "string" ? tool.title.trim() : "";
  const variant = rawVariant(tool?.rawInput);
  if (VIDEO_VARIANT.test(variant) || VIDEO_TITLE.test(title)) return false;
  if (variant === "ImageGen" || variant === "ImageEdit") return true;
  if (/^(?:image_gen|image_edit)$/i.test(title)) return true;
  return false;
}

/**
 * 画像権限が無いアカウントの失敗文。SuperGrok と画像ツールの両方に触れる文だけを対象にする。
 * 利用枠切れ（HTTP 402）とは別で、課金エラーをこの理由にまとめない。
 */
export function isMissingImageEntitlement(text: string): boolean {
  return /(?:image tools|image generation|\/imagine)\b[\s\S]{0,180}\bsuper\s*grok\b/i.test(text)
    || /\bsuper\s*grok\b[\s\S]{0,180}\b(?:image tools|image generation|\/imagine)\b/i.test(text);
}

/** 失敗したツール結果の本文。成功した応答や最終メッセージは資格不足の判定に使わない。 */
export function failedToolText(update: unknown): string {
  if (!update || typeof update !== "object") return "";
  const record = update as { status?: unknown; content?: unknown; rawOutput?: unknown };
  if (record.status !== "failed") return "";
  const texts: string[] = [];
  collectTexts(record.content, texts, 0);
  collectTexts(record.rawOutput, texts, 0);
  return texts.join("\n");
}

function collectTexts(value: unknown, out: string[], depth: number) {
  if (value == null || depth > 6) return;
  if (typeof value === "string") {
    out.push(value);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectTexts(item, out, depth + 1);
    return;
  }
  if (typeof value === "object") {
    const record = value as { text?: unknown; content?: unknown };
    if (typeof record.text === "string") out.push(record.text);
    if ("content" in record) collectTexts(record.content, out, depth + 1);
  }
}

function jsonImagePaths(value: unknown): string[] {
  const found: string[] = [];
  const visit = (node: unknown) => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) {
      for (const item of node) visit(item);
      return;
    }
    const record = node as { path?: unknown };
    if (typeof record.path === "string" && IMAGE_EXT.test(cleanExtendedPath(record.path))) found.push(cleanExtendedPath(record.path));
    for (const nested of Object.values(record)) {
      if (nested && typeof nested === "object") visit(nested);
    }
  };
  visit(value);
  return found;
}

/**
 * ツール結果の text から画像パスを取り出す。
 * Linux/macOS は JSON の path、Windows は `Image generated and saved to ...jpg.` の地の文。
 */
export function extractGeneratedImagePaths(update: unknown): string[] {
  const texts: string[] = [];
  if (update && typeof update === "object") {
    const record = update as { content?: unknown; rawOutput?: unknown };
    collectTexts(record.content, texts, 0);
    collectTexts(record.rawOutput, texts, 0);
  }
  const paths: string[] = [];
  for (const text of texts) {
    const trimmed = text.trim();
    if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
      try {
        const parsed = jsonImagePaths(JSON.parse(trimmed));
        if (parsed.length) {
          paths.push(...parsed);
          continue;
        }
      } catch {
        // JSON でなければ地の文としてパスを探す。
      }
    }
    for (const match of trimmed.matchAll(PROSE_IMAGE_PATH)) paths.push(cleanExtendedPath(match[0]));
  }
  return paths;
}

/** Grok が画像を書くセッションディレクトリ。HOME / USERPROFILE は呼び出し環境を使う。 */
export function grokSessionsRoot(env: NodeJS.ProcessEnv): string {
  const home = env.USERPROFILE || env.HOME || os.homedir();
  return path.resolve(home, ".grok", "sessions");
}

/**
 * 報告されたパスが、今回の ACP セッションの images ディレクトリにある通常ファイルか。
 * セッション ID の直下の images だけを対象にする。過去セッションやシンボリックリンクはコピーしない。
 * 公開されている配置は ~/.grok/sessions/<cwd>/<sessionId>/images/<file> である。
 */
export function isGrokSessionImage(filePath: string, env: NodeJS.ProcessEnv, sessionId: string, media: MediaKind = IMAGE_MEDIA): boolean {
  if (!sessionId) return false;
  const cleaned = cleanExtendedPath(filePath);
  if (!path.isAbsolute(cleaned) || !media.extension.test(cleaned)) return false;
  let listed;
  try { listed = fs.lstatSync(cleaned); }
  catch { return false; }
  if (!listed.isFile() || listed.isSymbolicLink()) return false;
  let realFile: string;
  let realRoot: string;
  try {
    realFile = fs.realpathSync(cleaned);
    realRoot = fs.realpathSync(grokSessionsRoot(env));
  } catch { return false; }
  const relative = path.relative(realRoot, realFile);
  if (!relative || relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) return false;
  const parts = relative.split(path.sep);
  const sid = parts.indexOf(sessionId);
  return sid >= 0 && parts[sid + 1] === media.folder && parts.length > sid + 2;
}

/**
 * 今回のセッションの出力フォルダーにあるファイルを番号順に返す。過去セッションは見ない。
 * ~/.grok/sessions/<cwd>/<sessionId>/<folder>/<file>
 */
export function findSessionFiles(env: NodeJS.ProcessEnv, sessionId: string, media: MediaKind): { accepted: string[]; rejected: string[] } {
  const accepted: string[] = [];
  const rejected: string[] = [];
  // セッション ID はディレクトリ名 1 つとしてだけ扱う。
  if (!sessionId || sessionId === "." || sessionId === ".." || /[\\/]/.test(sessionId)) return { accepted, rejected };
  const list = (directory: string): string[] => {
    try { return fs.readdirSync(directory); }
    catch (error) {
      if (error?.code === "ENOENT" || error?.code === "ENOTDIR") return [];
      throw error;
    }
  };
  const root = grokSessionsRoot(env);
  for (const group of list(root)) {
    const directory = path.join(root, group, sessionId, media.folder);
    for (const name of list(directory).sort((a, b) => a.localeCompare(b, "en", { numeric: true }))) {
      if (!media.extension.test(name)) continue;
      const file = path.join(directory, name);
      (isGrokSessionImage(file, env, sessionId, media) ? accepted : rejected).push(file);
    }
  }
  return { accepted, rejected };
}

/** 今回のセッション画像と、コピーを拒否する報告を分ける。同じパスは一度だけ扱う。 */
export function partitionSessionImages(reported: string[], env: NodeJS.ProcessEnv, sessionId: string): { accepted: string[]; rejected: string[] } {
  const accepted: string[] = [];
  const rejected: string[] = [];
  const seen = new Set<string>();
  for (const item of reported) {
    const cleaned = cleanExtendedPath(item);
    if (!cleaned || seen.has(cleaned)) continue;
    seen.add(cleaned);
    if (isGrokSessionImage(cleaned, env, sessionId)) accepted.push(cleaned);
    else rejected.push(item);
  }
  return { accepted, rejected };
}

/** --aspect が公開リストに無ければ、Grok を起動せずに失敗させる。 */
export function assertImagineAspect(ratio: string) {
  if (!(IMAGINE_ASPECT_RATIOS as readonly string[]).includes(ratio)) {
    throw new Error(t("imagine.bad_aspect", { ratio, ratios: IMAGINE_ASPECT_RATIOS.join(", ") }));
  }
}

function readHeader(file: string): Buffer {
  const header = Buffer.alloc(12);
  const fd = fs.openSync(file, "r");
  try { fs.readSync(fd, header, 0, header.length, 0); }
  finally { fs.closeSync(fd); }
  return header;
}

/** 参照画像として渡せる形式。拡張子ではなく先頭のバイトで判定する。 */
function isReferenceImage(header: Buffer): boolean {
  const hex = header.toString("hex", 0, 8);
  return hex.startsWith("89504e470d0a1a0a") || hex.startsWith("ffd8ff")
    || (header.toString("latin1", 0, 4) === "RIFF" && header.toString("latin1", 8, 12) === "WEBP");
}

/**
 * --image の値（cwd 基準）を絶対パスにする。image_edit は絶対パスを直接読むので、ワークスペースの外でもコピーしない。
 * 読めない・画像でない指定は、利用枠を使う前に止める。
 */
export function resolveReferenceImages(cwd: string, values: string[]): string[] {
  return values.map((value) => {
    const file = path.resolve(cwd, value);
    let usable: boolean;
    try { usable = fs.statSync(file).isFile() && isReferenceImage(readHeader(file)); }
    catch (error) { throw new Error(t("imagine.reference_unreadable", { path: file, detail: error?.message ?? String(error) }), { cause: error }); }
    if (!usable) throw new Error(t("imagine.bad_reference", { path: file }));
    return file;
  });
}

/** 参照画像の指示。パスは改行や引用符を含んでも崩れないよう JSON の文字列で書く。 */
export function referenceInstruction(images: string[]): string {
  if (!images.length) return "Use `image_gen` (variant ImageGen) for a new image. Use `image_edit` (variant ImageEdit) only when the user supplied an existing image to change.";
  return `The user supplied these reference images, in order:\n${images.map((file) => `- ${JSON.stringify(file)}`).join("\n")}\n\nUse \`image_edit\` (variant ImageEdit), not \`image_gen\`. Pass every path above in its \`image\` argument, in the same order and exactly as written. They are absolute paths the tool reads itself, so do not open or copy them first.`;
}

const IMAGE_MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

function checkedImageModel(option: string, value: string): string {
  if (!IMAGE_MODEL_ID.test(value)) throw new Error(t("imagine.bad_image_model", { option, value }));
  return value;
}

export interface ImagineImageModels {
  /** 画像生成（image_gen）で Grok に要求するモデル ID。未指定なら null。 */
  gen: string | null;
  /** 画像編集（image_edit）で Grok に要求するモデル ID。未指定なら null。 */
  edit: string | null;
}

/** imagine の既定の画像モデル（公式の画像用途の推奨で、編集にも対応する最高品質）。生成・編集とも同じ ID を既定にする。 */
export const DEFAULT_IMAGE_MODEL = "grok-imagine-image-2.0";
/** この値を指定すると、プラグインは画像モデルを上書きせず Grok / xAI 側の既定に任せる。 */
export const IMAGE_MODEL_AUTO = "auto";

/**
 * 画像モデルの要求値を決める。優先順は CLI 引数、GROK_PLUGIN_IMAGE_MODEL / GROK_PLUGIN_IMAGE_EDIT_MODEL、
 * 利用者自身の GROK_IMAGE_GEN_MODEL_OVERRIDE / GROK_IMAGE_EDIT_MODEL_OVERRIDE、DEFAULT_IMAGE_MODEL。
 * 明示指定の生成用 ID を編集用へ流用しない。`auto`（大文字小文字不問）は「プラグインとしては上書きしない」で、
 * 利用者自身の GROK_IMAGE_*_MODEL_OVERRIDE があればそれを素通しし、無ければ null（Grok の既定）にする。
 * ID は文字種だけ検証し、存在確認はしない（無効な ID は Grok 側が失敗させる）。
 */
export function resolveImageModels(options: { "image-model"?: string; "image-edit-model"?: string }, env: NodeJS.ProcessEnv): ImagineImageModels {
  const pick = (flag: "image-model" | "image-edit-model", pluginVar: string, grokVar: string): string | null => {
    const own = env[grokVar]?.trim() || null;
    const explicit = options[flag];
    const requested = explicit !== undefined ? checkedImageModel(`--${flag}`, explicit.trim()) : env[pluginVar]?.trim() ? checkedImageModel(pluginVar, env[pluginVar].trim()) : null;
    if (requested === null) return own ?? DEFAULT_IMAGE_MODEL;
    return requested.toLowerCase() === IMAGE_MODEL_AUTO ? own : requested;
  };
  return {
    gen: pick("image-model", "GROK_PLUGIN_IMAGE_MODEL", "GROK_IMAGE_GEN_MODEL_OVERRIDE"),
    edit: pick("image-edit-model", "GROK_PLUGIN_IMAGE_EDIT_MODEL", "GROK_IMAGE_EDIT_MODEL_OVERRIDE")
  };
}

/** process.env を書き換えず、要求された画像モデルを Grok 用の環境変数へ載せたコピーを返す。 */
export function withImageModelEnv(env: NodeJS.ProcessEnv, models: ImagineImageModels): NodeJS.ProcessEnv {
  const next = { ...env };
  if (models.gen) next.GROK_IMAGE_GEN_MODEL_OVERRIDE = models.gen;
  if (models.edit) next.GROK_IMAGE_EDIT_MODEL_OVERRIDE = models.edit;
  return next;
}

/**
 * ワークスペース内の出力ディレクトリの実体を返す。リンク経由も含め、Git の管理領域（フックなど）へは保存させない。
 */
function containOutputDirectory(cwd: string, target: string): string {
  let directory: string | null;
  let root: string | null;
  try {
    directory = containWorkspacePath(cwd, target);
    root = containWorkspacePath(cwd, ".");
  } catch (error) { throw new Error(t("imagine.output_unusable", { path: target }), { cause: error }); }
  if (!directory || !root) throw new Error(t("imagine.output_escapes", { path: target }));
  // Windows は名前の末尾の点と空白、`:` 以降のストリーム名を無視して同じフォルダーを開く。
  const isGitName = (part: string) => /^\.git[. ]*(?::.*)?$/i.test(part);
  // cwd 自体が .git の中にある場合も拒否する。.git の下に置かれた worktree は、自身の .git を持つ最上位から下だけを調べる。
  let base = root;
  while (!fs.existsSync(path.join(base, ".git")) && !isGitName(path.basename(base)) && path.dirname(base) !== base) base = path.dirname(base);
  if (isGitName(path.basename(base)) || path.relative(base, directory).split(path.sep).some(isGitName)) throw new Error(t("imagine.output_git", { path: directory }));
  return directory;
}

/** 実際に作れるかを試し、すぐ消す。Windows の accessSync は ACL の拒否を見ない。ファイルとフォルダーでは要る権限が違う。 */
function assertCanCreate(directory: string, kind: "file" | "directory") {
  const prefix = path.join(directory, ".grok-output-");
  let probe: string;
  if (kind === "directory") probe = fs.mkdtempSync(prefix);
  else {
    probe = `${prefix}${randomUUID()}`;
    fs.closeSync(fs.openSync(probe, "wx"));
  }
  // 作成だけを許す共有フォルダーでは消せずに残るが、画像は保存できるので失敗にしない。
  try { if (kind === "directory") fs.rmdirSync(probe); else fs.unlinkSync(probe); } catch { /* 上記のとおり */ }
}

/** Windows で作れない名前、または作れても開けない名前。 */
function isUnusableName(name: string): boolean {
  return process.platform === "win32" && /[<>:"|?*]|[. ]$|^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(name);
}

/**
 * 出力先をワークスペース内のディレクトリと、指定されたファイル名に分ける。
 * 画像拡張子が付いていなければディレクトリ、付いていればそのファイル名で保存する。
 */
export function resolveImagineOutput(cwd: string, requested?: string, media: MediaKind = IMAGE_MEDIA): ImagineOutput {
  const spec = requested?.trim() ? requested.trim() : media.defaultDirectory;
  const asFile = media.extension.test(spec) && !spec.endsWith("/") && !spec.endsWith("\\");
  const directory = containOutputDirectory(cwd, asFile ? path.dirname(spec) : spec);
  const fileName = asFile ? path.basename(spec) : null;
  if ((fileName != null && !media.extension.test(fileName))) throw new Error(t("imagine.output_escapes", { path: spec }));
  return { directory, fileName };
}

/** 存在する通常ファイルとシンボリックリンクを占有とみなす。切れたリンクは existsSync では見えない。 */
function pathOccupancy(target: string): "missing" | "symlink" | "present" {
  try {
    return fs.lstatSync(target).isSymbolicLink() ? "symlink" : "present";
  } catch (error) {
    if (error?.code === "ENOENT") return "missing";
    throw error;
  }
}

function uniquePath(directory: string, fileName: string): string {
  const ext = path.extname(fileName);
  const stem = path.basename(fileName, ext);
  let candidate = path.join(directory, fileName);
  for (let suffix = 2; pathOccupancy(candidate) !== "missing"; suffix += 1) candidate = path.join(directory, `${stem}-${suffix}${ext}`);
  return candidate;
}

/**
 * 出力先のディレクトリや明示したファイル名が使えないと生成後の保存は必ず失敗するため、利用枠を使う前に止める。
 * 失敗した実行で空のフォルダーを残さないよう、ここでは作らず、存在する最も近い祖先を調べる。
 * 生成中に変わる場合があるので、保存時の検査は別に残す。
 */
export function assertImagineOutputAvailable(destination: ImagineOutput) {
  const names: string[] = destination.fileName ? [destination.fileName] : [];
  try {
    let existing = destination.directory;
    for (; pathOccupancy(existing) === "missing"; existing = path.dirname(existing)) names.push(path.basename(existing));
    if (names.some(isUnusableName) || !fs.statSync(existing).isDirectory()) throw new Error("not usable");
    assertCanCreate(existing, existing === destination.directory ? "file" : "directory");
  } catch (error) { throw new Error(t("imagine.output_unusable", { path: destination.directory }), { cause: error }); }
  if (!destination.fileName) return;
  const target = path.join(destination.directory, destination.fileName);
  let occupancy: ReturnType<typeof pathOccupancy>;
  try { occupancy = pathOccupancy(target); }
  catch (error) { throw new Error(t("imagine.output_unusable", { path: destination.directory }), { cause: error }); }
  if (occupancy === "symlink") throw new Error(t("imagine.output_escapes", { path: target }));
  if (occupancy === "present") throw new Error(t("imagine.output_exists", { path: target }));
}

/**
 * 出力先がシンボリックリンクなら、リンク先へ書き込まずに拒否する。
 * 元を先に読み、出力は読込みに成功してから作る。書込みに失敗したときは自分が作った出力を残さない。
 */
function writeNewFile(source: string, target: string, media: MediaKind) {
  const occupancy = pathOccupancy(target);
  if (occupancy === "symlink") throw new Error(t("imagine.output_escapes", { path: target }));
  if (occupancy === "present") throw new Error(t("imagine.output_exists", { path: target }));
  let bytes: Buffer;
  try { bytes = fs.readFileSync(source); }
  catch (error) { throw new Error(media.copyFailed(error?.message ?? String(error)), { cause: error }); }
  if (!media.isContent(bytes)) throw new Error(media.copyFailed(t("imagine.unexpected_content", { path: source })));
  const flags = fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | (fs.constants.O_NOFOLLOW ?? 0);
  let fd: number;
  try { fd = fs.openSync(target, flags); }
  catch (error) {
    if (error?.code === "ELOOP" || error?.code === "EEXIST") throw new Error(t("imagine.output_escapes", { path: target }), { cause: error });
    throw new Error(media.copyFailed(error?.message ?? String(error)), { cause: error });
  }
  try {
    // writeSync は一部だけ書いて正常に戻ることがあり、欠けた画像を成功にしないため繰り返す。
    for (let offset = 0; offset < bytes.length;) {
      const written = fs.writeSync(fd, bytes, offset);
      if (written <= 0) throw new Error(`write returned ${written}`);
      offset += written;
    }
  }
  catch (error) {
    try { fs.closeSync(fd); } catch { /* 閉じ直しの失敗より元の書込みエラーを優先する。 */ }
    try { fs.unlinkSync(target); } catch { /* 自分が作った不完全な出力の片付けに失敗しても元のエラーを返す。 */ }
    throw new Error(media.copyFailed(error?.message ?? String(error)), { cause: error });
  }
  fs.closeSync(fd);
}

/**
 * 受け入れたセッション画像をワークスペースの出力先へ複製する。
 * 明示したファイル名が既にある場合は上書きしない。ディレクトリ指定の衝突は連番にする。
 * 1 枚も保存していない間の失敗は例外にする。1 枚以上保存した後の失敗はそこで打ち切り、
 * 保存済みを返して失敗の理由を failure に載せる（有効な画像が 1 枚でもあれば成功扱い）。
 */
export function copySessionImages(accepted: string[], destination: ImagineOutput, cwd: string, media: MediaKind = IMAGE_MEDIA): { saved: SavedImage[]; failure: string | null } {
  const directory = containOutputDirectory(cwd, destination.directory);
  try { fs.mkdirSync(directory, { recursive: true }); }
  catch (error) { throw new Error(t("imagine.output_unusable", { path: directory }), { cause: error }); }
  // 作成後も確かめる。native realpath の \\?\ をここで直接比べない。
  containOutputDirectory(cwd, directory);
  const listed = fs.lstatSync(directory);
  if (!listed.isDirectory() || listed.isSymbolicLink()) throw new Error(t("imagine.output_unusable", { path: directory }));
  const saved: SavedImage[] = [];
  for (let index = 0; index < accepted.length; index += 1) {
    try {
      const source = fs.realpathSync(accepted[index]);
      const base = destination.fileName ?? path.basename(source);
      const explicit = Boolean(destination.fileName) && index === 0;
      const target = explicit ? path.join(directory, destination.fileName) : uniquePath(directory, base);
      if (explicit && path.extname(destination.fileName).toLowerCase() !== path.extname(source).toLowerCase()) {
        throw new Error(t("imagine.extension_mismatch", { source: path.extname(source) || "(none)", output: path.extname(destination.fileName) || "(none)", path: source }));
      }
      if (explicit && pathOccupancy(target) === "present") throw new Error(t("imagine.output_exists", { path: target }));
      const size = fs.statSync(source).size;
      if (size <= 0 || size > media.maxBytes) throw new Error(media.copyFailed(`${source} (${size} bytes)`));
      writeNewFile(source, target, media);
      saved.push({ source, saved: target });
    } catch (error) {
      if (!saved.length) throw error;
      return { saved, failure: error?.message ?? String(error) };
    }
  }
  return { saved, failure: null };
}

/**
 * XAI_API_KEY があるときは API 従量課金として明示の同意が要る。
 * 無いときはブラウザログイン（サブスクリプション）の共有週間枠として進める。
 */
export function imagineBilling(env: NodeJS.ProcessEnv, allowApiBilling: boolean): ImagineBilling {
  const values = { model: IMAGINE_API_IMAGE_MODEL, price: IMAGINE_API_IMAGE_PRICE };
  return mediaBilling(env, allowApiBilling, {
    required: () => t("imagine.api_billing_required", values),
    accepted: () => t("imagine.api_billing_notice", values),
    subscription: () => t("imagine.subscription_pool")
  });
}

export function mediaBilling(env: NodeJS.ProcessEnv, allowApiBilling: boolean, notices: { required(): string; accepted(): string; subscription(): string }): ImagineBilling {
  if (env.XAI_API_KEY) {
    return allowApiBilling
      ? { method: "api-key", allowed: true, notice: notices.accepted() }
      : { method: "api-key", allowed: false, notice: notices.required() };
  }
  return { method: "browser-login", allowed: true, notice: notices.subscription() };
}
