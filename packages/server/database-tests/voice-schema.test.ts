import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, beforeEach, test } from 'node:test';
import { CLIP_EXTENSIONS } from '../../render/src/ffmpeg/audio-steps.ts';
import { LOCAL_PRINCIPAL, objectKey } from '../src/ports.ts';
import { insertProject } from '../src/testing/saved-rows.ts';
import { createTestDatabase } from '../src/testing/test-database.ts';
import type { TestDatabase } from '../src/testing/test-database.ts';

const WORKSPACE = LOCAL_PRINCIPAL.workspaceId;
const OTHER_WORKSPACE = randomUUID();
const OWN_FILE = 'b'.repeat(64);
const OTHERS_FILE = 'c'.repeat(64);

let testDatabase: TestDatabase;
let projectId: string;

before(async () => {
  testDatabase = await createTestDatabase({ migrated: true });
  await write("INSERT INTO workspaces VALUES ($1, 'Other', now())", [OTHER_WORKSPACE]);
  for (const [workspaceId, sha256] of [[WORKSPACE, OWN_FILE], [OTHER_WORKSPACE, OTHERS_FILE]]) {
    await write("INSERT INTO objects VALUES ($1, $2, 3, 'audio/wav', $3, now())", [workspaceId, sha256, objectKey(workspaceId, sha256)]);
  }
});
after(() => testDatabase.drop());
beforeEach(async () => {
  projectId = await insertProject(testDatabase.database);
});

function write(statement: string, values: unknown[] = []): Promise<unknown> {
  return testDatabase.database.write((sql) => sql.query(statement, values));
}

function insertTrack(number: number, versionNumber = 1, body = '{}', id: string = randomUUID()): Promise<unknown> {
  const statement = "INSERT INTO voice_tracks VALUES ($1, $2, $3, $4, $5, $6, $7, 'local', now())";
  return write(statement, [WORKSPACE, projectId, number, id, versionNumber, body, 'a'.repeat(64)]);
}

function insertFile(path: string, sha256 = OWN_FILE): Promise<unknown> {
  return write('INSERT INTO voice_files VALUES ($1, $2, 1, $3, $4)', [WORKSPACE, projectId, path, sha256]);
}

test('a track and its files cannot change', async () => {
  await insertTrack(1);
  await insertFile('voice/s1.wav');
  await assert.rejects(write("UPDATE voice_tracks SET actor = 'someone'"), { constraint: 'never_changes' });
  await assert.rejects(write("UPDATE voice_files SET path = 'voice/s2.wav'"), { constraint: 'never_changes' });
});

test('a track has a number and an id of its own, a version that exists and an object as its text', async () => {
  const id = randomUUID();
  await insertTrack(1, 1, '{}', id);
  await assert.rejects(insertTrack(1), { constraint: 'voice_tracks_pkey' });
  await assert.rejects(insertTrack(2, 1, '{}', id), { constraint: 'voice_tracks_id_key' });
  await assert.rejects(insertTrack(0), { constraint: 'voice_tracks_number_check' });
  await assert.rejects(insertTrack(2, 9), { constraint: 'voice_tracks_workspace_id_project_id_version_number_fkey' });
  await assert.rejects(insertTrack(2, 1, 'null'), { constraint: 'voice_tracks_body_check' });
});

test('a file outside the workspace is refused', async () => {
  await insertTrack(1);
  await assert.rejects(insertFile('voice/s1.wav', OTHERS_FILE), { constraint: 'voice_files_workspace_id_object_sha256_fkey' });
});

test('sound may lie anywhere in the folder, and word times where the voice command writes them', async () => {
  await insertTrack(1);
  const soundFiles = CLIP_EXTENSIONS.flatMap((extension) => [`voice/s1${extension}`, `recordings/Ann${extension.toUpperCase()}`]);
  const paidFiles = ['voice/elevenlabs/s1-0a.mp3', 'voice/elevenlabs/s1-0a.json', 'paid-voice-s1-0a.mp3', 'paid-voice-s1-0a.json'];
  const longest = `${'𝄞'.repeat(496)}.wav`; // 500 characters of up to four bytes.
  for (const path of [...soundFiles, ...paidFiles, longest]) {
    await insertFile(path);
  }
});

test('no path can take the place of a document, leave the folder or be too long', async () => {
  await insertTrack(1);
  const paths = [
    `${'a'.repeat(497)}.wav`,
    'deck.json', 'plan.json', 'voice.json', 'project.json', 'recordings/s1.json', 'voice/s1.html', 'voice/', '',
    // A folder with the name of a document, or of the lock beside it, would be in its way.
    'plan.json/s1.wav', 'Plan.JSON/s1.wav', 'plan.json.lock/s1.wav',
    // The pictures of the deck lie there.
    'assets/s1.wav', 'ASSETS/s1.wav', 'assets/a.png/s1.wav',
    '/voice/s1.wav', '../s1.wav', 'voice/../../s1.wav', 'voice/../plan.json', 'voice\\..\\..\\s1.wav', 'paid-voice-x/../plan.json',
  ];
  for (const path of paths) {
    await assert.rejects(insertFile(path), { constraint: 'voice_files_path_check' }, path);
  }
});

function insertPaidClip(path: string, number = 1, sha256 = OWN_FILE): Promise<unknown> {
  return write('INSERT INTO paid_clips VALUES ($1, $2, $3, $4, $5, now())', [WORKSPACE, projectId, path, number, sha256]);
}

test('a paid clip is kept without any voice track, and each file that had its name', async () => {
  const path = 'voice/elevenlabs/s1-0a.mp3';
  await insertPaidClip(path);
  await insertPaidClip(path, 2);
  await assert.rejects(insertPaidClip(path, 2), { constraint: 'paid_clips_pkey' });
  await assert.rejects(insertPaidClip(path, 0), { constraint: 'paid_clips_number_check' });
  await assert.rejects(insertPaidClip(path, 3, OTHERS_FILE), { constraint: 'paid_clips_workspace_id_object_sha256_fkey' });
  await assert.rejects(write('UPDATE paid_clips SET number = 9'), { constraint: 'never_changes' });
});

test('paid clips lie only in the two places where the voice command saves them', async () => {
  for (const path of ['voice/elevenlabs/s1-0a.json', 'voice/elevenlabs/s1-0a.WAV', 'paid-voice-s1-0a.mp3', 'paid-voice-s1-0a.json']) {
    await insertPaidClip(path);
  }
  const elsewhere = [
    'voice/s1.mp3', 'voice/say/s1.aiff', 'voice/elevenlabs/', 'voice/elevenlabs/s1.html', 'voice/elevenlabs/a.mp3/b.mp3', 'x/paid-voice-s1.mp3',
    'plan.json', 'paid-voice-x/../plan.json', 'voice/elevenlabs/..\\..\\a.mp3', '../voice/elevenlabs/a.mp3', `paid-voice-${'a'.repeat(486)}.mp3`,
  ];
  for (const path of elsewhere) {
    await assert.rejects(insertPaidClip(path), { constraint: 'paid_clips_path_check' }, path);
  }
});
