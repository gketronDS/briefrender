// Reading and writing the one tracking choice. Every test names its own folder; none looks at
// the real home folder.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { MAX_SETTINGS_BYTES, readTrackingChoice, settingsPath, storeTrackingChoice } from './tracking-choice.ts';

const MAIN = fileURLToPath(new URL('./main.ts', import.meta.url));

async function emptyHome(t: TestContext): Promise<{ env: Record<string, string>; path: string }> {
  const home = await mkdtemp(join(tmpdir(), 'briefrender-tracking-choice-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  return { env: { HOME: home }, path: join(home, '.config', 'briefrender', 'settings.json') };
}

async function homeWithSettings(t: TestContext, content: string | Uint8Array) {
  const home = await emptyHome(t);
  await mkdir(dirname(home.path), { recursive: true });
  await writeFile(home.path, content);
  return home;
}

test('the settings are in XDG_CONFIG_HOME, or else in .config of the home folder', () => {
  assert.equal(settingsPath({ XDG_CONFIG_HOME: '/config', HOME: '/home' }), '/config/briefrender/settings.json');
  // The rule for XDG_CONFIG_HOME says that a path that is not absolute is ignored.
  for (const notUsed of [undefined, '', 'relative', './config']) {
    assert.equal(settingsPath({ XDG_CONFIG_HOME: notUsed, HOME: '/home' }), '/home/.config/briefrender/settings.json');
  }
  for (const home of [undefined, '', 'relative']) {
    assert.equal(settingsPath({ HOME: home }), null);
  }
});

test('with no file, or no choice in it, tracking is on', async (t) => {
  assert.deepEqual(await readTrackingChoice((await emptyHome(t)).env), { kind: 'on' });
  assert.deepEqual(await readTrackingChoice((await homeWithSettings(t, '{"other": 1}')).env), { kind: 'on' });
});

test('a stored choice is read back, and the file is private to the user', async (t) => {
  const { env, path } = await emptyHome(t);
  for (const word of ['off', 'on'] as const) {
    assert.deepEqual(await storeTrackingChoice(path, word), { ok: true, replacement: null });
    assert.deepEqual(await readTrackingChoice(env), { kind: word });
    assert.deepEqual(await readdir(dirname(path)), ['settings.json']);
  }
  assert.equal((await stat(path)).mode & 0o777, 0o600);
  assert.equal((await stat(dirname(path))).mode & 0o777, 0o700);
});

test('storing a choice keeps the other fields, and makes an open file private', async (t) => {
  const { path } = await homeWithSettings(t, '{"theme": {"name": "dark"}, "tracking": "on"}');
  await chmod(path, 0o644);
  await storeTrackingChoice(path, 'off');
  assert.deepEqual(JSON.parse(await readFile(path, 'utf8')), { theme: { name: 'dark' }, tracking: 'off' });
  assert.equal((await stat(path)).mode & 0o777, 0o600);
});

test('DO_NOT_TRACK means off, whatever is stored and also when that cannot be read', async (t) => {
  const { env } = await homeWithSettings(t, '{"tracking": "on"}');
  const damaged = await homeWithSettings(t, 'not JSON');
  for (const value of ['1', 'true', 'yes', 'anything']) {
    assert.deepEqual(await readTrackingChoice({ ...env, DO_NOT_TRACK: value }), { kind: 'off' }, value);
    assert.deepEqual(await readTrackingChoice({ ...damaged.env, DO_NOT_TRACK: value }), { kind: 'off' }, value);
    assert.deepEqual(await readTrackingChoice({ DO_NOT_TRACK: value }), { kind: 'off' }, value);
  }
  for (const value of ['', '0', 'false', 'No', ' off ']) {
    assert.deepEqual(await readTrackingChoice({ ...env, DO_NOT_TRACK: value }), { kind: 'on' }, value);
  }
});

const UNUSABLE_CONTENT: [string, string | Uint8Array, string][] = [
  ['an empty file', '', 'is not a JSON object'],
  ['half a file', '{"tracking": "of', 'is not a JSON object'],
  ['a list', '["off"]', 'is not a JSON object'],
  ['bytes that are not UTF-8', new Uint8Array([0x22, 0xff, 0x22]), 'is not a JSON object'],
  ['another word', '{"tracking": "offf"}', 'has a "tracking" that is neither "on" nor "off"'],
  ['another type', '{"tracking": false}', 'has a "tracking" that is neither "on" nor "off"'],
  ['a file that is too large', `{"tracking": "on"${' '.repeat(MAX_SETTINGS_BYTES)}}`, 'is larger than 10 KB'],
];
for (const [name, content, problem] of UNUSABLE_CONTENT) {
  test(`${name} is never taken as on, and storing a choice repairs it`, async (t) => {
    const { env, path } = await homeWithSettings(t, content);
    assert.deepEqual(await readTrackingChoice(env), {
      kind: 'unreadable',
      message: `Cannot tell whether you turned tracking off: ${path} ${problem}. To write it again, run: npm run cli -- tracking off (or on)`,
    });
    assert.equal((await storeTrackingChoice(path, 'off')).ok, true);
    assert.deepEqual(await readTrackingChoice(env), { kind: 'off' });
  });
}

test('repairing a wrong "tracking" keeps the other fields', async (t) => {
  const { path } = await homeWithSettings(t, '{"tracking": "offf", "theme": "dark"}');
  assert.deepEqual(await storeTrackingChoice(path, 'off'), { ok: true, replacement: { kind: 'fields-kept' } });
  assert.deepEqual(JSON.parse(await readFile(path, 'utf8')), { tracking: 'off', theme: 'dark' });
  assert.deepEqual(await readdir(dirname(path)), ['settings.json']);
});

test('"tracking" in other capitals is not passed over, and storing a choice removes it', async (t) => {
  const { env, path } = await homeWithSettings(t, '{"Tracking": "off", "theme": "dark"}');
  const choice = await readTrackingChoice(env);
  assert.ok(choice.kind === 'unreadable' && choice.message.includes(`${path} has a "tracking" that is not written in small letters`));
  await storeTrackingChoice(path, 'off');
  assert.deepEqual(JSON.parse(await readFile(path, 'utf8')), { theme: 'dark', tracking: 'off' });
});

test('a file that only its indentation would make too large is written without it', async (t) => {
  const list = Array(2_400).fill(1);
  const { env, path } = await homeWithSettings(t, JSON.stringify({ list }));
  assert.equal((await storeTrackingChoice(path, 'off')).ok, true);
  assert.deepEqual(await readTrackingChoice(env), { kind: 'off' });
  assert.deepEqual(JSON.parse(await readFile(path, 'utf8')), { list, tracking: 'off' });
});

test('a file that would be too large to read again is left as it is', async (t) => {
  const { path } = await homeWithSettings(t, JSON.stringify({ text: 'x'.repeat(MAX_SETTINGS_BYTES - 15) }));
  const before = await readFile(path, 'utf8');
  const result = await storeTrackingChoice(path, 'off');
  assert.ok(!result.ok && result.message.endsWith('it would be too large. Remove other settings from it. Your choice was not stored.'));
  assert.equal(await readFile(path, 'utf8'), before);
});

async function copiesBeside(path: string): Promise<string[]> {
  const names = await readdir(dirname(path));
  return names.filter((name) => name.startsWith(`${basename(path)}.unusable-`));
}

test('a file whose fields cannot be read is kept beside the new one, and an earlier copy is not overwritten', async (t) => {
  const { path } = await homeWithSettings(t, '');
  for (const damaged of ['{"theme": "dark",}', 'damaged again']) {
    await writeFile(path, damaged);
    const result = await storeTrackingChoice(path, 'off');
    assert.ok(result.ok && result.replacement?.kind === 'copied');
    assert.equal(await readFile(result.replacement.copyPath, 'utf8'), damaged);
  }
  assert.equal((await copiesBeside(path)).length, 2);
  assert.deepEqual(JSON.parse(await readFile(path, 'utf8')), { tracking: 'off' });
});

test('when no copy can be made, the choice is stored all the same', async (t) => {
  const { env } = await emptyHome(t);
  // A name may have 255 characters. This one leaves room for the temporary file, not for a copy.
  const path = join(env.HOME!, 'x'.repeat(235));
  await writeFile(path, 'damaged');
  assert.deepEqual(await storeTrackingChoice(path, 'off'), { ok: true, replacement: { kind: 'not-copied', code: 'ENAMETOOLONG' } });
  assert.deepEqual(JSON.parse(await readFile(path, 'utf8')), { tracking: 'off' });
});

test('when the choice cannot be stored, no copy is left behind', async (t) => {
  const { env, path } = await homeWithSettings(t, 'damaged');
  // With a file size limit of 0 a copy (a second name) can be made, but nothing can be written.
  const command = 'ulimit -f 0; exec "$0" "$1" tracking off';
  const run = spawnSync('sh', ['-c', command, process.execPath, MAIN], { env, encoding: 'utf8' });
  assert.equal(run.status, 1);
  assert.match(run.stderr, /^Your choice was not stored: .* cannot be written \(EFBIG\)/);
  assert.deepEqual(await readdir(dirname(path)), ['settings.json']);
  assert.equal(await readFile(path, 'utf8'), 'damaged');
});

test('a file that may not be read is never taken as on', { skip: process.getuid?.() === 0 && 'root may read every file' }, async (t) => {
  const { env, path } = await homeWithSettings(t, '{"tracking": "off"}');
  await chmod(path, 0o000);
  const choice = await readTrackingChoice(env);
  assert.ok(choice.kind === 'unreadable' && choice.message.includes(`${path} cannot be read (EACCES)`));
  const result = await storeTrackingChoice(path, 'off');
  assert.ok(result.ok && result.replacement?.kind === 'copied');
});

test('a link to nothing is not the same as no file', async (t) => {
  const { env, path } = await emptyHome(t);
  const configFolder = dirname(dirname(path));
  // The file, its folder, or the whole configuration folder may be kept somewhere else.
  for (const linkPath of [configFolder, dirname(path), path]) {
    await mkdir(dirname(linkPath), { recursive: true });
    await symlink(join(env.HOME!, 'gone'), linkPath);
    const choice = await readTrackingChoice(env);
    assert.ok(choice.kind === 'unreadable' && choice.message.includes('is a link that leads nowhere'), linkPath);
    await rm(linkPath);
  }
});

test('a broken link higher up is found too, for HOME and for XDG_CONFIG_HOME', async (t) => {
  const { env } = await emptyHome(t);
  const link = join(env.HOME!, 'link');
  await symlink(join(env.HOME!, 'gone'), link);
  const environments = [{ HOME: link }, { HOME: join(link, 'person') }, { ...env, XDG_CONFIG_HOME: join(link, 'disk', 'config') }];
  for (const environment of environments) {
    const choice = await readTrackingChoice(environment);
    assert.ok(choice.kind === 'unreadable' && choice.message.includes('is a link that leads nowhere'), JSON.stringify(environment));
  }
});

const CHOOSE_AGAIN = 'npm run cli -- tracking off (or on)';

test('where storing a choice cannot help, the sentence says what to do first', async (t) => {
  const { env, path } = await emptyHome(t);
  const folder = dirname(path);
  const configFolder = dirname(folder);
  const gone = join(env.HOME!, 'gone');
  const linkProblem = (link: string) => `${path} cannot be read, because ${link} is a link that leads nowhere. Connect what it leads to, or remove that link, then run: ${CHOOSE_AGAIN}`;
  const cases: [problem: string, prepare: () => Promise<unknown>][] = [
    [linkProblem(configFolder), () => symlink(gone, configFolder)],
    [linkProblem(folder), () => mkdir(configFolder).then(() => symlink(gone, folder))],
    [`${path} is a folder, not a file. Move that folder away, then run: ${CHOOSE_AGAIN}`, () => mkdir(path, { recursive: true })],
    [
      `${path} cannot be read (ENOTDIR). Make sure that ${folder} is a folder you can open, then run: ${CHOOSE_AGAIN}`,
      () => mkdir(configFolder).then(() => writeFile(folder, 'a file')),
    ],
  ];
  for (const [problem, prepare] of cases) {
    await prepare();
    assert.deepEqual(await readTrackingChoice(env), { kind: 'unreadable', message: `Cannot tell whether you turned tracking off: ${problem}` });
    assert.deepEqual(await storeTrackingChoice(path, 'off'), { ok: false, message: `Your choice was not stored: ${problem}` });
    await rm(configFolder, { recursive: true });
  }
});

test('a broken link in the place of the file itself is replaced', async (t) => {
  const { env, path } = await emptyHome(t);
  await mkdir(dirname(path), { recursive: true });
  await symlink(join(env.HOME!, 'gone'), path);
  const choice = await readTrackingChoice(env);
  assert.ok(choice.kind === 'unreadable' && choice.message.endsWith(`${path} is a link that leads nowhere. To write it again, run: ${CHOOSE_AGAIN}`));
  assert.equal((await storeTrackingChoice(path, 'off')).ok, true);
  assert.deepEqual(await readTrackingChoice(env), { kind: 'off' });
});

test('a failed write gives one sentence, and leaves no half-written file', { skip: process.getuid?.() === 0 && 'root may write everywhere' }, async (t) => {
  const { path } = await homeWithSettings(t, '{"tracking": "on"}');
  await chmod(dirname(path), 0o500);
  const result = await storeTrackingChoice(path, 'off');
  // Before the checks, so that the folder can always be removed.
  await chmod(dirname(path), 0o700);
  assert.deepEqual(result, {
    ok: false,
    message: `Your choice was not stored: ${path} cannot be written (EACCES). Make sure that you may write in its folder and that the disk has space, then run the command again.`,
  });
  assert.deepEqual(await readdir(dirname(path)), ['settings.json']);
});

test('a pipe in the place of the file does not hold up the command', async (t) => {
  const { env, path } = await emptyHome(t);
  await mkdir(dirname(path), { recursive: true });
  execFileSync('mkfifo', [path]);
  const choice = await readTrackingChoice(env);
  assert.ok(choice.kind === 'unreadable' && choice.message.includes(`${path} is not an ordinary file`));
});

test('a link is read through, but replaced when a choice is stored', async (t) => {
  const { env, path } = await emptyHome(t);
  const elsewhere = join(env.HOME!, 'elsewhere.json');
  await writeFile(elsewhere, '{"tracking": "off"}');
  await mkdir(dirname(path), { recursive: true });
  await symlink(elsewhere, path);
  assert.deepEqual(await readTrackingChoice(env), { kind: 'off' });
  await storeTrackingChoice(path, 'on');
  assert.deepEqual(await readTrackingChoice(env), { kind: 'on' });
  assert.equal(await readFile(elsewhere, 'utf8'), '{"tracking": "off"}');
});

test('without a home folder the choice is not known', async () => {
  assert.deepEqual(await readTrackingChoice({}), {
    kind: 'no-home',
    message: 'Cannot tell whether you turned tracking off: neither HOME nor XDG_CONFIG_HOME names a folder by its full path. Set HOME and run again.',
  });
});

test('a home folder that does not exist is like no home folder', async (t) => {
  const { env } = await emptyHome(t);
  const missing = join(env.HOME!, 'missing');
  const message = `Cannot tell whether you turned tracking off: HOME names a folder that does not exist (${missing}). Connect it, or set HOME to another folder, and run again.`;
  assert.deepEqual(await readTrackingChoice({ HOME: missing }), { kind: 'no-home', message });
  // The same folder for XDG_CONFIG_HOME is ordinary: nothing was chosen yet.
  assert.deepEqual(await readTrackingChoice({ HOME: missing, XDG_CONFIG_HOME: missing }), { kind: 'on' });
});
