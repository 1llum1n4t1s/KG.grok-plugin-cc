/**
 * ACP セッションの開始とモデル・推論深度の反映。
 * クライアントは `request(method, params)` だけを使うので、偽のクライアントで検証できる。
 * grok.mts から切り出した（挙動は変えていない）。
 */
import { t } from "./i18n.mjs";

export type ProgressUpdate = { message: string; phase: string | null; sessionId?: string | null; kind?: string; agentPid?: number | null };
export type ProgressReporter = (update: string | ProgressUpdate) => void;
export interface SessionOptions {
  effort?: string;
  mcpServers?: unknown[];
  model?: string;
  defaultModel?: string;
  onProgress?: ProgressReporter;
}

/** 明示指定が無いときの推論深度。選択肢が無いモデルでは黙って流す。 */
export const DEFAULT_REASONING_EFFORT = "high";

export function emitProgress(onProgress: ProgressReporter, message: string, phase: string | null = null, extra: Partial<ProgressUpdate> = {}) {
  if (typeof onProgress !== "function") {
    return;
  }
  onProgress({ message, phase, ...extra });
}

/** JSON-RPC の method not found。ACP v1 で消えた RPC を呼ぶとこれが返る。 */
const RPC_METHOD_NOT_FOUND = -32601;

/**
 * `session/new` が返した設定項目から、指定カテゴリのものを探す。
 * ACP 仕様上 category はあくまで UX ヒントで必須ではないため、
 * 見つからないことを異常扱いにしない。
 */
export function findSessionConfigOption(response, category) {
  const configOptions = Array.isArray(response?.configOptions) ? response.configOptions : [];
  return configOptions.find((option) => option?.category === category) ?? null;
}

/** select 型の選択肢はフラットにもグループにもなるので、両方から value を集める。 */
export function collectConfigValueIds(option) {
  const ids = [];
  for (const entry of Array.isArray(option?.options) ? option.options : []) {
    if (typeof entry?.value === "string") {
      ids.push(entry.value);
      continue;
    }
    for (const nested of Array.isArray(entry?.options) ? entry.options : []) {
      if (typeof nested?.value === "string") {
        ids.push(nested.value);
      }
    }
  }
  return ids;
}

/**
 * セッション設定を 1 件反映する。反映できなければ理由を返して呼び出し側に委ねる。
 */
export async function applySessionConfigOption(client, sessionId, option, wanted) {
  const available = collectConfigValueIds(option);
  const value =
    available.find((id) => id === wanted) ??
    available.find((id) => id.toLowerCase() === String(wanted).toLowerCase()) ??
    null;

  if (!value) {
    const detail = available.length ? `not offered (available: ${available.join(", ")})` : "no selectable values";
    return { applied: false, value: null, reason: detail, available, configOptions: null };
  }

  let configOptions = null;
  if (option.currentValue !== value) {
    const result = await client.request("session/set_config_option", { sessionId, configId: option.id, value });
    // 応答は切替え後の configOptions を返すことがある。
    configOptions = Array.isArray(result?.configOptions) ? result.configOptions : null;
  }
  return { applied: true, value, reason: null, configOptions };
}

/** 応答に配列の configOptions があるときだけそれを返す。無い応答は null。 */
function readConfigOptions(response) {
  return Array.isArray(response?.configOptions) ? response.configOptions : null;
}

/**
 * `session/set_model` は成功しても configOptions を返さない（応答型は空）。
 * 切替前の一覧で推論深度を決めると、API キーの推論なし既定から fast へ移したあとも
 * high を送らず、切替前に high があると切替後に無いモデルへも high を送る。
 * `session/load` が返す切替後の一覧を使う。load が無い実装では切替前へ戻さない。
 */
async function loadConfigOptionsAfterModelSwitch(client, response, options, cwd) {
  try {
    const loaded = await client.request("session/load", {
      sessionId: response.sessionId,
      cwd,
      mcpServers: options.mcpServers ?? []
    });
    return readConfigOptions(loaded) ?? [];
  } catch {
    // session/load は復元用で、進行中のセッションでは失敗し得る。
    // 切替前の一覧へ戻さず、推論深度だけを省く。ターン自体は止めない。
    return [];
  }
}

/**
 * 一覧から版が最も新しいものを選ぶ指定。既定の `newest` は同じ版に fast 版があればそれを優先し、
 * 別名 `latest` は通常版、`fast` は fast 版だけを対象にする。
 * 値は一覧が空・不明のときに直接要求する ID。
 */
export const NEWEST_DEFAULT = "newest";
const NEWEST_FALLBACKS = new Map([[NEWEST_DEFAULT, "grok-4.7"], ["latest", "grok-4.7"], ["fast", "grok-4.7-build-fast"]]);

/**
 * 版番号だけの ID と、その fast 版だけを対象にする。
 * 日付や用途の付いた ID（推論なし・マルチエージェントなど）は自動で選ばない。
 */
const VERSIONED_MODEL = /^grok-(\d+(?:\.\d+)?)(-build-fast)?$/;

/** 対象が一覧に無ければ null。版は小数として比べる（grok-4.20 は 4.2 の系列で、4.7 より古い）。 */
export function pickNewestModel(available: string[], selector: string): string | null {
  const candidates = available.flatMap((id) => {
    const match = VERSIONED_MODEL.exec(id);
    return match ? [{ id, version: Number(match[1]), fast: Boolean(match[2]) }] : [];
  }).filter(({ fast }) => selector === NEWEST_DEFAULT || fast === (selector === "fast"));
  candidates.sort((a, b) => b.version - a.version || Number(b.fast) - Number(a.fast));
  return candidates[0]?.id ?? null;
}

/**
 * 実行時にモデルを指定しなかった場合に使われるモデル（setup の表示用）。
 * `requested` は環境変数の指定で、判定は applyRequestedModel と同じ。
 */
export function selectDefaultModel(available: string[], current: string | null, requested: string | null = null): string | null {
  const wanted = requested ?? NEWEST_DEFAULT;
  if (NEWEST_FALLBACKS.has(wanted)) return pickNewestModel(available, wanted) ?? current;
  return available.includes(wanted) ? wanted : current;
}

/**
 * 要求されたモデルへ差し替え、実効モデルと切替え後の configOptions を返す。
 *
 * `session/new` の既定モデルは認証方式によって変わる（API キーだと
 * 推論なしモデルになる）ため、現在値と違えば明示的に合わせる。
 * ACP v1 は `session/set_model` を廃止して `session/set_config_option` へ
 * 統合したので、旧 RPC を先に試し method not found のときだけ新経路へ落ちる。
 *
 * 明示指定（options.model）の ID はそのまま尊重する。指定が無いときだけ options.defaultModel を使う。
 * どちらも `newest`・`latest`・`fast` なら、一覧から最新版を選ぶ（pickNewestModel）。
 * 推論深度の判定に使えるよう、切替え後の configOptions を併せて返す。
 */
export async function applyRequestedModel(client, response, options, cwd) {
  const current = response.models?.currentModelId ?? null;
  const originalConfigOptions = response.configOptions;
  const unchanged = { model: current, configOptions: originalConfigOptions };

  const available = response.models?.availableModels?.map((model) => model.modelId) ?? [];
  let requested: string | null = options.model ?? options.defaultModel ?? null;
  if (!requested) {
    return unchanged;
  }
  const fallback = NEWEST_FALLBACKS.get(requested);
  if (fallback) {
    const selector = requested;
    requested = available.length ? pickNewestModel(available, selector) : fallback;
    if (!requested) {
      emitProgress(
        options.onProgress,
        `No model matches "${selector}"; staying on ${current ?? "the session default"}.`,
        "starting"
      );
      return unchanged;
    }
  }

  if (requested === current) {
    return unchanged;
  }

  if (available.length && !available.includes(requested)) {
    emitProgress(
      options.onProgress,
      `Model ${requested} is not available; staying on ${current ?? "the session default"}.`,
      "starting"
    );
    return unchanged;
  }

  try {
    const result = await client.request("session/set_model", { sessionId: response.sessionId, modelId: requested });
    emitProgress(options.onProgress, `Model set to ${requested}.`, "starting");
    const configOptions = readConfigOptions(result) ?? await loadConfigOptionsAfterModelSwitch(client, response, options, cwd);
    return { model: requested, configOptions };
  } catch (error) {
    if (error?.rpcCode !== RPC_METHOD_NOT_FOUND) {
      throw error;
    }
  }

  const option = findSessionConfigOption(response, "model");
  if (!option) {
    emitProgress(
      options.onProgress,
      `This Grok build exposes no model selector; staying on ${current ?? "the session default"}.`,
      "starting"
    );
    return unchanged;
  }

  const result = await applySessionConfigOption(client, response.sessionId, option, requested);
  if (!result.applied) {
    emitProgress(
      options.onProgress,
      `Model ${requested} is ${result.reason}; staying on ${current ?? "the session default"}.`,
      "starting"
    );
    return unchanged;
  }

  emitProgress(options.onProgress, `Model set to ${result.value}.`, "starting");
  return { model: result.value, configOptions: result.configOptions ?? originalConfigOptions };
}

/**
 * 推論レベルを反映する。
 * ACP に専用 RPC は無く、`thought_level` カテゴリの設定項目として扱う。
 * 明示指定（options.effort）が無ければ既定の high を狙うが、これは暗黙の既定なので、
 * 選択項目や high が無いモデルでは黙って流す。明示指定のときだけ理由を進捗へ出す。
 * 反映可否は本題（レビューや委任タスク）の成否と無関係なので、
 * 失敗しても turn を止めない。判定は切替え後の configOptions（state）で行う。
 * 理由の進捗には kind（EFFORT_NOT_APPLIED）を付け、companion が非 JSON 時だけ stderr へ 1 行出す。
 */
export const EFFORT_NOT_APPLIED = "effort-not-applied";
export async function applyRequestedEffort(client, state, options) {
  const explicit = options.effort ?? null;
  const requested = explicit ?? DEFAULT_REASONING_EFFORT;
  const report = (message) => {
    if (explicit) {
      emitProgress(options.onProgress, message, "starting", { kind: EFFORT_NOT_APPLIED });
    }
  };

  const option = findSessionConfigOption({ configOptions: state.configOptions }, "thought_level");
  if (!option) {
    report(t("diag.effort_no_selector", { effort: requested }));
    return null;
  }

  try {
    const result = await applySessionConfigOption(client, state.sessionId, option, requested);
    if (!result.applied) {
      report(result.available?.length
        ? t("diag.effort_not_offered", { effort: requested, available: result.available.join(", ") })
        : t("diag.effort_no_values", { effort: requested }));
      return null;
    }
    if (explicit || option.currentValue !== result.value) {
      emitProgress(options.onProgress, `Reasoning effort set to ${result.value}.`, "starting");
    }
    return result.value;
  } catch (error) {
    report(t("diag.effort_failed", { effort: requested, detail: error?.message ?? String(error) }));
    return null;
  }
}

/**
 * セッションを開始し、必要ならモデルと推論レベルを差し替える。
 */
export async function startSession(client, cwd, options: SessionOptions = {}) {
  const response = await client.request("session/new", {
    cwd,
    mcpServers: options.mcpServers ?? []
  });

  return configureSession(client, response, cwd, options);
}

/**
 * 保存済みのセッションを続ける。
 * `session/load` は過去の発言を通知で送り直すので、呼び出し側は通知を受け取る前に呼ぶ。
 * 応答にモデル一覧が無い版では `initialize` の一覧を使う。そこにある現在値は新しいセッションのものなので使わず、
 * 新しいセッションと同じ規則で選んだモデルを必ず設定する。
 */
export async function resumeSession(client, cwd, sessionId: string, options: SessionOptions = {}) {
  const loaded = await client.request("session/load", { sessionId, cwd, mcpServers: options.mcpServers ?? [] });
  const initial = client.initializeResult?._meta?.modelState;
  const models = loaded?.models ?? (initial ? { availableModels: initial.availableModels } : undefined);
  return configureSession(client, { ...loaded, sessionId, models }, cwd, options);
}

async function configureSession(client, response, cwd, options: SessionOptions) {
  // session/new が返す currentModelId は差し替え前の値なので、実効モデルを別に持つ。
  const applied = await applyRequestedModel(client, response, options, cwd);
  const effectiveModel = applied.model;
  const effectiveEffort = await applyRequestedEffort(
    client,
    { sessionId: response.sessionId, configOptions: applied.configOptions },
    options
  );

  return { ...response, effectiveModel, effectiveEffort };
}
