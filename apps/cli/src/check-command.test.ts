// Runs the check command in-process on small job folders.
import assert from 'node:assert/strict';
import { chmod, link, mkdir, mkdtemp, open, readdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { StoredFactCheckSchema } from '../../../packages/contracts/src/fact-check.ts';
import { readInputDeck, readReferenceRun } from '../../orchestrator/director/testing/reference-runs.ts';
import { CHECK_USAGE_LINE, checkFolder, parseCheckArguments, runCheckCommand } from './check-command.ts';
import type { CheckOptions } from './check-command.ts';
import { MAX_INPUT_BYTES } from './check-files.ts';
import type { CliIo } from './cli.ts';

const scratch = await mkdtemp(join(tmpdir(), 'briefrender-check-test-'));
after(() => rm(scratch, { recursive: true, force: true }));

const DECK = { id: 'deck_1', source: {}, units: [], elements: {} };

interface SceneParts {
  text: string;
  refs?: string[];
  id?: string;
}

const box = { x: 0, y: 0, w: 1, h: 1 };

// A chart whose one category is the number 1,200, and a sentence, each with the evidence the
// plan step takes from it.
function planElements(): Record<string, Record<string, unknown>> {
  return {
    e: chartElement(['1,200']),
    n: {
      id: 'n', kind: 'text', bbox: box, content_hash: 'h2', text: 'Churn fell below two percent',
      evidence: [{ id: 'n:text:0', kind: 'text', text: 'Churn fell below two percent', locator: { sentence: 0 } }],
    },
  };
}

// Each category becomes one question: "What does the x axis measure?".
function chartElement(categories: string[]): Record<string, unknown> {
  const evidence = categories.map((text, index) => ({ id: `e:axis:cat${index}`, kind: 'axis', text, locator: { axis: 'x', category: index } }));
  return { id: 'e', kind: 'chart', bbox: box, content_hash: 'h', native_chart: { categories, series: [] }, evidence };
}

// Each scene features every element of the plan.
function planJson(scenes: SceneParts[], extra: Record<string, unknown> = {}): Record<string, unknown> {
  const elementIds = Object.keys((extra.elements as object | undefined) ?? planElements());
  return {
    revision: 4,
    id: 'plan_1',
    job_id: 'j',
    deck_id: 'deck_1',
    total_duration: 5,
    scenes: scenes.map(({ text, refs = [], id }, index) => ({
      id: id ?? `scn_0${index + 1}`, source_unit_id: 'u', element_ids: elementIds, narration: { text, evidence_refs: refs }, duration: 5, mood: 'calm',
    })),
    elements: planElements(),
    notes: ['kept'],
    ...extra,
  };
}

const SUPPORTED: SceneParts = { text: 'Revenue reached 1,200. Churn fell below two percent.' };
const UNSUPPORTED: SceneParts = { text: 'Our churn moon is cheese.' };

// The deck a plan was made from: the same elements, which hold no evidence at that stage.
function deckOf(plan: unknown): unknown {
  const isPlan = typeof plan === 'object' && plan !== null && 'elements' in plan;
  const elements = Object.entries(isPlan ? (plan.elements as ReturnType<typeof planElements>) : planElements());
  return { ...DECK, elements: Object.fromEntries(elements.map(([id, element]) => [id, { ...element, evidence: [] }])) };
}

let folderCount = 0;
// `deck` and `plan` are JSON values, or the exact text of the file; null leaves the file out.
async function jobFolder(plan: unknown, deck: unknown = deckOf(plan)): Promise<string> {
  folderCount += 1;
  const folder = join(scratch, `job-${folderCount}`);
  await mkdir(folder);
  for (const [fileName, content] of [['deck.json', deck], ['plan.json', plan]] as const) {
    if (content !== null) {
      await writeFile(join(folder, fileName), typeof content === 'string' ? content : JSON.stringify(content));
    }
  }
  return folder;
}

async function check(argv: string[], options: CheckOptions = {}): Promise<{ exitCode: number; stdout: string; stderr: string }> {
  let stdout = '';
  let stderr = '';
  const io: CliIo = { stdout: { write: (text: string) => (stdout += text) }, stderr: { write: (text: string) => (stderr += text) } };
  const exitCode = await runCheckCommand(argv, io, options);
  return { exitCode, stdout, stderr };
}

async function readPlan(folder: string): Promise<Record<string, unknown>> {
  return JSON.parse(await readFile(join(folder, 'plan.json'), 'utf8')) as Record<string, unknown>;
}

test('reads its arguments and refuses bad usage', async () => {
  assert.deepStrictEqual(parseCheckArguments(['job']), { folder: 'job', strict: false });
  assert.deepStrictEqual(parseCheckArguments(['--strict', 'job']), { folder: 'job', strict: true });
  for (const argv of [[], [' '], ['a', 'b'], ['job', '--other'], ['job', '--strict=yes']]) {
    assert.equal(parseCheckArguments(argv), null, argv.join(' '));
  }
  assert.deepStrictEqual(await check([]), { exitCode: 2, stdout: '', stderr: `${CHECK_USAGE_LINE}\n` });
});

test('a supported plan passes, and only fact_check changes in plan.json', async () => {
  const plan = planJson([SUPPORTED]);
  const folder = await jobFolder(plan);
  const run = await check([folder, '--strict']);
  assert.equal(run.exitCode, 0, run.stderr);
  assert.equal(run.stdout, [
    'Scene   Claims checked  Unsupported  Facts stated',
    'scn_01  2               0            1 of 1',
    '',
    'Facts stated by the narration: 1 of 1 (100%; 70% needed)',
    'Fact check: no unsupported claim found by word matching. This check does not verify numbers, labels or years.',
    `Wrote ${join(folder, 'plan.json')}`,
    '',
  ].join('\n'));
  const question = {
    question: 'What does the x axis measure?', expected: '1,200', answered: '1,200', correct: true, span_id: 'e:axis:cat0', scene_id: 'scn_01',
  };
  const summary = {
    failures: [], scenes: 1, scenes_compared: 1, scenes_not_compared: [], sentences_audited: 2, questions_asked: 1, questions_answered: 1,
    questions_unanswerable: 0, elements_differing: [], elements_not_compared: [],
  };
  // The revision is still 4, and the unknown keys (`mood`, `notes`) are still there.
  assert.deepStrictEqual(await readPlan(folder), { ...plan, fact_check: { passed: true, unsupported_claims: [], questions: [question], summary } });
  assert.deepStrictEqual((await readdir(folder)).sort(), ['deck.json', 'plan.json']);
});

test('an unsupported claim fails, with or without --strict, and shows the evidence searched', async () => {
  const folder = await jobFolder(planJson([SUPPORTED, UNSUPPORTED, { text: 'The moon is cheese.', refs: ['n:text:0'] }]));
  for (const argv of [[folder], [folder, '--strict']]) {
    const run = await check(argv);
    assert.equal(run.exitCode, 1);
    assert.equal(run.stderr, '');
    assert.equal(run.stdout, [
      'Scene   Claims checked      Unsupported  Facts stated',
      'scn_01  2                   0            1 of 1',
      'scn_02  1                   1            0 of 0',
      'scn_03  0 (cites evidence)  0            0 of 0',
      '',
      'Unsupported claims: 1, each compared with all 2 pieces of evidence in the plan',
      '  scn_02: "Our churn moon is cheese."',
      '    closest: n:text:0 "Churn fell below two percent" (1 of 5 words)',
      '',
      'Facts stated by the narration: 1 of 1 (100%; 70% needed)',
      'Fact check: not passed',
      'Not compared: 1 of 3 scenes (scn_03). A wrong number there is not detected by this check.',
      `Wrote ${join(folder, 'plan.json')}`,
      '',
    ].join('\n'));
  }
  const factCheck = (await readPlan(folder)).fact_check as { passed: boolean; unsupported_claims: unknown[] };
  assert.equal(factCheck.passed, false);
  assert.equal(factCheck.unsupported_claims.length, 1);
});

async function storedFactCheck(folder: string) {
  return StoredFactCheckSchema.parse((await readPlan(folder)).fact_check);
}

const CITED_WRONG_NUMBER: SceneParts = { text: 'Churn fell to 900 percent.', refs: ['n:text:0'] };

test('never says "passed" when some scenes were not compared', async () => {
  const folder = await jobFolder(planJson([SUPPORTED, { ...CITED_WRONG_NUMBER, id: 'cited' }, { text: 'Thank you.', id: 'short' }]));
  const run = await check([folder]);
  assert.equal(run.exitCode, 0, run.stderr);
  assert.ok(!run.stdout.includes('passed'), run.stdout);
  const expected = [
    'Fact check: no unsupported claim found by word matching in the 1 of 3 scenes compared. This check does not verify numbers, labels or years.',
    'Not compared: 2 of 3 scenes (cited, short). A wrong number there is not detected by this check.',
  ];
  assert.ok(run.stdout.includes(`${expected.join('\n')}\n`), run.stdout);
  const { summary } = await storedFactCheck(folder);
  assert.deepStrictEqual(summary.scenes_not_compared, ['cited', 'short']);
  assert.equal(summary.scenes_compared, 1);
});

// One question per text, in a scene that cites evidence, so only the questions decide.
function planWithFacts(texts: string[], narration: string): Record<string, unknown> {
  return planJson([{ text: narration, refs: ['e:axis:cat0'] }], { elements: { e: chartElement(texts) } });
}

test('lists the facts that the narration does not state, the first twenty', async () => {
  const texts = Array.from({ length: 25 }, (_, index) => String((index + 1) * 1000));
  const run = await check([await jobFolder(planWithFacts(texts, 'It was 1000 and then 2000.'))]);
  assert.equal(run.exitCode, 1);
  const start = 'Facts not stated: 23\n  scn_01: "What does the x axis measure?" expects "3000"\n  scn_01: "What does the x axis';
  assert.ok(run.stdout.includes(start), run.stdout);
  assert.equal(run.stdout.match(/axis measure\?" expects/g)?.length, 20);
  assert.ok(run.stdout.includes('  and 3 more, listed in plan.json under fact_check\n'), run.stdout);
});

test('lists a fact that is not stated even when the check passes', async () => {
  const run = await check([await jobFolder(planWithFacts(['10', '20', '30', '4000'], 'It was 10, 20 and 30, then 9000.'))]);
  assert.equal(run.exitCode, 0, run.stderr);
  assert.ok(run.stdout.includes('Facts not stated: 1\n  scn_01: "What does the x axis measure?" expects "4000"\n'), run.stdout);
});

test('counts the questions that no narration can answer apart', async () => {
  const folder = await jobFolder(planWithFacts(['10', '', ' - ', '20'], 'It was 10.'));
  const run = await check([folder]);
  assert.equal(run.exitCode, 1);
  assert.ok(run.stdout.includes('Facts not stated: 1\n  scn_01: "What does the x axis measure?" expects "20"\n'), run.stdout);
  const sentence = 'Facts that cannot be stated: 2, because the table cell or label is empty or has only punctuation. They count as not stated all the same.';
  assert.ok(run.stdout.includes(`${sentence}\n`), run.stdout);
  assert.equal((await storedFactCheck(folder)).summary.questions_unanswerable, 2);
});

test('does not pass on evidence that the deck does not contain', async () => {
  const honest = planJson([{ text: 'Revenue tripled to 900 billion dollars.' }]);
  const forged = structuredClone(honest);
  const { e: chart, n: sentence } = forged.elements as ReturnType<typeof planElements>;
  sentence!.evidence = [{ id: 'n:text:0', kind: 'text', text: 'Revenue tripled to 900 billion dollars', locator: { sentence: 0 } }];
  chart!.native_chart = null;
  chart!.evidence = [];

  const folder = await jobFolder(forged, deckOf(honest));
  const run = await check([folder]);
  assert.equal(run.exitCode, 1);
  const expected = [
    'Fact check: not passed',
    'Evidence differs from deck.json: 2 elements (e, n). The check did not run on the evidence the deck holds; run the plan step again on this folder.',
  ];
  assert.ok(run.stdout.includes(`${expected.join('\n')}\n`), run.stdout);
  const stored = await storedFactCheck(folder);
  assert.equal(stored.passed, true);
  assert.deepStrictEqual(stored.summary.failures, ['evidence_differs']);
  assert.deepStrictEqual(stored.summary.elements_differing, ['e', 'n']);
});

// Without its copy the table asks no questions, so nothing else would show that it is gone.
test('does not pass when a featured table is missing from the plan', async () => {
  const complete = planJson([SUPPORTED]);
  const missing = structuredClone(complete);
  delete (missing.elements as Record<string, unknown>).e;
  missing.scenes = [{ ...(missing.scenes as object[])[0], narration: { text: 'Churn fell below two percent.' } }];
  const folder = await jobFolder(missing, deckOf(complete));
  const run = await check([folder]);
  assert.equal(run.exitCode, 1, run.stdout);
  assert.ok(run.stdout.includes('Evidence differs from deck.json: 1 element (e). The check did not run on the evidence the deck holds; '), run.stdout);
  assert.deepStrictEqual((await storedFactCheck(folder)).summary.failures, ['evidence_differs']);
});

test('lists at most twenty differing elements', async () => {
  const elements = Object.fromEntries(Array.from({ length: 23 }, (_, index) => [`el${index}`, { ...planElements().n, id: `el${index}` }]));
  const run = await check([await jobFolder(planJson([SUPPORTED], { elements }), DECK)]);
  assert.ok(run.stdout.includes('23 elements (el0, el1,'), run.stdout);
  assert.ok(run.stdout.includes(', el19 and 3 more). The check'), run.stdout);
});

test('does not pass on evidence invented for a picture', async () => {
  const picture = { ...planElements().n, id: 'pic', kind: 'image', text: null };
  const evidence = [{ id: 'pic:text:0', kind: 'text', text: 'Revenue tripled to 900 billion dollars', locator: {} }];
  const plan = planJson([{ text: 'Revenue tripled to 900 billion dollars.' }], { elements: { pic: { ...picture, evidence } } });
  const run = await check([await jobFolder(plan)]);
  assert.equal(run.exitCode, 1, run.stdout);
  assert.ok(run.stdout.includes('Evidence differs from deck.json: 1 element (pic).'), run.stdout);
});

// Writes a file of `pieceCount` equal pieces without ever holding it in memory.
async function writeInPieces(path: string, start: string, piece: string, pieceCount: number, end: string): Promise<void> {
  const file = await open(path, 'w');
  await file.write(start);
  const block = piece.repeat(10_000);
  for (let written = 0; written < pieceCount; written += 10_000) {
    await file.write(block);
  }
  await file.write(end);
  await file.close();
}

const DECK_START = '{"id":"deck_1","source":{},"units":[],"elements":{"n":{"id":"n","kind":"text","bbox":{"x":0,"y":0,"w":1,"h":1},"content_hash":"h2","text":"';

// From a review: a text of ten million sentences ended in a stack trace after 30 seconds.
test('refuses a 30 MB deck by its size, before reading it', async () => {
  const folder = await jobFolder(planJson([SUPPORTED]));
  await writeInPieces(join(folder, 'deck.json'), DECK_START, 'a. ', 10_000_000, '"}}}');
  const startedAt = performance.now();
  const checked = await checkFolder(folder);
  assert.ok('issue' in checked);
  assert.equal(checked.issue.code, 'file_too_large');
  assert.ok(performance.now() - startedAt < 5_000);
});

test('refuses a deck of too many sentences in one line, before taking evidence from it', async () => {
  const folder = await jobFolder(planJson([SUPPORTED]));
  await writeInPieces(join(folder, 'deck.json'), DECK_START, 'a. ', 2_500_000, '"}}}');
  const checked = await checkFolder(folder);
  assert.ok('issue' in checked);
  assert.equal(checked.issue.code, 'too_much_deck_content');
  assert.match(checked.issue.message, /^The elements of deck\.json that the plan features [^\n]*\.$/);
});

test('says which compared scenes had no sentence audited', async () => {
  const folder = await jobFolder(planJson([{ text: 'Revenue reached 1,200. The moon is cheese.', refs: ['e:axis:cat0'] }]));
  const run = await check([folder]);
  assert.equal(run.exitCode, 0);
  const warning = 'Sentences not audited: 1 scene that cites evidence (scn_01). A wrong number there shows only if it leaves a fact unstated.';
  assert.ok(run.stdout.includes(`${warning}\n`), run.stdout);
});

test('does not pass when nothing at all was compared', async () => {
  for (const scenes of [[], [CITED_WRONG_NUMBER], [{ text: '' }, { text: 'Thank you.' }]]) {
    const folder = await jobFolder(planJson(scenes, { elements: { n: planElements().n } }));
    const run = await check([folder]);
    assert.equal(run.exitCode, 1);
    assert.ok(run.stdout.includes('Fact check: Nothing was compared, so this is not a pass.\n'), run.stdout);
    assert.ok(!run.stdout.includes('passed'), run.stdout);
    const stored = await storedFactCheck(folder);
    assert.equal(stored.passed, true);
    assert.deepStrictEqual(stored.summary.failures, ['nothing_compared']);
  }
});

test('counts two scenes with one id each on its own', async () => {
  const folder = await jobFolder(planJson([{ text: 'Hi.', id: 'same' }, { text: 'Revenue reached 1,200.', id: 'same' }]));
  await check([folder]);
  const { summary } = await storedFactCheck(folder);
  // The question is answered from the last scene with the id, so the first was not compared.
  assert.deepStrictEqual(summary.scenes_not_compared, ['same']);
});

test('too few stated facts fail without any unsupported claim', async () => {
  const folder = await jobFolder(planJson([{ text: 'Hello there.', refs: ['e:axis:cat0'] }]));
  const run = await check([folder]);
  assert.equal(run.exitCode, 1);
  assert.ok(run.stdout.includes('Facts stated by the narration: 0 of 1 (0%; 70% needed)\nFact check: not passed\n'), run.stdout);
});

test('accepts the largest safe whole number in the plan, and any in the deck, which is not rewritten', async () => {
  const deck = JSON.stringify(deckOf(null)).replace('"source":{}', '"source":{"rows":12345678901234567890123}');
  const folder = await jobFolder(withNumber('9007199254740991'), deck);
  const run = await check([folder]);
  assert.equal(run.exitCode, 0, run.stderr);
  assert.equal((await readPlan(folder)).total_duration, 9007199254740991);
  assert.equal(await readFile(join(folder, 'deck.json'), 'utf8'), deck);
});

test('keeps the permission bits of plan.json', async () => {
  for (const mode of [0o600, 0o664]) {
    const folder = await jobFolder(planJson([SUPPORTED]));
    await chmod(join(folder, 'plan.json'), mode);
    await check([folder]);
    assert.equal((await stat(join(folder, 'plan.json'))).mode & 0o777, mode);
  }
});

// A second name for the old file shows whether it was written over or replaced by a new one.
test('writes a new file and renames it into place, never over the old one', async () => {
  const folder = await jobFolder(planJson([SUPPORTED]));
  const before = await readFile(join(folder, 'plan.json'), 'utf8');
  await link(join(folder, 'plan.json'), join(folder, 'old-plan.json'));
  await check([folder]);
  assert.equal(await readFile(join(folder, 'old-plan.json'), 'utf8'), before);
  assert.notEqual(await readFile(join(folder, 'plan.json'), 'utf8'), before);
});

// A text editor does not know about this command, so it can save at any moment.
test('never overwrites a plan.json that another program saved during the check', async () => {
  const folder = await jobFolder(planJson([SUPPORTED]));
  const planPath = join(folder, 'plan.json');
  const saved = JSON.stringify(planJson([UNSUPPORTED]));
  const message = `${planPath} was changed by another program during this check, so the result was not written; run check again.\n`;
  const run = await check([folder], { beforeReplace: () => writeFile(planPath, saved) });
  assert.deepStrictEqual(run, { exitCode: 1, stdout: '', stderr: message });
  assert.equal(await readFile(planPath, 'utf8'), saved);

  // A save too large to be the text that was read is not read at all.
  const large = await check([folder], { beforeReplace: () => writeFile(planPath, ' '.repeat(MAX_INPUT_BYTES + 1)) });
  assert.equal(large.stderr, message);

  // A removed file is not brought back.
  await writeFile(planPath, saved);
  const removed = await check([folder], { beforeReplace: () => rm(planPath) });
  const removedMessage = `${planPath} was removed by another program during this check, so the result was not written.\n`;
  assert.deepStrictEqual(removed, { exitCode: 1, stdout: '', stderr: removedMessage });
  assert.deepStrictEqual(await readdir(folder), ['deck.json'], 'no temporary file is left');
});

test('notices a save that differs only in a byte that is not valid text', async () => {
  const folder = await jobFolder(planJson([SUPPORTED]));
  const planPath = join(folder, 'plan.json');
  // Both bytes are read as the same replacement character.
  const planWithByte = (byte: number) => {
    const text = JSON.stringify({ ...planJson([SUPPORTED]), notes: '@' });
    const bytes = Buffer.from(text);
    bytes[bytes.lastIndexOf('@')] = byte;
    return bytes;
  };
  await writeFile(planPath, planWithByte(0xff));
  const run = await check([folder], { beforeReplace: () => writeFile(planPath, planWithByte(0xfe)) });
  assert.match(run.stderr, /was changed by another program/);
  assert.deepEqual(await readFile(planPath), planWithByte(0xfe));
});

test('refuses to write a report that long headers blow up', async () => {
  const plan = planJson([SUPPORTED]);
  const element = (plan.elements as { e: Record<string, unknown> }).e;
  element.table = [['x'.repeat(10_000)]];
  element.evidence = Array.from({ length: 600 }, (_, index) => ({ id: `e:${index}`, kind: 'table_cell', text: '1', locator: { row: 0 } }));
  const folder = await jobFolder(plan);
  const before = await readFile(join(folder, 'plan.json'), 'utf8');
  const checked = await checkFolder(folder);
  assert.ok('issue' in checked);
  assert.equal(checked.issue.code, 'report_too_large');
  assert.equal(await readFile(join(folder, 'plan.json'), 'utf8'), before);
});

// The result is written into the plan, which makes the file longer.
test('never writes a plan.json that it would refuse to read', async () => {
  const almostTooLong = planJson([SUPPORTED]);
  almostTooLong.notes = 'x'.repeat(MAX_INPUT_BYTES - JSON.stringify(almostTooLong).length);
  // About 700 values are added for its 100 questions.
  const almostTooMany = planWithFacts(Array(100).fill('10'), 'It was 10.');
  almostTooMany.notes = Array(299_000).fill(1);

  const cases: [Record<string, unknown>, RegExp][] = [
    [almostTooLong, /^With the result of the check, plan\.json could not be read again \(it is larger than 8 MB\), so nothing was written; split the deck into smaller decks\.$/],
    [almostTooMany, /could not be read again \(it holds more than 300000 values\), so nothing was written/],
  ];
  for (const [plan, message] of cases) {
    const folder = await jobFolder(plan);
    const checked = await checkFolder(folder);
    assert.ok('issue' in checked);
    assert.equal(checked.issue.code, 'report_too_large');
    assert.match(checked.issue.message, message);
    assert.equal(await readFile(join(folder, 'plan.json'), 'utf8'), JSON.stringify(plan));
  }
});

test('gives the same report when it is run again', async () => {
  const folder = await jobFolder(planJson([SUPPORTED, UNSUPPORTED]));
  await check([folder]);
  const first = await readPlan(folder);
  await check([folder]);
  assert.deepStrictEqual(await readPlan(folder), first);
});

test('checks a plan the reference made', async () => {
  const { video_plan: plan } = await readReferenceRun('charts', 'standard');
  const folder = await jobFolder(plan, await readInputDeck('charts'));
  const run = await check([folder]);
  assert.equal(run.exitCode, 1, run.stderr);
  assert.ok(run.stdout.includes('Facts stated by the narration: 2 of 21 (9%; 70% needed)'), run.stdout);
});

test('shows only the first twenty of many unsupported claims', async () => {
  const folder = await jobFolder(planJson([{ text: 'Zebras eat grass. '.repeat(25) }]));
  const run = await check([folder]);
  assert.equal(run.stdout.match(/"Zebras eat grass\."/g)?.length, 20);
  assert.ok(run.stdout.includes('    no evidence shares a word with it\n  and 5 more, listed in plan.json under fact_check\n'), run.stdout);
});

const DEEP_JSON = `${'['.repeat(100_000)}${']'.repeat(100_000)}`;
const withNumber = (text: string) => JSON.stringify(planJson([SUPPORTED])).replace('"total_duration":5', `"total_duration":${text}`);

const REFUSALS: { name: string; plan: unknown; deck?: unknown; code: string; message: RegExp }[] = [
  { name: 'no deck.json', plan: planJson([]), deck: null, code: 'file_unreadable', message: /^Cannot read deck: .*deck\.json \(ENOENT\)$/ },
  { name: 'no plan.json', plan: null, code: 'file_unreadable', message: /^Cannot read plan: .*plan\.json \(ENOENT\)$/ },
  { name: 'text that is not JSON', plan: '{"id": \u001b[31m', code: 'file_invalid', message: /is not a video plan \(not valid JSON\)$/ },
  { name: 'NaN', plan: withNumber('NaN'), code: 'file_invalid', message: /\(not valid JSON\)$/ },
  { name: 'an infinite number', plan: withNumber('1e999'), code: 'file_invalid', message: /\(it holds a number that is too large\)$/ },
  { name: 'a whole number too large to keep', plan: withNumber('12345678901234567890123'), code: 'file_invalid', message: /^Cannot read plan: .*plan\.json holds the whole number 1\.2345678901234568e\+22; past 9007199254740991, check cannot tell whether a whole number was read exactly, and writing it back could change its digits$/ },
  { name: 'a whole number just past the safe range', plan: withNumber('-9007199254740992'), code: 'file_invalid', message: /holds the whole number -9007199254740992; past 9007199254740991, / },
  { name: 'extreme nesting', plan: `{"id":${DEEP_JSON}}`, code: 'file_invalid', message: /\(nested more than 100 levels deep\)$/ },
  // Without the limit, the schema would describe what is wrong with each of them.
  { name: 'more values than any real plan', plan: `{"scenes":[${'{},'.repeat(400_000)}{}]}`, code: 'file_invalid', message: /\(it holds more than 300000 values\)$/ },
  { name: 'a plan with a field of the wrong type', plan: { ...planJson([]), scenes: 5 }, code: 'file_invalid', message: /\(scenes: .*\)$/ },
  { name: 'a deck that is a list', plan: planJson([]), deck: [], code: 'file_invalid', message: /is not a deck \(\(top level\): .*\)$/ },
  { name: 'a plan for another deck', plan: planJson([], { deck_id: 'x\u001b[31m\u202e' }), code: 'deck_mismatch', message: /from deck "x\\u001b\[31m\\u202e", but deck\.json is deck "deck_1"/ },
  { name: 'narration that holds 100,000 numbers', plan: planJson([{ text: '12 '.repeat(100_000) }]), code: 'narration_too_long', message: /^The narration of scene number 1 is longer/ },
  { name: 'too many scenes', plan: planJson(Array<SceneParts>(61).fill(SUPPORTED)), code: 'too_many_scenes', message: /^The plan has 61 scenes/ },
  { name: 'a file over the size limit', plan: ' '.repeat(MAX_INPUT_BYTES + 1), code: 'file_too_large', message: /is larger than 8 MB$/ },
];

for (const { name, plan, deck, code, message } of REFUSALS) {
  test(`refuses ${name} in one line and leaves the folder as it was`, async () => {
    const folder = await jobFolder(plan, deck);
    const filesBefore = await readdir(folder);
    const planBefore = plan === null ? null : await readFile(join(folder, 'plan.json'));

    const checked = await checkFolder(folder);
    assert.ok('issue' in checked);
    assert.equal(checked.issue.code, code);
    assert.match(checked.issue.message, message);
    const run = await check([folder]);
    assert.deepStrictEqual(run, { exitCode: 1, stdout: '', stderr: `${checked.issue.message}\n` });

    assert.deepStrictEqual(await readdir(folder), filesBefore);
    if (planBefore !== null) {
      assert.ok(planBefore.equals(await readFile(join(folder, 'plan.json'))));
    }
  });
}

test('refuses a device or a folder in place of a file, without reading it', async () => {
  const deviceFolder = await jobFolder(null);
  await symlink('/dev/zero', join(deviceFolder, 'plan.json'));
  assert.match((await check([deviceFolder])).stderr, /plan\.json is not a file\n$/);
  const nestedFolder = await jobFolder(null);
  await mkdir(join(nestedFolder, 'plan.json'));
  assert.match((await check([nestedFolder])).stderr, /plan\.json is not a file\n$/);
});

test('takes a 100,000-letter token of evidence, unknown refs and odd scripts without trouble', async () => {
  const plan = planJson([
    { text: 'המכירות עלו השנה. e\u0301\u0301\u0301 \u202ereversed words here.', refs: ['no-such-id', '__proto__'], id: 'a\nb' },
  ]);
  const { n: element } = plan.elements as ReturnType<typeof planElements>;
  element!.text = 'x'.repeat(100_000);
  element!.evidence = [{ id: 'n:text:0', kind: 'text', text: element!.text, locator: { sentence: 0 } }];
  const run = await check([await jobFolder(plan)]);
  assert.equal(run.exitCode, 1, run.stderr);
  assert.ok(run.stdout.includes('a\\nb'), run.stdout);
  assert.ok(!run.stdout.includes('\u202e'));
  assert.ok(run.stdout.length < 5000);
});

test('names the scenes whose narration cites nothing but code', async () => {
  const codeElement = (id: string, role?: string) => ({
    id, kind: 'code_output', bbox: box, content_hash: 'h', text: 'pay();', ...(role === undefined ? {} : { role }),
    evidence: [{ id: `${id}:code_output:0`, kind: 'code_output', text: 'pay();', locator: {} }],
  });
  const elements = { c: codeElement('c', 'side_code'), cc: codeElement('cc'), ...planElements() };
  const scenes = [
    { text: 'The customer is charged once.', refs: ['c:code_output:0'], id: 'code' },
    { text: 'The customer is charged once.', refs: ['c:code_output:0', 'n:text:0'], id: 'both' },
    // Printed output of an uploaded deck, whose id starts with the same letter.
    { text: 'The customer is charged once.', refs: ['cc:code_output:0'], id: 'output' },
    { text: 'Hello.', id: 'nothing' },
    // An id that leads to nothing is not a second source.
    { text: 'The customer is charged once.', refs: ['c:code_output:0', 'gone:text:0'], id: 'unknown' },
  ];
  const run = await check([await jobFolder(planJson(scenes, { elements }))]);
  assert.match(run.stdout, /^Only code cited: 2 scenes that cite nothing but code \(code, unknown\)\. Code does not show what the app did/m);
  assert.doesNotMatch((await check([await jobFolder(planJson([SUPPORTED]))])).stdout, /Only code cited/);
});
