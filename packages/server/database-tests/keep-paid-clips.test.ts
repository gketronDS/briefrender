import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, beforeEach, test } from 'node:test';
import type { MutationOutcome } from '../src/db/run-mutation.ts';
import { LOCAL_PRINCIPAL } from '../src/ports.ts';
import type { Principal } from '../src/ports.ts';
import { createProject } from '../src/projects/create-project.ts';
import type { LocalFile } from '../src/projects/deck-files.ts';
import { keepPaidClips } from '../src/projects/keep-paid-clips.ts';
import type { KeptPaidClips } from '../src/projects/keep-paid-clips.ts';
import { storedObject } from '../src/projects/project-services.ts';
import { countRows } from '../src/testing/saved-rows.ts';
import { createSampleProject, sampleVersion, writeLocalFile } from '../src/testing/sample-project.ts';
import type { SampleProject } from '../src/testing/sample-project.ts';
import { createTestDatabase } from '../src/testing/test-database.ts';
import type { TestDatabase } from '../src/testing/test-database.ts';

const STRANGER: Principal = { ...LOCAL_PRINCIPAL, workspaceId: randomUUID() };
const PATH = 'voice/elevenlabs/s1-0a.mp3';

let testDatabase: TestDatabase;
let sample: SampleProject;
let projectId: string;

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
  projectId = outcome.value.projectId;
});

const clip = (content: string, path = PATH): Promise<LocalFile> => writeLocalFile(sample.folder, path, content, 'audio/mpeg');
const keep = (files: LocalFile[], changes: { mutationId?: string; projectId?: string } = {}, principal = LOCAL_PRINCIPAL) => (
  keepPaidClips(sample.services, principal, { projectId, files, ...changes }));
const rows = () => countRows(testDatabase.database, ['paid_clips', 'objects', 'mutation_receipts', 'project_versions']);

function added(outcome: MutationOutcome<KeptPaidClips>): number {
  assert.ok(outcome.status === 'committed', JSON.stringify(outcome));
  return outcome.value.added;
}

async function newestContent(path = PATH): Promise<string> {
  const [row] = await testDatabase.database.readSnapshot((sql) => sql.query<{ sha256: string }>(
    'SELECT object_sha256 AS sha256 FROM paid_clips WHERE project_id = $1 AND path = $2 ORDER BY number DESC LIMIT 1', [projectId, path]));
  return row.sha256;
}

test('clips are kept without a voice.json, and keeping them again changes nothing', async () => {
  const files = [await clip('sound'), await clip('no record at all', 'paid-voice-s2-0b.json')];
  const tooDeep = await clip('sound', 'voice/elevenlabs/old/s1.mp3');
  const first = await keep([...files, tooDeep, sample.picture]);
  assert.deepEqual(first, { status: 'committed', value: { projectId, added: 2, leftOut: [tooDeep.path] }, replayed: false });
  for (const file of files) {
    assert.ok(await sample.services.objects.has(storedObject(LOCAL_PRINCIPAL, file)));
  }
  const before = await rows();
  assert.deepEqual(await keep([...files].reverse()), { status: 'committed', value: { projectId, added: 0, leftOut: [] }, replayed: true });
  assert.deepEqual(await rows(), before);
  // Only what is new is kept once more.
  assert.equal(added(await keep([...files, await clip('more', 'voice/elevenlabs/s3-0c.mp3')])), 1);
});

test('an edited clip does not replace the paid one, and the newest kept is the newest, also when it is an earlier one', async () => {
  const paid = await clip('paid');
  assert.equal(added(await keep([paid])), 1);
  const edited = await clip('edited');
  assert.equal(added(await keep([edited])), 1);
  assert.equal(await newestContent(), edited.sha256);
  await clip('paid');
  assert.equal(added(await keep([paid])), 1);
  assert.equal(await newestContent(), paid.sha256);
});

test('a request sent again under its own id is not carried out twice', async () => {
  const [mine, theirs] = [await clip('mine', 'paid-voice-a.mp3'), { ...(await clip('theirs', 'paid-voice-b.mp3')), path: 'paid-voice-a.mp3' }];
  const first = await keep([mine], { mutationId: `${projectId}-1` });
  await keep([theirs]);
  assert.deepEqual(await keep([mine], { mutationId: `${projectId}-1` }), { ...first, replayed: true });
  assert.equal(await newestContent('paid-voice-a.mp3'), theirs.sha256);
  const reused = await keep([theirs], { mutationId: `${projectId}-1` });
  assert.ok(reused.status === 'refused' && reused.refusal.code === 'mutation_reused');
  // An id counts as used also when there was nothing left to keep.
  await keep([theirs], { mutationId: `${projectId}-2` });
  const reusedToo = await keep([mine], { mutationId: `${projectId}-2` });
  assert.ok(reusedToo.status === 'refused' && reusedToo.refusal.code === 'mutation_reused');
});

test('an unknown project and one of another workspace are refused alike; an id in capitals is the same project', async () => {
  const file = await clip(randomUUID());
  const unknown = await keep([file], { projectId: randomUUID() });
  assert.ok(unknown.status === 'refused' && unknown.refusal.code === 'project_not_found');
  assert.deepEqual(await keep([file], { projectId: 'not-an-id' }), unknown);
  assert.deepEqual(await keep([file], {}, STRANGER), unknown);
  assert.equal(await sample.services.objects.has(storedObject(STRANGER, file)), false);
  assert.deepEqual(await keep([file], { projectId: projectId.toUpperCase() }), { status: 'committed', value: { projectId, added: 1, leftOut: [] }, replayed: false });
  const twice = await keep([file, file]);
  assert.ok(twice.status === 'refused' && twice.refusal.code === 'invalid_document');
});
