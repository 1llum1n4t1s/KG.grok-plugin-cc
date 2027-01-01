import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { spawnSync } from "node:child_process";
import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PLUGIN_ROOT = path.join(ROOT, "plugins", "grok");
function read(relativePath) {
    return fs.readFileSync(path.join(PLUGIN_ROOT, relativePath), "utf8");
}
test("conversation language precedes focus in both host entrypoints", () => {
    for (const name of ["review", "adversarial-review", "audit"]) {
        const claude = read(`commands/${name}.md`);
        assert.match(claude, /prepend `--language <BCP 47 tag>`/);
        assert.match(claude, /before.*focus/i);
        assert.doesNotMatch(claude, /append `--language/);
        assert.match(read(`codex-skills/source-command-${name}/SKILL.md`), /before the focus text/);
        assert.match(claude, /In Bash[\s\S]*In PowerShell/);
        assert.match(claude, /do not use `eval`/);
        assert.doesNotMatch(claude, /grok-companion\.mjs[^\r\n]*"\$ARGUMENTS"/);
        assert.match(claude, /\$\{CLAUDE_PLUGIN_ROOT\}\/scripts\/grok-companion\.mjs/);
        assert.match(claude, /first standalone `--`[\s\S]*option value remains a value/);
        assert.match(claude, /Known value flags[\s\S]*aliases `-m`[\s\S]*`-C`/);
    }
});
function listCommands() {
    return fs
        .readdirSync(path.join(PLUGIN_ROOT, "commands"))
        .filter((name) => name.endsWith(".md"))
        .map((name) => name.replace(/\.md$/, ""))
        .sort();
}
function listSkills(relativePath) {
    return fs
        .readdirSync(path.join(PLUGIN_ROOT, relativePath), { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .filter((entry) => fs.existsSync(path.join(PLUGIN_ROOT, relativePath, entry.name, "SKILL.md")))
        .map((entry) => entry.name)
        .sort();
}
const PUBLIC_WORKFLOWS = [
    "adversarial-review",
    "audit",
    "imagine",
    "rescue",
    "review",
    "setup",
    "video",
    "x"
];
// 記録済みのジョブを扱うコマンド。利用者だけが呼び、companion の出力をそのまま見せる。
const JOB_COMMANDS = ["cancel", "result", "status"];
test("the plugin exposes exactly the supported commands", () => {
    // 引き継ぐのは Claude Code の会話なので、transfer は Codex には出さない。
    assert.deepEqual(listCommands(), [...PUBLIC_WORKFLOWS, ...JOB_COMMANDS, "transfer"].sort());
});
test("job and transfer commands are user-only and run the companion directly", () => {
    for (const name of [...JOB_COMMANDS, "transfer"]) {
        const command = read(`commands/${name}.md`);
        assert.match(command, /^disable-model-invocation: true$/m, name);
        assert.match(command, /^allowed-tools: Bash\(bun:\*\)$/m, name);
        assert.ok(command.includes(`!\`bun "--config=\${CLAUDE_PLUGIN_ROOT}/config/bunfig.toml" --no-env-file "\${CLAUDE_PLUGIN_ROOT}/scripts/grok-companion.mjs" ${name} "$ARGUMENTS"\``), name);
    }
});
test("both hosts launch the companion only with Bun 1.5.0 or later", () => {
    for (const name of PUBLIC_WORKFLOWS) {
        const command = read(`commands/${name}.md`);
        assert.match(command, /Bash\(bun:\*\)/);
        assert.doesNotMatch(command, /Bash\(node:\*\)/);
        assert.match(command, /Bun 1\.5\.0 or later/i);
        assert.match(command, /`bun "--config=\$\{CLAUDE_PLUGIN_ROOT\}\/config\/bunfig\.toml" --no-env-file[ `]/);
        assert.doesNotMatch(command, /\bnode [<"]/);
        const codex = read(`codex-skills/source-command-${name}/SKILL.md`);
        assert.match(codex, /shared runtime contract/i);
        // Codex の x は起動コマンドを書かず、共通の実行契約だけを参照する。
        if (name !== "x")
            assert.match(codex, /`bun "--config=<plugin-root>\/config\/bunfig\.toml" --no-env-file <plugin-root>\/scripts\/grok-companion\.mjs /);
        assert.doesNotMatch(codex, /\bnode [<"]/);
    }
    for (const name of ["references/codex-runtime.md", "claude-skills/grok-cli-runtime/SKILL.md", "claude-skills/grok-imagine-runtime/SKILL.md", "codex-skills/grok-imagine-runtime/SKILL.md", "claude-skills/grok-video-runtime/SKILL.md", "codex-skills/grok-video-runtime/SKILL.md"]) {
        const runtime = read(name);
        assert.match(runtime, /`bun "--config=(?:\$\{CLAUDE_PLUGIN_ROOT\}|<plugin-root>)\/config\/bunfig\.toml" --no-env-file ["<]/);
        assert.match(runtime, /Bun 1\.5\.0 or later/);
        assert.doesNotMatch(runtime, /\bnode [<"]/);
    }
});
test("Codex exposes the same workflows as native skills", () => {
    const nativeSkillNames = [...PUBLIC_WORKFLOWS, ...JOB_COMMANDS].sort().map((name) => `source-command-${name}`);
    assert.equal(fs.existsSync(path.join(PLUGIN_ROOT, "skills")), false);
    // grok-imagine-runtime is the only model-invoked Codex skill (see the imagine helper test).
    assert.deepEqual(listSkills("codex-skills"), ["grok-imagine-runtime", "grok-video-runtime", ...nativeSkillNames]);
    const runtime = read("references/codex-runtime.md");
    assert.match(runtime, /once with its own direct ACP connection/i);
    assert.match(runtime, /Use it only when the user asks for background work/i);
    assert.match(runtime, /Imagine and video have no background mode/i);
    assert.match(runtime, /reviews return reviewText and tasks return finalMessage/i);
    assert.match(runtime, /continued session is read-only again unless this request also has --write/i);
    for (const name of nativeSkillNames) {
        const source = read(`codex-skills/${name}/SKILL.md`);
        assert.match(source, /^---\r?\n/, `${name} is missing skill frontmatter`);
        assert.match(source, new RegExp(`^name: ${name}$`, "m"), `${name} has the wrong skill name`);
        assert.match(source, /^description: .+$/m, `${name} is missing a skill description`);
        // Claude Code scans a plugin's default skills/ directory in addition to the manifest
        // path, and ignores disable-model-invocation on plugin skills
        // (anthropics/claude-code#22345). These files stay out of that scan. Codex still
        // honors the flag, so automatic invocation stays off there while user selection works.
        assert.match(source, /^disable-model-invocation: true$/m, `${name} must stay user-invoked in Codex`);
        assert.match(source, /references\/codex-runtime\.md/, `${name} does not load the shared runtime contract`);
        if (name === "source-command-x")
            assert.match(source, /one foreground task --json without --write/i);
        else
            assert.match(source, /grok-companion\.mjs/, `${name} does not call the companion script`);
        assert.doesNotMatch(source, /AskUserQuestion|run_in_background|CLAUDE_PLUGIN_ROOT/);
    }
    const audit = read("codex-skills/source-command-audit/SKILL.md");
    assert.match(audit, /subcommand.*`audit`|`audit`\s*subcommand/i);
    assert.match(audit, /review-only/i);
});
test("Claude-only helpers stay outside Codex skill discovery", () => {
    const helperNames = ["grok-cli-runtime", "grok-imagine-runtime", "grok-prompting", "grok-video-runtime"];
    const claudeManifest = JSON.parse(read(".claude-plugin/plugin.json"));
    assert.equal(claudeManifest.skills, "./claude-skills/");
    assert.deepEqual(listSkills("claude-skills"), helperNames);
    // Codex has its own grok-imagine-runtime with Codex-specific instructions; the other helpers stay Claude-only.
    assert.ok(["grok-cli-runtime", "grok-prompting"].every((name) => !listSkills("codex-skills").includes(name)));
    for (const name of helperNames) {
        const source = read(`claude-skills/${name}/SKILL.md`);
        assert.match(source, new RegExp(`^name: ${name}$`, "m"), `${name} has the wrong skill name`);
        assert.match(source, /^description: .+$/m, `${name} is missing a description`);
        assert.match(source, /^user-invocable: false$/m, `${name} is not marked as an internal helper`);
    }
    const rescueAgent = read("agents/grok-rescue.md");
    for (const name of ["grok-cli-runtime", "grok-prompting"]) {
        assert.match(rescueAgent, new RegExp(`^\\s+- ${name}$`, "m"), `${name} is not wired to the Claude rescue agent`);
    }
    assert.equal(fs.existsSync(path.join(PLUGIN_ROOT, "claude-skills/grok-result-handling")), false);
    for (const reference of ["prompt-blocks.md", "grok-prompt-recipes.md", "grok-prompt-antipatterns.md"]) {
        assert.ok(fs.existsSync(path.join(PLUGIN_ROOT, "claude-skills", "grok-prompting", "references", reference)), `${reference} did not move with the Claude prompting helper`);
    }
});
test("Claude workflows return the foreground output rather than retrieving a job", () => {
    for (const name of ["review", "adversarial-review", "audit", "rescue", "x", "imagine", "video"]) {
        const source = read(`commands/${name}.md`);
        assert.match(source, /return completed stdout faithfully/i, `${name} must return its own output`);
        assert.doesNotMatch(source, /grok-companion\.mjs" (?:status|result|cancel)/i);
    }
});
test("every command declares frontmatter and routes through a foreground workflow", () => {
    for (const name of listCommands()) {
        const source = read(`commands/${name}.md`);
        // 改行は環境によって CRLF になるので、行末の \r を許容して照合する。
        assert.match(source, /^---\r?\n/, `${name} is missing frontmatter`);
        assert.match(source, /^description: .+$/m, `${name} is missing a description`);
        if (name === "x")
            assert.match(source, /one foreground task without --write/i);
        else
            assert.match(source, /grok-companion\.mjs/, `${name} does not call the companion script`);
    }
});
// review / adversarial-review / audit の入口は同じ配線契約を持つ。audit だけは差分を無視することを明言する。
for (const [name, workflow] of [["review", "review"], ["adversarial-review", "review"], ["audit", "audit"]]) {
    test(`${name} entrypoint wires to its own companion subcommand and lets the user choose the background`, () => {
        const source = read(`commands/${name}.md`);
        // name は英小文字とハイフンだけなので RegExp へそのまま埋め込める。
        assert.match(source, new RegExp(`grok-companion\\.mjs> ${name} <safely-quoted-known-flag-argv> -- <safely-quoted-focus1argv>`));
        assert.match(source, new RegExp(`With \`--wait\`, do not ask. Run the ${workflow} in the foreground`));
        assert.match(source, new RegExp(`With \`--background\`, do not ask. Run the ${workflow} in the background`));
        assert.match(source, /AskUserQuestion` exactly once/);
        assert.match(source, /skill or the model started this command without either flag, do not ask/);
        // 切り離すのは companion の役目で、二重に背景へ回さない。
        assert.match(source, /Do not also use `run_in_background`/);
        // 監査は差分レビューではないことを利用者向けに明言していること。
        if (name === "audit")
            assert.match(source, /ignores the current git diff/i);
    });
}
test("review commands stay review-only", () => {
    for (const name of ["review", "adversarial-review", "audit"]) {
        const source = read(`commands/${name}.md`);
        assert.match(source, /review-only/i, `${name} does not declare itself review-only`);
        assert.match(source, /[Dd]o not fix/, `${name} does not forbid fixing issues`);
    }
});
test("review accepts focus text now that there is no built-in reviewer", () => {
    const review = read("commands/review.md");
    assert.match(review, /argument-hint:.*\[focus \.\.\.\]/);
    assert.match(review, /passed through as review focus/i);
    // 本家 Codex 版にあった「focus text は使えない」制約が消えていること。
    assert.doesNotMatch(review, /does not support .*extra focus text/i);
});
test("responses follow the sender's language dynamically", () => {
    // slash コマンド側: Claude が会話言語を --language で渡す指示があること。
    for (const name of ["review", "adversarial-review", "audit"]) {
        const source = read(`commands/${name}.md`);
        assert.match(source, /argument-hint:.*--language/, `${name} does not advertise --language`);
    }
    // テンプレート側: 言語ルールの差し込み口があること。
    for (const name of ["review", "adversarial-review", "audit"]) {
        const template = read(`prompts/${name}.md`);
        assert.match(template, /\{\{RESPONSE_LANGUAGE_RULE\}\}/, `prompts/${name}.md is missing the language rule slot`);
    }
    // rescue 経路: 依頼文を英訳せず元の言語のまま転送する指示があること。
    assert.match(read("agents/grok-rescue.md"), /preserving its language/i);
    assert.match(read("codex-skills/source-command-rescue/SKILL.md"), /preserve the task language/i);
});
test("imagine copies images only and requires an explicit API billing opt-in", () => {
    const claude = read("commands/imagine.md");
    const codex = read("codex-skills/source-command-imagine/SKILL.md");
    assert.match(claude, /grok-companion\.mjs" imagine` once in the foreground/);
    assert.match(claude, /do not pass `--write`/i);
    assert.match(claude, /do not add `--allow-api-billing`/i);
    assert.match(claude, /grok-imagine\//);
    assert.match(codex, /grok-companion\.mjs imagine --json/);
    assert.match(codex, /do not pass --write/i);
    assert.match(codex, /do not add `--allow-api-billing`/i);
    assert.match(codex, /image-entitlement-missing/);
    assert.match(codex, /usage-balance-exhausted/);
    for (const name of ["commands/imagine.md", "claude-skills/grok-imagine-runtime/SKILL.md", "codex-skills/grok-imagine-runtime/SKILL.md", "codex-skills/source-command-imagine/SKILL.md"]) {
        assert.match(read(name), /reference image[^.]*`--image <path>`/i, name);
    }
    // The image model options are forwarded only when the user names a model, and the generation ID is never reused for edits.
    assert.match(claude, /argument-hint:.*--image-model <id>.*--image-edit-model <id>/);
    // A caller may pass its own prompt file; the command forwards it and leaves the cleanup to the caller.
    assert.match(claude, /argument-hint:.*--prompt-file <path>/);
    assert.match(claude, /already contain `--prompt-file <path>`[\s\S]*do not delete it/i);
    assert.match(claude, /only when the user or the calling skill specifies an image model[\s\S]*never reuse the generation ID for edits/i);
    assert.match(codex, /--image-model, and --image-edit-model[\s\S]*never invent an image model ID/i);
    for (const name of ["claude-skills", "codex-skills"]) {
        assert.match(read(`${name}/grok-imagine-runtime/SKILL.md`), /`--image-model <id>`[\s\S]*`--image-edit-model <id>`[\s\S]*only when the user or the workflow specifies an image model[\s\S]*requestedImageModel/);
    }
});
test("Claude task commands advertise --prompt-file and leave a caller's file in place", () => {
    const rescue = read("commands/rescue.md");
    assert.match(rescue, /^argument-hint:.*--write.*--model <model>.*--effort low\|medium\|high.*--prompt-file <path>/m);
    assert.match(rescue, /already contain `--prompt-file <path>`[\s\S]*forward the path as given[\s\S]*do not delete it/i);
    // Forwarding the file alone would drop the X search instructions, so its text goes into the composed request.
    const x = read("commands/x.md");
    assert.match(x, /^argument-hint:.*--prompt-file <path>/m);
    assert.match(x, /already contain `--prompt-file <path>`[\s\S]*instead of forwarding the file alone[\s\S]*do not change or delete that file/i);
});
test("models may invoke every Claude command, only on the user's or their skill's request", () => {
    for (const name of PUBLIC_WORKFLOWS) {
        const command = read(`commands/${name}.md`);
        assert.doesNotMatch(command, /disable-model-invocation/, name);
        assert.match(command, /^description: .*Use only when the user, or a skill the user started, asks for /m, name);
    }
    assert.match(read("commands/rescue.md"), /an edit counts as requested only if the user asked for that change/i);
    const imagine = read("commands/imagine.md");
    assert.match(imagine, /skill or model that passes it without that acceptance is not consent/i);
    assert.match(imagine, /`--json`[\s\S]*`images\[\]\.saved`[\s\S]*`--cwd <path>`[\s\S]*reference image/);
});
test("the Claude imagine helper keeps the command contract for model-driven callers", () => {
    const helper = read("claude-skills/grok-imagine-runtime/SKILL.md");
    assert.match(helper, /grok-companion\.mjs" imagine` once in the foreground/i);
    assert.match(helper, /at least 600000 ms/i);
    assert.match(helper, /options before the description, then `--`/i);
    assert.match(helper, /multiline text.*--prompt-file/i);
    assert.match(helper, /prefer `--json`.*`images\[\]\.saved`/i);
    assert.match(helper, /do not pass `--write`/i);
    assert.match(helper, /do not add `--allow-api-billing` unless the user explicitly accepted/i);
    for (const classification of ["usage-balance-exhausted", "image-entitlement-missing", "api-billing-required"]) {
        assert.match(helper, new RegExp(classification));
    }
    assert.match(helper, /do not claim an image was saved/i);
    assert.match(helper, /\$\{CLAUDE_PLUGIN_ROOT\}/);
});
test("the Codex imagine helper is model-invoked and keeps the command contract", () => {
    const codexManifest = JSON.parse(read(".codex-plugin/plugin.json"));
    const helper = read("codex-skills/grok-imagine-runtime/SKILL.md");
    assert.equal(codexManifest.skills, "./codex-skills/");
    assert.match(helper, /^---\r?\n/);
    assert.match(helper, /^name: grok-imagine-runtime$/m);
    assert.match(helper, /^description: .+$/m);
    // Unlike source-command-*, Codex must be able to call this from another workflow.
    assert.doesNotMatch(helper, /disable-model-invocation|user-invocable/);
    assert.match(helper, /\(\.\.\/\.\.\/references\/codex-runtime\.md\)/);
    assert.ok(fs.existsSync(path.join(PLUGIN_ROOT, "references", "codex-runtime.md")));
    assert.match(helper, /grok-companion\.mjs imagine --json` once in the foreground/i);
    assert.match(helper, /at least 600 seconds/i);
    assert.match(helper, /options before the description, then `--`/i);
    assert.match(helper, /multiline text.*--prompt-file/i);
    assert.match(helper, /`images\[\]\.saved`/);
    assert.match(helper, /do not pass `--write`/i);
    assert.match(helper, /do not add `--allow-api-billing` unless the user explicitly accepted/i);
    for (const classification of ["usage-balance-exhausted", "image-entitlement-missing", "api-billing-required"]) {
        assert.match(helper, new RegExp(classification));
    }
    assert.match(helper, /do not claim an image was saved/i);
    assert.doesNotMatch(helper, /AskUserQuestion|run_in_background|CLAUDE_PLUGIN_ROOT/);
});
test("Claude task entries return stderr diagnostics such as the unapplied effort notice", () => {
    for (const file of ["commands/rescue.md", "agents/grok-rescue.md", "claude-skills/grok-cli-runtime/SKILL.md"]) {
        assert.match(read(file), /diagnostic lines from stderr/i, `${file} must return stderr diagnostics`);
    }
    // Codex は常に --json で呼ぶため stderr の通知は対象外。
    assert.match(read("codex-skills/source-command-rescue/SKILL.md"), /grok-companion\.mjs task --json/);
});
test("rescue forwards one concrete task and grants write access only on request", () => {
    const rescue = read("commands/rescue.md");
    assert.match(rescue, /require a concrete task/i);
    assert.match(rescue, /grok-companion\.mjs" task` once in the foreground/i);
    assert.match(rescue, /use --write for requested edits; omit it for read-only work/i);
    // Codex 実行契約と同じく、複数行の依頼は --prompt-file で渡す（AGENTS.md）。
    for (const entry of [rescue, read("claude-skills/grok-cli-runtime/SKILL.md"), read("commands/x.md")]) {
        assert.match(entry, /options before the task, then `--`/i);
        assert.match(entry, /multiline text.*--prompt-file/i);
    }
});
test("setup entries run the helper and follow its guidance without installing automatically", () => {
    const claude = read("commands/setup.md");
    const codex = read("codex-skills/source-command-setup/SKILL.md");
    assert.match(claude, /bun .*scripts\/grok-companion\.mjs" setup/);
    assert.match(claude, /follow the helper.s install and login guidance/i);
    assert.match(claude, /do not install or authenticate automatically/i);
    assert.match(codex, /bun .*<plugin-root>\/scripts\/grok-companion\.mjs setup --json/);
    assert.match(codex, /install guidance from the helper/i);
    assert.match(codex, /preserve its login guidance/i);
    assert.match(codex, /do not install or authenticate automatically/i);
});
test("hooks start only the bundled scripts, with the plugin's own Bun configuration", () => {
    const hooks = JSON.parse(read("hooks/hooks.json")).hooks;
    assert.deepEqual(Object.keys(hooks).sort(), ["SessionEnd", "SessionStart", "Stop"]);
    for (const [event, script] of [["SessionStart", "session-lifecycle-hook"], ["SessionEnd", "session-lifecycle-hook"], ["Stop", "stop-review-gate-hook"]]) {
        const [{ command }] = hooks[event][0].hooks;
        assert.ok(command.startsWith('bun "--config=${CLAUDE_PLUGIN_ROOT}/config/bunfig.toml" --no-env-file "${CLAUDE_PLUGIN_ROOT}/scripts/'), command);
        assert.ok(command.includes(`/${script}.mjs"`), command);
        assert.ok(fs.existsSync(path.join(PLUGIN_ROOT, "scripts", `${script}.mjs`)));
    }
    // Codex は指定が無いと hooks/hooks.json を読む。Claude Code 用の hook が動かないよう、空の登録を指す。
    const codex = JSON.parse(read(".codex-plugin/plugin.json"));
    assert.deepEqual(JSON.parse(read(codex.hooks)).hooks, {});
});
// コミュニティマーケットプレイスに出す以上、掲載カードに出る情報は
// 欠けたままリリースしたくない。bump-version は version しか触らないので、
// 他のフィールドが落ちても気づけるようにここで固定する。
test("all manifests carry the metadata a marketplace listing needs", () => {
    const plugin = JSON.parse(read(".claude-plugin/plugin.json"));
    const codexPlugin = JSON.parse(read(".codex-plugin/plugin.json"));
    const marketplace = JSON.parse(fs.readFileSync(path.join(ROOT, ".claude-plugin", "marketplace.json"), "utf8"));
    const entry = marketplace.plugins[0];
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
    assert.equal(plugin.name, "grok");
    assert.equal(codexPlugin.name, plugin.name);
    assert.equal(entry.name, "grok");
    assert.equal(entry.source, "./plugins/grok");
    for (const manifest of [plugin, codexPlugin, entry]) {
        assert.equal(manifest.license, "Apache-2.0");
        assert.match(manifest.homepage, /^https:\/\/github\.com\//);
        assert.match(manifest.repository, /^https:\/\/github\.com\//);
        assert.ok(Array.isArray(manifest.keywords) && manifest.keywords.length > 0);
        assert.ok(manifest.description);
    }
    // 宣言したライセンスが実際のライセンスと食い違わないこと。
    assert.equal(pkg.license, plugin.license);
    assert.ok(fs.existsSync(path.join(ROOT, "LICENSE")));
    // owner はマーケットプレイスの必須フィールド。
    assert.ok(marketplace.owner?.name);
    // 表示名は Anthropic のプラグインディレクトリへ申請した名前と一致させる。
    // 技術名 `grok` は xAI のブランドそのものなので、掲載カードでは
    // 第三者クライアントと分かる名前を出す。
    assert.equal(entry.displayName, "Grok Build Companion");
    assert.equal(codexPlugin.interface.displayName, entry.displayName);
    assert.equal(codexPlugin.interface.developerName, "Kagayoi");
    assert.ok(codexPlugin.interface.defaultPrompt.length <= 3);
});
test("the marketplace name does not collide with the reserved Anthropic names", () => {
    const marketplace = JSON.parse(fs.readFileSync(path.join(ROOT, ".claude-plugin", "marketplace.json"), "utf8"));
    // https://code.claude.com/docs/en/plugin-marketplaces の予約名一覧。
    const reserved = new Set([
        "claude-code-marketplace",
        "claude-code-plugins",
        "claude-plugins-official",
        "claude-plugins-community",
        "claude-community",
        "anthropic-marketplace",
        "anthropic-plugins",
        "agent-skills",
        "anthropic-agent-skills",
        "knowledge-work-plugins",
        "life-sciences",
        "claude-for-legal",
        "claude-for-financial-services",
        "financial-services-plugins",
        "first-party-plugins",
        "healthcare"
    ]);
    assert.equal(reserved.has(marketplace.name), false);
    // 公式を騙る形の名前もブロックされる。
    assert.doesNotMatch(marketplace.name, /^(official|anthropic)-/);
    assert.match(marketplace.name, /^[a-z0-9]+(-[a-z0-9]+)*$/, "marketplace name must be kebab-case");
    assert.match(marketplace.plugins[0].name, /^[a-z0-9]+(-[a-z0-9]+)*$/, "plugin name must be kebab-case");
});
test("the NOTICE records the upstream attribution and the modifications", () => {
    const notice = fs.readFileSync(path.join(ROOT, "NOTICE"), "utf8");
    assert.match(notice, /Copyright 2026 OpenAI/);
    assert.match(notice, /openai\/codex-plugin-cc/);
    assert.match(notice, /Apache License, Version 2\.0/);
    assert.match(notice, /Summary of modifications/);
    // プラグイン側にも同じ NOTICE が同梱されていること。
    assert.equal(notice, read("NOTICE"));
});
test("the README documents every exposed command", () => {
    const readme = fs.readFileSync(path.join(ROOT, "README.md"), "utf8");
    for (const file of ["README.md", ...["ja", "zh-CN", "zh-TW", "ko", "es", "fr", "de", "pt-BR"].map((language) => `README.${language}.md`)]) {
        const text = fs.readFileSync(path.join(ROOT, file), "utf8");
        for (const name of listCommands()) {
            assert.match(text, new RegExp(`/grok:${name}`), `${file} does not document /grok:${name}`);
        }
    }
    // 上流のクレジットは残す必要があるので Codex への言及自体は禁じない。
    // 禁じるのは、この plugin では動かない `/codex:` コマンドの案内。
    assert.doesNotMatch(readme, /\/codex:/);
    assert.match(readme, /openai\/codex-plugin-cc/, "README should credit the upstream project");
    assert.match(readme, /Claude Code or Codex/);
    assert.match(readme, /codex plugin add grok@kagayoi-grok/);
    assert.match(readme, /grok:source-command-<name>/);
});
test("every Bun launch instruction pins the bundled bunfig", () => {
    const files = [
        ...listCommands().map((name) => `commands/${name}.md`),
        ...["claude-skills", "codex-skills"].flatMap((dir) => listSkills(dir).map((name) => `${dir}/${name}/SKILL.md`)),
        "references/codex-runtime.md"
    ];
    for (const file of files)
        assert.doesNotMatch(read(file), /`bun --no-env-file/, file);
});
test("the bundled bunfig keeps the working directory's preload from running", (t) => {
    const repo = fs.mkdtempSync(path.join(os.tmpdir(), "grok-bunfig-"));
    t.after(() => fs.rmSync(repo, { recursive: true, force: true }));
    fs.writeFileSync(path.join(repo, "bunfig.toml"), 'preload = ["./pre.mjs"]\n');
    fs.writeFileSync(path.join(repo, "pre.mjs"), 'console.log("PRELOAD");\n');
    fs.writeFileSync(path.join(repo, "main.mjs"), 'console.log("MAIN");\n');
    const run = (...flags) => spawnSync(process.execPath, [...flags, "--no-env-file", "main.mjs"], { cwd: repo, encoding: "utf8" }).stdout.trim().split(/\r?\n/);
    assert.deepEqual(run(), ["PRELOAD", "MAIN"]);
    assert.deepEqual(run(`--config=${path.join(PLUGIN_ROOT, "config", "bunfig.toml")}`), ["MAIN"]);
});
