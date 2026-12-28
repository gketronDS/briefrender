// Which subfolders are listed as videos, in which order, and with which words.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { cp, mkdir, mkdtemp, readFile, rename, rm, symlink, truncate, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { findUnsafeCharacter } from '../../../packages/contracts/src/testing/unsafe-characters.ts';
import { runCli } from '../../cli/src/cli.ts';
import { takeIn } from '../../cli/src/take-in.ts';
import { writeMarkerJob } from '../../media-executor/src/testing/marker-job.ts';
import { createJobFileList } from '../../script-editor/job-file-list.ts';
import { readScriptView } from '../../script-editor/script-view.ts';
import { NO_NETWORK } from '../../script-editor/testing/editor-client.ts';
import { createFolderProjects } from './folder-projects.ts';
import { ProjectStoreProblem } from './project-store.ts';
import { LOCAL_PRINCIPAL } from './web-app.ts';

const scratch = await mkdtemp(join(tmpdir(), 'briefrender-folder-projects-'));
after(() => rm(scratch, { recursive: true, force: true }));
const markerJob = join(scratch, 'marker');
await writeMarkerJob(markerJob);

let folderCount = 0;
async function videosFolder(names: string[]): Promise<string> {
  folderCount += 1;
  const root = join(scratch, `videos-${folderCount}`);
  await mkdir(root);
  for (const name of names) {
    await cp(markerJob, join(root, name), { recursive: true });
  }
  return root;
}

async function setChanged(folder: string, day: number): Promise<void> {
  const time = new Date(Date.UTC(2026, 0, day));
  for (const file of ['deck.json', 'plan.json']) {
    await utimes(join(folder, file), time, time);
  }
}

test('the video that changed last comes first', async () => {
  const root = await videosFolder(['old', 'new', 'middle']);
  await setChanged(join(root, 'old'), 1);
  await setChanged(join(root, 'middle'), 2);
  await setChanged(join(root, 'new'), 3);
  const store = await createFolderProjects(root);
  const listed = await store.list(LOCAL_PRINCIPAL);
  assert.deepEqual(listed.map((project) => project.title), ['new', 'middle', 'old']);
  assert.equal(listed[0]?.changedAt, '2026-01-03T00:00:00.000Z');
  const later = new Date(Date.UTC(2026, 0, 9));
  await utimes(join(root, 'old', 'plan.json'), later, later);
  assert.equal((await store.list(LOCAL_PRINCIPAL))[0]?.title, 'old');
});

test('the length is the one that the editor shows, with and without audio', async () => {
  const root = await videosFolder(['plain', 'voiced']);
  const quiet = { stdout: { write: () => true }, stderr: { write: () => true } };
  assert.equal(await runCli(['voice', join(root, 'voiced'), '--driver', 'silence'], quiet), 0);
  const listed = await (await createFolderProjects(root)).list(LOCAL_PRINCIPAL);
  for (const name of ['plain', 'voiced']) {
    const read = await readScriptView(join(root, name), createJobFileList(join(root, name), ''), { hasKey: false, freeDrivers: [] });
    assert.ok('view' in read);
    const project = listed.find(({ title }) => title === name);
    assert.deepEqual([project?.sceneCount, project?.totalSeconds, project?.problem], [read.view.scenes.length, read.view.totalSeconds, null]);
  }
  assert.notEqual(listed[0]?.totalSeconds, listed[1]?.totalSeconds);
});

test('a folder that is no video is not listed; one that cannot be opened is, with one sentence', async () => {
  const root = await videosFolder(['no-plan', 'no-deck', 'bad-plan', 'other-deck', 'deck-folder']);
  await mkdir(join(root, 'empty'));
  await writeFile(join(root, 'a-file'), '');
  await rm(join(root, 'no-plan', 'plan.json'));
  await rm(join(root, 'no-deck', 'deck.json'));
  await writeFile(join(root, 'bad-plan', 'plan.json'), '{');
  const plan = JSON.parse(await readFile(join(markerJob, 'plan.json'), 'utf8'));
  await writeFile(join(root, 'other-deck', 'plan.json'), JSON.stringify({ ...plan, deck_id: 'another' }));
  await rm(join(root, 'deck-folder', 'deck.json'));
  await mkdir(join(root, 'deck-folder', 'deck.json'));
  const store = await createFolderProjects(root);
  const listed = await store.list(LOCAL_PRINCIPAL);
  const problems = Object.fromEntries(listed.map(({ title, problem }) => [title, problem]));
  assert.equal(listed.length, 5);
  assert.equal(problems['no-plan'], null);
  assert.deepEqual(listed.filter(({ state }) => state === 'draft').map(({ title }) => title).sort(), ['no-plan']);
  assert.match(problems['no-deck'] ?? '', /deck\.json is missing/);
  assert.match(problems['bad-plan'] ?? '', /^Cannot read plan: plan\.json is not a video plan/);
  assert.match(problems['other-deck'] ?? '', /made from deck/);
  assert.match(problems['deck-folder'] ?? '', /deck\.json is not a readable file/);
  for (const project of listed.filter(({ title }) => ['no-deck', 'deck-folder'].includes(title))) {
    assert.equal(await store.open(LOCAL_PRINCIPAL, project.id), null, project.title);
    await assert.rejects(store.change(LOCAL_PRINCIPAL, project.id, async () => 1), ProjectStoreProblem);
  }
});

test('a folder with only a source.json is a draft, and says when that cannot be read', async () => {
  const root = await videosFolder([]);
  await takeIn({ filename: 'a.txt', bytes: Buffer.from('We sell two plans.') }, { outputDir: join(root, 'page'), fetch: NO_NETWORK });
  await mkdir(join(root, 'broken-page'));
  await writeFile(join(root, 'broken-page', 'source.json'), '{');
  await mkdir(join(root, 'linked-page'));
  await symlink(join(root, 'page', 'source.json'), join(root, 'linked-page', 'source.json'));
  const time = new Date(Date.UTC(2026, 0, 3));
  await utimes(join(root, 'page', 'source.json'), time, time);
  const store = await createFolderProjects(root);
  const listed = await store.list(LOCAL_PRINCIPAL);
  assert.equal(listed.find(({ title }) => title === 'page')?.changedAt, '2026-01-03T00:00:00.000Z');
  const found = Object.fromEntries(listed.map(({ title, state, problem }) => [title, [state, problem]]));
  assert.deepEqual(found.page, ['draft', null]);
  assert.equal(found['broken-page']?.[0], 'draft');
  assert.ok(found['broken-page']?.[1]);
  assert.match(found['linked-page']?.[1] ?? '', /source\.json is not a readable file/);
  for (const { id, title } of listed) {
    assert.equal((await store.open(LOCAL_PRINCIPAL, id)) !== null, title === 'page', title);
  }
});

test('any folder name is shown safely, and its id is an address', async () => {
  const names = ['<img src=x onerror=alert(1)>', 'red\u001b[31m\nline', 'x'.repeat(255), '..  ..', "it's $(mine)"];
  const root = await videosFolder(names);
  const store = await createFolderProjects(root);
  const listed = await store.list(LOCAL_PRINCIPAL);
  assert.equal(listed.length, names.length);
  for (const project of listed) {
    assert.match(project.id, /^[0-9a-f]{32}$/);
    assert.equal(findUnsafeCharacter(project.title), null);
  }
  // As it is: the page shows it as text.
  assert.ok(listed.some(({ title }) => title === '<img src=x onerror=alert(1)>'));
  const opened = await Promise.all(listed.map(({ id }) => store.open(LOCAL_PRINCIPAL, id)));
  assert.deepEqual(new Set(opened.map((project) => project?.folder)), new Set(names.map((name) => join(root, name))));
});

test('links are not followed: neither a folder nor its files can lead out', async () => {
  const root = await videosFolder(['inside', 'linked-deck']);
  await symlink(markerJob, join(root, 'link-out'));
  await symlink(join(root, 'inside'), join(root, 'link-in'));
  await rm(join(root, 'linked-deck', 'deck.json'));
  await symlink(join(markerJob, 'deck.json'), join(root, 'linked-deck', 'deck.json'));
  const store = await createFolderProjects(root);
  const listed = await store.list(LOCAL_PRINCIPAL);
  assert.deepEqual(listed.map(({ title }) => title).sort(), ['inside', 'linked-deck']);
  const linkedDeck = listed.find(({ title }) => title === 'linked-deck');
  assert.match(linkedDeck?.problem ?? '', /not a readable file inside its folder/);

  // Looked up again on each open: the folder has become a link since the list.
  const inside = listed.find(({ title }) => title === 'inside')?.id ?? '';
  assert.deepEqual(await store.open(LOCAL_PRINCIPAL, inside), { folder: join(root, 'inside'), title: 'inside', state: 'video' });
  await rename(join(root, 'inside'), join(scratch, 'moved-away'));
  await symlink(join(scratch, 'moved-away'), join(root, 'inside'));
  assert.equal(await store.open(LOCAL_PRINCIPAL, inside), null);
  for (const id of ['', 'inside', '../marker', '0'.repeat(32)]) {
    assert.equal(await store.open(LOCAL_PRINCIPAL, id), null, id);
  }
});

test('work on a project gets its folder, and what it throws comes out as it is', async () => {
  const root = await videosFolder(['one']);
  const store = await createFolderProjects(root);
  const id = (await store.list(LOCAL_PRINCIPAL))[0]?.id ?? '';
  assert.equal(await store.change(LOCAL_PRINCIPAL, id, async (folder) => folder), join(root, 'one'));
  const failure = new Error('no luck');
  await assert.rejects(store.change(LOCAL_PRINCIPAL, id, () => Promise.reject(failure)), failure);
  await assert.rejects(store.change(LOCAL_PRINCIPAL, '0'.repeat(32), async () => 1), /not there any more/);
});

test('too much audio is not read: the video stays, without its length', async () => {
  const root = await videosFolder(['much-audio', 'broken-too', 'normal']);
  const quiet = { stdout: { write: () => true }, stderr: { write: () => true } };
  for (const name of ['much-audio', 'broken-too']) {
    assert.equal(await runCli(['voice', join(root, name), '--driver', 'silence'], quiet), 0);
    const voice = JSON.parse(await readFile(join(root, name, 'voice.json'), 'utf8'));
    // A file with a hole: it is long but takes no space.
    await truncate(join(root, name, voice.scenes[0].file), 500_000_000);
  }
  await writeFile(join(root, 'broken-too', 'plan.json'), '{');
  const listed = await (await createFolderProjects(root)).list(LOCAL_PRINCIPAL);
  const byTitle = Object.fromEntries(listed.map((project) => [project.title, project]));
  assert.deepEqual([byTitle['much-audio']?.sceneCount, byTitle['much-audio']?.totalSeconds, byTitle['much-audio']?.problem], [3, null, null]);
  assert.match(byTitle['broken-too']?.problem ?? '', /plan\.json is not a video plan/);
  assert.ok((byTitle.normal?.totalSeconds ?? 0) > 0);
});

test('without a plan it is a draft that opens, unless its deck cannot be read', async () => {
  const root = await videosFolder(['fine', 'broken', 'huge']);
  for (const name of ['fine', 'broken', 'huge']) {
    await rm(join(root, name, 'plan.json'));
  }
  await writeFile(join(root, 'broken', 'deck.json'), '{');
  await truncate(join(root, 'huge', 'deck.json'), 500_000_000);
  const store = await createFolderProjects(root);
  const listed = await store.list(LOCAL_PRINCIPAL);
  const problems = Object.fromEntries(listed.map(({ title, problem }) => [title, problem]));
  assert.equal(problems.fine, null);
  for (const { id, title } of listed) {
    assert.equal((await store.open(LOCAL_PRINCIPAL, id))?.state, title === 'fine' ? 'draft' : undefined);
  }
  assert.match(problems.broken ?? '', /^Cannot read deck: deck\.json is not a deck/);
  assert.equal(problems.huge, 'Cannot read deck: deck.json is larger than 100 MB');
});

test('folders that come and go while the list is read do not fail it', async (t) => {
  const root = await videosFolder(['steady']);
  for (let index = 0; index < 20; index += 1) {
    await mkdir(join(root, `moving-${index}`));
    await writeFile(join(root, `moving-${index}`, 'deck.json'), '{');
  }
  // A process of its own, so that it renames folders between any two steps of the list.
  const renameForever = `
    const { renameSync } = require('node:fs');
    for (let index = 0; ; index = (index + 1) % 20) {
      const folder = process.argv[1] + '/moving-' + index;
      renameSync(folder, folder + '-away');
      renameSync(folder + '-away', folder);
      if (index === 0) process.stdout.write('.');
    }`;
  const mover = spawn(process.execPath, ['-e', renameForever, root], { stdio: ['ignore', 'pipe', 'inherit'] });
  t.after(() => mover.kill('SIGKILL'));
  await once(mover.stdout, 'data');
  mover.stdout.resume();
  const store = await createFolderProjects(root);
  for (let round = 0; round < 100; round += 1) {
    const listed = await store.list(LOCAL_PRINCIPAL);
    assert.ok(listed.some(({ title, problem }) => title === 'steady' && problem === null));
  }
  assert.equal(mover.exitCode, null);
});

test('a folder that is gone, or no folder of videos, is said in a sentence', async () => {
  const root = await videosFolder([]);
  const store = await createFolderProjects(root);
  assert.deepEqual(await store.list(LOCAL_PRINCIPAL), []);
  await Promise.all(Array.from({ length: 2_001 }, (_, index) => writeFile(join(root, `file-${index}`), '')));
  await assert.rejects(store.list(LOCAL_PRINCIPAL), (error) => error instanceof ProjectStoreProblem && /more than 2000/.test(error.message));
  await rm(root, { recursive: true });
  await assert.rejects(store.list(LOCAL_PRINCIPAL), (error) => error instanceof ProjectStoreProblem && /\(ENOENT\)/.test(error.message));
  await assert.rejects(createFolderProjects(root), /ENOENT/);

  // The default folder: nothing is in it until someone makes it.
  const patient = await createFolderProjects(root, { mayBeMissing: true });
  assert.deepEqual(await patient.list(LOCAL_PRINCIPAL), []);
  assert.equal(await patient.open(LOCAL_PRINCIPAL, '0'.repeat(32)), null);
  await cp(markerJob, join(root, 'made-later'), { recursive: true });
  const [made] = await patient.list(LOCAL_PRINCIPAL);
  assert.equal(made?.title, 'made-later');
  assert.deepEqual(await patient.open(LOCAL_PRINCIPAL, made?.id ?? ''), { folder: join(root, 'made-later'), title: 'made-later', state: 'video' });
});
