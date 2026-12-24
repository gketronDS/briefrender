// Turns the evidence of the featured elements into questions, one per fact: the reference's
// `_deterministic_questions` and `_question_for_span`. Only table cells, chart axes and
// labelled numbers get a question. For prose the reference needs a model, so prose is
// skipped here.
import type { EvidenceSpan, VisualElement } from '../../../packages/contracts/src/deck.ts';
import type { VideoPlan } from '../../../packages/contracts/src/video-plan.ts';
import { numbersIn } from './fact-check-text.ts';
import { isPlainObject, pythonGet, pythonRepr, pythonStrip, pythonTruthy } from './python-text.ts';

export interface EvidenceQuestion {
  question: string;
  // The evidence text, which is the answer.
  expected: string;
  spanId: string;
  // The first scene that features the evidence.
  sceneId: string;
}

export function questionsFromEvidence(plan: VideoPlan): EvidenceQuestion[] {
  const questions: EvidenceQuestion[] = [];
  const askedSpanIds = new Set<string>();
  // An element's evidence gives the same questions in every scene, and only the first scene
  // to feature it counts, so a second visit could add nothing.
  const visitedElementIds = new Set<string>();

  for (const scene of plan.scenes) {
    for (const elementId of scene.element_ids) {
      if (visitedElementIds.has(elementId) || !Object.hasOwn(plan.elements, elementId)) {
        continue;
      }
      visitedElementIds.add(elementId);
      const element = plan.elements[elementId] as VisualElement;
      const headers = tableHeaders(element.table ?? []);
      for (const span of element.evidence) {
        if (askedSpanIds.has(span.id)) {
          continue;
        }
        const question = questionForSpan(headers, span);
        if (question === null) {
          continue;
        }
        askedSpanIds.add(span.id);
        questions.push({ question, expected: span.text, spanId: span.id, sceneId: scene.id });
      }
    }
  }
  return questions;
}

function questionForSpan(headers: TableHeaders, span: EvidenceSpan): string | null {
  if (span.kind === 'table_cell') {
    return tableCellQuestion(headers, span.locator);
  }
  if (span.kind === 'axis') {
    return axisQuestion(span.locator);
  }
  return labelledNumberQuestion(span);
}

// The trimmed header of each row and column, or null where it is blank. Worked out once per
// table, since every cell needs two of them.
interface TableHeaders {
  // The first cell of each row.
  ofRows: (string | null)[];
  // The cells of the first row.
  ofColumns: (string | null)[];
}

function tableHeaders(table: string[][]): TableHeaders {
  return {
    ofRows: table.map((row) => headerName(row[0])),
    ofColumns: (table[0] ?? []).map((cell) => headerName(cell)),
  };
}

function tableCellQuestion(headers: TableHeaders, locator: Record<string, unknown>): string | null {
  const row = pythonGet(locator, 'row');
  const column = pythonGet(locator, 'col');
  // The locator holds either the header itself or a position in the table.
  const rowHeader = headerName(row) ?? headerAt(headers.ofRows, position(row));
  const columnHeader = headerName(column) ?? headerAt(headers.ofColumns, position(column));

  if (rowHeader !== null && columnHeader !== null) {
    return `What is ${rowHeader}/${columnHeader}?`;
  }
  const onlyHeader = rowHeader ?? columnHeader;
  return onlyHeader === null ? null : `What is ${onlyHeader}?`;
}

function headerName(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null;
  }
  const name = pythonStrip(value);
  return name === '' ? null : name;
}

// Python counts True and False as the integers 1 and 0. A negative or fractional position
// finds no cell, because JavaScript has no array item there.
function position(value: unknown): number | null {
  if (typeof value === 'boolean') {
    return value ? 1 : 0;
  }
  return typeof value === 'number' ? value : null;
}

function headerAt(headers: (string | null)[], index: number | null): string | null {
  return index === null ? null : (headers[index] ?? null);
}

function axisQuestion(locator: Record<string, unknown>): string {
  const axis = Object.hasOwn(locator, 'axis') ? pythonStrip(locatorText(locator.axis)) : '';
  return axis === '' ? 'What does the axis measure?' : `What does the ${axis} axis measure?`;
}

const LABEL_KEYS = ['label', 'metric', 'series', 'name'] as const;

// The first of the keys that has a value names the number, even when that name turns out to
// be blank. A chart's `series` is an index, and Python treats 0 as no value: the first
// series of a chart is never asked about, and the second is asked about as "1".
function labelledNumberQuestion(span: EvidenceSpan): string | null {
  const labelKey = LABEL_KEYS.find((key) => pythonTruthy(pythonGet(span.locator, key)));
  if (labelKey === undefined) {
    return null;
  }
  const label = pythonStrip(locatorText(span.locator[labelKey]));
  if (label === '' || numbersIn(span.text).length === 0) {
    return null;
  }
  const period = pythonGet(span.locator, 'period');
  return pythonTruthy(period) ? `What was ${label} in ${locatorText(period)}?` : `What was ${label}?`;
}

// Python's `str(value)` for a value read from JSON. python-text.ts writes every number as a
// Python float ('2019.0'), which is right for chart values. The numbers in a locator are
// positions and years, which Python reads as integers ('2019'). JSON.parse cannot tell 2019
// from 2019.0, so a whole number is taken for an integer here.
function locatorText(value: unknown): string {
  return typeof value === 'string' ? value : locatorRepr(value);
}

function locatorRepr(value: unknown): string {
  if (Number.isSafeInteger(value)) {
    return String(value);
  }
  if (Array.isArray(value)) {
    const items = value.map((item) => locatorRepr(item));
    return `[${items.join(', ')}]`;
  }
  if (isPlainObject(value)) {
    const members = Object.entries(value).map(([key, member]) => `${pythonRepr(key)}: ${locatorRepr(member)}`);
    return `{${members.join(', ')}}`;
  }
  return pythonRepr(value);
}
