import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { IncomingHttpHeaders, RequestListener } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Readable } from 'node:stream';
import { test } from 'node:test';
import { gzipSync } from 'node:zlib';
import { IntakeError } from './intake-error.ts';
import { safeFetch, sendToAddress } from './safe-fetch.ts';
import type { FetchSteps } from './safe-fetch.ts';

const PUBLIC = '140.82.121.4';

interface FakeReply {
  status?: number;
  headers?: IncomingHttpHeaders;
  body?: Uint8Array | string;
}

// A small internet: names with their addresses, and links with their replies.
function fakeSteps(names: Record<string, string[]>, replies: Record<string, FakeReply>): FetchSteps & { sent: string[] } {
  const sent: string[] = [];
  return {
    sent,
    async addressesOf(host) {
      const addresses = names[host];
      if (addresses === undefined) throw new Error('ENOTFOUND');
      return addresses;
    },
    async send(url, address) {
      sent.push(`${url.href} at ${address}`);
      const reply = replies[url.href] ?? { status: 404 };
      return { status: reply.status ?? 200, headers: reply.headers ?? {}, body: Readable.from([Buffer.from(reply.body ?? '')]) };
    },
  };
}

async function refusal(link: string, steps: FetchSteps, options: { maxBytes?: number; totalTimeMs?: number; signal?: AbortSignal } = {}): Promise<string> {
  try {
    await safeFetch(new URL(link), { steps, ...options });
  } catch (error) {
    assert.ok(error instanceof IntakeError, String(error));
    return error.code;
  }
  return 'accepted';
}

test('returns the bytes and follows a redirect', async () => {
  const steps = fakeSteps({ 'a.com': [PUBLIC], 'b.com': ['1.1.1.1'] }, {
    'https://a.com/x': { status: 302, headers: { location: 'https://b.com/y' } },
    'https://b.com/y': { body: 'hello', headers: { 'content-type': 'Text/HTML' } },
  });
  const file = await safeFetch(new URL('https://a.com/x'), { steps });
  assert.equal(Buffer.from(file.bytes).toString(), 'hello');
  assert.equal(file.url, 'https://b.com/y');
  assert.equal(file.contentType, 'text/html');
  assert.deepEqual(steps.sent, [`https://a.com/x at ${PUBLIC}`, 'https://b.com/y at 1.1.1.1']);
});

test('sends nothing to a name that leads to a private address, also as one of several', async () => {
  const steps = fakeSteps({ 'evil.com': ['127.0.0.1'], 'mixed.com': [PUBLIC, '10.0.0.1'], 'none.com': [] }, {});
  assert.equal(await refusal('https://evil.com/', steps), 'address_not_public');
  assert.equal(await refusal('https://mixed.com/', steps), 'address_not_public');
  assert.equal(await refusal('https://none.com/', steps), 'address_not_public');
  assert.deepEqual(steps.sent, []);
});

test('checks every redirect again', async () => {
  const targets = ['http://127.0.0.1/', 'http://169.254.169.254/latest/', 'http://inside.com/', '//localhost/', 'http://a.com:8080/', 'https://me:pw@a.com/', 'file:///etc/passwd'];
  for (const location of targets) {
    const steps = fakeSteps({ 'a.com': [PUBLIC], 'inside.com': ['192.168.0.1'] }, { 'https://a.com/': { status: 301, headers: { location } } });
    assert.notEqual(await refusal('https://a.com/', steps), 'accepted', location);
    assert.equal(steps.sent.length, 1, location);
  }
});

test('looks a name up again for each request, so a changed answer is caught', async () => {
  const steps = fakeSteps({}, { 'https://a.com/': { status: 302, headers: { location: '/again' } } });
  const answers = [[PUBLIC], ['127.0.0.1']];
  steps.addressesOf = async () => answers.shift() ?? [];
  assert.equal(await refusal('https://a.com/', steps), 'address_not_public');
});

test('stops after five redirects', async () => {
  const steps = fakeSteps({ 'a.com': [PUBLIC] }, { 'https://a.com/': { status: 302, headers: { location: '/' } } });
  assert.equal(await refusal('https://a.com/', steps), 'too_many_redirects');
  assert.equal(steps.sent.length, 6);
});

test('limits the size after unpacking', async () => {
  const steps = fakeSteps({ 'a.com': [PUBLIC] }, {
    'https://a.com/plain': { body: 'x'.repeat(1_001) },
    'https://a.com/packed': { body: gzipSync('x'.repeat(100_000)), headers: { 'content-encoding': 'gzip' } },
    'https://a.com/fits': { body: gzipSync('x'.repeat(1_000)), headers: { 'content-encoding': 'gzip' } },
    'https://a.com/other': { body: 'x', headers: { 'content-encoding': 'br' } },
  });
  assert.equal(await refusal('https://a.com/plain', steps, { maxBytes: 1_000 }), 'too_large');
  assert.equal(await refusal('https://a.com/packed', steps, { maxBytes: 1_000 }), 'too_large');
  assert.equal(await refusal('https://a.com/fits', steps, { maxBytes: 1_000 }), 'accepted');
  assert.equal(await refusal('https://a.com/other', steps), 'unreadable_reply');
});

test('stops in time when a lookup or a site hangs, and when the user stops it', async () => {
  const hanging = new Promise<never>(() => {});
  const slowLookup: FetchSteps = { addressesOf: () => hanging, send: () => hanging };
  const slowSite: FetchSteps = { addressesOf: async () => [PUBLIC], send: () => hanging };
  const slowBody: FetchSteps = { addressesOf: async () => [PUBLIC], send: async () => ({ status: 200, headers: {}, body: new Readable({ read() {} }) }) };
  // Keeps the test process alive: the time limit's own timer does not.
  const keepAlive = setInterval(() => {}, 1_000);
  try {
    for (const steps of [slowLookup, slowSite, slowBody]) {
      assert.equal(await refusal('https://a.com/', steps, { totalTimeMs: 30 }), 'took_too_long');
      assert.equal(await refusal('https://a.com/', steps, { signal: AbortSignal.timeout(20) }), 'stopped');
    }
  } finally {
    clearInterval(keepAlive);
  }
});

test('says in plain words what the site answered', async () => {
  const steps = fakeSteps({ 'a.com': [PUBLIC] }, {
    'https://a.com/403': { status: 403 }, 'https://a.com/429': { status: 429 }, 'https://a.com/503': { status: 503 },
  });
  assert.equal(await refusal('https://a.com/404', steps), 'not_found');
  assert.equal(await refusal('https://a.com/403', steps), 'refused_by_site');
  assert.equal(await refusal('https://a.com/429', steps), 'refused_by_site');
  assert.equal(await refusal('https://a.com/503', steps), 'site_unavailable');
  assert.equal(await refusal('https://unknown.com/', steps), 'host_not_found');
});

test('connects to the given address and never looks the name up, and sends no cookie or key', async () => {
  const server = createServer((request, response) => response.end(JSON.stringify(request.headers)));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const { port } = server.address() as AddressInfo;
    const reply = await sendToAddress(new URL(`http://no-such-name.example:${port}/`), '127.0.0.1', AbortSignal.timeout(5_000));
    const headers = JSON.parse(Buffer.concat(await reply.body.toArray()).toString()) as Record<string, string>;
    assert.equal(headers.host, `no-such-name.example:${port}`);
    assert.deepEqual(Object.keys(headers).sort(), ['accept', 'accept-encoding', 'connection', 'host', 'user-agent']);
  } finally {
    server.close();
  }
});

// Sends to a server on this computer what safeFetch believes goes to a public address.
async function withServer(answer: RequestListener, check: (steps: FetchSteps) => Promise<void>): Promise<void> {
  const server = createServer(answer);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  const steps: FetchSteps = {
    addressesOf: async () => [PUBLIC],
    send: (url, _address, signal) => sendToAddress(new URL(`http://a.com:${port}${url.pathname}`), '127.0.0.1', signal),
  };
  try {
    await check(steps);
  } finally {
    server.closeAllConnections();
    server.close();
  }
}

test('a real reply that unpacks to far more than the limit ends at once', async () => {
  const bomb = gzipSync(Buffer.alloc(100_000_000));
  await withServer((_request, response) => response.writeHead(200, { 'content-encoding': 'gzip' }).end(bomb), async (steps) => {
    const start = performance.now();
    assert.equal(await refusal('https://a.com/', steps, { maxBytes: 5_000_000 }), 'too_large');
    assert.ok(performance.now() - start < 5_000);
  });
});

test('a real reply that is cut off, broken, endless or an offer of another protocol', async () => {
  const packed = gzipSync('x'.repeat(100_000));
  const answer: RequestListener = (request, response) => {
    if (request.url === '/short') response.writeHead(200, { 'content-encoding': 'gzip' }).end(packed.subarray(0, 50));
    if (request.url === '/broken') response.writeHead(200, { 'content-encoding': 'gzip' }).end('no gzip');
    if (request.url === '/lost') response.writeHead(200, { 'content-length': '1000' }).write('x', () => response.destroy());
    if (request.url === '/lost-packed') response.writeHead(200, { 'content-encoding': 'gzip' }).write(packed.subarray(0, 50), () => response.destroy());
    if (request.url === '/endless') response.writeHead(200, { 'content-encoding': 'gzip' }).write(packed.subarray(0, 50));
    if (request.url === '/upgrade') response.socket?.write('HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: other\r\n\r\n');
  };
  await withServer(answer, async (steps) => {
    for (const path of ['short', 'broken', 'lost', 'lost-packed']) {
      assert.equal(await refusal(`https://a.com/${path}`, steps), 'unreadable_reply', path);
    }
    assert.equal(await refusal('https://a.com/endless', steps, { totalTimeMs: 200 }), 'took_too_long');
    assert.equal(await refusal('https://a.com/upgrade', steps, { totalTimeMs: 5_000 }), 'refused_by_site');
  });
});

test('the part of a redirect after # is dropped', async () => {
  const steps = fakeSteps({ 'a.com': [PUBLIC] }, { 'https://a.com/': { status: 302, headers: { location: '/x#y' } }, 'https://a.com/x': { body: 'x' } });
  assert.equal((await safeFetch(new URL('https://a.com/'), { steps })).url, 'https://a.com/x');
});
