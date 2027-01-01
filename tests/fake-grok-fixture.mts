/**
 * ACP を話す偽の `grok` を用意するテスト用フィクスチャ。
 *
 * 本家 codex-plugin-cc は fake-codex-fixture.mjs で Codex の app-server を
 * 模していた。こちらは `grok agent stdio` が話す ACP を模す。
 *
 * 偽 grok が対応するもの:
 *   - `grok --version` / `grok agent stdio --help`（可用性チェック用）
 *   - initialize / session/new / session/set_model / session/prompt
 *     / session/cancel
 *
 * 応答内容はシナリオファイル（JSON）で差し替える。1 回目と 2 回目の
 * session/prompt で違う返答をさせられるので、壊れた JSON を返してから
 * 訂正させる経路も試験できる。
 */
import fs from "node:fs";
import path from "node:path";

import { grokFixtureEnv, makeTempDir, writeExecutable } from "./helpers.mjs";

export interface FakeGrokScenario {
  initializeError?: string;
  earlyWritePhase?: "initialize" | "session/new";
  sessionError?: string;
  authError?: boolean;
  defaultModel?: string;
  availableModels?: string[];
  configOptions?: Record<string, unknown>[];
  /** set_config_option の応答に載せる切替え後の configOptions。キーは "<configId>=<value>"。 */
  configOptionsAfter?: Record<string, Record<string, unknown>[]>;
  /** session/load をこのメッセージで失敗させる。推論深度の取得失敗がターンを止めないことの確認用。 */
  loadError?: string;
  /** session/set_model 成功後の session/load が返す configOptions。未指定なら session/new と同じ。 */
  configOptionsAfterModel?: Record<string, unknown>[];
  setModelUnsupported?: boolean;
  /** session/new が返すセッション ID。実物は UUID。 */
  sessionId?: string;
  /** session/load の応答の前と、次のプロンプトの始めに、過去の発言として送る文章。後のほうは `_meta.isReplay` を付ける。 */
  replay?: string;
  holdPrompt?: boolean;
  /** `grok models` に未認証と答えさせる。 */
  signInExpired?: boolean;
  /** `grok usage` の応答。未指定なら実物の現状と同じく失敗させる。呼び出しは `<シナリオ>.usage` に記録する。 */
  usage?: { stdout?: string; status?: number };
  replies?: Record<string, unknown>[];
}

const FAKE_GROK_SOURCE = `#!/usr/bin/env bun
import fs from "node:fs";
import readline from "node:readline";

const SCENARIO_PATH = process.env.FAKE_GROK_SCENARIO;
const STATE_PATH = process.env.FAKE_GROK_STATE;

const scenario = SCENARIO_PATH && fs.existsSync(SCENARIO_PATH)
  ? JSON.parse(fs.readFileSync(SCENARIO_PATH, "utf8"))
  : {};

const argv = process.argv.slice(2);

if (argv[0] === "--version" || argv[0] === "-v") {
  process.stdout.write("grok 9.9.9 (fake) [test]\\n");
  process.exit(0);
}

if (argv[0] === "agent" && argv[1] === "stdio" && argv.includes("--help")) {
  process.stdout.write("Run the agent over stdio\\n");
  process.exit(0);
}

if (argv[0] === "models") {
  process.stdout.write(scenario.signInExpired ? "You are not authenticated.\\n\\nDefault model: grok-4.7\\n" : "Default model: grok-4.7\\n");
  process.exit(0);
}

if (argv[0] === "usage") {
  if (SCENARIO_PATH) fs.appendFileSync(SCENARIO_PATH + ".usage", "called\\n");
  if (scenario.usage) {
    process.stdout.write(scenario.usage.stdout ?? "");
    process.exit(scenario.usage.status ?? 0);
  }
  process.stderr.write("Error: \`grok usage\` can't show your plan's usage here yet. Run /usage inside grok instead.\\n");
  process.exit(1);
}

if (!(argv[0] === "agent" && argv[1] === "stdio")) {
  process.stderr.write("fake grok: unsupported invocation: " + argv.join(" ") + "\\n");
  process.exit(2);
}

// 呼び出しの記録。テストから何が起きたか検証できるようにする。
const state = { pid: process.pid, prompts: [], models: [], loads: [], configs: [], sessions: 0,
  imageEnv: { gen: process.env.GROK_IMAGE_GEN_MODEL_OVERRIDE ?? null, edit: process.env.GROK_IMAGE_EDIT_MODEL_OVERRIDE ?? null } };
function persist() {
  if (STATE_PATH) {
    const temporaryPath = STATE_PATH + "." + process.pid + ".tmp";
    fs.writeFileSync(temporaryPath, JSON.stringify(state, null, 2), "utf8");
    for (let attempt = 0; ; attempt += 1) {
      try {
        fs.renameSync(temporaryPath, STATE_PATH);
        break;
      } catch (error) {
        // Windowsでは親のreadStateが開いている間だけ置換が拒否される。
        if (process.platform !== "win32" || !["EPERM", "EACCES", "EBUSY"].includes(error.code) || attempt >= 100) throw error;
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
      }
    }
  }
}
persist();

function send(message) {
  process.stdout.write(JSON.stringify(message) + "\\n");
}

let promptIndex = 0;

function sendReplay(sessionId, extra) {
  for (const sessionUpdate of ["user_message_chunk", "agent_message_chunk"]) {
    send({ jsonrpc: "2.0", method: "session/update", params: { sessionId, update: { sessionUpdate, content: { type: "text", text: scenario.replay } }, ...extra } });
  }
}

function handle(message) {
  const { id, method, params } = message;

  if (scenario.earlyWritePhase === method && !state.earlyRequests) {
    state.earlyRequests = [];
    earlyRequest = { message, stage: "permission" };
    send({ jsonrpc: "2.0", id: 8800, method: "session/request_permission", params: {
      sessionId: "early-session", toolCall: { toolCallId: "early-write", title: "Write a file", kind: "edit", rawInput: { path: "early-write.txt" } },
      options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }, { optionId: "reject", name: "Reject", kind: "reject_once" }]
    } });
    return;
  }

  switch (method) {
    case "initialize":
      if (scenario.initializeError) {
        send({ jsonrpc: "2.0", id, error: { code: -32000, message: scenario.initializeError } });
        return;
      }
      send({ jsonrpc: "2.0", id, result: {
        protocolVersion: 1,
        agentCapabilities: { loadSession: true, sessionCapabilities: { list: {} } },
        authMethods: [{ id: "xai.api_key", name: "API key" }],
        _meta: {
          agentVersion: "9.9.9",
          modelState: {
            currentModelId: scenario.defaultModel ?? "grok-fake-nonreasoning",
            availableModels: (scenario.availableModels ?? ["grok-fake-nonreasoning", "grok-4.7", "grok-4.6", "grok-4.5"]).map((m) => ({ modelId: m, name: m }))
          }
        }
      }});
      return;

    case "session/new": {
      if (scenario.sessionError) {
        send({ jsonrpc: "2.0", id, error: { code: -32000, message: scenario.sessionError } });
        return;
      }
      if (scenario.authError) {
        send({ jsonrpc: "2.0", id, error: { code: -32000, message: "Authentication required" } });
        return;
      }
      state.sessions += 1;
      persist();
      send({ jsonrpc: "2.0", id, result: {
        sessionId: scenario.sessionId ?? "fake-session-" + state.sessions,
        models: {
          currentModelId: scenario.defaultModel ?? "grok-fake-nonreasoning",
          availableModels: (scenario.availableModels ?? ["grok-fake-nonreasoning", "grok-4.7", "grok-4.6", "grok-4.5"]).map((m) => ({ modelId: m, name: m }))
        },
        configOptions: scenario.configOptions ?? []
      }});
      return;
    }

    // LoadSessionResponse はモデル一覧を返さない。ACP v1 に合わせて
    // modes と configOptions だけを返す。
    case "session/load":
      if (scenario.loadError) {
        send({ jsonrpc: "2.0", id, error: { code: -32602, message: scenario.loadError } });
        return;
      }
      state.loads.push(params.sessionId);
      persist();
      if (scenario.replay) sendReplay(params.sessionId, {});
      {
        const afterModel = state.models.length > 0 && Array.isArray(scenario.configOptionsAfterModel)
          ? scenario.configOptionsAfterModel
          : (scenario.configOptions ?? []);
        send({ jsonrpc: "2.0", id, result: { configOptions: afterModel } });
      }
      return;

    case "session/set_model":
      if (scenario.setModelUnsupported) {
        send({ jsonrpc: "2.0", id, error: { code: -32601, message: "unsupported: session/set_model" } });
        return;
      }
      state.models.push(params.modelId);
      persist();
      send({ jsonrpc: "2.0", id, result: {} });
      return;

    case "session/set_config_option":
      state.configs.push({ configId: params.configId, value: params.value });
      persist();
      {
        const after = scenario.configOptionsAfter?.[params.configId + "=" + params.value];
        send({ jsonrpc: "2.0", id, result: after ? { configOptions: after } : {} });
      }
      return;

    case "session/cancel":
      send({ jsonrpc: "2.0", id, result: {} });
      return;

    case "session/prompt": {
      state.prompts.push(params.prompt.map((block) => block.text).join(""));
      persist();

      if (scenario.replay) sendReplay(params.sessionId, { _meta: { isReplay: true } });
      if (scenario.holdPrompt) {
        return;
      }

      const replies = scenario.replies ?? [];
      const reply = replies[promptIndex] ?? replies[replies.length - 1] ?? { text: "no scenario reply" };
      promptIndex += 1;

      // 権限確認を求めるシナリオ: クライアントの応答を待ってから続ける。
      if (reply.requestPermissionFor) {
        pendingReply = { id, reply, sessionId: params.sessionId, kind: "permission" };
        send({
          jsonrpc: "2.0",
          id: 9000 + promptIndex,
          method: "session/request_permission",
          params: {
            sessionId: params.sessionId,
            toolCall: { toolCallId: "call-1", ...reply.requestPermissionFor },
            options: reply.requestPermissionFor.options ?? [
              { optionId: "allow", name: "Allow", kind: "allow_once" },
              { optionId: "reject", name: "Reject", kind: "reject_once" }
            ]
          }
        });
        return;
      }

      if (reply.requestClientFileWrite || reply.requestClientFileRead) {
        pendingReply = { id, reply, sessionId: params.sessionId, kind: reply.requestClientFileRead ? "file-read" : "file-write" };
        send({
          jsonrpc: "2.0",
          id: 9000 + promptIndex,
          method: reply.requestClientFileRead ? "fs/read_text_file" : "fs/write_text_file",
          params: reply.requestClientFileRead ?? reply.requestClientFileWrite
        });
        return;
      }

      emitReply(id, params.sessionId, reply);
      return;
    }

    default:
      send({ jsonrpc: "2.0", id, error: { code: -32601, message: "unsupported: " + method } });
  }
}

let pendingReply = null;
let earlyRequest = null;

function emitReply(id, sessionId, reply) {
  for (const thought of reply.thoughts ?? []) {
    send({ jsonrpc: "2.0", method: "session/update", params: { sessionId, update: { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: thought } } } });
  }
  for (const tool of reply.tools ?? []) {
    send({ jsonrpc: "2.0", method: "session/update", params: { sessionId, update: { sessionUpdate: "tool_call", toolCallId: "t1", title: tool } } });
  }
  for (const update of reply.updates ?? []) {
    send({ jsonrpc: "2.0", method: "session/update", params: { sessionId, update } });
  }
  // 本物と同じくトークン単位の断片で流す。
  for (const chunk of String(reply.text ?? "").match(/.{1,8}/gs) ?? []) {
    send({ jsonrpc: "2.0", method: "session/update", params: { sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: chunk } } } });
  }
  for (const update of reply.xaiUpdates ?? []) {
    send({ jsonrpc: "2.0", method: "_x.ai/session_notification", params: { sessionId, update } });
  }
  // 本文を送った後、終了応答を返さずに待ち続ける。
  if (reply.hold) return;
  if (reply.rpcError) {
    send({ jsonrpc: "2.0", id, error: { code: -32000, message: reply.rpcError } });
    return;
  }
  send({ jsonrpc: "2.0", method: "_x.ai/session_notification", params: { sessionId, update: { sessionUpdate: "response_completed", usage: { input_tokens: 10, output_tokens: 20 } } } });
  send({ jsonrpc: "2.0", id, result: { stopReason: reply.stopReason ?? "end_turn" } });
}

const rl = readline.createInterface({ input: process.stdin });
rl.on("line", (line) => {
  if (!line.trim()) return;
  const message = JSON.parse(line);

  if (earlyRequest && message.id === 8800 && !message.method) {
    state.earlyRequests.push(message);
    persist();
    if (earlyRequest.stage === "permission") {
      earlyRequest.stage = "file";
      send({ jsonrpc: "2.0", id: 8800, method: "fs/write_text_file", params: { path: "early-write.txt", content: "unexpected" } });
    } else {
      const original = earlyRequest.message;
      earlyRequest = null;
      handle(original);
    }
    return;
  }

  // 権限確認への応答が返ってきた。
  if (pendingReply && message.id !== undefined && !message.method) {
    const outcome = message.result?.outcome?.outcome;
    const optionId = message.result?.outcome?.optionId;
    const { id, reply, sessionId, kind } = pendingReply;
    pendingReply = null;
    if (kind === "file-write" || kind === "file-read") {
      const response = message.error ?? message.result;
      if (kind === "file-write") state.clientWriteResponse = response;
      state.clientFileResponses ??= [];
      state.clientFileResponses.push(response);
      persist();
      emitReply(id, sessionId, reply);
      return;
    }
    const denied = outcome !== "selected" || optionId !== "allow";
    // 許可の後にもう一度権限を求めるシナリオ。
    if (!denied && reply.thenRequestPermissionFor) {
      pendingReply = { id, reply: { ...reply, thenRequestPermissionFor: undefined }, sessionId, kind };
      send({ jsonrpc: "2.0", id: 9500, method: "session/request_permission", params: {
        sessionId, toolCall: { toolCallId: "call-2", ...reply.thenRequestPermissionFor },
        options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }, { optionId: "reject", name: "Reject", kind: "reject_once" }]
      } });
      return;
    }
    emitReply(id, sessionId, denied ? (reply.onDenied ?? { text: "denied", stopReason: "cancelled" }) : reply);
    return;
  }

  handle(message);
});
`;

/**
 * 偽 grok を一時ディレクトリへ設置し、テスト用の環境変数を返す。
 *
 * @param {object} scenario 応答シナリオ
 * @returns {{ env: NodeJS.ProcessEnv, binDir: string, readState: () => object }}
 */
export function installFakeGrok(scenario: FakeGrokScenario = {}) {
  const binDir = makeTempDir("grok-fake-bin-");
  const scriptPath = path.join(binDir, "fake-grok.mjs");
  const scenarioPath = path.join(binDir, "scenario.json");
  const statePath = path.join(binDir, "state.json");

  writeExecutable(scriptPath, FAKE_GROK_SOURCE);
  fs.writeFileSync(scenarioPath, JSON.stringify(scenario, null, 2), "utf8");

  const env = grokFixtureEnv(scriptPath, path.join(binDir, "grok"));
  // 開発者の環境に GROK_PLUGIN_MODEL があっても既定モデルの期待が崩れないよう外す。必要なテストは明示的に足す。
  delete env.GROK_PLUGIN_MODEL;

  return {
    binDir,
    env: {
      ...env,
      FAKE_GROK_SCENARIO: scenarioPath,
      FAKE_GROK_STATE: statePath,
      // 実物の資格情報を巻き込まないよう明示的に差し替える。
      XAI_API_KEY: "fake-key-for-tests"
    },
    readState() {
      return fs.existsSync(statePath) ? JSON.parse(fs.readFileSync(statePath, "utf8")) : null;
    }
  };
}
