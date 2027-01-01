import type { RequestPermissionParams, RequestPermissionResponse } from "./acp-protocol.js";
import fs from "node:fs";
import path from "node:path";

export type PermissionHandler = (params: RequestPermissionParams) => RequestPermissionResponse;
export type AgentRequestContext = {
  cwd: string;
  permissionHandler: PermissionHandler | null;
  /** クライアントがファイル書き込みを許可している（読み取り専用でなく、能力も申告済み）。 */
  writeEnabled: boolean;
  /** 書き込み要求を拒否するときに、拒否の理由を通知する。 */
  onWriteDenied: () => void;
};
export type AgentRequestAnswer = { result: unknown } | { error: { code: number; message: string; data?: unknown } };

export function buildJsonRpcError(code, message, data?: unknown) {
  return data === undefined ? { code, message } : { code, message, data };
}

/**
 * 権限要求へ「読み取り専用なら許可、それ以外は拒否」で答える既定ハンドラ。
 *
 * ACP の options は [{optionId, name, kind}] の配列で、kind は
 * allow_once / allow_always / reject_once / reject_always のいずれか。
 * レビュー用途では書き込みを通したくないので、既定は allow_once だけを拾い、
 * 該当がなければ reject_once へ落とす。
 */
export function createReadOnlyPermissionResponder({ allowKinds = ["allow_once"] }: { allowKinds?: string[] } = {}): PermissionHandler {
  return (params) => {
    const options = Array.isArray(params?.options) ? params.options : [];
    const pick = (kinds) => options.find((option) => kinds.includes(option?.kind));
    const allowed = pick(allowKinds);
    if (allowed) {
      return { outcome: { outcome: "selected", optionId: allowed.optionId } };
    }
    const rejected = pick(["reject_once", "reject_always"]);
    if (rejected) {
      return { outcome: { outcome: "selected", optionId: rejected.optionId } };
    }
    return { outcome: { outcome: "cancelled" } };
  };
}

/**
 * すべての権限要求を許可する応答器。書き込みを伴う task 用。
 * 同じセッションを読み取り専用で再開したときに前の許可が残らないよう、1 回だけの許可があればそれを選ぶ。
 */
export function createAllowAllPermissionResponder(): PermissionHandler {
  const once = createReadOnlyPermissionResponder();
  const always = createReadOnlyPermissionResponder({ allowKinds: ["allow_always"] });
  return (params) => (params?.options?.some?.((option) => option?.kind === "allow_once") ? once : always)(params);
}

/** Windows の `\\?\` を外す。native realpath の戻りを path.resolve へ渡す前に必要。 */
function withoutExtendedPrefix(value: string): string {
  if (value.startsWith("\\\\?\\UNC\\")) return `\\\\${value.slice(8)}`;
  if (value.startsWith("\\\\?\\")) return value.slice(4);
  return value;
}

/**
 * ワークスペース配下に解決できるパスだけを返す。
 * cwd と対象の両方を実パスで比べる。シンボリックリンクの作業ディレクトリ
 * （macOS の /tmp や /var の別名を含む）と、既に解決済みの出力先が同じ実体なら許可する。
 * 語彙上の相対が外に見えても、実体がワークスペース内なら同じ境界である。
 * 実体が外のパス、ワークスペース外へのシンボリックリンク、切れたリンクは null。
 * 未作成の末尾要素も、存在する祖先の実体がワークスペース内なら許可する。
 * native realpath の `\\?\` は比較の前に外す。付けたまま未作成の子を足すと Windows で外に見える。
 */
export function containWorkspacePath(cwd: string, target: string): string | null {
  if (typeof target !== "string" || !target || typeof cwd !== "string" || !cwd) return null;
  const root = path.resolve(cwd);
  let realRoot: string;
  try { realRoot = withoutExtendedPrefix(fs.realpathSync.native(root)); }
  catch { return null; }
  const resolved = path.resolve(root, target);
  let existing = resolved;
  const missing = [];
  // 未作成の write 先も、存在する最深の祖先までリンク先を確認する。
  while (true) {
    try {
      fs.lstatSync(existing);
      break;
    } catch (error) {
      if (error?.code !== "ENOENT") throw error;
      const parent = path.dirname(existing);
      if (parent === existing) return null;
      missing.unshift(path.basename(existing));
      existing = parent;
    }
  }
  let realExisting;
  try {
    realExisting = withoutExtendedPrefix(fs.realpathSync.native(existing));
  } catch (error) {
    // dangling link は新規ファイルと区別して拒否する。
    if (error?.code === "ENOENT") return null;
    throw error;
  }
  const realTarget = path.resolve(realExisting, ...missing);
  const realRelative = path.relative(realRoot, realTarget);
  if (realRelative === ".." || realRelative.startsWith(".." + path.sep) || path.isAbsolute(realRelative)) return null;
  return realTarget;
}

/** `line`（1 始まり）と `limit` が数値のときだけ、その範囲の行を返す。どちらも無ければ全文。 */
export function sliceLines(content: string, line: unknown, limit: unknown): string {
  if (typeof line !== "number" && typeof limit !== "number") return content;
  const lines = content.split("\n");
  const start = typeof line === "number" ? Math.max(0, line - 1) : 0;
  const end = typeof limit === "number" ? start + limit : lines.length;
  return lines.slice(start, end).join("\n");
}

const PATH_ESCAPES_WORKSPACE = "Path escapes the session workspace.";

function readTextFile(params, cwd: string): AgentRequestAnswer {
  const resolved = containWorkspacePath(cwd, params?.path);
  if (!resolved) return { error: buildJsonRpcError(-32602, PATH_ESCAPES_WORKSPACE) };
  const content = fs.readFileSync(resolved, "utf8");
  return { result: { content: sliceLines(content, params?.line, params?.limit) } };
}

function writeTextFile(params, context: AgentRequestContext): AgentRequestAnswer {
  if (!context.writeEnabled) {
    context.onWriteDenied();
    return { error: buildJsonRpcError(-32601, "Client file writes are not enabled for this session.") };
  }
  const resolved = containWorkspacePath(context.cwd, params?.path);
  if (!resolved) return { error: buildJsonRpcError(-32602, PATH_ESCAPES_WORKSPACE) };
  fs.mkdirSync(path.dirname(resolved), { recursive: true });
  fs.writeFileSync(resolved, params?.content ?? "", "utf8");
  return { result: {} };
}

/**
 * agent → client 方向のリクエストへの応答本体（result か error）を決める。
 *
 * ACP ではエージェントが権限確認とファイル I/O をクライアントへ問い合わせる。
 * 応答しないとエージェント側のターンが待ち続けて固まるため、
 * 未対応メソッドにも必ずエラー応答を返して打ち切る。
 * 処理中の例外（ファイル I/O の失敗、権限ハンドラの例外）は投げたままにし、
 * 呼び出し側が -32603 へ変換する。
 */
export function answerAgentRequest(message, context: AgentRequestContext): AgentRequestAnswer {
  switch (message.method) {
    case "session/request_permission":
      return { result: (context.permissionHandler ?? createReadOnlyPermissionResponder())(message.params) };
    case "fs/read_text_file":
      return readTextFile(message.params, context.cwd);
    case "fs/write_text_file":
      return writeTextFile(message.params, context);
    default:
      return { error: buildJsonRpcError(-32601, `Unsupported agent request: ${message.method}`) };
  }
}
