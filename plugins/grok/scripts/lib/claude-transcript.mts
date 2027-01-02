import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";

import { t } from "./i18n.mjs";

export const TRANSCRIPT_PATH_ENV = "GROK_COMPANION_TRANSCRIPT_PATH";
export const MAX_TRANSCRIPT_LENGTH = 120000;
const MAX_TRANSCRIPT_BYTES = 256 * 1024 * 1024;
const INJECTED = /^(?:<(?:command-(?:name|message|args)|local-command-[a-z]+|bash-(?:input|stdout|stderr)|task-notification|user-prompt-submit-hook|side-sessions-event|ci-monitor-event)\b|\[Request interrupted by user(?: for tool use)?\]$)/;
const PART_TAG = /<(\/?)(system-reminder|artifact-view-context|side-sessions-event|ci-monitor-event|ide_selection|ide_opened_file)(?=[\s>])(?:[^<>"]|"[^"]*")*>/g;
const FENCE_LINE = /^[ \t]*(`{3,}|~{3,})([^\n]*)/gm;
const USER_TURNS = new Set([undefined, null, "human", "sdk"]);

export interface TranscriptMessage {
  role: "user" | "assistant";
  text: string;
}

export function resolveClaudeTranscript(cwd: string, source: string | undefined, env: NodeJS.ProcessEnv = process.env, home = os.homedir()): string {
  const requested = source ?? env[TRANSCRIPT_PATH_ENV];
  if (!requested) throw new Error(t("err.transfer_source_unknown"));
  const file = requested === "~" ? home : /^~[\\/]/.test(requested) ? path.join(home, requested.slice(2)) : path.resolve(cwd, requested);
  if (path.extname(file) !== ".jsonl") throw new Error(t("err.transfer_not_jsonl", { path: file }));
  const projects = path.join(home, ".claude", "projects");
  let resolved: string;
  try {
    resolved = fs.realpathSync.native(file);
  } catch {
    throw new Error(t("err.transfer_not_found", { path: file }));
  }
  let relative = "..";
  try {
    relative = path.relative(fs.realpathSync.native(projects), resolved);
  } catch {
  }
  if (!relative || relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    throw new Error(t("err.transfer_outside", { directory: projects, path: resolved }));
  }
  const stats = fs.statSync(resolved);
  if (!stats.isFile()) throw new Error(t("err.transfer_not_found", { path: resolved }));
  if (stats.size > MAX_TRANSCRIPT_BYTES) throw new Error(t("err.transfer_too_large", { limit: MAX_TRANSCRIPT_BYTES / 1024 / 1024 }));
  return resolved;
}

interface PartTag {
  start: number;
  end: number;
  name: string;
  closing: boolean;
  leading: boolean;
  paired?: boolean;
  closedAt?: number;
}

function partTags(raw: string): PartTag[] {
  const tags: PartTag[] = [];
  let lastClosingEnd = -1;
  for (const match of raw.matchAll(PART_TAG)) {
    const start = match.index;
    const end = start + match[0].length;
    const closing = match[1] === "/";
    if (raw[start - 1] === "`" && (!closing || raw[end] === "`")) continue;
    let before = start;
    while (raw[before - 1] === " " || raw[before - 1] === "\t") before -= 1;
    tags.push({ start, end, name: match[2], closing, leading: before === 0 || raw[before - 1] === "\n" || before === lastClosingEnd });
    if (closing) lastClosingEnd = end;
  }
  const open = new Map<string, PartTag[]>();
  for (const tag of tags) {
    const stack = open.get(tag.name) ?? [];
    open.set(tag.name, stack);
    if (tag.closing) {
      const opening = stack.pop();
      if (opening) opening.closedAt = tag.end;
    } else if (tag.leading || stack.length) {
      tag.paired = true;
      stack.push(tag);
    }
  }
  const following = new Map<string, PartTag>();
  for (const tag of [...tags].reverse()) {
    if (tag.closing || tag.leading) following.set(tag.name, tag);
    else if (!tag.paired) {
      const next = following.get(tag.name);
      if (next?.closing) tag.closedAt = next.end;
    }
  }
  return tags.filter((tag) => !tag.closing);
}

function codeBlocks(raw: string, openings: PartTag[]): { start: number; closedAt: number }[] {
  const blocks = openings.filter((tag) => tag.leading && tag.closedAt !== undefined);
  let next = 0;
  let hiddenUntil = 0;
  const lines = [...raw.matchAll(FENCE_LINE)].map((match) => {
    const start = match.index;
    while (next < blocks.length && blocks[next].start < start) hiddenUntil = Math.max(hiddenUntil, blocks[next++].closedAt!);
    return { start, end: start + match[0].length, mark: match[1], info: match[2], hidden: start < hiddenUntil };
  });
  const closers: Record<string, typeof lines> = { "`": [], "~": [] };
  const found: { start: number; closedAt: number }[] = [];
  for (const line of lines.reverse()) {
    const stack = closers[line.mark[0]];
    if (raw[line.end] === "\n" && !(line.mark[0] === "`" && line.info.includes("`"))) {
      let index = stack.length - 1;
      while (index >= 0 && stack[index].mark.length < line.mark.length) index -= 1;
      const closer = stack[index];
      if (closer) found.push({ start: line.start, closedAt: closer.end });
    }
    if (line.hidden || line.info.trim()) continue;
    while (stack.length && stack.at(-1)!.mark.length <= line.mark.length) stack.pop();
    stack.push(line);
  }
  return found.reverse();
}

function withoutInjectedParts(raw: string): { text: string; ambiguous: boolean } {
  const openings = partTags(raw);
  const parts = [...codeBlocks(raw, openings).map((block) => ({ ...block, tag: undefined })), ...openings.map((tag) => ({ start: tag.start, closedAt: tag.closedAt, tag }))];
  let text = "";
  let position = 0;
  let ambiguous = false;
  for (const { start, closedAt, tag } of parts.sort((a, b) => a.start - b.start)) {
    if (start < position) continue;
    if (tag && closedAt === undefined && !tag.leading && tag.name !== "system-reminder") continue;
    text += raw.slice(position, tag ? start : closedAt);
    ambiguous ||= Boolean(tag) && (!tag!.leading || closedAt === undefined);
    position = closedAt ?? raw.length;
  }
  return { text: (text + raw.slice(position)).trim(), ambiguous };
}

function typedText(raw: string, skipped: SkippedParts): string {
  const { text, ambiguous } = withoutInjectedParts(raw);
  const injected = INJECTED.test(text);
  const name = injected ? /<command-name>\s*([\s\S]*?)\s*<\/command-name>/.exec(text)?.[1] : undefined;
  const args = injected ? /<command-args>([\s\S]*?)<\/command-args>/.exec(text)?.[1]?.trim() : undefined;
  const tag = injected ? /^<([\w-]+)/.exec(text)?.[1] : undefined;
  if (ambiguous || (tag && !(name && args) && !text.includes(`</${tag}>`))) skipped.unclosedInjections += 1;
  if (!injected) return text;
  return name && args ? `${name} ${args}` : "";
}

function messageText(entry, skipped: SkippedParts): string {
  const content = entry.message?.content;
  const blocks = typeof content === "string" ? [content] : Array.isArray(content) ? content.filter((block) => block?.type === "text" && typeof block.text === "string").map((block) => block.text) : [];
  return blocks.map((block) => entry.type === "user" ? typedText(block, skipped) : block.trim()).filter(Boolean).join("\n\n");
}

function isConversation(entry): boolean {
  if (!entry || (entry.type !== "user" && entry.type !== "assistant")) return false;
  if (entry.isMeta || entry.isSidechain || entry.isCompactSummary || entry.isVisibleInTranscriptOnly || entry.isApiErrorMessage || entry.message?.model === "<synthetic>") return false;
  return entry.type === "assistant" || ((!entry.origin || entry.origin.kind === "human") && USER_TURNS.has(entry.turnOrigin));
}

function hasAttachment(entry): boolean {
  const content = entry.message?.content;
  return Array.isArray(content) && content.some((block) => block?.type && !["text", "tool_use", "tool_result", "thinking", "redacted_thinking"].includes(block.type));
}

export interface SkippedParts {
  brokenLines: number;
  nonTextMessages: number;
  unclosedInjections: number;
}

export function readTranscriptMessages(jsonl: string, skipped: SkippedParts = { brokenLines: 0, nonTextMessages: 0, unclosedInjections: 0 }): TranscriptMessage[] {
  const messages: TranscriptMessage[] = [];
  const seen = new Set<string>();
  for (const line of jsonl.split("\n")) {
    let entry;
    try { entry = JSON.parse(line); } catch { if (line.trim()) skipped.brokenLines += 1; continue; }
    if (!isConversation(entry) || (entry.uuid && seen.has(entry.uuid))) continue;
    if (entry.uuid) seen.add(entry.uuid);
    const text = messageText(entry, skipped);
    if (!text) {
      if (hasAttachment(entry)) skipped.nonTextMessages += 1;
      continue;
    }
    const last = messages.at(-1);
    if (last && last.role === entry.type) last.text += `\n\n${text}`;
    else messages.push({ role: entry.type, text });
  }
  return messages;
}

export function fitTranscript(messages: TranscriptMessage[], limit = MAX_TRANSCRIPT_LENGTH): { text: string; included: number; omitted: number; truncated: boolean } {
  const parts: string[] = [];
  let length = 0;
  let truncated = false;
  for (const message of [...messages].reverse()) {
    const heading = `### ${message.role === "user" ? "User" : "Claude"}\n\n`;
    const part = `${heading}${message.text}\n`;
    if (length + part.length > limit) {
      if (!parts.length) {
        truncated = true;
        parts.push(`${heading}[earlier part omitted] ${message.text.slice(-limit).replace(/^[\uDC00-\uDFFF]/, "")}\n`);
      }
      break;
    }
    parts.push(part);
    length += part.length;
  }
  return { text: parts.reverse().join("\n"), included: parts.length, omitted: messages.length - parts.length, truncated };
}
