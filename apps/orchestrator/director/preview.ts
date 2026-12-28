// The cost preview an owner sees, and must confirm by its digest, before any paid run.
//
// It runs the real planning code (planDeck) against the sizing stand-in, which answers
// every request with the longest reply that can still change a later prompt. Twice:
//   - with one-byte filler text ('x'): the requests a typical run sends first, for the
//     "Estimate" figures;
//   - with four-byte filler text (the widest UTF-8 character): every request a run can
//     send, at its largest, for the "At most" figures, the size check and the digest.
//
// Why the second run is a ceiling: normalisation never makes more scenes than units, each
// unit and element lands in at most one scene, featured elements come only from a scene's
// primary unit, model text reaches later prompts only through the outline (cut at 1000
// characters) and the analysis digests (cut at 400), the sizing replies fill those caps
// with the widest character, and every scene retries at most once. Merging units can only
// lower the total. One exception: a retry prompt repeats the unknown ids the model cited,
// which no preview can know. The budget guard checks every real request against what is
// left of the approval, so such a run stops with `over_approved_budget` instead of
// overspending.
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';
import type * as z from 'zod';
import type { Deck } from '../../../packages/contracts/src/deck.ts';
import { canonicalJson, sha256Hex } from '../gateway/model-gateway.ts';
import type { MessagesRequestBody, PlanStage } from '../gateway/model-gateway.ts';
import { PRICE_TABLE, costUsd, priceFor } from '../gateway/model-prices.ts';
import type { ModelPrice, PriceTable } from '../gateway/model-prices.ts';
import { MAX_REQUEST_INPUT_TOKENS, ceilingCostUsd, estimateInputTokens, maxInputTokens } from '../gateway/token-estimate.ts';
import { CHART_ONELINER_PROMPT_TEMPLATE, TABLE_SUMMARY_PROMPT_TEMPLATE } from './annotate.ts';
import { NARRATION_PROMPT_TEMPLATE, NARRATION_RETRY_SUFFIX_TEMPLATE, NARRATION_VIEWER_TEMPLATE, NarrationReplySchema } from './narrate.ts';
import { OUTLINE_PROMPT_TEMPLATE, OUTLINE_VIEWER_TEMPLATE, OutlineReplySchema } from './outline.ts';
import { AUDIENCE_WORDS } from './viewer.ts';
import { planDeck } from './plan-deck.ts';
import { PlanError } from './plan-errors.ts';
import { DEFAULT_STAGE_MODELS } from './plan-settings.ts';
import type { PlanSettings } from './plan-settings.ts';
import { ORDINARY_TEXT_FILLER, WIDEST_TEXT_FILLER, createSizingGateway } from './sizing-gateway.ts';
import type { SizedRequest } from './sizing-gateway.ts';

export const PREVIEW_FORMAT = 'briefrender-plan-preview/1';

// How many tokens a typical reply uses, for the estimate only. "At most" counts every
// reply at its full max_tokens.
export const EXPECTED_OUTPUT_TOKENS: Readonly<Record<PlanStage, number>> = { annotate: 50, outline: 600, narration: 150 };

const PLAN_STAGES: readonly PlanStage[] = ['annotate', 'outline', 'narration'];

export interface StagePreview {
  stage: PlanStage;
  model: string;
  maxTokens: number;
  // First attempts: the requests a run sends when no narration needs a retry.
  requests: number;
  // Every request a run can send, retries included.
  maxRequests: number;
  inputTokensEstimate: number;
  expectedCostUsd: number;
  maxCostUsd: number;
}

export interface RunPreview {
  deckId: string;
  unitCount: number;
  elementCount: number;
  stages: StagePreview[];
  maxRequests: number;
  expectedCostUsd: number;
  // The approved ceiling: the sum of the stages' ceilings rounded up to 4 decimals, exactly
  // as printed and as written into the digest.
  maxCostUsd: number;
  // The annotation requests, exactly as a run sends them (they depend only on the deck).
  knownRequests: MessagesRequestBody[];
  // 64 hex characters; a paid run must be confirmed with it.
  digest: string;
}

// The amount rounded up to 4 decimals. Multiplying by 10,000 can land a hair below a whole
// number in floating point, so the result is checked and stepped up once if it came out low.
function roundUpToFourDecimals(amountUsd: number): number {
  const rounded = Number((Math.ceil(amountUsd * 10_000) / 10_000).toFixed(4));
  if (rounded >= amountUsd) {
    return rounded;
  }
  return Number((rounded + 0.0001).toFixed(4));
}

// Every request the planner sends when the sizing stand-in answers with this filler.
async function sizingRun(deck: Deck, settings: PlanSettings, fillerCharacter: string): Promise<SizedRequest[]> {
  const gateway = createSizingGateway(deck, fillerCharacter);
  await planDeck(deck, gateway, settings);
  return gateway.sent;
}

function refuseTooLargeRequests(widestRequests: SizedRequest[]): void {
  for (const request of widestRequests) {
    const inputTokens = maxInputTokens(request.body);
    if (inputTokens > MAX_REQUEST_INPUT_TOKENS) {
      throw new PlanError(
        'too_large',
        `This deck is too large to plan: the ${request.stage} request for ${request.label} could be up to ` +
          `${tokenCount(inputTokens)} tokens, and the limit is ${tokenCount(MAX_REQUEST_INPUT_TOKENS)}. ` +
          'Split the deck into smaller decks.',
      );
    }
  }
}

function previewStage(
  stage: PlanStage,
  settings: PlanSettings,
  ordinaryRequests: SizedRequest[],
  widestRequests: SizedRequest[],
  table: PriceTable,
): StagePreview {
  const { model, maxTokens } = settings[stage];
  const firstAttempts = ordinaryRequests.filter((request) => request.stage === stage && !request.retry);
  const everyRequest = widestRequests.filter((request) => request.stage === stage);

  let inputTokensEstimate = 0;
  let expectedCostUsd = 0;
  for (const request of firstAttempts) {
    const inputTokens = estimateInputTokens(request.body);
    const expectedUsage = { inputTokens, outputTokens: EXPECTED_OUTPUT_TOKENS[stage], cacheReadTokens: 0, cacheWriteTokens: 0 };
    inputTokensEstimate += inputTokens;
    expectedCostUsd += costUsd(model, expectedUsage, table);
  }

  let maxCostUsd = 0;
  for (const request of everyRequest) {
    maxCostUsd += ceilingCostUsd(request.body, table);
  }

  return {
    stage,
    model,
    maxTokens,
    requests: firstAttempts.length,
    maxRequests: everyRequest.length,
    inputTokensEstimate,
    expectedCostUsd,
    maxCostUsd,
  };
}

// The JSON Schema a request sends for this reply schema (as requestBody builds it).
function jsonSchemaOf(schema: z.ZodType): Record<string, unknown> {
  return zodOutputFormat(schema).schema;
}

// The price entries of the models the settings use, by model id.
function pricesOfModelsUsed(settings: PlanSettings, table: PriceTable): Record<string, ModelPrice> {
  const prices: Record<string, ModelPrice> = {};
  for (const stage of PLAN_STAGES) {
    const model = settings[stage].model;
    prices[model] = priceFor(model, table);
  }
  return prices;
}

// Everything that decides what a run may send and spend. A real run recomputes this and
// refuses a digest that differs from the one the owner confirmed.
function previewDigest(
  deck: Deck,
  settings: PlanSettings,
  knownRequests: MessagesRequestBody[],
  maxRequests: number,
  maxCostUsd: number,
  table: PriceTable,
): string {
  const templates = [
    CHART_ONELINER_PROMPT_TEMPLATE,
    TABLE_SUMMARY_PROMPT_TEMPLATE,
    OUTLINE_PROMPT_TEMPLATE,
    NARRATION_PROMPT_TEMPLATE,
    NARRATION_RETRY_SUFFIX_TEMPLATE,
    OUTLINE_VIEWER_TEMPLATE,
    NARRATION_VIEWER_TEMPLATE,
    ...AUDIENCE_WORDS,
  ];
  const digestInput = {
    format: PREVIEW_FORMAT,
    deck_sha256: sha256Hex(canonicalJson(deck)),
    settings,
    templates_sha256: sha256Hex(templates.join('\u0000')),
    reply_schemas: { OutlineResponse: jsonSchemaOf(OutlineReplySchema), NarrationResponse: jsonSchemaOf(NarrationReplySchema) },
    known_requests: knownRequests,
    max_requests: maxRequests,
    // Already rounded to 4 decimals (previewPlanRun); written as that text.
    max_cost_usd: maxCostUsd.toFixed(4),
    prices: { read_on: table.readOn, models: pricesOfModelsUsed(settings, table) },
  };
  return sha256Hex(canonicalJson(digestInput));
}

export async function previewPlanRun(deck: Deck, settings: PlanSettings, table: PriceTable = PRICE_TABLE): Promise<RunPreview> {
  // An unpriced model is refused before anything else: its cost could not be bounded.
  for (const stage of PLAN_STAGES) {
    priceFor(settings[stage].model, table);
  }

  // planDeck makes the deck and settings checks first, in both runs.
  const ordinaryRequests = await sizingRun(deck, settings, ORDINARY_TEXT_FILLER);
  const widestRequests = await sizingRun(deck, settings, WIDEST_TEXT_FILLER);
  refuseTooLargeRequests(widestRequests);

  const stages = PLAN_STAGES.map((stage) => previewStage(stage, settings, ordinaryRequests, widestRequests, table));
  const maxRequests = widestRequests.length;
  const expectedCostUsd = stages.reduce((sum, stage) => sum + stage.expectedCostUsd, 0);
  const sumOfCeilingsUsd = stages.reduce((sum, stage) => sum + stage.maxCostUsd, 0);
  // The approved ceiling is the number the owner sees: rounded up (never down) to the 4
  // decimals the preview prints, then used unchanged in the digest and by the budget guard.
  const maxCostUsd = roundUpToFourDecimals(sumOfCeilingsUsd);
  // Annotation prompts are built from the deck alone, so they are the same in both runs.
  const knownRequests = widestRequests.filter((request) => request.stage === 'annotate').map((request) => request.body);

  return {
    deckId: deck.id,
    unitCount: deck.units.length,
    elementCount: Object.keys(deck.elements).length,
    stages,
    maxRequests,
    expectedCostUsd,
    maxCostUsd,
    knownRequests,
    digest: previewDigest(deck, settings, knownRequests, maxRequests, maxCostUsd, table),
  };
}

// ── Printing ─────────────────────────────────────────────────────────────────

const TABLE_HEADER = 'Stage      Model               Requests  Input tok (est.)  Estimate   At most';
// Where each column starts in the header: Stage, Model, Requests, Input tok, Estimate, At most.
const COLUMN_STARTS = [0, 11, 31, 41, 59, 70];

// One table row: each cell starts where its column starts in the header. A cell too wide
// for its column pushes the next one along, with two spaces between them; later cells
// line up again as soon as there is room.
function tableRow(cells: string[]): string {
  let row = '';
  for (const [index, cell] of cells.entries()) {
    const columnStart = COLUMN_STARTS[index] ?? 0;
    if (index > 0) {
      row = row.length + 2 > columnStart ? `${row}  ` : row.padEnd(columnStart);
    }
    row += cell;
  }
  return row;
}

function dollars(amount: number): string {
  return `$${amount.toFixed(4)}`;
}

function tokenCount(count: number): string {
  return count.toLocaleString('en-US');
}

function stageRow(stage: StagePreview): string {
  const requests = stage.requests === stage.maxRequests ? `${stage.requests}` : `${stage.requests} (up to ${stage.maxRequests})`;
  return tableRow([
    stage.stage,
    stage.model,
    requests,
    tokenCount(stage.inputTokensEstimate),
    dollars(stage.expectedCostUsd),
    dollars(stage.maxCostUsd),
  ]);
}

function totalRow(preview: RunPreview): string {
  const requests = preview.stages.reduce((sum, stage) => sum + stage.requests, 0);
  const inputTokens = preview.stages.reduce((sum, stage) => sum + stage.inputTokensEstimate, 0);
  return tableRow([
    'Total',
    '',
    `${requests} (up to ${preview.maxRequests})`,
    tokenCount(inputTokens),
    dollars(preview.expectedCostUsd),
    dollars(preview.maxCostUsd),
  ]);
}

// The command that runs what was previewed. A model flag is added only for a stage whose
// model differs from the default (the command has no flags for the other settings).
// The folder as one shell word, so the printed command can be pasted as it is. A path of
// plain characters is left alone; any other is put in single quotes, where the shell
// takes every character literally (a quote inside is written as '\'').
const PLAIN_SHELL_WORD = /^[A-Za-z0-9_./:@%+=,-]+$/;

export function shellWord(text: string): string {
  if (PLAIN_SHELL_WORD.test(text)) {
    return text;
  }
  const escapedQuotes = text.replaceAll("'", "'\\''");
  return `'${escapedQuotes}'`;
}

function runCommand(preview: RunPreview, deckFolder: string, replace: boolean): string {
  const parts = [`To run it: npm run cli -- plan ${shellWord(deckFolder)} --confirm-cost ${preview.digest}`];
  for (const stage of preview.stages) {
    if (stage.model !== DEFAULT_STAGE_MODELS[stage.stage].model) {
      parts.push(`--${stage.stage}-model ${stage.model}`);
    }
  }
  if (replace) {
    parts.push('--replace');
  }
  return parts.join(' ');
}

export function formatPreview(
  preview: RunPreview,
  deckFolder: string,
  table: PriceTable = PRICE_TABLE,
  // Whether the run may replace a plan that a person changed.
  options: { replace: boolean } = { replace: false },
): string[] {
  return [
    `Plan preview for ${preview.deckId} (${preview.unitCount} slides, ${preview.elementCount} elements). Nothing has been sent.`,
    TABLE_HEADER,
    ...preview.stages.map((stage) => stageRow(stage)),
    totalRow(preview),
    "Estimates count one token per 3 bytes; they are not Anthropic's count.",
    '"At most" counts one token per byte and every reply at full length. A run is stopped before it can cost more.',
    'Narration requests depend on the outline, so they are bounded, not listed.',
    `Prices: ${table.source}.`,
    runCommand(preview, deckFolder, options.replace),
    `Digest: ${preview.digest}`,
  ];
}
