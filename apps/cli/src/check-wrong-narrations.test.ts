// Nine wrong narrations that cite nothing and that the word matching lets through. The check
// cannot find them, so what it prints must not let a reader think it looked.
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { parseDeck } from '../../../packages/contracts/src/deck.ts';
import { annotateDeck } from '../../orchestrator/director/annotate.ts';
import { ZERO_USAGE } from '../../orchestrator/gateway/model-gateway.ts';
import type { ModelGateway } from '../../orchestrator/gateway/model-gateway.ts';
import { runCheckCommand } from './check-command.ts';

const RESULT_LINE = 'Fact check: no unsupported claim found by word matching. This check does not verify numbers, labels or years.';

const scratch = await mkdtemp(join(tmpdir(), 'briefrender-wrong-narrations-'));
after(() => rm(scratch, { recursive: true, force: true }));

const gateway: ModelGateway = {
  name: 'scripted',
  sendText: async () => ({ value: 'A summary.', usage: ZERO_USAGE, fromCache: false }),
  sendJson: async () => assert.fail('annotating never asks for JSON'),
};

type ElementContent = { kind: string; text?: string; table?: string[][]; native_chart?: Record<string, unknown> };

// One scene that features one element of the deck, with the evidence the plan step gives it.
async function checkNarration(content: ElementContent, narration: string): Promise<{ exitCode: number; lines: string[] }> {
  const element = { id: 'e', bbox: { x: 0, y: 0, w: 1, h: 1 }, content_hash: 'h', ...content };
  const deck = parseDeck({ id: 'd', source: {}, units: [], elements: { e: element } });
  const annotated = await annotateDeck(deck, gateway, { model: 'none', maxTokens: 1 });
  const scene = { id: 'scn_01', source_unit_id: 'u', element_ids: ['e'], narration: { text: narration }, duration: 5 };
  const plan = { id: 'p', job_id: 'j', deck_id: 'd', total_duration: 5, scenes: [scene], elements: annotated.elements };
  const folder = await mkdtemp(join(scratch, 'job-'));
  await writeFile(join(folder, 'deck.json'), JSON.stringify(deck));
  await writeFile(join(folder, 'plan.json'), JSON.stringify(plan));

  let printed = '';
  const output = { write: (text: string) => (printed += text) };
  const exitCode = await runCheckCommand([folder], { stdout: output, stderr: output });
  return { exitCode, lines: printed.split('\n') };
}

const growth: ElementContent = { kind: 'text', text: 'Revenue grew 12% in 2023 to $4.2M' };
const share: ElementContent = { kind: 'text', text: 'Mobile holds a 45% share of orders' };
const churn: ElementContent = { kind: 'text', text: 'Churn fell to 2%' };
const sales: ElementContent = { kind: 'table', table: [['Region', 'Sales'], ['EMEA', '120'], ['APAC', '340']] };
const oneSeries: ElementContent = {
  kind: 'chart',
  native_chart: { chart_type: 'bar', categories: ['Q1', 'Q2', 'Q3', 'Q4'], series: [{ name: 'Revenue', values: [10, 20, 30, 40] }] },
};

const WRONG_NARRATIONS: [name: string, content: ElementContent, narration: string][] = [
  ['a wrong number', growth, 'Revenue grew 21% in 2023 to $4.2M.'],
  ['a one-series chart with every value wrong', oneSeries, 'Revenue was 70 in Q1, 80 in Q2, 90 in Q3 and 95 in Q4.'],
  ['swapped labels', sales, 'Sales by Region were 340 in EMEA and 120 in APAC.'],
  ['a wrong year', growth, 'Revenue grew 12% in 2019 to $4.2M.'],
  ['a share told as growth', share, 'Mobile orders grew 45%.'],
  ['a share told as growth, in closer words', share, 'Mobile share of orders grew 45%.'],
  ['a reversed meaning', churn, 'Churn never fell to 2%.'],
  ['billions for millions', growth, 'Revenue grew 12% in 2023 to $4.2B.'],
  ['a true clause with an invented reason', growth, 'Revenue grew 12% in 2023 to $4.2M because of our lunar expansion.'],
];

for (const [name, content, narration] of WRONG_NARRATIONS) {
  test(`does not claim to have verified ${name}`, async () => {
    const { exitCode, lines } = await checkNarration(content, narration);
    // The exit code follows the reference's verdict, which is a pass.
    assert.equal(exitCode, 0, lines.join('\n'));
    assert.ok(lines.includes(RESULT_LINE), lines.join('\n'));
    assert.ok(!lines.some((line) => /passed/i.test(line)), lines.join('\n'));
  });
}
