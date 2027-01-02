import { spawnSync } from "node:child_process";
import fs from "node:fs";
import process from "node:process";

import { isPidInUse } from "./file-lock.mjs";
import { getProcessSnapshot } from "./process.mjs";

export type ProcessMatch = "same" | "gone" | "unknown";

function runPs(pid: number, ...fields: string[]) {
  return spawnSync("/bin/ps", [...fields.flatMap((field) => ["-o", `${field}=`]), "-p", String(pid)], { encoding: "utf8", timeout: 10000, env: { ...process.env, LC_ALL: "C", TZ: "UTC" } });
}

export function parseLinuxStat(stat: string, bootId: string): string | null {
  const fields = stat.slice(stat.lastIndexOf(")") + 2).trim().split(/\s+/);
  return /^\d+$/.test(fields[19] ?? "") && !/^[ZX]/.test(fields[0]) ? `linux:${bootId}:${fields[19]}` : null;
}

export function parsePsStart(output: string): string | null {
  const [, state, started] = /^\s*(\S+)\s+(\S.*?)\s*$/.exec(output) ?? [];
  return started && !state.startsWith("Z") ? `ps:${started.replace(/\s+/g, " ")}` : null;
}

export function readProcessKey(pid: number): string | null {
  if (!Number.isSafeInteger(pid) || pid <= 0) return null;
  try {
    if (process.platform === "win32") return getProcessSnapshot(pid)?.startKey ?? null;
    if (process.platform === "linux") {
      return parseLinuxStat(fs.readFileSync(`/proc/${pid}/stat`, "utf8"), fs.readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim());
    }
    const result = runPs(pid, "stat", "lstart");
    return result.status === 0 ? parsePsStart(result.stdout) : null;
  } catch {
    return null;
  }
}

let ownKey: string | null = null;

export function readOwnProcessKey(): string | null {
  return ownKey ??= readProcessKey(process.pid);
}

export function matchProcess(pid: number | null | undefined, key: string | null | undefined): ProcessMatch {
  if (!Number.isSafeInteger(pid) || pid <= 0) return "unknown";
  if (!isPidInUse(pid)) return "gone";
  const current = readProcessKey(pid);
  if (current && key) return current === key ? "same" : "gone";
  return !isPidInUse(pid) || (!current && isZombie(pid)) ? "gone" : "unknown";
}

export function isAgentGone(agent: { pid: number | null; processKey: string | null } | null): boolean {
  if (!agent || !Number.isSafeInteger(agent.pid) || agent.pid <= 0) return false;
  if (process.platform === "win32") return matchProcess(agent.pid, agent.processKey) === "gone";
  try {
    process.kill(-agent.pid, 0);
  } catch (error) {
    if (error?.code === "ESRCH") return true;
  }
  const current = readProcessKey(agent.pid);
  return Boolean(current && agent.processKey) && current !== agent.processKey;
}

function isZombie(pid: number): boolean {
  if (process.platform === "win32") return false;
  try {
    const result = runPs(pid, "stat");
    return result.status === 0 && result.stdout.trim().startsWith("Z");
  } catch {
    return false;
  }
}
