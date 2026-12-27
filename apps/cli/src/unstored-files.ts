// What a job folder holds that a saved project does not keep yet. It is named after every save,
// so that nobody deletes the folder in the belief that everything is stored.
import { lstat } from 'node:fs/promises';
import { join } from 'node:path';
import { VOICE_FILE } from '../../media-executor/src/voice/voice-file.ts';
import { REPLY_CACHE_FOLDER } from './plan-files.ts';
import { VOICE_COST_FILE, VOICE_COST_HISTORY_FILE } from './voice-cost.ts';

const UNSTORED_NAMES = [
  VOICE_FILE,
  'voice/',
  // What `render` writes.
  'video.mp4', 'manifest.json', 'captions.vtt', 'captions.srt', 'render-report.json',
  'plan-cost.json', 'plan-cost-history.jsonl', VOICE_COST_FILE, VOICE_COST_HISTORY_FILE,
  `${REPLY_CACHE_FOLDER}/`,
  'repository-evidence.json',
  // The deck that `brief` replaced.
  'deck.previous.json',
];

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
  files: string[];
  original: OriginalState;
}

export async function whatIsNotKept(folder: string, job: { deckJson: unknown; planJson: unknown | null }, hasOriginal: boolean): Promise<NotKept> {
  return { files: await unstoredFiles(folder, job.planJson), original: originalState(job.deckJson, hasOriginal) };
}
