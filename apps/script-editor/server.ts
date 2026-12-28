// The script editor's server: one page about one job folder, for the person at this computer.
// request-guard.ts says which requests are answered, plan-actions.ts, voice-actions.ts and
// video-export.ts do the work. This file joins them and makes sure that only one piece of work runs at a time.
// It has two parts: `openFolderEditor` answers for one folder, `listenLocally` holds the port. The
// `script` command uses one of each, the web app (apps/web/server) one port for many folders.
// See docs/script-editor.md.
import { randomBytes } from 'node:crypto';
import { realpath } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { printableSentence } from '../../packages/contracts/src/printable-text.ts';
import type { CliIo } from '../cli/src/cli.ts';
import type { OutcomeTracking } from '../cli/src/outcome-recording.ts';
import type { InterruptSignal } from '../cli/src/plan-command.ts';
import { fileSystemError } from '../cli/src/plan-files.ts';
import type { VoiceEnvironment } from '../cli/src/voice-elevenlabs.ts';
import { createJobFileList } from './job-file-list.ts';
import { findOtherJob } from './job-id.ts';
import { loadEditorHtml, loadPageFiles } from './page-files.ts';
import type { PageFile } from './page-files.ts';
import { notesForPage, sentencesForPage } from './page-sentences.ts';
import { checkNarration, refusal, saveNarration } from './plan-actions.ts';
import { readPlayerVideo } from './player-view.ts';
import { findChangeProblem, findHostProblem, JSON_TYPES, readJsonBody, RECORDING_TYPES } from './request-guard.ts';
import type { GuardProblem } from './request-guard.ts';
import type { DownloadReply, DownloadView, Refusal, TakeSavedReply, ViewReply, VoiceRunView } from './script-types.ts';
import { readScriptView } from './script-view.ts';
import type { VoiceSetup } from './script-view.ts';
import { changeLook, clearTake, saveTake, useTake } from './take-actions.ts';
import type { EditorTools, TakeContext } from './take-actions.ts';
import { prepareFreeVoice, preparePaidVoice, previewPaidVoice } from './voice-actions.ts';
import type { ReadyRun, VoiceContext } from './voice-actions.ts';
import { waitForTraces } from './voice-traces.ts';
import { createVideoExport } from './video-export.ts';
import type { VideoExportOptions } from './video-export.ts';
import { readDownloadView, sendDownload } from './video-file.ts';

export interface FolderEditorOptions {
  folder: string;
  // What stands before every address of this editor, such as '/projects/1f2e'. '' for the only
  // editor of a server.
  prefix: string;
  voice: Omit<VoiceEnvironment, 'onInterrupt' | 'onPreview'>;
  terminal: CliIo;
  // Left out, nothing is recorded.
  tracking?: OutcomeTracking;
  // How long close() waits for what was recorded; see voice-traces.ts. Only tests set it.
  tracesLimitMs?: number;
  // The programs a test replaces.
  tools?: EditorTools;
  // For the video file: whether a container makes it. A test also takes a smaller size, which is
  // quicker.
  video?: Pick<VideoExportOptions, 'tools' | 'size' | 'isolation'>;
  // Whether this computer has the `say` program of macOS.
  hasSay: boolean;
  // Where a recording lies until it is a take. The system's folder for temporary files when left out.
  uploadsFolder?: string | undefined;
  // Saves the changed words. Left out, they go into the folder's plan.json.
  save?: SaveWords;
  // The address of the page with the video's story, or null when it has none. Asked each time the
  // page is opened, because a story can come later. Only the web app has such a page.
  storyAddress?: () => Promise<string | null>;
}

export interface SavedWords {
  notes: string[];
  // Anything else goes to the page as it is, beside the new view. `ok`, `view` and `notes` are taken.
  [extra: string]: unknown;
}

// `body` is what the page sent, not checked yet; see SaveRequest in script-types.ts.
export type SaveWords = (body: unknown) => Promise<SavedWords | Refusal>;

export interface ScriptServerOptions extends Omit<FolderEditorOptions, 'prefix' | 'save' | 'storyAddress'> {
  // 0 takes any free port.
  port: number;
}

// `path` is without the query, and for an editor also without its prefix. `host` is the only Host
// that is answered; it was compared already.
export type Answer = (request: IncomingMessage, response: ServerResponse, path: string, host: string) => Promise<void>;

export interface FolderEditor {
  answer: Answer;
  // Runs work of someone else on this folder in the place of the editor's one piece of work, or
  // refuses while the editor has work of its own.
  alone<Result>(work: () => Promise<Result>): Promise<Result | Refusal>;
  // As ScriptServer.close, for this folder: also a recording for it is cut off.
  close(signal: InterruptSignal): Promise<number>;
}

export type FolderEditorStart = { status: 'ready'; editor: FolderEditor } | { status: 'failed'; messages: string[] };

export interface ScriptServer {
  address: string;
  // Ends the editor because of this signal: it answers no new request, tells a paid run to send
  // nothing more, stops a video that is being made, cuts off a recording that is still being sent,
  // and waits for other work that has begun. Gives the exit code of the command that was still
  // going, or 0.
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

// Only the microphone and the camera, and only for this page itself. A browser has no way to say
// "nothing else", so the other devices that a page can ask for are named.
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

export function sendJson(response: ServerResponse, status: number, value: unknown): void {
  response.writeHead(status, { 'content-type': 'application/json; charset=utf-8' }).end(JSON.stringify(value));
}

export function sendRefusal(response: ServerResponse, status: number, message: string): void {
  sendJson(response, status, refusal('refused', [message]));
}

export function sendPageFile(response: ServerResponse, status: number, file: PageFile): void {
  response.writeHead(status, { 'content-type': file.contentType }).end(file.content);
}

// 409 for a conflict or other running work, 422 for anything else that was refused.
function sendReply(response: ServerResponse, reply: { ok: true } | Refusal): void {
  const refusedStatus = !reply.ok && reply.reason !== 'refused' ? 409 : 422;
  sendJson(response, reply.ok ? 200 : refusedStatus, reply);
}

// The one address whose body is not JSON but a recording.
const RECORDING_ADDRESS = '/api/take';

const BUSY = refusal('busy', ['The editor is still working on something else. Wait for it to end, then try again. Nothing was done.']);

const STOP_VIDEO = '/api/download/stop';

function isRefusal(done: SavedWords | Refusal): done is Refusal {
  return done.ok === false;
}

export function reportCrash(terminal: CliIo, error: unknown): void {
  const detail = error instanceof Error ? (error.stack ?? error.message) : String(error);
  terminal.stderr.write(`${detail.split('\n').map(printableSentence).join('\n')}\n`);
}

export async function openFolderEditor(options: FolderEditorOptions): Promise<FolderEditorStart> {
  let folder: string;
  try {
    folder = await realpath(options.folder);
  } catch (error) {
    return { status: 'failed', messages: [`Cannot open the job folder: ${printableSentence(options.folder)} (${fileSystemError(error)?.code ?? 'unreadable'})`] };
  }
  const token = randomBytes(32).toString('hex');
  const jobFiles = createJobFileList(folder, options.prefix);
  const htmlWith = await loadEditorHtml(token, options.prefix);
  const voiceSetup: VoiceSetup = { hasKey: (options.voice.elevenLabsApiKey ?? '') !== '', freeDrivers: options.hasSay ? ['say', 'silence'] : ['silence'] };

  const save: SaveWords = options.save ?? ((body) => saveNarration(folder, body));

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
  // Ends when the traces of all voice runs so far were sent. close() waits for it; the page does not.
  let tracesSent: Promise<unknown> = Promise.resolve();
  const onRecording = (traceSent: Promise<void>) => {
    tracesSent = Promise.all([tracesSent, traceSent]);
  };
  const voiceContext: VoiceContext = { folder, environment: { ...options.voice, onInterrupt }, tools: options.tools, tracking: options.tracking, onRecording, terminal: options.terminal, forPage: (line) => forPage(line), latestPreview: null };

  const ending = new AbortController();
  const takeContext: TakeContext = { folder, tools: options.tools, uploadsFolder: options.uploadsFolder ?? tmpdir(), ending: ending.signal, savedRecordings: new Map() };

  // The work that is going on, or null. It is set before anything is awaited, so of two requests
  // that arrive together only one gets to work: a double click cannot send twice.
  let currentWork: Promise<unknown> | null = null;
  let latestVoiceRun: VoiceRunView = { state: 'none' };
  // Of the voice run or the video that is being made, for close().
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
    return { ok: true, view: read.view, notes: notesForPage(notes).map(forPage) };
  }

  async function changePlan(change: () => Promise<SavedWords | Refusal>): Promise<ViewReply> {
    const done = await change();
    if (isRefusal(done)) {
      return { ...done, messages: done.messages.map(forPage) };
    }
    const { notes, ...extra } = done;
    const reply = await currentView(notes);
    return reply.ok ? { ...extra, ...reply } : reply;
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

  const videoExport = createVideoExport({
    ...options.video,
    folder,
    terminal: options.terminal,
    onInterrupt,
    forPage: (line) => forPage(line),
    reportCrash: (error) => reportCrash(options.terminal, error),
  });

  // Holds the place of the one piece of work until this command has ended.
  function holdWork(finished: Promise<number>): void {
    runningExitCode = finished;
    currentWork = finished;
    void finished.then(() => {
      runningExitCode = null;
      currentWork = null;
    });
  }

  // As startVoiceRun: the page asks for /api/download/run until it has ended.
  async function startVideo(body: unknown): Promise<{ ok: true } | Refusal> {
    const prepared = await videoExport.prepare(body);
    if ('ok' in prepared) {
      return prepared;
    }
    holdWork(prepared.run());
    return { ok: true };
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
        reportCrash(options.terminal, error);
        latestVoiceRun = { state: 'finished', succeeded: false, lines: ['The voice run stopped because of an error in this program; the terminal shows it. voice-cost.json lists what was sent.'] };
        return 1;
      },
    );
    holdWork(finished);
    return { ok: true };
  }

  type ChangeReply = { ok: true } | Refusal;
  const changes: ReadonlyMap<string, (body: unknown) => Promise<ChangeReply>> = new Map([
    ['/api/save', (body: unknown) => changePlan(() => save(body))],
    ['/api/check', (body: unknown) => changePlan(() => checkNarration(folder, body))],
    ['/api/take/use', (body: unknown) => changePlan(() => useTake(takeContext, body))],
    ['/api/take/clear', (body: unknown) => changePlan(() => clearTake(takeContext, body))],
    ['/api/presenter', (body: unknown) => changePlan(() => changeLook(takeContext, body))],
    ['/api/voice/preview', (body: unknown) => previewPaidVoice(voiceContext, body)],
    ['/api/voice/send', (body: unknown) => startVoiceRun(() => preparePaidVoice(voiceContext, body))],
    ['/api/voice/free', (body: unknown) => startVoiceRun(() => prepareFreeVoice(voiceContext, body, voiceSetup.freeDrivers))],
    ['/api/download/prepare', startVideo],
  ]);

  function withPageSentences({ next, ...download }: DownloadView): DownloadView {
    return { ...download, next: next.state === 'ready' ? next : { ...next, problems: next.problems.map(forPage) } };
  }

  async function answerRead(request: IncomingMessage, response: ServerResponse, path: string): Promise<void> {
    if (path === '/') {
      sendPageFile(response, 200, htmlWith((await options.storyAddress?.()) ?? null));
    } else if (path === '/api/script') {
      sendReply(response, await currentView([]));
    } else if (path === '/api/player') {
      const read = await readPlayerVideo(folder, jobFiles);
      sendReply(response, 'video' in read ? { ok: true, ...read } : refusal('refused', read.problems.map(forPage)));
    } else if (path === '/api/voice/run') {
      sendJson(response, 200, latestVoiceRun);
    } else if (path === '/api/download') {
      const download = await readDownloadView(folder, options.prefix);
      const reply: DownloadReply = { ok: true, download: withPageSentences(download) };
      sendReply(response, reply);
    } else if (path === '/api/download/run') {
      sendJson(response, 200, videoExport.latestRun());
    } else if (!(await sendDownload(response, folder, path)) && !(await jobFiles.send(request, response, path))) {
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
    if (change === undefined && path !== STOP_VIDEO) {
      return sendRefusal(response, 404, 'There is nothing at this address.');
    }
    const body = await readJsonBody(request);
    if ('status' in body) {
      return sendRefusal(response, body.status, body.message);
    }
    // Not `alone`: what it stops is the work that is going on.
    if (change === undefined) {
      return sendReply(response, videoExport.stop() ? { ok: true } : refusal('refused', ['No video is being made, so there is nothing to stop.']));
    }
    sendReply(response, await alone(() => change(body.value)));
  }

  const answer: Answer = async (request, response, path, host) => {
    if (request.method === 'GET') {
      return answerRead(request, response, path);
    }
    if (request.method === 'POST') {
      return answerChange(request, response, path, host);
    }
    sendRefusal(response, 405, 'The editor answers only GET and POST.');
  };

  // Read once before the page is offered, so that a folder it cannot show is refused here.
  const firstView = await currentView([]);
  if (!firstView.ok) {
    return { status: 'failed', messages: firstView.messages };
  }

  async function close(signal: InterruptSignal): Promise<number> {
    endedBy = signal;
    ending.abort();
    interruptListeners.forEach((listener) => listener(signal));
    let exitCode = 0;
    // Again after the first: a request that was accepted may just have started a voice run.
    while (currentWork !== null) {
      const commandRun = runningExitCode;
      await (currentWork as Promise<unknown>).catch(() => undefined);
      exitCode = (await commandRun) ?? exitCode;
      // Lets the work's own `finally` take it off.
      await new Promise((resolve) => setImmediate(resolve));
    }
    await waitForTraces(options.terminal, tracesSent, options.tracesLimitMs);
    return exitCode;
  }
  return { status: 'ready', editor: { answer, alone, close } };
}

export interface ListenOptions {
  // 0 takes any free port.
  port: number;
  terminal: CliIo;
  // By address: what is the same for everyone who asks. Everything else goes to `answer`.
  files: ReadonlyMap<string, PageFile>;
  answer: Answer;
}

export interface LocalListener {
  address: string;
  // Takes no new connection from now on, and cuts the open ones when `work` has ended.
  endAfter(work: Promise<number>): Promise<number>;
}

// Listens on this computer only. What holds for every address is decided here: the security
// headers, and that no other Host is answered.
export async function listenLocally(options: ListenOptions): Promise<{ status: 'listening'; listener: LocalListener } | { status: 'failed'; messages: string[] }> {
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
    const file = request.method === 'GET' ? options.files.get(path) : undefined;
    return file === undefined ? options.answer(request, response, path, host) : sendPageFile(response, 200, file);
  }

  const httpServer = createServer((request, response) => {
    answer(request, response).catch((error: unknown) => {
      // A browser that went away is no error of this program.
      if (request.destroyed && !request.complete) {
        return;
      }
      reportCrash(options.terminal, error);
      if (response.headersSent) {
        response.destroy();
      } else {
        sendRefusal(response, 500, 'The editor failed because of an error in this program; the terminal shows it.');
      }
    });
  });

  const listenProblem = await new Promise<string | null>((resolve) => {
    httpServer.once('error', (error: NodeJS.ErrnoException) => resolve(error.code ?? error.message));
    httpServer.listen(options.port, '127.0.0.1', () => resolve(null));
  });
  if (listenProblem !== null) {
    const advice = listenProblem === 'EADDRINUSE' ? 'another program uses it; choose another with --port' : listenProblem;
    return { status: 'failed', messages: [`Cannot use port ${options.port}: ${advice}.`] };
  }

  const { port } = httpServer.address() as AddressInfo;
  async function endAfter(work: Promise<number>): Promise<number> {
    httpServer.close();
    const exitCode = await work;
    httpServer.closeAllConnections();
    return exitCode;
  }
  return { status: 'listening', listener: { address: `http://127.0.0.1:${port}/`, endAfter } };
}

export async function startScriptServer(options: ScriptServerOptions): Promise<ScriptServerStart> {
  const opened = await openFolderEditor({ ...options, prefix: '' });
  if (opened.status === 'failed') {
    return opened;
  }
  const { answer, close } = opened.editor;
  const listening = await listenLocally({ port: options.port, terminal: options.terminal, files: await loadPageFiles(), answer });
  if (listening.status === 'failed') {
    return listening;
  }
  const { address, endAfter } = listening.listener;
  return { status: 'listening', server: { address, close: (signal) => endAfter(close(signal)) } };
}
