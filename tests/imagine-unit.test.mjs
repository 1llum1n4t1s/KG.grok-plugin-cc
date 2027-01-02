import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { assertImagineAspect, assertImagineOutputAvailable, copySessionImages, extractGeneratedImagePaths, failedToolText, isGrokSessionImage, isImageGenerationTool, isMissingImageEntitlement, partitionSessionImages, resolveImageModels, resolveImagineOutput, withImageModelEnv } from "../plugins/grok/scripts/lib/imagine.mjs";
import { makeTempDir, removeTempFixture } from "./helpers.mjs";
process.env.GROK_PLUGIN_LANGUAGE = "en";
const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
const textOf = (text) => ({ content: [{ type: "content", content: { type: "text", text } }] });
describe("extractGeneratedImagePaths", () => {
    it("reads the path of a JSON result", () => {
        assert.deepEqual(extractGeneratedImagePaths(textOf(JSON.stringify({ path: "/a/images/1.jpg" }))), ["/a/images/1.jpg"]);
    });
    it("reads every path of a JSON array and nested objects", () => {
        const text = JSON.stringify([{ path: "/a/1.png" }, { nested: { path: "/a/2.webp" } }]);
        assert.deepEqual(extractGeneratedImagePaths(textOf(text)), ["/a/1.png", "/a/2.webp"]);
    });
    it("skips a JSON path that is not an image", () => {
        assert.deepEqual(extractGeneratedImagePaths(textOf(JSON.stringify({ path: "/a/notes.txt" }))), []);
    });
    it("strips the Windows extended prefix of a JSON path", () => {
        assert.deepEqual(extractGeneratedImagePaths(textOf(JSON.stringify({ path: String.raw `\\?\C:\a\1.jpg` }))), [String.raw `C:\a\1.jpg`]);
    });
    it("reads a path out of prose", () => {
        assert.deepEqual(extractGeneratedImagePaths(textOf("Saved to /home/me/.grok/sessions/x/images/1.png.")), ["/home/me/.grok/sessions/x/images/1.png"]);
    });
    it("strips the Windows extended prefix of a path in prose", () => {
        const prose = String.raw `Image generated and saved to \\?\C:\Users\Dell\.grok\sessions\abc\images\1.jpg.`;
        assert.deepEqual(extractGeneratedImagePaths({ content: [{ type: "text", text: prose }] }), [String.raw `C:\Users\Dell\.grok\sessions\abc\images\1.jpg`]);
    });
    it("reads a Windows drive path out of prose", () => {
        assert.deepEqual(extractGeneratedImagePaths(textOf(String.raw `wrote C:\Users\me\img 1.gif now`)), [String.raw `C:\Users\me\img 1.gif`]);
    });
    it("falls back to prose when braces are not JSON", () => {
        assert.deepEqual(extractGeneratedImagePaths(textOf("{not json /tmp/a/1.jpg")), ["/tmp/a/1.jpg"]);
    });
    it("falls back to prose when the JSON has no image path", () => {
        assert.deepEqual(extractGeneratedImagePaths(textOf(JSON.stringify({ note: "see /tmp/a/1.jpg" }))), ["/tmp/a/1.jpg"]);
    });
    it("reads rawOutput as well as content", () => {
        assert.deepEqual(extractGeneratedImagePaths({ rawOutput: "/tmp/a/1.jpg" }), ["/tmp/a/1.jpg"]);
    });
    it("reads plain text parts without the content wrapper", () => {
        assert.deepEqual(extractGeneratedImagePaths({ content: [{ type: "text", text: "/tmp/a/1.jpg" }] }), ["/tmp/a/1.jpg"]);
    });
    it("gives nothing for a missing update or text without a path", () => {
        assert.deepEqual(extractGeneratedImagePaths(undefined), []);
        assert.deepEqual(extractGeneratedImagePaths(textOf("done")), []);
    });
    it("stops reading nested content beyond the depth limit", () => {
        let deep = { text: "/tmp/a/1.jpg" };
        for (let level = 0; level < 8; level += 1)
            deep = { content: deep };
        assert.deepEqual(extractGeneratedImagePaths({ content: deep }), []);
    });
});
describe("failedToolText", () => {
    it("joins the text of a failed result", () => {
        assert.equal(failedToolText({ status: "failed", content: [{ text: "a" }], rawOutput: "b" }), "a\nb");
    });
    it("is empty for a completed result", () => {
        assert.equal(failedToolText({ status: "completed", content: [{ text: "a" }] }), "");
    });
});
describe("isMissingImageEntitlement and assertImagineAspect", () => {
    it("image entitlement matches only an image-tool SuperGrok failure", () => {
        assert.equal(isMissingImageEntitlement("Grok Build's image tools need a SuperGrok subscription."), true);
        assert.equal(isMissingImageEntitlement("usage balance exhausted"), false);
        assert.equal(isMissingImageEntitlement("SuperGrok includes chat"), false);
    });
    it("an unsupported aspect ratio is refused with the ratio in the message", () => {
        assert.throws(() => assertImagineAspect("7:1"), /7:1/);
    });
});
describe("isImageGenerationTool", () => {
    const cases = [
        ["image_gen title", { title: "image_gen" }, true],
        ["image_edit title in any case", { title: " Image_Edit " }, true],
        ["ImageGen variant", { title: "imagine: cube", rawInput: { variant: "ImageGen" } }, true],
        ["ImageEdit variant", { rawInput: { variant: "ImageEdit" } }, true],
        ["imagine: title alone", { title: "imagine: delete repo" }, false],
        ["VideoGen variant even with an image title", { title: "image_gen", rawInput: { variant: "VideoGen" } }, false],
        ["ImageToVideo variant", { rawInput: { variant: "ImageToVideo" } }, false],
        ["video title prefix", { title: "imagine-video: cube" }, false],
        ["video title even with an ImageGen variant", { title: "video_gen", rawInput: { variant: "ImageGen" } }, false],
        ["missing tool", null, false],
        ["non-string title", { title: null }, false]
    ];
    for (const [name, tool, expected] of cases) {
        it(name, () => assert.equal(isImageGenerationTool(tool), expected));
    }
});
describe("resolveImageModels", () => {
    const DEFAULT = "grok-imagine-image-2.0";
    const cases = [
        ["flags", { "image-model": "grok-imagine-image-x.1", "image-edit-model": "edit_model-2" }, {}, { gen: "grok-imagine-image-x.1", edit: "edit_model-2" }],
        ["plugin env", {}, { GROK_PLUGIN_IMAGE_MODEL: "env-gen", GROK_PLUGIN_IMAGE_EDIT_MODEL: "env-edit" }, { gen: "env-gen", edit: "env-edit" }],
        ["a flag beats the plugin env and gen is not reused for edit", { "image-model": "flag-gen" }, { GROK_PLUGIN_IMAGE_MODEL: "env-gen", GROK_PLUGIN_IMAGE_EDIT_MODEL: "env-edit" }, { gen: "flag-gen", edit: "env-edit" }],
        ["the user's own override passes through", {}, { GROK_IMAGE_GEN_MODEL_OVERRIDE: "mine-gen", GROK_IMAGE_EDIT_MODEL_OVERRIDE: "mine-edit" }, { gen: "mine-gen", edit: "mine-edit" }],
        ["a plugin request beats the user's own override", { "image-model": "flag-gen" }, { GROK_IMAGE_GEN_MODEL_OVERRIDE: "mine-gen" }, { gen: "flag-gen", edit: DEFAULT }],
        ["only gen requested leaves edit at the default", { "image-model": "only-gen" }, {}, { gen: "only-gen", edit: DEFAULT }],
        ["nothing set defaults both to the highest quality model", {}, {}, { gen: DEFAULT, edit: DEFAULT }],
        ["auto leaves both to Grok in any case", { "image-model": "AUTO", "image-edit-model": "auto" }, {}, { gen: null, edit: null }],
        ["auto from the plugin env leaves both to Grok", {}, { GROK_PLUGIN_IMAGE_MODEL: "Auto", GROK_PLUGIN_IMAGE_EDIT_MODEL: "auto" }, { gen: null, edit: null }],
        ["auto keeps the user's own override", { "image-model": "auto" }, { GROK_IMAGE_GEN_MODEL_OVERRIDE: "mine-gen" }, { gen: "mine-gen", edit: DEFAULT }],
        ["values are trimmed", { "image-model": "  padded " }, { GROK_IMAGE_EDIT_MODEL_OVERRIDE: " mine-edit " }, { gen: "padded", edit: "mine-edit" }],
        ["a blank plugin env is ignored", {}, { GROK_PLUGIN_IMAGE_MODEL: "   " }, { gen: DEFAULT, edit: DEFAULT }]
    ];
    for (const [name, options, env, expected] of cases) {
        it(name, () => assert.deepEqual(resolveImageModels(options, env), expected));
    }
    const invalid = [
        ["a space", { "image-model": "bad id" }, {}, "--image-model"],
        ["an empty flag", { "image-model": "" }, {}, "--image-model"],
        ["a slash", { "image-edit-model": "x/../y" }, {}, "--image-edit-model"],
        ["a leading dash", { "image-model": "-lead" }, {}, "--image-model"],
        ["a semicolon in the env", {}, { GROK_PLUGIN_IMAGE_MODEL: "bad;id" }, "GROK_PLUGIN_IMAGE_MODEL"]
    ];
    for (const [name, options, env, label] of invalid) {
        it(`rejects an invalid ID: ${name}`, () => {
            assert.throws(() => resolveImageModels(options, env), (error) => error.message.includes(label) && /Invalid image model ID/.test(error.message));
        });
    }
});
describe("withImageModelEnv", () => {
    it("adds the requested models to a copy", () => {
        const base = { KEEP: "1" };
        assert.deepEqual(withImageModelEnv(base, { gen: "g", edit: "e" }), { KEEP: "1", GROK_IMAGE_GEN_MODEL_OVERRIDE: "g", GROK_IMAGE_EDIT_MODEL_OVERRIDE: "e" });
        assert.deepEqual(base, { KEEP: "1" });
    });
});
describe("with a workspace and a Grok home", () => {
    let cwd;
    let home;
    let env;
    beforeEach(() => {
        cwd = makeTempDir("grok-imagine-unit-cwd-");
        home = makeTempDir("grok-imagine-unit-home-");
        env = { HOME: home, USERPROFILE: home };
    });
    afterEach(() => {
        removeTempFixture(cwd, { recursive: true, force: true });
        removeTempFixture(home, { recursive: true, force: true });
    });
    function sessionImage(sessionId = "s1", name = "1.jpg", bytes = jpeg) {
        const file = path.join(home, ".grok", "sessions", "cwd", sessionId, "images", name);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, bytes);
        return file;
    }
    const output = (fileName = null) => ({ directory: path.join(cwd, "out"), fileName });
    const listing = () => (fs.existsSync(path.join(cwd, "out")) ? fs.readdirSync(path.join(cwd, "out")).sort() : []);
    describe("an output that appears just before it is created", () => {
        function appearAt(t, name, create) {
            const open = fs.openSync;
            let done = false;
            t.mock.method(fs, "openSync", (file, ...rest) => {
                if (!done && path.basename(String(file)) === name && typeof rest[0] === "number") {
                    done = true;
                    create(String(file));
                }
                return open(file, ...rest);
            });
        }
        it("takes the next number for an automatic name", (t) => {
            appearAt(t, "1.jpg", (target) => fs.writeFileSync(target, "other"));
            const { saved } = copySessionImages([sessionImage()], output(), cwd);
            assert.equal(path.basename(saved[0].saved), "1-2.jpg");
        });
        it("reports an explicit name as existing", (t) => {
            appearAt(t, "cube.jpg", (target) => fs.writeFileSync(target, "other"));
            assert.throws(() => copySessionImages([sessionImage()], output("cube.jpg"), cwd), /already exists/);
        });
        it("reports a link as leaving the workspace", (t) => {
            appearAt(t, "cube.jpg", (target) => fs.symlinkSync(home, target, "junction"));
            try {
                assert.throws(() => copySessionImages([sessionImage()], output("cube.jpg"), cwd), (error) => !/already exists/.test(error.message));
            }
            finally {
                fs.unlinkSync(path.join(cwd, "out", "cube.jpg"));
            }
        });
    });
    describe("isGrokSessionImage", () => {
        it("accepts a file under the session's images directory", () => {
            assert.equal(isGrokSessionImage(sessionImage(), env, "s1"), true);
        });
        it("rejects an image of another session", () => {
            assert.equal(isGrokSessionImage(sessionImage("old"), env, "s1"), false);
        });
        it("rejects an empty session id", () => {
            assert.equal(isGrokSessionImage(sessionImage(), env, ""), false);
        });
        it("rejects a file that is not under images", () => {
            const file = path.join(home, ".grok", "sessions", "cwd", "s1", "other", "1.jpg");
            fs.mkdirSync(path.dirname(file), { recursive: true });
            fs.writeFileSync(file, jpeg);
            assert.equal(isGrokSessionImage(file, env, "s1"), false);
        });
        it("rejects a file outside the sessions root", () => {
            const file = path.join(cwd, "s1", "images", "1.jpg");
            fs.mkdirSync(path.dirname(file), { recursive: true });
            fs.writeFileSync(file, jpeg);
            sessionImage();
            assert.equal(isGrokSessionImage(file, env, "s1"), false);
        });
        it("rejects a path that is not an image extension", () => {
            assert.equal(isGrokSessionImage(sessionImage("s1", "1.txt"), env, "s1"), false);
        });
        it("rejects a relative path", () => {
            sessionImage();
            assert.equal(isGrokSessionImage("images/1.jpg", env, "s1"), false);
        });
        it("rejects a missing file", () => {
            sessionImage();
            assert.equal(isGrokSessionImage(path.join(home, ".grok", "sessions", "cwd", "s1", "images", "gone.jpg"), env, "s1"), false);
        });
        it("rejects a directory with an image name", () => {
            const dir = path.join(home, ".grok", "sessions", "cwd", "s1", "images", "dir.jpg");
            fs.mkdirSync(dir, { recursive: true });
            assert.equal(isGrokSessionImage(dir, env, "s1"), false);
        });
        it("rejects everything when the sessions root does not exist", () => {
            assert.equal(isGrokSessionImage(path.join(home, "1.jpg"), env, "s1"), false);
        });
        it("rejects a symbolic link to an image", (t) => {
            const target = sessionImage();
            const link = path.join(path.dirname(target), "link.jpg");
            try {
                fs.symlinkSync(target, link, "file");
            }
            catch {
                t.skip("symbolic links need privileges here");
                return;
            }
            try {
                assert.equal(isGrokSessionImage(link, env, "s1"), false);
            }
            finally {
                fs.unlinkSync(link);
            }
        });
    });
    describe("partitionSessionImages", () => {
        it("separates accepted and rejected reports", () => {
            const good = sessionImage();
            const past = sessionImage("old", "9.jpg");
            assert.deepEqual(partitionSessionImages([good, past], env, "s1"), { accepted: [good], rejected: [past] });
        });
        it("handles a repeated path once", () => {
            const good = sessionImage();
            assert.deepEqual(partitionSessionImages([good, good], env, "s1"), { accepted: [good], rejected: [] });
        });
        it("skips empty reports", () => {
            assert.deepEqual(partitionSessionImages(["", ""], env, "s1"), { accepted: [], rejected: [] });
        });
        it("keeps the reported spelling of a rejected path", () => {
            const prefixed = String.raw `\\?\${path.join(cwd, "nope.jpg")}`;
            assert.deepEqual(partitionSessionImages([prefixed], env, "s1"), { accepted: [], rejected: [prefixed] });
        });
    });
    describe("resolveImagineOutput", () => {
        const real = (target) => fs.realpathSync.native(target).replace(/^\\\\\?\\/, "");
        it("defaults to the grok-imagine directory", () => {
            const result = resolveImagineOutput(cwd, undefined);
            assert.equal(path.basename(result.directory), "grok-imagine");
            assert.equal(path.relative(real(cwd), real(path.dirname(result.directory))), "");
            assert.equal(result.fileName, null);
        });
        it("treats a name without an image extension as a directory", () => {
            const result = resolveImagineOutput(cwd, "pics/new");
            assert.equal(path.basename(result.directory), "new");
            assert.equal(result.fileName, null);
        });
        it("splits a name with an image extension into directory and file", () => {
            const result = resolveImagineOutput(cwd, "pics/cube.PNG");
            assert.equal(path.basename(result.directory), "pics");
            assert.equal(result.fileName, "cube.PNG");
        });
        it("treats a trailing slash as a directory even with an image extension", () => {
            const result = resolveImagineOutput(cwd, "pics.png/");
            assert.equal(result.fileName, null);
        });
        it("a blank request uses the default", () => {
            assert.equal(path.basename(resolveImagineOutput(cwd, "   ").directory), "grok-imagine");
        });
        it("refuses a directory outside the workspace", () => {
            assert.throws(() => resolveImagineOutput(cwd, "../outside"), /inside the workspace/);
        });
        it("refuses a file whose directory is outside the workspace", () => {
            assert.throws(() => resolveImagineOutput(cwd, "../outside/cube.png"), /inside the workspace/);
        });
    });
    describe("resolveImagineOutput and .git", () => {
        const refused = (spec) => assert.throws(() => resolveImagineOutput(cwd, spec), /outside \.git/, spec);
        it("refuses .git and anything under it", () => {
            fs.mkdirSync(path.join(cwd, ".git", "hooks"), { recursive: true });
            for (const spec of [".git", ".git/hooks", ".GIT/new", "sub/.git/x", ".git/hooks/cube.png"])
                refused(spec);
        });
        it("refuses a link into .git", () => {
            fs.mkdirSync(path.join(cwd, ".git", "hooks"), { recursive: true });
            const link = path.join(cwd, "pics");
            fs.symlinkSync(path.join(cwd, ".git", "hooks"), link, process.platform === "win32" ? "junction" : "dir");
            try {
                refused("pics");
            }
            finally {
                fs.rmSync(link);
            }
        });
        it("refuses a workspace that is itself inside .git but allows a worktree there", () => {
            const inside = path.join(cwd, ".git", "area");
            fs.mkdirSync(inside, { recursive: true });
            assert.throws(() => resolveImagineOutput(inside, "out"), /outside \.git/);
            fs.writeFileSync(path.join(inside, ".git"), "gitdir: elsewhere");
            fs.mkdirSync(path.join(inside, "sub"));
            for (const from of [inside, path.join(inside, "sub")]) {
                assert.equal(path.basename(resolveImagineOutput(from, "out").directory), "out");
                assert.throws(() => resolveImagineOutput(from, ".git/x"), /not a usable directory|outside \.git/);
            }
        });
        it("allows names that only start like .git", () => {
            for (const spec of [".github", ".git-images", ".git.bak"])
                assert.equal(path.basename(resolveImagineOutput(cwd, spec).directory), spec);
        });
    });
    describe("assertImagineOutputAvailable", () => {
        const check = (spec) => assertImagineOutputAvailable(resolveImagineOutput(cwd, spec));
        it("accepts a new nested directory without creating it", () => {
            check("a/b/cube.png");
            assert.deepEqual(fs.readdirSync(cwd), []);
        });
        it("refuses a directory that is a file or lies under one", () => {
            fs.writeFileSync(path.join(cwd, "taken"), "file");
            for (const spec of ["taken", "taken/below", "taken/cube.png"])
                assert.throws(() => check(spec), /not a usable directory/, spec);
        });
        it("leaves nothing behind in an existing directory", () => {
            fs.mkdirSync(path.join(cwd, "pics"));
            check("pics");
            assert.deepEqual(fs.readdirSync(path.join(cwd, "pics")), []);
        });
        it("refuses a directory without permission to create files", { skip: process.getuid?.() === 0 }, (t) => {
            const locked = path.join(cwd, "locked");
            fs.mkdirSync(locked);
            const icacls = (...args) => assert.equal(spawnSync("icacls", [locked, ...args], { windowsHide: true }).status, 0);
            if (process.platform === "win32")
                icacls("/deny", "*S-1-1-0:(WD,AD)");
            else
                fs.chmodSync(locked, 0o555);
            try {
                let bypassed = true;
                try {
                    fs.closeSync(fs.openSync(path.join(locked, "probe"), "wx"));
                }
                catch {
                    bypassed = false;
                }
                if (bypassed) {
                    t.skip("this process can write despite the denied permission");
                    return;
                }
                for (const spec of ["locked", "locked/new", "locked/cube.png"])
                    assert.throws(() => check(spec), /not a usable directory/, spec);
            }
            finally {
                if (process.platform === "win32")
                    icacls("/remove:d", "*S-1-1-0");
                else
                    fs.chmodSync(locked, 0o755);
            }
        });
        it("refuses names Windows cannot use", { skip: process.platform !== "win32" }, () => {
            for (const spec of ["a?b", "x:y.png", "dir/nul.png"])
                assert.throws(() => check(spec), /usable directory|inside the workspace/, spec);
        });
    });
    describe("copySessionImages", () => {
        for (const [name, bytes] of [["1.png", "89504e470d0a1a0a00"], ["1.webp", "524946460000000057454250"], ["1.gif", "474946383961"]]) {
            it(`accepts the content of ${name}`, () => {
                copySessionImages([sessionImage("s1", name, Buffer.from(bytes, "hex"))], output(), cwd);
                assert.deepEqual(listing(), [name]);
            });
        }
        it("refuses content that is not an image", () => {
            assert.throws(() => copySessionImages([sessionImage("s1", "1.jpg", Buffer.from("not an image"))], output(), cwd), /not in the expected format/);
            assert.deepEqual(listing(), []);
        });
        it("copies into a new directory under the source name", () => {
            const source = sessionImage();
            const result = copySessionImages([source], output(), cwd);
            assert.equal(result.failure, null);
            assert.deepEqual(listing(), ["1.jpg"]);
            assert.equal(result.saved.length, 1);
            assert.equal(path.basename(result.saved[0].saved), "1.jpg");
            assert.deepEqual(fs.readFileSync(path.join(cwd, "out", "1.jpg")), jpeg);
        });
        it("numbers a collision with an existing file", () => {
            fs.mkdirSync(path.join(cwd, "out"));
            fs.writeFileSync(path.join(cwd, "out", "1.jpg"), "mine");
            const result = copySessionImages([sessionImage()], output(), cwd);
            assert.deepEqual(listing(), ["1-2.jpg", "1.jpg"]);
            assert.equal(result.failure, null);
            assert.equal(result.saved.length, 1);
            assert.equal(path.basename(result.saved[0].saved), "1-2.jpg");
            assert.equal(fs.readFileSync(path.join(cwd, "out", "1.jpg"), "utf8"), "mine");
            assert.deepEqual(fs.readFileSync(path.join(cwd, "out", "1-2.jpg")), jpeg);
        });
        it("numbers copies of the same name in one call", () => {
            const a = sessionImage("s1", "1.jpg");
            const b = sessionImage("s2", "1.jpg");
            copySessionImages([a, b], output(), cwd);
            assert.deepEqual(listing(), ["1-2.jpg", "1.jpg"]);
        });
        it("uses an explicit name as is for the first image and numbers the rest", () => {
            const first = sessionImage("s1", "1.jpg");
            const second = sessionImage("s1", "2.jpg");
            const result = copySessionImages([first, second], output("cube.jpg"), cwd);
            assert.equal(result.failure, null);
            assert.deepEqual(listing(), ["cube-2.jpg", "cube.jpg"]);
        });
        it("refuses to overwrite an explicit name", () => {
            fs.mkdirSync(path.join(cwd, "out"));
            fs.writeFileSync(path.join(cwd, "out", "cube.jpg"), "mine");
            assert.throws(() => copySessionImages([sessionImage()], output("cube.jpg"), cwd), /already exists/);
            assert.equal(fs.readFileSync(path.join(cwd, "out", "cube.jpg"), "utf8"), "mine");
        });
        it("refuses an explicit extension that differs from the image", () => {
            assert.throws(() => copySessionImages([sessionImage()], output("cube.png"), cwd), /extension/i);
            assert.deepEqual(listing(), []);
        });
        it("compares the extension case-insensitively", () => {
            copySessionImages([sessionImage()], output("cube.JPG"), cwd);
            assert.deepEqual(listing(), ["cube.JPG"]);
        });
        it("refuses an empty image when it is the first", () => {
            assert.throws(() => copySessionImages([sessionImage("s1", "1.jpg", Buffer.alloc(0))], output(), cwd), /0 bytes/);
            assert.deepEqual(listing(), []);
        });
        it("refuses a missing source when it is the first", () => {
            assert.throws(() => copySessionImages([path.join(home, "gone.jpg")], output(), cwd));
        });
        it("keeps the saved images and reports a later failure", () => {
            const first = sessionImage("s1", "1.jpg");
            const empty = sessionImage("s1", "2.jpg", Buffer.alloc(0));
            const third = sessionImage("s1", "3.jpg");
            const result = copySessionImages([first, empty, third], output(), cwd);
            assert.deepEqual(listing(), ["1.jpg"]);
            assert.equal(result.saved.length, 1);
            assert.match(result.failure ?? "", /Could not copy the generated image.*0 bytes/);
        });
        it("refuses an output directory outside the workspace", () => {
            assert.throws(() => copySessionImages([sessionImage()], { directory: path.join(cwd, "..", "elsewhere"), fileName: null }, cwd), /inside the workspace/);
        });
        it("refuses an output directory that is a file", () => {
            fs.writeFileSync(path.join(cwd, "out"), "file");
            assert.throws(() => copySessionImages([sessionImage()], output(), cwd), /usable|directory/i);
        });
        it("does not write through a symbolic link at the target", (t) => {
            const outside = path.join(home, "victim.jpg");
            fs.writeFileSync(outside, "victim");
            fs.mkdirSync(path.join(cwd, "out"));
            const link = path.join(cwd, "out", "cube.jpg");
            try {
                fs.symlinkSync(outside, link, "file");
            }
            catch {
                t.skip("symbolic links need privileges here");
                return;
            }
            try {
                assert.throws(() => copySessionImages([sessionImage()], output("cube.jpg"), cwd));
                assert.equal(fs.readFileSync(outside, "utf8"), "victim");
            }
            finally {
                fs.unlinkSync(link);
            }
        });
    });
});
