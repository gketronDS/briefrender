import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { ConnectionLostError } from '../../../packages/server/src/db/database.ts';
import type { Database } from '../../../packages/server/src/db/database.ts';
import { noticingSilence } from './silent-database.ts';

// A database whose next answer the test gives by hand.
function setUp(t: TestContext) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const answers: { resolve(value: unknown): void; reject(error: Error): void }[] = [];
  const nextAnswer = () => new Promise<never>((resolve, reject) => {
    answers.push({ resolve: (value) => resolve(value as never), reject });
  });
  const silent: Database = { write: nextAnswer, readSnapshot: nextAnswer, close: async () => {} };
  let saidCount = 0;
  const database = noticingSilence(silent, () => { saidCount += 1; }, 5_000);
  const ask = () => database.write(async () => 1);
  return { database, ask, answers, tick: (ms: number) => t.mock.timers.tick(ms), said: () => saidCount };
}

test('silence is told once, after five seconds', async (t) => {
  const { ask, answers, tick, said } = setUp(t);
  const asked = ask();
  tick(4_999);
  assert.equal(said(), 0);
  tick(1);
  assert.equal(said(), 1);
  answers[0]?.resolve(1);
  await asked;
  void ask();
  tick(60_000);
  assert.equal(said(), 1);
});

test('quick answers are never called silence, and a lost connection is not an answer', async (t) => {
  const { ask, answers, tick, said } = setUp(t);
  const answered = ask();
  tick(4_000);
  answers[0]?.resolve(1);
  await answered;
  const lost = ask();
  tick(4_000);
  assert.equal(said(), 0);
  answers[1]?.reject(new ConnectionLostError('lost', false));
  await assert.rejects(lost);
  void ask();
  tick(1_000);
  assert.equal(said(), 1);
});

test('nothing is said after the database is closed', async (t) => {
  const { database, ask, answers, tick, said } = setUp(t);
  const lost = ask();
  answers[0]?.reject(new ConnectionLostError('lost', false));
  await assert.rejects(lost);
  await database.close();
  tick(60_000);
  assert.equal(said(), 0);
});
