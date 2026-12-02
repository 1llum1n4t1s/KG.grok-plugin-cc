import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { compareGeneratedFiles, findOrphanedGeneratedFiles, parseEmittedFiles } from "../scripts/check-generated.mjs";
import { makeTempDir, removeTempFixture } from "./helpers.mjs";
describe("compareGeneratedFiles", () => {
    let temp;
    let output;
    let repository;
    let compiled;
    let distributed;
    before(() => {
        temp = makeTempDir("grok-generated-");
        output = path.join(temp, "compiled");
        repository = path.join(temp, "repository");
        fs.mkdirSync(output);
        fs.mkdirSync(repository);
        compiled = path.join(output, "entry.mjs");
        distributed = path.join(repository, "entry.mjs");
        fs.writeFileSync(compiled, "export const value = 1;\n");
    });
    after(() => removeTempFixture(temp, { recursive: true, force: true }));
    // 配布ファイルの有無と中身は、同じ階層の fixture を共有するため、下の順で変える。シャッフルでも独立に動くよう、各テストが配布ファイルを自分で用意する。
    it("a distribution file that is missing", () => {
        fs.rmSync(distributed, { force: true });
        assert.deepEqual(compareGeneratedFiles(repository, output, [compiled]), ["entry.mjs"]);
    });
    it("a distribution file with stale content", () => {
        fs.writeFileSync(distributed, "export const value = 2;\n");
        assert.deepEqual(compareGeneratedFiles(repository, output, [compiled]), ["entry.mjs"]);
    });
    it("a distribution file that matches except for Git line endings", () => {
        fs.writeFileSync(distributed, "export const value = 1;\r\n");
        assert.deepEqual(compareGeneratedFiles(repository, output, [compiled]), []);
    });
    it("a compiler output outside the output root", () => {
        fs.writeFileSync(distributed, "export const value = 1;\n");
        assert.throws(() => compareGeneratedFiles(repository, output, [distributed]), new Error(`Unexpected compiler output: ${distributed}`));
    });
    it("no emitted files", () => {
        assert.deepEqual(compareGeneratedFiles(repository, output, []), []);
    });
});
describe("parseEmittedFiles", () => {
    it("TSFILE lines only, with the prefix removed", () => {
        assert.deepEqual(parseEmittedFiles("TSFILE: C:\\out\\a.mjs\nTSFILE: C:\\out\\b.d.mts\nnot a file line\n"), ["C:\\out\\a.mjs", "C:\\out\\b.d.mts"]);
    });
    it("CRLF line endings", () => {
        assert.deepEqual(parseEmittedFiles("TSFILE: /out/a.mjs\r\nTSFILE: /out/b.mjs\r\n"), ["/out/a.mjs", "/out/b.mjs"]);
    });
    it("empty output", () => {
        assert.deepEqual(parseEmittedFiles(""), []);
    });
    it("a line that only contains the prefix text later", () => {
        assert.deepEqual(parseEmittedFiles("  TSFILE: /out/a.mjs\nwarning TSFILE: /out/b.mjs"), []);
    });
});
describe("findOrphanedGeneratedFiles", () => {
    let root;
    before(() => {
        root = makeTempDir("grok-generated-orphans-");
        for (const directory of ["src", "other"])
            fs.mkdirSync(path.join(root, directory, "nested"), { recursive: true });
        for (const file of ["src/kept.mts", "src/kept.mjs", "src/nested/orphan.mjs", "src/readme.md", "other/orphan.mjs", "other/nested/data.mts"]) {
            fs.writeFileSync(path.join(root, file), "");
        }
    });
    after(() => removeTempFixture(root, { recursive: true, force: true }));
    it("a .mjs file without its .mts source, found in a nested directory", () => {
        assert.deepEqual(findOrphanedGeneratedFiles(root, ["src"]), [path.join("src", "nested", "orphan.mjs")]);
    });
    it("only the listed directories are scanned", () => {
        assert.deepEqual(findOrphanedGeneratedFiles(root, ["other"]), [path.join("other", "orphan.mjs")]);
    });
    it("several directories in the given order", () => {
        assert.deepEqual(findOrphanedGeneratedFiles(root, ["other", "src"]), [path.join("other", "orphan.mjs"), path.join("src", "nested", "orphan.mjs")]);
    });
    it("no directories", () => {
        assert.deepEqual(findOrphanedGeneratedFiles(root, []), []);
    });
    it("a directory that does not exist", () => {
        assert.throws(() => findOrphanedGeneratedFiles(root, ["missing"]), { code: "ENOENT" });
    });
});
