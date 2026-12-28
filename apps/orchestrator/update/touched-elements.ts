// Which parts of the slides a new brief changes, and what they said before. A part is touched when
// its slide says something else, when a fact behind it says something else, or when other facts
// stand behind it now.
import type { Fact } from '../../../packages/contracts/src/brief.ts';
import type { Deck, SourceUnit, VisualElement } from '../../../packages/contracts/src/deck.ts';
import { readDrawnChart } from '../../../packages/contracts/src/drawn-deck.ts';
import { quoted } from '../../../packages/contracts/src/printable-text.ts';
import { findDeckElement } from '../director/deck-evidence.ts';
import { hasOtherResult, saysSomethingElse } from './fact-changes.ts';
import { isTelling, mentions, numbersGone } from './old-wording.ts';
import { changedWords } from './swap-words.ts';
import type { WordSwap } from './swap-words.ts';
import { partName, showsOtherContent, shownText } from './update-deck.ts';
import type { UpdateIssue } from './update-deck.ts';

export interface TouchedElement {
  elementId: string;
  // For messages, such as 'Slide 5, point 1'.
  name: string;
  // False: the slide says the same as before, but the facts behind it do not.
  slideChanged: boolean;
  // The ids of the facts behind it, when they are not the same ones as before.
  citations: { before: string[]; after: string[] } | null;
  // The values of its facts that became another value.
  valueSwaps: WordSwap[];
  // The changed wording, or null when it cannot be told as "these words became those".
  swaps: WordSwap[] | null;
  // What it said and does not say any more. Found in a narration, it is probably out of date.
  oldWording: string[];
}

export interface TouchedInput {
  deckBefore: Deck;
  deckAfter: Deck;
  factsBefore: Fact[];
  factsAfter: Fact[];
}

export function findTouchedElements(input: TouchedInput): TouchedElement[] {
  return input.deckAfter.units.flatMap((unit) => unit.element_ids.flatMap((elementId) => touchedElement(input, unit, elementId) ?? []));
}

function touchedElement({ deckBefore, deckAfter, factsBefore, factsAfter }: TouchedInput, unit: SourceUnit, elementId: string): TouchedElement | null {
  const before = findDeckElement(deckBefore, elementId);
  const after = findDeckElement(deckAfter, elementId);
  if (before === undefined || after === undefined) {
    return null;
  }
  const citedBefore = citedFacts(before, factsBefore);
  const citedAfter = citedFacts(after, factsAfter);
  const slideChanged = showsOtherContent(before, after);
  const citations = changedCitations(before, after);
  const factsChanged = citedBefore.some((fact) => citedAfter.some((other) => other.id === fact.id && saysSomethingElse(fact, other)));
  if (!slideChanged && citations === null && !factsChanged) {
    return null;
  }

  const valueSwaps = swapsOfValues(citedBefore, citedAfter);
  const swaps = slideChanged ? swapsOfElement(before, after) : swapsOfFacts(citedBefore, citedAfter, valueSwaps);
  const phrases = (swaps ?? []).map((swap) => swap.before).filter(isTelling);
  const wordings = [...valueSwaps.map((swap) => swap.before), ...numbersGone(shownText(before), shownText(after)), ...phrases];
  const oldWording = [...new Set(wordings)].filter((words) => !mentions(words, shownText(after)));
  return { elementId, name: `Slide ${unit.index}, ${partName(deckAfter, unit, after)}`, slideChanged, citations, valueSwaps, swaps, oldWording };
}

// ── The facts behind it ──────────────────────────────────────────────────────

function citedFacts(element: VisualElement, facts: Fact[]): Fact[] {
  return facts.filter((fact) => element.fact_ids?.includes(fact.id) === true);
}

function changedCitations(before: VisualElement, after: VisualElement): TouchedElement['citations'] {
  const [idsBefore, idsAfter] = [before.fact_ids ?? [], after.fact_ids ?? []];
  const isSame = idsBefore.length === idsAfter.length && idsBefore.every((id) => idsAfter.includes(id));
  return isSame ? null : { before: idsBefore, after: idsAfter };
}

// A fact's old value and its new one. When one fact with a value took the place of another, as
// after giving a fact a new id, their values are a pair too.
function swapsOfValues(citedBefore: Fact[], citedAfter: Fact[]): WordSwap[] {
  const pairs = citedBefore.flatMap((before) => {
    const after = citedAfter.find((fact) => fact.id === before.id);
    return after === undefined ? [] : [{ before, after }];
  });
  const goneFacts = citedBefore.filter((fact) => fact.value !== undefined && !citedAfter.some((other) => other.id === fact.id));
  const newFacts = citedAfter.filter((fact) => fact.value !== undefined && !citedBefore.some((other) => other.id === fact.id));
  const [goneFact, newFact] = [goneFacts[0], newFacts[0]];
  if (goneFact !== undefined && newFact !== undefined && goneFacts.length === 1 && newFacts.length === 1) {
    pairs.push({ before: goneFact, after: newFact });
  }

  const valuesNow = new Set(citedAfter.map((fact) => String(fact.value)));
  return pairs.flatMap(({ before, after }) => {
    const hasBoth = before.value !== undefined && after.value !== undefined;
    const isGone = !valuesNow.has(String(before.value));
    return hasBoth && isGone ? [{ before: String(before.value), after: String(after.value) }] : [];
  });
}

// The slide's own words are the same, so only the facts' values can say what became what. That is
// not enough when a fact without another value changed, or when a source reports another result:
// "all 318 pass" does not become true with another number once a test fails.
function swapsOfFacts(citedBefore: Fact[], citedAfter: Fact[], valueSwaps: WordSwap[]): WordSwap[] | null {
  const isExplained = citedAfter.every((after) => {
    const before = citedBefore.find((fact) => fact.id === after.id);
    if (before === undefined) {
      return false;
    }
    const failsNow = after.source.kind === 'test_run' && before.source.kind === 'test_run' && after.source.failed !== before.source.failed;
    const stateChanged = after.source.kind === 'pull_request' && hasOtherResult(before, after);
    const valueChanged = valueSwaps.some((swap) => swap.before === String(before.value));
    return !failsNow && !stateChanged && (valueChanged || !saysSomethingElse(before, after));
  });
  return isExplained && citedBefore.length === citedAfter.length ? valueSwaps : null;
}

// ── The words on the slide ───────────────────────────────────────────────────

function swapsOfElement(before: VisualElement, after: VisualElement): WordSwap[] | null {
  if (before.role === 'chart') {
    return swapsOfChart(before, after);
  }
  // Narration describes code, it does not repeat it, so a swap would prove nothing.
  if (before.role === 'code' || before.role === 'side_code') {
    return null;
  }
  // When only a picture's file changed, there are no changed words. Then a person must say whether
  // the narration is still true of the new picture.
  const swap = changedWords(before.text ?? '', after.text ?? '');
  return swap === null ? null : [swap];
}

function swapsOfChart(before: VisualElement, after: VisualElement): WordSwap[] | null {
  const chartBefore = readDrawnChart(before);
  const chartAfter = readDrawnChart(after);
  if (chartBefore === null || chartAfter === null || chartBefore.values.length !== chartAfter.values.length) {
    return null;
  }
  const textsBefore = [chartBefore.unit ?? '', ...chartBefore.categories, ...chartBefore.values.map(String)];
  const textsAfter = [chartAfter.unit ?? '', ...chartAfter.categories, ...chartAfter.values.map(String)];
  const swaps: WordSwap[] = [];
  for (const [index, textBefore] of textsBefore.entries()) {
    const textAfter = textsAfter[index] as string;
    if (textBefore === textAfter) {
      continue;
    }
    const swap = changedWords(textBefore, textAfter);
    if (swap === null) {
      return null;
    }
    swaps.push(swap);
  }
  return swaps;
}

// ── A slide against its own facts ────────────────────────────────────────────

// A slide that shows a fact's old value and not the new one contradicts the fact, and soon the
// new narration too. That is a mistake in the brief, so it stops the update. A slide that shows
// both, as in "324, up from 318", is fine.
export function findOutdatedSlides(deck: Deck, touched: TouchedElement[]): UpdateIssue[] {
  return touched.flatMap(({ elementId, name, valueSwaps }): UpdateIssue[] => {
    const element = findDeckElement(deck, elementId);
    const text = element === undefined ? '' : shownText(element);
    const swap = valueSwaps.find(({ before, after }) => mentions(before, text) && !mentions(after, text));
    if (swap === undefined) {
      return [];
    }
    const message = `${name} still says ${quoted(swap.before)}, but the fact behind it now says ${quoted(swap.after)}; change it in the brief too. If it stands there for another reason, show the new value as well, or reword the text.`;
    return [{ code: 'slide_out_of_date', message }];
  });
}
