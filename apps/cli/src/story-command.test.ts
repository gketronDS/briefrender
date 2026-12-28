// The `story` command through runCli. Its work is tested in story-folder.test.ts; these tests are
// about the arguments and the printed words.
import assert from 'node:assert/strict';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { createFakeAnthropicFetch } from '../../orchestrator/gateway/testing/fake-anthropic.ts';
import { exampleMaterial, exampleReply, verdictsFor } from '../../orchestrator/story/testing/example-story.ts';
import { runCli } from './cli.ts';
import type { PlanEnvironment } from './plan-command.ts';
import { STORY_USAGE_LINE } from './story-command.ts';

const scratch = await mkdtemp(join(tmpdir(), 'briefrender-story-command-'));
after(() => rm(scratch, { recursive: true, force: true }));

const REQUEST = ['--audience', 'client', '--outcome', 'order the "right" bread'];
const NO_KEY: PlanEnvironment = {
  env: {},
  fetch: async () => {
    throw new Error('this test must not send any request');
  },
};

async function sourceFolder(material = exampleMaterial()): Promise<string> {
  const folder = await mkdtemp(join(scratch, 'job-'));
  await writeFile(join(folder, 'source.json'), JSON.stringify(material));
  return folder;
}

async function run(argv: string[], environment = NO_KEY) {
  let stdout = '';
  let stderr = '';
  const io = { stdout: { write: (text: string) => (stdout += text) }, stderr: { write: (text: string) => (stderr += text) } };
  const exitCode = await runCli(['story', ...argv], io, environment);
  return { exitCode, stdout, stderr };
}

test('the free way from a source to an approved brief', async () => {
  const folder = await sourceFolder();
  const proposed = await run([folder, ...REQUEST, '--stand-in']);
  assert.deepEqual([proposed.exitCode, proposed.stderr], [0, '']);
  assert.match(proposed.stdout, /Copied by the free stand-in, not written by a model/);
  assert.match(proposed.stdout, /\ns1  \S/);
  assert.match(proposed.stdout, /\n  s1_1  \S/);

  const changed = await run([folder, '--reword', 'title=Bread = 7 loaves', '--remove', 's2']);
  assert.equal(changed.exitCode, 0, changed.stderr);
  assert.match(changed.stdout, /^Bread = 7 loaves  \(your words\)\n/);
  assert.doesNotMatch(changed.stdout, /\ns2  /);

  const approved = await run([folder, '--approve']);
  assert.equal(approved.exitCode, 0, approved.stderr);
  assert.match(approved.stdout, /\nTo make the slides: npm run cli -- brief /);
  assert.ok((await readdir(folder)).includes('brief.json'));
  assert.match((await run([folder])).stdout, /\. Approved\.\n/);
});

test('the price names a command that runs it, and the run says what it cost', async () => {
  const folder = await sourceFolder();
  const preview = await run([folder, ...REQUEST, '--preview']);
  assert.equal(preview.exitCode, 0, preview.stderr);
  assert.match(preview.stdout, /Nothing has been sent\./);
  assert.ok(preview.stdout.includes(`--outcome 'order the "right" bread' --confirm-cost `), preview.stdout);
  const digest = /^Digest: (\S+)$/m.exec(preview.stdout)?.[1] ?? '';

  const fake = createFakeAnthropicFetch((body) => {
    const isCheck = body.messages[0].content[0].text.startsWith('You check the claims');
    const reply = isCheck ? verdictsFor(['title', 's1', 's1_1', 's2', 's2_1']) : exampleReply();
    return { text: JSON.stringify(reply), usage: { input_tokens: 1_000, output_tokens: 200 } };
  });
  const paid = await run([folder, ...REQUEST, '--confirm-cost', digest], { env: { ANTHROPIC_API_KEY: 'test-key-not-real' }, fetch: fake.fetch });
  assert.equal(paid.exitCode, 0, paid.stderr);
  assert.match(paid.stdout, /\nCost of this run: \$0\.\d{4}\n$/);
});

test('Ctrl-C stops a paid run and says that money may have been spent', async () => {
  const folder = await sourceFolder();
  const digest = /^Digest: (\S+)$/m.exec((await run([folder, ...REQUEST, '--preview'])).stdout)?.[1] ?? '';
  let interrupt: (signal: 'SIGINT' | 'SIGTERM') => void = () => {};
  const fake = createFakeAnthropicFetch(() => {
    interrupt('SIGINT');
    return { text: JSON.stringify(exampleReply()), usage: { input_tokens: 1_000, output_tokens: 200 } };
  });
  const stopped = await run([folder, ...REQUEST, '--confirm-cost', digest], {
    env: { ANTHROPIC_API_KEY: 'test-key-not-real' },
    fetch: fake.fetch,
    onInterrupt: (listener) => {
      interrupt = listener;
      return () => {};
    },
  });
  assert.equal(stopped.exitCode, 130);
  assert.match(stopped.stderr, /\nCost of this run: /);
  assert.ok(!(await readdir(folder)).includes('story.json'));
});

test('a refusal that --replace lifts says so', async () => {
  const folder = await sourceFolder();
  await run([folder, ...REQUEST, '--stand-in']);
  await run([folder, '--reword', 'title=Bread']);
  const refused = await run([folder, ...REQUEST, '--stand-in']);
  assert.equal(refused.exitCode, 1);
  assert.match(refused.stderr, / Add --replace to allow it\.\n$/);
  assert.equal((await run([folder, ...REQUEST, '--stand-in', '--replace'])).exitCode, 0);
});

test('a source cannot send control characters to the terminal', async () => {
  const material = exampleMaterial();
  const folder = await sourceFolder({ ...material, title: `${material.title}\u001b[2J` });
  for (const argv of [[...REQUEST, '--preview'], [...REQUEST, '--stand-in'], []]) {
    const { stdout, stderr } = await run([folder, ...argv]);
    assert.ok(!`${stdout}${stderr}`.includes('\u001b'));
  }
});

test('anything but one task prints the usage', async () => {
  const wrong = [
    [],
    [' '],
    ['a', 'b'],
    ['a', '--preview'],
    ['a', ...REQUEST],
    ['a', ...REQUEST, '--preview', '--stand-in'],
    ['a', '--approve', '--remove', 's1'],
    ['a', '--reword', 'no equals sign'],
    ['a', '--unknown'],
  ];
  for (const argv of wrong) {
    assert.deepEqual(await run(argv), { exitCode: 2, stdout: '', stderr: `${STORY_USAGE_LINE}\n` }, argv.join(' '));
  }
});

test('no story yet is a plain sentence', async () => {
  const folder = await sourceFolder();
  assert.match((await run([folder])).stderr, /^There is no story in /);
  assert.match((await run([folder, '--approve'])).stderr, /^There is no story in this folder yet\.\n$/);
});
