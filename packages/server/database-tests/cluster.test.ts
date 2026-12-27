import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { access, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { promisify } from 'node:util';
import { findPostgresPrograms, startTestCluster } from '../src/testing/postgres-cluster.ts';
import type { TestCluster } from '../src/testing/postgres-cluster.ts';

const run = promisify(execFile);
let cluster: TestCluster;

before(async () => {
  const found = await findPostgresPrograms(process.env);
  assert.ok('folder' in found, 'the runner found the programs, so this must too');
  cluster = await startTestCluster(found.folder);
});
after(() => cluster.stop().catch(() => {})); // The last test has usually stopped it already.

async function answerTo(query: string): Promise<string> {
  const { stdout } = await run(join(cluster.programs, 'psql'), ['-X', '-At', '-c', query, cluster.url]);
  return stdout.trim();
}

test('the cluster answers a query', async () => {
  assert.equal(await answerTo('select 1'), '1');
});

test('the cluster listens on no network port', async () => {
  assert.equal(await answerTo('show listen_addresses'), '');
});

test('missing programs are one plain sentence', async () => {
  const emptyFolder = await mkdtemp(join(tmpdir(), 'briefrender-empty-'));
  try {
    const wrongSetting = await findPostgresPrograms({ BRIEFRENDER_PG_BIN: emptyFolder });
    assert.ok('problem' in wrongSetting);
    assert.match(wrongSetting.problem, /^BRIEFRENDER_PG_BIN names a folder without .*install PostgreSQL 16.*\.$/);
    const nothingInstalled = await findPostgresPrograms({ PATH: emptyFolder }, []);
    assert.ok('problem' in nothingInstalled);
    assert.match(nothingInstalled.problem, /^The database tests need .*install PostgreSQL 16.*\.$/);
  } finally {
    await rm(emptyFolder, { recursive: true });
  }
});

test('stopping removes the folder', async () => {
  const dataFolder = await answerTo('show data_directory');
  const serverPid = Number((await readFile(join(dataFolder, 'postmaster.pid'), 'utf8')).split('\n')[0]);
  assert.equal(await isRunning(serverPid), true);
  await cluster.stop();
  await assert.rejects(access(join(dataFolder, '..')), { code: 'ENOENT' });
  assert.equal(await isRunning(serverPid), false);
});

// Asks `ps`, because signal 0 also finds a process that has ended but was not yet collected by
// its parent (state Z), which is common inside containers.
async function isRunning(pid: number): Promise<boolean> {
  const listed = await run('ps', ['-o', 'stat=', '-p', String(pid)]).catch(() => ({ stdout: '' }));
  const state = listed.stdout.trim();
  return state !== '' && !state.startsWith('Z');
}
