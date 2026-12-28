// What a slide with no picture shows. Such a slide is drawn from its elements when the video is
// compiled, so the elements are the only place its texts are stored. Everything else that needs
// those texts (the drawing, the planner's evidence, a unit's text context) asks here.
import { z } from 'zod';
import { FactSchema, ViewerSchema } from './brief.ts';
import type { Viewer } from './brief.ts';
import type { Deck, VisualElement } from './deck.ts';
import { quoted } from './printable-text.ts';

// The chart data that can be drawn: one series of bars, none below zero, with the unit as the
// label of the y axis. `annotate-chart.ts` reads the same fields as evidence.
export const DrawnChartSchema = z.looseObject({
  categories: z.array(z.string().max(200)).min(1).max(12),
  series: z.array(z.looseObject({ values: z.array(z.number().min(0).max(1e15)).min(1).max(12) })).length(1),
  y_axis: z.looseObject({ label: z.string().max(200) }).optional(),
});

export interface DrawnChart {
  unit: string | null;
  categories: string[];
  // As many as there are categories.
  values: number[];
}

// Null when the element has no chart data, or data that cannot be drawn.
export function readDrawnChart(element: VisualElement): DrawnChart | null {
  const parsed = DrawnChartSchema.safeParse(element.native_chart);
  if (!parsed.success) {
    return null;
  }
  const { categories, series, y_axis } = parsed.data;
  const values = series[0]?.values ?? [];
  if (values.length !== categories.length) {
    return null;
  }
  return { unit: y_axis?.label ?? null, categories, values };
}

// The text drawn above a bar.
export function chartValueText(value: number): string {
  return String(value);
}

// Every text the element shows, in reading order.
export function shownTexts(element: VisualElement): string[] {
  if (element.role === 'chart') {
    const chart = readDrawnChart(element);
    if (chart === null) {
      return [];
    }
    const columns = chart.values.flatMap((value, index) => [chartValueText(value), chart.categories[index] ?? '']);
    return chart.unit === null ? columns : [chart.unit, ...columns];
  }
  const text = element.text === null ? [] : [element.text];
  return element.code_language === undefined ? text : [element.code_language, ...text];
}

// --- facts ---------------------------------------------------------------------

export interface DeckFacts {
  // Only elements that cite at least one fact the deck defines (once), each with those facts.
  factIdsByElementId: Map<string, string[]>;
  // Citations that do not count, one plain sentence each: they lead to no fact, or to several.
  problems: string[];
}

// Who the video is for, from `source.viewer`. Null without one; `isUnreadable` when there is one
// that no brief could have written.
export function readDeckViewer(deck: Deck): { viewer: Viewer | null; isUnreadable: boolean } {
  if (deck.source.viewer === undefined) {
    return { viewer: null, isUnreadable: false };
  }
  const reading = ViewerSchema.safeParse(deck.source.viewer);
  return reading.success ? { viewer: reading.data, isUnreadable: false } : { viewer: null, isUnreadable: true };
}

// What a brief's deck keeps in `source.facts`.
export const FactListSchema = z.array(FactSchema).max(200);

// Which facts back which element. The facts, with their sources, are in `source.facts`.
export function readDeckFacts(deck: Deck): DeckFacts {
  const factIdsByElementId = new Map<string, string[]>();
  const citingElements = Object.values(deck.elements).filter((element) => (element.fact_ids ?? []).length > 0);
  if (citingElements.length === 0) {
    return { factIdsByElementId, problems: [] };
  }
  const facts = FactListSchema.safeParse(deck.source.facts ?? []);
  if (!facts.success) {
    return { factIdsByElementId, problems: ['The facts in deck.json cannot be read, so no citation counts.'] };
  }

  const definedIds = new Set<string>();
  const repeatedIds = new Set<string>();
  for (const fact of facts.data) {
    if (definedIds.has(fact.id)) {
      repeatedIds.add(fact.id);
    }
    definedIds.add(fact.id);
  }
  const isUsable = (factId: string) => definedIds.has(factId) && !repeatedIds.has(factId);
  const problems: string[] = [];
  for (const element of citingElements) {
    const citedIds = element.fact_ids ?? [];
    const usableIds = citedIds.filter(isUsable);
    if (usableIds.length > 0) {
      factIdsByElementId.set(element.id, usableIds);
    }
    for (const factId of citedIds.filter((id) => !isUsable(id))) {
      const reason = repeatedIds.has(factId) ? 'defines more than once' : 'does not define';
      problems.push(`Element ${quoted(element.id)} cites the fact ${quoted(factId)}, which deck.json ${reason}.`);
    }
  }
  return { factIdsByElementId, problems };
}
