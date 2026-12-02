#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildReviewPrompt, displayTargetLabel, errorDiagnostic, parseCompanionArgs, resolveModel, reviewKind, setupOutput, turnDiagnosticLines, turnIncomplete } from "./lib/companion-logic.mjs";
import { readStdinIfPiped } from "./lib/fs.mjs";
import { collectReviewContext, resolveReviewTarget } from "./lib/git.mjs";
import { EFFORT_NOT_APPLIED, getGrokAuthStatus, parseStructuredOutput, readOutputSchema, runGrokImagine, runGrokReview, runGrokTurn } from "./lib/grok.mjs";
import { assertImagineAspect, copySessionImages, imagineBilling, isMissingImageEntitlement, partitionSessionImages, resolveImageModels, resolveImagineOutput, withImageModelEnv } from "./lib/imagine.mjs";
import { t } from "./lib/i18n.mjs";
import { loadPromptTemplate, interpolateTemplate } from "./lib/prompts.mjs";
import { renderReviewResult, validateReviewResultShape } from "./lib/render.mjs";
const root = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
// 人が読むヘルプは表示言語の辞書から引く（オプション名・識別子は全言語で同じ）。
const usage = () => t("cli.usage");
const parse = parseCompanionArgs;
const model = resolveModel;
// task / imagine 共通の入力検査。呼ぶ順序（無効フラグ → cwd → effort → プロンプト）は挙動なので保つ。
function assertEffort(options) {
    if (options.effort && !["low", "medium", "high"].includes(options.effort))
        throw new Error(t("cli.unsupported_effort"));
}
// --prompt-file（cwd 基準）→ 位置引数 → パイプ標準入力の順で選び、空なら失敗にする。
async function readRunPrompt(options, positionals, cwd) {
    const text = options["prompt-file"] ? fs.readFileSync(path.resolve(cwd, options["prompt-file"]), "utf8") : positionals.length ? positionals.join(" ") : await readStdinIfPiped();
    if (!text.trim())
        throw new Error(t("cli.prompt_required"));
    return text;
}
function disabled(name) { throw new Error(t("cli.disabled", { name })); }
// 非 JSON 出力時の stderr 診断。stdout の本文を出した後に呼ぶ。行の内容と順序は turnDiagnosticLines が決める。
// main().catch 側の停止未確認表示は別経路なのでここへ統合しない。
function reportTurnDiagnostics(diagnostic, result, options = {}) {
    for (const line of turnDiagnosticLines(diagnostic, result, options))
        console.error(line);
}
// 明示した --effort が適用できなかったときの理由だけを、非 JSON 時に stderr へ 1 行出す。
// 他の進捗は出さない。セッション開始時に出るため、本文や reportTurnDiagnostics より前になる。
function effortNoticeReporter(json) {
    if (json)
        return undefined;
    return (update) => { if (typeof update === "object" && update?.kind === EFFORT_NOT_APPLIED)
        console.error(update.message); };
}
async function main() {
    const [command, ...argv] = process.argv.slice(2);
    if (!command || ["help", "--help", "-h"].includes(command)) {
        console.log(usage());
        return;
    }
    if (["status", "result", "cancel", "state-lock", "task-resume-candidate"].includes(command))
        disabled(command);
    if (command === "setup") {
        const { options, positionals } = parse(argv, ["cwd"], ["json", "enable-review-gate", "disable-review-gate"]);
        if (options["enable-review-gate"] || options["disable-review-gate"])
            disabled("automatic review gate");
        if (positionals.length)
            throw new Error(t("cli.unknown_setup_argument", { argument: positionals[0] }));
        const status = await getGrokAuthStatus(path.resolve(options.cwd ?? process.cwd()));
        const output = setupOutput(status, Boolean(options.json));
        console.log(output.text);
        if (output.failed)
            process.exitCode = 1;
        return;
    }
    if (["review", "adversarial-review", "audit"].includes(command)) {
        const { options, positionals } = parse(argv, ["base", "scope", "model", "cwd", "language"], ["json", "background", "wait"]);
        if (options.background)
            disabled("--background");
        const cwd = path.resolve(options.cwd ?? process.cwd());
        const focus = positionals.join(" ");
        const target = resolveReviewTarget(cwd, { base: options.base, scope: command === "audit" ? "repo" : options.scope });
        const context = collectReviewContext(cwd, target);
        // プロンプトは AI 向け（英語固定）、reviewLabel は利用者向けの見出し（表示言語）。
        const reviewLabel = t(reviewKind(command).labelKey);
        const prompt = buildReviewPrompt(root, command, { focus, language: options.language, target, context });
        const result = await runGrokReview(context.repoRoot, { instructions: prompt, model: model(options.model), outputSchema: readOutputSchema(path.join(root, "schemas", "review-output.schema.json")) });
        const parsed = parseStructuredOutput(result.reviewText, { status: result.status, stopReason: result.stopReason, error: result.error?.message ?? null, failureMessage: result.error?.message ?? result.stderr });
        if (!parsed.parseError)
            parsed.parseError = validateReviewResultShape(parsed.parsed);
        parsed.permissionDenials = result.permissionDenials;
        const incomplete = parsed.parseError || turnIncomplete(result) || parsed.parsed?.verdict === "incomplete";
        if (incomplete && parsed.parsed && !parsed.parseError)
            parsed.parsed.verdict = "incomplete";
        const diagnostic = errorDiagnostic(result.error);
        console.log(options.json ? JSON.stringify({ ...result, error: diagnostic, result: parsed.parseError ? null : parsed.parsed, parseError: parsed.parseError }, null, 2) : renderReviewResult(parsed, { reviewLabel, targetLabel: displayTargetLabel(target), reasoningSummary: result.reasoningSummary }));
        if (!options.json)
            reportTurnDiagnostics(diagnostic, result);
        if (incomplete)
            process.exitCode = 1;
        return;
    }
    if (command === "task") {
        const { options, positionals } = parse(argv, ["model", "effort", "cwd", "prompt-file"], ["json", "write", "resume", "resume-last", "fresh", "stop-gate", "background", "wait"]);
        for (const flag of ["resume", "resume-last", "stop-gate", "background"])
            if (options[flag])
                disabled(`--${flag}`);
        const cwd = path.resolve(options.cwd ?? process.cwd());
        assertEffort(options);
        const prompt = await readRunPrompt(options, positionals, cwd);
        const result = await runGrokTurn(cwd, { prompt, model: model(options.model), effort: options.effort, readOnly: !options.write, onProgress: effortNoticeReporter(options.json) });
        const diagnostic = errorDiagnostic(result.error);
        console.log(options.json ? JSON.stringify({ ...result, error: diagnostic }, null, 2) : result.finalMessage || result.error?.message || result.stderr || t("cli.no_output"));
        if (!options.json)
            reportTurnDiagnostics(diagnostic, result, { explainIncomplete: true, errorShown: !result.finalMessage });
        if (turnIncomplete(result))
            process.exitCode = 1;
        return;
    }
    if (command === "imagine") {
        const { options, positionals } = parse(argv, ["model", "effort", "cwd", "prompt-file", "output", "aspect", "image-model", "image-edit-model"], ["json", "write", "allow-api-billing", "resume", "resume-last", "fresh", "stop-gate", "background", "wait"]);
        for (const flag of ["resume", "resume-last", "stop-gate", "background"])
            if (options[flag])
                disabled(`--${flag}`);
        if (options.write)
            throw new Error(t("imagine.no_repo_write"));
        const cwd = path.resolve(options.cwd ?? process.cwd());
        assertEffort(options);
        if (options.aspect)
            assertImagineAspect(options.aspect);
        const requestedImageModel = resolveImageModels(options, process.env);
        const request = await readRunPrompt(options, positionals, cwd);
        const destination = resolveImagineOutput(cwd, options.output);
        const billing = imagineBilling(process.env, Boolean(options["allow-api-billing"]));
        if (!billing.allowed) {
            const refusal = { status: "failed", billing, images: [], error: { message: billing.notice, rpcCode: null, data: null, classification: "api-billing-required", guidance: billing.notice } };
            if (options.json)
                console.log(JSON.stringify(refusal, null, 2));
            else
                console.error(billing.notice);
            process.exitCode = 1;
            return;
        }
        const aspectInstruction = options.aspect
            ? `Set aspect_ratio to "${options.aspect}" on the image tool.`
            : "Set aspect_ratio only when the user request names one.";
        const prompt = interpolateTemplate(loadPromptTemplate(root, "imagine"), { USER_REQUEST: request, ASPECT_INSTRUCTION: aspectInstruction });
        const result = await runGrokImagine(cwd, { prompt, model: model(options.model), effort: options.effort, onProgress: effortNoticeReporter(options.json), env: withImageModelEnv(process.env, requestedImageModel) });
        const entitlementText = [result.error?.message, result.toolFailureText].filter(Boolean).join("\n");
        const entitlement = isMissingImageEntitlement(entitlementText);
        let diagnostic = errorDiagnostic(result.error);
        if (!diagnostic?.classification && entitlement) {
            diagnostic = { message: result.error?.message ?? result.finalMessage ?? t("diag.image_entitlement"), rpcCode: result.error?.rpcCode ?? null, data: diagnostic?.data ?? null,
                classification: "image-entitlement-missing", guidance: t("diag.image_entitlement") };
        }
        const turnFailed = turnIncomplete(result);
        const partitioned = turnFailed || entitlement ? { accepted: [], rejected: [] } : partitionSessionImages(result.imagePaths ?? [], process.env, result.sessionId);
        // セッション外のパスはコピーしないが、同じ結果にあるセッション画像までは捨てない。
        const copied = !turnFailed && !entitlement && partitioned.accepted.length
            ? copySessionImages(partitioned.accepted, destination, cwd) : { saved: [], failure: null };
        const images = copied.saved;
        if (!images.length && partitioned.rejected.length && !diagnostic?.classification) {
            diagnostic = { ...(diagnostic ?? { message: t("imagine.untrusted_path"), rpcCode: null, data: null }), classification: "untrusted-image-path", guidance: t("imagine.untrusted_path") };
        }
        const succeeded = !turnFailed && !entitlement && images.length > 0;
        if (!succeeded && !diagnostic?.guidance && !result.error) {
            diagnostic = { ...(diagnostic ?? { message: t("imagine.no_image"), rpcCode: null, data: null }), guidance: images.length ? undefined : t("imagine.no_image") };
        }
        // 1 枚以上保存できていれば成功のまま、途中で打ち切った理由を診断に残す。
        if (succeeded && copied.failure && !diagnostic) {
            diagnostic = { message: copied.failure, rpcCode: null, data: null, classification: "image-copy-incomplete",
                guidance: t("imagine.partial_copy", { saved: images.length, detail: copied.failure }) };
        }
        const status = succeeded ? "completed" : "failed";
        const turn = { ...result };
        delete turn.imagePaths;
        delete turn.toolFailureText;
        if (options.json)
            console.log(JSON.stringify({ ...turn, status, error: diagnostic, billing, requestedImageModel, images, ...(partitioned.rejected.length ? { ignoredPaths: partitioned.rejected } : {}) }, null, 2));
        else {
            const lines = [billing.notice];
            if (images.length)
                lines.push(...images.map((image) => t("imagine.saved", { path: image.saved })));
            else
                lines.push(result.finalMessage || result.error?.message || t("imagine.no_image"));
            console.log(lines.join("\n"));
            reportTurnDiagnostics(diagnostic, result, { explainIncomplete: true, errorShown: !images.length && !result.finalMessage });
        }
        if (!succeeded)
            process.exitCode = 1;
        return;
    }
    throw new Error(`${t("cli.unknown_command", { command })}\n${usage()}`);
}
main().catch(error => {
    console.error(error?.message ?? String(error));
    if (error?.turnStopUnconfirmed)
        console.error(t("diag.stop_unconfirmed"));
    process.exitCode = 1;
});
