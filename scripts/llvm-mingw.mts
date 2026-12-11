import fs from "node:fs";
import path from "node:path";

/** Windows helper の再現可能ビルドに使う llvm-mingw の固定値。 */
export const llvmMingwRelease = "20261202";
export const llvmMingwLlvmVersion = "23.1.7";
export const llvmMingwDirectoryName = `llvm-mingw-${llvmMingwRelease}-ucrt-x86_64`;
export const llvmMingwAsset = `${llvmMingwDirectoryName}.zip`;
export const llvmMingwUrl = `https://github.com/mstorsjo/llvm-mingw/releases/download/${llvmMingwRelease}/${llvmMingwAsset}`;
export const llvmMingwSize = 190692164;
export const llvmMingwSha256 = "89853ceeae5863c9e69b13576d0da910b586aff5b250a3a4c2951cd71b497158";
export const llvmMingwMarker = ".grok-llvm-mingw.json";
export const llvmMingwWrappers = ["i686", "x86_64", "aarch64"].map((arch) => `${arch}-w64-mingw32-clang.exe`);

export function llvmMingwDirectory(root: string): string {
  return path.join(root, ".toolchains", llvmMingwDirectoryName);
}

function isFile(file: string): boolean {
  try { return fs.statSync(file).isFile(); } catch { return false; }
}

/** 目印と主要な実行ファイルが固定版と一致する導入済み llvm-mingw の場所を返す。無ければ undefined。`directory` で確認対象（staging など）を差し替えられる。 */
export function installedLlvmMingw(root: string, directory: string = llvmMingwDirectory(root)): string | undefined {
  try {
    const marker = JSON.parse(fs.readFileSync(path.join(directory, llvmMingwMarker), "utf8"));
    if (marker.release !== llvmMingwRelease || marker.asset !== llvmMingwAsset || marker.sha256 !== llvmMingwSha256) return undefined;
  } catch { return undefined; }
  for (const name of [...llvmMingwWrappers, "ld.lld.exe"]) {
    if (!isFile(path.join(directory, "bin", name))) return undefined;
  }
  return directory;
}

export const nativeHostTriple = "x86_64-pc-windows-gnullvm";
export const crtStaticFlags = ["-C", "target-feature=+crt-static"];

/** gnullvm の linker と、host ユニットが動的参照する libunwind.dll を解決する PATH を足した環境を返す。 */
export function gnullvmCargoEnvironment(base: NodeJS.ProcessEnv, llvm: string, hostArch: "x86_64" | "aarch64" = "x86_64"): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...base };
  const bin = path.join(llvm, "bin");
  for (const key of Object.keys(env)) {
    const lower = key.toLowerCase();
    if (lower === "path" || /^cargo_target_.*_(linker|rustflags|runner)$/.test(lower)) delete env[key];
  }
  for (const [triple, arch] of [["I686", "i686"], ["X86_64", "x86_64"], ["AARCH64", "aarch64"]] as const) {
    env[`CARGO_TARGET_${triple}_PC_WINDOWS_GNULLVM_LINKER`] = path.join(bin, `${arch}-w64-mingw32-clang.exe`);
  }
  const hostRuntime = path.join(llvm, `${hostArch}-w64-mingw32`, "bin");
  env.PATH = [bin, hostRuntime, base.PATH ?? base.Path ?? ""].join(path.delimiter);
  env.CARGO_REGISTRIES_CRATES_IO_PROTOCOL = "sparse";
  return env;
}
