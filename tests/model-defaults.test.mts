/**
 * 既定モデルと既定の推論深度が、実際の ACP 接続（偽の Grok）を通して反映されることを確かめる。
 * 選択規則そのものの表は session-config.test.mts にあり、ここは配線（共通ランタイム→クライアント→RPC
 * のエラー符号）だけを覆う。明示指定は文字どおり尊重されること。
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { runGrokReview, runGrokTurn } from "../plugins/grok/scripts/lib/grok.mjs";
import { installFakeGrok, type FakeGrokScenario } from "./fake-grok-fixture.mjs";
import { makeTempDir, removeTempFixture } from "./helpers.mjs";

process.env.GROK_PLUGIN_LANGUAGE = "en";

const FAST = "grok-4.7-build-fast";
const WITH_FAST = ["grok-fake-nonreasoning", "grok-4.7", FAST, "grok-4.6", "grok-4.5"];

function effortOption(values: string[], currentValue = "medium") {
  return {
    id: "reasoning_effort",
    name: "Reasoning effort",
    category: "thought_level",
    type: "select",
    currentValue,
    options: values.map((value) => ({ value, name: value }))
  };
}

function modelOption(values: string[]) {
  return {
    id: "model",
    name: "Model",
    category: "model",
    type: "select",
    currentValue: "grok-fake-nonreasoning",
    options: values.map((value) => ({ value, name: value }))
  };
}

type RunOptions = { model?: string; env?: Record<string, string> };
type FakeState = { models: string[]; configs: { configId: string; value: string }[]; loads: string[] };

function fixture(t: import("node:test").TestContext, scenario: FakeGrokScenario, prefix: string) {
  const cwd = makeTempDir(prefix);
  const fake = installFakeGrok(scenario);
  t.after(() => {
    removeTempFixture(cwd, { recursive: true, force: true });
    removeTempFixture(fake.binDir, { recursive: true, force: true });
  });
  return { cwd, fake };
}

async function runTurn(t: import("node:test").TestContext, scenario: FakeGrokScenario, options: RunOptions = {}) {
  const { cwd, fake } = fixture(t, { replies: [{ text: "ok" }], ...scenario }, "grok-model-defaults-");
  const env: NodeJS.ProcessEnv = { ...fake.env, ...options.env };
  if (!options.env?.GROK_PLUGIN_MODEL) delete env.GROK_PLUGIN_MODEL;
  const result = await runGrokTurn(cwd, { env, prompt: "do a thing", readOnly: true, model: options.model });
  return { result, state: fake.readState() as FakeState };
}

describe("default model and effort through a real ACP connection", () => {
  it("default model is the fast variant and effort defaults to high", async (t) => {
    const { result, state } = await runTurn(t, { availableModels: WITH_FAST, configOptions: [effortOption(["xhigh", "high", "low"])] });
    assert.deepEqual(state.models, [FAST]);
    assert.deepEqual(state.configs, [{ configId: "reasoning_effort", value: "high" }]);
    assert.equal(result.model, FAST);
  });

  it("an explicit grok-4.6 is kept even when a fast variant exists", async (t) => {
    const { result, state } = await runTurn(t, { availableModels: WITH_FAST }, { model: "grok-4.6" });
    assert.deepEqual(state.models, ["grok-4.6"]);
    assert.equal(result.model, "grok-4.6");
  });

  it("GROK_PLUGIN_MODEL=grok-4.6 is kept even when a fast variant exists", async (t) => {
    const { result, state } = await runTurn(t, { availableModels: WITH_FAST }, { env: { GROK_PLUGIN_MODEL: "grok-4.6" } });
    assert.deepEqual(state.models, ["grok-4.6"]);
    assert.equal(result.model, "grok-4.6");
  });

  it("method not found from set_model falls back to set_config_option and judges effort on its answer", async (t) => {
    // 切替え前の項目には high が無く、切替え後の応答にだけ high がある。
    const before = [modelOption(["grok-fake-nonreasoning", FAST]), effortOption(["medium", "low"])];
    const after = [modelOption(["grok-fake-nonreasoning", FAST]), effortOption(["xhigh", "high", "medium", "low"])];
    const { state } = await runTurn(t, {
      availableModels: WITH_FAST,
      setModelUnsupported: true,
      configOptions: before,
      configOptionsAfter: { [`model=${FAST}`]: after }
    });
    assert.deepEqual(state.models, []);
    assert.deepEqual(state.configs, [
      { configId: "model", value: FAST },
      { configId: "reasoning_effort", value: "high" }
    ]);
  });

  it("effort follows the options of the model session/set_model switched to", async (t) => {
    // startSession は cccc 基準で単体テストを書けない配線のため、ここで E2E として残す。
    const after = [modelOption(["grok-fake-nonreasoning", FAST]), effortOption(["xhigh", "high", "medium", "low"])];
    const { state } = await runTurn(t, {
      availableModels: WITH_FAST,
      configOptions: [modelOption(["grok-fake-nonreasoning", FAST]), effortOption(["medium", "low"])],
      configOptionsAfterModel: after
    });
    assert.deepEqual(state.models, [FAST]);
    assert.deepEqual(state.configs, [{ configId: "reasoning_effort", value: "high" }]);
  });

  it("a session/load failure after set_model does not abort the turn", async (t) => {
    const { result, state } = await runTurn(t, {
      availableModels: WITH_FAST,
      configOptions: [effortOption(["high", "medium", "low"])],
      loadError: "session is already active"
    });
    assert.equal(result.status, "completed");
    assert.deepEqual(state.models, [FAST]);
    assert.deepEqual(state.configs, []);
  });

  it("review uses the same default model and effort", async (t) => {
    const { cwd, fake } = fixture(t, {
      availableModels: WITH_FAST,
      configOptions: [effortOption(["xhigh", "high", "medium", "low"])],
      replies: [{ text: "{}" }]
    }, "grok-model-defaults-review-");
    const env: NodeJS.ProcessEnv = { ...fake.env };
    delete env.GROK_PLUGIN_MODEL;
    const result = await runGrokReview(cwd, { env, instructions: "Review." });
    const state = fake.readState() as FakeState;
    assert.deepEqual(state.models, [FAST]);
    assert.deepEqual(state.configs, [{ configId: "reasoning_effort", value: "high" }]);
    assert.equal(result.model, FAST);
  });
});
