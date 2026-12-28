// The whole way with the real pipeline: make a job, save it, lose the folder, open the project,
// change it, save it again. An opened folder must compile to exactly the same video.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createTestDatabase } from '../../../packages/server/src/testing/test-database.ts';
import type { TestDatabase } from '../../../packages/server/src/testing/test-database.ts';
import { fixtureDeckPath } from '../../media-executor/src/testing/fixture-decks.ts';
import { pngOf } from '../../media-executor/src/testing/png.ts';
import { runCli } from '../src/cli.ts';
import { RENDER_DEFAULTS, manifestText, readJobManifest } from '../src/job-manifest.ts';

const SAMPLES = fileURLToPath(new URL('../../media-executor/src/brief-deck/samples/', import.meta.url));

let testDatabase: TestDatabase;
let scratch: string;
before(async () => {
  testDatabase = await createTestDatabase();
  scratch = await mkdtemp(join(tmpdir(), 'briefrender-round-trip-'));
  await run('project', 'migrate');
});
after(async () => {
  await testDatabase.drop();
  await rm(scratch, { recursive: true, force: true });
});

async function run(...argv: string[]): Promise<string> {
  let stdout = '';
  let stderr = '';
  const io = { stdout: { write: (text: string) => (stdout += text) }, stderr: { write: (text: string) => (stderr += text) } };
  const env = { BRIEFRENDER_DATABASE_URL: testDatabase.url, BRIEFRENDER_OBJECTS_FOLDER: join(scratch, 'objects') };
  const noNetwork = async () => assert.fail('a request was sent');
  assert.equal(await runCli(argv, io, { env, fetch: noNetwork }), 0, `${argv.join(' ')}: ${stderr}`);
  return stdout;
}

async function manifestOf(folder: string): Promise<string> {
  const job = await readJobManifest(folder, RENDER_DEFAULTS);
  assert.ok(job.status === 'ready', JSON.stringify(job));
  return manifestText(job.manifest);
}

async function assertSameJob(folder: string, other: string): Promise<void> {
  for (const name of ['deck.json', 'plan.json']) {
    assert.equal(await readFile(join(folder, name), 'utf8'), await readFile(join(other, name), 'utf8'), name);
  }
  assert.equal(await manifestOf(folder), await manifestOf(other));
}

// Changes the words of the plan's second scene, through the command a person uses.
async function editSecondScene(folder: string): Promise<void> {
  const inspected = JSON.parse(await run('inspect', folder, '--json')) as { plan: { revision: number; fingerprint: string; scenes: { id: string }[] } };
  const { revision, fingerprint, scenes } = inspected.plan;
  const ops = [{ op: 'replace', path: `/scenes/${scenes[1]?.id}/duration`, value: 7 }];
  const opsPath = join(scratch, 'ops.json');
  await writeFile(opsPath, JSON.stringify({ base_revision: revision, base_fingerprint: fingerprint, ops }));
  await run('edit', folder, '--ops', opsPath);
}

// From a finished job folder to version 2 and back again.
async function roundTrip(job: string, createOptions: string[]): Promise<{ created: string; opened: string }> {
  await run('plan', job, '--stand-in');
  const created = await run('project', 'create', job, ...createOptions);
  const projectId = /^Created project ([0-9a-f-]{36})\./.exec(created)?.[1] ?? assert.fail(created);
  const putAway = `${job}-put-away`;
  await rename(job, putAway);

  const reopened = `${job}-reopened`;
  await run('project', 'open', projectId, '--out', reopened);
  await assertSameJob(reopened, putAway);
  await editSecondScene(reopened);
  assert.match(await run('project', 'status', reopened), /^Not saved: plan\.json has changed since version 1 /);
  assert.match(await run('project', 'save', reopened), /^Saved as version 2\.\n/);
  assert.match(await run('project', 'status', reopened), /^Saved: /);

  const opened = `${job}-again`;
  await run('project', 'open', projectId, '--out', opened);
  await assertSameJob(opened, reopened);
  assert.notEqual(await manifestOf(opened), await manifestOf(putAway));
  await run('project', 'open', projectId, '--out', `${job}-first`, '--version', '1');
  await assertSameJob(`${job}-first`, putAway);
  return { created, opened };
}

test('a PowerPoint deck with its original', { timeout: 120_000 }, async () => {
  const job = join(scratch, 'pptx');
  const deckPath = fixtureDeckPath('basic-shapes');
  await run('decompose', deckPath, '--out', job);
  const { created } = await roundTrip(job, ['--name', 'Quarterly results', '--original', deckPath]);
  assert.doesNotMatch(created, /original/);
  assert.match(created, /^Not kept, so only in this folder: plan-cost\.json, plan-written\.json$/m);
  assert.match(await run('project', 'list'), /version 2, .+, 3 scenes, .+, original kept {2}"Quarterly results"/);
});

test('a brief with a logo and no slide pictures', { timeout: 120_000 }, async () => {
  const brandFolder = join(scratch, 'brand');
  await mkdir(brandFolder);
  await writeFile(join(brandFolder, 'logo.png'), pngOf(300, 90));
  const brand = JSON.parse(await readFile(join(SAMPLES, 'night-shift.brand.json'), 'utf8')) as object;
  await writeFile(join(brandFolder, 'brand.json'), JSON.stringify({ ...brand, logo: 'logo.png' }));
  const job = join(scratch, 'brief');
  await run('brief', join(SAMPLES, 'week-of-pull-requests.brief.json'), '--out', job, '--brand', join(brandFolder, 'brand.json'));
  const { created, opened } = await roundTrip(job, []);
  assert.doesNotMatch(created, /PowerPoint/);
  const deck = JSON.parse(await readFile(join(opened, 'deck.json'), 'utf8')) as { brand: { logo: { path: string } } };
  assert.deepEqual(await readFile(join(opened, deck.brand.logo.path)), await readFile(join(brandFolder, 'logo.png')));
});
