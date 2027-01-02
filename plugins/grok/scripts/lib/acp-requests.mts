import type { RequestPermissionParams, RequestPermissionResponse } from "./acp-protocol.js";
import fs from "node:fs";
import path from "node:path";

export type PermissionHandler = (params: RequestPermissionParams) => RequestPermissionResponse;
export type AgentRequestContext = {
  cwd: string;
  permissionHandler: PermissionHandler | null;
  writeEnabled: boolean;
  onWriteDenied: () => void;
};
export type AgentRequestAnswer = { result: unknown } | { error: { code: number; message: string; data?: unknown } };

export function buildJsonRpcError(code, message, data?: unknown) {
  return data === undefined ? { code, message } : { code, message, data };
}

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

export function createAllowAllPermissionResponder(): PermissionHandler {
  const once = createReadOnlyPermissionResponder();
  const always = createReadOnlyPermissionResponder({ allowKinds: ["allow_always"] });
  return (params) => (params?.options?.some?.((option) => option?.kind === "allow_once") ? once : always)(params);
}

function withoutExtendedPrefix(value: string): string {
  if (value.startsWith("\\\\?\\UNC\\")) return `\\\\${value.slice(8)}`;
  if (value.startsWith("\\\\?\\")) return value.slice(4);
  return value;
}

export function containWorkspacePath(cwd: string, target: string): string | null {
  if (typeof target !== "string" || !target || typeof cwd !== "string" || !cwd) return null;
  const root = path.resolve(cwd);
  let realRoot: string;
  try { realRoot = withoutExtendedPrefix(fs.realpathSync.native(root)); }
  catch { return null; }
  const resolved = path.resolve(root, target);
  let existing = resolved;
  const missing = [];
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
    if (error?.code === "ENOENT") return null;
    throw error;
  }
  const realTarget = path.resolve(realExisting, ...missing);
  const realRelative = path.relative(realRoot, realTarget);
  if (realRelative === ".." || realRelative.startsWith(".." + path.sep) || path.isAbsolute(realRelative)) return null;
  return realTarget;
}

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
