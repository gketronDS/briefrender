// What a job folder holds that a saved project does not keep yet. It is named after every save,
// so that nobody deletes the folder in the belief that everything is stored.
import { lstat } from 'node:fs/promises';
import { join } from 'node:path';
import { UNSTORED_NAMES } from './saved-project-files.ts';

// Only what is there is named. A folder's name ends in a slash.
export async function unstoredFiles(folder: string, planJson: unknown | null): Promise<string[]> {
  const isThere = await Promise.all(UNSTORED_NAMES.map((name) => exists(join(folder, name))));
  const files = UNSTORED_NAMES.filter((_, index) => isThere[index]);
  return holdsFactCheck(planJson) ? ['the fact check in plan.json', ...files] : files;
}

// A saved plan has null in the place of its fact check.
function holdsFactCheck(planJson: unknown): boolean {
  return typeof planJson === 'object' && planJson !== null && 'fact_check' in planJson && planJson.fact_check !== null;
}

async function exists(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch {
    return false;
  }
}

// 'none' when the deck was not read from a PowerPoint file, so there is nothing to keep.
export type OriginalState = 'kept' | 'not_kept' | 'none';

export function originalState(deckJson: unknown, hasOriginal: boolean): OriginalState {
  const { source } = deckJson as { source: Record<string, unknown> };
  if (source.format !== 'pptx') {
    return 'none';
  }
  return hasOriginal ? 'kept' : 'not_kept';
}

export interface NotKept {
  // Names from the list of files that no project keeps.
  files: string[];
  // What lies in the places of a voice and is not part of what is kept, by its path.
  voiceFiles: string[];
  original: OriginalState;
}

export async function whatIsNotKept(folder: string, job: { planJson: unknown | null }, original: OriginalState, voiceFiles: string[]): Promise<NotKept> {
  return { files: await unstoredFiles(folder, job.planJson), voiceFiles, original };
}
