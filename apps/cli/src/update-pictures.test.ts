// `update` for a slide that shows a picture of the app beside the code.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import type { Brief } from '../../../packages/contracts/src/brief.ts';
import { parseDeck } from '../../../packages/contracts/src/deck.ts';
import type { Deck } from '../../../packages/contracts/src/deck.ts';
import { DEFAULT_BRAND } from '../../media-executor/src/brief-deck/brand.ts';
import { deckJsonText, makeDeck } from '../../media-executor/src/brief-deck/make-deck.ts';
import { pngOf } from '../../media-executor/src/testing/png.ts';
import { planOf } from '../../orchestrator/update/testing/sample-job.ts';
import type { CliIo } from './cli.ts';
import { runUpdateCommand } from './update-command.ts';

const scratch = await mkdtemp(join(tmpdir(), 'briefrender-update-pictures-test-'));
after(() => rm(scratch, { recursive: true, force: true }));

const samplePath = new URL('../../media-executor/src/brief-deck/samples/code-beside-picture.brief.json', import.meta.url);
const sampleText = await readFile(samplePath, 'utf8');
const PICTURE = 'el_2_3';
const firstPng = pngOf(40, 30);
const secondPng = pngOf(60, 20);

interface Job {
  folder: string;
  briefPath: string;
}

let jobCount = 0;
// A job made with the first picture. Beside it stand the new brief and the picture it names now.
async function newJob(newBrief: string, newPng: Uint8Array, changeDeck: (deck: Deck) => void = () => {}): Promise<Job> {
  jobCount += 1;
  const folder = join(scratch, `job-${jobCount}`);
  const briefFolder = join(scratch, `brief-${jobCount}`);
  await mkdir(join(folder, 'assets'), { recursive: true });
  await mkdir(briefFolder);
  const made = makeDeck({
    brief: JSON.parse(sampleText) as Brief,
    briefBytes: new TextEncoder().encode(sampleText),
    briefFileName: 'brief.json',
    brand: DEFAULT_BRAND,
    pictures: new Map([['order-paid.png', { png: firstPng, widthPx: 40, heightPx: 30 }]]),
  });
  assert.ok(made.status === 'made', JSON.stringify(made));
  changeDeck(made.deck);
  await writeFile(join(folder, 'deck.json'), deckJsonText(made.deck));
  await writeFile(join(folder, 'plan.json'), JSON.stringify(await planOf(made.deck)));
  for (const { path, png } of made.pictureFiles) {
    await writeFile(join(folder, path), png);
  }
  const briefPath = join(briefFolder, 'brief.json');
  await writeFile(briefPath, newBrief);
  await writeFile(join(briefFolder, 'order-paid.png'), newPng);
  return { folder, briefPath };
}

async function update({ folder, briefPath }: Job, ...more: string[]) {
  const written = { out: '', err: '' };
  const io = {
    stdout: { write: (text: string) => { written.out += text; } },
    stderr: { write: (text: string) => { written.err += text; } },
  } as unknown as CliIo;
  const exitCode = await runUpdateCommand([folder, '--brief', briefPath, ...more], io);
  return { exitCode, ...written, all: written.out + written.err };
}

function digestIn(output: string): string {
  const digest = /--apply ([0-9a-f]{64})/.exec(output)?.[1];
  assert.ok(digest !== undefined, output);
  return digest;
}

async function pictureNow(folder: string) {
  const deck = parseDeck(JSON.parse(await readFile(join(folder, 'deck.json'), 'utf8')));
  const element = deck.elements[PICTURE];
  assert.equal(element?.role, 'picture');
  return { text: element?.text, path: element?.raster?.path ?? '' };
}

// The words the command asks for, saved unchanged: the person says that they are still true.
async function saveAskedWords(job: Job, output: string): Promise<string> {
  const words = output.slice(output.indexOf('\n{') + 1, output.lastIndexOf('}') + 1);
  const path = `${job.briefPath}.words.json`;
  await writeFile(path, words);
  return path;
}

test('the same brief and the same picture leave nothing to update', async () => {
  const job = await newJob(sampleText, firstPng);
  assert.match((await update(job)).out, /nothing to update/);
});

test('another picture under the same name asks whether the words are still true, and is then used', async () => {
  const job = await newJob(sampleText, secondPng);
  const asked = await update(job);
  assert.equal(asked.exitCode, 1, asked.all);
  assert.match(asked.all, /Slide 2, picture is another picture file/);
  assert.match(asked.all, /needs new words/);
  assert.equal((await readdir(join(job.folder, 'assets'))).length, 1);

  const words = ['--words', await saveAskedWords(job, asked.all)];
  const preview = await update(job, ...words);
  assert.equal(preview.exitCode, 0, preview.all);
  assert.match(preview.out, /1 of 2 scenes look exactly as before/);
  assert.equal((await readdir(join(job.folder, 'assets'))).length, 1, 'a preview writes nothing');

  const applied = await update(job, ...words, '--apply', digestIn(preview.out));
  assert.equal(applied.exitCode, 0, applied.all);
  assert.deepEqual(new Uint8Array(await readFile(join(job.folder, (await pictureNow(job.folder)).path))), new Uint8Array(secondPng));
  assert.match((await update(job)).out, /nothing to update/);
});

test('an update that stops halfway leaves a deck and a plan that no command takes together', async () => {
  const job = await newJob(sampleText, secondPng);
  const planBefore = await readFile(join(job.folder, 'plan.json'));
  const words = ['--words', await saveAskedWords(job, (await update(job)).all)];
  await update(job, ...words, '--apply', digestIn((await update(job, ...words)).out));
  await writeFile(join(job.folder, 'plan.json'), planBefore);
  const again = await update(job);
  assert.equal(again.exitCode, 1);
  assert.doesNotMatch(again.all, /nothing to update/);
});

test('the same brief does not hide that the video cannot be rendered', async () => {
  const job = await newJob(sampleText, firstPng);
  await rm(join(job.folder, 'assets'), { recursive: true });
  const result = await update(job);
  assert.equal(result.exitCode, 1);
  assert.match(result.all, /cannot be rendered as it is now/);
});

test('a digest does not count for a picture that changed after the preview', async () => {
  const job = await newJob(sampleText.replaceAll('22.50', '24.00'), firstPng);
  const preview = await update(job);
  assert.equal(preview.exitCode, 0, preview.all);
  await writeFile(join(job.briefPath, '..', 'order-paid.png'), secondPng);
  const applied = await update(job, '--apply', digestIn(preview.out));
  assert.equal(applied.exitCode, 1);
  assert.match((await pictureNow(job.folder)).text ?? '', /22\.50/);
});

test('a new sentence under the same picture reaches the words like any other text', async () => {
  const job = await newJob(sampleText.replaceAll('22.50', '24.00'), firstPng);
  const preview = await update(job);
  assert.equal(preview.exitCode, 0, preview.all);
  assert.match(preview.out, /would say .*24\.00/);
  assert.doesNotMatch(preview.out, /another picture file/);
});

test('a sentence changed by hand stays when the brief changes something else', async () => {
  const byHand = (deck: Deck) => {
    (deck.elements[PICTURE] as { text: string }).text = 'By hand';
  };
  const headingOnly = sampleText.replace('An order is paid only once', 'An order is paid just once');
  const kept = await newJob(headingOnly, firstPng, byHand);
  const preview = await update(kept);
  assert.equal(preview.exitCode, 0, preview.all);
  await update(kept, '--apply', digestIn(preview.out));
  assert.equal((await pictureNow(kept.folder)).text, 'By hand');

  const conflict = await update(await newJob(headingOnly, secondPng, byHand));
  assert.equal(conflict.exitCode, 1);
  assert.match(conflict.all, /Slide 2, picture was changed by hand/);
});

test('changed code beside a picture needs words from a person', async () => {
  const result = await update(await newJob(sampleText.replace('return receipt;', 'return null;'), firstPng));
  assert.match(result.all, /Slide 2, code is/);
  assert.doesNotMatch(result.all, /side_code/);
});

test('a picture that cannot be read, or an assets folder that leads elsewhere, stops the update', async () => {
  const damaged = await update(await newJob(sampleText, secondPng.subarray(0, 50)));
  assert.equal(damaged.exitCode, 1);
  assert.match(damaged.all, /order-paid\.png/);

  const job = await newJob(sampleText.replaceAll('22.50', '24.00'), firstPng);
  const digest = digestIn((await update(job)).out);
  const outside = join(scratch, 'outside');
  await mkdir(outside);
  await rm(join(job.folder, 'assets'), { recursive: true });
  await symlink(outside, join(job.folder, 'assets'));
  assert.equal((await update(job, '--apply', digest)).exitCode, 1);
  assert.deepEqual(await readdir(outside), []);
});
