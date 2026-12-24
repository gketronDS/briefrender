import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { decomposePptx } from '../../media-executor/src/decompose-pptx.ts';
import { linkFactsToDeck, parseDeckFacts } from '../../media-executor/src/deck-writer/deck-facts.ts';
import { DECK_USAGE_LINE, runDeckCommand } from './deck-command.ts';

const SAMPLES = fileURLToPath(new URL('../../media-executor/src/deck-writer/samples/', import.meta.url));
const SAMPLE_BRIEF = join(SAMPLES, 'week-of-pull-requests.brief.json');
const scratch = await mkdtemp(join(tmpdir(), 'deck-command-test-'));
after(() => rm(scratch, { recursive: true, force: true }));

let folderCount = 0;
async function freshFolder(): Promise<string> {
  folderCount += 1;
  const folder = join(scratch, `job-${folderCount}`);
  await mkdir(folder);
  return folder;
}

async function deck(...argv: string[]) {
  let stdout = '';
  let stderr = '';
  const io = { stdout: { write: (text: string) => (stdout += text) }, stderr: { write: (text: string) => (stderr += text) } };
  const exitCode = await runDeckCommand(argv, io);
  return { exitCode, stdout, stderr };
}

test('deck writes the .pptx and deck-facts.json, and decompose links back to every fact', async () => {
  const folder = await freshFolder();
  const out = join(folder, 'week.pptx');
  const run = await deck(SAMPLE_BRIEF, '--out', out);
  assert.equal(run.exitCode, 0, run.stderr);
  assert.equal(run.stdout, `Deck: 5 slides, 8 facts\nWrote ${out}\nWrote ${join(folder, 'deck-facts.json')}\n`);
  assert.deepEqual((await readdir(folder)).sort(), ['deck-facts.json', 'week.pptx']);

  const { deck: read } = await decomposePptx(new Uint8Array(await readFile(out)), 'week.pptx', { outputDir: folder, renderSlideImages: false });
  const facts = parseDeckFacts(JSON.parse(await readFile(join(folder, 'deck-facts.json'), 'utf8')));
  const linked = linkFactsToDeck(read, facts);
  assert.ok(linked.status === 'linked');
  assert.deepEqual(linked.factIdsByElementId.get(read.units[1]?.element_ids[2] as string), ['f_merged_count', 'f_refunds']);
});

test('a brand changes the deck, and a second run replaces the files', async () => {
  const folder = await freshFolder();
  const out = join(folder, 'week.pptx');
  await deck(SAMPLE_BRIEF, '--out', out);
  const plain = await readFile(out);
  const run = await deck(SAMPLE_BRIEF, '--out', out, '--brand', join(SAMPLES, 'night-shift.brand.json'));
  assert.equal(run.exitCode, 0, run.stderr);
  assert.notDeepEqual(await readFile(out), plain);
  assert.equal((await readdir(folder)).length, 2);
});

test('bad usage prints the usage line and exits with 2', async () => {
  const cases = [
    [],
    [SAMPLE_BRIEF],
    [SAMPLE_BRIEF, '--out', ' '],
    [SAMPLE_BRIEF, '--out', 'deck.ppt'],
    [SAMPLE_BRIEF, 'more', '--out', 'x.pptx'],
    [SAMPLE_BRIEF, '--out', 'x.pptx', '--brand', ''],
    [SAMPLE_BRIEF, '--out', 'x.pptx', '--color', 'red'],
  ];
  for (const argv of cases) {
    assert.deepEqual(await deck(...argv), { exitCode: 2, stdout: '', stderr: `${DECK_USAGE_LINE}\n` });
  }
});

async function assertRefused(briefPath: string, message: RegExp, extra: string[] = []): Promise<string> {
  const folder = await freshFolder();
  const run = await deck(briefPath, '--out', join(folder, 'x.pptx'), ...extra);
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

  const brief = JSON.parse(await readFile(SAMPLE_BRIEF, 'utf8'));
  brief.slides[1].points[0].fact_ids = [];
  brief.slides[1].points[1].fact_ids = ['f_nobody\u001b[31m'];
  const output = await assertRefused(await write('claims.json', JSON.stringify(brief)), /^Cannot make a deck: 2 problem\(s\) found\. Nothing was written\.\n/);
  assert.match(output, /^ {2}Slide 2, point 1 cites no fact;.*\(claim_without_fact\)$/m);
  assert.match(output, /\(unknown_fact_id\)/);
  assert.ok(!output.includes('\u001b'));

  brief.slides = [{ kind: 'title', heading: 'W'.repeat(70) }];
  await assertRefused(await write('wide.json', JSON.stringify(brief)), /Slide 1, heading holds a word that is wider .*\(text_does_not_fit\)/);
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

test('an --out folder that does not exist, or an --out that is a folder, ends in one sentence', async () => {
  const folder = await freshFolder();
  const missing = await deck(SAMPLE_BRIEF, '--out', join(folder, 'no', 'x.pptx'));
  assert.equal(missing.exitCode, 1);
  assert.equal(missing.stderr, `Cannot write output: the folder ${join(folder, 'no')} does not exist\n`);
  assert.deepEqual(await readdir(folder), []);

  await mkdir(join(folder, 'folder.pptx'));
  const onFolder = await deck(SAMPLE_BRIEF, '--out', join(folder, 'folder.pptx'));
  assert.equal(onFolder.exitCode, 1);
  assert.match(onFolder.stderr, /^Cannot write output: .*\((EISDIR|EEXIST|ENOTEMPTY)\)\n$/);
  assert.deepEqual(await readdir(folder), ['folder.pptx']);
});

test('the brief is never overwritten by the output', async () => {
  const folder = await freshFolder();
  const briefPath = join(folder, 'deck-facts.json');
  await copyFile(SAMPLE_BRIEF, briefPath);
  const run = await deck(briefPath, '--out', join(folder, 'x.pptx'));
  assert.equal(run.exitCode, 1);
  assert.match(run.stderr, /would replace an input file/);
  assert.deepEqual(await readFile(briefPath), await readFile(SAMPLE_BRIEF));
});

test('the sample brief follows the guide: its headings, kickers and subtitle claim nothing', async () => {
  const brief = JSON.parse(await readFile(SAMPLE_BRIEF, 'utf8'));
  const untraced = [brief.subtitle, ...brief.slides.flatMap((slide: { heading: string; kicker?: string }) => [slide.heading, slide.kicker ?? ''])];
  for (const text of untraced) {
    // Figures, counts and results belong in points, which cite facts.
    assert.doesNotMatch(text, /\d|\b(one|two|three|four|five|faster|recover|merged|gives up)\b/i);
  }
  // Every fact of the sample is used by some claim, so nothing was lost by moving claims.
  const cited = new Set(JSON.stringify(brief.slides).match(/f_[a-z_]+/g));
  assert.deepEqual([...cited].sort(), brief.facts.map((fact: { id: string }) => fact.id).sort());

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
