import path from "node:path";
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { run } from "./helpers.mjs";
// 実際のビルド（llvm-mingw・cargo・SHA-256 の再現）は環境依存のためここでは試さない。入口の引数検査だけを子プロセスで確かめる。
const SCRIPT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "scripts", "build-windows-helper.mjs");
const USAGE = "Usage: build-windows-helper.mjs [--check]\n";
describe("build-windows-helper command line", () => {
    for (const [name, args] of [["an unknown option", ["--bogus"]], ["two arguments", ["--check", "--check"]], ["a positional argument", ["x"]]]) {
        it(`${name} prints the usage and fails`, () => {
            const result = run(process.execPath, [SCRIPT, ...args]);
            assert.equal(result.status, 1);
            assert.equal(result.stdout, "");
            assert.equal(result.stderr, USAGE);
        });
    }
});
