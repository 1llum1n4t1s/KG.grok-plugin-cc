// git.mts から取り出した純粋関数。I/O・時計・i18n を持たず、失敗は「理由コード」で返す。
// 利用者へ見せる文言（辞書キー）は呼出元の git.mts が対応付ける。

// 子 Git にも継承される -c と環境フラグで、設定由来の外部実行を抑える。
// --submodule=diff の子 diff は表示フラグを継承しないため、別途扱う必要がある。
export const READ_ONLY_GIT_GLOBAL_ARGS = Object.freeze([
  "--no-pager", "--no-optional-locks", "--no-lazy-fetch",
  "-c", "core.fsmonitor=false", "-c", "log.showSignature=false",
  "-c", "format.pretty=medium", "-c", "log.diffMerges=off", "-c", "diff.submodule=short"
]);

const OBJECT_RANGE = /^[a-f0-9]{40,64}\.\.[a-f0-9]{40,64}$/;

/**
 * 呼出しを始めてはいけない Git 引数かを返す。理由が無ければ null。
 * status と作業ツリー比較は --no-textconv でも clean/process filter を実行する。
 * 設定の事前検査は TOCTOU を防げないため、危険な呼出し自体を開始しない。
 */
export function readOnlyGitViolation(args: string[]): "worktree_filters" | "submodule_diff" | null {
  const [command, ...rest] = args;
  if (command === "status" || (command === "diff" &&
      !rest.includes("--cached") && !rest.some((arg) => OBJECT_RANGE.test(arg)))) {
    return "worktree_filters";
  }
  if (rest.includes("--submodule=diff")) return "submodule_diff";
  return null;
}

/**
 * 読み取り専用の Git 引数列を組み立てる。
 * object 間 / cached の比較は oid_valid な内容を読む。Git の
 * reuse_worktree_file(..., want_file=0) は would_convert_to_git 時に再利用を拒否する。
 * want_file=1 側へ進ませないため、外部 diff と textconv は常に無効にする。
 * 表示用の diff / --stat だけ引用を外す。-z の機械処理は生のバイト列のままにする。
 * core.quotePath=false でも C0 制御文字は Git が引用したまま残る。
 */
export function buildReadOnlyGitArgs(args: string[], quotePaths?: boolean): string[] {
  const [command, ...rest] = args;
  const diffFlags = ["diff", "show", "log", "whatchanged"].includes(command)
    ? ["--no-ext-diff", "--no-textconv"] : [];
  const quoting = quotePaths === false ? ["-c", "core.quotePath=false"] : [];
  return [...READ_ONLY_GIT_GLOBAL_ARGS, ...quoting, command, ...diffFlags, ...rest];
}

/** 双方向制御やゼロ幅の書式文字を見える形にする。通常の非 ASCII 文字はそのまま残す。 */
export function escapeFormatControls(text: string): string {
  return text.replace(/[\u061C\u200B-\u200F\u202A-\u202E\u2066-\u2069\u2028\u2029\uFEFF]/g, (char) => {
    const code = char.codePointAt(0) ?? 0;
    return `\\u${code.toString(16).padStart(4, "0")}`;
  });
}

/**
 * 表示用の一覧で使うパス表記。-z は改行・タブ等の引用も外すため、改行入りの名前で
 * 節見出し（`## ...`）を偽装できてしまう。制御文字を含む名前だけ JSON 文字列として
 * 再エスケープする（replacementPatch のヘッダーと同じ考え方）。件数と changedFiles は生の名前のまま扱う。
 */
export function displayPath(name: string): string {
  return /[\x00-\x1f\x7f]/.test(name) ? JSON.stringify(name) : name;
}

/**
 * Windows 作業ツリー reader へ渡してよい相対パスの一覧かを返す。
 * 区切りは `/` のみ。`\`・`:`・制御文字・空成分・`.`/`..`・末尾の `.`/空白・`.git`・予約デバイス名・
 * 大文字小文字だけが違う重複は拒否する。
 */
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

/**
 * `git diff --raw --no-renames -z <range>` の出力で、比較が完全と言えない最初の問題を返す。
 * 形式を読めない記録は "modes"、gitlink（160000）を含む記録は "submodule"。問題が無ければ null。
 */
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

/**
 * `git config --null --get-regexp ...` の NUL 区切りレコードから、snapshot に影響する設定を読む。
 * 対応外の値は理由コードで返す。
 */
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

/** `git ls-files --stage -v -z` のレコードを パス → {mode, oid} にする。stage 0 の通常ファイルだけを受け入れる。 */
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

/** `git ls-tree -r -z HEAD` のレコードを パス → {mode, oid} にする。通常の blob だけを受け入れる。 */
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

const UNSUPPORTED_ATTRIBUTES = ["filter", "diff", "text", "eol", "crlf", "ident", "working-tree-encoding"];

/**
 * `git check-attr --all -z` の（パス, 属性, 値）の3つ組から、`-text` / `-crlf` で生バイトのまま扱うパスを集める。
 * 変換を伴う属性（filter・diff・ident など）が設定されていれば対応外として返す。
 */
export function parseAttributeRecords(records: string[]):
  { ok: boolean; reason?: "attributes_invalid" | "attributes_unsupported"; rawPaths?: Set<string> } {
  if (records.length % 3 !== 0) return { ok: false, reason: "attributes_invalid" };
  const rawPaths = new Set<string>();
  for (let offset = 0; offset < records.length; offset += 3) {
    if (["text", "crlf"].includes(records[offset + 1]) && records[offset + 2] === "unset") rawPaths.add(records[offset]);
    if (UNSUPPORTED_ATTRIBUTES.includes(records[offset + 1]) &&
      !["unspecified", "unset"].includes(records[offset + 2])) return { ok: false, reason: "attributes_unsupported" };
  }
  return { ok: true, rawPaths };
}

/**
 * core.autocrlf が有効なときの、通常 UTF-8 テキストの作業ツリー内容を Git の clean 形（LF）にする。
 * Git v2.55.0 convert.c: convert_attrs の AUTO、crlf_to_git、has_crlf_in_index。
 * この範囲は gather_stats の nonprintable=0 なので convert_is_binary=false と証明できる。
 * 混在改行・bare CR・index CRLF・バイナリ相当は未対応として理由コードで返す。
 */
export function toGitCleanForm(bytes: Buffer, indexedBytes: Buffer):
  { ok: boolean; reason?: "binary_conversion" | "crlf_index" | "mixed_eol"; bytes?: Buffer } {
  const ordinaryText = (content: Buffer) => {
    const text = content.toString("utf8");
    if (!Buffer.from(text, "utf8").equals(content) || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(text)) return null;
    return text;
  };
  const indexedText = ordinaryText(indexedBytes);
  if (indexedText === null) return { ok: false, reason: "binary_conversion" };
  if (indexedText.includes("\r")) return { ok: false, reason: "crlf_index" };
  const text = ordinaryText(bytes);
  if (text === null) return { ok: false, reason: "binary_conversion" };
  const withoutPairs = text.replace(/\r\n/g, "");
  if (withoutPairs.includes("\r") || (text.includes("\r\n") && withoutPairs.includes("\n"))) return { ok: false, reason: "mixed_eol" };
  return { ok: true, bytes: text.includes("\r\n") ? Buffer.from(text.replace(/\r\n/g, "\n"), "utf8") : bytes };
}

/**
 * 全行 hunk の unified diff を組み立てる。before / after は null（存在しない側）か UTF-8 のバイト列。
 * どちらかが NUL を含む・UTF-8 として不可逆なら null を返す（呼出元が失敗にする）。
 * 内容も mode も同じなら空文字列。
 */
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
