import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { LOCAL_PRINCIPAL } from '../../../packages/server/src/ports.ts';
import { saveVersion } from '../../../packages/server/src/projects/save-version.ts';
import { prepareFolder } from '../src/project-folder.ts';
import { readProjectLink, writeProjectLink } from '../src/project-link.ts';
import { folderState, readSettledLink } from '../src/project-status.ts';
import type { FolderState } from '../src/project-status.ts';
import { keepVoice } from '../src/project-voice.ts';
import { openCopy, useSavedJob } from '../src/testing/project-fixture.ts';
import { changeJson, changePlan, changeVoice, losingAnswers, unreachable } from '../src/testing/project-jobs.ts';
import { readFolderVoice } from '../src/voice-in-folder.ts';

const job = useSavedJob();

async function stateOf(folder: string): Promise<FolderState> {
  const result = await folderState(job.services, LOCAL_PRINCIPAL, folder);
  assert.ok(result.status === 'known', JSON.stringify(result));
  return result.state;
}

async function refusalCode(folder: string): Promise<string> {
  const result = await folderState(job.services, LOCAL_PRINCIPAL, folder);
  assert.ok(result.status === 'refused', JSON.stringify(result));
  return result.refusal.code;
}

test('a folder that was just created or opened is saved', async () => {
  for (const folder of [job.folder, await openCopy(job)]) {
    const state = await stateOf(folder);
    assert.deepEqual([state.changed, state.versionNumber, state.headVersion], [[], 1, 1]);
    assert.equal(state.notKept.original, 'not_kept');
  }
});

test('a changed document is named; a fact check is no change, but it is not kept', async () => {
  await changeJson(join(job.folder, 'plan.json'), (plan) => { plan.fact_check = { passed: true }; });
  await writeFile(join(job.folder, 'video.mp4'), 'x');
  const checked = await stateOf(job.folder);
  assert.deepEqual([checked.changed, checked.notKept.files], [[], ['the fact check in plan.json', 'video.mp4']]);
  await changePlan(job.folder, 'Changed');
  await changeJson(join(job.folder, 'deck.json'), (deck) => { deck.note = 'Changed'; });
  assert.deepEqual((await stateOf(job.folder)).changed, ['deck.json', 'plan.json']);
  await rm(join(job.folder, 'plan.json'));
  assert.deepEqual((await stateOf(job.folder)).changed, ['deck.json', 'plan.json']);
});

test('a newer version is known, and the folder is compared with its own', async () => {
  const other = await openCopy(job);
  await changePlan(other, 'Changed elsewhere');
  const ready = await prepareFolder(other);
  assert.ok(ready.status === 'ready');
  const { projectId, versionId: expectedVersionId } = job.first;
  await saveVersion(job.services, LOCAL_PRINCIPAL, { projectId, expectedVersionId, prepared: ready.prepared });
  const state = await stateOf(job.folder);
  assert.deepEqual([state.changed, state.versionNumber, state.headVersion], [[], 1, 2]);
});

test('a folder with no project, or with a version of another history, is refused', async () => {
  const { projectId } = job.first;
  await writeProjectLink(job.folder, { projectId, versionNumber: 1, versionId: randomUUID(), voiceTrackId: null, pending: null });
  assert.equal(await refusalCode(job.folder), 'version_not_found');
  await rm(join(job.folder, 'project.json'));
  assert.equal(await refusalCode(job.folder), 'not_linked');
  assert.equal(await refusalCode(join(job.folder, 'missing')), 'file_missing');
});

test('a save that was interrupted is settled first, and stays noted while the database is silent', async () => {
  await changePlan(job.folder, 'Changed');
  const { projectId, versionId } = job.first;
  await writeProjectLink(job.folder, { projectId, versionNumber: 1, versionId, voiceTrackId: null, pending: { kind: 'version', mutationId: `saveVersion:${'0'.repeat(64)}` } });
  const noted = await readFile(join(job.folder, 'project.json'), 'utf8');
  assert.equal((await folderState(unreachable(job.services), LOCAL_PRINCIPAL, job.folder)).status, 'unknown');
  assert.equal(await readFile(join(job.folder, 'project.json'), 'utf8'), noted);

  assert.deepEqual((await stateOf(job.folder)).changed, ['plan.json']);
  assert.deepEqual(await readProjectLink(job.folder), { status: 'linked', link: { projectId, versionNumber: 1, versionId, voiceTrackId: null, pending: null } });
});

test('a voice whose answer was lost is found, and stays noted while the database is silent', async () => {
  await changeVoice(job.folder, 'Ann');
  const link = { ...job.first, voiceTrackId: null, pending: null };
  const lost = await keepVoice(losingAnswers(job.services), LOCAL_PRINCIPAL, { folder: job.folder, link, voice: await readFolderVoice(job.folder), stateBefore: null });
  assert.equal(lost.track.status, 'unknown');
  const silent = await folderState(unreachable(job.services), LOCAL_PRINCIPAL, job.folder);
  assert.ok(silent.status === 'unknown');
  assert.match(silent.message, /so it is still not known whether the voice of the earlier save was kept\. /);

  const settled = await readSettledLink(job.services, LOCAL_PRINCIPAL, job.folder);
  assert.ok(settled.status === 'linked');
  assert.deepEqual([settled.wasRecovered, settled.recoveredTrack, settled.link.versionId], [false, 1, job.first.versionId]);
  assert.notEqual(settled.link.voiceTrackId, null);
  assert.deepEqual(await readProjectLink(job.folder), { status: 'linked', link: settled.link });
});
