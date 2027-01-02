import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { resolveGitCommand, withoutIndex, withoutRepositoryVariables } from "./git-env.mjs";
import { displayPath, escapeFormatControls, READ_ONLY_GIT_GLOBAL_ARGS } from "./git-parse.mjs";
import { t } from "./i18n.mjs";
import { formatCommandFailure, runCommand } from "./process.mjs";
import { withoutOwnState } from "./state.mjs";
const MAX_OUTPUT_BYTES = 64 * 1024 * 1024;
const MAX_UNTRACKED_BYTES = 256 * 1024;
const MAX_TRACKED_BYTES = 32 * 1024 * 1024;
const MAX_STORED_BYTES = 256 * 1024 * 1024;
const MAX_LISTED_OMITTED = 100;
const MAX_PATHSPEC_LENGTH = 16000;
const ATTRIBUTE_CHUNK_SIZE = 30000;
const CONVERSION_ATTRIBUTES = ["filter", "working-tree-encoding", "text", "crlf", "eol", "ident"];
const SYMLINK = "120000";
const SUBMODULE = "160000";
const OMISSIONS = {
    "invalid-name": "the file name is not valid UTF-8",
    "not-regular": "not a regular file",
    "unreadable": "the file could not be read",
    "submodule": "a submodule change",
    "nested-repository": "a nested git repository",
    "linked-folder": "a linked folder",
    "content-filter": "it uses a git content filter, which is not run",
    "encoding": "it uses working-tree-encoding",
    "too-large": "the file is too large"
};
function describeReason(reason) {
    switch (reason) {
        case "invalid-name": return t("review.omitted.invalid_name");
        case "not-regular": return t("review.omitted.not_regular");
        case "unreadable": return t("review.omitted.unreadable");
        case "submodule": return t("review.omitted.submodule");
        case "nested-repository": return t("review.omitted.nested_repository");
        case "linked-folder": return t("review.omitted.linked_folder");
        case "content-filter": return t("review.omitted.content_filter");
        case "encoding": return t("review.omitted.encoding");
        case "too-large": return t("review.omitted.too_large");
    }
}
export function formatNotShown(omitted) {
    if (!omitted.length)
        return [];
    const lines = omitted.slice(0, MAX_LISTED_OMITTED).map((item) => `${displayPath(item.path)}: ${OMISSIONS[item.reason]}`);
    if (omitted.length > lines.length)
        lines.push(`[and ${omitted.length - lines.length} more]`);
    return [section("Files Not Shown (possibly changed, contents not included)", lines.join("\n"))];
}
export function describeOmittedFiles(files, limit = 20) {
    if (!files.length)
        return [];
    const shown = files.slice(0, limit).map((file) => `- ${escapeFormatControls(displayPath(file.path))}: ${describeReason(file.reason)}`);
    return [t("review.omitted.heading"), ...shown, ...(files.length > limit ? [t("review.omitted.more", { count: files.length - limit })] : [])];
}
function runGit(cwd, args, options = {}) {
    const [command, ...rest] = args;
    const diffFlags = command === "diff" ? ["--no-ext-diff", "--no-textconv", "--no-color", "--ignore-submodules=none", "-O/dev/null"]
        : command === "log" ? ["-O/dev/null"] : [];
    const unread = command === "diff" && !rest.includes("--cached") ? withoutIndex() : {};
    const env = { ...withoutRepositoryVariables(process.env), LC_ALL: "C", ...unread, ...options.env };
    return runCommand(resolveGitCommand(env), [...READ_ONLY_GIT_GLOBAL_ARGS, "-c", "core.quotePath=false", command, ...diffFlags, ...rest], {
        cwd, input: options.input ?? "", maxBuffer: options.maxBuffer ?? MAX_OUTPUT_BYTES, env, shell: false
    });
}
function gitOutput(cwd, args, options = {}) {
    const result = runGit(cwd, args, options);
    if (result.error)
        throw result.error;
    if (result.status !== 0 || result.signal)
        throw new Error(formatCommandFailure(result));
    return result.stdout;
}
const tooLarge = () => new Error(t("err.review_incomplete", { reason: t("err.snapshot_inline_size") }));
function readDiff(root, args, maxBytes, env) {
    const diff = runGit(root, ["diff", "--submodule=short", ...args], { env, maxBuffer: maxBytes + 1 });
    if (diff.error?.code === "ENOBUFS" || Buffer.byteLength(diff.stdout) > maxBytes)
        throw tooLarge();
    if (diff.error)
        throw diff.error;
    if (diff.status !== 0 || diff.signal)
        throw new Error(formatCommandFailure(diff));
    return diff.stdout;
}
const section = (title, body) => [`## ${title}`, "", body.trim() ? body : "(none)", ""].join("\n");
function lstat(file) {
    try {
        return fs.lstatSync(file, { throwIfNoEntry: false }) ?? null;
    }
    catch (error) {
        if (error?.code === "ENOTDIR")
            return null;
        throw error;
    }
}
function openRegular(file) {
    const descriptor = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0));
    if (fs.fstatSync(descriptor).isFile())
        return descriptor;
    fs.closeSync(descriptor);
    throw Object.assign(new Error("not a regular file"), { code: "EINVAL" });
}
function readRegular(file) {
    const descriptor = openRegular(file);
    try {
        return fs.readFileSync(descriptor);
    }
    finally {
        fs.closeSync(descriptor);
    }
}
const INVALID_NAME = { omit: "invalid-name" };
const NOT_REGULAR = { omit: "not-regular" };
const UNREADABLE = { omit: "unreadable" };
function readIndex(root) {
    const entries = [];
    for (const record of gitOutput(root, ["ls-files", "-v", "--stage", "-z"]).split("\0").filter(Boolean)) {
        const [, tag, mode, id, stage, name] = /^(\S) (\d{6}) ([0-9a-f]+) (\d)\t([\s\S]+)$/.exec(record) ?? [];
        if (!name)
            throw new Error(t("err.review_incomplete", { reason: t("err.snapshot_path_metadata") }));
        if (stage !== "0")
            throw new Error(t("err.review_incomplete", { reason: t("err.snapshot_index_entry") }));
        if (tag === "H")
            entries.push({ path: name, mode: mode, id: id });
    }
    return entries;
}
function readStaged(root, flags = []) {
    const fields = gitOutput(root, ["diff", "--cached", "--raw", "--no-abbrev", "--no-renames", "-z", ...flags]).split("\0");
    const records = new Map();
    for (let at = 0; at + 1 < fields.length; at += 2)
        records.set(fields[at + 1], fields[at]);
    return records;
}
function readIntentToAdd(root, index, staged) {
    const empty = index.filter((entry) => entry.id === blobId(Buffer.alloc(0), entry.id.length));
    if (!empty.length)
        return new Set();
    const visible = readStaged(root, ["--ita-visible-in-index"]);
    return new Set(empty.map((entry) => entry.path).filter((name) => visible.get(name) !== staged.get(name)));
}
function readSettings(root) {
    const read = (name) => runGit(root, ["config", "--get", name]).stdout.trim().toLowerCase();
    const enabled = (value) => ["true", "yes", "on", "1"].includes(value);
    const autocrlf = read("core.autocrlf");
    const fileMode = read("core.fileMode");
    const symlinks = read("core.symlinks");
    return {
        autocrlf: enabled(autocrlf) || autocrlf === "input",
        fileMode: process.platform !== "win32" && (fileMode === "" || enabled(fileMode)),
        symlinks: symlinks === "" || enabled(symlinks)
    };
}
export function attrTreeIsSet(result) {
    if (result.error)
        throw result.error;
    if (result.signal || (result.status !== 0 && result.status !== 1)) {
        throw new Error(formatCommandFailure(result));
    }
    return result.status === 0;
}
function readAttributes(root, names) {
    const attributes = new Map();
    if (!names.length)
        return attributes;
    const chunks = Array.from({ length: Math.ceil(names.length / ATTRIBUTE_CHUNK_SIZE) }, (_, at) => names.slice(at * ATTRIBUTE_CHUNK_SIZE, (at + 1) * ATTRIBUTE_CHUNK_SIZE));
    const check = (global, env) => chunks.flatMap((chunk) => gitOutput(root, [...global, "check-attr", "-z", "--stdin", ...CONVERSION_ATTRIBUTES], { env, input: `${chunk.join("\0")}\0` }).split("\0").slice(0, -1));
    const fields = check([]);
    for (let at = 0; at + 2 < fields.length; at += 3) {
        const values = attributes.get(fields[at]) ?? {};
        values[fields[at + 1]] = fields[at + 2];
        attributes.set(fields[at], values);
    }
    const others = [];
    if (attrTreeIsSet(runGit(root, ["config", "--get", "attr.tree"])))
        others.push(check(["-c", "attr.tree="]));
    const source = process.env.GIT_ATTR_SOURCE;
    if (source !== undefined)
        others.push(check([], { GIT_ATTR_SOURCE: source }));
    for (const other of others) {
        for (let at = 0; at + 2 < other.length; at += 3) {
            const [name, attribute, value] = [other[at], other[at + 1], other[at + 2]];
            const values = attributes.get(name);
            const stronger = attribute === "filter" ? isSet(value) && (!isSet(values.filter) || values.filter === "lfs")
                : (attribute === "working-tree-encoding" || attribute === "ident") && isSet(value) && !isSet(values[attribute]);
            if (stronger)
                values[attribute] = value;
        }
    }
    return attributes;
}
const isSet = (value) => value !== undefined && value !== "unspecified" && value !== "unset";
function blobHash(size, idLength) {
    return createHash(idLength === 64 ? "sha256" : "sha1").update(`blob ${size}\0`);
}
const blobId = (content, idLength) => blobHash(content.length, idLength).update(content).digest("hex");
function hashFile(file, hash) {
    const buffer = Buffer.allocUnsafe(256 * 1024);
    const descriptor = openRegular(file);
    try {
        for (let read; (read = fs.readSync(descriptor, buffer, 0, buffer.length, null)) > 0;)
            hash.update(buffer.subarray(0, read));
    }
    finally {
        fs.closeSync(descriptor);
    }
    return hash.digest("hex");
}
function lfsPointerId(file, size, idLength) {
    const content = hashFile(file, createHash("sha256"));
    return blobId(Buffer.from(`version https://git-lfs.github.com/spec/v1\noid sha256:${content}\nsize ${size}\n`), idLength);
}
export function isBinaryForConversion(text) {
    if (/\0|\r(?!\n)/.test(text))
        return true;
    const count = (pattern) => text.match(pattern)?.length ?? 0;
    const nonPrintable = count(/[\x01-\x07\x0b\x0e-\x1a\x1c-\x1f\x7f]/g) - (text.endsWith("\x1a") ? 1 : 0);
    return Math.floor((text.length - count(/[\x01-\x07\x0a\x0b\x0d-\x1a\x1c-\x1f\x7f]/g)) / 128) < nonPrintable;
}
export function lineEndingRule(attributes, settings) {
    const known = (value) => value !== undefined && ["set", "unset", "auto", "input"].includes(value);
    const value = [attributes.text, attributes.crlf].find(known);
    if (value === "unset")
        return "never";
    if (value === "auto")
        return "auto";
    if (value || attributes.eol === "lf" || attributes.eol === "crlf")
        return "always";
    return settings.autocrlf ? "auto" : "never";
}
export function toCommitted(content, old, attributes, settings, crlfInIndex) {
    let text = content.toString("latin1");
    const rule = lineEndingRule(attributes, settings);
    let keep = content;
    if (text.includes("\r\n") && (rule === "always" || (rule === "auto" && !crlfInIndex && !isBinaryForConversion(text)))) {
        text = text.replaceAll("\r\n", "\n");
        if (rule === "auto" && old && crlfInIndex === undefined)
            keep = null;
    }
    if (attributes.ident === "set")
        text = text.replace(/\$Id:[^$\n]*\$/g, "$Id$");
    const committed = Buffer.from(text, "latin1");
    return keep || blobId(committed, old.id.length) === old.id ? committed : null;
}
function readCrlfInIndex(root, names) {
    const result = new Set();
    for (let at = 0; at < names.length;) {
        const chunk = [];
        for (let length = 0; at < names.length && (!chunk.length || length + names[at].length < MAX_PATHSPEC_LENGTH); at += 1) {
            chunk.push(names[at]);
            length += names[at].length + 3;
        }
        for (const record of gitOutput(root, ["ls-files", "--eol", "-z", "--", ...chunk], { env: { GIT_LITERAL_PATHSPECS: "1" } }).split("\0")) {
            if (/^i\/(?:crlf|mixed)\s/.test(record))
                result.add(record.slice(record.indexOf("\t") + 1));
        }
    }
    return result;
}
function linkedParentFinder(root) {
    const known = new Map([[".", null]]);
    const find = (directory) => {
        const cached = known.get(directory);
        if (cached !== undefined)
            return cached;
        const found = find(path.posix.dirname(directory)) ?? (lstat(path.join(root, directory))?.isDirectory() ? null : directory);
        known.set(directory, found);
        return found;
    };
    return (name) => find(path.posix.dirname(name));
}
function inspectSubmodule(root, entry) {
    const directory = path.join(root, entry.path);
    const unchanged = lstat(directory)?.isDirectory() && (!lstat(path.join(directory, ".git")) || isCleanAt(directory, entry.id));
    return unchanged ? null : { omit: "submodule" };
}
function isCleanAt(directory, id) {
    try {
        if (runGit(directory, ["rev-parse", "--verify", "--quiet", "HEAD"]).stdout.trim() !== id)
            return false;
        const { state, omittedFiles } = collectWorktreeReview(directory, MAX_STORED_BYTES);
        return !state.isDirty && !omittedFiles.length;
    }
    catch {
        return false;
    }
}
function inspectTracked(root, entry, hasRealParent, settings) {
    if (entry.path.includes("\uFFFD"))
        return INVALID_NAME;
    if (entry.mode === SUBMODULE)
        return hasRealParent ? inspectSubmodule(root, entry) : { omit: "submodule" };
    const file = path.join(root, entry.path);
    const change = (current) => ({ change: { path: entry.path, old: entry, current } });
    const stats = hasRealParent ? lstat(file) : null;
    if (!stats || stats.isDirectory())
        return change(null);
    if (stats.isSymbolicLink()) {
        const content = readLink(file);
        return entry.mode === SYMLINK && blobId(content, entry.id.length) === entry.id ? null : change({ mode: SYMLINK, content });
    }
    if (!stats.isFile())
        return NOT_REGULAR;
    const link = entry.mode === SYMLINK && !settings.symlinks;
    const mode = link ? SYMLINK : fileMode(stats, settings, entry.mode === SYMLINK ? "100644" : entry.mode);
    if (hashFile(file, blobHash(stats.size, entry.id.length)) === entry.id)
        return mode === entry.mode ? null : change({ mode });
    if (link && stats.size <= MAX_UNTRACKED_BYTES)
        return change({ mode, content: readRegular(file) });
    return { pending: { path: entry.path, old: entry, mode, size: stats.size } };
}
function inspectUntracked(root, name, settings) {
    const file = path.join(root, name);
    const stats = lstat(file);
    if (!stats)
        return name.includes("\uFFFD") ? INVALID_NAME : null;
    if (stats.isSymbolicLink())
        return { change: { path: name, old: null, current: { mode: SYMLINK, content: readLink(file) } } };
    if (stats.isDirectory())
        return { omit: "nested-repository" };
    if (!stats.isFile())
        return NOT_REGULAR;
    if (stats.size > MAX_UNTRACKED_BYTES)
        return { omit: "too-large" };
    return { pending: { path: name, old: null, mode: fileMode(stats, settings, "100644"), size: stats.size } };
}
function fileMode(stats, settings, fallback) {
    if (!settings.fileMode)
        return fallback;
    return stats.mode & 0o100 ? "100755" : "100644";
}
function readLink(file) {
    const target = fs.readlinkSync(file);
    return Buffer.from(process.platform === "win32" ? target.replaceAll("\\", "/") : target);
}
function resolvePending(root, item, attributes, settings, crlfInIndex) {
    const { path: name, old, mode, size } = item;
    const file = path.join(root, name);
    const unchanged = () => mode === old.mode ? null : { change: { path: name, old, current: { mode } } };
    if (isSet(attributes.filter)) {
        if (old && attributes.filter === "lfs" && lfsPointerId(file, size, old.id.length) === old.id)
            return unchanged();
        return { omit: "content-filter" };
    }
    if (size > MAX_TRACKED_BYTES)
        return { omit: "too-large" };
    if (isSet(attributes["working-tree-encoding"]))
        return { omit: "encoding" };
    const content = toCommitted(readRegular(file), old, attributes, settings, crlfInIndex);
    if (!content)
        return "undecided";
    return old && blobId(content, old.id.length) === old.id ? unchanged() : { change: { path: name, old, current: { mode, content } } };
}
function collectChanges(root, scratch, index, untracked, maxBytes) {
    const settings = readSettings(root);
    const linkedParent = linkedParentFinder(root);
    const changes = [];
    const files = [];
    const omitted = new Map();
    const pending = [];
    let stored = 0;
    let headers = 0;
    const addChange = ({ path: name, old, current }) => {
        if ((headers += 2 * Buffer.byteLength(name)) > maxBytes)
            throw tooLarge();
        const content = current?.content;
        if (content && (stored += content.length) > MAX_STORED_BYTES) {
            omitted.set(name, "too-large");
            return;
        }
        if (content) {
            const file = path.join(scratch, "files", String(files.length));
            fs.writeFileSync(file, content, { mode: 0o600 });
            files.push(file);
        }
        changes.push({ path: name, old, current: current && { mode: current.mode, file: content ? files.length - 1 : null } });
    };
    const add = (name, inspect) => {
        const result = readable(inspect);
        if (!result)
            return;
        if ("omit" in result)
            omitted.set(name, result.omit);
        else if ("change" in result)
            addChange(result.change);
        else
            pending.push(result.pending);
    };
    for (const entry of index)
        add(entry.path, () => inspectTracked(root, entry, !linkedParent(entry.path), settings));
    for (const name of untracked) {
        const link = linkedParent(name);
        if (link)
            omitted.set(`${link}/`, "linked-folder");
        else
            add(name, () => inspectUntracked(root, name, settings));
    }
    const attributes = readAttributes(root, pending.map((item) => item.path));
    const undecided = [];
    const resolve = (item, crlfInIndex) => add(item.path, () => {
        const result = resolvePending(root, item, attributes.get(item.path) ?? {}, settings, crlfInIndex);
        if (result !== "undecided")
            return result;
        undecided.push(item);
        return null;
    });
    for (const item of pending.splice(0))
        resolve(item);
    const crlf = readCrlfInIndex(root, undecided.map((item) => item.path));
    for (const item of undecided.splice(0))
        resolve(item, crlf.has(item.path));
    return { changes, files, omitted: [...omitted].map(([name, reason]) => ({ path: name, reason })) };
}
function readable(inspect) {
    try {
        return inspect();
    }
    catch (error) {
        if (typeof error?.code !== "string")
            throw error;
        return UNREADABLE;
    }
}
function writeTree(root, entries, env) {
    const directories = new Map([[".", []]]);
    const ensure = (directory) => {
        const known = directories.get(directory);
        if (known)
            return known;
        ensure(path.posix.dirname(directory));
        const records = [];
        directories.set(directory, records);
        return records;
    };
    for (const entry of entries)
        ensure(path.posix.dirname(entry.path)).push(`${entry.mode} ${entry.mode === SUBMODULE ? "commit" : "blob"} ${entry.id}\t${path.posix.basename(entry.path)}\0`);
    const depth = (directory) => directory === "." ? 0 : directory.split("/").length;
    let id = "";
    for (let level = [...directories.keys()].reduce((deepest, name) => Math.max(deepest, depth(name)), 0); level >= 0; level -= 1) {
        const names = [...directories.keys()].filter((name) => depth(name) === level);
        const input = names.map((name) => `${directories.get(name).join("")}\0`).join("");
        const ids = gitOutput(root, ["mktree", "-z", "--missing", "--batch"], { env, input }).trim().split(/\r?\n/);
        if (ids.length !== names.length)
            throw new Error("git mktree returned an unexpected result.");
        names.forEach((name, at) => { if (level)
            directories.get(path.posix.dirname(name)).push(`040000 tree ${ids[at]}\t${path.posix.basename(name)}\0`); });
        id = ids[0];
    }
    return id;
}
function diffChanges(root, scratch, changes, files, maxBytes) {
    if (!changes.length)
        return "";
    const env = { GIT_OBJECT_DIRECTORY: path.join(scratch, "objects") };
    const ids = files.length ? gitOutput(root, ["hash-object", "-w", "--no-filters", "--stdin-paths"], { env, input: `${files.join("\n")}\n` }).trim().split(/\r?\n/) : [];
    if (ids.length !== files.length)
        throw new Error("git hash-object returned an unexpected result.");
    const before = changes.flatMap((change) => change.old ?? []);
    const after = changes.flatMap(({ path: name, old, current }) => current ? { path: name, mode: current.mode, id: current.file === null ? old.id : ids[current.file] } : []);
    return diffEntries(root, scratch, before, after, maxBytes);
}
function diffStaged(root, scratch, staged, maxBytes) {
    if (!staged.size)
        return "";
    const side = (modeAt, idAt) => [...staged].flatMap(([name, record]) => {
        const fields = record.slice(1).split(" ");
        return fields[modeAt] === "000000" ? [] : [{ path: name, mode: fields[modeAt], id: fields[idAt] }];
    });
    return diffEntries(root, scratch, side(0, 2), side(1, 3), maxBytes);
}
function diffEntries(root, scratch, old, current, maxBytes) {
    const env = { GIT_OBJECT_DIRECTORY: path.join(scratch, "objects") };
    const before = writeTree(root, old, env);
    const after = writeTree(root, current, env);
    const objects = path.resolve(root, gitOutput(root, ["rev-parse", "--git-path", "objects"]).replace(/\r?\n$/, ""));
    const alternates = JSON.stringify(process.platform === "win32" ? objects.replaceAll("\\", "/") : objects);
    return readDiff(root, [before, after], maxBytes, { ...env, GIT_ALTERNATE_OBJECT_DIRECTORIES: alternates });
}
export function collectWorktreeReview(root, maxBytes) {
    const staged = readStaged(root);
    const index = readIndex(root);
    const intended = readIntentToAdd(root, index, staged);
    const untracked = [...intended, ...withoutOwnState(root, gitOutput(root, ["ls-files", "--others", "--exclude-standard", "-z"]).split("\0").filter(Boolean))];
    const scratch = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), "grok-review-"));
    try {
        for (const name of ["objects", "files"])
            fs.mkdirSync(path.join(scratch, name));
        const { changes, files, omitted } = collectChanges(root, scratch, index.filter((entry) => !intended.has(entry.path)), untracked, maxBytes);
        for (const [name, record] of staged) {
            if (/^:(?:160000 \d{6}|\d{6} 160000) /.test(record) && !omitted.some((item) => item.path === name))
                omitted.push({ path: name, reason: "submodule" });
        }
        const added = changes.filter((change) => !change.old).map((change) => change.path);
        const context = escapeFormatControls([
            section("Staged Diff", diffStaged(root, scratch, staged, maxBytes)),
            section("Unstaged Diff (untracked files appear as new files)", diffChanges(root, scratch, changes, files, maxBytes)),
            section("Untracked Files", added.map(displayPath).join("\n")),
            ...formatNotShown(omitted)
        ].join("\n"));
        if (Buffer.byteLength(context) > maxBytes)
            throw tooLarge();
        return {
            context, omittedFiles: omitted,
            state: { staged: [...staged.keys()], unstaged: changes.filter((change) => change.old).map((change) => change.path), untracked: added, isDirty: Boolean(staged.size || changes.length) }
        };
    }
    finally {
        fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    }
}
