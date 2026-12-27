// A file that Langfuse answers with an error of its own, over several rounds.
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { collectOnce } from './collect-traces.ts';
import { openCollectorState } from './collector-state.ts';
import { createFolderStore } from './folder-store.ts';
import { traceFileBytes } from './testing/trace-files.ts';
import { newTraceFileName } from './trace-store.ts';

const scratch = await mkdtemp(join(tmpdir(), 'briefrender-collect-traces-test-'));
after(() => rm(scratch, { recursive: true, force: true }));

const SETTINGS = { baseUrl: 'http://localhost:3000', publicKey: 'public-not-real', secretKey: 'secret-not-real', includeContent: false };

// Each saved file is a day later than the one before it and holds its own number as its time, by
// which the Langfuse stand-in knows it. `failing` answers HTTP 500 for those numbers.
async function setUp() {
  const folder = await mkdtemp(join(scratch, 'case-'));
  const langfuse = { failing: new Set<number>(), isDown: false, busyStatus: 500, asked: [] as number[] };
  const names: string[] = [];

  async function save(): Promise<number> {
    const number = names.length + 1;
    const name = newTraceFileName(new Date(number * 86_400_000));
    names.push(name);
    await writeFile(join(folder, name), traceFileBytes(String(number)));
    return number;
  }
  const answer: typeof fetch = async (_url, init) => {
    const number = Number(/"startTimeUnixNano":"(\d+)"/.exec(String(init?.body))?.[1]);
    langfuse.asked.push(number);
    const fails = langfuse.isDown || langfuse.failing.has(number);
    return new Response('{}', { status: fails ? langfuse.busyStatus : 200 });
  };
  // Every round opens the list again, as a collector that is started once an hour does.
  async function round() {
    langfuse.asked = [];
    const state = openCollectorState(join(scratch, 'state'), folder, SETTINGS.baseUrl);
    const store = createFolderStore(folder);
    const stop = new AbortController().signal;
    return state.whileLocked(() => collectOnce({ store, state, settings: SETTINGS, fetch: answer, stop }));
  }
  return { folder, names, langfuse, save, round };
}

test('files that always fail do not hold up the others, and each is reported once', async () => {
  const { names, langfuse, save, round } = await setUp();
  langfuse.failing = new Set([1, 2]);
  for (let count = 0; count < 4; count += 1) await save();

  // One failure may be the server's, so the round stops as before. The next begins with the others.
  const first = await round();
  assert.deepEqual([first.loadedCount, first.problem?.cause, langfuse.asked], [0, 'langfuse-unavailable', [1]]);
  const second = await round();
  assert.deepEqual([second.loadedCount, langfuse.asked], [0, [2]]);
  const third = await round();
  assert.deepEqual([third.loadedCount, langfuse.asked], [2, [3, 4, 1]]);

  const reports: string[] = [];
  for (let count = 0; count < 12; count += 1) {
    const number = await save();
    const result = await round();
    assert.equal(result.loadedCount, 1);
    assert.equal(langfuse.asked[0], number, 'a new file goes first');
    reports.push(...result.setAside);
  }
  const reportOf = (name: string | undefined) =>
    `Langfuse at http://localhost:3000 answers ${name} with an error every time, although it takes other files; it is left for last and tried again in every round.`;
  assert.deepEqual(reports.sort(), [reportOf(names[0]), reportOf(names[1])].sort());

  // Known for what they are, both are tried in every round and stop nothing.
  const quiet = await round();
  assert.deepEqual([quiet.problem, quiet.setAside, langfuse.asked.sort()], [null, [], [1, 2]]);

  // Not forgotten: after an update of Langfuse they are loaded.
  langfuse.failing.clear();
  assert.equal((await round()).loadedCount, 2);
  assert.equal((await round()).loadedCount, 0);
  assert.deepEqual(langfuse.asked, []);
});

test('a server that is down for many rounds makes no file suspicious, and every file is loaded once', async () => {
  const { langfuse, save, round } = await setUp();
  for (let count = 0; count < 5; count += 1) await save();
  langfuse.isDown = true;
  for (let count = 0; count < 12; count += 1) {
    const result = await round();
    assert.deepEqual([result.setAside, result.problem?.cause, langfuse.asked.length], [[], 'langfuse-unavailable', 1]);
  }
  langfuse.isDown = false;
  const result = await round();
  assert.deepEqual([result.loadedCount, result.problem, langfuse.asked.sort()], [5, null, [1, 2, 3, 4, 5]]);
  assert.equal((await round()).loadedCount, 0);
});

test('"too many requests" is never held against a file', async () => {
  const { langfuse, save, round } = await setUp();
  langfuse.failing = new Set([2]);
  langfuse.busyStatus = 429;
  await save();
  await save();
  for (let count = 0; count < 6; count += 1) {
    await save();
    const result = await round();
    assert.deepEqual([result.setAside, result.problem?.cause, langfuse.asked.at(-1)], [[], 'langfuse-unavailable', 2]);
  }
});

test('a file that failed and then left the storage is forgotten', async () => {
  const { folder, names, langfuse, save, round } = await setUp();
  langfuse.failing = new Set([1]);
  await save();
  await save();
  await round();
  await rm(join(folder, names[0]!));
  assert.equal((await round()).loadedCount, 1);
  const state = await openCollectorState(join(scratch, 'state'), folder, SETTINGS.baseUrl).read();
  assert.deepEqual([[...state.handled.keys()], state.failing.size], [[names[1]], 0]);
});
