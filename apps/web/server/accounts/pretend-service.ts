// A pretend sign-in service, to try the app with accounts without having one at a real service. It
// speaks the same standard, so everything in Briefrender works as it will with the real one. But it
// asks for no password: whoever opens it is who they say. So it answers on this computer only, and
// the `app` command uses it only while the app itself is reached at 127.0.0.1.
import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { createServer } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { escapeHtml } from './account-page-files.ts';
import type { ProviderSettings } from './sign-in-provider.ts';

interface PretendPerson {
  subject: string;
  email: string;
  name: string;
  isEmailVerified: boolean;
}

interface WaitingCode {
  person: PretendPerson;
  challenge: string;
  returnAddress: string;
}

export interface PretendService {
  settings: ProviderSettings;
  close(): void;
}

const LONGEST_FORM = 10_000;
const TOKEN_SECONDS = 300;

const base64url = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
const hash = (text: string) => createHash('sha256').update(text).digest('base64url');

async function readForm(request: IncomingMessage): Promise<URLSearchParams> {
  let text = '';
  for await (const chunk of request) {
    text += String(chunk);
    if (text.length > LONGEST_FORM) {
      throw new Error('The form is too long.');
    }
  }
  return new URLSearchParams(text);
}

function pageFor(question: URLSearchParams): string {
  const kept = ['state', 'code_challenge', 'redirect_uri'].map((name) => `<input type="hidden" name="${name}" value="${escapeHtml(question.get(name) ?? '')}">`);
  return `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Pretend sign-in</title>
<style>body { max-width: 26rem; margin: 4rem auto; padding: 0 1rem; font: 16px/1.5 sans-serif; } label, button { display: block; margin-top: 1rem; } input[type=email], input[type=text] { width: 100%; padding: .6rem; font: inherit; } button { padding: .6rem 1.2rem; font: inherit; }</style></head>
<body>
<h1>Pretend sign-in</h1>
<p>This stands in for the real sign-in service while you try the app on this computer. It asks for no password. Use any address; another address is another person.</p>
<form method="post" action="/authorize">
${kept.join('\n')}
<label>Email address <input type="email" name="email" value="ada@example.com" required></label>
<label>Name <input type="text" name="name" value="Ada"></label>
<button>Sign in</button>
</form>
</body>
</html>`;
}

// `mayReturnTo` is the one address that people are sent back to.
export async function startPretendService({ port, mayReturnTo }: { port: number; mayReturnTo: string }): Promise<PretendService> {
  const clientId = 'pretend';
  const clientSecret = randomBytes(32).toString('hex');
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const codes = new Map<string, WaitingCode>();
  const people = new Map<string, PretendPerson>();
  let issuer = '';

  function tokenFor(subject: string): string {
    const now = Math.floor(Date.now() / 1000);
    const content = `${base64url({ alg: 'RS256', kid: 'pretend' })}.${base64url({ iss: issuer, sub: subject, aud: clientId, iat: now, exp: now + TOKEN_SECONDS })}`;
    return `${content}.${sign('sha256', Buffer.from(content), privateKey).toString('base64url')}`;
  }

  function sendJson(response: ServerResponse, status: number, value: unknown): void {
    response.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(JSON.stringify(value));
  }

  async function takePerson(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const form = await readForm(request);
    const email = (form.get('email') ?? '').trim().toLowerCase();
    if (form.get('redirect_uri') !== mayReturnTo) {
      return sendJson(response, 400, { error: 'invalid_request' });
    }
    const code = randomBytes(32).toString('base64url');
    // The same address is the same person, also after a restart. For that this service must be
    // started on the same port, because an account belongs to a person at one service.
    // An address that begins with "unconfirmed" shows what happens to one that nobody confirmed.
    const person = { subject: `pretend_${hash(email)}`, email, name: form.get('name') ?? '', isEmailVerified: !email.startsWith('unconfirmed') };
    codes.set(code, { person, challenge: form.get('code_challenge') ?? '', returnAddress: mayReturnTo });
    const back = new URL(mayReturnTo);
    back.searchParams.set('code', code);
    back.searchParams.set('state', form.get('state') ?? '');
    response.writeHead(303, { location: back.href }).end();
  }

  async function giveTokens(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const form = await readForm(request);
    const code = form.get('code') ?? '';
    const waiting = codes.get(code);
    codes.delete(code);
    const isRight = waiting !== undefined
      && form.get('client_id') === clientId && form.get('client_secret') === clientSecret
      && form.get('redirect_uri') === waiting.returnAddress && hash(form.get('code_verifier') ?? '') === waiting.challenge;
    if (!isRight) {
      return sendJson(response, 400, { error: 'invalid_grant' });
    }
    const accessToken = randomBytes(32).toString('base64url');
    people.set(accessToken, waiting.person);
    sendJson(response, 200, { access_token: accessToken, token_type: 'Bearer', expires_in: TOKEN_SECONDS, id_token: tokenFor(waiting.person.subject) });
  }

  function givePerson(request: IncomingMessage, response: ServerResponse): void {
    const person = people.get((request.headers.authorization ?? '').replace(/^Bearer /, ''));
    if (person === undefined) {
      return sendJson(response, 401, { error: 'invalid_token' });
    }
    sendJson(response, 200, { sub: person.subject, email: person.email, email_verified: person.isEmailVerified, name: person.name });
  }

  async function answer(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const url = new URL(request.url ?? '', issuer);
    switch (`${request.method} ${url.pathname}`) {
      case 'GET /.well-known/openid-configuration':
        return sendJson(response, 200, {
          issuer, authorization_endpoint: `${issuer}/authorize`, token_endpoint: `${issuer}/token`, userinfo_endpoint: `${issuer}/userinfo`, jwks_uri: `${issuer}/keys`,
          response_types_supported: ['code'], subject_types_supported: ['public'], id_token_signing_alg_values_supported: ['RS256'], code_challenge_methods_supported: ['S256'],
        });
      case 'GET /keys':
        return sendJson(response, 200, { keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'pretend', alg: 'RS256', use: 'sig' }] });
      case 'GET /authorize':
        return void response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(pageFor(url.searchParams));
      case 'POST /authorize':
        return takePerson(request, response);
      case 'POST /token':
        return giveTokens(request, response);
      case 'GET /userinfo':
        return givePerson(request, response);
      default:
        return sendJson(response, 404, { error: 'not_found' });
    }
  }

  const server = createServer((request, response) => {
    answer(request, response).catch(() => response.destroy());
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', resolve);
  });
  issuer = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  function close(): void {
    server.close();
    server.closeAllConnections();
  }
  return { settings: { issuer, clientId, clientSecret }, close };
}
