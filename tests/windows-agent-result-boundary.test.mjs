import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { runAndClose } from "../plugins/grok/scripts/lib/owned-client.mjs";
process.env.GROK_PLUGIN_LANGUAGE = "en";
/** close() が停止未確認を残すか・投げるかを表で選ぶ偽クライアント。 */
function fakeClient({ unconfirmed = false, closeError = null } = {}) {
    const client = {
        closeStopUnconfirmed: false,
        closed: 0,
        async close() {
            client.closed += 1;
            client.closeStopUnconfirmed = unconfirmed;
            if (closeError)
                throw closeError;
        }
    };
    return client;
}
describe("owned agent cleanup uncertainty", () => {
    it("is added to a returned object when the stop is unconfirmed", async () => {
        const client = fakeClient({ unconfirmed: true });
        const result = await runAndClose(client, async () => ({ status: "completed", turnStopUnconfirmed: false }));
        assert.deepEqual(result, { status: "completed", turnStopUnconfirmed: true });
    });
    it("is absent when the stop is confirmed", async () => {
        const client = fakeClient();
        const result = await runAndClose(client, async () => ({ status: "completed", turnStopUnconfirmed: false }));
        assert.deepEqual(result, { status: "completed", turnStopUnconfirmed: false });
        assert.equal(client.closed, 1);
    });
    it("fails the call when the stop is unconfirmed and the handler returned a non-object", async () => {
        const client = fakeClient({ unconfirmed: true });
        await assert.rejects(runAndClose(client, async () => "text"), (error) => {
            assert.equal(error.message, "Direct Grok agent stop could not be confirmed.");
            assert.equal(error.turnStopUnconfirmed, true);
            return true;
        });
    });
    it("is added to the handler error", async () => {
        const original = new Error("handler failed");
        const client = fakeClient({ unconfirmed: true });
        await assert.rejects(runAndClose(client, async () => { throw original; }), (error) => error === original && original.turnStopUnconfirmed === true);
    });
    it("is not added to the handler error when the stop is confirmed", async () => {
        const original = new Error("handler failed");
        const client = fakeClient();
        await assert.rejects(runAndClose(client, async () => { throw original; }), (error) => error === original && original.turnStopUnconfirmed === undefined);
        assert.equal(client.closed, 1);
    });
    it("wraps a handler failure that is not an object", async () => {
        const client = fakeClient({ unconfirmed: true });
        await assert.rejects(runAndClose(client, async () => { throw "plain"; }), (error) => error.message === "plain" && error.turnStopUnconfirmed === true);
    });
    it("is added to the close error", async () => {
        const closeError = new Error("close failed");
        const client = fakeClient({ closeError });
        await assert.rejects(runAndClose(client, async () => ({ status: "completed" })), (error) => error === closeError && closeError.turnStopUnconfirmed === true);
    });
    it("keeps the handler error when close also fails", async () => {
        const original = new Error("handler failed");
        const closeError = new Error("close failed");
        const client = fakeClient({ closeError });
        await assert.rejects(runAndClose(client, async () => { throw original; }), (error) => error === original && original.turnStopUnconfirmed === true);
        assert.equal(closeError.turnStopUnconfirmed, undefined);
    });
    it("passes the client to the handler and closes it exactly once", async () => {
        const client = fakeClient();
        let received;
        await runAndClose(client, async (given) => { received = given; return {}; });
        assert.equal(received, client);
        assert.equal(client.closed, 1);
    });
});
