// The web app for people with accounts. Every request passes `answer` below. It answers without a
// session only what is the same for everyone; for all else it first finds out who is asking, in the
// database, and hands the request to the app of that person's workspace. See docs/accounts.md.
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AccountServices } from '../../../../packages/server/src/accounts/account-services.ts';
import { endAllSessions, endSession, findSignedIn, SESSION_DAYS } from '../../../../packages/server/src/accounts/sessions.ts';
import { signIn } from '../../../../packages/server/src/accounts/sign-in.ts';
import { ConnectionLostError, isTemporary } from '../../../../packages/server/src/db/database.ts';
import { printableSentence } from '../../../../packages/contracts/src/printable-text.ts';
import type { InterruptSignal } from '../../../cli/src/plan-command.ts';
import { listenLocally, reportCrash, sendJson, sendPageFile, sendRefusal } from '../../../script-editor/server.ts';
import type { Answer, ScriptServerStart } from '../../../script-editor/server.ts';
import { loadSharedFiles } from '../web-app.ts';
import { loadAccountPages } from './account-page-files.ts';
import { createAccountRequests } from './account-requests.ts';
import type { SendInvitation } from './account-requests.ts';
import { createCookies } from './cookies.ts';
import { pathToReturnTo, readQuestion, writeQuestion } from './sign-in-question.ts';
import { SignInFailed } from './sign-in-provider.ts';
import type { SignInProvider } from './sign-in-provider.ts';
import { createWorkspaceApps } from './workspace-apps.ts';
import type { WorkspaceAppsOptions } from './workspace-apps.ts';

// An address that someone without a session may ask, such as for the messages of a payment service.
// Nothing is checked before `answer`: it must find out by itself whether to believe the request.
export interface PublicRoute {
  method: 'GET' | 'POST';
  path: string;
  answer: (request: IncomingMessage, response: ServerResponse) => Promise<void>;
}

export interface SignedInAppOptions extends Omit<WorkspaceAppsOptions, 'sharedFiles'> {
  // The address people open, such as https://app.example.com. No path.
  publicAddress: URL;
  // This program listens on this computer only; what stands in front of it passes requests on.
  port: number;
  services: AccountServices;
  provider: SignInProvider;
  sendInvitation?: SendInvitation;
  publicRoutes?: readonly PublicRoute[];
}

const QUESTION_SECONDS = 10 * 60;
const SESSION_SECONDS = SESSION_DAYS * 24 * 60 * 60;
// Two years, as browsers ask for it: they then never try http again.
const ONLY_HTTPS = 'max-age=63072000';
const SIGNED_OUT = 'You are signed out. Copy any text you typed, then reload the page to sign in again.';
const NO_DATABASE = 'Briefrender cannot reach its data at the moment. Try again in a minute.';
const ENDING = 'Briefrender is restarting. Try again in a minute.';
const BROKEN = 'Something went wrong on our side. Try again; if it happens again, tell us.';
const TRY_AGAIN = 'Signing in did not work. Try it once more.';

export async function startSignedInApp(options: SignedInAppOptions): Promise<ScriptServerStart> {
  const { publicAddress, port, services, provider, sendInvitation, publicRoutes = [], ...appOptions } = options;
  const { origin, host: publicHost } = publicAddress;
  const isHttps = publicAddress.protocol === 'https:';
  const cookies = createCookies(isHttps);
  const sharedFiles = await loadSharedFiles();
  const pages = await loadAccountPages();
  const apps = createWorkspaceApps({ ...appOptions, sharedFiles });
  const accountRequests = createAccountRequests({ services, origin, sendInvitation });
  const returnAddress = `${origin}/sign-in/done`;
  const routes = new Map(publicRoutes.map((route) => [`${route.method} ${route.path}`, route]));

  function redirect(response: ServerResponse, location: string): void {
    response.writeHead(303, { location }).end();
  }

  function sendSignInPage(response: ServerResponse, status: number, returnTo: string, problem: string | null): void {
    const start = `/sign-in/start?to=${encodeURIComponent(returnTo)}`;
    sendPageFile(response, status, pages.signIn(start, problem));
  }

  async function startSignIn(response: ServerResponse, returnTo: string): Promise<void> {
    const { address, state, verifier } = await provider.ask(returnAddress);
    cookies.set(response, 'question', writeQuestion({ state, verifier, returnTo }), QUESTION_SECONDS);
    redirect(response, address.href);
  }

  // The browser is back from the service.
  async function finishSignIn(request: IncomingMessage, response: ServerResponse, url: URL): Promise<void> {
    const question = readQuestion(cookies.read(request, 'question'));
    cookies.clear(response, 'question');
    // Too slow, a second press, or a link that someone else made to sign this browser in as them.
    if (question === null) {
      return sendSignInPage(response, 400, '/', TRY_AGAIN);
    }
    const identity = await provider.readAnswer(url, question);
    const outcome = await signIn(services, identity);
    if (outcome.status === 'refused') {
      return sendSignInPage(response, 403, question.returnTo, outcome.message);
    }
    // The session of before, perhaps of someone else, must not stay behind.
    const before = cookies.read(request, 'session');
    if (before !== null) {
      await endSession(services, before);
    }
    cookies.set(response, 'session', outcome.sessionSecret, SESSION_SECONDS);
    redirect(response, question.returnTo);
  }

  // Answers what needs no session. False for everything else.
  async function answerAnyone(request: IncomingMessage, response: ServerResponse, url: URL): Promise<boolean> {
    if (request.method !== 'GET') {
      return false;
    }
    const path = url.pathname;
    // Scripts, styles and fonts. '/' is a page of the workspace's app.
    const file = path === '/' ? undefined : (pages.files.get(path) ?? sharedFiles.get(path));
    if (file !== undefined) {
      sendPageFile(response, 200, file);
    } else if (path === '/join') {
      sendPageFile(response, 200, pages.join);
    } else if (path === '/sign-in') {
      sendSignInPage(response, 200, pathToReturnTo(url.searchParams.get('to')), null);
    } else if (path === '/sign-in/start') {
      await startSignIn(response, pathToReturnTo(url.searchParams.get('to')));
    } else if (path === '/sign-in/done') {
      await finishSignIn(request, response, url);
    } else {
      return false;
    }
    return true;
  }

  async function answerSignedIn(request: IncomingMessage, response: ServerResponse, path: string, host: string): Promise<void> {
    const sessionSecret = cookies.read(request, 'session');
    const person = sessionSecret === null ? null : await findSignedIn(services, sessionSecret);
    if (sessionSecret === null || person === null) {
      // A page leads to signing in. Anything else was asked by a page that is open already.
      const isPage = request.method === 'GET' && request.headers['sec-fetch-dest'] !== 'empty' && !path.includes('/api/');
      return isPage ? redirect(response, `/sign-in?to=${encodeURIComponent(pathToReturnTo(path))}`) : sendRefusal(response, 401, SIGNED_OUT);
    }
    if (request.method === 'POST' && (path === '/api/sign-out' || path === '/api/sign-out-everywhere')) {
      await (path === '/api/sign-out' ? endSession(services, sessionSecret) : endAllSessions(services, person.principal.accountId));
      cookies.clear(response, 'session');
      return sendJson(response, 200, { ok: true });
    }
    if (path === '/account' && request.method === 'GET') {
      return sendPageFile(response, 200, pages.account);
    }
    if (await accountRequests.answer(request, response, path, { person, sessionSecret })) {
      return;
    }
    const app = await apps.appOf(person.workspace);
    return app === null ? sendRefusal(response, 503, ENDING) : app.answer(request, response, path, host);
  }

  // Whatever went wrong, nobody gets in by it. A person who opened a page gets a page.
  function answerFailure(response: ServerResponse, error: unknown, isPage: boolean): void {
    if (response.headersSent) {
      throw error;
    }
    if (error instanceof SignInFailed) {
      options.terminal.stderr.write(`Someone could not sign in: ${printableSentence(error.detail)}\n`);
      return sendSignInPage(response, 502, '/', TRY_AGAIN);
    }
    if (!(error instanceof ConnectionLostError || isTemporary(error))) {
      if (!isPage) {
        throw error;
      }
      reportCrash(options.terminal, error);
      return sendSignInPage(response, 500, '/', BROKEN);
    }
    options.terminal.stderr.write(`${(error as Error).message}\n`);
    return isPage ? sendSignInPage(response, 503, '/', NO_DATABASE) : sendRefusal(response, 503, NO_DATABASE);
  }

  const answer: Answer = async (request, response, path, host) => {
    if (isHttps) {
      response.setHeader('strict-transport-security', ONLY_HTTPS);
    }
    // Monitoring asks for the head of a page only. Node leaves the body out by itself.
    if (request.method === 'HEAD') {
      request.method = 'GET';
    }
    const route = routes.get(`${request.method} ${path}`);
    if (route !== undefined) {
      return route.answer(request, response);
    }
    // Every change comes from a page of this app. A browser always says from where, and no other
    // site can say this. The pages' own secrets are checked later as well.
    if (request.method !== 'GET' && request.headers.origin !== origin) {
      return sendRefusal(response, 403, 'This request did not come from a page of this app, so nothing was done.');
    }
    const url = URL.parse(request.url ?? '', origin);
    try {
      if (url !== null && url.origin === origin && (await answerAnyone(request, response, url))) {
        return;
      }
      await answerSignedIn(request, response, path, host);
    } catch (error) {
      answerFailure(response, error, request.method === 'GET' && !path.includes('/api/'));
    }
  };

  const listening = await listenLocally({ port, terminal: options.terminal, files: new Map(), answer, publicHost });
  if (listening.status === 'failed') {
    return listening;
  }
  const { endAfter } = listening.listener;
  const close = (signal: InterruptSignal) => endAfter(apps.close(signal));
  return { status: 'listening', server: { address: `${origin}/`, close } };
}
