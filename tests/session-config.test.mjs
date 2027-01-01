/**
 * セッション開始・モデル切替・推論深度の反映を、偽の ACP クライアントでプロセス内から確かめる。
 * 偽クライアントは受けた request を公開配列に残し、応答は表で差し替える。
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { applyRequestedEffort, applyRequestedModel, applySessionConfigOption, collectConfigValueIds, NEWEST_DEFAULT, pickNewestModel } from "../plugins/grok/scripts/lib/session-config.mjs";
process.env.GROK_PLUGIN_LANGUAGE = "en";
const FAST = "grok-4.7-build-fast";
const WITH_FAST = ["grok-fake-nonreasoning", "grok-4.7", FAST, "grok-4.6"];
const WITHOUT_FAST = ["grok-fake-nonreasoning", "grok-4.6", "grok-4.7"];
const NO_VERSIONED = ["grok-fake-nonreasoning", "grok-4.20-0309-reasoning"];
/** method ごとの応答を表で渡す。無い method は method not found（rpcCode -32601）で失敗する。 */
function fakeClient(handlers = {}) {
    const requests = [];
    return {
        requests,
        async request(method, params) {
            requests.push({ method, params });
            if (!(method in handlers))
                throw Object.assign(new Error(`method not found: ${method}`), { rpcCode: -32601 });
            const handler = handlers[method];
            return typeof handler === "function" ? handler(params) : handler;
        }
    };
}
function recorder() {
    const messages = [];
    const updates = [];
    return {
        messages,
        updates,
        onProgress: (update) => {
            const normalized = typeof update === "string" ? { message: update, phase: null } : update;
            updates.push(normalized);
            messages.push(normalized.message);
        }
    };
}
const select = (id, category, values, currentValue) => ({
    id, name: id, category, type: "select", currentValue, options: values.map((value) => ({ value, name: value }))
});
const effortOption = (values, currentValue = "medium") => select("reasoning_effort", "thought_level", values, currentValue);
const modelOption = (values, currentValue = "grok-fake-nonreasoning") => select("model", "model", values, currentValue);
const sessionResponse = (availableModels, configOptions = []) => ({
    sessionId: "s1",
    models: { currentModelId: "grok-fake-nonreasoning", availableModels: availableModels.map((modelId) => ({ modelId })) },
    configOptions
});
const methods = (client) => client.requests.map((request) => request.method);
describe("collectConfigValueIds", () => {
    it("flat options", () => {
        assert.deepEqual(collectConfigValueIds(effortOption(["high", "low"])), ["high", "low"]);
    });
    it("grouped options", () => {
        assert.deepEqual(collectConfigValueIds({ options: [{ group: "a", options: [{ value: "x" }, { value: "y" }] }] }), ["x", "y"]);
    });
    it("mixed flat and grouped options keep their order", () => {
        assert.deepEqual(collectConfigValueIds({ options: [{ value: "a" }, { options: [{ value: "b" }] }, { value: "c" }] }), ["a", "b", "c"]);
    });
    it("values that are not strings are skipped", () => {
        assert.deepEqual(collectConfigValueIds({ options: [{ value: 1 }, { options: [{ value: null }, { value: "ok" }] }, null] }), ["ok"]);
    });
    it("a missing option or missing list gives no ids", () => {
        assert.deepEqual(collectConfigValueIds(undefined), []);
        assert.deepEqual(collectConfigValueIds({ options: "x" }), []);
    });
});
describe("applySessionConfigOption", () => {
    it("sends set_config_option for an exact match", async () => {
        const client = fakeClient({ "session/set_config_option": {} });
        const result = await applySessionConfigOption(client, "s1", effortOption(["high", "low"]), "high");
        assert.deepEqual(result, { applied: true, value: "high", reason: null, configOptions: null });
        assert.deepEqual(client.requests, [{ method: "session/set_config_option", params: { sessionId: "s1", configId: "reasoning_effort", value: "high" } }]);
    });
    it("matches case-insensitively and sends the offered spelling", async () => {
        const client = fakeClient({ "session/set_config_option": {} });
        const result = await applySessionConfigOption(client, "s1", effortOption(["High"]), "high");
        assert.equal(result.value, "High");
        assert.equal(client.requests[0].params.value, "High");
    });
    it("an exact match wins over a case-insensitive one", async () => {
        const client = fakeClient({ "session/set_config_option": {} });
        const result = await applySessionConfigOption(client, "s1", effortOption(["HIGH", "high"]), "high");
        assert.equal(result.value, "high");
    });
    it("sends nothing when the option already has the value", async () => {
        const client = fakeClient();
        const result = await applySessionConfigOption(client, "s1", effortOption(["high"], "high"), "high");
        assert.deepEqual(result, { applied: true, value: "high", reason: null, configOptions: null });
        assert.deepEqual(client.requests, []);
    });
    it("returns the configOptions of the response", async () => {
        const after = [effortOption(["high"], "high")];
        const client = fakeClient({ "session/set_config_option": { configOptions: after } });
        const result = await applySessionConfigOption(client, "s1", effortOption(["high"]), "high");
        assert.equal(result.configOptions, after);
    });
    it("ignores a response whose configOptions is not an array", async () => {
        const client = fakeClient({ "session/set_config_option": { configOptions: "x" } });
        const result = await applySessionConfigOption(client, "s1", effortOption(["high"]), "high");
        assert.equal(result.configOptions, null);
    });
    it("reports the offered values when the wanted one is missing", async () => {
        const client = fakeClient();
        const result = await applySessionConfigOption(client, "s1", effortOption(["high", "medium"]), "low");
        assert.deepEqual(result, { applied: false, value: null, reason: "not offered (available: high, medium)", available: ["high", "medium"], configOptions: null });
        assert.deepEqual(client.requests, []);
    });
    it("reports an option without values", async () => {
        const result = await applySessionConfigOption(fakeClient(), "s1", effortOption([]), "low");
        assert.equal(result.reason, "no selectable values");
    });
    it("a failing request is thrown to the caller", async () => {
        const client = fakeClient({ "session/set_config_option": () => { throw new Error("boom"); } });
        await assert.rejects(applySessionConfigOption(client, "s1", effortOption(["high"]), "high"), /boom/);
    });
});
describe("pickNewestModel", () => {
    const MIXED = ["grok-4.7", FAST, "grok-5", "grok-4.20", "grok-4.20-0309-reasoning", "grok-build-0.1", "grok-6-preview"];
    const cases = [
        ["a newer version wins over an older fast variant", MIXED, NEWEST_DEFAULT, "grok-5"],
        ["the fast variant wins within the same version", [...MIXED, "grok-5-build-fast"], NEWEST_DEFAULT, "grok-5-build-fast"],
        ["latest ignores fast variants", ["grok-4.7", "grok-5-build-fast"], "latest", "grok-4.7"],
        ["fast takes only fast variants", MIXED, "fast", FAST],
        ["4.20 is older than 4.7", ["grok-4.20", "grok-4.7"], "latest", "grok-4.7"],
        ["fast without a fast variant gives nothing", ["grok-5"], "fast", null],
        ["dated and special models are never picked", ["grok-4.20-0309-reasoning", "grok-build-0.1"], NEWEST_DEFAULT, null]
    ];
    for (const [name, available, selector, expected] of cases) {
        it(name, () => assert.equal(pickNewestModel(available, selector), expected));
    }
});
describe("applyRequestedModel", () => {
    const run = (client, response, options) => applyRequestedModel(client, response, options, "/work");
    it("picks the fast variant of the newest version by default", async () => {
        const client = fakeClient({ "session/set_model": {} });
        const result = await run(client, sessionResponse(WITH_FAST), { defaultModel: NEWEST_DEFAULT });
        assert.equal(result.model, FAST);
        assert.deepEqual(client.requests[0], { method: "session/set_model", params: { sessionId: "s1", modelId: FAST } });
    });
    it("uses the plain newest version when there is no fast variant", async () => {
        const client = fakeClient({ "session/set_model": {} });
        const result = await run(client, sessionResponse(WITHOUT_FAST), { defaultModel: NEWEST_DEFAULT });
        assert.equal(result.model, "grok-4.7");
    });
    it("requests the fallback model when the model list is empty", async () => {
        const client = fakeClient({ "session/set_model": {} });
        const result = await run(client, sessionResponse([]), { defaultModel: NEWEST_DEFAULT });
        assert.equal(result.model, "grok-4.7");
    });
    it("stays on the session default and says so when no versioned model is offered", async () => {
        const client = fakeClient();
        const progress = recorder();
        const result = await run(client, sessionResponse(NO_VERSIONED), { defaultModel: NEWEST_DEFAULT, onProgress: progress.onProgress });
        assert.equal(result.model, "grok-fake-nonreasoning");
        assert.deepEqual(client.requests, []);
        assert.deepEqual(progress.messages, ['No model matches "newest"; staying on grok-fake-nonreasoning.']);
    });
    it("keeps the session default without a default or an explicit model", async () => {
        const client = fakeClient();
        const response = sessionResponse(WITH_FAST, [effortOption(["high"])]);
        const result = await run(client, response, {});
        assert.deepEqual(result, { model: "grok-fake-nonreasoning", configOptions: response.configOptions });
        assert.deepEqual(client.requests, []);
    });
    for (const [alias, expected] of [["latest", "grok-4.7"], ["fast", FAST]]) {
        it(`requests the fallback of ${alias} when the model list is empty`, async () => {
            const client = fakeClient({ "session/set_model": {} });
            assert.equal((await run(client, sessionResponse([]), { model: alias })).model, expected);
        });
    }
    it("an explicit model wins over the default", async () => {
        const client = fakeClient({ "session/set_model": {} });
        const result = await run(client, sessionResponse(WITH_FAST), { model: "grok-4.6", defaultModel: NEWEST_DEFAULT });
        assert.equal(result.model, "grok-4.6");
        assert.equal(client.requests[0].params.modelId, "grok-4.6");
    });
    it("an unavailable explicit model is not replaced by the default", async () => {
        const client = fakeClient();
        const progress = recorder();
        const result = await run(client, sessionResponse(WITH_FAST), { model: "grok-9", defaultModel: NEWEST_DEFAULT, onProgress: progress.onProgress });
        assert.equal(result.model, "grok-fake-nonreasoning");
        assert.deepEqual(client.requests, []);
        assert.deepEqual(progress.messages, ["Model grok-9 is not available; staying on grok-fake-nonreasoning."]);
    });
    it("an explicit model is requested as is when the list is empty", async () => {
        const client = fakeClient({ "session/set_model": {} });
        const result = await run(client, sessionResponse([]), { model: "grok-9" });
        assert.equal(result.model, "grok-9");
    });
    it("sends nothing when the requested model is already current", async () => {
        const client = fakeClient();
        const result = await run(client, sessionResponse(WITH_FAST), { model: "grok-fake-nonreasoning" });
        assert.equal(result.model, "grok-fake-nonreasoning");
        assert.deepEqual(client.requests, []);
    });
    it("uses the configOptions that set_model returns", async () => {
        const returned = [effortOption(["high"])];
        const client = fakeClient({ "session/set_model": { configOptions: returned } });
        const result = await run(client, sessionResponse(WITH_FAST), { defaultModel: NEWEST_DEFAULT });
        assert.equal(result.configOptions, returned);
        assert.deepEqual(methods(client), ["session/set_model"]);
    });
    it("reads the options after the switch with session/load when set_model returns none", async () => {
        const loaded = [effortOption(["high"])];
        const client = fakeClient({ "session/set_model": {}, "session/load": { configOptions: loaded } });
        const result = await run(client, sessionResponse(WITH_FAST, [effortOption(["medium"])]), { defaultModel: NEWEST_DEFAULT, mcpServers: [{ name: "m" }] });
        assert.equal(result.configOptions, loaded);
        assert.deepEqual(client.requests[1], { method: "session/load", params: { sessionId: "s1", cwd: "/work", mcpServers: [{ name: "m" }] } });
    });
    it("gives no options when session/load fails after the switch", async () => {
        const client = fakeClient({ "session/set_model": {}, "session/load": () => { throw new Error("already active"); } });
        const result = await run(client, sessionResponse(WITH_FAST, [effortOption(["high"])]), { defaultModel: NEWEST_DEFAULT });
        assert.deepEqual(result, { model: FAST, configOptions: [] });
    });
    it("gives no options when session/load answers without configOptions", async () => {
        const client = fakeClient({ "session/set_model": {}, "session/load": {} });
        const result = await run(client, sessionResponse(WITH_FAST, [effortOption(["high"])]), { defaultModel: NEWEST_DEFAULT });
        assert.deepEqual(result.configOptions, []);
    });
    it("rethrows a set_model failure other than method not found", async () => {
        const client = fakeClient({ "session/set_model": () => { throw Object.assign(new Error("denied"), { rpcCode: -32000 }); } });
        await assert.rejects(run(client, sessionResponse(WITH_FAST), { defaultModel: NEWEST_DEFAULT }), /denied/);
    });
    it("rethrows a set_model failure without an rpcCode", async () => {
        const client = fakeClient({ "session/set_model": () => { throw new Error("crash"); } });
        await assert.rejects(run(client, sessionResponse(WITH_FAST), { defaultModel: NEWEST_DEFAULT }), /crash/);
    });
    describe("when set_model is not supported", () => {
        const before = [modelOption(["grok-fake-nonreasoning", FAST]), effortOption(["medium", "low"])];
        it("switches through set_config_option and uses the options it returns", async () => {
            const after = [modelOption(["grok-fake-nonreasoning", FAST], FAST), effortOption(["xhigh", "high"])];
            const client = fakeClient({ "session/set_config_option": { configOptions: after } });
            const progress = recorder();
            const result = await run(client, sessionResponse(WITH_FAST, before), { defaultModel: NEWEST_DEFAULT, onProgress: progress.onProgress });
            assert.deepEqual(methods(client), ["session/set_model", "session/set_config_option"]);
            assert.deepEqual(client.requests[1].params, { sessionId: "s1", configId: "model", value: FAST });
            assert.deepEqual(result, { model: FAST, configOptions: after });
            assert.deepEqual(progress.messages, [`Model set to ${FAST}.`]);
        });
        it("keeps the original options when the response has none", async () => {
            const client = fakeClient({ "session/set_config_option": {} });
            const result = await run(client, sessionResponse(WITH_FAST, before), { defaultModel: NEWEST_DEFAULT });
            assert.deepEqual(result, { model: FAST, configOptions: before });
        });
        it("says so and stays when the build has no model selector", async () => {
            const client = fakeClient();
            const progress = recorder();
            const result = await run(client, sessionResponse(WITH_FAST, [effortOption(["high"])]), { defaultModel: NEWEST_DEFAULT, onProgress: progress.onProgress });
            assert.equal(result.model, "grok-fake-nonreasoning");
            assert.deepEqual(progress.messages, ["This Grok build exposes no model selector; staying on grok-fake-nonreasoning."]);
        });
        it("says so and stays when the selector does not offer the model", async () => {
            const client = fakeClient();
            const progress = recorder();
            const response = sessionResponse(WITH_FAST, [modelOption(["grok-fake-nonreasoning"])]);
            const result = await run(client, response, { model: FAST, onProgress: progress.onProgress });
            assert.equal(result.model, "grok-fake-nonreasoning");
            assert.deepEqual(progress.messages, [`Model ${FAST} is not offered (available: grok-fake-nonreasoning); staying on grok-fake-nonreasoning.`]);
        });
    });
});
describe("applyRequestedEffort", () => {
    const state = (configOptions) => ({ sessionId: "s1", configOptions });
    const effortMessages = (messages) => messages.filter((message) => /reasoning effort/i.test(message));
    it("defaults to high and says so", async () => {
        const client = fakeClient({ "session/set_config_option": {} });
        const progress = recorder();
        const value = await applyRequestedEffort(client, state([effortOption(["xhigh", "high", "low"])]), { onProgress: progress.onProgress });
        assert.equal(value, "high");
        assert.deepEqual(client.requests[0].params, { sessionId: "s1", configId: "reasoning_effort", value: "high" });
        assert.deepEqual(progress.messages, ["Reasoning effort set to high."]);
    });
    it("does not touch an option that is already high", async () => {
        const client = fakeClient();
        const progress = recorder();
        const value = await applyRequestedEffort(client, state([effortOption(["high", "low"], "high")]), { onProgress: progress.onProgress });
        assert.equal(value, "high");
        assert.deepEqual(client.requests, []);
        assert.deepEqual(progress.messages, []);
    });
    it("reports an explicit effort even when it is already set", async () => {
        const client = fakeClient();
        const progress = recorder();
        await applyRequestedEffort(client, state([effortOption(["high", "low"], "low")]), { effort: "low", onProgress: progress.onProgress });
        assert.deepEqual(progress.messages, ["Reasoning effort set to low."]);
    });
    it("an explicit effort overrides the default", async () => {
        const client = fakeClient({ "session/set_config_option": {} });
        const value = await applyRequestedEffort(client, state([effortOption(["high", "low"])]), { effort: "low" });
        assert.equal(value, "low");
        assert.equal(client.requests[0].params.value, "low");
    });
    it("an implicit default stays silent without a selector", async () => {
        const progress = recorder();
        assert.equal(await applyRequestedEffort(fakeClient(), state([]), { onProgress: progress.onProgress }), null);
        assert.deepEqual(progress.messages, []);
    });
    it("an implicit default stays silent when high is not offered", async () => {
        const client = fakeClient();
        const progress = recorder();
        assert.equal(await applyRequestedEffort(client, state([effortOption(["medium", "low"])]), { onProgress: progress.onProgress }), null);
        assert.deepEqual(client.requests, []);
        assert.deepEqual(progress.messages, []);
    });
    it("an implicit default stays silent when the selector has no values", async () => {
        const progress = recorder();
        assert.equal(await applyRequestedEffort(fakeClient(), state([effortOption([])]), { onProgress: progress.onProgress }), null);
        assert.deepEqual(progress.messages, []);
    });
    it("an implicit default stays silent when the request fails", async () => {
        const client = fakeClient({ "session/set_config_option": () => { throw new Error("boom"); } });
        const progress = recorder();
        assert.equal(await applyRequestedEffort(client, state([effortOption(["high"])]), { onProgress: progress.onProgress }), null);
        assert.deepEqual(progress.messages, []);
    });
    it("an explicit effort reports a missing selector with the effort-not-applied kind", async () => {
        const progress = recorder();
        await applyRequestedEffort(fakeClient(), state([]), { effort: "low", onProgress: progress.onProgress });
        assert.deepEqual(progress.updates, [{
                message: "This Grok build exposes no reasoning effort selector; --effort low was not applied.",
                phase: "starting",
                kind: "effort-not-applied"
            }]);
    });
    it("an explicit effort reports the offered values when it is missing", async () => {
        const client = fakeClient();
        const progress = recorder();
        assert.equal(await applyRequestedEffort(client, state([effortOption(["high", "medium"])]), { effort: "low", onProgress: progress.onProgress }), null);
        assert.deepEqual(client.requests, []);
        assert.deepEqual(progress.messages, ["Reasoning effort low is not offered (available: high, medium); leaving it unchanged."]);
    });
    it("an explicit effort reports a selector without values", async () => {
        const progress = recorder();
        await applyRequestedEffort(fakeClient(), state([effortOption([])]), { effort: "low", onProgress: progress.onProgress });
        assert.deepEqual(progress.messages, ["Reasoning effort low cannot be applied: the selector has no selectable values; leaving it unchanged."]);
    });
    it("an explicit effort reports a failing request and does not throw", async () => {
        const client = fakeClient({ "session/set_config_option": () => { throw new Error("boom"); } });
        const progress = recorder();
        assert.equal(await applyRequestedEffort(client, state([effortOption(["high", "low"])]), { effort: "low", onProgress: progress.onProgress }), null);
        assert.deepEqual(effortMessages(progress.messages), ["Could not set reasoning effort low: boom"]);
    });
    it("a failure that is not an Error is reported by its text", async () => {
        const client = fakeClient({ "session/set_config_option": () => { throw "plain"; } });
        const progress = recorder();
        await applyRequestedEffort(client, state([effortOption(["high", "low"])]), { effort: "low", onProgress: progress.onProgress });
        assert.deepEqual(progress.messages, ["Could not set reasoning effort low: plain"]);
    });
});
