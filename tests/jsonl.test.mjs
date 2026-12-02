import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { JsonlFramer } from "../plugins/grok/scripts/lib/jsonl.mjs";
function setup(onLine) {
    const lines = [];
    const framer = new JsonlFramer((line) => {
        lines.push(line);
        onLine?.(line, framer);
    });
    return { framer, lines };
}
describe("JsonlFramer", () => {
    describe("push", () => {
        it("a complete line", () => {
            const { framer, lines } = setup();
            framer.push("one\n");
            assert.deepStrictEqual(lines, ["one"]);
        });
        it("several lines in one chunk", () => {
            const { framer, lines } = setup();
            framer.push("one\ntwo\nthree\n");
            assert.deepStrictEqual(lines, ["one", "two", "three"]);
        });
        it("a line split across two chunks", () => {
            const { framer, lines } = setup();
            framer.push("hel");
            framer.push("lo\n");
            assert.deepStrictEqual(lines, ["hello"]);
        });
        it("a line split across three chunks", () => {
            const { framer, lines } = setup();
            framer.push("a");
            framer.push("b");
            framer.push("c\n");
            assert.deepStrictEqual(lines, ["abc"]);
        });
        it("the tail of one line and the start of the next in one chunk", () => {
            const { framer, lines } = setup();
            framer.push("one");
            framer.push("\ntw");
            framer.push("o\n");
            assert.deepStrictEqual(lines, ["one", "two"]);
        });
        it("a chunk that is only a newline", () => {
            const { framer, lines } = setup();
            framer.push("held");
            framer.push("\n");
            assert.deepStrictEqual(lines, ["held"]);
        });
        it("an empty line", () => {
            const { framer, lines } = setup();
            framer.push("\n");
            assert.deepStrictEqual(lines, [""]);
        });
        it("an empty chunk", () => {
            const { framer, lines } = setup();
            framer.push("");
            assert.deepStrictEqual({ lines, fragments: framer.fragments }, { lines: [], fragments: [] });
        });
        it("a partial line is held until its newline arrives", () => {
            const { framer, lines } = setup();
            framer.push("first\nsecond");
            assert.deepStrictEqual({ lines, fragments: framer.fragments }, { lines: ["first"], fragments: ["second"] });
        });
        it("a carriage return stays part of the line (today: the framer splits on newline only)", () => {
            const { framer, lines } = setup();
            framer.push("one\r\n");
            assert.deepStrictEqual(lines, ["one\r"]);
        });
        it("multi-byte characters", () => {
            const { framer, lines } = setup();
            framer.push("日🙂");
            framer.push("x\n");
            assert.deepStrictEqual(lines, ["日🙂x"]);
        });
        it("after close", () => {
            const { framer, lines } = setup();
            framer.close();
            framer.push("one\n");
            assert.deepStrictEqual({ lines, fragments: framer.fragments }, { lines: [], fragments: [] });
        });
        it("a close inside the line callback drops the rest of the chunk", () => {
            const { framer, lines } = setup((_line, owner) => owner.close());
            framer.push("one\ntwo\nthree");
            assert.deepStrictEqual({ lines, fragments: framer.fragments }, { lines: ["one"], fragments: [] });
        });
        it("a callback that throws (today: the rest of that chunk is dropped and the next chunk starts clean)", () => {
            const lines = [];
            let failNext = true;
            const framer = new JsonlFramer((line) => {
                lines.push(line);
                if (failNext) {
                    failNext = false;
                    throw new Error("callback failed");
                }
            });
            assert.throws(() => framer.push("one\ntwo"), new Error("callback failed"));
            framer.push("three\n");
            assert.deepStrictEqual(lines, ["one", "three"]);
        });
    });
    describe("close", () => {
        it("a held partial line", () => {
            const { framer, lines } = setup();
            framer.push("held");
            framer.close();
            assert.deepStrictEqual({ lines, fragments: framer.fragments, closed: framer.closed }, { lines: [], fragments: [], closed: true });
        });
    });
});
