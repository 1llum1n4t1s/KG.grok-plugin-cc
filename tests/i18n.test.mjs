import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import os from "node:os";
import { spawnSync } from "node:child_process";
import { SUPPORTED_LANGUAGES, detectLanguage, loadDictionary, matchLanguageTag, t } from "../plugins/grok/scripts/lib/i18n.mjs";
import { GROK_INSTALL_COMMANDS } from "../plugins/grok/scripts/lib/grok.mjs";
import { readWindowsWorkingTreeFiles } from "../plugins/grok/scripts/lib/git.mjs";
import { classifyShellCommand } from "../plugins/grok/scripts/lib/shell-allowlist.mjs";
import { renderReviewResult, validateReviewResultShape } from "../plugins/grok/scripts/lib/render.mjs";
const scriptsDirectory = fileURLToPath(new URL("../plugins/grok/scripts/", import.meta.url));
const localesDirectory = path.join(scriptsDirectory, "locales");
const dictionary = (tag) => JSON.parse(fs.readFileSync(path.join(localesDirectory, `${tag}.json`), "utf8"));
const placeholders = (text) => [...text.matchAll(/\{([A-Za-z0-9_]+)\}/g)].map(match => match[1]).sort();
/** 表示言語を一時的に差し替える。同期処理の間だけ有効で、必ず元に戻す。 */
function withLanguage(language, run) {
    const previous = process.env.GROK_PLUGIN_LANGUAGE;
    process.env.GROK_PLUGIN_LANGUAGE = language;
    try {
        return run();
    }
    finally {
        if (previous === undefined)
            delete process.env.GROK_PLUGIN_LANGUAGE;
        else
            process.env.GROK_PLUGIN_LANGUAGE = previous;
    }
}
describe("dictionary files", () => {
    it("the supported languages", () => {
        assert.deepEqual([...SUPPORTED_LANGUAGES].sort(), ["de", "en", "es", "fr", "ja", "ko", "pt-BR", "zh-CN", "zh-TW"]);
    });
    it("exactly one dictionary per language and no stray locale files", () => {
        assert.deepEqual(fs.readdirSync(localesDirectory).sort(), SUPPORTED_LANGUAGES.map(tag => `${tag}.json`).sort());
    });
    for (const tag of SUPPORTED_LANGUAGES.filter(tag => tag !== "en")) {
        it(`${tag} shares the English key set`, () => {
            assert.deepEqual(Object.keys(dictionary(tag)).sort(), Object.keys(dictionary("en")).sort());
        });
        it(`${tag} has non-empty strings with the English placeholders`, () => {
            const english = dictionary("en");
            for (const [key, text] of Object.entries(dictionary(tag))) {
                assert.equal(typeof text, "string", `${tag}.${key}`);
                assert.ok(text.trim(), `${tag}.${key} is empty`);
                assert.deepEqual(placeholders(text), placeholders(english[key]), `${tag}.${key}: placeholders differ from en`);
            }
        });
    }
    it("every English value is a string", () => {
        assert.deepEqual(Object.values(dictionary("en")).map(text => typeof text), Object.values(dictionary("en")).map(() => "string"));
    });
    it("every English value is non-blank", () => {
        assert.deepEqual(Object.entries(dictionary("en")).filter(([, text]) => !String(text).trim()).map(([key]) => key), []);
    });
    it("the English dictionary is not empty", () => {
        assert.ok(Object.keys(dictionary("en")).length > 0);
    });
    it("keys referenced by the code exist in the dictionary", () => {
        const keys = new Set(Object.keys(dictionary("en")));
        for (const key of usedKeys())
            assert.ok(keys.has(key), `code references missing key ${key}`);
    });
    it("no dictionary key is unused", () => {
        const used = usedKeys();
        for (const key of Object.keys(dictionary("en")))
            assert.ok(used.has(key), `dictionary key ${key} is not referenced by the code`);
    });
});
function usedKeys() {
    const sources = ["grok-companion.mts", "lib/render.mts", "lib/grok.mts", "lib/imagine.mts", "lib/args.mts", "lib/git.mts", "lib/language.mts", "lib/acp.mts", "lib/windows-agent.mts", "lib/windows-helper.mts", "lib/shell-allowlist.mts", "lib/companion-logic.mts", "lib/session-config.mts", "lib/owned-client.mts"].map(file => fs.readFileSync(path.join(scriptsDirectory, file), "utf8")).join("\n");
    return new Set([...sources.matchAll(/"((?:cli|setup|diag|review|render|imagine|err)\.[a-z_.]+)"/g)].map(match => match[1]));
}
describe("matchLanguageTag", () => {
    const matched = [
        ["a bare language", "ja", "ja"], ["a POSIX locale with encoding", "ja_JP.UTF-8", "ja"], ["English", "en_US.UTF-8", "en"], ["Korean", "ko-KR", "ko"],
        ["Spanish", "es-MX", "es"], ["French", "fr_CA", "fr"], ["German", "de-AT", "de"],
        ["a modifier after @", "de_DE@euro", "de"], ["upper case", "JA", "ja"], ["surrounding spaces", " ko ", "ko"],
        ["bare Chinese", "zh", "zh-CN"], ["Simplified script", "zh-Hans", "zh-CN"], ["mainland China", "zh-CN", "zh-CN"], ["Singapore", "zh_SG", "zh-CN"], ["Simplified with region", "zh-Hans-CN", "zh-CN"],
        ["Traditional script", "zh-Hant", "zh-TW"], ["Taiwan", "zh-TW", "zh-TW"], ["Hong Kong", "zh_HK.UTF-8", "zh-TW"], ["Macao", "zh-MO", "zh-TW"], ["Traditional script wins over region", "zh-Hant-CN", "zh-TW"], ["Simplified script wins over region", "zh-Hans-TW", "zh-CN"],
        ["bare Portuguese", "pt", "pt-BR"], ["Brazil", "pt-BR", "pt-BR"], ["Portugal", "pt_PT", "pt-BR"],
        ["a Windows Traditional Chinese name", "Chinese (Traditional)_Taiwan.950", "zh-TW"], ["a Windows Simplified Chinese name", "Chinese (Simplified)_China.936", "zh-CN"], ["a Windows Hong Kong name", "Chinese (Traditional)_Hong Kong SAR.950", "zh-TW"],
        ["a Windows Japanese name", "Japanese_Japan.932", "ja"], ["a Windows Korean name", "Korean_Korea.949", "ko"], ["a Windows Spanish name", "Spanish_Spain.1252", "es"], ["a Windows French name", "French_France.1252", "fr"], ["a Windows German name", "German_Germany.1252", "de"], ["a Windows Portuguese name", "Portuguese_Brazil.1252", "pt-BR"],
        ["an unsupported language", "it_IT", "en"]
    ];
    for (const [name, input, expected] of matched) {
        it(`${name}: ${JSON.stringify(input)}`, () => {
            assert.equal(matchLanguageTag(input), expected);
        });
    }
    for (const [name, input] of [["C", "C"], ["POSIX", "POSIX"], ["C with encoding", "C.UTF-8"], ["an empty string", ""], ["spaces", "  "], ["undefined", undefined], ["null", null]]) {
        it(`${name} is no evidence`, () => {
            assert.equal(matchLanguageTag(input), null);
        });
    }
});
describe("detectLanguage", () => {
    it("GROK_PLUGIN_LANGUAGE wins over everything", () => {
        assert.equal(detectLanguage({ GROK_PLUGIN_LANGUAGE: "de", LC_ALL: "ja_JP.UTF-8", LANG: "fr_FR" }), "de");
    });
    it("LC_ALL wins over LC_MESSAGES and LANG", () => {
        assert.equal(detectLanguage({ LC_ALL: "ko_KR.UTF-8", LC_MESSAGES: "ja", LANG: "fr" }), "ko");
    });
    it("LC_MESSAGES wins over LANG", () => {
        assert.equal(detectLanguage({ LC_MESSAGES: "es_ES", LANG: "fr" }), "es");
    });
    it("LANG alone", () => {
        assert.equal(detectLanguage({ LANG: "pt_BR.UTF-8" }), "pt-BR");
    });
    it("empty, C and POSIX fall through to the next variable", () => {
        assert.equal(detectLanguage({ GROK_PLUGIN_LANGUAGE: "", LC_ALL: "C", LC_MESSAGES: "POSIX", LANG: "zh_TW.UTF-8" }), "zh-TW");
    });
    it("an unsupported language settles on English without reading later variables", () => {
        assert.equal(detectLanguage({ LC_ALL: "it_IT.UTF-8", LANG: "ja_JP.UTF-8" }), "en");
    });
    it("no variables falls back to a supported language", () => {
        assert.ok(SUPPORTED_LANGUAGES.includes(detectLanguage({})));
    });
    it("the process environment is the default", () => {
        assert.equal(withLanguage("ko", () => detectLanguage()), "ko");
    });
});
describe("loadDictionary", () => {
    it("the same object is reused", () => {
        assert.equal(loadDictionary("ja"), loadDictionary("ja"));
    });
    it("the content matches the file", () => {
        assert.deepEqual(loadDictionary("fr"), dictionary("fr"));
    });
    it("a language without a file is empty", () => {
        assert.deepEqual(loadDictionary("xx"), {});
    });
});
describe("t", () => {
    it("English with a value", () => {
        assert.equal(t("render.verdict", { value: "approve" }, "en"), "Verdict: approve");
    });
    it("Japanese with a value", () => {
        assert.equal(t("render.verdict", { value: "approve" }, "ja"), "判定: approve");
    });
    it("French with a value", () => {
        assert.equal(t("setup.authenticated", { method: "api-key" }, "fr"), "Grok est authentifié (api-key).");
    });
    it("a placeholder without a value is kept", () => {
        assert.equal(t("render.verdict", {}, "en"), "Verdict: {value}");
    });
    it("a non-string value is converted", () => {
        assert.equal(t("render.verdict", { value: 42 }, "en"), "Verdict: 42");
    });
    it("an extra value is ignored", () => {
        assert.equal(t("render.verdict", { value: "x", other: "y" }, "en"), "Verdict: x");
    });
    it("a value that looks like a placeholder is not expanded again", () => {
        assert.equal(t("render.verdict", { value: "{value}" }, "en"), "Verdict: {value}");
    });
    it("an inherited property name is not a value", () => {
        assert.equal(t("render.verdict", {}, "en"), t("render.verdict", Object.create({ value: "inherited" }), "en"));
    });
    it("an unknown key is returned as is", () => {
        assert.equal(t("no.such.key", {}, "de"), "no.such.key");
    });
    it("a language without a dictionary falls back to English", () => {
        assert.equal(t("render.verdict", { value: "ok" }, "xx"), "Verdict: ok");
    });
    it("the language defaults to the environment", () => {
        assert.equal(withLanguage("ja", () => t("render.verdict", { value: "ok" })), "判定: ok");
    });
});
// 次の 2 つは render・shell-allowlist・git の表示言語切替を通す。各モジュールの単位と重複する（報告の「所有外の重複」を参照）。
describe("display language reaches the rest of the plugin", () => {
    const parsed = { verdict: "needs-attention", summary: "S", next_steps: ["N"], findings: [{
                severity: "high", title: "T", body: "B", file: "a.ts", line_start: 1, line_end: 2, confidence: 0.9, recommendation: "R"
            }] };
    const rendered = () => renderReviewResult({ parsed, rawOutput: "", parseError: null }, { reviewLabel: "レビュー", targetLabel: "working tree" });
    it("the review heading and verdict follow the language", () => {
        const output = withLanguage("ja", rendered);
        assert.match(output, /^# Grok レビュー$/m);
        assert.match(output, /判定: needs-attention/);
    });
    it("the findings section keeps identifiers verbatim", () => {
        const output = withLanguage("ja", rendered);
        assert.match(output, /指摘:/);
        assert.match(output, /- \[high\] T \(a\.ts:1-2\)/);
        assert.match(output, /推奨: R/);
        assert.match(output, /次の手順:/);
    });
    it("a review shape error in Japanese", () => {
        withLanguage("ja", () => {
            assert.equal(validateReviewResultShape([]), "最上位は JSON オブジェクトである必要があります。");
        });
    });
    it("a review shape error in English", () => {
        withLanguage("en", () => {
            assert.equal(validateReviewResultShape([]), "Expected a top-level JSON object.");
        });
    });
    it("an invalid finding range in Japanese", () => {
        withLanguage("ja", () => {
            assert.equal(validateReviewResultShape({ verdict: "approve", summary: "S", next_steps: [], findings: [{ severity: "high", title: "T", body: "B", file: "a", recommendation: "", line_start: 0, line_end: 0, confidence: 1 }] }), "指摘 1 の行範囲が不正です。");
        });
    });
    it("an empty shell command in Japanese and English", () => {
        assert.equal(withLanguage("ja", () => classifyShellCommand("").reason), "コマンドが空です");
        assert.equal(withLanguage("en", () => classifyShellCommand("").reason), "empty command");
    });
    it("a command off the allowlist in Japanese and English", () => {
        assert.equal(withLanguage("ja", () => classifyShellCommand("curl example.com").reason), "curl は読み取り専用の許可リストにありません");
        assert.equal(withLanguage("en", () => classifyShellCommand("curl example.com").reason), "curl is not on the read-only allowlist");
    });
    it("an unreadable working tree keeps external details and follows the language", () => {
        withLanguage("ja", () => assert.throws(() => readWindowsWorkingTreeFiles(os.tmpdir(), [""]), /^Error: レビューを完了できません: 作業ツリーのスナップショットを安全に読み取れません。/));
        withLanguage("en", () => assert.throws(() => readWindowsWorkingTreeFiles(os.tmpdir(), [""]), /^Error: Review incomplete: cannot safely read the working tree snapshot\./));
    });
});
describe("companion processes", () => {
    const companion = path.join(scriptsDirectory, "grok-companion.mjs");
    const help = (env) => spawnSync(process.execPath, [companion, "help"], {
        encoding: "utf8", timeout: 15000, env: { ...process.env, GROK_PLUGIN_LANGUAGE: "", LC_ALL: "", LC_MESSAGES: "", LANG: "", ...env }
    });
    it("help follows GROK_PLUGIN_LANGUAGE", () => {
        const japanese = help({ GROK_PLUGIN_LANGUAGE: "ja" });
        assert.equal(japanese.status, 0, japanese.stderr);
        assert.match(japanese.stdout, /^使い方: grok-companion\.mjs <setup\|review\|adversarial-review\|audit\|task\|imagine>/);
    });
    it("help follows LC_ALL", () => {
        assert.match(help({ LC_ALL: "fr_FR.UTF-8" }).stdout, /^Utilisation: grok-companion\.mjs/);
    });
    it("help falls back to English for an unsupported language", () => {
        assert.match(help({ GROK_PLUGIN_LANGUAGE: "it" }).stdout, /^Usage: grok-companion\.mjs/);
    });
    const missing = path.join(scriptsDirectory, "no-such-grok-binary");
    const task = (language) => spawnSync(process.execPath, [companion, "task", "inspect"], {
        encoding: "utf8", timeout: 15000, cwd: os.tmpdir(), env: { ...process.env, GROK_PLUGIN_LANGUAGE: language, GROK_BIN: missing }
    });
    it("the missing-Grok error in Japanese shares the install commands", () => {
        const japanese = task("ja");
        assert.equal(japanese.status, 1, japanese.stderr);
        assert.match(japanese.stderr, /Grok Build がインストールされていません/);
        assert.ok(japanese.stderr.includes(GROK_INSTALL_COMMANDS.windows) && japanese.stderr.includes(GROK_INSTALL_COMMANDS.unix));
    });
    it("the missing-Grok error in English", () => {
        assert.match(task("en").stderr, /^Grok Build is not installed\. Install it with `irm https:\/\/x\.ai\/cli\/install\.ps1 \| iex` \(Windows\) or `curl -fsSL https:\/\/x\.ai\/cli\/install\.sh \| bash`, then rerun `\/grok:setup`\./m);
    });
});
