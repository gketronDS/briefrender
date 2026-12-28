// Save and Check: what the page's two buttons do to plan.json. Both go through the functions of
// the `edit` and `check` commands, so the page follows the same rules as the command line.
import { z } from 'zod';
import { quoted } from '../../packages/contracts/src/printable-text.ts';
import type { VideoPlan } from '../../packages/contracts/src/video-plan.ts';
import { MAX_SCENES } from '../../packages/render/src/render-issues.ts';
import { checkFolder } from '../cli/src/check-command.ts';
import { editFolder } from '../cli/src/edit-folder.ts';
import type { FolderEditResult } from '../cli/src/edit-folder.ts';
import { readPlanFile } from '../cli/src/edit-files.ts';
import { firstProblem } from '../cli/src/input-problem.ts';
import { withPlanLock } from '../cli/src/plan-lock.ts';
import { MAX_NARRATION_CHARACTERS } from '../orchestrator/director/fact-check-limits.ts';
import { planFingerprint } from '../orchestrator/director/plan-fingerprint.ts';
import type { Refusal, SaveRequest } from './script-types.ts';

export function refusal(reason: Refusal['reason'], messages: string[]): Refusal {
  return { ok: false, reason, messages };
}

// A fingerprint as the page sends it back.
export const fingerprint = z.string().max(64);

const CheckRequestSchema = z.strictObject({ base_fingerprint: fingerprint });
const SaveRequestSchema = z.strictObject({
  base_revision: z.number().int(),
  base_fingerprint: fingerprint,
  scenes: z.array(z.strictObject({ id: z.string(), text: z.string() })).min(1).max(MAX_SCENES),
});

export function readRequest<T>(schema: z.ZodType<T>, body: unknown): { value: T } | Refusal {
  const parsed = schema.safeParse(body);
  return parsed.success ? { value: parsed.data } : refusal('refused', [`The request cannot be used (${firstProblem(parsed.error)}).`]);
}

// plan.json, when it still is the plan that the page shows. A person decides by what they see
// there, so nothing may be done to another plan.
export async function readShownPlan(folder: string, expected: string): Promise<{ plan: VideoPlan } | Refusal> {
  const read = await readPlanFile(folder);
  if (!read.ok) {
    return refusal('refused', [read.issue.message]);
  }
  return planFingerprint(read.value) === expected ? { plan: read.value } : CONFLICT;
}

// Null when the plan is the one that the page shows.
export async function findOtherPlan(folder: string, expected: string): Promise<Refusal | null> {
  const shown = await readShownPlan(folder, expected);
  return 'plan' in shown ? null : shown;
}

// Refused here, because `check` and this page could not read a longer one again.
function findTooLong(save: SaveRequest): string[] {
  const tooLong = save.scenes.filter((scene) => scene.text.length > MAX_NARRATION_CHARACTERS);
  return tooLong.map(({ id, text }) => `The words of scene ${quoted(id)} are ${text.length} characters long; at most ${MAX_NARRATION_CHARACTERS} are allowed.`);
}

// The page says how to go on; see `conflict` in index.html.
const CONFLICT = refusal('conflict', ['plan.json is no longer the plan that this page shows. Nothing was saved, checked or sent.']);

// The issues that mean "this is not the plan you were looking at".
const CONFLICT_CODES: ReadonlySet<string> = new Set(['stale_revision', 'other_plan', 'plan_changed']);

function editRefusal(result: Exclude<FolderEditResult, { status: 'edited' }>): Refusal {
  const issues = result.status === 'refused' ? result.issues : [result.issue];
  const isConflict = issues.some((issue) => CONFLICT_CODES.has(issue.code));
  if (isConflict) {
    // The issue's own words speak of ops, which a person at the page has never seen.
    return CONFLICT;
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

// Checks the saved words and writes the result into plan.json, as the `check` command does. The
// lock is held from the first read to the write: without it, a save of another command in between
// would be overwritten.
export async function checkNarration(folder: string, body: unknown): Promise<{ notes: string[] } | Refusal> {
  const read = readRequest(CheckRequestSchema, body);
  if ('ok' in read) {
    return read;
  }
  const locked = await withPlanLock(folder, () => checkLockedPlan(folder, read.value.base_fingerprint));
  return locked.ok ? locked.value : refusal('refused', [locked.issue.message]);
}

async function checkLockedPlan(folder: string, expected: string): Promise<{ notes: string[] } | Refusal> {
  const otherPlan = await findOtherPlan(folder, expected);
  if (otherPlan !== null) {
    return otherPlan;
  }
  const checked = await checkFolder(folder);
  if ('issue' in checked) {
    return CONFLICT_CODES.has(checked.issue.code) ? CONFLICT : refusal('refused', [checked.issue.message]);
  }
  return { notes: [] };
}
