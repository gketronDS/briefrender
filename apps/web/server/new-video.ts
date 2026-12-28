// Making a new video for the page /new: one at a time. The work belongs to the app and not to the
// request, so it goes on when the tab is closed, and the page asks how far it is.
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { CliIo } from '../../cli/src/cli.ts';
import { findChangeProblem, readJsonBody } from '../../script-editor/request-guard.ts';
import { sendJson, sendRefusal } from '../../script-editor/server.ts';
import { describeLink } from './describe-link.ts';
import { MakingProblem, readSource, writeWords } from './make-video.ts';
import type { LinkTools, RunCommand, VideoSource } from './make-video.ts';
import { createMaking } from './making.ts';
import { findUploadProblem, readLink, readSourceFile, readWords } from './new-video-request.ts';
import type { RequestProblem } from './new-video-request.ts';
import type { LinkReply, NewVideoReply, NewVideoWords, NotebookChoice } from './new-video-types.ts';
import type { Principal, ProjectStore } from './project-store.ts';
import type { SampleBrief } from './sample-brief.ts';

export interface NewVideosOptions {
  store: ProjectStore;
  principal: Principal;
  runCommand: RunCommand;
  links: LinkTools;
  sample: SampleBrief;
  // What the page must send back with a request.
  token: string;
  terminal: CliIo;
}

export interface NewVideos {
  answerView(response: ServerResponse): void;
  // What a pasted link leads to. Nothing is opened for it.
  answerLink(request: IncomingMessage, response: ServerResponse, host: string): Promise<void>;
  // The person wants none of the notebooks in the list, so the page does not show it again.
  answerForgetChoice(request: IncomingMessage, response: ServerResponse, host: string): void;
  answerMake(request: IncomingMessage, response: ServerResponse, host: string): Promise<void>;
  // Takes no new work and waits for the one that has begun. A link is not opened any further.
  end(): Promise<void>;
}

const SAMPLE_NAME = 'The sample: a week of pull requests';
const BUSY = 'Another video is being made. Wait until it is ready, then try again. Nothing was done.';
const ENDING = 'The app is ending. Nothing was made.';

export function createNewVideos({ store, principal, runCommand, links, sample, token, terminal }: NewVideosOptions): NewVideos {
  const making = createMaking(terminal);
  let currentWork: Promise<void> | null = null;
  // When the last link led to several notebooks. The page then asks for one, and is not told of a failure.
  let choice: NotebookChoice | null = null;
  // While a file arrives. Set before anything is awaited, so of two requests only one goes on.
  let isReceiving = false;
  const ending = new AbortController();

  // A brief is an approved story already, so it becomes a video at once. Everything else is read and
  // kept as a draft: its story comes first, on a page of its own.
  async function make(words: NewVideoWords, source: VideoSource): Promise<void> {
    choice = null;
    let found: NotebookChoice | null = null;
    const isBrief = source.kind === 'brief';
    const steps = isBrief ? (['source', 'scenes', 'words'] as const) : (['source'] as const);
    await making.run({ title: words.title, sourceName: source.sourceName, steps }, async (progress) => {
      const tools = { ...progress, runCommand, links, ending: ending.signal };
      let sceneTitles: string[] = [];
      const project = await store.create(principal, { title: words.title }, async (folder) => {
        found = await readSource(tools, source, folder);
        if (found !== null) {
          // So that the store keeps nothing.
          throw new MakingProblem(['That link leads to several notebooks.']);
        }
        if (isBrief) {
          ({ sceneTitles } = await writeWords(tools, folder));
        }
      });
      return { title: project.title, projectId: project.id, made: isBrief ? 'video' : 'draft', sceneTitles };
    });
    // Told only now, when nothing is left of the folder and the next source can be sent.
    choice = found;
  }

  async function sourceOf(request: IncomingMessage, { link, fileName, wholeFolder }: NewVideoWords): Promise<VideoSource | RequestProblem> {
    if (link !== null) {
      const described = describeLink(link);
      return 'problem' in described ? { status: 422, message: described.problem } : { kind: 'source', sourceName: described.sourceName, input: { link }, wholeFolder };
    }
    return fileName === null ? { kind: 'brief', sourceName: SAMPLE_NAME, fileName: sample.fileName, bytes: sample.bytes } : readSourceFile(request, fileName);
  }

  async function receive(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const words = readWords(request);
    if ('status' in words) {
      return sendRefusal(response, words.status, words.message);
    }
    const source = await sourceOf(request, words);
    if ('status' in source) {
      return sendRefusal(response, source.status, source.message);
    }
    // The app may have been ended while the file arrived.
    if (ending.signal.aborted) {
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
    if (ending.signal.aborted || isReceiving || currentWork !== null) {
      return sendRefusal(response, 409, ending.signal.aborted ? ENDING : BUSY);
    }
    isReceiving = true;
    try {
      await receive(request, response);
    } finally {
      isReceiving = false;
    }
  }

  async function answerLink(request: IncomingMessage, response: ServerResponse, host: string): Promise<void> {
    const problem = findChangeProblem(request, host, token);
    if (problem !== null) {
      return sendRefusal(response, problem.status, problem.message);
    }
    const body = await readJsonBody(request);
    if ('status' in body) {
      return sendRefusal(response, body.status, body.message);
    }
    const described = describeLink(readLink(body.value) ?? '');
    if ('problem' in described) {
      return sendRefusal(response, 422, described.problem);
    }
    const reply: LinkReply = { ok: true, ...described };
    sendJson(response, 200, reply);
  }

  function answerForgetChoice(request: IncomingMessage, response: ServerResponse, host: string): void {
    const problem = findChangeProblem(request, host, token);
    if (problem !== null) {
      return sendRefusal(response, problem.status, problem.message);
    }
    // A second tab may have begun something else meanwhile; that is not forgotten.
    if (choice !== null && currentWork === null) {
      choice = null;
      making.forget();
    }
    sendJson(response, 200, { ok: true });
  }

  function answerView(response: ServerResponse): void {
    const reply: NewVideoReply = { ok: true, sample: { sourceName: SAMPLE_NAME, title: sample.title }, making: choice ?? making.view() };
    sendJson(response, 200, reply);
  }

  async function end(): Promise<void> {
    ending.abort();
    await currentWork;
  }

  return { answerView, answerLink, answerForgetChoice, answerMake, end };
}
