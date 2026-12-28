// What proposing a story may cost, worked out without sending anything. "At most" adds up every
// request the step can make, each at its largest and with the longest reply; the budget guard
// holds the run to it. The digest covers all that decides what is sent and spent, so an approval
// for one source, outcome or price never counts for another.
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';
import type { SourceMaterial } from '../../../packages/contracts/src/source-material.ts';
import type { StoryRequest } from '../../../packages/contracts/src/story.ts';
import type { StageSettings } from '../director/plan-settings.ts';
import { canonicalJson, requestBody, sha256Hex } from '../gateway/model-gateway.ts';
import type { MessagesRequestBody } from '../gateway/model-gateway.ts';
import { PRICE_TABLE, costUsd, priceFor } from '../gateway/model-prices.ts';
import type { PriceTable } from '../gateway/model-prices.ts';
import { ceilingCostUsd, estimateInputTokens } from '../gateway/token-estimate.ts';
import { partsThatFit, passagesBlock, selectRequests } from './passage-block.ts';
import { proposePrompt, proposeRequest, retrySuffixOf } from './propose-story.ts';
import { checkRequestFor } from './second-reading.ts';
import { MAX_CLAIMS_BYTES, MAX_MATERIAL_BYTES, MAX_PREVIOUS_STORY_BYTES, MAX_PROBLEMS_BYTES } from './story-limits.ts';
import type { StorySettings } from './story-limits.ts';
import { STORY_PROMPTS, StoryCheckReplySchema, StoryProposeReplySchema, StorySelectReplySchema } from './story-prompts.ts';

export const STORY_PREVIEW_FORMAT = 'briefrender-story-preview/1';

// What a usual run uses, for the estimate only: the tokens of each reply, and the size of the
// claims that the second reading gets. A second proposal is counted in "at most" only.
const USUAL_OUTPUT_TOKENS = { select: 300, propose: 1_800, check: 700 } as const;
const USUAL_CLAIMS_BYTES = 12_000;

export interface StoryPreview {
  passages: number;
  // How many of them the writer sees at once at most; null when a model first picks from them.
  passagesRead: number | null;
  expectedCostUsd: number;
  // Rounded up to 4 decimals, exactly as it is shown, approved and enforced.
  maxCostUsd: number;
  maxRequests: number;
  models: string[];
  priceSource: string;
  // 64 hexadecimal characters; a paid run must be confirmed with it.
  digest: string;
}

export function previewStory(material: SourceMaterial, request: StoryRequest, settings: StorySettings, table: PriceTable = PRICE_TABLE): StoryPreview {
  const parts = partsThatFit(material.passages);
  const isReadAtOnce = parts.length === 1;
  const selecting = isReadAtOnce ? [] : selectRequests(parts, request, settings.select).map(requestBody);
  // What will be picked is not known; it can fill the room and no more.
  const passages = isReadAtOnce ? passagesBlock(material.passages) : filler(MAX_MATERIAL_BYTES);
  const prompt = proposePrompt(material, request, passages);
  const proposing = requestBody(proposeRequest(prompt, settings.propose, false));
  const largestRetry = prompt + retrySuffixOf(filler(MAX_PREVIOUS_STORY_BYTES), filler(MAX_PROBLEMS_BYTES));
  const retrying = requestBody(proposeRequest(largestRetry, settings.propose, true));
  const largestCheck = checkBody(MAX_CLAIMS_BYTES, settings.check);

  const bodies = [...selecting, proposing, retrying, largestCheck];
  const maxCostUsd = roundedUp(sum(bodies.map((body) => ceilingCostUsd(body, table))));
  const expectedCostUsd = sum([
    ...selecting.map((body) => expectedCost(body, USUAL_OUTPUT_TOKENS.select, table)),
    expectedCost(proposing, USUAL_OUTPUT_TOKENS.propose, table),
    expectedCost(checkBody(USUAL_CLAIMS_BYTES, settings.check), USUAL_OUTPUT_TOKENS.check, table),
  ]);
  const models = [...new Set(bodies.map((body) => body.model))];
  const digest = sha256Hex(
    canonicalJson({
      format: STORY_PREVIEW_FORMAT,
      material_sha256: materialSha256(material),
      request,
      settings,
      prompts: STORY_PROMPTS,
      reply_schemas: [StorySelectReplySchema, StoryProposeReplySchema, StoryCheckReplySchema].map((schema) => zodOutputFormat(schema).schema),
      requests: bodies,
      max_cost_usd: maxCostUsd.toFixed(4),
      prices: { read_on: table.readOn, models: Object.fromEntries(models.map((model) => [model, priceFor(model, table)])) },
    }),
  );
  return {
    passages: material.passages.length,
    passagesRead: isReadAtOnce ? material.passages.length : null,
    expectedCostUsd,
    maxCostUsd,
    maxRequests: bodies.length,
    models,
    priceSource: table.source,
    digest,
  };
}

export function materialSha256(material: SourceMaterial): string {
  // Through JSON, because a field that is absent and one that is undefined are the same here.
  return sha256Hex(canonicalJson(JSON.parse(JSON.stringify(material))));
}

function filler(bytes: number): string {
  return 'x'.repeat(bytes);
}

function checkBody(claimsBytes: number, settings: StageSettings): MessagesRequestBody {
  return requestBody(checkRequestFor(filler(claimsBytes), settings));
}

function expectedCost(body: MessagesRequestBody, outputTokens: number, table: PriceTable): number {
  return costUsd(body.model, { inputTokens: estimateInputTokens(body), outputTokens, cacheReadTokens: 0, cacheWriteTokens: 0 }, table);
}

function sum(amounts: readonly number[]): number {
  return amounts.reduce((total, amount) => total + amount, 0);
}

function roundedUp(amountUsd: number): number {
  const rounded = Number((Math.ceil(amountUsd * 10_000) / 10_000).toFixed(4));
  // Floating point can land a hair low.
  return rounded >= amountUsd ? rounded : Number((rounded + 0.0001).toFixed(4));
}
