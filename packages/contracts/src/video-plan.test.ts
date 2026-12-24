import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { parseVideoPlan, planNotes } from './video-plan.ts';

const readGolden = (fileName: string) =>
  readFile(new URL(`../fixtures/golden/${fileName}`, import.meta.url), 'utf8').then(JSON.parse);
const roundTrip = (value: unknown) => JSON.parse(JSON.stringify(value));
const minimalPlan = { id: 'p', job_id: 'j', deck_id: 'd', scenes: [], total_duration: 0 };

test('parses the reference golden videoplan.v1.json and writes it back unchanged', async () => {
  const raw = await readGolden('videoplan.v1.json');
  assert.deepStrictEqual(JSON.parse(JSON.stringify(parseVideoPlan(raw))), raw);
});

test("parses the reference's future-version golden and keeps its unknown fields", async () => {
  const raw = await readGolden('videoplan.vFUTURE.json');
  assert.deepStrictEqual(JSON.parse(JSON.stringify(parseVideoPlan(raw))), raw);
});

test('fills the reference defaults', () => {
  const plan = roundTrip(parseVideoPlan(minimalPlan));
  assert.deepStrictEqual(plan.resolution, [1920, 1080]);
  assert.equal(plan.outline, '');
  assert.equal(plan.voice_id, null);
  assert.equal(plan.fact_check, null);
  assert.deepStrictEqual(plan.elements, {});
  assert.equal(plan.schema_version, 1);
  assert.equal(plan.revision, 0);
});

test('keeps unknown keys', () => {
  const scene = {
    id: 's', source_unit_id: 'u', narration: { text: 't' }, duration: 1, extra: 1,
  };
  const raw = { ...minimalPlan, notes: ['n'], scenes: [scene] };
  const written = roundTrip(parseVideoPlan(raw));
  assert.deepStrictEqual(written.notes, ['n']);
  assert.equal(written.scenes[0].extra, 1);
});

test("refuses a bad schema_version with the deck's message", () => {
  assert.throws(
    () => parseVideoPlan({ ...minimalPlan, schema_version: '1' }),
    { message: 'invalid schema_version "1": must be an integer >= 1' },
  );
});

test('planNotes returns [] when the key is absent', () => {
  assert.deepStrictEqual(planNotes(parseVideoPlan(minimalPlan)), []);
});

test('planNotes returns the notes when present', () => {
  assert.deepStrictEqual(planNotes(parseVideoPlan({ ...minimalPlan, notes: ['a', 'b'] })), ['a', 'b']);
});

test('planNotes rejects a value that is not a list of strings', () => {
  assert.throws(() => planNotes(parseVideoPlan({ ...minimalPlan, notes: 'x' })));
});
