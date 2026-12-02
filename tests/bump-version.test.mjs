import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { makeTempDir, removeTempFixture, run } from "./helpers.mjs";
// 版の更新・照合の中身は version-manifests.test.mts が直接検証する。ここは入口の配線（引数・標準出力・標準エラー・終了コード）だけを子プロセスで確かめる。
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPT = path.join(ROOT, "scripts", "bump-version.mjs");
function writeJson(filePath, json) {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, `${JSON.stringify(json, null, 2)}\n`);
}
function makeVersionFixture(t, packageVersion = "1.0.2") {
    const root = makeTempDir();
    t.after(() => {
        // ホストが削除を管理する Windows 検証では専用 TEMP 内に保持する。
        if (process.platform === "win32" && process.env.GROK_BUMP_TEST_DEFER_CLEANUP === "1")
            return;
        removeTempFixture(root, { recursive: true, force: true });
    });
    writeJson(path.join(root, "package.json"), { name: "kg-grok-plugin-cc", version: packageVersion });
    writeJson(path.join(root, "plugins", "grok", ".claude-plugin", "plugin.json"), { name: "grok", version: "1.0.2" });
    writeJson(path.join(root, "plugins", "grok", ".codex-plugin", "plugin.json"), { name: "grok", version: "1.0.2" });
    writeJson(path.join(root, ".claude-plugin", "marketplace.json"), { metadata: { version: "1.0.2" }, plugins: [{ name: "grok", version: "1.0.2" }] });
    return root;
}
describe("bump-version command line", () => {
    it("a version is applied and reported on stdout", (t) => {
        const root = makeVersionFixture(t);
        const result = run(process.execPath, [SCRIPT, "--root", root, "1.2.3"], { cwd: ROOT });
        assert.equal(result.status, 0, result.stderr);
        assert.equal(result.stdout, "Set version metadata to 1.2.3: package.json, plugins/grok/.claude-plugin/plugin.json, plugins/grok/.codex-plugin/plugin.json, .claude-plugin/marketplace.json.\n");
    });
    it("stale metadata fails the check with the mismatches on stderr", (t) => {
        const root = makeVersionFixture(t, "1.0.3");
        const result = run(process.execPath, [SCRIPT, "--root", root, "--check"], { cwd: ROOT });
        assert.equal(result.status, 1);
        assert.equal(result.stderr, [
            "Version metadata is out of sync:",
            "plugins/grok/.claude-plugin/plugin.json version: expected 1.0.3, found 1.0.2",
            "plugins/grok/.codex-plugin/plugin.json version: expected 1.0.3, found 1.0.2",
            ".claude-plugin/marketplace.json metadata.version: expected 1.0.3, found 1.0.2",
            ".claude-plugin/marketplace.json plugins[grok].version: expected 1.0.3, found 1.0.2",
            ""
        ].join("\n"));
    });
});
