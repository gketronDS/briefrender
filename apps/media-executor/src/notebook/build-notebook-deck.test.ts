import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseDeck } from '../../../../packages/contracts/src/deck.ts';
import type { Deck, SourceUnit, VisualElement } from '../../../../packages/contracts/src/deck.ts';
import { sourceGaps } from '../../../../packages/contracts/src/source-gaps.ts';
import { drawUnit } from '../../../../packages/render/src/slide/draw-unit.ts';
import { DeckReadError } from '../errors.ts';
import { codeCell, markdownCell, notebookBytes, PNG_BASE64, printed, result, shown } from '../testing/notebook.ts';
import { buildNotebookDeck } from './build-notebook-deck.ts';

function build(cells: object[], filename = 'sales.ipynb') {
  return buildNotebookDeck(notebookBytes(cells), filename);
}

function elementsOf(deck: Deck, unit: SourceUnit): VisualElement[] {
  return unit.element_ids.map((id) => deck.elements[id] as VisualElement);
}

// 'heading: Sales | body: ...' for each part.
function outline(deck: Deck): string[] {
  return deck.units.map((unit) => elementsOf(deck, unit).map((element) => `${element.role ?? element.kind}: ${element.text ?? ''}`).join(' | '));
}

function gapCodes(deck: Deck): string[] {
  return sourceGaps(deck).map((gap) => `${gap.place}: ${gap.code}`);
}

// Every part without a picture must be drawable, or `render` would refuse the video.
function checkDrawable(deck: Deck): void {
  assert.ok(deck.brand !== undefined);
  for (const unit of deck.units.filter((candidate) => candidate.background === null)) {
    const drawn = drawUnit(elementsOf(deck, unit), deck.brand, new Map());
    assert.equal(drawn.status, 'drawn', JSON.stringify(drawn));
  }
}

const CHART = shown({ 'image/png': PNG_BASE64 });

test('a notebook becomes a title, its texts and its outputs, each under the nearest heading', () => {
  const { deck, pictures } = build([
    markdownCell('# Sales in May'),
    markdownCell('## By month\nMay was the best month.'),
    codeCell('plt.ylabel("EUR")\nplt.plot(x)', 1, [CHART]),
    codeCell('df.sum()', 2, [result({ 'text/plain': 'total  42' })]),
  ]);
  assert.deepEqual(outline(deck), ['title: Sales in May', 'heading: By month | body: May was the best month.', 'image: ', 'heading: By month | code: total  42']);
  assert.deepEqual(deck.units.map((unit) => unit.kind), ['cell', 'cell', 'cell', 'cell']);
  assert.deepEqual(gapCodes(deck), []);
  checkDrawable(deck);

  const chartUnit = deck.units[2] as SourceUnit;
  assert.equal(chartUnit.background?.sha256, pictures[0]?.ref.sha256);
  assert.equal(chartUnit.text_context, 'By month');
  assert.equal(pictures.length, 1);
  // Nothing is lost when the deck is written and read again.
  assert.deepEqual(parseDeck(JSON.parse(JSON.stringify(deck))), deck);
});

test('narration can cite a chart by its labels, and each names its cell', () => {
  const { deck } = build([codeCell('plt.ylabel("EUR")', 1, [CHART])]);
  const [chart] = elementsOf(deck, deck.units[0] as SourceUnit);
  assert.deepEqual(chart?.evidence, [
    { id: 'el_1_1:chart_label:0', kind: 'chart_label', text: 'EUR', locator: { cell: 1 } },
  ]);
  assert.deepEqual(chart?.source_ref, { cell: 1, run: 1 });
});

test('texts are marked citable; a heading above a text is not', () => {
  const { deck } = build([markdownCell('# T'), markdownCell('text'), codeCell('x', 1, [printed('1')])]);
  const citable = Object.values(deck.elements).map((element) => `${element.role}: ${element.citable === true}`);
  assert.deepEqual(citable, ['title: true', 'heading: false', 'body: true', 'heading: false', 'code: true']);
});

test('an output that may be out of date says so to the planner and in the gaps', () => {
  const { deck } = build([codeCell('x = 2', 9), codeCell('print(x)', 2, [printed('1')])]);
  assert.deepEqual(gapCodes(deck), ['cell 2: output_may_be_stale']);
  const notes = deck.units[0]?.speaker_notes ?? '';
  assert.match(notes, /^Take care: the output of cell 2 may be out of date/);
  assert.match(notes, /Code of cell 2, for context only: print\(x\)/);
});

test('a long output is cut to what a slide can show, and the cut is shown and named', () => {
  const lines = Array.from({ length: 40 }, (_, index) => `${index} ${'word '.repeat(30)}`);
  const { deck } = build([codeCell('x', 1, [printed(lines.join('\n'))])]);
  const [, output] = elementsOf(deck, deck.units[0] as SourceUnit);
  const shownLines = output?.text?.split('\n') ?? [];
  assert.equal(shownLines.length, 12);
  assert.equal(shownLines[11], '… 29 more lines');
  assert.match(shownLines[0] ?? '', /word…$/);
  assert.deepEqual(gapCodes(deck), ['cell 1: output_shortened']);
  checkDrawable(deck);
});

test('a number is never cut in the middle of an output line', () => {
  const { deck } = build([codeCell('x', 1, [printed(`${'a'.repeat(74)} 1234567890`)])]);
  const [, output] = elementsOf(deck, deck.units[0] as SourceUnit);
  assert.equal(output?.text, `${'a'.repeat(74)}…`);
});

test('emoji are dropped; a text with other signs the font lacks is left out and named', () => {
  const { deck } = build([markdownCell('Great 🎉 month'), markdownCell('売上は増えた'), codeCell('x', 1, [printed('1')])]);
  assert.deepEqual(outline(deck), ['heading: sales | body: Great month', 'heading: sales | code: 1']);
  assert.deepEqual(gapCodes(deck), ['cell 1: emoji_left_out', 'cell 2: text_not_drawable']);
  checkDrawable(deck);
});

test('a long markdown cell goes over several parts, all drawable', () => {
  const { deck } = build([markdownCell(`# ${'Long heading '.repeat(30)}\n${'A sentence that says something useful. '.repeat(120)}`)]);
  assert.ok(deck.units.length > 2);
  checkDrawable(deck);
});

test('pictures inside a text are named as left out', () => {
  assert.deepEqual(gapCodes(build([markdownCell('see ![a](attachment:a.png)')]).deck), ['cell 1: picture_left_out']);
});

function refusal(cells: object[]): DeckReadError {
  try {
    build(cells);
  } catch (error) {
    assert.ok(error instanceof DeckReadError);
    return error;
  }
  assert.fail('the notebook was not refused');
}

test('a notebook saved without outputs is refused, and the message says what to do', () => {
  const error = refusal([markdownCell('# T'), codeCell('1 + 1', null)]);
  assert.equal(error.code, 'notebook_not_run');
  assert.match(error.message, /run all its cells, save it/);
});

test('a notebook with nothing to show, or far too much, is refused', () => {
  assert.equal(refusal([]).code, 'nothing_to_show');
  assert.equal(refusal([codeCell('x', 1, [shown({ 'text/html': '<b>x</b>' })])]).code, 'nothing_to_show');
  assert.equal(refusal(Array.from({ length: 201 }, () => markdownCell('text'))).code, 'too_large');
});

test('the same picture twice is one file', () => {
  assert.equal(build([codeCell('x', 1, [CHART, CHART])]).pictures.length, 1);
});

test('the code behind a chart is context for the planner, never evidence', () => {
  const { deck } = build([codeCell('target = 0.99\nplt.plot(x)', 1, [CHART])]);
  assert.deepEqual(elementsOf(deck, deck.units[0] as SourceUnit)[0]?.evidence, []);
  assert.match(deck.units[0]?.speaker_notes ?? '', /for context only: target = 0\.99/);
});

test('with several charts in a cell, nobody can tell whose a title is, so none is evidence', () => {
  const { deck } = build([codeCell('plt.title("Revenue")\nplt.title("Losses")', 1, [CHART, CHART])]);
  assert.deepEqual(Object.values(deck.elements).flatMap((element) => element.evidence), []);
  assert.deepEqual(gapCodes(deck), ['cell 1: chart_titles_unclear']);
});

test('signs with a meaning become words, and other emoji are named as left out', () => {
  const { deck } = build([markdownCell('A ✅ B ❌ up ⬆ ➖5'), codeCell('x', 1, [printed('ok ✔ 🔴')])]);
  assert.deepEqual(outline(deck), ['heading: sales | body: A (yes) B (no) up ↑ −5', 'heading: sales | code: ok (yes)']);
  assert.deepEqual(gapCodes(deck), ['cell 2: emoji_left_out']);
  checkDrawable(deck);
});

test('a raw cell and a heading with nothing under it are named', () => {
  const { deck } = build([markdownCell('text\n## Empty\n## Used\nmore\n## Last'), { cell_type: 'raw', source: 'x' }]);
  assert.deepEqual(gapCodes(deck), ['cell 1: heading_left_out', 'cell 2: raw_cell_left_out', 'cell 1: heading_left_out']);
});

test('a refusal says why nothing could be shown', () => {
  assert.match(refusal([markdownCell('שלום')]).message, /video cannot show/);
});

test('a hostile number of cells or a very long text is refused in good time', () => {
  const start = performance.now();
  assert.equal(refusal(Array.from({ length: 50_000 }, () => codeCell('x', null))).code, 'too_large');
  assert.equal(refusal([markdownCell('Some words. '.repeat(400_000))]).code, 'too_large');
  assert.ok(performance.now() - start < 8_000);
});

test('titles are no evidence when another chart of the cell could not be used', () => {
  const { deck } = build([codeCell('plt.title("Revenue")\nplt.title("Losses")', 1, [shown({ 'image/svg+xml': '<svg/>' }), CHART])]);
  assert.deepEqual(Object.values(deck.elements).flatMap((element) => element.evidence), []);
  assert.ok(gapCodes(deck).includes('cell 1: chart_titles_unclear'));
});

test('a text under a heading that cannot be drawn does not stand under the heading before it', () => {
  const { deck } = build([markdownCell('## Costs\na\n## 売上\nb')]);
  assert.deepEqual(outline(deck), ['heading: Costs | body: a', 'heading: sales | body: b']);
});

test('a hostile number of things to name is refused, not a crash', () => {
  assert.equal(refusal([codeCell('x', 1, Array.from({ length: 200_000 }, () => ({ output_type: 'odd' })))]).code, 'too_large');
  assert.equal(refusal([markdownCell('# a\n'.repeat(500_000))]).code, 'too_large');
});

test('a chart saved only as HTML counts as a chart, so titles are no evidence', () => {
  const { deck } = build([codeCell('plt.title("Revenue")\nfig.title("Losses")', 1, [shown({ 'text/html': '<div id="chart"></div>' }), CHART])]);
  assert.deepEqual(Object.values(deck.elements).flatMap((element) => element.evidence), []);
});

test('the number of things to name is limited over all cells together', () => {
  const outputs = Array.from({ length: 900 }, () => ({ output_type: 'odd' }));
  assert.equal(refusal(Array.from({ length: 10 }, () => codeCell('x', 1, outputs))).code, 'too_large');
});
