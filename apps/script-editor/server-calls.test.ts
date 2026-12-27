// How a request that got no usable answer is told apart from one that the server refused.
import assert from 'node:assert/strict';
import { after, test } from 'node:test';

// All that server-calls.ts takes from the browser besides fetch: the token in the page.
Object.assign(globalThis, { document: { querySelector: () => null } });
const { readPlayer } = await import('./page/server-calls.ts');
const realFetch = globalThis.fetch;
after(() => (globalThis.fetch = realFetch));

async function replyTo(answer: () => Promise<Response>) {
  globalThis.fetch = answer;
  const reply = await readPlayer();
  assert.ok(!reply.ok);
  assert.equal(reply.messages.length, 1);
  return reply.reason;
}

test('no answer and an unreadable answer are not refusals of the server', async () => {
  assert.equal(await replyTo(() => Promise.reject(new TypeError('Failed to fetch'))), 'no_answer');
  assert.equal(await replyTo(async () => new Response('<html>', { status: 502 })), 'no_answer');
  const refusal = { ok: false, reason: 'refused', messages: ['The picture has changed.'] };
  assert.equal(await replyTo(async () => Response.json(refusal, { status: 422 })), 'refused');
});
