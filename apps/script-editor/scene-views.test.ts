// Small rules of what a scene shows: links, and the words of the fact check.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseDeck } from '../../packages/contracts/src/deck.ts';
import type { SceneCheck } from '../cli/src/check-summary.ts';
import { sceneCheckView } from './scene-check.ts';
import { describeFactSource, webAddress } from './scene-sources.ts';
import { slideTitle } from './script-view.ts';

test('only a plain http or https address becomes a link', () => {
  assert.equal(webAddress('https://example.com/report?q=1'), 'https://example.com/report?q=1');
  assert.equal(webAddress('HTTP://example.com'), 'http://example.com/');
  const refused = [
    'javascript:alert(1)',
    'data:text/html,x',
    'file:///etc/passwd',
    '//example.com',
    'example.com',
    'see https://example.com',
    'https://example.com and more',
    'https:/example.com',
    'https://bank.example@evil.example/',
    'https://exam\u200bple.com',
    'https://example.com/\u202egnp.exe',
    ' https://example.com',
  ];
  for (const text of refused) {
    assert.equal(webAddress(text), null, text);
  }
});

test('a source is shown as text, with its address as a link', () => {
  const lines = describeFactSource({ kind: 'document', name: '<b>Report</b>', locator: 'https://example.com/r' });
  assert.deepEqual(lines, [
    { label: 'Document', text: '<b>Report</b>', href: null },
    { label: 'Where', text: 'https://example.com/r', href: 'https://example.com/r' },
  ]);
});

test('a counted source names its record and its states in words', () => {
  const lines = describeFactSource({ kind: 'delivery_count', repository: 'a/b', collected_at: '2026-12-24T07:12:00Z', states: ['merged_elsewhere', 'dropped'], pull_requests: [3, 5] });
  assert.deepEqual(lines, [
    { label: 'Counted in', text: 'the record of a/b, collected 2026-12-24T07:12:00Z', href: null },
    { label: 'Pull requests', text: '2: merged elsewhere, dropped', href: null },
  ]);
});

const base: SceneCheck = { sceneId: 's', citesEvidence: true, sentencesAudited: 0, unsupportedClaims: 0, questions: [], isCompared: false };
const question = { question: 'What is EMEA?', expected: '120', answered: '', correct: false, span_id: 'x', scene_id: 's' };
const emptyReport = { passed: true, unsupported_claims: [], questions: [] };

test('a scene in which nothing was compared never looks checked', () => {
  // The report itself says `passed`.
  const view = sceneCheckView(base, emptyReport, false);
  assert.deepEqual([view.result, view.headline], ['not_compared', 'Not compared']);
});

test('unsupported sentences and unstated facts are listed', () => {
  const claim = { scene_id: 's', claim: 'Sales tripled last week.', reason: '' };
  const audited = sceneCheckView({ ...base, citesEvidence: false, sentencesAudited: 2, unsupportedClaims: 1, isCompared: true }, { ...emptyReport, unsupported_claims: [claim] }, false);
  assert.deepEqual([audited.result, audited.headline], ['problem', '1 sentence not supported by the evidence']);
  assert.ok(audited.lines.includes('Not supported: "Sales tripled last week."'));
  const asked = sceneCheckView({ ...base, questions: [question], isCompared: true }, emptyReport, false);
  assert.equal(asked.headline, '1 fact not stated');
  assert.match(asked.lines[0] ?? '', /^The sentences were not compared/);
});

test('evidence that is not the deck’s is a problem, whatever the comparison found', () => {
  assert.equal(sceneCheckView({ ...base, isCompared: true }, emptyReport, true).result, 'problem');
});

test('the title of a scene is the heading of its slide, or else the first line of its text', () => {
  const element = (id: string, role: string | undefined, text: string) => ({ id, role, text, kind: 'text', bbox: { x: 0, y: 0, w: 1, h: 1 }, content_hash: '' });
  const texts = [element('kicker', 'kicker', 'Delivered'), element('heading', 'heading', 'What\n changed'), element('body', undefined, 'Other')];
  const deck = parseDeck({ id: 'd', source: {}, units: [], elements: Object.fromEntries(texts.map((one) => [one.id, one])) });
  const titleOf = (elementIds: string[], textContext: string) => slideTitle(deck, { id: 'u', index: 1, kind: 'slide', background: null, speaker_notes: '', element_ids: elementIds, text_context: textContext });
  assert.equal(titleOf(['kicker', 'heading'], 'Delivered\nWhat changed'), 'What changed');
  assert.equal(titleOf(['body', 'gone'], ' \n Our  plan\u202e\nOther'), 'Our plan\\u202e', 'an uploaded deck; unsafe characters are written out');
  assert.equal(titleOf([], ' \n'), null);
  assert.equal(slideTitle(deck, undefined), null);
});
