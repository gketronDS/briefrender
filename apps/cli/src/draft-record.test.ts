import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { lstat, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import type { PlanTrace } from '../../orchestrator/gateway/langfuse-run.ts';
import { DRAFT_FILE, RENDER_COUNT_FILE, forgetDraft, nextRenderNumber, readDraft, rememberDraft } from './draft-record.ts';

const PLAN_TRACE: PlanTrace = {
  environment: 'stand-in',
  sessionId: '6f1c1f5e-0f0e-4f53-9d0c-0b7a1f6d2c11',
  traceId: '0af7651916cd43dd8448eb211c80319c',
  rootSpanId: 'b7ad6b7169203331',
  prompts: [{ id: 'plan.outline', version: '1.0.0' }],
};
const PLAN = { revision: 0, scenes: [{ id: 'scn_01', narration: { text: 'Secretzorb is here. Two.' } }] };

async function freshFolder(t: TestContext): Promise<string> {
  const folder = await mkdtemp(join(tmpdir(), 'briefrender-draft-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  return folder;
}

async function folderWithDraft(t: TestContext): Promise<string> {
  const folder = await freshFolder(t);
  await rememberDraft(folder, PLAN, PLAN_TRACE);
  return folder;
}

test('a draft is read back as it was remembered, and its file holds no sentence', async (t) => {
  const folder = await folderWithDraft(t);
  const draft = await readDraft(folder);

  assert.ok(draft !== null);
  assert.deepEqual(draft.planTrace, PLAN_TRACE);
  assert.equal(draft.revision, 0);
  assert.equal(draft.scenes[0]?.fingerprints.length, 2);
  assert.ok(Math.abs(Date.now() - draft.draftedAt.getTime()) < 60_000);
  assert.doesNotMatch(await readFile(join(folder, DRAFT_FILE), 'utf8'), /secretzorb|two/i);
  assert.deepEqual(await readdir(folder), [DRAFT_FILE]);
});

const EXPERIMENT_ATTEMPT = {
  experiment_id: PLAN_TRACE.sessionId,
  variant: 'baseline',
  case_id: 'charts',
  case_version: 1,
  case_sha256: 'ab'.repeat(32),
  attempt: 1,
  kind: 'rehearsal',
} as const;

test("the labels of an experiment's run are kept; damaged ones are left out, and the rest can still be read", async (t) => {
  const folder = await freshFolder(t);
  const labelled = { ...PLAN_TRACE, experimentAttempt: EXPERIMENT_ATTEMPT };
  await rememberDraft(folder, PLAN, labelled);
  assert.deepEqual((await readDraft(folder))?.planTrace, labelled);

  const path = join(folder, DRAFT_FILE);
  const content = JSON.parse(await readFile(path, 'utf8'));
  content.experiment_attempt.case_id = 'Secret words';
  await writeFile(path, JSON.stringify(content));
  assert.deepEqual((await readDraft(folder))?.planTrace, PLAN_TRACE);
});

test('a prompt that is not in the list is left out, and the rest can still be read', async (t) => {
  const folder = await freshFolder(t);
  const prompts = [{ id: 'plan.new', version: '1' }, ...PLAN_TRACE.prompts];
  await rememberDraft(folder, PLAN, { ...PLAN_TRACE, prompts });
  assert.deepEqual((await readDraft(folder))?.planTrace, PLAN_TRACE);
});

test('no draft, and a forgotten one, are null', async (t) => {
  const folder = await folderWithDraft(t);
  await forgetDraft(folder);
  assert.equal(await readDraft(folder), null);
  assert.deepEqual(await readdir(folder), []);
  await forgetDraft(folder);
});

// What a hostile file could try to have sent, or to break the command with.
for (const [name, field, value] of [
  ['a trace id with words', 'trace_id', 'Secret words'],
  ['a trace id of zeros', 'trace_id', '0'.repeat(32)],
  ['a span id of another length', 'root_span_id', 'b7ad6b7169203331b7'],
  ['a span id of zeros', 'root_span_id', '0'.repeat(16)],
  ['a session id that is no random UUID', 'session_id', 'Secret'],
  ['another environment', 'environment', 'Secret'],
  ['a prompt id with words', 'prompts', [{ id: 'Secret words', version: '1' }]],
  ['a prompt version with words', 'prompts', [{ id: 'plan.outline', version: '1.0 Secret' }]],
  ['a prompt named twice', 'prompts', Array.from({ length: 2 }, () => ({ id: 'plan.outline', version: '1' }))],
  ['a time that is none', 'drafted_at', 'yesterday'],
  ['a fingerprint with words', 'scenes', [{ id: 'scn_01', fingerprints: ['Secret'] }]],
  ['a revision that is no whole number', 'revision', 0.5],
] as const) {
  test(`a file with ${name} is ignored and left alone`, async (t) => {
    const folder = await folderWithDraft(t);
    const path = join(folder, DRAFT_FILE);
    const content = JSON.stringify({ ...JSON.parse(await readFile(path, 'utf8')), [field]: value });
    await writeFile(path, content);
    assert.equal(await readDraft(folder), null);
    assert.equal(await readFile(path, 'utf8'), content);
  });
}

test('a file that is empty, not JSON, deeply nested, too large, a link, a folder or a pipe is ignored', { timeout: 10_000 }, async (t) => {
  const valid = await readFile(join(await folderWithDraft(t), DRAFT_FILE), 'utf8');
  for (const content of ['', '{', 'null', '['.repeat(200_000), valid + ' '.repeat(2_000_000)]) {
    const folder = await freshFolder(t);
    await writeFile(join(folder, DRAFT_FILE), content);
    assert.equal(await readDraft(folder), null, content.slice(0, 20));
  }

  const elsewhere = await freshFolder(t);
  await writeFile(join(elsewhere, 'target'), valid);
  const linked = await freshFolder(t);
  await symlink(join(elsewhere, 'target'), join(linked, DRAFT_FILE));
  const withFolder = await freshFolder(t);
  await mkdir(join(withFolder, DRAFT_FILE));
  const withPipe = await freshFolder(t);
  execFileSync('mkfifo', [join(withPipe, DRAFT_FILE)]);
  for (const folder of [linked, withFolder, withPipe]) {
    assert.equal(await readDraft(folder), null);
  }
  // Forgetting a folder in the file's place fails without an error; a link is removed, not followed.
  await forgetDraft(withFolder);
  await forgetDraft(linked);
  assert.equal(await readFile(join(elsewhere, 'target'), 'utf8'), valid);
});

test('a link in the place of the file is replaced, not written through', async (t) => {
  const folder = await freshFolder(t);
  const target = join(await freshFolder(t), 'target');
  await symlink(target, join(folder, DRAFT_FILE));
  await rememberDraft(folder, PLAN, PLAN_TRACE);
  assert.ok((await lstat(join(folder, DRAFT_FILE))).isFile());
  await assert.rejects(readFile(target), { code: 'ENOENT' });
});

test('a folder that cannot be written is no error', async (t) => {
  const missing = join(await freshFolder(t), 'missing');
  await rememberDraft(missing, PLAN, PLAN_TRACE);
  await forgetDraft(missing);
  assert.equal(await nextRenderNumber(missing, PLAN_TRACE.traceId), 1);
});

test('the renders of one plan run are numbered, and another run starts at 1 again', async (t) => {
  const folder = await freshFolder(t);
  const path = join(folder, RENDER_COUNT_FILE);
  const otherTraceId = '1af7651916cd43dd8448eb211c80319c';
  assert.equal(await nextRenderNumber(folder, PLAN_TRACE.traceId), 1);
  assert.equal(await nextRenderNumber(folder, PLAN_TRACE.traceId), 2);
  assert.equal(await nextRenderNumber(folder, otherTraceId), 1);
  await writeFile(path, '{"trace_id":"Secret","renders":7}');
  assert.equal(await nextRenderNumber(folder, otherTraceId), 1);
  await writeFile(path, JSON.stringify({ trace_id: otherTraceId, renders: Number.MAX_SAFE_INTEGER }));
  assert.equal(await nextRenderNumber(folder, otherTraceId), 1);
  assert.deepEqual(await readdir(folder), [RENDER_COUNT_FILE]);
});
