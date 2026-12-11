#!/usr/bin/env node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { installedRustToolchain, directRustEnvironment, rustToolchainVersion, canonicalNativeHost } from "./rust-toolchain-paths.mjs";
import { installedLlvmMingw, gnullvmCargoEnvironment, llvmMingwRelease, llvmMingwLlvmVersion } from "./llvm-mingw.mjs";
import { inspectPe, findPathLeaks } from "./windows-pe.mjs";
const root = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
const nativeRoot = path.join(root, "plugins/grok/native");
const targets = [
    ["ia32", "i686-pc-windows-gnullvm"],
    ["x64", "x86_64-pc-windows-gnullvm"],
    ["arm64", "aarch64-pc-windows-gnullvm"],
];
const toolchain = rustToolchainVersion;
// 配布物は固定 profile で生成する。`--config` が封じるのは profile 単位の値と CARGO_PROFILE_* だけで、
// 外部 config.toml の [profile.release.package.*] や [env] は残りうるため、検出時は警告する。
const releaseProfile = ["strip=\"symbols\"", "opt-level=3", "debug=false", "debug-assertions=false", "overflow-checks=false",
    "lto=false", "codegen-units=16", "panic=\"unwind\"", "incremental=false"];
// 継承された Rust・リンカー・ライブラリの設定を除く（Windows の環境変数名は大文字小文字を区別しない）。PATH は別に組み立てる。
const removedEnvironment = [/^rustflags$/, /^cargo_encoded_rustflags$/, /^rustc/, /^cargo_build_rustc/, /^cargo_build_rustflags$/,
    /^cargo_build_target$/, /^cargo_target_.+_(linker|rustflags|runner)$/, /^cargo_incremental$/, /^cargo_build_incremental$/,
    /^cargo_profile_/, /^lib$/, /^libpath$/, /^include$/, /^link$/, /^_link_$/, /^library_path$/, /^cpath$/,
    /^c_include_path$/, /^cplus_include_path$/, /^compiler_path$/, /^ccc_override_options$/,
    /^windowssdk/, /^vcinstalldir$/, /^vctoolsinstalldir$/, /^vctoolsversion$/, /^vsinstalldir$/, /^vs\d+comntools$/,
    /^universalcrtsdkdir$/, /^ucrtversion$/];
function hash(file) {
    return createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}
/** 外部 config.toml は [profile.release.package.*] や [env] を持ちうるので、見つけたら警告する。 */
function warnAboutCargoConfig(cargoHome) {
    const candidates = [...(cargoHome ? [path.join(cargoHome, "config.toml"), path.join(cargoHome, "config")] : []),
        path.join(root, ".cargo/config.toml"), path.join(root, ".cargo/config"),
        path.join(nativeRoot, ".cargo/config.toml"), path.join(nativeRoot, ".cargo/config")];
    for (const file of candidates) {
        if (fs.existsSync(file))
            console.warn(`warning: Cargo config ${file} may override [profile.release.package.*] or [env]; the distribution build only pins profile-level values.`);
    }
}
function main() {
    const args = process.argv.slice(2);
    if (args.some((arg) => arg !== "--check") || args.length > 1)
        throw new Error("Usage: build-windows-helper.mjs [--check]");
    if (process.platform !== "win32")
        throw new Error("Build on Windows (x64 or ARM64) with the pinned gnullvm Rust toolchain and llvm-mingw.");
    const check = args.includes("--check");
    const llvm = installedLlvmMingw(root);
    if (!llvm)
        throw new Error(`Pinned llvm-mingw ${llvmMingwRelease} is not installed; run \`bun run setup:native\`.`);
    // 通常ビルドのキャッシュと照合用出力を分け、配布物は全ターゲット成功後だけ更新する。
    if (process.env.CARGO_TARGET_DIR && !path.isAbsolute(process.env.CARGO_TARGET_DIR)) {
        throw new Error("CARGO_TARGET_DIR must be an absolute path.");
    }
    const targetRoot = process.env.CARGO_TARGET_DIR || path.join(nativeRoot, "target");
    const targetDir = path.join(targetRoot, check ? "check-native" : "distribution");
    const { cargo, rustc } = installedRustToolchain(targets.map(([, target]) => target), { host: canonicalNativeHost });
    const rustEnv = directRustEnvironment(rustc);
    const rustcVersion = spawnSync(rustc, ["--version"], { encoding: "utf8", windowsHide: true, shell: false });
    if (rustcVersion.error)
        throw rustcVersion.error;
    if (rustcVersion.status !== 0 || rustcVersion.stdout.trim().split(/\s+/)[1] !== toolchain) {
        throw new Error(`Rust ${toolchain} (${canonicalNativeHost}) is required; found ${rustcVersion.stdout.trim() || rustcVersion.stderr.trim()}. Install the gnullvm toolchain with rustup.`);
    }
    console.log(`Canonical native toolchain: Rust ${toolchain} (${canonicalNativeHost}), llvm-mingw ${llvmMingwRelease} (LLVM ${llvmMingwLlvmVersion}, UCRT)`);
    const cargoHome = process.env.CARGO_HOME || (process.env.USERPROFILE ? path.join(process.env.USERPROFILE, ".cargo") : undefined);
    warnAboutCargoConfig(cargoHome);
    // 配布物は固定 flags で生成し、呼出し元の RUSTFLAGS を混入させない。
    const flags = ["-C", "target-feature=+crt-static", "-C", "link-self-contained=no", "-C", "link-arg=-Wl,--no-insert-timestamp",
        "-C", "link-arg=-Wno-unused-command-line-argument",
        `--remap-path-prefix=${root}=/grok-plugin`];
    if (cargoHome)
        flags.push(`--remap-path-prefix=${path.resolve(cargoHome)}=/cargo-home`);
    // 通常生成と照合生成で出力先が異なっても、埋込みパスは同じ仮想ルートにする。
    flags.push(`--remap-path-prefix=${targetDir}=/grok-native-target`);
    const baseEnv = { ...rustEnv };
    for (const key of Object.keys(baseEnv)) {
        const lower = key.toLowerCase();
        if (lower !== "path" && removedEnvironment.some((pattern) => pattern.test(lower)))
            delete baseEnv[key];
    }
    const env = gnullvmCargoEnvironment(baseEnv, llvm, "x86_64");
    Object.assign(env, { RUSTC: rustc, RUSTC_WRAPPER: "", RUSTC_WORKSPACE_WRAPPER: "" });
    const artifacts = [];
    for (const [arch, target] of targets) {
        // 32 ビットは 2 GiB を超えるアドレス空間を使えるよう、リンカーに明示する（MSVC 版の既定と同じ性質）。
        // lld の MinGW 経路は SafeSEH 表を作れない（mingw のオブジェクトに .sxdata が無く /safeseh は失敗する）ため、
        // Rust の unwind は DWARF でフレーム SEH を使わない前提で NO_SEH を立て、SEH ハンドラーを持たないことを明示する。
        const targetFlags = arch === "ia32" ? [...flags, "-C", "link-arg=-Wl,--large-address-aware", "-C", "link-arg=-Wl,--no-seh"] : flags;
        const result = spawnSync(cargo, ["build", "--locked", "--release", "--bin", "grok-windows-helper",
            ...releaseProfile.flatMap((setting) => ["--config", `profile.release.${setting}`]),
            "--manifest-path", path.join(nativeRoot, "Cargo.toml"), "--target", target,
            "--target-dir", targetDir, "--message-format=json-render-diagnostics"], {
            cwd: root,
            env: { ...env, CARGO_ENCODED_RUSTFLAGS: targetFlags.join("\x1f") },
            encoding: "utf8",
            maxBuffer: 16 * 1024 * 1024,
            windowsHide: true,
            shell: false,
        });
        if (result.stderr)
            process.stderr.write(result.stderr);
        if (result.error)
            throw result.error;
        let executable;
        for (const line of result.stdout.split(/\r?\n/).filter(Boolean)) {
            const message = JSON.parse(line);
            if (message.reason === "compiler-message" && message.message?.rendered) {
                process.stderr.write(message.message.rendered);
            }
            if (message.reason === "compiler-artifact" && message.target?.name === "grok-windows-helper" && message.executable) {
                executable = path.resolve(message.executable);
            }
        }
        if (result.status !== 0)
            throw new Error(`Native build failed for ${target} (exit ${result.status}). Check \`bun run setup:native\` and the ${canonicalNativeHost} Rust toolchain.`);
        if (!executable || !fs.statSync(executable).isFile())
            throw new Error(`Cargo did not emit grok-windows-helper for ${target}.`);
        artifacts.push({ arch, source: executable, destination: path.join(root, "plugins/grok/bin", `win32-${arch}`, "grok-windows-helper.exe") });
    }
    // コピー・照合の前に PE の性質と、ビルド環境のパス漏れを確かめる。
    const locations = [root, ...(cargoHome ? [cargoHome] : []), targetDir, llvm, os.homedir()];
    for (const { arch, source } of artifacts) {
        const problems = inspectPe(source, arch);
        for (const leak of findPathLeaks(source, locations))
            problems.push(`embedded build path ${leak}`);
        if (problems.length)
            throw new Error(`Native executable for ${arch} failed inspection (${source}): ${problems.join("; ")}`);
    }
    for (const { source, destination } of artifacts) {
        if (check) {
            if (!fs.existsSync(destination) || hash(source) !== hash(destination))
                throw new Error(`Native distribution differs: ${path.relative(root, destination)}. The bundled executable is stale or was built with a different toolchain; regenerate it locally with \`bun run setup:native\` and \`bun run build:native\`.`);
            console.log(`SHA-256 matches: ${path.relative(root, destination)}`);
        }
        else {
            fs.mkdirSync(path.dirname(destination), { recursive: true });
            fs.copyFileSync(source, destination);
            console.log(`${path.relative(root, destination)} ${hash(destination)}`);
        }
    }
}
try {
    main();
}
catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
}
