// What was paid for is found again after a project is opened in an empty folder. The voice command
// itself runs here, against a stand-in for the paid service: nothing can reach a network.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { after, before, beforeEach, test } from 'node:test';
import { runVoiceCommand } from '../../../apps/cli/src/voice-command.ts';
import { FAKE_KEY, fakeElevenLabs, speechReply, toneMp3 } from '../../../apps/media-executor/src/testing/fake-elevenlabs.ts';
import type { FakeElevenLabs } from '../../../apps/media-executor/src/testing/fake-elevenlabs.ts';
import { LOCAL_PRINCIPAL } from '../src/ports.ts';
import { createProject } from '../src/projects/create-project.ts';
import type { LocalFile } from '../src/projects/deck-files.ts';
import { keepPaidClips } from '../src/projects/keep-paid-clips.ts';
import { openProject } from '../src/projects/open-project.ts';
import type { OpenedProject } from '../src/projects/open-project.ts';
import { prepareVoice } from '../src/projects/prepare-voice.ts';
import { recordVoiceTrack } from '../src/projects/record-voice-track.ts';
import type { VersionRef } from '../src/projects/version-ref.ts';
import { voiceMediaType } from '../src/projects/voice-media-type.ts';
import { createSampleProject, sampleVersion, writeLocalFile } from '../src/testing/sample-project.ts';
import type { SampleProject } from '../src/testing/sample-project.ts';
import { createTestDatabase } from '../src/testing/test-database.ts';
import type { TestDatabase } from '../src/testing/test-database.ts';

const SCENES = 3;
const mp3 = await toneMp3(2);
const paidService = (): FakeElevenLabs => fakeElevenLabs(({ text }) => new Response(JSON.stringify(speechReply(text, mp3, 2))));

let testDatabase: TestDatabase;
let sample: SampleProject;
let version: VersionRef;
let folder: string;

before(async () => {
  testDatabase = await createTestDatabase({ migrated: true });
  sample = await createSampleProject(testDatabase.database);
});
after(async () => {
  await sample.remove();
  await testDatabase.drop();
});
beforeEach(async () => {
  const outcome = await createProject(sample.services, LOCAL_PRINCIPAL, { name: randomUUID(), prepared: sampleVersion(sample.picture), original: null });
  assert.ok(outcome.status === 'committed');
  version = outcome.value;
  folder = await openInEmptyFolder();
});

async function voice(flags: string[], service: FakeElevenLabs): Promise<{ exitCode: number; stdout: string }> {
  let stdout = '';
  const io = { stdout: { write: (text: string) => (stdout += text) }, stderr: { write: () => true } };
  const environment = { elevenLabsApiKey: FAKE_KEY, fetch: service.fetch };
  return { exitCode: await runVoiceCommand([folder, ...flags], io, { environment }), stdout };
}

const PAID_VOICE = ['--driver', 'elevenlabs', '--voice', 'voice123'];

// Approves what the preview would send.
async function payForVoice(service: FakeElevenLabs): Promise<number> {
  const { stdout } = await voice(PAID_VOICE, service);
  const digest = /--confirm-cost ([0-9a-f]{64})\n/.exec(stdout)?.[1] ?? assert.fail(stdout);
  return (await voice([...PAID_VOICE, '--confirm-cost', digest], service)).exitCode;
}

async function filesOfFolder(): Promise<LocalFile[]> {
  const entries = await readdir(folder, { recursive: true, withFileTypes: true });
  const paths = entries.filter((entry) => entry.isFile()).map((entry) => relative(folder, join(entry.parentPath, entry.name)));
  return Promise.all(paths.map(async (path) => {
    const bytes = await readFile(join(folder, path));
    // Written once more as it is, only for the description that this gives.
    const file = await writeLocalFile(folder, path, bytes);
    return { ...file, mediaType: voiceMediaType(bytes, bytes.length) ?? 'application/octet-stream' };
  }));
}

const voiceText = (): Promise<string> => readFile(join(folder, 'voice.json'), 'utf8');

async function openSaved(): Promise<OpenedProject> {
  const result = await openProject(sample.services, LOCAL_PRINCIPAL, { projectId: version.projectId });
  assert.ok(result.status === 'opened');
  return result.project;
}

// As the save command does: the paid clips first, also when there is no voice.json.
async function saveFolder(): Promise<void> {
  const files = await filesOfFolder();
  const kept = await keepPaidClips(sample.services, LOCAL_PRINCIPAL, { projectId: version.projectId, files });
  assert.ok(kept.status === 'committed' && kept.value.leftOut.length === 0, JSON.stringify(kept));
  if (!files.some((file) => file.path === 'voice.json')) {
    return;
  }
  const result = prepareVoice({ voiceText: await voiceText(), files });
  assert.ok(result.status === 'ready', JSON.stringify(result));
  const replaces = (await openSaved()).voice?.id ?? null;
  const recorded = await recordVoiceTrack(sample.services, LOCAL_PRINCIPAL, { ...version, prepared: result.prepared, replaces });
  assert.equal(recorded.status, 'committed');
}

async function openInEmptyFolder(): Promise<string> {
  const emptyFolder = join(sample.folder, randomUUID());
  await mkdir(emptyFolder);
  const { planText, voice: savedVoice, paidClips } = await openSaved();
  await writeFile(join(emptyFolder, 'plan.json'), planText ?? '');
  if (savedVoice !== null) {
    await writeFile(join(emptyFolder, 'voice.json'), savedVoice.voiceText);
  }
  for (const { path, object } of [...(savedVoice?.files ?? []), ...paidClips]) {
    await sample.services.objects.getFile(object, join(emptyFolder, path));
  }
  return emptyFolder;
}

test('a paid voice, then silence, then opened elsewhere: the paid voice comes back without paying', async () => {
  assert.equal(await payForVoice(paidService()), 0);
  await saveFolder();
  const paidVoice = await voiceText();
  assert.equal((await voice(['--driver', 'silence'], paidService())).exitCode, 0);
  await saveFolder();

  folder = await openInEmptyFolder();
  assert.notEqual(await voiceText(), paidVoice);
  const service = paidService();
  assert.equal((await voice(PAID_VOICE, service)).exitCode, 0);
  assert.equal(service.requests.length, 0);
  assert.equal(await voiceText(), paidVoice, 'every scene has its paid clip and its word times');
});

test('a paid run that stopped halfway leaves no voice.json, and its clips are still not paid for again', async () => {
  const stopsAtTheThird = fakeElevenLabs(({ text }, index) => (
    index < 2 ? new Response(JSON.stringify(speechReply(text, mp3, 2))) : new Response('{}', { status: 401 })));
  assert.equal(await payForVoice(stopsAtTheThird), 1);
  await assert.rejects(voiceText(), { code: 'ENOENT' });
  await saveFolder();

  folder = await openInEmptyFolder();
  const service = paidService();
  assert.equal(await payForVoice(service), 0);
  assert.equal(service.requests.length, SCENES - 2);
});
