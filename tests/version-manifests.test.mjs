import fs from "node:fs";
import path from "node:path";
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { bumpVersion, checkVersions, parseArgs, runBumpVersion, usage, validateVersion } from "../scripts/version-manifests.mjs";
import { makeTempDir, removeTempFixture } from "./helpers.mjs";
const MANIFESTS = {
    package: "package.json",
    claude: "plugins/grok/.claude-plugin/plugin.json",
    codex: "plugins/grok/.codex-plugin/plugin.json",
    marketplace: ".claude-plugin/marketplace.json"
};
function writeJson(root, file, json) {
    const filePath = path.join(root, file);
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, `${JSON.stringify(json, null, 2)}\n`);
}
function readJson(root, file) {
    return JSON.parse(fs.readFileSync(path.join(root, file), "utf8"));
}
function writeFixture(root, versions = {}) {
    const base = "1.0.2";
    writeJson(root, MANIFESTS.package, { name: "kg-grok-plugin-cc", version: versions.package ?? base });
    writeJson(root, MANIFESTS.claude, { name: "grok", version: versions.claude ?? base });
    writeJson(root, MANIFESTS.codex, { name: "grok", version: versions.codex ?? base });
    writeJson(root, MANIFESTS.marketplace, {
        metadata: { version: versions.metadata ?? base },
        plugins: [{ name: "grok", version: versions.plugin ?? base }]
    });
}
function fixtureRoot(t, versions) {
    const root = makeTempDir("grok-version-manifests-");
    t.after(() => removeTempFixture(root, { recursive: true, force: true }));
    writeFixture(root, versions);
    return root;
}
describe("validateVersion", () => {
    for (const [name, version] of [["a release", "1.2.3"], ["zeros", "0.0.0"], ["a pre-release", "1.0.0-rc.1"], ["build metadata", "1.0.0+build.5"], ["both", "1.0.0-beta+exp.sha"]]) {
        it(`accepts ${name}`, () => {
            assert.doesNotThrow(() => validateVersion(version));
        });
    }
    for (const [name, version] of [["an empty string", ""], ["two parts", "1.2"], ["four parts", "1.2.3.4"], ["a leading v", "v1.2.3"], ["a leading zero", "01.2.3"], ["a non-number", "1.x.3"], ["trailing text", "1.2.3 "], ["an empty pre-release", "1.2.3-"]]) {
        it(`rejects ${name}`, () => {
            assert.throws(() => validateVersion(version), new Error(`Expected a semver-like version such as 1.0.3, got: ${version}`));
        });
    }
});
describe("parseArgs", () => {
    it("no arguments", () => {
        assert.deepEqual(parseArgs([]), { check: false, root: path.resolve(process.cwd()), version: null });
    });
    it("a version", () => {
        assert.deepEqual(parseArgs(["1.2.3"]), { check: false, root: path.resolve(process.cwd()), version: "1.2.3" });
    });
    it("check without a version", () => {
        assert.deepEqual(parseArgs(["--check"]), { check: true, root: path.resolve(process.cwd()), version: null });
    });
    it("check with a version after it", () => {
        assert.deepEqual(parseArgs(["--check", "2.0.0"]), { check: true, root: path.resolve(process.cwd()), version: "2.0.0" });
    });
    it("a root made absolute", () => {
        assert.deepEqual(parseArgs(["--root", "relative-dir", "1.2.3"]), { check: false, root: path.resolve("relative-dir"), version: "1.2.3" });
    });
    it("a root value that looks like an option is still the root", () => {
        assert.equal(parseArgs(["--root", "--check"]).root, path.resolve("--check"));
    });
    it("--help", () => {
        assert.equal(parseArgs(["--help"]).help, true);
    });
    it("-h", () => {
        assert.equal(parseArgs(["-h"]).help, true);
    });
    it("--root without a directory", () => {
        assert.throws(() => parseArgs(["--root"]), new Error("--root requires a directory."));
    });
    it("--root with an empty directory", () => {
        assert.throws(() => parseArgs(["--root", ""]), new Error("--root requires a directory."));
    });
    it("an unknown option", () => {
        assert.throws(() => parseArgs(["--bogus"]), new Error("Unknown option: --bogus"));
    });
    it("a second positional argument", () => {
        assert.throws(() => parseArgs(["1.2.3", "1.2.4"]), new Error("Unexpected extra argument: 1.2.4"));
    });
});
describe("checkVersions", () => {
    let synced;
    before(() => {
        synced = makeTempDir("grok-version-manifests-");
        writeFixture(synced);
    });
    after(() => removeTempFixture(synced, { recursive: true, force: true }));
    it("every manifest at the expected version", () => {
        assert.deepEqual(checkVersions(synced, "1.0.2"), []);
    });
    it("every manifest behind the expected version", () => {
        assert.deepEqual(checkVersions(synced, "1.0.3"), [
            "package.json version: expected 1.0.3, found 1.0.2",
            "plugins/grok/.claude-plugin/plugin.json version: expected 1.0.3, found 1.0.2",
            "plugins/grok/.codex-plugin/plugin.json version: expected 1.0.3, found 1.0.2",
            ".claude-plugin/marketplace.json metadata.version: expected 1.0.3, found 1.0.2",
            ".claude-plugin/marketplace.json plugins[grok].version: expected 1.0.3, found 1.0.2"
        ]);
    });
    it("one stale manifest", (t) => {
        const root = fixtureRoot(t, { codex: "0.9.0" });
        assert.deepEqual(checkVersions(root, "1.0.2"), ["plugins/grok/.codex-plugin/plugin.json version: expected 1.0.2, found 0.9.0"]);
    });
    it("a marketplace without a metadata version", (t) => {
        const root = fixtureRoot(t);
        writeJson(root, MANIFESTS.marketplace, { plugins: [{ name: "grok", version: "1.0.2" }] });
        assert.deepEqual(checkVersions(root, "1.0.2"), [".claude-plugin/marketplace.json metadata.version: expected 1.0.2, found <missing>"]);
    });
    it("a marketplace without the grok plugin", (t) => {
        const root = fixtureRoot(t);
        writeJson(root, MANIFESTS.marketplace, { metadata: { version: "1.0.2" }, plugins: [{ name: "other", version: "1.0.2" }] });
        assert.throws(() => checkVersions(root, "1.0.2"), new Error("Expected .claude-plugin/marketplace.json plugins[grok] to be an object."));
    });
    it("a missing manifest file", (t) => {
        const root = fixtureRoot(t);
        fs.rmSync(path.join(root, MANIFESTS.package));
        assert.throws(() => checkVersions(root, "1.0.2"), { code: "ENOENT" });
    });
});
describe("bumpVersion", () => {
    it("every manifest is rewritten and reported", (t) => {
        const root = fixtureRoot(t);
        assert.deepEqual(bumpVersion(root, "1.2.3"), [MANIFESTS.package, MANIFESTS.claude, MANIFESTS.codex, MANIFESTS.marketplace]);
        assert.deepEqual(checkVersions(root, "1.2.3"), []);
    });
    it("manifests already at the version are left untouched", (t) => {
        const root = fixtureRoot(t, { codex: "1.2.3" });
        const before = fs.readFileSync(path.join(root, MANIFESTS.codex), "utf8");
        assert.deepEqual(bumpVersion(root, "1.2.3"), [MANIFESTS.package, MANIFESTS.claude, MANIFESTS.marketplace]);
        assert.equal(fs.readFileSync(path.join(root, MANIFESTS.codex), "utf8"), before);
    });
    it("other manifest fields survive", (t) => {
        const root = fixtureRoot(t);
        writeJson(root, MANIFESTS.package, { name: "kg-grok-plugin-cc", version: "1.0.2", license: "Apache-2.0" });
        bumpVersion(root, "1.2.3");
        assert.deepEqual(readJson(root, MANIFESTS.package), { name: "kg-grok-plugin-cc", version: "1.2.3", license: "Apache-2.0" });
    });
    it("a marketplace without a metadata object", (t) => {
        const root = fixtureRoot(t);
        writeJson(root, MANIFESTS.marketplace, { plugins: [{ name: "grok", version: "1.0.2" }] });
        assert.throws(() => bumpVersion(root, "1.2.3"), new Error("Expected .claude-plugin/marketplace.json metadata to be an object."));
    });
});
describe("runBumpVersion", () => {
    it("--help prints the usage", () => {
        assert.equal(runBumpVersion(["--help"]), usage());
    });
    it("a version updates the manifests under --root", (t) => {
        const root = fixtureRoot(t);
        assert.equal(runBumpVersion(["--root", root, "1.2.3"]), `Set version metadata to 1.2.3: ${MANIFESTS.package}, ${MANIFESTS.claude}, ${MANIFESTS.codex}, ${MANIFESTS.marketplace}.`);
        assert.deepEqual(checkVersions(root, "1.2.3"), []);
    });
    it("a version that changes nothing", (t) => {
        const root = fixtureRoot(t);
        assert.equal(runBumpVersion(["--root", root, "1.0.2"]), "Set version metadata to 1.0.2: no files changed.");
    });
    it("--check without a version uses package.json", (t) => {
        const root = fixtureRoot(t);
        assert.equal(runBumpVersion(["--root", root, "--check"]), "All version metadata matches 1.0.2.");
    });
    it("--check with a version compares against it instead of package.json", (t) => {
        const root = fixtureRoot(t, { package: "1.0.3" });
        assert.throws(() => runBumpVersion(["--root", root, "--check", "1.0.2"]), new Error([
            "Version metadata is out of sync:",
            `${MANIFESTS.package} version: expected 1.0.2, found 1.0.3`
        ].join("\n")));
    });
    it("--check lists every stale manifest", (t) => {
        const root = fixtureRoot(t, { package: "1.0.3" });
        assert.throws(() => runBumpVersion(["--root", root, "--check"]), new Error([
            "Version metadata is out of sync:",
            "plugins/grok/.claude-plugin/plugin.json version: expected 1.0.3, found 1.0.2",
            "plugins/grok/.codex-plugin/plugin.json version: expected 1.0.3, found 1.0.2",
            ".claude-plugin/marketplace.json metadata.version: expected 1.0.3, found 1.0.2",
            ".claude-plugin/marketplace.json plugins[grok].version: expected 1.0.3, found 1.0.2"
        ].join("\n")));
    });
    it("no version and no --check", (t) => {
        const root = fixtureRoot(t);
        assert.throws(() => runBumpVersion(["--root", root]), new Error(`Missing version.\n\n${usage()}`));
    });
    it("an invalid version", (t) => {
        const root = fixtureRoot(t);
        assert.throws(() => runBumpVersion(["--root", root, "1.2"]), new Error("Expected a semver-like version such as 1.0.3, got: 1.2"));
    });
    it("--check with a package.json whose version is not a string", (t) => {
        const root = fixtureRoot(t);
        writeJson(root, MANIFESTS.package, { name: "kg-grok-plugin-cc", version: 3 });
        assert.throws(() => runBumpVersion(["--root", root, "--check"]), new Error("package.json version must be a string."));
    });
    it("--check with an invalid package.json version", (t) => {
        const root = fixtureRoot(t);
        writeJson(root, MANIFESTS.package, { name: "kg-grok-plugin-cc", version: "latest" });
        assert.throws(() => runBumpVersion(["--root", root, "--check"]), new Error("Expected a semver-like version such as 1.0.3, got: latest"));
    });
});
