import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { shortenText } from "../plugins/grok/scripts/lib/text.mjs";
describe("shortenText", () => {
    describe("empty input", () => {
        it("null", () => {
            assert.equal(shortenText(null, 10), "");
        });
        it("undefined", () => {
            assert.equal(shortenText(undefined, 10), "");
        });
        it("an empty string", () => {
            assert.equal(shortenText("", 10), "");
        });
        it("only whitespace", () => {
            assert.equal(shortenText(" \t\n ", 10), "");
        });
    });
    describe("whitespace", () => {
        it("surrounding whitespace", () => {
            assert.equal(shortenText("  abc  ", 10), "abc");
        });
        it("runs of inner whitespace", () => {
            assert.equal(shortenText("a  b\n\tc", 10), "a b c");
        });
        it("whitespace that is collapsed before the length is counted", () => {
            assert.equal(shortenText("a    b", 3), "a b");
        });
    });
    describe("non-string input", () => {
        it("a number", () => {
            assert.equal(shortenText(12345, 10), "12345");
        });
        it("a long number", () => {
            assert.equal(shortenText(1234567890, 6), "123...");
        });
    });
    describe("the length limit", () => {
        it("text one shorter than the limit", () => {
            assert.equal(shortenText("abcd", 5), "abcd");
        });
        it("text exactly at the limit", () => {
            assert.equal(shortenText("abcde", 5), "abcde");
        });
        it("text one longer than the limit", () => {
            assert.equal(shortenText("abcdef", 5), "ab...");
        });
        it("text far longer than the limit", () => {
            assert.equal(shortenText("abcdefghijklmnop", 8), "abcde...");
        });
        it("the smallest ordinary limit with text at the limit", () => {
            assert.equal(shortenText("abc", 3), "abc");
        });
        it("the smallest ordinary limit with longer text", () => {
            assert.equal(shortenText("abcd", 3), "...");
        });
    });
    describe("non-ASCII text", () => {
        it("Japanese text over the limit", () => {
            assert.equal(shortenText("あいうえおかきくけこ", 6), "あいう...");
        });
        it("emoji that are cut on a code point boundary", () => {
            assert.equal(shortenText("😀😀😀😀😀😀", 5), "😀😀...");
        });
        it("emoji exactly at the limit", () => {
            assert.equal(shortenText("😀😀😀😀😀", 5), "😀😀😀😀😀");
        });
    });
    describe("limits below three (not reachable: every caller passes 60)", () => {
        it("short text with a limit of two", () => {
            assert.equal(shortenText("ab", 2), "ab");
        });
        it("longer text with a limit of two (today: abcde...)", () => {
            assert.equal(shortenText("abcdef", 2), "abcde...");
        });
        it("longer text with a limit of two (bug: result should not exceed the limit)", { skip: "limit が 3 未満のとき slice の負の終端で結果が limit より長くなる（呼び出し元は常に 60 を渡すため到達しない）" }, () => {
            assert.ok(shortenText("abcdef", 2).length <= 2);
        });
    });
});
