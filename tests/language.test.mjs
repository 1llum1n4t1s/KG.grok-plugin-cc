import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { normalizeLanguageTag } from "../plugins/grok/scripts/lib/language.mjs";
// エラーメッセージの照合が実行環境の言語に左右されないよう、表示言語を英語に固定する。
process.env.GROK_PLUGIN_LANGUAGE = "en";
function invalid(language) {
    return new Error(`Invalid BCP 47 language tag "${language}".`);
}
describe("normalizeLanguageTag", () => {
    describe("ordinary tags", () => {
        it("a bare language", () => {
            assert.equal(normalizeLanguageTag("en"), "en");
        });
        it("a language and a lower-case region", () => {
            assert.equal(normalizeLanguageTag("ja-jp"), "ja-JP");
        });
        it("an all-upper-case tag", () => {
            assert.equal(normalizeLanguageTag("EN-US"), "en-US");
        });
        it("a language, a script and a region", () => {
            assert.equal(normalizeLanguageTag("zh-Hant-TW"), "zh-Hant-TW");
        });
        it("a three-letter language with a numeric region", () => {
            assert.equal(normalizeLanguageTag("es-419"), "es-419");
        });
    });
    describe("extensions and private use", () => {
        it("an extlang", () => {
            assert.equal(normalizeLanguageTag("zh-cmn-Hans-CN"), "zh-cmn-hans-cn");
        });
        it("a unicode extension followed by a private-use part", () => {
            assert.equal(normalizeLanguageTag("en-u-ca-gregory-x-local"), "en-u-ca-gregory-x-local");
        });
        it("a single extension", () => {
            assert.equal(normalizeLanguageTag("en-a-example"), "en-a-example");
        });
        it("a private-use-only tag", () => {
            assert.equal(normalizeLanguageTag("x-kagayoi"), "x-kagayoi");
        });
        it("a variant subtag", () => {
            assert.equal(normalizeLanguageTag("sl-rozaj"), "sl-rozaj");
        });
    });
    describe("grandfathered tags", () => {
        it("an irregular grandfathered tag", () => {
            assert.equal(normalizeLanguageTag("i-klingon"), "i-klingon");
        });
        it("a regular grandfathered tag", () => {
            assert.equal(normalizeLanguageTag("zh-min"), "zh-min");
        });
        it("a grandfathered tag in upper case", () => {
            assert.equal(normalizeLanguageTag("EN-GB-OED"), "en-gb-oed");
        });
    });
    describe("length boundaries of the primary language", () => {
        it("one letter", () => {
            assert.throws(() => normalizeLanguageTag("e"), invalid("e"));
        });
        it("eight letters", () => {
            assert.equal(normalizeLanguageTag("abcdefgh"), "abcdefgh");
        });
        it("nine letters", () => {
            assert.throws(() => normalizeLanguageTag("abcdefghi"), invalid("abcdefghi"));
        });
    });
    describe("malformed tags", () => {
        it("an empty string", () => {
            assert.throws(() => normalizeLanguageTag(""), invalid(""));
        });
        it("a lone x", () => {
            assert.throws(() => normalizeLanguageTag("x"), invalid("x"));
        });
        it("an empty subtag", () => {
            assert.throws(() => normalizeLanguageTag("en--US"), invalid("en--US"));
        });
        it("a trailing hyphen", () => {
            assert.throws(() => normalizeLanguageTag("en-"), invalid("en-"));
        });
        it("a repeated variant", () => {
            assert.throws(() => normalizeLanguageTag("en-1901-1901"), invalid("en-1901-1901"));
        });
        it("a repeated extension singleton", () => {
            assert.throws(() => normalizeLanguageTag("en-a-foo-a-bar"), invalid("en-a-foo-a-bar"));
        });
        it("an underscore separator", () => {
            assert.throws(() => normalizeLanguageTag("en_US"), invalid("en_US"));
        });
        it("a space", () => {
            assert.throws(() => normalizeLanguageTag("en US"), invalid("en US"));
        });
        it("a quote and trailing words", () => {
            assert.throws(() => normalizeLanguageTag('en" do something'), invalid('en" do something'));
        });
        it("non-ASCII letters", () => {
            assert.throws(() => normalizeLanguageTag("日本語"), invalid("日本語"));
        });
        it("undefined", () => {
            assert.throws(() => normalizeLanguageTag(undefined), invalid("undefined"));
        });
    });
});
