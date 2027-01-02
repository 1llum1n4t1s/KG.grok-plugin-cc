export const READ_ONLY_GIT_GLOBAL_ARGS = Object.freeze([
  "--no-pager", "--no-optional-locks", "--no-lazy-fetch",
  "-c", "core.fsmonitor=false", "-c", "log.showSignature=false",
  "-c", "format.pretty=medium", "-c", "log.diffMerges=off", "-c", "diff.submodule=short"
]);

export const FILTERED_FILES_RULE = "Files with a git filter attached (for example git-crypt) can contain decrypted secrets, so do not read them.";

const OBJECT_RANGE =/^[a-f0-9]{40,64}\.\.[a-f0-9]{40,64}$/;

export function readOnlyGitViolation(args: string[]): "worktree_filters" | "submodule_diff" | null {
  const [command, ...rest] = args;
  if (command === "status" || (command === "diff" &&
      !rest.includes("--cached") && !rest.some((arg) => OBJECT_RANGE.test(arg)))) {
    return "worktree_filters";
  }
  if (rest.includes("--submodule=diff")) return "submodule_diff";
  return null;
}

export function buildReadOnlyGitArgs(args: string[], quotePaths?: boolean): string[] {
  const [command, ...rest] = args;
  const diffFlags = ["diff", "show", "log", "whatchanged"].includes(command)
    ? ["--no-ext-diff", "--no-textconv", "--no-color", "-O/dev/null", ...(command === "diff" ? ["--ignore-submodules=none"] : [])] : [];
  const quoting = quotePaths === false ? ["-c", "core.quotePath=false"] : [];
  const color = command === "status" ? ["-c", "color.status=false"] : [];
  return [...READ_ONLY_GIT_GLOBAL_ARGS, ...quoting, ...color, command, ...diffFlags, ...rest];
}

export function escapeFormatControls(text: string): string {
  return text.replace(/[\u061C\u180E\u200B-\u200F\u2028-\u202E\u2060-\u206F\uFEFF\uFFF9-\uFFFB\u{E0000}-\u{E007F}]/gu, (char) => {
    const hex = (char.codePointAt(0) ?? 0).toString(16);
    return hex.length > 4 ? `\\u{${hex}}` : `\\u${hex.padStart(4, "0")}`;
  });
}

export function displayPath(name: string): string {
  return /[\x00-\x1f\x7f]/.test(name) ? JSON.stringify(name) : name;
}

export function isSafeSnapshotPathList(relativePaths: unknown, maxEntries: number): boolean {
  if (!Array.isArray(relativePaths) || relativePaths.length > maxEntries) return false;
  const names = new Set();
  for (const name of relativePaths) {
    if (typeof name !== "string" || !name || name.length > 30000 || /[\\:\x00-\x1f\x7f]/.test(name)) return false;
    if (name.split("/").some((part) => !part || part === "." || part === ".." ||
      /[. ]$/.test(part) || /^\.git$/i.test(part) || /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part))) return false;
    const key = name.toLowerCase();
    if (names.has(key)) return false;
    names.add(key);
  }
  return true;
}

export function findBranchComparisonProblem(rawOutput: string): "modes" | "submodule" | null {
  const records = rawOutput.split("\0");
  for (let index = 0; index < records.length; index += 2) {
    const record = records[index];
    if (!record) continue;
    const match = /^:(\d{6}) (\d{6}) [a-f0-9]+ [a-f0-9]+ [A-Z][0-9]*$/.exec(record);
    if (!match || records[index + 1] === undefined || !records[index + 1]) return "modes";
    if (match[1] === "160000" || match[2] === "160000") return "submodule";
  }
  return null;
}

const CONFIG_KEYS = ["core.autocrlf", "core.eol", "core.filemode", "core.symlinks", "core.ignorestat"];

export function parseSnapshotConfig(records: string[]):
  { ok: boolean; reason?: "config_invalid" | "config_unsupported"; fileModeDisabled?: boolean; autoCrlf?: boolean } {
  let fileModeDisabled = false;
  let autoCrlf = false;
  for (const record of records) {
    const [key, value, extra] = record.split("\n");
    if (extra !== undefined || value === undefined || !CONFIG_KEYS.includes(key)) return { ok: false, reason: "config_invalid" };
    if ((key === "core.autocrlf" && !["false", "true", "input"].includes(value)) ||
      (key === "core.eol" && value !== "lf") ||
      (["core.filemode", "core.ignorestat"].includes(key) && value !== "false")) return { ok: false, reason: "config_unsupported" };
    if (key === "core.filemode" && value === "false") fileModeDisabled = true;
    if (key === "core.autocrlf") autoCrlf = value !== "false";
  }
  return { ok: true, fileModeDisabled, autoCrlf };
}

export function parseIndexRecords(records: string[]):
  { ok: boolean; reason?: "index_entry" | "index_duplicate"; index?: Map<string, { mode: string; oid: string }> } {
  const index = new Map();
  for (const record of records) {
    const match = /^H (100644|100755) ([a-f0-9]{40}|[a-f0-9]{64}) 0\t(.+)$/.exec(record);
    if (!match || /^0+$/.test(match[2])) return { ok: false, reason: "index_entry" };
    if (index.has(match[3])) return { ok: false, reason: "index_duplicate" };
    index.set(match[3], { mode: match[1], oid: match[2] });
  }
  return { ok: true, index };
}

export function parseHeadRecords(records: string[]):
  { ok: boolean; reason?: "head_entry"; headFiles?: Map<string, { mode: string; oid: string }> } {
  const headFiles = new Map();
  for (const record of records) {
    const match = /^(100644|100755) blob ([a-f0-9]{40}|[a-f0-9]{64})\t(.+)$/.exec(record);
    if (!match || headFiles.has(match[3])) return { ok: false, reason: "head_entry" };
    headFiles.set(match[3], { mode: match[1], oid: match[2] });
  }
  return { ok: true, headFiles };
}

const UNSUPPORTED_ATTRIBUTES = ["filter", "diff", "ident", "working-tree-encoding"];
const LINE_ENDING_ATTRIBUTES = ["text", "eol", "crlf"];

export function parseAttributeRecords(records: string[]):
  { ok: boolean; reason?: "attributes_invalid" | "attributes_unsupported"; lineEndings?: Map<string, Record<string, string>> } {
  if (records.length % 3 !== 0) return { ok: false, reason: "attributes_invalid" };
  const lineEndings = new Map<string, Record<string, string>>();
  for (let offset = 0; offset < records.length; offset += 3) {
    const [name, attribute, value] = records.slice(offset, offset + 3) as [string, string, string];
    if (LINE_ENDING_ATTRIBUTES.includes(attribute)) lineEndings.set(name, { ...lineEndings.get(name), [attribute]: value });
    if (UNSUPPORTED_ATTRIBUTES.includes(attribute) &&
      !["unspecified", "unset"].includes(value)) return { ok: false, reason: "attributes_unsupported" };
  }
  return { ok: true, lineEndings };
}

export function buildReplacementPatch(name: string, before: Buffer | null, after: Buffer | null, oldMode = "100644", newMode = "100644"): string | null {
  if (before !== null && after !== null && before.equals(after) && oldMode === newMode) return "";
  for (const bytes of [before, after]) {
    if (bytes && (bytes.includes(0) || !Buffer.from(bytes.toString("utf8"), "utf8").equals(bytes))) return null;
  }
  const a = JSON.stringify(`a/${name}`);
  const b = JSON.stringify(`b/${name}`);
  const lines = [`diff --git ${a} ${b}`];
  if (before === null) lines.push(`new file mode ${newMode}`);
  else if (after === null) lines.push(`deleted file mode ${oldMode}`);
  else if (oldMode !== newMode) lines.push(`old mode ${oldMode}`, `new mode ${newMode}`);
  if (before !== null && after !== null && before.equals(after)) return `${lines.join("\n")}\n`;
  lines.push(`--- ${before === null ? "/dev/null" : a}`, `+++ ${after === null ? "/dev/null" : b}`);
  const contentLines = (bytes) => !bytes?.length ? [] : bytes.toString("utf8").replace(/\n$/, "").split("\n");
  const oldLines = contentLines(before);
  const newLines = contentLines(after);
  if (!oldLines.length && !newLines.length) return `${lines.slice(0, -2).join("\n")}\n`;
  lines.push(`@@ -${oldLines.length ? 1 : 0},${oldLines.length} +${newLines.length ? 1 : 0},${newLines.length} @@`);
  for (const [prefix, contents, bytes] of [["-", oldLines, before], ["+", newLines, after]] as const) {
    for (const line of contents) lines.push(`${prefix}${line}`);
    if (contents.length && bytes.at(-1) !== 10) lines.push("\\ No newline at end of file");
  }
  return `${lines.join("\n")}\n`;
}
