import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readBoundedText } from './read-body.ts';

// A stream that never ends, and counts how much of it was asked for.
function endlessBody(chunkBytes: number) {
  const progress = { chunks: 0, cancelled: false };
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      progress.chunks += 1;
      controller.enqueue(new Uint8Array(chunkBytes).fill(0x20));
    },
    cancel() {
      progress.cancelled = true;
    },
  });
  return { stream, progress };
}

test('reads a body up to the limit, joining characters split between chunks', async () => {
  const bytes = new TextEncoder().encode('né');
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(bytes.slice(0, 2));
      controller.enqueue(bytes.slice(2));
      controller.close();
    },
  });
  assert.equal(await readBoundedText(new Response(stream), bytes.length), 'né');
});

test('stops reading and closes the stream as soon as the limit is passed', async () => {
  const { stream, progress } = endlessBody(100);
  await assert.rejects(readBoundedText(new Response(stream), 1_000), { code: 'reply_too_large' });
  assert.ok(progress.chunks <= 13, `${progress.chunks} chunks were read`);
  assert.equal(progress.cancelled, true);
});

test('an empty body is empty text', async () => {
  assert.equal(await readBoundedText(new Response(null, { status: 200 }), 10), '');
});
