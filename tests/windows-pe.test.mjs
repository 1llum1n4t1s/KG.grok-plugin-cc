import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { findPathLeaks, inspectPe, isAllowedImport, peMachines, readPeImports } from "../scripts/windows-pe.mjs";
import { gnullvmCargoEnvironment, installedLlvmMingw, llvmMingwAsset, llvmMingwDirectory, llvmMingwDirectoryName, llvmMingwMarker, llvmMingwRelease, llvmMingwSha256, llvmMingwWrappers, } from "../scripts/llvm-mingw.mjs";
import { makeTempDir, removeTempFixture } from "./helpers.mjs";
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const architectures = Object.keys(peMachines);
const bundled = (arch) => path.join(root, "plugins", "grok", "bin", `win32-${arch}`, "grok-windows-helper.exe");
function fails(buffer) {
    try {
        return inspectPe(buffer, "x64").length > 0;
    }
    catch {
        return true;
    }
}
describe("windows-pe on the bundled helpers", () => {
    for (const arch of architectures) {
        it(`${arch} passes the inspection and imports only allowed DLLs`, () => {
            assert.deepEqual(inspectPe(bundled(arch), arch), []);
            const pe = readPeImports(fs.readFileSync(bundled(arch)));
            assert.ok(pe.imports.length > 0);
            for (const name of pe.imports)
                assert.ok(isAllowedImport(name), name);
        });
    }
    it("a wrong expected architecture is reported", () => {
        assert.ok(inspectPe(bundled("x64"), "arm64").some((problem) => problem.startsWith("Machine ")));
    });
    it("MinGW runtime DLLs are not allowed", () => {
        for (const name of ["libunwind.dll", "libc++.dll", "libwinpthread-1.dll", "msvcrt.dll", "user32.dll"])
            assert.equal(isAllowedImport(name), false, name);
        for (const name of ["KERNEL32.dll", "api-ms-win-crt-stdio-l1-1-0.dll", "API-MS-WIN-CORE-synch-l1-2-0.dll"])
            assert.equal(isAllowedImport(name), true, name);
    });
    it("truncated or non-PE input fails", () => {
        const data = fs.readFileSync(bundled("x64"));
        for (const length of [0, 16, 0x80, 0x200, 0x400, Math.floor(data.length / 2)]) {
            assert.equal(fails(data.subarray(0, length)), true, `length ${length}`);
        }
        assert.equal(fails(Buffer.alloc(0x400)), true);
    });
});
describe("findPathLeaks", () => {
    const location = "D:\\Dev\\Some Repo";
    const pad = (...parts) => Buffer.concat([Buffer.from("MZ-prefix\0"), ...parts, Buffer.from("\0suffix")]);
    it("no leak", () => {
        assert.deepEqual(findPathLeaks(pad(Buffer.from("/grok-plugin/src/main.rs")), [location]), []);
    });
    it("detects UTF-8 and UTF-16LE, with either separator", () => {
        for (const text of [location, location.replaceAll("\\", "/")]) {
            assert.deepEqual(findPathLeaks(pad(Buffer.from(text, "utf8")), [location]), [path.win32.resolve(location)], `utf8 ${text}`);
            assert.deepEqual(findPathLeaks(pad(Buffer.from(text, "utf16le")), [location]), [path.win32.resolve(location)], `utf16 ${text}`);
        }
    });
    it("detects mixed-case spellings such as a lowercase drive letter", () => {
        for (const text of ["d:\\Dev\\Some Repo", "D:\\DEV\\some repo", "d:/dev/SOME REPO"]) {
            assert.equal(findPathLeaks(pad(Buffer.from(text, "utf8")), [location]).length, 1, text);
            assert.equal(findPathLeaks(pad(Buffer.from(text, "utf16le")), [location]).length, 1, text);
        }
    });
    it("ignores empty locations and reports each location once", () => {
        assert.deepEqual(findPathLeaks(pad(Buffer.from(location)), ["", location, location]), [path.win32.resolve(location)]);
    });
});
describe("gnullvmCargoEnvironment", () => {
    const llvm = path.join("C:\\", "tools", "llvm");
    it("removes inherited linker, rustflags, runner and PATH variables regardless of case, then sets the pinned ones", () => {
        const base = {
            Path: "C:\\Windows", cargo_target_x86_64_pc_windows_gnullvm_linker: "evil.exe", CARGO_TARGET_AARCH64_PC_WINDOWS_GNULLVM_RUSTFLAGS: "-C x",
            Cargo_Target_I686_Pc_Windows_Gnullvm_Runner: "wine", CARGO_TARGET_DIR: "C:\\keep", KEEP: "1",
        };
        const env = gnullvmCargoEnvironment(base, llvm, "x86_64");
        const keys = Object.keys(env).map((key) => key.toLowerCase());
        assert.equal(keys.filter((key) => key === "path").length, 1);
        assert.equal(keys.some((key) => key.endsWith("_runner") || key.endsWith("_rustflags")), false);
        assert.equal(env.CARGO_TARGET_DIR, "C:\\keep");
        assert.equal(env.KEEP, "1");
        assert.equal(env.CARGO_TARGET_I686_PC_WINDOWS_GNULLVM_LINKER, path.join(llvm, "bin", "i686-w64-mingw32-clang.exe"));
        assert.equal(env.CARGO_TARGET_X86_64_PC_WINDOWS_GNULLVM_LINKER, path.join(llvm, "bin", "x86_64-w64-mingw32-clang.exe"));
        assert.equal(env.CARGO_TARGET_AARCH64_PC_WINDOWS_GNULLVM_LINKER, path.join(llvm, "bin", "aarch64-w64-mingw32-clang.exe"));
        assert.equal(env.PATH, [path.join(llvm, "bin"), path.join(llvm, "x86_64-w64-mingw32", "bin"), "C:\\Windows"].join(path.delimiter));
        assert.equal(env.CARGO_REGISTRIES_CRATES_IO_PROTOCOL, "sparse");
    });
    it("uses the runtime directory of an aarch64 host", () => {
        assert.ok(gnullvmCargoEnvironment({ PATH: "p" }, llvm, "aarch64").PATH?.includes(path.join(llvm, "aarch64-w64-mingw32", "bin")));
    });
});
describe("installedLlvmMingw", () => {
    function fixture(t, marker, tools = [...llvmMingwWrappers, "ld.lld.exe"]) {
        const home = makeTempDir("grok-llvm-");
        t.after(() => removeTempFixture(home, { recursive: true, force: true }));
        const directory = llvmMingwDirectory(home);
        fs.mkdirSync(path.join(directory, "bin"), { recursive: true });
        for (const tool of tools)
            fs.writeFileSync(path.join(directory, "bin", tool), "");
        if (marker)
            fs.writeFileSync(path.join(directory, llvmMingwMarker), JSON.stringify(marker));
        return { home, directory };
    }
    const good = { release: llvmMingwRelease, asset: llvmMingwAsset, sha256: llvmMingwSha256 };
    it("accepts a complete matching installation, and an explicit directory", (t) => {
        const { home, directory } = fixture(t, good);
        assert.equal(installedLlvmMingw(home), directory);
        assert.equal(installedLlvmMingw(home, directory), directory);
        assert.equal(path.basename(directory), llvmMingwDirectoryName);
    });
    for (const [name, marker] of [["a different release", { ...good, release: "1" }], ["a different asset", { ...good, asset: "x.zip" }],
        ["a different SHA-256", { ...good, sha256: "0".repeat(64) }], ["no marker", undefined]]) {
        it(`rejects ${name}`, (t) => {
            const { home } = fixture(t, marker);
            assert.equal(installedLlvmMingw(home), undefined);
        });
    }
    it("rejects an unreadable marker and missing tools", (t) => {
        const broken = fixture(t, undefined);
        fs.writeFileSync(path.join(broken.directory, llvmMingwMarker), "{not json");
        assert.equal(installedLlvmMingw(broken.home), undefined);
        assert.equal(installedLlvmMingw(fixture(t, good, llvmMingwWrappers).home), undefined);
        assert.equal(installedLlvmMingw(fixture(t, good, ["ld.lld.exe"]).home), undefined);
    });
});
