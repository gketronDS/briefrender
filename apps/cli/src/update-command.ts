// The `update` command: a changed brief changes an existing video, but only the slides and scenes
// that the change reaches. Without --apply it only shows what would change, and prints the
// digest that makes exactly this update. No model is asked and nothing is sent anywhere.
// update-folder.ts does the work; this file reads the arguments and prints the outcome.
// See docs/updating-a-fact.md.
import { parseArgs } from 'node:util';
import type { Fact } from '../../../packages/contracts/src/brief.ts';
import { LONG_TEXT, printableJson, printableLine, printableSentence, quoted } from '../../../packages/contracts/src/printable-text.ts';
import type { VideoPlan } from '../../../packages/contracts/src/video-plan.ts';
import { sourceResult } from '../../orchestrator/update/fact-changes.ts';
import { hasOtherPicture, shownText } from '../../orchestrator/update/update-deck.ts';
import type { CliIo } from './cli.ts';
import { updateFolder } from './update-folder.ts';
import type { FolderUpdate, ReadyUpdate, UpdatePreview, UpdateRequest } from './update-folder.ts';

export const UPDATE_USAGE_LINE = 'Usage: npm run cli -- update <folder> --brief <brief.json> [--words <file.json>] [--apply <digest>]';

const EXIT_OK = 0;
const EXIT_FAILED = 1;
const EXIT_USAGE = 2;

// Longer lists are counted, not printed in full.
const MAX_PRINTED_ITEMS = 20;
// A narration is read before it is approved, so it is shown whole up to a generous limit.
const NARRATION_TEXT = { maxLength: 4_000 };

// argv is what follows 'update'. Null for bad usage, a blank value included.
export function parseUpdateArguments(argv: string[]): UpdateRequest | null {
  let parsed;
  try {
    const options = { brief: { type: 'string' }, words: { type: 'string' }, apply: { type: 'string' } } as const;
    parsed = parseArgs({ args: argv, allowPositionals: true, options });
  } catch {
    return null;
  }
  const folder = parsed.positionals[0] ?? '';
  const { brief = '', words, apply } = parsed.values;
  const hasBlank = [folder, brief, words ?? 'none', apply ?? 'none'].some((value) => value.trim() === '');
  if (parsed.positionals.length !== 1 || hasBlank) {
    return null;
  }
  return { folder, briefPath: brief, wordsPath: words ?? null, confirmedDigest: apply ?? null };
}

export async function runUpdateCommand(argv: string[], io: CliIo): Promise<number> {
  const request = parseUpdateArguments(argv);
  if (request === null) {
    io.stderr.write(`${UPDATE_USAGE_LINE}\n`);
    return EXIT_USAGE;
  }
  const result = await updateFolder(request);
  const isRefused = result.status === 'refused' || result.status === 'needs_words';
  const lines = linesFor(result, request.folder);
  (result.status === 'refused' ? io.stderr : io.stdout).write(lines.map((line) => `${line}\n`).join(''));
  return isRefused ? EXIT_FAILED : EXIT_OK;
}

function linesFor(result: FolderUpdate, folder: string): string[] {
  switch (result.status) {
    case 'refused':
      return [result.halfWritten === true ? 'The update stopped halfway.' : 'Cannot update. Nothing was changed.', ...listed(result.problems.map((problem) => `  ${problem}`))];
    case 'same_brief':
      return ['This is the brief the video was already made from, so there is nothing to update.'];
    case 'needs_words':
      return [...changeLines(result.preview), ...sceneLines(result.preview, null), ...neededWordsLines(result.preview.planBefore, result.sceneIds)];
    case 'ready':
      return [
        ...changeLines(result.update),
        ...sceneLines(result.update, result.update),
        'Nothing was changed yet. Read the new words above, because code cannot tell whether they are true.',
        `To make exactly this update, repeat the command with: --apply ${result.update.digest}`,
      ];
    case 'written': {
      const { planAfter, unchangedIds } = result.update;
      return [
        `Updated ${folder}: ${planAfter.scenes.length - unchangedIds.length} of ${planAfter.scenes.length} scenes changed; plan revision ${planAfter.revision}`,
        'Kept the earlier files as deck.previous.json and plan.previous.json',
        ...result.notes,
      ];
    }
  }
}

function listed(lines: string[]): string[] {
  const notShown = lines.length - MAX_PRINTED_ITEMS;
  return notShown > 0 ? [...lines.slice(0, MAX_PRINTED_ITEMS), `  and ${notShown} more`] : lines;
}

// ── What changed ─────────────────────────────────────────────────────────────

function factText({ statement, value, source }: Fact): string {
  const details = [...(value === undefined ? [] : [printableLine(String(value))]), sourceResult(source)].filter((detail) => detail !== null);
  return `${quoted(statement, LONG_TEXT)}${details.length === 0 ? '' : ` (${details.join('; ')})`}`;
}

function changeLines({ facts, elements, keptBoxNames, touched, possiblyStale }: UpdatePreview): string[] {
  const lines = [`Facts: ${facts.changed.length} changed, ${facts.added.length} new, ${facts.removed.length} gone, ${facts.sameCount} the same`];
  const factLines = [
    ...facts.changed.flatMap(({ before, after, saysSomethingElse }) => {
      return saysSomethingElse ? [`  ${after.id} was ${factText(before)}`, `  ${after.id} is  ${factText(after)}`] : [`  ${after.id} has another source; its statement and value are the same`];
    }),
    ...facts.added.map((fact) => `  ${fact.id} is new: ${factText(fact)}`),
    ...facts.removed.map((fact) => `  ${fact.id} is gone: ${factText(fact)}`),
  ];
  lines.push(...listed(factLines), `Slides: ${elements.length} ${elements.length === 1 ? 'part' : 'parts'} changed`);
  const elementLines = elements.flatMap(({ name, before, after }) => {
    const [textBefore, textAfter] = [shownText(before), shownText(after)];
    const pictureLines = hasOtherPicture(before, after) ? [`  ${name} is another picture file; look at it`] : [];
    if (textBefore === textAfter) {
      return pictureLines.length > 0 ? pictureLines : [`  ${name} moves`];
    }
    return [...pictureLines, `  ${name} was ${quoted(textBefore, NARRATION_TEXT)}`, `  ${name} is  ${quoted(textAfter, NARRATION_TEXT)}`];
  });
  lines.push(...listed(elementLines));
  lines.push(...listed(keptBoxNames.map((name) => `  ${name} stays where you put it, although the new text would move it; look at that slide`)));
  lines.push(...listed(touched.flatMap(({ name, citations }) => (citations === null ? [] : [`  ${name} now cites ${idList(citations.after)}; before ${idList(citations.before)}`]))));
  if (possiblyStale.length > 0) {
    lines.push('Perhaps out of date. This update leaves these as they are here, so read them:');
    // Never shortened: what is left out here would stay in the video unread.
    lines.push(...possiblyStale.map(({ name, text, reason }) => `  ${printableSentence(name)}: ${printableSentence(reason)}: ${quoted(text, NARRATION_TEXT)}`));
  }
  return lines;
}

function idList(ids: string[]): string {
  return ids.length === 0 ? 'no fact' : ids.map((id) => printableLine(id)).join(', ');
}

// ── The scenes ───────────────────────────────────────────────────────────────

function narrationOf(plan: VideoPlan, sceneId: string): string {
  return plan.scenes.find((scene) => scene.id === sceneId)?.narration.text ?? '';
}

// `ready` is null while some scene still has no words.
function sceneLines({ affected, planBefore }: UpdatePreview, ready: ReadyUpdate | null): string[] {
  const lines = [`Scenes: ${affected.length} of ${planBefore.scenes.length} reached by the change`];
  for (const scene of affected) {
    const id = printableLine(scene.sceneId);
    const before = narrationOf(planBefore, scene.sceneId);
    const after = ready === null ? scene.proposedText : narrationOf(ready.planAfter, scene.sceneId);
    if (after === null && scene.wordsAtRisk) {
      lines.push(`  ${id} needs new words; it says ${quoted(before, NARRATION_TEXT)}`);
    } else if (after === null || after === before) {
      lines.push(before.trim() === '' ? `  ${id} is silent; only its slide changes` : `  ${id} keeps its words; check that they are still true: ${quoted(before, NARRATION_TEXT)}`);
    } else {
      lines.push(`  ${id} said      ${quoted(before, NARRATION_TEXT)}`, `  ${id} would say ${quoted(after, NARRATION_TEXT)}`);
    }
    if (ready?.keptTimingIds.includes(scene.sceneId) === true) {
      lines.push(`  ${id} keeps its length and camera moves, because they are not the ones the planner gives; check that they fit the new words`);
    }
  }
  if (ready !== null) {
    lines.push(`${ready.unchangedIds.length} of ${ready.planAfter.scenes.length} scenes look exactly as before; their drawings, camera and captions were compared.`);
    if (planBefore.fact_check !== null) {
      lines.push('The fact check in plan.json is about the old words, so this update removes it.');
    }
  }
  return lines;
}

function neededWordsLines(plan: VideoPlan, sceneIds: string[]): string[] {
  const currentWords = Object.fromEntries(sceneIds.map((id) => [id, narrationOf(plan, id)]));
  return [
    'Nothing was changed. The new words cannot be worked out for every scene. Save this as a file, correct each text (or leave it, if it is still true), and add --words <file>:',
    printableJson(currentWords, 2),
  ];
}
