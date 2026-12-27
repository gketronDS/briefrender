import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { runCli } from '../src/cli.ts';
import { runProjectCommand } from '../src/project-command.ts';
import type { ConnectOptions } from '../src/project-services.ts';
import { useSavedJob } from '../src/testing/project-fixture.ts';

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

const ORIGINAL_ADVICE = 'The original PowerPoint file is not kept; to add it, run: npm run cli -- project save JOB --original <deck.pptx>\n';

test('create says what was made, and what is not kept', async () => {
  await rm(join(job.folder, 'project.json'));
  await writeFile(join(job.folder, 'video.mp4'), 'x');
  const name = randomUUID();
  assert.deepEqual(await run(['create', job.folder, '--name', name]), {
    exitCode: 0, stdout: `Created project ID. JOB is saved as its version 1.\nNot kept, so only in this folder: video.mp4\n${ORIGINAL_ADVICE}`, stderr: '',
  });
  const again = await run(['create', job.folder]);
  assert.deepEqual([again.exitCode, again.stdout], [1, '']);
  assert.equal(again.stderr, 'Not saved: This folder already belongs to a saved project. To save its changes, use project save.\n');
  await rm(join(job.folder, 'project.json'));
  assert.match((await run(['create', job.folder, '--name', name])).stdout, /^This project already exists and is now at version 1: ID\. JOB is saved as its version 1\.\n/);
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

test('open writes the folder and names its version', async () => {
  const opened = join(job.scratch, randomUUID());
  const { exitCode, stdout } = await run(['open', job.first.projectId, '--out', opened]);
  assert.equal(exitCode, 0);
  assert.match(stdout, /^Opened version 1 of ".+" into .+\nThe original PowerPoint file is not kept/);
});
