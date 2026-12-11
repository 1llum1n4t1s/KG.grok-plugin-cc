import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { canonicalNativeHost, installedRustToolchain, rustToolchainVersion } from "../scripts/rust-toolchain-paths.mjs";
import { makeTempDir, removeTempFixture } from "./helpers.mjs";
const WINDOWS_ONLY = { skip: process.platform !== "win32" ? "installedRustToolchain は Windows 専用の選択処理（他の OS では最初の検査で拒否される）" : false };
const X64 = "x86_64-pc-windows-gnullvm";
const ARM64 = "aarch64-pc-windows-gnullvm";
const IA32 = "i686-pc-windows-gnullvm";
/** 環境変数を一時的に差し替える（undefined は削除）。同期処理の間だけ有効で、必ず元に戻す。 */
function withEnvironment(overrides, run) {
    const saved = {};
    for (const [key, value] of Object.entries(overrides)) {
        saved[key] = process.env[key];
        if (value === undefined)
            delete process.env[key];
        else
            process.env[key] = value;
    }
    try {
        return run();
    }
    finally {
        for (const [key, value] of Object.entries(saved)) {
            if (value === undefined)
                delete process.env[key];
            else
                process.env[key] = value;
        }
    }
}
const hostEnvironment = (architecture) => ({ PROCESSOR_ARCHITEW6432: architecture, PROCESSOR_ARCHITECTURE: architecture, CARGO: undefined });
/** 偽の rustup ホームを作る。toolchains は host ごとに、標準ライブラリのあるターゲットを指定する。 */
function rustupHome(t, toolchains = {}, version = rustToolchainVersion) {
    const home = makeTempDir("grok-rustup-");
    t.after(() => removeTempFixture(home, { recursive: true, force: true }));
    for (const [host, libraries] of Object.entries(toolchains)) {
        const toolchain = path.join(home, "toolchains", `${version}-${host}`);
        fs.mkdirSync(path.join(toolchain, "bin"), { recursive: true });
        fs.writeFileSync(path.join(toolchain, "bin", "cargo.exe"), "");
        fs.writeFileSync(path.join(toolchain, "bin", "rustc.exe"), "");
        for (const target of libraries)
            fs.mkdirSync(path.join(toolchain, "lib", "rustlib", target, "lib"), { recursive: true });
    }
    return home;
}
const binary = (home, host, name) => fs.realpathSync(path.join(home, "toolchains", `${rustToolchainVersion}-${host}`, "bin", `${name}.exe`));
describe("installedRustToolchain", () => {
    it("a non-Windows host", { skip: process.platform === "win32" ? "この検査は Windows 以外でだけ到達できる" : false }, () => {
        assert.throws(() => installedRustToolchain(), new Error("Windows Rust toolchain selection requires Windows."));
    });
    it("the pinned toolchain of the native host", WINDOWS_ONLY, (t) => {
        const home = rustupHome(t, { [X64]: [X64] });
        const selected = withEnvironment({ ...hostEnvironment("AMD64"), RUSTUP_HOME: home }, () => installedRustToolchain());
        assert.deepEqual(selected, { cargo: binary(home, X64, "cargo"), rustc: binary(home, X64, "rustc"), host: X64 });
    });
    it("a relative RUSTUP_HOME", WINDOWS_ONLY, () => {
        assert.throws(() => withEnvironment({ ...hostEnvironment("AMD64"), RUSTUP_HOME: "relative\\rustup" }, () => installedRustToolchain()), new Error("RUSTUP_HOME must be an absolute path."));
    });
    it("a relative CARGO", WINDOWS_ONLY, (t) => {
        const home = rustupHome(t, { [X64]: [X64] });
        assert.throws(() => withEnvironment({ ...hostEnvironment("AMD64"), RUSTUP_HOME: home, CARGO: "cargo.exe" }, () => installedRustToolchain()), new Error("CARGO must name the installed pinned toolchain's cargo.exe directly; remove proxy/PATH overrides."));
    });
    it("an absolute CARGO that does not exist", WINDOWS_ONLY, (t) => {
        const home = rustupHome(t, { [X64]: [X64] });
        assert.throws(() => withEnvironment({ ...hostEnvironment("AMD64"), RUSTUP_HOME: home, CARGO: path.join(home, "missing", "cargo.exe") }, () => installedRustToolchain()), new Error("CARGO must name the installed pinned toolchain's cargo.exe directly; remove proxy/PATH overrides."));
    });
    it("CARGO naming the selected toolchain's cargo.exe", WINDOWS_ONLY, (t) => {
        const home = rustupHome(t, { [X64]: [X64] });
        const cargo = path.join(home, "toolchains", `${rustToolchainVersion}-${X64}`, "bin", "cargo.exe");
        const selected = withEnvironment({ ...hostEnvironment("AMD64"), RUSTUP_HOME: home, CARGO: cargo }, () => installedRustToolchain());
        assert.equal(selected.host, X64);
    });
    it("CARGO naming a different cargo.exe", WINDOWS_ONLY, (t) => {
        const home = rustupHome(t, { [X64]: [X64] });
        const other = path.join(home, "other-cargo.exe");
        fs.writeFileSync(other, "");
        assert.throws(() => withEnvironment({ ...hostEnvironment("AMD64"), RUSTUP_HOME: home, CARGO: other }, () => installedRustToolchain()), /CARGO does not match its real cargo\.exe\./);
    });
    it("an unknown processor architecture", WINDOWS_ONLY, (t) => {
        const home = rustupHome(t, { [X64]: [X64] });
        assert.throws(() => withEnvironment({ ...hostEnvironment("riscv64"), RUSTUP_HOME: home }, () => installedRustToolchain()), new Error("Cannot determine the Windows Rust host architecture; no tool was executed."));
    });
    it("no toolchain installed", WINDOWS_ONLY, (t) => {
        const home = rustupHome(t);
        assert.throws(() => withEnvironment({ ...hostEnvironment("AMD64"), RUSTUP_HOME: home }, () => installedRustToolchain()), new Error(`Installed Rust ${rustToolchainVersion} with required Windows standard libraries was not found, or CARGO does not match its real cargo.exe. Run rustup toolchain install explicitly and remove proxy overrides. ${X64}: cargo.exe/rustc.exe missing`));
    });
    it("a toolchain of another Rust version", WINDOWS_ONLY, (t) => {
        const home = rustupHome(t, { [X64]: [X64] }, "1.0.0");
        assert.throws(() => withEnvironment({ ...hostEnvironment("AMD64"), RUSTUP_HOME: home }, () => installedRustToolchain()), new RegExp(`${X64}: cargo\\.exe/rustc\\.exe missing`));
    });
    it("a cargo.exe that is a directory", WINDOWS_ONLY, (t) => {
        const home = rustupHome(t, { [X64]: [X64] });
        const cargo = path.join(home, "toolchains", `${rustToolchainVersion}-${X64}`, "bin", "cargo.exe");
        fs.rmSync(cargo);
        fs.mkdirSync(cargo);
        assert.throws(() => withEnvironment({ ...hostEnvironment("AMD64"), RUSTUP_HOME: home }, () => installedRustToolchain()), new RegExp(`${X64}: cargo\\.exe/rustc\\.exe missing`));
    });
    it("a host toolchain without its own standard library", WINDOWS_ONLY, (t) => {
        const home = rustupHome(t, { [X64]: [] });
        assert.throws(() => withEnvironment({ ...hostEnvironment("AMD64"), RUSTUP_HOME: home }, () => installedRustToolchain()), new RegExp(`${X64}: standard libraries missing for ${X64}$`));
    });
    it("a requested target without a standard library", WINDOWS_ONLY, (t) => {
        const home = rustupHome(t, { [X64]: [X64] });
        assert.throws(() => withEnvironment({ ...hostEnvironment("AMD64"), RUSTUP_HOME: home }, () => installedRustToolchain([ARM64, IA32])), new RegExp(`${X64}: standard libraries missing for ${ARM64}, ${IA32}$`));
    });
    it("every requested target present", WINDOWS_ONLY, (t) => {
        const home = rustupHome(t, { [X64]: [X64, ARM64, IA32] });
        const selected = withEnvironment({ ...hostEnvironment("AMD64"), RUSTUP_HOME: home }, () => installedRustToolchain([ARM64, IA32, X64]));
        assert.equal(selected.host, X64);
    });
    it("an ARM64 machine prefers the native toolchain", WINDOWS_ONLY, (t) => {
        const home = rustupHome(t, { [ARM64]: [ARM64], [X64]: [X64] });
        const selected = withEnvironment({ ...hostEnvironment("ARM64"), RUSTUP_HOME: home }, () => installedRustToolchain());
        assert.equal(selected.host, ARM64);
    });
    it("an ARM64 machine falls back to the x64 toolchain", WINDOWS_ONLY, (t) => {
        const home = rustupHome(t, { [X64]: [X64] });
        const selected = withEnvironment({ ...hostEnvironment("ARM64"), RUSTUP_HOME: home }, () => installedRustToolchain());
        assert.equal(selected.host, X64);
    });
    it("an x86 machine cannot run the pinned host toolchain", WINDOWS_ONLY, (t) => {
        const home = rustupHome(t, { [X64]: [X64], [IA32]: [IA32] });
        assert.throws(() => withEnvironment({ ...hostEnvironment("x86"), RUSTUP_HOME: home }, () => installedRustToolchain()), new Error("Windows x86 cannot run the pinned gnullvm Rust host toolchain; use an x64 or ARM64 machine. No tool was executed."));
    });
    it("an x64 machine ignores the i686 toolchain", WINDOWS_ONLY, (t) => {
        const home = rustupHome(t, { [IA32]: [IA32] });
        assert.throws(() => withEnvironment({ ...hostEnvironment("AMD64"), RUSTUP_HOME: home }, () => installedRustToolchain()), new RegExp(`${X64}: cargo\\.exe/rustc\\.exe missing$`));
    });
    it("the canonical host is chosen even when the machine has a native toolchain", WINDOWS_ONLY, (t) => {
        const home = rustupHome(t, { [ARM64]: [ARM64], [X64]: [X64] });
        const selected = withEnvironment({ ...hostEnvironment("ARM64"), RUSTUP_HOME: home }, () => installedRustToolchain([], { host: canonicalNativeHost }));
        assert.equal(selected.host, X64);
    });
    it("the canonical host is required and no other host is used", WINDOWS_ONLY, (t) => {
        const home = rustupHome(t, { [ARM64]: [ARM64] });
        assert.throws(() => withEnvironment({ ...hostEnvironment("ARM64"), RUSTUP_HOME: home }, () => installedRustToolchain([], { host: canonicalNativeHost })), new RegExp(`${X64}: cargo\\.exe/rustc\\.exe missing$`));
    });
    it("the 32-bit process of a 64-bit machine reports the real architecture", WINDOWS_ONLY, (t) => {
        const home = rustupHome(t, { [X64]: [X64] });
        const selected = withEnvironment({ ...hostEnvironment("AMD64"), PROCESSOR_ARCHITECTURE: "x86", RUSTUP_HOME: home }, () => installedRustToolchain());
        assert.equal(selected.host, X64);
    });
});
