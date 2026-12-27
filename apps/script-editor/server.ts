// The script editor's server: one page about one job folder, for the person at this computer.
// request-guard.ts says which requests are answered, plan-actions.ts and voice-actions.ts do the
// work. This file joins them and makes sure that only one piece of work runs at a time.
// See docs/script-editor.md.
import { randomBytes } from 'node:crypto';
import { realpath } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { printableSentence } from '../../packages/contracts/src/printable-text.ts';
import type { CliIo } from '../cli/src/cli.ts';
import type { InterruptSignal } from '../cli/src/plan-command.ts';
import { fileSystemError } from '../cli/src/plan-files.ts';
import type { VoiceEnvironment } from '../cli/src/voice-elevenlabs.ts';
import { createJobFileList } from './job-file-list.ts';
import { findOtherJob } from './job-id.ts';
import { loadPageFiles } from './page-files.ts';
import { sentencesForPage } from './page-sentences.ts';
import { checkNarration, refusal, saveNarration } from './plan-actions.ts';
import { readPlayerVideo } from './player-view.ts';
import { findChangeProblem, findHostProblem, JSON_TYPES, readJsonBody, RECORDING_TYPES } from './request-guard.ts';
import type { GuardProblem } from './request-guard.ts';
import type { Refusal, TakeSavedReply, ViewReply, VoiceRunView } from './script-types.ts';
import { readScriptView } from './script-view.ts';
import type { VoiceSetup } from './script-view.ts';
import { changeLook, clearTake, saveTake, useTake } from './take-actions.ts';
import type { EditorTools, TakeContext } from './take-actions.ts';
import { prepareFreeVoice, preparePaidVoice, previewPaidVoice } from './voice-actions.ts';
import type { ReadyRun, VoiceContext } from './voice-actions.ts';

export interface ScriptServerOptions {
  folder: string;
  // 0 takes any free port.
  port: number;
  voice: Omit<VoiceEnvironment, 'onInterrupt' | 'onPreview'>;
  terminal: CliIo;
  // The programs a test replaces.
  tools?: EditorTools;
  // Whether this computer has the `say` program of macOS.
  hasSay: boolean;
  // Where a recording lies until it is a take. The system's folder for temporary files when left out.
  uploadsFolder?: string | undefined;
}

export interface ScriptServer {
  address: string;
  // Ends the editor because of this signal: it answers no new request, tells a paid run to send
  // nothing more, cuts off a recording that is still being sent, and waits for other work that has
  // begun. Gives the exit code of the voice run that was still going, or 0.
  close(signal: InterruptSignal): Promise<number>;
}

export type ScriptServerStart = { status: 'listening'; server: ScriptServer } | { status: 'failed'; messages: string[] };

// Nothing from outside this server: no script, style, font, picture or request. Scripts in the
// HTML itself do not run either, and `trusted-types` keeps text from ever being read as HTML.
const CONTENT_SECURITY_POLICY = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self'",
  "media-src 'self'",
  "font-src 'self'",
  "connect-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
  "require-trusted-types-for 'script'",
  "trusted-types 'none'",
].join('; ');

// Only the microphone and the camera, and only for this page itself. A browser has no way to say "nothing else", so
// the other devices that a page can ask for are named.
const PERMISSIONS_POLICY = ['microphone=(self)', 'camera=(self)', 'display-capture=()', 'geolocation=()', 'hid=()', 'midi=()', 'payment=()', 'serial=()', 'usb=()'].join(', ');

const SECURITY_HEADERS = {
  'content-security-policy': CONTENT_SECURITY_POLICY,
  'permissions-policy': PERMISSIONS_POLICY,
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'referrer-policy': 'same-origin',
  'cross-origin-opener-policy': 'same-origin',
  // Without this another site could show a slide or play a clip, though not read it.
  'cross-origin-resource-policy': 'same-origin',
  'cache-control': 'no-store',
} as const;

function sendJson(response: ServerResponse, status: number, value: unknown): void {
  response.writeHead(status, { 'content-type': 'application/json; charset=utf-8' }).end(JSON.stringify(value));
}

function sendRefusal(response: ServerResponse, status: number, message: string): void {
  sendJson(response, status, refusal('refused', [message]));
}

// 409 for a conflict or other running work, 422 for anything else that was refused.
function sendReply(response: ServerResponse, reply: { ok: true } | Refusal): void {
  const refusedStatus = !reply.ok && reply.reason !== 'refused' ? 409 : 422;
  sendJson(response, reply.ok ? 200 : refusedStatus, reply);
}

// The one address whose body is not JSON but a recording.
const RECORDING_ADDRESS = '/api/take';

const BUSY = refusal('busy', ['The editor is still working on something else. Wait for it to end, then try again. Nothing was done.']);

export async function startScriptServer(options: ScriptServerOptions): Promise<ScriptServerStart> {
  let folder: string;
  try {
    folder = await realpath(options.folder);
  } catch (error) {
    return { status: 'failed', messages: [`Cannot open the job folder: ${printableSentence(options.folder)} (${fileSystemError(error)?.code ?? 'unreadable'})`] };
  }
  const token = randomBytes(32).toString('hex');
  const jobFiles = createJobFileList(folder);
  const pageFiles = await loadPageFiles(token);
  const voiceSetup: VoiceSetup = { hasKey: (options.voice.elevenLabsApiKey ?? '') !== '', freeDrivers: options.hasSay ? ['say', 'silence'] : ['silence'] };

  // Why the editor is ending, once it is. The program's own signal handler belongs to whoever
  // started the server, so the voice command hears of a signal through these two. A run that starts
  // to listen after the signal is told at once: otherwise it would still send something.
  let endedBy: InterruptSignal | null = null;
  const interruptListeners = new Set<(signal: InterruptSignal) => void>();
  function onInterrupt(listener: (signal: InterruptSignal) => void): () => void {
    interruptListeners.add(listener);
    if (endedBy !== null) {
      listener(endedBy);
    }
    return () => void interruptListeners.delete(listener);
  }
  // For the scenes the page was last told about.
  let forPage = sentencesForPage([]);
  const voiceContext: VoiceContext = { folder, environment: { ...options.voice, onInterrupt }, tools: options.tools, terminal: options.terminal, forPage: (line) => forPage(line), latestPreview: null };

  const ending = new AbortController();
  const takeContext: TakeContext = { folder, tools: options.tools, uploadsFolder: options.uploadsFolder ?? tmpdir(), ending: ending.signal, savedRecordings: new Map() };

  // The work that is going on, or null. It is set before anything is awaited, so of two requests
  // that arrive together only one gets to work: a double click cannot send twice.
  let currentWork: Promise<unknown> | null = null;
  let latestVoiceRun: VoiceRunView = { state: 'none' };
  // Of the voice run that is going on, for close().
  let runningExitCode: Promise<number> | null = null;

  async function alone<Result>(work: () => Promise<Result>): Promise<Result | Refusal> {
    if (currentWork !== null || endedBy !== null) {
      return BUSY;
    }
    const running = work();
    currentWork = running;
    try {
      return await running;
    } finally {
      // A voice run that `work` started has taken its place meanwhile.
      if (currentWork === running) {
        currentWork = null;
      }
    }
  }

  async function currentView(notes: string[]): Promise<ViewReply> {
    const read = await readScriptView(folder, jobFiles, voiceSetup);
    if (!('view' in read)) {
      return refusal('refused', read.problems);
    }
    forPage = sentencesForPage(read.view.scenes.map((scene) => scene.id));
    return { ok: true, view: read.view, notes: notes.map(forPage) };
  }

  async function changePlan(change: () => Promise<{ notes: string[] } | Refusal>): Promise<ViewReply> {
    const done = await change();
    return 'ok' in done ? { ...done, messages: done.messages.map(forPage) } : currentView(done.notes);
  }

  // Within `alone` from the first byte: another change is refused before its recording is sent.
  async function keepRecording(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const reply = await alone(async (): Promise<TakeSavedReply | GuardProblem> => {
      const saved = await saveTake(takeContext, request);
      if ('status' in saved) {
        return saved;
      }
      if ('ok' in saved) {
        return { ...saved, messages: saved.messages.map(forPage) };
      }
      const shown = await currentView(saved.notes);
      return shown.ok ? { ...shown, take: saved.take } : shown;
    });
    if ('status' in reply) {
      return sendRefusal(response, reply.status, reply.message);
    }
    sendReply(response, reply);
  }

  // Starts the run and answers at once: it can last minutes, and a browser gives up on a request
  // that long. The page asks for /api/voice/run until it has ended.
  async function startVoiceRun(prepare: () => Promise<ReadyRun | Refusal>): Promise<{ ok: true } | Refusal> {
    const prepared = await prepare();
    if ('ok' in prepared) {
      return prepared;
    }
    latestVoiceRun = { state: 'running' };
    const finished = prepared.run().then(
      ({ exitCode, view }) => {
        latestVoiceRun = view;
        return exitCode;
      },
      (error: unknown) => {
        reportCrash(error);
        latestVoiceRun = { state: 'finished', succeeded: false, lines: ['The voice run stopped because of an error in this program; the terminal shows it. voice-cost.json lists what was sent.'] };
        return 1;
      },
    );
    runningExitCode = finished;
    currentWork = finished;
    void finished.then(() => {
      runningExitCode = null;
      currentWork = null;
    });
    return { ok: true };
  }

  function reportCrash(error: unknown): void {
    const detail = error instanceof Error ? (error.stack ?? error.message) : String(error);
    options.terminal.stderr.write(`${detail.split('\n').map(printableSentence).join('\n')}\n`);
  }

  type ChangeReply = { ok: true } | Refusal;
  const changes: ReadonlyMap<string, (body: unknown) => Promise<ChangeReply>> = new Map([
    ['/api/save', (body: unknown) => changePlan(() => saveNarration(folder, body))],
    ['/api/check', (body: unknown) => changePlan(() => checkNarration(folder, body))],
    ['/api/take/use', (body: unknown) => changePlan(() => useTake(takeContext, body))],
    ['/api/take/clear', (body: unknown) => changePlan(() => clearTake(takeContext, body))],
    ['/api/presenter', (body: unknown) => changePlan(() => changeLook(takeContext, body))],
    ['/api/voice/preview', (body: unknown) => previewPaidVoice(voiceContext, body)],
    ['/api/voice/send', (body: unknown) => startVoiceRun(() => preparePaidVoice(voiceContext, body))],
    ['/api/voice/free', (body: unknown) => startVoiceRun(() => prepareFreeVoice(voiceContext, body, voiceSetup.freeDrivers))],
  ]);

  async function answerRead(request: IncomingMessage, response: ServerResponse, path: string): Promise<void> {
    const pageFile = pageFiles.get(path);
    if (pageFile !== undefined) {
      response.writeHead(200, { 'content-type': pageFile.contentType }).end(pageFile.content);
    } else if (path === '/api/script') {
      sendReply(response, await currentView([]));
    } else if (path === '/api/player') {
      const read = await readPlayerVideo(folder, jobFiles);
      sendReply(response, 'video' in read ? { ok: true, ...read } : refusal('refused', read.problems.map(forPage)));
    } else if (path === '/api/voice/run') {
      sendJson(response, 200, latestVoiceRun);
    } else if (!(await jobFiles.send(request, response, path))) {
      sendRefusal(response, 404, 'There is nothing at this address.');
    }
  }

  async function answerChange(request: IncomingMessage, response: ServerResponse, path: string, host: string): Promise<void> {
    const isRecording = path === RECORDING_ADDRESS;
    const problem = findChangeProblem(request, host, token, isRecording ? RECORDING_TYPES : JSON_TYPES);
    if (problem !== null) {
      return sendRefusal(response, problem.status, problem.message);
    }
    const otherJob = findOtherJob(request, folder);
    if (otherJob !== null) {
      return sendRefusal(response, 422, otherJob);
    }
    if (isRecording) {
      return keepRecording(request, response);
    }
    const change = changes.get(path);
    if (change === undefined) {
      return sendRefusal(response, 404, 'There is nothing at this address.');
    }
    const body = await readJsonBody(request);
    if ('status' in body) {
      return sendRefusal(response, body.status, body.message);
    }
    sendReply(response, await alone(() => change(body.value)));
  }

  async function answer(request: IncomingMessage, response: ServerResponse): Promise<void> {
    for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
      response.setHeader(name, value);
    }
    const { port } = httpServer.address() as AddressInfo;
    const host = `127.0.0.1:${port}`;
    const hostProblem = findHostProblem(request, host);
    if (hostProblem !== null) {
      return sendRefusal(response, hostProblem.status, hostProblem.message);
    }
    const path = (request.url ?? '').split('?', 1)[0] ?? '';
    if (request.method === 'GET') {
      return answerRead(request, response, path);
    }
    if (request.method === 'POST') {
      return answerChange(request, response, path, host);
    }
    sendRefusal(response, 405, 'The editor answers only GET and POST.');
  }

  const httpServer = createServer((request, response) => {
    answer(request, response).catch((error: unknown) => {
      // A browser that went away is no error of this program.
      if (request.destroyed && !request.complete) {
        return;
      }
      reportCrash(error);
      if (response.headersSent) {
        response.destroy();
      } else {
        sendRefusal(response, 500, 'The editor failed because of an error in this program; the terminal shows it.');
      }
    });
  });

  // Read once before the page is offered, so that a folder it cannot show is refused here.
  const firstView = await currentView([]);
  if (!firstView.ok) {
    return { status: 'failed', messages: firstView.messages };
  }
  const listenProblem = await new Promise<string | null>((resolve) => {
    httpServer.once('error', (error: NodeJS.ErrnoException) => resolve(error.code ?? error.message));
    httpServer.listen(options.port, '127.0.0.1', () => resolve(null));
  });
  if (listenProblem !== null) {
    const advice = listenProblem === 'EADDRINUSE' ? 'another program uses it; choose another with --port' : listenProblem;
    return { status: 'failed', messages: [`Cannot use port ${options.port}: ${advice}.`] };
  }

  const { port } = httpServer.address() as AddressInfo;
  async function close(signal: InterruptSignal): Promise<number> {
    endedBy = signal;
    ending.abort();
    interruptListeners.forEach((listener) => listener(signal));
    httpServer.close();
    let exitCode = 0;
    // Again after the first: a request that was accepted may just have started a voice run.
    while (currentWork !== null) {
      const voiceRun = runningExitCode;
      await (currentWork as Promise<unknown>).catch(() => undefined);
      exitCode = (await voiceRun) ?? exitCode;
      // Lets the work's own `finally` take it off.
      await new Promise((resolve) => setImmediate(resolve));
    }
    httpServer.closeAllConnections();
    return exitCode;
  }
  return { status: 'listening', server: { address: `http://127.0.0.1:${port}/`, close } };
}
