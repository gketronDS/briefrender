import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseStory } from '../../../packages/contracts/src/story.ts';
import type { StoryChange } from '../../../packages/contracts/src/story.ts';
import { DEFAULT_BRAND } from '../../media-executor/src/brief-deck/brand.ts';
import { makeDeck } from '../../media-executor/src/brief-deck/make-deck.ts';
import { changeStory, storyWarnings } from './change-story.ts';
import { storyToBrief } from './story-to-brief.ts';
import { exampleStory } from './testing/example-story.ts';

function changed(...changes: StoryChange[]) {
  const story = changeStory(exampleStory(), changes);
  assert.equal(parseStory(story).status, 'valid');
  return story;
}

function refusal(...changes: StoryChange[]): string {
  try {
    changeStory(exampleStory(), changes);
  } catch (error) {
    return (error as Error).message;
  }
  return 'it was changed';
}

test('a point can be moved and removed, and keeps its id', () => {
  assert.deepEqual(changed({ kind: 'move_point', point_id: 's2', to: 0 }).points.map((point) => point.id), ['s2', 's1']);
  assert.deepEqual(changed({ kind: 'remove_point', point_id: 's1' }).points.map((point) => point.id), ['s2']);
  // A point is nothing without its last statement.
  assert.deepEqual(changed({ kind: 'remove_statement', statement_id: 's1_1' }).points.map((point) => point.id), ['s2']);
});

test('every change makes a new revision that is not approved', () => {
  const story = changeStory({ ...exampleStory(), approved: true }, [{ kind: 'reword_title', text: 'Bread' }]);
  assert.deepEqual([story.revision, story.approved, story.changed_by_person], [2, false, true]);
});

test('a reworded text is marked as the person\'s own, and the same words are not', () => {
  const reworded = changed({ kind: 'reword_statement', statement_id: 's1_1', text: 'Tell us\n two days before.' });
  assert.equal(reworded.points[0]?.statements[0]?.text, 'Tell us two days before.');
  assert.equal(reworded.points[0]?.statements[0]?.own_words, true);
  const same = changed({ kind: 'reword_statement', statement_id: 's1_1', text: 'A party order needs two days.' });
  assert.equal(same.points[0]?.statements[0]?.own_words, false);
});

test('changes that cannot be made are refused, all of them together', () => {
  assert.match(refusal({ kind: 'remove_point', point_id: 's1' }, { kind: 'remove_point', point_id: 's2' }), /last point/);
  assert.match(refusal({ kind: 'move_point', point_id: 's1', to: 2 }), /no position 2/);
  assert.match(refusal({ kind: 'remove_point', point_id: 's7' }), /no point "s7"/);
  assert.match(refusal({ kind: 'reword_heading', point_id: 's1', text: 'x'.repeat(71) }), /new heading has 71 characters/);
});

test('a number that a person adds is allowed, with a warning', () => {
  assert.deepEqual(storyWarnings(exampleStory()), []);
  const story = changed({ kind: 'reword_statement', statement_id: 's1_1', text: 'Tell us 3 days before.' });
  assert.deepEqual(storyWarnings(story), [{ id: 's1_1', message: 'The number 3 is not in its quotes.' }]);
});

test('the brief cites the source for its words and the person for theirs', () => {
  const brief = storyToBrief(changed({ kind: 'reword_statement', statement_id: 's1_1', text: 'Tell us early.' }));
  assert.deepEqual(brief.slides.map((slide) => slide.heading), ['Bread for your party', 'Order two days ahead', 'Delivery can be free']);
  assert.deepEqual(brief.facts.map((fact) => [fact.id, fact.statement, fact.source.kind]), [
    ['f_s1_1_own', 'Tell us early.', 'statement'],
    ['f_s1_1_1', 'Orders for a party need two days.', 'document'],
    ['f_s2_1_1', 'Delivery is free above 30 euros, but only inside the town.', 'document'],
  ]);
});

test('the brief makes a deck', () => {
  const brief = storyToBrief(exampleStory());
  const made = makeDeck({ brief, briefBytes: Buffer.from(JSON.stringify(brief)), briefFileName: 'brief.json', brand: DEFAULT_BRAND });
  assert.equal(made.status, 'made');
});

test('the brief says who is watching and what they should be able to do', () => {
  const story = exampleStory();
  assert.deepEqual(storyToBrief(story).viewer, story.request);
});
