import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseBrief } from '../../../../packages/contracts/src/brief.ts';
import type { Brief, BriefSlide } from '../../../../packages/contracts/src/brief.ts';
import { UNSAFE_TEXT } from '../../../../packages/contracts/src/testing/unsafe-characters.ts';
import type { PullRequestEvidence, RepositoryEvidence } from '../../../../packages/contracts/src/repository-evidence.ts';
import { supportedFamilies } from '../../../../packages/render/src/slide/text-fit.ts';
import { DEFAULT_BRAND } from '../../../media-executor/src/brief-deck/brand.ts';
import { makeDeck } from '../../../media-executor/src/brief-deck/make-deck.ts';
import { compareFactsWithRecord } from './compare-facts.ts';
import { draftBrief } from './draft-brief.ts';
import { sampleEvidence, samplePullRequest } from './testing/sample-evidence.ts';

const commit = (digit: string, number: number) => `${digit}${number}`.padEnd(40, '0');

function merged(number: number, changes: Partial<PullRequestEvidence> = {}): PullRequestEvidence {
  return samplePullRequest(number, { head: commit('a', number), merge: commit('b', number), atMerge: ['success'], changes });
}

function open(number: number, changes: Partial<PullRequestEvidence> = {}): PullRequestEvidence {
  return samplePullRequest(number, { head: commit('c', number), changes });
}

function dropped(number: number): PullRequestEvidence {
  return open(number, { state: 'closed_unmerged', closed_at: '2026-12-22T10:00:00Z' });
}

const ELSEWHERE = { base_branch: 'part-1', reached_default_branch: false };

// The draft of a record, after the checks that every draft must pass: the brief is valid, its
// slides can be drawn in every font, and the record agrees with every one of its facts.
function draftOf(evidence: RepositoryEvidence): Brief {
  const draft = draftBrief(evidence);
  assert.ok(draft !== null);
  const reading = parseBrief(JSON.parse(JSON.stringify(draft)));
  assert.deepEqual(reading, { status: 'valid', brief: draft });
  for (const fontFamily of supportedFamilies()) {
    const made = makeDeck({ brief: draft, briefBytes: new Uint8Array(), briefFileName: 'brief.json', brand: { ...DEFAULT_BRAND, fontFamily } });
    assert.equal(made.status, 'made', JSON.stringify(made));
  }
  const compared = compareFactsWithRecord(draft.facts, evidence);
  assert.deepEqual(compared.filter(({ outcome }) => outcome !== 'agrees'), []);
  assert.deepEqual(compared.filter(({ pull_request }) => (pull_request?.title_difference ?? null) !== null), []);
  return draft;
}

function draft(...pullRequests: PullRequestEvidence[]): Brief {
  return draftOf(sampleEvidence(pullRequests));
}

function pointTexts(slides: BriefSlide[], kicker: string): string[] {
  return slides.flatMap((slide) => (slide.kind === 'points' && slide.kicker === kicker ? slide.points.map((point) => point.text) : []));
}

function closingTexts({ slides }: Brief): string[] {
  const last = slides.at(-1);
  return last?.kind === 'closing' ? (last.points ?? []).map((point) => point.text) : [];
}

test('a week: what changed, what is not finished, what the checks said', () => {
  const brief = draft(merged(3, { title: 'feat: retry the call' }), open(5, { title: 'Partial refunds' }));
  assert.equal(brief.subtitle, 'Changes from 21 to 24 December 2026');
  assert.deepEqual(brief.slides, [
    { kind: 'title', kicker: 'Client update', heading: 'What changed in example-repo' },
    { kind: 'points', kicker: 'Merged', heading: 'What changed', points: [{ text: 'Retry the call (#3)', fact_ids: ['f_pr_3'] }] },
    { kind: 'points', kicker: 'In progress', heading: 'Not merged yet', points: [{ text: 'Partial refunds (#5)', fact_ids: ['f_pr_5'] }] },
    {
      kind: 'points',
      kicker: 'Checks',
      heading: 'What the automatic checks said',
      points: [{ text: '1 change passed the checks on the merged code', fact_ids: ['f_checks_passed'] }],
    },
    {
      kind: 'closing',
      heading: 'What this update covers',
      points: [{ text: '1 change merged into main', fact_ids: ['f_count_merged'] }, { text: '1 change still in progress', fact_ids: ['f_count_open'] }],
    },
  ]);
  assert.deepEqual(brief.facts.map(({ id, statement }) => [id, statement]), [
    ['f_count_merged', '1 change merged into main.'],
    ['f_count_open', '1 change still open when the record was made.'],
    ['f_checks_passed', '1 change merged into main: the checks passed at the merged commit.'],
    ['f_pr_3', 'Pull request 3, "Retry the call": Merged on 22 December; its 1 check passed at the merged commit.'],
    ['f_pr_5', 'Pull request 5, "Partial refunds": Still in progress; it has not been merged.'],
  ]);
});

test('a merge that is not known to be in the default branch is never counted as merged into it', () => {
  const brief = draft(...[3, 4, 7, 8].map((number) => merged(number, { ...ELSEWHERE, reached_default_branch: number === 4 ? null : false })), dropped(9));
  assert.deepEqual(pointTexts(brief.slides, 'Merged'), []);
  assert.equal(pointTexts(brief.slides, 'Merged elsewhere').length, 3);
  assert.ok(brief.slides.some((slide) => slide.heading === 'Not known to be in main'));
  assert.deepEqual(closingTexts(brief), ['0 changes merged into main', '4 changes merged elsewhere (3 shown here), 1 change closed without merging']);
  assert.deepEqual(brief.facts.slice(0, 3).map((fact) => fact.statement), [
    '0 changes merged into main.',
    '4 changes merged into another branch, and not known to be in main.',
    '1 change closed without being merged.',
  ]);
});

const REVERTED: Partial<PullRequestEvidence> = { revert: { state: 'reverted', commit: 'e'.repeat(40), committed_at: '2026-12-23T10:00:00Z' } };

test('a change that was reverted is shown apart, and never as a change', () => {
  const brief = draft(merged(3, { title: 'Retry the call' }), merged(4, { title: 'New prices', ...REVERTED }));
  assert.deepEqual(pointTexts(brief.slides, 'Merged'), ['Retry the call (#3)']);
  assert.deepEqual(pointTexts(brief.slides, 'Reverted'), ['New prices (#4)']);
  assert.deepEqual(pointTexts(brief.slides, 'Checks'), ['1 change passed the checks on the merged code']);
  assert.deepEqual(closingTexts(brief), ['1 change merged into main, 1 more reverted']);
  const statementOf = (id: string) => brief.facts.find((fact) => fact.id === id)?.statement;
  assert.equal(statementOf('f_count_merged'), '1 change merged into main, not counting the reverted ones.');
  assert.equal(statementOf('f_count_reverted'), '1 change merged into main, then reverted.');
  assert.deepEqual(closingTexts(draft(merged(4, REVERTED))), ['1 change merged into main, then reverted']);
});

test('many reverted changes, with a long branch name, still fit on the last slide', () => {
  const many = Array.from({ length: 200 }, (_, index) => merged(index + 1, index % 2 === 0 ? REVERTED : {}));
  const brief = draftOf({ ...sampleEvidence(many), repository: { ...sampleEvidence([]).repository, default_branch: 'release/2026-long-branch-name' } });
  assert.match(closingTexts(brief)[0] ?? '', /\(9 shown here\), 100 more reverted$/);
  assert.ok(brief.slides.some((slide) => slide.kind === 'points' && slide.heading === 'Merged, then taken back (3 of 100)'));
});

test('the default branch is called by its own name, or described when it is long', () => {
  for (const [name, words] of [['develop', 'develop'], ['b'.repeat(30), 'b'.repeat(30)], ['b'.repeat(31), 'the default branch'], ['W'.repeat(30), 'the default branch']] as const) {
    const repository = { host: 'github.com' as const, owner: 'example-org', name: 'example-repo', default_branch: name };
    const release = merged(4, { base_branch: 'main', reached_default_branch: false, title: 'Release 2.0' });
    const brief = draftOf(sampleEvidence([merged(3, { base_branch: name }), release], { repository }));
    assert.deepEqual(closingTexts(brief), [`1 change merged into ${words}`, '1 change merged elsewhere']);
    assert.ok(brief.slides.some((slide) => slide.heading === `Not known to be in ${words}`));
  }
});

test('nothing in a brief says that customers have a change', () => {
  const brief = draft(merged(3), merged(4, ELSEWHERE), open(5), dropped(6));
  assert.doesNotMatch(JSON.stringify(brief.slides), /deliver|releas|shipped|\blive\b/i);
});

test('a long commit id and a long statement are cut to what a brief holds', () => {
  const head = 'e'.repeat(64);
  const long = { ...ELSEWHERE, base_branch: 'b'.repeat(250), title: 'word '.repeat(60) };
  const brief = draft(samplePullRequest(3, { head, merge: 'f'.repeat(64), changes: long }));
  const fact = brief.facts.find(({ id }) => id === 'f_pr_3');
  assert.ok(fact?.source.kind === 'pull_request' && fact.source.head_sha === 'e'.repeat(40));
  assert.ok(fact.statement.length <= 300);
});

test('every result of the checks has its own point, and the ones with a problem name their changes', () => {
  const head = commit('a', 9);
  const gone = { commit: head, summary: 'unavailable' as const, unavailable_reason: 'commit_not_found' as const, runs: [] };
  const checks = { merge_commit: { ...gone, commit: commit('b', 9) }, head_commit: gone };
  const withChecks = (number: number, atHead: 'success' | 'failure' | 'pending' | 'skipped') =>
    samplePullRequest(number, { head: commit('a', number), merge: commit('b', number), atHead: [atHead] });
  const brief = draft(merged(1), withChecks(2, 'success'), withChecks(3, 'failure'), withChecks(4, 'failure'), withChecks(5, 'failure'), withChecks(6, 'pending'), withChecks(7, 'skipped'), merged(9, { checks }));
  assert.deepEqual(pointTexts(brief.slides, 'Checks'), [
    '1 change passed the checks on the merged code',
    '1 change passed the checks before merging only',
    '3 changes with a check that did not pass (#5, #4 and 1 more)',
    '1 change with a check that has no final result (#6)',
    '1 change with checks that are not known (#9)',
    '1 change that no check gave a verdict on (#7)',
  ]);
  assert.deepEqual(brief.facts.filter(({ id }) => id.startsWith('f_checks_')).map((fact) => fact.statement), [
    '1 change merged into main: the checks passed at the merged commit.',
    '1 change merged into main: the checks passed before the merge, and none settled the merged result.',
    '3 changes merged into main: at least one check did not pass.',
    '1 change merged into main: no check failed, but at least one has no final result.',
    '1 change merged into main: what the checks said is not known.',
    '1 change merged into main: no check gave a verdict.',
  ]);
});

test('what does not fit is counted: people before bots, then the newest', () => {
  const people = Array.from({ length: 8 }, (_, index) => merged(index + 1, { merged_at: `2026-12-22T1${index}:00:00Z`, title: `Change ${index + 1}` }));
  const bots = [9, 10, 11].map((number) => merged(number, { merged_at: '2026-12-23T10:00:00Z', author_login: 'dependabot[bot]', title: `Bump ${number}` }));
  const brief = draft(...people, ...bots, ...[12, 13, 14, 15].map((number) => open(number)));
  const shown = pointTexts(brief.slides, 'Merged');
  assert.deepEqual([shown.length, shown[0], shown[7], shown[8]], [9, 'Change 8 (#8)', 'Change 1 (#1)', 'Bump 11 (#11)']);
  assert.deepEqual(closingTexts(brief), ['11 changes merged into main (9 shown here)', '4 changes still in progress (3 shown here)']);
  assert.equal(brief.slides.filter((slide) => slide.kind === 'points' && slide.heading.startsWith('What changed (')).length, 3);
});

test('the subtitle says what the record covers', () => {
  const subtitleOf = (changes: Partial<RepositoryEvidence>) => draftOf(sampleEvidence([merged(3), open(5)], changes)).subtitle;
  assert.equal(subtitleOf({ selection: { kind: 'newest', count: 2 }, complete: false, incomplete_reason: 'newest_limit' }), 'The 2 most recently updated changes, as of 24 December 2026');
  assert.equal(subtitleOf({ selection: { kind: 'numbers', numbers: [3, 5] } }), '2 selected changes, as of 24 December 2026');
  assert.equal(subtitleOf({ selection: { kind: 'window', since: null, until: null } }), 'Changes of any day');
});

test('a full record of hostile text still gives a brief that can be drawn', () => {
  const texts = [UNSAFE_TEXT, 'W'.repeat(1_000), '日本語', '"quoted" \\ {a} %{b}', `x${UNSAFE_TEXT}`];
  const pullRequests = Array.from({ length: 300 }, (_, index) => {
    const number = 999_999_000 + index;
    const text = texts[index % texts.length] as string;
    const kinds = [merged(number, { title: text }), merged(number, { ...ELSEWHERE, base_branch: text, title: text }), open(number, { title: text }), dropped(number)];
    return kinds[index % kinds.length] as PullRequestEvidence;
  });
  const repository = { host: 'github.com' as const, owner: 'example-org', name: 'W'.repeat(100), default_branch: 'main' };
  const renamed = pullRequests.map((each) => ({ ...each, id: each.id.replace('example-repo', repository.name), url: each.url.replace('example-repo', repository.name) }));
  const brief = draftOf(sampleEvidence(renamed, { repository }));
  assert.ok(brief.slides.length <= 20);
  assert.deepEqual(brief.slides[0], { kind: 'title', kicker: 'Client update', heading: 'What changed' });
});

test('the same record gives the same brief, and an empty one gives none', () => {
  const evidence = sampleEvidence([merged(3), open(5)]);
  assert.deepEqual(draftBrief(evidence), draftBrief(evidence));
  assert.equal(draftBrief(sampleEvidence([])), null);
});
