import { isUtf8 } from "node:buffer";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { t } from "./i18n.mjs";
import { formatCommandFailure, runCommand } from "./process.mjs";
import { resolveGitCommand, withoutIndex, withoutRepositoryVariables } from "./git-env.mjs";
import { withoutOwnState } from "./state.mjs";
import { windowsHelperPath } from "./windows-helper.mjs";
import { collectWorktreeReview, isBinaryForConversion, lineEndingRule, toCommitted } from "./worktree.mjs";
import { READ_ONLY_GIT_GLOBAL_ARGS, buildReadOnlyGitArgs, buildReplacementPatch, displayPath, escapeFormatControls, findBranchComparisonProblem, isSafeSnapshotPathList, parseAttributeRecords, parseHeadRecords, parseIndexRecords, parseSnapshotConfig, readOnlyGitViolation } from "./git-parse.mjs";
export { READ_ONLY_GIT_GLOBAL_ARGS };
const DEFAULT_INLINE_DIFF_MAX_FILES = 2;
const DEFAULT_INLINE_DIFF_MAX_BYTES = 256 * 1024;
const MAX_REPO_LISTING_ENTRIES = 2000;
const MAX_BRANCH_SUMMARY_ENTRIES = 200;
const MAX_SNAPSHOT_TOTAL_BYTES = 8 * 1024 * 1024;
function validateSnapshotPaths(relativePaths) {
    if (!isSafeSnapshotPathList(relativePaths, MAX_REPO_LISTING_ENTRIES))
        throw incompleteSnapshot("err.snapshot_unreadable");
}
export function readWindowsWorkingTreeFiles(repoRoot, relativePaths) {
    validateSnapshotPaths(relativePaths);
    const incomplete = () => incompleteSnapshot("err.snapshot_unreadable");
    const result = runCommand(windowsHelperPath(), ["git-snapshot"], {
        shell: false, input: JSON.stringify({ root: path.resolve(repoRoot), paths: relativePaths }),
        timeout: 15000, maxBuffer: 12 * 1024 * 1024
    });
    if (result.error || result.signal || result.status !== 0)
        throw incomplete();
    let response;
    try {
        response = JSON.parse(result.stdout);
    }
    catch {
        throw incomplete();
    }
    if (response?.version !== 1 || !Array.isArray(response.files) || response.files.length !== relativePaths.length)
        throw incomplete();
    const files = new Map();
    let total = 0;
    for (let index = 0; index < relativePaths.length; index += 1) {
        const entry = response.files[index];
        if (entry?.path !== relativePaths[index])
            throw incomplete();
        if (entry.missing === true && entry.content === undefined) {
            files.set(entry.path, null);
            continue;
        }
        if (typeof entry.content !== "string" || entry.missing !== undefined)
            throw incomplete();
        const bytes = Buffer.from(entry.content, "base64");
        total += bytes.length;
        if (bytes.toString("base64") !== entry.content || total > MAX_SNAPSHOT_TOTAL_BYTES)
            throw incomplete();
        files.set(entry.path, bytes);
    }
    return files;
}
const MAX_FILE_LISTING_BYTES = 64 * 1024 * 1024;
function readOnlyGitArgs(args, options = {}) {
    const violation = readOnlyGitViolation(args);
    if (violation === "worktree_filters")
        throw new Error(t("err.review_incomplete", { reason: t("err.review_worktree_filters") }));
    if (violation === "submodule_diff")
        throw new Error(t("err.review_incomplete", { reason: t("err.review_submodule_diff") }));
    return buildReadOnlyGitArgs(args, options.quotePaths);
}
function git(cwd, args, options = {}) {
    const { quotePaths, ...commandOptions } = options;
    const gitArgs = readOnlyGitArgs(args, { quotePaths });
    const env = { ...withoutRepositoryVariables(process.env), ...(args[0] === "diff" ? withoutIndex() : {}), ...commandOptions.env, LC_ALL: "C" };
    const result = runCommand(resolveGitCommand(env), gitArgs, {
        cwd, ...commandOptions, timeout: options.timeout, env, shell: false
    });
    assertGitStarted(result, cwd);
    if (result.status !== 0 && /unknown option[^\r\n]*--no-lazy-fetch/.test(result.stderr)) {
        assertReadOnlyGitSupport(cwd, options);
    }
    if (options.quotePaths === false && typeof result.stdout === "string") {
        result.stdout = escapeFormatControls(result.stdout);
    }
    return result;
}
function gitChecked(cwd, args, options = {}) {
    const result = git(cwd, args, options);
    if (result.error)
        throw result.error;
    if (result.status !== 0)
        throw new Error(formatCommandFailure(result));
    return result;
}
function assertGitStarted(result, cwd) {
    if (result.error) {
        const code = "code" in result.error ? result.error.code : null;
        if (code === "ENOBUFS")
            return;
        if (code === "ENOENT") {
            try {
                if (!fs.statSync(cwd).isDirectory())
                    throw new Error("not a directory");
            }
            catch {
                throw new Error(t("err.git_cwd_unavailable"));
            }
            throw new Error(t("err.git_not_installed"));
        }
        throw new Error(code ? t("err.git_start_failed_code", { code, detail: result.error.message }) : t("err.git_start_failed", { detail: result.error.message }));
    }
    if (result.signal)
        throw new Error(t("err.git_terminated", { signal: result.signal }));
}
function assertReadOnlyGitSupport(cwd, options = {}) {
    const env = { ...withoutRepositoryVariables(process.env), ...options.env, LC_ALL: "C" };
    const probe = runCommand(resolveGitCommand(env), ["--no-pager", "--no-lazy-fetch", "--version"], {
        cwd, env, shell: false, timeout: 10000
    });
    assertGitStarted(probe, cwd);
    if (probe.status !== 0 && /unknown option[^\r\n]*--no-lazy-fetch/.test(probe.stderr)) {
        throw new Error(t("err.git_too_old"));
    }
    if (probe.error || probe.status !== 0 || !/^git version \S+/m.test(probe.stdout)) {
        throw new Error(t("err.git_capability_failed", { detail: formatCommandFailure(probe) }));
    }
}
function splitNulPaths(output) {
    return String(output ?? "").split("\0").filter(Boolean);
}
function listUniqueFiles(...groups) {
    return [...new Set(groups.flat().filter(Boolean))].sort();
}
function normalizeMaxInlineFiles(value) {
    const parsed = Number(value);
    if (!Number.isFinite(parsed) || parsed < 0) {
        return DEFAULT_INLINE_DIFF_MAX_FILES;
    }
    return Math.floor(parsed);
}
function normalizeMaxInlineDiffBytes(value) {
    const parsed = Number(value);
    if (!Number.isFinite(parsed) || parsed < 0) {
        return DEFAULT_INLINE_DIFF_MAX_BYTES;
    }
    return Math.floor(parsed);
}
function collectBoundedGitOutput(cwd, args, maxBytes, options = {}) {
    const result = git(cwd, args, { ...options, maxBuffer: maxBytes + 1 });
    if (result.error && result.error.code === "ENOBUFS") {
        return { bytes: maxBytes + 1, stdout: null };
    }
    if (result.error) {
        throw result.error;
    }
    if (result.status !== 0) {
        throw new Error(formatCommandFailure(result));
    }
    return { bytes: Buffer.byteLength(result.stdout, "utf8"), stdout: result.stdout };
}
function buildBranchComparison(cwd, baseRef) {
    const head = gitChecked(cwd, ["rev-parse", "--verify", "HEAD^{commit}"]).stdout.trim();
    const mergeBase = gitChecked(cwd, ["merge-base", head, baseRef]).stdout.trim();
    if (!/^[a-f0-9]{40,64}$/.test(head) || !/^[a-f0-9]{40,64}$/.test(mergeBase)) {
        throw new Error(t("err.review_incomplete", { reason: t("err.review_branch_objects") }));
    }
    return {
        mergeBase,
        commitRange: `${mergeBase}..${head}`
    };
}
function assertCompleteBranchComparison(cwd, comparison) {
    const result = gitChecked(cwd, ["diff", "--raw", "--no-abbrev", "--no-renames", "-z", comparison.commitRange], {
        maxBuffer: MAX_FILE_LISTING_BYTES
    });
    const problem = findBranchComparisonProblem(result.stdout);
    if (problem === "modes")
        throw new Error(t("err.review_incomplete", { reason: t("err.review_branch_modes") }));
    if (problem === "submodule")
        throw new Error(t("err.review_incomplete", { reason: t("err.review_branch_submodule") }));
}
export function ensureGitRepository(cwd, options = {}) {
    const result = git(cwd, ["rev-parse", "--show-toplevel"], options);
    if (result.error)
        throw new Error(t("err.git_lookup_failed", { detail: formatCommandFailure(result) }));
    if (result.status !== 0) {
        assertReadOnlyGitSupport(cwd, options);
        if (/^fatal: not a git repository(?:[ (:]|$)/m.test(result.stderr)) {
            throw Object.assign(new Error(t("err.git_not_a_repository")), { code: "GROK_NOT_GIT_REPOSITORY" });
        }
        throw new Error(t("err.git_lookup_failed", { detail: formatCommandFailure(result) }));
    }
    return result.stdout.trim();
}
function existingBranch(cwd, name) {
    const exists = (ref) => git(cwd, ["show-ref", "--verify", "--quiet", ref]).status === 0;
    if (exists(`refs/heads/${name}`))
        return name;
    return exists(`refs/remotes/origin/${name}`) ? `origin/${name}` : null;
}
export function detectDefaultBranch(cwd) {
    const symbolic = git(cwd, ["symbolic-ref", "refs/remotes/origin/HEAD"]);
    const remoteHead = symbolic.status === 0 ? symbolic.stdout.trim() : "";
    const prefix = "refs/remotes/origin/";
    const names = [...(remoteHead.startsWith(prefix) ? [remoteHead.slice(prefix.length)] : []), "main", "master", "trunk"];
    for (const name of names) {
        const found = existingBranch(cwd, name);
        if (found)
            return found;
    }
    throw new Error(t("err.git_default_branch_undetected"));
}
export function getCurrentBranch(cwd) {
    return gitChecked(cwd, ["branch", "--show-current"]).stdout.trim() || "HEAD";
}
export function getWorkingTreeState(cwd) {
    return collectUncommittedChanges(ensureGitRepository(cwd), DEFAULT_INLINE_DIFF_MAX_BYTES).state;
}
function incompleteSnapshot(reasonKey) {
    return new Error(t("err.review_incomplete", { reason: t(reasonKey) }));
}
function nulRecords(output) {
    if (output && (!output.endsWith("\0") || output.includes("\ufffd")))
        throw incompleteSnapshot("err.snapshot_path_metadata");
    return output ? output.slice(0, -1).split("\0") : [];
}
function workingTreeMetadata(repoRoot, options = {}) {
    const listing = { ...options, maxBuffer: MAX_FILE_LISTING_BYTES };
    const head = git(repoRoot, ["rev-parse", "--verify", "HEAD"], options);
    if (head.status !== 0 || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(head.stdout.trim()))
        throw incompleteSnapshot("err.snapshot_head_unavailable");
    const objectFormat = gitChecked(repoRoot, ["rev-parse", "--show-object-format"], options).stdout.trim();
    if (!["sha1", "sha256"].includes(objectFormat))
        throw incompleteSnapshot("err.snapshot_object_format");
    const indexText = gitChecked(repoRoot, ["ls-files", "--stage", "-v", "-z"], listing).stdout;
    const headText = gitChecked(repoRoot, ["ls-tree", "-r", "-z", "HEAD"], listing).stdout;
    const untracked = withoutOwnState(repoRoot, nulRecords(gitChecked(repoRoot, ["ls-files", "--others", "--exclude-standard", "-z"], listing).stdout));
    const config = git(repoRoot, ["config", "--null", "--get-regexp", "^(core\\.(autocrlf|eol|filemode|symlinks|ignorestat)|attr\\.tree)$"], listing);
    if (config.status !== 0 && !(config.status === 1 && !config.stdout && !config.stderr))
        throw incompleteSnapshot("err.snapshot_config_lookup");
    const allConfigRecords = nulRecords(config.stdout);
    const attrTree = allConfigRecords.some((record) => record.startsWith("attr.tree\n"));
    const configRecords = allConfigRecords.filter((record) => !record.startsWith("attr.tree\n"));
    const parsedConfig = parseSnapshotConfig(configRecords);
    if (!parsedConfig.ok)
        throw incompleteSnapshot(parsedConfig.reason === "config_invalid" ? "err.snapshot_config_invalid" : "err.snapshot_config_unsupported");
    const { fileModeDisabled, autoCrlf } = parsedConfig;
    if (!fileModeDisabled)
        throw incompleteSnapshot("err.snapshot_filemode");
    const parsedIndex = parseIndexRecords(nulRecords(indexText));
    if (!parsedIndex.ok)
        throw incompleteSnapshot(parsedIndex.reason === "index_entry" ? "err.snapshot_index_entry" : "err.snapshot_index_duplicate");
    const { index } = parsedIndex;
    const parsedHead = parseHeadRecords(nulRecords(headText));
    if (!parsedHead.ok)
        throw incompleteSnapshot("err.snapshot_head_entry");
    const { headFiles } = parsedHead;
    const paths = listUniqueFiles([...index.keys()], untracked);
    validateSnapshotPaths([...headFiles.keys()]);
    validateSnapshotPaths(paths);
    if (paths.length > MAX_REPO_LISTING_ENTRIES || new Set(untracked).size !== untracked.length || untracked.some((name) => index.has(name)))
        throw incompleteSnapshot("err.snapshot_inventory");
    const checkAttributes = (global, env) => gitChecked(repoRoot, [...global, "check-attr", "--all", "-z", "--stdin"], {
        ...listing, ...(env ? { env: { ...listing.env, ...env } } : {}), input: paths.length ? `${paths.join("\0")}\0` : ""
    }).stdout;
    const source = process.env.GIT_ATTR_SOURCE;
    const attributes = [checkAttributes([]), ...(attrTree ? [checkAttributes(["-c", "attr.tree="])] : []),
        ...(source !== undefined ? [checkAttributes([], { GIT_ATTR_SOURCE: source })] : [])];
    const parsed = attributes.map((output) => parseAttributeRecords(nulRecords(output)));
    const refused = parsed.find((result) => !result.ok);
    if (refused)
        throw incompleteSnapshot(refused.reason === "attributes_invalid" ? "err.snapshot_attributes_invalid" : "err.snapshot_attributes_unsupported");
    const { lineEndings } = parsed[0];
    return { objectFormat, index, headFiles, untracked, paths, autoCrlf, lineEndings,
        identity: JSON.stringify([head.stdout, objectFormat, indexText, headText, untracked, config.stdout, attributes]) };
}
function immutableBlob(repoRoot, oid, objectFormat, cache, options = {}) {
    if (cache.entries.has(oid))
        return cache.entries.get(oid);
    const content = Buffer.from(gitChecked(repoRoot, ["cat-file", "blob", oid], {
        ...options, maxBuffer: MAX_SNAPSHOT_TOTAL_BYTES + 1024
    }).stdout, "utf8");
    if (blobOid(objectFormat, content) !== oid)
        throw incompleteSnapshot("err.snapshot_blob_lossless");
    return cacheBlob(cache, oid, content);
}
function rawBlob(repoRoot, oid, cache, options) {
    const content = Buffer.from(gitChecked(repoRoot, ["cat-file", "blob", oid], {
        ...options, encoding: "latin1", maxBuffer: MAX_SNAPSHOT_TOTAL_BYTES + 1024
    }).stdout, "latin1");
    return isUtf8(content) ? cacheBlob(cache, oid, content) : content;
}
function blobOid(objectFormat, content) {
    return createHash(objectFormat).update(`blob ${content.length}\0`).update(content).digest("hex");
}
function cacheBlob(cache, oid, content) {
    if (cache.totalBytes + content.length > MAX_SNAPSHOT_TOTAL_BYTES)
        throw incompleteSnapshot("err.snapshot_blob_size");
    cache.entries.set(oid, content);
    cache.totalBytes += content.length;
    return content;
}
function replacementPatch(name, before, after, oldMode = "100644", newMode = "100644") {
    const patch = buildReplacementPatch(name, before, after, oldMode, newMode);
    if (patch === null)
        throw incompleteSnapshot("err.snapshot_changed_binary");
    return patch;
}
export function collectWorkingTreeSnapshot(cwd, options = {}) {
    const repoRoot = options.repoRoot ?? ensureGitRepository(cwd, options);
    const metadata = workingTreeMetadata(repoRoot, options);
    const files = readWindowsWorkingTreeFiles(repoRoot, metadata.paths);
    const confirmation = readWindowsWorkingTreeFiles(repoRoot, metadata.paths);
    if (metadata.paths.some((name) => files.get(name) === null ? confirmation.get(name) !== null :
        confirmation.get(name) === null || !files.get(name).equals(confirmation.get(name))) || metadata.untracked.some((name) => files.get(name) === null) ||
        workingTreeMetadata(repoRoot, options).identity !== metadata.identity)
        throw incompleteSnapshot("err.snapshot_changed_during");
    const staged = [];
    const unstaged = [];
    const blobs = { entries: new Map(), totalBytes: 0 };
    const cleanFiles = new Map(files);
    for (const name of listUniqueFiles([...metadata.headFiles.keys()], [...metadata.index.keys()])) {
        const previous = metadata.headFiles.get(name);
        const indexed = metadata.index.get(name);
        if (previous?.oid !== indexed?.oid || previous?.mode !== indexed?.mode)
            staged.push(name);
        if (indexed) {
            let bytes = files.get(name);
            let actual = bytes === null ? null : blobOid(metadata.objectFormat, bytes);
            if (actual !== indexed.oid && bytes !== null) {
                const attributes = metadata.lineEndings.get(name) ?? {};
                const settings = { autocrlf: metadata.autoCrlf };
                const rule = lineEndingRule(attributes, settings);
                if (rule !== "never" && bytes.includes("\r\n")) {
                    let crlfInIndex = false;
                    if (rule === "auto" && !isBinaryForConversion(bytes.toString("latin1"))) {
                        if (!blobs.entries.has(indexed.oid)) {
                            const lf = Buffer.from(bytes.toString("latin1").replaceAll("\r\n", "\n"), "latin1");
                            if (blobOid(metadata.objectFormat, lf) === indexed.oid)
                                cacheBlob(blobs, indexed.oid, lf);
                        }
                        const blob = (blobs.entries.get(indexed.oid) ?? rawBlob(repoRoot, indexed.oid, blobs, options)).toString("latin1");
                        crlfInIndex = blob.includes("\r\n") && !isBinaryForConversion(blob);
                    }
                    bytes = toCommitted(bytes, null, attributes, settings, crlfInIndex);
                    cleanFiles.set(name, bytes);
                    actual = blobOid(metadata.objectFormat, bytes);
                }
            }
            if (actual !== indexed.oid)
                unstaged.push(name);
        }
    }
    const state = { staged, unstaged, untracked: metadata.untracked, isDirty: Boolean(staged.length || unstaged.length || metadata.untracked.length) };
    const entries = metadata.paths.flatMap((name) => {
        const bytes = files.get(name);
        if (bytes === null)
            return [];
        return [{ path: name, mode: metadata.index.get(name)?.mode ?? "100644", content: bytes.toString("base64") }];
    });
    const buildDiffs = () => {
        let stagedDiff = "";
        let unstagedDiff = "";
        for (const name of staged) {
            const previous = metadata.headFiles.get(name);
            const indexed = metadata.index.get(name);
            stagedDiff += replacementPatch(name, previous ? immutableBlob(repoRoot, previous.oid, metadata.objectFormat, blobs, options) : null, indexed ? immutableBlob(repoRoot, indexed.oid, metadata.objectFormat, blobs, options) : null, previous?.mode, indexed?.mode);
        }
        for (const name of unstaged) {
            const indexed = metadata.index.get(name);
            unstagedDiff += replacementPatch(name, immutableBlob(repoRoot, indexed.oid, metadata.objectFormat, blobs, options), cleanFiles.get(name), indexed.mode, indexed.mode);
        }
        return { stagedDiff, unstagedDiff };
    };
    return { files: entries, state, buildDiffs };
}
function collectUncommittedChanges(repoRoot, maxInlineDiffBytes) {
    return process.platform === "win32" ? collectWorkingTreeSnapshot(repoRoot, { repoRoot }) : collectWorktreeReview(repoRoot, maxInlineDiffBytes);
}
function buildWorkingTreeReviewSnapshot(snapshot, options = {}) {
    const { stagedDiff, unstagedDiff } = snapshot.buildDiffs();
    const untrackedPaths = new Set(snapshot.state.untracked);
    const untracked = snapshot.files.filter((file) => untrackedPaths.has(file.path)).map((file) => replacementPatch(file.path, null, Buffer.from(file.content, "base64"), "100644", file.mode)).join("\n");
    const context = escapeFormatControls([formatSection("Staged Diff", stagedDiff), formatSection("Unstaged Diff", unstagedDiff),
        formatSection("Untracked Files", untracked)].join("\n"));
    if (Buffer.byteLength(context) > normalizeMaxInlineDiffBytes(options.maxInlineDiffBytes))
        throw incompleteSnapshot("err.snapshot_inline_size");
    return { context, state: snapshot.state };
}
const resolvedWorkingTreeSnapshots = new WeakMap();
function takeResolvedWorkingTreeSnapshot(target, repoRoot) {
    if (!target || typeof target !== "object")
        return null;
    const held = resolvedWorkingTreeSnapshots.get(target);
    if (!held)
        return null;
    resolvedWorkingTreeSnapshots.delete(target);
    return held.repoRoot === repoRoot ? held.snapshot : null;
}
export function resolveReviewTarget(cwd, options = {}) {
    const repoRoot = ensureGitRepository(cwd);
    const requestedScope = options.scope ?? "auto";
    const baseRef = options.base ?? null;
    const supportedScopes = new Set(["auto", "working-tree", "branch", "repo"]);
    if (!supportedScopes.has(requestedScope)) {
        throw new Error(t("err.git_unsupported_scope", { scope: requestedScope }));
    }
    if (requestedScope === "repo") {
        if (baseRef) {
            throw new Error(t("err.git_base_with_repo_scope"));
        }
        return {
            mode: "repo",
            label: "full repository",
            explicit: true
        };
    }
    if (baseRef) {
        if (requestedScope === "working-tree") {
            throw new Error(t("err.base_scope"));
        }
        return {
            mode: "branch",
            label: `branch diff against ${baseRef}`,
            baseRef,
            explicit: true
        };
    }
    if (requestedScope === "working-tree") {
        return {
            mode: "working-tree",
            label: "working tree diff",
            explicit: true
        };
    }
    if (requestedScope === "branch") {
        const detectedBase = detectDefaultBranch(cwd);
        return {
            mode: "branch",
            label: `branch diff against ${detectedBase}`,
            baseRef: detectedBase,
            explicit: true
        };
    }
    const snapshot = collectUncommittedChanges(repoRoot, normalizeMaxInlineDiffBytes(options.maxInlineDiffBytes));
    if (snapshot.state.isDirty) {
        const target = {
            mode: "working-tree",
            label: "working tree diff",
            explicit: false
        };
        resolvedWorkingTreeSnapshots.set(target, { repoRoot, snapshot });
        return target;
    }
    const detectedBase = detectDefaultBranch(cwd);
    return {
        mode: "branch",
        label: `branch diff against ${detectedBase}`,
        baseRef: detectedBase,
        explicit: false,
        ...("omittedFiles" in snapshot && snapshot.omittedFiles.length ? { omittedFiles: snapshot.omittedFiles } : {})
    };
}
function formatSection(title, body) {
    return [`## ${title}`, "", body.trim() ? body : "(none)", ""].join("\n");
}
function collectBranchContext(cwd, baseRef, currentBranch, options) {
    const includeDiff = options.includeDiff !== false;
    const { comparison, changedFiles } = options;
    const limit = MAX_BRANCH_SUMMARY_ENTRIES;
    let logOutput = gitChecked(cwd, ["log", "--oneline", "--decorate", "-n", String(limit), comparison.commitRange]).stdout.trim();
    if (logOutput.split("\n").length >= limit) {
        const rest = Number(gitChecked(cwd, ["rev-list", "--count", comparison.commitRange]).stdout.trim()) - limit;
        if (rest > 0)
            logOutput += `\n(+${rest} more commits)`;
    }
    const diffStat = gitChecked(cwd, ["diff", "--stat", `--stat-count=${limit}`, comparison.commitRange], { quotePaths: false }).stdout.trim();
    const lastSection = includeDiff
        ? formatSection("Branch Diff", options.diffOutput ?? gitChecked(cwd, ["diff", "--binary", "--no-ext-diff", "--submodule=short", comparison.commitRange], { quotePaths: false }).stdout)
        : formatSection("Changed Files", formatCappedListing(changedFiles, `git ${READ_ONLY_GIT_GLOBAL_ARGS.join(" ")} diff --no-ext-diff --no-textconv ${comparison.commitRange} --name-only`));
    return {
        mode: "branch",
        summary: `Reviewing branch ${currentBranch} against ${baseRef} from merge-base ${comparison.mergeBase}.`,
        content: escapeFormatControls([formatSection("Commit Log", logOutput), formatSection("Diff Stat", diffStat), lastSection].join("\n")),
        changedFiles,
        comparison
    };
}
function formatCappedListing(entries, command) {
    if (entries.length <= MAX_REPO_LISTING_ENTRIES) {
        return entries.map(displayPath).join("\n");
    }
    const shown = entries.slice(0, MAX_REPO_LISTING_ENTRIES);
    return [...shown.map(displayPath), `(+${entries.length - shown.length} more files - run \`${command}\` for the full list)`].join("\n");
}
function collectRepoContext(cwd) {
    const listCommand = `git ${READ_ONLY_GIT_GLOBAL_ARGS.join(" ")} ls-files`;
    const listingOptions = { maxBuffer: MAX_FILE_LISTING_BYTES };
    const trackedFiles = splitNulPaths(gitChecked(cwd, ["ls-files", "-z"], listingOptions).stdout);
    const untrackedFiles = withoutOwnState(cwd, splitNulPaths(gitChecked(cwd, ["ls-files", "--others", "--exclude-standard", "-z"], listingOptions).stdout));
    const logOutput = git(cwd, ["log", "--oneline", "--decorate", "-n", "15"]).stdout.trim();
    return {
        mode: "repo",
        summary: `Auditing the full repository: ${trackedFiles.length} tracked and ${untrackedFiles.length} untracked file(s).`,
        content: escapeFormatControls([
            formatSection("Tracked Files", formatCappedListing(trackedFiles, listCommand)),
            formatSection("Untracked Files", formatCappedListing(untrackedFiles, `${listCommand} --others --exclude-standard`)),
            formatSection("Recent Commits", logOutput)
        ].join("\n")),
        changedFiles: trackedFiles
    };
}
function buildAdversarialCollectionGuidance(options = {}) {
    if (options.includeDiff !== false) {
        return "Use the repository context below as primary evidence.";
    }
    const range = options.comparison?.commitRange;
    const command = range
        ? `git ${READ_ONLY_GIT_GLOBAL_ARGS.join(" ")} diff --no-ext-diff --no-textconv ${range} --no-color`
        : null;
    return "The repository context below is a lightweight summary. Inspect the target diff yourself with read-only git commands before finalizing findings." +
        (command ? ` Use this fixed object comparison: ${command}. Put optional display flags after the range, and paths only after --. Do not substitute HEAD, branch names or extra revisions.` : "");
}
export function collectReviewContext(cwd, target, options = {}) {
    const repoRoot = ensureGitRepository(cwd);
    const currentBranch = target.mode === "repo" || target.mode === "working-tree" ? null : getCurrentBranch(repoRoot);
    const maxInlineFiles = normalizeMaxInlineFiles(options.maxInlineFiles);
    const maxInlineDiffBytes = normalizeMaxInlineDiffBytes(options.maxInlineDiffBytes);
    let details;
    let includeDiff;
    let diffBytes;
    let omittedFiles = target.omittedFiles ?? [];
    if (target.mode === "repo") {
        const repoDetails = collectRepoContext(repoRoot);
        return {
            cwd: repoRoot,
            repoRoot,
            branch: currentBranch,
            target,
            fileCount: repoDetails.changedFiles.length,
            diffBytes: 0,
            inputMode: "self-collect",
            collectionGuidance: "The repository context below is only a file inventory. Ignore the current uncommitted diff entirely and audit the source as it exists on disk, reading files yourself with read-only commands.",
            ...repoDetails
        };
    }
    if (target.mode === "working-tree") {
        const changes = takeResolvedWorkingTreeSnapshot(target, repoRoot) ?? collectUncommittedChanges(repoRoot, maxInlineDiffBytes);
        const snapshot = "context" in changes ? changes : buildWorkingTreeReviewSnapshot(changes, { maxInlineDiffBytes });
        if ("omittedFiles" in changes)
            omittedFiles = changes.omittedFiles;
        const state = snapshot.state;
        diffBytes = Buffer.byteLength(snapshot.context);
        includeDiff = true;
        details = {
            mode: "working-tree",
            summary: `Reviewing ${state.staged.length} staged, ${state.unstaged.length} unstaged, and ${state.untracked.length} untracked file(s).`,
            content: snapshot.context, changedFiles: listUniqueFiles(state.staged, state.unstaged, state.untracked)
        };
    }
    else {
        const comparison = buildBranchComparison(repoRoot, target.baseRef);
        assertCompleteBranchComparison(repoRoot, comparison);
        const changedFiles = splitNulPaths(gitChecked(repoRoot, ["diff", "--name-only", "-M", "-z", comparison.commitRange], { maxBuffer: MAX_FILE_LISTING_BYTES }).stdout);
        const tooManyFiles = options.includeDiff == null && changedFiles.length > maxInlineFiles;
        const diffOutput = tooManyFiles
            ? { bytes: null, stdout: undefined }
            : collectBoundedGitOutput(repoRoot, ["diff", "--binary", "--no-ext-diff", "--submodule=short", comparison.commitRange], maxInlineDiffBytes, { quotePaths: false });
        diffBytes = diffOutput.bytes;
        includeDiff = options.includeDiff ?? (!tooManyFiles && diffBytes <= maxInlineDiffBytes);
        details = collectBranchContext(repoRoot, target.baseRef, currentBranch, { includeDiff, comparison, changedFiles, diffOutput: diffOutput.stdout });
    }
    return {
        cwd: repoRoot,
        repoRoot,
        branch: currentBranch,
        target,
        fileCount: details.changedFiles.length,
        diffBytes,
        inputMode: includeDiff ? "inline-diff" : "self-collect",
        collectionGuidance: buildAdversarialCollectionGuidance({ includeDiff, comparison: details.comparison }),
        ...(omittedFiles.length ? { omittedFiles } : {}),
        ...details
    };
}
