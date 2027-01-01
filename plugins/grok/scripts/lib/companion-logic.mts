// companion の判断ロジック（引数の解釈、モデル別名、診断、レビュープロンプトの組み立て）。
// I/O を持たず、main の配線から切り離して速いテストで確かめられるようにする。
import { parseArgs, splitRawArgumentString } from "./args.mjs";
import { GROK_INSTALL_COMMANDS, missingGrokDetail } from "./grok.mjs";
import { t } from "./i18n.mjs";
import { normalizeLanguageTag } from "./language.mjs";
import { loadPromptTemplate, interpolateTemplate } from "./prompts.mjs";

// `latest` と `fast` は、モデル一覧から最新版を選ぶ指定としてセッション側（session-config.mts）が解決する。
export const MODEL_ALIASES = { reasoning: "grok-4.20-0309-reasoning", multi: "grok-4.20-multi-agent-0309", build: "grok-build-0.1" };

// 短いオプションの別名。parseArgs の aliasMap と、互換分割で既知とみなす `-C` / `-m` の
// 両方をこの 1 つの定義から導出し、片方だけ更新される食い違いを防ぐ。
export const SHORT_ALIASES = { C: "cwd", m: "model" };

export function resolveModel(value) { return MODEL_ALIASES[value] ?? value; }

export function parseCompanionArgs<V extends string, B extends string, L extends string = never>(argv: string[], values: V[], booleans: B[], lists: L[] = [], optionalValues: Record<string, RegExp> = {}) {
  // 旧ホストは `--language ja --wait "focus"` のような生の引数列を 1 引数で渡すため、
  // 先頭語がこのコマンドの既知オプションである単一引数だけ互換分割する。
  // 通常の依頼文・focus（`- [ ] 箇条書き` など `-` で始まる文も含む）を 1 引数で受けた場合は
  // 第二のシェル解析をせず、引用符・連続空白・改行を原文のまま保持する（codex-runtime 契約）。
  const known = new Set<string>([...values, ...booleans, ...lists].map(name => `--${name}`).concat(Object.keys(SHORT_ALIASES).map(name => `-${name}`)));
  const firstWord = argv.length === 1 ? (argv[0].trimStart().split(/\s/, 1)[0] ?? "").replace(/=.*$/s, "") : "";
  const args = argv.length === 1 && known.has(firstWord) ? splitRawArgumentString(argv[0]) : argv;
  const parsed = parseArgs(args, { valueOptions: values, booleanOptions: booleans, listOptions: lists, aliasMap: SHORT_ALIASES, optionalValues, stopAtFirstPositional: true });
  // オプション以外が `--help` / `-h` だけのときに限りヘルプの要求とみなす。
  // 後ろに本文が続くとき（`--help の説明を直して` など）と `--` の後ろは本文のまま扱う。
  const help = parsed.positionals.length === 1 && ["--help", "-h"].includes(parsed.positionals[0]) && args.at(-2) !== "--";
  return { ...parsed, help };
}

/** status・result・cancel の引数。本文を取らないので、コマンド定義が 1 引数で渡した列も分け、id の前後どちらのオプションも受け取る。 */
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

export const gateLabel = (enabled: boolean) => enabled ? t("job.gate_enabled") : t("job.gate_disabled");

// setup の出力（--json は整形済みレポート、通常は 1 行目の結果と補足行）と、失敗扱いにするかを決める。
// reviewGate は、このワークスペースの停止時レビューの状態。
export function setupOutput(status, json, platform = process.platform, reviewGate: { enabled: boolean; changed: boolean } | null = null) {
  const guidance = setupGuidance(status, platform);
  const report = { ...status, ...(guidance ? { guidance } : {}), ...(reviewGate ? { reviewGateEnabled: reviewGate.enabled, reviewGateChanged: reviewGate.changed } : {}) };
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
  if (reviewGate) details.push(gateLabel(reviewGate.enabled));
  const text = json ? JSON.stringify(report, null, 2) : [message, ...(status.turnStopUnconfirmed ? [t("diag.stop_unconfirmed")] : []), ...(guidance ? [guidance] : []), ...details].join("\n");
  return { text, failed: !status.authenticated || Boolean(status.turnStopUnconfirmed) };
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

// imagine 診断の第 1 段。RPC 分類が無く、画像権限が欠けているときだけ image-entitlement-missing にする。
export function imagineEntitlementDiagnostic(result, diagnostic, entitlement: boolean) {
  if (diagnostic?.classification || !entitlement) return diagnostic;
  return { message: result.error?.message ?? result.finalMessage ?? t("diag.image_entitlement"), rpcCode: result.error?.rpcCode ?? null, data: diagnostic?.data ?? null,
    classification: "image-entitlement-missing", guidance: t("diag.image_entitlement") };
}

// video の第 1 段。プライバシー設定（ZDR）の拒否は利用者にしか直せないため固有の分類にする。
export function videoPrivacyDiagnostic(result, diagnostic, blocked: boolean) {
  if (diagnostic?.classification || !blocked) return diagnostic;
  return { message: result.error?.message ?? (result.finalMessage || t("video.zdr_blocked")), rpcCode: result.error?.rpcCode ?? null, data: diagnostic?.data ?? null,
    classification: "video-zdr-blocked", guidance: t("video.zdr_blocked") };
}

// imagine 診断の最終段（コピー後）。優先順は RPC 分類 → 画像権限（第 1 段）→ 信頼できないパス → 画像なし → コピー途中の失敗。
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
  // 生成済みでコピーしていない出力があるときは「無い」と言わず、残っている場所を伝える。
  if (unsavedPath && !next?.guidance) {
    const left = video ? t("video.left_in_session", { path: unsavedPath }) : t("imagine.left_in_session", { path: unsavedPath });
    next = { ...(next ?? { message: result.error?.message ?? left, rpcCode: null, data: null }), guidance: left };
  }
  if (!succeeded && !next?.guidance && !result.error) {
    next = { ...(next ?? { message: missing(), rpcCode: null, data: null }), guidance: savedCount ? undefined : missing() };
  }
  // 1 枚以上保存できていれば成功のまま、途中で打ち切った理由を診断に残す。
  if (succeeded && copyFailure && !next) {
    next = { message: copyFailure, rpcCode: null, data: null, classification: "image-copy-incomplete",
      guidance: t("imagine.partial_copy", { saved: savedCount, detail: copyFailure }) };
  }
  return { diagnostic: next, succeeded, status: succeeded ? "completed" : "failed" };
}

// review / task 共通のターン未完了判定。
// permissionDenials は意図的に `?.` を付けない（未定義なら例外になる従来の挙動を保つ）。
// review 側は parseError を先に短絡評価するため、この関数を呼ぶ位置も変えないこと。
export function turnIncomplete(result) {
  return result.status !== "completed" || result.stopReason !== "end_turn" || result.turnStopUnconfirmed || result.permissionDenials.length;
}

// 正常に終わったのに回答が空の task。頼んだ結果が無いので成功にしない。編集だけが残っている場合があるため確認を促す。
export function emptyAnswerDiagnostic(result) {
  if (turnIncomplete(result) || result.finalMessage.trim()) return null;
  return { message: t("cli.no_output"), rpcCode: null, data: null, classification: "empty-answer", guidance: t("diag.empty_answer") };
}

// 非 JSON 出力時の stderr 診断の行。順序（RPC コード、利用枠案内、停止未確認）は表示契約なので保つ。
// 呼び出し側が 1 行ずつ出せるようジェネレーターにして、途中で例外になっても先の行は出る従来の挙動を保つ。
// explainIncomplete は review 以外で使う（review は render 側で状態と停止理由を表示する）。
// 未完了の理由は既存行の後ろに足し、--json なしでも終了コード 1 の原因を追えるようにする。
export function* turnDiagnosticLines(diagnostic, result, { explainIncomplete = false, errorShown = false } = {}) {
  if (diagnostic?.rpcCode != null) yield t("diag.rpc_error", { code: diagnostic.rpcCode });
  if (diagnostic?.guidance) yield diagnostic.guidance;
  if (result.turnStopUnconfirmed) yield t("diag.stop_unconfirmed");
  if (!explainIncomplete || !turnIncomplete(result)) return;
  // 拒否のみ・停止未確認のみで状態が completed/end_turn のときは、矛盾する「完了しなかった」行を出さない。
  if (result.status !== "completed" || result.stopReason !== "end_turn") yield t("diag.turn_incomplete", { status: result.status ?? t("render.unknown"), stopReason: result.stopReason ?? t("render.unknown") });
  if (result.error?.message && !errorShown) yield t("diag.turn_error", { message: result.error.message });
  if (result.permissionDenials.length) yield t("diag.permission_denied", { count: result.permissionDenials.length });
}

// target.label は AI 向けプロンプト（英語固定）に入る。利用者向けの見出しは mode と baseRef から表示言語で作る。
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

// reviewName は AI 向けプロンプト（英語固定）、labelKey は利用者向けの見出し（表示言語の辞書キー）。
export function reviewKind(command) {
  if (command === "audit") return { name: "Audit", labelKey: "review.kind.audit" } as const;
  if (command === "adversarial-review") return { name: "Adversarial Review", labelKey: "review.kind.adversarial_review" } as const;
  return { name: "Review", labelKey: "review.kind.review" } as const;
}

// review / adversarial-review / audit のプロンプトを組み立てる。
export function buildReviewPrompt(root: string, command: string, { focus, language, target, context }: { focus: string; language?: string; target: { label: string }; context: { collectionGuidance: string; content: string } }) {
  return interpolateTemplate(loadPromptTemplate(root, command), { REVIEW_KIND: reviewKind(command).name, TARGET_LABEL: target.label,
    USER_FOCUS: focus.trim() ? focus : (command === "audit" ? "Map the architecture and trace the highest-risk execution paths, trust boundaries, failure paths, concurrency, and tests." : "No extra focus provided."),
    REVIEW_COLLECTION_GUIDANCE: context.collectionGuidance, RESPONSE_LANGUAGE_RULE: languageRule(language, focus.trim()), REVIEW_INPUT: context.content });
}
