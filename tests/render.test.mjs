import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { renderCancel, renderJobStatus, renderStatus, renderStoredResult } from "../plugins/grok/scripts/lib/job-render.mjs";
import { renderReviewResult, validateReviewResultShape } from "../plugins/grok/scripts/lib/render.mjs";
process.env.GROK_PLUGIN_LANGUAGE = "en";
function finding(overrides = {}) {
    return {
        severity: "high", title: "Title", body: "Body", file: "a.ts",
        line_start: 1, line_end: 2, confidence: 0.5, recommendation: "Fix it", ...overrides
    };
}
function result(overrides = {}) {
    return { verdict: "needs-attention", summary: "Summary", findings: [finding()], next_steps: ["Next"], ...overrides };
}
const META = { reviewLabel: "Review", targetLabel: "branch diff" };
describe("validateReviewResultShape", () => {
    describe("a valid result", () => {
        it("a result with one finding and one next step", () => {
            assert.equal(validateReviewResultShape(result()), null);
        });
        it("a result with no findings and no next steps", () => {
            assert.equal(validateReviewResultShape(result({ findings: [], next_steps: [] })), null);
        });
        it("the approve verdict", () => {
            assert.equal(validateReviewResultShape(result({ verdict: "approve" })), null);
        });
        it("the incomplete verdict", () => {
            assert.equal(validateReviewResultShape(result({ verdict: "incomplete" })), null);
        });
        it("an empty recommendation", () => {
            assert.equal(validateReviewResultShape(result({ findings: [finding({ recommendation: "" })] })), null);
        });
        it("a one-line range and the lowest confidence", () => {
            assert.equal(validateReviewResultShape(result({ findings: [finding({ line_start: 1, line_end: 1, confidence: 0 })] })), null);
        });
        it("the highest confidence", () => {
            assert.equal(validateReviewResultShape(result({ findings: [finding({ confidence: 1 })] })), null);
        });
        it("every severity", () => {
            const findings = ["critical", "high", "medium", "low"].map((severity) => finding({ severity }));
            assert.equal(validateReviewResultShape(result({ findings })), null);
        });
    });
    describe("the top-level value", () => {
        it("null", () => {
            assert.equal(validateReviewResultShape(null), "Expected a top-level JSON object.");
        });
        it("an array", () => {
            assert.equal(validateReviewResultShape([]), "Expected a top-level JSON object.");
        });
        it("a string", () => {
            assert.equal(validateReviewResultShape("approve"), "Expected a top-level JSON object.");
        });
        it("an unexpected property", () => {
            assert.equal(validateReviewResultShape(result({ extra: 1 })), "Unexpected property in review result.");
        });
    });
    describe("verdict", () => {
        it("a missing verdict", () => {
            const data = result();
            delete data.verdict;
            assert.equal(validateReviewResultShape(data), "Missing string `verdict`.");
        });
        it("a blank verdict", () => {
            assert.equal(validateReviewResultShape(result({ verdict: "  " })), "Missing string `verdict`.");
        });
        it("a verdict that is not a string", () => {
            assert.equal(validateReviewResultShape(result({ verdict: 1 })), "Missing string `verdict`.");
        });
        it("a verdict outside the allowed words", () => {
            assert.equal(validateReviewResultShape(result({ verdict: "urgent" })), "Invalid `verdict`.");
        });
        it("a verdict with surrounding whitespace", () => {
            assert.equal(validateReviewResultShape(result({ verdict: " approve " })), "Invalid `verdict`.");
        });
    });
    describe("summary, findings and next_steps", () => {
        it("a missing summary", () => {
            const data = result();
            delete data.summary;
            assert.equal(validateReviewResultShape(data), "Missing string `summary`.");
        });
        it("a blank summary", () => {
            assert.equal(validateReviewResultShape(result({ summary: "\n" })), "Missing string `summary`.");
        });
        it("findings that are not an array", () => {
            assert.equal(validateReviewResultShape(result({ findings: {} })), "Missing array `findings`.");
        });
        it("next_steps that are not an array", () => {
            assert.equal(validateReviewResultShape(result({ next_steps: "Next" })), "Missing array `next_steps`.");
        });
        it("a next step that is not a string", () => {
            assert.equal(validateReviewResultShape(result({ next_steps: ["Next", 2] })), "Invalid item in `next_steps`.");
        });
        it("a blank next step", () => {
            assert.equal(validateReviewResultShape(result({ next_steps: [" "] })), "Invalid item in `next_steps`.");
        });
    });
    describe("a finding", () => {
        it("null", () => {
            assert.equal(validateReviewResultShape(result({ findings: [null] })), "Finding 1 must be an object.");
        });
        it("an array", () => {
            assert.equal(validateReviewResultShape(result({ findings: [[]] })), "Finding 1 must be an object.");
        });
        it("a bad second finding is numbered from one", () => {
            assert.equal(validateReviewResultShape(result({ findings: [finding(), "x"] })), "Finding 2 must be an object.");
        });
        it("an unexpected property", () => {
            assert.equal(validateReviewResultShape(result({ findings: [finding({ extra: 1 })] })), "Finding 1 has an unexpected property.");
        });
        for (const field of ["title", "body", "file"]) {
            it(`a blank ${field}`, () => {
                assert.equal(validateReviewResultShape(result({ findings: [finding({ [field]: " " })] })), `Finding 1 has invalid \`${field}\`.`);
            });
            it(`a missing ${field}`, () => {
                const bad = finding();
                delete bad[field];
                assert.equal(validateReviewResultShape(result({ findings: [bad] })), `Finding 1 has invalid \`${field}\`.`);
            });
        }
        it("a missing recommendation", () => {
            const bad = finding();
            delete bad.recommendation;
            assert.equal(validateReviewResultShape(result({ findings: [bad] })), "Finding 1 has invalid `recommendation`.");
        });
        it("a recommendation that is not a string", () => {
            assert.equal(validateReviewResultShape(result({ findings: [finding({ recommendation: 1 })] })), "Finding 1 has invalid `recommendation`.");
        });
        it("a severity outside the allowed words", () => {
            assert.equal(validateReviewResultShape(result({ findings: [finding({ severity: "urgent" })] })), "Finding 1 has invalid `severity`.");
        });
        it("a missing body is reported before a bad severity", () => {
            assert.equal(validateReviewResultShape(result({ findings: [{ severity: "urgent", title: "T" }] })), "Finding 1 has invalid `body`.");
        });
    });
    describe("a finding's line range", () => {
        for (const [name, overrides] of [
            ["a start of zero", { line_start: 0, line_end: 1 }],
            ["a negative start", { line_start: -1, line_end: 1 }],
            ["a fractional start", { line_start: 1.5, line_end: 2 }],
            ["a start that is a string", { line_start: "1", line_end: 2 }],
            ["a missing start", { line_start: undefined, line_end: 2 }],
            ["a fractional end", { line_start: 1, line_end: 2.5 }],
            ["an end that is a string", { line_start: 1, line_end: "2" }],
            ["a missing end", { line_start: 1, line_end: undefined }]
        ]) {
            it(name, () => {
                assert.equal(validateReviewResultShape(result({ findings: [finding(overrides)] })), "Finding 1 has invalid line range.");
            });
        }
    });
    it("a reversed range of positive integers is accepted and swapped", () => {
        const data = result({ findings: [finding({ line_start: 5, line_end: 4 })] });
        assert.equal(validateReviewResultShape(data), null);
        const rendered = renderReviewResult({ parsed: data, rawOutput: "", parseError: null }, { reviewLabel: "Review", targetLabel: "working tree diff" });
        assert.match(rendered, /:4-5/);
    });
    describe("a finding's confidence", () => {
        for (const [name, confidence] of [
            ["just below zero", -0.01],
            ["just above one", 1.01],
            ["a string", "0.5"],
            ["missing", undefined]
        ]) {
            it(name, () => {
                assert.equal(validateReviewResultShape(result({ findings: [finding({ confidence })] })), "Finding 1 has invalid `confidence`.");
            });
        }
    });
});
describe("renderReviewResult", () => {
    describe("a valid completed result", () => {
        it("one finding with a line range, a recommendation and a next step", () => {
            assert.equal(renderReviewResult({ parsed: result(), parseError: null }, META), [
                "# Grok Review",
                "",
                "Target: branch diff",
                "Verdict: needs-attention",
                "",
                "Summary",
                "",
                "Findings:",
                "- [high] Title (a.ts:1-2)",
                "  Body",
                "  Recommendation: Fix it",
                "",
                "Next steps:",
                "- Next",
                ""
            ].join("\n"));
        });
        it("no findings and no next steps", () => {
            assert.equal(renderReviewResult({ parsed: result({ verdict: "approve", findings: [], next_steps: [] }), parseError: null }, META), [
                "# Grok Review",
                "",
                "Target: branch diff",
                "Verdict: approve",
                "",
                "Summary",
                "",
                "No material findings.",
                ""
            ].join("\n"));
        });
        it("findings in severity order, equal severities in input order", () => {
            const findings = [
                finding({ severity: "low", title: "L" }), finding({ severity: "high", title: "H1" }),
                finding({ severity: "critical", title: "C" }), finding({ severity: "high", title: "H2" }),
                finding({ severity: "medium", title: "M" })
            ];
            const output = renderReviewResult({ parsed: result({ findings }), parseError: null }, META);
            assert.deepStrictEqual([...output.matchAll(/^- \[\w+\] (\w+) \(/gm)].map((match) => match[1]), ["C", "H1", "H2", "M", "L"]);
        });
        it("a status of completed", () => {
            const output = renderReviewResult({ parsed: result({ findings: [] }), status: "completed", parseError: null }, META);
            assert.match(output, /^No material findings\.$/m);
        });
        it("trims the text fields", () => {
            const parsed = result({
                verdict: "approve", summary: "  Padded  ", next_steps: ["  step  "],
                findings: [finding({ title: " T ", body: " B ", file: " f.ts ", recommendation: " R " })]
            });
            assert.equal(renderReviewResult({ parsed, parseError: null }, META), [
                "# Grok Review",
                "",
                "Target: branch diff",
                "Verdict: approve",
                "",
                "Padded",
                "",
                "Findings:",
                "- [high] T (f.ts:1-2)",
                "  B",
                "  Recommendation: R",
                "",
                "Next steps:",
                "- step",
                ""
            ].join("\n"));
        });
        it("leaves the input unchanged", () => {
            const parsed = result({ findings: [finding({ severity: "low" }), finding({ severity: "critical" })] });
            const original = structuredClone(parsed);
            renderReviewResult({ parsed, parseError: null }, META);
            assert.deepStrictEqual(parsed, original);
        });
    });
    describe("a finding's location", () => {
        it("a single line", () => {
            const output = renderReviewResult({ parsed: result({ findings: [finding({ line_start: 7, line_end: 7 })] }), parseError: null }, META);
            assert.match(output, /^- \[high\] Title \(a\.ts:7\)$/m);
        });
        it("a range of lines", () => {
            const output = renderReviewResult({ parsed: result({ findings: [finding({ line_start: 7, line_end: 9 })] }), parseError: null }, META);
            assert.match(output, /^- \[high\] Title \(a\.ts:7-9\)$/m);
        });
    });
    describe("an empty recommendation", () => {
        it("a finding with no recommendation", () => {
            const output = renderReviewResult({ parsed: result({ findings: [finding({ recommendation: "  " })] }), parseError: null }, META);
            assert.doesNotMatch(output, /Recommendation:/);
        });
    });
    describe("permission denials on a valid result", () => {
        it("kept denials are listed", () => {
            const output = renderReviewResult({ parsed: result({ findings: [], next_steps: [] }), permissionDenials: ["  denied A ", "denied B"], parseError: null }, META);
            assert.match(output, /^No material findings\.\n\nPermission denials:\n- denied A\n- denied B\n$/m);
        });
        it("blank and non-string denials are dropped", () => {
            const output = renderReviewResult({ parsed: result({ findings: [], next_steps: [] }), permissionDenials: ["", "  ", 3, null], parseError: null }, META);
            assert.doesNotMatch(output, /Permission denials:/);
        });
        it("denials that are not an array", () => {
            const output = renderReviewResult({ parsed: result({ findings: [], next_steps: [] }), permissionDenials: "denied", parseError: null }, META);
            assert.doesNotMatch(output, /Permission denials:/);
        });
        it("denials come before the next steps", () => {
            const output = renderReviewResult({ parsed: result(), permissionDenials: ["denied"], parseError: null }, META);
            assert.match(output, /- denied\n\nNext steps:\n- Next\n$/);
        });
    });
    describe("an incomplete verdict", () => {
        it("no findings", () => {
            const output = renderReviewResult({ parsed: result({ verdict: "incomplete", findings: [], next_steps: [] }), parseError: null }, META);
            assert.equal(output, [
                "# Grok Review",
                "",
                "Target: branch diff",
                "Verdict: incomplete",
                "",
                "Summary",
                "",
                "Review incomplete; this result must not be treated as approval.",
                "",
                "No verified findings; inspection is incomplete.",
                ""
            ].join("\n"));
        });
        it("some findings", () => {
            const output = renderReviewResult({ parsed: result({ verdict: "incomplete" }), parseError: null }, META);
            assert.match(output, /^Review incomplete; this result must not be treated as approval\.\n\nFindings:\n- \[high\]/m);
        });
        it("an unfinished run with a stop reason and an error", () => {
            const output = renderReviewResult({
                parsed: result({ verdict: "incomplete", findings: [], next_steps: [] }),
                status: "failed", stopReason: "max_tokens", error: "boom", parseError: null
            }, META);
            assert.match(output, /^Review incomplete; this result must not be treated as approval\.\n\nStop reason: max_tokens\n\nError: boom\n\nNo verified findings; inspection is incomplete\.\n$/m);
        });
        it("an unfinished run with neither a stop reason nor an error", () => {
            const output = renderReviewResult({
                parsed: result({ verdict: "incomplete", findings: [], next_steps: [] }), status: "failed", parseError: null
            }, META);
            assert.match(output, /^Stop reason: unknown\n\nNo verified findings; inspection is incomplete\.\n$/m);
        });
        it("a completed run does not print a stop reason", () => {
            const output = renderReviewResult({
                parsed: result({ verdict: "incomplete", findings: [] }), status: "completed", stopReason: "end_turn", parseError: null
            }, META);
            assert.doesNotMatch(output, /Stop reason:/);
        });
    });
    describe("an unfinished run with a valid result", () => {
        it("an approve verdict renders like a completed one (today)", () => {
            const output = renderReviewResult({
                parsed: result({ verdict: "approve", findings: [], next_steps: [] }), status: "failed", stopReason: "max_tokens", parseError: null
            }, META);
            assert.equal(output, "# Grok Review\n\nTarget: branch diff\nVerdict: approve\n\nSummary\n\nNo material findings.\n");
        });
    });
    describe("no parsed result", () => {
        it("a parse error without raw output", () => {
            assert.equal(renderReviewResult({ parsed: null, parseError: "Unexpected token" }, META), [
                "# Grok Review",
                "",
                "Grok did not return valid structured JSON.",
                "",
                "- Parse error: Unexpected token",
                ""
            ].join("\n"));
        });
        it("a parse error with raw output", () => {
            assert.equal(renderReviewResult({ parsed: null, parseError: "bad", rawOutput: "not json" }, META), [
                "# Grok Review",
                "",
                "Grok did not return valid structured JSON.",
                "",
                "- Parse error: bad",
                "",
                "Raw final message:",
                "",
                "```text",
                "not json",
                "```",
                ""
            ].join("\n"));
        });
        it("a completed status", () => {
            const output = renderReviewResult({ parsed: null, status: "completed", parseError: "bad" }, META);
            assert.match(output, /^Grok did not return valid structured JSON\.$/m);
        });
        it("permission denials are listed", () => {
            const output = renderReviewResult({ parsed: null, parseError: "bad", permissionDenials: ["denied"] }, META);
            assert.match(output, /- Parse error: bad\n\nPermission denials:\n- denied\n$/);
        });
        it("reasoning from the meta wins over the parsed result", () => {
            const output = renderReviewResult({ parsed: null, parseError: "bad", reasoningSummary: ["from result"] }, { ...META, reasoningSummary: ["from meta"] });
            assert.match(output, /\n\nReasoning:\n- from meta\n$/);
        });
        it("reasoning falls back to the parsed result", () => {
            const output = renderReviewResult({ parsed: null, parseError: "bad", reasoningSummary: ["from result"] }, META);
            assert.match(output, /\n\nReasoning:\n- from result\n$/);
        });
        it("an empty reasoning list", () => {
            const output = renderReviewResult({ parsed: null, parseError: "bad", reasoningSummary: [] }, META);
            assert.doesNotMatch(output, /Reasoning:/);
        });
    });
    describe("an unfinished run without a parsed result", () => {
        it("a stop reason and an error", () => {
            assert.equal(renderReviewResult({ parsed: null, status: "failed", stopReason: "cancelled", error: "boom" }, META), [
                "# Grok Review",
                "",
                "Target: branch diff",
                "Review incomplete; Grok stopped before returning a final structured result.",
                "Stop reason: cancelled",
                "Error: boom",
                ""
            ].join("\n"));
        });
        it("no stop reason and no error", () => {
            assert.equal(renderReviewResult({ parsed: null, status: "failed" }, META), [
                "# Grok Review",
                "",
                "Target: branch diff",
                "Review incomplete; Grok stopped before returning a final structured result.",
                "Stop reason: unknown",
                ""
            ].join("\n"));
        });
        it("partial output", () => {
            const output = renderReviewResult({ parsed: null, status: "failed", rawOutput: "half" }, META);
            assert.match(output, /\n\nPartial message:\n\n```text\nhalf\n```\n$/);
        });
    });
    describe("an unfinished run with a malformed result", () => {
        it("takes the unfinished layout, not the shape error", () => {
            const output = renderReviewResult({ parsed: { verdict: "approve" }, status: "failed", stopReason: "max_tokens", rawOutput: "raw" }, META);
            assert.equal(output, [
                "# Grok Review",
                "",
                "Target: branch diff",
                "Review incomplete; Grok stopped before returning a final structured result.",
                "Stop reason: max_tokens",
                "",
                "Partial message:",
                "",
                "```text",
                "raw",
                "```",
                ""
            ].join("\n"));
        });
    });
    describe("a malformed result from a finished run", () => {
        it("a missing field", () => {
            assert.equal(renderReviewResult({ parsed: { verdict: "approve", summary: "Looks fine." }, parseError: null }, META), [
                "# Grok Review",
                "",
                "Target: branch diff",
                "Grok returned JSON with an unexpected review shape.",
                "",
                "- Validation error: Missing array `findings`.",
                ""
            ].join("\n"));
        });
        it("raw output and permission denials", () => {
            const output = renderReviewResult({ parsed: { verdict: "approve" }, status: "completed", rawOutput: "raw", permissionDenials: ["denied"], parseError: null }, META);
            assert.match(output, /- Validation error: Missing string `summary`\.\n\nPermission denials:\n- denied\n\nRaw final message:\n\n```text\nraw\n```\n$/);
        });
        it("reasoning from the meta", () => {
            const output = renderReviewResult({ parsed: { verdict: "approve" }, parseError: null }, { ...META, reasoningSummary: ["step one", "step two"] });
            assert.match(output, /\n\nReasoning:\n- step one\n- step two\n$/);
        });
        it("reasoning falls back to the parsed result", () => {
            const output = renderReviewResult({ parsed: { verdict: "approve" }, reasoningSummary: ["from result"], parseError: null }, META);
            assert.match(output, /\n\nReasoning:\n- from result\n$/);
        });
    });
});
describe("job status display", () => {
    it("drops control characters and makes bidirectional characters visible", () => {
        const dirty = "a\u001b[31mb\u0007c\u202Ed\u2066e\u200Ff\u061Cg";
        const job = { id: "task-1", kind: "rescue", status: "failed", title: dirty, summary: dirty, errorMessage: `${dirty}!`, phase: dirty, elapsed: null, duration: null,
            sessionId: dirty, resumeCommand: dirty, logFile: dirty, write: false, progress: [dirty] };
        const running = { ...job, status: "running" };
        for (const output of [
            renderStatus({ reviewGateEnabled: null, reviewGateError: dirty, running: [running], latestFinished: job, recent: [job] }),
            renderJobStatus(job), renderStoredResult(job, null), renderCancel({ job })
        ]) {
            assert.doesNotMatch(output, /[\u0000-\u0009\u000B-\u001F\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/);
            assert.match(output, /\\u202e/);
        }
    });
});
describe("raw Grok output in a code block", () => {
    it("uses a fence longer than any backtick run in the output", () => {
        const rawOutput = "before\n````\nafter";
        const output = renderReviewResult({ parsed: null, rawOutput, parseError: "x" }, META);
        assert.ok(output.includes(`\`\`\`\`\`text\n${rawOutput}\n\`\`\`\`\``), output);
    });
});
