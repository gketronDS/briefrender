import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { parseVideoPlan } from '../../../packages/contracts/src/video-plan.ts';
import { decomposePptx } from '../../media-executor/src/decompose-pptx.ts';
import { runDeckCommand } from './deck-command.ts';
import { runPlanCommand } from './plan-command.ts';

const SAMPLE_BRIEF = fileURLToPath(new URL('../../media-executor/src/deck-writer/samples/week-of-pull-requests.brief.json', import.meta.url));
const scratch = await mkdtemp(join(tmpdir(), 'plan-facts-test-'));
after(() => rm(scratch, { recursive: true, force: true }));

function captureIo() {
  const captured = { stdout: '', stderr: '' };
  const io = {
    stdout: { write: (text: string) => (captured.stdout += text) },
    stderr: { write: (text: string) => (captured.stderr += text) },
  };
  return { captured, io };
}

// A job folder as `deck` and `decompose` leave it when both write into it.
let folderCount = 0;
async function jobFolder(): Promise<string> {
  folderCount += 1;
  const folder = join(scratch, `job-${folderCount}`);
  await mkdir(folder);
  const deckPath = join(folder, 'week.pptx');
  assert.equal(await runDeckCommand([SAMPLE_BRIEF, '--out', deckPath], captureIo().io), 0);
  const { deck } = await decomposePptx(new Uint8Array(await readFile(deckPath)), 'week.pptx', { outputDir: folder, renderSlideImages: false });
  await writeFile(join(folder, 'deck.json'), JSON.stringify(deck));
  return folder;
}

async function plan(folder: string, mode: '--stand-in' | '--preview') {
  const { captured, io } = captureIo();
  const noNetwork = async () => {
    throw new Error('this test must not send any request');
  };
  const exitCode = await runPlanCommand(['plan', folder, mode], io, { env: {}, fetch: noNetwork });
  assert.equal(exitCode, 0, captured.stderr);
  return captured;
}

async function evidencePerScene(folder: string): Promise<number[]> {
  const written = parseVideoPlan(JSON.parse(await readFile(join(folder, 'plan.json'), 'utf8')));
  return written.scenes.map((scene) => scene.narration.evidence_refs.length);
}

test('with a matching fact record, every scene that shows a fact cites evidence', async () => {
  const folder = await jobFolder();
  const { stderr } = await plan(folder, '--stand-in');
  assert.equal(stderr, '');
  const [title, ...others] = await evidencePerScene(folder);
  assert.equal(title, 0, 'the title slide shows no fact');
  assert.equal(others.length, 4);
  assert.ok(others.every((count) => count > 0), String(others));
});

test('a chart is cited but held in full frame, and the unit and language labels are neither cited nor visited', async () => {
  const folder = await jobFolder();
  await plan(folder, '--stand-in');
  const written = parseVideoPlan(JSON.parse(await readFile(join(folder, 'plan.json'), 'utf8')));
  const [, , chart, code] = written.scenes;
  const textsOf = (ids: string[] = []) => ids.map((id) => written.elements[id]?.text);
  assert.deepEqual(textsOf(chart?.element_ids), ['480', 'Before the index', '95', 'After the index']);
  assert.deepEqual(chart?.focus_order.map((move) => [move.kind, move.element_id]), [['hold', null]]);
  assert.match(chart?.narration.text ?? '', /^The slide shows 480\./);
  assert.equal(code?.element_ids.length, 1);
  assert.match(code?.narration.text ?? '', /^The slide shows const receipt/);
});

test('with no fact record, plan says nothing about it and only the large code block is cited', async () => {
  const folder = await jobFolder();
  await rm(join(folder, 'deck-facts.json'));
  const { stderr } = await plan(folder, '--stand-in');
  assert.equal(stderr, '');
  assert.deepEqual(await evidencePerScene(folder), [0, 0, 0, 1, 0]);
});

test('a record that does not match, or cannot be read, is ignored with one sentence, and plan works as without it', async () => {
  const folder = await jobFolder();
  const recordPath = join(folder, 'deck-facts.json');
  const record = await readFile(recordPath, 'utf8');
  await rm(recordPath);
  await plan(folder, '--stand-in');
  const planWithoutRecord = await readFile(join(folder, 'plan.json'), 'utf8');
  const previewWithoutRecord = (await plan(folder, '--preview')).stdout;

  const otherDeck = JSON.stringify({ ...JSON.parse(record), deck_sha256: 'f'.repeat(64) });
  const cases: [string, RegExp][] = [
    [otherDeck, /: deck\.json was not made from the \.pptx/],
    ['{"\u001b[31m": 1}', /: it is not a fact record\.$/],
    ['not json', /: it is not a fact record\.$/],
    [' '.repeat(6_000_000), /: it is larger than 5 MB\.$/],
  ];
  for (const [content, reason] of cases) {
    await writeFile(recordPath, content);
    const { stderr } = await plan(folder, '--stand-in');
    assert.match(stderr, /^Ignored deck-facts\.json, so the plan is made without it: [^\n]*\n$/);
    assert.match(stderr.trimEnd(), reason);
    assert.ok(!stderr.includes('\u001b'));
    assert.equal(await readFile(join(folder, 'plan.json'), 'utf8'), planWithoutRecord);
    assert.equal((await plan(folder, '--preview')).stdout, previewWithoutRecord);
  }
});

test('a record that is a link to a missing file is ignored with one sentence, not in silence', async () => {
  const folder = await jobFolder();
  const recordPath = join(folder, 'deck-facts.json');
  await rm(recordPath);
  await symlink('no-such-file.json', recordPath);
  const { stderr } = await plan(folder, '--stand-in');
  assert.equal(stderr, 'Ignored deck-facts.json, so the plan is made without it: it is a link to a file that does not exist.\n');
  assert.deepEqual(await evidencePerScene(folder), [0, 0, 0, 1, 0]);
});

test('the preview counts what the record changes, so its digest differs', async () => {
  const folder = await jobFolder();
  const digestLine = (text: string) => text.split('\n').find((line) => line.startsWith('Digest: '));
  const withRecord = digestLine((await plan(folder, '--preview')).stdout);
  await rm(join(folder, 'deck-facts.json'));
  const withoutRecord = digestLine((await plan(folder, '--preview')).stdout);
  assert.ok(withRecord !== undefined && withRecord !== withoutRecord);
});
