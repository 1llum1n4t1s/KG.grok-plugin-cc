// 短い間だけ持つ、プロセスをまたぐロックと、Windows の一時的な共有違反の再試行。
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import process from "node:process";
import { t } from "./i18n.mjs";
const RETRY_MS = 25;
const STALE_MS = 30000;
// ほかのプロセスがファイルを開いている間や削除している間に、Windows が返すもの。
const BUSY_CODES = new Set(["EPERM", "EACCES", "EBUSY"]);
export function sleepSync(ms) {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}
export function retryBusy(operation, timeoutMs = 2000) {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
        try {
            return operation();
        }
        catch (error) {
            if (!BUSY_CODES.has(error?.code) || Date.now() >= deadline)
                throw error;
            sleepSync(RETRY_MS);
        }
    }
}
/** PID が使われているか。同じプロセスかどうかは process-identity.mts で確かめる。 */
export function isPidInUse(pid) {
    if (!Number.isSafeInteger(pid) || pid <= 0)
        return false;
    try {
        process.kill(pid, 0);
        return true;
    }
    catch (error) {
        return error?.code !== "ESRCH";
    }
}
function readOwner(lockFile) {
    try {
        return { text: fs.readFileSync(lockFile, "utf8"), mtimeMs: fs.statSync(lockFile).mtimeMs };
    }
    catch {
        return null;
    }
}
function removeStaleLock(lockFile) {
    const owner = readOwner(lockFile);
    if (!owner)
        return;
    const pid = Number.parseInt(owner.text, 10);
    const age = Date.now() - owner.mtimeMs;
    // 空のファイルは、作成と書き込みの間で止まったもの。
    const abandoned = Number.isInteger(pid) ? !isPidInUse(pid) : age > 2000;
    if (!abandoned && age <= STALE_MS)
        return;
    // 先に名前を変え、その間に別のプロセスが取り直したロックだったら戻す。
    const aside = `${lockFile}.${randomUUID()}.tmp`;
    try {
        fs.renameSync(lockFile, aside);
    }
    catch {
        return;
    }
    if (readOwner(aside)?.text !== owner.text) {
        try {
            fs.linkSync(aside, lockFile);
        }
        catch { /* 別のプロセスが新しいロックを持っている。 */ }
    }
    fs.rmSync(aside, { force: true });
}
/** 空いていれば取り、解放する関数を返す。ほかが持っていれば null。 */
function tryLock(lockFile) {
    const token = `${process.pid} ${randomUUID()}`;
    try {
        fs.writeFileSync(lockFile, token, { encoding: "utf8", flag: "wx", mode: 0o600 });
    }
    catch (error) {
        if (error?.code !== "EEXIST" && !BUSY_CODES.has(error?.code))
            throw error;
        removeStaleLock(lockFile);
        return null;
    }
    return () => {
        if (readOwner(lockFile)?.text !== token)
            return;
        try {
            retryBusy(() => fs.rmSync(lockFile, { force: true }));
        }
        catch { /* このプロセスの終了後に、次のプロセスが片付ける。 */ }
    };
}
export function withFileLock(lockFile, action, timeoutMs = 10000) {
    const deadline = Date.now() + timeoutMs;
    let release = tryLock(lockFile);
    while (!release) {
        if (Date.now() >= deadline)
            throw new Error(t("err.job_lock_timeout", { path: lockFile }));
        sleepSync(RETRY_MS);
        release = tryLock(lockFile);
    }
    try {
        return action();
    }
    finally {
        release();
    }
}
