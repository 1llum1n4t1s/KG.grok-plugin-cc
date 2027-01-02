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

export const DEFAULT_REASONING_EFFORT = "high";

export function emitProgress(onProgress: ProgressReporter, message: string, phase: string | null = null, extra: Partial<ProgressUpdate> = {}) {
  if (typeof onProgress !== "function") {
    return;
  }
  onProgress({ message, phase, ...extra });
}

const RPC_METHOD_NOT_FOUND = -32601;

export function findSessionConfigOption(response, category) {
  const configOptions = Array.isArray(response?.configOptions) ? response.configOptions : [];
  return configOptions.find((option) => option?.category === category) ?? null;
}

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
    configOptions = Array.isArray(result?.configOptions) ? result.configOptions : null;
  }
  return { applied: true, value, reason: null, configOptions };
}

function readConfigOptions(response) {
  return Array.isArray(response?.configOptions) ? response.configOptions : null;
}

async function loadConfigOptionsAfterModelSwitch(client, response, options, cwd) {
  try {
    const loaded = await client.request("session/load", {
      sessionId: response.sessionId,
      cwd,
      mcpServers: options.mcpServers ?? []
    });
    return readConfigOptions(loaded) ?? [];
  } catch {
    return [];
  }
}

export const NEWEST_DEFAULT = "newest";
const NEWEST_FALLBACKS = new Map([[NEWEST_DEFAULT, "grok-4.7"], ["latest", "grok-4.7"], ["fast", "grok-4.7-build-fast"]]);

const VERSIONED_MODEL = /^grok-(\d+(?:\.\d+)?)(-build-fast)?$/;

export function pickNewestModel(available: string[], selector: string): string | null {
  const candidates = available.flatMap((id) => {
    const match = VERSIONED_MODEL.exec(id);
    return match ? [{ id, version: Number(match[1]), fast: Boolean(match[2]) }] : [];
  }).filter(({ fast }) => selector === NEWEST_DEFAULT || fast === (selector === "fast"));
  candidates.sort((a, b) => b.version - a.version || Number(b.fast) - Number(a.fast));
  return candidates[0]?.id ?? null;
}

export function selectDefaultModel(available: string[], current: string | null, requested: string | null = null): string | null {
  const wanted = requested ?? NEWEST_DEFAULT;
  if (NEWEST_FALLBACKS.has(wanted)) return pickNewestModel(available, wanted) ?? current;
  return available.includes(wanted) ? wanted : current;
}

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

export async function startSession(client, cwd, options: SessionOptions = {}) {
  const response = await client.request("session/new", {
    cwd,
    mcpServers: options.mcpServers ?? []
  });

  return configureSession(client, response, cwd, options);
}

export async function resumeSession(client, cwd, sessionId: string, options: SessionOptions = {}) {
  const loaded = await client.request("session/load", { sessionId, cwd, mcpServers: options.mcpServers ?? [] });
  const initial = client.initializeResult?._meta?.modelState;
  const models = loaded?.models ?? (initial ? { availableModels: initial.availableModels } : undefined);
  return configureSession(client, { ...loaded, sessionId, models }, cwd, options);
}

async function configureSession(client, response, cwd, options: SessionOptions) {
  const applied = await applyRequestedModel(client, response, options, cwd);
  const effectiveModel = applied.model;
  const effectiveEffort = await applyRequestedEffort(
    client,
    { sessionId: response.sessionId, configOptions: applied.configOptions },
    options
  );

  return { ...response, effectiveModel, effectiveEffort };
}
