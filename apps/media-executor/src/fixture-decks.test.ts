import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { test } from 'node:test';
import { parseDeck } from '../../../packages/contracts/src/deck.ts';
import {
  FIXTURE_DECK_NAMES,
  fixtureDeckPath,
  readFixtureDeck,
  readReferenceDeck,
  readReferenceDeckJson,
} from './testing/fixture-decks.ts';

test('every fixture deck has reference JSON that parses with the Deck contract unchanged', async () => {
  for (const name of FIXTURE_DECK_NAMES) {
    assert.ok(existsSync(fixtureDeckPath(name)), `${name}.pptx missing`);
    const raw = await readReferenceDeckJson(name);
    assert.deepEqual(JSON.parse(JSON.stringify(parseDeck(raw))), raw);
  }
});

test('reference JSON describes the committed bytes', async () => {
  for (const name of FIXTURE_DECK_NAMES) {
    const sha = createHash('sha256').update(await readFixtureDeck(name)).digest('hex');
    const deck = await readReferenceDeck(name);
    assert.deepEqual(deck.source, { format: 'pptx', filename: `${name}.pptx`, sha256: sha });
    assert.equal(deck.id, `deck_${sha.slice(0, 16)}`);
    for (const el of Object.values(deck.elements)) if (el.raster) assert.match(el.raster.path ?? '', /^assets\/[0-9a-f]{64}\.(png|jpg|gif|bmp|webp|bin)$/);
  }
});

test('reference JSON covers what step 1 must reproduce', async () => {
  const all = await Promise.all(FIXTURE_DECK_NAMES.map(readReferenceDeck));
  const elements = all.flatMap((d) => Object.values(d.elements));
  const charts = elements.filter((el) => el.kind === 'chart');
  assert.ok(charts.some((el) => (el.native_chart?.categories as string[]).length > 0 && (el.native_chart?.series as unknown[]).length >= 2));
  assert.ok(charts.some((el) => (el.native_chart?.axis_titles as { value: string | null }).value === 'Revenue (€m)'));
  assert.ok(elements.some((el) => el.kind === 'image' && el.raster?.media_type === 'image/webp'));
  assert.ok(elements.some((el) => el.kind === 'table' && el.table?.[0].includes('')));
  assert.ok(all.some((d) => d.units.some((u) => u.speaker_notes === 'Wrap up — merci')));
  assert.ok(elements.some((el) => /[^\x00-\x7f]/.test(el.text ?? '')));
  assert.equal(all[0].units.length, 3); // basic-shapes keeps its hidden slide
});
