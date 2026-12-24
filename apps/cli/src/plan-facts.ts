// Reads the fact record that the `deck` command writes (deck-facts.json) from a job folder and
// gives the planner the elements that show at least one fact, so narration can cite them.
// The record is optional: without one, or with one that cannot be used, planning goes on as
// it does for any other deck.
import { lstat } from 'node:fs/promises';
import { join } from 'node:path';
import type { Deck } from '../../../packages/contracts/src/deck.ts';
import { linkFactsToDeck, parseDeckFacts } from '../../media-executor/src/deck-writer/deck-facts.ts';
import type { DeckFacts } from '../../media-executor/src/deck-writer/deck-facts.ts';
import { readFileSafely } from '../../media-executor/src/deck-writer/safe-file.ts';
import type { PlanSettings } from '../../orchestrator/director/plan-settings.ts';
import type { CliIo } from './cli.ts';
import { DECK_FACTS_FILE } from './deck-command.ts';

// A record holds its brief's facts and texts, and a brief is at most 1 MB.
const MAX_RECORD_BYTES = 5_000_000;

// The deck writer's roles for the texts of a chart all start with this: its unit, its values
// and its categories.
const CHART_ROLE_PREFIX = 'chart_';

// The settings with the fact-backed elements added, and which of them are parts of a chart
// or a code panel. When there is no usable record they are returned as given, so the preview,
// its digest and the plan are the same as without one. `whatIsMade` completes the sentence
// about a record that cannot be used; `edit` makes only camera moves from it.
export async function withFactBackedElements(
  settings: PlanSettings,
  deck: Deck,
  folder: string,
  io: CliIo,
  whatIsMade = 'the plan is',
): Promise<PlanSettings> {
  const record = await readRecord(folder);
  if (record === null) {
    return settings;
  }
  if (typeof record === 'string') {
    return ignoreRecord(settings, record, io, whatIsMade);
  }
  const linking = linkFactsToDeck(deck, record);
  if (linking.status === 'refused') {
    // The first reason is enough here: linkFactsToDeck puts a changed deck before every detail.
    return ignoreRecord(settings, linking.issues[0]?.message ?? 'it does not match deck.json.', io, whatIsMade);
  }

  const factBackedElementIds: string[] = [];
  for (const [elementId, factIds] of linking.factIdsByElementId) {
    if (factIds.length > 0) {
      factBackedElementIds.push(elementId);
    }
  }
  const blockIdByPartId = findBlocks(deck, factBackedElementIds, linking.roleByElementId);
  return { ...settings, factBackedElementIds, blockIdByPartId };
}

// The block of every element that is a part of one (see PlanSettings). A slide holds at most
// one chart or one code panel, so the slide number tells which block a part belongs to.
function findBlocks(deck: Deck, elementIds: string[], roleByElementId: ReadonlyMap<string, string>): Record<string, string> {
  const slideOf = (elementId: string) => String(deck.elements[elementId]?.source_ref.slide);
  const codeIds = elementIds.filter((elementId) => roleByElementId.get(elementId) === 'code');
  const codeIdBySlide = new Map(codeIds.map((codeId) => [slideOf(codeId), codeId]));

  const blocks: [string, string][] = [];
  for (const elementId of elementIds) {
    const role = roleByElementId.get(elementId) ?? '';
    const codeId = codeIdBySlide.get(slideOf(elementId));
    if (role.startsWith(CHART_ROLE_PREFIX)) {
      // The spaces keep this name apart from every element id.
      blocks.push([elementId, `chart on slide ${slideOf(elementId)}`]);
    } else if (role === 'code_language' && codeId !== undefined) {
      blocks.push([elementId, codeId]);
    }
  }
  return Object.fromEntries(blocks);
}

function ignoreRecord(settings: PlanSettings, reason: string, io: CliIo, whatIsMade: string): PlanSettings {
  io.stderr.write(`Ignored ${DECK_FACTS_FILE}, so ${whatIsMade} made without it: ${reason}\n`);
  return settings;
}

// Opening a link to a missing file gives the same error as opening nothing at all, so the name
// itself is looked up: lstat does not follow the link.
async function isLink(path: string): Promise<boolean> {
  try {
    return (await lstat(path)).isSymbolicLink();
  } catch {
    return false;
  }
}

// The record, null when the folder has none, or the reason it cannot be read.
async function readRecord(folder: string): Promise<DeckFacts | string | null> {
  const recordPath = join(folder, DECK_FACTS_FILE);
  const reading = await readFileSafely(recordPath, { maxBytes: MAX_RECORD_BYTES });
  if (reading.status === 'failed') {
    if (reading.reason === 'too_large') return `it is larger than ${MAX_RECORD_BYTES / 1_000_000} MB.`;
    if (reading.reason === 'not_a_file') return 'it is not an ordinary file.';
    if (reading.reason.errorCode !== 'ENOENT') return `it cannot be read (${reading.reason.errorCode}).`;
    return (await isLink(recordPath)) ? 'it is a link to a file that does not exist.' : null;
  }
  try {
    return parseDeckFacts(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(reading.bytes)));
  } catch {
    // Bad UTF-8, bad JSON or the wrong shape. The library's message could repeat file text.
    return 'it is not a fact record.';
  }
}
