import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { parseDeck } from '../../../packages/contracts/src/deck.ts';
import { parseVideoPlan } from '../../../packages/contracts/src/video-plan.ts';
import { decomposePptx } from '../../media-executor/src/decompose-pptx.ts';
import { defaultPlanSettings } from '../../orchestrator/director/plan-settings.ts';
import { runDeckCommand } from './deck-command.ts';
import { runEditCommand } from './edit-command.ts';
import { runPlanCommand } from './plan-command.ts';
import { withFactBackedElements } from './plan-facts.ts';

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

test('a chart and a code panel are cited with their labels; the camera stops only at the code', async () => {
  const folder = await jobFolder();
  await plan(folder, '--stand-in');
  const written = parseVideoPlan(JSON.parse(await readFile(join(folder, 'plan.json'), 'utf8')));
  const [, , chart, code] = written.scenes;
  const textsOf = (ids: string[] = []) => ids.map((id) => written.elements[id]?.text);
  assert.deepEqual(textsOf(chart?.element_ids), ['Median time in ms', '480', 'Before the index', '95', 'After the index']);
  assert.deepEqual(chart?.focus_order.map((move) => [move.kind, move.element_id]), [['hold', null]]);
  const [languageId, codeId] = code?.element_ids ?? [];
  assert.equal(textsOf([languageId as string])[0], 'TypeScript');
  assert.ok(code?.narration.evidence_refs.some((ref) => ref.startsWith(`${languageId}:`)));
  assert.deepEqual(code?.focus_order.map((move) => move.element_id), [null, codeId, codeId, null]);
});

// Gives the scene new words with `edit --reassemble` and returns its camera moves.
async function movesAfterEdit(folder: string, sceneId: string) {
  const before = parseVideoPlan(JSON.parse(await readFile(join(folder, 'plan.json'), 'utf8')));
  const op = { op: 'replace', path: `/scenes/${sceneId}/narration/text`, value: 'The median time fell from 480 to 95 milliseconds after the index.' };
  const opsPath = join(folder, 'ops.json');
  await writeFile(opsPath, JSON.stringify({ base_revision: before.revision, ops: [op] }));
  const { captured, io } = captureIo();
  assert.equal(await runEditCommand([folder, '--ops', opsPath, '--reassemble'], io), 0, captured.stderr);
  const edited = parseVideoPlan(JSON.parse(await readFile(join(folder, 'plan.json'), 'utf8')));
  const scene = edited.scenes.find((candidate) => candidate.id === sceneId);
  return { moves: scene?.focus_order.map((move) => [move.kind, move.element_id]), stderr: captured.stderr };
}

test('edit --reassemble keeps the camera on the whole chart, and stops only at the code', async () => {
  const folder = await jobFolder();
  await plan(folder, '--stand-in');
  assert.deepEqual(await movesAfterEdit(folder, 'scn_03'), { moves: [['hold', null]], stderr: '' });
  assert.equal((await movesAfterEdit(folder, 'scn_04')).moves?.length, 4);
});

test('edit --reassemble says when it cannot use the fact record', async () => {
  const folder = await jobFolder();
  await plan(folder, '--stand-in');
  await writeFile(join(folder, 'deck-facts.json'), 'not json');
  const { stderr } = await movesAfterEdit(folder, 'scn_03');
  assert.equal(stderr, 'Ignored deck-facts.json, so the camera moves are made without it: it is not a fact record.\n');
});

test('the settings name the block each label, value and category belongs to', async () => {
  const folder = await jobFolder();
  const deck = parseDeck(JSON.parse(await readFile(join(folder, 'deck.json'), 'utf8')));
  const settings = await withFactBackedElements(defaultPlanSettings(deck), deck, folder, captureIo().io);
  const idOf = (text: string) => Object.values(deck.elements).find((element) => element.text?.startsWith(text))?.id as string;
  const chart = 'chart on slide 3';
  assert.deepEqual(settings.blockIdByPartId, {
    [idOf('Median time')]: chart,
    [idOf('480')]: chart,
    [idOf('Before the index')]: chart,
    [idOf('95')]: chart,
    [idOf('After the index')]: chart,
    [idOf('TypeScript')]: idOf('const receipt'),
  });
  assert.equal(settings.factBackedElementIds?.length, 12);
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
