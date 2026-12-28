// The app with accounts, from outside: a browser with cookies, the pretend sign-in service, and a
// real PostgreSQL.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { cp, mkdtemp, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { startSignedInApp } from '../server/accounts/signed-in-app.ts';
import type { PublicRoute } from '../server/accounts/signed-in-app.ts';
import { startPretendService } from '../server/accounts/pretend-service.ts';
import type { PretendService } from '../server/accounts/pretend-service.ts';
import { connectProvider } from '../server/accounts/sign-in-provider.ts';
import type { AccountReply, AccountView, InviteReply } from '../server/accounts/account-types.ts';
import { runCli } from '../../cli/src/cli.ts';
import { writeMarkerJob } from '../../media-executor/src/testing/marker-job.ts';
import { findFreePort } from '../server/testing/free-port.ts';
import { NO_NETWORK } from '../../script-editor/testing/editor-client.ts';
import type { AccountServices } from '../../../packages/server/src/accounts/account-services.ts';
import { ConnectionLostError, StatementRefusedError } from '../../../packages/server/src/db/database.ts';
import type { Database } from '../../../packages/server/src/db/database.ts';
import { createTestDatabase } from '../../../packages/server/src/testing/test-database.ts';
import type { TestDatabase } from '../../../packages/server/src/testing/test-database.ts';

const PORT = await findFreePort();
const ORIGIN = `http://127.0.0.1:${PORT}`;
let scratch: string;
let videosFolder: string;
let testDatabase: TestDatabase;
let service: PretendService;
let databaseError: Error | null = null;
const terminalLines: string[] = [];

const webhook: PublicRoute = {
  method: 'POST',
  path: '/webhooks/test',
  answer: async (_request, response) => void response.writeHead(204).end(),
};

// What was started, to be ended in the opposite order. Also when the start failed half way: what is
// left running would keep this file from ever ending, and Node may then not show the failure.
const endings: (() => unknown)[] = [];

before(async () => {
  scratch = await mkdtemp(join(tmpdir(), 'briefrender-accounts-'));
  videosFolder = join(scratch, 'videos');
  endings.push(() => rm(scratch, { recursive: true }));
  testDatabase = await createTestDatabase({ migrated: true });
  endings.push(() => testDatabase.drop());
  const real = testDatabase.database;
  const database: Database = {
    write: (work) => (databaseError === null ? real.write(work) : Promise.reject(databaseError)),
    readSnapshot: (work) => (databaseError === null ? real.readSnapshot(work) : Promise.reject(databaseError)),
    close: () => real.close(),
  };
  const services: AccountServices = { database, clock: { now: () => new Date() }, ids: { newId: randomUUID } };
  service = await startPretendService({ port: 0, mayReturnTo: `${ORIGIN}/sign-in/done` });
  endings.push(() => service.close());
  const write = (line: string) => terminalLines.push(line) > 0;
  const started = await startSignedInApp({
    publicAddress: new URL(ORIGIN), port: PORT, services, provider: connectProvider(service.settings), publicRoutes: [webhook],
    videosFolder, runCommand: runCli, links: { fetch: NO_NETWORK }, story: { env: {}, fetch: NO_NETWORK }, voice: { elevenLabsApiKey: undefined, fetch: NO_NETWORK },
    terminal: { stdout: { write }, stderr: { write } }, hasSay: false,
  });
  assert.ok(started.status === 'listening', JSON.stringify(started));
  endings.push(() => started.server.close('SIGTERM'));
});
after(async () => {
  for (const end of endings.reverse()) {
    await end();
  }
});

// As much of a browser as signing in needs: it keeps cookies, and shows where it is sent on.
class Browser {
  readonly cookies = new Map<string, string>();
  lastSetCookies: string[] = [];

  async ask(path: string, options: { method?: string; headers?: Record<string, string>; body?: string } = {}): Promise<Response> {
    const url = new URL(path, ORIGIN);
    const cookie = [...this.cookies].map(([name, value]) => `${name}=${value}`).join('; ');
    const isOwn = url.origin === ORIGIN;
    const response = await fetch(url, { redirect: 'manual', ...options, headers: { ...(isOwn && cookie !== '' ? { cookie } : {}), ...options.headers } });
    if (isOwn) {
      this.lastSetCookies = response.headers.getSetCookie();
      for (const line of this.lastSetCookies) {
        const [, name = '', value = ''] = /^([^=]+)=([^;]*)/.exec(line) ?? [];
        if (line.includes('Max-Age=0')) this.cookies.delete(name);
        else this.cookies.set(name, value);
      }
    }
    return response;
  }

  post(path: string, body: unknown = {}, headers: Record<string, string> = {}): Promise<Response> {
    return this.ask(path, { method: 'POST', headers: { origin: ORIGIN, 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
  }

  // To the pretend service and through its form. Gives the address it sends the browser back to.
  async answerAs(email: string, startAt = '/sign-in/start'): Promise<string> {
    const toService = (await this.ask(startAt)).headers.get('location') ?? '';
    const question = new URL(toService).searchParams;
    const form = new URLSearchParams({ email, name: 'Ada', state: question.get('state') ?? '', code_challenge: question.get('code_challenge') ?? '', redirect_uri: question.get('redirect_uri') ?? '' });
    const back = await fetch(new URL('/authorize', toService), { method: 'POST', body: form, redirect: 'manual' });
    return back.headers.get('location') ?? assert.fail('the service sent the browser nowhere');
  }

  async signIn(email: string, startAt?: string): Promise<Response> {
    return this.ask(await this.answerAs(email, startAt));
  }

  async view(): Promise<AccountView> {
    const reply = (await (await this.ask('/api/account')).json()) as AccountReply;
    return reply.ok ? reply.view : assert.fail(reply.messages.join(' '));
  }
}

let personCount = 0;
async function signedIn(): Promise<{ browser: Browser; email: string }> {
  personCount += 1;
  const browser = new Browser();
  const email = `person${personCount}@example.com`;
  assert.equal((await browser.signIn(email)).headers.get('location'), '/');
  return { browser, email };
}

async function addVideo(workspaceId: string, name: string): Promise<void> {
  const job = join(scratch, `job-${randomUUID()}`);
  await writeMarkerJob(job);
  await cp(job, join(videosFolder, workspaceId, name), { recursive: true });
}

async function invite(browser: Browser, email: string, role = 'member'): Promise<string> {
  const { workspace } = await browser.view();
  const reply = (await (await browser.post('/api/account/invite', { workspaceId: workspace.id, email, role })).json()) as InviteReply;
  assert.ok(reply.ok && reply.link !== null, JSON.stringify(reply));
  assert.ok(reply.link.startsWith(`${ORIGIN}/join#`));
  return reply.link.split('#')[1] ?? '';
}

// ── Without a session ────────────────────────────────────────────────────────

test('without a session every page leads to signing in, and nothing else is answered', async () => {
  const nobody = new Browser();
  for (const path of ['/', '/new', '/account', '/projects/abc/', '/projects/abc/story']) {
    const response = await nobody.ask(path);
    assert.deepEqual([response.status, response.headers.get('location')], [303, `/sign-in?to=${encodeURIComponent(path)}`], path);
  }
  for (const path of ['/api/projects', '/api/new-video', '/api/account', '/projects/abc/api/script']) {
    const response = await nobody.ask(path);
    assert.equal(response.status, 401, path);
    assert.match(await response.text(), /You are signed out/);
  }
  for (const path of ['/api/new-video', '/api/account/company', '/api/sign-out', '/projects/abc/api/save']) {
    assert.equal((await nobody.post(path)).status, 401, path);
  }
  nobody.cookies.set('briefrender-session', 'made-up');
  assert.equal((await nobody.ask('/api/projects')).status, 401);
  assert.equal((await nobody.ask('/app/app.css')).status, 200);
  assert.match(await (await nobody.ask('/sign-in')).text(), /Sign in to Briefrender/);
});

test('an address outside the check is answered without a session, with only its own method', async () => {
  assert.equal((await fetch(`${ORIGIN}/webhooks/test`, { method: 'POST' })).status, 204);
  assert.equal((await fetch(`${ORIGIN}/webhooks/test`, { redirect: 'manual' })).status, 303);
});

// ── Signing in and out ───────────────────────────────────────────────────────

test('signing in gives a cookie that no script and no other site can use', async () => {
  const browser = new Browser();
  const back = await browser.signIn('cookie@example.com');
  assert.equal(back.status, 303);
  const line = browser.lastSetCookies.find((one) => one.startsWith('briefrender-session=')) ?? '';
  assert.match(line, /; Path=\/; Max-Age=2592000; HttpOnly; SameSite=Lax$/);
  assert.deepEqual([...browser.cookies.keys()], ['briefrender-session']);
  const page = await (await browser.ask('/')).text();
  assert.ok(page.includes('<a class="note" href="/account">Personal · Account</a>'));
  for (const path of ['/new', '/projects/none/']) {
    assert.ok((await (await browser.ask(path)).text()).includes('href="/account"'), path);
  }
});

test('after signing in the person is on the page they wanted, and never on another site', async () => {
  for (const [wanted, reached] of [['/new', '/new'], ['/join', '/join'], ['/projects/1f2e/story', '/projects/1f2e/story'], ['//evil.example', '/'], ['https://evil.example', '/'], ['/\\evil.example', '/'], ['/projects/../..//evil.example', '/'], ['/new\nx', '/'], ['/new\n', '/']]) {
    const back = await new Browser().signIn('return@example.com', `/sign-in/start?to=${encodeURIComponent(wanted ?? '')}`);
    assert.equal(back.headers.get('location'), reached, wanted);
  }
});

test('an answer of the service counts only in the browser that asked, once, and unchanged', async () => {
  const asking = new Browser();
  const answer = await asking.answerAs('victim@example.com');
  const isOut = async (browser: Browser, response: Response) => {
    assert.ok(response.status >= 400, String(response.status));
    assert.ok(!browser.cookies.has('briefrender-session'));
  };
  // Someone gives another person their own answer, to sign them in as someone else.
  const other = new Browser();
  await isOut(other, await other.ask(answer));
  await other.answerAs('other@example.com');
  await isOut(other, await other.ask(answer));

  const changed = new Browser();
  const changedAnswer = new URL(await changed.answerAs('changed@example.com'));
  changedAnswer.searchParams.set('code', 'made-up');
  await isOut(changed, await changed.ask(changedAnswer.href));

  const kept = new Map(asking.cookies);
  assert.equal((await asking.ask(answer)).status, 303);
  const again = new Browser();
  kept.forEach((value, name) => again.cookies.set(name, value));
  await isOut(again, await again.ask(answer));
});

test('an address that nobody confirmed does not get in', async () => {
  const browser = new Browser();
  const response = await browser.signIn('unconfirmed@example.com');
  assert.equal(response.status, 403);
  assert.match(await response.text(), /not confirmed yet/);
  assert.ok(!browser.cookies.has('briefrender-session'));
});

test('signing out ends the session itself, not only the cookie', async () => {
  const { browser, email } = await signedIn();
  const second = new Browser();
  await second.signIn(email);
  const kept = new Map(browser.cookies);
  assert.equal((await browser.post('/api/sign-out')).status, 200);
  assert.equal(browser.cookies.size, 0);
  const thief = new Browser();
  kept.forEach((value, name) => thief.cookies.set(name, value));
  assert.equal((await thief.ask('/api/account')).status, 401);
  assert.equal((await second.ask('/api/account')).status, 200);
  const third = new Browser();
  await third.signIn(email);
  await third.post('/api/sign-out-everywhere');
  assert.equal((await second.ask('/api/account')).status, 401);
});

test('signing in as someone else ends the session of before', async () => {
  const { browser } = await signedIn();
  const before = new Map(browser.cookies);
  await browser.signIn('someone.else@example.com');
  const old = new Browser();
  before.forEach((value, name) => old.cookies.set(name, value));
  assert.equal((await old.ask('/api/account')).status, 401);
  assert.equal((await browser.view()).you.email, 'someone.else@example.com');
});

// ── What another site can do ─────────────────────────────────────────────────

test('a change must come from a page of this app, and be JSON', async () => {
  const { browser } = await signedIn();
  for (const origin of ['https://evil.example', 'null', `https://127.0.0.1:${PORT}`]) {
    assert.equal((await browser.post('/api/account/company', { name: 'X' }, { origin })).status, 403, origin);
  }
  assert.equal((await browser.ask('/api/account/company', { method: 'POST', body: '{"name":"X"}' })).status, 403);
  assert.equal((await browser.post('/api/account/company', { name: 'X' }, { 'content-type': 'text/plain' })).status, 415);
  assert.equal((await browser.post('/api/account/company', { name: 'X', extra: 1 })).status, 422);
  assert.equal((await browser.post('/api/account/switch', { workspaceId: "' OR 1=1" })).status, 422);
  assert.equal((await browser.view()).workspaces.length, 1);
});

test('only the public address is answered', async () => {
  const status = await new Promise<number | undefined>((resolve, reject) => {
    httpRequest({ host: '127.0.0.1', port: PORT, path: '/sign-in', headers: { host: 'evil.example' } }, (response) => {
      response.resume();
      resolve(response.statusCode);
    }).on('error', reject).end();
  });
  assert.equal(status, 403);
});

// ── One workspace and another ────────────────────────────────────────────────

test("nobody sees or reaches another workspace's videos", async () => {
  const [one, other] = [await signedIn(), await signedIn()];
  const [oneId, otherId] = [(await one.browser.view()).workspace.id, (await other.browser.view()).workspace.id];
  await addVideo(oneId, 'Secret plan');
  await addVideo(otherId, 'Lunch');
  const list = async (browser: Browser) => ((await (await browser.ask('/api/projects')).json()) as { projects: { id: string; title: string }[] }).projects;
  const [secret] = await list(one.browser);
  assert.equal(secret?.title, 'Secret plan');
  assert.deepEqual((await list(other.browser)).map(({ title }) => title), ['Lunch']);

  const page = await (await one.browser.ask(`/projects/${secret.id}/`)).text();
  const token = /name="script-token" content="([^"]+)"/.exec(page)?.[1] ?? assert.fail('no token');
  const newPageToken = /name="script-token" content="([^"]+)"/.exec(await (await one.browser.ask('/new')).text())?.[1] ?? assert.fail('no token');

  // The same answer as for a video that does not exist.
  for (const rest of ['/', '/story', '/api/script', '/api/player']) {
    const [real, madeUp] = await Promise.all([secret.id, '0'.repeat(32)].map(async (id) => {
      const response = await other.browser.ask(`/projects/${id}${rest}`);
      return [response.status, await response.text()];
    }));
    assert.equal(real?.[0], 404, rest);
    assert.deepEqual(real, madeUp, rest);
  }
  assert.equal((await other.browser.post(`/projects/${secret.id}/api/save`, {}, { 'x-script-token': token })).status, 404);
  assert.equal((await other.browser.post('/api/new-video/link', { link: 'https://example.com' }, { 'x-script-token': newPageToken })).status, 403);
});

test('videos with the same name in two workspaces stay two videos', async () => {
  const [one, other] = [await signedIn(), await signedIn()];
  await addVideo((await one.browser.view()).workspace.id, 'Weekly');
  await addVideo((await other.browser.view()).workspace.id, 'Weekly');
  const tokens = await Promise.all([one, other].map(async ({ browser }) => {
    const { projects } = (await (await browser.ask('/api/projects')).json()) as { projects: { id: string }[] };
    const id = projects[0]?.id ?? '';
    return { id, token: /name="script-token" content="([^"]+)"/.exec(await (await browser.ask(`/projects/${id}/`)).text())?.[1] ?? '' };
  }));
  assert.equal(tokens[0]?.id, tokens[1]?.id);
  assert.notEqual(tokens[0]?.token, tokens[1]?.token);
  assert.equal((await other.browser.post(`/projects/${tokens[0]?.id}/api/save`, {}, { 'x-script-token': tokens[0]?.token ?? '' })).status, 403);
});

test('a colleague joins by the link, works on the same videos, and is out as soon as removed', async () => {
  const [owner, colleague, stranger] = [await signedIn(), await signedIn(), await signedIn()];
  assert.equal((await owner.browser.post('/api/account/company', { name: 'Acme <b>' })).status, 200);
  const company = (await owner.browser.view()).workspace;
  assert.ok((await (await owner.browser.ask('/')).text()).includes('Acme &lt;b&gt; · Account'));
  await addVideo(company.id, 'Launch');

  const secret = await invite(owner.browser, colleague.email);
  assert.equal((await stranger.browser.post('/api/account/join', { secret })).status, 422);
  assert.equal((await colleague.browser.post('/api/account/join', { secret })).status, 200);
  assert.match(await (await colleague.browser.ask('/api/projects')).text(), /Launch/);
  assert.equal((await colleague.browser.post('/api/account/invite', { workspaceId: company.id, email: 'x@example.com', role: 'member' })).status, 422);

  const { you } = await colleague.browser.view();
  assert.equal((await owner.browser.post('/api/account/remove', { workspaceId: company.id, accountId: you.accountId })).status, 200);
  assert.doesNotMatch(await (await colleague.browser.ask('/api/projects')).text(), /Launch/);
  assert.equal((await colleague.browser.view()).workspace.kind, 'personal');
  assert.equal((await colleague.browser.post('/api/account/switch', { workspaceId: company.id })).status, 422);
  assert.ok((await readdir(videosFolder)).includes(company.id));
});

test('a page left open in another tab changes nothing in the workspace this browser moved on to', async () => {
  const [owner, friend] = [await signedIn(), await signedIn()];
  await owner.browser.post('/api/account/company', { name: 'Acme' });
  const shown = (await owner.browser.view()).workspace.id;
  await friend.browser.post('/api/account/join', { secret: await invite(owner.browser, friend.email) });
  const { accountId } = (await friend.browser.view()).you;
  // The other tab.
  await owner.browser.post('/api/account/company', { name: 'Beta' });
  await friend.browser.post('/api/account/join', { secret: await invite(owner.browser, friend.email) });
  const asked: [string, object][] = [
    ['invite', { email: 'x@example.com', role: 'admin' }], ['member', { accountId, role: 'owner', managesBilling: true }],
    ['remove', { accountId }], ['take-back', { invitationId: randomUUID() }],
  ];
  for (const [name, body] of asked) {
    const response = await owner.browser.post(`/api/account/${name}`, { workspaceId: shown, ...body });
    assert.equal(response.status, 422, name);
    assert.match(await response.text(), /moved to another workspace/, name);
  }
  const { members, invitations } = await owner.browser.view();
  assert.deepEqual([members.find((one) => one.accountId === accountId)?.role, invitations.length], ['member', 0]);
});

// ── When something is down ───────────────────────────────────────────────────

test('without the database nobody gets in, and it says so', async () => {
  const { browser } = await signedIn();
  databaseError = new ConnectionLostError('The database cannot be reached (test).', false);
  try {
    const page = await browser.ask('/');
    assert.equal(page.status, 503);
    assert.match(await page.text(), /cannot reach its data/);
    assert.equal((await browser.ask('/api/projects')).status, 503);
    assert.equal((await browser.post('/api/account/company', { name: 'X' })).status, 503);
  } finally {
    databaseError = null;
  }
  assert.equal((await browser.ask('/')).status, 200);
});

test('a database that is too busy says try again, and a mistake of ours shows a page and no details', async () => {
  const { browser } = await signedIn();
  try {
    databaseError = new StatementRefusedError('55P03', null, null);
    assert.deepEqual([(await browser.ask('/')).status, (await browser.ask('/api/projects')).status], [503, 503]);
    databaseError = new StatementRefusedError('42703', null, 7);
    const page = await browser.ask('/');
    assert.equal(page.status, 500);
    assert.match(page.headers.get('content-type') ?? '', /text\/html/);
    const text = await page.text();
    assert.match(text, /Something went wrong on our side/);
    assert.doesNotMatch(text, /42703/);
    assert.equal((await browser.ask('/api/projects')).status, 500);
  } finally {
    databaseError = null;
  }
});

test('a workspace folder that cannot be read is named in the terminal and not to the customer', async () => {
  const { browser } = await signedIn();
  await browser.ask('/');
  const folder = join(videosFolder, (await browser.view()).workspace.id);
  await rename(folder, `${folder}-aside`).catch(() => {});
  await writeFile(folder, 'not a folder');
  const text = await (await browser.ask('/api/projects')).text();
  await rm(folder);
  assert.match(text, /cannot be read at the moment/);
  assert.ok(!text.includes(scratch));
  assert.ok(terminalLines.join('').includes(folder));
});

test('monitoring may ask for the head of a page', async () => {
  const response = await fetch(`${ORIGIN}/sign-in`, { method: 'HEAD' });
  assert.deepEqual([response.status, await response.text()], [200, '']);
});

test('the terminal hears of failures and never of a secret', () => {
  const all = terminalLines.join('');
  assert.match(all, /Someone could not sign in/);
  assert.doesNotMatch(all, new RegExp(service.settings.clientSecret));
  assert.doesNotMatch(all, /@example\.com|code=/);
});
