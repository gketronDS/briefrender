// Making a new video for the page /new: one at a time. The work belongs to the app and not to the
// request, so it goes on when the tab is closed, and the page asks how far it is.
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { CliIo } from '../../cli/src/cli.ts';
import { fileSystemError } from '../../cli/src/plan-files.ts';
import { reportCrash, sendJson, sendRefusal } from '../../script-editor/server.ts';
import { SOURCE_KINDS } from '../client/source-kinds.ts';
import { MakingProblem, makeVideo } from './make-video.ts';
import type { RunCommand, VideoSource } from './make-video.ts';
import { findUploadProblem, readSourceFile, readWords } from './new-video-request.ts';
import type { MakingView, NewVideoReply, NewVideoWords } from './new-video-types.ts';
import { ProjectStoreProblem } from './project-store.ts';
import type { Principal, ProjectStore } from './project-store.ts';
import type { SampleBrief } from './sample-brief.ts';

export interface NewVideosOptions {
  store: ProjectStore;
  principal: Principal;
  runCommand: RunCommand;
  sample: SampleBrief;
  // What the page must send back with a file.
  token: string;
  terminal: CliIo;
}

export interface NewVideos {
  answerView(response: ServerResponse): void;
  answerMake(request: IncomingMessage, response: ServerResponse, host: string): Promise<void>;
  // Takes no new work and waits for the one that has begun.
  end(): Promise<void>;
}

const SAMPLE_NAME = 'The sample: a week of pull requests';
const BUSY = 'Another video is being made. Wait until it is ready, then try again. Nothing was done.';
const ENDING = 'The app is ending. Nothing was made.';

export function createNewVideos({ store, principal, runCommand, sample, token, terminal }: NewVideosOptions): NewVideos {
  let making: MakingView = { state: 'none' };
  let currentWork: Promise<void> | null = null;
  // While a file arrives. Set before anything is awaited, so of two requests only one goes on.
  let isReceiving = false;
  let isEnding = false;

  function messagesOf(error: unknown): string[] {
    if (error instanceof MakingProblem) {
      return error.messages;
    }
    if (error instanceof ProjectStoreProblem) {
      return [error.message];
    }
    const code = fileSystemError(error)?.code;
    if (code !== undefined) {
      return [`The files of the video could not be written (${code}).`];
    }
    reportCrash(terminal, error);
    return ['The app failed because of an error in this program; the terminal shows it.'];
  }

  // Never rejects: how it ended is in `making`.
  async function make(words: NewVideoWords, source: VideoSource): Promise<void> {
    const sourceName = words.fileName ?? SAMPLE_NAME;
    let latest: MakingView & { state: 'running' } = { state: 'running', step: 'source', title: words.title, outcome: words.outcome, sourceName, noPictures: null };
    making = latest;
    const change = (changed: Partial<typeof latest>) => {
      latest = { ...latest, ...changed };
      making = latest;
    };
    const order = {
      source,
      outcome: words.outcome,
      runCommand,
      onStep: (step: typeof latest.step) => change({ step }),
      onNoPictures: (noPictures: string) => change({ noPictures }),
      isEnding: () => isEnding,
    };
    let sceneTitles: string[] = [];
    try {
      const project = await store.create(principal, { title: words.title }, async (folder) => {
        ({ sceneTitles } = await makeVideo(order, folder));
      });
      making = { ...latest, state: 'ready', title: project.title, projectId: project.id, sceneTitles };
    } catch (error) {
      making = { ...latest, state: 'failed', messages: messagesOf(error) };
    }
  }

  function sampleSource(): VideoSource {
    const kind = SOURCE_KINDS.find(({ id }) => id === 'brief');
    if (kind === undefined) throw new Error('The sample is a brief, and no brief is accepted.');
    return { kind, fileName: sample.fileName, bytes: sample.bytes };
  }

  async function receive(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const words = readWords(request);
    if ('status' in words) {
      return sendRefusal(response, words.status, words.message);
    }
    const source = words.fileName === null ? sampleSource() : await readSourceFile(request, words.fileName);
    if ('status' in source) {
      return sendRefusal(response, source.status, source.message);
    }
    // The app may have been ended while the file arrived.
    if (isEnding) {
      return sendRefusal(response, 409, ENDING);
    }
    currentWork = make(words, source).finally(() => {
      currentWork = null;
    });
    sendJson(response, 202, { ok: true });
  }

  async function answerMake(request: IncomingMessage, response: ServerResponse, host: string): Promise<void> {
    const problem = findUploadProblem(request, host, token);
    if (problem !== null) {
      return sendRefusal(response, problem.status, problem.message);
    }
    if (isEnding || isReceiving || currentWork !== null) {
      return sendRefusal(response, 409, isEnding ? ENDING : BUSY);
    }
    isReceiving = true;
    try {
      await receive(request, response);
    } finally {
      isReceiving = false;
    }
  }

  function answerView(response: ServerResponse): void {
    const reply: NewVideoReply = { ok: true, sample: { sourceName: SAMPLE_NAME, title: sample.title }, making };
    sendJson(response, 200, reply);
  }

  async function end(): Promise<void> {
    isEnding = true;
    await currentWork;
  }

  return { answerView, answerMake, end };
}
