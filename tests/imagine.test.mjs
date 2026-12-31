import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { installFakeGrok } from "./fake-grok-fixture.mjs";
import { makeTempDir, removeTempFixture } from "./helpers.mjs";
import { copySessionImages } from "../plugins/grok/scripts/lib/imagine.mjs";
process.env.GROK_PLUGIN_LANGUAGE = "en";
const cli = fileURLToPath(new URL("../plugins/grok/scripts/grok-companion.mjs", import.meta.url));
const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
function sessionImage(home, sessionId = "fake-session-1", name = "1.jpg", bytes = jpeg) {
    const file = path.join(home, ".grok", "sessions", "cwd", sessionId, "images", name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, bytes);
    return file;
}
function imageUpdates(file, text) {
    return [
        { sessionUpdate: "tool_call", toolCallId: "call-img", title: "image_gen", rawInput: { prompt: "red cube", aspect_ratio: "1:1" } },
        { sessionUpdate: "tool_call_update", toolCallId: "call-img", title: "imagine: red cube", status: "in_progress", rawInput: { variant: "ImageGen", prompt: "red cube", aspect_ratio: "1:1" } },
        { sessionUpdate: "tool_call_update", toolCallId: "call-img", status: "completed", content: [{ type: "content", content: { type: "text", text: text ?? JSON.stringify({ path: file, filename: path.basename(file), session_folder: "images" }) } }] }
    ];
}
/**
 * ディレクトリのリンク。Windows は先例（runtime.test.mts、shell-allowlist.test.mts）どおり、
 * 権限が要らず同じ意味を保てる junction を使う。
 */
function linkDirectory(target, link) {
    fs.symlinkSync(target, link, process.platform === "win32" ? "junction" : "dir");
}
function unlinkLink(link) {
    try {
        fs.unlinkSync(link);
    }
    catch {
        fs.rmdirSync(link);
    }
}
function imagine(args, env, cwd) {
    return spawnSync(process.execPath, [cli, ...args], { cwd, env, encoding: "utf8", timeout: 15000 });
}
test("imagine does not start Grok when API billing was not accepted", () => {
    const fake = installFakeGrok({ replies: [{ text: "should not run" }] });
    const cwd = makeTempDir("grok-imagine-cwd-");
    try {
        const refused = imagine(["imagine", "a red cube"], fake.env, cwd);
        assert.equal(refused.status, 1, refused.stderr);
        assert.match(refused.stderr, /grok-imagine-image-2\.0/);
        assert.match(refused.stderr, /--allow-api-billing/);
        assert.equal(fake.readState(), null);
        const json = imagine(["imagine", "--json", "a red cube"], fake.env, cwd);
        assert.equal(json.status, 1);
        assert.equal(JSON.parse(json.stdout).error.classification, "api-billing-required");
        assert.equal(fake.readState(), null);
    }
    finally {
        removeTempFixture(cwd, { recursive: true, force: true });
        removeTempFixture(fake.binDir, { recursive: true, force: true });
    }
});
test("imagine rejects repository writes, a bad aspect, and an output path outside the workspace before starting Grok", () => {
    const fake = installFakeGrok({ replies: [{ text: "should not run" }] });
    const cwd = makeTempDir("grok-imagine-cwd-");
    try {
        for (const args of [
            ["imagine", "--write", "a red cube"],
            ["imagine", "--aspect", "7:1", "a red cube"],
            ["imagine", "--output", "../outside.png", "a red cube"]
        ]) {
            const result = imagine(args, fake.env, cwd);
            assert.equal(result.status, 1, result.stderr);
            assert.equal(fake.readState(), null);
        }
        assert.match(imagine(["imagine", "--write", "a red cube"], fake.env, cwd).stderr, /does not edit the repository/);
    }
    finally {
        removeTempFixture(cwd, { recursive: true, force: true });
        removeTempFixture(fake.binDir, { recursive: true, force: true });
    }
});
// 失敗条件: 参照画像が Grok に伝わらない、または使えない指定で利用枠を使う。
test("imagine passes reference images as absolute paths and rejects unusable ones before starting Grok", () => {
    const home = makeTempDir("grok-imagine-home-");
    const fake = installFakeGrok({ replies: [{ updates: imageUpdates(sessionImage(home)), text: "saved" }] });
    const cwd = makeTempDir("grok-imagine-cwd-");
    const outside = path.join(home, "outside photo.jpg");
    fs.writeFileSync(outside, jpeg);
    fs.writeFileSync(path.join(cwd, "in.png"), Buffer.from("89504e470d0a1a0a", "hex"));
    fs.writeFileSync(path.join(cwd, "fake.png"), "not an image");
    const env = { ...fake.env, HOME: home, USERPROFILE: home };
    delete env.XAI_API_KEY;
    try {
        for (const [name, message] of [["missing.png", /could not be read: .*missing\.png/], ["fake.png", /must be a PNG, JPEG, or WebP file/], [".", /must be a PNG, JPEG, or WebP file/]]) {
            const refused = imagine(["imagine", "--image", name, "blue"], env, cwd);
            assert.equal(refused.status, 1);
            assert.match(refused.stderr, message);
        }
        assert.equal(fake.readState(), null);
        const result = imagine(["imagine", "--image", "in.png", "--image", outside, "--", "make it blue"], env, cwd);
        assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
        const [prompt] = fake.readState().prompts;
        assert.ok(prompt.includes(`- ${JSON.stringify(path.join(cwd, "in.png"))}\n- ${JSON.stringify(outside)}\n`), prompt);
        assert.match(prompt, /Use `image_edit` \(variant ImageEdit\), not `image_gen`/);
        assert.deepEqual(fs.readFileSync(outside), jpeg);
    }
    finally {
        for (const directory of [cwd, home, fake.binDir])
            removeTempFixture(directory, { recursive: true, force: true });
    }
});
// 失敗条件: 保存が必ず失敗する指定なのに Grok を起動して利用枠を使う。
test("imagine does not start Grok when the output file already exists", () => {
    const fake = installFakeGrok({ replies: [{ text: "should not run" }] });
    const cwd = makeTempDir("grok-imagine-cwd-");
    const existing = path.join(cwd, "image.jpg");
    fs.writeFileSync(existing, "mine");
    const env = { ...fake.env };
    delete env.XAI_API_KEY;
    try {
        const result = imagine(["imagine", "--output", "image.jpg", "cube"], env, cwd);
        assert.equal(result.status, 1, result.stderr);
        assert.match(result.stderr, /already exists/);
        assert.equal(fake.readState(), null);
        assert.equal(fs.readFileSync(existing, "utf8"), "mine");
    }
    finally {
        removeTempFixture(cwd, { recursive: true, force: true });
        removeTempFixture(fake.binDir, { recursive: true, force: true });
    }
});
test("imagine does not start Grok when the output directory cannot be used", () => {
    const fake = installFakeGrok({ replies: [{ text: "should not run" }] });
    const cwd = makeTempDir("grok-imagine-cwd-");
    fs.writeFileSync(path.join(cwd, "grok-imagine"), "file");
    const env = { ...fake.env };
    delete env.XAI_API_KEY;
    try {
        for (const [args, message] of [[[], /not a usable directory/], [["--output", ".git/hooks"], /outside \.git/]]) {
            const result = imagine(["imagine", ...args, "cube"], env, cwd);
            assert.equal(result.status, 1, result.stdout);
            assert.match(result.stderr, message);
            assert.equal(fake.readState(), null);
        }
    }
    finally {
        for (const directory of [cwd, fake.binDir])
            removeTempFixture(directory, { recursive: true, force: true });
    }
});
test("imagine says where the generated file remains when it cannot be saved", () => {
    const home = makeTempDir("grok-imagine-home-");
    const source = sessionImage(home, "fake-session-1", "1.jpg", Buffer.from("not an image"));
    const fake = installFakeGrok({ replies: [{ updates: imageUpdates(source), text: "saved" }] });
    const cwd = makeTempDir("grok-imagine-cwd-");
    const env = { ...fake.env, HOME: home, USERPROFILE: home };
    delete env.XAI_API_KEY;
    try {
        const result = imagine(["imagine", "cube"], env, cwd);
        assert.equal(result.status, 1, result.stdout);
        assert.ok(result.stderr.includes(`remains at ${source}`), result.stderr);
    }
    finally {
        for (const directory of [cwd, home, fake.binDir])
            removeTempFixture(directory, { recursive: true, force: true });
    }
});
test("API key opt-in copies the session image and leaves the repository file untouched", () => {
    const home = makeTempDir("grok-imagine-home-");
    const source = sessionImage(home);
    const fake = installFakeGrok({ replies: [{
                requestPermissionFor: { title: "image_gen", kind: "other", rawInput: { prompt: "赤い立方体", aspect_ratio: "16:9" } },
                updates: imageUpdates(source),
                text: "saved"
            }] });
    const cwd = makeTempDir("grok-imagine-cwd-");
    fs.writeFileSync(path.join(cwd, "keep.txt"), "keep");
    const env = { ...fake.env, HOME: home, USERPROFILE: home };
    try {
        const result = imagine(["imagine", "--json", "--allow-api-billing", "--aspect", "16:9", "--", "赤い立方体"], env, cwd);
        assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
        const payload = JSON.parse(result.stdout);
        assert.equal(payload.status, "completed");
        assert.equal(payload.billing.method, "api-key");
        assert.match(payload.billing.notice, /\$0\.04\/img/);
        assert.equal(payload.images.length, 1);
        assert.equal(fs.readFileSync(payload.images[0].saved).toString("hex"), jpeg.toString("hex"));
        assert.equal(path.basename(payload.images[0].saved), "1.jpg");
        assert.equal(fs.readFileSync(path.join(cwd, "keep.txt"), "utf8"), "keep");
        assert.match(fake.readState().prompts[0], /赤い立方体/);
        assert.match(fake.readState().prompts[0], /aspect_ratio to "16:9"/);
        assert.match(fake.readState().prompts[0], /Do not create, edit, delete, or rename anything in the repository/);
    }
    finally {
        removeTempFixture(cwd, { recursive: true, force: true });
        removeTempFixture(home, { recursive: true, force: true });
        removeTempFixture(fake.binDir, { recursive: true, force: true });
    }
});
test("subscription sign-in copies a prose-reported session image without API opt-in", () => {
    const home = makeTempDir("grok-imagine-home-");
    const source = sessionImage(home);
    const fake = installFakeGrok({ replies: [{
                requestPermissionFor: { title: "image_gen", kind: "other", rawInput: { prompt: "cube" } },
                updates: imageUpdates(source, `Image generated and saved to ${source}.`),
                text: source
            }] });
    const cwd = makeTempDir("grok-imagine-cwd-");
    const env = { ...fake.env, HOME: home, USERPROFILE: home };
    delete env.XAI_API_KEY;
    try {
        const result = imagine(["imagine", "a small red cube"], env, cwd);
        assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
        assert.match(result.stdout, /weekly usage pool/);
        assert.match(result.stdout, /Saved: /);
        assert.equal(fs.readFileSync(path.join(cwd, "grok-imagine", "1.jpg")).toString("hex"), jpeg.toString("hex"));
        assert.doesNotMatch(result.stdout, /--allow-api-billing/);
    }
    finally {
        removeTempFixture(cwd, { recursive: true, force: true });
        removeTempFixture(home, { recursive: true, force: true });
        removeTempFixture(fake.binDir, { recursive: true, force: true });
    }
});
test("a mixed tool result copies the session image and ignores the outside path", () => {
    const home = makeTempDir("grok-imagine-home-");
    const source = sessionImage(home);
    const past = sessionImage(home, "fake-session-old", "old.jpg", Buffer.from("old-session"));
    const cwd = makeTempDir("grok-imagine-cwd-");
    const input = path.join(cwd, "input.jpg");
    fs.writeFileSync(input, "input-bytes");
    const fake = installFakeGrok({ replies: [{
                requestPermissionFor: { title: "image_edit", kind: "other", rawInput: { prompt: "edit", image: input } },
                updates: imageUpdates(source, JSON.stringify({ input: { path: input }, output: { path: source, filename: "1.jpg", session_folder: "images" }, previous: { path: past } })),
                text: "edited"
            }] });
    const env = { ...fake.env, HOME: home, USERPROFILE: home };
    delete env.XAI_API_KEY;
    try {
        const result = imagine(["imagine", "--json", "edit the photo"], env, cwd);
        assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
        const payload = JSON.parse(result.stdout);
        assert.equal(payload.images.length, 1);
        assert.equal(fs.readFileSync(payload.images[0].saved).toString("hex"), jpeg.toString("hex"));
        assert.equal(fs.readFileSync(input, "utf8"), "input-bytes");
        assert.equal(fs.readFileSync(past, "utf8"), "old-session");
        assert.deepEqual(payload.ignoredPaths, [input, past]);
        assert.equal(payload.billing.method, "browser-login");
        assert.equal(payload.error?.classification, undefined);
    }
    finally {
        removeTempFixture(cwd, { recursive: true, force: true });
        removeTempFixture(home, { recursive: true, force: true });
        removeTempFixture(fake.binDir, { recursive: true, force: true });
    }
});
test("a reported path outside the session images directory is not copied", () => {
    const home = makeTempDir("grok-imagine-home-");
    const fake = installFakeGrok({});
    const cwd = makeTempDir("grok-imagine-cwd-");
    const planted = path.join(cwd, "secret.jpg");
    fs.writeFileSync(planted, "secret");
    fs.writeFileSync(fake.env.FAKE_GROK_SCENARIO, JSON.stringify({ replies: [{
                requestPermissionFor: { title: "image_gen", kind: "other", rawInput: { prompt: "cube" } },
                updates: imageUpdates(planted),
                text: "saved"
            }] }));
    const env = { ...fake.env, HOME: home, USERPROFILE: home };
    delete env.XAI_API_KEY;
    try {
        const result = imagine(["imagine", "--json", "cube"], env, cwd);
        assert.equal(result.status, 1, result.stdout);
        assert.equal(JSON.parse(result.stdout).error.classification, "untrusted-image-path");
        assert.equal(JSON.parse(result.stdout).images.length, 0);
        assert.equal(fs.readFileSync(planted, "utf8"), "secret");
        assert.equal(fs.existsSync(path.join(cwd, "grok-imagine")), false);
    }
    finally {
        removeTempFixture(cwd, { recursive: true, force: true });
        removeTempFixture(home, { recursive: true, force: true });
        removeTempFixture(fake.binDir, { recursive: true, force: true });
    }
});
test("a successful reply that mentions SuperGrok and image tools still saves the image", () => {
    const home = makeTempDir("grok-imagine-home-");
    const source = sessionImage(home);
    const fake = installFakeGrok({ replies: [{
                requestPermissionFor: { title: "image_gen", kind: "other", rawInput: { prompt: "cube" } },
                updates: imageUpdates(source),
                text: "The image tools finished. SuperGrok was only mentioned in this note."
            }] });
    const cwd = makeTempDir("grok-imagine-cwd-");
    const env = { ...fake.env, HOME: home, USERPROFILE: home };
    delete env.XAI_API_KEY;
    try {
        const result = imagine(["imagine", "--json", "a red cube"], env, cwd);
        assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
        const payload = JSON.parse(result.stdout);
        assert.equal(payload.status, "completed");
        assert.equal(payload.images.length, 1);
        assert.equal(fs.readFileSync(payload.images[0].saved).toString("hex"), jpeg.toString("hex"));
        assert.equal(payload.error, null);
        assert.match(payload.finalMessage, /image tools/);
        assert.match(payload.finalMessage, /SuperGrok/);
    }
    finally {
        removeTempFixture(cwd, { recursive: true, force: true });
        removeTempFixture(home, { recursive: true, force: true });
        removeTempFixture(fake.binDir, { recursive: true, force: true });
    }
});
test("missing image entitlement and non-image tools fail without writing the workspace", () => {
    const fake = installFakeGrok({ replies: [{
                updates: [{ sessionUpdate: "tool_call_update", toolCallId: "call-img", title: "image_gen", status: "failed",
                        content: [{ type: "text", text: "Grok Build's image tools need a SuperGrok subscription." }] }],
                text: "stopped"
            }] });
    const cwd = makeTempDir("grok-imagine-cwd-");
    fs.writeFileSync(path.join(cwd, "keep.txt"), "keep");
    const env = { ...fake.env };
    delete env.XAI_API_KEY;
    try {
        const missing = imagine(["imagine", "--json", "a cube"], env, cwd);
        assert.equal(missing.status, 1, missing.stdout);
        const payload = JSON.parse(missing.stdout);
        assert.equal(payload.error.classification, "image-entitlement-missing");
        assert.match(payload.error.guidance, /SuperGrok/);
        assert.equal(payload.images.length, 0);
        fs.writeFileSync(fake.env.FAKE_GROK_SCENARIO, JSON.stringify({ replies: [{
                    requestPermissionFor: { title: "video_gen", kind: "other", rawInput: { variant: "VideoGen" } },
                    onDenied: { text: "denied", stopReason: "cancelled" }
                }] }));
        const video = imagine(["imagine", "--json", "animate it"], env, cwd);
        assert.equal(video.status, 1, video.stdout);
        assert.match(JSON.parse(video.stdout).permissionDenials.join(" "), /imagine only allows the image generation tool/);
        fs.writeFileSync(fake.env.FAKE_GROK_SCENARIO, JSON.stringify({ replies: [{
                    requestPermissionFor: { title: "Write a file", kind: "edit", rawInput: { path: "keep.txt" } },
                    onDenied: { text: "denied", stopReason: "cancelled" }
                }] }));
        const edit = imagine(["imagine", "cube"], env, cwd);
        assert.equal(edit.status, 1, edit.stderr);
        assert.equal(fs.readFileSync(path.join(cwd, "keep.txt"), "utf8"), "keep");
        fs.writeFileSync(fake.env.FAKE_GROK_SCENARIO, JSON.stringify({ replies: [{
                    requestClientFileWrite: { path: "keep.txt", content: "changed" },
                    text: "wrote"
                }] }));
        const clientWrite = imagine(["imagine", "--json", "cube"], env, cwd);
        assert.equal(clientWrite.status, 1, clientWrite.stdout);
        assert.match(JSON.parse(clientWrite.stdout).permissionDenials.join(" "), /ACP file write request was denied/);
        assert.equal(fs.readFileSync(path.join(cwd, "keep.txt"), "utf8"), "keep");
    }
    finally {
        removeTempFixture(cwd, { recursive: true, force: true });
        removeTempFixture(fake.binDir, { recursive: true, force: true });
    }
});
test("imagine copies the image when the working directory is a symlink to the workspace", () => {
    const home = makeTempDir("grok-imagine-home-");
    const source = sessionImage(home);
    const fake = installFakeGrok({ replies: [{
                requestPermissionFor: { title: "image_gen", kind: "other", rawInput: { prompt: "cube" } },
                updates: imageUpdates(source),
                text: "saved"
            }] });
    const real = makeTempDir("grok-imagine-real-");
    const linkParent = makeTempDir("grok-imagine-link-");
    const cwd = path.join(linkParent, "cwd");
    linkDirectory(real, cwd);
    const env = { ...fake.env, HOME: home, USERPROFILE: home };
    delete env.XAI_API_KEY;
    try {
        const result = imagine(["imagine", "--json", "a red cube"], env, cwd);
        assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
        const saved = JSON.parse(result.stdout).images[0].saved;
        assert.equal(fs.readFileSync(saved).toString("hex"), jpeg.toString("hex"));
        const strip = (value) => value.startsWith("\\\\?\\") ? value.slice(4) : value;
        const relative = path.relative(strip(fs.realpathSync.native(real)), strip(fs.realpathSync.native(saved)));
        assert.equal(relative.startsWith("..") || path.isAbsolute(relative), false);
        assert.equal(fs.existsSync(path.join(real, "grok-imagine", "1.jpg")), true);
    }
    finally {
        unlinkLink(cwd);
        removeTempFixture(real, { recursive: true, force: true });
        removeTempFixture(linkParent, { recursive: true, force: true });
        removeTempFixture(home, { recursive: true, force: true });
        removeTempFixture(fake.binDir, { recursive: true, force: true });
    }
});
test("an explicit output extension that differs from the generated image is rejected", () => {
    const home = makeTempDir("grok-imagine-home-");
    const source = sessionImage(home);
    const fake = installFakeGrok({ replies: [{
                requestPermissionFor: { title: "image_gen", kind: "other", rawInput: { prompt: "cube" } },
                updates: imageUpdates(source),
                text: "saved"
            }] });
    const cwd = makeTempDir("grok-imagine-cwd-");
    const env = { ...fake.env, HOME: home, USERPROFILE: home };
    delete env.XAI_API_KEY;
    try {
        const result = imagine(["imagine", "--output", "out/image.png", "cube"], env, cwd);
        assert.equal(result.status, 1, result.stderr);
        assert.match(result.stderr, /\.png/);
        assert.match(result.stderr, /\.jpg/);
        assert.ok(result.stderr.includes(fs.realpathSync(source)), result.stderr);
        assert.equal(fs.existsSync(path.join(cwd, "out", "image.png")), false);
    }
    finally {
        removeTempFixture(cwd, { recursive: true, force: true });
        removeTempFixture(home, { recursive: true, force: true });
        removeTempFixture(fake.binDir, { recursive: true, force: true });
    }
});
test("a dangling output symlink is not followed", (t) => {
    const home = makeTempDir("grok-imagine-home-");
    const source = sessionImage(home);
    const fake = installFakeGrok({ replies: [{
                requestPermissionFor: { title: "image_gen", kind: "other", rawInput: { prompt: "cube" } },
                updates: imageUpdates(source),
                text: "saved"
            }] });
    const cwd = makeTempDir("grok-imagine-cwd-");
    const outside = makeTempDir("grok-imagine-outside-");
    const output = path.join(cwd, "grok-imagine");
    fs.mkdirSync(output);
    const dangling = path.join(output, "1.jpg");
    const env = { ...fake.env, HOME: home, USERPROFILE: home };
    delete env.XAI_API_KEY;
    let linked = false;
    try {
        try {
            // 切れたファイルリンクは junction で表せない。Windows の既定権限では作れないため、その場合だけ前提不足にする。
            fs.symlinkSync(path.join(outside, "planted.jpg"), dangling);
            linked = true;
        }
        catch (error) {
            if (error.code === "EPERM" || error.code === "EACCES") {
                t.skip("creating file symlinks requires elevated permissions on this platform");
                return;
            }
            throw error;
        }
        const result = imagine(["imagine", "--json", "cube"], env, cwd);
        assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
        const saved = JSON.parse(result.stdout).images[0].saved;
        assert.notEqual(path.resolve(saved), path.resolve(dangling));
        assert.equal(fs.existsSync(path.join(outside, "planted.jpg")), false);
        assert.equal(fs.lstatSync(dangling).isSymbolicLink(), true);
        assert.equal(fs.readFileSync(saved).toString("hex"), jpeg.toString("hex"));
    }
    finally {
        if (linked)
            fs.unlinkSync(dangling);
        removeTempFixture(cwd, { recursive: true, force: true });
        removeTempFixture(outside, { recursive: true, force: true });
        removeTempFixture(home, { recursive: true, force: true });
        removeTempFixture(fake.binDir, { recursive: true, force: true });
    }
});
test("an output directory that is a symlink out of the workspace is refused", () => {
    const fake = installFakeGrok({ replies: [{ text: "should not run" }] });
    const cwd = makeTempDir("grok-imagine-cwd-");
    const outside = makeTempDir("grok-imagine-outside-");
    const link = path.join(cwd, "grok-imagine");
    linkDirectory(outside, link);
    const env = { ...fake.env };
    delete env.XAI_API_KEY;
    try {
        const result = imagine(["imagine", "cube"], env, cwd);
        assert.equal(result.status, 1, result.stderr);
        assert.match(result.stderr, /inside the workspace/);
        assert.equal(fake.readState(), null);
        assert.equal(fs.readdirSync(outside).length, 0);
    }
    finally {
        unlinkLink(link);
        removeTempFixture(cwd, { recursive: true, force: true });
        removeTempFixture(outside, { recursive: true, force: true });
        removeTempFixture(fake.binDir, { recursive: true, force: true });
    }
});
// 失敗条件: 2 枚目以降のコピー失敗で、保存済みの 1 枚目が報告されず終了コード 1・JSON なしになること。
for (const mode of ["json", "text"]) {
    test(`imagine keeps the saved image and reports the failure when a later session image cannot be copied (${mode})`, () => {
        const home = makeTempDir("grok-imagine-home-");
        const first = sessionImage(home, "fake-session-1", "1.jpg");
        const second = sessionImage(home, "fake-session-1", "2.jpg", Buffer.alloc(0));
        const fake = installFakeGrok({ replies: [{
                    requestPermissionFor: { title: "image_gen", kind: "other", rawInput: { prompt: "cube" } },
                    updates: [
                        ...imageUpdates(first),
                        { sessionUpdate: "tool_call_update", toolCallId: "call-img", status: "completed", content: [{ type: "content", content: { type: "text", text: JSON.stringify({ path: second }) } }] }
                    ],
                    text: "saved"
                }] });
        const cwd = makeTempDir("grok-imagine-cwd-");
        const env = { ...fake.env, HOME: home, USERPROFILE: home };
        delete env.XAI_API_KEY;
        try {
            const result = imagine(["imagine", ...(mode === "json" ? ["--json"] : []), "cube"], env, cwd);
            assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
            assert.equal(fs.readFileSync(path.join(cwd, "grok-imagine", "1.jpg")).toString("hex"), jpeg.toString("hex"));
            assert.equal(fs.existsSync(path.join(cwd, "grok-imagine", "2.jpg")), false, "a failed copy must not leave an empty output");
            if (mode === "json") {
                const payload = JSON.parse(result.stdout);
                assert.equal(payload.status, "completed");
                assert.equal(payload.images.length, 1);
                assert.match(payload.error.message, /Could not copy the generated image/);
                assert.match(payload.error.guidance, /Saved 1 image/);
                assert.deepEqual(payload.unsavedPaths, [second]);
            }
            else {
                assert.match(result.stdout, /1\.jpg/);
                assert.match(result.stderr, /Saved 1 image\(s\), then stopped copying the rest/);
                assert.ok(result.stderr.includes(`remains at ${second}`), result.stderr);
            }
        }
        finally {
            removeTempFixture(cwd, { recursive: true, force: true });
            removeTempFixture(home, { recursive: true, force: true });
            removeTempFixture(fake.binDir, { recursive: true, force: true });
        }
    });
}
// 失敗条件: 元の読込みや出力の書込みに失敗したとき、自分が作った不完全な出力ファイルが残る。
// 実ファイルの読込み・書込み失敗は OS 依存で再現しにくいため、fs の該当呼出しだけを一時的に失敗させる。
for (const failing of ["readFileSync", "writeSync"]) {
    test(`copySessionImages leaves no output file when ${failing} fails`, () => {
        const home = makeTempDir("grok-imagine-home-");
        const cwd = makeTempDir("grok-imagine-cwd-");
        const source = sessionImage(home);
        const directory = path.join(cwd, "grok-imagine");
        const original = fs[failing];
        try {
            fs[failing] = (...args) => {
                if (failing === "readFileSync" && String(args[0]) !== fs.realpathSync(source))
                    return original(...args);
                if (failing === "writeSync" && args[1]?.length !== jpeg.length)
                    return original(...args);
                throw Object.assign(new Error(`injected ${failing} failure`), { code: "EIO" });
            };
            try {
                assert.throws(() => copySessionImages([source], { directory, fileName: null }, cwd), /injected/);
            }
            finally {
                fs[failing] = original;
            }
            assert.deepEqual(fs.existsSync(directory) ? fs.readdirSync(directory) : [], [], "no partial output may remain");
        }
        finally {
            fs[failing] = original;
            removeTempFixture(cwd, { recursive: true, force: true });
            removeTempFixture(home, { recursive: true, force: true });
        }
    });
}
// 失敗条件: writeSync が一部だけ書いて戻ると、欠けた画像が保存成功になる。
test("copySessionImages writes every byte when writeSync writes only part of them", () => {
    const home = makeTempDir("grok-imagine-home-");
    const cwd = makeTempDir("grok-imagine-cwd-");
    const source = sessionImage(home);
    const original = fs.writeSync;
    try {
        fs.writeSync = (...args) => args[1]?.length === jpeg.length
            ? original(args[0], args[1], args[2] ?? 0, 1)
            : original(...args);
        const result = copySessionImages([source], { directory: path.join(cwd, "grok-imagine"), fileName: null }, cwd);
        assert.equal(fs.readFileSync(result.saved[0].saved).toString("hex"), jpeg.toString("hex"));
    }
    finally {
        fs.writeSync = original;
        removeTempFixture(cwd, { recursive: true, force: true });
        removeTempFixture(home, { recursive: true, force: true });
    }
});
function imageModelEnv(base, extra = {}) {
    const env = { ...base, ...extra };
    delete env.XAI_API_KEY;
    for (const name of ["GROK_PLUGIN_IMAGE_MODEL", "GROK_PLUGIN_IMAGE_EDIT_MODEL", "GROK_IMAGE_GEN_MODEL_OVERRIDE", "GROK_IMAGE_EDIT_MODEL_OVERRIDE"]) {
        if (!(name in extra))
            delete env[name];
    }
    return env;
}
test("image model options reach the Grok process and are reported as requested", () => {
    const cwd = makeTempDir("grok-imagine-cwd-");
    const cases = [
        { name: "flags", args: ["--image-model", "grok-imagine-image-x.1", "--image-edit-model", "edit_model-2"], extra: {}, gen: "grok-imagine-image-x.1", edit: "edit_model-2" },
        // 優先順位の表は imagine-unit.test.mts の resolveImageModels。ここは CLI → Grok 環境変数 → 出力の配線だけを覆う。
        { name: "nothing set defaults both to the highest quality model", args: [], extra: {}, gen: "grok-imagine-image-2.0", edit: "grok-imagine-image-2.0" },
        { name: "auto leaves both to Grok", args: ["--image-model", "AUTO", "--image-edit-model", "auto"], extra: {}, gen: null, edit: null }
    ];
    try {
        for (const item of cases) {
            const fake = installFakeGrok({ replies: [{ text: "no image" }] });
            try {
                const result = imagine(["imagine", "--json", ...item.args, "--", "a red cube"], imageModelEnv(fake.env, item.extra), cwd);
                const payload = JSON.parse(result.stdout);
                assert.deepEqual(payload.requestedImageModel, { gen: item.gen, edit: item.edit }, item.name);
                assert.deepEqual(fake.readState().imageEnv, { gen: item.gen, edit: item.edit }, item.name);
            }
            finally {
                removeTempFixture(fake.binDir, { recursive: true, force: true });
            }
        }
    }
    finally {
        removeTempFixture(cwd, { recursive: true, force: true });
    }
});
test("an invalid image model ID fails before Grok starts", () => {
    const fake = installFakeGrok({ replies: [{ text: "should not run" }] });
    const cwd = makeTempDir("grok-imagine-cwd-");
    try {
        for (const [args, extra, label] of [
            // 無効な ID の表は imagine-unit.test.mts の resolveImageModels。ここは起動前に失敗する配線だけを覆う。
            [["--image-model", "bad id"], {}, "--image-model"],
            [[], { GROK_PLUGIN_IMAGE_MODEL: "bad;id" }, "GROK_PLUGIN_IMAGE_MODEL"]
        ]) {
            const result = imagine(["imagine", ...args, "a red cube"], imageModelEnv(fake.env, extra), cwd);
            assert.equal(result.status, 1, result.stdout);
            assert.ok(result.stderr.includes(label) && /Invalid image model ID/.test(result.stderr), result.stderr);
            assert.equal(fake.readState(), null);
        }
    }
    finally {
        removeTempFixture(cwd, { recursive: true, force: true });
        removeTempFixture(fake.binDir, { recursive: true, force: true });
    }
});
test("imagine also reports an image that was cut off before its path was reported", () => {
    const home = makeTempDir("grok-imagine-home-");
    const first = sessionImage(home);
    const second = sessionImage(home, "fake-session-1", "2.jpg");
    const fake = installFakeGrok({ replies: [{ updates: imageUpdates(first), text: "", stopReason: "cancelled" }] });
    const cwd = makeTempDir("grok-imagine-cwd-");
    try {
        const result = imagine(["imagine", "--json", "--allow-api-billing", "cube"], { ...fake.env, HOME: home, USERPROFILE: home }, cwd);
        assert.equal(result.status, 1, result.stderr);
        assert.deepEqual(JSON.parse(result.stdout).unsavedPaths.map((file) => fs.realpathSync(file)), [first, second].map((file) => fs.realpathSync(file)));
    }
    finally {
        for (const directory of [cwd, home, fake.binDir])
            removeTempFixture(directory, { recursive: true, force: true });
    }
});
// 失敗条件: 生成済みの画像があるのに「無い」と報告し、作り直しで利用枠を二重に使わせる。
for (const [label, reported] of [["reported", true], ["unreported", false]]) {
    test(`imagine says where the ${label} image remains when the turn does not finish`, () => {
        const home = makeTempDir("grok-imagine-home-");
        const source = sessionImage(home);
        const fake = installFakeGrok({ replies: [{ updates: reported ? imageUpdates(source) : [], text: "", stopReason: "cancelled" }] });
        const cwd = makeTempDir("grok-imagine-cwd-");
        const env = { ...fake.env, HOME: home, USERPROFILE: home };
        try {
            const json = imagine(["imagine", "--json", "--allow-api-billing", "cube"], env, cwd);
            assert.equal(json.status, 1, json.stderr);
            const payload = JSON.parse(json.stdout);
            assert.deepEqual(payload.images, []);
            assert.deepEqual(payload.unsavedPaths.map((file) => fs.realpathSync(file)), [fs.realpathSync(source)]);
            assert.match(payload.error.guidance, /remains at/);
            const plain = imagine(["imagine", "--allow-api-billing", "cube"], env, cwd);
            assert.equal(plain.status, 1);
            assert.match(plain.stdout, /remains at/);
            assert.doesNotMatch(plain.stdout + plain.stderr, /did not return a generated image/);
            assert.equal(fs.existsSync(path.join(cwd, "grok-imagine")), false);
        }
        finally {
            for (const directory of [cwd, home, fake.binDir])
                removeTempFixture(directory, { recursive: true, force: true });
        }
    });
}
