#!/usr/bin/env bun
import fs from "node:fs";
import path from "node:path";
import { resolveClaudeTranscript } from "./lib/claude-transcript.mjs";
import { COMMAND_OPTIONS, parseCompanionArgs, parseJobArgs, reviewKind, setupOutput } from "./lib/companion-logic.mjs";
import { filterRefusal } from "./lib/filter-traces.mjs";
import { readStdinIfPiped } from "./lib/fs.mjs";
import { resolveReviewTarget } from "./lib/git.mjs";
import { EFFORT_NOT_APPLIED, getGrokAuthStatus, requireGrokAvailability } from "./lib/grok.mjs";
import { t } from "./lib/i18n.mjs";
import { assertImagineAspect, assertImagineOutputAvailable, imagineBilling, referenceInstruction, resolveImageModels, resolveImagineOutput, resolveReferenceImages } from "./lib/imagine.mjs";
import { cancelCommand, resultCommand, resumeCandidateCommand, statusCommand } from "./lib/job-commands.mjs";
import { listCurrentJobs, runBackgroundJob, runForegroundJob, selectResumableTask, startBackgroundJob } from "./lib/jobs.mjs";
import { executeImagine, executeVideo } from "./lib/media-runs.mjs";
import { interpolateTemplate, loadPromptTemplate } from "./lib/prompts.mjs";
import { executeReview, executeTask, pluginRoot } from "./lib/runs.mjs";
import { openStore, readReviewGate, setReviewGate } from "./lib/state.mjs";
import { executeTransfer } from "./lib/transfer.mjs";
import { assertVideoAspect, assertVideoFrame, parseVideoDuration, parseVideoResolution, VIDEO_MEDIA, videoBilling } from "./lib/video.mjs";
import { resolveWorkspaceRoot } from "./lib/workspace.mjs";
const REVIEW_COMMANDS = ["review", "adversarial-review", "audit"];
const RESUME_TARGET = /^(?:task-[a-z0-9]+(?:-[a-z0-9]*)?|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/;
const CONTINUE_PROMPT = "Continue from the current state of this session. Pick the next highest-value step and follow through until the task is resolved.";
const usage = () => t("cli.usage");
const parse = parseCompanionArgs;
function assertEffort(options) {
    if (options.effort && !["low", "medium", "high"].includes(options.effort))
        throw new Error(t("cli.unsupported_effort"));
}
async function readRunPrompt(options, positionals, cwd) {
    const text = options["prompt-file"] ? fs.readFileSync(path.resolve(cwd, options["prompt-file"]), "utf8") : positionals.some(Boolean) ? positionals.join(" ") : await readStdinIfPiped();
    if (!text.trim())
        throw new Error(t("cli.prompt_required"));
    return text;
}
function refuseBilling(json, billing, listKey) {
    const refusal = { status: "failed", billing, [listKey]: [], error: { message: billing.notice, rpcCode: null, data: null, classification: "api-billing-required", guidance: billing.notice } };
    if (json)
        console.log(JSON.stringify(refusal, null, 2));
    else
        console.error(billing.notice);
    process.exitCode = 1;
}
function unsupported(flag, command) { throw new Error(t("cli.unsupported_option", { option: `--${flag}`, command })); }
function printExecution(execution, json) {
    console.log(json ? JSON.stringify(execution.payload, null, 2) : execution.rendered);
    if (!json)
        for (const note of execution.notes)
            console.error(note);
    if (execution.exitStatus)
        process.exitCode = execution.exitStatus;
}
function printOutput({ payload, rendered, notes = [] }, json) {
    console.log(json ? JSON.stringify(payload, null, 2) : rendered);
    if (!json)
        for (const note of notes)
            console.error(note);
}
function effortNoticeReporter(json) {
    if (json)
        return undefined;
    return (update) => { if (typeof update === "object" && update?.kind === EFFORT_NOT_APPLIED)
        console.error(update.message); };
}
async function runJob(meta, request, { background = false, json = false, wait = false }) {
    if (background && wait)
        throw new Error(t("cli.background_or_wait"));
    if (!background)
        return printExecution(await runForegroundJob(meta, (onProgress) => execute(request, onProgress), effortNoticeReporter(json)), json);
    requireGrokAvailability(meta.cwd);
    const { job } = await startBackgroundJob(meta, request);
    printOutput({ payload: { jobId: job.id, status: job.status, title: job.title, summary: job.summary }, rendered: t("job.started", { title: job.title, id: job.id }) }, json);
}
function execute(request, onProgress) {
    return request.type === "review" ? executeReview(request.review, onProgress) : executeTask(request.task, onProgress);
}
function resolveResume(options, cwd) {
    const requested = options.resume ?? options["resume-last"];
    if (!requested)
        return null;
    if (options.fresh)
        throw new Error(t("cli.resume_or_fresh"));
    return selectResumableTask(listCurrentJobs(openStore(resolveWorkspaceRoot(cwd))), typeof options.resume === "string" ? options.resume : null);
}
async function main() {
    const [command, ...argv] = process.argv.slice(2);
    if (!command || ["help", "--help", "-h"].includes(command)) {
        console.log(usage());
        return;
    }
    if (command === "setup") {
        const { options, positionals, help } = parse(argv, COMMAND_OPTIONS.setup.values, COMMAND_OPTIONS.setup.booleans);
        if (help) {
            console.log(usage());
            return;
        }
        const enable = options["enable-review-gate"];
        if (enable && options["disable-review-gate"])
            throw new Error(t("cli.enable_or_disable_gate"));
        const unknown = positionals.find((value) => value.trim());
        if (unknown)
            throw new Error(t("cli.unknown_setup_argument", { argument: unknown }));
        const cwd = path.resolve(options.cwd ?? process.cwd());
        let changed = Boolean(enable || options["disable-review-gate"]);
        let gate;
        let saveError;
        try {
            const store = openStore(resolveWorkspaceRoot(cwd));
            if (changed) {
                try {
                    setReviewGate(store, Boolean(enable));
                }
                catch (error) {
                    saveError = error.message;
                }
            }
            gate = readReviewGate(store);
        }
        catch (error) {
            if (changed)
                saveError = error.message;
            gate = { enabled: null, detail: error.message };
        }
        if (saveError !== undefined)
            changed = false;
        const error = [saveError === undefined ? null : t("cli.gate_save_failed", { detail: saveError }), saveError === gate.detail ? null : gate.detail].filter(Boolean).join(" ");
        const output = setupOutput(await getGrokAuthStatus(cwd), Boolean(options.json), process.platform, { enabled: gate.enabled, changed, ...(error ? { error } : {}) });
        console.log(output.text);
        if (output.failed)
            process.exitCode = 1;
        return;
    }
    if (command === "status") {
        const { options, reference, help } = parseJobArgs(argv, COMMAND_OPTIONS.status.values, COMMAND_OPTIONS.status.booleans);
        if (help) {
            console.log(usage());
            return;
        }
        const timeoutMs = options["timeout-ms"] === undefined ? undefined : Number(options["timeout-ms"]);
        if (timeoutMs !== undefined && (!Number.isFinite(timeoutMs) || timeoutMs < 0))
            throw new Error(t("cli.invalid_timeout"));
        printOutput(await statusCommand(path.resolve(options.cwd ?? process.cwd()), reference, { wait: options.wait, timeoutMs, all: options.all }), options.json);
        return;
    }
    if (command === "result" || command === "cancel" || command === "task-resume-candidate") {
        const { options, reference, help } = parseJobArgs(argv, COMMAND_OPTIONS.job.values, COMMAND_OPTIONS.job.booleans);
        if (help) {
            console.log(usage());
            return;
        }
        const cwd = path.resolve(options.cwd ?? process.cwd());
        printOutput(command === "result" ? resultCommand(cwd, reference) : command === "cancel" ? await cancelCommand(cwd, reference) : resumeCandidateCommand(cwd), options.json);
        return;
    }
    if (command === "task-worker") {
        const { options } = parse(argv, COMMAND_OPTIONS.taskWorker.values, COMMAND_OPTIONS.taskWorker.booleans);
        await runBackgroundJob(options.cwd, options["job-id"], execute);
        return;
    }
    if (REVIEW_COMMANDS.includes(command)) {
        const { options, positionals, help } = parse(argv, COMMAND_OPTIONS.review.values, COMMAND_OPTIONS.review.booleans);
        if (help) {
            console.log(usage());
            return;
        }
        const cwd = path.resolve(options.cwd ?? process.cwd());
        assertEffort(options);
        if (command === "audit" && options.scope !== undefined && options.scope !== "repo")
            unsupported(`scope ${options.scope}`, command);
        const review = { command: command, cwd, focus: positionals.join(" "), base: options.base, scope: command === "audit" ? "repo" : options.scope, model: options.model, effort: options.effort, language: options.language };
        if (options.background && !filterRefusal(cwd)) {
            const target = resolveReviewTarget(cwd, { base: review.base, scope: review.scope });
            if (target.mode !== "repo")
                Object.assign(review, target.mode === "branch" ? { base: target.baseRef, scope: undefined, omittedFiles: target.omittedFiles } : { base: undefined, scope: "working-tree" });
        }
        const title = `Grok ${t(reviewKind(command).labelKey)}`;
        await runJob({ kind: review.command, title, summary: review.focus || title, cwd }, { type: "review", review }, options);
        return;
    }
    if (command === "task") {
        const { options, positionals, help } = parse(argv, COMMAND_OPTIONS.task.values, COMMAND_OPTIONS.task.booleans, [], { resume: RESUME_TARGET });
        if (help) {
            console.log(usage());
            return;
        }
        const requestedCwd = path.resolve(options.cwd ?? process.cwd());
        assertEffort(options);
        const resumed = resolveResume(options, requestedCwd);
        const hasPrompt = Boolean(options["prompt-file"] || positionals.some(Boolean));
        const prompt = resumed && !hasPrompt ? (await readStdinIfPiped()).trim() || CONTINUE_PROMPT : await readRunPrompt(options, positionals, requestedCwd);
        const cwd = resumed && fs.existsSync(resumed.cwd) ? resumed.cwd : requestedCwd;
        const write = Boolean(options.write);
        const stopGate = Boolean(options["stop-gate"]);
        if (stopGate && (write || resumed || options.background))
            unsupported("stop-gate", "task --write/--resume/--background");
        const title = stopGate ? t("job.title_gate") : resumed ? t("job.title_resume") : t("job.title_task");
        await runJob({ kind: stopGate ? "stop-gate" : "task", title, summary: stopGate ? title : prompt === CONTINUE_PROMPT ? resumed.summary : prompt, cwd, write, sessionId: resumed?.sessionId }, { type: "task", task: { cwd, prompt, model: options.model, effort: options.effort, write, resumeSessionId: resumed?.sessionId, stopGate } }, options);
        return;
    }
    if (command === "transfer") {
        const { options, reference, help } = parseJobArgs(argv, COMMAND_OPTIONS.transfer.values, COMMAND_OPTIONS.transfer.booleans);
        if (help) {
            console.log(usage());
            return;
        }
        if (reference)
            throw new Error(t("cli.unexpected_argument", { argument: reference }));
        const cwd = path.resolve(options.cwd ?? process.cwd());
        assertEffort(options);
        const request = { cwd, sourcePath: resolveClaudeTranscript(cwd, options.source), model: options.model, effort: options.effort };
        printExecution(await runForegroundJob({ kind: "transfer", title: t("job.title_transfer"), summary: path.basename(request.sourcePath), cwd }, (onProgress) => executeTransfer(request, onProgress), effortNoticeReporter(options.json)), options.json);
        return;
    }
    if (command === "imagine") {
        const { options, positionals, help } = parse(argv, COMMAND_OPTIONS.imagine.values, COMMAND_OPTIONS.imagine.booleans, COMMAND_OPTIONS.imagine.lists);
        if (help) {
            console.log(usage());
            return;
        }
        for (const flag of ["resume", "resume-last", "stop-gate", "background"])
            if (options[flag])
                unsupported(flag, command);
        if (options.write)
            throw new Error(t("imagine.no_repo_write"));
        const cwd = path.resolve(options.cwd ?? process.cwd());
        assertEffort(options);
        if (options.aspect)
            assertImagineAspect(options.aspect);
        const imageModels = resolveImageModels(options, process.env);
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
        const prompt = interpolateTemplate(loadPromptTemplate(pluginRoot, "imagine"), { USER_REQUEST: request, ASPECT_INSTRUCTION: aspectInstruction, REFERENCE_INSTRUCTION: referenceInstruction(references) });
        printExecution(await runForegroundJob({ kind: "imagine", title: t("job.title_imagine"), summary: request, cwd }, (onProgress) => executeImagine({ cwd, prompt, model: options.model, effort: options.effort, destination, billing, imageModels }, onProgress), effortNoticeReporter(options.json)), options.json);
        return;
    }
    if (command === "video") {
        const { options, positionals, help } = parse(argv, COMMAND_OPTIONS.video.values, COMMAND_OPTIONS.video.booleans);
        if (help) {
            console.log(usage());
            return;
        }
        for (const flag of ["resume", "resume-last", "stop-gate", "background"])
            if (options[flag])
                unsupported(flag, command);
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
            options.aspect ? `- aspect_ratio: "${options.aspect}"` : "- aspect_ratio: the value that matches the pinned frame image",
            ...(firstFrame ? [`- first_frame: ${JSON.stringify(firstFrame)}`] : []),
            ...(lastFrame ? [`- last_frame: ${JSON.stringify(lastFrame)}`] : [])
        ].join("\n");
        const prompt = interpolateTemplate(loadPromptTemplate(pluginRoot, "video"), { USER_REQUEST: request, TOOL_ARGUMENTS: toolArguments });
        printExecution(await runForegroundJob({ kind: "video", title: t("job.title_video"), summary: request, cwd }, (onProgress) => executeVideo({ cwd, prompt, model: options.model, effort: options.effort, destination, billing, requestedVideo: { duration, resolution, aspect: options.aspect ?? null, firstFrame, lastFrame } }, onProgress), effortNoticeReporter(options.json)), options.json);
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
