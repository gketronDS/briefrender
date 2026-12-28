import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFile, link, mkdir, mkdtemp, readdir, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { parseDeck } from '../../../packages/contracts/src/deck.ts';
import { pngOf } from '../../media-executor/src/testing/png.ts';
import { BRIEF_USAGE_LINE, runBriefCommand } from './brief-command.ts';

const SAMPLES = fileURLToPath(new URL('../../media-executor/src/brief-deck/samples/', import.meta.url));
const SAMPLE_BRIEF = join(SAMPLES, 'week-of-pull-requests.brief.json');
const scratch = await mkdtemp(join(tmpdir(), 'brief-command-test-'));
after(() => rm(scratch, { recursive: true, force: true }));

let folderCount = 0;
async function freshFolder(): Promise<string> {
  folderCount += 1;
  const folder = join(scratch, `job-${folderCount}`);
  await mkdir(folder);
  return folder;
}

// brand.json and logo.png in the folder; returns the brand's path.
async function writeLogoBrand(folder: string): Promise<string> {
  const brand = JSON.parse(await readFile(join(SAMPLES, 'night-shift.brand.json'), 'utf8'));
  await writeFile(join(folder, 'logo.png'), pngOf(300, 90));
  await writeFile(join(folder, 'brand.json'), JSON.stringify({ ...brand, logo: 'logo.png' }));
  return join(folder, 'brand.json');
}

async function brief(...argv: string[]) {
  let stdout = '';
  let stderr = '';
  const io = { stdout: { write: (text: string) => (stdout += text) }, stderr: { write: (text: string) => (stderr += text) } };
  const exitCode = await runBriefCommand(argv, io);
  return { exitCode, stdout, stderr };
}

test('brief writes deck.json into a new folder, and nothing else', async () => {
  const out = join(await freshFolder(), 'new', 'job');
  const run = await brief(SAMPLE_BRIEF, '--out', out);
  assert.equal(run.exitCode, 0, run.stderr);
  assert.match(run.stdout, /^Deck deck_[0-9a-f]{16}: 5 slides, 8 facts\n/);
  assert.ok(run.stdout.endsWith(`\nWrote ${join(out, 'deck.json')}\n`));
  assert.deepEqual(await readdir(out), ['deck.json']);
  assert.equal(parseDeck(JSON.parse(await readFile(join(out, 'deck.json'), 'utf8'))).units.length, 5);
});

test('the logo is copied to assets under its sha256', async () => {
  const folder = await freshFolder();
  const run = await brief(SAMPLE_BRIEF, '--out', join(folder, 'job'), '--brand', await writeLogoBrand(folder));
  assert.equal(run.exitCode, 0, run.stderr);
  const deck = parseDeck(JSON.parse(await readFile(join(folder, 'job', 'deck.json'), 'utf8')));
  const copied = await readFile(join(folder, 'job', deck.brand?.logo?.path as string));
  assert.deepEqual(copied, await readFile(join(folder, 'logo.png')));
});

// The sample with a picture beside code, in a folder of its own. `change` edits the JSON first.
async function pictureBrief(change: (content: any) => void = () => {}): Promise<{ folder: string; path: string }> {
  const folder = await freshFolder();
  const content = JSON.parse(await readFile(join(SAMPLES, 'code-beside-picture.brief.json'), 'utf8'));
  change(content);
  await writeFile(join(folder, 'brief.json'), JSON.stringify(content));
  await copyFile(join(SAMPLES, 'order-paid.png'), join(folder, 'order-paid.png'));
  return { folder, path: join(folder, 'brief.json') };
}

test('a picture that a slide names is copied to assets once, and the code stays text', async () => {
  // The same picture on two slides.
  const { folder, path } = await pictureBrief((content) => content.slides.push(content.slides[1]));
  const run = await brief(path, '--out', join(folder, 'job'));
  assert.equal(run.exitCode, 0, run.stderr);
  const deck = parseDeck(JSON.parse(await readFile(join(folder, 'job', 'deck.json'), 'utf8')));
  const pictures = Object.values(deck.elements).filter((element) => element.role === 'picture');
  assert.equal(pictures.length, 2);
  assert.deepEqual(pictures[0]?.fact_ids, ['f_seen']);
  assert.deepEqual(await readdir(join(folder, 'job', 'assets')), [`${pictures[0]?.raster?.sha256}.png`]);
  assert.deepEqual(await readFile(join(folder, 'job', pictures[1]?.raster?.path as string)), await readFile(join(folder, 'order-paid.png')));
  const code = Object.values(deck.elements).find((element) => element.role === 'side_code');
  assert.match(code?.text ?? '', /^const key = /);
  assert.equal(code?.code_language, 'checkout.ts, lines 5 to 13');
});

test('a picture that cannot be used is refused by slide and name, and nothing is written', async () => {
  const outside = join(await freshFolder(), 'outside.png');
  await writeFile(outside, pngOf(30, 20));
  const complete = pngOf(30, 20);
  const cases: [RegExp, (picturePath: string) => Promise<void>][] = [
    [/cannot be read \(ENOENT\)/, async () => {}],
    [/symbolic link/, (picturePath) => symlink(outside, picturePath)],
    [/not an ordinary file/, (picturePath) => mkdir(picturePath)],
    [/not a complete PNG picture/, (picturePath) => writeFile(picturePath, 'GIF89a')],
    [/not a complete PNG picture/, (picturePath) => writeFile(picturePath, complete.subarray(0, -20))],
    [/larger than 10 MB/, (picturePath) => writeFile(picturePath, new Uint8Array(10_000_001))],
  ];
  for (const [problem, put] of cases) {
    const { folder, path } = await pictureBrief();
    await rm(join(folder, 'order-paid.png'));
    await put(join(folder, 'order-paid.png'));
    const run = await brief(path, '--out', join(folder, 'job'));
    assert.equal(run.exitCode, 1);
    assert.match(run.stderr, /Slide 2, the picture "order-paid\.png" .*\(picture_unusable\)/);
    assert.match(run.stderr, problem);
    assert.ok(!(await readdir(folder)).includes('job'));
  }
});

test('bad usage prints the usage line and exits with 2', async () => {
  const cases = [
    [],
    [SAMPLE_BRIEF],
    [SAMPLE_BRIEF, '--out', ' '],
    [SAMPLE_BRIEF, 'more', '--out', 'x'],
    [SAMPLE_BRIEF, '--out', 'x', '--brand', ''],
    [SAMPLE_BRIEF, '--out', 'x', '--color', 'red'],
  ];
  for (const argv of cases) {
    assert.deepEqual(await brief(...argv), { exitCode: 2, stdout: '', stderr: `${BRIEF_USAGE_LINE}\n` });
  }
});

async function assertRefused(briefPath: string, message: RegExp, extra: string[] = []): Promise<string> {
  const folder = await freshFolder();
  const run = await brief(briefPath, '--out', join(folder, 'x'), ...extra);
  assert.equal(run.exitCode, 1);
  assert.equal(run.stdout, '');
  assert.match(run.stderr, message);
  assert.doesNotMatch(run.stderr, /\n\s+at |Error:/);
  assert.deepEqual(await readdir(folder), [], 'nothing is written');
  return run.stderr;
}

test('a brief that cannot be used is refused with plain sentences and codes, and nothing is written', async () => {
  const folder = await freshFolder();
  const write = async (name: string, content: string | Uint8Array) => {
    await writeFile(join(folder, name), content);
    return join(folder, name);
  };
  await assertRefused(join(folder, 'missing.json'), /^Cannot read brief: .*missing\.json \(ENOENT\)\n$/);
  await assertRefused(folder, /^Cannot read brief: .* is not an ordinary file\n$/);
  await assertRefused(await write('huge.json', new Uint8Array(10_000_000)), /The brief is larger than 1 MB\. \(brief_too_large\)/);
  await assertRefused(await write('text.json', 'hello'), /not valid JSON.*\(not_json\)/);

  const content = JSON.parse(await readFile(SAMPLE_BRIEF, 'utf8'));
  content.slides[1].points[0].fact_ids = [];
  content.slides[1].points[1].fact_ids = ['f_nobody\u001b[31m'];
  const output = await assertRefused(await write('claims.json', JSON.stringify(content)), /^Cannot make a deck: 2 problem\(s\) found\. Nothing was written\.\n/);
  assert.match(output, /^ {2}Slide 2, point 1 cites no fact;.*\(claim_without_fact\)$/m);
  assert.match(output, /\(unknown_fact_id\)/);
  assert.ok(!output.includes('\u001b'));

  content.slides = [{ kind: 'title', heading: 'W'.repeat(70) }];
  await assertRefused(await write('wide.json', JSON.stringify(content)), /Slide 1, heading holds a word that is wider .*\(text_does_not_fit\)/);
});

test('a long list of problems is cut short', async () => {
  const folder = await freshFolder();
  const path = join(folder, 'many.json');
  const facts = Array.from({ length: 200 }, () => ({ id: 'BAD', statement: '', source: { kind: 'x' } }));
  await writeFile(path, JSON.stringify({ schema_version: 1, title: 'x', facts, slides: [] }));
  const output = await assertRefused(path, /and \d+ more/);
  assert.ok(output.split('\n').length < 25);
});

test('a brand that cannot be used is refused', async () => {
  const folder = await freshFolder();
  await writeFile(join(folder, 'brand.json'), '{"name": "x"}');
  await assertRefused(SAMPLE_BRIEF, /The brand file is not valid at colors: .*\(invalid_brand\)/, ['--brand', join(folder, 'brand.json')]);
});

test('a named pipe is refused instead of waiting for a writer', async () => {
  const folder = await freshFolder();
  execFileSync('mkfifo', [join(folder, 'pipe')]);
  await assertRefused(join(folder, 'pipe'), /is not an ordinary file/);
});

test('an --out that is a file, or a folder that cannot be made, ends in one sentence', async () => {
  const folder = await freshFolder();
  const file = join(folder, 'file');
  await writeFile(file, 'keep');
  const onFile = await brief(SAMPLE_BRIEF, '--out', file);
  assert.deepEqual([onFile.exitCode, onFile.stderr], [1, `Cannot write output: ${file} is not a folder. Nothing was written.\n`]);
  const underFile = await brief(SAMPLE_BRIEF, '--out', join(file, 'job'));
  assert.equal(underFile.exitCode, 1);
  assert.match(underFile.stderr, /^Cannot write output: .*\((ENOTDIR|EEXIST)\)\n$/);
  assert.equal(await readFile(file, 'utf8'), 'keep');
});

test('no input is ever replaced, however the output folder is spelled', async () => {
  const folder = await freshFolder();
  const real = join(folder, 'real');
  await mkdir(real);
  await copyFile(SAMPLE_BRIEF, join(real, 'deck.json'));
  await symlink(real, join(folder, 'link'));
  await link(join(real, 'deck.json'), join(folder, 'hard.json'));
  // The brief by its own name, the folder through a link, and the brief by a second name.
  const cases = [[join(real, 'deck.json'), real], [join(real, 'deck.json'), join(folder, 'link')], [join(folder, 'hard.json'), real]] as const;
  for (const [briefPath, out] of cases) {
    const run = await brief(briefPath, '--out', out);
    assert.equal(run.exitCode, 1);
    assert.match(run.stderr, /deck\.json would replace an input file; choose another folder\. Nothing was written\.\n$/);
    assert.deepEqual(await readFile(join(real, 'deck.json')), await readFile(SAMPLE_BRIEF));
    assert.deepEqual(await readdir(real), ['deck.json']);
  }

  // The brand and its logo are inputs too.
  const brandFolder = await freshFolder();
  const brandPath = await writeLogoBrand(brandFolder);
  await rename(brandPath, join(brandFolder, 'deck.json'));
  const run = await brief(SAMPLE_BRIEF, '--out', brandFolder, '--brand', join(brandFolder, 'deck.json'));
  assert.match(run.stderr, /would replace an input file/);
  assert.deepEqual((await readdir(brandFolder)).sort(), ['deck.json', 'logo.png']);
});

async function writePlanFor(folder: string, deckId: string): Promise<void> {
  await writeFile(join(folder, 'plan.json'), JSON.stringify({ deck_id: deckId }));
}

async function deckIdIn(folder: string): Promise<string> {
  return (JSON.parse(await readFile(join(folder, 'deck.json'), 'utf8')) as { id: string }).id;
}

test('a planned deck is replaced only by a deck from the same brief', async () => {
  const folder = await freshFolder();
  const deckPath = join(folder, 'deck.json');
  await writeFile(deckPath, '{"id": "deck_of_a_pptx"}');
  assert.equal((await brief(SAMPLE_BRIEF, '--out', folder)).exitCode, 0, 'without a plan it is replaced');

  const deckId = await deckIdIn(folder);
  await writePlanFor(folder, deckId);
  const rebranded = await brief(SAMPLE_BRIEF, '--out', folder, '--brand', join(SAMPLES, 'night-shift.brand.json'));
  assert.equal(rebranded.exitCode, 0, rebranded.stderr);

  const refusedWith = async (reason: RegExp) => {
    const before = await readFile(deckPath, 'utf8');
    const run = await brief(SAMPLE_BRIEF, '--out', folder);
    assert.equal(run.exitCode, 1);
    assert.match(run.stderr, reason);
    assert.match(run.stderr, /Nothing was written\.\n$/);
    assert.equal(await readFile(deckPath, 'utf8'), before);
  };
  for (const plan of ['{}', 'not json', 'null']) {
    await writeFile(join(folder, 'plan.json'), plan);
    await refusedWith(/cannot be read as a plan/);
  }
  await writePlanFor(folder, deckId);
  await writeFile(deckPath, 'not json');
  await refusedWith(/cannot be read as a deck/);
  await writeFile(deckPath, '{"id": "deck_of_a_pptx"}');
  await writePlanFor(folder, 'deck_of_a_pptx');
  await refusedWith(/holds a plan for another deck; choose another folder/);
});

test('after an update that stopped halfway, neither brief writes over the kept files', async () => {
  const folder = await freshFolder();
  const deckPath = join(folder, 'deck.json');
  await brief(SAMPLE_BRIEF, '--out', folder);
  const deckId = await deckIdIn(folder);
  const keptPath = join(folder, 'deck.previous.json');
  // First as the old brief finds the folder, then as the new one does. In the last one the kept
  // deck is from an earlier update, so copying it back would not help.
  const cases = [
    { idInDeck: 'deck_other', idInPlan: deckId, keptId: deckId, advice: /deck\.previous\.json is the deck of that plan: copy it over deck\.json/ },
    { idInDeck: deckId, idInPlan: 'deck_other', keptId: 'deck_other', advice: /deck\.previous\.json is the deck of that plan/ },
    { idInDeck: 'deck_other', idInPlan: deckId, keptId: 'deck_older', advice: /do not belong together; choose another folder/ },
  ];
  for (const { idInDeck, idInPlan, keptId, advice } of cases) {
    const kept = JSON.stringify({ id: keptId, note: 'changed by hand' });
    await writeFile(keptPath, kept);
    await writeFile(deckPath, JSON.stringify({ id: idInDeck }));
    await writePlanFor(folder, idInPlan);
    const run = await brief(SAMPLE_BRIEF, '--out', folder);
    assert.equal(run.exitCode, 1);
    assert.match(run.stderr, advice);
    assert.equal(await readFile(keptPath, 'utf8'), kept);
  }
});

test('a deck.json with other content is kept as deck.previous.json, and one line says so', async () => {
  const folder = await freshFolder();
  const [deckPath, previousPath] = [join(folder, 'deck.json'), join(folder, 'deck.previous.json')];
  assert.equal((await brief(SAMPLE_BRIEF, '--out', folder)).exitCode, 0);
  const untouched = await readFile(deckPath, 'utf8');

  // The same deck again: nothing is lost, so nothing is kept and nothing is said.
  const again = await brief(SAMPLE_BRIEF, '--out', folder);
  assert.doesNotMatch(again.stdout, /Kept/);
  assert.deepEqual(await readdir(folder), ['deck.json']);

  // Hand edits, the second as long as the text it replaces, beside a plan. The later one
  // replaces the earlier backup.
  await writePlanFor(folder, await deckIdIn(folder));
  for (const words of ['My hand edit', 'Five pull requests']) {
    const edited = untouched.replace('Four pull requests', words);
    await writeFile(deckPath, edited);
    const run = await brief(SAMPLE_BRIEF, '--out', folder);
    assert.equal(run.exitCode, 0, run.stderr);
    const keptLines = run.stdout.split('\n').filter((line) => line.startsWith('Kept'));
    assert.deepEqual(keptLines, [`Kept the deck.json that was there, which was different, as ${previousPath}`]);
    assert.equal(await readFile(previousPath, 'utf8'), edited);
    assert.equal(await readFile(deckPath, 'utf8'), untouched);
  }

  // A run that changes nothing leaves the backup alone.
  const backup = await readFile(previousPath, 'utf8');
  await brief(SAMPLE_BRIEF, '--out', folder);
  assert.equal(await readFile(previousPath, 'utf8'), backup);
  assert.deepEqual((await readdir(folder)).sort(), ['deck.json', 'deck.previous.json', 'plan.json']);
});

test('the backup never replaces an input', async () => {
  const folder = await freshFolder();
  const briefPath = join(folder, 'deck.previous.json');
  await copyFile(SAMPLE_BRIEF, briefPath);
  await writeFile(join(folder, 'deck.json'), '{}');
  const run = await brief(briefPath, '--out', folder);
  assert.equal(run.exitCode, 1);
  assert.match(run.stderr, /deck\.previous\.json would replace an input file; choose another folder\. Nothing was written\.\n$/);
  assert.deepEqual(await readFile(briefPath), await readFile(SAMPLE_BRIEF));
  assert.equal(await readFile(join(folder, 'deck.json'), 'utf8'), '{}');
});

test('when the old deck cannot be kept, nothing is replaced', async () => {
  const folder = await freshFolder();
  await writeFile(join(folder, 'deck.json'), '{}');
  await mkdir(join(folder, 'deck.previous.json'));
  const run = await brief(SAMPLE_BRIEF, '--out', folder, '--brand', await writeLogoBrand(await freshFolder()));
  assert.equal(run.exitCode, 1);
  assert.match(run.stderr, /^Cannot write output: .*\([A-Z]+\)\n$/);
  assert.equal(await readFile(join(folder, 'deck.json'), 'utf8'), '{}');
  assert.deepEqual((await readdir(folder)).sort(), ['deck.json', 'deck.previous.json']);
});

test('a deck.json that is a folder or a pipe is refused before the logo is written', async () => {
  const brandPath = await writeLogoBrand(await freshFolder());
  const [withFolder, withPipe] = [await freshFolder(), await freshFolder()];
  await mkdir(join(withFolder, 'deck.json'));
  execFileSync('mkfifo', [join(withPipe, 'deck.json')]);
  for (const folder of [withFolder, withPipe]) {
    const run = await brief(SAMPLE_BRIEF, '--out', folder, '--brand', brandPath);
    assert.equal(run.exitCode, 1);
    assert.match(run.stderr, /deck\.json is not an ordinary file\. Nothing was written\.\n$/);
    assert.deepEqual(await readdir(folder), ['deck.json']);
  }
});

test('the logo is not written through an assets link that leads out of the folder', async () => {
  const folder = await freshFolder();
  const [job, outside] = [join(folder, 'job'), join(folder, 'outside')];
  await mkdir(job);
  await mkdir(outside);
  await symlink(outside, join(job, 'assets'));
  const run = await brief(SAMPLE_BRIEF, '--out', job, '--brand', await writeLogoBrand(folder));
  assert.match(run.stderr, /assets is a link that leads out of the folder\. Nothing was written\.\n$/);
  assert.deepEqual([await readdir(outside), await readdir(job)], [[], ['assets']]);
});

test('the sample brief follows the guide: its headings, kickers and subtitle claim nothing', async () => {
  const content = JSON.parse(await readFile(SAMPLE_BRIEF, 'utf8'));
  const untraced = [content.subtitle, ...content.slides.flatMap((slide: { heading: string; kicker?: string }) => [slide.heading, slide.kicker ?? ''])];
  for (const text of untraced) {
    // Figures, counts and results belong in points, which cite facts.
    assert.doesNotMatch(text, /\d|\b(one|two|three|four|five|faster|recover|merged|gives up)\b/i);
  }
  // Every fact of the sample is used by some claim, so nothing was lost by moving claims.
  const cited = new Set(JSON.stringify(content.slides).match(/f_[a-z_]+/g));
  assert.deepEqual([...cited].sort(), content.facts.map((fact: { id: string }) => fact.id).sort());

  const guide = await readFile(new URL('../../../docs/brief-to-deck.md', import.meta.url), 'utf8');
  const firstParagraph = guide.split('\n\n')[1] ?? '';
  assert.match(firstParagraph, /every point, chart and code block/i);
  assert.match(firstParagraph, /headings, kickers and the subtitle/i);
});

test('the example in docs/brief-to-deck.md is the sample brief', async () => {
  const guide = await readFile(new URL('../../../docs/brief-to-deck.md', import.meta.url), 'utf8');
  const [, example] = /week of pull requests\n\n```json\n([^`]*)```/.exec(guide) ?? [];
  assert.deepEqual(JSON.parse(example ?? 'null'), JSON.parse(await readFile(SAMPLE_BRIEF, 'utf8')));
});
