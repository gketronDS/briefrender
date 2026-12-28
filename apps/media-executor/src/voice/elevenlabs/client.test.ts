// The client against a fake fetch. Nothing here reaches a network.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { FAKE_KEY, fakeElevenLabs, neverAnswers, speechReply, toneMp3 } from '../../testing/fake-elevenlabs.ts';
import type { RecordedRequest } from '../../testing/fake-elevenlabs.ts';
import { assertFfmpegInstalled } from '../../testing/markers.ts';
import { createSpeechClient } from './client.ts';
import type { SpeechResult } from './client.ts';

await assertFfmpegInstalled();
const mp3 = await toneMp3(1);
const REQUEST = { voice: 'voice123', model: 'eleven_multilingual_v2', text: 'Costs "fell".' };

async function send(answer: (request: RecordedRequest) => Response | Promise<Response>, options: { timeoutMs?: number; abandon?: AbortSignal } = {}): Promise<SpeechResult> {
  const service = fakeElevenLabs(answer);
  const result = await createSpeechClient({ apiKey: FAKE_KEY, fetch: service.fetch, timeoutMs: options.timeoutMs })(REQUEST, options.abandon);
  // Never a second try, whatever happened.
  assert.equal(service.requests.length, 1);
  assert.ok(!JSON.stringify(result).includes(FAKE_KEY));
  return result;
}

const json = (value: unknown): Response => new Response(JSON.stringify(value));

test('one request goes to the fixed address, with the key in its header only', async () => {
  const service = fakeElevenLabs((request) => json(speechReply(request.text, mp3, 1)));
  const result = await createSpeechClient({ apiKey: FAKE_KEY, fetch: service.fetch })(REQUEST);
  assert.ok(result.status === 'received');
  assert.deepStrictEqual(result.audio, mp3);
  assert.equal(result.timing?.characters.join(''), REQUEST.text);
  const [request] = service.requests;
  assert.equal(request?.url, 'https://api.elevenlabs.io/v1/text-to-speech/voice123/with-timestamps?output_format=mp3_44100_128');
  assert.deepStrictEqual(request?.init.headers, { 'xi-api-key': FAKE_KEY, 'content-type': 'application/json' });
  assert.deepStrictEqual([request?.init.method, request?.init.redirect], ['POST', 'manual']);
  assert.deepStrictEqual(JSON.parse(String(request?.init.body)), { text: REQUEST.text, model_id: REQUEST.model });
});

test('a refusal is not billed as far as is known; a server error may be', async () => {
  const cases: [status: number, mayBeBilled: boolean, reason: RegExp][] = [
    [401, false, /HTTP 401 \(the key was not accepted/],
    [429, false, /HTTP 429 \(too many requests/],
    [418, false, /HTTP 418$/],
    [408, true, /HTTP 408 \(the service stopped waiting/],
    [500, true, /HTTP 500$/],
    [307, true, /HTTP 307$/],
  ];
  for (const [status, mayBeBilled, reason] of cases) {
    const result = await send(() => new Response(`secret ${FAKE_KEY}`, { status, headers: { location: 'https://example.com/' } }));
    assert.ok(result.status === 'failed');
    assert.equal(result.mayBeBilled, mayBeBilled, String(status));
    assert.match(result.reason, reason);
  }
});

test('a reply that cannot be used may have been billed, and says why', async () => {
  const cases: [answer: () => Response, reason: RegExp][] = [
    [() => new Response('<html>'), /not valid JSON/],
    [() => json([]), /no audio/],
    [() => json({ audio_base64: 5 }), /no audio/],
    [() => json({ audio_base64: '***' }), /could not be read/],
    [() => json({ audio_base64: `${mp3.toString('base64')}!` }), /could not be read/],
    [() => json({ audio_base64: Buffer.from('not sound').toString('base64') }), /could not be read/],
    [() => new Response('x'.repeat(16_000_001)), /too large/],
  ];
  for (const [answer, reason] of cases) {
    const result = await send(answer);
    assert.ok(result.status === 'failed' && result.mayBeBilled, JSON.stringify(result));
    assert.match(result.reason, reason);
  }
});

test('sound without usable times is kept', async () => {
  for (const alignment of [null, undefined, 'x', { characters: [1] }]) {
    const result = await send(() => json({ audio_base64: mp3.toString('base64'), alignment }));
    assert.ok(result.status === 'received' && result.timing === null, JSON.stringify(alignment));
  }
});

test('a timeout, a broken connection and an interruption may all have been billed', async () => {
  const late = await send(neverAnswers, { timeoutMs: 20 });
  assert.deepStrictEqual(late, { status: 'failed', mayBeBilled: true, reason: 'no reply arrived within 0.02 seconds', reportedCharacterCost: null });
  const broken = await send(() => Promise.reject(new TypeError(`bad header ${FAKE_KEY}`)));
  assert.deepStrictEqual(broken, { status: 'failed', mayBeBilled: true, reason: 'the connection failed or broke off', reportedCharacterCost: null });
  const halfway = await send(() => new Response(new ReadableStream({
    start(controller) {
      controller.enqueue(new Uint8Array([123]));
      controller.error(new Error('reset'));
    },
  })));
  assert.ok(halfway.status === 'failed' && halfway.reason.includes('broke off'));
  const abandon = new AbortController();
  setTimeout(() => abandon.abort(), 20);
  const interrupted = await send(neverAnswers, { abandon: abandon.signal });
  assert.ok(interrupted.status === 'failed' && interrupted.mayBeBilled && interrupted.reason.includes('interrupted'));
});

// Node's own fetch, on this machine only: the fake above cannot show that a redirect is not followed.
test('a redirect is not followed, so the key goes nowhere else', async () => {
  const paths: string[] = [];
  const server = createServer((request, response) => {
    paths.push(request.url ?? '');
    response.writeHead(307, { location: '/elsewhere' }).end();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const { port } = server.address() as AddressInfo;
    const localFetch: typeof fetch = (_, init) => fetch(`http://127.0.0.1:${port}/first`, init);
    const result = await createSpeechClient({ apiKey: FAKE_KEY, fetch: localFetch })(REQUEST);
    assert.deepStrictEqual(result, { status: 'failed', mayBeBilled: true, reason: 'ElevenLabs answered HTTP 307', reportedCharacterCost: null });
    assert.deepStrictEqual(paths, ['/first']);
  } finally {
    server.close();
  }
});

const withCost = (value: string, body: string, status = 200): Response => new Response(body, { status, headers: { 'character-cost': value } });
const GOOD_BODY = JSON.stringify(speechReply(REQUEST.text, mp3, 1));

test('what the service says a request cost is passed on, whatever became of the request', async () => {
  for (const [text, cost] of [['12', 12], ['0', 0], ['6.5', 6.5], ['999999999.999999', 999_999_999.999999]] as const) {
    const result = await send(() => withCost(text, GOOD_BODY));
    assert.deepEqual([result.status, result.reportedCharacterCost], ['received', cost], text);
  }
  assert.equal((await send(() => withCost('12', '<html>'))).reportedCharacterCost, 12);
  assert.equal((await send(() => withCost('12', '', 500))).reportedCharacterCost, 12);
  // The connection breaks off after the headers.
  const broken = new ReadableStream({ pull: (controller) => controller.error(new Error('gone')) });
  const cutOff = await send(() => new Response(broken, { headers: { 'character-cost': '12' } }));
  assert.deepEqual([cutOff.status, cutOff.reportedCharacterCost], ['failed', 12]);
});

test('a cost header that is missing or odd changes nothing else', async () => {
  const plain = await send(() => new Response(GOOD_BODY));
  assert.deepEqual([plain.status, plain.reportedCharacterCost], ['received', null]);
  for (const odd of ['', '-1', '+1', '1e3', '0x10', 'NaN', 'Infinity', '1,5', '12, 13', '1 2', '.5', '5.', '1234567890', '1.1234567', 'secret words', '9'.repeat(100_000)]) {
    assert.deepEqual(await send(() => withCost(odd, GOOD_BODY)), plain, odd.slice(0, 20));
  }
});
