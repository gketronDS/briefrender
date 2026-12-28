// Every request of the page "Story". A request never throws: whatever goes wrong comes back as a
// refusal with sentences to show.
import type { StoryChange } from '../../cli/src/story-results.ts';
import type { ApproveBody, ProposeBody, StoryDoneReply, StoryPageReply, StoryPriceReply, StoryQuestion, StoryRefusalReply, WordsBody, WordsPriceReply } from '../server/story-types.ts';

function readMeta(name: string): string {
  return document.querySelector<HTMLMetaElement>(`meta[name="${name}"]`)?.content ?? '';
}
// What the server wrote into the page. The token goes back with every change; see request-guard.ts.
const token = readMeta('script-token');
// '/projects/<id>'
export const projectAddress = readMeta('script-prefix');

async function ask<Reply>(name: string, options: RequestInit): Promise<Reply | StoryRefusalReply> {
  try {
    const response = await fetch(`${projectAddress}/story/${name}`, options);
    return (await response.json()) as Reply | StoryRefusalReply;
  } catch {
    return { ok: false, reason: 'no_answer', messages: ['The app does not answer. Was it ended in the terminal?'] };
  }
}

function send<Reply>(name: string, body: unknown): Promise<Reply | StoryRefusalReply> {
  const headers = { 'content-type': 'application/json', 'x-script-token': token };
  return ask<Reply>(name, { method: 'POST', headers, body: JSON.stringify(body) });
}

export const readPage = () => ask<StoryPageReply>('page', {});
export const askPrice = (question: StoryQuestion) => send<StoryPriceReply>('price', question);
export const askPriceOfWords = () => send<WordsPriceReply>('words-price', {});
export const writeWords = (body: WordsBody) => send<StoryDoneReply>('write-words', body);
export const propose = (body: ProposeBody) => send<StoryDoneReply>('propose', body);
export const stopRun = () => send<StoryDoneReply>('stop', {});
export const approve = (body: ApproveBody) => send<StoryDoneReply>('approve', body);
export const keepSlides = () => send<StoryDoneReply>('keep-slides', {});
export const changeStory = (revision: number, changes: StoryChange[]) => send<StoryDoneReply>('change', { revision, changes });
