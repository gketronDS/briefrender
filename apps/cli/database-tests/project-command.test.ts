import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout } from 'node:timers/promises';
import { ConnectionLostError } from '../../../packages/server/src/db/database.ts';
import { runCli } from '../src/cli.ts';
import { runProjectCommand } from '../src/project-command.ts';
import { UNAVAILABLE } from '../src/project-outcome.ts';
import type { ConnectOptions } from '../src/project-services.ts';
import { openCopy, useSavedJob } from '../src/testing/project-fixture.ts';
import { changeJson, changePlan, losingAnswers, unreachable } from '../src/testing/project-jobs.ts';

const job = useSavedJob();
const settings = () => ({ BRIEFRENDER_DATABASE_URL: job.url, BRIEFRENDER_OBJECTS_FOLDER: join(job.scratch, 'store') });

// Runs `project <argv>`. What changes from run to run is replaced by a word.
async function run(argv: string[], options?: ConnectOptions): Promise<{ exitCode: number; stdout: string; stderr: string }> {
  let stdout = '';
  let stderr = '';
  const io = { stdout: { write: (text: string) => (stdout += text) }, stderr: { write: (text: string) => (stderr += text) } };
  const exitCode = await runProjectCommand(argv, io, settings(), options);
  assert.doesNotMatch(stdout + stderr, /postgresql:|briefrender_test|\/store/);
  const readable = (text: string) => text.replaceAll(job.folder, 'JOB').replaceAll(/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/g, 'ID');
  return { exitCode, stdout: readable(stdout), stderr: readable(stderr) };
}

const ORIGINAL_ADVICE = 'The original PowerPoint file of this deck is not kept; to add it, run: npm run cli -- project save JOB --original <deck.pptx>\n';

test('create says what was made, and what is not kept', async () => {
  await rm(join(job.folder, 'project.json'));
  await writeFile(join(job.folder, 'video.mp4'), 'x');
  const name = randomUUID();
  assert.deepEqual(await run(['create', job.folder, '--name', name]), {
    exitCode: 0, stdout: `Created project ID. JOB is saved as its version 1.\nNot kept, so only in this folder: video.mp4\n${ORIGINAL_ADVICE}`, stderr: '',
  });
  const again = await run(['create', job.folder]);
  assert.deepEqual([again.exitCode, again.stdout], [1, '']);
  assert.equal(again.stderr, 'Nothing was saved now: This folder already belongs to a saved project. To save its changes, use project save.\n');
  await rm(join(job.folder, 'project.json'));
  assert.match((await run(['create', job.folder, '--name', name])).stdout, /^This project already exists and is now at version 1: ID\. JOB is saved as its version 1\.\n/);
});

test('save says saved only when it is, and adds the original', async () => {
  const unchanged = `Nothing has changed since version 1, so there is nothing to save.\n${ORIGINAL_ADVICE}`;
  assert.deepEqual(await run(['save', job.folder]), { exitCode: 0, stdout: unchanged, stderr: '' });
  await changePlan(job.folder, 'Second');
  const saved = 'Saved as version 2.\nThe original "talk.pptx" is kept with the project.\n';
  assert.deepEqual(await run(['save', job.folder, '--original', job.originalPath]), { exitCode: 0, stdout: saved, stderr: '' });
  const other = await run(['save', job.folder, '--original', join(job.folder, 'deck.json')]);
  assert.equal(other.exitCode, 1);
  assert.equal(other.stderr, 'The original was not added: The file "deck.json" is not the PowerPoint file this deck was read from, so it was not saved.\n');
});

test('a stale save says what to do, and status tells the same', async () => {
  const other = await openCopy(job);
  await changePlan(other, 'Elsewhere');
  await run(['save', other]);
  await changePlan(job.folder, 'Here');
  assert.deepEqual(await run(['save', job.folder, '--original', job.originalPath]), {
    exitCode: 1,
    stdout: '',
    stderr: 'Not saved: the project is now at version 2 (changed: "/outline"), and your copy started from version 1.\n'
      + 'Your folder is unchanged. To go on, open the project into a new folder and make your change there: npm run cli -- project open ID --out <new folder>\n'
      + 'The original was not added either.\n',
  });
  const { exitCode, stdout } = await run(['status', job.folder]);
  assert.equal(exitCode, 0);
  assert.match(stdout, /^Not saved: plan\.json has changed since version 1 of ".+" \(ID\)\.\nThe project has a newer version: 2\.\n/);
});

test('an answer that is lost is called not known', async () => {
  await changePlan(job.folder, 'Second');
  const lost = await run(['save', job.folder], { wrapDatabase: (database) => losingAnswers({ ...job.services, database }).database });
  assert.deepEqual(lost, {
    exitCode: 1,
    stdout: '',
    stderr: 'The database did not answer, so it is not known whether this was saved. Run the same command again; it cannot save twice.\n',
  });
  assert.match((await run(['save', job.folder])).stdout, /^Saved as version 2\.\n/);
  assert.match((await run(['status', job.folder])).stdout, /^Saved: JOB is version 2 of ".+" \(ID\)\.\n/);
});

// Every read after the first commit is lost, as when the server is stopped at that moment.
const losingReads: ConnectOptions = {
  wrapDatabase: (database) => ({ ...database, readSnapshot: async () => { throw new ConnectionLostError('The connection to the database was lost.', false); } }),
};

test('a save that is found is named, also when the database is lost right after', async () => {
  await changePlan(job.folder, 'Second');
  await run(['save', job.folder], { wrapDatabase: (database) => losingAnswers({ ...job.services, database }).database });
  assert.deepEqual(await run(['save', job.folder], losingReads), {
    exitCode: 1,
    stdout: '',
    stderr: 'The earlier save worked: it is version 2.\n'
      + 'Changes made since then, if there are any, were not saved: The connection to the database was lost.\n',
  });
  // It is settled now, so only this try is spoken of.
  const again = (await run(['save', job.folder], losingReads)).stderr;
  assert.equal(again, 'Nothing was saved now: The connection to the database was lost.\n'
    + 'The folder came from version 2, which is saved. It was not found out whether anything has changed since.\n');
});

test('status names a save that it found, also when the database is lost right after', async () => {
  await changePlan(job.folder, 'Third');
  await run(['save', job.folder], { wrapDatabase: (database) => losingAnswers({ ...job.services, database }).database });
  const { stderr } = await run(['status', job.folder], losingReads);
  assert.match(stderr, /^The earlier save worked: it is version \d+\.\nThe connection to the database was lost\.\n$/);
});

test('a create that is repeated while the database is silent never says "not saved"', async () => {
  const create = ['create', job.folder, '--name', randomUUID()];
  await rm(join(job.folder, 'project.json'));
  await run(create, { wrapDatabase: (database) => losingAnswers({ ...job.services, database }).database });
  const silent: ConnectOptions = { wrapDatabase: (database) => unreachable({ ...job.services, database }).database };
  assert.deepEqual(await run(create, silent), { exitCode: 1, stdout: '', stderr: `${UNAVAILABLE}\n` });
  assert.match((await run(['save', job.folder], silent)).stderr, /^Nothing was saved now: This folder does not belong to .+\nIf an earlier try /);
  assert.match((await run(create)).stdout, /^This project already exists/);
});

test('status names the missing pictures, and save and create store them again', async () => {
  const store = join(job.scratch, 'store');
  const pictures = '"assets/markers-16x9.png", "assets/markers-4x3.png"';
  await rm(store, { recursive: true });
  const { exitCode, stdout } = await run(['status', job.folder]);
  assert.equal(exitCode, 0);
  assert.match(stdout, /^Saved, but not all of its pictures: JOB is version 1 /);
  assert.ok(stdout.includes(`\nMissing from the objects folder, so keep your folder: ${pictures}\nIf BRIEFRENDER_OBJECTS_FOLDER names the right folder, this stores them again: npm run cli -- project save JOB\n`), stdout);

  const storedAgain = `Missing from the objects folder, and now stored again from your folder: ${pictures}\n`;
  assert.equal((await run(['save', job.folder])).stdout, `Nothing has changed since version 1, so there is nothing to save.\n${storedAgain}${ORIGINAL_ADVICE}`);
  assert.match((await run(['status', job.folder])).stdout, /^Saved: /);

  await rm(store, { recursive: true });
  await changePlan(job.folder, 'Second');
  assert.equal((await run(['save', job.folder])).stdout, `Saved as version 2.\n${storedAgain}${ORIGINAL_ADVICE}`);

  const create = ['create', job.folder, '--name', randomUUID()];
  await rm(join(job.folder, 'project.json'));
  await run(create);
  await rm(join(job.folder, 'project.json'));
  await rm(store, { recursive: true });
  assert.ok((await run(create)).stdout.includes(`is saved as its version 1.\n${storedAgain}`));
});

test('a database that keeps the person waiting is named on stderr', async () => {
  const waiting = await run(['status', job.folder], { silenceMs: 0, wrapDatabase: (database) => ({
    ...database, readSnapshot: (work) => database.readSnapshot(async (sql) => { await setTimeout(50); return work(sql); }),
  }) });
  assert.deepEqual([waiting.exitCode, waiting.stderr], [0, 'Waiting for the database ...\n']);
});

test('a lock that cannot be removed does not hide that the folder is saved', async () => {
  await changePlan(job.folder, 'Second');
  const lockPath = join(job.folder, 'plan.json.lock');
  const saved = await run(['save', job.folder], { wrapDatabase: (database) => ({
    ...database,
    write: async (work) => {
      await rm(lockPath);
      await mkdir(lockPath);
      return database.write(work);
    },
  }) });
  assert.deepEqual([saved.exitCode, saved.stdout], [0, `Saved as version 2.\n${ORIGINAL_ADVICE}`]);
  assert.match(saved.stderr, /^JOB\/plan\.json\.lock could not be removed /);
});

test('another deck in the same project is said, before and after it is saved', async () => {
  for (const name of ['deck.json', 'plan.json']) {
    await changeJson(join(job.folder, name), (json) => { json[name === 'deck.json' ? 'id' : 'deck_id'] = 'deck-2'; });
  }
  const line = /\nThis is now another deck in the project ".+"\. If it was meant to be a new project, delete project\.json in your folder and use project create\.\n/;
  assert.match((await run(['status', job.folder])).stdout, line);
  assert.match((await run(['save', job.folder])).stdout, line);
  await changePlan(job.folder, 'Third');
  assert.doesNotMatch((await run(['save', job.folder])).stdout, line);
});

test('open says which version it wrote, and which is newest', async () => {
  await changePlan(job.folder, 'Second');
  await run(['save', job.folder]);
  const opened = join(job.scratch, randomUUID());
  const { exitCode, stdout } = await run(['open', job.first.projectId, '--out', opened, '--version', '1']);
  assert.equal(exitCode, 0);
  assert.match(stdout, /^Opened version 1 of ".+" into .+\nThe newest version is 2\.\n/);
  await run(['save', job.folder, '--original', job.originalPath]);
  const withOriginal = await run(['open', job.first.projectId, '--out', `${opened}-3`, '--with-original']);
  assert.match(withOriginal.stdout, /^Opened version 2 of ".+" into .+\nThe original PowerPoint file is in it as "talk\.pptx"\.\n$/);
  assert.deepEqual(await run(['open', randomUUID(), '--out', opened]), { exitCode: 1, stdout: '', stderr: `Cannot open into ${opened.replace(/[^/]+$/, 'ID')}: it already holds files. Name a new folder.\n` });
  assert.deepEqual(await run(['open', randomUUID(), '--out', `${opened}-2`]), { exitCode: 1, stdout: '', stderr: 'There is no saved project with this id.\n' });
});

test('migrate, bad usage and the way in from the command line', async () => {
  assert.deepEqual(await run(['migrate']), { exitCode: 0, stdout: 'The database already has all of its tables.\n', stderr: '' });
  const usage = await run(['edit', job.folder]);
  assert.equal(usage.exitCode, 2);
  assert.match(usage.stderr, /^Usage: npm run cli -- project migrate\n {7}npm run cli -- project create /);
  let stderr = '';
  const io = { stdout: { write: () => true }, stderr: { write: (text: string) => (stderr += text) } };
  assert.equal(await runCli(['project', 'save', job.folder], io), 1);
  assert.match(stderr, /^BRIEFRENDER_DATABASE_URL is not set.*\nThis command saved nothing and changed nothing in your folder\.\n$/);
});

test('list prints the projects, and an unknown one is refused', async () => {
  const { exitCode, stdout } = await run(['list']);
  assert.equal(exitCode, 0);
  assert.match(stdout, /^(ID {2}version .+\n)+$/);
  assert.match((await run(['list', job.first.projectId])).stdout, /^version 1 .+ created\n$/);
  assert.deepEqual(await run(['list', randomUUID()]), { exitCode: 1, stdout: '', stderr: 'There is no saved project with this id.\n' });
});
