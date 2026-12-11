#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import { installedLlvmMingw, llvmMingwAsset, llvmMingwDirectory, llvmMingwDirectoryName, llvmMingwMarker, llvmMingwRelease, llvmMingwSha256, llvmMingwSize, llvmMingwUrl, } from "./llvm-mingw.mjs";
const root = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
const downloadTimeoutMs = 30 * 60 * 1000;
/** サイズとハッシュを数えながら保存する。固定サイズを超えたら中断し、不一致なら失敗する。 */
async function download(url, destination) {
    const response = await fetch(url, { redirect: "follow", signal: AbortSignal.timeout(downloadTimeoutMs) });
    if (!response.ok || !response.body)
        throw new Error(`Download failed: HTTP ${response.status} ${url}`);
    const hash = createHash("sha256");
    let size = 0;
    const counter = new Transform({
        transform(chunk, _encoding, callback) {
            size += chunk.length;
            if (size > llvmMingwSize) {
                callback(new Error(`Downloaded ${llvmMingwAsset} exceeds the pinned size ${llvmMingwSize}.`));
                return;
            }
            hash.update(chunk);
            callback(null, chunk);
        },
    });
    await pipeline(Readable.fromWeb(response.body), counter, fs.createWriteStream(destination));
    const digest = hash.digest("hex");
    if (size !== llvmMingwSize || digest !== llvmMingwSha256) {
        throw new Error(`Downloaded ${llvmMingwAsset} does not match the pinned size/SHA-256 (size ${size}, sha256 ${digest}).`);
    }
}
async function main() {
    if (process.argv.length > 2)
        throw new Error("Usage: fetch-llvm-mingw.mjs");
    if (process.platform !== "win32")
        throw new Error("llvm-mingw setup is only supported on Windows.");
    const existing = installedLlvmMingw(root);
    if (existing) {
        console.log(`llvm-mingw ${llvmMingwRelease} is already installed: ${existing}`);
        return;
    }
    const destination = llvmMingwDirectory(root);
    if (fs.existsSync(destination)) {
        throw new Error(`${destination} exists but is not a complete pinned llvm-mingw (matching ${llvmMingwMarker} and tools); it was not removed. Delete it manually and rerun.`);
    }
    const toolchains = path.join(root, ".toolchains");
    fs.mkdirSync(toolchains, { recursive: true });
    // 作業物は .toolchains 配下の一意なディレクトリに置き、終了時に必ず消す。
    const work = fs.mkdtempSync(path.join(toolchains, ".fetch-"));
    try {
        const archive = path.join(work, `${llvmMingwAsset}.partial`);
        const staging = path.join(work, "staging");
        console.log(`Downloading ${llvmMingwUrl}`);
        await download(llvmMingwUrl, archive);
        fs.mkdirSync(staging);
        const tar = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "tar.exe");
        const result = spawnSync(tar, ["-xf", archive, "-C", staging], { encoding: "utf8", windowsHide: true, shell: false });
        if (result.error)
            throw result.error;
        if (result.status !== 0)
            throw new Error(`tar failed (exit ${result.status}): ${result.stderr}`);
        const entries = fs.readdirSync(staging);
        if (entries.length !== 1 || entries[0] !== llvmMingwDirectoryName) {
            throw new Error(`Unexpected archive layout: ${entries.join(", ")}`);
        }
        // 目印の書き込みと確認は staging 側で済ませ、最後の rename だけで「完全」な状態にする。
        const staged = path.join(staging, llvmMingwDirectoryName);
        fs.writeFileSync(path.join(staged, llvmMingwMarker), JSON.stringify({ release: llvmMingwRelease, asset: llvmMingwAsset, sha256: llvmMingwSha256 }, null, 2) + "\n");
        if (!installedLlvmMingw(root, staged))
            throw new Error("The extracted llvm-mingw is missing expected tools or its marker; nothing was installed.");
        fs.renameSync(staged, destination);
        console.log(`Installed llvm-mingw ${llvmMingwRelease}: ${destination}`);
    }
    finally {
        fs.rmSync(work, { recursive: true, force: true });
    }
}
try {
    await main();
}
catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
}
