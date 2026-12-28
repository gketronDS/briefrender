import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseStory, readStoryBytes } from './story.ts';
import type { Story } from './story.ts';

function exampleStory(): Story {
  const source = { kind: 'file' as const, path: 'README.md', lines: [3, 4] as [number, number] };
  return {
    schema_version: 1,
    revision: 1,
    source: { id: 'src_0123456789abcdef', title: 'A bakery', material_sha256: 'a'.repeat(64), passages: 3, passages_read: 3 },
    request: { audience: 'client', outcome: 'Order bread for a party' },
    written_by: { kind: 'stand_in' },
    title: 'Bread for your party',
    title_own_words: false,
    points: [
      {
        id: 's1',
        heading: 'Order two days ahead',
        heading_own_words: false,
        statements: [
          { id: 's1_1', text: 'Orders need two days.', quotes: [{ passage_id: 'p1', text: 'Orders need two days.', source }], own_words: false },
        ],
      },
    ],
    left_out: [{ topic: 'Oven settings', reason: 'A client does not need them.' }],
    dropped: [],
    changed_by_person: false,
    approved: false,
  };
}

function reasonFor(change: (story: Story) => void): string {
  const story = exampleStory();
  change(story);
  const reading = parseStory(story);
  assert.equal(reading.status, 'refused');
  return reading.status === 'refused' ? reading.reason : '';
}

test('a story reads back as it was written', () => {
  const reading = readStoryBytes(Buffer.from(JSON.stringify(exampleStory())));
  assert.deepEqual(reading, { status: 'valid', story: exampleStory() });
});

test('a statement without a quote is refused', () => {
  assert.match(reasonFor((story) => (story.points[0]!.statements[0]!.quotes = [])), /points\.0\.statements\.0\.quotes/);
});

test('an id that is used twice is refused, because a change could hit the wrong statement', () => {
  assert.match(reasonFor((story) => story.points.push(structuredClone(story.points[0]!))), /"s1" is used more than once/);
});

test('texts keep to the limits of a slide', () => {
  assert.match(reasonFor((story) => (story.points[0]!.heading = 'x'.repeat(71))), /at most 70 characters/);
  assert.match(reasonFor((story) => (story.points[0]!.statements[0]!.text = 'x'.repeat(91))), /at most 90 characters/);
});

test('an unknown audience is refused with the ones that exist', () => {
  assert.match(reasonFor((story) => ((story.request as { audience: string }).audience = 'investors')), /client, public or executive/);
});

test('bytes that are not JSON are refused', () => {
  assert.deepEqual(readStoryBytes(Buffer.from('{')), {
    status: 'refused',
    reason: 'The story cannot be used: it is not valid JSON text in UTF-8.',
  });
});
