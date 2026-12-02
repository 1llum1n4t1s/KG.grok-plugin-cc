import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { interpolateTemplate, loadPromptTemplate } from "../plugins/grok/scripts/lib/prompts.mjs";
import { makeTempDir, removeTempFixture } from "./helpers.mjs";
describe("interpolateTemplate", () => {
    it("a known key", () => {
        assert.equal(interpolateTemplate("Hello {{NAME}}!", { NAME: "Grok" }), "Hello Grok!");
    });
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
    it("an empty template", () => {
        assert.equal(interpolateTemplate("", { A: "x" }), "");
    });
});
describe("loadPromptTemplate", () => {
    it("reads prompts/<name>.md under the root", (t) => {
        const root = makeTempDir("grok-prompts-");
        t.after(() => removeTempFixture(root, { recursive: true, force: true }));
        fs.mkdirSync(path.join(root, "prompts"));
        fs.writeFileSync(path.join(root, "prompts", "review.md"), "Review {{TARGET}}\n日本語");
        assert.equal(loadPromptTemplate(root, "review"), "Review {{TARGET}}\n日本語");
    });
    it("a template that does not exist", (t) => {
        const root = makeTempDir("grok-prompts-");
        t.after(() => removeTempFixture(root, { recursive: true, force: true }));
        assert.throws(() => loadPromptTemplate(root, "absent"), { code: "ENOENT" });
    });
});
