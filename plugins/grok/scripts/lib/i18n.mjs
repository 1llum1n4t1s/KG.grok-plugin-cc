import fs from "node:fs";
import { fileURLToPath } from "node:url";
export const SUPPORTED_LANGUAGES = ["ja", "en", "zh-CN", "zh-TW", "ko", "es", "fr", "de", "pt-BR"];
const localesDirectory = fileURLToPath(new URL("../locales/", import.meta.url));
export function matchLanguageTag(value) {
    const base = String(value ?? "").trim().split(/[.@]/, 1)[0].toLowerCase();
    if (!base || base === "c" || base === "posix")
        return null;
    const [primary, ...rest] = base.split(/[_-]/);
    switch (primary.startsWith("chinese") ? "zh" : primary) {
        case "ja":
        case "japanese": return "ja";
        case "zh": {
            if (rest.includes("hant"))
                return "zh-TW";
            if (rest.includes("hans"))
                return "zh-CN";
            if (rest.some(tag => ["tw", "hk", "mo", "taiwan", "macao", "macau"].includes(tag)))
                return "zh-TW";
            if (primary.startsWith("chinese") && /traditional|hong kong/.test(base))
                return "zh-TW";
            return "zh-CN";
        }
        case "ko":
        case "korean": return "ko";
        case "es":
        case "spanish": return "es";
        case "fr":
        case "french": return "fr";
        case "de":
        case "german": return "de";
        case "pt":
        case "portuguese": return "pt-BR";
        default: return "en";
    }
}
let osLanguageCache;
function osLanguage() {
    if (osLanguageCache === undefined) {
        try {
            osLanguageCache = matchLanguageTag(Intl.DateTimeFormat().resolvedOptions().locale);
        }
        catch {
            osLanguageCache = null;
        }
    }
    return osLanguageCache;
}
export function detectLanguage(env = process.env) {
    for (const name of ["GROK_PLUGIN_LANGUAGE", "LC_ALL", "LC_MESSAGES", "LANG"]) {
        const language = matchLanguageTag(env[name]);
        if (language)
            return language;
    }
    return osLanguage() ?? "en";
}
const dictionaries = new Map();
export function loadDictionary(language) {
    let dictionary = dictionaries.get(language);
    if (!dictionary) {
        try {
            dictionary = JSON.parse(fs.readFileSync(`${localesDirectory}${language}.json`, "utf8"));
        }
        catch {
            dictionary = {};
        }
        dictionaries.set(language, dictionary);
    }
    return dictionary;
}
function interpolate(template, values) {
    return template.replace(/\{([A-Za-z0-9_]+)\}/g, (match, name) => Object.hasOwn(values, name) ? String(values[name]) : match);
}
export function t(key, values = {}, language = detectLanguage()) {
    const template = loadDictionary(language)[key] ?? loadDictionary("en")[key] ?? key;
    return interpolate(template, values);
}
