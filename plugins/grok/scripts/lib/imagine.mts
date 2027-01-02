import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { containWorkspacePath } from "./acp.mjs";
import { t } from "./i18n.mjs";

export const IMAGINE_API_IMAGE_MODEL = "grok-imagine-image-2.0";
export const IMAGINE_API_IMAGE_PRICE = "$0.04/img";
export const IMAGINE_ASPECT_RATIOS = ["1:1", "16:9", "9:16", "4:3", "3:4", "3:2", "2:3", "2:1", "1:2", "19.5:9", "9:19.5", "20:9", "9:20", "auto"] as const;
const MAX_IMAGE_BYTES = 64 * 1024 * 1024;
const IMAGE_EXT = /\.(?:png|jpe?g|webp|gif)$/i;
const PROSE_IMAGE_PATH = /(?:\\\\[?]\\|[A-Za-z]:\\|\/)[^\r\n"<>|]+?\.(?:png|jpe?g|webp|gif)(?!\w)/gi;
const VIDEO_VARIANT = /^(?:ImageToVideo|ReferenceToVideo|VideoGen)$/;
const VIDEO_TITLE = /^(?:image_to_video|video_gen|reference_to_video|image-to-video:|imagine-video:)/i;

export interface ImagineOutput {
  directory: string;
  fileName: string | null;
}

export interface MediaKind {
  folder: string;
  extension: RegExp;
  defaultDirectory: string;
  maxBytes: number;
  copyFailed(detail: string): string;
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

export function cleanExtendedPath(value: string): string {
  return value.startsWith("\\\\?\\") ? value.slice(4) : value;
}

function rawVariant(raw: unknown): string {
  if (!raw || typeof raw !== "object") return "";
  const variant = (raw as { variant?: unknown }).variant;
  return typeof variant === "string" ? variant : "";
}

export function isImageGenerationTool(tool: { title?: string | null; rawInput?: unknown } | null | undefined): boolean {
  const title = typeof tool?.title === "string" ? tool.title.trim() : "";
  const variant = rawVariant(tool?.rawInput);
  if (VIDEO_VARIANT.test(variant) || VIDEO_TITLE.test(title)) return false;
  if (variant === "ImageGen" || variant === "ImageEdit") return true;
  if (/^(?:image_gen|image_edit)$/i.test(title)) return true;
  return false;
}

export function isMissingImageEntitlement(text: string): boolean {
  return /(?:image tools|image generation|\/imagine)\b[\s\S]{0,180}\bsuper\s*grok\b/i.test(text)
    || /\bsuper\s*grok\b[\s\S]{0,180}\b(?:image tools|image generation|\/imagine)\b/i.test(text);
}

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
      }
    }
    for (const match of trimmed.matchAll(PROSE_IMAGE_PATH)) paths.push(cleanExtendedPath(match[0]));
  }
  return paths;
}

export function grokSessionsRoot(env: NodeJS.ProcessEnv): string {
  const home = env.USERPROFILE || env.HOME || os.homedir();
  return path.resolve(home, ".grok", "sessions");
}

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
    realFile = fs.realpathSync.native(cleaned);
    realRoot = fs.realpathSync.native(grokSessionsRoot(env));
  } catch { return false; }
  const relative = path.relative(realRoot, realFile);
  if (!relative || relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) return false;
  const parts = relative.split(path.sep);
  const sid = parts.indexOf(sessionId);
  return sid >= 0 && parts[sid + 1] === media.folder && parts.length > sid + 2;
}

export function findSessionFiles(env: NodeJS.ProcessEnv, sessionId: string, media: MediaKind): { accepted: string[]; rejected: string[] } {
  const accepted: string[] = [];
  const rejected: string[] = [];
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

function isReferenceImage(header: Buffer): boolean {
  const hex = header.toString("hex", 0, 8);
  return hex.startsWith("89504e470d0a1a0a") || hex.startsWith("ffd8ff")
    || (header.toString("latin1", 0, 4) === "RIFF" && header.toString("latin1", 8, 12) === "WEBP");
}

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
  gen: string | null;
  edit: string | null;
}

export const DEFAULT_IMAGE_MODEL = "grok-imagine-image-2.0";
export const IMAGE_MODEL_AUTO = "auto";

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

export function withImageModelEnv(env: NodeJS.ProcessEnv, models: ImagineImageModels): NodeJS.ProcessEnv {
  const next = { ...env };
  if (models.gen) next.GROK_IMAGE_GEN_MODEL_OVERRIDE = models.gen;
  if (models.edit) next.GROK_IMAGE_EDIT_MODEL_OVERRIDE = models.edit;
  return next;
}

function containOutputDirectory(cwd: string, target: string): string {
  let directory: string | null;
  let root: string | null;
  try {
    directory = containWorkspacePath(cwd, target);
    root = containWorkspacePath(cwd, ".");
  } catch (error) { throw new Error(t("imagine.output_unusable", { path: target }), { cause: error }); }
  if (!directory || !root) throw new Error(t("imagine.output_escapes", { path: target }));
  const isGitName = (part: string) => /^\.git[. ]*(?::.*)?$/i.test(part);
  let base = root;
  while (!fs.existsSync(path.join(base, ".git")) && !isGitName(path.basename(base)) && path.dirname(base) !== base) base = path.dirname(base);
  if (isGitName(path.basename(base)) || path.relative(base, directory).split(path.sep).some(isGitName)) throw new Error(t("imagine.output_git", { path: directory }));
  return directory;
}

function assertCanCreate(directory: string, kind: "file" | "directory") {
  const prefix = path.join(directory, ".grok-output-");
  let probe: string;
  if (kind === "directory") probe = fs.mkdtempSync(prefix);
  else {
    probe = `${prefix}${randomUUID()}`;
    fs.closeSync(fs.openSync(probe, "wx"));
  }
  try { if (kind === "directory") fs.rmdirSync(probe); else fs.unlinkSync(probe); } catch { }
}

function isUnusableName(name: string): boolean {
  return process.platform === "win32" && /[<>:"|?*]|[. ]$|^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(name);
}

export function resolveImagineOutput(cwd: string, requested?: string, media: MediaKind = IMAGE_MEDIA): ImagineOutput {
  const spec = requested?.trim() ? requested.trim() : media.defaultDirectory;
  const asFile = media.extension.test(spec) && !spec.endsWith("/") && !spec.endsWith("\\");
  const directory = containOutputDirectory(cwd, asFile ? path.dirname(spec) : spec);
  const fileName = asFile ? path.basename(spec) : null;
  if ((fileName != null && !media.extension.test(fileName))) throw new Error(t("imagine.output_escapes", { path: spec }));
  return { directory, fileName };
}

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

function writeNewFile(source: string, target: string, media: MediaKind): "written" | "taken" {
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
    if (error?.code === "EEXIST" && pathOccupancy(target) !== "symlink") return "taken";
    if (error?.code === "ELOOP" || error?.code === "EEXIST") throw new Error(t("imagine.output_escapes", { path: target }), { cause: error });
    throw new Error(media.copyFailed(error?.message ?? String(error)), { cause: error });
  }
  try {
    for (let offset = 0; offset < bytes.length;) {
      const written = fs.writeSync(fd, bytes, offset);
      if (written <= 0) throw new Error(`write returned ${written}`);
      offset += written;
    }
  }
  catch (error) {
    try { fs.closeSync(fd); } catch { }
    try { fs.unlinkSync(target); } catch { }
    throw new Error(media.copyFailed(error?.message ?? String(error)), { cause: error });
  }
  fs.closeSync(fd);
  return "written";
}

const NAME_ATTEMPTS = 20;

export function copySessionImages(accepted: string[], destination: ImagineOutput, cwd: string, media: MediaKind = IMAGE_MEDIA): { saved: SavedImage[]; failure: string | null } {
  const directory = containOutputDirectory(cwd, destination.directory);
  try { fs.mkdirSync(directory, { recursive: true }); }
  catch (error) { throw new Error(t("imagine.output_unusable", { path: directory }), { cause: error }); }
  containOutputDirectory(cwd, directory);
  const listed = fs.lstatSync(directory);
  if (!listed.isDirectory() || listed.isSymbolicLink()) throw new Error(t("imagine.output_unusable", { path: directory }));
  const saved: SavedImage[] = [];
  for (let index = 0; index < accepted.length; index += 1) {
    try {
      const source = fs.realpathSync(accepted[index]);
      const base = destination.fileName ?? path.basename(source);
      const explicit = Boolean(destination.fileName) && index === 0;
      let target = explicit ? path.join(directory, destination.fileName) : uniquePath(directory, base);
      if (explicit && path.extname(destination.fileName).toLowerCase() !== path.extname(source).toLowerCase()) {
        throw new Error(t("imagine.extension_mismatch", { source: path.extname(source) || "(none)", output: path.extname(destination.fileName) || "(none)", path: source }));
      }
      if (explicit && pathOccupancy(target) === "present") throw new Error(t("imagine.output_exists", { path: target }));
      const size = fs.statSync(source).size;
      if (size <= 0 || size > media.maxBytes) throw new Error(media.copyFailed(`${source} (${size} bytes)`));
      for (let attempt = 1; writeNewFile(source, target, media) === "taken"; attempt += 1) {
        if (explicit || attempt >= NAME_ATTEMPTS) throw new Error(t("imagine.output_exists", { path: target }));
        target = uniquePath(directory, base);
      }
      saved.push({ source, saved: target });
    } catch (error) {
      if (!saved.length) throw error;
      return { saved, failure: error?.message ?? String(error) };
    }
  }
  return { saved, failure: null };
}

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
