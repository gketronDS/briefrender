import assert from 'node:assert/strict';
import { randomInt, randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import type { SqlRunner } from '../src/db/database.ts';
import { LOCAL_PRINCIPAL, objectKey } from '../src/ports.ts';
import { insertDeck, insertVersion } from '../src/projects/insert-version.ts';
import type { PreparedVersion } from '../src/projects/prepare-version.ts';
import { createSampleProject, sampleVersion, writeLocalFile } from '../src/testing/sample-project.ts';
import type { SampleProject } from '../src/testing/sample-project.ts';
import { createTestDatabase } from '../src/testing/test-database.ts';
import type { TestDatabase } from '../src/testing/test-database.ts';

const WORKSPACE = LOCAL_PRINCIPAL.workspaceId;
const createdAt = new Date('2026-01-02T03:04:05Z');

let testDatabase: TestDatabase;
let sample: SampleProject;

before(async () => {
  testDatabase = await createTestDatabase({ migrated: true });
  sample = await createSampleProject(testDatabase.database);
});
after(async () => {
  await sample.remove();
  await testDatabase.drop();
});

async function insertFirstVersion(sql: SqlRunner, projectId: string, prepared: PreparedVersion): Promise<void> {
  const { deckSha256, planSha256, planRevision, planText } = prepared;
  await sql.query("INSERT INTO projects VALUES ($1, $2, 'Review', 1, $3, $3)", [WORKSPACE, projectId, createdAt]);
  await insertDeck(sql, LOCAL_PRINCIPAL, { projectId, prepared, createdAt });
  await insertVersion(sql, LOCAL_PRINCIPAL, {
    projectId, number: 1, id: randomUUID(), reason: 'created', deckSha256, planSha256, planRevision, planText,
    editRequest: null, changedPaths: ['/scenes/a "quoted", {id}\\/duration'], createdAt,
  });
}

test('a version keeps its texts exactly', async () => {
  const prepared = sampleVersion(sample.picture, { deck: { note: 'a\0b \ud800', 10: 1, 2: 1.5 }, plan: { revision: 3, outline: '\\u0000' } });
  const projectId = randomUUID();
  await testDatabase.database.write((sql) => insertFirstVersion(sql, projectId, prepared));
  const rows = await testDatabase.database.readSnapshot((sql) => sql.query(
    `SELECT deck.body::text AS deck_text, version.plan_body::text AS plan_text, version.plan_sha256, version.plan_revision, version.changed_paths, version.actor
     FROM project_versions AS version JOIN decks AS deck ON deck.project_id = version.project_id WHERE version.project_id = $1`,
    [projectId],
  ));
  assert.deepEqual(rows, [{
    deck_text: prepared.deckText, plan_text: prepared.planText, plan_sha256: prepared.planSha256, plan_revision: 3,
    changed_paths: ['/scenes/a "quoted", {id}\\/duration'], actor: 'local',
  }]);
});

test('a deck is stored with the hash of the PowerPoint file it was read from', async () => {
  const sha256 = 'c'.repeat(64);
  const sources = [{ format: 'pptx', sha256 }, { format: 'brief', sha256 }, { format: 'pptx' }, { format: 'pptx', sha256: 'C' }];
  const stored = await Promise.all(sources.map(async (source) => {
    const projectId = randomUUID();
    const prepared = sampleVersion(sample.picture, { deck: { source } });
    await testDatabase.database.write((sql) => insertFirstVersion(sql, projectId, prepared));
    const [deck] = await testDatabase.database.readSnapshot((sql) => sql.query<{ source_sha256: string | null }>(
      'SELECT source_sha256 FROM decks WHERE project_id = $1', [projectId]));
    return deck.source_sha256;
  }));
  assert.deepEqual(stored, [sha256, null, null, null]);
});

test('the longest path that is accepted fits into the index', async () => {
  // Random, because PostgreSQL makes a text that repeats itself shorter before it looks.
  const randomCharacter = () => String.fromCodePoint(0x20000 + randomInt(0xa000));
  const path = `assets/${Array.from({ length: 493 }, randomCharacter).join('')}`;
  const prepared = sampleVersion({ ...sample.picture, path });
  await testDatabase.database.write((sql) => insertFirstVersion(sql, randomUUID(), prepared));
});

test('the same picture in two projects is one object', async () => {
  const picture = await writeLocalFile(sample.folder, 'assets/shared.png', 'shared');
  for (const projectId of [randomUUID(), randomUUID()]) {
    await testDatabase.database.write((sql) => insertFirstVersion(sql, projectId, sampleVersion(picture)));
  }
  const objects = await testDatabase.database.readSnapshot((sql) => sql.query('SELECT size_bytes, media_type, object_key FROM objects WHERE sha256 = $1', [picture.sha256]));
  assert.deepEqual(objects, [{ size_bytes: '6', media_type: 'image/png', object_key: objectKey(WORKSPACE, picture.sha256) }]);
  const files = await testDatabase.database.readSnapshot((sql) => sql.query('SELECT path FROM deck_files WHERE object_sha256 = $1', [picture.sha256]));
  assert.deepEqual(files, [{ path: 'assets/shared.png' }, { path: 'assets/shared.png' }]);
});
