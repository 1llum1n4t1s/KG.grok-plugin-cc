import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { quoteIfNeeded } from "../plugins/grok/scripts/lib/acp.mjs";
describe("quoteIfNeeded", () => {
    it("a path without whitespace is returned as is", () => {
        assert.equal(quoteIfNeeded("C:\\tools\\grok.exe"), "C:\\tools\\grok.exe");
    });
    it("a path with a space is wrapped in double quotes", () => {
        assert.equal(quoteIfNeeded("C:\\Program Files\\grok.exe"), "\"C:\\Program Files\\grok.exe\"");
    });
    it("a path with a tab is wrapped in double quotes", () => {
        assert.equal(quoteIfNeeded("a\tb"), "\"a\tb\"");
    });
    it("an already quoted path is returned as is", () => {
        assert.equal(quoteIfNeeded("\"C:\\Program Files\\grok.exe\""), "\"C:\\Program Files\\grok.exe\"");
    });
    it("a value with only a leading quote is wrapped", () => {
        assert.equal(quoteIfNeeded("\"a b"), "\"\"a b\"");
    });
    it("a value with only a trailing quote is wrapped", () => {
        assert.equal(quoteIfNeeded("a b\""), "\"a b\"\"");
    });
    it("an empty string is returned as is", () => {
        assert.equal(quoteIfNeeded(""), "");
    });
    it("undefined and null become an empty string", () => {
        assert.deepStrictEqual([quoteIfNeeded(undefined), quoteIfNeeded(null)], ["", ""]);
    });
    it("a non-string value is converted to a string", () => {
        assert.equal(quoteIfNeeded(42), "42");
    });
    it("a quoted value that contains a newline is quoted again (today: the quote check does not match across lines)", () => {
        assert.equal(quoteIfNeeded("\"a\nb\""), "\"\"a\nb\"\"");
    });
});
