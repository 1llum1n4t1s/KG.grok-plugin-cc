import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { shortenText } from "../plugins/grok/scripts/lib/text.mjs";
describe("shortenText", () => {
    describe("empty input", () => {
        it("null", () => {
            assert.equal(shortenText(null, 10), "");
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
        it("the smallest ordinary limit with longer text", () => {
            assert.equal(shortenText("abcd", 3), "...");
        });
    });
    describe("non-ASCII text", () => {
        it("emoji that are cut on a code point boundary", () => {
            assert.equal(shortenText("😀😀😀😀😀😀", 5), "😀😀...");
        });
        it("emoji exactly at the limit", () => {
            assert.equal(shortenText("😀😀😀😀😀", 5), "😀😀😀😀😀");
        });
    });
});
