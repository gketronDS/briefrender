// Saves that overlap, on real connections. Every history runs twice: with the project lock that
// the product uses, and at SERIALIZABLE. Each prints how often a transaction had to run again.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, beforeEach, test } from 'node:test';
import type { TestContext } from 'node:test';
import type { Database, SqlRunner } from '../src/db/database.ts';
import { openPgDatabase } from '../src/db/pg-database.ts';
import type { MutationOutcome } from '../src/db/run-mutation.ts';
import { LOCAL_PRINCIPAL } from '../src/ports.ts';
import { createProject } from '../src/projects/create-project.ts';
import { keepPaidClips } from '../src/projects/keep-paid-clips.ts';
import { openProject } from '../src/projects/open-project.ts';
import type { OpenedProject } from '../src/projects/open-project.ts';
import type { PreparedVersion } from '../src/projects/prepare-version.ts';
import type { PreparedVoice } from '../src/projects/prepare-voice.ts';
import type { ProjectServices } from '../src/projects/project-services.ts';
import { recordVoiceTrack } from '../src/projects/record-voice-track.ts';
import { saveVersion } from '../src/projects/save-version.ts';
import type { VersionRef } from '../src/projects/version-ref.ts';
import { countRows } from '../src/testing/saved-rows.ts';
import { createSampleProject, sampleVersion, writeLocalFile } from '../src/testing/sample-project.ts';
import type { SampleProject } from '../src/testing/sample-project.ts';
import { sampleVoice } from '../src/testing/sample-voice.ts';
import { createTestDatabase } from '../src/testing/test-database.ts';
import type { TestDatabase } from '../src/testing/test-database.ts';

const WRITERS = 5;
const SAVES_PER_WRITER = 10;

let testDatabase: TestDatabase;
let sample: SampleProject;
let first: VersionRef;

before(async () => {
  testDatabase = await createTestDatabase({ migrated: true });
  sample = await createSampleProject(testDatabase.database);
});
after(async () => {
  await sample.remove();
  await testDatabase.drop();
});
beforeEach(async () => {
  const outcome = await createProject(sample.services, LOCAL_PRINCIPAL, { name: randomUUID(), prepared: withRevision(0), original: null });
  assert.ok(outcome.status === 'committed');
  first = outcome.value;
});

const withRevision = (revision: number): PreparedVersion => sampleVersion(sample.picture, { plan: { revision } });
const withOutline = (outline: string): PreparedVersion => sampleVersion(sample.picture, { plan: { outline } });

function save(services: ProjectServices, from: VersionRef, prepared: PreparedVersion): Promise<MutationOutcome<VersionRef>> {
  return saveVersion(services, LOCAL_PRINCIPAL, { projectId: from.projectId, expectedVersionId: from.versionId, prepared });
}

function record(services: ProjectServices, prepared: PreparedVoice, replaces: string | null): Promise<MutationOutcome<unknown>> {
  const { projectId, versionId } = first;
  return recordVoiceTrack(services, LOCAL_PRINCIPAL, { projectId, versionId, prepared, replaces });
}

async function open(): Promise<OpenedProject> {
  const result = await openProject(sample.services, LOCAL_PRINCIPAL, { projectId: first.projectId });
  assert.ok(result.status === 'opened');
  return result.project;
}

// 'committed', 'replayed' or the code of the refusal.
function summaryOf(outcome: MutationOutcome<unknown>): string {
  if (outcome.status === 'committed') {
    return outcome.replayed ? 'replayed' : 'committed';
  }
  return outcome.status === 'refused' ? outcome.refusal.code : outcome.status;
}

// Holds writes back until `count` of them have arrived, so that they really start together.
function releasedTogether(database: Database, count: number): Database {
  let arrived = 0;
  let release = (): void => {};
  const allArrived = new Promise<void>((resolve) => { release = resolve; });
  const write = async <T>(work: (sql: SqlRunner) => Promise<T>): Promise<T> => {
    arrived += 1;
    if (arrived === count) {
      release();
    }
    await allArrived;
    return database.write(work);
  };
  return { ...database, write };
}

for (const isolation of ['project_lock', 'serializable'] as const) {
  // Opens connections with this setting, and reports what the history cost.
  const history = (name: string, run: (services: ProjectServices) => Promise<void>) => test(`${isolation}: ${name}`, async (context: TestContext) => {
    const database = openPgDatabase(testDatabase.url, { isolation });
    let writes = 0;
    let runs = 0;
    const write: Database['write'] = (work) => {
      writes += 1;
      return database.write((sql) => { runs += 1; return work(sql); });
    };
    const startedAt = performance.now();
    try {
      await run({ ...sample.services, database: { ...database, write } });
      context.diagnostic(`${isolation}: ${name}: ${writes} writes, ${runs - writes} run again, ${Math.round(performance.now() - startedAt)} ms`);
    } finally {
      await database.close();
    }
  });

  const count = () => countRows(testDatabase.database, ['project_versions', 'decks', 'deck_files', 'objects', 'mutation_receipts']);
  const withNewPictures = (names: string[]) => Promise.all(names.map(async (name) => (
    sampleVersion(await writeLocalFile(sample.folder, `assets/${name}.png`, randomUUID())))));

  history('A then B, and B then A: the first wins, and nothing of the other is stored', async (services) => {
    let from = first;
    for (const order of [['A', 'B'], ['B', 'A']]) {
      const [winner, loser] = await withNewPictures(order);
      const won = await save(services, from, winner);
      assert.ok(won.status === 'committed');
      const before = await count();
      const lost = await save(services, from, loser);
      assert.ok(lost.status === 'refused' && lost.refusal.code === 'stale_version');
      assert.deepEqual(lost.refusal.newest, { number: won.value.versionNumber, id: won.value.versionId });
      assert.deepEqual(await count(), before);
      assert.equal((await open()).deckText, winner.deckText);
      from = won.value;
    }
  });

  history('two released together: exactly one new version, 20 times', async (services) => {
    let from = first;
    for (let round = 1; round <= 20; round += 1) {
      const together = { ...services, database: releasedTogether(services.database, 2) };
      const versions = await withNewPictures(['A', 'B']);
      const before = await count();
      const outcomes = await Promise.all(versions.map((version) => save(together, from, version)));
      assert.deepEqual(outcomes.map(summaryOf).sort(), ['committed', 'stale_version']);
      // One more row in each table: the winner's.
      assert.deepEqual(await count(), Object.fromEntries(Object.entries(before).map(([table, rows]) => [table, rows + 1])));
      const project = await open();
      const winner = outcomes.findIndex((outcome) => outcome.status === 'committed');
      assert.deepEqual([project.headVersion, project.deckText], [round + 1, versions[winner].deckText]);
      from = project.version;
    }
  });

  history('one request sent twice at the same moment is saved once', async (services) => {
    const together = { ...services, database: releasedTogether(services.database, 2) };
    const outcomes = await Promise.all([1, 2].map(() => save(together, first, withOutline('Twin'))));
    assert.deepEqual(outcomes.map(summaryOf).sort(), ['committed', 'replayed']);
    assert.equal((await open()).headVersion, 2);
  });

  history(`${WRITERS * SAVES_PER_WRITER} saves from ${WRITERS} writers leave no gap`, async (services) => {
    // Each writer starts again from the newest version whenever another was faster.
    const saveTenTimes = async (): Promise<void> => {
      for (let saved = 0; saved < SAVES_PER_WRITER;) {
        const { version } = await open();
        const outcome = summaryOf(await save(services, version, withOutline(randomUUID())));
        assert.ok(['committed', 'stale_version'].includes(outcome), outcome);
        saved += outcome === 'committed' ? 1 : 0;
      }
    };
    await Promise.all(Array.from({ length: WRITERS }, saveTenTimes));
    const total = WRITERS * SAVES_PER_WRITER;
    const [numbers] = await testDatabase.database.readSnapshot((sql) => sql.query(
      'SELECT count(*)::integer AS count, max(number) AS newest FROM project_versions WHERE project_id = $1', [first.projectId]));
    assert.deepEqual(numbers, { count: total + 1, newest: total + 1 });
  });

  history('two plans with the same id and revision are still told apart', async (services) => {
    const outcomes = [await save(services, first, withOutline('Mine')), await save(services, first, withOutline('Theirs'))];
    assert.deepEqual(outcomes.map(summaryOf), ['committed', 'stale_version']);
    assert.equal((await open()).planText, withOutline('Mine').planText);
  });

  history('two voices released together: exactly one new track, 10 times', async (services) => {
    for (let round = 1; round <= 10; round += 1) {
      const together = { ...services, database: releasedTogether(services.database, 2) };
      const voices = [await sampleVoice(sample.folder, randomUUID()), await sampleVoice(sample.folder, randomUUID())];
      const replaces = (await open()).voice?.id ?? null;
      const outcomes = await Promise.all(voices.map((voice) => record(together, voice, replaces)));
      assert.deepEqual(outcomes.map(summaryOf).sort(), ['committed', 'stale_voice']);
      const { voice } = await open();
      const winner = outcomes.findIndex((outcome) => outcome.status === 'committed');
      assert.deepEqual([voice?.number, voice?.voiceText], [round, voices[winner].voiceText]);
    }
  });

  history('one voice sent twice at the same moment is recorded once', async (services) => {
    const together = { ...services, database: releasedTogether(services.database, 2) };
    const voice = await sampleVoice(sample.folder, randomUUID());
    const outcomes = await Promise.all([1, 2].map(() => record(together, voice, null)));
    assert.deepEqual(outcomes.map(summaryOf).sort(), ['committed', 'replayed']);
    assert.equal((await open()).voice?.number, 1);
  });

  history('a voice and a version saved together are both kept', async (services) => {
    const together = { ...services, database: releasedTogether(services.database, 2) };
    const voice = await sampleVoice(sample.folder, randomUUID());
    const outcomes = await Promise.all([record(together, voice, null), save(together, first, withOutline('Changed'))]);
    assert.deepEqual(outcomes.map(summaryOf), ['committed', 'committed']);
    const project = await open();
    assert.deepEqual([project.headVersion, project.voice?.number], [2, 1]);
  });

  history('two folders keep another file under one name at the same moment: both files are kept', async (services) => {
    const together = { ...services, database: releasedTogether(services.database, 3) };
    const path = 'voice/elevenlabs/s1-0a.mp3';
    const mine = await writeLocalFile(sample.folder, path, randomUUID(), 'audio/mpeg');
    // Its own folder, so that both files are there to be stored.
    const theirs = await writeLocalFile(`${sample.folder}/theirs`, path, randomUUID(), 'audio/mpeg');
    const outcomes = await Promise.all([mine, theirs, theirs].map((file) => (
      keepPaidClips(together, LOCAL_PRINCIPAL, { projectId: first.projectId, files: [file] }))));
    assert.deepEqual(outcomes.map(summaryOf), ['committed', 'committed', 'committed']);
    const kept = await testDatabase.database.readSnapshot((sql) => sql.query<{ number: number; sha256: string }>(
      'SELECT number, object_sha256 AS sha256 FROM paid_clips WHERE project_id = $1 ORDER BY number', [first.projectId]));
    const hashes = kept.map((row) => row.sha256);
    assert.deepEqual([kept.map((row) => row.number), new Set(hashes)], [kept.map((_, index) => index + 1), new Set([mine.sha256, theirs.sha256])]);
    assert.ok(hashes.every((hash, index) => hash !== hashes[index + 1]), 'the newest file was kept again');
    assert.equal((await open()).paidClips[0].object.sha256, hashes.at(-1));
  });

  history('a reader never sees half a save', async (services) => {
    let isSaving = true;
    const readAlong = async (): Promise<number> => {
      let reads = 0;
      while (isSaving) {
        const { version, headVersion, planText } = await open();
        const { revision } = JSON.parse(planText ?? '') as { revision: number };
        assert.deepEqual([version.versionNumber, revision], [headVersion, headVersion - 1]);
        reads += 1;
      }
      return reads;
    };
    const reading = readAlong();
    let from = first;
    try {
      for (let revision = 1; revision <= 30; revision += 1) {
        const outcome = await save(services, from, withRevision(revision));
        assert.ok(outcome.status === 'committed');
        from = outcome.value;
      }
    } finally {
      isSaving = false;
    }
    assert.ok(await reading > 0);
  });
}
