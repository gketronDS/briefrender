// Which video is made on what, on a real database and with requests that arrive together.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import type { BillingPrincipal } from '../src/billing/billing-services.ts';
import { lockBillingAccount } from '../src/billing/billing-rows.ts';
import { completeVideo, readFreeVideo, releaseVideo, reserveVideo } from '../src/billing/video-funding.ts';
import type { FundingResult } from '../src/billing/video-funding.ts';
import type { Database } from '../src/db/database.ts';
import { StatementRefusedError } from '../src/db/database.ts';
import { createWorkspace, TEST_POLICY } from '../src/testing/billing-services.ts';
import { waitUntilBlocked } from '../src/testing/saved-rows.ts';
import { createTestDatabase } from '../src/testing/test-database.ts';
import type { TestDatabase } from '../src/testing/test-database.ts';

const NOW = new Date('2027-01-15T12:00:00Z');
const PERIOD_START = new Date('2027-01-01T00:00:00Z');
const PERIOD_END = new Date('2027-02-01T00:00:00Z');

let testDatabase: TestDatabase;
let database: Database;
before(async () => {
  testDatabase = await createTestDatabase({ migrated: true });
  database = testDatabase.database;
});
after(() => testDatabase.drop());

const reserve = (principal: BillingPrincipal, projectId: string, now = NOW, paymentMode: 'test' | 'live' = 'test'): Promise<FundingResult> =>
  database.write((sql) => reserveVideo(sql, { principal, projectId, policy: TEST_POLICY, paymentMode, now }));
const complete = (principal: BillingPrincipal, projectId: string, generation = 1) =>
  database.write((sql) => completeVideo(sql, { workspaceId: principal.workspaceId, projectId, generation, now: NOW }, 'download'));
const release = (principal: BillingPrincipal, projectId: string, generation = 1) =>
  database.write((sql) => releaseVideo(sql, { workspaceId: principal.workspaceId, projectId, generation, now: NOW }));
const summaryOf = (result: FundingResult): string => (result.status === 'funded' ? `${result.funding.source} ${result.funding.generation}` : result.refusal.code);

async function subscribe({ workspaceId }: BillingPrincipal, changes: { status?: string; planKey?: string } = {}): Promise<void> {
  await database.write(async (sql) => {
    await lockBillingAccount(sql, workspaceId, NOW);
    await sql.query("UPDATE billing_accounts SET stripe_customer_id = $2, stripe_mode = 'test' WHERE workspace_id = $1", [workspaceId, `cus_${workspaceId}`]);
    await sql.query('DELETE FROM subscriptions WHERE workspace_id = $1', [workspaceId]);
    await sql.query('INSERT INTO subscriptions VALUES ($1, $2, $3, $4, $5, $6, NULL, NULL)', [
      workspaceId, `sub_${randomUUID()}`, changes.status ?? 'active', changes.planKey ?? 'individual', PERIOD_START, PERIOD_END,
    ]);
  });
}

test('one free video: asking again counts nothing, a second video is refused, corrections stay free', async () => {
  const person = await createWorkspace(database);
  const video = randomUUID();
  assert.equal(summaryOf(await reserve(person, video)), 'free 1');
  assert.equal(summaryOf(await reserve(person, video)), 'free 1');
  assert.equal(summaryOf(await reserve(person, randomUUID())), 'free_video_in_progress');
  assert.deepEqual(await complete(person, video), { status: 'completed', isFirst: true });
  assert.deepEqual(await complete(person, video), { status: 'completed', isFirst: false });
  assert.equal(summaryOf(await reserve(person, randomUUID())), 'free_video_used');
  assert.deepEqual(await reserve(person, video), { status: 'funded', funding: { source: 'free', generation: 1, isCompleted: true } });
});

test('another workspace gives the same person no second free video, and another person has their own', async () => {
  const person = await createWorkspace(database);
  await reserve(person, randomUUID());
  const elsewhere = await createWorkspace(database, person.accountId.toUpperCase());
  assert.equal(summaryOf(await reserve(elsewhere, randomUUID())), 'free_video_in_progress');
  assert.equal(summaryOf(await reserve({ ...person, accountId: randomUUID() }, randomUUID())), 'free 1');
});

test('of many starts at the same moment, in several workspaces, one gets the free video', async () => {
  const person = await createWorkspace(database);
  const others = await Promise.all([1, 2, 3].map(() => createWorkspace(database, person.accountId)));
  const results = await Promise.all([person, person, ...others].map((principal) => reserve(principal, randomUUID())));
  assert.deepEqual(results.map(summaryOf).sort(), ['free 1', ...Array<string>(4).fill('free_video_in_progress')]);
});

test('a video that was given up frees its place, and its old work can no longer finish it', async () => {
  const person = await createWorkspace(database);
  const video = randomUUID();
  await reserve(person, video);
  assert.equal(await release(person, video), 'released');
  assert.equal(await release(person, video), 'outdated');
  assert.equal(summaryOf(await reserve(person, video)), 'free 2');
  assert.deepEqual(await complete(person, video, 1), { status: 'given_up' });
  assert.equal(await release(person, video, 1), 'outdated');
  assert.deepEqual(await complete(person, video, 2), { status: 'completed', isFirst: true });
  assert.equal(await release(person, video, 2), 'kept');
  assert.equal(await database.readSnapshot((sql) => readFreeVideo(sql, person.accountId)), 'completed');
});

test('when finishing and giving up meet, the second sees what the first decided', async () => {
  const person = await createWorkspace(database);
  const video = randomUUID();
  await reserve(person, video);
  let second: Promise<unknown> = Promise.resolve();
  await database.write(async (sql) => {
    await completeVideo(sql, { workspaceId: person.workspaceId, projectId: video, generation: 1, now: NOW }, 'share');
    second = release(person, video);
    await waitUntilBlocked(sql);
  });
  assert.equal(await second, 'kept');
});

test('a plan is used before the free video, up to its limit, also when requests arrive together', async () => {
  const person = await createWorkspace(database);
  await subscribe(person);
  const videos = Array.from({ length: 5 }, () => randomUUID());
  const results = await Promise.all(videos.map((video) => reserve(person, video)));
  assert.deepEqual(results.map(summaryOf).sort(), ['plan 1', 'plan 1', ...Array<string>(3).fill('plan_limit_reached')]);
  assert.equal(await database.readSnapshot((sql) => readFreeVideo(sql, person.accountId)), 'available');
});

test('a plan video that was given up frees its place', async () => {
  const person = await createWorkspace(database);
  await subscribe(person);
  const [first, second, third] = [randomUUID(), randomUUID(), randomUUID()];
  await reserve(person, first);
  await reserve(person, second);
  await release(person, first);
  assert.equal(summaryOf(await reserve(person, third)), 'plan 1');
});

test('a free video goes on while a later company bill is unpaid', async () => {
  const person = await createWorkspace(database);
  const video = randomUUID();
  await reserve(person, video);
  await subscribe(person, { status: 'unpaid' });
  assert.equal(summaryOf(await reserve(person, video)), 'free 1');
});

test('what was bought with a test card allows nothing on the live side', async () => {
  const person = await createWorkspace(database);
  await subscribe(person);
  assert.equal(summaryOf(await reserve(person, randomUUID(), NOW, 'live')), 'free 1');
});

test('videos of an earlier period do not count in this one', async () => {
  const person = await createWorkspace(database);
  await subscribe(person);
  await reserve(person, randomUUID(), new Date(PERIOD_START.getTime() - 1));
  assert.equal(summaryOf(await reserve(person, randomUUID())), 'plan 1');
  assert.equal(summaryOf(await reserve(person, randomUUID())), 'plan 1');
  assert.equal(summaryOf(await reserve(person, randomUUID())), 'plan_limit_reached');
});

test('an unpaid company bill never uses up a free video', async () => {
  const person = await createWorkspace(database);
  await subscribe(person);
  const video = randomUUID();
  await reserve(person, video);
  await subscribe(person, { status: 'unpaid' });
  assert.equal(summaryOf(await reserve(person, randomUUID())), 'payment_problem');
  assert.equal(summaryOf(await reserve(person, video)), 'payment_problem');
  assert.equal(await database.readSnapshot((sql) => readFreeVideo(sql, person.accountId)), 'available');
});

test('a video of a plan that ended needs a plan, and does not become the free one', async () => {
  const person = await createWorkspace(database);
  await subscribe(person);
  const video = randomUUID();
  await reserve(person, video);
  await subscribe(person, { status: 'canceled' });
  assert.equal(summaryOf(await reserve(person, video)), 'plan_needed');
});

test('the tables themselves refuse to change a video that has ended, or whose it is', async () => {
  const person = await createWorkspace(database);
  const video = randomUUID();
  await reserve(person, video);
  const change = (assignment: string): Promise<unknown> =>
    database.write((sql) => sql.query(`UPDATE video_funding SET ${assignment} WHERE project_id = $1`, [video]));
  const brokenRule = (constraint: string) => (error: unknown): boolean => error instanceof StatementRefusedError && error.constraint === constraint;
  await assert.rejects(change('account_id = gen_random_uuid()'), brokenRule('funding_keeps_its_origin'));
  await complete(person, video);
  await assert.rejects(change("state = 'released', completed_by = NULL"), brokenRule('funding_ends_once'));
});
