// Puts the changed details of a new brief into the deck that a video already uses. `generated`
// is the deck the new brief gives on its own. The old deck is kept wherever the new brief says
// nothing new, so what a person changed in deck.json (a text, a box, a colour) stays.
//
// Only details can change: the new brief must have the same slides with the same parts, because
// the scenes of the plan name slides and elements by position (`unit_3`, `el_3_2`).
import { createHash } from 'node:crypto';
import type { BBox, Deck, SourceUnit, VisualElement } from '../../../packages/contracts/src/deck.ts';
import { readDrawnChart, shownTexts } from '../../../packages/contracts/src/drawn-deck.ts';
import { frameRect } from '../../../packages/render/src/slide/draw-unit.ts';
import { layOutSlide } from '../../../packages/render/src/slide/layout.ts';
import { findDeckElement } from '../director/deck-evidence.ts';

export interface UpdateIssue {
  code: 'slides_differ' | 'hand_edit_conflict' | 'slide_out_of_date' | 'not_affected' | 'words_blank' | 'plan_unfit';
  message: string;
}

export interface ElementChange {
  before: VisualElement;
  after: VisualElement;
  unitId: string;
  // For messages, such as 'Slide 5, point 1'.
  name: string;
}

export interface UpdatedDeck {
  status: 'updated';
  deck: Deck;
  changes: ElementChange[];
  // Parts that stay where a person put them, although the new brief would move them.
  keptBoxNames: string[];
}

export type DeckUpdate = UpdatedDeck | { status: 'refused'; issues: UpdateIssue[] };

export function updateDeck(old: Deck, generated: Deck): DeckUpdate {
  const structureIssues = findStructureIssues(old, generated);
  if (structureIssues.length > 0) {
    return { status: 'refused', issues: structureIssues };
  }

  const issues: UpdateIssue[] = [];
  const changes: ElementChange[] = [];
  const keptBoxNames: string[] = [];
  const elements = { ...old.elements };
  for (const unit of old.units) {
    const generatedBoxes = boxesOfTitles(elementsOf(old, unit), old.brand?.font_family ?? '');
    for (const before of elementsOf(old, unit)) {
      const fresh = generated.elements[before.id] as VisualElement;
      const name = `Slide ${unit.index}, ${partName(old, unit, before)}`;
      if (isConflict(before, fresh)) {
        const message = `${name} was changed by hand in deck.json, and the new brief changes it too; put the wording you want into the brief, and undo the change in deck.json.`;
        issues.push({ code: 'hand_edit_conflict', message });
        continue;
      }
      // Every box but a title's is always at the same place, so any other place was chosen by hand.
      const generatedBox = generatedBoxes.get(before.id) ?? fresh.bbox;
      const wasMovedByHand = !isSameBox(before.bbox, generatedBox);
      if (wasMovedByHand && !isSameBox(generatedBox, fresh.bbox) && !isSameBox(before.bbox, fresh.bbox)) {
        keptBoxNames.push(name);
      }
      const after = mergeElement(before, fresh, wasMovedByHand ? before.bbox : fresh.bbox);
      elements[before.id] = after;
      if (showsSomethingElse(before, after)) {
        changes.push({ before, after, unitId: unit.id, name });
      }
    }
  }
  if (issues.length > 0) {
    return { status: 'refused', issues };
  }
  const deck: Deck = { ...old, id: generated.id, source: { ...old.source, ...generated.source }, elements };
  return { status: 'updated', deck, changes, keptBoxNames };
}

// ── The same slides? ─────────────────────────────────────────────────────────

function elementsOf(deck: Deck, unit: SourceUnit): VisualElement[] {
  return unit.element_ids.flatMap((id) => findDeckElement(deck, id) ?? []);
}

// The parts of a slide in order, such as "kicker, heading, point, point".
function partsText(deck: Deck, unit: SourceUnit): string {
  return elementsOf(deck, unit).map((element) => element.role ?? element.kind).join(', ');
}

function findStructureIssues(old: Deck, generated: Deck): UpdateIssue[] {
  const advice = 'An update changes details, not slides; make a new video with brief and plan in another folder.';
  if (old.units.length !== generated.units.length) {
    const message = `The new brief has ${generated.units.length} slides, but this video has ${old.units.length}. ${advice}`;
    return [{ code: 'slides_differ', message }];
  }
  return old.units.flatMap((unit, index): UpdateIssue[] => {
    const freshUnit = generated.units[index] as SourceUnit;
    const partsBefore = partsText(old, unit);
    const partsAfter = partsText(generated, freshUnit);
    const hasSameIds = unit.id === freshUnit.id && unit.element_ids.join() === freshUnit.element_ids.join();
    if (hasSameIds && partsBefore === partsAfter) {
      return [];
    }
    const message = `Slide ${index + 1} has other parts in the new brief (${partsAfter}) than in this video (${partsBefore}). ${advice}`;
    return [{ code: 'slides_differ', message }];
  });
}

// 'point 2', or the role alone when the slide has only one of it.
export function partName(deck: Deck, unit: SourceUnit, element: VisualElement): string {
  if (element.role === 'side_code') {
    return 'code';
  }
  const role = element.role ?? element.kind;
  const sameRole = elementsOf(deck, unit).filter((other) => (other.role ?? other.kind) === role);
  return role === 'point' ? `point ${sameRole.indexOf(element) + 1}` : role;
}

// ── One element ──────────────────────────────────────────────────────────────

function sha256Hex(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

// Hashed as make-deck.ts does it when it writes `content_hash`.
function hashOfContent(element: VisualElement): string {
  if (element.role === 'picture') {
    return sha256Hex(JSON.stringify([element.raster?.sha256 ?? null, element.text]));
  }
  return sha256Hex(element.native_chart === null ? (element.text ?? '') : JSON.stringify(element.native_chart));
}

// `content_hash` is of the content the old brief gave, also after a change by hand. So comparing
// it with the new brief's tells what the brief changed, without the old brief itself.
// (The language of a code block is not in the hash.)
function briefChangedIt(before: VisualElement, fresh: VisualElement): boolean {
  return before.content_hash !== fresh.content_hash || before.code_language !== fresh.code_language;
}

// Changed by hand and by the brief, to two different things. The language of a code block counts
// with its text: which of the two changed it is not recorded, so edited code is never replaced.
function isConflict(before: VisualElement, fresh: VisualElement): boolean {
  const hashNow = hashOfContent(before);
  const changedByHand = hashNow !== before.content_hash;
  const changedByBrief = briefChangedIt(before, fresh);
  const agree = hashNow === fresh.content_hash;
  return changedByHand && changedByBrief && !agree;
}

function mergeElement(before: VisualElement, fresh: VisualElement, bbox: BBox): VisualElement {
  const { fact_ids: _factIdsBefore, ...kept } = before;
  const withFacts = { ...kept, ...(fresh.fact_ids === undefined ? {} : { fact_ids: fresh.fact_ids }) };
  if (!briefChangedIt(before, fresh)) {
    return { ...withFacts, bbox };
  }
  const { code_language: _languageBefore, ...withoutLanguage } = withFacts;
  const language = fresh.code_language === undefined ? {} : { code_language: fresh.code_language };
  return { ...withoutLanguage, ...language, bbox, text: fresh.text, raster: fresh.raster, native_chart: fresh.native_chart, content_hash: fresh.content_hash };
}

function isSameBox(left: BBox, right: BBox): boolean {
  return left.x === right.x && left.y === right.y && left.w === right.w && left.h === right.h;
}

// A title's box is as tall as its lines, and the subtitle stands below it, so the old boxes are
// worked out from the old title, to tell them from boxes that were moved by hand.
function boxesOfTitles(elements: VisualElement[], fontFamily: string): Map<string, BBox> {
  const boxes = new Map<string, BBox>();
  const title = elements.find((element) => element.role === 'title');
  if (title === undefined) {
    return boxes;
  }
  const subtitle = elements.find((element) => element.role === 'subtitle');
  const placed = layOutSlide({ kind: 'title', heading: title.text ?? '' }, subtitle?.text ?? undefined, fontFamily, []);
  for (const element of [title, subtitle]) {
    const box = placed.find((candidate) => candidate.role === element?.role)?.box;
    if (element !== undefined && box !== undefined) {
      boxes.set(element.id, frameRect(box));
    }
  }
  return boxes;
}

// ── What changed on the slide ────────────────────────────────────────────────

// Compared as shown, plus the box. The facts behind it are looked at elsewhere.
function showsSomethingElse(before: VisualElement, after: VisualElement): boolean {
  return showsOtherContent(before, after) || !isSameBox(before.bbox, after.bbox);
}

export function showsOtherContent(before: VisualElement, after: VisualElement): boolean {
  return shownText(before) !== shownText(after) || hasOtherPicture(before, after);
}

// Another picture file, whatever the sentence under it says.
export function hasOtherPicture(before: VisualElement, after: VisualElement): boolean {
  return before.raster?.sha256 !== after.raster?.sha256;
}

// The element's words on one line, for messages and comparisons. A chart is written as pairs, so
// that a value is read with its category.
export function shownText(element: VisualElement): string {
  const chart = element.role === 'chart' ? readDrawnChart(element) : null;
  if (chart === null) {
    return shownTexts(element).join(': ');
  }
  const bars = chart.categories.map((category, index) => `${category} ${chart.values[index]}`).join(', ');
  return chart.unit === null ? bars : `${chart.unit}: ${bars}`;
}
