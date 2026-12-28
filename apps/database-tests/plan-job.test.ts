// Planning as a background job, with a real database, real worker programs that are killed, and a
// fake model service. No request leaves this computer.
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { after, afterEach, before, beforeEach, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { claimNextJob } from '../../packages/server/src/jobs/claim-job.ts';
import type { JobProgress, JobView } from '../../packages/server/src/jobs/job-types.ts';
import { callRecordOf } from '../../packages/server/src/jobs/model-calls.ts';
import { readJob } from '../../packages/server/src/jobs/read-job.ts';
import { cancelJob, resumeJob } from '../../packages/server/src/jobs/request-job.ts';
import { runNextJob } from '../../packages/server/src/jobs/worker.ts';
import { LOCAL_PRINCIPAL } from '../../packages/server/src/ports.ts';
import { createProject } from '../../packages/server/src/projects/create-project.ts';
import { openProject } from '../../packages/server/src/projects/open-project.ts';
import { prepareVersion } from '../../packages/server/src/projects/prepare-version.ts';
import { saveVersion } from '../../packages/server/src/projects/save-version.ts';
import type { VersionRef } from '../../packages/server/src/projects/version-ref.ts';
import { letLeaseRunOut, viewOf } from '../../packages/server/src/testing/sample-jobs.ts';
import { createSampleProject } from '../../packages/server/src/testing/sample-project.ts';
import type { SampleProject } from '../../packages/server/src/testing/sample-project.ts';
import { createTestDatabase } from '../../packages/server/src/testing/test-database.ts';
import type { TestDatabase } from '../../packages/server/src/testing/test-database.ts';
import { readInputDeck, readReferenceRun } from '../orchestrator/director/testing/reference-runs.ts';
import type { ReferenceRun } from '../orchestrator/director/testing/reference-runs.ts';
import { createAnthropicGateway } from '../orchestrator/gateway/anthropic-gateway.ts';
import type { MessagesRequestBody } from '../orchestrator/gateway/model-gateway.ts';
import type { FakeAnswer } from '../orchestrator/gateway/testing/fake-anthropic.ts';
import { PLAN_JOB, planJobHandler, previewPlanJob, startPlanJob } from '../orchestrator/jobs/plan-job.ts';
import type { PlanToStart } from '../orchestrator/jobs/plan-job.ts';
import { startFakeModelServer } from '../orchestrator/jobs/testing/fake-model-server.ts';
import type { FakeModelServer } from '../orchestrator/jobs/testing/fake-model-server.ts';

const WORKER_PROGRAM = fileURLToPath(new URL('../orchestrator/jobs/testing/plan-worker-process.ts', import.meta.url));
const run = promisify(execFile);
const NEVER = new AbortController().signal;

let testDatabase: TestDatabase;
let sample: SampleProject;
let reference: ReferenceRun;
let model: FakeModelServer;
// Changed by a test to leave a request without an answer, or to answer it otherwise.
let override: (stage: string) => FakeAnswer | null | undefined | Promise<undefined>;
let first: VersionRef;
let approval: PlanToStart;

before(async () => {
  testDatabase = await createTestDatabase({ migrated: true });
  sample = await createSampleProject(testDatabase.database);
  reference = await readReferenceRun('charts', 'standard');
});
after(async () => {
  await sample.remove();
  await testDatabase.drop();
});
beforeEach(async () => {
  override = () => undefined;
  model = await startFakeModelServer(answerLikeTheReference);
  const prepared = prepareVersion({ deckJson: await readInputDeck('charts'), planJson: null, files: [] });
  assert.ok(prepared.status === 'ready');
  const created = await createProject(sample.services, LOCAL_PRINCIPAL, { name: randomUUID(), prepared: prepared.prepared, original: null });
  assert.ok(created.status === 'committed');
  first = created.value;
  const { digest } = await previewPlanJob(prepared.prepared.deckText);
  approval = { projectId: first.projectId, versionNumber: 1, previewDigest: digest, requestId: randomUUID() };
});
afterEach(async () => {
  model.close();
  // A job that a test left would be the next test's oldest one.
  await testDatabase.database.write((sql) => sql.query("UPDATE jobs SET state = 'cancelled', lease_until = NULL, problem = NULL, ended_at = now()"));
});

async function answerLikeTheReference(body: MessagesRequestBody): Promise<FakeAnswer | null> {
  const call = reference.calls.find(({ prompt }) => prompt === body.messages[0].content[0].text);
  assert.ok(call !== undefined, 'the fake was asked something new');
  const overridden = await override(call.stage);
  if (overridden !== undefined) {
    return overridden;
  }
  return { text: call.stage === 'annotate' ? (call.reply_text ?? '') : JSON.stringify(call.reply), usage: { input_tokens: 100, output_tokens: 20 } };
}

async function start(): Promise<JobView> {
  const result = await startPlanJob(sample.services, LOCAL_PRINCIPAL, approval);
  assert.ok(result.status === 'ok', JSON.stringify(result));
  return result.job;
}

async function read(jobId: string): Promise<JobView> {
  const job = await readJob(testDatabase.database, LOCAL_PRINCIPAL, jobId);
  assert.ok(job !== null);
  return job;
}

const handler = () => planJobHandler(sample.services, () => createAnthropicGateway({ apiKey: 'test-key-not-real', fetch, baseURL: model.url }));

async function workHere(): Promise<void> {
  const didWork = await runNextJob({ database: testDatabase.database, handlers: { [PLAN_JOB]: handler() }, stop: NEVER, log: () => {} });
  assert.ok(didWork);
}

const workerArguments = () => [WORKER_PROGRAM, testDatabase.url, join(sample.folder, 'store'), model.url];

async function assertPlanIsSaved(jobId: string): Promise<void> {
  const { state, result, problem } = await read(jobId);
  assert.equal(state, 'succeeded', JSON.stringify(problem));
  const opened = await openProject(sample.services, LOCAL_PRINCIPAL, { projectId: first.projectId });
  assert.ok(opened.status === 'opened' && opened.project.planText !== null);
  assert.equal(opened.project.headVersion, 2);
  assert.equal((result as VersionRef).versionId, opened.project.version.versionId);
  assert.equal(JSON.parse(opened.project.planText).scenes.length, 3);
}

function assertNoPromptWasSentTwice(): void {
  assert.equal(new Set(model.prompts).size, model.prompts.length);
}

test('a plan is written by another program and saved as the next version', async () => {
  const { id, budget } = await start();
  await run(process.execPath, workerArguments());
  await assertPlanIsSaved(id);
  assert.equal(model.prompts.length, reference.calls.length);
  assertNoPromptWasSentTwice();
  const { cost, progress } = await read(id);
  assert.equal(cost.requestsSent, model.prompts.length);
  assert.ok(cost.knownUsd > 0 && cost.knownUsd === cost.atMostUsd && cost.atMostUsd < budget.maxCostUsd);
  assert.deepEqual(progress?.steps.map((step) => step.state), ['done', 'done', 'done', 'done']);
});

test('a worker that is killed when all answers are there costs nothing: another one finishes from them', async () => {
  const { id } = await start();
  await assert.rejects(run(process.execPath, [...workerArguments(), 'die-before-saving']), { signal: 'SIGKILL' });
  assert.equal((await read(id)).state, 'running');
  assert.equal(model.prompts.length, reference.calls.length);
  await letLeaseRunOut(testDatabase.database, id);
  await run(process.execPath, workerArguments());
  await assertPlanIsSaved(id);
  assert.equal(model.prompts.length, reference.calls.length, 'something was sent again');
});

test('a worker that is killed while it waits for an answer: only that request is sent again, and only after a yes', async () => {
  let arrived = (): void => {};
  const outlineArrived = new Promise<void>((resolve) => { arrived = resolve; });
  override = (stage) => {
    if (stage !== 'outline') {
      return undefined;
    }
    arrived();
    return null;
  };
  const { id } = await start();
  const worker = spawn(process.execPath, workerArguments());
  const ended = new Promise((resolve) => { worker.on('exit', resolve); });
  await outlineArrived;
  worker.kill('SIGKILL');
  await ended;
  const sentBefore = model.prompts.length;
  override = () => undefined;

  await letLeaseRunOut(testDatabase.database, id);
  await run(process.execPath, workerArguments());
  assert.equal(model.prompts.length, sentBefore, 'something was sent without a yes');
  const asking = await read(id);
  assert.deepEqual([asking.state, asking.problem?.code, asking.resend.requests], ['needs_input', 'answer_missing', 1]);

  viewOf(await resumeJob(testDatabase.database, LOCAL_PRINCIPAL, id, asking.resend));
  await run(process.execPath, workerArguments());
  await assertPlanIsSaved(id);
  assert.equal(model.prompts.length, reference.calls.length + 1);
  assert.equal(new Set(model.prompts).size, reference.calls.length);
});

test('a job that is done twice after its plan was saved gives the same version', async () => {
  const { id } = await start();
  const job = await claimNextJob(testDatabase.database, [PLAN_JOB], 60_000);
  assert.ok(job !== null);
  await handler()(job, { signal: NEVER, report: () => {}, calls: callRecordOf(testDatabase.database, job) });
  await letLeaseRunOut(testDatabase.database, id);
  await workHere();
  await assertPlanIsSaved(id);
  assertNoPromptWasSentTwice();
});

test('a worker that was told to stop does not save its plan', async () => {
  await start();
  const job = await claimNextJob(testDatabase.database, [PLAN_JOB], 60_000);
  assert.ok(job !== null);
  const stop = new AbortController();
  // The last answer arrives, and at that moment the job is lost.
  const report = (progress: JobProgress): void => {
    if (progress.steps.every(({ state }) => state === 'done')) {
      stop.abort();
    }
  };
  await assert.rejects(handler()(job, { signal: stop.signal, report, calls: callRecordOf(testDatabase.database, job) }), { name: 'AbortError' });
  const opened = await openProject(sample.services, LOCAL_PRINCIPAL, { projectId: first.projectId });
  assert.ok(opened.status === 'opened' && opened.project.headVersion === 1);
});

test('nothing is sent while the deck would also go to LangSmith', async () => {
  const { id } = await start();
  process.env.LANGSMITH_TRACING = 'true';
  try {
    await workHere();
  } finally {
    delete process.env.LANGSMITH_TRACING;
  }
  assert.deepEqual([(await read(id)).problem?.code, model.prompts.length], ['foreign_tracing', 0]);
});

test('a job that failed goes on from the answers it has', async () => {
  override = (stage) => (stage === 'outline' ? { status: 529 } : undefined);
  const { id } = await start();
  await workHere();
  const failed = await read(id);
  assert.deepEqual([failed.state, failed.problem?.code, failed.resend.requests], ['failed', 'provider_error', 1]);
  override = () => undefined;
  viewOf(await resumeJob(testDatabase.database, LOCAL_PRINCIPAL, id, failed.resend));
  await workHere();
  await assertPlanIsSaved(id);
  assert.equal(model.prompts.length, reference.calls.length + 1);
});

test('one approval starts one job, also when it is sent again after the plan is there', async () => {
  const { id } = await start();
  assert.equal((await start()).id, id);
  await workHere();
  assert.equal((await start()).id, id);
  await assertPlanIsSaved(id);
  assertNoPromptWasSentTwice();
});

test('a price that was not shown starts nothing', async () => {
  approval.previewDigest = '0'.repeat(64);
  const result = await startPlanJob(sample.services, LOCAL_PRINCIPAL, approval);
  assert.ok(result.status === 'refused' && result.refusal.code === 'price_changed');
});

test('nothing is paid for a version that is no longer the newest', async () => {
  const { id } = await start();
  const deckJson = { ...(await readInputDeck('charts')), title: 'Changed' };
  const next = prepareVersion({ deckJson, planJson: null, files: [] });
  assert.ok(next.status === 'ready');
  const saved = await saveVersion(sample.services, LOCAL_PRINCIPAL, { projectId: first.projectId, expectedVersionId: first.versionId, prepared: next.prepared });
  assert.equal(saved.status, 'committed', JSON.stringify(saved));
  await workHere();
  assert.deepEqual([(await read(id)).problem?.code, model.prompts.length], ['stale_version', 0]);
});

test('a plan that a person has edited is not replaced, and nothing is paid', async () => {
  const deckJson = await readInputDeck('charts');
  const next = prepareVersion({ deckJson, planJson: { ...(reference.video_plan as object), revision: 1 }, files: [] });
  assert.ok(next.status === 'ready');
  const saved = await saveVersion(sample.services, LOCAL_PRINCIPAL, { projectId: first.projectId, expectedVersionId: first.versionId, prepared: next.prepared });
  assert.equal(saved.status, 'committed', JSON.stringify(saved));
  approval.versionNumber = 2;
  const { id } = await start();
  await workHere();
  assert.deepEqual([(await read(id)).problem?.code, model.prompts.length], ['plan_was_edited', 0]);
});

test('a job that is cancelled sends nothing more', async () => {
  const { id } = await start();
  override = async (stage) => {
    if (stage === 'outline') {
      await cancelJob(testDatabase.database, LOCAL_PRINCIPAL, id);
    }
    return undefined;
  };
  await workHere();
  const { state, cost } = await read(id);
  const beforeNarration = reference.calls.filter(({ stage }) => stage !== 'narration').length;
  assert.deepEqual([state, cost.requestsSent, model.prompts.length], ['cancelled', beforeNarration, beforeNarration]);
  assert.equal(cost.knownUsd, cost.atMostUsd);
});
