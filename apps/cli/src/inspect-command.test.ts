import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import type { Deck } from '../../../packages/contracts/src/deck.ts';
import { readInputDeck } from '../../orchestrator/director/testing/reference-runs.ts';
import type { CliIo } from './cli.ts';
import { INSPECT_USAGE_LINE, runInspectCommand } from './inspect-command.ts';

const scratch = await mkdtemp(join(tmpdir(), 'briefrender-inspect-test-'));
after(() => rm(scratch, { recursive: true, force: true }));

const deck = await readInputDeck('basic-shapes');

let folderCount = 0;
async function jobFolder(someDeck: Deck, somePlan: unknown = null): Promise<string> {
  folderCount += 1;
  const folder = join(scratch, `job-${folderCount}`);
  await mkdir(folder);
  await writeFile(join(folder, 'deck.json'), JSON.stringify(someDeck));
  if (somePlan !== null) {
    await writeFile(join(folder, 'plan.json'), JSON.stringify(somePlan));
  }
  return folder;
}

async function inspect(argv: string[]) {
  let stdout = '';
  let stderr = '';
  const io: CliIo = { stdout: { write: (text: string) => (stdout += text) }, stderr: { write: (text: string) => (stderr += text) } };
  const exitCode = await runInspectCommand(argv, io);
  return { exitCode, stdout, stderr };
}

// The basic-shapes deck with a slide picture on its second slide.
const background = { sha256: 'a'.repeat(64), media_type: 'image/png', path: 'assets/slide-two.png', url: null };
const picturedDeck: Deck = { ...deck, units: deck.units.map((unit) => (unit.id === 'unit_2' ? { ...unit, background } : unit)) };

test('bad usage prints the usage line and exits with 2', async () => {
  for (const argv of [[], [''], ['a', 'b'], ['a', '--ops', 'x']]) {
    assert.deepEqual(await inspect(argv), { exitCode: 2, stdout: '', stderr: `${INSPECT_USAGE_LINE}\n` });
  }
});

test('a deck with no plan lists its slides, elements and evidence', async () => {
  const folder = await jobFolder(picturedDeck);
  const run = await inspect([folder]);
  assert.equal(run.exitCode, 0, run.stderr);
  const lines = run.stdout.split('\n');
  assert.equal(lines[0], 'Deck deck_7a11d20a815b8274: 3 slides');
  const secondSlide = lines.slice(lines.indexOf('unit_2: picture slide-two.png, title "Quarterly results"'));
  assert.deepEqual(secondSlide.slice(0, 6), [
    'unit_2: picture slide-two.png, title "Quarterly results"',
    '  el_2_1: text, box x=0.1 y=0.133 w=0.4 h=0.133, "Quarterly results"',
    '    evidence el_2_1:text:0 "Quarterly results"',
    '  el_2_2: image, box x=0.5 y=0.133 w=0.2 h=0.267',
    '  el_2_3: table, box x=0.1 y=0.467 w=0.8 h=0.267',
    '    evidence el_2_3:table_cell:0.0 "Region"',
  ]);
  assert.ok(lines.includes('No plan.json yet.'));
  assert.deepEqual(await readdir(folder), ['deck.json'], 'inspect writes nothing');
});

test('a missing or broken deck or plan is one sentence', async () => {
  const empty = join(scratch, 'empty');
  await mkdir(empty);
  assert.deepEqual(await inspect([empty]), { exitCode: 1, stdout: '', stderr: `Cannot read deck: ${join(empty, 'deck.json')} (ENOENT)\n` });
  const run = await inspect([await jobFolder(deck, [])]);
  assert.equal(run.exitCode, 1);
  assert.equal(run.stdout, '');
  assert.match(run.stderr, /^Cannot read plan: [^\n]* is not a video plan \([^\n]*\)\n$/);
});
