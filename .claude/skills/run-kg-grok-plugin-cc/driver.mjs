// companion を fake grok（tests/fake-grok-fixture）と使い捨ての git リポジトリで動かす。実物の grok も利用枠も使わない。
//   driver.mjs                  smoke（help・setup・task・review）
//   driver.mjs run <args...>    同じ環境で companion を任意の引数で実行する（fake の返答は固定）
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { installFakeGrok } from '../../../tests/fake-grok-fixture.mjs';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const companion = join(root, 'plugins/grok/scripts/grok-companion.mjs');
const base = join(tmpdir(), 'run-skills', 'KG.grok-plugin-cc');
mkdirSync(base, { recursive: true });
const temp = mkdtempSync(join(base, 'run-'));
let binDir;

function exec(command, args, options = {}) {
  const r = spawnSync(command, args, { encoding: 'utf8', windowsHide: true, timeout: 120_000, ...options });
  if (r.error) throw r.error;
  return r;
}

try {
  const review = { verdict: 'needs-attention', summary: 'driver summary', findings: [], next_steps: [] };
  const argv = process.argv.slice(2);
  const custom = argv[0] === 'run';

  // fixture は Windows でテスト用 shim の存在を要求するだけなので、仮の値を渡して fake を直接コンパイルする。
  if (process.platform === 'win32') process.env.GROK_TEST_SHIM = process.execPath;
  const fake = installFakeGrok({ replies: [{ text: custom ? JSON.stringify(review) : 'driver reply' }, { text: JSON.stringify(review) }] });
  binDir = fake.binDir;
  const env = { ...fake.env, HOME: temp, USERPROFILE: temp };
  if (process.platform === 'win32') {
    env.GROK_BIN = join(binDir, 'grok.exe');
    const built = exec(process.execPath, ['build', '--compile', join(binDir, 'fake-grok.mjs'), '--outfile', env.GROK_BIN], { cwd: binDir });
    assert.equal(built.status, 0, built.stderr);
  }

  const gitconfig = join(temp, 'gitconfig');
  writeFileSync(gitconfig, '[user]\n\tname = driver\n\temail = driver@example.invalid\n[core]\n\tautocrlf = false\n');
  Object.assign(env, { GIT_CONFIG_GLOBAL: gitconfig, GIT_CONFIG_NOSYSTEM: '1' });
  const repo = join(temp, 'repo');
  mkdirSync(repo);
  const git = (...args) => assert.equal(exec('git', args, { cwd: repo, env }).status, 0, `git ${args[0]}`);
  git('init', '-q', '-b', 'main');
  writeFileSync(join(repo, 'sum.ts'), 'export const sum = 1;\n');
  git('add', '-A'); git('commit', '-q', '-m', 'init');
  git('switch', '-q', '-c', 'feature');
  writeFileSync(join(repo, 'sum.ts'), 'export const sum = 2;\n');
  git('commit', '-q', '-am', 'change');

  const run = args => exec(process.execPath, ['--no-env-file', companion, ...args], { cwd: repo, env });

  if (custom) {
    const r = run(argv.slice(1));
    process.stdout.write(r.stdout); process.stderr.write(r.stderr);
    process.exitCode = r.status ?? 1;
  } else {
    const help = run(['help']);
    assert.equal(help.status, 0, help.stderr);
    console.log(help.stdout.trim().split('\n')[0]);
    const setup = run(['setup']);
    assert.equal(setup.status, 0, setup.stdout + setup.stderr);
    console.log(setup.stdout.trim());
    const task = run(['task', '--json', 'explain sum.ts']);
    assert.equal(task.status, 0, task.stdout + task.stderr);
    assert.match(task.stdout, /driver reply/);
    assert.match(fake.readState().prompts.at(-1), /explain sum\.ts/);
    console.log('task: 入力したプロンプトが grok に届き、返答 "driver reply" が出た');
    // fake は起動ごとに返答を先頭から使うので、review 用にシナリオを差し替える。
    writeFileSync(env.FAKE_GROK_SCENARIO, JSON.stringify({ replies: [{ text: JSON.stringify(review) }] }));
    const reviewed = run(['review', '--json', '--base', 'main']);
    assert.equal(reviewed.status, 0, reviewed.stdout + reviewed.stderr);
    assert.equal(JSON.parse(reviewed.stdout).result.verdict, 'needs-attention');
    assert.match(fake.readState().prompts.at(-1), /sum = 2/);
    console.log('review: 差分が grok の入力に渡り、verdict=needs-attention が返った');
    console.log('smoke OK');
  }
} finally {
  const options = { recursive: true, force: true, maxRetries: 10, retryDelay: 200 };
  rmSync(temp, options);
  if (binDir) rmSync(binDir, options);
}
