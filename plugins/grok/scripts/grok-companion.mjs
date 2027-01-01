#!/usr/bin/env bun
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildReviewPrompt, displayTargetLabel, emptyAnswerDiagnostic, errorDiagnostic, imagineEntitlementDiagnostic, imagineFinalDiagnostic, parseCompanionArgs, resolveModel, reviewKind, setupOutput, turnDiagnosticLines, turnIncomplete, videoPrivacyDiagnostic } from "./lib/companion-logic.mjs";
import { readStdinIfPiped } from "./lib/fs.mjs";
import { collectReviewContext, resolveReviewTarget } from "./lib/git.mjs";
import { EFFORT_NOT_APPLIED, getGrokAuthStatus, parseStructuredOutput, readOutputSchema, runGrokImagine, runGrokReview, runGrokTurn, runGrokVideo } from "./lib/grok.mjs";
import { assertImagineAspect, assertImagineOutputAvailable, copySessionImages, findSessionFiles, IMAGE_MEDIA, imagineBilling, isMissingImageEntitlement, partitionSessionImages, referenceInstruction, resolveImageModels, resolveImagineOutput, resolveReferenceImages, withImageModelEnv } from "./lib/imagine.mjs";
import { assertVideoAspect, assertVideoFrame, isVideoPrivacyRefusal, parseVideoDuration, parseVideoResolution, VIDEO_MEDIA, videoBilling } from "./lib/video.mjs";
import { t } from "./lib/i18n.mjs";
import { loadPromptTemplate, interpolateTemplate } from "./lib/prompts.mjs";
import { renderReviewResult, validateReviewResultShape } from "./lib/render.mjs";
const root = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
// 人が読むヘルプは表示言語の辞書から引く（オプション名・識別子は全言語で同じ）。
const usage = () => t("cli.usage");
const parse = parseCompanionArgs;
const model = resolveModel;
// レビュー系 / task / imagine / video 共通の入力検査。呼ぶ順序（無効フラグ → cwd → effort → プロンプト）は挙動なので保つ。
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
// imagine / video 共通の、API 課金が許可されていないときの結果。
function refuseBilling(json, billing, listKey) {
    const refusal = { status: "failed", billing, [listKey]: [], error: { message: billing.notice, rpcCode: null, data: null, classification: "api-billing-required", guidance: billing.notice } };
    if (json)
        console.log(JSON.stringify(refusal, null, 2));
    else
        console.error(billing.notice);
    process.exitCode = 1;
}
// imagine / video 共通の結果出力と終了コード。
function reportMedia({ json, result, status, succeeded, diagnostic, billing, saved, noOutput, extra, notes = [] }) {
    const turn = { ...result };
    delete turn.imagePaths;
    delete turn.toolFailureText;
    if (json)
        console.log(JSON.stringify({ ...turn, status, error: diagnostic, billing, ...extra }, null, 2));
    else {
        const lines = [billing.notice];
        if (saved.length)
            lines.push(...saved.map((item) => t("imagine.saved", { path: item.saved })));
        else
            lines.push(result.finalMessage || result.error?.message || noOutput);
        console.log(lines.join("\n"));
        reportTurnDiagnostics(diagnostic, result, { explainIncomplete: true, errorShown: !saved.length && !result.finalMessage });
        for (const note of notes)
            console.error(note);
    }
    if (!succeeded)
        process.exitCode = 1;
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
        const { options, positionals, help } = parse(argv, ["cwd"], ["json", "enable-review-gate", "disable-review-gate"]);
        if (help) {
            console.log(usage());
            return;
        }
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
        const { options, positionals, help } = parse(argv, ["base", "scope", "model", "effort", "cwd", "language"], ["json", "background", "wait"]);
        if (help) {
            console.log(usage());
            return;
        }
        if (options.background)
            disabled("--background");
        const cwd = path.resolve(options.cwd ?? process.cwd());
        assertEffort(options);
        const focus = positionals.join(" ");
        const target = resolveReviewTarget(cwd, { base: options.base, scope: command === "audit" ? "repo" : options.scope });
        const context = collectReviewContext(cwd, target);
        // プロンプトは AI 向け（英語固定）、reviewLabel は利用者向けの見出し（表示言語）。
        const reviewLabel = t(reviewKind(command).labelKey);
        const prompt = buildReviewPrompt(root, command, { focus, language: options.language, target, context });
        const result = await runGrokReview(context.repoRoot, { instructions: prompt, model: model(options.model), effort: options.effort, onProgress: effortNoticeReporter(options.json), outputSchema: readOutputSchema(path.join(root, "schemas", "review-output.schema.json")) });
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
        const { options, positionals, help } = parse(argv, ["model", "effort", "cwd", "prompt-file"], ["json", "write", "resume", "resume-last", "fresh", "stop-gate", "background", "wait"]);
        if (help) {
            console.log(usage());
            return;
        }
        for (const flag of ["resume", "resume-last", "stop-gate", "background"])
            if (options[flag])
                disabled(`--${flag}`);
        const cwd = path.resolve(options.cwd ?? process.cwd());
        assertEffort(options);
        const prompt = await readRunPrompt(options, positionals, cwd);
        const result = await runGrokTurn(cwd, { prompt, model: model(options.model), effort: options.effort, readOnly: !options.write, onProgress: effortNoticeReporter(options.json) });
        const empty = emptyAnswerDiagnostic(result);
        const diagnostic = empty ?? errorDiagnostic(result.error);
        console.log(options.json ? JSON.stringify({ ...result, ...(empty ? { status: "failed" } : {}), error: diagnostic }, null, 2) : result.finalMessage.trim() && result.finalMessage || result.error?.message || result.stderr || t("cli.no_output"));
        if (!options.json)
            reportTurnDiagnostics(diagnostic, result, { explainIncomplete: true, errorShown: !result.finalMessage });
        if (empty || turnIncomplete(result))
            process.exitCode = 1;
        return;
    }
    if (command === "imagine") {
        const { options, positionals, help } = parse(argv, ["model", "effort", "cwd", "prompt-file", "output", "aspect", "image-model", "image-edit-model"], ["json", "write", "allow-api-billing", "resume", "resume-last", "fresh", "stop-gate", "background", "wait"], ["image"]);
        if (help) {
            console.log(usage());
            return;
        }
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
        const references = resolveReferenceImages(cwd, options.image ?? []);
        const request = await readRunPrompt(options, positionals, cwd);
        const destination = resolveImagineOutput(cwd, options.output);
        const billing = imagineBilling(process.env, Boolean(options["allow-api-billing"]));
        if (!billing.allowed)
            return refuseBilling(options.json, billing, "images");
        assertImagineOutputAvailable(destination);
        const aspectInstruction = options.aspect
            ? `Set aspect_ratio to "${options.aspect}" on the image tool.`
            : "Set aspect_ratio only when the user request names one.";
        const prompt = interpolateTemplate(loadPromptTemplate(root, "imagine"), { USER_REQUEST: request, ASPECT_INSTRUCTION: aspectInstruction, REFERENCE_INSTRUCTION: referenceInstruction(references) });
        const result = await runGrokImagine(cwd, { prompt, model: model(options.model), effort: options.effort, onProgress: effortNoticeReporter(options.json), env: withImageModelEnv(process.env, requestedImageModel) });
        const entitlementText = [result.error?.message, result.toolFailureText].filter(Boolean).join("\n");
        const entitlement = isMissingImageEntitlement(entitlementText);
        const initialDiagnostic = imagineEntitlementDiagnostic(result, errorDiagnostic(result.error), entitlement);
        const turnFailed = turnIncomplete(result);
        const partitioned = turnFailed || entitlement ? { accepted: [], rejected: [] } : partitionSessionImages(result.imagePaths ?? [], process.env, result.sessionId);
        // セッション外のパスはコピーしないが、同じ結果にあるセッション画像までは捨てない。
        let copied = { saved: [], failure: null };
        if (partitioned.accepted.length) {
            try {
                copied = copySessionImages(partitioned.accepted, destination, cwd);
            }
            // 生成済みの画像を作り直させないよう、保存に失敗しても元の場所を伝える。
            catch (error) {
                throw new Error([error?.message ?? String(error), ...partitioned.accepted.map((file) => t("imagine.left_in_session", { path: file }))].join("\n"), { cause: error });
            }
        }
        const images = copied.saved;
        // 未完了ターンはコピーしないが、生成済みの画像は場所を伝える。パスの報告前に打ち切られた場合はセッションを見る。
        // 途中でコピーを打ち切ったときは、残りの画像の場所を伝える。
        let unsaved = partitioned.accepted.slice(images.length);
        if (turnFailed && !entitlement) {
            // 報告の前に打ち切られた分もあるので、報告されたパスとセッション内のファイルを合わせる。
            const reported = partitionSessionImages(result.imagePaths ?? [], process.env, result.sessionId).accepted;
            const files = [...reported, ...findSessionFiles(process.env, result.sessionId, IMAGE_MEDIA).accepted];
            unsaved = [...new Map(files.map((file) => [fs.realpathSync.native(file), file])).values()];
        }
        const { diagnostic, succeeded, status } = imagineFinalDiagnostic({ result, diagnostic: initialDiagnostic, entitlement, turnFailed,
            savedCount: images.length, rejectedCount: partitioned.rejected.length, copyFailure: copied.failure, unsavedPath: turnFailed ? unsaved[0] ?? null : null });
        reportMedia({ json: options.json, result, status, succeeded, diagnostic, billing, saved: images,
            noOutput: unsaved.length ? t("imagine.left_in_session", { path: unsaved[0] }) : t("imagine.no_image"),
            extra: { requestedImageModel, images, ...(unsaved.length ? { unsavedPaths: unsaved } : {}), ...(partitioned.rejected.length ? { ignoredPaths: partitioned.rejected } : {}) },
            // 診断の案内と同じ行は繰り返さない。
            notes: unsaved.map((file) => t("imagine.left_in_session", { path: file })).filter((note) => note !== diagnostic?.guidance) });
        return;
    }
    if (command === "video") {
        const { options, positionals, help } = parse(argv, ["model", "effort", "cwd", "prompt-file", "output", "duration", "resolution", "aspect", "first-frame", "last-frame"], ["json", "write", "allow-api-billing", "resume", "resume-last", "fresh", "stop-gate", "background", "wait"]);
        if (help) {
            console.log(usage());
            return;
        }
        for (const flag of ["resume", "resume-last", "stop-gate", "background"])
            if (options[flag])
                disabled(`--${flag}`);
        if (options.write)
            throw new Error(t("video.no_repo_write"));
        const cwd = path.resolve(options.cwd ?? process.cwd());
        assertEffort(options);
        if (options.aspect)
            assertVideoAspect(options.aspect);
        const duration = parseVideoDuration(options.duration);
        const resolution = parseVideoResolution(options.resolution);
        const firstFrame = assertVideoFrame(cwd, "--first-frame", options["first-frame"]);
        const lastFrame = assertVideoFrame(cwd, "--last-frame", options["last-frame"]);
        // reference_to_video は参照素材が無いと生成できないため、利用枠を使う前に止める。
        if (!firstFrame && !lastFrame)
            throw new Error(t("video.frame_required"));
        const request = await readRunPrompt(options, positionals, cwd);
        const destination = resolveImagineOutput(cwd, options.output, VIDEO_MEDIA);
        const billing = videoBilling(process.env, Boolean(options["allow-api-billing"]));
        if (!billing.allowed)
            return refuseBilling(options.json, billing, "videos");
        assertImagineOutputAvailable(destination);
        const toolArguments = [
            `- duration: ${duration}`,
            `- resolution_name: "${resolution}"`,
            // aspect_ratio はツールの必須引数。
            options.aspect ? `- aspect_ratio: "${options.aspect}"` : "- aspect_ratio: the value that matches the pinned frame image",
            ...(firstFrame ? [`- first_frame: ${JSON.stringify(firstFrame)}`] : []),
            ...(lastFrame ? [`- last_frame: ${JSON.stringify(lastFrame)}`] : [])
        ].join("\n");
        const prompt = interpolateTemplate(loadPromptTemplate(root, "video"), { USER_REQUEST: request, TOOL_ARGUMENTS: toolArguments });
        const result = await runGrokVideo(cwd, { prompt, model: model(options.model), effort: options.effort, onProgress: effortNoticeReporter(options.json) });
        const found = findSessionFiles(process.env, result.sessionId, VIDEO_MEDIA);
        const privacy = !found.accepted.length && isVideoPrivacyRefusal([result.error?.message, result.toolFailureText].filter(Boolean).join("\n"));
        const initialDiagnostic = videoPrivacyDiagnostic(result, errorDiagnostic(result.error), privacy);
        const turnFailed = turnIncomplete(result);
        // 1 回の呼び出しで保存するのは 1 本だけ。
        const [first, ...extras] = found.accepted;
        let copied = { saved: [], failure: null };
        if (!turnFailed && first) {
            try {
                copied = copySessionImages([first], destination, cwd, VIDEO_MEDIA);
            }
            // 生成済みの動画を作り直させないよう、保存に失敗しても元の場所を伝える。
            catch (error) {
                throw new Error([error?.message ?? String(error), ...found.accepted.map((file) => t("video.left_in_session", { path: file }))].join("\n"), { cause: error });
            }
        }
        const videos = copied.saved;
        let { diagnostic, succeeded, status } = imagineFinalDiagnostic({ result, diagnostic: initialDiagnostic, entitlement: privacy, turnFailed,
            savedCount: videos.length, rejectedCount: found.rejected.length, copyFailure: copied.failure, video: true, unsavedPath: turnFailed ? first ?? null : null });
        if (succeeded && extras.length && !diagnostic) {
            const guidance = t("video.extra_outputs", { count: extras.length });
            diagnostic = { message: guidance, rpcCode: null, data: null, classification: "video-extra-outputs", guidance };
        }
        const unsaved = turnFailed ? found.accepted : [];
        const ignored = [...(turnFailed ? [] : extras), ...found.rejected];
        reportMedia({ json: options.json, result, status, succeeded, diagnostic, billing, saved: videos, noOutput: unsaved.length ? t("video.left_in_session", { path: first }) : t("video.no_video"),
            extra: { requestedVideo: { duration, resolution, aspect: options.aspect ?? null, firstFrame, lastFrame }, videos,
                ...(unsaved.length ? { unsavedPaths: unsaved } : {}), ...(ignored.length ? { ignoredPaths: ignored } : {}) },
            // 診断の案内と同じ行は繰り返さない。
            notes: unsaved.map((file) => t("video.left_in_session", { path: file })).filter((note) => note !== diagnostic?.guidance) });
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
