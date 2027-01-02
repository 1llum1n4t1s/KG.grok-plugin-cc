import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { withFileLock } from "../plugins/grok/scripts/lib/file-lock.mjs";
import { makeTempDir, removeTempFixture } from "./helpers.mjs";
const moduleUrl = pathToFileURL(fileURLToPath(new URL("../plugins/grok/scripts/lib/file-lock.mjs", import.meta.url))).href;
async function deadPid() {
    const child = spawn(process.execPath, ["--no-env-file", "-e", ""], { stdio: "ignore", windowsHide: true });
    await new Promise((resolve) => child.once("close", resolve));
    return child.pid;
}
function temporary(t) {
    const directory = makeTempDir("grok-lock-");
    t.after(() => removeTempFixture(directory, { recursive: true, force: true }));
    return directory;
}
test("competing processes never hold the lock together while stale locks keep appearing", { timeout: 180000 }, async (t) => {
    const directory = temporary(t);
    const lock = path.join(directory, "state.lock");
    const counter = path.join(directory, "counter");
    const marker = path.join(directory, "inside");
    const script = path.join(directory, "worker.mjs");
    fs.writeFileSync(counter, "0");
    fs.writeFileSync(script, `import fs from "node:fs";
const { withFileLock } = await import(${JSON.stringify(moduleUrl)});
const [lock, counter, marker] = process.argv.slice(2);
for (let round = 1; round <= 15; round += 1) {
  withFileLock(lock, () => {
    fs.writeFileSync(marker, "", { flag: "wx" });
    fs.writeFileSync(counter, String(Number(fs.readFileSync(counter, "utf8")) + 1));
    fs.rmSync(marker);
    if (round === 15) process.exit(0);
  }, 60_000, 600_000);
}
`);
    fs.writeFileSync(lock, `${await deadPid()} old`);
    const workers = Array.from({ length: 6 }, () => new Promise((resolve) => {
        const child = spawn(process.execPath, ["--no-env-file", script, lock, counter, marker], { stdio: ["ignore", "ignore", "pipe"], windowsHide: true });
        let stderr = "";
        child.stderr.on("data", (chunk) => { stderr += chunk; });
        child.once("close", (code) => resolve({ code, stderr }));
    }));
    const results = await Promise.all(workers);
    const left = fs.readdirSync(directory).filter((name) => name.startsWith("state.lock")).map((name) => {
        const content = fs.readFileSync(path.join(directory, name), "utf8");
        let alive = true;
        try {
            process.kill(Number.parseInt(content, 10), 0);
        }
        catch {
            alive = false;
        }
        return `${name}: ${content} (alive: ${alive})`;
    }).join("\n");
    for (const { code, stderr } of results)
        assert.equal(code, 0, `${stderr}\n${left}`);
    assert.equal(fs.readFileSync(counter, "utf8"), "90");
    assert.deepEqual(fs.readdirSync(directory).filter((name) => name.includes(".reclaim")), []);
});
test("a lock taken over during reclaiming is neither removed nor brought back after its release", async (t) => {
    const lock = path.join(temporary(t), "state.lock");
    fs.writeFileSync(lock, `${await deadPid()} old`);
    const next = `${process.pid} next-owner`;
    const write = fs.writeFileSync;
    const rename = fs.renameSync;
    let taken = false;
    let released = false;
    const takeOver = () => { if (!taken) {
        taken = true;
        write(lock, next);
    } };
    t.mock.method(fs, "writeFileSync", (...args) => {
        write(...args);
        if (String(args[0]).startsWith(`${lock}.reclaim-`))
            takeOver();
    });
    t.mock.method(fs, "renameSync", (from, to) => {
        if (String(from) !== lock)
            return rename(from, to);
        takeOver();
        rename(from, to);
        released = true;
    });
    let entered = false;
    try {
        withFileLock(lock, () => { entered = true; }, 200);
    }
    catch { }
    if (released)
        assert.equal(fs.existsSync(lock), false, "a released lock came back");
    else {
        assert.equal(entered, false);
        assert.equal(fs.readFileSync(lock, "utf8"), next);
    }
});
async function reclaimFixture(t, owner, age) {
    const lock = path.join(temporary(t), "state.lock");
    fs.writeFileSync(lock, `${await deadPid()} old`);
    const marker = markerFor(lock, lock);
    fs.writeFileSync(marker, owner);
    const past = new Date(Date.now() - age);
    fs.utimesSync(marker, past, past);
    return { lock, marker };
}
const markerFor = (lock, target) => `${lock}.reclaim-${createHash("sha256").update(`${fs.readFileSync(target, "utf8")}\0${fs.statSync(target).mtimeMs}`).digest("hex").slice(0, 32)}`;
const markers = (lock) => fs.readdirSync(path.dirname(lock)).filter((name) => name.includes(".reclaim"));
test("a live reclaimer keeps its marker until the stale limit, so a reused process ID cannot block the lock forever", async (t) => {
    const { lock, marker } = await reclaimFixture(t, `${process.pid} live`, 10000);
    const stale = fs.readFileSync(lock, "utf8");
    assert.throws(() => withFileLock(lock, () => "done", 300, 60000));
    assert.equal(fs.readFileSync(lock, "utf8"), stale);
    assert.deepEqual(markers(lock), [path.basename(marker)]);
    assert.equal(withFileLock(lock, () => "done", 2000, 5000), "done");
    assert.deepEqual(markers(lock), []);
});
test("markers of finished reclaimers are passed over and then cleared", async (t) => {
    const { lock, marker } = await reclaimFixture(t, `${await deadPid()} gone`, 0);
    fs.writeFileSync(markerFor(lock, marker), `${await deadPid()} gone`);
    assert.equal(withFileLock(lock, () => "done", 2000), "done");
    assert.deepEqual(markers(lock), []);
});
test("an empty reclaim marker is treated as abandoned only after the stale limit", async (t) => {
    const { lock } = await reclaimFixture(t, "", 10000);
    assert.throws(() => withFileLock(lock, () => "done", 300, 60000));
    assert.equal(withFileLock(lock, () => "done", 2000, 5000), "done");
    assert.deepEqual(markers(lock), []);
});
test("two reclaimers that saw the same dead reclaimer never hold the lock together", { timeout: 60000 }, async (t) => {
    const directory = temporary(t);
    const lock = path.join(directory, "state.lock");
    const script = path.join(directory, "reclaimer.mjs");
    const signal = (name) => path.join(directory, name);
    fs.writeFileSync(script, `import fs from "node:fs";
import path from "node:path";
const { withFileLock } = await import(${JSON.stringify(moduleUrl)});
const [directory, role] = process.argv.slice(2);
const lock = path.join(directory, "state.lock");
const at = (name) => path.join(directory, name);
const pause = () => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
const waitFor = (name, limit = 10000) => { for (const end = Date.now() + limit; !fs.existsSync(at(name)) && Date.now() < end;) pause(); };
let paused = false;
const read = fs.readFileSync;
const remove = fs.rmSync;
if (role === "C") fs.readFileSync = (file, ...rest) => {
  const result = read(file, ...rest);
  if (!paused && String(file).startsWith(lock + ".reclaim")) { paused = true; fs.writeFileSync(at("c-read"), ""); waitFor("c-go"); }
  return result;
};
if (role === "B") fs.rmSync = (file, ...rest) => {
  if (!paused && String(file) === lock) { paused = true; fs.writeFileSync(at("b-removing"), ""); waitFor("b-go"); }
  return remove(file, ...rest);
};
withFileLock(lock, () => {
  fs.writeFileSync(at("inside"), "", { flag: "wx" });
  fs.writeFileSync(at(role + "-in"), "");
  if (role === "C") waitFor("B-in", 1500);
  remove(at("inside"));
}, 20000, 600000);
`);
    const dead = await deadPid();
    fs.writeFileSync(lock, `${dead} old`);
    const claim = createHash("sha256").update(`${dead} old\0${fs.statSync(lock).mtimeMs}`).digest("hex").slice(0, 32);
    for (const marker of [`${lock}.reclaim`, `${lock}.reclaim-${claim}`])
        fs.writeFileSync(marker, `${dead} gone`);
    const start = (role) => new Promise((resolve) => {
        const child = spawn(process.execPath, ["--no-env-file", script, directory, role], { stdio: ["ignore", "ignore", "pipe"], windowsHide: true });
        let stderr = "";
        child.stderr.on("data", (chunk) => { stderr += chunk; });
        child.once("close", (code) => resolve({ code, stderr }));
        t.after(() => child.kill());
    });
    const until = async (name, limit = 10000) => {
        for (const end = Date.now() + limit; !fs.existsSync(signal(name)) && Date.now() < end;)
            await new Promise((resolve) => setTimeout(resolve, 10));
    };
    const c = start("C");
    await until("c-read");
    const b = start("B");
    await until("b-removing");
    fs.writeFileSync(signal("c-go"), "");
    await until("C-in", 1500);
    fs.writeFileSync(signal("b-go"), "");
    for (const { code, stderr } of await Promise.all([c, b]))
        assert.equal(code, 0, stderr);
});
const busy = () => Object.assign(new Error("busy"), { code: "EBUSY" });
test("one failed read while releasing does not leave the lock behind", (t) => {
    const lock = path.join(temporary(t), "state.lock");
    const read = fs.readFileSync;
    let failures = 0;
    withFileLock(lock, () => {
        t.mock.method(fs, "readFileSync", (...args) => {
            if (args[0] === lock && !failures++)
                throw busy();
            return read(...args);
        });
    });
    assert.equal(failures > 0, true);
    assert.equal(fs.existsSync(lock), false);
});
test("a reclaimer that cannot reread the lock keeps dead markers, so three reclaimers never hold it twice", { timeout: 60000 }, async (t) => {
    const directory = temporary(t);
    const lock = path.join(directory, "state.lock");
    const script = path.join(directory, "reclaimer.mjs");
    const signal = (name) => path.join(directory, name);
    fs.writeFileSync(script, `import fs from "node:fs";
import path from "node:path";
const { withFileLock } = await import(${JSON.stringify(moduleUrl)});
const [directory, role] = process.argv.slice(2);
const lock = path.join(directory, "state.lock");
const at = (name) => path.join(directory, name);
const pause = () => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
const waitFor = (name, limit = 10000) => { for (const end = Date.now() + limit; !fs.existsSync(at(name)) && Date.now() < end;) pause(); };
let paused = false;
let reads = 0;
const read = fs.readFileSync;
const stat = fs.statSync;
const remove = fs.rmSync;
if (role === "A") fs.readFileSync = (file, ...rest) => {
  if (file === lock && ++reads === 2) throw Object.assign(new Error("busy"), { code: "EBUSY" });
  return read(file, ...rest);
};
if (role === "C") fs.statSync = (file, ...rest) => {
  const result = stat(file, ...rest);
  if (!paused && String(file).startsWith(lock + ".reclaim")) { paused = true; fs.writeFileSync(at("c-read"), ""); waitFor("c-go"); }
  return result;
};
if (role === "B") fs.rmSync = (file, ...rest) => {
  if (!paused && String(file) === lock) { paused = true; fs.writeFileSync(at("b-removing"), ""); waitFor("b-go"); }
  return remove(file, ...rest);
};
try {
  withFileLock(lock, () => {
    fs.writeFileSync(at("inside"), "", { flag: "wx" });
    fs.writeFileSync(at(role + "-in"), "");
    if (role === "C") waitFor("B-in", 1500);
    remove(at("inside"));
  }, role === "A" ? 0 : 20000, 600000);
} catch (error) {
  if (role !== "A" || error.code === "EEXIST") throw error;
}
`);
    const dead = await deadPid();
    fs.writeFileSync(lock, `${dead} old`);
    fs.writeFileSync(markerFor(lock, lock), `${dead} gone`);
    const start = (role) => new Promise((resolve) => {
        const child = spawn(process.execPath, ["--no-env-file", script, directory, role], { stdio: ["ignore", "ignore", "pipe"], windowsHide: true });
        let stderr = "";
        child.stderr.on("data", (chunk) => { stderr += chunk; });
        child.once("close", (code) => resolve({ code, stderr }));
        t.after(() => child.kill());
    });
    const until = async (name, limit = 10000) => {
        for (const end = Date.now() + limit; !fs.existsSync(signal(name)) && Date.now() < end;)
            await new Promise((resolve) => setTimeout(resolve, 10));
    };
    const c = start("C");
    await until("c-read");
    const a = await start("A");
    assert.equal(a.code, 0, a.stderr);
    const b = start("B");
    await until("b-removing");
    fs.writeFileSync(signal("c-go"), "");
    await until("C-in", 1500);
    fs.writeFileSync(signal("b-go"), "");
    for (const { code, stderr } of await Promise.all([c, b]))
        assert.equal(code, 0, stderr);
});
