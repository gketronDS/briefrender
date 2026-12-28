import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, beforeEach, test } from 'node:test';
import { PROJECT_FILE, readProjectLink, writeProjectLink } from './project-link.ts';
import type { ProjectLink } from './project-link.ts';

const scratch = await mkdtemp(join(tmpdir(), 'briefrender-project-link-'));
after(() => rm(scratch, { recursive: true, force: true }));

let folder: string;
beforeEach(async () => {
  folder = await mkdtemp(join(scratch, 'job-'));
});

const LINK: ProjectLink = { projectId: 'project-1', versionNumber: 4, versionId: 'version-4', voiceTrackId: null, pending: null };

test('a link comes back as it was written, with and without a voice and a save in progress', async () => {
  const saving: ProjectLink = { ...LINK, pending: { kind: 'version', mutationId: `saveVersion:${'a'.repeat(64)}` } };
  const voiced: ProjectLink = { ...LINK, voiceTrackId: 'track-2' };
  const recording: ProjectLink = { ...voiced, pending: { kind: 'voice', mutationId: `recordVoiceTrack:${'a'.repeat(64)}` } };
  for (const link of [LINK, saving, voiced, recording]) {
    await writeProjectLink(folder, link);
    assert.deepEqual(await readProjectLink(folder), { status: 'linked', link });
  }
});

test('a file from before voices were kept comes from no voice track, and one without a voice looks the same', async () => {
  const text = '{"format":"briefrender-project-link/1","project_id":"project-1","version_number":4,"version_id":"version-4","pending":null}';
  await writeFile(join(folder, PROJECT_FILE), text);
  assert.deepEqual(await readProjectLink(folder), { status: 'linked', link: LINK });
  await writeProjectLink(folder, LINK);
  assert.deepEqual(JSON.parse(await readFile(join(folder, PROJECT_FILE), 'utf8')), JSON.parse(text));
});

test('a folder without project.json belongs to no project', async () => {
  assert.deepEqual(await readProjectLink(folder), { status: 'none' });
});

test('a damaged link is one sentence', async () => {
  await writeProjectLink(folder, LINK);
  const good = JSON.parse(await readFile(join(folder, PROJECT_FILE), 'utf8')) as Record<string, unknown>;
  const noted = (mutation_id: string) => JSON.stringify({ ...good, pending: { kind: 'version', mutation_id } });
  const damaged = ['{', 'null', JSON.stringify({ ...good, version_number: 0 }), JSON.stringify({ ...good, address: 'x' }), noted('saveVersion:\0'), noted(`saveVersion:${'a'.repeat(64)}\n`), noted(`recordVoiceTrack:${'a'.repeat(64)}`), ' '.repeat(20_000)];
  for (const text of damaged) {
    await writeFile(join(folder, PROJECT_FILE), text);
    const result = await readProjectLink(folder);
    assert.ok(result.status === 'refused', text);
    assert.equal(result.refusal.code, 'link_damaged');
    assert.match(result.refusal.message, /^project\.json cannot be used \(.+\), so it is not known which project this folder belongs to\. Open the project into a new folder instead\.$/);
    assert.doesNotMatch(result.refusal.message, /pattern|\^/);
  }
});
