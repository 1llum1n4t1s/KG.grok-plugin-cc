import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { rejectAfter, waitForExitWithTimeout } from "../plugins/grok/scripts/lib/timeouts.mjs";
// 期限のタイマーを差し替え、遅延・unref の有無・解除を観察する。実時間は待たない。
const realSetTimeout = globalThis.setTimeout;
const realClearTimeout = globalThis.clearTimeout;
let timers;
let delays;
beforeEach(() => {
    timers = new Map();
    delays = [];
    globalThis.setTimeout = ((callback, ms) => {
        delays.push(ms);
        const handle = { unref() { assert.fail("an outstanding confirmation deadline must remain live"); } };
        timers.set(handle, callback);
        return handle;
    });
    globalThis.clearTimeout = ((handle) => { timers.delete(handle); });
});
afterEach(() => {
    globalThis.setTimeout = realSetTimeout;
    globalThis.clearTimeout = realClearTimeout;
});
function deferred() {
    let resolve;
    let reject;
    const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
    return { promise, resolve, reject };
}
function fireDeadline() {
    const [handle, fire] = timers.entries().next().value;
    timers.delete(handle);
    fire();
}
describe("waitForExitWithTimeout", () => {
    it("resolves with the exit value and clears its timer", async () => {
        const exit = deferred();
        const result = waitForExitWithTimeout(exit.promise, 1000);
        assert.deepStrictEqual({ timers: timers.size, delays }, { timers: 1, delays: [1000] });
        exit.resolve("exited");
        assert.equal(await result, "exited");
        assert.equal(timers.size, 0);
    });
    it("rejects with the exit failure and clears its timer", async () => {
        const exit = deferred();
        const result = waitForExitWithTimeout(exit.promise, 1000);
        exit.reject(new Error("fixture failure"));
        await assert.rejects(result, { message: "fixture failure" });
        assert.equal(timers.size, 0);
    });
    it("resolves with undefined at the deadline and clears its timer", async () => {
        const exit = deferred();
        const result = waitForExitWithTimeout(exit.promise, 1000);
        fireDeadline();
        assert.equal(await result, undefined);
        assert.equal(timers.size, 0);
    });
});
describe("rejectAfter", () => {
    it("resolves with the value and clears its timer", async () => {
        const work = deferred();
        const result = rejectAfter(work.promise, 1000, () => new Error("late"));
        assert.deepStrictEqual({ timers: timers.size, delays }, { timers: 1, delays: [1000] });
        work.resolve("settled");
        assert.equal(await result, "settled");
        assert.equal(timers.size, 0);
    });
    it("rejects with the original failure and clears its timer", async () => {
        const work = deferred();
        const result = rejectAfter(work.promise, 1000, () => new Error("late"));
        work.reject(new Error("fixture failure"));
        await assert.rejects(result, { message: "fixture failure" });
        assert.equal(timers.size, 0);
    });
    it("rejects with the made error at the deadline", async () => {
        const work = deferred();
        const result = rejectAfter(work.promise, 1000, () => new Error("deadline passed"));
        fireDeadline();
        await assert.rejects(result, { message: "deadline passed" });
    });
    it("builds the deadline error only when the deadline passes", async () => {
        const work = deferred();
        let built = 0;
        const result = rejectAfter(work.promise, 1000, () => { built += 1; return new Error("deadline passed"); });
        work.resolve("settled");
        await result;
        assert.equal(built, 0);
    });
});
