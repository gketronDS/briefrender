// The whole way of a paid voice with the real pipeline: paid, saved, replaced by silence, saved,
// opened elsewhere, and found again without paying. A stand-in answers for the paid service.
import assert from 'node:assert/strict';
import { cp, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { createTestDatabase } from '../../../packages/server/src/testing/test-database.ts';
import type { TestDatabase } from '../../../packages/server/src/testing/test-database.ts';
import { FAKE_KEY, fakeElevenLabs, speechReply, toneMp3 } from '../../media-executor/src/testing/fake-elevenlabs.ts';
import type { FakeElevenLabs } from '../../media-executor/src/testing/fake-elevenlabs.ts';
import { fixtureDeckPath } from '../../media-executor/src/testing/fixture-decks.ts';
import { runCli } from '../src/cli.ts';
import { RENDER_DEFAULTS, readJobManifest } from '../src/job-manifest.ts';

const mp3 = await toneMp3(2);
const PAID_VOICE = ['--driver', 'elevenlabs', '--voice', 'voice123'];

let testDatabase: TestDatabase;
let scratch: string;
let service: FakeElevenLabs;
before(async () => {
  testDatabase = await createTestDatabase({ migrated: true });
  scratch = await mkdtemp(join(tmpdir(), 'briefrender-paid-voice-'));
  service = fakeElevenLabs(({ text }) => new Response(JSON.stringify(speechReply(text, mp3, 2))));
});
after(async () => {
  await testDatabase.drop();
  await rm(scratch, { recursive: true, force: true });
});

async function run(...argv: string[]): Promise<string> {
  let stdout = '';
  let stderr = '';
  const io = { stdout: { write: (text: string) => (stdout += text) }, stderr: { write: (text: string) => (stderr += text) } };
  const env = { BRIEFRENDER_DATABASE_URL: testDatabase.url, BRIEFRENDER_OBJECTS_FOLDER: join(scratch, 'objects'), ELEVENLABS_API_KEY: FAKE_KEY };
  assert.equal(await runCli(argv, io, { env, fetch: service.fetch }), 0, `${argv.join(' ')}: ${stdout}${stderr}`);
  return stdout;
}

// Approves what the preview would send.
async function payForVoice(folder: string): Promise<void> {
  const preview = await run('voice', folder, ...PAID_VOICE);
  const digest = /--confirm-cost ([0-9a-f]{64})\n/.exec(preview)?.[1] ?? assert.fail(preview);
  await run('voice', folder, ...PAID_VOICE, '--confirm-cost', digest);
}

const voiceText = (folder: string) => readFile(join(folder, 'voice.json'), 'utf8');

// What `render` looks at before it makes a video.
async function assertCanBeRendered(folder: string): Promise<void> {
  const job = await readJobManifest(folder, RENDER_DEFAULTS);
  assert.ok(job.status === 'ready', JSON.stringify(job));
  assert.ok(job.voice.sceneCount !== null && job.voice.sceneCount > 0);
  assert.deepEqual(job.voice.captionNotes, []);
}

test('a paid voice is never paid for twice, wherever its project is opened', { timeout: 120_000 }, async () => {
  const job = join(scratch, 'job');
  await run('decompose', fixtureDeckPath('basic-shapes'), '--out', job);
  await run('plan', job, '--stand-in');
  const created = await run('project', 'create', job);
  const projectId = /^Created project ([0-9a-f-]{36})\./.exec(created)?.[1] ?? assert.fail(created);

  await payForVoice(job);
  const requestsPaid = service.requests.length;
  assert.ok(requestsPaid > 0);
  assert.match(await run('project', 'status', job), /^Not saved: the voice has changed since version 1 /);
  assert.match(await run('project', 'save', job), /\nThe voice is kept with the project as track 1\.\n/);
  const paidVoice = await voiceText(job);
  const paid = join(scratch, 'paid');
  await run('project', 'open', projectId, '--out', paid);
  assert.equal(await voiceText(paid), paidVoice);
  await assertCanBeRendered(paid);

  await run('voice', job, '--driver', 'silence');
  assert.match(await run('project', 'save', job), /\nThe voice is kept with the project as track 2\.\n/);
  await rm(job, { recursive: true });

  const elsewhere = join(scratch, 'elsewhere');
  await run('project', 'open', projectId, '--out', elsewhere);
  assert.notEqual(await voiceText(elsewhere), paidVoice);
  await assertCanBeRendered(elsewhere);
  await run('voice', elsewhere, ...PAID_VOICE);
  assert.equal(service.requests.length, requestsPaid, 'nothing was sent again');
  assert.equal(await voiceText(elsewhere), paidVoice);
  await assertCanBeRendered(elsewhere);
  assert.match(await run('project', 'save', elsewhere), /\nThe voice is kept with the project as track 3\.\n/);
  assert.match(await run('project', 'status', elsewhere), /^Saved: /);

  // The way forward for a folder whose voice was refused: its own voice in a newly opened folder.
  const newest = join(scratch, 'newest');
  await run('voice', paid, '--driver', 'silence');
  await run('project', 'open', projectId, '--out', newest);
  for (const name of ['voice.json', 'voice']) {
    await cp(join(paid, name), join(newest, name), { recursive: true });
  }
  assert.match(await run('project', 'save', newest), /\nThe voice is kept with the project as track 4\.\n/);
  assert.equal(await voiceText(newest), await voiceText(paid));
});
