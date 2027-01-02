process.env.GROK_PLUGIN_LANGUAGE = "en";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import test from "node:test";
import { GROK_INSTALL_COMMANDS, grokMissingMessage } from "../plugins/grok/scripts/lib/grok.mjs";
import { errorDiagnostic, imagineEntitlementDiagnostic, imagineFinalDiagnostic, parseCompanionArgs, setupGuidance, setupOutput, turnDiagnosticLines } from "../plugins/grok/scripts/lib/companion-logic.mjs";
const VALUES = ["cwd", "model", "language"];
const BOOLEANS = ["json", "wait"];
const parse = (argv) => parseCompanionArgs(argv, VALUES, BOOLEANS);
test("parseCompanionArgs: 既知オプションで始まる 1 引数は分割する", () => {
    const { options, positionals } = parse(["--language ja --wait focus text"]);
    assert.equal(options.language, "ja");
    assert.equal(options.wait, true);
    assert.deepEqual(positionals, ["focus", "text"]);
});
test("parseCompanionArgs: -m の 1 引数も分割する", () => {
    assert.equal(parse(["-m fast"]).options.model, "fast");
});
test("parseCompanionArgs: - で始まる箇条書きは分割しない", () => {
    assert.deepEqual(parse(["- [ ] a  b"]).positionals, ["- [ ] a  b"]);
});
test("parseCompanionArgs: 未知のオプションで始まる 1 引数は分割しない", () => {
    assert.deepEqual(parse(["--writer note --wait"]).positionals, ["--writer note --wait"]);
});
for (const argv of [["--write", "fix"], ["--write"], ["--output=a.png", "x"], ["--wait", "--prompt-file", "p"], ["--all", "fix"], ["--scope=a b", "x"], ["--output=foo bar", "x"], ['--json --source="C:/My Files/x" --scope branch'], ["--timeout-ms=1", "x"]]) {
    test(`parseCompanionArgs: 受け付けない既知のオプションは断る ${JSON.stringify(argv)}`, () => assert.throws(() => parse(argv), /is not accepted by this command.*after --/));
}
for (const argv of [["--write is broken, fix it"], ["--write=true の扱いを直して"], ["--output=foo bar"], ["--scope is broken"], ["-- --scope x"], ["--", "--write"], ["--writer", "x"], ["--unknown=1"], ["fix", "--write"]]) {
    test(`parseCompanionArgs: 本文のままにする ${JSON.stringify(argv)}`, () => assert.deepEqual(parse(argv).positionals, argv[0] === "--" ? argv.slice(1) : argv));
}
test("parseCompanionArgs: 引用符と改行を原文のまま保つ", () => {
    assert.deepEqual(parse(['say "hi"\nbye']).positionals, ['say "hi"\nbye']);
});
test("parseCompanionArgs: 複数引数はそのまま解釈する", () => {
    const { options, positionals } = parse(["--json", "a b", "c"]);
    assert.equal(options.json, true);
    assert.deepEqual(positionals, ["a b", "c"]);
});
for (const [argv, help] of [
    [["--help"], true], [["-h"], true], [["--json", "--help"], true], [["--json --help"], true], [["--model", "fast", "-h"], true],
    [["--", "--help"], false], [["--json", "--", "-h"], false], [["--help", "me"], false], [["--help me"], false], [["fix", "--help"], false],
    [[], false]
]) {
    test(`parseCompanionArgs: ヘルプの要求か ${JSON.stringify(argv)}`, () => assert.equal(parse(argv).help, help));
}
test("parseCompanionArgs: 値の位置の --help は値の書き忘れとして断る", () => {
    assert.throws(() => parse(["--language", "--help"]), /--language/);
});
test("ヘルプの要求は Grok を起動せず使い方を出す", () => {
    const cli = fileURLToPath(new URL("../plugins/grok/scripts/grok-companion.mjs", import.meta.url));
    for (const command of ["setup", "review", "adversarial-review", "audit", "task", "imagine"]) {
        const result = spawnSync(process.execPath, ["--no-env-file", cli, command, "--help"], { encoding: "utf8", env: { ...process.env, GROK_PLUGIN_LANGUAGE: "en", PATH: "", Path: "" } });
        assert.equal(result.status, 0, result.stderr);
        assert.match(result.stdout, /^Usage: grok-companion/);
        assert.equal(result.stderr, "");
    }
});
test("setupGuidance: 対象外は null", () => {
    assert.equal(setupGuidance({ reason: "ok" }, "linux"), null);
});
test("setupGuidance: grok 未導入は Windows の導入コマンドを案内する", () => {
    const text = setupGuidance({ reason: "grok-missing", availability: { reason: "not-installed" } }, "win32");
    assert.ok(text?.includes(GROK_INSTALL_COMMANDS.windows));
});
test("setupGuidance: grok 未導入は Unix の導入コマンドを案内する", () => {
    const text = setupGuidance({ reason: "grok-missing", availability: { reason: "not-installed" } }, "linux");
    assert.ok(text?.includes(GROK_INSTALL_COMMANDS.unix));
});
test("setupGuidance: agent stdio 非対応は更新を案内する", () => {
    assert.match(setupGuidance({ reason: "grok-missing", availability: { reason: "missing-agent-stdio" } }, "linux") ?? "", /grok update/);
});
test("setupGuidance: grok-missing でも理由が不明なら null", () => {
    assert.equal(setupGuidance({ reason: "grok-missing", availability: { reason: "other" } }, "linux"), null);
});
test("setupGuidance: 未認証はログインを案内する", () => {
    assert.match(setupGuidance({ reason: "not-authenticated" }, "linux") ?? "", /grok login/);
});
test("setupOutput: 認証済みは 1 行で失敗にしない", () => {
    const out = setupOutput({ authenticated: true, method: "oauth" }, false, "linux");
    assert.equal(out.text, "Grok is authenticated (oauth).");
    assert.equal(out.failed, false);
});
test("setupOutput: 停止未確認は incomplete と補足行で失敗にする", () => {
    const out = setupOutput({ authenticated: true, method: "oauth", turnStopUnconfirmed: true }, false, "linux");
    assert.deepEqual(out.text.split("\n"), ["Grok setup check incomplete.", "Grok agent stop could not be confirmed."]);
    assert.equal(out.failed, true);
});
test("setupOutput: 未認証は詳細と案内を出して失敗にする", () => {
    const out = setupOutput({ authenticated: false, reason: "not-authenticated", detail: "no key" }, false, "linux");
    const lines = out.text.split("\n");
    assert.equal(lines[0], "Grok setup check failed: no key.");
    assert.match(lines[1], /grok login/);
    assert.equal(out.failed, true);
});
test("setupOutput: 詳細が無ければ reason を使う", () => {
    assert.equal(setupOutput({ authenticated: false, reason: "boom" }, false, "linux").text, "Grok setup check failed: boom.");
});
test("grokMissingMessage: 読める詳細だけを案内の後ろへ足す", () => {
    const message = (detail) => grokMissingMessage({ reason: "not-installed", detail });
    const base = message("not found");
    for (const detail of ["grok was not found on PATH", "\ufffd\ufffd"])
        assert.equal(message(detail), base);
    for (const detail of ["'x' is not recognized as an internal or external command,", "'x' は、内部コマンドまたは外部コマンドとして認識されていません。"]) {
        assert.equal(message(detail), `${base}\n${detail}`);
    }
});
test("setupOutput: 未導入の詳細は reason に添える", () => {
    const out = setupOutput({ authenticated: false, reason: "grok-missing", availability: { reason: "not-installed", detail: "exit 9" } }, false, "linux");
    assert.equal(out.text.split("\n")[0], "Grok setup check failed: grok-missing (exit 9).");
});
test("setupOutput: --json は案内付きの整形 JSON", () => {
    const out = setupOutput({ authenticated: false, reason: "not-authenticated" }, true, "linux");
    const parsed = JSON.parse(out.text);
    assert.equal(parsed.reason, "not-authenticated");
    assert.match(parsed.guidance, /grok login/);
    assert.equal(out.failed, true);
});
test("setupOutput: --json で案内が無ければ guidance を足さない", () => {
    assert.equal("guidance" in JSON.parse(setupOutput({ authenticated: true, method: "x" }, true, "linux").text), false);
});
test("errorDiagnostic: エラー無しは null", () => {
    assert.equal(errorDiagnostic(null), null);
});
test("errorDiagnostic: 通常のエラーは分類なし", () => {
    assert.deepEqual(errorDiagnostic({ message: "m", rpcCode: 5 }), { message: "m", rpcCode: 5, data: null });
});
test("errorDiagnostic: HTTP 402 の利用枠切れ（大小文字無視）を分類する", () => {
    const d = errorDiagnostic({ message: "m", data: { data: { http_status: 402, message: "Usage Balance Exhausted" } } });
    assert.equal(d?.classification, "usage-balance-exhausted");
    assert.match(d?.guidance ?? "", /usage balance is exhausted/);
});
test("errorDiagnostic: 402 でも別メッセージなら分類しない", () => {
    assert.equal(errorDiagnostic({ message: "m", data: { data: { http_status: 402, message: "other" } } })?.classification, undefined);
});
test("errorDiagnostic: 利用枠メッセージでも 402 以外なら分類しない", () => {
    assert.equal(errorDiagnostic({ message: "m", data: { data: { http_status: 500, message: "usage balance exhausted" } } })?.classification, undefined);
});
const imagineBase = { result: { error: null }, diagnostic: null, entitlement: false, turnFailed: false, savedCount: 0, rejectedCount: 0, copyFailure: null };
test("imagineEntitlementDiagnostic: RPC 分類が先に付いていればそのまま返す", () => {
    const diagnostic = { message: "m", rpcCode: 1, data: null, classification: "usage-balance-exhausted", guidance: "g" };
    assert.equal(imagineEntitlementDiagnostic({ error: { message: "m" } }, diagnostic, true), diagnostic);
});
test("imagineEntitlementDiagnostic: 画像権限が無ければ分類を付ける", () => {
    const d = imagineEntitlementDiagnostic({ error: { message: "denied", rpcCode: 7 } }, { message: "denied", rpcCode: 7, data: null }, true);
    assert.equal(d?.classification, "image-entitlement-missing");
    assert.equal(d?.rpcCode, 7);
    assert.ok(d?.guidance);
});
test("imagineFinalDiagnostic: 信頼できないパスだけなら untrusted-image-path", () => {
    const out = imagineFinalDiagnostic({ ...imagineBase, rejectedCount: 1 });
    assert.equal(out.diagnostic?.classification, "untrusted-image-path");
    assert.equal(out.succeeded, false);
    assert.equal(out.status, "failed");
});
test("imagineFinalDiagnostic: 既存の分類は untrusted で上書きしない", () => {
    const diagnostic = { message: "m", rpcCode: null, data: null, classification: "image-entitlement-missing", guidance: "g" };
    const out = imagineFinalDiagnostic({ ...imagineBase, diagnostic, entitlement: true, rejectedCount: 1 });
    assert.equal(out.diagnostic, diagnostic);
});
test("imagineFinalDiagnostic: 画像もエラーも無ければ no_image の案内を付ける", () => {
    const out = imagineFinalDiagnostic(imagineBase);
    assert.equal(out.diagnostic?.classification, undefined);
    assert.match(out.diagnostic?.guidance ?? "", /./);
    assert.equal(out.status, "failed");
});
test("imagineFinalDiagnostic: エラーがあれば no_image の案内を足さない", () => {
    const out = imagineFinalDiagnostic({ ...imagineBase, result: { error: { message: "x" } } });
    assert.equal(out.diagnostic, null);
});
test("imagineFinalDiagnostic: 保存できて診断が無ければコピー途中の失敗を残す", () => {
    const out = imagineFinalDiagnostic({ ...imagineBase, savedCount: 2, copyFailure: "disk full" });
    assert.equal(out.succeeded, true);
    assert.equal(out.status, "completed");
    assert.equal(out.diagnostic?.classification, "image-copy-incomplete");
    assert.match(out.diagnostic?.guidance ?? "", /disk full/);
});
test("imagineFinalDiagnostic: 保存できて失敗も無ければ診断なしで成功", () => {
    const out = imagineFinalDiagnostic({ ...imagineBase, savedCount: 1 });
    assert.deepEqual({ d: out.diagnostic, s: out.succeeded }, { d: null, s: true });
});
const done = { status: "completed", stopReason: "end_turn", turnStopUnconfirmed: false, permissionDenials: [] };
const lines = (diagnostic, result, options) => [...turnDiagnosticLines(diagnostic, result, options)];
test("turnDiagnosticLines: 問題が無ければ何も出さない", () => {
    assert.deepEqual(lines(null, done, { explainIncomplete: true }), []);
});
test("turnDiagnosticLines: RPC コード、案内、停止未確認の順に出す", () => {
    const out = lines({ rpcCode: 0, guidance: "G" }, { ...done, turnStopUnconfirmed: true });
    assert.deepEqual(out, ["Grok session/prompt RPC error code: 0", "G", "Grok agent stop could not be confirmed."]);
});
test("turnDiagnosticLines: explainIncomplete なしは未完了の理由を出さない", () => {
    assert.deepEqual(lines(null, { ...done, status: "failed", permissionDenials: ["x"] }), []);
});
test("turnDiagnosticLines: 未完了は状態・エラー・拒否数の順に出す", () => {
    const out = lines(null, { status: "failed", stopReason: "cancelled", turnStopUnconfirmed: false, error: { message: "bad" }, permissionDenials: ["a", "b"] }, { explainIncomplete: true });
    assert.deepEqual(out, [
        "Grok turn did not complete (status: failed, stop reason: cancelled).",
        "Grok error: bad",
        "Permission requests denied in this run: 2"
    ]);
});
test("turnDiagnosticLines: errorShown ならエラー行を省く", () => {
    const out = lines(null, { ...done, status: "failed", error: { message: "bad" } }, { explainIncomplete: true, errorShown: true });
    assert.equal(out.length, 1);
});
test("turnDiagnosticLines: 拒否のみなら完了しなかった行を出さない", () => {
    assert.deepEqual(lines(null, { ...done, permissionDenials: ["a"] }, { explainIncomplete: true }), ["Permission requests denied in this run: 1"]);
});
test("turnDiagnosticLines: 状態が null なら unknown と表示する", () => {
    const out = lines(null, { status: null, stopReason: null, turnStopUnconfirmed: false, permissionDenials: [] }, { explainIncomplete: true });
    assert.match(out[0], /status: [^,]+, stop reason: [^)]+\)/);
    assert.equal(/null/.test(out[0]), false);
});
