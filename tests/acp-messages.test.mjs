import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { settleResponse } from "../plugins/grok/scripts/lib/acp-messages.mjs";
const unusedFallback = () => assert.fail("the fallback message must not be built");
function failure(settlement) {
    assert.ok("error" in settlement, "expected an error settlement");
    const { error, promptFailure } = settlement;
    return { message: error.message, rpcCode: error.rpcCode, rpcResponseReceived: error.rpcResponseReceived, data: error.data, promptFailure };
}
describe("settleResponse", () => {
    describe("an RPC error", () => {
        it("a control request error with a code", () => {
            const rpcError = { code: -32602, message: "invalid params" };
            const settlement = settleResponse({ id: 1, error: rpcError }, "session/new", unusedFallback);
            assert.deepStrictEqual(failure(settlement), {
                message: "invalid params", rpcCode: -32602, rpcResponseReceived: true, data: rpcError, promptFailure: false
            });
        });
        it("a session/prompt error", () => {
            const rpcError = { code: -32603, message: "agent failed" };
            const settlement = settleResponse({ id: 2, error: rpcError }, "session/prompt", unusedFallback);
            assert.deepStrictEqual(failure(settlement), {
                message: "agent failed", rpcCode: -32603, rpcResponseReceived: true, data: rpcError, promptFailure: true
            });
        });
        it("an error without a code", () => {
            const rpcError = { message: "no code" };
            const settlement = settleResponse({ id: 3, error: rpcError }, "session/new", unusedFallback);
            assert.deepStrictEqual(failure(settlement), {
                message: "no code", rpcCode: undefined, rpcResponseReceived: true, data: rpcError, promptFailure: false
            });
        });
        it("an error without a message uses the fallback", () => {
            const rpcError = { code: -32000 };
            let calls = 0;
            const settlement = settleResponse({ id: 4, error: rpcError }, "session/new", () => { calls += 1; return "session/new failed"; });
            assert.deepStrictEqual({ ...failure(settlement), calls }, {
                message: "session/new failed", rpcCode: -32000, rpcResponseReceived: true, data: rpcError, promptFailure: false, calls: 1
            });
        });
    });
    describe("a successful result", () => {
        it("a control request result carries no prompt evidence", () => {
            const result = { sessionId: "session-1" };
            const settlement = settleResponse({ id: 5, result }, "session/new", unusedFallback);
            assert.deepStrictEqual(settlement, { result: { sessionId: "session-1" }, promptStopReason: undefined });
        });
        it("a session/prompt result with a stop reason", () => {
            const result = { stopReason: "end_turn" };
            const settlement = settleResponse({ id: 6, result }, "session/prompt", unusedFallback);
            assert.deepStrictEqual(settlement, { result: { stopReason: "end_turn" }, promptStopReason: "end_turn" });
        });
        it("a session/prompt result whose stop reason is not a string", () => {
            const settlement = settleResponse({ id: 7, result: { stopReason: 3 } }, "session/prompt", unusedFallback);
            assert.deepStrictEqual(settlement, { result: { stopReason: 3 }, promptStopReason: null });
        });
        it("a session/prompt result without a stop reason", () => {
            const settlement = settleResponse({ id: 8, result: {} }, "session/prompt", unusedFallback);
            assert.deepStrictEqual(settlement, { result: {}, promptStopReason: null });
        });
        it("a missing result becomes an empty object", () => {
            const settlement = settleResponse({ id: 9 }, "session/prompt", unusedFallback);
            assert.deepStrictEqual(settlement, { result: {}, promptStopReason: null });
        });
        it("a null result becomes an empty object", () => {
            const settlement = settleResponse({ id: 10, result: null }, "session/new", unusedFallback);
            assert.deepStrictEqual(settlement, { result: {}, promptStopReason: undefined });
        });
        it("a session/prompt result that is an array carries no evidence", () => {
            const settlement = settleResponse({ id: 11, result: ["end_turn"] }, "session/prompt", unusedFallback);
            assert.deepStrictEqual(settlement, { result: ["end_turn"], promptStopReason: undefined });
        });
        it("a session/prompt result that is a string carries no evidence", () => {
            const settlement = settleResponse({ id: 12, result: "done" }, "session/prompt", unusedFallback);
            assert.deepStrictEqual(settlement, { result: "done", promptStopReason: undefined });
        });
        it("a session/prompt result that is falsy but not null keeps its value", () => {
            const settlement = settleResponse({ id: 13, result: 0 }, "session/prompt", unusedFallback);
            assert.deepStrictEqual(settlement, { result: 0, promptStopReason: undefined });
        });
    });
});
