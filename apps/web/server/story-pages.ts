// Answers for the page "Story" of every project: /projects/<id>/story and the addresses under it.
// The rules for a change are the editor's (request-guard.ts), and each project has a token of its own.
import { randomBytes } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { z } from 'zod';
import type { InterruptSignal } from '../../cli/src/plan-command.ts';
import type { PageFile } from '../../script-editor/page-files.ts';
import { findChangeProblem, readJsonBody } from '../../script-editor/request-guard.ts';
import { sendJson, sendPageFile, sendRefusal } from '../../script-editor/server.ts';
import { createProjectStory } from './project-story.ts';
import type { ProjectStory, ProjectStoryOptions } from './project-story.ts';
import type { StoryDoneReply, StoryPageReply, StoryPriceReply, WordsPriceReply } from './story-types.ts';

export interface StoryPagesOptions extends Omit<ProjectStoryOptions, 'id' | 'paidRuns' | 'inEditorTurn'> {
  html: (token: string, prefix: string) => PageFile;
  inEditorTurn: (id: string) => ProjectStoryOptions['inEditorTurn'];
}

export interface StoryPages {
  // Whether this project's page was opened since the app started.
  knows(id: string): boolean;
  // `path` is what follows /projects/<id>. The project was looked up already.
  answer(id: string, request: IncomingMessage, response: ServerResponse, path: string, host: string): Promise<void>;
  end(signal: InterruptSignal): Promise<number>;
}

const revision = z.number().int().min(1);
// Audience and outcome are checked by the story step, which can say what is wrong with them.
const question = { audience: z.enum(['client', 'public', 'executive']), outcome: z.string().max(1_000) };
const QuestionSchema = z.strictObject(question);
const ProposeSchema = z.strictObject({ ...question, turn: z.number().int().min(0), digest: z.string().max(200).nullable(), replace: z.boolean() });
const WordsSchema = z.strictObject({ turn: z.number().int().min(0), digest: z.string().max(200), replace: z.boolean() });
const ApproveSchema = z.strictObject({ revision, replace: z.array(z.enum(['would_replace_brief', 'would_replace_video'])).max(2) });
const ChangeSchema = z.strictObject({ revision, changes: z.array(z.unknown()).max(100) });
const NothingSchema = z.strictObject({});

type Reply = StoryDoneReply | StoryPriceReply | WordsPriceReply | StoryPageReply;
type Change = (story: ProjectStory, body: unknown) => Promise<Reply> | Reply;

const CHANGES: ReadonlyMap<string, Change> = new Map<string, Change>([
  ['/story/price', (story, body) => story.price(QuestionSchema.parse(body))],
  ['/story/propose', (story, body) => story.propose(ProposeSchema.parse(body))],
  ['/story/words-price', (story, body) => (NothingSchema.parse(body), story.wordsPrice())],
  ['/story/write-words', (story, body) => story.writeWords(WordsSchema.parse(body))],
  ['/story/stop', (story, body) => (NothingSchema.parse(body), story.stop())],
  ['/story/approve', (story, body) => story.approve(ApproveSchema.parse(body))],
  ['/story/keep-slides', (story, body) => (NothingSchema.parse(body), story.keepSlides())],
  [
    '/story/change',
    (story, body) => {
      const { revision: seen, changes } = ChangeSchema.parse(body);
      return story.change(seen, changes);
    },
  ],
]);

function sendReply(response: ServerResponse, reply: Reply): void {
  const refusedStatus = !reply.ok && reply.reason !== 'refused' ? 409 : 422;
  sendJson(response, reply.ok ? 200 : refusedStatus, reply);
}

export function createStoryPages({ html, inEditorTurn, ...options }: StoryPagesOptions): StoryPages {
  const paidRuns = { isRunning: false };
  // By id. One stays until the app ends, so a run goes on when its tab is closed.
  const stories = new Map<string, { story: ProjectStory; token: string }>();

  function storyOf(id: string): { story: ProjectStory; token: string } {
    const kept = stories.get(id);
    if (kept !== undefined) {
      return kept;
    }
    const made = { story: createProjectStory({ ...options, id, paidRuns, inEditorTurn: inEditorTurn(id) }), token: randomBytes(32).toString('hex') };
    stories.set(id, made);
    return made;
  }

  async function answerChange(id: string, change: Change, request: IncomingMessage, response: ServerResponse, host: string): Promise<void> {
    const { story, token } = storyOf(id);
    const problem = findChangeProblem(request, host, token);
    if (problem !== null) {
      return sendRefusal(response, problem.status, problem.message);
    }
    const body = await readJsonBody(request);
    if ('status' in body) {
      return sendRefusal(response, body.status, body.message);
    }
    try {
      sendReply(response, await change(story, body.value));
    } catch (error) {
      if (!(error instanceof z.ZodError)) throw error;
      sendRefusal(response, 400, 'The request has another shape than this page sends. Nothing was done.');
    }
  }

  async function answer(id: string, request: IncomingMessage, response: ServerResponse, path: string, host: string): Promise<void> {
    const change = CHANGES.get(path);
    if (request.method === 'GET' && path === '/story') {
      return sendPageFile(response, 200, html(storyOf(id).token, `/projects/${encodeURIComponent(id)}`));
    }
    if (request.method === 'GET' && path === '/story/page') {
      return sendReply(response, await storyOf(id).story.page());
    }
    if (request.method === 'POST' && change !== undefined) {
      return answerChange(id, change, request, response, host);
    }
    sendRefusal(response, 404, 'There is nothing at this address.');
  }

  // All of them at once: each has to hear of the signal now.
  async function end(signal: InterruptSignal): Promise<number> {
    const exitCodes = await Promise.all([...stories.values()].map(({ story }) => story.end(signal)));
    return exitCodes.find((exitCode) => exitCode !== 0) ?? 0;
  }
  return { knows: (id) => stories.has(id), answer, end };
}
