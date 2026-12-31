import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { installFakeGrok } from "./fake-grok-fixture.mjs";
import { makeTempDir, removeTempFixture } from "./helpers.mjs";
process.env.GROK_PLUGIN_LANGUAGE = "en";
const cli = fileURLToPath(new URL("../plugins/grok/scripts/grok-companion.mjs", import.meta.url));
const mp4 = Buffer.from("\0\0\0\x18ftypmp42\0\0\0\0", "latin1");
const permission = { title: "reference_to_video", kind: "other", rawInput: { variant: "ReferenceToVideo", prompt: "cube" } };
function sessionVideo(home, name, bytes = mp4, sessionId = "fake-session-1") {
    const file = path.join(home, ".grok", "sessions", "cwd", sessionId, "videos", name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, bytes);
    return file;
}
/** 偽 grok と、セッション置き場を持つ HOME、空のワークスペースを用意して実行する。 */
function withVideo(reply, body) {
    const home = makeTempDir("grok-video-home-");
    const cwd = makeTempDir("grok-video-cwd-");
    const fake = installFakeGrok({ replies: [reply] });
    const env = { ...fake.env, HOME: home, USERPROFILE: home };
    delete env.XAI_API_KEY;
    const frame = path.join(cwd, "first.png");
    fs.writeFileSync(frame, "png");
    const raw = (...args) => spawnSync(process.execPath, [cli, "video", ...args], { cwd, env, encoding: "utf8", timeout: 15000 });
    try {
        body({ home, cwd, frame, raw, state: () => fake.readState(), run: (...args) => raw("--first-frame", frame, ...args) });
    }
    finally {
        for (const directory of [cwd, home, fake.binDir])
            removeTempFixture(directory, { recursive: true, force: true });
    }
}
test("video saves one MP4 from the current session with the requested arguments", () => {
    withVideo({ requestPermissionFor: permission, text: "saved" }, ({ home, frame, run, state }) => {
        sessionVideo(home, "1.mp4");
        sessionVideo(home, "1.mp4", mp4, "another-session");
        const result = run("--json", "--duration", "5", "--resolution", "480p", "--aspect", "16:9", "--output", "promo.mp4", "--", "a spinning cube");
        assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
        const payload = JSON.parse(result.stdout);
        assert.equal(payload.status, "completed");
        assert.equal(payload.billing.method, "browser-login");
        assert.equal(payload.videos.length, 1);
        assert.equal(path.basename(payload.videos[0].saved), "promo.mp4");
        assert.deepEqual(fs.readFileSync(payload.videos[0].saved), mp4);
        const prompt = state().prompts[0];
        for (const expected of ["a spinning cube", "- duration: 5", '- resolution_name: "480p"', '- aspect_ratio: "16:9"', `- first_frame: ${JSON.stringify(frame)}`, "exactly once"])
            assert.ok(prompt.includes(expected), expected);
        assert.ok(!prompt.includes("last_frame"));
    });
});
test("video keeps the first of several outputs and reports the rest", () => {
    withVideo({ text: "saved" }, ({ home, run }) => {
        const extra = sessionVideo(home, "10.mp4");
        sessionVideo(home, "2.mp4");
        const result = run("--json", "cube");
        assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
        const payload = JSON.parse(result.stdout);
        assert.deepEqual(payload.videos.map((video) => path.basename(video.saved)), ["2.mp4"]);
        assert.deepEqual(payload.ignoredPaths.map((file) => path.basename(file)), [path.basename(extra)]);
        assert.equal(payload.error.classification, "video-extra-outputs");
    });
});
test("video fails when the session has no video", () => {
    withVideo({ text: "done" }, ({ cwd, run }) => {
        const result = run("--json", "cube");
        assert.equal(result.status, 1, result.stderr);
        assert.deepEqual(JSON.parse(result.stdout).videos, []);
        assert.match(JSON.parse(result.stdout).error.guidance, /session videos directory/);
        assert.equal(fs.existsSync(path.join(cwd, "grok-video")), false);
    });
});
test("video reports a Zero Data Retention refusal and points to /privacy", () => {
    withVideo({ updates: [{ sessionUpdate: "tool_call_update", toolCallId: "v", status: "failed", content: [{ type: "content", content: { type: "text", text: "Video generation is unavailable with Zero Data Retention enabled." } }] }], text: "refused" }, ({ run }) => {
        const result = run("--json", "cube");
        assert.equal(result.status, 1, result.stderr);
        const { error } = JSON.parse(result.stdout);
        assert.equal(error.classification, "video-zdr-blocked");
        assert.match(error.guidance, /\/privacy/);
    });
});
test("video does not copy a file that is not MP4 and says where it is", () => {
    withVideo({ text: "saved" }, ({ home, cwd, run }) => {
        const source = sessionVideo(home, "1.mp4", Buffer.from("not a video at all"));
        const other = sessionVideo(home, "2.mp4");
        const result = run("cube");
        assert.equal(result.status, 1, result.stdout);
        for (const file of [source, other])
            assert.ok(result.stderr.includes(`remains at ${file}`), result.stderr);
        assert.deepEqual(fs.readdirSync(path.join(cwd, "grok-video")), []);
    });
});
test("video leaves an unfinished turn's output in the session and reports it", () => {
    withVideo({ text: "partial", stopReason: "cancelled" }, ({ home, run }) => {
        const source = sessionVideo(home, "1.mp4");
        const result = run("--json", "cube");
        assert.equal(result.status, 1, result.stderr);
        const payload = JSON.parse(result.stdout);
        assert.deepEqual(payload.videos, []);
        assert.deepEqual(payload.unsavedPaths.map((file) => fs.realpathSync(file)), [fs.realpathSync(source)]);
        for (const text of [payload.error.message, payload.error.guidance])
            assert.ok(text.includes(path.basename(source)) && /remains at/.test(text), text);
    });
});
test("video reports every file an unfinished turn left in the session", () => {
    withVideo({ text: "partial", stopReason: "cancelled" }, ({ home, run }) => {
        const names = [sessionVideo(home, "1.mp4"), sessionVideo(home, "2.mp4")].map((file) => path.basename(file));
        const result = run("--json", "cube");
        assert.equal(result.status, 1, result.stderr);
        assert.deepEqual(JSON.parse(result.stdout).unsavedPaths.map((file) => path.basename(file)), names);
    });
});
test("video denies a tool other than reference_to_video", () => {
    withVideo({ requestPermissionFor: { title: "image_gen", kind: "other", rawInput: { variant: "ImageGen" } }, text: "no" }, ({ run }) => {
        const result = run("--json", "cube");
        assert.equal(result.status, 1, result.stderr);
        assert.match(JSON.parse(result.stdout).permissionDenials[0], /reference_to_video/);
    });
});
test("video allows reference_to_video only once", () => {
    withVideo({ requestPermissionFor: permission, thenRequestPermissionFor: permission, text: "again" }, ({ run }) => {
        const result = run("--json", "cube");
        assert.equal(result.status, 1, result.stderr);
        const { permissionDenials } = JSON.parse(result.stdout);
        assert.equal(permissionDenials.length, 1);
        assert.match(permissionDenials[0], /only one video/);
    });
});
test("video does not treat the final answer mentioning zero data retention as a privacy refusal", () => {
    withVideo({ text: "The clip advertising a zero data retention app could not be made." }, ({ run }) => {
        const result = run("--json", "cube");
        assert.equal(result.status, 1, result.stderr);
        assert.notEqual(JSON.parse(result.stdout).error.classification, "video-zdr-blocked");
    });
});
// 失敗条件: 必ず失敗する指定や同意の無い課金で Grok を起動して利用枠を使う。
test("video rejects bad input and unaccepted API billing before starting Grok", () => {
    withVideo({ text: "should not run" }, ({ cwd, run, raw, state }) => {
        const withoutFrame = raw("cube");
        assert.equal(withoutFrame.status, 1);
        assert.match(withoutFrame.stderr, /--first-frame or --last-frame/);
        const outside = path.join(path.dirname(cwd), "outside.png");
        for (const args of [["--duration", "16", "cube"], ["--duration", "1.5", "cube"], ["--resolution", "1080p", "cube"], ["--aspect", "7:1", "cube"], ["--aspect", "auto", "cube"], ["--aspect", "2:1", "cube"],
            ["--write", "cube"], ["--first-frame", "relative.png", "cube"], ["--last-frame", outside, "cube"], ["--first-frame", path.join(cwd, "missing.png"), "cube"], ["--output", "../x.mp4", "cube"]]) {
            assert.equal(run(...args).status, 1, args.join(" "));
        }
        assert.equal(state(), null);
    });
    const fake = installFakeGrok({ replies: [{ text: "should not run" }] });
    const cwd = makeTempDir("grok-video-cwd-");
    const frame = path.join(cwd, "first.png");
    fs.writeFileSync(frame, "png");
    try {
        const refused = spawnSync(process.execPath, [cli, "video", "--json", "--first-frame", frame, "cube"], { cwd, env: fake.env, encoding: "utf8", timeout: 15000 });
        assert.equal(refused.status, 1);
        assert.equal(JSON.parse(refused.stdout).error.classification, "api-billing-required");
        assert.equal(fake.readState(), null);
    }
    finally {
        for (const directory of [cwd, fake.binDir])
            removeTempFixture(directory, { recursive: true, force: true });
    }
});
