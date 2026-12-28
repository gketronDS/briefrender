// What a real run of a dataset would ask and cost at most, worked out without sending anything:
// the plan command's own preview (previewPlanRun), once per case, and the sum.
import { printableSentence } from '../../../packages/contracts/src/printable-text.ts';
import { PlanError } from '../director/plan-errors.ts';
import { defaultPlanSettings } from '../director/plan-settings.ts';
import { previewPlanRun } from '../director/preview.ts';
import type { RunPreview } from '../director/preview.ts';
import { GatewayError } from '../gateway/model-gateway.ts';
import { PRICE_TABLE } from '../gateway/model-prices.ts';
import { dollars } from '../gateway/usage-ledger.ts';
import { deckOfCase } from './case-deck.ts';
import type { EvaluationCase } from './case-schema.ts';

export interface PreviewFigures {
  // When no narration has to be asked for again, and at most.
  requests: number;
  maxRequests: number;
  models: string[];
  expectedCostUsd: number;
  maxCostUsd: number;
}

export type CasePreview =
  | ({ caseId: string; status: 'previewed' } & PreviewFigures)
  | { caseId: string; status: 'refused'; code: string; message: string };

export interface DatasetPreview {
  cases: CasePreview[];
  // The cases that could be previewed, added up.
  total: PreviewFigures;
}

export async function previewDataset(cases: EvaluationCase[]): Promise<DatasetPreview> {
  const previews: CasePreview[] = [];
  for (const evaluationCase of cases) {
    previews.push(await previewCase(evaluationCase));
  }
  return { cases: previews, total: totalOf(previews.filter((preview) => preview.status === 'previewed')) };
}

async function previewCase(evaluationCase: EvaluationCase): Promise<CasePreview> {
  const caseId = evaluationCase.id;
  const caseDeck = deckOfCase(evaluationCase);
  if (caseDeck.status === 'refused') {
    return { caseId, status: 'refused', code: caseDeck.code, message: caseDeck.message };
  }
  try {
    const preview = await previewPlanRun(caseDeck.deck, defaultPlanSettings(caseDeck.deck));
    return { caseId, status: 'previewed', ...figuresOf(preview) };
  } catch (error) {
    if (error instanceof PlanError || error instanceof GatewayError) {
      return { caseId, status: 'refused', code: error.code, message: error.message };
    }
    throw error;
  }
}

function figuresOf(preview: RunPreview): PreviewFigures {
  const usedStages = preview.stages.filter((stage) => stage.maxRequests > 0);
  return {
    requests: sum(preview.stages.map((stage) => stage.requests)),
    maxRequests: preview.maxRequests,
    models: [...new Set(usedStages.map((stage) => stage.model))],
    expectedCostUsd: preview.expectedCostUsd,
    maxCostUsd: preview.maxCostUsd,
  };
}

function totalOf(figures: PreviewFigures[]): PreviewFigures {
  return {
    requests: sum(figures.map((item) => item.requests)),
    maxRequests: sum(figures.map((item) => item.maxRequests)),
    models: [...new Set(figures.flatMap((item) => item.models))].sort(),
    expectedCostUsd: sum(figures.map((item) => item.expectedCostUsd)),
    // Each has 4 decimals already (previewPlanRun), so this only removes the noise of adding.
    maxCostUsd: Number(sum(figures.map((item) => item.maxCostUsd)).toFixed(4)),
  };
}

function sum(numbers: number[]): number {
  return numbers.reduce((total, value) => total + value, 0);
}

// ── Printing ─────────────────────────────────────────────────────────────────

const MIN_NAME_WIDTH = 12;

function row(cells: string[], nameWidth: number): string {
  const [name = '', requests = '', estimate = '', atMost = '', models = ''] = cells;
  return `${name.padEnd(nameWidth)}  ${requests.padEnd(16)}  ${estimate.padEnd(9)}  ${atMost.padEnd(9)}  ${models}`;
}

function figuresRow(name: string, figures: PreviewFigures, nameWidth: number): string {
  const requests = `${figures.requests} (up to ${figures.maxRequests})`;
  const cells = [name, requests, dollars(figures.expectedCostUsd), dollars(figures.maxCostUsd), figures.models.join(', ')];
  return row(cells, nameWidth);
}

export function previewLines(preview: DatasetPreview): string[] {
  const nameWidth = Math.max(MIN_NAME_WIDTH, ...preview.cases.map((item) => item.caseId.length));
  const caseRows = preview.cases.map((item) =>
    item.status === 'previewed'
      ? figuresRow(item.caseId, item, nameWidth)
      : `${item.caseId}: cannot be previewed (${item.code}): ${printableSentence(item.message)}`,
  );
  const refusedCount = preview.cases.filter((item) => item.status === 'refused').length;
  return [
    'What a real run of these cases would send. Nothing has been sent.',
    row(['Case', 'Requests', 'Estimate', 'At most', 'Models'], nameWidth),
    ...caseRows,
    figuresRow('Total', preview.total, nameWidth),
    ...(refusedCount > 0 ? [`The total leaves out ${refusedCount} case(s) that cannot be previewed.`] : []),
    '"At most" counts one token per byte, every reply at full length and one retry per scene.',
    `These are the normal prices, without the discount for Message Batches. Prices: ${PRICE_TABLE.source}.`,
  ];
}
