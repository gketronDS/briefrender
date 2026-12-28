// Filling a folder with a new video, with the real commands.
import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { MAX_BRIEF_BYTES } from '../../../packages/contracts/src/brief.ts';
import { runCli } from '../../cli/src/cli.ts';
import type { CliIo } from '../../cli/src/cli.ts';
import { DRAFT_FILE } from '../../cli/src/draft-record.ts';
import { takeIn } from '../../cli/src/take-in.ts';
import type { IntakeInput } from '../../cli/src/take-in.ts';
import { fixtureDeckPath } from '../../media-executor/src/testing/fixture-decks.ts';
import { pdfBytes } from '../../media-executor/src/testing/pdf.ts';
import { NO_NETWORK } from '../../script-editor/testing/editor-client.ts';
import { SOURCE_KINDS } from '../client/source-kinds.ts';
import { MakingProblem, makeFromStory, readSource, writeWords } from './make-video.ts';
import type { ReadingTools, VideoSource } from './make-video.ts';
import { loadSampleBrief } from './sample-brief.ts';
import { readStoryFiles } from './story-step.ts';

const scratch = await mkdtemp(join(tmpdir(), 'briefrender-make-video-'));
after(() => rm(scratch, { recursive: true, force: true }));
const sample = await loadSampleBrief();

interface Made {
  folder: string;
  steps: string[];
  doing: string[];
  noPictures: string[];
  commands: string[][];
  source: VideoSource;
  tools: ReadingTools;
}

const brief = (fileName: string, bytes: Uint8Array): VideoSource => ({ kind: 'brief', sourceName: fileName, fileName, bytes });
const given = (input: IntakeInput): VideoSource => ({ kind: 'source', sourceName: 'x', input });

async function prepare(source: VideoSource, changed: Partial<ReadingTools> = {}): Promise<Made> {
  const folder = await mkdtemp(join(scratch, 'video-'));
  const made: Omit<Made, 'source' | 'tools'> = { folder, steps: [], doing: [], noPictures: [], commands: [] };
  const tools: ReadingTools = {
    runCommand: (argv, io) => (made.commands.push(argv), runCli(argv, io)),
    onStep: (step) => made.steps.push(step),
    onNoPictures: (reason) => made.noPictures.push(reason),
    onDoing: (sentence) => made.doing.push(sentence),
    links: { fetch: NO_NETWORK, safeFetch: async () => assert.fail('a link was opened') },
    ending: new AbortController().signal,
    ...changed,
  };
  return { ...made, source, tools };
}

async function makeVideo({ tools, source, folder }: Made): Promise<{ sceneTitles: string[] }> {
  assert.equal(await readSource(tools, source, folder), null);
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
  const made = await prepare(brief('../../week.json', sample.bytes));
  const { sceneTitles } = await makeVideo(made);
  assert.equal(sceneTitles[0], "The checkout team's week in review");
  assert.deepEqual([made.steps, made.noPictures], [['source', 'scenes', 'words'], []]);
  assert.deepEqual(made.commands.at(-1), ['plan', made.folder, '--stand-in']);
  assert.deepEqual((await readdir(made.folder)).sort(), ['deck.json', 'plan-cost.json', 'plan-written.json', 'plan.json']);
  assert.match(await readFile(join(made.folder, 'deck.json'), 'utf8'), /"week\.json"/);
});

// `check` and `render` compare the plan with trace-draft.json and add to the trace it names.
test('a video that is made again keeps the draft record of its own words, not of the earlier ones', async () => {
  const draftOf = (run: string) => async (argv: string[], io: CliIo) => {
    const exitCode = await runCli(argv, io);
    if (argv[0] === 'plan') await writeFile(join(argv[1] ?? '', DRAFT_FILE), run);
    return exitCode;
  };
  const { folder, tools } = await prepare(brief('week.json', sample.bytes));
  await writeFile(join(folder, 'brief.json'), sample.bytes);
  for (const run of ['first', 'second']) {
    await makeFromStory({ ...tools, runCommand: draftOf(run) }, folder);
    assert.equal(await readFile(join(folder, DRAFT_FILE), 'utf8'), run);
  }
  // Made without recording.
  await makeFromStory(tools, folder);
  assert.ok(!(await readdir(folder)).includes(DRAFT_FILE));
});

test('a PowerPoint becomes a video of its slides', async () => {
  const made = await prepare(given({ filename: 'Basic.PPTX', bytes: await readFile(fixtureDeckPath('basic-shapes')) }));
  const { sceneTitles } = await makeVideo(made);
  assert.equal(sceneTitles.length, 3);
  assert.deepEqual([made.steps, made.doing], [['source', 'scenes', 'words'], ['Reading the slides']]);
});

test('slides without pictures are kept, but not when the app is ending', async (t) => {
  const source = given({ filename: 'a.pptx', bytes: await readFile(fixtureDeckPath('basic-shapes')) });
  const path = process.env.PATH;
  // Without LibreOffice.
  process.env.PATH = scratch;
  t.after(() => (process.env.PATH = path));
  const made = await prepare(source);
  await readSource(made.tools, source, made.folder);
  assert.match(await readFile(join(made.folder, 'deck.json'), 'utf8'), /"background": null/);
  assert.match((await problemOf(await prepare(source, { ending: AbortSignal.abort() }))).join(), /app was ended/);
});

test('a page becomes source.json, and a folder of notebooks a list with nothing kept', async () => {
  const page = new TextEncoder().encode('<title>Plans</title><h1>Plans</h1><p>We sell two plans.</p>');
  const safeFetch: ReadingTools['links']['safeFetch'] = async (url) => ({ url: url.href, bytes: page, contentType: 'text/html' });
  const made = await prepare(given({ link: 'https://example.com/plans' }), { links: { fetch: NO_NETWORK, safeFetch } });
  assert.equal(await readSource(made.tools, made.source, made.folder), null);
  assert.deepEqual(await readdir(made.folder), ['source.json']);
  assert.deepEqual(made.doing, ['Opening the link', 'Reading the page']);

  const github = (async () => Response.json([{ name: 'one.ipynb', type: 'file' }])) as unknown as typeof fetch;
  const folder = await prepare(given({ link: 'https://github.com/a/b/tree/main/notes' }), { links: { fetch: github } });
  const link = 'https://github.com/a/b/blob/main/notes/one.ipynb';
  assert.deepEqual(await readSource(folder.tools, folder.source, folder.folder), { state: 'choose', link: 'https://github.com/a/b/tree/main/notes', notebooks: [{ name: 'one.ipynb', link }], mayBeMore: false });
  assert.deepEqual(await readdir(folder.folder), []);
});

test('a notebook is not offered as slides, and the parts of a PDF are called pages', async () => {
  const cells = [{ cell_type: 'markdown', metadata: {}, source: ['# Churn\n', '\n', 'Customers left.'] }];
  const files = [
    ['a.ipynb', Buffer.from(JSON.stringify({ nbformat: 4, nbformat_minor: 5, metadata: {}, cells })), false, 'slides'],
    ['a.pdf', pdfBytes([{ texts: [{ text: 'Customers left in March.', x: 72, y: 700 }] }]), true, 'pages'],
  ] as const;
  for (const [filename, bytes, canKeepSlides, slideWord] of files) {
    const outputDir = await mkdtemp(join(scratch, 'read-'));
    assert.equal((await takeIn({ filename, bytes }, { outputDir, fetch: NO_NETWORK })).status, 'ready');
    const read = await readStoryFiles(outputDir, 'draft');
    assert.deepEqual([read.canKeepSlides, read.slideWord], [canKeepSlides, slideWord], filename);
  }
});

test('a broken file of each kind fails at its first step, in sentences without the folder', async () => {
  const bytes = Buffer.from('PK\u0003\u0004 {');
  for (const [source, sentence] of [[brief('x.json', bytes), /not valid JSON/], [given({ filename: 'x.pptx', bytes }), /damaged/]] as const) {
    const made = await prepare(source);
    const messages = (await problemOf(made)).join('\n');
    assert.match(messages, sentence);
    assert.ok(!messages.includes(made.folder), messages);
    assert.deepEqual(made.steps, ['source']);
  }
});

test('the page allows as large a brief as the brief command', () => {
  assert.equal(SOURCE_KINDS.find(({ id }) => id === 'brief')?.maxBytes, MAX_BRIEF_BYTES);
});
