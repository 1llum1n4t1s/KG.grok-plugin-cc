import fs from "node:fs";
import path from "node:path";
export const llvmMingwRelease = "20261215";
export const llvmMingwLlvmVersion = "23.1.8";
export const llvmMingwDirectoryName = `llvm-mingw-${llvmMingwRelease}-ucrt-x86_64`;
export const llvmMingwAsset = `${llvmMingwDirectoryName}.zip`;
export const llvmMingwUrl = `https://github.com/mstorsjo/llvm-mingw/releases/download/${llvmMingwRelease}/${llvmMingwAsset}`;
export const llvmMingwSize = 190743735;
export const llvmMingwSha256 = "3a8a99a53ba23f48e8f9c41214e3170a97aeb1b0b7d9dd2eb4e2c514669a2797";
export const llvmMingwMarker = ".grok-llvm-mingw.json";
export const llvmMingwWrappers = ["x86_64", "aarch64"].map((arch) => `${arch}-w64-mingw32-clang.exe`);
export function llvmMingwDirectory(root) {
    return path.join(root, ".toolchains", llvmMingwDirectoryName);
}
function isFile(file) {
    try {
        return fs.statSync(file).isFile();
    }
    catch {
        return false;
    }
}
export function installedLlvmMingw(root, directory = llvmMingwDirectory(root)) {
    try {
        const marker = JSON.parse(fs.readFileSync(path.join(directory, llvmMingwMarker), "utf8"));
        if (marker.release !== llvmMingwRelease || marker.asset !== llvmMingwAsset || marker.sha256 !== llvmMingwSha256)
            return undefined;
    }
    catch {
        return undefined;
    }
    for (const name of [...llvmMingwWrappers, "ld.lld.exe"]) {
        if (!isFile(path.join(directory, "bin", name)))
            return undefined;
    }
    return directory;
}
export const crtStaticFlags = ["-C", "target-feature=+crt-static"];
export function gnullvmCargoEnvironment(base, llvm, hostArch = "x86_64") {
    const env = { ...base };
    const bin = path.join(llvm, "bin");
    for (const key of Object.keys(env)) {
        const lower = key.toLowerCase();
        if (lower === "path" || /^cargo_target_.*_(linker|rustflags|runner)$/.test(lower))
            delete env[key];
    }
    for (const [triple, arch] of [["X86_64", "x86_64"], ["AARCH64", "aarch64"]]) {
        env[`CARGO_TARGET_${triple}_PC_WINDOWS_GNULLVM_LINKER`] = path.join(bin, `${arch}-w64-mingw32-clang.exe`);
    }
    const hostRuntime = path.join(llvm, `${hostArch}-w64-mingw32`, "bin");
    env.PATH = [bin, hostRuntime, base.PATH ?? base.Path ?? ""].join(path.delimiter);
    env.CARGO_REGISTRIES_CRATES_IO_PROTOCOL = "sparse";
    return env;
}
