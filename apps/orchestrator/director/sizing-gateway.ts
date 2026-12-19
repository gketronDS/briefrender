// The preview's measuring stand-in. It is never offered to users: the preview runs the real
// planning code against it to see the requests a run would send, and its replies are built
// to make those requests as large and as many as a real run's can be (see preview.ts for
// why that gives a ceiling). It never touches the network.
import type { Deck } from '../../../packages/contracts/src/deck.ts';
import { ZERO_USAGE, requestBody } from '../gateway/model-gateway.ts';
import type {
  JsonRequest,
  MessagesRequestBody,
  ModelGateway,
  ModelReply,
  PlanStage,
  TextRequest,
} from '../gateway/model-gateway.ts';
import type { NarrationReply } from './narrate.ts';
import type { OutlineReply } from './outline.ts';

// Model-written text is made of one repeated character. 'x' is one byte in UTF-8, as most
// English text is; the preview's estimate uses it. U+1D465 (𝑥, mathematical italic x) is
// four bytes, the most any character takes, so text made of it is the largest text of
// that length; the preview's "at most" figures use it. Both are printable in Python and
// in Node, so no repr escapes them into something longer or shorter.
export const ORDINARY_TEXT_FILLER = 'x';
export const WIDEST_TEXT_FILLER = '\u{1D465}';

// A text reply (an annotation summary) is 400 characters: the analysis digest that later
// prompts carry is cut at 400, so a longer summary could not make them longer.
const TEXT_REPLY_LENGTH = 400;
// The outline is cut at 1000 characters where the narration prompt carries it.
const OUTLINE_REPLY_LENGTH = 1000;
// An evidence id no deck has, so every scene's first narration reply forces the retry.
const UNKNOWN_EVIDENCE_ID = 'sizing:unknown';

export interface SizedRequest {
  stage: PlanStage;
  label: string;
  // A narration retry (a scene's second request).
  retry: boolean;
  body: MessagesRequestBody;
}

export interface SizingGateway extends ModelGateway {
  // Every request, in the order received, as the Messages API body a real run would send.
  readonly sent: SizedRequest[];
}

// narrate.ts labels a scene's second request '<scene id> retry'.
function isRetryLabel(label: string): boolean {
  return label.endsWith(' retry');
}

// One scene per unit, featuring all of the unit's elements: the most scenes and the most
// evidence the normalisation can keep. Nothing is dropped.
function outlineReply(deck: Deck, fillerCharacter: string): OutlineReply {
  const scenes = deck.units.map((unit) => ({
    unit_ids: [unit.id],
    featured_element_ids: [...unit.element_ids],
    summary: '',
  }));
  return { outline: fillerCharacter.repeat(OUTLINE_REPLY_LENGTH), scenes, dropped_unit_ids: [] };
}

// A first request cites an unknown id, so the scene is asked again; the retry answers with
// no sentences, so nothing more follows.
function narrationReply(isRetry: boolean, fillerCharacter: string): NarrationReply {
  if (isRetry) {
    return { sentences: [] };
  }
  return { sentences: [{ text: fillerCharacter, evidence_refs: [UNKNOWN_EVIDENCE_ID] }] };
}

export function createSizingGateway(deck: Deck, fillerCharacter: string): SizingGateway {
  const sent: SizedRequest[] = [];

  function record(request: TextRequest): SizedRequest {
    // requestBody also checks max_tokens, so a bad setting is refused at preview too.
    const sizedRequest = { stage: request.stage, label: request.label, retry: isRetryLabel(request.label), body: requestBody(request) };
    sent.push(sizedRequest);
    return sizedRequest;
  }

  return {
    name: 'sizing',
    sent,

    async sendText(request: TextRequest): Promise<ModelReply<string>> {
      record(request);
      return { value: fillerCharacter.repeat(TEXT_REPLY_LENGTH), usage: ZERO_USAGE, fromCache: false };
    },

    async sendJson<T>(request: JsonRequest<T>): Promise<ModelReply<T>> {
      const sizedRequest = record(request);
      const reply =
        request.stage === 'outline' ? outlineReply(deck, fillerCharacter) : narrationReply(sizedRequest.retry, fillerCharacter);
      // Parsed with the request's own schema, which also gives the reply the caller's type.
      return { value: request.schema.parse(reply), usage: ZERO_USAGE, fromCache: false };
    },
  };
}
