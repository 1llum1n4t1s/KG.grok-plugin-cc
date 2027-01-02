import { parseArgs, splitRawArgumentString } from "./args.mjs";
import { GROK_INSTALL_COMMANDS, missingGrokDetail } from "./grok.mjs";
import { t } from "./i18n.mjs";
import { normalizeLanguageTag } from "./language.mjs";
import { createBoundary, loadPromptTemplate, interpolateTemplate } from "./prompts.mjs";

export const MODEL_ALIASES = { reasoning: "grok-4.20-0309-reasoning", multi: "grok-4.20-multi-agent-0309", build: "grok-build-0.1" };

export const SHORT_ALIASES = { C: "cwd", m: "model" };

export const COMMAND_OPTIONS = {
  setup: { values: ["cwd"], booleans: ["json", "enable-review-gate", "disable-review-gate"] },
  status: { values: ["cwd", "timeout-ms"], booleans: ["json", "wait", "all"] },
  job: { values: ["cwd"], booleans: ["json"] },
  taskWorker: { values: ["cwd", "job-id"], booleans: [] },
  review: { values: ["base", "scope", "model", "effort", "cwd", "language"], booleans: ["json", "background", "wait"] },
  task: { values: ["model", "effort", "cwd", "prompt-file"], booleans: ["json", "write", "resume", "resume-last", "fresh", "stop-gate", "background", "wait"] },
  transfer: { values: ["cwd", "source", "model", "effort"], booleans: ["json"] },
  imagine: { values: ["model", "effort", "cwd", "prompt-file", "output", "aspect", "image-model", "image-edit-model"], booleans: ["json", "write", "allow-api-billing", "resume", "resume-last", "fresh", "stop-gate", "background", "wait"], lists: ["image"] },
  video: { values: ["model", "effort", "cwd", "prompt-file", "output", "duration", "resolution", "aspect", "first-frame", "last-frame"], booleans: ["json", "write", "allow-api-billing", "resume", "resume-last", "fresh", "stop-gate", "background", "wait"] }
};

const ALL_OPTION_NAMES = new Set(Object.values(COMMAND_OPTIONS).flatMap((spec) => [...spec.values, ...spec.booleans, ..."lists" in spec ? spec.lists : []].map((name) => `--${name}`)));

export function resolveModel(value) { return MODEL_ALIASES[value] ?? value; }

function splitCompanionArgv(argv: string[], known: Set<string>): { args: string[]; wholeBody: boolean } {
  if (argv.length !== 1) return { args: argv, wholeBody: false };
  const text = argv[0]!.trim();
  const firstWord = (text.split(/\s/, 1)[0] ?? "").replace(/=.*$/s, "");
  if (known.has(firstWord)) return { args: splitRawArgumentString(argv[0]), wholeBody: false };
  return { args: argv, wholeBody: /\s/.test(text) };
}

export function parseCompanionArgs<V extends string, B extends string, L extends string = never>(argv: string[], values: V[], booleans: B[], lists: L[] = [], optionalValues: Record<string, RegExp> = {}) {
  const known = new Set<string>([...values, ...booleans, ...lists].map(name => `--${name}`).concat(Object.keys(SHORT_ALIASES).map(name => `-${name}`)));
  const { args, wholeBody } = splitCompanionArgv(argv, known);
  const onUnknownOption = (token: string) => {
    const name = token.split("=", 1)[0]!;
    if (!wholeBody && ALL_OPTION_NAMES.has(name)) throw new Error(t("cli.option_not_accepted", { option: name }));
  };
  const parsed = parseArgs(args, { valueOptions: values, booleanOptions: booleans, listOptions: lists, aliasMap: SHORT_ALIASES, optionalValues, stopAtFirstPositional: true, onUnknownOption });
  const help = parsed.positionals.length === 1 && ["--help", "-h"].includes(parsed.positionals[0]) && args.at(-2) !== "--";
  return { ...parsed, help };
}

export function parseJobArgs<V extends string, B extends string>(argv: string[], values: V[], booleans: B[]) {
  const args = argv.length === 1 ? splitRawArgumentString(argv[0]) : argv;
  const { options, positionals } = parseArgs(args, { valueOptions: values, booleanOptions: booleans, aliasMap: SHORT_ALIASES });
  const help = positionals.some((value) => value === "--help" || value === "-h");
  const unexpected = positionals.find((value, index) => index > 0 || value.startsWith("-"));
  if (unexpected && !help) throw new Error(t("cli.unexpected_argument", { argument: unexpected }));
  return { options, reference: positionals[0] ?? "", help };
}

export function setupGuidance(status, platform = process.platform) {
  if (status.reason === "grok-missing") {
    if (status.availability?.reason === "bad-cwd") return t("err.cwd_unusable", { path: status.availability.detail });
    if (status.availability?.reason === "missing-agent-stdio") return t("setup.update_grok");
    if (status.availability?.reason === "not-installed") {
      const install = platform === "win32" ? GROK_INSTALL_COMMANDS.windows : GROK_INSTALL_COMMANDS.unix;
      return t("setup.install_grok", { command: install });
    }
  }
  if (status.reason === "not-authenticated") return t("setup.authenticate");
  if (status.reason === "sign-in-rejected") return t("diag.auth_rejected");
  return null;
}

export const gateLabel = (enabled: boolean | null, detail = "") => enabled === null ? t("job.gate_unknown", { detail }) : enabled ? t("job.gate_enabled") : t("job.gate_disabled");

export function setupOutput(status, json, platform = process.platform, reviewGate: { enabled: boolean | null; changed: boolean; error?: string } | null = null) {
  const guidance = setupGuidance(status, platform);
  const report = { ...status, ...(guidance ? { guidance } : {}), ...(reviewGate ? { reviewGateEnabled: reviewGate.enabled, reviewGateChanged: reviewGate.changed, ...(reviewGate.error ? { reviewGateError: reviewGate.error } : {}) } : {}) };
  const missingDetail = missingGrokDetail(status.availability);
  const failure = status.detail ?? (missingDetail ? `${status.reason} (${missingDetail})` : status.reason);
  const message = status.authenticated && !status.turnStopUnconfirmed ? t("setup.authenticated", { method: status.method }) : status.authenticated ? t("setup.incomplete") : t("setup.failed", { detail: failure });
  const details: string[] = [];
  if (status.authenticated && status.availableModels?.length) {
    details.push(t("setup.models", { models: status.availableModels.join(", ") }));
    if (status.defaultModel) details.push(t("setup.default_model", { model: status.defaultModel }));
  }
  if (status.authenticated && status.planUsage) {
    details.push(status.planUsage.available ? `${t("setup.plan_usage")}\n${status.planUsage.text}` : t("setup.plan_usage_unavailable"));
  }
  if (reviewGate) {
    details.push(gateLabel(reviewGate.enabled, reviewGate.error));
    if (reviewGate.enabled !== null && reviewGate.error) details.push(reviewGate.error);
  }
  const text = json ? JSON.stringify(report, null, 2) : [message, ...(status.turnStopUnconfirmed ? [t("diag.stop_unconfirmed")] : []), ...(guidance ? [guidance] : []), ...details].join("\n");
  return { text, failed: !status.authenticated || Boolean(status.turnStopUnconfirmed) || Boolean(reviewGate && (reviewGate.enabled === null || reviewGate.error)) };
}

export function errorDiagnostic(error) {
  if (!error) return null;
  const data = error.data?.data ?? null;
  const signInRejected = error.classification === "sign-in-rejected";
  const usageExhausted = data?.http_status === 402 && typeof data.message === "string" && /usage balance exhausted/i.test(data.message);
  return { message: error.message, rpcCode: error.rpcCode ?? null, data,
    ...(usageExhausted ? { classification: "usage-balance-exhausted", guidance: t("diag.usage_exhausted") } : {}),
    ...(signInRejected ? { classification: "sign-in-rejected", guidance: t("diag.auth_rejected") } : {}) };
}

export function imagineEntitlementDiagnostic(result, diagnostic, entitlement: boolean) {
  if (diagnostic?.classification || !entitlement) return diagnostic;
  return { message: result.error?.message ?? result.finalMessage ?? t("diag.image_entitlement"), rpcCode: result.error?.rpcCode ?? null, data: diagnostic?.data ?? null,
    classification: "image-entitlement-missing", guidance: t("diag.image_entitlement") };
}

export function videoPrivacyDiagnostic(result, diagnostic, blocked: boolean) {
  if (diagnostic?.classification || !blocked) return diagnostic;
  return { message: result.error?.message ?? (result.finalMessage || t("video.zdr_blocked")), rpcCode: result.error?.rpcCode ?? null, data: diagnostic?.data ?? null,
    classification: "video-zdr-blocked", guidance: t("video.zdr_blocked") };
}

export function imagineFinalDiagnostic(
  { result, diagnostic, entitlement, turnFailed, savedCount, rejectedCount, copyFailure, video = false, unsavedPath = null }:
  { result; diagnostic; entitlement: boolean; turnFailed: boolean; savedCount: number; rejectedCount: number; copyFailure: string | null; video?: boolean; unsavedPath?: string | null }
) {
  const untrusted = () => video ? t("video.untrusted_path") : t("imagine.untrusted_path");
  const missing = () => video ? t("video.no_video") : t("imagine.no_image");
  let next = diagnostic;
  if (!savedCount && rejectedCount && !next?.classification) {
    next = { ...(next ?? { message: untrusted(), rpcCode: null, data: null }), classification: video ? "untrusted-video-path" : "untrusted-image-path", guidance: untrusted() };
  }
  const succeeded = !turnFailed && !entitlement && savedCount > 0;
  if (unsavedPath && !next?.guidance) {
    const left = video ? t("video.left_in_session", { path: unsavedPath }) : t("imagine.left_in_session", { path: unsavedPath });
    next = { ...(next ?? { message: result.error?.message ?? left, rpcCode: null, data: null }), guidance: left };
  }
  if (!succeeded && !next?.guidance && !result.error) {
    next = { ...(next ?? { message: missing(), rpcCode: null, data: null }), guidance: savedCount ? undefined : missing() };
  }
  if (succeeded && copyFailure && !next) {
    next = { message: copyFailure, rpcCode: null, data: null, classification: "image-copy-incomplete",
      guidance: t("imagine.partial_copy", { saved: savedCount, detail: copyFailure }) };
  }
  return { diagnostic: next, succeeded, status: succeeded ? "completed" : "failed" };
}

export function turnIncomplete(result) {
  return result.status !== "completed" || result.stopReason !== "end_turn" || result.turnStopUnconfirmed || result.permissionDenials.length;
}

export function emptyAnswerDiagnostic(result) {
  if (turnIncomplete(result) || result.finalMessage.trim()) return null;
  return { message: t("cli.no_output"), rpcCode: null, data: null, classification: "empty-answer", guidance: t("diag.empty_answer") };
}

export function* turnDiagnosticLines(diagnostic, result, { explainIncomplete = false, errorShown = false } = {}) {
  if (diagnostic?.rpcCode != null) yield t("diag.rpc_error", { code: diagnostic.rpcCode });
  if (diagnostic?.guidance) yield diagnostic.guidance;
  if (result.turnStopUnconfirmed) yield t("diag.stop_unconfirmed");
  if (!explainIncomplete || !turnIncomplete(result)) return;
  if (result.status !== "completed" || result.stopReason !== "end_turn") yield t("diag.turn_incomplete", { status: result.status ?? t("render.unknown"), stopReason: result.stopReason ?? t("render.unknown") });
  if (result.error?.message && !errorShown) yield t("diag.turn_error", { message: result.error.message });
  if (result.permissionDenials.length) yield t("diag.permission_denied", { count: result.permissionDenials.length });
}

export function displayTargetLabel(target) {
  if (target.mode === "repo") return t("review.target.repo");
  if (target.mode === "branch") return t("review.target.branch", { base: target.baseRef });
  return t("review.target.working_tree");
}

export function languageRule(language, focus) {
  const fields = "every human-readable field (summary, finding titles and bodies, recommendations, next steps)";
  if (language) {
    return `Write ${fields} in the language identified by the BCP 47 tag "${normalizeLanguageTag(language)}".`;
  }
  return focus ? `Write ${fields} in the same language as the user focus above.` : `Write ${fields} in English.`;
}

export function reviewKind(command) {
  if (command === "audit") return { name: "Audit", labelKey: "review.kind.audit" } as const;
  if (command === "adversarial-review") return { name: "Adversarial Review", labelKey: "review.kind.adversarial_review" } as const;
  return { name: "Review", labelKey: "review.kind.review" } as const;
}

export function buildReviewPrompt(root: string, command: string, { focus, language, target, context }: { focus: string; language?: string; target: { label: string }; context: { collectionGuidance: string; content: string } }) {
  return interpolateTemplate(loadPromptTemplate(root, command), { REVIEW_KIND: reviewKind(command).name, TARGET_LABEL: target.label,
    USER_FOCUS: focus.trim() ? focus : (command === "audit" ? "Map the architecture and trace the highest-risk execution paths, trust boundaries, failure paths, concurrency, and tests." : "No extra focus provided."),
    REVIEW_COLLECTION_GUIDANCE: context.collectionGuidance, RESPONSE_LANGUAGE_RULE: languageRule(language, focus.trim()), REVIEW_INPUT: context.content, BOUNDARY: createBoundary(context.content) });
}
