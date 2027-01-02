import type { SpawnSyncOptionsWithStringEncoding } from "node:child_process";
export interface ProcessOptions extends Omit<SpawnSyncOptionsWithStringEncoding, "encoding"> {
  encoding?: BufferEncoding;
  onProcessLookupDiagnostic?: (record: unknown) => void;
  runCommandImpl?: typeof runCommand;
}
import childProcess from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { performance } from "node:perf_hooks";
import { windowsHelperPath } from "./windows-helper.mjs";

const PROCESS_LOOKUP_TIMEOUT_MS = 10000;
const WINDOWS_START_KEY_PREFIX = "win32-filetime:";

function reportProcessLookupFailure(options, lookup, startedAt, begin, timeoutMs, result, error) {
  const code = error?.code;
  const errorCode = typeof code === "string" && /^[A-Z0-9_]{1,32}$/.test(code) ? code : null;
  const signal = typeof result?.signal === "string" && /^[A-Z0-9]{1,16}$/.test(result.signal) ? result.signal : null;
  const record = {
    event: "process-lookup", ...lookup, parentPid: process.pid, startedAt,
    timeoutMs, elapsedMs: Math.round((performance.now() - begin) * 10) / 10,
    outcome: errorCode === "ETIMEDOUT" ? "timeout" : error ? "error" : signal ? "signal" : "exit",
    status: Number.isInteger(result?.status) ? result.status : null, signal, errorCode,
    lastPhase: result ? "helper-returned" : "helper-not-returned"
  };
  try { options.onProcessLookupDiagnostic?.(record); } catch { }
  try { fs.writeSync(process.stderr.fd, `[grok] Process lookup diagnostic ${JSON.stringify(record)}\n`); } catch { }
}

function runProcessLookup(run, args, options: ProcessOptions, lookup = {}) {
  const timeoutMs = PROCESS_LOOKUP_TIMEOUT_MS;
  const begin = performance.now();
  const startedAt = new Date().toISOString();
  let result;
  try {
    result = run(windowsHelperPath(), args, { shell: false, timeout: timeoutMs, maxBuffer: 64 * 1024 });
  } catch (error) {
    reportProcessLookupFailure(options, lookup, startedAt, begin, timeoutMs, null, error);
    throw error;
  }
  if (result && (result.error || result.signal || result.status !== 0)) {
    reportProcessLookupFailure(options, lookup, startedAt, begin, timeoutMs, result, result.error);
  }
  return result;
}

export function quoteShellArgument(value) {
  const text = String(value ?? "");
  if (text && !/[\s"'`$&|<>^()]/.test(text)) {
    return text;
  }
  if (/^".*"$/.test(text)) {
    return text;
  }
  return `"${text.replace(/"/g, '\\"')}"`;
}

export function buildShellCommand(command: string, args: string[] = []) {
  const quoted = quoteShellArgument(command);
  const head = quoted === command && /[,;=]/.test(quoted) ? `"${quoted}"` : quoted;
  return [head, ...args.map((arg) => quoteShellArgument(arg))].join(" ");
}

export function resolveWindowsCommandOnPath(name: string, env: NodeJS.ProcessEnv, extensions: string[]): string | null {
  const key = Object.keys(env).sort().find((candidate) => candidate.toUpperCase() === "PATH");
  for (const entry of String((key && env[key]) || "").split(";")) {
    const directory = entry.trim().replace(/^"(.*)"$/, "$1");
    if (!/^(?:[a-z]:[\\/]|[\\/]{2})/i.test(directory)) continue;
    for (const extension of extensions) {
      const file = path.win32.join(directory, name + extension);
      try {
        if (fs.statSync(file).isFile()) return file;
      } catch {
      }
    }
  }
  return null;
}

export function runCommand(command: string, args: string[] = [], options: ProcessOptions = {}) {
  const shell = options.shell ?? (process.platform === "win32");
  const useShell = Boolean(shell);
  const result = childProcess.spawnSync(useShell ? buildShellCommand(command, args) : command, useShell ? [] : args, {
    cwd: options.cwd,
    env: options.env,
    encoding: options.encoding ?? "utf8",
    input: options.input,
    maxBuffer: options.maxBuffer,
    timeout: options.timeout,
    stdio: options.stdio ?? "pipe",
    shell,
    windowsHide: true
  });

  return {
    command,
    args,
    status: result.status ?? 0,
    signal: result.signal ?? null,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
    error: result.error ?? null
  };
}

export function binaryAvailable(command, versionArgs = ["--version"], options: ProcessOptions = {}) {
  const direct = process.platform === "win32" && path.win32.isAbsolute(command) && /\.exe$/i.test(command);
  const result = runCommand(command, versionArgs, direct ? { ...options, shell: false } : options);
  if (result.error && (result.error as NodeJS.ErrnoException).code === "ENOENT") {
    return { available: false, detail: "not found" };
  }
  if (result.error) {
    return { available: false, detail: result.error.message };
  }
  if (result.signal) {
    return { available: false, detail: `signal ${result.signal}` };
  }
  if (result.status !== 0) {
    const detail = result.stderr.trim() || result.stdout.trim() || `exit ${result.status}`;
    return { available: false, detail };
  }
  return { available: true, detail: result.stdout.trim() || result.stderr.trim() || "ok" };
}

export function getProcessSnapshot(pid, options: ProcessOptions = {}) {
  if (!Number.isInteger(pid) || pid <= 0) return null;
  const run = options.runCommandImpl ?? runCommand;
  try {
    const result = runProcessLookup(run, ["identity", String(pid)], options, { lookup: "snapshot", targetPid: pid });
    if (!result || result.error || result.signal || result.status !== 0) return null;
    const identity = /^([1-9][0-9]{0,18})(?:\r?\n)?$/.exec(result.stdout);
    return identity && identity[0] === result.stdout ? { startKey: WINDOWS_START_KEY_PREFIX + identity[1] } : null;
  } catch {
    return null;
  }
}

export function formatCommandFailure(result) {
  const parts = [`${result.command} ${result.args.join(" ")}`.trim()];
  if (result.signal) {
    parts.push(`signal=${result.signal}`);
  } else {
    parts.push(`exit=${result.status}`);
  }
  const stderr = (result.stderr || "").trim();
  const stdout = (result.stdout || "").trim();
  if (stderr) {
    parts.push(stderr);
  } else if (stdout) {
    parts.push(stdout);
  }
  return parts.join(": ");
}
