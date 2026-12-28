// Filling a folder with a new video, with the real commands.
import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { MAX_BRIEF_BYTES } from '../../../packages/contracts/src/brief.ts';
import { runCli } from '../../cli/src/cli.ts';
import { fixtureDeckPath } from '../../media-executor/src/testing/fixture-decks.ts';
import { SOURCE_KINDS } from '../client/source-kinds.ts';
import type { SourceKind } from '../client/source-kinds.ts';
import { MakingProblem, readSource, writeWords } from './make-video.ts';
import type { MakingTools, VideoSource } from './make-video.ts';
import { loadSampleBrief } from './sample-brief.ts';

const scratch = await mkdtemp(join(tmpdir(), 'briefrender-make-video-'));
after(() => rm(scratch, { recursive: true, force: true }));
const sample = await loadSampleBrief();

function kind(id: SourceKind['id']): SourceKind {
  return SOURCE_KINDS.find((one) => one.id === id) ?? assert.fail(id);
}

interface Made {
  folder: string;
  steps: string[];
  noPictures: string[];
  commands: string[][];
  source: VideoSource;
  tools: MakingTools;
}

async function prepare(id: SourceKind['id'], fileName: string, bytes: Uint8Array, changed: Partial<MakingTools> = {}): Promise<Made> {
  const folder = await mkdtemp(join(scratch, 'video-'));
  const made: Omit<Made, 'source' | 'tools'> = { folder, steps: [], noPictures: [], commands: [] };
  const tools: MakingTools = {
    runCommand: (argv, io) => (made.commands.push(argv), runCli(argv, io)),
    onStep: (step) => made.steps.push(step),
    onNoPictures: (reason) => made.noPictures.push(reason),
    isEnding: () => false,
    ...changed,
  };
  return { ...made, source: { kind: kind(id), fileName, bytes }, tools };
}

async function makeVideo({ tools, source, folder }: Made): Promise<{ sceneTitles: string[] }> {
  await readSource(tools, source, folder);
  return writeWords(tools, folder);
}

async function problemOf(made: Made): Promise<string[]> {
  try {
    await makeVideo(made);
  } catch (error) {
    assert.ok(error instanceof MakingProblem, String(error));
    return error.messages;
  }
  return assert.fail('it was made');
}

test('a brief becomes a video, step by step, with the free words only', async () => {
  const made = await prepare('brief', 'week.json', sample.bytes);
  const { sceneTitles } = await makeVideo(made);
  assert.equal(sceneTitles[0], "The checkout team's week in review");
  assert.deepEqual([made.steps, made.noPictures], [['source', 'scenes', 'words'], []]);
  assert.deepEqual(made.commands.at(-1), ['plan', made.folder, '--stand-in']);
  assert.deepEqual((await readdir(made.folder)).sort(), ['deck.json', 'plan-cost.json', 'plan-written.json', 'plan.json']);
  assert.match(await readFile(join(made.folder, 'deck.json'), 'utf8'), /"week\.json"/);
});

test('a PowerPoint becomes a video with a picture of each slide', async () => {
  const made = await prepare('pptx', '../../-Basic.PPTX', await readFile(fixtureDeckPath('basic-shapes')));
  const { sceneTitles } = await makeVideo(made);
  assert.equal(sceneTitles.length, 3);
  assert.deepEqual(made.commands[0], ['decompose', join(made.folder, 'source', 'Basic.pptx'), '--out', made.folder]);
  assert.equal((await readdir(join(made.folder, 'assets'))).length > 0, made.noPictures.length === 0);
});

test('without LibreOffice it goes on and says so, but not when the app is ending', async () => {
  const withoutLibreOffice: Partial<MakingTools> = {
    runCommand: async (argv, io) => {
      if (argv[0] !== 'decompose') return runCli(argv, io);
      io.stdout.write('Slide images: unavailable (soffice_missing): soffice was not found\n');
      return runCli([...argv, '--skip-slide-images'], { ...io, stdout: { write: () => true } });
    },
  };
  const bytes = await readFile(fixtureDeckPath('basic-shapes'));
  const made = await prepare('pptx', 'a.pptx', bytes, withoutLibreOffice);
  assert.equal((await makeVideo(made)).sceneTitles.length, 3);
  assert.match(made.noPictures.join(), /no pictures of its slides, because LibreOffice was not found on this computer/);

  const ending = await prepare('pptx', 'a.pptx', bytes, { ...withoutLibreOffice, isEnding: () => true });
  assert.match((await problemOf(ending)).join(), /app was ended/);
});

test('a broken file of each kind fails at its first step, in sentences without the folder', async () => {
  for (const [id, fileName, sentence] of [['brief', 'x.json', /not valid JSON/], ['pptx', 'x.pptx', /^Cannot read deck: /]] as const) {
    const made = await prepare(id, fileName, Buffer.from('PK\u0003\u0004 {'));
    const messages = (await problemOf(made)).join('\n');
    assert.match(messages, sentence);
    assert.ok(!messages.includes(made.folder), messages);
    assert.deepEqual(made.steps, ['source']);
  }
});

test('the page allows as large a brief as the brief command', () => {
  assert.equal(kind('brief').maxBytes, MAX_BRIEF_BYTES);
});
