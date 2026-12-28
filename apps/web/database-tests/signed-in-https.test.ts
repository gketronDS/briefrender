// The app with accounts as customers reach it: under an https address, with something in front of it
// that passes requests on; and the pretend service after a restart.
import assert from 'node:assert/strict';
import { generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer, request as httpRequest } from 'node:http';
import type { IncomingHttpHeaders, IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { text as readText } from 'node:stream/consumers';
import { after, before, test } from 'node:test';
import { startSignedInApp } from '../server/accounts/signed-in-app.ts';
import { startPretendService } from '../server/accounts/pretend-service.ts';
import type { PretendService } from '../server/accounts/pretend-service.ts';
import { connectProvider, SignInFailed } from '../server/accounts/sign-in-provider.ts';
import type { AccountReply } from '../server/accounts/account-types.ts';
import { startAppWithAccounts } from '../../cli/src/app-accounts.ts';
import { runCli } from '../../cli/src/cli.ts';
import { findFreePort } from '../server/testing/free-port.ts';
import { NO_NETWORK } from '../../script-editor/testing/editor-client.ts';
import { createTestDatabase } from '../../../packages/server/src/testing/test-database.ts';
import type { TestDatabase } from '../../../packages/server/src/testing/test-database.ts';

const PORT = await findFreePort();
const HOST = 'app.example.com';
const tools = {
  runCommand: runCli, links: { fetch: NO_NETWORK }, story: { env: {}, fetch: NO_NETWORK }, voice: { elevenLabsApiKey: undefined, fetch: NO_NETWORK },
  terminal: { stdout: { write: () => true }, stderr: { write: () => true } }, hasSay: false,
};
let scratch: string;
let testDatabase: TestDatabase;
let service: PretendService;

// What was started, to be ended in the opposite order. Also when the start failed half way: what is
// left running would keep this file from ever ending, and Node may then not show the failure.
const endings: (() => unknown)[] = [];

before(async () => {
  scratch = await mkdtemp(join(tmpdir(), 'briefrender-https-'));
  endings.push(() => rm(scratch, { recursive: true }));
  testDatabase = await createTestDatabase({ migrated: true });
  endings.push(() => testDatabase.drop());
  service = await startPretendService({ port: 0, mayReturnTo: `https://${HOST}/sign-in/done` });
  endings.push(() => service.close());
  const services = { database: testDatabase.database, clock: { now: () => new Date() }, ids: { newId: randomUUID } };
  const started = await startSignedInApp({ ...tools, publicAddress: new URL(`https://${HOST}`), port: PORT, services, provider: connectProvider(service.settings), videosFolder: join(scratch, 'videos') });
  assert.ok(started.status === 'listening', JSON.stringify(started));
  endings.push(() => started.server.close('SIGTERM'));
});
after(async () => {
  for (const end of endings.reverse()) {
    await end();
  }
});

interface Reply {
  status: number | undefined;
  headers: IncomingHttpHeaders;
  text: string;
}

// As the program in front passes it on: to this computer, with the Host that people typed.
function passOn(method: string, path: string, headers: Record<string, string> = {}, body = ''): Promise<Reply> {
  return new Promise((resolve, reject) => {
    httpRequest({ host: '127.0.0.1', port: PORT, method, path, headers: { host: HOST, ...headers } }, (response) => {
      let text = '';
      response.setEncoding('utf8').on('data', (chunk: string) => { text += chunk; }).on('end', () => resolve({ status: response.statusCode, headers: response.headers, text }));
    }).on('error', reject).end(body);
  });
}

// Through the form of the pretend service. Gives the address it sends the browser back to.
async function answerFrom(toService: string, email: string): Promise<URL> {
  const question = new URL(toService).searchParams;
  const form = new URLSearchParams({ email, name: 'Ada' });
  for (const name of ['state', 'code_challenge', 'redirect_uri']) {
    form.set(name, question.get(name) ?? '');
  }
  const back = await fetch(new URL('/authorize', toService), { method: 'POST', body: form, redirect: 'manual' });
  return new URL(back.headers.get('location') ?? '');
}

const cookieOf = (lines: string[] | undefined, name: string) => lines?.find((line) => line.startsWith(name)) ?? assert.fail(`no cookie ${name}`);

test('under https the cookies are bound to this host, and only its own pages can change something', async () => {
  const start = await passOn('GET', '/sign-in/start?to=/new');
  assert.match(start.headers['strict-transport-security'] ?? '', /^max-age=/);
  const question = cookieOf(start.headers['set-cookie'], '__Host-briefrender-question=');
  const back = await answerFrom(start.headers.location ?? '', 'ada@example.com');
  assert.equal(back.origin, `https://${HOST}`);
  const done = await passOn('GET', back.pathname + back.search, { cookie: question.split(';', 1)[0] ?? '' });
  assert.deepEqual([done.status, done.headers.location], [303, '/new']);
  const session = cookieOf(done.headers['set-cookie'], '__Host-briefrender-session=');
  assert.match(session, /; Path=\/; Max-Age=\d+; HttpOnly; SameSite=Lax; Secure$/);

  const cookie = session.split(';', 1)[0] ?? '';
  const token = /name="script-token" content="([^"]+)"/.exec((await passOn('GET', '/new', { cookie })).text)?.[1] ?? assert.fail('no token');
  const send = (origin: string) => passOn('POST', '/api/new-video/link', { cookie, origin, 'x-script-token': token, 'content-type': 'application/json' }, '{"link":""}');
  assert.equal((await send(`http://${HOST}`)).status, 403);
  // Past every check, and then no link.
  assert.notEqual((await send(`https://${HOST}`)).status, 403);
  assert.equal((await passOn('GET', '/sign-in', { host: `127.0.0.1:${PORT}` })).status, 403);
});

test('an answer that the service did not sign lets nobody in', async () => {
  // Stands between: it gives the service's answers on under its own name, and signs them itself.
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  let isSignedRight = true;
  let own = '';
  const real = service.settings.issuer;
  async function answer(request: IncomingMessage): Promise<object> {
    if (request.url === '/keys') {
      return { keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'pretend', alg: 'RS256', use: 'sig' }] };
    }
    if (request.url === '/token') {
      const reply = (await (await fetch(`${real}/token`, { method: 'POST', headers: { 'content-type': request.headers['content-type'] ?? '' }, body: await readText(request) })).json()) as { id_token: string };
      const [head = '', claims = ''] = reply.id_token.split('.');
      const content = `${head}.${Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(claims, 'base64url').toString()), iss: own })).toString('base64url')}`;
      const signature = isSignedRight ? sign('sha256', Buffer.from(content), privateKey) : Buffer.alloc(256);
      return { ...reply, id_token: `${content}.${signature.toString('base64url')}` };
    }
    const about = (await (await fetch(`${real}/.well-known/openid-configuration`)).json()) as object;
    return { ...about, issuer: own, jwks_uri: `${own}/keys`, token_endpoint: `${own}/token` };
  }
  const between = createServer((request, response) => {
    answer(request).then((reply) => response.setHeader('content-type', 'application/json').end(JSON.stringify(reply)), () => response.destroy());
  });
  await new Promise<void>((resolve) => { between.listen(0, '127.0.0.1', resolve); });
  own = `http://127.0.0.1:${(between.address() as AddressInfo).port}`;
  const provider = connectProvider({ ...service.settings, issuer: own });
  const signIn = async () => {
    const asked = await provider.ask(`https://${HOST}/sign-in/done`);
    return provider.readAnswer(await answerFrom(asked.address.href, 'b@example.com'), asked);
  };
  try {
    assert.equal((await signIn()).email, 'b@example.com');
    isSignedRight = false;
    await assert.rejects(signIn(), SignInFailed);
  } finally {
    between.close();
    between.closeAllConnections();
  }
});

test('with the pretend service a person is the same one after a restart', async () => {
  const port = await findFreePort();
  const origin = `http://127.0.0.1:${port}`;
  const seen: string[] = [];
  for (let start = 0; start < 2; start += 1) {
    const started = await startAppWithAccounts({ ...tools, way: 'pretend', env: { BRIEFRENDER_DATABASE_URL: testDatabase.url }, port, videosFolder: join(scratch, 'pretend') });
    assert.ok(started.status === 'listening', JSON.stringify(started));
    const asked = await fetch(`${origin}/sign-in/start`, { redirect: 'manual' });
    const back = await answerFrom(asked.headers.get('location') ?? '', 'same@example.com');
    const done = await fetch(back, { redirect: 'manual', headers: { cookie: asked.headers.getSetCookie()[0]?.split(';', 1)[0] ?? '' } });
    const cookie = cookieOf(done.headers.getSetCookie(), 'briefrender-session=').split(';', 1)[0] ?? '';
    const reply = (await (await fetch(`${origin}/api/account`, { headers: { cookie } })).json()) as AccountReply;
    seen.push(reply.ok ? `${reply.view.you.accountId} ${reply.view.workspace.id}` : 'refused');
    await started.server.close('SIGTERM');
  }
  assert.match(seen[0] ?? '', /^[0-9a-f-]{36} /);
  assert.equal(seen[0], seen[1]);
});
