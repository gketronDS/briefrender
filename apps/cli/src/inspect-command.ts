// The `inspect` command: lists what is in a job folder's deck.json and, when there is one,
// plan.json, so a person or an agent can write the ops for `edit`. It writes nothing.
// Every text is cut and escaped: a deck can hold megabytes of text and terminal codes.
// See docs/editing-a-plan.md.
import { posix } from 'node:path';
import { parseArgs } from 'node:util';
import type { BBox, Deck, SourceUnit } from '../../../packages/contracts/src/deck.ts';
import type { Scene, VideoPlan } from '../../../packages/contracts/src/video-plan.ts';
import { elementEvidence, findDeckElement } from '../../orchestrator/director/deck-evidence.ts';
import { clipped, printableJson, printableLine } from '../../orchestrator/director/printable-text.ts';
import type { CliIo } from './cli.ts';
import { readDeckFile, readPlanFile } from './edit-files.ts';

export const INSPECT_USAGE_LINE = 'Usage: npm run cli -- inspect <folder> [--json]';

const EXIT_OK = 0;
const EXIT_FAILED = 1;
const EXIT_USAGE = 2;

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

// ── The report as lines of text ──────────────────────────────────────────────

// Three decimals, without trailing zeros. --json has the exact numbers.
function shortNumber(value: number): string {
  return String(Number(value.toFixed(3)));
}

function elementLines(element: ElementReport): string[] {
  const id = printableLine(element.id);
  if (element.kind === null || element.box === null) {
    return [`  ${id}: not in deck.json`];
  }
  const { x, y, w, h } = element.box;
  const box = `box x=${shortNumber(x)} y=${shortNumber(y)} w=${shortNumber(w)} h=${shortNumber(h)}`;
  const text = element.text === '' ? '' : `, ${printableJson(element.text)}`;
  const lines = [`  ${id}: ${printableLine(element.kind)}, ${box}${text}`];
  for (const span of element.evidence) {
    lines.push(`    evidence ${printableLine(span.id)} ${printableJson(span.text)}`);
  }
  const notShown = element.evidence_count - element.evidence.length;
  if (notShown > 0) {
    lines.push(`    and ${notShown} more evidence spans`);
  }
  return lines;
}

function unitLines(unit: UnitReport): string[] {
  const picture = unit.picture === null ? 'no picture' : `picture ${printableLine(unit.picture)}`;
  const title = unit.title === '' ? 'no title' : `title ${printableJson(unit.title)}`;
  return [`${printableLine(unit.id)}: ${picture}, ${title}`, ...unit.elements.flatMap(elementLines)];
}

function idList(ids: string[]): string {
  return ids.length === 0 ? 'nothing' : ids.map(printableLine).join(', ');
}

function sceneLines(scene: SceneReport): string[] {
  return [
    `${printableLine(scene.id)}: shows ${printableLine(scene.unit_id)}, ${scene.duration.toFixed(2)} s, features ${idList(scene.element_ids)}`,
    `  narration ${printableJson(scene.narration)}`,
    `  cites ${idList(scene.evidence_refs)}`,
  ];
}

function planLines(plan: PlanReport | null): string[] {
  if (plan === null) {
    return ['No plan.json yet.'];
  }
  const lines = [`Plan ${printableLine(plan.id)}: revision ${plan.revision}, ${plan.scenes.length} scenes, ${plan.total_duration.toFixed(1)} s`];
  if (!plan.made_from_this_deck) {
    lines.push(`This plan was made from another deck (${printableLine(plan.deck_id)}); run the plan step again.`);
  }
  return [...lines, ...plan.scenes.flatMap(sceneLines)];
}

function reportText(report: FolderReport): string {
  const lines = [
    `Deck ${printableLine(report.deck_id)}: ${report.units.length} slides`,
    ...report.units.flatMap(unitLines),
    ...planLines(report.plan),
  ];
  return lines.map((line) => `${line}\n`).join('');
}

// ── The command ──────────────────────────────────────────────────────────────

// argv is what follows 'inspect'. Null for bad usage.
function parseInspectArguments(argv: string[]): { folder: string; json: boolean } | null {
  try {
    const parsed = parseArgs({ args: argv, allowPositionals: true, options: { json: { type: 'boolean' } } });
    const folder = parsed.positionals[0] ?? '';
    if (parsed.positionals.length !== 1 || folder.trim() === '') {
      return null;
    }
    return { folder, json: parsed.values.json === true };
  } catch {
    return null;
  }
}

export async function runInspectCommand(argv: string[], io: CliIo): Promise<number> {
  const args = parseInspectArguments(argv);
  if (args === null) {
    io.stderr.write(`${INSPECT_USAGE_LINE}\n`);
    return EXIT_USAGE;
  }
  const deckRead = await readDeckFile(args.folder);
  if (!deckRead.ok) {
    io.stderr.write(`${deckRead.issue.message}\n`);
    return EXIT_FAILED;
  }
  // A folder with no plan yet is fine; a plan that cannot be read is not.
  const planRead = await readPlanFile(args.folder);
  if (!planRead.ok && planRead.issue.code !== 'file_missing') {
    io.stderr.write(`${planRead.issue.message}\n`);
    return EXIT_FAILED;
  }

  const report = await folderReport(deckRead.value, planRead.ok ? planRead.value : null);
  io.stdout.write(args.json ? `${printableJson(report, 2)}\n` : reportText(report));
  return EXIT_OK;
}
