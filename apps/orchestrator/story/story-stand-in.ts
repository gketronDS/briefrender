// A stand-in for the model that costs nothing, so the whole story step can be tried without a
// key. It copies sentences from the source and understands nothing: the story it makes shows how
// the step works, not how good a story can be, and story.json says who wrote it.
//
// It reads only the prompt, as a model would. The prompt's tags are real: a source cannot fake
// one (neutralizePromptTags).
import { fitsAsPoint } from '../../../packages/render/src/slide/layout.ts';
import { ZERO_USAGE } from '../gateway/model-gateway.ts';
import type { JsonRequest, ModelGateway, ModelReply } from '../gateway/model-gateway.ts';
import { slideTextProblem } from './check-proposal.ts';
import { onOneLine } from './find-quote.ts';
import { shortened } from './short-text.ts';
import { MAX_SELECTED_PASSAGES } from './story-limits.ts';
import type { StoryProposeReply } from './story-prompts.ts';

const POINT_COUNT = 6;
const MAX_STATEMENT_CHARACTERS = 85;
const MAX_HEADING_CHARACTERS = 60;
const PASSAGE = /<passage id="(p[0-9a-z_]+)" kind="([a-z]+)" place="([^"]*)"(?: section="([^"]*)")?>\n([\s\S]*?)\n<\/passage>/g;
const CLAIM_ID = /<claim id="([a-z0-9_]+)"/g;

interface PromptPassage {
  id: string;
  kind: string;
  place: string;
  section: string;
  text: string;
}

export function createStoryStandInGateway(): ModelGateway {
  return {
    name: 'free-stand-in',

    async sendText(): Promise<ModelReply<string>> {
      throw new Error('The story step sends no text request.');
    },

    async sendJson<T>(request: JsonRequest<T>): Promise<ModelReply<T>> {
      return { value: request.schema.parse(replyTo(request)), usage: ZERO_USAGE, fromCache: false };
    },
  };
}

function replyTo(request: JsonRequest<unknown>): unknown {
  switch (request.stage) {
    case 'story.select':
      return { passage_ids: passagesIn(request.prompt).slice(0, MAX_SELECTED_PASSAGES).map((passage) => passage.id) };
    case 'story.check':
      return { verdicts: [...request.prompt.matchAll(CLAIM_ID)].map((match) => ({ claim_id: match[1], supported: true, proved_by: [], reason: 'Copied from the source.' })) };
    default:
      return copiedStory(passagesIn(request.prompt));
  }
}

function passagesIn(prompt: string): PromptPassage[] {
  return [...prompt.matchAll(PASSAGE)].map(([, id = '', kind = '', place = '', section = '', text = '']) => ({ id, kind, place, section, text }));
}

// One point from each of six places spread over the source.
function copiedStory(passages: PromptPassage[]): StoryProposeReply {
  const candidates = passages.filter((passage) => passage.kind === 'text' || passage.kind === 'list').flatMap(copiedPoint);
  // A slide's title is a passage too, and copied under itself it says everything twice.
  const sentences = candidates.filter((point) => /[.!]$/.test(point.statements[0]?.quotes[0]?.quote ?? ''));
  const usable = [sentences, candidates, passages.flatMap(copiedPoint)].find((points) => points.length > 0) ?? [];
  const step = Math.max(1, usable.length / POINT_COUNT);
  const spread = Array.from({ length: Math.min(POINT_COUNT, usable.length) }, (_, index) => usable[Math.floor(index * step)]);
  return {
    title: 'A story to try the steps with',
    points: spread.filter((point) => point !== undefined),
    left_out: [{ topic: 'Everything else', reason: 'The free stand-in only copies sentences; it does not choose.' }],
  };
}

function copiedPoint(passage: PromptPassage): StoryProposeReply['points'] {
  const sentence = firstUsableSentence(passage.text);
  if (sentence === null) {
    return [];
  }
  const innerHeading = shortened(passage.section.split(' / ').at(-1) ?? '', MAX_HEADING_CHARACTERS);
  const headings = [innerHeading, shortened(passage.place, MAX_HEADING_CHARACTERS)];
  // A number in a heading would need a quote, so such a heading is not used.
  const heading = headings.find((text) => !/\d/.test(text) && slideTextProblem('heading', text) === null) ?? 'From the source';
  return [{ heading, statements: [{ text: shortenedAtWord(sentence), quotes: [{ passage_id: passage.id, quote: sentence }] }] }];
}

function firstUsableSentence(text: string): string | null {
  const sentences = onOneLine(text).split(/(?<=[.!?])\s+/);
  const usable = sentences.filter((sentence) => sentence.length >= 20 && sentence.length <= 280 && fitsAsPoint(shortenedAtWord(sentence)));
  // Plain statements read better than questions, diagram code and sentences that were cut short.
  const isPlain = (sentence: string) => sentence.length <= MAX_STATEMENT_CHARACTERS && /^\p{Lu}[^{}<>|\\]*[.!]$/u.test(sentence);
  return usable.find(isPlain) ?? usable[0] ?? null;
}

function shortenedAtWord(sentence: string): string {
  if (sentence.length <= MAX_STATEMENT_CHARACTERS) {
    return sentence;
  }
  const start = sentence.slice(0, MAX_STATEMENT_CHARACTERS - 1);
  return `${start.slice(0, Math.max(start.lastIndexOf(' '), 20)).trimEnd()}…`;
}
