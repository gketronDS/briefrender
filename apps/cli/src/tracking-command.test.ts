// The `tracking` command. Every test names its own home folder.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { runCli } from './cli.ts';

const ON_LINE = 'Tracking is on: plan runs are recorded on your own Langfuse server or in your own trace storage, if you have set one up.\n';
const OFF_LINE = 'Tracking is off: plan runs are not recorded.\n';
const DO_NOT_TRACK_LINE = 'Tracking is off: DO_NOT_TRACK is set, so plan runs are not recorded.\n';

const USAGE = `Usage: npm run cli -- tracking [on|off|status]
       npm run cli -- tracking collect [<folder> | s3://<bucket>/<folder>] [--watch]
`;

async function emptyHome(t: TestContext) {
  const home = await mkdtemp(join(tmpdir(), 'briefrender-tracking-command-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  return { env: { HOME: home }, path: join(home, '.config', 'briefrender', 'settings.json') };
}

async function runTracking(args: string[], env: Record<string, string>) {
  let stdout = '';
  let stderr = '';
  const io = {
    stdout: { write: (text: string) => (stdout += text) },
    stderr: { write: (text: string) => (stderr += text) },
  };
  const noNetwork = async () => {
    throw new Error('this test must not send any request');
  };
  const exitCode = await runCli(['tracking', ...args], io, { env, fetch: noNetwork });
  return { exitCode, stdout, stderr };
}

test('status is the default, and writes nothing', async (t) => {
  const { env, path } = await emptyHome(t);
  const expected = { exitCode: 0, stdout: `${ON_LINE}That is the default. Your own choice would be stored in ${path}.\n`, stderr: '' };
  assert.deepEqual(await runTracking([], env), expected);
  assert.deepEqual(await runTracking(['status'], env), expected);
  await assert.rejects(readFile(path), { code: 'ENOENT' });
});

test('off and on store the choice and say what it now is', async (t) => {
  const { env, path } = await emptyHome(t);
  const stored = `This choice is stored in ${path}.\n`;
  const off = await runTracking(['off'], env);
  assert.deepEqual(off, { exitCode: 0, stdout: `${OFF_LINE}${stored}What was recorded earlier is not deleted.\n`, stderr: '' });
  assert.deepEqual(await runTracking(['status'], env), { exitCode: 0, stdout: OFF_LINE + stored, stderr: '' });
  assert.deepEqual(await runTracking(['on'], env), { exitCode: 0, stdout: ON_LINE + stored, stderr: '' });
  assert.deepEqual(await runTracking(['status'], env), { exitCode: 0, stdout: ON_LINE + stored, stderr: '' });
});

test('status names DO_NOT_TRACK when that is what turns tracking off', async (t) => {
  const { env, path } = await emptyHome(t);
  const doNotTrack = { ...env, DO_NOT_TRACK: '1' };
  assert.equal((await runTracking([], doNotTrack)).stdout, `${DO_NOT_TRACK_LINE}No choice of your own is stored in ${path}.\n`);
  // Turning it on does not help while the variable is set, and the command says so.
  const on = await runTracking(['on'], doNotTrack);
  assert.equal(on.stdout, `${DO_NOT_TRACK_LINE}Your choice stored in ${path} is "on"; it counts once DO_NOT_TRACK is unset.\n`);
});

test('status says that the old variable stops plan, but only when it does', async (t) => {
  const { env, path } = await emptyHome(t);
  const oldVariable = { ...env, BRIEFRENDER_TRACKING: 'off' };
  const line =
    'BRIEFRENDER_TRACKING is set, and plan stops while it is (except with --preview). It is no longer used: unset it, and choose with: npm run cli -- tracking off (or on)\n';
  assert.deepEqual(await runTracking([], oldVariable), {
    exitCode: 0,
    stdout: `Tracking is on.\n${line}That is the default. Your own choice would be stored in ${path}.\n`,
    stderr: '',
  });
  assert.ok((await runTracking([], { ...oldVariable, HOME: '' })).stderr.endsWith(line));
  // Nothing is said when it changes nothing: it is empty, or tracking is off already.
  assert.ok((await runTracking([], { ...env, BRIEFRENDER_TRACKING: ' ' })).stdout.startsWith(ON_LINE));
  assert.ok(!(await runTracking([], { ...oldVariable, DO_NOT_TRACK: '1' })).stdout.includes('BRIEFRENDER_TRACKING'));
  assert.ok((await runTracking(['off'], oldVariable)).stdout.startsWith(OFF_LINE));
});

test('a damaged file: status names the repair, and the repair works', async (t) => {
  const { env, path } = await emptyHome(t);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, '{"tracking"');
  const problem = `Cannot tell whether you turned tracking off: ${path} is not a JSON object. To write it again, run: npm run cli -- tracking off (or on)\n`;
  assert.deepEqual(await runTracking(['status'], env), { exitCode: 1, stdout: '', stderr: problem });
  assert.deepEqual(await runTracking(['status'], { ...env, DO_NOT_TRACK: '1' }), { exitCode: 1, stdout: DO_NOT_TRACK_LINE, stderr: problem });

  const repaired = await runTracking(['off'], env);
  assert.equal(repaired.exitCode, 0);
  const copyName = (await readdir(dirname(path))).find((name) => name.startsWith('settings.json.unusable-'));
  assert.ok(copyName !== undefined);
  const replacedLine = `The earlier settings file could not be used and was replaced. It is kept as ${join(dirname(path), copyName)}.\n`;
  assert.ok(repaired.stdout.startsWith(replacedLine + OFF_LINE), repaired.stdout);
  assert.equal((await runTracking(['status'], env)).exitCode, 0);
});

test('only the tracking field was wrong: the command says that the other settings were kept', async (t) => {
  const { env, path } = await emptyHome(t);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, '{"tracking": "offf", "theme": "dark"}');
  const repaired = await runTracking(['off'], env);
  assert.ok(repaired.stdout.startsWith(`The earlier tracking choice could not be used and was replaced. Other settings were kept.\n${OFF_LINE}`), repaired.stdout);
});

test('without a home folder there is no place for a choice', async () => {
  const noHome = 'neither HOME nor XDG_CONFIG_HOME names a folder by its full path. Set HOME and run again.\n';
  for (const args of [['status'], ['off'], ['on']]) {
    assert.deepEqual(await runTracking(args, {}), { exitCode: 1, stdout: '', stderr: `There is no place for your tracking choice: ${noHome}` });
  }
  assert.equal((await runTracking([], { DO_NOT_TRACK: '1' })).stdout, DO_NOT_TRACK_LINE);
});

test('a home folder that does not exist gets no choice, and is not made', async (t) => {
  const { env } = await emptyHome(t);
  const missing = join(env.HOME, 'missing');
  const problem = `HOME names a folder that does not exist (${missing}). Connect it, or set HOME to another folder, and run again.\n`;
  for (const args of [['status'], ['off'], ['on']]) {
    assert.deepEqual(await runTracking(args, { HOME: missing }), { exitCode: 1, stdout: '', stderr: `There is no place for your tracking choice: ${problem}` });
  }
  assert.equal(existsSync(missing), false);
  // A missing XDG_CONFIG_HOME folder is made.
  assert.equal((await runTracking(['off'], { ...env, XDG_CONFIG_HOME: missing })).exitCode, 0);
  assert.equal(existsSync(join(missing, 'briefrender', 'settings.json')), true);
});

test('a choice that cannot be stored exits 1 and does not say that tracking is off', async (t) => {
  const { env, path } = await emptyHome(t);
  await mkdir(path, { recursive: true });
  const run = await runTracking(['off'], env);
  assert.deepEqual(run, { exitCode: 1, stdout: '', stderr: `Your choice was not stored: ${path} is a folder, not a file. Move that folder away, then run: npm run cli -- tracking off (or on)\n` });
});

test('anything else prints the usage and stores nothing', async (t) => {
  const { env, path } = await emptyHome(t);
  for (const args of [['OFF'], ['no'], ['off', 'now'], ['--off'], [''], ['collected']]) {
    const run = await runTracking(args, env);
    assert.deepEqual(run, { exitCode: 2, stdout: '', stderr: USAGE });
  }
  await assert.rejects(readFile(path), { code: 'ENOENT' });
});
