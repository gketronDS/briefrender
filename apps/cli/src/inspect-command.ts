// The `inspect` command: lists what is in a job folder's deck.json and, when there is one,
// plan.json, so a person or an agent can write the ops for `edit`. It writes nothing.
// Every text is cut and escaped: a deck can hold megabytes of text and terminal codes.
// See docs/editing-a-plan.md.
import { posix } from 'node:path';
import type { BBox, Deck, SourceUnit } from '../../../packages/contracts/src/deck.ts';
import type { Scene, VideoPlan } from '../../../packages/contracts/src/video-plan.ts';
import { elementEvidence, findDeckElement } from '../../orchestrator/director/deck-evidence.ts';
import { clipped } from '../../orchestrator/director/printable-text.ts';

// Characters shown of an element's, a title's or an evidence span's text.
const TEXT_LENGTH = 80;
// Characters shown of an id or a kind. Step 1 writes ids of about 10 characters.
const ID_LENGTH = 80;
// A scene's narration is about 120 words at most when the planner wrote it.
const NARRATION_LENGTH = 4_000;
const MAX_EVIDENCE_PER_ELEMENT = 20;
const MAX_IDS_PER_SCENE = 100;

// The report, in the shape and with the key names --json prints.
interface ElementReport {
  id: string;
  // null when the slide lists an element that deck.json does not have.
  kind: string | null;
  text: string;
  box: { x: number; y: number; w: number; h: number } | null;
  evidence_count: number;
  // The first MAX_EVIDENCE_PER_ELEMENT spans.
  evidence: { id: string; text: string }[];
}

interface UnitReport {
  id: string;
  picture: string | null;
  title: string;
  elements: ElementReport[];
}

interface SceneReport {
  id: string;
  unit_id: string;
  narration: string;
  evidence_refs: string[];
  element_ids: string[];
  duration: number;
}

interface PlanReport {
  id: string;
  // What an edit gives as its base_revision.
  revision: number;
  made_from_this_deck: boolean;
  deck_id: string;
  total_duration: number;
  scenes: SceneReport[];
}

interface FolderReport {
  deck_id: string;
  units: UnitReport[];
  plan: PlanReport | null;
}

// ── Building the report ──────────────────────────────────────────────────────

const WHITESPACE = /\s/u;
// Control, format (such as direction marks), private-use, unassigned and lone surrogate characters.
const NOT_PRINTABLE = /\p{C}/u;

// The first `maxLength` printable characters on one line: each run of white space becomes one
// space, and other characters that do not print are dropped. The loop stops when it has enough.
function printableStart(text: string, maxLength: number): string {
  let kept = '';
  let keptCount = 0;
  let spaceIsPending = false;
  for (const character of text) {
    if (WHITESPACE.test(character)) {
      spaceIsPending = kept !== '';
      continue;
    }
    if (NOT_PRINTABLE.test(character)) {
      continue;
    }
    const addition = spaceIsPending ? ` ${character}` : character;
    const addedCount = spaceIsPending ? 2 : 1;
    if (keptCount + addedCount > maxLength) {
      break;
    }
    kept += addition;
    keptCount += addedCount;
    spaceIsPending = false;
  }
  return kept;
}

function shortId(id: string): string {
  return clipped(id, ID_LENGTH);
}

function boxReport({ x, y, w, h }: BBox) {
  return { x, y, w, h };
}

async function elementReport(deck: Deck, elementId: string): Promise<ElementReport> {
  const element = findDeckElement(deck, elementId);
  if (element === undefined) {
    return { id: shortId(elementId), kind: null, text: '', box: null, evidence_count: 0, evidence: [] };
  }
  const spans = await elementEvidence(deck, element);
  const shownSpans = spans.slice(0, MAX_EVIDENCE_PER_ELEMENT);
  return {
    id: shortId(elementId),
    kind: shortId(element.kind),
    text: printableStart(element.text ?? '', TEXT_LENGTH),
    box: boxReport(element.bbox),
    evidence_count: spans.length,
    evidence: shownSpans.map((span) => ({ id: shortId(span.id), text: printableStart(span.text, TEXT_LENGTH) })),
  };
}

async function unitReport(deck: Deck, unit: SourceUnit): Promise<UnitReport> {
  const elements: ElementReport[] = [];
  for (const elementId of unit.element_ids) {
    elements.push(await elementReport(deck, elementId));
  }
  const picturePath = unit.background?.path ?? null;
  // The deck does not mark which text is the title, so this is the slide's first line of text.
  const firstTextLine = unit.text_context.trimStart().split('\n', 1)[0] ?? '';
  return {
    id: shortId(unit.id),
    picture: picturePath === null ? null : clipped(posix.basename(picturePath), 100),
    title: printableStart(firstTextLine, TEXT_LENGTH),
    elements,
  };
}

function sceneReport(scene: Scene): SceneReport {
  return {
    id: shortId(scene.id),
    unit_id: shortId(scene.source_unit_id),
    narration: clipped(scene.narration.text, NARRATION_LENGTH),
    evidence_refs: scene.narration.evidence_refs.slice(0, MAX_IDS_PER_SCENE).map(shortId),
    element_ids: scene.element_ids.slice(0, MAX_IDS_PER_SCENE).map(shortId),
    duration: scene.duration,
  };
}

function planReport(plan: VideoPlan, deck: Deck): PlanReport {
  return {
    id: shortId(plan.id),
    revision: plan.revision,
    made_from_this_deck: plan.deck_id === deck.id,
    deck_id: shortId(plan.deck_id),
    total_duration: plan.total_duration,
    scenes: plan.scenes.map(sceneReport),
  };
}

async function folderReport(deck: Deck, plan: VideoPlan | null): Promise<FolderReport> {
  const units: UnitReport[] = [];
  for (const unit of deck.units) {
    units.push(await unitReport(deck, unit));
  }
  return { deck_id: shortId(deck.id), units, plan: plan === null ? null : planReport(plan, deck) };
}
