import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { interpolateTemplate } from "../plugins/grok/scripts/lib/prompts.mjs";
describe("interpolateTemplate", () => {
    it("a key used twice", () => {
        assert.equal(interpolateTemplate("{{A}}-{{A}}", { A: "x" }), "x-x");
    });
    it("two keys", () => {
        assert.equal(interpolateTemplate("{{A}}{{B_C}}", { A: "1", B_C: "2" }), "12");
    });
    it("a missing key becomes empty", () => {
        assert.equal(interpolateTemplate("a{{MISSING}}b", {}), "ab");
    });
    it("an empty value", () => {
        assert.equal(interpolateTemplate("a{{A}}b", { A: "" }), "ab");
    });
    it("an inherited property name is not a key", () => {
        assert.equal(interpolateTemplate("{{CONSTRUCTOR}}", {}), "");
    });
    it("a lower-case name is left alone", () => {
        assert.equal(interpolateTemplate("{{name}}", { name: "x" }), "{{name}}");
    });
    it("a name with a digit is left alone", () => {
        assert.equal(interpolateTemplate("{{A1}}", { A1: "x" }), "{{A1}}");
    });
    it("single braces are left alone", () => {
        assert.equal(interpolateTemplate("{NAME}", { NAME: "x" }), "{NAME}");
    });
    it("a replacement pattern in the value stays literal", () => {
        assert.equal(interpolateTemplate("[{{A}}]", { A: "$& $1 $$" }), "[$& $1 $$]");
    });
    it("a placeholder inside a value is not expanded again", () => {
        assert.equal(interpolateTemplate("{{A}}", { A: "{{B}}", B: "no" }), "{{B}}");
    });
    it("no placeholders", () => {
        assert.equal(interpolateTemplate("plain text", { A: "x" }), "plain text");
    });
});
