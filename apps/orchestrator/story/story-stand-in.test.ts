import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { SourceMaterial } from '../../../packages/contracts/src/source-material.ts';
import { proposeStory } from './propose-story.ts';
import { defaultStorySettings } from './story-limits.ts';
import { createStoryStandInGateway } from './story-stand-in.ts';
import { EXAMPLE_REQUEST, exampleMaterial } from './testing/example-story.ts';

async function standInStory(texts: { section: string[]; text: string }[]) {
  const material: SourceMaterial = {
    ...exampleMaterial(),
    passages: texts.map((passage, index) => ({ ...passage, id: `p${index}`, kind: 'text', source: { kind: 'document', name: 'notes.md' } })),
  };
  return proposeStory(material, EXAMPLE_REQUEST, createStoryStandInGateway(), defaultStorySettings());
}

test('it copies a plain sentence before a question, code or a sentence cut short', async () => {
  const story = await standInStory([{ section: [], text: 'What does this library do for you? run({ fast: true, safe: false }). It turns notes into short videos.' }]);
  assert.equal(story.points[0]?.statements[0]?.text, 'It turns notes into short videos.');
});

test('a heading that the slides cannot draw does not cost a point', async () => {
  const story = await standInStory([
    { section: ['Features', '✨ Core'], text: 'It turns notes into short videos.' },
    { section: ['Set up'], text: 'It runs on your own computer.' },
  ]);
  assert.equal(story.points.length, 2);
  assert.deepEqual(story.dropped, []);
});
