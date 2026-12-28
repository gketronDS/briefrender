// A small deck with text in every place a deck can hold it, and a stand-in model that keeps
// what it is sent. hostile-prompts.test.ts plants hostile text in them, one place at a time.
import type { Deck, VisualElement } from '../../../../packages/contracts/src/deck.ts';
import { parseDeck } from '../../../../packages/contracts/src/deck.ts';
import { ZERO_USAGE, requestBody } from '../../gateway/model-gateway.ts';
import type { JsonRequest, ModelGateway, ModelReply, TextRequest } from '../../gateway/model-gateway.ts';
import { isRetryLabel } from '../narrate.ts';

function element(id: string, kind: string, content: Partial<VisualElement>): Record<string, unknown> {
  // Large enough to be featured, so its evidence reaches the narration prompt.
  return { id, kind, bbox: { x: 0, y: 0, w: 1, h: 1 }, content_hash: 'hash', ...content };
}

const PICTURE = { sha256: 'abc', media_type: 'image/png', path: 'assets/abc.png', url: 'https://example.com/a.png' };

export function fullDeck(): Deck {
  const elements = [
    element('chart', 'chart', {
      native_chart: {
        chart_type: 'BAR',
        title: 'Orders',
        categories: ['July', 'August'],
        series: [{ name: 'Shop', values: [1, 2, 'none'] }],
        x_axis: { label: 'Month' },
        y_axis: { label: 'Count' },
      },
    }),
    // A chart as a brief's slide has it: the name of its values is the unit.
    element('drawn', 'chart', {
      role: 'chart',
      native_chart: { chart_type: 'bar', title: '', categories: ['May'], series: [{ name: '', values: [3] }], y_axis: { label: 'days' } },
    }),
    element('table', 'table', { table: [['Region', 'North']] }),
    element('text', 'text', { text: 'We ship on Mondays.', fact_ids: ['fact_1'], role: 'point' }),
    // Too small to be featured: the outline prompt only counts it.
    element('small', 'text', { text: 'Page 1', bbox: { x: 0, y: 0, w: 0.01, h: 0.01 } }),
    element('code', 'code_output', { text: 'rows checked: 4', code_language: 'python' }),
    element('image', 'image', {
      raster: { ...PICTURE },
      source_ref: { part: 'slide1.xml' },
      analysis: { caption: 'A van' },
      evidence: [
        { id: 'image:text:0', kind: 'text', text: 'Van 12', locator: { place: 'label' } },
        { id: 'image:text:1', kind: 'text', text: 'North depot', locator: {} },
      ],
    }),
  ];
  return parseDeck({
    id: 'deck_1',
    source: { filename: 'orders.pptx', url: 'https://example.com/orders.pptx', viewer: { audience: 'client', outcome: 'Order in time' } },
    units: [
      {
        id: 'unit_1',
        index: 1,
        kind: 'slide',
        background: { ...PICTURE },
        element_ids: ['chart', 'drawn', 'table', 'text'],
        text_context: 'Orders per month',
        speaker_notes: 'Mention the van.',
      },
      { id: 'unit_2', index: 2, kind: 'slide', element_ids: ['code', 'image', 'small'], text_context: 'The van', speaker_notes: 'Slow down.' },
    ],
    elements: Object.fromEntries(elements.map((oneElement) => [oneElement.id, oneElement])),
  });
}

// What the stand-in model answers. A real model may repeat words from the source.
export interface ModelReplies {
  summary: string;
  outline: string;
  inventedEvidenceId: string;
}

export const ORDINARY_REPLIES: ModelReplies = { summary: 'A summary.', outline: 'A story.', inventedEvidenceId: 'none:1' };

export interface RecordingGateway extends ModelGateway {
  // The text of each request as it would go to the provider, by the request's label.
  readonly prompts: Map<string, string>;
}

export function createRecordingGateway(replies: ModelReplies = ORDINARY_REPLIES): RecordingGateway {
  const prompts = new Map<string, string>();

  function record(request: TextRequest): void {
    const body = requestBody(request);
    prompts.set(request.label, body.messages[0].content[0].text);
  }

  return {
    name: 'scripted',
    prompts,

    async sendText(request: TextRequest): Promise<ModelReply<string>> {
      record(request);
      return { value: replies.summary, usage: ZERO_USAGE, fromCache: false };
    },

    async sendJson<T>(request: JsonRequest<T>): Promise<ModelReply<T>> {
      record(request);
      // No scenes: the planner then makes one scene per slide, featuring its large elements. The
      // first narration cites two ids that do not exist, so the retry prompt is sent too.
      const outlineReply = { outline: replies.outline, scenes: [], dropped_unit_ids: [] };
      const cited = isRetryLabel(request.label) ? [] : ['none:0', replies.inventedEvidenceId];
      const narrationReply = { sentences: [{ text: 'A sentence.', evidence_refs: cited }] };
      const reply = request.stage === 'outline' ? outlineReply : narrationReply;
      return { value: request.schema.parse(reply), usage: ZERO_USAGE, fromCache: false };
    },
  };
}

// The path of every text in the deck, such as 'units.0.speaker_notes'.
export function textPaths(value: unknown, path: string[] = []): string[] {
  if (typeof value === 'string') {
    return [path.join('.')];
  }
  if (typeof value !== 'object' || value === null) {
    return [];
  }
  return Object.entries(value).flatMap(([key, child]) => textPaths(child, [...path, key]));
}

export function withTextAt(deck: Deck, path: string, text: string): Deck {
  const copy = structuredClone(deck);
  const keys = path.split('.');
  const lastKey = keys.pop() as string;
  let parent = copy as unknown as Record<string, unknown>;
  for (const key of keys) {
    parent = parent[key] as Record<string, unknown>;
  }
  parent[lastKey] = text;
  return copy;
}
