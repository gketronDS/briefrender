// A small invented source and a model's reply to it, for the tests of the story step.
import type { Passage, SourceMaterial } from '../../../../packages/contracts/src/source-material.ts';
import type { Story, StoryRequest } from '../../../../packages/contracts/src/story.ts';
import { ZERO_USAGE } from '../../gateway/model-gateway.ts';
import type { JsonRequest, ModelGateway, ModelReply } from '../../gateway/model-gateway.ts';
import type { StoryCheckReply, StoryProposeReply } from '../story-prompts.ts';

export const EXAMPLE_REQUEST: StoryRequest = { audience: 'client', outcome: 'Order bread for a party' };

export function examplePassage(id: string, text: string): Passage {
  return { id, kind: 'text', section: ['About us'], text, source: { kind: 'document', name: 'bakery.pdf', locator: `page ${id.slice(1)}` } };
}

export function exampleMaterial(passages: Passage[] = EXAMPLE_PASSAGES): SourceMaterial {
  return { schema_version: 1, id: 'src_0123456789abcdef', kind: 'pdf', title: 'The bakery', origin: { filename: 'bakery.pdf' }, passages, gaps: [] };
}

const EXAMPLE_PASSAGES = [
  examplePassage('p1', 'Orders for a party need two days.\nWe bake 40 loaves a day.'),
  examplePassage('p2', 'Delivery is free above 30 euros, but only inside the town.'),
];

export function exampleReply(): StoryProposeReply {
  return {
    title: 'Bread for your party',
    points: [
      {
        heading: 'Order two days ahead',
        statements: [{ text: 'A party order needs two days.', quotes: [{ passage_id: 'p1', quote: 'Orders for a party need two days.' }] }],
      },
      {
        heading: 'Delivery can be free',
        statements: [
          {
            text: 'Above 30 euros, delivery inside the town is free.',
            quotes: [{ passage_id: 'p2', quote: 'Delivery is free above 30 euros, but only inside the town.' }],
          },
        ],
      },
    ],
    left_out: [{ topic: 'The ovens', reason: 'The source does not describe them.' }],
  };
}

export function verdictsFor(ids: readonly string[], unsupportedIds: readonly string[] = []): StoryCheckReply {
  return { verdicts: ids.map((id) => ({ claim_id: id, supported: !unsupportedIds.includes(id), proved_by: [], reason: `About ${id}.` })) };
}

// Answers each stage with the next of its replies, and keeps what it was asked.
export function repliesByStage(replies: Readonly<Record<string, unknown[]>>): ModelGateway & { received: { stage: string; prompt: string }[] } {
  const received: { stage: string; prompt: string }[] = [];
  return {
    name: 'scripted',
    received,
    async sendText(): Promise<ModelReply<string>> {
      throw new Error('The story step sends no text request.');
    },
    async sendJson<T>(request: JsonRequest<T>): Promise<ModelReply<T>> {
      const earlier = received.filter((other) => other.stage === request.stage).length;
      received.push({ stage: request.stage, prompt: request.prompt });
      return { value: request.schema.parse(replies[request.stage]?.[earlier]), usage: ZERO_USAGE, fromCache: false };
    },
  };
}

// What the step makes of exampleReply().
export function exampleStory(): Story {
  const [party, delivery] = EXAMPLE_PASSAGES.map((passage) => passage.source) as [Passage['source'], Passage['source']];
  const statement = (id: string, text: string, passageId: string, quote: string, source: Passage['source']) => {
    return { id, text, quotes: [{ passage_id: passageId, text: quote, source }], own_words: false };
  };
  return {
    schema_version: 1,
    revision: 1,
    source: { id: 'src_0123456789abcdef', title: 'The bakery', material_sha256: 'a'.repeat(64), passages: 2, passages_read: 2 },
    request: EXAMPLE_REQUEST,
    written_by: { kind: 'model', model: 'claude-sonnet-5-5' },
    title: 'Bread for your party',
    title_own_words: false,
    points: [
      {
        id: 's1',
        heading: 'Order two days ahead',
        heading_own_words: false,
        statements: [statement('s1_1', 'A party order needs two days.', 'p1', 'Orders for a party need two days.', party)],
      },
      {
        id: 's2',
        heading: 'Delivery can be free',
        heading_own_words: false,
        statements: [
          statement('s2_1', 'Above 30 euros, delivery inside the town is free.', 'p2', 'Delivery is free above 30 euros, but only inside the town.', delivery),
        ],
      },
    ],
    left_out: [{ topic: 'The ovens', reason: 'The source does not describe them.' }],
    dropped: [],
    changed_by_person: false,
    approved: false,
  };
}
