// These tests use in-memory streams only: no real process, pipe or signal.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Writable } from 'node:stream';
import { flushed, ignoreReaderGone, ignoreWriteErrors, writeUnlessReaderGone } from './output-drain.ts';

// A stream whose every write succeeds.
function workingStream(): Writable {
  return new Writable({ write: (_chunk, _encoding, callback) => callback() });
}

// A stream whose every write fails the way a pipe with no reader does.
function brokenPipeStream(): Writable {
  return new Writable({
    write: (_chunk, _encoding, callback) => callback(Object.assign(new Error('write EPIPE'), { code: 'EPIPE' })),
  });
}

// Lets the stream emit anything it has scheduled for later ticks.
async function nextTurns(): Promise<void> {
  for (let turn = 0; turn < 5; turn += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
}

test('flushed resolves once the write callback fires', { timeout: 2_000 }, async () => {
  const stream = workingStream();
  stream.write('Total: $0.0001\n');
  await flushed(stream);
});

test('a write to a pipe with no reader, then flushed, resolves and leaves no unhandled error', { timeout: 2_000 }, async () => {
  const stream = brokenPipeStream();
  ignoreWriteErrors(stream);

  // The cost lines are written before the drain starts; their error is emitted on a later tick.
  stream.write('Total: $0.0001\n');
  await nextTurns();
  await flushed(stream);
  await nextTurns();

  // Reaching this line means no 'error' event went unhandled (node:test fails the test if one does).
  assert.equal(stream.destroyed, true);
});

test('flushed resolves when the only write is the one that fails', { timeout: 2_000 }, async () => {
  const stream = brokenPipeStream();
  ignoreWriteErrors(stream);
  await flushed(stream);
  await nextTurns();
});

test('flushed resolves for a stream that is already destroyed', { timeout: 2_000 }, async () => {
  const stream = workingStream();
  ignoreWriteErrors(stream);
  stream.destroy();
  await nextTurns();
  await flushed(stream);
  await nextTurns();
});

test('writing to a pipe whose reader has gone is no error', { timeout: 2_000 }, async () => {
  const stream = brokenPipeStream();
  assert.equal(await writeUnlessReaderGone(stream, 'a line\n'), null);
  await nextTurns();
  // A second write finds the stream already closed.
  assert.equal(await writeUnlessReaderGone(stream, 'a line\n'), null);
  await nextTurns();
});

test('any other write error is returned', { timeout: 2_000 }, async () => {
  const diskFull = Object.assign(new Error('no space'), { code: 'ENOSPC' });
  const stream = new Writable({ write: (_chunk, _encoding, callback) => callback(diskFull) });
  assert.equal(await writeUnlessReaderGone(stream, 'a line\n'), diskFull);
  await nextTurns();
  assert.equal(await writeUnlessReaderGone(workingStream(), 'a line\n'), null);
});

test('ignoreReaderGone ignores a reader that has gone and nothing else', async () => {
  const stream = brokenPipeStream();
  ignoreReaderGone(stream);
  stream.write('Wrote plan.json\n');
  await nextTurns();
  assert.equal(stream.destroyed, true);

  // Any other error still ends the process, as it does when nobody listens.
  const diskIsFull = Object.assign(new Error('write ENOSPC'), { code: 'ENOSPC' });
  assert.throws(() => stream.emit('error', diskIsFull), diskIsFull);
  // Unless something else handles the stream's errors.
  ignoreWriteErrors(stream);
  assert.equal(stream.emit('error', diskIsFull), true);
});
