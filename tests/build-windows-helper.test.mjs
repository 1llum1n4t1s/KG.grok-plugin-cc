import path from "node:path";
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { run } from "./helpers.mjs";
const SCRIPT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "scripts", "build-windows-helper.mjs");
const USAGE = "Usage: build-windows-helper.mjs [--check]\n";
describe("build-windows-helper command line", () => {
    for (const [name, args] of [["an unknown option", ["--bogus"]], ["two arguments", ["--check", "--check"]]]) {
        it(`${name} prints the usage and fails`, () => {
            const result = run(process.execPath, [SCRIPT, ...args]);
            assert.equal(result.status, 1);
            assert.equal(result.stdout, "");
            assert.equal(result.stderr, USAGE);
        });
    }
});
