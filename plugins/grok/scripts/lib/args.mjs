import { t } from "./i18n.mjs";
export function parseArgs(argv, config = {}) {
    const valueOptions = new Set(config.valueOptions ?? []);
    const listOptions = new Set(config.listOptions ?? []);
    const booleanOptions = new Set(config.booleanOptions ?? []);
    const aliasMap = config.aliasMap ?? {};
    const stopAtFirstPositional = config.stopAtFirstPositional === true;
    const options = {};
    const positionals = [];
    let passthrough = false;
    const pushPositional = (token) => {
        positionals.push(token);
        if (stopAtFirstPositional) {
            passthrough = true;
        }
    };
    for (let index = 0; index < argv.length; index += 1) {
        const token = argv[index];
        if (passthrough) {
            positionals.push(token);
            continue;
        }
        if (token === "--") {
            passthrough = true;
            continue;
        }
        if (!token.startsWith("-") || token === "-") {
            pushPositional(token);
            continue;
        }
        if (token.startsWith("--")) {
            const separator = token.indexOf("=");
            const rawKey = token.slice(2, separator === -1 ? undefined : separator);
            const inlineValue = separator === -1 ? undefined : token.slice(separator + 1);
            const key = aliasMap[rawKey] ?? rawKey;
            const valuePattern = config.optionalValues?.[key];
            if (valuePattern && inlineValue !== undefined && !inlineValue.trim())
                throw new Error(t("cli.missing_value", { option: `--${rawKey}` }));
            if (valuePattern && inlineValue === undefined && valuePattern.test(argv[index + 1] ?? "")) {
                options[key] = argv[index += 1];
                continue;
            }
            if (valuePattern && inlineValue !== undefined && !["true", "false"].includes(inlineValue)) {
                options[key] = inlineValue;
                continue;
            }
            if (booleanOptions.has(key)) {
                if (inlineValue !== undefined && !["true", "false"].includes(inlineValue))
                    throw new Error(t("cli.invalid_boolean", { option: `--${rawKey}` }));
                options[key] = inlineValue !== "false";
                continue;
            }
            if (valueOptions.has(key) || listOptions.has(key)) {
                const nextValue = inlineValue ?? argv[index + 1];
                if (!nextValue?.trim() || (inlineValue === undefined && nextValue.startsWith("--"))) {
                    throw new Error(t("cli.missing_value", { option: `--${rawKey}` }));
                }
                options[key] = listOptions.has(key) ? [...(options[key] ?? []), nextValue] : nextValue;
                if (inlineValue === undefined) {
                    index += 1;
                }
                continue;
            }
            if (stopAtFirstPositional)
                config.onUnknownOption?.(token);
            pushPositional(token);
            continue;
        }
        const shortKey = token.slice(1);
        const key = aliasMap[shortKey] ?? shortKey;
        if (booleanOptions.has(key)) {
            options[key] = true;
            continue;
        }
        if (valueOptions.has(key)) {
            const nextValue = argv[index + 1];
            if (!nextValue?.trim() || nextValue.startsWith("--")) {
                throw new Error(t("cli.missing_value", { option: `-${shortKey}` }));
            }
            options[key] = nextValue;
            index += 1;
            continue;
        }
        pushPositional(token);
    }
    return { options: options, positionals };
}
export function splitRawArgumentString(raw) {
    const tokens = [];
    let current = "";
    let quote = null;
    let emptyQuoted = false;
    let openedAt = -2;
    for (let index = 0; index < raw.length; index += 1) {
        const character = raw[index];
        if (character === "\\") {
            const next = raw[index + 1];
            const startsValue = current === "" || raw[index - 1] === "=" || openedAt === index - 1;
            if (startsValue && next === "\\" && /^[^\\"'\s]/.test(raw.slice(index + 2))) {
                current += "\\\\";
                index += 1;
                continue;
            }
            if (next === "\\" || next === quote || (!quote && (next === "\"" || next === "'" || /\s/.test(next ?? "")))) {
                current += next;
                index += 1;
            }
            else {
                current += character;
            }
            continue;
        }
        if (quote) {
            if (character === quote) {
                quote = null;
                emptyQuoted ||= current === "";
            }
            else {
                current += character;
            }
            continue;
        }
        if (character === "'" || character === "\"") {
            quote = character;
            openedAt = index;
            continue;
        }
        if (/\s/.test(character)) {
            if (current || emptyQuoted) {
                tokens.push(current);
                current = "";
                emptyQuoted = false;
            }
            continue;
        }
        current += character;
    }
    if (current || emptyQuoted) {
        tokens.push(current);
    }
    return tokens;
}
