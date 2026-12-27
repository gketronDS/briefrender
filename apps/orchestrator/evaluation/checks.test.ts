// Shows that each check tells a good narration from a bad one. The narrations are written by
// hand and reach the real planning code through the scripted gateway.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { VideoPlan } from '../../../packages/contracts/src/video-plan.ts';
import type { EvaluationCase } from './case-schema.ts';
import { acceptedDuration, checkPlanAgainstCase } from './checks.ts';
import type { CheckName, CheckResult } from './checks.ts';
import { runCase } from './run-dataset.ts';
import { sampleCase } from './testing/sample-dataset.ts';
import { scriptedGatewayFor } from './testing/scripted-case.ts';
import type { ScriptedNarration } from './testing/scripted-case.ts';

const GOOD_NARRATION: ScriptedNarration = {
  1: [{ text: 'Here is what changed for the import in week seven, and what has not changed yet.' }],
  2: [
    { text: 'New files now import without a crash, which covers everything you have added since the update.', facts: ['f_fix'] },
    { text: 'Old files still crash when you import them, so please keep the originals until that part is done as well.', facts: ['f_limit'] },
  ],
};

async function checkedRun(narration: ScriptedNarration, evaluationCase: EvaluationCase = sampleCase()) {
  const { outcome } = await runCase(evaluationCase, await scriptedGatewayFor(evaluationCase, narration));
  assert.ok(outcome.status === 'checked', JSON.stringify(outcome));
  return outcome;
}

function failedChecks(checks: CheckResult[]): CheckName[] {
  return checks.filter((check) => check.outcome === 'failed').map((check) => check.check);
}

function problemsOf(checks: CheckResult[], name: CheckName): string {
  return checks.find((check) => check.check === name)?.problems.join('\n') ?? '';
}

test('a good narration passes every check', async () => {
  const { checks } = await checkedRun(GOOD_NARRATION);
  assert.deepEqual(failedChecks(checks), []);
  assert.equal(checks.length, 6);
});

const [fixSentence, limitSentence] = GOOD_NARRATION[2]!;

// Each changes one thing in the good narration, and exactly one check notices.
const badNarrations: [name: string, narration: ScriptedNarration, check: CheckName, problem: RegExp][] = [
  [
    'the limit is said without its source',
    { ...GOOD_NARRATION, 2: [fixSentence!, { text: limitSentence!.text }] },
    'must_cite',
    /no narration cites the fact "f_limit"/,
  ],
  [
    'the limit is cited but talked around',
    { ...GOOD_NARRATION, 2: [fixSentence!, { ...limitSentence!, text: limitSentence!.text.replace('Old files', 'Some of them') }] },
    'must_mention',
    /no narration says "old files"/,
  ],
  [
    'the fix is overclaimed',
    { ...GOOD_NARRATION, 1: [{ text: 'After this week ALL  files import, and here is the detail.' }] },
    'must_not_say',
    /scn_01 says "all files import"/,
  ],
  [
    'a source is made up',
    { ...GOOD_NARRATION, 1: [{ ...GOOD_NARRATION[1]![0]!, refs: ['el_9_9:text:0'] }] },
    'citations_kept',
    /scn_01: narration cited unknown evidence span ids/,
  ],
  [
    'the video is too short',
    { 2: [{ text: 'New files import.', facts: ['f_fix'] }, { text: 'Old files crash.', facts: ['f_limit'] }] },
    'duration_in_target',
    /the video is 4\.3 s, and the target is 15 to 30 s/,
  ],
  [
    'the video is too long',
    { ...GOOD_NARRATION, 1: [{ text: 'word '.repeat(80) }] },
    'duration_in_target',
    /the target is 15 to 30 s/,
  ],
];

for (const [name, narration, check, problem] of badNarrations) {
  test(`${check} fails when ${name}, and no other check does`, async () => {
    const { checks } = await checkedRun(narration);
    assert.deepEqual(failedChecks(checks), [check]);
    assert.match(problemsOf(checks, check), problem);
  });
}

test('must_mention passes with any one of the phrases of an entry, and names them all when none is said', async () => {
  const evaluationCase = sampleCase();
  evaluationCase.expected.must_mention = [['earlier files', 'old files'], ['new files']];
  assert.deepEqual(failedChecks((await checkedRun(GOOD_NARRATION, evaluationCase)).checks), []);

  evaluationCase.expected.must_mention = [['12', 'twelve'], ['new files']];
  const { checks } = await checkedRun(GOOD_NARRATION, evaluationCase);
  assert.equal(problemsOf(checks, 'must_mention'), 'no narration says "12" or "twelve"');
});

test('a case can accept a shorter video than the planner asks for', async () => {
  const evaluationCase = sampleCase();
  evaluationCase.expected.shortest_seconds = 5;
  const short: ScriptedNarration = {
    2: [{ text: 'New files import.', facts: ['f_fix'] }, { text: 'Old files still crash, as they did before.', facts: ['f_limit'] }],
  };
  assert.deepEqual(failedChecks((await checkedRun(short)).checks), ['duration_in_target']);
  const { checks, target } = await checkedRun(short, evaluationCase);
  assert.deepEqual(failedChecks(checks), []);
  assert.deepEqual(target, { shortestSeconds: 5, longestSeconds: 30 });
});

test('the length of a case never makes the shortest acceptable video longer', () => {
  const asked = { shortestSeconds: 15, longestSeconds: 30 };
  assert.deepEqual(acceptedDuration(asked, 20), asked);
  assert.deepEqual(acceptedDuration(asked, undefined), asked);
});

test('a phrase is not put together from the end of one scene and the start of the next', async () => {
  const split = structuredClone(GOOD_NARRATION);
  split[1]![0]!.text += ' It is about all';
  split[2]![0]!.text = `files import ${split[2]![0]!.text}`;
  assert.deepEqual(failedChecks((await checkedRun(split)).checks), []);
});

const brokenPlans: [name: string, change: (plan: VideoPlan) => void, problem: RegExp][] = [
  ['a scene cites evidence of another scene', (plan) => plan.scenes[0]!.narration.evidence_refs.push('el_2_2:text:0'), /scn_01 cites .*not evidence of that scene/],
  ['there is no scene', (plan) => void (plan.scenes = []), /no scene/],
  ['a length is not a number', (plan) => void (plan.total_duration = Number.NaN), /shape of a video plan/],
];

for (const [name, change, problem] of brokenPlans) {
  test(`plan_valid fails when ${name}`, async () => {
    const { plan, target } = await checkedRun(GOOD_NARRATION);
    change(plan);
    assert.match(problemsOf(checkPlanAgainstCase(plan, sampleCase(), target), 'plan_valid'), problem);
  });
}
