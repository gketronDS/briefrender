// Save and Check: what the page's two buttons do to plan.json. Both go through the functions of
// the `edit` and `check` commands, so the page follows the same rules as the command line.
import { z } from 'zod';
import { quoted } from '../../packages/contracts/src/printable-text.ts';
import { MAX_SCENES } from '../../packages/render/src/render-issues.ts';
import { checkFolder } from '../cli/src/check-command.ts';
import { editFolder } from '../cli/src/edit-folder.ts';
import type { FolderEditResult } from '../cli/src/edit-folder.ts';
import { firstProblem } from '../cli/src/input-problem.ts';
import { MAX_NARRATION_CHARACTERS } from '../orchestrator/director/fact-check-limits.ts';
import type { Refusal, SaveRequest } from './script-types.ts';

export function refusal(reason: Refusal['reason'], messages: string[]): Refusal {
  return { ok: false, reason, messages };
}

const SaveRequestSchema = z.strictObject({
  base_revision: z.number().int(),
  base_fingerprint: z.string().max(64),
  scenes: z.array(z.strictObject({ id: z.string(), text: z.string() })).min(1).max(MAX_SCENES),
});

export function readRequest<T>(schema: z.ZodType<T>, body: unknown): { value: T } | Refusal {
  const parsed = schema.safeParse(body);
  return parsed.success ? { value: parsed.data } : refusal('refused', [`The request cannot be used (${firstProblem(parsed.error)}).`]);
}

// Refused here, because `check` and this page could not read a longer one again.
function findTooLong(save: SaveRequest): string[] {
  const tooLong = save.scenes.filter((scene) => scene.text.length > MAX_NARRATION_CHARACTERS);
  return tooLong.map(({ id, text }) => `The words of scene ${quoted(id)} are ${text.length} characters long; at most ${MAX_NARRATION_CHARACTERS} are allowed.`);
}

// The issues that mean "this is not the plan you were looking at".
const CONFLICT_CODES: ReadonlySet<string> = new Set(['stale_revision', 'other_plan', 'plan_changed']);

function editRefusal(result: Exclude<FolderEditResult, { status: 'edited' }>): Refusal {
  const issues = result.status === 'refused' ? result.issues : [result.issue];
  const isConflict = issues.some((issue) => CONFLICT_CODES.has(issue.code));
  if (isConflict) {
    // The issue's own words speak of ops, which a person at the page has never seen.
    return refusal('conflict', ['plan.json is no longer the plan this page was loaded with. Nothing was saved.']);
  }
  return refusal('refused', issues.map((issue) => issue.message));
}

// All changed scenes in one edit: all of them are saved, or none.
export async function saveNarration(folder: string, body: unknown): Promise<{ notes: string[] } | Refusal> {
  const read = readRequest(SaveRequestSchema, body);
  if ('ok' in read) {
    return read;
  }
  const save = read.value;
  const tooLong = findTooLong(save);
  if (tooLong.length > 0) {
    return refusal('refused', tooLong);
  }
  const edits = {
    base_revision: save.base_revision,
    base_fingerprint: save.base_fingerprint,
    ops: save.scenes.map(({ id, text }) => ({ op: 'replace', path: `/scenes/${id}/narration/text`, value: text })),
  };
  const result = await editFolder({ folder, readEdits: async () => ({ ok: true, value: edits, text: '' }), reassemble: true });
  return result.status === 'edited' ? { notes: result.notes } : editRefusal(result);
}

// Checks the saved words and writes the result into plan.json, as the `check` command does.
export async function checkNarration(folder: string): Promise<{ notes: string[] } | Refusal> {
  const checked = await checkFolder(folder);
  return 'issue' in checked ? refusal('refused', [checked.issue.message]) : { notes: [] };
}
