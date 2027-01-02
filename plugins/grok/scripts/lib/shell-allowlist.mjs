import fs from "node:fs";
import path from "node:path";
import { READ_ONLY_GIT_GLOBAL_ARGS } from "./git.mjs";
import { t } from "./i18n.mjs";
export const READ_ONLY_COMMANDS = new Set([
    "cat", "head", "tail", "type",
    "ls", "dir", "pwd", "find", "stat", "wc",
    "rg", "grep", "egrep", "fgrep",
    "echo", "which", "where", "basename", "dirname", "realpath",
    "jq", "cut", "sed", "tr", "diff"
]);
const READ_ONLY_GIT_SUBCOMMANDS = new Set([
    "diff", "show", "log", "status", "blame", "ls-files", "ls-tree", "rev-parse",
    "describe", "cat-file", "shortlog", "grep", "whatchanged"
]);
const SAFE_GIT_DIFF_OPTIONS = [
    "--no-ext-diff", "--no-textconv", "--stat", "--shortstat", "--numstat",
    "--name-only", "--name-status", "--raw", "--patch", "--no-patch", "--binary",
    "--cached", "--staged", "--check", "--summary", "--compact-summary",
    "--full-index", "--no-renames", "--find-renames", "--find-copies",
    "--ignore-all-space", "--ignore-space-change", "--ignore-space-at-eol",
    "--ignore-cr-at-eol", "--ignore-blank-lines", "--no-color", "--relative",
    "--exit-code", "--quiet", "--text"
];
const SAFE_GIT_REVISION_OPTIONS = [
    "--all", "--branches", "--tags", "--remotes", "--first-parent", "--no-merges",
    "--merges", "--reverse", "--topo-order", "--date-order", "--parents",
    "--children", "--left-right", "--boundary", "--graph", "--cherry-pick",
    "--cherry-mark", "--follow", "--abbrev-commit", "--no-abbrev-commit", "--count"
];
const SAFE_GIT_HISTORY_OPTIONS = new Set([
    ...SAFE_GIT_DIFF_OPTIONS, ...SAFE_GIT_REVISION_OPTIONS, "--oneline", "--decorate", "--no-decorate"
]);
const SAFE_GIT_LONG_OPTIONS_BY_SUBCOMMAND = new Map([
    ["diff", new Set(SAFE_GIT_DIFF_OPTIONS)],
    ["log", SAFE_GIT_HISTORY_OPTIONS], ["show", SAFE_GIT_HISTORY_OPTIONS],
    ["whatchanged", SAFE_GIT_HISTORY_OPTIONS],
    ["ls-files", new Set(["--cached", "--stage", "--unmerged", "--deleted", "--modified", "--others", "--ignored", "--exclude-standard", "--full-name", "--error-unmatch"])],
    ["ls-tree", new Set(["--name-only", "--name-status", "--long", "--full-name", "--full-tree"])],
    ["rev-parse", new Set([
            "--all", "--branches", "--tags", "--remotes", "--show-toplevel", "--show-prefix", "--show-cdup",
            "--is-inside-work-tree", "--is-bare-repository", "--git-dir", "--git-common-dir", "--verify",
            "--symbolic", "--symbolic-full-name", "--abbrev-ref", "--short", "--quiet"
        ])],
    ["describe", new Set(["--all", "--tags", "--contains", "--long", "--always", "--exact-match"])],
    ["cat-file", new Set()],
    ["shortlog", new Set([...SAFE_GIT_REVISION_OPTIONS, "--numbered", "--summary"])],
    ["grep", new Set([
            "--cached", "--no-recurse-submodules", "--no-textconv", "--no-color", "--full-name",
            "--count", "--quiet", "--ignore-case", "--fixed-strings", "--extended-regexp", "--basic-regexp",
            "--perl-regexp", "--line-number", "--files-with-matches", "--files-without-match",
            "--invert-match", "--word-regexp", "--text"
        ])]
]);
function isSafeGitOption(token, sub) {
    if (!token.startsWith("-"))
        return true;
    if (/^-(?:[0-9]+|[pnzburwtlvaHIEFqsmSLneAfBt]|[UMC][0-9]*|n[0-9]+)$/.test(token))
        return true;
    if (SAFE_GIT_LONG_OPTIONS_BY_SUBCOMMAND.get(sub)?.has(token))
        return true;
    const diff = ["diff", "log", "show", "whatchanged"].includes(sub);
    const history = ["log", "show", "whatchanged", "shortlog"].includes(sub);
    if (diff && /^--unified=[0-9]+$/.test(token))
        return true;
    if (sub === "log" && /^--since=[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(token))
        return true;
    if (history && /^--(?:max-count|skip)=[0-9]+$/.test(token))
        return true;
    if (["diff", "log", "show", "whatchanged", "ls-tree", "describe"].includes(sub) && /^--abbrev=[0-9]+$/.test(token))
        return true;
    if (["diff", "log", "show", "whatchanged"].includes(sub) && /^--submodule=(?:short|log)$/.test(token))
        return true;
    if ((diff || sub === "grep") && /^--color=(?:never|auto)$/.test(token))
        return true;
    if (["log", "show", "whatchanged", "shortlog"].includes(sub) && /^--(?:pretty|format)=(?:oneline|short|medium|full|fuller|reference|raw)$/.test(token))
        return true;
    return ["log", "show", "whatchanged"].includes(sub) && /^--diff-merges=(?:off|none|first-parent|separate|combined|dense-combined)$/.test(token);
}
function isSafeFixedObjectDiff(args) {
    if (!/^(?:[a-f0-9]{40}\.\.[a-f0-9]{40}|[a-f0-9]{64}\.\.[a-f0-9]{64})$/.test(args[2] ?? ""))
        return false;
    const separator = args.indexOf("--", 3);
    const options = separator < 0 ? args.slice(3) : args.slice(3, separator);
    const simpleOptions = new Set([
        "--stat", "--shortstat", "--numstat", "--name-only", "--name-status", "--raw",
        "--patch", "--no-patch", "--binary", "--check", "--summary", "--compact-summary",
        "--full-index", "--no-renames", "--ignore-all-space", "--ignore-space-change",
        "--ignore-space-at-eol", "--ignore-cr-at-eol", "--ignore-blank-lines", "--no-color",
        "--exit-code", "--quiet", "--text", "--submodule=short", "-p", "-u", "-w", "-b", "-z"
    ]);
    if (options.some((arg) => !simpleOptions.has(arg) && !/^--(?:unified|abbrev)=[0-9]+$/.test(arg)))
        return false;
    if (separator >= 0 && (separator === args.length - 1 ||
        args.slice(separator + 1).some((arg) => !arg || arg.startsWith("-") || arg.includes(":"))))
        return false;
    return true;
}
const WRITE_SIDE_EFFECT_PATTERN = /(^|\s)(>>?|\btee\b)(\s|$)|(^|\s)-i(\s|$)/;
const COMMAND_SUBSTITUTION_PATTERN = /\$\(|\$\{|`/;
const UNICODE_QUOTE_PATTERN = /[‘-„]/;
const UNSAFE_CONTROL_CHARACTER_PATTERN = /(?![\t\r\n])[\p{Cc}\p{Cf}]/u;
const UNSAFE_SHELL_SYNTAX_PATTERN = /[\r\n{}]|(?<!&)&(?!&)|[<>]|\^|%[^%]+%|![A-Za-z_][A-Za-z0-9_]*!|\$[A-Za-z_]/;
const OUTSIDE_PATH_PATTERN = /(^|[\s"'=\\/])(?:\.\.(?:[\\/]|$)|~(?:[\\/]|$)|[A-Za-z]:|[\\/]{2}|\/(?!dev\/null\b))/;
const UNSAFE_FIND_ARGUMENTS = new Set(["-exec", "-execdir", "-ok", "-okdir", "-delete", "-fls", "-fprint", "-fprintf", "-fprint0"]);
const msysWords = (token) => token.replace(/['"\\]/g, "").split(/\s+/);
function isSafeSedPrint(tokens) {
    const args = tokens.slice(1);
    return args[0] === "-n" &&
        /^(?:\d+|\$)(?:,(?:\d+|\$))?p$/.test(args[1] ?? "") &&
        args.slice(2).every((arg) => arg && !arg.replace(/\\/g, "").startsWith("-")) &&
        (!args.some((arg) => /['"]/.test(arg)) || args.slice(2).every((arg) => msysWords(arg).every((word) => !word.startsWith("-"))));
}
const SPECIAL_PARAMETER_PATTERN = /\$[0-9_@*#?$!-]/;
const UNQUOTED_OUTSIDE_PATTERNS = [
    /^-[A-Za-z]+:(?:\.\.|~|[\\/]|[A-Za-z]:)/,
    /,(?:\.\.(?:[\\/]|$)|~(?:[\\/]|$)|[\\/]|[A-Za-z]:)/,
    /^~/,
    /^=./
];
const OPTION_SENSITIVE_COMMANDS = new Set(["find", "rg", "sed", "git"]);
const globCanBecomeOption = (head, raw) => (raw.startsWith("-") && /[*?[]/.test(raw.split("=", 1)[0])) || (OPTION_SENSITIVE_COMMANDS.has(head) && /^[*?[]/.test(raw));
const POWERSHELL_ITEM_READERS = new Set(["cat", "type", "ls", "dir"]);
export function windowsPowerShellArguments(args) {
    const line = args.map((arg) => {
        const outside = arg.split('"').some((part, index) => index % 2 === 0 && /\s/.test(part));
        return outside ? `"${arg}"` : arg;
    }).join(" ");
    return [true, false].map((staysQuoted) => splitWindowsCommandLine(line, staysQuoted));
}
function splitWindowsCommandLine(line, staysQuoted) {
    const args = [];
    let current = null;
    let quoted = false;
    for (const [part, slashes, quotes] of line.matchAll(/(\\*)("+)|\\+|[^\\"]/g)) {
        if (quotes === undefined) {
            if (!quoted && /[ \t]/.test(part)) {
                if (current !== null)
                    args.push(current);
                current = null;
            }
            else
                current = (current ?? "") + part;
            continue;
        }
        current = (current ?? "") + slashes.slice(0, slashes.length >> 1);
        let rest = quotes.length;
        if (slashes.length % 2 === 1) {
            current += '"';
            rest--;
        }
        while (rest > 0) {
            if (quoted && rest > 1) {
                current += '"';
                rest -= 2;
                quoted = staysQuoted;
            }
            else {
                quoted = !quoted;
                rest--;
            }
        }
    }
    if (current !== null)
        args.push(current);
    return args;
}
function tokenizeCommand(segment) {
    if (/[^\S \t]/.test(segment.replace(/"[^"]*"|'[^']*'/g, "")))
        return null;
    const tokens = [];
    const bare = [];
    const pattern = /"([^"]*)"|'([^']*)'|(\S+)/g;
    let previousEnd = 0;
    let match;
    while ((match = pattern.exec(segment)) !== null) {
        const quotedSince = /^(--since=)"([0-9]{4}-[0-9]{2}-[0-9]{2})"$/.exec(match[3] ?? "");
        if ((tokens.length > 0 && match.index === previousEnd) || (/["']/.test(match[3] ?? "") && !quotedSince)) {
            return null;
        }
        if (match[3] !== undefined && (/[()]/.test(match[3]) || match[3].startsWith("@"))) {
            return null;
        }
        if (SPECIAL_PARAMETER_PATTERN.test(match[1] ?? match[3] ?? ""))
            return null;
        if (/\$[=~^+[]/.test(match[1] ?? "") || /\$[^A-Za-z0-9]/.test(match[3] ?? ""))
            return null;
        if (match[1]?.endsWith("\\"))
            return null;
        if (/^,|,$/.test(match[3] ?? "") && !/^-[A-Za-z],$/.test(match[3]))
            return null;
        if (match[3] === "--%")
            return null;
        if (match[3] !== undefined) {
            const unescaped = match[3].replace(/\\/g, "");
            if (unescaped.startsWith("-") && match[3].split("=", 1)[0].includes("\\"))
                return null;
            if (tokens.length > 0)
                bare.push({ raw: match[3], unescaped });
        }
        tokens.push(quotedSince ? quotedSince[1] + quotedSince[2] : match[1] ?? match[2] ?? match[3]);
        previousEnd = pattern.lastIndex;
    }
    return { tokens, bare };
}
function isWithinPath(root, target) {
    const relative = path.relative(root, target);
    return relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}
function isSafeTestPath(target, cwd) {
    const nativeDrivePath = process.platform === "win32" && /^[A-Za-z]:[\\/]/.test(target) &&
        target.indexOf(":", 2) === -1;
    if (!target || !cwd || target.startsWith("~") ||
        (target.includes(":") && !nativeDrivePath) ||
        target.split(/[\\/]/).some((part) => /[. ]$/.test(part))) {
        return false;
    }
    const root = path.resolve(cwd);
    const resolved = path.resolve(root, target);
    try {
        const realRoot = fs.realpathSync.native(root);
        let existing = resolved;
        while (true) {
            try {
                fs.lstatSync(existing);
                break;
            }
            catch (error) {
                if (error?.code !== "ENOENT")
                    return false;
                const parent = path.dirname(existing);
                if (parent === existing)
                    return false;
                existing = parent;
            }
        }
        return isWithinPath(realRoot, fs.realpathSync.native(existing));
    }
    catch {
        return false;
    }
}
function rejectUnsafeText(text) {
    if (WRITE_SIDE_EFFECT_PATTERN.test(text))
        return t("err.perm_writes_file");
    if (COMMAND_SUBSTITUTION_PATTERN.test(text))
        return t("err.perm_command_substitution");
    if (UNICODE_QUOTE_PATTERN.test(text))
        return t("err.perm_unicode_quotes");
    if (UNSAFE_CONTROL_CHARACTER_PATTERN.test(text))
        return t("err.perm_control_chars");
    if (UNSAFE_SHELL_SYNTAX_PATTERN.test(text) || /\\[;|&]/.test(text))
        return t("err.perm_shell_syntax");
    return null;
}
function maySeparateValue(token, sub) {
    if (!/^-[^-]/.test(token))
        return false;
    if (sub === "grep")
        return !/^-(?:[nlLwvaHIEFqsprz]|C?[0-9]+)$/.test(token);
    if (sub === "shortlog")
        return !/^-(?:[snew]|[0-9]+)$/.test(token);
    if (["diff", "log", "show", "whatchanged"].includes(sub))
        return !/^-(?:[pubwzrtasqmMBC]|[0-9]+|[nUMC][0-9]+)$/.test(token);
    return false;
}
function rejectGitSegment(tokens) {
    if (!READ_ONLY_GIT_GLOBAL_ARGS.every((arg, index) => tokens[index + 1] === arg)) {
        return t("err.perm_git_global_options");
    }
    const subIndex = READ_ONLY_GIT_GLOBAL_ARGS.length + 1;
    const sub = tokens[subIndex] ?? "";
    if (!READ_ONLY_GIT_SUBCOMMANDS.has(sub)) {
        return t("err.perm_git_not_read_only", { sub: sub || t("err.perm_no_subcommand") });
    }
    const args = tokens.slice(subIndex + 1);
    const separator = args.indexOf("--");
    const options = separator < 0 ? args : args.slice(0, separator);
    if (separator > 0 && (args[separator - 1].endsWith("\\") || maySeparateValue(args[separator - 1], sub)))
        return t("err.perm_git_option");
    if (sub === "status" || sub === "blame") {
        return t("err.perm_git_unrestricted", { sub });
    }
    if (sub === "diff" && ((!["--cached", "--staged"].includes(args[2]) && !isSafeFixedObjectDiff(args)) || options.includes("--no-index"))) {
        return t("err.perm_git_diff_range");
    }
    if (sub === "grep" && (args[0] !== "--cached" || options.includes("--no-index"))) {
        return t("err.perm_git_grep_cached");
    }
    if (sub === "ls-files" && options.some((arg) => arg === "--modified" || arg === "-m")) {
        return t("err.perm_git_ls_files_modified");
    }
    if (["diff", "show", "log", "whatchanged"].includes(sub) &&
        !(args.slice(0, 2).includes("--no-ext-diff") && args.slice(0, 2).includes("--no-textconv"))) {
        return t("err.perm_git_no_textconv");
    }
    if (options.some((arg) => !isSafeGitOption(arg, sub))) {
        return t("err.perm_git_option");
    }
    return null;
}
const JQ_FLAG = "(?:-[rceSMs]+|--(?:raw-output|compact-output|exit-status|sort-keys|monochrome-output|slurp))";
const JQ_NAME = "[A-Za-z_][A-Za-z0-9_]*";
const JQ_STEP = String.raw `(?:\.${JQ_NAME}|\[[0-9]*\])`;
const JQ_PATH = String.raw `\.(?:${JQ_NAME}${JQ_STEP}*|(?:\[[0-9]*\]${JQ_STEP}*)?)`;
const JQ_PLAIN_PATH = String.raw `\.(?:${JQ_NAME}(?:\.${JQ_NAME})*)?`;
const JQ_PROGRAM = `(?:${JQ_PLAIN_PATH}|'${JQ_PATH}'|"${JQ_PATH}")`;
const JQ_FILE = `(?:(?!-)[A-Za-z0-9_./-]+|'(?!-)[A-Za-z0-9_./ -]+'|"(?!-)[A-Za-z0-9_./ -]+")`;
const SAFE_JQ_SEGMENT = new RegExp(`^jq(?: +${JQ_FLAG})* +${JQ_PROGRAM}(?: +${JQ_FILE})*$`);
function rejectAllowlistedSegment(head, tokens) {
    if (!READ_ONLY_COMMANDS.has(head))
        return t("err.perm_not_allowlisted", { head });
    if (head === "sed" && !isSafeSedPrint(tokens))
        return t("err.perm_sed_script");
    if (head === "rg" && tokens.slice(1).some((token) => /^--(?:pre(?:-glob)?|hostname-bin)(?:=|$)/.test(token))) {
        return t("err.perm_rg_external");
    }
    if (head === "find" && tokens.slice(1).some((token) => msysWords(token).some((word) => UNSAFE_FIND_ARGUMENTS.has(word.split(/[.[]/, 1)[0])))) {
        return t("err.perm_command_misuse", { head });
    }
    return null;
}
function rejectSegment(segment, cwd) {
    const parsed = tokenizeCommand(segment);
    if (!parsed)
        return t("err.perm_shell_quoting");
    const { tokens, bare } = parsed;
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[0] ?? ""))
        return t("err.perm_sets_env");
    if (/[\\/]/.test(tokens[0] ?? "") || /^[A-Za-z]:/.test(tokens[0] ?? ""))
        return t("err.perm_executable_path");
    const head = (tokens[0] ?? "").replace(/\.(exe|cmd|bat)$/i, "").toLowerCase();
    if (!head)
        return t("err.perm_parse_failed", { segment });
    if (tokens[0].toLowerCase() === "test-path") {
        const confined = tokens.length === 3 && tokens[1].toLowerCase() === "-literalpath" && isSafeTestPath(tokens[2], cwd);
        return confined ? null : t("err.perm_test_path");
    }
    if (bare.some(({ raw, unescaped }) => OUTSIDE_PATH_PATTERN.test(` ${unescaped}`) || UNQUOTED_OUTSIDE_PATTERNS.some((pattern) => pattern.test(raw)))) {
        return t("err.perm_path_escape");
    }
    if (bare.some(({ raw }) => globCanBecomeOption(head, raw)))
        return t("err.perm_shell_syntax");
    if (head === "jq" && !SAFE_JQ_SEGMENT.test(segment))
        return t("err.perm_jq");
    const args = tokens.slice(1);
    for (const received of [args, ...windowsPowerShellArguments(args)]) {
        const reason = rejectArguments(head, [tokens[0], ...received]);
        if (reason !== null)
            return reason;
    }
    return null;
}
function rejectArguments(head, tokens) {
    if (tokens.slice(1).some((token) => OUTSIDE_PATH_PATTERN.test(` ${token}`)) ||
        (POWERSHELL_ITEM_READERS.has(head) && tokens.slice(1).some((token) => /(?:^|,)[^\\/:]+:|::/.test(token)))) {
        return t("err.perm_path_escape");
    }
    return head === "git" ? rejectGitSegment(tokens) : rejectAllowlistedSegment(head, tokens);
}
export function classifyShellCommand(command, cwd = null) {
    const text = String(command ?? "").trim();
    if (!text) {
        return { allowed: false, reason: t("err.perm_empty_command") };
    }
    const textReason = rejectUnsafeText(text);
    if (textReason !== null) {
        return { allowed: false, reason: textReason };
    }
    const segments = text.split(/\|\||&&|[;|]/).map((segment) => segment.trim()).filter(Boolean);
    for (const segment of segments) {
        const reason = rejectSegment(segment, cwd);
        if (reason !== null) {
            return { allowed: false, reason };
        }
    }
    return { allowed: true, reason: null };
}
