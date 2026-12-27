// One table of hostile text, run against every command: whatever a file holds, no command
// prints a character that a terminal acts on or that nobody can see.
import assert from 'node:assert/strict';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { findUnsafeCharacter, UNSAFE_TEXT } from '../../../packages/contracts/src/testing/unsafe-characters.ts';
import { readFixtureDeck } from '../../media-executor/src/testing/fixture-decks.ts';
import { writeMarkerJob } from '../../media-executor/src/testing/marker-job.ts';
import { makeStoredZip, rezipWith } from '../../media-executor/src/testing/stored-zip.ts';
import type { StoredZipEntry } from '../../media-executor/src/testing/stored-zip.ts';
import { runCli } from './cli.ts';
import { runRenderCommand } from './render-command.ts';

const scratch = await mkdtemp(join(tmpdir(), 'briefrender-safe-printing-'));
after(() => rm(scratch, { recursive: true, force: true }));
const cleanJob = join(scratch, 'clean');
await writeMarkerJob(cleanJob);

// The few fields of the job's files that the cases change.
interface JobFiles {
  deck: { id: string; units: { background: { path: string } }[]; elements: Record<string, unknown> };
  plan: { id: string; deck_id: string; elements: Record<string, unknown>; scenes: { id: string; source_unit_id: string; duration: number; narration: { text: string } }[] };
}
type Change = (files: JobFiles) => void;

let folderCount = 0;
async function jobFolder(change: Change): Promise<string> {
  folderCount += 1;
  const folder = join(scratch, `job-${folderCount}`);
  await cp(cleanJob, folder, { recursive: true });
  const read = async (name: string) => JSON.parse(await readFile(join(folder, name), 'utf8')) as unknown;
  const files = { deck: await read('deck.json'), plan: await read('plan.json') } as JobFiles;
  change(files);
  await writeFile(join(folder, 'deck.json'), JSON.stringify(files.deck));
  await writeFile(join(folder, 'plan.json'), JSON.stringify(files.plan));
  await writeFile(join(folder, 'ops.json'), JSON.stringify({ base_revision: 0, ops: [{ op: 'replace', path: '/outline', value: 'x' }] }));
  return folder;
}

function captureIo() {
  let printed = '';
  const stream = { write: (text: string) => (printed += text) };
  return { io: { stdout: stream, stderr: stream }, printed: () => printed };
}

function assertSafe(printed: string): void {
  assert.equal(findUnsafeCharacter(printed), null, JSON.stringify(printed));
  // The text was shown, as escapes, and not merely left out.
  assert.match(printed, /\\u001b|U\+001B/, printed);
}

const badDeckKey: Change = ({ deck }) => void (deck.elements[UNSAFE_TEXT] = {});
const badPlanKey: Change = ({ plan }) => void (plan.elements = { [UNSAFE_TEXT]: {} });
const badDeckId: Change = ({ plan }) => void (plan.deck_id = UNSAFE_TEXT);
const badSceneId: Change = ({ plan }) => plan.scenes.forEach((scene) => (scene.id = UNSAFE_TEXT));

// Changes one scene, whose id is hostile too, so each sentence of `render` prints an id.
function badScene(change: (scene: JobFiles['plan']['scenes'][number], files: JobFiles) => void): Change {
  return (files) => {
    const scene = files.plan.scenes[0];
    assert.ok(scene !== undefined);
    scene.id = UNSAFE_TEXT;
    change(scene, files);
  };
}

const SAMPLE_ELEMENT = { id: 'el_1', kind: 'text', text: 'x', bbox: { x: 0, y: 0, w: 1, h: 1 }, source_ref: { slide: 1, shape_index: 1 } };

const refusals: [name: string, change: Change, argv: (folder: string) => string[]][] = [
  ['plan: a key of deck.json', badDeckKey, (folder) => ['plan', folder, '--stand-in']],
  ['plan: an element id', ({ deck }) => void (deck.elements[UNSAFE_TEXT] = SAMPLE_ELEMENT), (folder) => ['plan', folder, '--preview']],
  ['edit: a key of deck.json', badDeckKey, (folder) => ['edit', folder, '--ops', join(folder, 'ops.json')]],
  ['edit: a key of plan.json', badPlanKey, (folder) => ['edit', folder, '--ops', join(folder, 'ops.json')]],
  ['inspect: a key of deck.json', badDeckKey, (folder) => ['inspect', folder]],
  ['check: a key of plan.json', badPlanKey, (folder) => ['check', folder]],
  ['check: the plan of another deck', badDeckId, (folder) => ['check', folder]],
  ['voice: a key of plan.json', badPlanKey, (folder) => ['voice', folder, '--driver', 'silence']],
  ['voice: a scene id', badSceneId, (folder) => ['voice', folder, '--driver', 'silence']],
  ['render: a key of deck.json', badDeckKey, (folder) => ['render', folder]],
  ['render: a key of plan.json', badPlanKey, (folder) => ['render', folder]],
  ['render: the plan of another deck', badDeckId, (folder) => ['render', folder]],
  ['render: a scene with no length', badScene((scene) => (scene.duration = 0)), (folder) => ['render', folder]],
  ['render: a slide that is not in the deck', badScene((scene) => (scene.source_unit_id = UNSAFE_TEXT)), (folder) => ['render', folder]],
  ['render: a picture that is missing', badScene((_, { deck }) => deck.units.forEach((unit) => (unit.background.path = `${UNSAFE_TEXT.replaceAll('\\', '')}.png`))), (folder) => ['render', folder]],
  ['render: characters the captions cannot draw', badScene((scene) => (scene.narration.text = UNSAFE_TEXT)), (folder) => ['render', folder]],
];

for (const [name, change, argv] of refusals) {
  test(`${name} is printed safely`, async () => {
    const { io, printed } = captureIo();
    assert.equal(await runCli(argv(await jobFolder(change)), io), 1, printed());
    assertSafe(printed());
  });
}

test('render: the plan id it prints when it goes on is printed safely', async () => {
  const folder = await jobFolder(({ plan }) => void (plan.id = UNSAFE_TEXT));
  const { io, printed } = captureIo();
  // The export stops at once, because there is no such program.
  await runRenderCommand([folder], io, { tools: { ffmpeg: join(scratch, 'no-ffmpeg') } });
  assert.match(printed(), /^Manifest /);
  assertSafe(printed());
});

test('brief: a key of the brief is printed safely', async () => {
  const briefPath = join(scratch, 'brief.json');
  await writeFile(briefPath, JSON.stringify({ schema_version: 1, title: 'T', facts: [], slides: [], [UNSAFE_TEXT]: 1 }));
  const { io, printed } = captureIo();
  assert.equal(await runCli(['brief', briefPath, '--out', join(scratch, 'from-brief')], io), 1);
  assertSafe(printed());
});

test('collect: a word of the command line is printed safely', async () => {
  const { io, printed } = captureIo();
  assert.equal(await runCli(['collect', UNSAFE_TEXT], io), 2);
  assertSafe(printed());
});

test('decompose: a name inside the deck is printed safely', async () => {
  await mkdir(join(scratch, 'decks'));
  const deckPath = join(scratch, 'decks', 'hostile.pptx');
  const entries: StoredZipEntry[] = [];
  await rezipWith(await readFixtureDeck('basic-shapes'), (name, data) => {
    entries.push({ name, data });
    return data;
  });
  await writeFile(deckPath, makeStoredZip([...entries, { name: `../${UNSAFE_TEXT}`, data: 'x' }]));
  const { io, printed } = captureIo();
  assert.equal(await runCli(['decompose', deckPath, '--out', join(scratch, 'out'), '--skip-slide-images'], io), 1, printed());
  assertSafe(printed());
});
