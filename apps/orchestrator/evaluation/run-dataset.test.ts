import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createFreeStandInGateway } from '../director/free-stand-in.ts';
import { GatewayError } from '../gateway/model-gateway.ts';
import type { ModelGateway } from '../gateway/model-gateway.ts';
import { DatasetManifestSchema, EvaluationCaseSchema } from './case-schema.ts';
import type { EvaluationCase } from './case-schema.ts';
import { MACHINERY_CHECKS } from './checks.ts';
import type { Dataset } from './load-dataset.ts';
import { runDataset } from './run-dataset.ts';
import { sampleCase, sampleManifest } from './testing/sample-dataset.ts';

function datasetOf(cases: EvaluationCase[]): Dataset {
  return { manifest: DatasetManifestSchema.parse(sampleManifest(cases.map((item) => item.id))), cases };
}

test('the free stand-in runs a case and passes the checks of the machinery', async () => {
  const [run] = await runDataset(datasetOf([sampleCase()]), createFreeStandInGateway());
  assert.ok(run?.outcome.status === 'checked');
  const machinery = run.outcome.checks.filter(({ check }) => (MACHINERY_CHECKS as readonly string[]).includes(check));
  assert.deepEqual(machinery.map(({ outcome }) => outcome), ['passed', 'passed']);
  assert.deepEqual(run.calls.map((call) => call.stage), ['outline', 'narration', 'narration']);
});

test('a case with code beside a picture runs without the picture, and may ask for the facts of both sides', async () => {
  const item = sampleCase();
  item.brief.facts.push({ id: 'f_code', statement: 'Lines 1 to 2 of the file.', source: { kind: 'file', path: 'src/import.ts', lines: [1, 2] } });
  item.brief.slides.push({
    kind: 'code_beside_picture',
    heading: 'How the import works',
    picture: { path: 'import.png', shows: 'The page lists every imported file', fact_ids: ['f_fix'] },
    code: { text: 'return files.map(read);', fact_ids: ['f_code'] },
  });
  item.expected.must_cite.push('f_code');
  assert.deepEqual(EvaluationCaseSchema.safeParse(item).error?.issues ?? [], []);

  const [run] = await runDataset(datasetOf([item]), createFreeStandInGateway());
  assert.ok(run?.outcome.status === 'checked', JSON.stringify(run?.outcome));
  assert.equal(run.outcome.plan.scenes.length, 3);
});

test('a case whose brief cannot be drawn is kept as could_not_run, and the next one still runs', async () => {
  const undrawable = sampleCase('undrawable');
  undrawable.brief.slides[0]!.heading = '日本';
  const runs = await runDataset(datasetOf([undrawable, sampleCase('fine')]), createFreeStandInGateway());
  assert.deepEqual(runs.map((run) => [run.evaluationCase.id, run.outcome.status]), [['undrawable', 'could_not_run'], ['fine', 'checked']]);
  assert.ok(runs[0]?.outcome.status === 'could_not_run');
  assert.equal(runs[0].outcome.code, 'characters_not_drawable');
});

test('a model that fails is could_not_run with the gateway\'s code, and its billed tokens are kept', async () => {
  const standIn = createFreeStandInGateway();
  const usage = { inputTokens: 1000, outputTokens: 100, cacheReadTokens: 0, cacheWriteTokens: 0 };
  const failing: ModelGateway = {
    name: 'scripted',
    sendText: standIn.sendText,
    async sendJson(request) {
      if (request.stage === 'narration') {
        throw new GatewayError('invalid_reply', 'The reply was not valid JSON.', { usage });
      }
      return standIn.sendJson(request);
    },
  };
  const [run] = await runDataset(datasetOf([sampleCase()]), failing);
  assert.ok(run?.outcome.status === 'could_not_run');
  assert.equal(run.outcome.code, 'invalid_reply');
  assert.match(run.outcome.message, /Narration for scene scn_01 failed/);
  assert.equal(run.calls.filter((call) => call.outcome === 'failed').length, 2);
  assert.ok(run.calls.every((call) => call.outcome === 'ok' || call.costUsd > 0));
});

test('an error nobody expected also stays in the results', async () => {
  const broken: ModelGateway = {
    name: 'scripted',
    sendText: async () => assert.fail('not used'),
    sendJson: async () => {
      throw new TypeError('line one\nline two');
    },
  };
  const [run] = await runDataset(datasetOf([sampleCase()]), broken);
  assert.deepEqual(run?.outcome, { status: 'could_not_run', code: 'unexpected_error', message: 'line one\\u000aline two' });
});
