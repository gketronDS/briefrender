import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Passage } from '../../../packages/contracts/src/source-material.ts';
import { checkProposal, slideTextProblem } from './check-proposal.ts';
import type { StoryProposeReply } from './story-prompts.ts';

const PASSAGES: Passage[] = [
  { id: 'p1', kind: 'text', section: [], text: 'Orders need two days.\nWe bake 40 loaves a day.', source: { kind: 'document', name: 'bakery.pdf', locator: 'page 1' } },
  { id: 'p2', kind: 'text', section: [], text: 'Delivery is free above 30 euros.', source: { kind: 'document', name: 'bakery.pdf', locator: 'page 2' }, url: 'https://example.com/#2' },
];

type Statement = StoryProposeReply['points'][number]['statements'][number];

function statement(text: string, quote: string, passageId = 'p1'): Statement {
  return { text, quotes: [{ passage_id: passageId, quote }] };
}

function check(statements: Statement[], heading = 'Order early', title = 'Bread for you') {
  return checkProposal({ title, points: [{ heading, statements }], left_out: [] }, PASSAGES);
}

test('a supported statement keeps the exact words of the source, with their place and link', () => {
  const { points, problems } = check([statement('Delivery costs nothing above 30 euros.', 'Delivery is free above 30 euros.', 'p2')]);
  assert.deepEqual(problems, []);
  assert.deepEqual(points[0]?.statements[0]?.quotes, [
    { passage_id: 'p2', text: 'Delivery is free above 30 euros.', source: PASSAGES[1]!.source, url: 'https://example.com/#2' },
  ]);
});

test('a statement with an invented quote does not get through, and its point goes with it', () => {
  const { points, problems } = check([statement('Bread is always fresh.', 'Our bread is always fresh.')]);
  assert.deepEqual(points, []);
  assert.deepEqual(problems.map((problem) => problem.reason), ['quote_not_found']);
});

test('true words under the wrong passage do not count', () => {
  assert.deepEqual(check([statement('Orders need two days.', 'Orders need two days.', 'p2')]).points, []);
});

test('one false quote beside a true one is enough to refuse the statement', () => {
  const mixed: Statement = { text: 'Orders need two days.', quotes: [{ passage_id: 'p1', quote: 'Orders need two days.' }, { passage_id: 'p1', quote: 'No exceptions.' }] };
  assert.deepEqual(check([mixed]).points, []);
});

test('a statement without any quote does not get through', () => {
  assert.deepEqual(check([{ text: 'Trust us.', quotes: [] }]).points, []);
});

test('numbers must be in the quotes, in a statement, a heading and the title', () => {
  const good = statement('They bake 40 loaves a day.', 'We bake 40 loaves a day.');
  assert.match(check([statement('They bake 400 loaves.', 'We bake 40 loaves a day.')]).problems[0]?.explanation ?? '', /400 is not in its quotes/);
  assert.deepEqual(check([good], '50 loaves a day').points, []);
  const wrongTitle = check([good], 'Order early', '99 loaves');
  assert.equal(wrongTitle.title, null);
  assert.equal(wrongTitle.points.length, 1);
});

test('a text that a slide cannot hold is refused with the reason', () => {
  assert.match(slideTextProblem('statement', 'x'.repeat(91)) ?? '', /91 characters, and at most 90/);
  assert.match(slideTextProblem('heading', 'Hello \u4e2d') ?? '', /cannot draw \(U\+4E2D/);
  assert.match(slideTextProblem('statement', ' ') ?? '', /empty/);
  assert.equal(slideTextProblem('title', 'Bread for you'), null);
});

test('hostile text in a reply is escaped before it is kept', () => {
  const { problems } = check([statement('Bread\u001b[31m\u202e', 'nothing')]);
  assert.doesNotMatch(JSON.stringify(problems), /\u001b|\u202e/);
});
