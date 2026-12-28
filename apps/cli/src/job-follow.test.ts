import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JobView } from '../../../packages/server/src/jobs/job-types.ts';
import { atMostUsd } from './job-lines.ts';
import { followJob } from './job-follow.ts';

const QUEUED: JobView = {
  id: 'j1', kind: 'practice-plan', projectId: 'p1', state: 'queued', progress: null, isStopping: false, isAbandoned: false, result: null, problem: null,
  budget: { maxCostUsd: 0, maxRequests: 0 }, cost: { requestsSent: 0, knownUsd: 0, atMostUsd: 0 }, resend: { attempt: 0, requests: 0, atMostUsd: 0 }, createdAt: '', endedAt: null,
};

test('Ctrl-C ends the watching also while the database gives no answer', { timeout: 5_000 }, async () => {
  const stop = new AbortController();
  setImmediate(() => stop.abort());
  const end = await followJob({ read: () => new Promise(() => {}), say: () => {}, stop: stop.signal });
  assert.deepEqual(end, { how: 'interrupted', last: null });
});

test('the person is told once that a worker is needed, also when one has gone silent', async () => {
  const seen: JobView[] = [QUEUED, QUEUED, { ...QUEUED, state: 'running', isAbandoned: true }, { ...QUEUED, state: 'cancelled' }];
  const lines: string[] = [];
  const end = await followJob({ read: async () => seen.shift() ?? null, say: (line) => lines.push(line), stop: new AbortController().signal, pollMs: 1, patienceMs: 0 });
  assert.equal(end.how, 'ended');
  assert.deepEqual(lines, ['A worker has to be running. To start one, in another terminal: npm run cli -- job work']);
});

test('an amount to approve is never shown lower than it is', () => {
  assert.deepEqual([0.05263, 0.3, 0.1 + 0.2, 0].map(atMostUsd), ['$0.0527', '$0.3000', '$0.3000', '$0.0000']);
});
