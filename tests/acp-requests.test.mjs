import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { containWorkspacePath } from "../plugins/grok/scripts/lib/acp-requests.mjs";
import { removeTempFixture } from "./helpers.mjs";
// root/
//   workspace/            作業ディレクトリ（実体）
//     inside/canary.txt
//     inside-link   -> inside            （内側へのリンク）
//     outside-link  -> ../workspace-sibling （外側へのリンク）
//     dangling-link -> ../workspace-sibling/missing-target （切れたリンク）
//   workspace-sibling/    作業ディレクトリと接頭辞を共有する隣のディレクトリ
//     canary.txt
//   cwd-alias     -> workspace         （作業ディレクトリへのリンク）
let root;
let workspace;
let outside;
let realWorkspace;
const linkType = process.platform === "win32" ? "junction" : "dir";
before(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "acp-contain-"));
    workspace = path.join(root, "workspace");
    outside = path.join(root, "workspace-sibling");
    fs.mkdirSync(path.join(workspace, "inside"), { recursive: true });
    fs.mkdirSync(outside);
    fs.writeFileSync(path.join(workspace, "inside", "canary.txt"), "INSIDE");
    fs.writeFileSync(path.join(outside, "canary.txt"), "OUTSIDE");
    fs.symlinkSync(path.join(workspace, "inside"), path.join(workspace, "inside-link"), linkType);
    fs.symlinkSync(outside, path.join(workspace, "outside-link"), linkType);
    fs.symlinkSync(path.join(outside, "missing-target"), path.join(workspace, "dangling-link"), linkType);
    fs.symlinkSync(workspace, path.join(root, "cwd-alias"), linkType);
    realWorkspace = fs.realpathSync.native(workspace);
});
after(() => {
    for (const link of [path.join(workspace, "inside-link"), path.join(workspace, "outside-link"), path.join(workspace, "dangling-link"), path.join(root, "cwd-alias")])
        fs.unlinkSync(link);
    removeTempFixture(root, { recursive: true, force: true });
});
describe("containWorkspacePath", () => {
    describe("a path inside the workspace", () => {
        it("an existing file given relative to the workspace", () => {
            assert.equal(containWorkspacePath(workspace, "inside/canary.txt"), path.join(realWorkspace, "inside", "canary.txt"));
        });
        it("an existing file given as an absolute path", () => {
            const target = path.join(workspace, "inside", "canary.txt");
            assert.equal(containWorkspacePath(workspace, target), path.join(realWorkspace, "inside", "canary.txt"));
        });
        it("the workspace itself", () => {
            assert.equal(containWorkspacePath(workspace, "."), realWorkspace);
        });
        it("a file that does not exist yet", () => {
            assert.equal(containWorkspacePath(workspace, "new.txt"), path.join(realWorkspace, "new.txt"));
        });
        it("a file under directories that do not exist yet", () => {
            assert.equal(containWorkspacePath(workspace, "a/b/new.txt"), path.join(realWorkspace, "a", "b", "new.txt"));
        });
        it("a lexical detour that stays inside", () => {
            assert.equal(containWorkspacePath(workspace, "inside/../inside/canary.txt"), path.join(realWorkspace, "inside", "canary.txt"));
        });
    });
    describe("a path outside the workspace", () => {
        it("a parent directory", () => {
            assert.equal(containWorkspacePath(workspace, ".."), null);
        });
        it("a sibling reached with a parent segment", () => {
            assert.equal(containWorkspacePath(workspace, "../workspace-sibling/canary.txt"), null);
        });
        it("an absolute path in a sibling that shares the name prefix", () => {
            assert.equal(containWorkspacePath(workspace, path.join(outside, "prefix.txt")), null);
        });
        it("an absolute path to an existing file elsewhere", () => {
            assert.equal(containWorkspacePath(workspace, path.join(outside, "canary.txt")), null);
        });
        it("a file that does not exist yet under an outside directory", () => {
            assert.equal(containWorkspacePath(workspace, path.join(root, "not-created", "new.txt")), null);
        });
    });
    describe("symbolic links", () => {
        it("an existing file through a link to the inside", () => {
            assert.equal(containWorkspacePath(workspace, "inside-link/canary.txt"), path.join(realWorkspace, "inside", "canary.txt"));
        });
        it("a new file under a link to the inside", () => {
            assert.equal(containWorkspacePath(workspace, "inside-link/new/deep.txt"), path.join(realWorkspace, "inside", "new", "deep.txt"));
        });
        it("an existing file through a link to the outside", () => {
            assert.equal(containWorkspacePath(workspace, "outside-link/canary.txt"), null);
        });
        it("a new file under a link to the outside", () => {
            assert.equal(containWorkspacePath(workspace, "outside-link/new/deep.txt"), null);
        });
        it("a new file under a dangling link", () => {
            assert.equal(containWorkspacePath(workspace, "dangling-link/new.txt"), null);
        });
        it("the dangling link itself", () => {
            assert.equal(containWorkspacePath(workspace, "dangling-link"), null);
        });
    });
    describe("a workspace given as a link", () => {
        const alias = () => path.join(root, "cwd-alias");
        it("an existing file given relative to the link", () => {
            assert.equal(containWorkspacePath(alias(), "inside/canary.txt"), path.join(realWorkspace, "inside", "canary.txt"));
        });
        it("an existing file given as a path through the link", () => {
            const target = path.join(alias(), "inside", "canary.txt");
            assert.equal(containWorkspacePath(alias(), target), path.join(realWorkspace, "inside", "canary.txt"));
        });
        it("an existing file given as the real path", () => {
            const target = path.join(workspace, "inside", "canary.txt");
            assert.equal(containWorkspacePath(alias(), target), path.join(realWorkspace, "inside", "canary.txt"));
        });
        it("an outside path", () => {
            assert.equal(containWorkspacePath(alias(), path.join(outside, "canary.txt")), null);
        });
    });
    describe("input that cannot be resolved", () => {
        it("an empty target", () => {
            assert.equal(containWorkspacePath(workspace, ""), null);
        });
        it("a target that is not a string", () => {
            assert.equal(containWorkspacePath(workspace, undefined), null);
        });
        it("an empty workspace", () => {
            assert.equal(containWorkspacePath("", "inside/canary.txt"), null);
        });
        it("a workspace that is not a string", () => {
            assert.equal(containWorkspacePath(undefined, "inside/canary.txt"), null);
        });
        it("a workspace that does not exist", () => {
            assert.equal(containWorkspacePath(path.join(root, "no-such-workspace"), "inside/canary.txt"), null);
        });
    });
});
