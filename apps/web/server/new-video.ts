// Making a new video for the page /new: one at a time. The work belongs to the app and not to the
// request, so it goes on when the tab is closed, and the page asks how far it is.
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { CliIo } from '../../cli/src/cli.ts';
import { sendJson, sendRefusal } from '../../script-editor/server.ts';
import { SOURCE_KINDS } from '../client/source-kinds.ts';
import { readSource, writeWords } from './make-video.ts';
import type { RunCommand, VideoSource } from './make-video.ts';
import { createMaking } from './making.ts';
import { findUploadProblem, readSourceFile, readWords } from './new-video-request.ts';
import type { NewVideoReply, NewVideoWords } from './new-video-types.ts';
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
  const making = createMaking(terminal);
  let currentWork: Promise<void> | null = null;
  // While a file arrives. Set before anything is awaited, so of two requests only one goes on.
  let isReceiving = false;
  let isEnding = false;

  // A brief is an approved story already, so it becomes a video at once. Everything else is read and
  // kept as a draft: its story comes first, on a page of its own.
  async function make(words: NewVideoWords, source: VideoSource): Promise<void> {
    const isBrief = source.kind.id === 'brief';
    const steps = isBrief ? (['source', 'scenes', 'words'] as const) : (['source'] as const);
    await making.run({ title: words.title, sourceName: words.fileName ?? SAMPLE_NAME, steps }, async (progress) => {
      const tools = { ...progress, runCommand, isEnding: () => isEnding };
      let sceneTitles: string[] = [];
      const project = await store.create(principal, { title: words.title }, async (folder) => {
        await readSource(tools, source, folder);
        if (isBrief) {
          ({ sceneTitles } = await writeWords(tools, folder));
        }
      });
      return { title: project.title, projectId: project.id, made: isBrief ? 'video' : 'draft', sceneTitles };
    });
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
    const reply: NewVideoReply = { ok: true, sample: { sourceName: SAMPLE_NAME, title: sample.title }, making: making.view() };
    sendJson(response, 200, reply);
  }

  async function end(): Promise<void> {
    isEnding = true;
    await currentWork;
  }

  return { answerView, answerMake, end };
}
