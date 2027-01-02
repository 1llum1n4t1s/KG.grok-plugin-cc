import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import process from "node:process";
import { t } from "./i18n.mjs";
const RETRY_MS = 25;
const STALE_MS = 30000;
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
    catch (error) {
        if (error?.code === "ENOENT")
            return null;
        throw error;
    }
}
function readOwnerIfReadable(file) {
    try {
        return readOwner(file);
    }
    catch {
        return undefined;
    }
}
function isStale(owner, staleMs) {
    const pid = Number.parseInt(owner.text, 10);
    const age = Date.now() - owner.mtimeMs;
    const abandoned = Number.isInteger(pid) ? !isPidInUse(pid) : age > 2000;
    return abandoned || age > staleMs;
}
function isReclaimAbandoned(left, staleMs) {
    const pid = Number.parseInt(left.text, 10);
    return (Number.isInteger(pid) && !isPidInUse(pid)) || Date.now() - left.mtimeMs > staleMs;
}
function claimPath(lockFile, target) {
    return `${lockFile}.reclaim-${createHash("sha256").update(`${target.text}\0${target.mtimeMs}`).digest("hex").slice(0, 32)}`;
}
function removeStaleLock(lockFile, staleMs) {
    const owner = readOwnerIfReadable(lockFile);
    if (!owner || !isStale(owner, staleMs))
        return;
    const claims = [];
    for (let left = owner;;) {
        const claim = claimPath(lockFile, left);
        claims.push(claim);
        try {
            fs.writeFileSync(claim, `${process.pid} ${randomUUID()}`, { flag: "wx", mode: 0o600 });
            break;
        }
        catch {
            const next = readOwnerIfReadable(claim);
            if (!next || !isReclaimAbandoned(next, staleMs))
                return;
            left = next;
        }
    }
    const isTarget = () => {
        const now = readOwnerIfReadable(lockFile);
        return now === undefined ? undefined : now !== null && claimPath(lockFile, now) === claims[0];
    };
    let target = isTarget();
    if (target) {
        removeQuietly(lockFile);
        target = isTarget();
    }
    if (target !== false)
        claims.splice(0, claims.length - 1);
    claims.forEach(removeQuietly);
}
function removeQuietly(file) {
    try {
        retryBusy(() => fs.rmSync(file, { force: true }), 500);
    }
    catch { }
}
function tryLock(lockFile, staleMs) {
    const token = `${process.pid} ${randomUUID()}`;
    try {
        fs.writeFileSync(lockFile, token, { encoding: "utf8", flag: "wx", mode: 0o600 });
    }
    catch (error) {
        if (error?.code !== "EEXIST" && !BUSY_CODES.has(error?.code))
            throw error;
        removeStaleLock(lockFile, staleMs);
        return null;
    }
    return () => {
        try {
            retryBusy(() => { if (readOwner(lockFile)?.text === token)
                fs.rmSync(lockFile, { force: true }); });
        }
        catch { }
    };
}
export function withFileLock(lockFile, action, timeoutMs = 10000, staleMs = STALE_MS) {
    const deadline = Date.now() + timeoutMs;
    let release = tryLock(lockFile, staleMs);
    while (!release) {
        if (Date.now() >= deadline)
            throw new Error(t("err.job_lock_timeout", { path: lockFile }));
        sleepSync(RETRY_MS);
        release = tryLock(lockFile, staleMs);
    }
    try {
        return action();
    }
    finally {
        release();
    }
}
