// The `edit` command: changes plan.json in a job folder with no model call. It reads deck.json,
// plan.json and the ops file, applies every op or none (apps/orchestrator/director/plan-edits.ts
// holds the rules), and replaces plan.json. See docs/editing-a-plan.md.
import { parseArgs } from 'node:util';
import type { Deck } from '../../../packages/contracts/src/deck.ts';
import type { Scene, VideoPlan } from '../../../packages/contracts/src/video-plan.ts';
import { applyPlanEdits } from '../../orchestrator/director/plan-edits.ts';
import type { PlanEditResult } from '../../orchestrator/director/plan-edits.ts';
import { defaultPlanSettings } from '../../orchestrator/director/plan-settings.ts';
import { printableLine } from '../../../packages/contracts/src/printable-text.ts';
import type { CliIo } from './cli.ts';
import { planFileText, readDeckFile, readOpsFile, readPlanFile, replacePlanFile } from './edit-files.ts';
import { editNotes } from './edit-notes.ts';
import { withFactBackedElements } from './plan-facts.ts';
import { planJsonPath } from './plan-files.ts';
import { withPlanLock } from './plan-lock.ts';

export const EDIT_USAGE_LINE = 'Usage: npm run cli -- edit <folder> --ops <file.json> [--reassemble]';

const EXIT_OK = 0;
const EXIT_FAILED = 1;
const EXIT_USAGE = 2;

// More problems than this are counted, not listed.
const MAX_PRINTED_ISSUES = 20;

export interface EditArguments {
  folder: string;
  opsPath: string;
  reassemble: boolean;
}

// argv is what follows 'edit'. Null for bad usage, a blank folder or a blank --ops included.
export function parseEditArguments(argv: string[]): EditArguments | null {
  let parsed;
  try {
    parsed = parseArgs({ args: argv, allowPositionals: true, options: { ops: { type: 'string' }, reassemble: { type: 'boolean' } } });
  } catch {
    return null;
  }
  const folder = parsed.positionals[0] ?? '';
  const opsPath = parsed.values.ops ?? '';
  if (parsed.positionals.length !== 1 || folder.trim() === '' || opsPath.trim() === '') {
    return null;
  }
  return { folder, opsPath, reassemble: parsed.values.reassemble === true };
}

function editedFields(changedPaths: string[], sceneId: string): string[] {
  const prefix = `/scenes/${sceneId}/`;
  return changedPaths.filter((path) => path.startsWith(prefix)).map((path) => path.slice(prefix.length));
}

function reassembledText(before: Scene, after: Scene): string {
  const seconds = `${before.duration.toFixed(2)} s to ${after.duration.toFixed(2)} s`;
  return `; reassembled: duration ${seconds}, ${after.focus_order.length} camera moves`;
}

// One line per edited scene, one per edited plan field, then the new revision.
function summaryLines(before: VideoPlan, result: Extract<PlanEditResult, { status: 'edited' }>): string[] {
  const { plan, changedPaths } = result;
  const reassembledIds = new Set(result.reassembledSceneIds);
  const lines: string[] = [];
  for (const [index, scene] of plan.scenes.entries()) {
    const fields = editedFields(changedPaths, scene.id);
    if (fields.length > 0) {
      const reassembled = reassembledIds.has(scene.id) ? reassembledText(before.scenes[index] as Scene, scene) : '';
      lines.push(`Edited ${printableLine(scene.id)}: ${fields.join(', ')}${reassembled}`);
    }
  }
  for (const path of ['/outline', '/voice_id']) {
    if (changedPaths.includes(path)) {
      lines.push(`Edited ${path.slice(1)}`);
    }
  }
  lines.push(`Plan ${printableLine(plan.id)}: revision ${plan.revision}, ${plan.total_duration.toFixed(1)} s`);
  return lines;
}

function refusalLines(result: Extract<PlanEditResult, { status: 'refused' }>): string[] {
  const shown = result.issues.slice(0, MAX_PRINTED_ISSUES);
  const notShown = result.issues.length - shown.length;
  return [
    `Cannot edit: ${result.issues.length} problem(s) found. Nothing was changed.`,
    ...shown.map((issue) => `  ${issue.message}`),
    ...(notShown > 0 ? [`  and ${notShown} more`] : []),
  ];
}

export interface EditOptions {
  // Runs after the edit is worked out and before plan.json is replaced. Tests use it to change
  // the file at that moment.
  beforeReplace?: () => Promise<void>;
}

export async function runEditCommand(argv: string[], io: CliIo, options: EditOptions = {}): Promise<number> {
  const args = parseEditArguments(argv);
  if (args === null) {
    io.stderr.write(`${EDIT_USAGE_LINE}\n`);
    return EXIT_USAGE;
  }
  // Held from the first read to the rename, so no other edit can slip in between.
  const locked = await withPlanLock(args.folder, () => editPlanFile(args, io, options));
  if (!locked.ok) {
    io.stderr.write(`${locked.issue.message}\n`);
    return EXIT_FAILED;
  }
  return locked.value;
}

// Which elements are parts of a chart or a code panel, from the folder's fact record, read as
// `plan` reads it. Without it, reassembly would send the camera to every label of a chart.
async function readBlocks(deck: Deck, folder: string, io: CliIo): Promise<Record<string, string> | undefined> {
  const settings = await withFactBackedElements(defaultPlanSettings(deck), deck, folder, io, 'the camera moves are');
  return settings.blockIdByPartId;
}

async function editPlanFile(args: EditArguments, io: CliIo, options: EditOptions): Promise<number> {
  const deckRead = await readDeckFile(args.folder);
  if (!deckRead.ok) {
    io.stderr.write(`${deckRead.issue.message}\n`);
    return EXIT_FAILED;
  }
  const planRead = await readPlanFile(args.folder);
  if (!planRead.ok) {
    io.stderr.write(`${planRead.issue.message}\n`);
    return EXIT_FAILED;
  }
  const opsRead = await readOpsFile(args.opsPath);
  if (!opsRead.ok) {
    io.stderr.write(`${opsRead.issue.message}\n`);
    return EXIT_FAILED;
  }

  const blockIdByPartId = args.reassemble ? await readBlocks(deckRead.value, args.folder, io) : undefined;
  const result = await applyPlanEdits(planRead.value, deckRead.value, opsRead.value, { reassemble: args.reassemble, blockIdByPartId });
  if (result.status === 'refused') {
    io.stderr.write(refusalLines(result).map((line) => `${line}\n`).join(''));
    return EXIT_FAILED;
  }
  const newFile = planFileText(result.plan);
  if (!newFile.ok) {
    io.stderr.write(`${newFile.issue.message}\n`);
    return EXIT_FAILED;
  }

  await options.beforeReplace?.();
  const issue = await replacePlanFile(args.folder, planRead.text, newFile.text);
  if (issue !== null) {
    io.stderr.write(`${issue.message}\n`);
    return EXIT_FAILED;
  }
  io.stdout.write(summaryLines(planRead.value, result).map((line) => `${line}\n`).join(''));
  io.stdout.write(`Wrote ${planJsonPath(args.folder)}\n`);
  const notes = await editNotes(args.folder, planRead.value, result, { reassemble: args.reassemble });
  io.stdout.write(notes.map((note) => `${note}\n`).join(''));
  return EXIT_OK;
}
