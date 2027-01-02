import fs from "node:fs";
import path from "node:path";
import process from "node:process";

import { resolveGitCommand, withoutRepositoryVariables } from "./git-env.mjs";
import { displayPath, escapeFormatControls, READ_ONLY_GIT_GLOBAL_ARGS } from "./git-parse.mjs";
import { ensureGitRepository } from "./git.mjs";
import { t } from "./i18n.mjs";
import { runCommand } from "./process.mjs";

const TIME_LIMIT_MS = 60000;
const MAX_OUTPUT_BYTES = 64 * 1024 * 1024;
const MAX_ATTRIBUTE_FILE_BYTES = 8 * 1024 * 1024;
const MAX_SHOWN_PLACES = 10;
const ATTRIBUTE_PATHSPEC = ":(icase,glob)**/.gitattributes";
const GITLINK = "160000";
const LFS_COMMAND = /^(?:"[^"$`\n]*[\\/]git-lfs(?:\.exe)?"|(?:[^\s"';&|`$<>=]*[\\/])?git-lfs(?:\.exe)?|git[ \t]+lfs)(?:[ \t][^;&|`$<>\n]*)?$/;
const FILTER_PROGRAM_KEY = /^filter\.([\s\S]+)\.(?:clean|smudge|process)$/;

class Unverified extends Error {}

interface GitResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

type Git = (args: string[], options?: { input?: string; statuses?: number[]; encoding?: BufferEncoding }) => GitResult;

interface AttributeBlob {
  id: string;
  place: string;
}

function gitRunner(cwd: string, deadline: number): Git {
  return (args, options = {}) => {
    const left = deadline - Date.now();
    if (left <= 0) throw new Unverified("time limit");
    const env = { ...withoutRepositoryVariables(process.env), LC_ALL: "C" };
    const name = `git ${args[0]}`;
    const result = runCommand(resolveGitCommand(env), [...READ_ONLY_GIT_GLOBAL_ARGS, "-c", "core.quotePath=false", "-c", "log.showRoot=true", ...args], {
      cwd, env, shell: false, timeout: left, maxBuffer: MAX_OUTPUT_BYTES, input: options.input ?? "", encoding: options.encoding
    });
    if (result.error || result.signal || !(options.statuses ?? [0]).includes(result.status!)) throw new Unverified(name);
    return { status: result.status, stdout: result.stdout, stderr: result.stderr };
  };
}

const records = (output: string) => output.split("\0").filter(Boolean);

function filterNames(attributes: string): string[] {
  return attributes.replace(/^\uFEFF/, "").split("\n").flatMap((line) => {
    const text = line.trim();
    if (!text || text.startsWith("#")) return [];
    const pattern = /^(?:"(?:\\.|[^"\\])*"|\S+)/.exec(text)![0];
    return text.slice(pattern.length).split(/\s+/).flatMap((token) => /^filter=(.*)$/.exec(token)?.[1] ?? []);
  });
}

function inspectConfig(git: Git, place: (text: string) => void): boolean {
  const result = git(["config", "--show-scope", "--null", "--get-regexp", "^filter\\."], { statuses: [0, 1] });
  const fields = result.stdout.split("\0");
  let trustedLfs = true;
  for (let at = 0; at + 1 < fields.length; at += 2) {
    const scope = fields[at]!;
    const record = fields[at + 1]!;
    const split = record.indexOf("\n");
    const key = split < 0 ? record : record.slice(0, split);
    const name = FILTER_PROGRAM_KEY.exec(key)?.[1];
    if (name === undefined) continue;
    const lfs = name === "lfs" && LFS_COMMAND.test(split < 0 ? "" : record.slice(split + 1).trim());
    if (name === "lfs" && !lfs) trustedLfs = false;
    if (!lfs && (scope === "local" || scope === "worktree")) place(`git config (${scope}): ${key}`);
  }
  return trustedLfs;
}

function readAttributeFile(file: string, label: string): string | null {
  try {
    const stats = fs.statSync(file);
    if (!stats.isFile()) return null;
    if (stats.size > MAX_ATTRIBUTE_FILE_BYTES) throw new Unverified(`cannot read ${label}`);
    return fs.readFileSync(file, "utf8");
  } catch (error) {
    if (error?.code === "ENOENT" || error?.code === "ENOTDIR") return null;
    if (error instanceof Unverified) throw error;
    throw new Unverified(`cannot read ${label}`);
  }
}

const isLink = (file: string) => {
  try {
    return fs.lstatSync(file).isSymbolicLink();
  } catch {
    return false;
  }
};

function workingDirectories(git: Git): string[] {
  const directories = new Set([""]);
  for (const name of records(git(["ls-files", "-z", "--cached", "--others", "--exclude-standard"]).stdout)) {
    for (let at = name.indexOf("/"); at >= 0; at = name.indexOf("/", at + 1)) directories.add(name.slice(0, at));
  }
  return [...directories];
}

function attributeFiles(git: Git, root: string, directories: string[]): [string, string][] {
  const inTree = directories
    .map((directory) => path.posix.join(directory, ".gitattributes"))
    .filter((name) => !isLink(path.join(root, name)))
    .map((name): [string, string] => [path.join(root, name), name]);
  const info = git(["rev-parse", "--git-path", "info/attributes"]).stdout.replace(/\r?\n$/, "");
  const shared = ["GIT_ATTR_GLOBAL", "GIT_ATTR_SYSTEM"].flatMap((variable) =>
    git(["var", variable], { statuses: [0, 1] }).stdout.split(/\r?\n/).filter(Boolean));
  return [...inTree, [path.resolve(root, info), "info/attributes"], ...shared.map((file): [string, string] => [path.resolve(root, file), file])];
}

function indexedAttributeBlobs(git: Git): AttributeBlob[] {
  return records(git(["ls-files", "-z", "--stage", "--", ATTRIBUTE_PATHSPEC]).stdout).flatMap((record) => {
    const [, id, name] = /^100\d{3} ([0-9a-f]+) \d\t([\s\S]+)$/.exec(record) ?? [];
    return id ? [{ id, place: `index: ${name}` }] : [];
  });
}

function treeAttributeBlobs(git: Git): AttributeBlob[] {
  const configured = git(["config", "--get", "attr.tree"], { statuses: [0, 1] }).stdout.trim();
  return [configured, process.env.GIT_ATTR_SOURCE ?? ""].filter(Boolean).flatMap((tree) =>
    records(git(["ls-tree", "-r", "-z", "--full-tree", tree]).stdout).flatMap((record) => {
      const [, id, name] = /^100\d{3} blob ([0-9a-f]+)\t((?:[\s\S]*\/)?\.gitattributes)$/i.exec(record) ?? [];
      return id ? [{ id, place: `attribute tree: ${name}` }] : [];
    }));
}

function historyAttributeBlobs(git: Git): AttributeBlob[] {
  const stashed = git(["rev-parse", "--verify", "--quiet", "refs/stash"], { statuses: [0, 1] }).status === 0
    ? git(["rev-list", "--walk-reflogs", "refs/stash"]).stdout.split(/\r?\n/).filter(Boolean) : [];
  const output = git(["log", "-O/dev/null", "--all", "--full-history", "--diff-merges=separate", "--raw", "-z", "--no-abbrev", "--no-renames", "--format=%x01%h", ...stashed, "--", ATTRIBUTE_PATHSPEC]).stdout;
  const blobs = new Map<string, string>();
  let commit = "";
  for (const match of output.matchAll(/\x01([0-9a-f]+)|:\d{6} 100\d{3} [0-9a-f]+ ([0-9a-f]+) [A-Z]/g)) {
    if (match[1]) commit = match[1];
    else blobs.set(match[2]!, `commit ${commit.slice(0, 12)}`);
  }
  return [...blobs].map(([id, place]) => ({ id, place }));
}

function readBlobs(git: Git, ids: string[]): Map<string, string> {
  const contents = new Map<string, string>();
  if (!ids.length) return contents;
  const output = git(["cat-file", "--batch"], { input: `${ids.join("\n")}\n`, encoding: "latin1" }).stdout;
  let at = 0;
  for (const id of ids) {
    const end = output.indexOf("\n", at);
    const [found, type, length] = output.slice(at, end).split(" ");
    if (end < 0 || found !== id || type !== "blob") throw new Unverified("git cat-file");
    contents.set(id, Buffer.from(output.slice(end + 1, end + 1 + Number(length)), "latin1").toString("utf8"));
    at = end + Number(length) + 2;
  }
  return contents;
}

function innerRepositories(git: Git, root: string, directories: string[]): string[] {
  const head = git(["rev-parse", "--verify", "--quiet", "HEAD"], { statuses: [0, 1] }).status === 0;
  const gitlinks = [
    ...records(git(["ls-files", "-z", "--stage"]).stdout),
    ...(head ? records(git(["ls-tree", "-r", "-z", "--full-tree", "HEAD"]).stdout) : [])
  ].filter((record) => record.startsWith(GITLINK)).map((record) => record.slice(record.indexOf("\t") + 1));
  return [...new Set([...gitlinks, ...directories.filter(Boolean)])]
    .map((name) => path.join(root, name))
    .filter((directory) => fs.existsSync(path.join(directory, ".git")));
}

function inspectRepository(root: string, deadline: number, place: (text: string) => void): string[] {
  const git = gitRunner(root, deadline);
  const top = git(["rev-parse", "--show-toplevel"]).stdout.trim();
  if (fs.realpathSync.native(top) !== fs.realpathSync.native(root)) throw new Unverified(`cannot read the repository at ${root}`);
  const gitDirectories = git(["rev-parse", "--git-dir", "--git-common-dir"]).stdout.split(/\r?\n/).filter(Boolean);
  for (const directory of new Set(gitDirectories.map((name) => path.resolve(root, name)))) {
    if (fs.existsSync(path.join(directory, "git-crypt"))) place("git-crypt directory in the git directory");
  }
  const trustedLfs = inspectConfig(git, place);
  const inspect = (content: string, location: string) => {
    for (const name of filterNames(content)) if (name !== "lfs" || !trustedLfs) place(`${location}: filter=${name}`);
  };
  const directories = workingDirectories(git);
  for (const [file, label] of attributeFiles(git, root, directories)) {
    const content = readAttributeFile(file, label);
    if (content !== null) inspect(content, label);
  }
  const blobs = [...indexedAttributeBlobs(git), ...treeAttributeBlobs(git), ...historyAttributeBlobs(git)];
  const contents = readBlobs(git, [...new Set(blobs.map((blob) => blob.id))]);
  for (const blob of blobs) inspect(contents.get(blob.id)!, blob.place);
  return innerRepositories(git, root, directories);
}

export function findFilterTraces(root: string, timeLimitMs = TIME_LIMIT_MS): string[] {
  const deadline = Date.now() + timeLimitMs;
  const found = new Set<string>();
  const visited = new Set<string>();
  const pending = [root];
  for (let directory; (directory = pending.shift()) !== undefined;) {
    const real = fs.realpathSync.native(directory);
    if (visited.has(real)) continue;
    visited.add(real);
    const prefix = path.relative(root, directory).replaceAll("\\", "/");
    pending.push(...inspectRepository(directory, deadline, (text) => found.add(prefix ? `${prefix}/ ${text}` : text)));
  }
  return [...found];
}

export function filterRefusal(cwd: string, timeLimitMs?: number): string | null {
  try {
    const found = findFilterTraces(ensureGitRepository(cwd), timeLimitMs);
    if (!found.length) return null;
    const shown = found.slice(0, MAX_SHOWN_PLACES).map((text) => `- ${escapeFormatControls(displayPath(text))}`);
    if (found.length > shown.length) shown.push(`- (+${found.length - shown.length})`);
    return t("err.filter_traces", { places: shown.join("\n") });
  } catch (error) {
    if (error?.code === "GROK_NOT_GIT_REPOSITORY") return null;
    return t("err.filter_unverified", { reason: error instanceof Unverified ? error.message : String(error?.code ?? "git") });
  }
}

export function assertNoFilterTraces(cwd: string): void {
  const refusal = filterRefusal(cwd);
  if (refusal) throw new Error(refusal);
}
