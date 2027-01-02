import type { AcpClientOptions, AcpNotification, SessionUpdate, SessionUpdateNotification, StopReason } from "./acp-protocol.js";
import { emitProgress, NEWEST_DEFAULT, resumeSession, selectDefaultModel, startSession, type ProgressReporter } from "./session-config.mjs";
export { EFFORT_NOT_APPLIED } from "./session-config.mjs";
import { withoutRepositoryVariables } from "./git-env.mjs";
import { runAndClose } from "./owned-client.mjs";
import { isStopRequested, STOP_REQUEST_EVENT } from "./stop-request.mjs";
interface GrokOptions {
  grokBin?: string;
  onStderr?: (chunk: string) => void;
  effort?: string;
  env?: NodeJS.ProcessEnv;
  instructions?: string;
  mcpServers?: unknown[];
  model?: string;
  onProgress?: ProgressReporter;
  onUpdate?: (update: SessionUpdate) => void;
  onAuthRejected?: () => void;
  permissionHandler?: AcpClientOptions["permissionHandler"];
  onWriteDenied?: (reason: string) => void;
  outputSchema?: unknown;
  prompt?: string;
  readOnly?: boolean;
  resumeSessionId?: string;
}
interface TurnCollectorState {
  sessionId: string;
  onProgress: ProgressReporter | null;
  agentMessage: string;
  messageAfterTools: string | null;
  reasoningBuffer: string;
  reasoning: string[];
  toolCalls: Map<string, { title: string; status: string }>;
  touchedFiles: Set<string>;
  commandExecutions: { command: string; status: string }[];
  usage: unknown;
  stopReason: StopReason | null;
}
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { stripVTControlCharacters } from "node:util";

import { readJsonFile } from "./fs.mjs";
import { READ_ONLY_GIT_GLOBAL_ARGS } from "./git.mjs";
import { FILTERED_FILES_RULE } from "./git-parse.mjs";
import {
  GrokAcpClient,
  getAcpPromptFailureEvidence,
  getAcpPromptSuccessEvidence,
  createAllowAllPermissionResponder,
  createReadOnlyPermissionResponder
} from "./acp.mjs";
import { binaryAvailable, runCommand } from "./process.mjs";
import { READ_ONLY_COMMANDS, classifyShellCommand } from "./shell-allowlist.mjs";
function looksLikeVerificationCommand(command) {
  return /\b(test|tests|lint|build|typecheck|type-check|check|verify|validate|pytest|jest|vitest|cargo test|npm test|pnpm test|yarn test|go test|mvn test|gradle test|tsc|eslint|ruff)\b/i.test(command);
}
import { t } from "./i18n.mjs";
import { extractGeneratedImagePaths, failedToolText, isImageGenerationTool } from "./imagine.mjs";
import { isVideoGenerationTool } from "./video.mjs";
import { shortenText } from "./text.mjs";


const DEFAULT_MODEL = NEWEST_DEFAULT;

const MUTATING_TOOL_PATTERN = /(write|edit|create|delete|remove|rename|patch|apply_|multi_edit|str_replace)/i;

function cleanGrokStderr(stderr) {
  return String(stderr ?? "")
    .split(/\r?\n/)
    .map((line) => line.trimEnd())
    .filter((line) => line && !/^\s*(WARNING|warning): proceeding/.test(line))
    .join("\n");
}

export function classifyToolCall(params, cwd): { allowed: boolean; reason: string | null } {
  const call = params?.toolCall ?? {};
  const rawInput = call.rawInput ?? {};

  if (call.kind === "fetch" && rawInput?.variant === "WebFetch") {
    if (Object.keys(rawInput).some((key) => !["variant", "url"].includes(key)) ||
        typeof rawInput.url !== "string") {
      return { allowed: false, reason: t("err.perm_webfetch_url_only") };
    }
    try {
      const url = new URL(rawInput.url);
      if (["https:", "http:"].includes(url.protocol) && !url.username && !url.password) {
        return { allowed: true, reason: null };
      }
    } catch {
    }
    return { allowed: false, reason: t("err.perm_webfetch_http") };
  }

  const command = typeof rawInput === "object" && rawInput ? rawInput.command ?? rawInput.cmd : null;
  if (typeof command === "string") {
    return classifyShellCommand(command, cwd);
  }

  const name = [call.title, call.kind].filter(Boolean).join(" ");
  if (MUTATING_TOOL_PATTERN.test(name)) {
    return { allowed: false, reason: t("err.perm_tool_modifies_files") };
  }

  return { allowed: false, reason: t("err.perm_tool_unknown") };
}

function createReviewPermissionHandler(cwd, onProgress, onDenied = (_reason) => {}): NonNullable<AcpClientOptions["permissionHandler"]> {
  const readOnly = createReadOnlyPermissionResponder();
  const deny = createReadOnlyPermissionResponder({ allowKinds: [] });
  return (params) => {
    const verdict = classifyToolCall(params, cwd);
    const permissionOptions = Array.isArray(params?.options) ? params.options : [];
    if (verdict.allowed && permissionOptions.some((option) => option?.kind === "allow_once")) {
      return readOnly(params);
    }

    const reason = verdict.reason ?? t("err.perm_no_allow_option");
    const denial = `${reason}: ${shortenText(params?.toolCall?.title ?? t("err.perm_unknown_tool"), 60)}`;
    onDenied(denial);
    emitProgress(
      onProgress,
      `Denied during read-only review (${reason}): ${shortenText(params?.toolCall?.title ?? t("err.perm_unknown_tool"), 60)}`,
      "running"
    );

    return deny(params);
  };
}

function createImaginePermissionHandler(onProgress, onDenied = (_reason: string) => {}): NonNullable<AcpClientOptions["permissionHandler"]> {
  const allow = createReadOnlyPermissionResponder();
  const deny = createReadOnlyPermissionResponder({ allowKinds: [] });
  return (params) => {
    const tool = params?.toolCall;
    const permissionOptions = Array.isArray(params?.options) ? params.options : [];
    if (isImageGenerationTool(tool) && permissionOptions.some((option) => option?.kind === "allow_once")) return allow(params);
    const reason = isImageGenerationTool(tool)
      ? t("err.perm_imagine_no_option")
      : t("err.perm_imagine_only");
    const title = tool?.title ?? t("err.perm_unknown_tool");
    onDenied(`${reason}: ${shortenText(title, 60)}`);
    emitProgress(onProgress, `Denied during imagine (${reason}): ${shortenText(title, 60)}`, "running");
    return deny(params);
  };
}

function createVideoPermissionHandler(onProgress, onDenied = (_reason: string) => {}): NonNullable<AcpClientOptions["permissionHandler"]> {
  const allow = createReadOnlyPermissionResponder();
  const deny = createReadOnlyPermissionResponder({ allowKinds: [] });
  let used = false;
  return (params) => {
    const tool = params?.toolCall;
    const permissionOptions = Array.isArray(params?.options) ? params.options : [];
    const video = isVideoGenerationTool(tool);
    if (video && !used && permissionOptions.some((option) => option?.kind === "allow_once")) {
      used = true;
      return allow(params);
    }
    const reason = !video ? t("err.perm_video_only") : used ? t("err.perm_video_once") : t("err.perm_video_no_option");
    const title = tool?.title ?? t("err.perm_unknown_tool");
    onDenied(`${reason}: ${shortenText(title, 60)}`);
    emitProgress(onProgress, `Denied during video (${reason}): ${shortenText(title, 60)}`, "running");
    return deny(params);
  };
}

const AUTH_RETRY_LIMIT = 4;

function isAuthRetryExhausted(update: { sessionUpdate?: string; type?: string; attempt?: unknown; reason?: unknown } | undefined) {
  return update?.sessionUpdate === "retry_state" && update.type === "retrying" &&
    typeof update.attempt === "number" && update.attempt >= AUTH_RETRY_LIMIT &&
    typeof update.reason === "string" && /^Re-authenticating after 401\b/.test(update.reason);
}

function createTurnCollector(sessionId: string, options: GrokOptions = {}) {
  const state: TurnCollectorState = {
    sessionId,
    onProgress: options.onProgress ?? null,
    agentMessage: "",
    messageAfterTools: null,
    reasoningBuffer: "",
    reasoning: [],
    toolCalls: new Map(),
    touchedFiles: new Set(),
    commandExecutions: [],
    usage: null,
    stopReason: null
  };

  const handle = (message: AcpNotification) => {
    const method = message?.method;

    if (method === "_x.ai/session_notification") {
      const update = (message.params as { update?: { sessionUpdate?: string; usage?: unknown } })?.update;
      if (update?.sessionUpdate === "response_completed" && update.usage) {
        state.usage = update.usage;
      }
      if (isAuthRetryExhausted(update)) options.onAuthRejected?.();
      return;
    }

    if (method !== "session/update") {
      return;
    }

    const params = (message as SessionUpdateNotification).params;
    const update = params?.update;
    if (!update || [params, update].some((part) => (part as { _meta?: { isReplay?: unknown } })._meta?.isReplay === true)) {
      return;
    }
    options.onUpdate?.(update);

    switch (update.sessionUpdate) {
      case "agent_message_chunk": {
        const text = (update.content as { text?: string })?.text ?? "";
        state.agentMessage += text;
        if (state.messageAfterTools !== null) state.messageAfterTools += text;
        return;
      }
      case "agent_thought_chunk": {
        state.reasoningBuffer += (update.content as { text?: string })?.text ?? "";
        return;
      }
      case "tool_call": {
        state.messageAfterTools = "";
        const title = update.title ?? update.toolCallId;
        state.toolCalls.set(update.toolCallId, { title, status: update.status ?? "pending" });
        emitProgress(state.onProgress, `Tool: ${shortenText(title, 60)}`, "running", { sessionId });
        return;
      }
      case "tool_call_update": {
        const existing: Partial<{ title: string; status: string }> = state.toolCalls.get(update.toolCallId) ?? {};
        const merged = {
          title: update.title ?? existing.title ?? update.toolCallId,
          status: update.status ?? existing.status ?? "pending"
        };
        state.toolCalls.set(update.toolCallId, merged);

        for (const location of update.locations ?? []) {
          if (location?.path) {
            state.touchedFiles.add(location.path);
          }
        }

        const command =
          typeof update.rawInput === "object" && update.rawInput
            ? (update.rawInput as { command?: unknown; cmd?: unknown }).command ?? (update.rawInput as { cmd?: unknown }).cmd ?? null
            : null;
        if (command && looksLikeVerificationCommand(String(command))) {
          state.commandExecutions.push({ command: String(command), status: merged.status });
        }
        return;
      }
      default:
        return;
    }
  };

  const finalize = () => {
    state.reasoning = splitReasoningSections(state.reasoningBuffer);
    return state;
  };

  return { state, handle, finalize };
}

function splitReasoningSections(buffer) {
  const text = String(buffer ?? "").trim();
  if (!text) {
    return [];
  }
  return text
    .split(/\n{2,}/)
    .map((section) => section.replace(/\s+/g, " ").trim())
    .filter(Boolean);
}

async function withGrok(cwd, handler, options: GrokOptions = {}) {
  const client = await GrokAcpClient.connectForeground(cwd, {
    ...options, onAgentOwner: (agentPid) => emitProgress(options.onProgress, agentPid === null ? "Starting Grok." : "Grok started.", "starting", { agentPid })
  });
  return runAndClose(client, handler);
}

async function runPrompt(client, sessionId, promptText, options: GrokOptions = {}) {
  const stop = new AbortController();
  const collector = createTurnCollector(sessionId, { onProgress: options.onProgress, onUpdate: options.onUpdate,
    onAuthRejected: () => stop.abort(Object.assign(new Error(t("err.auth_rejected")), { classification: "sign-in-rejected" })) });
  client.setNotificationHandler(collector.handle);

  let stopReason = null;
  let error = null;
  let originalFailure;
  let promptAttempted = false;
  let promptRequestId = null;
  const interrupt = () => stop.abort(new Error(t("err.run_stopped")));
  process.on(STOP_REQUEST_EVENT, interrupt);
  if (isStopRequested()) interrupt();
  try {
    promptAttempted = !stop.signal.aborted;
    promptRequestId = client.nextId;
    const response = await client.request("session/prompt", { sessionId, prompt: [{ type: "text", text: promptText }] }, { signal: stop.signal });
    const evidence = getAcpPromptSuccessEvidence(response, client);
    if (!evidence || evidence.method !== "session/prompt" || evidence.requestId !== promptRequestId) {
      throw Object.assign(new Error(t("err.prompt_unverified")), { turnStopUnconfirmed: true });
    }
    stopReason = evidence.stopReason;
    if (typeof stopReason !== "string" || !["end_turn", "cancelled", "refusal", "max_tokens", "max_turn_requests"].includes(stopReason)) {
      throw Object.assign(new Error(t("err.prompt_no_terminal")), { turnStopUnconfirmed: true });
    }
  } catch (caught) {
    originalFailure = caught;
    error = caught instanceof Error ? caught : new Error(t("err.prompt_non_error"), { cause: caught });
  } finally { client.setNotificationHandler(null); }

  collector.state.stopReason = stopReason;
  collector.finalize();
  const evidence = error && promptAttempted ? getAcpPromptFailureEvidence(error, client) : null;
  const terminal = evidence?.requestId === promptRequestId && evidence?.method === "session/prompt" && evidence?.terminal === "confirmed";
  let reportedUnconfirmed = false;
  try { reportedUnconfirmed = error?.turnStopUnconfirmed === true || (originalFailure != null && originalFailure !== error && originalFailure.turnStopUnconfirmed === true); }
  catch { reportedUnconfirmed = true; }
  return { ...collector.state, error, turnStopUnconfirmed: Boolean(reportedUnconfirmed || (error && promptAttempted && !terminal && error !== stop.signal.reason)), promptNotSent: !promptAttempted, stopRequested: error != null && error === stop.signal.reason };

}

function buildResultStatus(turnState) {
  if (turnState.error) {
    return "failed";
  }
  switch (turnState.stopReason) {
    case "end_turn":
      return "completed";
    case "cancelled":
      return "cancelled";
    case "refusal":
      return "refused";
    case "max_tokens":
    case "max_turn_requests":
      return "truncated";
    default:
      return "unknown";
  }
}

function readWindowsEnv(env, name) {
  const key = Object.keys(env).find((candidate) => candidate.toUpperCase() === name);
  return key === undefined ? undefined : env[key];
}

function resolveWindowsCommandOnPath(name, env) {
  const extensions = (readWindowsEnv(env, "PATHEXT") || ".COM;.EXE;.BAT;.CMD")
    .split(";").map((extension) => extension.trim()).filter(Boolean);
  const candidates = path.win32.extname(name) ? [name] : extensions.map((extension) => name + extension);
  for (const directory of String(readWindowsEnv(env, "PATH") ?? "").split(";")) {
    const dir = directory.trim().replace(/^"(.*)"$/, "$1");
    if (!dir || !path.win32.isAbsolute(dir)) continue;
    for (const candidate of candidates) {
      const full = path.win32.join(dir, candidate);
      try {
        if (fs.statSync(full).isFile()) return full;
      } catch {
      }
    }
  }
  return null;
}

function isBareCommandName(command) {
  return !/[\\/:]/.test(command);
}

function resolveGrokBin(env = process.env) {
  const configured = env.GROK_BIN;
  let bin = configured || "grok";
  if (!configured) {
    const home = env.USERPROFILE ?? env.HOME ?? os.homedir();
    const bundled = path.join(home, ".grok", "bin", process.platform === "win32" ? "grok.exe" : "grok");
    if (fs.existsSync(bundled)) {
      return bundled;
    }
  }
  if (process.platform === "win32" && isBareCommandName(bin)) {
    bin = resolveWindowsCommandOnPath(bin, env) ?? bin;
  }
  return bin;
}

const isDirectory = (cwd) => {
  try { return fs.statSync(cwd).isDirectory(); } catch { return false; }
};

export function getGrokAvailability(cwd, env = process.env, { version = true } = {}) {
  const availability = probeGrok(cwd, env, version);
  if (!availability.available && !isDirectory(cwd)) return { available: false, bin: availability.bin, reason: "bad-cwd", detail: String(cwd) };
  return availability;
}

function probeGrok(cwd, env, withVersion: boolean) {
  const bin = resolveGrokBin(env);
  if (process.platform === "win32" && isBareCommandName(bin)) {
    return { available: false, bin, reason: "not-installed", detail: `${bin} was not found on PATH` };
  }
  const spawnOptions = { cwd, env: withoutRepositoryVariables(env), shell: process.platform === "win32" };

  const agentStatus = binaryAvailable(bin, ["agent", "stdio", "--help"], spawnOptions);
  if (agentStatus?.available && !withVersion) return { available: true, bin };

  const versionStatus = binaryAvailable(bin, ["--version"], spawnOptions);
  if (!versionStatus?.available) {
    return { available: false, bin, reason: "not-installed", detail: versionStatus?.detail ?? null };
  }
  if (!agentStatus?.available) {
    return { available: false, bin, reason: "missing-agent-stdio", detail: agentStatus?.detail ?? null };
  }
  return { available: true, bin, version: versionStatus.detail ?? null };
}

function isSignInExpired(cwd, bin, env) {
  const result = runCommand(bin, ["models"], { cwd, env: withoutRepositoryVariables(env), shell: process.platform === "win32", timeout: 30000 });
  return /^\s*You are not authenticated\b/im.test(`${result.stdout}\n${result.stderr}`);
}

const PLAN_USAGE_MAX_LINES = 40;
const PLAN_USAGE_MAX_CHARS = 2000;

function readPlanUsage(cwd, bin, env): { available: boolean; text: string | null } {
  const result = runCommand(bin, ["usage"], { cwd, env: withoutRepositoryVariables(env), shell: process.platform === "win32", timeout: 20000 });
  const succeeded = result.status === 0 && !result.error && !result.signal;
  const text = succeeded
    ? stripVTControlCharacters(result.stdout)
      .replace(/\r\n?/g, "\n")
      .replace(/(?![\n\t])[\p{Cc}\p{Cf}]/gu, "")
      .split("\n").map((line) => line.trimEnd()).join("\n")
      .replace(/^\n+|\n+$/g, "")
      .split("\n").slice(0, PLAN_USAGE_MAX_LINES).join("\n")
      .slice(0, PLAN_USAGE_MAX_CHARS)
    : "";
  return text ? { available: true, text } : { available: false, text: null };
}

export async function getGrokAuthStatus(cwd, options: GrokOptions = {}) {
  const env = options.env ?? process.env;
  const availability = getGrokAvailability(cwd, env);
  if (!availability.available) {
    return { authenticated: false, reason: "grok-missing", availability };
  }

  const usingApiKey = Boolean(env.XAI_API_KEY);
  const { permissionDenials, onDenied } = createPermissionDenialLog();

  try {
    return await withGrok(
      cwd,
      async (client) => {
        const methods = client.initializeResult?.authMethods ?? [];
        try {
          const session = await client.request("session/new", { cwd, mcpServers: [] });
          if (permissionDenials.length) {
            return { authenticated: false, reason: "check-failed", detail: permissionDenials.join("; "), availability };
          }
          if (!usingApiKey && isSignInExpired(cwd, availability.bin, env)) {
            return { authenticated: false, reason: "sign-in-rejected", detail: t("err.auth_rejected"), availability };
          }
          const currentModelId = session.models?.currentModelId ?? null;
          const availableModels: string[] = session.models?.availableModels?.map((model) => model.modelId) ?? [];
          return {
            authenticated: true,
            method: usingApiKey ? "api-key" : "browser-login",
            currentModelId,
            availableModels,
            defaultModel: availableModels.length ? selectDefaultModel(availableModels, currentModelId, resolveRunModel({}, env)) : null,
            planUsage: readPlanUsage(cwd, availability.bin, env),
            agentVersion: client.initializeResult?._meta?.agentVersion ?? null,
            availability
          };
        } catch (error) {
          const authenticationRequired = !permissionDenials.length && error?.rpcResponseReceived === true && /\bauthentication required\b/i.test(error.message ?? "");
          return {
            authenticated: false,
            reason: authenticationRequired ? "not-authenticated" : "check-failed",
            detail: permissionDenials.length ? permissionDenials.join("; ") : error?.message ?? String(error),
            authMethods: methods.map((method) => method.id),
            availability
          };
        }
      },
      { grokBin: availability.bin, env, readOnly: true,
        permissionHandler: createReviewPermissionHandler(cwd, options.onProgress, onDenied), onWriteDenied: onDenied }
    );
  } catch (error) {
    return { authenticated: false, reason: permissionDenials.length ? "check-failed" : "connect-failed", detail: permissionDenials.length ? permissionDenials.join("; ") : error?.message ?? String(error), availability,
      ...(error?.turnStopUnconfirmed ? { turnStopUnconfirmed: true } : {}) };
  }
}

export function requireGrokAvailability(cwd, env = process.env) {
  const availability = getGrokAvailability(cwd, env, { version: false });
  if (!availability.available) {
    throw new Error(grokMissingMessage(availability));
  }
  return availability;
}

function resolveRunModel(options: GrokOptions, env: NodeJS.ProcessEnv): string | null {
  return options.model ?? env.GROK_PLUGIN_MODEL ?? null;
}

function reportedModel(session, requested: string | null) {
  return session.effectiveModel ?? requested;
}

function createPermissionDenialLog() {
  const permissionDenials: string[] = [];
  const onDenied = (reason: string) => permissionDenials.push(reason);
  return { permissionDenials, onDenied };
}

export const GROK_INSTALL_COMMANDS = {
  windows: "irm https://x.ai/cli/install.ps1 | iex",
  unix: "curl -fsSL https://x.ai/cli/install.sh | bash"
} as const;

export function missingGrokDetail(availability): string | null {
  const detail = availability?.reason === "not-installed" ? availability.detail : null;
  if (!detail || detail === "not found" || / was not found on PATH$/.test(detail) || detail.includes("\ufffd")) return null;
  return detail;
}

export function grokMissingMessage(availability) {
  if (availability?.reason === "bad-cwd") return t("err.cwd_unusable", { path: availability.detail });
  if (availability?.reason === "missing-agent-stdio") return t("err.grok_missing_agent_stdio");
  const detail = missingGrokDetail(availability);
  const message = t("err.grok_not_installed", GROK_INSTALL_COMMANDS);
  return detail ? `${message}\n${detail}` : message;
}

function prepareRun(cwd, options: GrokOptions, requirePrompt = false) {
  const env = options.env ?? process.env;
  const availability = requireGrokAvailability(cwd, env);
  const prompt = options.prompt?.trim() || "";
  if (requirePrompt && !prompt) throw new Error(t("cli.prompt_required"));
  const model = resolveRunModel(options, env);
  const { permissionDenials, onDenied } = createPermissionDenialLog();
  return { env, availability, prompt, model, permissionDenials, onDenied };
}

async function openSession(client, cwd, options: GrokOptions, model, label: "review" | "task" | "imagine" | "video", effort) {
  emitProgress(options.onProgress, `Starting Grok ${label} session.`, "starting");
  const sessionOptions = { model, defaultModel: DEFAULT_MODEL, effort, onProgress: options.onProgress, mcpServers: [] };
  const session = options.resumeSessionId
    ? await resumeSession(client, cwd, options.resumeSessionId, sessionOptions)
    : await startSession(client, cwd, sessionOptions);
  const sessionId = session.sessionId;
  emitProgress(options.onProgress, `Session ready (${sessionId}).`, "starting", { sessionId });
  return { session, sessionId };
}

export async function runGrokReview(cwd, options: GrokOptions = {}) {
  const { env, availability, model, permissionDenials, onDenied } = prepareRun(cwd, options);

  return withGrok(
    cwd,
    async (client) => {
      const { session, sessionId } = await openSession(client, cwd, options, model, "review", options.effort);

      const promptText = buildReviewPrompt(options);
      const promptOptions = { onProgress: options.onProgress };
      let turnState = await runPrompt(client, sessionId, promptText, promptOptions);
      let repaired = false;

      if (options.outputSchema && !turnState.error && !turnState.turnStopUnconfirmed && turnState.stopReason === "end_turn" && turnState.agentMessage) {
        const attempt = parseStructuredOutput(turnState.agentMessage);
        if (attempt.parseError) {
          emitProgress(options.onProgress, "Grok returned malformed JSON; asking it to re-emit.", "running", {
            sessionId
          });
          const retry = await runPrompt(
            client,
            sessionId,
            buildJsonRepairPrompt(attempt.parseError, options.outputSchema),
            promptOptions
          );
          const rewritten = Array.isArray((parseStructuredOutput(retry.agentMessage).parsed as { findings?: unknown } | null)?.findings);
          turnState = { ...retry, ...(!rewritten || retry.stopRequested ? { agentMessage: turnState.agentMessage } : {}), reasoning: turnState.reasoning, promptNotSent: false };
          repaired = !retry.error && retry.stopReason === "end_turn" && rewritten;
        }
      }

      const reviewStatus = buildResultStatus(turnState);
      return {
        jsonRepaired: repaired,
        permissionDenials,
        status: reviewStatus,
        sessionId,
        model: reportedModel(session, model),
        reviewText: turnState.agentMessage,
        reasoningSummary: turnState.reasoning,
        stopReason: turnState.stopReason,
        usage: turnState.usage,
        error: turnState.error,
        turnStopUnconfirmed: turnState.turnStopUnconfirmed,
        promptNotSent: turnState.promptNotSent,
        stderr: cleanGrokStderr(client.stderr)
      };
    },
    { grokBin: availability.bin, env, onProgress: options.onProgress, readOnly: true,
      permissionHandler: createReviewPermissionHandler(cwd, options.onProgress, onDenied), onWriteDenied: onDenied }
  );
}

const FILTERED_FILES_LINE = `- ${FILTERED_FILES_RULE}\n`;

const READ_ONLY_SHELL_RULES = [
  "- Prefer your built-in file-reading tools (read_file, list_dir, and grep). Simple read-only repository commands such as rg are also available. Do not modify files or run commands with side effects.\n",
  "- The shell uses a command allowlist, not a judgment of whether a script looks read-only. Do not run Python (python/python3/py), Node.js, Bun, other interpreters, or shell wrappers (powershell/pwsh/bash/sh/cmd), including inline scripts with -c, -e, or -Command. Read JSON and verification evidence with read_file and inspect the returned text directly. For multiline files, read_file offset/limit select lines; they cannot split a single long line. If you cannot fully inspect the required content, report that evidence as unverified. Do not run a script to extract or summarize fields.\n",
  "- Plain shell command names available for read-only inspection are: " + [...READ_ONLY_COMMANDS].join(", ") + ". Their arguments still undergo the read-only checks below. Git and Test-Path have separate restricted forms. If a command is unavailable on this OS, use built-in file tools instead of wrapping it in another shell. ACP file requests must stay within the repository; report evidence you cannot access as unverified.\n",
  "- Every Git command must start with: git " + READ_ONLY_GIT_GLOBAL_ARGS.join(" ") + ". Then use a supported read-only subcommand. For diff, log, show and whatchanged, put --no-ext-diff and --no-textconv immediately after the subcommand as its first two arguments (either order), before any other option, revision or -- path separator. Status and blame are denied. Diff must put --cached or --staged immediately after those two guards, or use an exact 40-digit SHA-1 OID..OID or 64-digit SHA-256 OID..OID there. For fixed ranges, only supported display flags may follow; put paths after -- and do not add revisions or use HEAD/branch names. Use the fixed comparison from collection guidance. Grep requires --cached first; --no-index and modified ls-files checks are denied. These flags suppress textconv/external diff; they do not establish an OS sandbox. Example: git " + READ_ONLY_GIT_GLOBAL_ARGS.join(" ") + " diff --no-ext-diff --no-textconv --cached --stat. Use complete option names supported by that specific subcommand and separate short options; options from another subcommand, unknown options, custom pretty formats and --submodule=diff are denied. For example, grep --cached --text is supported, but cat-file --text is denied; use cat-file -p to read an object. Use file tools if a command is unsupported.\n",
  "- For recent commit history, use --since=YYYY-MM-DD with git log and --oneline, not a custom percent-based format. Example: git " + READ_ONLY_GIT_GLOBAL_ARGS.join(" ") + " log --no-ext-diff --no-textconv --since=2026-09-28 --oneline. Replace the example date with the requested starting date.\n",
  "- Avoid PowerShell script blocks and variables, unquoted parentheses or leading @ (quote search patterns that contain parentheses), command substitution, backticks, redirection, and executable paths: the read-only shell policy rejects these even in a read-only command.\n",
  "- Unquoted wildcards (*, ? or [) are rejected in a word that starts with - (a wildcard only after = is fine, as in --include=*.ts), and at the start of a word for find, rg, sed and git; quote the pattern, as in rg -g '*.ts'. Outside quotes, a $ followed by anything other than a letter or digit (except at the end of a word) is rejected. Do not start an unquoted word with =; quote it, as in '=='.\n",
  "- jq is allowed only as jq, then optional flags made of -r -c -e -S -M -s (or --raw-output, --compact-output, --exit-status, --sort-keys, --monochrome-output, --slurp), then one path filter such as .name, .a.b or, in quotes, '.a.b[0].c', then optional file paths made of letters, digits, _ . / - (quote a path containing spaces). Pipes inside a filter, .., functions, variables, --arg, -n and -f are rejected. For any other JSON processing, use read_file.\n",
  FILTERED_FILES_LINE
];

function buildReadOnlyTaskPrompt(prompt: string) {
  return (
    prompt +
    "\n\n---\n\n## Read-only inspection rules\n" +
    "This section only constrains how you inspect the repository. It does not change the request above, the output format it asks for, or the response language.\n" +
    "- This run is read-only. Do not modify, create, delete or rename files, and do not run commands with side effects.\n" +
    READ_ONLY_SHELL_RULES.join("") +
    "- Commands may be joined with |, &&, || or ;, but the first word of every segment must itself be an allowed command from the list above (a pipe into an allowed command is fine). The only PowerShell cmdlet allowed is Test-Path -LiteralPath <path inside the repository>.\n" +
    "- The command line is split at | ; && and || before quotes are considered, so these separators are also rejected inside quoted patterns and jq filters (for example rg \"a|b\" src, rg \"a && b\" src and jq \".scripts | keys\" package.json are denied). For alternatives use repeated -e options, such as rg -e foo -e bar src, or pipe separate allowed commands.\n" +
    "- These characters are rejected even inside quotes: ^ { } < > a lone & (not &&), a $name variable, a %name% or !name! sequence (as in \"100% of 50%\") and a newline. Any argument or quoted text is rejected as a path outside the repository when it contains // or \\/, when \\\\ or a / follows the start, a space, =, a quote, \\ or another / (as in \"GET /api\"; /dev/null is the only exception), or when a single letter followed by a colon follows the start, a space, =, a quote, \\ or / (looks like a drive, as in \"x: number\" or \"\\d:\"). An argument may not mix quoted and unquoted text, and absolute paths, .. path segments, a leading ~ (home directory path) and path-qualified executables are rejected. Use --ignore-case, because a lone -i is rejected. Use sed only as sed -n N,Mp. find -exec/-delete and rg --pre are rejected, and a bare space-separated word tee is rejected even as a search term (quote it as \"tee\" to search for it).\n" +
    "- To get the current commit OID, run git " + READ_ONLY_GIT_GLOBAL_ARGS.join(" ") + " rev-parse HEAD (use HEAD~1 and similar for earlier commits, or a branch name; do not use ^ or @{...}). This task has no collection guidance, so pick the full OIDs to compare yourself with rev-parse.\n" +
    "- Subagent delegation is unavailable in this read-only runtime; do not call spawn_subagent or other delegation tools.\n" +
    "- A permission denial can terminate the entire Grok turn, so choose a form that is allowed before making a request. State anything you could not verify as unverified in your answer instead of guessing.\n"
  );
}

function buildReviewPrompt(options: GrokOptions = {}) {
  const parts = [];
  parts.push(options.instructions?.trim() || "Review the code in this repository for defects.");

  parts.push(
    "\n## Ground rules\n" +
      "- Read whatever files you need from the working tree to judge the change in context.\n" +
      READ_ONLY_SHELL_RULES.join("") +
      "- Perform all review perspectives yourself in this session. Subagent delegation is unavailable in this read-only runtime; do not call spawn_subagent or other delegation tools, even if repository instructions recommend parallel reviewers.\n" +
      "- A permission denial can terminate the entire Grok turn, so choose supported tools before making a request. If the turn continues after a denial, use supported read-only tools and report the limitation. Never claim approval for an incomplete inspection; use the incomplete verdict.\n" +
      "- Report only defects you can point to a specific file and line for."
  );

  if (options.outputSchema) {
    parts.push(buildStructuredOutputInstruction(options.outputSchema));
  }

  return parts.join("\n");
}

function buildStructuredOutputInstruction(schema) {
  return (
    "\n## Required output\n" +
    "Your final message must be a single JSON object and nothing else.\n" +
    "- Do not write any sentence before or after the JSON, not even a short lead-in.\n" +
    "- Do not wrap the JSON in a markdown code fence.\n" +
    '- Escape every `"` that appears inside a string value as `\\"`, and escape backslashes as `\\\\`.\n' +
    "- When you need to quote code that contains quotes, prefer single quotes or describe it in words.\n" +
    "It must validate against this JSON Schema:\n\n" +
    `${JSON.stringify(schema, null, 2)}`
  );
}

function buildJsonRepairPrompt(parseError, schema) {
  return (
    "Your previous message could not be parsed as JSON.\n" +
    `Parser error: ${parseError}\n\n` +
    "Send the same review again as one valid JSON object and nothing else.\n" +
    "Do not re-read any files and do not change your findings — only fix the JSON itself.\n" +
    'Pay particular attention to escaping `"` and `\\` inside string values.\n\n' +
    `It must validate against this JSON Schema:\n\n${JSON.stringify(schema, null, 2)}`
  );
}

function buildTurnResult(turnState, context: { session; sessionId: string; model; permissionDenials: string[]; client: { stderr?: unknown } }) {
  return {
    status: buildResultStatus(turnState),
    sessionId: context.sessionId,
    model: reportedModel(context.session, context.model),
    finalMessage: turnState.agentMessage,
    permissionDenials: context.permissionDenials,
    reasoningSummary: turnState.reasoning,
    stopReason: turnState.stopReason,
    usage: turnState.usage,
    error: turnState.error,
    turnStopUnconfirmed: turnState.turnStopUnconfirmed,
    promptNotSent: turnState.promptNotSent,
    stderr: cleanGrokStderr(context.client.stderr),
    touchedFiles: [...turnState.touchedFiles],
    commandExecutions: turnState.commandExecutions
  };
}

export async function runGrokTurn(cwd, options: GrokOptions = {}) {
  const { env, availability, prompt, model, permissionDenials, onDenied } = prepareRun(cwd, options, true);

  return withGrok(
    cwd,
    async (client) => {
      const { session, sessionId } = await openSession(client, cwd, options, model, "task", options.effort);

      if (!options.readOnly) {
        client.setWriteDeniedHandler(onDenied);
        client.setPermissionHandler(createAllowAllPermissionResponder());
      }

      const turnState = await runPrompt(client, sessionId, options.readOnly ? buildReadOnlyTaskPrompt(prompt) : `${prompt}\n\n---\n\n${FILTERED_FILES_LINE}`, { onProgress: options.onProgress });

      return { ...buildTurnResult(turnState, { session, sessionId, model, permissionDenials, client }), messageAfterTools: turnState.messageAfterTools as string | null };
    },
    { grokBin: availability.bin, env, onProgress: options.onProgress, readOnly: Boolean(options.readOnly),
      ...(options.readOnly ? { permissionHandler: createReviewPermissionHandler(cwd, options.onProgress, onDenied), onWriteDenied: onDenied } : {}) }
  );
}

export async function runGrokImagine(cwd, options: GrokOptions = {}) {
  return runGrokMedia(cwd, options, "imagine");
}

export async function runGrokVideo(cwd, options: GrokOptions = {}) {
  return runGrokMedia(cwd, options, "video");
}

async function runGrokMedia(cwd, options: GrokOptions, label: "imagine" | "video") {
  const { env, availability, prompt, model, permissionDenials, onDenied } = prepareRun(cwd, options, true);
  const imageToolIds = new Set<string>();
  const imagePaths: string[] = [];
  const seen = new Set<string>();
  const failureTexts: string[] = [];
  return withGrok(
    cwd,
    async (client) => {
      const { session, sessionId } = await openSession(client, cwd, options, model, label, options.effort);
      const turnState = await runPrompt(client, sessionId, prompt, {
        onProgress: options.onProgress,
        onUpdate: (update) => {
          const failed = failedToolText(update);
          if (failed) failureTexts.push(failed);
          if (label !== "imagine") return;
          if (!("toolCallId" in update) || typeof update.toolCallId !== "string") return;
          if (isImageGenerationTool({ title: update.title, rawInput: update.rawInput })) imageToolIds.add(update.toolCallId);
          if (!imageToolIds.has(update.toolCallId)) return;
          for (const found of extractGeneratedImagePaths(update)) {
            if (seen.has(found)) continue;
            seen.add(found);
            imagePaths.push(found);
          }
        }
      });
      return {
        ...buildTurnResult(turnState, { session, sessionId, model, permissionDenials, client }),
        imagePaths: [...imagePaths],
        toolFailureText: failureTexts.join("\n")
      };
    },
    { grokBin: availability.bin, env, onProgress: options.onProgress, readOnly: true,
      permissionHandler: (label === "video" ? createVideoPermissionHandler : createImaginePermissionHandler)(options.onProgress, onDenied), onWriteDenied: onDenied }
  );
}

export function parseStructuredOutput(rawOutput, fallback: { failureMessage?: string; status?: string; stopReason?: string; error?: string } = {}) {
  if (!rawOutput) {
    return {
      parsed: null,
      parseError: String(fallback.failureMessage ?? "").trim() || t("err.review_no_final_message"),
      rawOutput: rawOutput ?? "",
      ...fallback
    };
  }

  const candidate = stripJsonFence(rawOutput);

  try {
    return {
      parsed: JSON.parse(candidate),
      parseError: null,
      rawOutput,
      ...fallback
    };
  } catch (error) {
    return {
      parsed: null,
      parseError: error.message,
      rawOutput,
      ...fallback
    };
  }
}

function stripJsonFence(text) {
  const trimmed = String(text).trim();

  const opening = trimmed.indexOf("```");
  if (opening !== -1) {
    const contentStart = trimmed.indexOf("\n", opening + 3);
    if (contentStart !== -1) {
      const closing = trimmed.indexOf("\n```", contentStart + 1);
      if (closing !== -1) {
        return trimmed.slice(contentStart + 1, closing).trim();
      }
    }
  }

  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    return trimmed;
  }

  const firstBrace = trimmed.indexOf("{");
  const lastBrace = trimmed.lastIndexOf("}");
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    return trimmed.slice(firstBrace, lastBrace + 1);
  }

  return trimmed;
}

export function readOutputSchema(schemaPath) {
  return readJsonFile(schemaPath);
}

export { classifyShellCommand, resolveGrokBin };
