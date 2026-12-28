// The migrations are applied while the code before them goes on saving. A save and a migration that
// each hold what the other waits for would never end: PostgreSQL then stops one of them, and on a
// busy server the migration might never get in. The first three migrations are not looked at.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { Database } from '../src/db/database.ts';
import { migrate, readMigrations } from '../src/db/migrate.ts';
import type { Migration } from '../src/db/migrate.ts';
import { LOCAL_PRINCIPAL } from '../src/ports.ts';
import { createProject } from '../src/projects/create-project.ts';
import { saveVersion } from '../src/projects/save-version.ts';
import { pausedBefore } from '../src/testing/paused-database.ts';
import { waitUntilBlocked } from '../src/testing/saved-rows.ts';
import { createSampleProject, sampleVersion } from '../src/testing/sample-project.ts';
import { createTestDatabase } from '../src/testing/test-database.ts';

const MIGRATIONS_FOLDER = fileURLToPath(new URL('../migrations', import.meta.url));
const NOT_LOOKED_AT = 3;
const migrations = await readMigrations(MIGRATIONS_FOLDER);

// Where a save stops until the migration waits for it, or is done without
// waiting: when it has stored its deck and the files of that, and when it has stored its version too.
const PLACES_TO_STOP = ['INSERT INTO project_versions', 'UPDATE projects'];

for (const [index, migration] of migrations.entries()) {
  for (const place of index < NOT_LOOKED_AT ? [] : PLACES_TO_STOP) {
    test(`${migration.name} is applied beside a save that stopped before ${place}, and neither has to begin again`, async () => {
      assert.deepEqual(await migrateDuringSave(migrations.slice(0, index), migration, place), { savesBegun: 1, migrationsBegun: 1 });
    });
  }
}

async function migrateDuringSave(earlier: readonly Migration[], migration: Migration, place: string): Promise<{ savesBegun: number; migrationsBegun: number }> {
  const { database, drop } = await createTestDatabase();
  const sample = await createSampleProject(database);
  const { services, picture } = sample;
  try {
    await migrate(database, earlier, services.clock);
    const created = await createProject(services, LOCAL_PRINCIPAL, { name: 'Review', prepared: sampleVersion(picture), original: null });
    assert.ok(created.status === 'committed');
    const { projectId, versionId } = created.value;

    let migrationsBegun = 0;
    const countingBegins: Database = pausedBefore(database, migration.sql, async () => { migrationsBegun += 1; });
    let hasEnded = false;
    let migrating: ReturnType<typeof migrate> | null = null;
    let savesBegun = 0;
    const stopping = pausedBefore(services.database, place, async (sql) => {
      savesBegun += 1;
      migrating ??= migrate(countingBegins, [...earlier, migration], services.clock).finally(() => { hasEnded = true; });
      await waitUntilBlocked(sql, () => hasEnded);
    });
    const prepared = sampleVersion(picture, { deck: { title: 'Another deck' } });
    const saved = await saveVersion({ ...services, database: stopping }, LOCAL_PRINCIPAL, { projectId, expectedVersionId: versionId, prepared });
    assert.equal(saved.status, 'committed');
    assert.deepEqual(await migrating, { applied: [migration.name] });
    return { savesBegun, migrationsBegun };
  } finally {
    await sample.remove();
    await drop();
  }
}
