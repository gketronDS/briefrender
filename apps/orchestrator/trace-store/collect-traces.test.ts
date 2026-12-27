// Files that Langfuse or the storage fails at, over several rounds.
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { collectOnce } from './collect-traces.ts';
import { openCollectorState } from './collector-state.ts';
import { createFolderStore } from './folder-store.ts';
import { traceFileBytes } from './testing/trace-files.ts';
import { TraceStoreError, newTraceFileName } from './trace-store.ts';
import type { TraceStore } from './trace-store.ts';

const scratch = await mkdtemp(join(tmpdir(), 'briefrender-collect-traces-test-'));
after(() => rm(scratch, { recursive: true, force: true }));

const SETTINGS = { baseUrl: 'http://localhost:3000', publicKey: 'public-not-real', secretKey: 'secret-not-real', includeContent: false };

// Each saved file is a day later than the one before it and holds its own number as its time, by
// which the Langfuse stand-in knows it. `failing` answers HTTP 500 for those numbers.
async function setUp() {
  const folder = await mkdtemp(join(scratch, 'case-'));
  const langfuse = { failing: new Set<number>(), isDown: false, busyStatus: 500, asked: [] as number[] };
  // Files that Langfuse records without an answer, and whether it is silent about everything.
  const silence = { about: new Set<number>(), isTotal: false };
  // Files that the storage lists but does not hand over, each with its error.
  const unreadable = new Map<string, TraceStoreError>();
  const names: string[] = [];

  async function save(): Promise<number> {
    const number = names.length + 1;
    const name = newTraceFileName(new Date(number * 86_400_000));
    names.push(name);
    await writeFile(join(folder, name), traceFileBytes(String(number)));
    return number;
  }
  const answer: typeof fetch = async (_url, init) => {
    if (init?.method !== 'POST') {
      // The question whether the server is there at all.
      if (silence.isTotal) throw new Error('no answer');
      return new Response('{}');
    }
    const number = Number(/"startTimeUnixNano":"(\d+)"/.exec(String(init?.body))?.[1]);
    langfuse.asked.push(number);
    if (silence.isTotal || silence.about.has(number)) throw new Error('the connection broke');
    const fails = langfuse.isDown || langfuse.failing.has(number);
    return new Response('{}', { status: fails ? langfuse.busyStatus : 200 });
  };
  // Every round opens the list again, as a collector that is started once an hour does.
  async function round() {
    langfuse.asked = [];
    const state = openCollectorState(join(scratch, 'state'), folder, SETTINGS.baseUrl);
    const folderStore = createFolderStore(folder);
    const get: TraceStore['get'] = async (name, maxBytes) => {
      const error = unreadable.get(name);
      if (error !== undefined) throw error;
      return folderStore.get(name, maxBytes);
    };
    const store = { ...folderStore, get };
    const stop = new AbortController().signal;
    return state.whileLocked(() => collectOnce({ store, state, settings: SETTINGS, fetch: answer, stop }));
  }
  return { folder, names, langfuse, silence, unreadable, save, round };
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

test('a file that the storage does not hand over holds up nothing, and is reported once', async () => {
  const { names, langfuse, unreadable, save, round } = await setUp();
  for (let count = 0; count < 3; count += 1) await save();
  const name = names[0]!;
  unreadable.set(name, new TraceStoreError('unavailable', 'The storage says no.'));

  const first = await round();
  assert.deepEqual([first.loadedCount, first.problem], [0, { cause: 'storage-unavailable', message: `The trace file ${name} could not be read. The storage says no.` }]);
  const second = await round();
  assert.deepEqual([second.loadedCount, second.problem?.cause, langfuse.asked], [2, 'storage-unavailable', [2, 3]]);

  const reports: string[] = [];
  for (let count = 0; count < 6; count += 1) {
    await save();
    const result = await round();
    assert.equal(result.loadedCount, 1);
    reports.push(...result.setAside);
  }
  assert.deepEqual(reports, [`The trace file ${name} cannot be read, although others can; it is left for last and tried again in every round. The storage says no.`]);

  unreadable.clear();
  assert.equal((await round()).loadedCount, 1);
});

test('a sign-in that expires in the middle of a round is held against no file', async () => {
  const { folder, names, unreadable, save, round } = await setUp();
  await save();
  await save();
  unreadable.set(names[1]!, new TraceStoreError('signed-out', 'Sign in again.'));
  for (const loadedCount of [1, 0, 0, 0]) {
    const result = await round();
    assert.deepEqual([result.loadedCount, result.setAside, result.problem], [loadedCount, [], { cause: 'storage-signed-out', message: 'Sign in again.' }]);
  }
  const state = await openCollectorState(join(scratch, 'state'), folder, SETTINGS.baseUrl).read();
  assert.equal(state.failing.size, 0);
});

test('a file that Langfuse may have recorded without an answer is sent three times at most', async () => {
  const { names, langfuse, silence, save, round } = await setUp();
  silence.about.add(1);
  await save();
  await save();
  const sent: number[] = [];
  const reports: string[] = [];
  for (let count = 0; count < 10; count += 1) {
    const result = await round();
    sent.push(...langfuse.asked);
    reports.push(...result.setAside);
  }
  assert.deepEqual(sent, [1, 2, 1, 1]);
  assert.deepEqual(reports, [
    `Langfuse at http://localhost:3000 was sent ${names[0]} 3 times without an answer and may have recorded it, so it is not sent again; docs/collecting-traces.md says how to load it if it is missing.`,
  ]);
});

test('while Langfuse says nothing at all, files are not sent again and again, and none is set aside', async () => {
  const { langfuse, silence, save, round } = await setUp();
  silence.isTotal = true;
  for (let count = 0; count < 3; count += 1) await save();
  const sent: number[] = [];
  for (let count = 0; count < 10; count += 1) {
    const result = await round();
    sent.push(...langfuse.asked);
    assert.deepEqual([result.setAside, result.problem?.cause], [[], 'langfuse-unavailable']);
  }
  assert.deepEqual(sent, [1]);
  silence.isTotal = false;
  assert.deepEqual([(await round()).loadedCount, langfuse.asked], [3, [2, 3, 1]]);
});
