// How a request that got no usable answer is told apart from one that the server refused.
import assert from 'node:assert/strict';
import { after, test } from 'node:test';

// All that server-calls.ts takes from the browser besides fetch: what the server wrote into the page.
// This page is that of one video in the web app, so every address has to begin with its prefix.
const PREFIX = '/projects/one';
const querySelector = (selector: string) => (selector.includes('script-prefix') ? { content: PREFIX } : null);
Object.assign(globalThis, { document: { querySelector } });
const { readPlayer, readScript, saveScenes, sendTake, useTake } = await import('./page/server-calls.ts');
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

const upload = { id: 'one', content: new Blob(['sound']), type: 'audio/webm', hasPicture: false, sceneId: 'scn_01', wordsSha256: 'words', fingerprint: 'plan' };
const choice = { base_fingerprint: 'plan', scene_id: 'scn_01', take: 1, accept_other_words: false };
const tokenOf = (options?: RequestInit) => new Headers(options?.headers).get('x-script-token');

// An editor whose page holds this token, and that refuses every other. Gives the paths it was asked for.
function startAgain(token: string): string[] {
  const paths: string[] = [];
  globalThis.fetch = async (address, options) => {
    paths.push(String(address));
    if (address === `${PREFIX}/`) {
      return new Response(`<meta name="script-token" content="${token}">`);
    }
    const isAllowed = tokenOf(options) === token;
    return isAllowed ? Response.json({ ok: true }) : Response.json({ ok: false, reason: 'refused', messages: ['Reload the page.'] }, { status: 403 });
  };
  return paths;
}

test('a take is saved and used also after the editor was started again', async () => {
  const saving = startAgain('a'.repeat(64));
  assert.ok((await sendTake(upload)).ok);
  assert.deepEqual(saving, ['/api/take', '/', '/api/take'].map((path) => PREFIX + path));
  const using = startAgain('b'.repeat(64));
  assert.ok((await useTake(choice)).ok);
  assert.deepEqual(using, ['/api/take/use', '/', '/api/take/use'].map((path) => PREFIX + path));
});

test('a refusal for any other reason is not sent again', async () => {
  const paths: string[] = [];
  globalThis.fetch = async (address) => {
    paths.push(String(address));
    return address === `${PREFIX}/` ? new Response('') : Response.json({ ok: false, reason: 'refused', messages: ['The disk is full.'] }, { status: 422 });
  };
  const reply = await sendTake(upload);
  assert.deepEqual(reply, { ok: false, reason: 'refused', messages: ['The disk is full.'] });
  assert.deepEqual(paths, ['/api/take', '/'].map((path) => PREFIX + path));
});

test('every change names the job folder that the page was opened with', async () => {
  const jobs: (string | null)[] = [];
  let jobId = 'first';
  globalThis.fetch = async (address, options) => {
    if (address === `${PREFIX}/api/script`) {
      return Response.json({ ok: true, view: { jobId } });
    }
    jobs.push(new Headers(options?.headers).get('x-script-job'));
    return Response.json({ ok: true });
  };
  await readScript();
  jobId = 'other';
  await readScript();
  await sendTake(upload);
  await useTake(choice);
  await saveScenes({ base_revision: 1, base_fingerprint: 'plan', scenes: [] });
  assert.deepEqual(jobs, ['first', 'first', 'first']);
});

test('a take that gets no answer is given up after a time', async (t) => {
  const timeout = t.mock.method(AbortSignal, 'timeout', () => AbortSignal.abort(new DOMException('late', 'TimeoutError')));
  globalThis.fetch = async (_address, options) => {
    options?.signal?.throwIfAborted();
    return Response.json({ ok: true });
  };
  for (const send of [() => sendTake(upload), () => useTake(choice)]) {
    const reply = await send();
    assert.ok(!reply.ok);
    assert.equal(reply.reason, 'no_answer');
  }
  // Longer than the server may take for a recording: 120 s to receive it, 60 s to convert it, 60 s to
  // measure the WAV, and 10 s to ask a program that failed for its version.
  assert.ok(Number(timeout.mock.calls[0]?.arguments[0]) > 250_000);
  // With a picture it may take 240 s more for that, and three times 30 s to look at the files.
  await sendTake({ ...upload, hasPicture: true });
  assert.ok(Number(timeout.mock.calls.at(-1)?.arguments[0]) > 580_000);
});
