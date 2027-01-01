// 記録した PID が、記録したときと同じプロセスかを作成時刻で見分ける。
// PID は使い回されるので、確かめられないものを止めたり、落ちたと判定したりしない。
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import process from "node:process";

import { isPidInUse } from "./file-lock.mjs";
import { getProcessSnapshot } from "./process.mjs";

export type ProcessMatch = "same" | "gone" | "unknown";

/** PATH から探すと、作業フォルダーに置かれた別の ps を動かすことがある。時刻は利用者の地域設定で変わらない形で受け取る。 */
function runPs(pid: number, ...fields: string[]) {
  return spawnSync("/bin/ps", [...fields.flatMap((field) => ["-o", `${field}=`]), "-p", String(pid)], { encoding: "utf8", timeout: 10000, env: { ...process.env, LC_ALL: "C", TZ: "UTC" } });
}

/** `/proc/<pid>/stat` の開始時刻。コマンド名は空白や括弧を含むので、最後の `)` の後ろから数える。終了済み（ゾンビ）は null。 */
export function parseLinuxStat(stat: string, bootId: string): string | null {
  const fields = stat.slice(stat.lastIndexOf(")") + 2).trim().split(/\s+/);
  return /^\d+$/.test(fields[19] ?? "") && !/^[ZX]/.test(fields[0]) ? `linux:${bootId}:${fields[19]}` : null;
}

/** `ps -o stat= -o lstart=` の出力。終了済み（ゾンビ）は null。 */
export function parsePsStart(output: string): string | null {
  const [, state, started] = /^\s*(\S+)\s+(\S.*?)\s*$/.exec(output) ?? [];
  return started && !state.startsWith("Z") ? `ps:${started.replace(/\s+/g, " ")}` : null;
}

/** 動いているプロセスの作成時刻。終了済みか、読めなければ null。 */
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

export function matchProcess(pid: number | null | undefined, key: string | null | undefined): ProcessMatch {
  if (!Number.isSafeInteger(pid) || pid <= 0) return "unknown";
  if (!isPidInUse(pid)) return "gone";
  const current = readProcessKey(pid);
  if (current && key) return current === key ? "same" : "gone";
  // 読む間に終了したか、終了済みで親に回収されていないだけのものを、不明と区別する。
  return !isPidInUse(pid) || (!current && isZombie(pid)) ? "gone" : "unknown";
}

/**
 * 起動した Grok が、その子孫も含めて残っていないと確かめられたか。確かめられなければ false。
 * Windows は helper が消えると、その helper だけが持つ Job が閉じて中のプロセスがすべて終わる。
 * ほかの OS は先頭のプロセスが消えても子孫が残るので、プロセスグループが空かを見る。
 */
export function isAgentGone(agent: { pid: number | null; processKey: string | null } | null): boolean {
  if (!agent || !Number.isSafeInteger(agent.pid) || agent.pid <= 0) return false;
  if (process.platform === "win32") return matchProcess(agent.pid, agent.processKey) === "gone";
  try {
    process.kill(-agent.pid, 0);
  } catch (error) {
    if (error?.code === "ESRCH") return true;
  }
  // グループが残る間、その番号は新しいプロセスに使われない。別のプロセスが使っていれば、元のグループは空になっている。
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
