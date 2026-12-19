import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { parseDeck, skippedShapes } from './deck.ts';

const golden = () => readFile(new URL('../fixtures/golden/deck.v1.json', import.meta.url), 'utf8').then(JSON.parse);
const roundTrip = (value: unknown) => JSON.parse(JSON.stringify(value));

test('parses the reference golden deck.v1.json and writes it back unchanged', async () => {
  const raw = await golden();
  const deck = parseDeck(raw);
  assert.equal(deck.units[0].kind, 'slide');
  assert.equal(deck.elements['el-chart-1'].bbox.w, 0.6);
  assert.deepEqual(roundTrip(deck), raw);
});

test('keeps unknown fields at every level', async () => {
  const raw = await golden();
  const extra = { future_field: { nested: [1, 'two'] } };
  Object.assign(raw, extra, { units: raw.units.map((u: object) => ({ ...u, ...extra })) });
  const chart = raw.elements['el-chart-1'];
  Object.assign(chart, extra); Object.assign(chart.bbox, extra); Object.assign(chart.raster, extra); Object.assign(chart.evidence[0], extra);
  assert.deepEqual(roundTrip(parseDeck(raw)), raw);
});

test('fills the reference defaults for a minimal deck', () => {
  const deck = parseDeck({ id: 'd', source: {}, units: [{ id: 'unit_1', index: 1, kind: 'slide' }],
    elements: { e: { id: 'e', kind: 'hologram_chart', bbox: { x: 0, y: 0, w: 1, h: 1 }, content_hash: '0'.repeat(64),
      raster: { sha256: 'a', media_type: 'image/png' }, evidence: [{ id: 'ev', kind: 'axis', text: 't' }] } } });
  // Copied from the reference's model_dump(mode="json") of the same input.
  assert.deepEqual(roundTrip(deck), { schema_version: 1, revision: 0, id: 'd', source: {},
    units: [{ id: 'unit_1', index: 1, kind: 'slide', background: null, element_ids: [], text_context: '', speaker_notes: '' }],
    elements: { e: { id: 'e', kind: 'hologram_chart', bbox: { x: 0, y: 0, w: 1, h: 1 }, z_order: 0, source_ref: {},
      content_hash: '0'.repeat(64), raster: { sha256: 'a', media_type: 'image/png', path: null, url: null },
      text: null, table: null, native_chart: null, analysis: null,
      evidence: [{ id: 'ev', kind: 'axis', text: 't', locator: {} }], featurability: null } } });
});

test('rejects a schema_version that is not an integer of at least 1, and keeps a newer one', () => {
  const base = { id: 'd', source: {}, units: [], elements: {} };
  for (const bad of [0, 1.5, '2']) assert.throws(() => parseDeck({ ...base, schema_version: bad }), /schema_version/);
  assert.equal(parseDeck({ ...base, schema_version: 7 }).schema_version, 7);
});

const minimalDeck = (source: Record<string, unknown>) => parseDeck({ id: 'd', source, units: [], elements: {} });

test('skippedShapes returns [] when the key is absent', () => {
  assert.deepEqual(skippedShapes(minimalDeck({ format: 'pptx' })), []);
});

test('skippedShapes returns the recorded shapes', () => {
  const recorded = [{ slide: 2, shape_index: 3, code: 'unsupported_chart', reason: 'slide 2 shape 3: unsupported chart' }];
  assert.deepEqual(skippedShapes(minimalDeck({ skipped_shapes: recorded })), recorded);
});

test('skippedShapes rejects a malformed record', () => {
  const malformed = [{ slide: 1, shape_index: 'two', code: 'unsupported_content', reason: 'slide 1 shape 2: x' }];
  assert.throws(() => skippedShapes(minimalDeck({ skipped_shapes: malformed })));
});

test('skippedShapes keeps unknown keys in a record, like every other object in the contract', () => {
  const recorded = [{ slide: 1, shape_index: 2, code: 'invalid_xml', reason: 'slide 1 shape 2: x', part: 'ppt/charts/chart1.xml' }];
  assert.deepEqual(skippedShapes(minimalDeck({ skipped_shapes: recorded })), recorded);
});
